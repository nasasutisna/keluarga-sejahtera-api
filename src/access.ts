/**
 * Siapa yang boleh melihat & mencatat uang keluarga: pengelola keluarga, atau anggota
 * yang statusnya ditetapkan pengelola keluarga sebagai suami/istri. Selain itu (anak,
 * lainnya, belum diatur) hanya dompet sendiri.
 */
export function hasFamilyAccess(user: { id: string; role: string | null }, headId: string) {
  return user.id === headId || user.role === 'suami' || user.role === 'istri';
}
