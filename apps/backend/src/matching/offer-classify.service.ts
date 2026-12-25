import { Injectable, Logger } from '@nestjs/common';
import { JumpType, PlatformCode, type CurrencyCode } from '@toy-price/api-types';
import { convertToCnyCents } from '@toy-price/shared';
import { AdaptersService } from '../adapters/adapters.service';
import { normalizeHttpImageUrl } from '../adapters/image-url.util';
import {
  filterAndDedupeOffers,
  normalizeOfferTitle,
  type OfferFilterOptions,
} from '../adapters/offer-filter';
import type { NormalizedOffer } from '../adapters/platform-adapter.interface';
import {
  extractTaobaoPromotionUrl,
  extractTaobaoStableItemId,
  isTaobaoDynamicItemId,
} from '../adapters/taobao.adapter';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { normalizeSnapshotDate } from '../common/snapshot-date.util';
import {
  type ClassificationResult,
  type ClassifiedOfferEntry,
  type ClassifyReport,
  createMatchPolicy,
  type MatchPolicy,
  type OfferCategory,
  type OfferSignals,
  type ProductMatchProjection,
  type ProductSignals,
  type ScoredCandidate,
} from './matching.types';
import {
  applyPriceGuard,
  decide,
  extractProductSignals,
  isSpecialProductSignals,
  parseOfferSignals,
  rankCandidates,
} from './offer-matcher';

const PRODUCT_POOL_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_PREFIX = 'products:search:';

/**
 * 判断商品封面图 URL 是否为空或占位图
 */
export function isPlaceholderCoverUrl(url: string | null | undefined): boolean {
  if (!url) {
    return true;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  return (
    lower.includes('placehold.co') ||
    lower.includes('via.placeholder.com') ||
    lower.includes('placeholder.com')
  );
}

export interface ClassifyBatchOptions {
  now?: Date;
  dryRun?: boolean;
  allowRebind?: boolean;
  writeSnapshots?: boolean;
  manualLockedKeys?: ReadonlySet<string>;
  policyOverrides?: Partial<MatchPolicy>;
  filterOptions?: OfferFilterOptions;
  limitByPlatform?: Partial<Record<PlatformCode, number>>;
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

interface ExistingListingRecord {
  id: string;
  productId: string;
  platform: string;
  externalItemId: string;
  shopName?: string | null;
  title?: string | null;
  jumpType?: string | null;
  jumpPayload?: string | null;
  lastSyncedAt?: Date | string | null;
  updatedAt?: Date | string | null;
}

/**
 * 构造淘宝同商品回退去重指纹（仅在 shopName 与 title 均非空时生效，避免无店名报价误合并）
 */
export function buildTaobaoFallbackDedupeKey(
  productId: string,
  shopName?: string | null,
  title?: string | null,
): string | null {
  if (!productId || typeof shopName !== 'string' || typeof title !== 'string') {
    return null;
  }
  const shopKey = normalizeOfferTitle(shopName).toLowerCase();
  const titleKey = normalizeOfferTitle(title)
    .toLowerCase()
    .replace(/[\s【】[\]()（）\-—_·.,，。!！?？/\\|]+/g, '');
  if (!shopKey || !titleKey) {
    return null;
  }
  return JSON.stringify([PlatformCode.TAOBAO, productId, shopKey, titleKey]);
}

function toTimestampMs(value?: Date | string | null): number {
  if (!value) {
    return 0;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function isBetterCanonicalListing(
  candidate: ExistingListingRecord,
  current: ExistingListingRecord,
): boolean {
  const candidateSynced = toTimestampMs(candidate.lastSyncedAt);
  const currentSynced = toTimestampMs(current.lastSyncedAt);
  if (candidateSynced !== currentSynced) {
    return candidateSynced > currentSynced;
  }
  const candidateHasPromo = extractTaobaoPromotionUrl(candidate.jumpPayload) !== undefined ? 1 : 0;
  const currentHasPromo = extractTaobaoPromotionUrl(current.jumpPayload) !== undefined ? 1 : 0;
  if (candidateHasPromo !== currentHasPromo) {
    return candidateHasPromo > currentHasPromo;
  }
  return toTimestampMs(candidate.updatedAt) > toTimestampMs(current.updatedAt);
}

function shouldKeepExistingTaobaoJumpOnUpdate(
  existing: Pick<ExistingListingRecord, 'jumpType' | 'jumpPayload'>,
  incoming: Pick<NormalizedOffer, 'jumpType' | 'jumpPayload'>,
): boolean {
  const existingHasPromo = extractTaobaoPromotionUrl(existing.jumpPayload) !== undefined;
  const existingHasValidCopyCode =
    existing.jumpType === JumpType.COPY_CODE &&
    typeof existing.jumpPayload === 'string' &&
    existing.jumpPayload.trim() !== '' &&
    !/^\d+$/.test(existing.jumpPayload.trim());

  if (!existingHasPromo && !existingHasValidCopyCode) {
    return false;
  }

  const incomingHasPromo = extractTaobaoPromotionUrl(incoming.jumpPayload) !== undefined;
  if (incomingHasPromo) {
    return false;
  }
  const incomingHasValidCopyCode =
    incoming.jumpType === JumpType.COPY_CODE &&
    typeof incoming.jumpPayload === 'string' &&
    incoming.jumpPayload.trim() !== '' &&
    !/^\d+$/.test(incoming.jumpPayload.trim());
  if (incomingHasValidCopyCode) {
    return false;
  }
  return true;
}

function isPrismaUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * 内存索引：支持精确 (platform, externalItemId)、淘宝稳定后缀、淘宝同商品店铺+标题回退去重
 */
class ExistingListingIndex {
  private readonly byExactKey = new Map<string, ExistingListingRecord>();
  private readonly byTaobaoProductStable = new Map<string, ExistingListingRecord>();
  private readonly byTaobaoGlobalStable = new Map<string, ExistingListingRecord>();
  private readonly byTaobaoFallback = new Map<string, ExistingListingRecord>();

  add(row: ExistingListingRecord): void {
    const exactKey = `${row.platform}:${row.externalItemId}`;
    this.byExactKey.set(exactKey, row);

    if (row.platform === PlatformCode.TAOBAO) {
      const stableId = extractTaobaoStableItemId(row.externalItemId);
      if (stableId) {
        const prodKey = `${row.productId}:${stableId}`;
        const prevProd = this.byTaobaoProductStable.get(prodKey);
        if (!prevProd || prevProd.id === row.id || isBetterCanonicalListing(row, prevProd)) {
          this.byTaobaoProductStable.set(prodKey, row);
        }
        if (isTaobaoDynamicItemId(row.externalItemId)) {
          const prevGlobal = this.byTaobaoGlobalStable.get(stableId);
          if (
            !prevGlobal ||
            prevGlobal.id === row.id ||
            isBetterCanonicalListing(row, prevGlobal)
          ) {
            this.byTaobaoGlobalStable.set(stableId, row);
          }
        }
      }

      const fallbackKey = buildTaobaoFallbackDedupeKey(row.productId, row.shopName, row.title);
      if (fallbackKey) {
        const prevFallback = this.byTaobaoFallback.get(fallbackKey);
        if (
          !prevFallback ||
          prevFallback.id === row.id ||
          isBetterCanonicalListing(row, prevFallback)
        ) {
          this.byTaobaoFallback.set(fallbackKey, row);
        }
      }
    }
  }

  findMatch(offer: NormalizedOffer, matchedProductId: string): ExistingListingRecord | undefined {
    const exactKey = `${offer.platform}:${offer.externalItemId}`;
    const exact = this.byExactKey.get(exactKey);
    if (exact) {
      return exact;
    }

    if (offer.platform !== PlatformCode.TAOBAO) {
      return undefined;
    }

    const stableId = extractTaobaoStableItemId(offer.externalItemId);
    if (stableId) {
      const sameProduct = this.byTaobaoProductStable.get(`${matchedProductId}:${stableId}`);
      if (sameProduct) {
        return sameProduct;
      }
      if (isTaobaoDynamicItemId(offer.externalItemId)) {
        const crossProduct = this.byTaobaoGlobalStable.get(stableId);
        if (crossProduct) {
          return crossProduct;
        }
      }
    }

    const fallbackKey = buildTaobaoFallbackDedupeKey(matchedProductId, offer.shopName, offer.title);
    if (fallbackKey) {
      return this.byTaobaoFallback.get(fallbackKey);
    }

    return undefined;
  }

  hasOtherRowWithExternalId(platform: string, externalItemId: string, ownId: string): boolean {
    const existing = this.byExactKey.get(`${platform}:${externalItemId}`);
    return Boolean(existing && existing.id !== ownId);
  }

  replaceRow(previous: ExistingListingRecord, updated: ExistingListingRecord): void {
    const oldExactKey = `${previous.platform}:${previous.externalItemId}`;
    if (this.byExactKey.get(oldExactKey)?.id === previous.id) {
      this.byExactKey.delete(oldExactKey);
    }
    this.add(updated);
  }
}

/**
 * L4 服务层：批量将外部平台报价自动归类并安全落库到 PlatformListing / PriceSnapshot
 */
@Injectable()
export class OfferClassifyService {
  private readonly logger = new Logger(OfferClassifyService.name);
  private cachedPool: { loadedAtMs: number; signals: ProductSignals[] } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly adaptersService: AdaptersService,
  ) {}

  /** 显式失效标准商品信号缓存（ToyProduct 变更后调用） */
  invalidateProductCache(): void {
    this.cachedPool = null;
  }

  private async loadProductSignals(nowMs: number): Promise<ProductSignals[]> {
    if (this.cachedPool && nowMs - this.cachedPool.loadedAtMs < PRODUCT_POOL_CACHE_TTL_MS) {
      return this.cachedPool.signals;
    }

    const rows = await this.prisma.toyProduct.findMany({
      select: {
        id: true,
        name: true,
        aliases: true,
        category: true,
        series: true,
        modelCode: true,
        barcode: true,
        officialPriceCents: true,
        brand: {
          select: {
            name: true,
            nameZh: true,
          },
        },
      },
    });

    const signals = rows.map((row) => extractProductSignals(row as ProductMatchProjection));
    this.cachedPool = { loadedAtMs: nowMs, signals };
    return signals;
  }

  /**
   * 按关键词检索各平台并立即进行自动归类（附带按平台可观测统计 byPlatform）
   */
  async discoverAndClassify(
    keyword: string,
    limitPerPlatform = 5,
    options: ClassifyBatchOptions = {},
  ): Promise<ClassifyReport> {
    const searchOptions = options.limitByPlatform
      ? { limitByPlatform: options.limitByPlatform }
      : undefined;

    if (typeof this.adaptersService.searchAllRawWithStats === 'function') {
      const { offers, byPlatform } = await this.adaptersService.searchAllRawWithStats(
        keyword,
        limitPerPlatform,
        searchOptions,
      );
      const report = await this.classifyOffers(offers, options);
      return {
        ...report,
        byPlatform,
      };
    }

    const offers = await this.adaptersService.searchAllRaw(keyword, limitPerPlatform);
    return this.classifyOffers(offers, options);
  }

  /**
   * 对一批外部报价执行 L0 过滤 → L1-L3 纯函数匹配 → L4 价格校验与幂等持久化
   */
  async classifyOffers(
    offers: NormalizedOffer[],
    options: ClassifyBatchOptions = {},
  ): Promise<ClassifyReport> {
    if (offers.length === 0) {
      return {
        totalInput: 0,
        matched: [],
        ambiguous: [],
        unmatched: [],
        rejected: [],
        persistedCount: 0,
        snapshotsUpserted: 0,
        coversUpdated: 0,
        warnings: [],
      };
    }

    const now = options.now ?? new Date();
    const policy = createMatchPolicy(options.policyOverrides);
    const filtered = filterAndDedupeOffers(offers, options.filterOptions);
    const pool = await this.loadProductSignals(now.getTime());
    const productById = new Map<string, ProductSignals>(pool.map((p) => [p.productId, p]));

    interface PreparedOffer {
      offer: NormalizedOffer;
      offerKey: string;
      cnyPriceCents: number;
      signals: OfferSignals;
      ranked: readonly ScoredCandidate[];
      categoryCount: number;
    }

    const prepared: PreparedOffer[] = [];
    const candidateProductIds = new Set<string>();
    const batchPricesByProduct = new Map<string, number[]>();
    const categoryCounts = new Map<OfferCategory, number>();
    for (const product of pool) {
      categoryCounts.set(product.category, (categoryCounts.get(product.category) ?? 0) + 1);
    }

    for (const offer of filtered.kept) {
      const cnyPriceCents = convertToCnyCents(
        offer.originalPriceAmount,
        offer.currency as CurrencyCode,
      );
      const offerKey = `${offer.platform}:${offer.externalItemId}`;
      const signals = parseOfferSignals(offer.title);
      const categoryCount = categoryCounts.get(signals.category) ?? 0;
      const ranked = rankCandidates(signals, pool, policy);
      const prePriceDecision = decide(offerKey, signals, ranked, 'ok', policy, categoryCount);

      if (prePriceDecision.confidence === 'MATCHED' && prePriceDecision.productId) {
        candidateProductIds.add(prePriceDecision.productId);
        const list = batchPricesByProduct.get(prePriceDecision.productId) ?? [];
        list.push(cnyPriceCents);
        batchPricesByProduct.set(prePriceDecision.productId, list);
      }
      prepared.push({
        offer,
        offerKey,
        cnyPriceCents,
        signals,
        ranked,
        categoryCount,
      });
    }

    const historicalMedianByProduct = await this.loadHistoricalMedians(
      Array.from(candidateProductIds),
    );
    const existingListings = options.dryRun
      ? new ExistingListingIndex()
      : await this.loadExistingListings(filtered.kept, Array.from(candidateProductIds));

    const matched: ClassifiedOfferEntry[] = [];
    const ambiguous: ClassifiedOfferEntry[] = [];
    const unmatched: ClassifiedOfferEntry[] = [];
    const warnings: string[] = [];

    let persistedCount = 0;
    const coverCandidateByProduct = new Map<string, string>();
    const lowestSnapshotByKey = new Map<
      string,
      { productId: string; platform: PlatformCode; cnyPriceCents: number }
    >();

    for (const item of prepared) {
      const topId = item.ranked[0]?.productId;
      const topProduct = topId ? productById.get(topId) : undefined;
      const batchMedian =
        topId && (batchPricesByProduct.get(topId)?.length ?? 0) >= 3
          ? computeMedian(batchPricesByProduct.get(topId) ?? [])
          : null;
      const historicalMedian = topId ? (historicalMedianByProduct.get(topId) ?? null) : null;
      const effectiveMedian = historicalMedian ?? batchMedian;

      const priceGuard = topProduct
        ? applyPriceGuard(
            item.cnyPriceCents,
            topProduct.officialPriceCents,
            effectiveMedian,
            isSpecialProductSignals(topProduct),
            policy,
          )
        : 'ok';

      const classification: ClassificationResult = decide(
        item.offerKey,
        item.signals,
        item.ranked,
        priceGuard,
        policy,
        item.categoryCount,
      );

      if (classification.confidence === 'UNMATCHED') {
        unmatched.push({ offer: item.offer, cnyPriceCents: item.cnyPriceCents, classification });
        continue;
      }

      if (classification.confidence === 'AMBIGUOUS' || !classification.productId) {
        ambiguous.push({ offer: item.offer, cnyPriceCents: item.cnyPriceCents, classification });
        continue;
      }

      if (options.dryRun) {
        matched.push({
          offer: item.offer,
          cnyPriceCents: item.cnyPriceCents,
          classification,
          action: 'dry_run',
        });
        continue;
      }

      const existing = existingListings.findMatch(item.offer, classification.productId);
      const taobaoStableId =
        item.offer.platform === PlatformCode.TAOBAO
          ? extractTaobaoStableItemId(item.offer.externalItemId)
          : '';
      const isManualLocked = Boolean(
        options.manualLockedKeys?.has(item.offerKey) ||
        (existing &&
          options.manualLockedKeys?.has(`${existing.platform}:${existing.externalItemId}`)) ||
        (taobaoStableId && options.manualLockedKeys?.has(`TAOBAO:${taobaoStableId}`)),
      );

      let effectiveProductId = classification.productId;
      let action: ClassifiedOfferEntry['action'] = existing ? 'updated' : 'created';
      let isCrossProductBlocked = false;

      if (existing && existing.productId !== classification.productId) {
        if (isManualLocked) {
          effectiveProductId = existing.productId;
          action = 'manual_binding_preserved';
          warnings.push(`manual_binding_preserved:${item.offerKey}`);
          isCrossProductBlocked = true;
        } else if (!options.allowRebind) {
          effectiveProductId = existing.productId;
          action = 'rebind_pending';
          warnings.push(
            `rebind_pending:${item.offerKey}:${existing.productId}->${classification.productId}`,
          );
          isCrossProductBlocked = true;
        } else {
          action = 'rebound';
        }
      } else if (existing && isManualLocked) {
        action = 'manual_binding_preserved';
      }

      if (isCrossProductBlocked) {
        matched.push({
          offer: item.offer,
          cnyPriceCents: item.cnyPriceCents,
          classification,
          action,
        });
        continue;
      }

      const preserveJump =
        Boolean(existing) &&
        item.offer.platform === PlatformCode.TAOBAO &&
        shouldKeepExistingTaobaoJumpOnUpdate(existing!, item.offer);

      if (
        existing &&
        existing.externalItemId !== item.offer.externalItemId &&
        typeof this.prisma.platformListing.update === 'function'
      ) {
        const canUpdateExternalItemId = !existingListings.hasOtherRowWithExternalId(
          item.offer.platform,
          item.offer.externalItemId,
          existing.id,
        );
        const baseUpdateData = {
          ...(action === 'rebound' ? { productId: effectiveProductId } : {}),
          title: item.offer.title,
          ...(item.offer.shopName ? { shopName: item.offer.shopName } : {}),
          condition: item.offer.condition,
          currency: item.offer.currency,
          originalPriceAmount: item.offer.originalPriceAmount,
          cnyPriceCents: item.cnyPriceCents,
          inStock: item.offer.inStock,
          ...(!preserveJump
            ? {
                jumpType: item.offer.jumpType,
                jumpPayload: item.offer.jumpPayload,
              }
            : {}),
          lastSyncedAt: now,
        };

        let persistedExternalItemId = existing.externalItemId;
        if (canUpdateExternalItemId) {
          try {
            await this.prisma.platformListing.update({
              where: { id: existing.id },
              data: {
                ...baseUpdateData,
                externalItemId: item.offer.externalItemId,
              },
            });
            persistedExternalItemId = item.offer.externalItemId;
          } catch (error) {
            if (!isPrismaUniqueConstraintError(error)) {
              throw error;
            }
            this.logger.warn(
              `淘宝报价更新 externalItemId 触发唯一约束冲突，保留原 externalItemId 原地更新 id=${existing.id}`,
            );
            await this.prisma.platformListing.update({
              where: { id: existing.id },
              data: baseUpdateData,
            });
          }
        } else {
          await this.prisma.platformListing.update({
            where: { id: existing.id },
            data: baseUpdateData,
          });
        }

        existingListings.replaceRow(existing, {
          ...existing,
          productId: effectiveProductId,
          externalItemId: persistedExternalItemId,
          title: item.offer.title,
          shopName: item.offer.shopName ?? existing.shopName,
          jumpType: preserveJump ? existing.jumpType : item.offer.jumpType,
          jumpPayload: preserveJump ? existing.jumpPayload : item.offer.jumpPayload,
          lastSyncedAt: now,
          updatedAt: now,
        });
      } else {
        const persistedRow = await this.prisma.platformListing.upsert({
          where: {
            platform_externalItemId: {
              platform: item.offer.platform,
              externalItemId: item.offer.externalItemId,
            },
          },
          update: {
            ...(action === 'rebound' ? { productId: effectiveProductId } : {}),
            title: item.offer.title,
            ...(item.offer.shopName ? { shopName: item.offer.shopName } : {}),
            condition: item.offer.condition,
            currency: item.offer.currency,
            originalPriceAmount: item.offer.originalPriceAmount,
            cnyPriceCents: item.cnyPriceCents,
            inStock: item.offer.inStock,
            ...(!preserveJump
              ? {
                  jumpType: item.offer.jumpType,
                  jumpPayload: item.offer.jumpPayload,
                }
              : {}),
            lastSyncedAt: now,
          },
          create: {
            productId: effectiveProductId,
            platform: item.offer.platform,
            externalItemId: item.offer.externalItemId,
            title: item.offer.title,
            ...(item.offer.shopName ? { shopName: item.offer.shopName } : {}),
            condition: item.offer.condition,
            currency: item.offer.currency,
            originalPriceAmount: item.offer.originalPriceAmount,
            cnyPriceCents: item.cnyPriceCents,
            inStock: item.offer.inStock,
            jumpType: item.offer.jumpType,
            jumpPayload: item.offer.jumpPayload,
            lastSyncedAt: now,
          },
        });

        const persistedId =
          typeof (persistedRow as { id?: unknown } | null)?.id === 'string'
            ? (persistedRow as { id: string }).id
            : (existing?.id ?? `persisted:${item.offerKey}`);
        existingListings.add({
          id: persistedId,
          productId: effectiveProductId,
          platform: item.offer.platform,
          externalItemId: item.offer.externalItemId,
          title: item.offer.title,
          shopName: item.offer.shopName ?? existing?.shopName,
          jumpType: preserveJump ? existing?.jumpType : item.offer.jumpType,
          jumpPayload: preserveJump ? existing?.jumpPayload : item.offer.jumpPayload,
          lastSyncedAt: now,
          updatedAt: now,
        });
      }
      persistedCount += 1;

      if (action !== 'rebind_pending' && !coverCandidateByProduct.has(effectiveProductId)) {
        const candidateUrl = normalizeHttpImageUrl(item.offer.imageUrl);
        if (candidateUrl && !isPlaceholderCoverUrl(candidateUrl)) {
          coverCandidateByProduct.set(effectiveProductId, candidateUrl);
        }
      }

      if (options.writeSnapshots !== false && item.offer.inStock) {
        const snapKey = `${effectiveProductId}::${item.offer.platform}`;
        const prev = lowestSnapshotByKey.get(snapKey);
        if (!prev || item.cnyPriceCents < prev.cnyPriceCents) {
          lowestSnapshotByKey.set(snapKey, {
            productId: effectiveProductId,
            platform: item.offer.platform,
            cnyPriceCents: item.cnyPriceCents,
          });
        }
      }

      matched.push({
        offer: item.offer,
        cnyPriceCents: item.cnyPriceCents,
        classification,
        action,
      });
    }

    let snapshotsUpserted = 0;
    if (!options.dryRun && lowestSnapshotByKey.size > 0) {
      const { dateObj } = normalizeSnapshotDate(now);
      const persistSnapshots = async (
        db: Pick<PrismaService, 'priceSnapshot'>,
      ): Promise<number> => {
        let count = 0;
        for (const entry of lowestSnapshotByKey.values()) {
          const existingSnap = await db.priceSnapshot.findUnique({
            where: {
              productId_platform_snapshotDate: {
                productId: entry.productId,
                platform: entry.platform,
                snapshotDate: dateObj,
              },
            },
            select: { cnyPriceCents: true },
          });
          if (existingSnap && existingSnap.cnyPriceCents <= entry.cnyPriceCents) {
            continue;
          }

          await db.priceSnapshot.upsert({
            where: {
              productId_platform_snapshotDate: {
                productId: entry.productId,
                platform: entry.platform,
                snapshotDate: dateObj,
              },
            },
            update: { cnyPriceCents: entry.cnyPriceCents },
            create: {
              productId: entry.productId,
              platform: entry.platform,
              cnyPriceCents: entry.cnyPriceCents,
              snapshotDate: dateObj,
            },
          });
          count += 1;
        }
        return count;
      };

      snapshotsUpserted =
        typeof this.prisma.$transaction === 'function'
          ? await this.prisma.$transaction((tx) => persistSnapshots(tx))
          : await persistSnapshots(this.prisma);
    }

    let coversUpdated = 0;
    if (
      !options.dryRun &&
      coverCandidateByProduct.size > 0 &&
      typeof this.prisma.toyProduct?.update === 'function'
    ) {
      const candidateIds = Array.from(coverCandidateByProduct.keys());
      const productRows = await this.prisma.toyProduct.findMany({
        where: { id: { in: candidateIds } },
        select: { id: true, coverUrl: true },
      });
      for (const row of productRows) {
        if (!isPlaceholderCoverUrl(row.coverUrl)) {
          continue;
        }
        const candidateUrl = coverCandidateByProduct.get(row.id);
        if (!candidateUrl) {
          continue;
        }
        try {
          await this.prisma.toyProduct.update({
            where: { id: row.id },
            data: { coverUrl: candidateUrl },
          });
          coversUpdated += 1;
        } catch (error) {
          const message = sanitizeErrorSummary(error);
          this.logger.warn(`更新商品封面图失败 productId=${row.id}: ${message}`);
        }
      }
      if (coversUpdated > 0) {
        this.invalidateProductCache();
      }
    }

    if (persistedCount > 0 || snapshotsUpserted > 0 || coversUpdated > 0) {
      await this.redisService.delByPrefix(SEARCH_CACHE_PREFIX);
    }

    this.logger.log(
      `报价自动归类完成 total=${offers.length} matched=${matched.length} ambiguous=${ambiguous.length} unmatched=${unmatched.length} rejected=${filtered.rejected.length} persisted=${persistedCount} coversUpdated=${coversUpdated}`,
    );

    return {
      totalInput: offers.length,
      matched,
      ambiguous,
      unmatched,
      rejected: filtered.rejected,
      persistedCount,
      snapshotsUpserted,
      coversUpdated,
      warnings,
    };
  }

  private async loadHistoricalMedians(productIds: string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (productIds.length === 0) return result;

    const perProductSnapshots = await Promise.all(
      productIds.map((productId) =>
        this.prisma.priceSnapshot.findMany({
          where: { productId },
          select: { productId: true, cnyPriceCents: true },
          orderBy: { snapshotDate: 'desc' },
          take: 30,
        }),
      ),
    );

    for (let i = 0; i < productIds.length; i += 1) {
      const prices = perProductSnapshots[i].map((snap) => snap.cnyPriceCents);
      const median = computeMedian(prices);
      if (median !== null) {
        result.set(productIds[i], median);
      }
    }
    return result;
  }

  private async loadExistingListings(
    offers: NormalizedOffer[],
    candidateProductIds: string[],
  ): Promise<ExistingListingIndex> {
    const index = new ExistingListingIndex();
    if (offers.length === 0) return index;

    const orConditions: Array<Record<string, unknown>> = offers.map((offer) => ({
      platform: offer.platform,
      externalItemId: offer.externalItemId,
    }));

    const hasTaobao = offers.some((offer) => offer.platform === PlatformCode.TAOBAO);
    if (hasTaobao) {
      if (candidateProductIds.length > 0) {
        orConditions.push({
          platform: PlatformCode.TAOBAO,
          productId: { in: candidateProductIds },
        });
      }

      const taobaoDynamicSuffixes = new Set<string>();
      for (const offer of offers) {
        if (offer.platform === PlatformCode.TAOBAO && isTaobaoDynamicItemId(offer.externalItemId)) {
          const stableId = extractTaobaoStableItemId(offer.externalItemId);
          if (stableId) {
            taobaoDynamicSuffixes.add(stableId);
          }
        }
      }
      for (const suffix of taobaoDynamicSuffixes) {
        orConditions.push({
          platform: PlatformCode.TAOBAO,
          externalItemId: { endsWith: `-${suffix}` },
        });
      }
    }

    const rows = await this.prisma.platformListing.findMany({
      where: {
        OR: orConditions,
      },
      select: {
        id: true,
        productId: true,
        platform: true,
        externalItemId: true,
        shopName: true,
        title: true,
        jumpType: true,
        jumpPayload: true,
        lastSyncedAt: true,
        updatedAt: true,
      },
    });

    for (const row of rows) {
      index.add(row as ExistingListingRecord);
    }
    return index;
  }
}
