import type { PaginationQuery } from './common.js';
import type {
  CurrencyCode,
  ItemCondition,
  JumpType,
  PlatformCode,
  SortOrder,
  ToyCategory,
} from './enums.js';

/** 玩具商品摘要信息（用于搜索列表与首页榜单） */
export interface ProductSummaryDto {
  id: string;
  name: string;
  series?: string;
  modelCode?: string;
  brandName: string;
  category: ToyCategory;
  coverUrl: string;
  releaseDate?: string;
  officialPriceCents?: number;
  lowestCnyPriceCents?: number | null;
  premiumRatePercent?: number | null;
  offerCount: number;
}

/** 单平台报价信息 */
export interface PlatformOfferDto {
  id: string;
  platform: PlatformCode;
  externalItemId: string;
  title: string;
  shopName?: string;
  condition: ItemCondition;
  currency: CurrencyCode;
  originalPriceAmount: number;
  cnyPriceCents: number;
  inStock: boolean;
  jumpType: JumpType;
  jumpPayload: string;
  updatedAt: string;
}

/** 按需生成的报价跳转参数（含小程序直达、淘口令与降级兜底信息） */
export interface OfferJumpDto {
  offerId: string;
  platform: PlatformCode;
  jumpType: JumpType;
  jumpPayload: string;
  miniProgram?: {
    appId: string;
    path: string;
  };
  copyCode?: string;
  fallbackUrl?: string;
  source: 'live' | 'cache' | 'fallback';
}

/** 历史价格曲线点位 */
export interface PricePointDto {
  date: string;
  platform: PlatformCode;
  cnyPriceCents: number;
}

/** 玩具商品详情（含多平台比价与历史价格趋势） */
export interface ProductDetailDto extends ProductSummaryDto {
  barcode?: string;
  releaseDate?: string;
  officialCurrency?: CurrencyCode;
  officialOriginalAmount?: number;
  offers: PlatformOfferDto[];
  priceHistory: PricePointDto[];
  isFavorited: boolean;
}

/** 商品搜索查询参数 */
export interface SearchProductsQuery extends PaginationQuery {
  keyword?: string;
  category?: ToyCategory;
  brandId?: string;
  platform?: PlatformCode;
  minPriceCents?: number;
  maxPriceCents?: number;
  sort?: SortOrder;
}

/** 降价提醒订阅信息 */
export interface PriceAlertDto {
  id: string;
  productId: string;
  productName: string;
  targetCnyPriceCents: number;
  enabled: boolean;
  createdAt: string;
}

/** 创建降价提醒请求 */
export interface CreatePriceAlertRequest {
  productId: string;
  targetCnyPriceCents: number;
}
