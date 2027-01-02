import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { User } from '@prisma/client';

import { PrismaService } from './prisma.service';
import { subscriptionEnabled } from './subscription';

/** Anggota yang sudah pasti punya keluarga */
export type Member = User & { familyId: string };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (!token) {
      throw new UnauthorizedException('Silakan masuk dulu');
    }
    let payload: { sub: string; v?: number };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('Sesi berakhir, silakan masuk lagi');
    }
    // Dibaca dari DB tiap request agar anggota yang dikeluarkan langsung kehilangan akses
    request.user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!request.user) {
      throw new UnauthorizedException('Akun tidak ditemukan');
    }
    // Token yang dibuat sebelum password diganti ditolak
    if ((payload.v ?? 0) !== request.user.tokenVersion) {
      throw new UnauthorizedException('Sesi berakhir, silakan masuk lagi');
    }
    return true;
  }
}

@Injectable()
export class FamilyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!context.switchToHttp().getRequest().user?.familyId) {
      throw new ForbiddenException('Anda belum bergabung dengan keluarga');
    }
    return true;
  }
}

/** Menolak perubahan data bila langganan keluarga habis; membaca tetap boleh. Pakai setelah FamilyGuard */
@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!subscriptionEnabled()) {
      return true;
    }
    const { familyId } = context.switchToHttp().getRequest().user as Member;
    const family = await this.prisma.family.findUniqueOrThrow({ where: { id: familyId } });
    if (family.activeUntil <= new Date()) {
      throw new HttpException('Langganan keluarga sudah habis, perpanjang di Pengaturan', HttpStatus.PAYMENT_REQUIRED);
    }
    return true;
  }
}

export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext) => context.switchToHttp().getRequest().user,
);
