-- Kode reset untuk lupa password
ALTER TABLE `User`
    ADD COLUMN `resetCodeHash` CHAR(64) NULL,
    ADD COLUMN `resetExpiresAt` DATETIME(3) NULL;
