/**
 * Siapa yang boleh melihat & mencatat uang keluarga: kepala keluarga, atau anggota
 * yang statusnya ditetapkan kepala keluarga sebagai suami/istri. Selain itu (anak,
 * lainnya, belum diatur) hanya dompet sendiri.
 */
export function hasFamilyAccess(user: { id: string; role: string | null }, headId: string) {
  return user.id === headId || user.role === 'suami' || user.role === 'istri';
}

/** Kategori keluarga hanya ditambah oleh kepala keluarga atau istri */
export function canAddCategory(user: { id: string; role: string | null }, headId: string) {
  return user.id === headId || user.role === 'istri';
}
