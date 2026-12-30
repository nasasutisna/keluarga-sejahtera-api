-- AlterTable
ALTER TABLE `Transaction` ADD COLUMN `ownerId` VARCHAR(36) NOT NULL DEFAULT '',
    ADD COLUMN `recipientId` VARCHAR(36) NULL,
    ADD COLUMN `recipientName` VARCHAR(60) NULL;

-- CreateTable
CREATE TABLE `Allowance` (
    `familyId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(36) NOT NULL,
    `amount` BIGINT NOT NULL,

    PRIMARY KEY (`familyId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Allowance` ADD CONSTRAINT `Allowance_familyId_fkey` FOREIGN KEY (`familyId`) REFERENCES `Family`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

