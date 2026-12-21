import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  type CurrencyCode,
  type ItemCondition,
  type JumpType,
  type PaginatedResponse,
  type PlatformCode,
  type ProductDetailDto,
  type ProductSummaryDto,
  SortOrder,
  type ToyCategory,
} from '@toy-price/api-types';
import { calculatePremiumRate, DEFAULT_PAGE_SIZE } from '@toy-price/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import type { SearchProductsDto } from './dto/search-products.dto';

const SEARCH_CACHE_TTL_SECONDS = 300;

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
  ) {}

  async search(query: SearchProductsDto): Promise<PaginatedResponse<ProductSummaryDto>> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const sort = query.sort ?? SortOrder.RELEVANCE;
    const cacheKey = `products:search:${JSON.stringify({ ...query, page, pageSize, sort })}`;

    const cached = await this.redisService.getJson<PaginatedResponse<ProductSummaryDto>>(cacheKey);
    if (cached) return cached;

    const where: Prisma.ToyProductWhereInput = {};

    if (query.category) {
      where.category = query.category;
    }
    if (query.brandId) {
      where.brandId = query.brandId;
    }
    if (query.keyword?.trim()) {
      const kw = query.keyword.trim();
      where.OR = [
        { name: { contains: kw } },
        { series: { contains: kw } },
        { modelCode: { contains: kw } },
        { barcode: { equals: kw } },
      ];
    }

    if (query.platform || query.minPriceCents !== undefined || query.maxPriceCents !== undefined) {
      where.listings = {
        some: {
          ...(query.platform ? { platform: query.platform } : {}),
          ...(query.minPriceCents !== undefined || query.maxPriceCents !== undefined
            ? {
                cnyPriceCents: {
                  ...(query.minPriceCents !== undefined ? { gte: query.minPriceCents } : {}),
                  ...(query.maxPriceCents !== undefined ? { lte: query.maxPriceCents } : {}),
                },
              }
            : {}),
        },
      };
    }

    const [total, records] = await Promise.all([
      this.prisma.toyProduct.count({ where }),
      this.prisma.toyProduct.findMany({
        where,
        include: {
          brand: true,
          listings: {
            where: { inStock: true },
            orderBy: { cnyPriceCents: 'asc' },
          },
        },
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const items: ProductSummaryDto[] = records.map((record) => {
      const lowestListing = record.listings[0];
      const lowestCnyPriceCents = lowestListing?.cnyPriceCents;
      const premiumRatePercent =
        lowestCnyPriceCents !== undefined
          ? calculatePremiumRate(lowestCnyPriceCents, record.officialPriceCents)
          : null;

      return {
        id: record.id,
        name: record.name,
        ...(record.series ? { series: record.series } : {}),
        ...(record.modelCode ? { modelCode: record.modelCode } : {}),
        brandName: record.brand.nameZh,
        category: record.category as ToyCategory,
        coverUrl: record.coverUrl,
        ...(record.officialPriceCents !== null
          ? { officialPriceCents: record.officialPriceCents }
          : {}),
        ...(lowestCnyPriceCents !== undefined ? { lowestCnyPriceCents } : {}),
        premiumRatePercent,
        offerCount: record.listings.length,
      };
    });

    this.applySort(items, sort);

    const response: PaginatedResponse<ProductSummaryDto> = {
      items,
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
    };

    await this.redisService.setJson(cacheKey, response, SEARCH_CACHE_TTL_SECONDS);
    return response;
  }

  async getDetail(id: string, userId?: string): Promise<ProductDetailDto> {
    const product = await this.prisma.toyProduct.findUnique({
      where: { id },
      include: {
        brand: true,
        listings: {
          orderBy: { cnyPriceCents: 'asc' },
        },
        priceSnapshots: {
          orderBy: { snapshotDate: 'asc' },
          take: 120,
        },
      },
    });

    if (!product) {
      throw new NotFoundException(`Product ${id} not found`);
    }

    const lowestInStock = product.listings.find((l) => l.inStock) ?? product.listings[0];
    const lowestCnyPriceCents = lowestInStock?.cnyPriceCents;
    const premiumRatePercent =
      lowestCnyPriceCents !== undefined
        ? calculatePremiumRate(lowestCnyPriceCents, product.officialPriceCents)
        : null;

    let isFavorited = false;
    if (userId) {
      const favorite = await this.prisma.favorite.findUnique({
        where: {
          userId_productId: {
            userId,
            productId: id,
          },
        },
      });
      isFavorited = Boolean(favorite);
    }

    return {
      id: product.id,
      name: product.name,
      ...(product.series ? { series: product.series } : {}),
      ...(product.modelCode ? { modelCode: product.modelCode } : {}),
      brandName: product.brand.nameZh,
      category: product.category as ToyCategory,
      coverUrl: product.coverUrl,
      ...(product.barcode ? { barcode: product.barcode } : {}),
      ...(product.releaseDate ? { releaseDate: product.releaseDate.toISOString().slice(0, 10) } : {}),
      ...(product.officialCurrency
        ? { officialCurrency: product.officialCurrency as CurrencyCode }
        : {}),
      ...(product.officialOriginalAmount !== null
        ? { officialOriginalAmount: product.officialOriginalAmount }
        : {}),
      ...(product.officialPriceCents !== null
        ? { officialPriceCents: product.officialPriceCents }
        : {}),
      ...(lowestCnyPriceCents !== undefined ? { lowestCnyPriceCents } : {}),
      premiumRatePercent,
      offerCount: product.listings.length,
      offers: product.listings.map((listing) => ({
        id: listing.id,
        platform: listing.platform as PlatformCode,
        externalItemId: listing.externalItemId,
        title: listing.title,
        ...(listing.shopName ? { shopName: listing.shopName } : {}),
        condition: listing.condition as ItemCondition,
        currency: listing.currency as CurrencyCode,
        originalPriceAmount: listing.originalPriceAmount,
        cnyPriceCents: listing.cnyPriceCents,
        inStock: listing.inStock,
        jumpType: listing.jumpType as JumpType,
        jumpPayload: listing.jumpPayload,
        updatedAt: listing.lastSyncedAt.toISOString(),
      })),
      priceHistory: product.priceSnapshots.map((snap) => ({
        date: snap.snapshotDate.toISOString().slice(0, 10),
        platform: snap.platform as PlatformCode,
        cnyPriceCents: snap.cnyPriceCents,
      })),
      isFavorited,
    };
  }

  private applySort(items: ProductSummaryDto[], sort: SortOrder): void {
    switch (sort) {
      case SortOrder.PRICE_ASC:
        items.sort(
          (a, b) =>
            (a.lowestCnyPriceCents ?? Number.MAX_SAFE_INTEGER) -
            (b.lowestCnyPriceCents ?? Number.MAX_SAFE_INTEGER),
        );
        break;
      case SortOrder.PRICE_DESC:
        items.sort((a, b) => (b.lowestCnyPriceCents ?? -1) - (a.lowestCnyPriceCents ?? -1));
        break;
      case SortOrder.DISCOUNT_DESC:
        items.sort(
          (a, b) =>
            (a.premiumRatePercent ?? Number.MAX_SAFE_INTEGER) -
            (b.premiumRatePercent ?? Number.MAX_SAFE_INTEGER),
        );
        break;
      case SortOrder.RELEVANCE:
      default:
        break;
    }
  }
}
