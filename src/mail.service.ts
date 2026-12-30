import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createTransport } from 'nodemailer';

@Injectable()
export class MailService {
  private readonly transport = process.env.SMTP_HOST
    ? createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT) || 587,
        // true untuk port 465, selain itu STARTTLS
        secure: process.env.SMTP_SECURE === 'true',
        requireTLS: process.env.SMTP_SECURE !== 'true',
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
      })
    : null;

  assertReady(): void {
    if (!this.transport) {
      throw new ServiceUnavailableException('Pengiriman email belum diatur di server');
    }
  }

  async sendResetCode(to: string, code: string, minutes: number): Promise<void> {
    await this.transport!.sendMail({
      from: process.env.EMAIL_FROM || process.env.SMTP_USER,
      to,
      subject: 'Kode reset password Keuangan Keluarga',
      text: [
        `Kode reset password Anda: ${code}`,
        '',
        `Masukkan kode ini di aplikasi. Berlaku ${minutes} menit.`,
        'Abaikan email ini bila Anda tidak meminta reset password; password Anda tidak berubah.',
      ].join('\n'),
    });
  }
}
