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
    assert.equal(checkOfferTitle('万代 MG 自由高达 订金专拍'), 'non_full_payment:deposit');
    assert.equal(checkOfferTitle('万代 MG 自由高达 补款专拍'), 'non_full_payment:balance');
    assert.equal(checkOfferTitle('万代 MG 自由高达 预售 预计12月出货'), 'non_full_payment:presale');
    assert.equal(checkOfferTitle('非预售 实为预售特价'), 'non_full_payment:presale');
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
    assert.equal(checkOfferTitle('万代 RG 自由高达 非预售 现货'), null);
    assert.equal(checkOfferTitle('万代 RG 自由高达 现货全款 无预售'), null);
  });

  it('rejects bootleg, custom/repainted, and incomplete listings while preserving safe contexts', () => {
    // 1. 盗版 / 第三方翻模类
    assert.equal(checkOfferTitle('国产 MG 自由高达 拼装模型'), 'bootleg:domestic');
    assert.equal(checkOfferTitle('祖国版 PG 独角兽高达'), 'bootleg:zuguo');
    assert.equal(checkOfferTitle('RG 沙扎比 高精度翻模'), 'bootleg:recast');
    assert.equal(checkOfferTitle('高仿 万代 元祖高达'), 'bootleg:imitation');
    assert.equal(checkOfferTitle('盗版 高达拼装模型'), 'bootleg:pirated');
    assert.equal(checkOfferTitle('厂货 METAL BUILD 强袭自由'), 'bootleg:factory_bulk');
    assert.equal(checkOfferTitle('散货 SHF 赛罗奥特曼'), 'bootleg:bulk_goods');
    assert.equal(checkOfferTitle('PGU 元祖 KO版 1/60'), 'bootleg:ko');
    assert.equal(checkOfferTitle('万代 MB 强袭自由 [ko]'), 'bootleg:ko');

    // KO 词边界保护：不误伤正常英文词
    assert.equal(checkOfferTitle('KOTOBUKIYA 寿屋 机娘 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 TOKYO 限定款 高达'), null);
    assert.equal(checkOfferTitle('万代 HG ZAKO 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 正版 1/60 敢达 拼装模型'), null);

    // 2. 改色 / 板喷 / 定制类
    assert.equal(
      checkOfferTitle('PGU2.0万代元祖高达RX-78-2改色高达模型1:60敢达板喷拼装模型'),
      'custom:repaint',
    );
    assert.equal(checkOfferTitle('万代 MG 自由高达2.0 全身板喷'), 'custom:pre_painted');
    assert.equal(checkOfferTitle('万代 PG 独角兽 金属重涂'), 'custom:repaint');
    assert.equal(checkOfferTitle('万代 RG 沙扎比 喷涂版'), 'custom:painted');
    assert.equal(checkOfferTitle('MG 自由高达 树脂改件'), 'custom:conversion_kit');
    assert.equal(checkOfferTitle('RG 牛高达 浮游炮改造件'), 'custom:conversion_kit');
    assert.equal(checkOfferTitle('PGU 元祖高达 专业代工'), 'custom:commission');

    // 3. 补件 / 缺件 / 非全新类
    assert.equal(checkOfferTitle('万代 MG 自由高达 补件 拆卖'), 'non_body:replacement_part');
    assert.equal(checkOfferTitle('万代 PG 元祖 缺件 便宜出'), 'incomplete:missing_parts');
    assert.equal(checkOfferTitle('万代 RG 独角兽 断件处理'), 'incomplete:broken_parts');
    assert.equal(checkOfferTitle('万代 MG 沙扎比 白件未上色'), 'non_body:unpainted_resin');
    assert.equal(checkOfferTitle('万代 HG 风灵 残次特价'), 'incomplete:defective');
    assert.equal(checkOfferTitle('万代 MG 自由 尸体 杀肉'), 'incomplete:junk_parts');
    assert.equal(checkOfferTitle('万代 PGU 元祖 素组 成品'), 'incomplete:assembled');
    assert.equal(checkOfferTitle('万代 RG 牛高达 已拼 回血'), 'incomplete:assembled');
    assert.equal(checkOfferTitle('万代 MG 沙扎比 半成品'), 'incomplete:half_built');
    assert.equal(checkOfferTitle('万代 PG 独角兽 剪件 仅主体'), 'incomplete:cut_parts');
    assert.equal(checkOfferTitle('万代 RG 海牛 拆板未拼'), 'incomplete:opened_runner');
    assert.equal(checkOfferTitle('万代 METAL BUILD 自由 无盒'), 'incomplete:no_box');

    // 4. 正品售后安全豁免不被误拦
    assert.equal(checkOfferTitle('万代正品 MG 自由高达2.0 无缺件 全新未拆'), null);
    assert.equal(checkOfferTitle('万代 PGU 元祖高达 现货 支持补件'), null);
    assert.equal(checkOfferTitle('万代 RG 海牛高达 免费补件 顺丰包邮'), null);
    assert.equal(checkOfferTitle('万代 HG 风灵高达 包补件 正版现货'), null);
    assert.equal(checkOfferTitle('万代 MGEX 强袭自由 可补件'), null);
    assert.equal(checkOfferTitle('万代 RG 沙扎比 缺件包补 售后无忧'), null);
    assert.equal(checkOfferTitle('万代 MG 飞翼零式 缺件补发 不缺件'), null);
    assert.equal(checkOfferTitle('万代 PG 元祖 全新板件 非素组 未素组 不是素组'), null);
    assert.equal(checkOfferTitle('万代 METAL BUILD 强袭自由 非无盒 八角尖尖'), null);

    // 5. safeContains 位置校验回归（避免“非X ... X”或“支持补件 补件另拍”跨区误放行）
    assert.equal(checkOfferTitle('非散货 单角色 散货特价'), 'bootleg:bulk_goods');
    assert.equal(checkOfferTitle('KO版 支持非ko勿拍'), 'bootleg:ko');
    assert.equal(checkOfferTitle('支持补件 补件另拍'), 'non_body:replacement_part');
    assert.equal(checkOfferTitle('未素组 素组特价'), 'incomplete:assembled');

    // 6. Task 058 新增：代拼 / 代拼装 / 免拼装 / 议价 / 预定 / 预订 拦截与安全词防误伤
    assert.equal(
      checkOfferTitle('【万代】RG牛高达 ν高达RG高达拼装模型 店铺定制代拼装成品模型直发'),
      'custom:commission',
    );
    assert.equal(
      checkOfferTitle('【万代】RG海牛高达(模型成品) 店铺代拼装模型直发免拼装'),
      'custom:commission',
    );
    assert.equal(checkOfferTitle('RG 沙扎比 代拼服务 成品直发'), 'custom:commission');
    assert.equal(checkOfferTitle('万代 RG 沙扎比 免拼装 成品直发'), 'custom:commission');
    assert.equal(checkOfferTitle('万代 RG 牛高达 已拼成品 现货'), 'incomplete:assembled');
    assert.equal(
      checkOfferTitle('议价万代 HG 异灵高达 卡利班 拼装模型 议价'),
      'service_link:negotiable',
    );
    assert.equal(
      checkOfferTitle('预定 万代 SHF 迪迦奥特曼 超古代龙 美尔巴 MELBA 先行'),
      'non_full_payment:presale',
    );
    assert.equal(checkOfferTitle('预订 万代 METAL BUILD 能天使高达'), 'non_full_payment:presale');

    // 严格保护“万代拼装”不被“代拼装”误伤，且保留带支架/不议价/非代拼/现货全款
    assert.equal(checkOfferTitle('万代拼装模型 MG 1/100 自由高达 Ver.2.0 带支架 现货'), null);
    assert.equal(checkOfferTitle('万代高达拼装模型 HG 1/144 风灵高达 全新未拆'), null);
    assert.equal(checkOfferTitle('万代 RG 沙扎比 现货 正品 不议价 非代拼'), null);
    assert.equal(checkOfferTitle('万代 SHF 迪迦奥特曼 复合型 现货全款 无预定'), null);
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

  it('deduplicates rotated Taobao .upgrade dynamic prefixes sharing the same stable suffix', () => {
    const offers = [
      makeOffer({
        externalItemId: 'AobN6QPFzt4XvDy7ZnIJVZuvtn-GKppyOWefb64D4obZIno',
        shopName: undefined,
        title: '万代 RG 1/144 自由高达 正版现货',
        originalPriceAmount: 18900,
      }),
      makeOffer({
        externalItemId: 'MWr8bdkcKtXeQXRgQgTYD7FQtA-GKppyOWefb64D4obZIno',
        shopName: undefined,
        title: '万代 RG 1/144 自由高达 现货包邮',
        originalPriceAmount: 17200,
      }),
    ];

    const result = filterAndDedupeOffers(offers);
    assert.equal(result.kept.length, 1);
    assert.equal(result.kept[0].externalItemId, 'MWr8bdkcKtXeQXRgQgTYD7FQtA-GKppyOWefb64D4obZIno');
    assert.equal(result.kept[0].originalPriceAmount, 17200);
    assert.equal(result.rejected.length, 1);
    assert.equal(result.rejected[0].reason, 'duplicate_higher_price');
  });

  it('matches safePrefixes longest-first so negated compound prefixes like 另附带/单附赠 are rejected', () => {
    assert.equal(checkOfferTitle('万代 RG 自由高达 另附带支架'), 'accessory:stand');
    assert.equal(checkOfferTitle('万代 RG 自由高达 单附赠水贴'), 'accessory:decal');
    assert.equal(checkOfferTitle('万代 MG 自由高达 不附带地台'), 'accessory:base');
    assert.equal(checkOfferTitle('万代 PG 独角兽 无附赠灯组'), 'accessory:led');
    assert.equal(checkOfferTitle('万代 RG 自由高达 另 附带 支架'), 'accessory:stand');

    // 正向随本体附带/附赠仍正常放行
    assert.equal(checkOfferTitle('万代 RG 自由高达 现货 附带支架'), null);
    assert.equal(checkOfferTitle('万代 RG 自由高达 现货 附赠水贴'), null);
  });
});
