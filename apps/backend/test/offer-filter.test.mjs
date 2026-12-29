import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkOfferPrice,
  checkOfferTitle,
  filterAndDedupeOffers,
  isMbCrossboneX3BaseExemptionCandidate,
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

    // DeepSeek Review P0/P1 回归样例（任务 151 #8 豁免“不送支架”等否定表述，保留“另配/另拍支架”拦截）
    assert.equal(checkOfferTitle('含支架 支架另拍'), 'accessory:stand');
    assert.equal(checkOfferTitle('含说明书 另售说明书'), 'non_body:manual');
    assert.equal(checkOfferTitle('另配支架 RG 自由高达'), 'accessory:stand');
    assert.equal(checkOfferTitle('不送支架 RG 自由高达'), null);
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

  it('blocks display items, 钣喷 typo, bootleg/third-party brands, and etching conversion kits while allowing negated stands and official expansions (143)', () => {
    // Item 3: 免拼成品 / 机箱摆件 / 钣喷 / 第三方盗版与灯组 / 终极修复版
    assert.equal(
      checkOfferTitle('免拼成品高达模型MGSD矮星炮白雪姬巨爪玄武巴巴托斯机箱摆件礼物'),
      'non_body:display_item',
    );
    assert.equal(checkOfferTitle('免拼成品 高达模型 MGSD 巴巴托斯'), 'custom:commission');
    assert.equal(checkOfferTitle('万代 MG 自由高达2.0 钣喷 拼装模型'), 'custom:pre_painted');
    assert.equal(checkOfferTitle('老艺术家高高 MGSD 自由高达 拼装模型'), 'bootleg:gaogao');
    assert.equal(
      checkOfferTitle('高高新品 MGSD命运高达 拼装模型 带光翼带水贴支架'),
      'bootleg:gaogao',
    );
    assert.equal(checkOfferTitle('SUPA MGSD命运高达 带光翼带水贴支架'), 'bootleg:supa');
    assert.equal(checkOfferTitle('新厂GL MGSD 自由高达 拼装模型'), 'bootleg:third_party_gl');
    assert.equal(checkOfferTitle('GL MGSD 巴巴托斯 拼装模型'), 'bootleg:third_party_gl');
    assert.equal(checkOfferTitle('大班 PG 1/60 独角兽高达 拼装模型'), 'bootleg:daban');
    assert.equal(checkOfferTitle('星辉模玩 MGSD 自由高达'), 'bootleg:xinghui');
    assert.equal(checkOfferTitle('品高 MGSD 巴巴托斯 拼装模型'), 'bootleg:pingao');
    assert.equal(checkOfferTitle('妹牌灯组 PG 独角兽 LED'), 'bootleg:third_party_led');
    assert.equal(checkOfferTitle('UA牌 LED灯组 PG 独角兽'), 'bootleg:third_party_led');
    assert.equal(checkOfferTitle('雪焰 PG 独角兽 水贴 改件'), 'bootleg:third_party_accessory');
    assert.equal(checkOfferTitle('MGSD 巴巴托斯 终极修复版 拼装模型'), 'bootleg:remold');
    assert.equal(checkOfferTitle('MGSD 自由高达 修复版 拼装模型'), 'bootleg:remold');

    // Item 3 负向保护：正品高达 / 成品高达 / GLITTER / GLOSS / GL-01 / 能天使修复型 绝不误杀
    assert.equal(checkOfferTitle('万代正品高达拼装模型 RG 1/144 自由高达'), null);
    assert.equal(checkOfferTitle('万代新品高达模型 MGSD 巴巴托斯 现货'), null);
    assert.equal(checkOfferTitle('万代 SHF 迪迦奥特曼 GLITTER 闪耀型'), null);
    assert.equal(checkOfferTitle('BANDAI RG 1/144 沙扎比 GLOSS INJECTION'), null);
    assert.equal(checkOfferTitle('万代 HG 1/144 GL-01 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 RG 1/144 能天使高达 修复型IV'), null);
    assert.equal(checkOfferTitle('万代 METAL BUILD 能天使修复版 现货'), null);

    // Item 4: 无支架 / 不含支架 放行，单独支架与 SUPA/高高带水贴支架仍严格拦截
    assert.equal(
      checkOfferTitle('【万代】正版 基地限定 MGSD 自由高达 彩色透明版 无支架 拼装模型'),
      null,
    );
    assert.equal(checkOfferTitle('万代 MGSD 自由高达 不含支架 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 MGSD 自由高达 不带支架 现货'), null);
    assert.equal(checkOfferTitle('无支架 支架另拍 RG 自由高达'), 'accessory:stand');
    assert.equal(checkOfferTitle('高达模型 通用透明支架'), 'accessory:stand');

    // Item 9: 官方万代扩展包/原装LED放行进入 L2，同时严格拦截散件/板件/报编号/非整盒与第三方灯组
    assert.equal(checkOfferTitle('现货 万代 PGU ν高达 牛高达 RX-93 原装LED灯组 拼装模型'), null);
    assert.equal(
      checkOfferTitle('【万代】 PB限定 PG 1/60 神圣 完美独角兽高达 RX-0 配件包 不含本体'),
      null,
    );
    assert.equal(
      checkOfferTitle('【万代】 PG 1/60 独角兽3号机 菲尼克斯NT扩张组件 高达模型配件包'),
      null,
    );
    assert.equal(checkOfferTitle('万代 PG 独角兽 拆卖板件 报编号'), 'non_body:parts');
    assert.equal(checkOfferTitle('万代 RG 自由高达 补件 报编号 非整盒'), 'non_body:parts');
    assert.equal(checkOfferTitle('PG 独角兽 配件包 无品牌'), 'accessory:parts');
    assert.equal(checkOfferTitle('万代 PG 独角兽 配件 另拍'), 'accessory:parts');
    assert.equal(checkOfferTitle('大班 PG 1/60 完美独角兽 配件包'), 'bootleg:daban');

    // Item 12: 蚀刻片 / 专用改造 / 细节改造 / 金属补品 进入 L0 custom:conversion_kit
    assert.equal(
      checkOfferTitle('包邮 TAS沉迷者 MGSD自由高达 ZGMF-X10A 专用改造 高精度蚀刻片'),
      'custom:conversion_kit',
    );
    assert.equal(checkOfferTitle('MGSD 巴巴托斯 高精度蚀刻片 现货'), 'custom:conversion_kit');
    assert.equal(checkOfferTitle('RG 沙扎比 金属喷口 金属细节 补品'), 'custom:conversion_kit');
    assert.equal(checkOfferTitle('万代 METAL BUILD 强袭自由 合金骨架 现货'), null);
  });

  it('blocks 铁血科技 bootleg and fine-tunes official Bandai LED & body+parts filtering (146 #1/#4/#8)', () => {
    // Item 1: 铁血科技加入 L0 盗版词典
    assert.equal(checkOfferTitle('铁血科技 MGSD 巴巴托斯狼王 拼装模型'), 'bootleg:tiexue_tech');
    assert.equal(checkOfferTitle('万代 MGSD 巴巴托斯 非铁血科技 现货'), null);

    // Item 4: 万代官方 LED 发光灯30枚 / PB LED组件放行，副厂/通用/适用万代/KOSMOS/廉价 LED 拦截
    assert.equal(checkOfferTitle('万代 PG 1/60 独角兽二号机 报丧女妖 LED发光灯30枚 灯组'), null);
    assert.equal(checkOfferTitle('万代 PB PG 1/60 独角兽高达 LED发光组件 灯组'), null);
    assert.equal(
      checkOfferTitle('万代 PG 1/60 独角兽高达 LED灯组', { allowOfficialLedContext: true }),
      null,
    );
    assert.equal(checkOfferTitle('万代 PG 1/60 能天使高达 豪华版 GEP 带LED灯组 拼装模型'), null);
    assert.equal(checkOfferTitle('副厂 万代 PG 1/60 独角兽 LED灯组'), 'accessory:led');
    assert.equal(checkOfferTitle('通用 PG 1/60 万代 独角兽 LED发光灯组'), 'accessory:led');
    assert.equal(checkOfferTitle('适用万代 PG 1/60 独角兽 LED发光组件 灯组'), 'accessory:led');
    assert.equal(checkOfferTitle('KOSMOS PG 1/60 独角兽 LED灯组'), 'bootleg:third_party_led');
    assert.equal(checkOfferTitle('万代 PG 独角兽 无附赠LED灯组'), 'accessory:led');

    // 廉价独立 LED（< 100 元）即使含万代字样仍在 filterAndDedupeOffers 中拦截，788.50 元正品放行
    const ledFiltered = filterAndDedupeOffers([
      makeOffer({
        externalItemId: 'led-cheap',
        title: '万代 PG 1/60 独角兽二号机 LED发光灯30枚 灯组',
        originalPriceAmount: 6900,
      }),
      makeOffer({
        externalItemId: 'led-official',
        title: '万代 PG 1/60 独角兽二号机 报丧女妖 LED发光灯30枚 灯组',
        originalPriceAmount: 78850,
      }),
    ]);
    assert.equal(ledFiltered.kept.length, 1);
    assert.equal(ledFiltered.kept[0].externalItemId, 'led-official');
    assert.equal(ledFiltered.rejected.length, 1);
    assert.equal(ledFiltered.rejected[0].reason, 'accessory:led');

    // Item 8: 本体+战损用配件套装通过 L0，配件另拍仍被拦截
    assert.equal(checkOfferTitle('万代 PG 1/60 能天使高达+战损用配件 赛博配色 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 PG 1/60 能天使高达+战损用配件 另拍'), 'accessory:parts');
  });

  it('blocks 四海模型 / 高师傅 bootlegs and exempts official Bandai deluxe stand bundles (148 #8)', () => {
    // 新增盗版/第三方词典
    assert.equal(checkOfferTitle('四海模型 RG 1/144 沙扎比 拼装模型'), 'bootleg:sihai');
    assert.equal(checkOfferTitle('高师傅 RG 1/144 自由高达 拼装模型'), 'bootleg:gaoshifu');
    assert.equal(checkOfferTitle('万代 RG 1/144 沙扎比 非四海模型 非高师傅 现货'), null);

    // 万代官方本体豪华套装（含支架浮游炮特效豪华版 / 带支架）放行
    assert.equal(checkOfferTitle('万代 RG 1/144 牛高达 支架浮游炮特效豪华版 拼装模型 现货'), null);
    assert.equal(checkOfferTitle('万代 RG 1/144 牛高达 带支架 拼装模型'), null);

    // 纯支架 / 副厂适配 / 另拍支架 / 廉价支架链接仍严格拦截为 accessory:stand
    assert.equal(checkOfferTitle('高达模型 通用透明支架 RG/HG适用'), 'accessory:stand');
    assert.equal(
      checkOfferTitle('适用万代 RG 1/144 牛高达 支架浮游炮特效豪华版'),
      'accessory:stand',
    );
    assert.equal(
      checkOfferTitle('万代 RG 1/144 牛高达 支架另拍 浮游炮特效豪华版'),
      'accessory:stand',
    );

    const standFiltered = filterAndDedupeOffers([
      makeOffer({
        externalItemId: 'stand-cheap',
        title: '万代 RG 1/144 牛高达 支架浮游炮特效豪华版 拼装模型',
        originalPriceAmount: 3900,
      }),
      makeOffer({
        externalItemId: 'stand-official-bundle',
        title: '万代 RG 1/144 牛高达 支架浮游炮特效豪华版 拼装模型',
        originalPriceAmount: 42800,
      }),
    ]);
    assert.equal(standFiltered.kept.length, 1);
    assert.equal(standFiltered.kept[0].externalItemId, 'stand-official-bundle');
    assert.equal(standFiltered.rejected.length, 1);
    assert.equal(standFiltered.rejected[0].reason, 'accessory:stand');
  });

  it('covers Task 151 L0 rules: SDCS block, 基地台场 & negated stand/base exemptions, deluxe base bundles, and new bootleg dictionary', () => {
    // Item 5: 非库内系列 SDCS 硬拦截（防止漂移进 MGSD）
    assert.equal(
      checkOfferTitle('万代 SDCS 飞翼高达零式 掉毛 EW 彩色透明 拼装模型'),
      'unsupported_series:sdcs',
    );
    assert.equal(checkOfferTitle('BANDAI SD-CS 自由高达 拼装模型'), 'unsupported_series:sdcs');
    assert.equal(checkOfferTitle('万代 MGSD 飞翼高达零式 EW 非SDCS 现货'), null);

    // Item 7: 基地台场 子串误触 accessory:base 豁免（同时若别处出现独立地台仍拦截）
    assert.equal(checkOfferTitle('万代 RG 独角兽高达 高达基地台场限定 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 RG 沙扎比 彩透 上海基地台场限定 拼装模型'), null);
    assert.equal(checkOfferTitle('高达基地台场限定 RG 独角兽 透明地台 单卖'), 'accessory:base');

    // Item 8: 否定表述误触 accessory:stand / base 豁免
    assert.equal(checkOfferTitle('万代 RG 蓝色异端不送支架 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 RG 蓝色异端 不送透明支架 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 RG 自由高达 不含地台 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 RG 自由高达 不带地台 现货'), null);
    assert.equal(checkOfferTitle('万代 MGSD 自由高达 无地台 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 PG 强袭高达 不送地台 现货'), null);
    assert.equal(checkOfferTitle('无地台 地台另拍 RG 自由高达'), 'accessory:base');

    // Item 9: 官方自带地台 / 支架套装豁免（含无“带”字写法与修饰语桥接）+ 廉价地台仍拦截
    assert.equal(checkOfferTitle('RG 1/144 ν高达 支架浮游炮特效豪华版 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 RG 00R 00 RAISER 三红彩色透带地台 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 RG 00R 00 RAISER 三红彩色透地台版 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 RG 自由高达 带透明地台 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 RG 自由高达 带透明支架 拼装模型'), null);

    const baseFiltered = filterAndDedupeOffers([
      makeOffer({
        externalItemId: 'base-cheap',
        title: '万代 RG 00R 00 RAISER 三红彩色透地台版 拼装模型',
        originalPriceAmount: 3500,
      }),
      makeOffer({
        externalItemId: 'base-official',
        title: '万代 RG 00R 00 RAISER 三红彩色透地台版 拼装模型',
        originalPriceAmount: 26800,
      }),
    ]);
    assert.equal(baseFiltered.kept.length, 1);
    assert.equal(baseFiltered.kept[0].externalItemId, 'base-official');
    assert.equal(baseFiltered.rejected.length, 1);
    assert.equal(baseFiltered.rejected[0].reason, 'accessory:base');

    // Item 19: L0 盗版 / 副厂词典补词
    assert.equal(checkOfferTitle('大狗模型 RG 1/144 沙扎比 拼装模型'), 'bootleg:dagou');
    assert.equal(checkOfferTitle('胶友模型 RG 1/144 自由高达 拼装模型'), 'bootleg:jiaoyou');
    assert.equal(checkOfferTitle('胶友模玩 MGSD 巴巴托斯 拼装模型'), 'bootleg:jiaoyou');
    assert.equal(checkOfferTitle('模核工坊 PG 1/60 能天使高达 拼装模型'), 'bootleg:mohe');
    assert.equal(checkOfferTitle('万代 RG 自由高达 非大狗模型 非胶友模型 非模核工坊 现货'), null);
  });

  it('covers Task 161 L0 rules: official RX-78-2 v2 fix batch, PB expansion kits with floor, multi-region spam, DDB/WG/MB-style, 异星电镀, 猛虎/放大版, 替换件, HCM PRO, and 无水贴', () => {
    // #2: 仅拦截多地区堆砌引流（港版+台版+日版），严禁误杀裸词“港版”正品
    assert.equal(
      checkOfferTitle('RG 1144 强袭自由高达 专用光之翼 特效 港版 台版 日版 光翼'),
      'bootleg:multi_region_spam',
    );
    assert.equal(
      checkOfferTitle('万代 日版 港版 台版 强袭自由光翼 配件包'),
      'bootleg:multi_region_spam',
    );
    assert.equal(checkOfferTitle('万代 港版 正品 RG 1/144 强袭自由高达 拼装模型'), null);
    assert.equal(checkOfferTitle('万代 日版/港版 RG 1/144 自由高达 拼装模型'), null);

    // #5: 第三方电镀代工 异星电镀
    assert.equal(
      checkOfferTitle('异星电镀 RG海牛高达 RG海牛电镀版 特殊涂层版高达 钛电镀'),
      'custom:commission',
    );
    assert.equal(
      checkOfferTitle('异星电镀 改色RG牛高达 牛高达钛电镀版 钛合金电镀色 牛高达电镀'),
      'custom:commission',
    );
    assert.equal(checkOfferTitle('万代 RG 1/144 海牛高达 非异星电镀 正品现货'), null);

    // #6: 国产翻模 猛虎模型 / 猛虎彩透 / RG放大版
    assert.equal(
      checkOfferTitle('RG放大版彩透吉翁号1/100首批带特典猛虎拼装机甲模型手办摆件'),
      'bootleg:upscaled_ko',
    );
    assert.equal(
      checkOfferTitle('猛虎彩透版吉翁号RG放大版1/100带特效件带水贴机甲拼装模型手办'),
      'bootleg:menghu',
    );
    assert.equal(checkOfferTitle('猛虎模型 1/100 拼装机甲手办'), 'bootleg:menghu');
    assert.equal(checkOfferTitle('MG 放大版 1/60 独角兽高达 拼装模型'), 'bootleg:upscaled_ko');

    // #7: 替换件拦截 + 含/带/附前缀与替换手/脸/表情/头雕豁免（防误杀 SHF/ROBOT魂/超合金魂）
    assert.equal(
      checkOfferTitle('RG强袭高达肩关节替换件髋关节加强rg强袭创制强袭/嫣红强袭/强袭'),
      'non_body:parts',
    );
    assert.equal(checkOfferTitle('万代 SHF 迪迦奥特曼 含替换件 现货'), null);
    assert.equal(checkOfferTitle('万代 ROBOT魂 自由高达 带多款替换件 正品'), null);
    assert.equal(checkOfferTitle('万代 超合金魂 魔神Z 附替换件 现货'), null);
    assert.equal(checkOfferTitle('万代 SHF 孙悟空 替换手 替换脸 替换表情 替换头雕 替换件'), null);
    assert.equal(checkOfferTitle('万代 SHF 孙悟空 替换手 替换脸 替换表情 替换头雕 现货'), null);
    assert.equal(checkOfferTitle('万代 SHF 孙悟空 替换手 替换件 单卖'), 'non_body:parts');

    // #11: 万代官方 RX-78-2 元祖 Ver.2.0 修正批豁免 bootleg:remold；#45 板喷改色与高高/终极修复版仍拦停
    assert.equal(
      checkOfferTitle('万代现货正品 RG 1/144 RX-78-2高达 元祖Ver.2.0修复版 拼装模型'),
      null,
    );
    assert.equal(
      checkOfferTitle('RG元祖2.0万代修复版RX-78-2改色高达模型板喷胖虎元祖拼装模型'),
      'custom:repaint',
    );
    assert.equal(
      checkOfferTitle('万代现货正品 RG 1/144 RX-78-2高达 元祖Ver.2.0终极修复版 拼装模型'),
      'bootleg:remold',
    );
    assert.equal(
      checkOfferTitle('高高 RG 1/144 RX-78-2高达 元祖Ver.2.0修复版 拼装模型'),
      'bootleg:gaogao',
    );
    assert.equal(
      checkOfferTitle('【修复版】高高RG钛牛高达电镀改件 双浮游炮 拼装模型送水贴支架'),
      'bootleg:gaogao',
    );
    assert.equal(checkOfferTitle('万代 MGSD 自由高达 修复版 拼装模型'), 'bootleg:remold');

    // #16: DDB 第三方改件拦截 + 无水贴/不含水贴豁免（EW 改件仍由 accessory:parts / conversion_kit 拦停）
    assert.equal(
      checkOfferTitle('新品 DDB MG/MGSD/RG/HG 零式飞翼EW/掉毛 炽天使之羽 Por升级版'),
      'bootleg:third_party_ddb',
    );
    assert.equal(
      checkOfferTitle('现货 DDB RG RX-93ff ν牛高达 福冈牛 SIDE-F 特效件 地台 支架'),
      'bootleg:third_party_ddb',
    );
    assert.equal(checkOfferTitle('万代 RG 1/144 自由高达 现货正品 无水贴'), null);
    assert.equal(checkOfferTitle('万代 RG 1/144 自由高达 不含荧光水贴 拼装模型'), null);
    assert.equal(
      checkOfferTitle('EW RG 1/144 RG 能天使 正义女神 三红 雪崩 改件 配件包 无水贴'),
      'accessory:parts',
    );

    // #17: 库外系列 HCM PRO 硬拦截
    assert.equal(
      checkOfferTitle('日版万代 HCM PRO 08 RX-78-3 高达 G-3 RX-78/C.A 非 ROBOT魂 RG'),
      'unsupported_series:hcm_pro',
    );
    assert.equal(checkOfferTitle('万代 RG 1/144 RX-78-3 非HCM PRO 拼装模型'), null);

    // #20: 万代官方 PB 扩展套组放行（扩展装备 / 扩展包组件 / 扩展套装），同时守住 R26 燃料罐散件与 R27 补件底线
    assert.equal(
      checkOfferTitle('现货 万代 PB限定RG新安洲配件 MSN-06S 扩展装备 1/144 拼装模型'),
      null,
    );
    assert.equal(
      checkOfferTitle('【万代】正版 PB限定 新安洲 武器装备配件 RG 1/144 扩展包组件模型'),
      null,
    );
    assert.equal(
      checkOfferTitle('【万代】拼装模型 RG1/144 强袭自由天空之翼光之翼配件包PB限定模型'),
      null,
    );
    assert.equal(checkOfferTitle('万代 rg 1/144 新安洲 燃料罐 配件'), 'accessory:parts');
    assert.equal(
      checkOfferTitle('万代 RG 新安洲 高达 补件 零件 配件 只有零件 非整盒模型'),
      'non_body:parts',
    );

    const expansionFloorRes = filterAndDedupeOffers([
      makeOffer({
        externalItemId: 'exp-official-ok',
        title: '现货 万代 PB限定RG新安洲配件 MSN-06S 扩展装备 1/144 拼装模型',
        originalPriceAmount: 14300,
      }),
      makeOffer({
        externalItemId: 'exp-cheap-rg',
        title: '万代 PB限定 RG 1/144 新安洲 燃料罐 扩展装备 配件',
        originalPriceAmount: 3800,
      }),
      makeOffer({
        externalItemId: 'exp-cheap-hg-ok',
        title: '万代 HG 1/144 风灵高达 飞行背包 扩展装备 配件',
        originalPriceAmount: 3300,
      }),
    ]);
    assert.deepEqual(expansionFloorRes.kept.map((item) => item.externalItemId).sort(), [
      'exp-cheap-hg-ok',
      'exp-official-ok',
    ]);
    assert.equal(expansionFloorRes.rejected.length, 1);
    assert.equal(expansionFloorRes.rejected[0].offer.externalItemId, 'exp-cheap-rg');
    assert.equal(expansionFloorRes.rejected[0].reason, 'accessory:parts');

    // #23: 第三方 WG拼装 与仿 MB 词 mb样式
    assert.equal(
      checkOfferTitle('WG拼装模型 mb样式 1/100 高达 能天使R2 低饱和度配色 无地台'),
      'bootleg:third_party_wg',
    );
    assert.equal(checkOfferTitle('1/100 mb样式 高达 强袭自由 拼装模型'), 'bootleg:mb_style');
    assert.equal(checkOfferTitle('万代 METAL BUILD 能天使高达 非MB样式 正品现货'), null);
    assert.equal(checkOfferTitle('万代 RG 1/144 WING 飞翼高达 拼装模型'), null);
  });

  it('blocks third-party MB brands, metal puzzles/merch, and secondhand/opened items without false positives (166)', () => {
    // Item 1: 国产第三方品牌与跨品类噪音黑名单
    assert.equal(
      checkOfferTitle('MCSHOW 命运1/72 合金骨架 METAL BUILD 命运高达A01合金成品1/72'),
      'bootleg:third_party_mcshow',
    );
    assert.equal(
      checkOfferTitle('MOSHOW TOYS 模寿 至臻X级 战国魔神豪将军 可动合金机甲模型现货'),
      'bootleg:third_party_moshow',
    );
    assert.equal(
      checkOfferTitle('THREEZERO新世纪福音战士EVA 二号机模型全新正版eva手办可动合金'),
      'bootleg:third_party_threezero',
    );
    assert.equal(
      checkOfferTitle('橘猫工业 WAVE 1/35 全金属狂潮 ARX-8 烈焰魔剑 拼装模型'),
      'bootleg:third_party_orange_cat',
    );
    assert.equal(
      checkOfferTitle('现货 创模玩 新 福音战士 EVA 初号机 合金机甲 普通版 拼装模型'),
      'bootleg:third_party_chuangmowan',
    );
    assert.equal(
      checkOfferTitle('共鸣GONG新世纪福音战士初号机合金可动人偶EVA初号机'),
      'bootleg:third_party_gong',
    );
    assert.equal(
      checkOfferTitle('金属DIY拼装3D立体手工拼图模型 Eva新世纪福音战士-初号机'),
      'non_body:metal_puzzle',
    );
    assert.equal(
      checkOfferTitle('兽化 二号机 eva 2号机白模3D打印白模 新世纪福音战士模型'),
      'non_body:unpainted_resin',
    );
    assert.equal(
      checkOfferTitle('正版 新世纪福音战士金属徽章 初号机 胸针零号机'),
      'non_body:badge_merch',
    );

    // Item 5: 二手 / 中古 / 拆摆 / 拆检 / 已拆封过滤 + 严防误伤全新未拆封与盲盒拆盒未拆袋
    assert.equal(checkOfferTitle('二手 万代 MB 雪崩 能天使 高达'), 'used:secondhand');
    assert.equal(checkOfferTitle('日版中古 万代 METAL BUILD 强袭自由高达'), 'used:secondhand');
    assert.equal(
      checkOfferTitle('【万代】 高达 一番赏 Last 珠光白自由高达 半身像 胸像拆摆全配无损'),
      'used:opened',
    );
    assert.equal(checkOfferTitle('万代 METAL BUILD 海盗高达X1 仅拆检全配'), 'used:opened');
    assert.equal(checkOfferTitle('万代 METAL BUILD 自由高达 已拆封 仅查看'), 'used:opened');

    // 正向安全放行（全新未拆封 / 非二手 / 盲盒拆盒未拆袋）
    assert.equal(checkOfferTitle('万代 METAL BUILD MB 命运高达 全新未拆封 初版 正品'), null);
    assert.equal(checkOfferTitle('万代 METAL BUILD MB 雪崩能天使高达 非二手 全新未开封'), null);
    assert.equal(checkOfferTitle('泡泡玛特 SKULLPANDA 温度系列盲盒 拆盒未拆袋 确认款'), null);
  });

  it('exempts official MB high-value weapon parts (#56) and blocks new third-party bootleg brands (170)', () => {
    // #13: 官方成品线高价武装配件豁免（#56），同时保留缺件/补件/散件、廉价配件、车标配件拦截
    const officialPartsRes = filterAndDedupeOffers([
      makeOffer({
        externalItemId: 'mb-hinu-mega-expo-56',
        title: '万代 魂限定 METAL BUILD MB H-iv 海牛高达米加粒子炮配件 EXPO',
        originalPriceAmount: 101000,
      }),
      makeOffer({
        externalItemId: 'mb-hinu-mega-std',
        title: '万代 METAL BUILD MB 海牛高达 超绝米加发射器配件 现货',
        originalPriceAmount: 110000,
      }),
      makeOffer({
        externalItemId: 'mb-hinu-hws-parts',
        title: '万代 METAL BUILD MB 海牛高达 HWS 武装配件 现货',
        originalPriceAmount: 108000,
      }),
      makeOffer({
        externalItemId: 'mb-cheap-parts',
        title: '万代 METAL BUILD MB 海牛高达米加粒子炮配件 EXPO',
        originalPriceAmount: 3500,
      }),
    ]);
    assert.deepEqual(
      officialPartsRes.kept.map((o) => o.externalItemId),
      ['mb-hinu-mega-expo-56', 'mb-hinu-mega-std', 'mb-hinu-hws-parts'],
    );
    assert.equal(officialPartsRes.rejected.length, 1);
    assert.equal(officialPartsRes.rejected[0].offer.externalItemId, 'mb-cheap-parts');
    assert.equal(officialPartsRes.rejected[0].reason, 'accessory:parts');

    assert.equal(checkOfferTitle('万代 MB 海牛高达 补件 现货'), 'non_body:replacement_part');
    assert.equal(checkOfferTitle('万代 MB 海牛高达 散件 现货'), 'non_body:parts');
    assert.equal(checkOfferTitle('万代 MB 海牛高达 缺件 现货'), 'incomplete:missing_parts');
    assert.notEqual(checkOfferTitle('万代 MB 海牛高达 补件 配件 现货'), null);
    assert.equal(checkOfferTitle('汽车车标 改装 配件 高达装饰'), 'accessory:parts');

    // #16: 第三方品牌黑名单补漏（铁创 / 星烁 / KMR / 云鬼 / 光冕斗士 / 机甲先驱 / 拼装语境 MG 8801 & 8801）
    assert.equal(
      checkOfferTitle('现货成品模型 铁创星坠合金骨架高达模型正义女神黑正妹 手工成品'),
      'bootleg:third_party_tiechuang',
    );
    assert.equal(
      checkOfferTitle('【首发】星烁模型 SX-01高达模型不朽正义1:100合金成品可动模型'),
      'bootleg:third_party_xingshuo',
    );
    assert.equal(
      checkOfferTitle('KMR 云鬼 1/144 海牛先生 MR魂 Hi-ν 预涂装 合金骨架 拼装模型'),
      'bootleg:third_party_kmr',
    );
    assert.equal(
      checkOfferTitle('云鬼 1/144 海牛高达 预涂装 合金骨架 拼装模型'),
      'bootleg:third_party_kmr',
    );
    assert.equal(
      checkOfferTitle('【预计1月起光冕斗士化勒狂战士合金骨架弹爆甲 1:100'),
      'bootleg:third_party_guangmian',
    );
    assert.equal(
      checkOfferTitle('机甲先驱1100MG红色异端改高达拼装模型玩具'),
      'bootleg:third_party_jijiaxianqu',
    );
    assert.equal(
      checkOfferTitle('Z高达拼装模型机甲玩具带支架 Z 2.0 ZETA 战士 MG 8801 拼装模型'),
      'bootleg:third_party_daban_8801',
    );
    assert.equal(checkOfferTitle('高达拼装模型 8801 1/100 现货'), 'bootleg:third_party_daban_8801');
    // 边界保护：非高达拼装语境下的纯数字 8801 不得误拦
    assert.equal(checkOfferTitle('泡泡玛特 MOLLY 编号8801 常规款盲盒'), null);
  });

  it('covers Task 172 L0 third-party blacklist additions with strict Bandai safe boundaries', () => {
    // 15 组第三方/翻模品牌与型号词命中验证（不含“国产”兜底词也能独立拦截）
    const blacklistCases = [
      ['现货达达能模型r4R4MB左臂天使高达00拉汉姆修复', 'bootleg:third_party_dada'],
      ['现货 达达模型 能战士R4 金属色骨架 1/100 拼装模型', 'bootleg:third_party_dada'],
      ['星云模型 雪耀自由 全新合金骨架成品可动高达机甲模型', 'bootleg:third_party_xingyun'],
      ['STAR-马克兔奥古配色 HGUC 193 1:144白Mk-II奥古配色', 'bootleg:third_party_star'],
      ['STAR-HGCE 258 1/144 命运高达2型宙斯魅影 SEED剧场版 拼装 模型', 'bootleg:third_party_star'],
      ['无限新星 雷霆 无限维度雷霆 RMD 1/100 国创机甲 拼装模型', 'bootleg:third_party_inera'],
      ['厨子模型 FIX 飞翼 合金骨架成品机甲高达', 'bootleg:third_party_chuzi'],
      ['CR 铁甲万能侠 CR02 放大版 大魔神Z 暗黑版 37CM合金成品', 'bootleg:third_party_cr'],
      ['CR02 大魔神Z 暗黑版 37CM合金成品', 'bootleg:third_party_cr'],
      [
        '玄风强袭自由高达蓝光限定彩透版HG拼装高达模型收藏级机甲玩具新',
        'bootleg:third_party_xuanfeng',
      ],
      ['【首批快货】赤匠 FRS 红莲骑士兽 数码暴龙宝贝 拼装模型', 'bootleg:third_party_chijiang'],
      ['现货伊达斯科技 瓦尔基里女武神1/100 机甲拼装模型 人偶玩具', 'bootleg:third_party_yidas'],
      ['现货MS 2.0 1/72 强袭2.0 双造型蓝武士合金骨架成品模型', 'bootleg:third_party_ms20'],
      ['现货 MS2.0 1/72 强袭 合金成品模型 第二批修正版', 'bootleg:third_party_ms20'],
      [
        '现货合金骨架 造梦工坊天穹造物者完美战士 完美强袭拼装模型玩具',
        'bootleg:third_party_zaomeng',
      ],
      ['带地台+骨架【预计10月出】NEX1/144强袭105战士MB高达拼装模型', 'bootleg:third_party_nex'],
      ['MKMC万代完美强袭高达mb剑炮空装100合金骨架成品模型', 'bootleg:third_party_mkmc'],
      ['猛虎00R板喷 海老川配色【7天内发货】', 'bootleg:menghu'],
      ['木公开物空战型强袭高达全金属成品手办摆件', 'bootleg:third_party_mugong'],
    ];

    for (const [title, expectedReason] of blacklistCases) {
      assert.equal(
        checkOfferTitle(title),
        expectedReason,
        `expected ${expectedReason} for "${title}"`,
      );
    }

    // 边界安全保护：严防误伤万代正品 2.0 / MS- 型号 / NXEDGE / NEXT / PHENEX / STAR WARS / 非高达玄风或猛虎
    const safeBandaiTitles = [
      '万代 MG 1/100 自由高达 Ver.2.0 拼装模型 现货',
      '万代 MG 1/100 MS-06S 夏亚专用扎古 Ver.2.0 拼装模型',
      '万代 RG 1/144 RX-78-2 元祖高达 2.0 拼装模型',
      '万代 METAL BUILD 自由高达 2.0 CONCEPT 2 成品',
      '万代 NXEDGE STYLE 09号 能天使 00Q 高达 成品',
      '万代 ROBOT魂 NEXT 高达 成品模型',
      '万代 RG 1/144 独角兽三号机 PHENEX 菲尼克斯 金色电镀 拼装模型',
      '万代 SHF STAR-WARS 曼达洛人 可动手办',
      '万代 超合金魂 STAR-GAOGAIGAR 勇者王 现货',
      '52TOYS 猛兽匣 猛虎 变形玩具 正版现货',
      '泡泡玛特 玄风 系列 常规款 盲盒',
    ];
    for (const safeTitle of safeBandaiTitles) {
      assert.equal(checkOfferTitle(safeTitle), null, `should NOT reject safe title "${safeTitle}"`);
    }
  });

  it('covers Task 179 L0 blacklist 10 groups (#23-#32) and X3 base exemption candidate guard (#18)', () => {
    // 10 组新增 L0 黑名单正向拦截验证
    const blacklistCases = [
      // #23: 3D打印（并保留 3D打印白模 -> non_body:unpainted_resin 优先序）
      ['MB 京宝梵 胸像 3D打印 树脂改件', 'custom:3d_print'],
      ['3D打印 1/100 高达武装配件包', 'custom:3d_print'],
      ['兽化二号机 3D打印白模 树脂件', 'non_body:unpainted_resin'],
      // #24: 单主体
      ['万代 METAL BUILD mb雪霸单主体 现货', 'incomplete:body_only'],
      ['万代 METAL BUILD 强袭自由 单主体 无背包', 'incomplete:body_only'],
      // #25: 仅开盒
      ['全新仅开盒 万代 METAL BUILD 兰斯洛特 ZERO', 'used:opened'],
      ['万代 MB 命运高达 仅开盒检查全配', 'used:opened'],
      // #26: AK（限模型语境）
      ['AK MB 自由高达 2.0 改件 现货', 'bootleg:third_party_ak'],
      ['AK MG 1/100 海牛高达 GK 树脂改件', 'bootleg:third_party_ak'],
      ['AK 强袭自由 重装马甲 配件包', 'bootleg:third_party_ak'],
      // #27: 爆热模型 / 卡妙（限模型语境）
      ['爆热模型 1/100 合金骨架 拼装模型', 'bootleg:third_party_baore'],
      ['现货 卡妙 高达 合金成品 拼装模型', 'bootleg:third_party_baore'],
      // #28: 育胶造型 / 雄鹰脉冲
      ['育胶造型 1/100 高达 拼装模型', 'bootleg:third_party_yujiao'],
      ['雄鹰脉冲 1/100 合金骨架 拼装模型', 'bootleg:third_party_yujiao'],
      // #29: luckycat / 招财猫玩具
      ['LuckyCat 招财猫玩具 变形机甲模型', 'bootleg:third_party_luckycat'],
      ['招财猫玩具 ET-01 合金成品', 'bootleg:third_party_luckycat'],
      // #30: 迪雷克 / 国创模型
      ['迪雷克模型 斑鸠 1/144 拼装模型', 'bootleg:third_party_dileike'],
      ['迪雷克 机甲拼装模型 现货', 'bootleg:third_party_dileike'],
      ['国创模型 1/100 合金骨架 拼装机甲', 'bootleg:domestic_original'],
      // #31: 艺模 / 喵之城 / 无 3D 立体拼图
      ['艺模 金属拼装 立体拼图 强袭自由', 'non_body:metal_puzzle'],
      ['喵之城 金属手工DIY 立体拼图 模型', 'non_body:metal_puzzle'],
      ['万代风格 高达 立体拼图 摆件', 'non_body:metal_puzzle'],
      // #32: 模型工具与耗材 + 限模型工具语境的得力/锋芒/蒙玛特
      ['模型工具 单刃水口钳 剪钳 高达拼装', 'non_body:model_tool'],
      ['田宫 渗线液 高达模型 旧化液', 'non_body:model_tool'],
      ['模型打磨 海绵砂纸 800目 1000目', 'non_body:model_tool'],
      ['高达模型 补漆笔 马克笔 水性漆 套装', 'non_body:model_tool'],
      ['司特力 Stedi 高达模型 刻线刀', 'non_body:model_tool'],
      ['拼酷 Piececool 金属拼装模型', 'non_body:model_tool'],
      ['得力 模型工具 刻刀 美工刀', 'non_body:model_tool'],
      ['锋芒 模型工具 单刃剪钳 拼装模型', 'non_body:model_tool'],
      ['蒙玛特 高达模型 丙烯颜料 漆 套装', 'non_body:model_tool'],
    ];

    for (const [title, expectedReason] of blacklistCases) {
      assert.equal(
        checkOfferTitle(title),
        expectedReason,
        `expected ${expectedReason} for "${title}"`,
      );
    }

    // 边界保护：安全否定前缀、赠品语境、非模型语境、大林赠品以及严禁盲加的品牌均不得误拦
    const safeTitles = [
      '万代 METAL BUILD 京宝梵 非3D打印 原厂正品',
      '万代 METAL BUILD 雪霸 非单主体 全新现货',
      '万代 METAL BUILD 强袭自由 不是单主体 全新现货',
      '万代 METAL BUILD 兰斯洛特 未开盒 非仅开盒 全新现货',
      '泡泡玛特 盲盒 拆盒未拆袋 确认款',
      '万代 RG 拂晓高达 AKATSUKI 拼装模型 现货',
      '万代 1/12 兵人 AK47 步枪 可动人偶 现货',
      '万代 圣衣神话EX 水瓶座卡妙 黄金圣斗士 正品',
      '52TOYS 招财猫盲盒 常规款 正品',
      '万代 MG 1/100 自由高达 2.0 现货 送水贴 大林赠品',
      '万代 RG 1/144 牛高达 现货 附赠水口钳 送渗线液 赠马克笔',
      '万代 METAL BUILD 强袭自由 锋芒毕露 现货正品',
      // 明确禁止盲加进全局黑名单的品牌词
      '万代 超合金魂 STAR 主题限定 成品',
      '海洋堂 山口式 轮转科技 EVA 初号机 可动人偶',
      '萌闪 机动战士 正版授权 现货',
      'SEGA 景品 初音未来 手办 现货',
      '布鲁可 积木人 奥特曼 群星版 正品',
      '千值练 RIOBOT 盖塔1号 合金成品',
      'MAX FACTORY PLAMAX 拼装模型 正品',
      'GSC MODEROID 拼装机甲 正品',
      '奥迪双钻 铠甲勇士 可动人偶 正品',
    ];
    for (const safeTitle of safeTitles) {
      assert.equal(checkOfferTitle(safeTitle), null, `should NOT reject safe title "${safeTitle}"`);
    }

    // #30: 验证「送大林水贴」绝不会因裸「大林」触发盗版黑名单
    assert.ok(
      !checkOfferTitle('万代 MG 1/100 自由高达 2.0 现货 送大林水贴')?.startsWith('bootleg:'),
    );

    // #24: 验证「不含本体 / 无主体」绝不被 L0 误拦（保留给官方配件包/光翼在 L2 路由），仅精准拦截「单主体」
    assert.equal(checkOfferTitle('万代 METAL BUILD 光翼配件包 不含本体'), null);
    assert.equal(checkOfferTitle('万代 METAL BUILD 光翼配件包 无主体'), null);

    // #18: 海盗高达X3 地台豁免候选前置守卫
    assert.equal(
      isMbCrossboneX3BaseExemptionCandidate(
        '万代 魂限定 METAL BUILD MB 海盗高达X3 地台骷髅 日版全新有货',
        141000,
      ),
      true,
    );
    assert.equal(
      isMbCrossboneX3BaseExemptionCandidate(
        '万代 魂限定 MB海盗高达X3 METAL BUILD 骷髅敢达 UC系地台现货',
        189900,
      ),
      true,
    );
    // 显式纯地台 / 低价 < 100 元 / 叠加其他 L0 违规（如散货、仅开盒、3D打印）必须拒绝豁免
    for (const [title, priceCents] of [
      ['万代 METAL BUILD 海盗高达X3 单独地台', 141000],
      ['万代 METAL BUILD 海盗高达X3 仅地台 现货', 141000],
      ['万代 METAL BUILD 海盗高达X3 单拍地台', 141000],
      ['万代 METAL BUILD 海盗高达X3 模型地台 底座', 141000],
      ['万代 METAL BUILD 海盗高达X3 地台 不含本体', 141000],
      ['万代 METAL BUILD 海盗高达X3 支架地台 现货', 141000],
      ['万代 METAL BUILD 海盗高达X3 地台骷髅', 9900],
      ['万代 METAL BUILD 海盗高达X3 地台骷髅 散货 厂货', 25000],
      ['万代 METAL BUILD 海盗高达X3 地台骷髅 仅开盒', 141000],
      ['万代 METAL BUILD 海盗高达X3 3D打印 地台', 141000],
    ]) {
      assert.equal(
        isMbCrossboneX3BaseExemptionCandidate(title, priceCents),
        false,
        `must NOT exempt X3 base candidate: "${title}" (${priceCents})`,
      );
    }
  });
});
