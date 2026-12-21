import { Injectable, NotFoundException } from '@nestjs/common';
import type { PriceAlertDto, ProductSummaryDto, ToyCategory } from '@toy-price/api-types';
import { calculatePremiumRate } from '@toy-price/shared';
import { PrismaService } from '../prisma/prisma.service';
import type { CreatePriceAlertDto } from './dto/price-alert.dto';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async listFavorites(userId: string): Promise<ProductSummaryDto[]> {
    const favorites = await this.prisma.favorite.findMany({
      where: { userId },
      include: {
        product: {
          include: {
            brand: true,
            listings: {
              where: { inStock: true },
              orderBy: { cnyPriceCents: 'asc' },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return favorites.map(({ product }) => {
      const lowestCnyPriceCents = product.listings[0]?.cnyPriceCents;
      return {
        id: product.id,
        name: product.name,
        ...(product.series ? { series: product.series } : {}),
        ...(product.modelCode ? { modelCode: product.modelCode } : {}),
        brandName: product.brand.nameZh,
        category: product.category as ToyCategory,
        coverUrl: product.coverUrl,
        ...(product.officialPriceCents !== null
          ? { officialPriceCents: product.officialPriceCents }
          : {}),
        ...(lowestCnyPriceCents !== undefined ? { lowestCnyPriceCents } : {}),
        premiumRatePercent:
          lowestCnyPriceCents !== undefined
            ? calculatePremiumRate(lowestCnyPriceCents, product.officialPriceCents)
            : null,
        offerCount: product.listings.length,
      };
    });
  }

  async addFavorite(userId: string, productId: string): Promise<{ favorited: true }> {
    const product = await this.prisma.toyProduct.findUnique({ where: { id: productId } });
    if (!product) {
      throw new NotFoundException(`Product ${productId} not found`);
    }

    await this.prisma.favorite.upsert({
      where: { userId_productId: { userId, productId } },
      update: {},
      create: { userId, productId },
    });

    return { favorited: true };
  }

  async removeFavorite(userId: string, productId: string): Promise<{ favorited: false }> {
    await this.prisma.favorite.deleteMany({
      where: { userId, productId },
    });
    return { favorited: false };
  }

  async listPriceAlerts(userId: string): Promise<PriceAlertDto[]> {
    const alerts = await this.prisma.priceAlert.findMany({
      where: { userId },
      include: { product: true },
      orderBy: { createdAt: 'desc' },
    });

    return alerts.map((alert) => ({
      id: alert.id,
      productId: alert.productId,
      productName: alert.product.name,
      targetCnyPriceCents: alert.targetCnyPriceCents,
      enabled: alert.enabled,
      createdAt: alert.createdAt.toISOString(),
    }));
  }

  async upsertPriceAlert(userId: string, dto: CreatePriceAlertDto): Promise<PriceAlertDto> {
    const product = await this.prisma.toyProduct.findUnique({ where: { id: dto.productId } });
    if (!product) {
      throw new NotFoundException(`Product ${dto.productId} not found`);
    }

    const alert = await this.prisma.priceAlert.upsert({
      where: { userId_productId: { userId, productId: dto.productId } },
      update: {
        targetCnyPriceCents: dto.targetCnyPriceCents,
        enabled: true,
      },
      create: {
        userId,
        productId: dto.productId,
        targetCnyPriceCents: dto.targetCnyPriceCents,
        enabled: true,
      },
    });

    return {
      id: alert.id,
      productId: alert.productId,
      productName: product.name,
      targetCnyPriceCents: alert.targetCnyPriceCents,
      enabled: alert.enabled,
      createdAt: alert.createdAt.toISOString(),
    };
  }

  async deletePriceAlert(userId: string, alertId: string): Promise<{ deleted: true }> {
    await this.prisma.priceAlert.deleteMany({
      where: { id: alertId, userId },
    });
    return { deleted: true };
  }
}
