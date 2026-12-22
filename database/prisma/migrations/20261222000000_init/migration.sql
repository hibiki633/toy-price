-- CreateTable
CREATE TABLE `Brand` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `nameZh` VARCHAR(100) NOT NULL,
    `logoUrl` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Brand_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ToyProduct` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `aliases` JSON NULL,
    `category` ENUM('GUNDAM', 'BLIND_BOX') NOT NULL,
    `brandId` VARCHAR(191) NOT NULL,
    `series` VARCHAR(100) NULL,
    `modelCode` VARCHAR(100) NULL,
    `barcode` VARCHAR(64) NULL,
    `coverUrl` VARCHAR(500) NOT NULL,
    `releaseDate` DATETIME(3) NULL,
    `officialCurrency` ENUM('CNY', 'JPY') NULL,
    `officialOriginalAmount` INTEGER NULL,
    `officialPriceCents` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ToyProduct_barcode_key`(`barcode`),
    INDEX `ToyProduct_category_brandId_idx`(`category`, `brandId`),
    INDEX `ToyProduct_name_idx`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PlatformListing` (
    `id` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `platform` ENUM('TAOBAO', 'PINDUODUO', 'XIANYU', 'SURUGAYA') NOT NULL,
    `externalItemId` VARCHAR(128) NOT NULL,
    `title` VARCHAR(300) NOT NULL,
    `shopName` VARCHAR(150) NULL,
    `condition` ENUM('NEW', 'OPENED', 'USED') NOT NULL DEFAULT 'NEW',
    `currency` ENUM('CNY', 'JPY') NOT NULL DEFAULT 'CNY',
    `originalPriceAmount` INTEGER NOT NULL,
    `cnyPriceCents` INTEGER NOT NULL,
    `inStock` BOOLEAN NOT NULL DEFAULT true,
    `jumpType` ENUM('MINI_PROGRAM', 'COPY_CODE', 'H5_LINK') NOT NULL,
    `jumpPayload` TEXT NOT NULL,
    `lastSyncedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `PlatformListing_productId_cnyPriceCents_idx`(`productId`, `cnyPriceCents`),
    UNIQUE INDEX `PlatformListing_platform_externalItemId_key`(`platform`, `externalItemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PriceSnapshot` (
    `id` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `platform` ENUM('TAOBAO', 'PINDUODUO', 'XIANYU', 'SURUGAYA') NOT NULL,
    `cnyPriceCents` INTEGER NOT NULL,
    `snapshotDate` DATE NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `PriceSnapshot_productId_snapshotDate_idx`(`productId`, `snapshotDate`),
    UNIQUE INDEX `PriceSnapshot_productId_platform_snapshotDate_key`(`productId`, `platform`, `snapshotDate`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `User` (
    `id` VARCHAR(191) NOT NULL,
    `openId` VARCHAR(128) NOT NULL,
    `unionId` VARCHAR(128) NULL,
    `nickname` VARCHAR(100) NULL,
    `avatarUrl` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `User_openId_key`(`openId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Favorite` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Favorite_userId_productId_key`(`userId`, `productId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PriceAlert` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `targetCnyPriceCents` INTEGER NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `lastNotifiedAt` DATETIME(3) NULL,
    `lastNotifiedPriceCents` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PriceAlert_userId_productId_key`(`userId`, `productId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ToyProduct` ADD CONSTRAINT `ToyProduct_brandId_fkey` FOREIGN KEY (`brandId`) REFERENCES `Brand`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PlatformListing` ADD CONSTRAINT `PlatformListing_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `ToyProduct`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PriceSnapshot` ADD CONSTRAINT `PriceSnapshot_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `ToyProduct`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Favorite` ADD CONSTRAINT `Favorite_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Favorite` ADD CONSTRAINT `Favorite_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `ToyProduct`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PriceAlert` ADD CONSTRAINT `PriceAlert_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PriceAlert` ADD CONSTRAINT `PriceAlert_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `ToyProduct`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
