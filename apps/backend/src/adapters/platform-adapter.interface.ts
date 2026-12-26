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

/** 单条外部商品刷新状态（区分正常命中、未找到/已下架、上游异常与跳过） */
export type PlatformFetchStatus = 'ok' | 'not_found' | 'error' | 'skipped';

/** 适配器带状态分类的单条商品刷新结果 */
export interface AdapterFetchResult {
  status: PlatformFetchStatus;
  offer: NormalizedOffer | null;
  errorCode?: string;
  errorMessage?: string;
}

/** 单平台关键词检索分页/游标选项 */
export interface AdapterSearchOptions {
  /** 页码（从 1 开始，默认 1） */
  page?: number;
  /** 拼多多分页游标 list_id（由第 1 页返回并在第 2+ 页透传） */
  listId?: string;
}

/** 单平台关键词检索可观测元数据 */
export interface PlatformSearchStat {
  platform: PlatformCode;
  status: PlatformSearchStatus;
  rawCount: number;
  durationMs: number;
  retryCount: number;
  errorCode?: string;
  errorMessage?: string;
  /** 上游 API 原始返回条目数（执行预售/价格映射过滤之前） */
  upstreamRawCount?: number;
  /** 拼多多分页游标 list_id */
  listId?: string;
  /** 拼多多搜索标识 search_id */
  searchId?: string;
  /** 拼多多上游返回总条数 total_count */
  totalCount?: number;
  /** 当可确定时指示上游是否还有下一页 */
  hasMore?: boolean;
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
  searchByKeyword(
    keyword: string,
    limit?: number,
    options?: AdapterSearchOptions,
  ): Promise<NormalizedOffer[]>;
  searchByKeywordWithMeta?(
    keyword: string,
    limit?: number,
    options?: AdapterSearchOptions,
  ): Promise<AdapterSearchResult>;
  fetchByExternalId(externalItemId: string): Promise<NormalizedOffer | null>;
  fetchByExternalIdWithMeta?(externalItemId: string): Promise<AdapterFetchResult>;
  generatePromotionJump?(target: string): Promise<OfferPromotionJump | null>;
}
