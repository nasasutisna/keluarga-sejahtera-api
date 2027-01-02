import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Logger,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Payment } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { hasFamilyAccess } from './access';
import { AuthGuard, CurrentUser, FamilyGuard, type Member } from './auth.guard';
import { MidtransService, type MidtransStatus } from './midtrans.service';
import { PrismaService } from './prisma.service';
import { PERIOD_DAYS, PRICE, addDays, extend, subscriptionEnabled } from './subscription';

@Controller('billing')
export class BillingController {
  private readonly logger = new Logger(BillingController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly midtrans: MidtransService,
  ) {}

  /** Membuat tagihan baru; frontend membuka redirectUrl */
  @Post('checkout')
  @UseGuards(ThrottlerGuard, AuthGuard, FamilyGuard)
  async checkout(@CurrentUser() user: Member) {
    if (!subscriptionEnabled()) {
      throw new ServiceUnavailableException('Langganan sedang dinonaktifkan, aplikasi gratis dipakai');
    }
    const family = await this.prisma.family.findUniqueOrThrow({ where: { id: user.familyId } });
    if (!hasFamilyAccess(user, family.ownerId)) {
      throw new ForbiddenException('Minta pengelola keluarga untuk membayar langganan');
    }
    this.midtrans.assertReady();
    const orderId = `KK-${randomUUID()}`;
    // Disimpan dulu agar notifikasi yang datang cepat tetap dikenali
    await this.prisma.payment.create({
      data: { orderId, familyId: family.id, userId: user.id, amount: PRICE },
    });
    try {
      const { name, email } = user;
      return { redirectUrl: await this.midtrans.createTransaction({ orderId, amount: PRICE, name, email }) };
    } catch (error) {
      this.logger.error(`Gagal membuat transaksi: ${String(error)}`);
      await this.prisma.payment.delete({ where: { orderId } });
      throw new ServiceUnavailableException('Pembayaran sedang tidak bisa dibuka, coba lagi');
    }
  }

  /** Menanyakan status ke Midtrans, untuk berjaga bila notifikasi belum/tidak sampai */
  @Post('sync')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard, AuthGuard, FamilyGuard)
  async sync(@CurrentUser() user: Member) {
    this.midtrans.assertReady();
    const payments = await this.prisma.payment.findMany({
      where: {
        familyId: user.familyId,
        status: { in: ['pending', 'failed'] },
        createdAt: { gt: addDays(new Date(), -3) },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    await Promise.all(payments.map((payment) => this.refresh(payment)));
    const latest = await this.prisma.payment.findFirst({
      where: { familyId: user.familyId },
      orderBy: { createdAt: 'desc' },
    });
    return { status: latest?.status ?? null };
  }

  /** Diisikan di dashboard Midtrans sebagai Payment Notification URL */
  @Post('notification')
  @HttpCode(200)
  async notification(@Body() body: Record<string, unknown>) {
    if (!this.midtrans.isSigned(body)) {
      throw new ForbiddenException('Tanda tangan tidak valid');
    }
    const payment = await this.prisma.payment.findUnique({ where: { orderId: String(body.order_id) } });
    // Tagihan tak dikenal (mis. tes dari dashboard) tetap dibalas 200 agar tidak diulang
    if (payment) {
      await this.refresh(payment);
    }
  }

  /** Status selalu diambil dari Midtrans, bukan dari isi notifikasi */
  private async refresh(payment: Payment) {
    let status: MidtransStatus;
    try {
      status = await this.midtrans.getStatus(payment.orderId);
    } catch (error) {
      this.logger.error(`Gagal memeriksa ${payment.orderId}: ${String(error)}`);
      // 503 membuat Midtrans mengirim ulang notifikasinya
      throw new ServiceUnavailableException('Status pembayaran belum bisa diperiksa, coba lagi');
    }
    await this.apply(payment, status);
  }

  private async apply({ orderId, familyId, amount }: Payment, status: MidtransStatus) {
    const { transaction_status: state, fraud_status: fraud, gross_amount } = status;
    const paid = (state === 'settlement' || state === 'capture') && (!fraud || fraud === 'accept');
    if (paid && Number(gross_amount) !== amount) {
      this.logger.error(`Nominal ${orderId} tidak cocok: ${gross_amount}`);
      return;
    }
    if (['deny', 'cancel', 'expire', 'failure'].includes(state ?? '')) {
      await this.prisma.payment.updateMany({ where: { orderId, status: 'pending' }, data: { status: 'failed' } });
      return;
    }
    if (!paid && state !== 'refund') {
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      // Kunci keluarga agar dua pembayaran bersamaan tidak saling menimpa
      await tx.$queryRaw`SELECT id FROM Family WHERE id = ${familyId} FOR UPDATE`;
      // Syarat status membuat notifikasi ganda hanya dihitung sekali
      const { count } = paid
        ? await tx.payment.updateMany({
            where: { orderId, status: { in: ['pending', 'failed'] } },
            data: { status: 'paid', paidAt: new Date() },
          })
        : await tx.payment.updateMany({ where: { orderId, status: 'paid' }, data: { status: 'refunded' } });
      if (!count) {
        return;
      }
      const { activeUntil } = await tx.family.findUniqueOrThrow({ where: { id: familyId } });
      await tx.family.update({
        where: { id: familyId },
        data: { activeUntil: paid ? extend(activeUntil) : addDays(activeUntil, -PERIOD_DAYS) },
      });
    });
  }
}
