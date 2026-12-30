-- ID pencatat, supaya ganti nama ikut memperbarui catatan lama
ALTER TABLE `Transaction` ADD COLUMN `authorId` VARCHAR(36) NULL;

-- Catatan lama dicocokkan lewat nama, hanya bila namanya unik dalam keluarga
UPDATE `Transaction` t
JOIN (
    SELECT `familyId`, `name`, MIN(`id`) AS `id`
    FROM `User`
    WHERE `familyId` IS NOT NULL
    GROUP BY `familyId`, `name`
    HAVING COUNT(*) = 1
) u ON u.`familyId` = t.`familyId` AND u.`name` = t.`authorName`
SET t.`authorId` = u.`id`, t.`updatedAt` = t.`updatedAt`;
