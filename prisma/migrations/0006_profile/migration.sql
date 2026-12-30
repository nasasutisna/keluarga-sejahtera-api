-- Foto profil dan pencabutan token saat ganti password
ALTER TABLE `User`
    ADD COLUMN `photo` MEDIUMTEXT NULL,
    ADD COLUMN `tokenVersion` INTEGER NOT NULL DEFAULT 0;
