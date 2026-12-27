export type ToyCategory = 'GUNDAM' | 'BLIND_BOX';
export type PlatformCode = 'TAOBAO' | 'PINDUODUO' | 'XIANYU' | 'SURUGAYA';
export type CurrencyCode = 'CNY' | 'JPY';
export type ItemCondition = 'NEW' | 'OPENED' | 'USED';
export type JumpType = 'MINI_PROGRAM' | 'COPY_CODE' | 'H5_LINK';
export type SortOrder = 'RELEVANCE' | 'PRICE_ASC' | 'PRICE_DESC' | 'DISCOUNT_DESC';

export interface ApiResponse<T> {
  code: number;
  message: string;
  data: T;
  timestamp: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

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
  lowestCnyPriceCents?: number;
  premiumRatePercent?: number | null;
  offerCount: number;
}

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

export interface PricePointDto {
  date: string;
  platform: PlatformCode;
  cnyPriceCents: number;
}

export interface ProductDetailDto extends ProductSummaryDto {
  barcode?: string;
  releaseDate?: string;
  officialCurrency?: CurrencyCode;
  officialOriginalAmount?: number;
  offers: PlatformOfferDto[];
  priceHistory: PricePointDto[];
  isFavorited: boolean;
}

export interface PriceAlertDto {
  id: string;
  productId: string;
  productName: string;
  targetCnyPriceCents: number;
  enabled: boolean;
  createdAt: string;
}
