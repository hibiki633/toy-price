import type { CurrencyCode, ItemCondition, JumpType, PlatformCode } from '@toy-price/api-types';

/** 标准化后的跨平台商品报价结构 */
export interface NormalizedOffer {
  platform: PlatformCode;
  externalItemId: string;
  title: string;
  shopName?: string;
  condition: ItemCondition;
  currency: CurrencyCode;
  originalPriceAmount: number;
  inStock: boolean;
  jumpType: JumpType;
  jumpPayload: string;
  imageUrl?: string;
}

/** 平台按需转链返回的跳转目标（小程序直达、淘口令或降级链接） */
export interface OfferPromotionJump {
  miniProgram?: {
    appId: string;
    path: string;
  };
  copyCode?: string;
  fallbackUrl?: string;
}

/** 单平台关键词检索状态 */
export type PlatformSearchStatus = 'ok' | 'error' | 'skipped';

/** 单平台关键词检索可观测元数据 */
export interface PlatformSearchStat {
  platform: PlatformCode;
  status: PlatformSearchStatus;
  rawCount: number;
  durationMs: number;
  retryCount: number;
  errorCode?: string;
  errorMessage?: string;
}

/** 适配器带可观测统计的关键词检索结果 */
export interface AdapterSearchResult {
  offers: NormalizedOffer[];
  stat: PlatformSearchStat;
}

/** 跨平台检索附加选项 */
export interface SearchAllOptions {
  limitByPlatform?: Partial<Record<PlatformCode, number>>;
}

/** 跨平台原始检索聚合结果（含报价与按平台可观测统计） */
export interface SearchAllRawResult {
  offers: NormalizedOffer[];
  byPlatform: Partial<Record<PlatformCode, PlatformSearchStat>>;
}

/** 各电商/二手平台统一适配器接口 */
export interface PlatformAdapter {
  readonly platform: PlatformCode;
  readonly isConfigured: boolean;
  searchByKeyword(keyword: string, limit?: number): Promise<NormalizedOffer[]>;
  searchByKeywordWithMeta?(keyword: string, limit?: number): Promise<AdapterSearchResult>;
  fetchByExternalId(externalItemId: string): Promise<NormalizedOffer | null>;
  generatePromotionJump?(target: string): Promise<OfferPromotionJump | null>;
}
