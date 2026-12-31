import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';

export interface MidtransStatus {
  /** '404' = pelanggan belum memilih metode bayar */
  status_code: string;
  transaction_status?: string;
  fraud_status?: string;
  gross_amount?: string;
}

export interface Checkout {
  orderId: string;
  amount: number;
  name: string;
  email: string;
}

@Injectable()
export class MidtransService {
  assertReady(): void {
    if (!process.env.MIDTRANS_SERVER_KEY) {
      throw new ServiceUnavailableException('Pembayaran belum diatur di server');
    }
  }

  /** Membalas alamat halaman pembayaran Snap */
  async createTransaction({ orderId, amount, name, email }: Checkout): Promise<string> {
    const appUrl = process.env.APP_URL?.replace(/\/$/, '');
    const payments = (process.env.MIDTRANS_PAYMENTS || 'other_qris,gopay,shopeepay').split(',');
    const { redirect_url } = await this.request<{ redirect_url: string }>(`${this.host('app')}/snap/v1/transactions`, {
      method: 'POST',
      body: JSON.stringify({
        transaction_details: { order_id: orderId, gross_amount: amount },
        item_details: [{ id: 'langganan', price: amount, quantity: 1, name: 'Langganan keluarga 30 hari' }],
        customer_details: { first_name: name, email },
        enabled_payments: payments,
        expiry: { unit: 'minutes', duration: 60 },
        ...(appUrl ? { callbacks: { finish: `${appUrl}/pengaturan` } } : {}),
      }),
    });
    return redirect_url;
  }

  getStatus(orderId: string): Promise<MidtransStatus> {
    return this.request(`${this.host('api')}/v2/${encodeURIComponent(orderId)}/status`);
  }

  /** Memastikan notifikasi benar dari Midtrans */
  isSigned(body: Record<string, unknown>): boolean {
    const { order_id, status_code, gross_amount, signature_key } = body;
    const key = process.env.MIDTRANS_SERVER_KEY;
    if (!key || typeof signature_key !== 'string') {
      return false;
    }
    const expected = Buffer.from(
      createHash('sha512').update(`${order_id}${status_code}${gross_amount}${key}`).digest('hex'),
    );
    const given = Buffer.from(signature_key);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private host(sub: 'app' | 'api') {
    const env = process.env.MIDTRANS_PRODUCTION === 'true' ? '' : '.sandbox';
    return `https://${sub}${env}.midtrans.com`;
  }

  private async request<T>(url: string, init?: RequestInit): Promise<T> {
    const auth = Buffer.from(`${process.env.MIDTRANS_SERVER_KEY}:`).toString('base64');
    const response = await fetch(url, {
      ...init,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Midtrans ${response.status}: ${await response.text()}`);
    }
    return (await response.json()) as T;
  }
}
