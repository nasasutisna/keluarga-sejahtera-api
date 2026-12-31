-- Langganan per keluarga
ALTER TABLE `Family` ADD COLUMN `activeUntil` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- Keluarga yang sudah ada mendapat masa coba 30 hari sejak fitur ini aktif
UPDATE `Family` SET `activeUntil` = UTC_TIMESTAMP(3) + INTERVAL 30 DAY;

CREATE TABLE `Payment` (
    `orderId` VARCHAR(50) NOT NULL,
    `familyId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(36) NOT NULL,
    `amount` INTEGER NOT NULL,
    `status` ENUM('pending', 'paid', 'failed', 'refunded') NOT NULL DEFAULT 'pending',
    `paidAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Payment_familyId_status_idx`(`familyId`, `status`),
    PRIMARY KEY (`orderId`),
    CONSTRAINT `Payment_familyId_fkey` FOREIGN KEY (`familyId`) REFERENCES `Family`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
