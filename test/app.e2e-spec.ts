import { config } from 'dotenv';
config({ path: '.env.test', override: true, quiet: true });
// Kunci palsu; panggilan ke Midtrans selalu ditiru
process.env.MIDTRANS_SERVER_KEY = 'kunci-test';
process.env.SUBSCRIPTION_ENABLED = 'true';

import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { MailService } from '../src/mail.service';
import { MidtransService } from '../src/midtrans.service';
import { PrismaService } from '../src/prisma.service';
import { setup } from '../src/setup';

describe('API keuangan keluarga', () => {
  let app: INestApplication;
  let suami: any;
  let istri: any;
  let lain: any;
  // Email tidak benar-benar dikirim saat test
  const mail = {
    assertReady: jest.fn(),
    sendResetCode: jest.fn().mockResolvedValue(undefined),
    sendVerifyCode: jest.fn().mockResolvedValue(undefined),
  };

  const api = () => request(app.getHttpServer());
  const auth = (s: any) => ({ Authorization: `Bearer ${s.token}` });
  const register = (body: object) => api().post('/api/v1/auth/register').send(body);
  const verify = (body: object) => api().post('/api/v1/auth/verify-email').send(body);
  const sentCode = () => mail.sendVerifyCode.mock.calls.at(-1)![1] as string;
  /** Daftar lalu verifikasi; membalas sesi */
  const signup = async (body: { email: string; password: string; [key: string]: unknown }) => {
    await register(body).expect(202);
    return (await verify({ email: body.email, password: body.password, code: sentCode() }).expect(200)).body;
  };
  const data = async (s: any) => (await api().get('/api/v1/data').set(auth(s)).expect(200)).body;
  const tx = { type: 'expense', amount: 25000, categoryId: 'makan', date: '2026-12-29', note: '' };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue(mail)
      .compile();
    app = module.createNestApplication();
    setup(app);
    await app.init();
    const prisma = app.get(PrismaService);
    await prisma.pendingRegistration.deleteMany();
    await prisma.user.deleteMany();
    await prisma.allowance.deleteMany();
    await prisma.family.deleteMany();

    const password = 'rahasia123';
    suami = await signup({ name: 'Ayah', email: 'ayah@x.id', password, familyName: 'Kami' });
    istri = await signup({ name: 'Bunda', email: 'bunda@x.id', password, inviteCode: suami.family.inviteCode.toLowerCase() });
    await api().put(`/api/v1/family/members/${istri.user.id}/role`).set(auth(suami)).send({ role: 'istri' }).expect(200);
    lain = await signup({ name: 'Orang', email: 'orang@x.id', password, familyName: 'Lain' });
  });

  afterAll(() => app.close());

  it('menolak tanpa login, password salah, email ganda, dan kode salah', async () => {
    await api().get('/api/v1/data').expect(401);
    await api().post('/api/v1/auth/login').send({ email: 'ayah@x.id', password: 'salah' }).expect(401);
    await register({ name: 'Ayah', email: 'AYAH@x.id', password: 'rahasia123', familyName: 'Dua' }).expect(409);
    await register({ name: 'Baru', email: 'baru@x.id', password: 'rahasia123', inviteCode: 'XXXXXXXX' }).expect(400);
    // Akun tidak boleh tersisa bila kode salah
    await api().post('/api/v1/auth/login').send({ email: 'baru@x.id', password: 'rahasia123' }).expect(401);
  });

  it('akun baru dibuat setelah email diverifikasi', async () => {
    const email = 'verif@x.id';
    const password = 'rahasia123';
    const body = { name: 'Verif', email, password, familyName: 'Verifku' };
    const login = (status: number) => api().post('/api/v1/auth/login').send({ email, password }).expect(status);
    mail.sendVerifyCode.mockClear();

    await register(body).expect(202);
    await register(body).expect(202); // terlalu cepat, tidak dikirim ulang
    expect(mail.sendVerifyCode).toHaveBeenCalledTimes(1);
    const code = sentCode();
    await login(401);
    await verify({ email, password, code: 'SALAH234' }).expect(400);
    await verify({ email, password: 'bukan-saya1', code }).expect(400);

    const prisma = app.get(PrismaService);
    await prisma.pendingRegistration.update({ where: { email }, data: { expiresAt: new Date(0) } });
    await verify({ email, password, code }).expect(400);

    await register(body).expect(202);
    const next = (await verify({ email, password, code: ` ${sentCode().toLowerCase()} ` }).expect(200)).body;
    expect(next.family.name).toBe('Verifku');
    await verify({ email, password, code: sentCode() }).expect(400);
    await login(200);

    // Gagal kirim tidak boleh menahan percobaan berikutnya
    mail.sendVerifyCode.mockRejectedValueOnce(new Error('smtp'));
    await register({ ...body, email: 'gagal@x.id' }).expect(503);
    await signup({ ...body, email: 'gagal@x.id' });
  });

  it('profil: foto, email, dan password', async () => {
    const password = 'rahasia123';
    const s = await signup({ name: 'Profil', email: 'profil@x.id', password, familyName: 'Profilku' });
    const put = (path: string, body: object, as = s) => api().put(`/api/v1/me/${path}`).set(auth(as)).send(body);
    const login = (email: string, pass: string) => api().post('/api/v1/auth/login').send({ email, password: pass });

    const photo = 'data:image/jpeg;base64,/9j/4AAQ';
    const saved = (await put('photo', { photo }).expect(200)).body;
    expect(saved.user.photo).toBe(photo);
    expect(saved.family.members[0].photo).toBe(photo);
    await put('photo', { photo: 'https://contoh.id/a.jpg' }).expect(400);
    expect((await put('photo', { photo: '' }).expect(200)).body.user.photo).toBeNull();

    await put('email', { email: 'baru-profil@x.id', password: 'salah' }).expect(400);
    await put('email', { email: 'AYAH@x.id', password }).expect(409);
    const changed = (await put('email', { email: 'Baru-Profil@x.id', password }).expect(200)).body;
    expect(changed.user.email).toBe('baru-profil@x.id');

    await put('password', { currentPassword: 'salah', newPassword: 'sandibaru123' }).expect(400);
    await put('password', { currentPassword: password, newPassword: 'pendek' }).expect(400);
    const next = (await put('password', { currentPassword: password, newPassword: 'sandibaru123' }).expect(200)).body;
    await api().get('/api/v1/me').set(auth(s)).expect(401);
    await api().get('/api/v1/me').set(auth(next)).expect(200);
    await login('baru-profil@x.id', password).expect(401);
    await login('baru-profil@x.id', 'sandibaru123').expect(200);
  });

  it('lupa password: kode lewat email, sekali pakai, dan bisa kedaluwarsa', async () => {
    const email = 'lupa@x.id';
    const s = await signup({ name: 'Lupa', email, password: 'rahasia123', familyName: 'Lupaku' });
    const forgot = (to: string) => api().post('/api/v1/auth/forgot-password').send({ email: to }).expect(204);
    const reset = (code: string, newPassword = 'sandibaru123') =>
      api().post('/api/v1/auth/reset-password').send({ email, code, newPassword });

    await forgot('tidak-ada@x.id');
    expect(mail.sendResetCode).not.toHaveBeenCalled();
    await forgot('LUPA@x.id');
    await forgot(email); // terlalu cepat, tidak dikirim ulang
    expect(mail.sendResetCode).toHaveBeenCalledTimes(1);
    const [to, code] = mail.sendResetCode.mock.calls[0];
    expect(to).toBe(email);

    await reset('SALAH234').expect(400);
    await reset(code, 'pendek').expect(400);
    const next = (await reset(` ${code.toLowerCase()} `).expect(200)).body;
    await reset(code).expect(400);
    await api().get('/api/v1/me').set(auth(s)).expect(401);
    await api().get('/api/v1/me').set(auth(next)).expect(200);
    await api().post('/api/v1/auth/login').send({ email, password: 'sandibaru123' }).expect(200);

    await forgot(email);
    await app.get(PrismaService).user.update({ where: { email }, data: { resetExpiresAt: new Date(0) } });
    await reset(mail.sendResetCode.mock.calls[1][1]).expect(400);
  });

  it('suami dan istri melihat data yang sama', async () => {
    await api().put('/api/v1/transactions/t1').set(auth(suami)).send(tx).expect(204);
    await api().put('/api/v1/budgets/makan').set(auth(istri)).send({ amount: 1000000 }).expect(204);
    await api().put('/api/v1/transactions/t1').set(auth(istri)).send({ ...tx, amount: 30000 }).expect(204);
    expect(await data(suami)).toEqual({
      transactions: [
        { ...tx, id: 't1', amount: 30000, authorName: 'Ayah', ownerId: '', recipientId: null, recipientName: null },
      ],
      budgets: { makan: 1000000 },
      allowances: {},
      categories: [],
    });
  });

  it('keluarga lain tidak bisa melihat atau menyentuh data', async () => {
    expect(await data(lain)).toEqual({ transactions: [], budgets: {}, allowances: {}, categories: [] });
    await api().delete('/api/v1/transactions/t1').set(auth(lain)).expect(204);
    await api().put('/api/v1/transactions/t1').set(auth(lain)).send({ ...tx, amount: 1 }).expect(204);
    expect((await data(suami)).transactions[0].amount).toBe(30000);
  });

  it('memvalidasi input dan menggabungkan cadangan', async () => {
    const put = (body: object) => api().put('/api/v1/transactions/t2').set(auth(suami)).send(body);
    await put({ ...tx, amount: -1 }).expect(400);
    await put({ ...tx, categoryId: 'gaji' }).expect(400);
    await put({ ...tx, date: '2026-02-31' }).expect(400);
    await put({ ...tx, familyId: 'x' }).expect(400);
    await api().post('/api/v1/data/import').set(auth(istri))
      .send({ transactions: [{ ...tx, id: 'lama', authorName: 'Palsu' }], budgets: {} }).expect(204);
    const result = await data(suami);
    expect(result.transactions).toHaveLength(2);
    expect(result.transactions.find((t: any) => t.id === 'lama').authorName).toBe('Bunda');
  });

  it('jatah hanya oleh pengelola keluarga, dompet pribadi terlindungi', async () => {
    const put = (s: any, id: string, body: object) => api().put(`/api/v1/transactions/${id}`).set(auth(s)).send(body);
    const jatah = { ...tx, categoryId: 'jatah', amount: 500000, recipientId: istri.user.id };
    await put(istri, 'j1', jatah).expect(403);
    await put(suami, 'j1', { ...jatah, recipientId: lain.user.id }).expect(400);
    await put(suami, 'j1', jatah).expect(204);
    await put(istri, 'j1', { ...tx }).expect(403);
    await api().delete('/api/v1/transactions/j1').set(auth(istri)).expect(403);
    await api().put(`/api/v1/allowances/${istri.user.id}`).set(auth(istri)).send({ amount: 9 }).expect(403);
    await api().put(`/api/v1/allowances/${istri.user.id}`).set(auth(suami)).send({ amount: 500000 }).expect(204);

    const jajan = { ...tx, categoryId: 'jajan', ownerId: istri.user.id };
    await put(suami, 'p1', jajan).expect(403);
    await put(istri, 'p1', jajan).expect(204);
    await put(istri, 'p2', { ...jajan, categoryId: 'tagihan' }).expect(400);
    await put(istri, 'p1', { ...tx }).expect(400);
    // Pengelola boleh melihat, tidak boleh mengubah
    expect((await data(suami)).transactions.map((t: any) => t.id)).toContain('p1');
    await put(suami, 'p1', { ...tx }).expect(403);
    await api().delete('/api/v1/transactions/p1').set(auth(suami)).expect(403);

    // Dompet pengelola keluarga tidak terlihat oleh anggota
    await put(suami, 'p3', { ...tx, categoryId: 'jajan', ownerId: suami.user.id }).expect(204);
    const seen = (await data(istri)).transactions.map((t: any) => t.id);
    expect(seen).toContain('p1');
    expect(seen).not.toContain('p3');
    await api().post('/api/v1/data/import').set(auth(istri))
      .send({ transactions: [{ ...jajan, id: 'p3', ownerId: suami.user.id }], budgets: {} }).expect(204);
    await put(istri, 'p3', { ...tx }).expect(403);
    await api().delete('/api/v1/transactions/p3').set(auth(istri)).expect(403);
  });

  it('status anggota dipilih saat gabung dan hanya diubah pengelola keluarga', async () => {
    const url = `/api/v1/family/members/${istri.user.id}/role`;
    await api().put(url).set(auth(istri)).send({ role: 'suami' }).expect(403);
    await api().put(url).set(auth(suami)).send({ role: 'raja' }).expect(400);
    await api().put(`/api/v1/family/members/${lain.user.id}/role`).set(auth(suami)).send({ role: 'anak' }).expect(404);
    const res = await api().put(url).set(auth(suami)).send({ role: 'istri' }).expect(200);
    expect(res.body.family.members.find((m: any) => m.id === istri.user.id).role).toBe('istri');
    const anak = await signup({ name: 'Adik', email: 'adik@x.id', password: 'rahasia123', inviteCode: suami.family.inviteCode, role: 'istri' });
    // Status yang dipilih sendiri saat gabung diabaikan
    expect(anak.family.members.find((m: any) => m.id === anak.user.id).role).toBeNull();
    expect(anak.family.access).toBe(false);
    // Status tidak memberi hak akses tambahan
    await api().put(url).set(auth(anak)).send({ role: 'anak' }).expect(403);
  });

  it('anak hanya melihat dan mencatat dompetnya sendiri', async () => {
    const anak = await signup({ name: 'Kakak', email: 'kakak@x.id', password: 'rahasia123', inviteCode: suami.family.inviteCode });
    const put = (s: any, id: string, body: object) => api().put(`/api/v1/transactions/${id}`).set(auth(s)).send(body);
    await api().put(`/api/v1/family/members/${anak.user.id}/role`).set(auth(suami)).send({ role: 'anak' }).expect(200);
    await put(suami, 'ja', { ...tx, categoryId: 'jatah', recipientId: anak.user.id }).expect(204);
    await api().put(`/api/v1/allowances/${anak.user.id}`).set(auth(suami)).send({ amount: 100 }).expect(204);
    const mine = { ...tx, categoryId: 'jajan', ownerId: anak.user.id };
    await put(anak, 'pa', mine).expect(204);

    const seen = await data(anak);
    expect(seen.transactions.map((t: any) => t.id).sort()).toEqual(['ja', 'pa']);
    expect(seen.budgets).toEqual({});
    expect(seen.allowances).toEqual({ [anak.user.id]: 100 });
    const me = (await api().get('/api/v1/me').set(auth(anak)).expect(200)).body;
    expect(me.family.inviteCode).toBe('');
    expect(me.family.members.map((m: any) => m.name)).toEqual(['Ayah', 'Kakak']);

    await put(anak, 'baru', tx).expect(403);
    await put(anak, 't1', tx).expect(403);
    await api().delete('/api/v1/transactions/t1').set(auth(anak)).expect(403);
    await api().delete('/api/v1/transactions/ja').set(auth(anak)).expect(403);
    await api().put('/api/v1/budgets/makan').set(auth(anak)).send({ amount: 1 }).expect(403);
    await api().post('/api/v1/data/import').set(auth(anak))
      .send({ transactions: [{ ...tx, id: 't1', amount: 1 }], budgets: { makan: 1 } }).expect(204);
    const after = await data(suami);
    expect(after.transactions.find((t: any) => t.id === 't1').amount).toBe(30000);
    expect(after.budgets).toEqual({ makan: 1000000 });
  });

  it('hanya pemilik yang bisa mengeluarkan anggota, akses langsung dicabut', async () => {
    await api().delete(`/api/v1/family/members/${suami.user.id}`).set(auth(istri)).expect(403);
    await api().delete(`/api/v1/family/members/${lain.user.id}`).set(auth(suami)).expect(404);
    const res = await api().delete(`/api/v1/family/members/${istri.user.id}`).set(auth(suami)).expect(200);
    expect(res.body.family.inviteCode).not.toBe(suami.family.inviteCode);
    await api().get('/api/v1/data').set(auth(istri)).expect(403);
    await api().post('/api/v1/family').set(auth(istri)).send({ inviteCode: res.body.family.inviteCode }).expect(201);
    // Gabung lagi = status kosong, belum boleh melihat uang keluarga
    expect((await data(istri)).transactions.map((t: any) => t.id)).not.toContain('t1');
    await api().put(`/api/v1/family/members/${istri.user.id}/role`).set(auth(suami)).send({ role: 'istri' }).expect(200);
    // 2 catatan awal + 2 jatah + 1 pribadi miliknya
    expect((await data(istri)).transactions).toHaveLength(5);
  });

  it('kategori tambahan per keluarga, hanya oleh pengelola, suami, atau istri', async () => {
    const add = (s: any, body: object) => api().post('/api/v1/categories').set(auth(s)).send(body);
    const kurban = (await add(suami, { name: ' Kurban ', icon: '🐐' }).expect(201)).body;
    expect(kurban.name).toBe('Kurban');
    await add(istri, { name: 'Arisan', icon: '🤝' }).expect(201);
    await add(suami, { name: 'kurban', icon: '🐐' }).expect(409);
    await add(suami, { name: 'makan', icon: '🍚' }).expect(409);
    await add(suami, { name: 'x', icon: '🍚' }).expect(400);

    // Suami setara istri; anak tidak boleh
    const role = (value: string) =>
      api().put(`/api/v1/family/members/${istri.user.id}/role`).set(auth(suami)).send({ role: value }).expect(200);
    await role('suami');
    await add(istri, { name: 'Hobi', icon: '🎣' }).expect(201);
    await role('anak');
    await add(istri, { name: 'Mainan', icon: '🧸' }).expect(403);
    await role('istri');

    await api().put('/api/v1/transactions/k1').set(auth(istri)).send({ ...tx, categoryId: kurban.id }).expect(204);
    await api().put(`/api/v1/budgets/${kurban.id}`).set(auth(istri)).send({ amount: 700 }).expect(204);
    expect((await data(suami)).categories.map((c: any) => c.name)).toEqual(['Kurban', 'Arisan', 'Hobi']);

    // Keluarga lain tidak melihat dan tidak bisa memakainya
    expect((await data(lain)).categories).toEqual([]);
    await api().put('/api/v1/transactions/k2').set(auth(lain)).send({ ...tx, categoryId: kurban.id }).expect(400);
    await api().put(`/api/v1/budgets/${kurban.id}`).set(auth(lain)).send({ amount: 1 }).expect(400);
    await api().put('/api/v1/transactions/k3').set(auth(suami)).send({ ...tx, categoryId: 'constructor' }).expect(400);

    // Cadangan membawa kategorinya; nama yang sudah ada disatukan
    const categories = [{ id: 'k-file', name: 'Kurban', icon: '🐐' }, { id: 'k-baru', name: 'Mudik', icon: '🚗' }];
    await api().post('/api/v1/data/import').set(auth(lain)).send({
      categories,
      budgets: { 'k-baru': 5 },
      transactions: [{ ...tx, id: 'm1', categoryId: 'k-baru' }],
    }).expect(204);
    expect((await data(lain)).categories.map((c: any) => c.id)).toEqual(['k-file', 'k-baru']);
    await api().post('/api/v1/data/import').set(auth(suami))
      .send({ categories: [categories[0]], budgets: {}, transactions: [{ ...tx, id: 'm2', categoryId: 'k-file' }] })
      .expect(204);
    expect((await data(suami)).transactions.find((t: any) => t.id === 'm2').categoryId).toBe(kurban.id);
  });

  it('nama anggota hanya diubah pengelola keluarga, penerima jatah ikut berganti', async () => {
    const url = (id: string) => `/api/v1/family/members/${id}/name`;
    await api().put(url(suami.user.id)).set(auth(istri)).send({ name: 'Bukan' }).expect(403);
    await api().put(url(istri.user.id)).set(auth(suami)).send({ name: ' x ' }).expect(400);
    await api().put(url(lain.user.id)).set(auth(suami)).send({ name: 'Ganti' }).expect(404);
    const res = await api().put(url(istri.user.id)).set(auth(suami)).send({ name: ' Ibu Sari ' }).expect(200);
    expect(res.body.family.members.find((m: any) => m.id === istri.user.id).name).toBe('Ibu Sari');
    expect((await data(suami)).transactions.find((t: any) => t.id === 'j1').recipientName).toBe('Ibu Sari');
    const own = await api().put(url(suami.user.id)).set(auth(suami)).send({ name: 'Bapak' }).expect(200);
    expect(own.body.user.name).toBe('Bapak');
    // Nama pencatat pada catatan lama ikut berganti
    expect((await data(suami)).transactions.find((t: any) => t.id === 'j1').authorName).toBe('Bapak');
  });

  it('langganan: masa coba, hanya baca saat habis, lalu aktif lagi setelah lunas', async () => {
    const s = await signup({ name: 'Bayar', email: 'bayar@x.id', password: 'rahasia123', familyName: 'Bayarku' });
    const prisma = app.get(PrismaService);
    const midtrans = app.get(MidtransService);
    const create = jest.spyOn(midtrans, 'createTransaction').mockResolvedValue('https://bayar.test/snap');
    const status = jest.spyOn(midtrans, 'getStatus').mockResolvedValue({ status_code: '404' });
    const days = (date: string) => Math.round((Date.parse(date) - Date.now()) / 86_400_000);
    const sub = async () => (await api().get('/api/v1/me').set(auth(s)).expect(200)).body.family.subscription;
    const put = (id: string) => api().put(`/api/v1/transactions/${id}`).set(auth(s)).send(tx);
    const post = (path: string) => api().post(`/api/v1/billing/${path}`).set(auth(s));

    expect(s.family.subscription).toMatchObject({ active: true, trial: true, price: 10000 });
    expect(days(s.family.subscription.activeUntil)).toBe(30);
    await put('s1').expect(204);

    await prisma.family.updateMany({ where: { name: 'Bayarku' }, data: { activeUntil: new Date(0) } });
    expect((await sub()).active).toBe(false);
    await put('s2').expect(402);

    // Langganan dimatikan: tidak ada yang terkunci dan tidak ada tagihan baru
    process.env.SUBSCRIPTION_ENABLED = 'false';
    try {
      expect(await sub()).toBeUndefined();
      await put('s1').expect(204);
      await post('checkout').expect(503);
      expect(create).not.toHaveBeenCalled();
    } finally {
      process.env.SUBSCRIPTION_ENABLED = 'true';
    }
    expect((await sub()).active).toBe(false);

    await api().delete('/api/v1/transactions/s1').set(auth(s)).expect(402);
    await api().put('/api/v1/budgets/makan').set(auth(s)).send({ amount: 1 }).expect(402);
    await api().post('/api/v1/data/import').set(auth(s)).send({ transactions: [], budgets: {} }).expect(402);
    expect((await data(s)).transactions).toHaveLength(1);

    expect((await post('checkout').expect(201)).body.redirectUrl).toBe('https://bayar.test/snap');
    const { orderId } = create.mock.calls[0][0];
    const notify = (signature?: string) => {
      const body = { order_id: orderId, status_code: '200', gross_amount: '10000.00' };
      const signature_key =
        signature ?? createHash('sha512').update(`${orderId}20010000.00kunci-test`).digest('hex');
      // Isi status di notifikasi tidak dipercaya
      return api().post('/api/v1/billing/notification').send({ ...body, signature_key, transaction_status: 'settlement' });
    };

    await notify('palsu').expect(403);
    await notify().expect(200);
    expect((await sub()).active).toBe(false);

    status.mockResolvedValue({ status_code: '200', transaction_status: 'settlement', gross_amount: '1.00' });
    await notify().expect(200);
    expect((await sub()).active).toBe(false);

    status.mockResolvedValue({ status_code: '200', transaction_status: 'settlement', gross_amount: '10000.00' });
    await Promise.all([notify().expect(200), notify().expect(200), post('sync').expect(200)]);
    expect(await sub()).toMatchObject({ active: true, trial: false });
    expect(days((await sub()).activeUntil)).toBe(30);
    await put('s2').expect(204);

    // Perpanjang lebih awal menambah sisa; status diambil lewat sync
    await post('checkout').expect(201);
    expect((await post('sync').expect(200)).body).toEqual({ status: 'paid' });
    expect(days((await sub()).activeUntil)).toBe(60);

    status.mockResolvedValue({ status_code: '200', transaction_status: 'refund', gross_amount: '10000.00' });
    await notify().expect(200);
    await notify().expect(200);
    expect(days((await sub()).activeUntil)).toBe(30);

    create.mockRejectedValueOnce(new Error('midtrans'));
    await post('checkout').expect(503);
    expect(await prisma.payment.count()).toBe(2);
  });
});
