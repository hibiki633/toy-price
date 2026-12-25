import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  type CurrencyCode,
  type ItemCondition,
  JumpType,
  type OfferJumpDto,
  type PaginatedResponse,
  PlatformCode,
  type ProductDetailDto,
  type ProductSummaryDto,
  SortOrder,
  type ToyCategory,
} from '@toy-price/api-types';
import { calculatePremiumRate, DEFAULT_PAGE_SIZE } from '@toy-price/shared';
import { AdaptersService } from '../adapters/adapters.service';
import type { OfferPromotionJump } from '../adapters/platform-adapter.interface';
import {
  extractTaobaoPromotionUrl,
  extractTaobaoStableItemId,
  normalizeTaobaoJumpUrl,
} from '../adapters/taobao.adapter';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import type { SearchProductsDto } from './dto/search-products.dto';

const SEARCH_CACHE_TTL_SECONDS = 300;
const PDD_OFFER_JUMP_CACHE_PREFIX = 'offer:jump:pdd:';
const TAOBAO_OFFER_JUMP_CACHE_PREFIX = 'offer:jump:taobao:';
const OFFER_JUMP_TTL_SECONDS = 1800;

/** 仅允许合法的 http(s):// 外部链接作为可复制的降级兜底 URL */
function normalizeHttpFallbackUrl(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    return trimmed;
  } catch {
    return undefined;
  }
}

/** 线别简称到正式名称的整词同义词展开映射（仅用于 name/series contains，不放宽 modelCode/barcode） */
const SEARCH_GRADE_SYNONYMS: ReadonlyMap<string, readonly string[]> = new Map([
  ['mb', Object.freeze(['METAL BUILD'])],
  ['mr', Object.freeze(['METAL ROBOT魂', 'METAL ROBOT SPIRITS'])],
  ['mr魂', Object.freeze(['METAL ROBOT魂', 'METAL ROBOT SPIRITS'])],
  ['robot魂', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['soc', Object.freeze(['超合金魂', 'SOUL OF CHOGOKIN'])],
  ['gffmc', Object.freeze(['GFFMC', 'METAL COMPOSITE'])],
]);

/** 根据规范化后的整词关键词展开线别简称同义词列表（仅整词匹配，仅用于 name/series contains） */
export function expandSearchGradeAliases(keyword: string): readonly string[] {
  if (typeof keyword !== 'string') return [];
  const normalized = keyword.trim().toLowerCase();
  if (!normalized) return [];
  return SEARCH_GRADE_SYNONYMS.get(normalized) ?? [];
}

type ProductSummaryRecord = Prisma.ToyProductGetPayload<{
  include: {
    brand: true;
    listings: true;
  };
}>;

export interface SearchSortCandidate {
  id: string;
  officialPriceCents: number | null;
  updatedAt: Date;
  lowestCnyPriceCents?: number;
}

/** 构造规范化的搜索缓存 Key（固定字段顺序并去除关键词首尾空白） */
export function buildSearchCacheKey(
  query: SearchProductsDto,
  page: number,
  pageSize: number,
  sort: SortOrder,
): string {
  const normalizedPayload = {
    keyword: query.keyword?.trim() || undefined,
    category: query.category,
    brandId: query.brandId,
    platform: query.platform,
    minPriceCents: query.minPriceCents,
    maxPriceCents: query.maxPriceCents,
    sort,
    page,
    pageSize,
  };
  return `products:search:${JSON.stringify(normalizedPayload)}`;
}

function compareTieBreaker(a: SearchSortCandidate, b: SearchSortCandidate): number {
  const updatedDiff = b.updatedAt.getTime() - a.updatedAt.getTime();
  if (updatedDiff !== 0) return updatedDiff;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * 对全量搜索候选商品执行确定性全局排序：
 * - RELEVANCE：有在售报价者优先，无报价统一沉底；同类内部按 updatedAt 降序、id 字典序升序
 * - PRICE_ASC / PRICE_DESC：有在售最低价者按价格升/降序，无报价统一沉底
 * - DISCOUNT_DESC：按溢价率升序（折扣越大/溢价越低越靠前），无报价或无官方价统一沉底
 * - 主键相等时按 updatedAt 降序、id 字典序升序稳定打破平局
 */
export function sortSearchCandidates<T extends SearchSortCandidate>(
  candidates: readonly T[],
  sort: SortOrder,
): T[] {
  if (sort === SortOrder.DISCOUNT_DESC) {
    return candidates
      .map((candidate) => ({
        candidate,
        premiumRate:
          candidate.lowestCnyPriceCents !== undefined
            ? calculatePremiumRate(candidate.lowestCnyPriceCents, candidate.officialPriceCents)
            : null,
      }))
      .sort((a, b) => {
        const aHas = a.premiumRate !== null;
        const bHas = b.premiumRate !== null;
        if (aHas && bHas) {
          const diff = a.premiumRate! - b.premiumRate!;
          if (diff !== 0) return diff;
        } else if (aHas !== bHas) {
          return aHas ? -1 : 1;
        }
        return compareTieBreaker(a.candidate, b.candidate);
      })
      .map((entry) => entry.candidate);
  }

  return [...candidates].sort((a, b) => {
    const aHas = a.lowestCnyPriceCents !== undefined;
    const bHas = b.lowestCnyPriceCents !== undefined;

    if (sort === SortOrder.RELEVANCE) {
      if (aHas !== bHas) {
        return aHas ? -1 : 1;
      }
      return compareTieBreaker(a, b);
    }

    if (sort === SortOrder.PRICE_ASC || sort === SortOrder.PRICE_DESC) {
      if (aHas && bHas) {
        const diff =
          sort === SortOrder.PRICE_ASC
            ? a.lowestCnyPriceCents! - b.lowestCnyPriceCents!
            : b.lowestCnyPriceCents! - a.lowestCnyPriceCents!;
        if (diff !== 0) return diff;
      } else if (aHas !== bHas) {
        return aHas ? -1 : 1;
      }
    }
    return compareTieBreaker(a, b);
  });
}

@Injectable()
export class ProductsService {
  /** 进程内转链请求 singleflight 去重表（按 Redis 跳转缓存 Key 归并并发未命中请求） */
  private readonly offerJumpInFlight = new Map<string, Promise<OfferJumpDto>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    @Optional() private readonly adaptersService?: AdaptersService,
  ) {}

  async search(query: SearchProductsDto): Promise<PaginatedResponse<ProductSummaryDto>> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const sort = query.sort ?? SortOrder.RELEVANCE;

    if (
      query.minPriceCents !== undefined &&
      query.maxPriceCents !== undefined &&
      query.minPriceCents > query.maxPriceCents
    ) {
      return {
        items: [],
        total: 0,
        page,
        pageSize,
        hasMore: false,
      };
    }

    const cacheKey = buildSearchCacheKey(query, page, pageSize, sort);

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
      const orClauses: Prisma.ToyProductWhereInput[] = [
        { name: { contains: kw } },
        { series: { contains: kw } },
        { modelCode: { equals: kw } },
        { barcode: { equals: kw } },
      ];

      // kw 已做 trim；对 kw 与展开后的 alias 统一按 trim + 小写去重，避免冗余 contains 子句
      const seenContainsTerms = new Set<string>([kw.toLowerCase()]);
      for (const rawAlias of expandSearchGradeAliases(kw)) {
        const alias = rawAlias.trim();
        if (!alias) continue;
        const normalizedAlias = alias.toLowerCase();
        if (seenContainsTerms.has(normalizedAlias)) continue;
        seenContainsTerms.add(normalizedAlias);
        orClauses.push({ name: { contains: alias } }, { series: { contains: alias } });
      }

      where.OR = orClauses;
    }

    const inStockListingWhere: Prisma.PlatformListingWhereInput = {
      inStock: true,
      ...(query.platform ? { platform: query.platform } : {}),
    };

    if (query.platform || query.minPriceCents !== undefined || query.maxPriceCents !== undefined) {
      where.listings = {
        some: {
          ...inStockListingWhere,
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

    const candidates = await this.prisma.toyProduct.findMany({
      where,
      select: {
        id: true,
        officialPriceCents: true,
        updatedAt: true,
        listings: {
          where: inStockListingWhere,
          orderBy: { cnyPriceCents: 'asc' },
          take: 1,
          select: { cnyPriceCents: true },
        },
      },
    });

    const total = candidates.length;
    const sorted = sortSearchCandidates(
      candidates.map((candidate) => ({
        id: candidate.id,
        officialPriceCents: candidate.officialPriceCents,
        updatedAt: candidate.updatedAt,
        lowestCnyPriceCents: candidate.listings[0]?.cnyPriceCents,
      })),
      sort,
    );

    const offset = (page - 1) * pageSize;
    const pageIds = sorted.slice(offset, offset + pageSize).map((item) => item.id);

    let items: ProductSummaryDto[];
    if (pageIds.length > 0) {
      const records = await this.prisma.toyProduct.findMany({
        where: { id: { in: pageIds } },
        include: {
          brand: true,
          listings: {
            where: inStockListingWhere,
            orderBy: { cnyPriceCents: 'asc' },
          },
        },
      });
      const recordById = new Map(records.map((record) => [record.id, record]));
      items = pageIds
        .map((id) => recordById.get(id))
        .filter((record): record is ProductSummaryRecord => record !== undefined)
        .map((record) => this.toProductSummary(record));
    } else {
      items = [];
    }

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
          orderBy: { snapshotDate: 'desc' },
          take: 120,
        },
      },
    });

    if (!product) {
      throw new NotFoundException(`Product ${id} not found`);
    }

    const inStockListings = product.listings.filter((l) => l.inStock);
    const lowestInStock = inStockListings[0];
    const lowestCnyPriceCents = lowestInStock ? lowestInStock.cnyPriceCents : null;
    const premiumRatePercent =
      lowestCnyPriceCents !== null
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
      ...(product.releaseDate
        ? { releaseDate: product.releaseDate.toISOString().slice(0, 10) }
        : {}),
      ...(product.officialCurrency
        ? { officialCurrency: product.officialCurrency as CurrencyCode }
        : {}),
      ...(product.officialOriginalAmount !== null
        ? { officialOriginalAmount: product.officialOriginalAmount }
        : {}),
      ...(product.officialPriceCents !== null
        ? { officialPriceCents: product.officialPriceCents }
        : {}),
      lowestCnyPriceCents,
      premiumRatePercent,
      offerCount: inStockListings.length,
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
      priceHistory: [...product.priceSnapshots].reverse().map((snap) => ({
        date: snap.snapshotDate.toISOString().slice(0, 10),
        platform: snap.platform as PlatformCode,
        cnyPriceCents: snap.cnyPriceCents,
      })),
      isFavorited,
    };
  }

  async resolveOfferJump(offerId: string): Promise<OfferJumpDto> {
    const listing = await this.prisma.platformListing.findUnique({
      where: { id: offerId },
    });

    if (!listing) {
      throw new NotFoundException(`Offer ${offerId} not found`);
    }

    if (listing.platform === PlatformCode.PINDUODUO) {
      return this.resolvePddOfferJump(listing);
    }

    if (listing.platform === PlatformCode.TAOBAO) {
      return this.resolveTaobaoOfferJump(listing);
    }

    return {
      offerId: listing.id,
      platform: listing.platform as PlatformCode,
      jumpType: listing.jumpType as JumpType,
      jumpPayload: listing.jumpPayload,
      source: 'fallback',
    };
  }

  private async resolvePddOfferJump(listing: {
    id: string;
    externalItemId: string;
    jumpType: string;
    jumpPayload: string;
  }): Promise<OfferJumpDto> {
    const externalItemId = listing.externalItemId.trim();
    const listingFallbackUrl = normalizeHttpFallbackUrl(listing.jumpPayload);
    if (!externalItemId) {
      return {
        offerId: listing.id,
        platform: PlatformCode.PINDUODUO,
        jumpType: listing.jumpType as JumpType,
        jumpPayload: listingFallbackUrl ?? '',
        ...(listingFallbackUrl ? { fallbackUrl: listingFallbackUrl } : {}),
        source: 'fallback',
      };
    }

    const cacheKey = `${PDD_OFFER_JUMP_CACHE_PREFIX}${externalItemId}`;
    const existingInFlight = this.offerJumpInFlight.get(cacheKey);
    if (existingInFlight) {
      const shared = await existingInFlight;
      return shared.offerId === listing.id ? shared : { ...shared, offerId: listing.id };
    }

    const cached = await this.redisService.getJson<OfferPromotionJump>(cacheKey).catch(() => null);
    const cachedAppId = cached?.miniProgram?.appId?.trim();
    const cachedPath = cached?.miniProgram?.path?.trim();
    if (cachedAppId && cachedPath) {
      const miniProgram = { appId: cachedAppId, path: cachedPath };
      const cachedFallbackUrl = normalizeHttpFallbackUrl(cached?.fallbackUrl);
      return {
        offerId: listing.id,
        platform: PlatformCode.PINDUODUO,
        jumpType: JumpType.MINI_PROGRAM,
        jumpPayload: miniProgram.path,
        miniProgram,
        ...(cachedFallbackUrl ? { fallbackUrl: cachedFallbackUrl } : {}),
        source: 'cache',
      };
    }

    return this.runOfferJumpSingleflight(cacheKey, listing.id, async () => {
      let promoted: OfferPromotionJump | null;
      try {
        promoted =
          (await this.adaptersService?.generateOfferJump(PlatformCode.PINDUODUO, externalItemId)) ??
          null;
      } catch {
        promoted = null;
      }

      const liveAppId = promoted?.miniProgram?.appId?.trim();
      const livePath = promoted?.miniProgram?.path?.trim();
      const liveFallbackUrl = normalizeHttpFallbackUrl(promoted?.fallbackUrl);

      if (liveAppId && livePath) {
        const miniProgram = { appId: liveAppId, path: livePath };
        const cacheValue: OfferPromotionJump = {
          miniProgram,
          ...(liveFallbackUrl ? { fallbackUrl: liveFallbackUrl } : {}),
        };
        await this.redisService
          .setJson(cacheKey, cacheValue, OFFER_JUMP_TTL_SECONDS)
          .catch(() => undefined);
        return {
          offerId: listing.id,
          platform: PlatformCode.PINDUODUO,
          jumpType: JumpType.MINI_PROGRAM,
          jumpPayload: miniProgram.path,
          miniProgram,
          ...(liveFallbackUrl ? { fallbackUrl: liveFallbackUrl } : {}),
          source: 'live',
        };
      }

      const safeFallbackUrl = liveFallbackUrl ?? listingFallbackUrl;
      return {
        offerId: listing.id,
        platform: PlatformCode.PINDUODUO,
        jumpType: listing.jumpType as JumpType,
        jumpPayload: safeFallbackUrl ?? '',
        ...(safeFallbackUrl ? { fallbackUrl: safeFallbackUrl } : {}),
        source: 'fallback',
      };
    });
  }

  private async resolveTaobaoOfferJump(listing: {
    id: string;
    externalItemId: string;
    jumpType: string;
    jumpPayload: string;
  }): Promise<OfferJumpDto> {
    const externalItemId = listing.externalItemId.trim();
    const existingFallbackUrl = normalizeTaobaoJumpUrl(listing.jumpPayload);
    const existingCopyCode =
      listing.jumpType === JumpType.COPY_CODE &&
      listing.jumpPayload.trim() !== '' &&
      !/^\d+$/.test(listing.jumpPayload.trim())
        ? listing.jumpPayload
        : undefined;

    if (!externalItemId) {
      return {
        offerId: listing.id,
        platform: PlatformCode.TAOBAO,
        jumpType: listing.jumpType as JumpType,
        jumpPayload: listing.jumpPayload,
        ...(existingCopyCode ? { copyCode: existingCopyCode } : {}),
        ...(existingFallbackUrl ? { fallbackUrl: existingFallbackUrl } : {}),
        source: 'fallback',
      };
    }

    const stableItemId = extractTaobaoStableItemId(externalItemId) || externalItemId;
    const cacheKey = `${TAOBAO_OFFER_JUMP_CACHE_PREFIX}${stableItemId}`;
    const existingInFlight = this.offerJumpInFlight.get(cacheKey);
    if (existingInFlight) {
      const shared = await existingInFlight;
      return shared.offerId === listing.id ? shared : { ...shared, offerId: listing.id };
    }

    const cached = await this.redisService.getJson<OfferPromotionJump>(cacheKey).catch(() => null);
    const cachedCopyCode =
      typeof cached?.copyCode === 'string' && cached.copyCode.trim() !== ''
        ? cached.copyCode
        : undefined;
    if (cachedCopyCode) {
      const cachedFallbackUrl = cached?.fallbackUrl?.trim() || existingFallbackUrl;
      return {
        offerId: listing.id,
        platform: PlatformCode.TAOBAO,
        jumpType: JumpType.COPY_CODE,
        jumpPayload: cachedCopyCode,
        copyCode: cachedCopyCode,
        ...(cachedFallbackUrl ? { fallbackUrl: cachedFallbackUrl } : {}),
        source: 'cache',
      };
    }

    const promoUrl = extractTaobaoPromotionUrl(listing.jumpPayload);
    if (!promoUrl) {
      return {
        offerId: listing.id,
        platform: PlatformCode.TAOBAO,
        jumpType: listing.jumpType as JumpType,
        jumpPayload: listing.jumpPayload,
        ...(existingCopyCode ? { copyCode: existingCopyCode } : {}),
        ...(existingFallbackUrl ? { fallbackUrl: existingFallbackUrl } : {}),
        source: 'fallback',
      };
    }

    return this.runOfferJumpSingleflight(cacheKey, listing.id, async () => {
      let promoted: OfferPromotionJump | null;
      try {
        promoted =
          (await this.adaptersService?.generateOfferJump(PlatformCode.TAOBAO, promoUrl)) ?? null;
      } catch {
        promoted = null;
      }

      const liveCopyCode =
        typeof promoted?.copyCode === 'string' && promoted.copyCode.trim() !== ''
          ? promoted.copyCode
          : undefined;
      const liveFallbackUrl = promoted?.fallbackUrl?.trim() || promoUrl;

      if (liveCopyCode) {
        const cacheValue: OfferPromotionJump = {
          copyCode: liveCopyCode,
          ...(liveFallbackUrl ? { fallbackUrl: liveFallbackUrl } : {}),
        };
        await this.redisService
          .setJson(cacheKey, cacheValue, OFFER_JUMP_TTL_SECONDS)
          .catch(() => undefined);
        return {
          offerId: listing.id,
          platform: PlatformCode.TAOBAO,
          jumpType: JumpType.COPY_CODE,
          jumpPayload: liveCopyCode,
          copyCode: liveCopyCode,
          ...(liveFallbackUrl ? { fallbackUrl: liveFallbackUrl } : {}),
          source: 'live',
        };
      }

      return {
        offerId: listing.id,
        platform: PlatformCode.TAOBAO,
        jumpType: listing.jumpType as JumpType,
        jumpPayload: liveFallbackUrl || listing.jumpPayload,
        ...(liveFallbackUrl ? { fallbackUrl: liveFallbackUrl } : {}),
        source: 'fallback',
      };
    });
  }

  private async runOfferJumpSingleflight(
    cacheKey: string,
    offerId: string,
    loader: () => Promise<OfferJumpDto>,
  ): Promise<OfferJumpDto> {
    const existing = this.offerJumpInFlight.get(cacheKey);
    if (existing) {
      const shared = await existing;
      return shared.offerId === offerId ? shared : { ...shared, offerId };
    }

    const pending = loader().finally(() => {
      if (this.offerJumpInFlight.get(cacheKey) === pending) {
        this.offerJumpInFlight.delete(cacheKey);
      }
    });
    this.offerJumpInFlight.set(cacheKey, pending);
    return pending;
  }

  private toProductSummary(record: ProductSummaryRecord): ProductSummaryDto {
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
  }
}
