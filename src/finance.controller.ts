import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';

import { canAddCategory, hasFamilyAccess } from './access';
import { AuthGuard, CurrentUser, FamilyGuard, SubscriptionGuard, type Member } from './auth.guard';
import {
  ALLOWANCE,
  BudgetDto,
  CATEGORY_RULES,
  CATEGORY_NAMES,
  CUSTOM_RULE,
  CategoryDto,
  ImportCategoryDto,
  ImportDto,
  MAX_AMOUNT,
  MAX_CATEGORIES,
  TransactionDto,
} from './dto';
import { PrismaService } from './prisma.service';

@Controller()
@UseGuards(AuthGuard, FamilyGuard)
export class FinanceController {
  constructor(private readonly prisma: PrismaService) {}

  // Aturan akses:
  // - Semua query dibatasi familyId milik user yang login
  // - Dompet pribadi: ditulis hanya oleh pemiliknya, dibaca pemilik + kepala keluarga
  // - Jatah (kategori 'jatah'): hanya kepala keluarga yang bisa membuat/mengubah/menghapus
  // - Kategori tambahan: dibuat kepala keluarga atau istri, hanya untuk uang keluarga
  // "Kepala keluarga" = pembuat keluarga (Family.ownerId)

  @Get('data')
  async data(@CurrentUser() user: Member) {
    const { familyId } = user;
    const { head, full } = await this.access(user);
    const members = await this.prisma.user.findMany({ where: { familyId }, select: { id: true } });
    const wallets = ['', ...(head ? members.map((m) => m.id) : [user.id])];
    // Tanpa akses keluarga: hanya dompet sendiri dan jatah yang ia terima
    const visible = full
      ? { ownerId: { in: wallets } }
      : { OR: [{ ownerId: user.id }, { ownerId: '', categoryId: ALLOWANCE, recipientId: user.id }] };
    const [transactions, budgets, allowances, categories] = await Promise.all([
      this.prisma.transaction.findMany({ where: { familyId, ...visible } }),
      full ? this.prisma.budget.findMany({ where: { familyId } }) : [],
      this.prisma.allowance.findMany({ where: { familyId, ...(full ? {} : { userId: user.id }) } }),
      full ? this.categories(familyId) : [],
    ]);
    return {
      categories: categories.map(({ id, name, icon }) => ({ id, name, icon })),
      transactions: transactions.map(({ familyId: _, updatedAt: __, authorId: ___, amount, ...t }) => ({
        ...t,
        amount: Number(amount),
      })),
      budgets: Object.fromEntries(budgets.map((b) => [b.categoryId, Number(b.amount)])),
      allowances: Object.fromEntries(allowances.map((a) => [a.userId, Number(a.amount)])),
    };
  }

  @Put('transactions/:id')
  @UseGuards(SubscriptionGuard)
  @HttpCode(204)
  async save(@CurrentUser() user: Member, @Param('id') id: string, @Body() dto: TransactionDto) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) {
      throw new BadRequestException('ID tidak valid');
    }
    await this.upsert(user, id, dto, await this.access(user));
  }

  @Delete('transactions/:id')
  @UseGuards(SubscriptionGuard)
  @HttpCode(204)
  async remove(@CurrentUser() user: Member, @Param('id') id: string) {
    const { familyId } = user;
    const existing = await this.prisma.transaction.findUnique({
      where: { familyId_id: { familyId, id } },
    });
    if (!existing) {
      return;
    }
    this.assertCanWrite(user, existing, await this.access(user));
    await this.prisma.transaction.deleteMany({ where: { familyId, id } });
  }

  @Post('categories')
  @UseGuards(SubscriptionGuard)
  async addCategory(@CurrentUser() user: Member, @Body() { name, icon }: CategoryDto) {
    if (!(await this.access(user)).manage) {
      throw new ForbiddenException('Hanya kepala keluarga atau istri yang bisa menambah kategori');
    }
    const existing = await this.categories(user.familyId);
    if (existing.length >= MAX_CATEGORIES) {
      throw new BadRequestException(`Maksimal ${MAX_CATEGORIES} kategori tambahan`);
    }
    const id = `k-${randomBytes(8).toString('hex')}`;
    await this.createCategory(user.familyId, { id, name, icon });
    return { id, name, icon };
  }

  @Put('budgets/:categoryId')
  @UseGuards(SubscriptionGuard)
  @HttpCode(204)
  async budget(
    @CurrentUser() user: Member,
    @Param('categoryId') categoryId: string,
    @Body() { amount }: BudgetDto,
  ) {
    if (!(await this.access(user)).full) {
      throw new ForbiddenException('Anda tidak punya akses ke uang keluarga');
    }
    await this.setBudget(user.familyId, categoryId, amount);
  }

  @Put('allowances/:userId')
  @UseGuards(SubscriptionGuard)
  @HttpCode(204)
  async allowance(
    @CurrentUser() user: Member,
    @Param('userId') userId: string,
    @Body() { amount }: BudgetDto,
  ) {
    const { familyId } = user;
    if (!(await this.access(user)).head) {
      throw new ForbiddenException('Hanya kepala keluarga yang bisa mengatur jatah');
    }
    await this.findMember(familyId, userId);
    if (!amount) {
      await this.prisma.allowance.deleteMany({ where: { familyId, userId } });
      return;
    }
    await this.prisma.allowance.upsert({
      where: { familyId_userId: { familyId, userId } },
      create: { familyId, userId, amount },
      update: { amount },
    });
  }

  /** Menggabungkan file cadangan: menambah/memperbarui, tidak menghapus yang lain */
  @Post('data/import')
  @UseGuards(SubscriptionGuard)
  @HttpCode(204)
  async import(@CurrentUser() user: Member, @Body() dto: ImportDto) {
    const access = await this.access(user);
    // Anggota tanpa akses keluarga hanya memulihkan dompetnya sendiri
    const renamed = access.full
      ? await this.importCategories(user, dto.categories ?? [], access.manage)
      : new Map<string, string>();
    const resolve = (id: string) => renamed.get(id) ?? id;
    const known = await this.categories(user.familyId);
    const entries = Object.entries(dto.budgets).map(([id, amount]) => [resolve(id), amount] as const);
    const validBudget = ([categoryId, amount]: readonly [string, number]) =>
      this.isBudgetCategory(categoryId, known) &&
      Number.isInteger(amount) &&
      amount > 0 &&
      amount <= MAX_AMOUNT;
    if (access.full && !entries.every(validBudget)) {
      throw new BadRequestException('Anggaran tidak valid');
    }
    // Yang tidak boleh ditulis user ini dilewati
    const allowed = dto.transactions.filter(
      (t) =>
        (t.ownerId ? t.ownerId === user.id : access.full) &&
        (access.head || t.categoryId !== ALLOWANCE),
    );
    for (const { id, authorName: _, recipientName: __, ...t } of allowed) {
      await this.upsert(user, id, { ...t, categoryId: resolve(t.categoryId) }, access);
    }
    for (const [categoryId, amount] of access.full ? entries : []) {
      await this.setBudget(user.familyId, categoryId, amount);
    }
  }

  private categories(familyId: string) {
    return this.prisma.category.findMany({ where: { familyId }, orderBy: { createdAt: 'asc' } });
  }

  private async createCategory(familyId: string, { id, name, icon }: ImportCategoryDto) {
    const taken = Object.values(CATEGORY_NAMES).some((n) => n.toLowerCase() === name.toLowerCase());
    try {
      if (!taken) {
        await this.prisma.category.create({ data: { familyId, id, name, icon } });
        return;
      }
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) {
        throw error;
      }
    }
    throw new ConflictException('Nama kategori sudah dipakai');
  }

  /** Mengembalikan id di file yang harus diganti karena namanya sudah ada di keluarga */
  private async importCategories(user: Member, incoming: ImportCategoryDto[], manage: boolean) {
    const existing = await this.categories(user.familyId);
    const renamed = new Map<string, string>();
    const missing = incoming.filter((c) => {
      const same =
        existing.find((e) => e.id === c.id) ??
        existing.find((e) => e.name.toLowerCase() === c.name.toLowerCase());
      if (same) {
        renamed.set(c.id, same.id);
      }
      return !same;
    });
    if (!missing.length) {
      return renamed;
    }
    // Ditolak seluruhnya agar data di perangkat tidak hilang sebagian
    if (!manage) {
      throw new ForbiddenException('Data berisi kategori baru, minta kepala keluarga atau istri mengunggahnya');
    }
    if (existing.length + missing.length > MAX_CATEGORIES) {
      throw new BadRequestException(`Maksimal ${MAX_CATEGORIES} kategori tambahan`);
    }
    for (const category of missing) {
      await this.createCategory(user.familyId, category);
    }
    return renamed;
  }

  private async access(user: Member) {
    const family = await this.prisma.family.findUniqueOrThrow({ where: { id: user.familyId } });
    return {
      head: family.ownerId === user.id,
      full: hasFamilyAccess(user, family.ownerId),
      manage: canAddCategory(user, family.ownerId),
    };
  }

  private async findMember(familyId: string, id: string) {
    const member = await this.prisma.user.findFirst({ where: { id, familyId } });
    if (!member) {
      throw new BadRequestException('Anggota tidak ditemukan');
    }
    return member;
  }

  private assertCanWrite(
    user: Member,
    record: { ownerId: string; categoryId: string },
    { head, full }: { head: boolean; full: boolean },
  ) {
    if (!record.ownerId && !full) {
      throw new ForbiddenException('Anda tidak punya akses ke uang keluarga');
    }
    if (record.ownerId && record.ownerId !== user.id) {
      throw new ForbiddenException('Ini dompet pribadi anggota lain');
    }
    if (record.categoryId === ALLOWANCE && !head) {
      throw new ForbiddenException('Hanya kepala keluarga yang bisa mengatur jatah');
    }
  }

  private async upsert(
    user: Member,
    id: string,
    dto: TransactionDto,
    access: { head: boolean; full: boolean },
  ) {
    const { familyId, name } = user;
    const ownerId = dto.ownerId ?? '';
    const rule = Object.hasOwn(CATEGORY_RULES, dto.categoryId)
      ? CATEGORY_RULES[dto.categoryId]
      : (await this.categories(familyId)).some((c) => c.id === dto.categoryId)
        ? CUSTOM_RULE
        : undefined;
    if (!rule || rule.type !== dto.type || !rule.wallets.includes(ownerId ? 'personal' : 'family')) {
      throw new BadRequestException('Kategori tidak sesuai');
    }
    const where = { familyId_id: { familyId, id } };
    const existing = await this.prisma.transaction.findUnique({ where });
    // Periksa catatan lama DAN isi baru
    if (existing) {
      this.assertCanWrite(user, existing, access);
      if (existing.ownerId !== ownerId) {
        throw new BadRequestException('Catatan tidak bisa dipindah dompet');
      }
    }
    this.assertCanWrite(user, { ownerId, categoryId: dto.categoryId }, access);

    let recipient: { recipientId: string | null; recipientName: string | null } = {
      recipientId: null,
      recipientName: null,
    };
    if (dto.categoryId === ALLOWANCE) {
      if (!dto.recipientId) {
        throw new BadRequestException('Pilih penerima jatah');
      }
      // Jatah lama milik anggota yang sudah keluar tetap bisa diubah
      recipient =
        existing?.recipientId === dto.recipientId
          ? { recipientId: existing.recipientId, recipientName: existing.recipientName }
          : {
              recipientId: dto.recipientId,
              recipientName: (await this.findMember(familyId, dto.recipientId)).name,
            };
    }
    const { type, amount, categoryId, date, note } = dto;
    const values = { type, amount, categoryId, date, note, ...recipient };
    await this.prisma.transaction.upsert({
      where,
      // Pencatat hanya diisi saat pertama dicatat
      create: { ...values, id, familyId, ownerId, authorId: user.id, authorName: name },
      update: values,
    });
  }

  private isBudgetCategory(categoryId: string, custom: { id: string }[]) {
    if (custom.some((c) => c.id === categoryId)) {
      return true;
    }
    const rule = Object.hasOwn(CATEGORY_RULES, categoryId) ? CATEGORY_RULES[categoryId] : undefined;
    return rule?.type === 'expense' && rule.wallets.includes('family') && categoryId !== ALLOWANCE;
  }

  private async setBudget(familyId: string, categoryId: string, amount: number) {
    if (!this.isBudgetCategory(categoryId, await this.categories(familyId))) {
      throw new BadRequestException('Kategori tidak dikenal');
    }
    if (!amount) {
      await this.prisma.budget.deleteMany({ where: { familyId, categoryId } });
      return;
    }
    await this.prisma.budget.upsert({
      where: { familyId_categoryId: { familyId, categoryId } },
      create: { familyId, categoryId, amount },
      update: { amount },
    });
  }
}
