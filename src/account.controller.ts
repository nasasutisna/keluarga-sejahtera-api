import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Prisma, type User } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomInt } from 'node:crypto';

import { hasFamilyAccess } from './access';
import { AuthGuard, CurrentUser, FamilyGuard, type Member } from './auth.guard';
import {
  EmailDto,
  FamilyDto,
  ForgotPasswordDto,
  LoginDto,
  NameDto,
  PasswordDto,
  PhotoDto,
  RegisterDto,
  ResetPasswordDto,
  RoleDto,
  VerifyEmailDto,
} from './dto';
import { MailService } from './mail.service';
import { PrismaService } from './prisma.service';
import { PRICE, subscriptionEnabled, trialEnd } from './subscription';

// Tanpa karakter yang mirip (0/O, 1/I)
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');

const RESET_MINUTES = 15;
const VERIFY_MINUTES = 15;
// Jeda minimal sebelum akun yang sama dikirimi kode lagi
const RESEND_SECONDS = 60;
const NO_RESET = { resetCodeHash: null, resetExpiresAt: null };

@Controller()
export class AccountController {
  private readonly logger = new Logger(AccountController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
  ) {}

  /** Mengirim kode ke email; akunnya baru dibuat oleh verify-email. Panggil lagi untuk kirim ulang */
  @Post('auth/register')
  @HttpCode(202)
  @UseGuards(ThrottlerGuard)
  async register(@Body() dto: RegisterDto) {
    this.assertOneChoice(dto);
    this.mail.assertReady();
    const { email, name } = dto;
    if (await this.prisma.user.findUnique({ where: { email } })) {
      throw new ConflictException('Email sudah terdaftar');
    }
    if (dto.inviteCode) {
      await this.findFamily(this.prisma, dto.inviteCode);
    }
    // Pendaftaran yang sudah lama ditinggalkan dibuang
    await this.prisma.pendingRegistration.deleteMany({
      where: { expiresAt: { lt: new Date(Date.now() - 24 * 60 * 60_000) } },
    });

    const data = {
      name,
      passwordHash: await bcrypt.hash(dto.password, 12),
      familyName: dto.familyName ?? null,
      inviteCode: dto.inviteCode ?? null,
      role: dto.role ?? null,
    };
    const pending = await this.prisma.pendingRegistration.findUnique({ where: { email } });
    const resendAfter = Date.now() + (VERIFY_MINUTES * 60 - RESEND_SECONDS) * 1000;
    if (pending && pending.expiresAt.getTime() > resendAfter) {
      // Baru saja dikirim: kode lama tetap berlaku, hanya isiannya yang diperbarui
      await this.prisma.pendingRegistration.update({ where: { email }, data });
      return { email };
    }
    const code = newCode();
    const fresh = { ...data, codeHash: hashCode(code), expiresAt: new Date(Date.now() + VERIFY_MINUTES * 60_000) };
    await this.prisma.pendingRegistration.upsert({ where: { email }, create: { email, ...fresh }, update: fresh });
    try {
      await this.mail.sendVerifyCode(email, code, VERIFY_MINUTES);
    } catch (error) {
      this.logger.error(`Gagal mengirim email verifikasi: ${String(error)}`);
      // Dihapus agar percobaan berikutnya langsung mengirim lagi
      await this.prisma.pendingRegistration.deleteMany({ where: { email } });
      throw new ServiceUnavailableException('Email verifikasi gagal dikirim, coba lagi');
    }
    return { email };
  }

  @Post('auth/verify-email')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  async verifyEmail(@Body() { email, password, code }: VerifyEmailDto) {
    const pending = await this.prisma.pendingRegistration.findUnique({ where: { email } });
    const valid =
      !!pending &&
      pending.codeHash === hashCode(code) &&
      pending.expiresAt > new Date() &&
      (await bcrypt.compare(password, pending.passwordHash));
    if (!pending || !valid) {
      throw new BadRequestException('Kode salah atau sudah kedaluwarsa');
    }
    try {
      const user = await this.prisma.$transaction(async (tx) => {
        await tx.pendingRegistration.delete({ where: { email } });
        const created = await tx.user.create({
          data: { name: pending.name, email, passwordHash: pending.passwordHash },
        });
        return this.attachFamily(tx, created, {
          familyName: pending.familyName ?? undefined,
          inviteCode: pending.inviteCode ?? undefined,
          role: pending.role ?? undefined,
        });
      });
      return this.session(user);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Email sudah terdaftar');
      }
      throw error;
    }
  }

  @Post('auth/login')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  async login(@Body() dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      throw new UnauthorizedException('Email atau password salah');
    }
    return this.session(user);
  }

  /** Balasannya sama baik email terdaftar maupun tidak */
  @Post('auth/forgot-password')
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  async forgotPassword(@Body() { email }: ForgotPasswordDto) {
    this.mail.assertReady();
    const code = newCode();
    const resendAfter = new Date(Date.now() + (RESET_MINUTES * 60 - RESEND_SECONDS) * 1000);
    const { count } = await this.prisma.user.updateMany({
      where: { email, OR: [{ resetExpiresAt: null }, { resetExpiresAt: { lt: resendAfter } }] },
      data: { resetCodeHash: hashCode(code), resetExpiresAt: new Date(Date.now() + RESET_MINUTES * 60_000) },
    });
    if (count) {
      // Tidak ditunggu agar lama balasan tidak membocorkan email mana yang terdaftar
      void this.mail.sendResetCode(email, code, RESET_MINUTES).catch((error: unknown) => {
        this.logger.error(`Gagal mengirim email reset: ${String(error)}`);
      });
    }
  }

  /** Kode hanya bisa dipakai sekali; token di perangkat lain tidak berlaku lagi */
  @Post('auth/reset-password')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  async resetPassword(@Body() { email, code, newPassword }: ResetPasswordDto) {
    const passwordHash = await bcrypt.hash(newPassword, 12);
    const { count } = await this.prisma.user.updateMany({
      where: { email, resetCodeHash: hashCode(code), resetExpiresAt: { gt: new Date() } },
      data: { passwordHash, tokenVersion: { increment: 1 }, ...NO_RESET },
    });
    if (!count) {
      throw new BadRequestException('Kode salah atau sudah kedaluwarsa');
    }
    return this.session(await this.prisma.user.findUniqueOrThrow({ where: { email } }));
  }

  @Get('me')
  @UseGuards(AuthGuard)
  me(@CurrentUser() user: User) {
    return this.profile(user);
  }

  @Put('me/photo')
  @UseGuards(AuthGuard)
  async setPhoto(@CurrentUser() user: User, @Body() { photo }: PhotoDto) {
    await this.prisma.user.update({ where: { id: user.id }, data: { photo: photo || null } });
    return this.profile(user);
  }

  @Put('me/email')
  @UseGuards(ThrottlerGuard, AuthGuard)
  async setEmail(@CurrentUser() user: User, @Body() { email, password }: EmailDto) {
    await this.assertPassword(user, password);
    try {
      await this.prisma.user.update({ where: { id: user.id }, data: { email, ...NO_RESET } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Email sudah terdaftar');
      }
      throw error;
    }
    return this.profile(user);
  }

  /** Membalas sesi baru; token di perangkat lain tidak berlaku lagi */
  @Put('me/password')
  @UseGuards(ThrottlerGuard, AuthGuard)
  async setPassword(@CurrentUser() user: User, @Body() dto: PasswordDto) {
    await this.assertPassword(user, dto.currentPassword);
    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, tokenVersion: { increment: 1 }, ...NO_RESET },
    });
    return this.session(updated);
  }

  /** Untuk akun yang belum punya keluarga (misalnya setelah dikeluarkan) */
  @Post('family')
  @UseGuards(ThrottlerGuard, AuthGuard)
  async joinFamily(@CurrentUser() user: User, @Body() dto: FamilyDto) {
    this.assertOneChoice(dto);
    if (user.familyId) {
      throw new ConflictException('Anda sudah punya keluarga');
    }
    return this.profile(await this.prisma.$transaction((tx) => this.attachFamily(tx, user, dto)));
  }

  @Post('family/invite-code')
  @UseGuards(AuthGuard, FamilyGuard)
  async resetInviteCode(@CurrentUser() user: Member) {
    await this.assertOwner(user);
    await this.prisma.family.update({
      where: { id: user.familyId },
      data: { inviteCode: newCode() },
    });
    return this.profile(user);
  }

  @Put('family/members/:id/role')
  @UseGuards(AuthGuard, FamilyGuard)
  async setRole(@CurrentUser() user: Member, @Param('id') id: string, @Body() { role }: RoleDto) {
    await this.assertOwner(user);
    const updated = await this.prisma.user.updateMany({
      where: { id, familyId: user.familyId },
      data: { role },
    });
    if (!updated.count) {
      throw new NotFoundException('Anggota tidak ditemukan');
    }
    return this.profile(user);
  }

  /** Nama pencatat dan penerima jatah pada catatan lama ikut diganti */
  @Put('family/members/:id/name')
  @UseGuards(AuthGuard, FamilyGuard)
  async rename(@CurrentUser() user: Member, @Param('id') id: string, @Body() { name }: NameDto) {
    await this.assertOwner(user);
    const { familyId } = user;
    const [updated] = await this.prisma.$transaction([
      this.prisma.user.updateMany({ where: { id, familyId }, data: { name } }),
      this.prisma.transaction.updateMany({ where: { familyId, recipientId: id }, data: { recipientName: name } }),
      this.prisma.transaction.updateMany({ where: { familyId, authorId: id }, data: { authorName: name } }),
    ]);
    if (!updated.count) {
      throw new NotFoundException('Anggota tidak ditemukan');
    }
    return this.profile(user);
  }

  @Delete('family/members/:id')
  @UseGuards(AuthGuard, FamilyGuard)
  async removeMember(@CurrentUser() user: Member, @Param('id') id: string) {
    await this.assertOwner(user);
    if (id === user.id) {
      throw new BadRequestException('Pemilik tidak bisa mengeluarkan diri sendiri');
    }
    // Kode undangan diganti agar yang dikeluarkan tidak bisa masuk lagi
    const [removed] = await this.prisma.$transaction([
      this.prisma.user.updateMany({
        where: { id, familyId: user.familyId },
        data: { familyId: null, role: null },
      }),
      this.prisma.family.update({
        where: { id: user.familyId },
        data: { inviteCode: newCode() },
      }),
    ]);
    if (!removed.count) {
      throw new NotFoundException('Anggota tidak ditemukan');
    }
    return this.profile(user);
  }

  // 400, bukan 401: frontend menganggap 401 sebagai sesi berakhir
  private async assertPassword(user: User, password: string) {
    if (!(await bcrypt.compare(password, user.passwordHash))) {
      throw new BadRequestException('Password saat ini salah');
    }
  }

  private assertOneChoice(dto: FamilyDto) {
    if (!dto.familyName === !dto.inviteCode) {
      throw new BadRequestException('Isi nama keluarga baru atau kode undangan');
    }
  }

  private async assertOwner(user: Member) {
    const family = await this.prisma.family.findUniqueOrThrow({ where: { id: user.familyId } });
    if (family.ownerId !== user.id) {
      throw new ForbiddenException('Hanya pembuat keluarga yang bisa melakukan ini');
    }
  }

  private async findFamily(db: Prisma.TransactionClient, inviteCode: string) {
    const family = await db.family.findUnique({ where: { inviteCode: inviteCode.toUpperCase() } });
    if (!family) {
      throw new BadRequestException('Kode undangan tidak ditemukan');
    }
    return family;
  }

  private async attachFamily(tx: Prisma.TransactionClient, user: User, dto: FamilyDto) {
    const family = dto.inviteCode
      ? await this.findFamily(tx, dto.inviteCode)
      : await tx.family.create({
          data: { name: dto.familyName!, inviteCode: newCode(), ownerId: user.id, activeUntil: trialEnd() },
        });
    return tx.user.update({
      where: { id: user.id },
      // Status menentukan akses: saat bergabung, hanya pengelola keluarga yang boleh mengisinya
      data: { familyId: family.id, role: dto.inviteCode ? null : (dto.role ?? null) },
    });
  }

  private async session(user: User) {
    const token = await this.jwt.signAsync({ sub: user.id, v: user.tokenVersion });
    return { token, ...(await this.profile(user)) };
  }

  private async profile({ id }: User) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id },
      include: {
        family: { include: { members: { select: { id: true, name: true, role: true, photo: true }, orderBy: { createdAt: 'asc' } } } },
      },
    });
    const { family } = user;
    const access = !!family && hasFamilyAccess(user, family.ownerId);
    const paid = family && (await this.prisma.payment.count({ where: { familyId: family.id, status: 'paid' } }));
    return {
      user: { id: user.id, name: user.name, email: user.email, photo: user.photo },
      family: family && {
        name: family.name,
        access,
        inviteCode: access ? family.inviteCode : '',
        ownerId: family.ownerId,
        /** Tidak dikirim saat langganan dimatikan; frontend lalu tidak mengunci apa pun */
        subscription: subscriptionEnabled() ? {
          activeUntil: family.activeUntil,
          active: family.activeUntil > new Date(),
          /** Belum pernah membayar */
          trial: !paid,
          price: PRICE,
        } : undefined,
        members: access
          ? family.members
          : family.members.filter((m) => m.id === user.id || m.id === family.ownerId),
      },
    };
  }
}
