import type { PlatformCode, ToyCategory } from '@toy-price/api-types';
import type { RejectedOffer } from '../adapters/offer-filter';
import type {
  NormalizedOffer,
  PlatformSearchStat,
  PlatformSearchStatus,
} from '../adapters/platform-adapter.interface';

export type OfferCategory = 'GUNDAM' | 'BLIND_BOX' | 'UNKNOWN';

export type Scale = '1/12' | '1/48' | '1/60' | '1/72' | '1/100' | '1/144';

export type Grade =
  | 'PG'
  | 'MG'
  | 'MGEX'
  | 'MGSD'
  | 'RG'
  | 'HG'
  | 'HGUC'
  | 'HGCE'
  | 'HGIBO'
  | 'HGTWFM'
  | 'FM'
  | 'RE100'
  | 'SD'
  | 'EG'
  | 'METAL_ROBOT_SPIRITS'
  | 'METAL_BUILD'
  | 'ROBOT_SPIRITS'
  | 'GFFMC'
  | 'SOUL_OF_CHOGOKIN'
  | 'CHOGOKIN'
  | 'SHF'
  | 'METAL_STRUCTURE'
  | 'MEGA_SIZE'
  | 'HIRM'
  | 'FIGUARTS_ZERO'
  | 'SR_CHOGOKIN';

export type GundamFlag =
  | 'LIMITED'
  | 'PB'
  | 'GUNDAM_BASE'
  | 'PLATED'
  | 'CLEAR_COLOR'
  | 'TITANIUM'
  | 'METALLIC'
  | 'GLOW'
  | 'REISSUE'
  | 'PREORDER';

export type BlindBoxSpec =
  | 'SINGLE_BOX'
  | 'BOX_SET'
  | 'CASE'
  | 'MEGA_400'
  | 'MEGA_1000'
  | 'PLUSH'
  | 'PENDANT'
  | 'MINI_BEAN'
  | 'FIGURINE';

export type Determinacy = 'RANDOM' | 'CONFIRM' | 'HIDDEN' | 'FULL_SET';

export interface GundamSignals {
  readonly brandKey: string | null;
  readonly scales: readonly Scale[];
  readonly grades: readonly Grade[];
  /** 跨系列官方套装/连接件允许共现的线别集合（用于豁免 RG + HG 等合法 multi_grade 冲突） */
  readonly crossSeriesGrades?: readonly Grade[];
  readonly negatedGrades: readonly Grade[];
  readonly modelFamilies: readonly string[];
  readonly modelVariants: readonly string[];
  readonly variantKey: string | null;
  readonly acceptedVariantKeys?: readonly (string | null)[];
  readonly collabKey: string | null;
  /** 明确周年纪念数字（如 10 / 20 / 30 / 35 / 50），用于隔离不同周年版避免串台 */
  readonly anniversaryNumber?: number | null;
  readonly kaijuKeys: readonly string[];
  readonly bundleTerms: readonly string[];
  readonly isPrizeFigure: boolean;
  readonly version: string | null;
  readonly flags: readonly GundamFlag[];
  readonly workSeries: string | null;
  readonly aliasKeys: readonly string[];
  /** 报价标题明确为独立配件包/不含主体（仅允许匹配纯配件/扩展装备 SKU） */
  readonly isStandaloneAccessory?: boolean;
  /** 目标 SKU 属于纯配件/扩展装备（非“本体+配件”套装） */
  readonly isPureExpansion?: boolean;
  /** 目标 SKU 属于目录限定/网络限定子类（允许报价附带 PB/限定渠道说明） */
  readonly isLimitedEdition?: boolean;
  /** TRANS-AM 语境下是否显式标明“彩透/彩色透”（用于区分 TRANS-AM彩透 与老款 Trans-AM 透明Ver.） */
  readonly isTransAmColorClear?: boolean;
  readonly internalConflicts: readonly string[];
}

export interface BlindBoxSignals {
  readonly brandKey: string | null;
  readonly ipKey: string | null;
  readonly seriesKey: string | null;
  readonly specs: readonly BlindBoxSpec[];
  readonly determinacy: Determinacy | null;
  readonly edition: string | null;
  readonly sizePct: number | null;
  readonly internalConflicts: readonly string[];
}

export type OfferSignals =
  | {
      readonly category: 'GUNDAM';
      readonly barcodes: readonly string[];
      readonly gundam: GundamSignals;
      readonly nameTokens: readonly string[];
      readonly normalizedTitle: string;
    }
  | {
      readonly category: 'BLIND_BOX';
      readonly barcodes: readonly string[];
      readonly blindBox: BlindBoxSignals;
      readonly nameTokens: readonly string[];
      readonly normalizedTitle: string;
    }
  | {
      readonly category: 'UNKNOWN';
      readonly barcodes: readonly string[];
      readonly reason: string;
      readonly nameTokens: readonly string[];
      readonly normalizedTitle: string;
    };

export interface ProductSignals {
  readonly productId: string;
  readonly category: OfferCategory;
  readonly brandKey: string | null;
  readonly barcode: string | null;
  readonly gundam?: GundamSignals;
  readonly blindBox?: BlindBoxSignals;
  readonly officialPriceCents: number | null;
  readonly nameTokens: readonly string[];
}

export interface ProductMatchProjection {
  readonly id: string;
  readonly name: string;
  readonly aliases: unknown;
  readonly category: ToyCategory | OfferCategory | string;
  readonly series: string | null;
  readonly modelCode: string | null;
  readonly barcode: string | null;
  readonly officialPriceCents: number | null;
  readonly brand?: {
    readonly name: string;
    readonly nameZh: string;
  } | null;
}

export type DimensionName =
  | 'barcode'
  | 'modelFamily'
  | 'modelVariant'
  | 'variantKey'
  | 'collabKey'
  | 'grade'
  | 'scale'
  | 'version'
  | 'flags'
  | 'workSeries'
  | 'alias'
  | 'ip'
  | 'seriesKey'
  | 'spec'
  | 'determinacy'
  | 'edition'
  | 'sizePct'
  | 'nameTokens';

export interface DimensionResult {
  readonly dimension: DimensionName;
  readonly status: 'match' | 'partial' | 'mismatch' | 'unknown';
  readonly weight: number;
  readonly earned: number;
}

export interface ScoredCandidate {
  readonly productId: string;
  readonly score: number;
  readonly observedWeight: number;
  readonly structuralObservedWeight: number;
  readonly sufficientEvidence: boolean;
  readonly criticalMissing: readonly DimensionName[];
  readonly hardVetoes: readonly string[];
  readonly exemptedConflicts?: readonly string[];
  readonly strongEvidence: readonly DimensionName[];
  readonly dimensions: readonly DimensionResult[];
}

export type ConfidenceLevel = 'MATCHED' | 'AMBIGUOUS' | 'UNMATCHED';

export type MatchReasonCode =
  | 'ok'
  | 'unclassifiable_category'
  | 'title_internal_conflict'
  | 'missing_line_anchor'
  | 'no_candidate'
  | 'all_vetoed'
  | 'missing_strong_evidence'
  | 'insufficient_evidence_weight'
  | 'critical_field_missing'
  | 'low_score'
  | 'ambiguous_margin'
  | 'price_outlier'
  | 'price_suspicious'
  | 'manual_locked';

export interface MatchPolicy {
  readonly matchedScore: number;
  readonly ambiguousScore: number;
  readonly minMargin: number;
  readonly minGundamStructuralWeight: number;
  readonly minBlindBoxStructuralWeight: number;
  readonly priceRatioFloor: number;
  readonly priceRatioCeil: number;
  readonly specialPriceRatioFloor: number;
  readonly specialPriceRatioCeil: number;
  /** METAL BUILD 常规/早期绝版成品相对官价最高倍率（仅对 METAL_BUILD 本体生效） */
  readonly metalBuildPriceRatioCeil: number;
  /** METAL BUILD 限定/会场/高溢价成品相对官价最高倍率（仅对 METAL_BUILD 本体生效） */
  readonly metalBuildSpecialPriceRatioCeil: number;
  /** METAL BUILD 纯扩展装备/配件包相对官价最高倍率（拦截本体+配件合售高价污染纯配件包 SKU） */
  readonly metalBuildExpansionPriceRatioCeil: number;
  readonly medianDeviationRatio: number;
  /** 跨平台回退中位数的最大向下偏离比例（避免拼多多高溢价中位数误杀淘宝正常现货好价） */
  readonly crossPlatformMedianDeviationRatio: number;
  readonly maxCandidatesReported: number;
}

export const DEFAULT_MATCH_POLICY: MatchPolicy = {
  matchedScore: 0.8,
  ambiguousScore: 0.4,
  minMargin: 0.12,
  minGundamStructuralWeight: 0.32,
  minBlindBoxStructuralWeight: 0.6,
  priceRatioFloor: 0.4,
  priceRatioCeil: 3.0,
  specialPriceRatioFloor: 0.5,
  specialPriceRatioCeil: 6.0,
  metalBuildPriceRatioCeil: 6.0,
  metalBuildSpecialPriceRatioCeil: 8.0,
  metalBuildExpansionPriceRatioCeil: 3.5,
  medianDeviationRatio: 0.3,
  crossPlatformMedianDeviationRatio: 0.5,
  maxCandidatesReported: 3,
};

export function createMatchPolicy(overrides: Partial<MatchPolicy> = {}): MatchPolicy {
  return {
    ...DEFAULT_MATCH_POLICY,
    ...overrides,
  };
}

export interface ClassificationResult {
  readonly offerKey: string;
  readonly confidence: ConfidenceLevel;
  readonly category: OfferCategory;
  readonly productId: string | null;
  readonly score: number | null;
  readonly margin: number | null;
  readonly reason: MatchReasonCode;
  readonly candidates: readonly ScoredCandidate[];
  readonly warnings: readonly string[];
}

export type PriceGuardStatus = 'ok' | 'price_outlier' | 'price_suspicious';

export interface ClassifiedOfferEntry {
  readonly offer: NormalizedOffer;
  readonly cnyPriceCents: number;
  readonly classification: ClassificationResult;
  readonly action?:
    | 'created'
    | 'updated'
    | 'manual_binding_preserved'
    | 'rebind_pending'
    | 'rebound'
    | 'skipped_price_guard'
    | 'dry_run';
}

export type DiscoverPaginationStopReason =
  | 'already_satisfied'
  | 'target_reached'
  | 'rate_limit_or_circuit'
  | 'error'
  | 'upstream_exhausted'
  | 'duplicate_tail'
  | 'empty_page_stop'
  | 'max_raw_reached'
  | 'max_pages_reached'
  | 'skipped';

export interface PlatformPaginationStat {
  readonly platform: PlatformCode;
  readonly pagesFetched: number;
  readonly upstreamRawTotal: number;
  readonly dedupedUniqueTotal: number;
  readonly existingTargetCount: number;
  readonly newValidTargetCount: number;
  readonly stopReason: DiscoverPaginationStopReason;
  readonly listIdUsed?: boolean;
  readonly errorCode?: string;
}

export interface ClassifyReport {
  readonly totalInput: number;
  readonly matched: readonly ClassifiedOfferEntry[];
  readonly ambiguous: readonly ClassifiedOfferEntry[];
  readonly unmatched: readonly ClassifiedOfferEntry[];
  readonly rejected: readonly RejectedOffer[];
  readonly persistedCount: number;
  readonly snapshotsUpserted: number;
  readonly coversUpdated?: number;
  readonly warnings: readonly string[];
  readonly byPlatform?: Partial<Record<PlatformCode, PlatformSearchStat>>;
  readonly paginationByPlatform?: Partial<Record<PlatformCode, PlatformPaginationStat>>;
}

export interface TaobaoBackfillProductInput {
  readonly id?: string;
  readonly name?: string | null;
  readonly series?: string | null;
  readonly modelCode?: string | null;
  readonly brand?: {
    readonly name?: string | null;
    readonly nameZh?: string | null;
  } | null;
}

export interface BackfillTaobaoPromoOptions {
  auditOnly?: boolean;
  dryRun?: boolean;
  maxProducts?: number;
  offset?: number;
  taobaoLimit?: number;
  writeSnapshots?: boolean;
  productIds?: readonly string[];
  /** 外部检索间节流间隔（毫秒，默认 250ms；单测可传 0） */
  delayMs?: number;
  /** 可注入休眠实现（便于离线单测验证节流行为） */
  sleep?: (ms: number) => Promise<void>;
}

export interface BackfillTaobaoPromoItem {
  readonly productId: string;
  readonly productName: string;
  readonly searchKeyword: string;
  readonly affectedListingCount: number;
  readonly matchedCount: number;
  readonly persistedCount: number;
  readonly repairedCount: number;
  readonly remainingAffectedListingCount: number;
  readonly taobaoStatus: PlatformSearchStatus;
  readonly warning?: string;
}

export interface BackfillTaobaoPromoReport {
  readonly auditOnly: boolean;
  readonly dryRun: boolean;
  readonly totalAffectedListings: number;
  readonly totalAffectedProducts: number;
  readonly processedProducts: number;
  readonly remainingProducts: number;
  readonly nextOffset?: number;
  readonly totalRepairedListings?: number;
  readonly items: readonly BackfillTaobaoPromoItem[];
}
