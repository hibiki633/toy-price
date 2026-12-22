import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkOfferPrice,
  checkOfferTitle,
  filterAndDedupeOffers,
  normalizeOfferTitle,
} from '../dist/adapters/offer-filter.js';

function makeOffer(overrides = {}) {
  return {
    platform: 'TAOBAO',
    externalItemId: 'item-1',
    title: '万代 RG 1/144 自由高达 现货',
    shopName: '模玩旗舰店',
    condition: 'NEW',
    currency: 'CNY',
    originalPriceAmount: 16800,
    inStock: true,
    jumpType: 'H5_LINK',
    jumpPayload: 'https://item.taobao.com/item.htm?id=1',
    ...overrides,
  };
}

describe('offer-filter', () => {
  it('normalizes full-width characters, dashes, and zero-width whitespace', () => {
    assert.equal(
      normalizeOfferTitle('ＲＧ\u200b  1/144\ufeff自由\u2014高达\u00ad'),
      'RG 1/144自由-高达',
    );
  });

  it('rejects non-body titles including repeated keywords and negated prefixes', () => {
    // 常规应过滤
    assert.equal(checkOfferTitle('万代 MG 自由高达 定金链接'), 'non_full_payment:deposit');
    assert.equal(checkOfferTitle('RG 沙扎比 专用水贴'), 'accessory:decal');
    assert.equal(checkOfferTitle('PG 独角兽 LED 灯组'), 'accessory:led');
    assert.equal(checkOfferTitle('高达模型 亚克力展示盒 防尘罩'), 'accessory:display_case');
    assert.equal(checkOfferTitle('泡泡玛特 SKULLPANDA 空盒 仅包装'), 'non_body:empty_box');
    assert.equal(checkOfferTitle('运费补差价专拍链接'), 'service_link:shipping');

    // DeepSeek Review P0/P1 回归样例
    assert.equal(checkOfferTitle('含支架 支架另拍'), 'accessory:stand');
    assert.equal(checkOfferTitle('含说明书 另售说明书'), 'non_body:manual');
    assert.equal(checkOfferTitle('不送支架 RG 自由高达'), 'accessory:stand');
    assert.equal(checkOfferTitle('尾款链接 含尾款'), 'non_full_payment:balance');
    assert.equal(checkOfferTitle('补差价链接 差价除外'), 'service_link:price_diff');

    // 应保留（上下文白名单）
    assert.equal(checkOfferTitle('万代 RG 自由高达 现货全款 含支架'), null);
    assert.equal(checkOfferTitle('万代 MG 飞翼零式 送水贴 带地台'), null);
    assert.equal(checkOfferTitle('万代 RG 自由高达 附赠展示盒'), null);
    assert.equal(checkOfferTitle('万代 HG 风灵高达 免运费 包邮'), null);
    assert.equal(checkOfferTitle('泡泡玛特 盲盒 现货全款 无定金'), null);
  });

  it('filters invalid, overflow, lure, and official-price outlier amounts', () => {
    assert.equal(checkOfferPrice(0), 'invalid_price');
    assert.equal(checkOfferPrice(-100), 'invalid_price');
    assert.equal(checkOfferPrice(199.5), 'invalid_price');
    assert.equal(checkOfferPrice(3_000_000_000), 'price_overflow');
    assert.equal(checkOfferPrice(100), 'price_too_low');

    assert.equal(checkOfferPrice(3000, { officialPriceCents: 20000 }), 'outlier_below_official');
    assert.equal(checkOfferPrice(120000, { officialPriceCents: 20000 }), 'outlier_above_official');
    assert.equal(checkOfferPrice(16800, { officialPriceCents: 20000 }), null);

    // 配置校验（P1-2 / P1-4）
    assert.throws(() => checkOfferPrice(1000, { minValidPriceCents: 0 }), RangeError);
    assert.throws(() => checkOfferPrice(1000, { officialPriceCents: 0 }), RangeError);
    assert.throws(
      () =>
        checkOfferPrice(1000, {
          officialPriceCents: 20000,
          minOfficialRatio: 2,
          maxOfficialRatio: 1,
        }),
      RangeError,
    );
  });

  it('does not collide offers when shopName is missing (P2-1)', () => {
    const offers = [
      makeOffer({
        externalItemId: 'no-shop-1',
        shopName: undefined,
        title: '万代 RG 自由高达 现货',
        originalPriceAmount: 19900,
      }),
      makeOffer({
        externalItemId: 'no-shop-2',
        shopName: undefined,
        title: '万代 RG 自由高达 现货',
        originalPriceAmount: 18500,
      }),
    ];

    const result = filterAndDedupeOffers(offers);
    assert.equal(result.kept.length, 2);
    assert.equal(result.rejected.length, 0);
  });

  it('filters and deduplicates same-shop listings keeping the lowest valid price', () => {
    const offers = [
      makeOffer({
        externalItemId: '1',
        title: '万代 RG 自由高达 现货',
        originalPriceAmount: 19900,
      }),
      makeOffer({
        externalItemId: '2',
        title: '万代 RG 自由高达 现货！',
        originalPriceAmount: 17500,
      }),
      makeOffer({
        externalItemId: '3',
        title: '万代 RG 自由高达 定金',
        originalPriceAmount: 2000,
      }),
      makeOffer({
        externalItemId: '4',
        title: '万代 RG 自由高达 引流价',
        originalPriceAmount: 100,
      }),
      makeOffer({
        externalItemId: '5',
        platform: 'PINDUODUO',
        shopName: '百亿模玩',
        title: '万代 RG 自由高达 现货 送水贴',
        originalPriceAmount: 16800,
      }),
    ];

    const result = filterAndDedupeOffers(offers, { officialPriceCents: 20000 });
    assert.equal(result.kept.length, 2);
    assert.equal(result.kept[0].externalItemId, '2');
    assert.equal(result.kept[1].externalItemId, '5');
    assert.equal(result.rejected.length, 3);
    assert.deepEqual(
      result.rejected.map((r) => r.reason),
      ['duplicate_higher_price', 'non_full_payment:deposit', 'price_too_low'],
    );
  });
});
