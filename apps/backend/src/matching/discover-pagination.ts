import { PlatformCode, type CurrencyCode } from '@toy-price/api-types';
import { convertToCnyCents } from '@toy-price/shared';
import {
  buildOfferDedupeKey,
  filterAndDedupeOffers,
  isMbCrossboneX3BaseExemptionCandidate,
  type OfferFilterOptions,
} from '../adapters/offer-filter';
import type {
  AdapterSearchOptions,
  AdapterSearchResult,
  NormalizedOffer,
  PlatformSearchStat,
} from '../adapters/platform-adapter.interface';
import { extractTaobaoStableItemId } from '../adapters/taobao.adapter';
import type {
  DiscoverPaginationStopReason,
  MatchPolicy,
  OfferCategory,
  PlatformPaginationStat,
  ProductSignals,
} from './matching.types';
import {
  applyPriceGuard,
  decide,
  isMbCrossboneX3Product,
  isSpecialProductSignals,
  parseOfferSignals,
  rankCandidates,
} from './offer-matcher';

export const DEFAULT_PAGINATION_MAX_PAGES = 3;
export const DEFAULT_PAGINATION_EMPTY_PAGE_STOP = 1;
export const DEFAULT_PAGINATION_PAGE_DELAY_MS = 1000;

const RATE_LIMIT_OR_CIRCUIT_ERROR_CODES = new Set([
  'DUO_ID_RESTRICTED',
  'CIRCUIT_OPEN_DUO_LIMIT',
  'RATE_LIMIT',
  'HTTP_429',
]);

interface DedupeSlot {
  offer: NormalizedOffer;
  cnyPriceCents: number;
}

function tryConvertCnyCents(offer: NormalizedOffer): number {
  try {
    const cents = convertToCnyCents(offer.originalPriceAmount, offer.currency as CurrencyCode);
    return Number.isFinite(cents) && cents > 0 ? cents : Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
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

/**
 * 单平台跨页去重池：
 * - 同时维护 `platform + stableExternalId`（淘宝复用 extractTaobaoStableItemId）与 L0 `buildOfferDedupeKey`
 * - 同一稳定商品或同店同标题跨页重现时保留最低价报价，且不重复计入新增唯一条数
 */
export class PlatformOfferDedupePool {
  private nextSlotId = 1;
  private readonly slots = new Map<number, DedupeSlot>();
  private readonly slotByStableKey = new Map<string, number>();
  private readonly slotByDedupeKey = new Map<string, number>();

  private buildStableKey(offer: NormalizedOffer): string | null {
    const stableId =
      offer.platform === PlatformCode.TAOBAO
        ? extractTaobaoStableItemId(offer.externalItemId)
        : typeof offer.externalItemId === 'string'
          ? offer.externalItemId.trim()
          : '';
    if (!stableId) {
      return null;
    }
    return `${offer.platform}:${stableId}`;
  }

  private mergeSlots(targetSlotId: number, absorbedSlotId: number): void {
    if (targetSlotId === absorbedSlotId) {
      return;
    }
    const target = this.slots.get(targetSlotId);
    const absorbed = this.slots.get(absorbedSlotId);
    if (!target || !absorbed) {
      return;
    }
    if (absorbed.cnyPriceCents < target.cnyPriceCents) {
      target.offer = absorbed.offer;
      target.cnyPriceCents = absorbed.cnyPriceCents;
    }
    for (const [key, slotId] of this.slotByStableKey.entries()) {
      if (slotId === absorbedSlotId) {
        this.slotByStableKey.set(key, targetSlotId);
      }
    }
    for (const [key, slotId] of this.slotByDedupeKey.entries()) {
      if (slotId === absorbedSlotId) {
        this.slotByDedupeKey.set(key, targetSlotId);
      }
    }
    this.slots.delete(absorbedSlotId);
  }

  addPage(offers: readonly NormalizedOffer[]): { newlySeenCount: number } {
    let newlySeenCount = 0;

    for (const offer of offers) {
      const stableKey = this.buildStableKey(offer);
      const dedupeKey = buildOfferDedupeKey(offer);
      const cnyPriceCents = tryConvertCnyCents(offer);

      const stableSlotId = stableKey ? this.slotByStableKey.get(stableKey) : undefined;
      const dedupeSlotId = this.slotByDedupeKey.get(dedupeKey);

      if (stableSlotId === undefined && dedupeSlotId === undefined) {
        const slotId = this.nextSlotId++;
        this.slots.set(slotId, { offer, cnyPriceCents });
        if (stableKey) {
          this.slotByStableKey.set(stableKey, slotId);
        }
        this.slotByDedupeKey.set(dedupeKey, slotId);
        newlySeenCount += 1;
        continue;
      }

      const canonicalSlotId = stableSlotId ?? dedupeSlotId!;
      if (
        stableSlotId !== undefined &&
        dedupeSlotId !== undefined &&
        stableSlotId !== dedupeSlotId
      ) {
        this.mergeSlots(canonicalSlotId, dedupeSlotId);
      }

      const existing = this.slots.get(canonicalSlotId);
      if (existing && cnyPriceCents < existing.cnyPriceCents) {
        existing.offer = offer;
        existing.cnyPriceCents = cnyPriceCents;
      }
      if (stableKey) {
        this.slotByStableKey.set(stableKey, canonicalSlotId);
      }
      this.slotByDedupeKey.set(dedupeKey, canonicalSlotId);
    }

    return { newlySeenCount };
  }

  getOffers(): NormalizedOffer[] {
    return Array.from(this.slots.values()).map((slot) => slot.offer);
  }

  get size(): number {
    return this.slots.size;
  }
}

export function classifyPaginationFailureReason(
  stat: Pick<PlatformSearchStat, 'status' | 'errorCode'>,
): DiscoverPaginationStopReason {
  const code = stat.errorCode?.trim().toUpperCase();
  if (code && RATE_LIMIT_OR_CIRCUIT_ERROR_CODES.has(code)) {
    return 'rate_limit_or_circuit';
  }
  if (stat.status === 'error') {
    return 'error';
  }
  return 'skipped';
}

export interface TargetValidityEvalContext {
  readonly targetProductId: string;
  readonly productPool: readonly ProductSignals[];
  readonly productById: ReadonlyMap<string, ProductSignals>;
  readonly categoryCounts: ReadonlyMap<OfferCategory, number>;
  readonly historicalMedianByProduct: ReadonlyMap<string, number>;
  readonly historicalMedianByProductPlatform?: ReadonlyMap<string, number>;
  readonly policy: MatchPolicy;
  readonly filterOptions?: OfferFilterOptions;
}

/**
 * 基于单平台已累积去重池评估有效目标命中数：
 * - 严格仅计入通过 L0 过滤 + L1~L3 匹配 + L4 价格守卫（含历史中位数、批次中位数与 Task 143 线别底价）
 *   且最终 `confidence === 'MATCHED'` 且 `productId === targetProductId` 的去重报价。
 * - 注意：分页过程中的增量评估属于针对单平台累积池的尽力/上界早停触发器；
 *   所有平台分页完成后仍会执行一次跨平台统一 classifyOffers 作为落库前的最终权威判定（跨平台中位数变化时以最终结果为准）。
 */
export function countValidTargetMatches(
  accumulatedOffers: readonly NormalizedOffer[],
  ctx: TargetValidityEvalContext,
): number {
  if (accumulatedOffers.length === 0) {
    return 0;
  }

  const filtered = filterAndDedupeOffers([...accumulatedOffers], ctx.filterOptions);
  const keptDedupeKeys = new Set<string>(filtered.kept.map((offer) => buildOfferDedupeKey(offer)));
  const x3BaseExemptOffers: NormalizedOffer[] = [];
  const x3BaseExemptByKey = new Map<string, { offer: NormalizedOffer; cnyPriceCents: number }>();
  for (const rej of filtered.rejected) {
    if (rej.reason !== 'accessory:base') continue;
    const cnyPriceCents = tryConvertCnyCents(rej.offer);
    if (
      !Number.isFinite(cnyPriceCents) ||
      !isMbCrossboneX3BaseExemptionCandidate(rej.offer.title, cnyPriceCents, ctx.filterOptions)
    ) {
      continue;
    }
    const offerKey = `${rej.offer.platform}:${rej.offer.externalItemId}`;
    const signals = parseOfferSignals(rej.offer.title);
    const categoryCount = ctx.categoryCounts.get(signals.category) ?? 0;
    const ranked = rankCandidates(signals, ctx.productPool, ctx.policy);
    const preDecision = decide(offerKey, signals, ranked, 'ok', ctx.policy, categoryCount);
    const matchedProd =
      preDecision.confidence === 'MATCHED' && preDecision.productId
        ? ctx.productById.get(preDecision.productId)
        : undefined;
    if (!isMbCrossboneX3Product(matchedProd)) continue;
    const dedupeKey = buildOfferDedupeKey(rej.offer);
    if (keptDedupeKeys.has(dedupeKey)) continue;
    const prev = x3BaseExemptByKey.get(dedupeKey);
    if (!prev || cnyPriceCents < prev.cnyPriceCents) {
      x3BaseExemptByKey.set(dedupeKey, { offer: rej.offer, cnyPriceCents });
    }
  }
  for (const entry of x3BaseExemptByKey.values()) {
    x3BaseExemptOffers.push(entry.offer);
  }
  const effectiveKept = [...filtered.kept, ...x3BaseExemptOffers];
  if (effectiveKept.length === 0) {
    return 0;
  }

  const prepared: Array<{
    platform: PlatformCode;
    offerKey: string;
    cnyPriceCents: number;
    signals: ReturnType<typeof parseOfferSignals>;
    ranked: ReturnType<typeof rankCandidates>;
    categoryCount: number;
  }> = [];
  const batchPricesByProductPlatform = new Map<string, number[]>();
  const batchPricesByProduct = new Map<string, number[]>();

  for (const offer of effectiveKept) {
    const cnyPriceCents = convertToCnyCents(
      offer.originalPriceAmount,
      offer.currency as CurrencyCode,
    );
    const offerKey = `${offer.platform}:${offer.externalItemId}`;
    const signals = parseOfferSignals(offer.title);
    const categoryCount = ctx.categoryCounts.get(signals.category) ?? 0;
    const ranked = rankCandidates(signals, ctx.productPool, ctx.policy);
    const prePriceDecision = decide(offerKey, signals, ranked, 'ok', ctx.policy, categoryCount);
    if (prePriceDecision.confidence === 'MATCHED' && prePriceDecision.productId) {
      const preProduct = ctx.productById.get(prePriceDecision.productId);
      const preStaticPriceGuard = preProduct
        ? applyPriceGuard(
            cnyPriceCents,
            preProduct.officialPriceCents,
            null,
            isSpecialProductSignals(preProduct),
            ctx.policy,
            preProduct,
          )
        : 'ok';
      if (preStaticPriceGuard === 'ok') {
        const list = batchPricesByProduct.get(prePriceDecision.productId) ?? [];
        list.push(cnyPriceCents);
        batchPricesByProduct.set(prePriceDecision.productId, list);
        const platformKey = `${prePriceDecision.productId}::${offer.platform}`;
        const platformList = batchPricesByProductPlatform.get(platformKey) ?? [];
        platformList.push(cnyPriceCents);
        batchPricesByProductPlatform.set(platformKey, platformList);
      }
    }
    prepared.push({
      platform: offer.platform,
      offerKey,
      cnyPriceCents,
      signals,
      ranked,
      categoryCount,
    });
  }

  let validCount = 0;
  for (const item of prepared) {
    const topId = item.ranked[0]?.productId;
    if (topId !== ctx.targetProductId) {
      continue;
    }
    const topProduct = ctx.productById.get(topId);
    const platformKey = `${topId}::${item.platform}`;
    const samePlatformHist = ctx.historicalMedianByProductPlatform?.get(platformKey) ?? null;
    const samePlatformBatchPrices = batchPricesByProductPlatform.get(platformKey);
    const samePlatformBatch =
      samePlatformBatchPrices && samePlatformBatchPrices.length >= 2
        ? computeMedian(samePlatformBatchPrices)
        : null;
    const samePlatformMedian = samePlatformHist ?? samePlatformBatch;

    const overallHist = ctx.historicalMedianByProduct.get(topId) ?? null;
    const allBatchPrices = batchPricesByProduct.get(topId);
    const overallBatch =
      allBatchPrices && allBatchPrices.length >= 3 ? computeMedian(allBatchPrices) : null;
    const crossPlatformMedian = overallHist ?? overallBatch;

    const effectiveMedian = samePlatformMedian ?? crossPlatformMedian;
    const isCrossPlatformMedian = samePlatformMedian === null && crossPlatformMedian !== null;
    const isBatchMedian =
      samePlatformMedian !== null
        ? samePlatformHist === null
        : crossPlatformMedian !== null && overallHist === null;

    const priceGuard = topProduct
      ? applyPriceGuard(
          item.cnyPriceCents,
          topProduct.officialPriceCents,
          effectiveMedian,
          isSpecialProductSignals(topProduct),
          ctx.policy,
          topProduct,
          isCrossPlatformMedian,
          isBatchMedian,
        )
      : 'ok';

    const classification = decide(
      item.offerKey,
      item.signals,
      item.ranked,
      priceGuard,
      ctx.policy,
      item.categoryCount,
    );

    if (
      classification.confidence === 'MATCHED' &&
      classification.productId === ctx.targetProductId
    ) {
      validCount += 1;
    }
  }

  return validCount;
}

export interface PaginatePlatformParams {
  readonly platform: PlatformCode;
  readonly keyword: string;
  readonly pageSize: number;
  readonly targetValidPerPlatform: number;
  readonly maxPages: number;
  readonly emptyPageStop: number;
  readonly maxRawPerPlatform?: number;
  readonly pageDelayMs: number;
  readonly topUpExisting: boolean;
  readonly existingTargetCount: number;
  readonly evalContext: TargetValidityEvalContext;
  readonly fetchPage: (
    platform: PlatformCode,
    keyword: string,
    limit: number,
    options: AdapterSearchOptions,
  ) => Promise<AdapterSearchResult>;
  readonly sleep: (ms: number) => Promise<void>;
}

export interface PaginatePlatformResult {
  readonly offers: NormalizedOffer[];
  readonly stat: PlatformSearchStat;
  readonly pagination: PlatformPaginationStat;
}

/**
 * 单平台独立动态翻页与有效命中早停循环
 */
export async function paginateSinglePlatform(
  params: PaginatePlatformParams,
): Promise<PaginatePlatformResult> {
  const {
    platform,
    keyword,
    pageSize,
    targetValidPerPlatform,
    maxPages,
    emptyPageStop,
    maxRawPerPlatform,
    pageDelayMs,
    topUpExisting,
    existingTargetCount,
    evalContext,
    fetchPage,
    sleep,
  } = params;

  const effectiveExistingCount = topUpExisting ? Math.max(0, existingTargetCount) : 0;

  if (pageSize <= 0) {
    return {
      offers: [],
      stat: {
        platform,
        status: 'skipped',
        rawCount: 0,
        durationMs: 0,
        retryCount: 0,
        errorCode: 'LIMIT_ZERO',
      },
      pagination: {
        platform,
        pagesFetched: 0,
        upstreamRawTotal: 0,
        dedupedUniqueTotal: 0,
        existingTargetCount: effectiveExistingCount,
        newValidTargetCount: 0,
        stopReason: 'skipped',
        errorCode: 'LIMIT_ZERO',
      },
    };
  }

  if (topUpExisting && effectiveExistingCount >= targetValidPerPlatform) {
    return {
      offers: [],
      stat: {
        platform,
        status: 'skipped',
        rawCount: 0,
        durationMs: 0,
        retryCount: 0,
        errorCode: 'ALREADY_SATISFIED',
      },
      pagination: {
        platform,
        pagesFetched: 0,
        upstreamRawTotal: 0,
        dedupedUniqueTotal: 0,
        existingTargetCount: effectiveExistingCount,
        newValidTargetCount: 0,
        stopReason: 'already_satisfied',
      },
    };
  }

  const dedupePool = new PlatformOfferDedupePool();
  const effectiveMaxRaw = maxRawPerPlatform ?? maxPages * pageSize;

  let pagesFetched = 0;
  let successfulPages = 0;
  let upstreamRawTotal = 0;
  let totalDurationMs = 0;
  let totalRetryCount = 0;
  let currentListId: string | undefined;
  let listIdUsed = false;
  let prevValidCount = 0;
  let consecutiveEmptyValidPages = 0;
  let stopReason: DiscoverPaginationStopReason = 'max_pages_reached';
  let lastErrorCode: string | undefined;
  let lastErrorMessage: string | undefined;
  let lastFailedStatus: PlatformSearchStat['status'] = 'ok';

  for (let page = 1; page <= maxPages; page += 1) {
    if (page > 1 && pageDelayMs > 0) {
      await sleep(pageDelayMs);
    }

    const requestListId = platform === PlatformCode.PINDUODUO ? currentListId : undefined;
    if (requestListId) {
      listIdUsed = true;
    }

    const pageResult = await fetchPage(platform, keyword, pageSize, {
      page,
      ...(requestListId ? { listId: requestListId } : {}),
    });

    totalDurationMs += Math.max(0, Number(pageResult.stat.durationMs) || 0);
    totalRetryCount += Math.max(0, Number(pageResult.stat.retryCount) || 0);

    if (pageResult.stat.status !== 'ok') {
      if (pageResult.stat.status === 'error') {
        pagesFetched += 1;
      }
      lastFailedStatus = pageResult.stat.status;
      lastErrorCode = pageResult.stat.errorCode;
      lastErrorMessage = pageResult.stat.errorMessage;
      stopReason = classifyPaginationFailureReason(pageResult.stat);
      break;
    }

    pagesFetched += 1;
    successfulPages += 1;

    if (platform === PlatformCode.PINDUODUO && pageResult.stat.listId) {
      currentListId = pageResult.stat.listId;
    }

    const pageOffers = Array.isArray(pageResult.offers) ? pageResult.offers : [];
    const pageUpstreamRawCount =
      typeof pageResult.stat.upstreamRawCount === 'number' &&
      Number.isFinite(pageResult.stat.upstreamRawCount)
        ? Math.max(0, Math.trunc(pageResult.stat.upstreamRawCount))
        : pageOffers.length;
    upstreamRawTotal += pageUpstreamRawCount;

    const { newlySeenCount } = dedupePool.addPage(pageOffers);
    const currentValidCount = countValidTargetMatches(dedupePool.getOffers(), evalContext);
    const addedValidOnPage = Math.max(0, currentValidCount - prevValidCount);
    prevValidCount = currentValidCount;

    if (addedValidOnPage === 0) {
      consecutiveEmptyValidPages += 1;
    } else {
      consecutiveEmptyValidPages = 0;
    }

    // 1. 已达目标有效命中条数
    if (effectiveExistingCount + currentValidCount >= targetValidPerPlatform) {
      stopReason = 'target_reached';
      break;
    }

    // 2. 上游数据已耗尽（如淘宝 [15/50001] 或 PDD totalCount 已翻完）
    if (pageUpstreamRawCount === 0 || pageResult.stat.hasMore === false) {
      stopReason = 'upstream_exhausted';
      break;
    }

    // 3. 尾页全重复（上游返回了映射后报价，但跨页去重后 0 新增）
    if (pageUpstreamRawCount > 0 && pageOffers.length > 0 && newlySeenCount === 0) {
      stopReason = 'duplicate_tail';
      break;
    }

    // 4. 连续空收益页早停（含淘宝整页被预售过滤导致 upstreamRawCount > 0 且 offers.length === 0）
    if (consecutiveEmptyValidPages >= emptyPageStop) {
      stopReason = 'empty_page_stop';
      break;
    }

    // 5. 单平台累计上游原始条目达上限
    if (
      upstreamRawTotal >= effectiveMaxRaw &&
      (maxRawPerPlatform !== undefined || page < maxPages)
    ) {
      stopReason = 'max_raw_reached';
      break;
    }

    // 6. 已达最大翻页数
    if (page >= maxPages) {
      stopReason = 'max_pages_reached';
      break;
    }
  }

  const offers = dedupePool.getOffers();
  const finalStatus: PlatformSearchStat['status'] =
    successfulPages > 0 ? 'ok' : lastFailedStatus === 'ok' ? 'ok' : lastFailedStatus;

  return {
    offers,
    stat: {
      platform,
      status: finalStatus,
      rawCount: offers.length,
      upstreamRawCount: upstreamRawTotal,
      durationMs: totalDurationMs,
      retryCount: totalRetryCount,
      ...(lastErrorCode ? { errorCode: lastErrorCode } : {}),
      ...(lastErrorMessage ? { errorMessage: lastErrorMessage } : {}),
    },
    pagination: {
      platform,
      pagesFetched,
      upstreamRawTotal,
      dedupedUniqueTotal: offers.length,
      existingTargetCount: effectiveExistingCount,
      newValidTargetCount: prevValidCount,
      stopReason,
      ...(platform === PlatformCode.PINDUODUO ? { listIdUsed } : {}),
      ...(lastErrorCode ? { errorCode: lastErrorCode } : {}),
    },
  };
}
