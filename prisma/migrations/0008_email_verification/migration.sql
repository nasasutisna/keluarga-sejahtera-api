-- Pendaftaran yang menunggu verifikasi email
CREATE TABLE `PendingRegistration` (
    `email` VARCHAR(191) NOT NULL,
    `name` VARCHAR(60) NOT NULL,
    `passwordHash` VARCHAR(191) NOT NULL,
    `familyName` VARCHAR(60) NULL,
    `inviteCode` VARCHAR(12) NULL,
    `role` VARCHAR(10) NULL,
    `codeHash` CHAR(64) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`email`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
