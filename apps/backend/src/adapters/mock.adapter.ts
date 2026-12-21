import { Injectable } from '@nestjs/common';
import { CurrencyCode, ItemCondition, JumpType, PlatformCode } from '@toy-price/api-types';
import type { NormalizedOffer, PlatformAdapter } from './platform-adapter.interface';

/** 本地开发与测试用 Mock 适配器 */
@Injectable()
export class MockAdapter implements PlatformAdapter {
  readonly platform = PlatformCode.TAOBAO;
  readonly isConfigured = true;

  async searchByKeyword(keyword: string, limit = 5): Promise<NormalizedOffer[]> {
    const normalized = keyword.trim();
    if (!normalized) return [];

    return [
      {
        platform: PlatformCode.TAOBAO,
        externalItemId: `mock_tb_${encodeURIComponent(normalized)}`,
        title: `[Mock] 淘宝现货 ${normalized}`,
        shopName: 'Mock 模玩旗舰店',
        condition: ItemCondition.NEW,
        currency: CurrencyCode.CNY,
        originalPriceAmount: 19900,
        inStock: true,
        jumpType: JumpType.COPY_CODE,
        jumpPayload: `￥MockTKL_${normalized}￥`,
      },
      {
        platform: PlatformCode.PINDUODUO,
        externalItemId: `mock_pdd_${encodeURIComponent(normalized)}`,
        title: `[Mock] 拼多多补贴 ${normalized}`,
        shopName: 'Mock 百亿模玩店',
        condition: ItemCondition.NEW,
        currency: CurrencyCode.CNY,
        originalPriceAmount: 18500,
        inStock: true,
        jumpType: JumpType.MINI_PROGRAM,
        jumpPayload: `pages/goods/detail?keyword=${encodeURIComponent(normalized)}`,
      },
    ].slice(0, limit);
  }

  async fetchByExternalId(externalItemId: string): Promise<NormalizedOffer | null> {
    if (!externalItemId.startsWith('mock_')) return null;
    const isPdd = externalItemId.startsWith('mock_pdd_');
    return {
      platform: isPdd ? PlatformCode.PINDUODUO : PlatformCode.TAOBAO,
      externalItemId,
      title: `[Mock] ${externalItemId}`,
      condition: ItemCondition.NEW,
      currency: CurrencyCode.CNY,
      originalPriceAmount: isPdd ? 18500 : 19900,
      inStock: true,
      jumpType: isPdd ? JumpType.MINI_PROGRAM : JumpType.COPY_CODE,
      jumpPayload: isPdd
        ? `pages/goods/detail?goods_id=${externalItemId}`
        : `￥MockTKL_${externalItemId}￥`,
    };
  }
}
