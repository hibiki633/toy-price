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

/** 各电商/二手平台统一适配器接口 */
export interface PlatformAdapter {
  readonly platform: PlatformCode;
  readonly isConfigured: boolean;
  searchByKeyword(keyword: string, limit?: number): Promise<NormalizedOffer[]>;
  fetchByExternalId(externalItemId: string): Promise<NormalizedOffer | null>;
  generatePromotionJump?(target: string): Promise<OfferPromotionJump | null>;
}
