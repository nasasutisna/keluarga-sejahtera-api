-- CreateTable
CREATE TABLE `Category` (
    `familyId` VARCHAR(191) NOT NULL,
    `id` VARCHAR(32) NOT NULL,
    `name` VARCHAR(30) NOT NULL,
    `icon` VARCHAR(16) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Category_familyId_name_key`(`familyId`, `name`),
    PRIMARY KEY (`familyId`, `id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Category` ADD CONSTRAINT `Category_familyId_fkey` FOREIGN KEY (`familyId`) REFERENCES `Family`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
