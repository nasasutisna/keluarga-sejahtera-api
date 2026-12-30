import { join } from 'node:path';

const BRAND = 'Keluarga Sejahtera';
const PRIMARY = '#14524a';

/** Logo dilampirkan di email (cid) supaya tampil tanpa mengambil gambar dari server */
const LOGO = { filename: 'logo.png', path: join(__dirname, 'assets', 'logo.png'), cid: 'logo' };

interface Content {
  subject: string;
  title: string;
  codeLabel: string;
  intro: string;
  ignore: string;
}

export const resetCodeMail = (code: string, minutes: number) =>
  codeMail(code, minutes, {
    subject: `Kode reset password ${BRAND}`,
    title: 'Reset password',
    codeLabel: 'Kode reset password Anda',
    intro: 'Masukkan kode berikut di aplikasi untuk membuat password baru.',
    ignore: 'Abaikan email ini bila Anda tidak meminta reset password; password Anda tidak berubah.',
  });

export const verifyCodeMail = (code: string, minutes: number) =>
  codeMail(code, minutes, {
    subject: `Verifikasi email ${BRAND}`,
    title: 'Verifikasi email',
    codeLabel: 'Kode verifikasi Anda',
    intro: 'Masukkan kode berikut di aplikasi untuk menyelesaikan pendaftaran.',
    ignore: 'Abaikan email ini bila Anda tidak mendaftar; akun tidak akan dibuat.',
  });

function codeMail(code: string, minutes: number, { subject, title, codeLabel, intro, ignore }: Content) {
  return {
    subject,
    attachments: [LOGO],
    text: [
      BRAND,
      '',
      `${codeLabel}: ${code}`,
      '',
      `Masukkan kode ini di aplikasi. Berlaku ${minutes} menit.`,
      ignore,
    ].join('\n'),
    // Tata letak tabel dan style inline agar konsisten di berbagai aplikasi email
    html: `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#f2f5f4;font-family:Arial,Helvetica,sans-serif;color:#1f2d2a;">
<div style="display:none;max-height:0;overflow:hidden;">${codeLabel} berlaku ${minutes} menit.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f2f5f4;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:#ffffff;border-radius:16px;overflow:hidden;">
<tr><td align="center" style="padding:24px 24px 20px;border-top:6px solid ${PRIMARY};">
<img src="cid:${LOGO.cid}" width="96" height="96" alt="Logo ${BRAND}" style="display:block;border:0;">
<div style="font-size:20px;font-weight:bold;color:${PRIMARY};">${BRAND}</div>
</td></tr>
<tr><td style="padding:0 32px 32px;font-size:15px;line-height:1.6;text-align:center;">
<h1 style="margin:0 0 8px;font-size:18px;">${title}</h1>
<p style="margin:0 0 20px;">${intro}</p>
<div style="background-color:#eaf2f0;border-radius:12px;padding:16px;font-size:32px;font-weight:bold;letter-spacing:8px;color:${PRIMARY};">${code}</div>
<p style="margin:16px 0 0;">Kode ini berlaku <strong>${minutes} menit</strong>.</p>
<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e3e9e7;font-size:13px;color:#6b7a76;">${ignore} Jangan berikan kode ini kepada siapa pun.</p>
</td></tr>
</table>
<p style="margin:16px 0 0;font-size:12px;color:#8a9793;">Email otomatis dari ${BRAND}</p>
</td></tr>
</table>
</body>
</html>`,
  };
}
