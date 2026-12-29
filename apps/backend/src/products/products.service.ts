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
import { FxService } from '../fx/fx.service';
import {
  SEARCH_GRADE_SYNONYMS,
  SEARCH_KNOWN_GRADES,
  SEARCH_MULTI_WORD_ALIASES,
} from '../matching/line-anchor-dictionary';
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

/** 搜索词最大分词数上限，避免超长输入生成过多 AND 子句 */
const MAX_SEARCH_TOKENS = 8;

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SEARCH_KNOWN_GRADE_SET: ReadonlySet<string> = new Set(SEARCH_KNOWN_GRADES);

const KNOWN_GRADE_PATTERN = [...SEARCH_KNOWN_GRADES]
  .sort((a, b) => b.length - a.length)
  .map(escapeRegexLiteral)
  .join('|');

/** 粘连的「线别 + 编号(可选#与1-3位数字) + 可选中文后缀」正则，不误切 GX-105 / RX-78-2 / MSZ-006 / ZGMF-X10A 等机体型号 */
const GLUED_GRADE_SERIAL_REGEX = new RegExp(
  `^(${KNOWN_GRADE_PATTERN})(#?\\d{1,3})([\\u4e00-\\u9fff].*)?$`,
  'i',
);

/** 粘连的「线别 + 中文」正则（如 rg自由、mb自由、mr魂自由、pg强袭、mgsd自由、真骨雕空我、铁魂自由、龙鳞龙神丸） */
const GLUED_GRADE_CJK_REGEX = new RegExp(`^(${KNOWN_GRADE_PATTERN})([\\u4e00-\\u9fff].*)$`, 'i');

/** 粘连的「中文 + 线别」正则（如 自由rg、空我shf） */
const GLUED_CJK_GRADE_REGEX = new RegExp(`^([\\u4e00-\\u9fff]+)(${KNOWN_GRADE_PATTERN})$`, 'i');

/** 粘连的「中文机体 + 魂蓝/魂红」正则（如 强袭自由魂蓝、命运魂红） */
const GLUED_CJK_SOUL_COLOR_REGEX = /^([\u4e00-\u9fff]+)(魂蓝|魂红)$/;

/** 多词品类俗称短语边界匹配正则（按长度降序，保持 dragon scale / ver. a.n.i.m.e. / soul of chogokin 等整体不被空格切碎） */
const MULTI_WORD_ALIAS_SCAN_REGEX = new RegExp(
  SEARCH_MULTI_WORD_ALIASES.map((phrase) => {
    const escaped = escapeRegexLiteral(phrase).replace(/\s+/g, '[\\s\\u3000]+');
    const startsAscii = /^[a-z0-9]/i.test(phrase);
    const endsAscii = /[a-z0-9]$/i.test(phrase);
    return `${startsAscii ? '(?<![A-Za-z0-9])' : ''}${escaped}${endsAscii ? '(?![A-Za-z0-9])' : ''}`;
  }).join('|'),
  'gi',
);

/** 独立编号词元校验（可选前导 # + 1-3 位数字） */
const SERIAL_TOKEN_REGEX = /^#?(\d{1,3})$/;

/** 根据规范化后的整词关键词展开线别简称同义词列表（仅整词匹配，仅用于 name/series contains，绝不放宽 modelCode equals） */
export function expandSearchGradeAliases(keyword: string): readonly string[] {
  if (typeof keyword !== 'string') return [];
  const normalized = keyword
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000]+/g, ' ');
  if (!normalized) return [];
  return SEARCH_GRADE_SYNONYMS.get(normalized) ?? [];
}

function splitSingleRawSearchToken(part: string): string[] {
  const lower = part.toLowerCase();
  // 精确命中同义词键或已知线别（如 mr魂、robot魂、真骨雕、铁魂、龙鳞）时保持单 token，不误拆分
  if (SEARCH_GRADE_SYNONYMS.has(lower) || SEARCH_KNOWN_GRADE_SET.has(lower)) {
    return [part];
  }

  const serialMatch = GLUED_GRADE_SERIAL_REGEX.exec(part);
  if (serialMatch) {
    const [, grade, serial, cjkTail] = serialMatch;
    return cjkTail ? [grade, serial, cjkTail] : [grade, serial];
  }

  const gradeCjkMatch = GLUED_GRADE_CJK_REGEX.exec(part);
  if (gradeCjkMatch) {
    const [, grade, cjkRest] = gradeCjkMatch;
    return [grade, cjkRest];
  }

  const cjkGradeMatch = GLUED_CJK_GRADE_REGEX.exec(part);
  if (cjkGradeMatch) {
    const [, cjkPart, grade] = cjkGradeMatch;
    return [cjkPart, grade];
  }

  const cjkSoulColorMatch = GLUED_CJK_SOUL_COLOR_REGEX.exec(part);
  if (cjkSoulColorMatch) {
    const [, cjkPart, soulColor] = cjkSoulColorMatch;
    return [cjkPart, soulColor];
  }

  return [part];
}

/**
 * 将搜索关键词拆分为结构化 token 列表：
 * - 按半角/全角空白切分，最多保留 8 个 token
 * - 优先保留多词品类短语（如 dragon scale、ver. a.n.i.m.e.、soul of chogokin、perfect grade 等）为单个 token
 * - 保留 mr魂、robot魂、真骨雕、铁魂、龙鳞 等精确同义词键为单个 token
 * - 拆分粘连的线别+中文（rg自由、mb自由、mr魂自由、pg强袭、mgsd自由、真骨雕空我）及中文+线别（自由rg）
 * - 拆分粘连的线别+编号（rg01、rg#01、rg14、robot魂58、hguc001、pg12、rg00）
 * - 不拆分机体型号（GX-105、RX-78-2、MSZ-006、RX-93、ZGMF-X13A 等），维持 modelCode 精确匹配
 */
export function tokenizeSearchKeyword(keyword: string): string[] {
  if (typeof keyword !== 'string') return [];
  const trimmed = keyword.trim();
  if (!trimmed) return [];

  const tokens: string[] = [];
  const pushPlainSegment = (segment: string): boolean => {
    const rawParts = segment.trim().split(/[\s\u3000]+/);
    for (const part of rawParts) {
      if (!part) continue;
      for (const piece of splitSingleRawSearchToken(part)) {
        tokens.push(piece);
        if (tokens.length >= MAX_SEARCH_TOKENS) {
          return true;
        }
      }
    }
    return false;
  };

  MULTI_WORD_ALIAS_SCAN_REGEX.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MULTI_WORD_ALIAS_SCAN_REGEX.exec(trimmed)) !== null) {
    if (match.index > lastIndex) {
      if (pushPlainSegment(trimmed.slice(lastIndex, match.index))) {
        return tokens;
      }
    }
    const normalizedPhrase = match[0].replace(/[\s\u3000]+/g, ' ').trim();
    if (normalizedPhrase) {
      tokens.push(normalizedPhrase);
      if (tokens.length >= MAX_SEARCH_TOKENS) {
        return tokens;
      }
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < trimmed.length) {
    pushPlainSegment(trimmed.slice(lastIndex));
  }

  return tokens;
}

/** 解析 1–999 范围内的正整数编号；00 / 0 等数值为 0 的 token 返回 null，保留为普通词元以匹配 Gundam 00 */
function parsePositiveSerialNumber(token: string): number | null {
  const match = SERIAL_TOKEN_REGEX.exec(token);
  if (!match) return null;
  const value = Number.parseInt(match[1], 10);
  if (!Number.isInteger(value) || value < 1 || value > 999) {
    return null;
  }
  return value;
}

function buildNormalTokenOrClauses(token: string): Prisma.ToyProductWhereInput[] {
  const orClauses: Prisma.ToyProductWhereInput[] = [
    { name: { contains: token } },
    { series: { contains: token } },
    { modelCode: { equals: token } },
    { barcode: { equals: token } },
  ];

  // 对 token 与展开后的 alias 统一按 trim + 小写去重，避免冗余 contains 子句
  const seenContainsTerms = new Set<string>([token.toLowerCase()]);
  for (const rawAlias of expandSearchGradeAliases(token)) {
    const alias = rawAlias.trim();
    if (!alias) continue;
    const normalizedAlias = alias.toLowerCase();
    if (seenContainsTerms.has(normalizedAlias)) continue;
    seenContainsTerms.add(normalizedAlias);
    orClauses.push({ name: { contains: alias } }, { series: { contains: alias } });
  }

  return orClauses;
}

/**
 * 针对紧跟在已知线别后的正整数编号（1–999）构造安全的 name 边界匹配子句：
 * - 使用 `#01 ` / `#001 ` / `#1 `（带 # 前缀与空格或结尾边界）避免误命中 1/144 或 #10–#19
 * - 当线别为 pg 时额外匹配 `PG12 ` / `endsWith: 'PG12'` 等 PG 编号格式
 */
function buildSerialTokenOrClauses(
  serialValue: number,
  gradeLower: string,
): Prisma.ToyProductWhereInput[] {
  const unpadded = String(serialValue);
  const pad2 = unpadded.padStart(2, '0');
  const pad3 = unpadded.padStart(3, '0');

  const hashForms = Array.from(new Set([pad2, pad3, unpadded]));
  const clauses: Prisma.ToyProductWhereInput[] = [];
  for (const form of hashForms) {
    clauses.push({ name: { contains: `#${form} ` } }, { name: { endsWith: `#${form}` } });
  }

  if (gradeLower === 'pg') {
    const pgForms = Array.from(new Set([pad2, unpadded]));
    for (const form of pgForms) {
      clauses.push({ name: { contains: `PG${form} ` } }, { name: { endsWith: `PG${form}` } });
    }
  }

  return clauses;
}

/**
 * 构造搜索关键词对应的 Prisma where 条件：
 * - 单 token：保持与历史 where.OR 结构 100% 向后兼容
 * - 多 token：每个 token 独立展开同义词或编号匹配后以 AND 组合，并与整串精确 modelCode/barcode 匹配合并
 * - 所有 modelCode 条件严格使用 equals，绝不放宽为 contains
 */
export function buildKeywordWhereClause(keyword?: string): Prisma.ToyProductWhereInput | undefined {
  if (typeof keyword !== 'string') return undefined;
  const rawKw = keyword.trim();
  if (!rawKw) return undefined;

  const tokens = tokenizeSearchKeyword(rawKw);
  if (tokens.length === 0) return undefined;

  if (tokens.length === 1) {
    return {
      OR: buildNormalTokenOrClauses(tokens[0]),
    };
  }

  const tokenAndClauses: Prisma.ToyProductWhereInput[] = tokens.map((token, index) => {
    const prevLower = index > 0 ? tokens[index - 1].toLowerCase() : '';
    if (prevLower && SEARCH_KNOWN_GRADE_SET.has(prevLower)) {
      const serialValue = parsePositiveSerialNumber(token);
      if (serialValue !== null) {
        return { OR: buildSerialTokenOrClauses(serialValue, prevLower) };
      }
    }
    return { OR: buildNormalTokenOrClauses(token) };
  });

  return {
    OR: [
      { AND: tokenAndClauses },
      { modelCode: { equals: rawKw } },
      { barcode: { equals: rawKw } },
    ],
  };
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
  createdAt?: Date;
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
  return `products:search:v2:${JSON.stringify(normalizedPayload)}`;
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
 * - CREATED_ASC：巡检稳定排序，严格按 createdAt 升序、id 字典序升序（不受 updatedAt 与报价变动影响）
 * - 其余排序主键相等时按 updatedAt 降序、id 字典序升序稳定打破平局
 */
export function sortSearchCandidates<T extends SearchSortCandidate>(
  candidates: readonly T[],
  sort: SortOrder,
): T[] {
  if (sort === SortOrder.CREATED_ASC) {
    return [...candidates].sort((a, b) => {
      const aCreated = a.createdAt instanceof Date ? a.createdAt.getTime() : 0;
      const bCreated = b.createdAt instanceof Date ? b.createdAt.getTime() : 0;
      if (aCreated !== bCreated) {
        return aCreated - bCreated;
      }
      if (a.id < b.id) return -1;
      if (a.id > b.id) return 1;
      return 0;
    });
  }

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
    @Optional() private readonly fxService?: FxService,
  ) {}

  async search(query: SearchProductsDto): Promise<PaginatedResponse<ProductSummaryDto>> {
    this.fxService?.triggerLazyDailyRefreshIfNeeded('products_search');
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
    const keywordWhere = buildKeywordWhereClause(query.keyword);
    if (keywordWhere) {
      where.OR = keywordWhere.OR;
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
      ...(sort === SortOrder.CREATED_ASC ? { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } : {}),
      select: {
        id: true,
        officialPriceCents: true,
        createdAt: true,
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
        createdAt: candidate.createdAt,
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
    this.fxService?.triggerLazyDailyRefreshIfNeeded('products_detail');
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
      ...(record.releaseDate ? { releaseDate: record.releaseDate.toISOString().slice(0, 10) } : {}),
      ...(record.officialPriceCents !== null
        ? { officialPriceCents: record.officialPriceCents }
        : {}),
      ...(lowestCnyPriceCents !== undefined ? { lowestCnyPriceCents } : {}),
      premiumRatePercent,
      offerCount: record.listings.length,
    };
  }
}
