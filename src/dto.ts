import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export const MAX_AMOUNT = 9_999_999_999_999;

/** Harus sama dengan CATEGORIES di frontend */
type Rule = { type: 'income' | 'expense'; wallets: ('family' | 'personal')[] };
const both = (type: Rule['type']): Rule => ({ type, wallets: ['family', 'personal'] });
const family = (type: Rule['type']): Rule => ({ type, wallets: ['family'] });
const personal = (type: Rule['type']): Rule => ({ type, wallets: ['personal'] });

export const ALLOWANCE = 'jatah';

export const CATEGORY_RULES: Record<string, Rule> = {
  gaji: both('income'),
  usaha: both('income'),
  bonus: both('income'),
  'masuk-lain': both('income'),
  [ALLOWANCE]: family('expense'),
  jajan: personal('expense'),
  perawatan: personal('expense'),
  makan: both('expense'),
  belanja: both('expense'),
  tagihan: family('expense'),
  pulsa: both('expense'),
  transport: both('expense'),
  sekolah: family('expense'),
  kesehatan: both('expense'),
  cicilan: family('expense'),
  sedekah: both('expense'),
  tabungan: both('expense'),
  hiburan: both('expense'),
  'keluar-lain': both('expense'),
};

/** Kategori tambahan selalu pengeluaran uang keluarga */
export const CUSTOM_RULE: Rule = family('expense');

/** Nama kategori pengeluaran keluarga bawaan, tidak boleh dipakai ulang */
export const CATEGORY_NAMES = [
  'Jatah Anggota', 'Makan', 'Belanja', 'Listrik & Air', 'Pulsa & Internet', 'Transportasi', 'Sekolah Anak',
  'Kesehatan', 'Cicilan', 'Sedekah', 'Tabungan', 'Hiburan', 'Lainnya',
];

const Trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
const Email = () =>
  Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value));

export const ROLES = ['suami', 'istri', 'anak', 'lainnya'];

export class RoleDto {
  @IsIn(ROLES)
  role: string;
}

export class NameDto {
  @Trim() @IsString() @MinLength(2) @MaxLength(60)
  name: string;
}

/** Isi salah satu: buat keluarga baru, atau gabung dengan kode */
export class FamilyDto {
  @IsOptional() @Trim() @IsString() @MinLength(2) @MaxLength(60)
  familyName?: string;

  @IsOptional() @Trim() @IsString() @MaxLength(12)
  inviteCode?: string;

  @IsOptional() @IsIn(ROLES)
  role?: string;
}

export class RegisterDto extends FamilyDto {
  @Trim() @IsString() @MinLength(2) @MaxLength(60)
  name: string;

  @Email() @IsEmail() @MaxLength(150)
  email: string;

  // bcrypt hanya membaca 72 byte pertama
  @IsString() @MinLength(8) @MaxLength(72)
  password: string;
}

export class VerifyEmailDto {
  @Email() @IsEmail() @MaxLength(150)
  email: string;

  /** Memastikan yang memasukkan kode adalah yang mendaftar */
  @IsString() @MaxLength(72)
  password: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : value))
  @IsString() @MaxLength(12)
  code: string;
}

export class LoginDto {
  @Email() @IsEmail()
  email: string;

  @IsString() @MaxLength(72)
  password: string;
}

export class PhotoDto {
  /** '' = hapus foto */
  @IsString() @MaxLength(100_000) @Matches(/^(data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2})?$/)
  photo: string;
}

export class EmailDto {
  @Email() @IsEmail() @MaxLength(150)
  email: string;

  @IsString() @MaxLength(72)
  password: string;
}

export class PasswordDto {
  @IsString() @MaxLength(72)
  currentPassword: string;

  @IsString() @MinLength(8) @MaxLength(72)
  newPassword: string;
}

export class ForgotPasswordDto {
  @Email() @IsEmail() @MaxLength(150)
  email: string;
}

export class ResetPasswordDto extends ForgotPasswordDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : value))
  @IsString() @MaxLength(12)
  code: string;

  @IsString() @MinLength(8) @MaxLength(72)
  newPassword: string;
}

export class TransactionDto {
  @IsIn(['income', 'expense'])
  type: 'income' | 'expense';

  @IsInt() @Min(1) @Max(MAX_AMOUNT)
  amount: number;

  /** Bawaan atau tambahan keluarga; diperiksa di controller */
  @IsString() @MaxLength(32)
  categoryId: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true })
  date: string;

  @Trim() @IsString() @MaxLength(1000)
  note: string;

  /** '' atau kosong = dompet keluarga */
  @IsOptional() @IsString() @MaxLength(36)
  ownerId?: string;

  @IsOptional() @IsString() @MaxLength(36)
  recipientId?: string | null;
}

export class ImportTransactionDto extends TransactionDto {
  @Matches(/^[A-Za-z0-9-]{1,64}$/)
  id: string;

  /** Diabaikan server, hanya agar file cadangan bisa diunggah apa adanya */
  @IsOptional() @IsString()
  authorName?: string;

  @IsOptional() @IsString()
  recipientName?: string | null;
}

export const MAX_CATEGORIES = 30;

export class CategoryDto {
  @Trim() @IsString() @MinLength(2) @MaxLength(30)
  name: string;

  @IsString() @MinLength(1) @MaxLength(16)
  icon: string;
}

export class ImportCategoryDto extends CategoryDto {
  @Matches(/^k-[a-z0-9]{1,30}$/)
  id: string;
}

export class ImportDto {
  @IsArray() @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => ImportTransactionDto)
  transactions: ImportTransactionDto[];

  @IsObject()
  budgets: Record<string, number>;

  @IsOptional() @IsArray() @ArrayMaxSize(MAX_CATEGORIES) @ValidateNested({ each: true }) @Type(() => ImportCategoryDto)
  categories?: ImportCategoryDto[];

  /** Ada di file cadangan; jatah bulanan tidak dipulihkan dari file */
  @IsOptional() @IsObject()
  allowances?: Record<string, number>;
}

export class BudgetDto {
  /** 0 = hapus anggaran */
  @IsInt() @Min(0) @Max(MAX_AMOUNT)
  amount: number;
}
