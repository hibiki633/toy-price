import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { filterAndDedupeOffers } from '../dist/adapters/offer-filter.js';
import {
  applyPriceGuard,
  classifyOffer,
  createMatchPolicy,
  extractBarcodes,
  extractProductSignals,
  isValidEan13,
  parseOfferSignals,
} from '../dist/matching/index.js';

function makeOffer(overrides = {}) {
  return {
    platform: 'TAOBAO',
    externalItemId: 'offer-1',
    title: '万代 MG 1/100 RX-93 ν高达 Ver.Ka',
    shopName: '模玩旗舰店',
    condition: 'NEW',
    currency: 'CNY',
    originalPriceAmount: 38000,
    inStock: true,
    jumpType: 'H5_LINK',
    jumpPayload: 'https://item.taobao.com/item.htm?id=1',
    ...overrides,
  };
}

function fixtureProducts() {
  const raw = [
    {
      id: 'prod-rx93-ka',
      name: 'MG 1/100 RX-93 ν高达 Ver.Ka',
      aliases: ['牛高达', 'Nu Gundam', 'RX-93'],
      category: 'GUNDAM',
      series: 'MG 1/100',
      modelCode: 'RX-93',
      barcode: '4573102554543',
      officialPriceCents: 36000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-rg-hinu',
      name: 'RG 1/144 Hi-Nu 海牛高达',
      aliases: ['海牛', 'RX-93-v2'],
      category: 'GUNDAM',
      series: 'RG 1/144',
      modelCode: 'RX-93-v2',
      barcode: '4573102619235',
      officialPriceCents: 24500,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-pg-unicorn',
      name: 'PG 1/60 独角兽高达',
      aliases: ['独角兽'],
      category: 'GUNDAM',
      series: 'PG 1/60',
      modelCode: 'RX-0',
      barcode: '4573102581235',
      officialPriceCents: 110000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-rg-unicorn',
      name: 'RG 1/144 独角兽高达',
      aliases: ['RG独角兽'],
      category: 'GUNDAM',
      series: 'RG 1/144',
      modelCode: 'RX-0',
      barcode: null,
      officialPriceCents: 20000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-mg-sazabi',
      name: 'MG 1/100 沙扎比 Ver.Ka',
      aliases: ['沙扎比'],
      category: 'GUNDAM',
      series: 'MG 1/100',
      modelCode: 'MSN-04',
      barcode: null,
      officialPriceCents: 45000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-mg-gundam-x',
      name: 'MG 1/100 高达X',
      aliases: ['GX-9900'],
      category: 'GUNDAM',
      series: 'MG 1/100',
      modelCode: 'GX-9900',
      barcode: null,
      officialPriceCents: 21000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-mg-sf',
      name: 'MG 1/100 强袭自由高达',
      aliases: ['强袭自由'],
      category: 'GUNDAM',
      series: 'MG 1/100',
      modelCode: 'ZGMF-X20A',
      barcode: null,
      officialPriceCents: 26000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-mg-rx78-2',
      name: 'MG 1/100 RX-78-2 元祖高达 Ver.3.0',
      aliases: ['元祖高达'],
      category: 'GUNDAM',
      series: 'MG 1/100',
      modelCode: 'RX-78-2',
      barcode: null,
      officialPriceCents: 24000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-mg-freedom-2',
      name: 'MG 1/100 自由高达 Ver.2.0',
      aliases: ['自由2.0', 'MG自由', 'ZGMF-X10A'],
      category: 'GUNDAM',
      series: 'MG 1/100',
      modelCode: 'ZGMF-X10A',
      barcode: '4573102615886',
      officialPriceCents: 23800,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-labubu-mac-single',
      name: 'THE MONSTERS 心动马卡龙搪胶脸盲盒（单盒）',
      aliases: {
        v: 2,
        brandKey: 'POPMART',
        names: ['Labubu马卡龙', '拉布布搪胶'],
        blindBox: {
          ipKey: 'LABUBU',
          seriesKey: '心动马卡龙',
          spec: 'SINGLE_BOX',
          determinacy: 'RANDOM',
        },
      },
      category: 'BLIND_BOX',
      series: 'THE MONSTERS 心动马卡龙',
      modelCode: 'LABUBU-MAC-01',
      barcode: '6941848200028',
      officialPriceCents: 9900,
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
    {
      id: 'prod-labubu-mac-boxset',
      name: 'THE MONSTERS 心动马卡龙搪胶脸盲盒（端盒）',
      aliases: {
        v: 2,
        brandKey: 'POPMART',
        blindBox: {
          ipKey: 'LABUBU',
          seriesKey: '心动马卡龙',
          spec: 'BOX_SET',
          determinacy: 'FULL_SET',
        },
      },
      category: 'BLIND_BOX',
      series: 'THE MONSTERS 心动马卡龙',
      modelCode: 'LABUBU-MAC-BOX',
      barcode: null,
      officialPriceCents: 59400,
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
    {
      id: 'prod-molly-1000',
      name: 'MEGA SPACE MOLLY 1000% 宇航员',
      aliases: ['SPACE MOLLY 1000%'],
      category: 'BLIND_BOX',
      series: '宇航员',
      modelCode: null,
      barcode: null,
      officialPriceCents: 499900,
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
    {
      id: 'prod-molly-school-1',
      name: 'MOLLY 开学季 一代 盲盒 单盒',
      aliases: ['MOLLY开学季'],
      category: 'BLIND_BOX',
      series: 'MOLLY 开学季',
      modelCode: null,
      barcode: null,
      officialPriceCents: 6900,
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
    {
      id: 'prod-molly-figurine',
      name: 'MOLLY 经典手办摆件',
      aliases: {
        v: 2,
        brandKey: 'POPMART',
        blindBox: {
          ipKey: 'MOLLY',
          seriesKey: '经典',
          spec: 'FIGURINE',
        },
      },
      category: 'BLIND_BOX',
      series: '经典',
      modelCode: null,
      barcode: null,
      officialPriceCents: 12900,
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
    {
      id: 'prod-sp-temp',
      name: 'SKULLPANDA 温度系列盲盒（单盒）',
      aliases: ['SP温度', 'SKULLPANDA温度'],
      category: 'BLIND_BOX',
      series: 'SKULLPANDA 温度',
      modelCode: 'SP-TEMP-01',
      barcode: '6941848200011',
      officialPriceCents: 6900,
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
    {
      id: 'prod-sp-warmth',
      name: 'SKULLPANDA 漫相集系列盲盒（单盒）',
      aliases: ['SP漫相集'],
      category: 'BLIND_BOX',
      series: 'SKULLPANDA 漫相集',
      modelCode: null,
      barcode: null,
      officialPriceCents: 6900,
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
  ];
  return raw.map(extractProductSignals);
}

describe('offer-matcher pure functions', () => {
  const products = fixtureProducts();
  const policy = createMatchPolicy();

  it('validates EAN-13 checksums and rejects random 13-digit numbers', () => {
    assert.equal(isValidEan13('4573102615886'), true);
    assert.equal(isValidEan13('4573102578426'), true);
    assert.equal(isValidEan13('4573102615880'), false);
    assert.deepEqual(extractBarcodes('万代 4573102615886 自由高达 1234567890123'), ['4573102615886']);
  });

  it('is strictly deterministic across repeated invocations', () => {
    const title = 'ＭＧ　１／１００　ＲＸ－９３ ν高达 Ver.Ka';
    const first = parseOfferSignals(title);
    const second = parseOfferSignals(title);
    assert.deepEqual(first, second);

    const res1 = classifyOffer(makeOffer({ title }), products, 'ok', policy);
    const res2 = classifyOffer(makeOffer({ title }), products, 'ok', policy);
    assert.deepEqual(res1, res2);
  });

  it('covers GUNDAM matching rules and anti-mismatch guardrails (G-01..G-15)', () => {
    // G-01: exact MG RX-93 Ver.Ka
    const g01 = classifyOffer(
      makeOffer({ title: '万代 MG 1/100 RX-93 ν高达 Ver.Ka' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g01.confidence, 'MATCHED');
    assert.equal(g01.productId, 'prod-rx93-ka');

    // G-02: RX-93ff limited must NOT match ordinary RX-93
    const g02 = classifyOffer(
      makeOffer({ title: 'MG 1/100 RX-93ff 福冈牛 限定' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g02.confidence, 'UNMATCHED');

    // G-03: RG Hi-Nu / 海牛 canonical alias without triggering Nu Gundam
    const g03 = classifyOffer(
      makeOffer({ title: 'RG 1/144 Hi-Nu 海牛 高达' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g03.confidence, 'MATCHED');
    assert.equal(g03.productId, 'prod-rg-hinu');

    // G-04: MG 1/144 grade-scale internal conflict -> AMBIGUOUS
    const g04 = classifyOffer(makeOffer({ title: 'MG 1/144 独角兽' }), products, 'ok', policy);
    assert.equal(g04.confidence, 'AMBIGUOUS');
    assert.equal(g04.reason, 'title_internal_conflict');

    // G-05: PLATED flag veto
    const g05 = classifyOffer(
      makeOffer({ title: 'PG 1/60 独角兽 电镀版' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g05.confidence, 'UNMATCHED');

    // G-06: third-party brand DABAN vs BANDAI veto
    const g06 = classifyOffer(
      makeOffer({ title: '大班 MG 1/100 沙扎比' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g06.confidence, 'UNMATCHED');

    // G-07: PB web limited vs regular release veto
    const g07 = classifyOffer(
      makeOffer({ title: 'PB 网络限定 MG 1/100 高达X' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g07.confidence, 'UNMATCHED');

    // G-08: MGEX vs MG grade veto
    const g08 = classifyOffer(
      makeOffer({ title: 'MGEX 1/100 强袭自由' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g08.confidence, 'UNMATCHED');

    // G-09: CLEAR_COLOR veto
    const g09 = classifyOffer(
      makeOffer({ title: 'RG 1/144 独角兽 彩透版' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g09.confidence, 'UNMATCHED');

    // G-10: numeric boundary protection RX-78-20 vs RX-78-2
    const g10 = classifyOffer(
      makeOffer({ title: 'MG 1/100 RX-78-20' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g10.confidence, 'UNMATCHED');

    // G-11 & G-12: L0 safe prefix keeps "含支架", rejects "支架 另拍"
    const l0 = filterAndDedupeOffers([
      makeOffer({ externalItemId: 'g11', title: 'MG 1/100 ν高达（含支架）' }),
      makeOffer({ externalItemId: 'g12', title: 'MG 1/100 支架 另拍' }),
    ]);
    assert.equal(l0.kept.length, 1);
    assert.equal(l0.kept[0].externalItemId, 'g11');
    assert.equal(l0.rejected[0].reason, 'accessory:stand');

    // G-13: version mismatch Ver.2.0 vs Ver.Ka -> UNMATCHED (version_mismatch Hard Veto)
    const g13 = classifyOffer(
      makeOffer({ title: 'MG 1/100 RX-93 Ver.2.0' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g13.confidence, 'UNMATCHED');
    assert.equal(g13.reason, 'all_vetoed');

    // v2 回归：单边缺失 version（商品为 Ver.Ka，报价未标版本）-> AMBIGUOUS (critical_field_missing)
    const g13Missing = classifyOffer(
      makeOffer({ title: '万代 MG 1/100 RX-93 ν高达' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g13Missing.confidence, 'AMBIGUOUS');
    assert.equal(g13Missing.reason, 'critical_field_missing');
    assert.ok(g13Missing.warnings.includes('missing:version'));

    // v2 回归：仅别名无 grade/scale/modelFamily -> insufficient_evidence_weight
    const weakOnlyAlias = classifyOffer(
      makeOffer({ title: '万代 自由高达 现货' }),
      products,
      'ok',
      policy,
    );
    assert.equal(weakOnlyAlias.confidence, 'AMBIGUOUS');
    assert.equal(weakOnlyAlias.reason, 'insufficient_evidence_weight');

    // v2 回归：仅 modelFamily 无中文别名（MG 1/100 RX-93 Ver.Ka）仍可稳定 MATCHED
    const modelOnly = classifyOffer(
      makeOffer({ title: 'MG 1/100 RX-93 Ver.Ka' }),
      products,
      'ok',
      policy,
    );
    assert.equal(modelOnly.confidence, 'MATCHED');
    assert.equal(modelOnly.productId, 'prod-rx93-ka');

    // G-14: multi-model combo -> AMBIGUOUS
    const g14 = classifyOffer(
      makeOffer({ title: 'MG 1/100 独角兽 套装（含报丧女妖）' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g14.confidence, 'AMBIGUOUS');
    assert.equal(g14.reason, 'title_internal_conflict');

    // G-15: full-width NFKC normalization
    const g15 = classifyOffer(
      makeOffer({ title: 'ＭＧ　１／１００　ＲＸ－９３ Ver.Ka' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g15.confidence, 'MATCHED');
    assert.equal(g15.productId, 'prod-rx93-ka');

    // Seed real-world Freedom 2.0 listing
    const freedom = classifyOffer(
      makeOffer({ title: '万代拼装模型 MG 1/100 自由高达2.0 正版现货' }),
      products,
      'ok',
      policy,
    );
    assert.equal(freedom.confidence, 'MATCHED');
    assert.equal(freedom.productId, 'prod-mg-freedom-2');
  });

  it('covers BLIND_BOX matching rules and anti-mismatch guardrails (B-01..B-13)', () => {
    // B-01: SINGLE_BOX matches SINGLE_BOX product (BOX_SET product is vetoed)
    const b01 = classifyOffer(
      makeOffer({ title: '泡泡玛特 LABUBU 心动马卡龙 盲盒 单盒' }),
      products,
      'ok',
      policy,
    );
    assert.equal(b01.confidence, 'MATCHED');
    assert.equal(b01.productId, 'prod-labubu-mac-single');

    // B-02: SINGLE_BOX offer against BOX_SET-only pool -> UNMATCHED
    const boxSetOnly = products.filter((p) => p.productId === 'prod-labubu-mac-boxset');
    const b02 = classifyOffer(
      makeOffer({ title: '泡泡玛特 LABUBU 心动马卡龙 盲盒 单盒' }),
      boxSetOnly,
      'ok',
      policy,
    );
    assert.equal(b02.confidence, 'UNMATCHED');

    // B-03: BOX_SET offer against SINGLE_BOX-only pool -> UNMATCHED
    const singleOnly = products.filter((p) => p.productId === 'prod-labubu-mac-single');
    const b03 = classifyOffer(
      makeOffer({ title: '端盒 6 只装 泡泡玛特 LABUBU 马卡龙' }),
      singleOnly,
      'ok',
      policy,
    );
    assert.equal(b03.confidence, 'UNMATCHED');

    // B-04: HIDDEN against RANDOM -> UNMATCHED
    const b04 = classifyOffer(
      makeOffer({ title: 'LABUBU 隐藏款 小隐藏 心动马卡龙' }),
      products,
      'ok',
      policy,
    );
    assert.equal(b04.confidence, 'UNMATCHED');

    // B-05: CONFIRM against RANDOM -> UNMATCHED
    const b05 = classifyOffer(
      makeOffer({ title: 'LABUBU 心动马卡龙 确认款 拆盒不拆袋' }),
      singleOnly,
      'ok',
      policy,
    );
    assert.equal(b05.confidence, 'UNMATCHED');

    // B-06: MEGA 400% vs MEGA 1000% -> UNMATCHED
    const b06 = classifyOffer(
      makeOffer({ title: 'MEGA SPACE MOLLY 400% 宇航员' }),
      products,
      'ok',
      policy,
    );
    assert.equal(b06.confidence, 'UNMATCHED');

    // B-07: DIMOO vs MOLLY IP veto -> UNMATCHED
    const b07 = classifyOffer(
      makeOffer({ title: '泡泡玛特 DIMOO 太空旅行' }),
      products,
      'ok',
      policy,
    );
    assert.equal(b07.confidence, 'UNMATCHED');

    // B-08: edition 2 vs edition 1 -> UNMATCHED (edition_mismatch Hard Veto)
    const b08 = classifyOffer(
      makeOffer({ title: '泡泡玛特 MOLLY 开学季 二代 单盒' }),
      products,
      'ok',
      policy,
    );
    assert.equal(b08.confidence, 'UNMATCHED');
    assert.equal(b08.reason, 'all_vetoed');

    // v2 回归：单边缺失 edition（商品为一代，报价未标代数）-> AMBIGUOUS (critical_field_missing)
    const b08Missing = classifyOffer(
      makeOffer({ title: '泡泡玛特 MOLLY 开学季 盲盒 单盒' }),
      products,
      'ok',
      policy,
    );
    assert.equal(b08Missing.confidence, 'AMBIGUOUS');
    assert.equal(b08Missing.reason, 'critical_field_missing');
    assert.ok(b08Missing.warnings.includes('missing:edition'));

    // v2 回归：双向规格护栏（报价为端盒 BOX_SET，商品未标 spec）-> UNMATCHED
    const noSpecProd = [
      extractProductSignals({
        id: 'prod-no-spec',
        name: '泡泡玛特 LABUBU 心动马卡龙 盲盒',
        aliases: [],
        category: 'BLIND_BOX',
        series: '心动马卡龙',
        modelCode: null,
        barcode: null,
        officialPriceCents: 9900,
        brand: { name: 'POP MART', nameZh: '泡泡玛特' },
      }),
    ];
    const specialOfferRes = classifyOffer(
      makeOffer({ title: '泡泡玛特 LABUBU 心动马卡龙 端盒 6只装' }),
      noSpecProd,
      'ok',
      policy,
    );
    assert.equal(specialOfferRes.confidence, 'UNMATCHED');

    // B-09 / B-10: IP without seriesKey -> AMBIGUOUS (missing_strong_evidence)
    const b09 = classifyOffer(
      makeOffer({ title: '泡泡玛特 SKULLPANDA 盲盒' }),
      products,
      'ok',
      policy,
    );
    assert.equal(b09.confidence, 'AMBIGUOUS');
    assert.equal(b09.reason, 'missing_strong_evidence');

    // B-11: non-toy trading cards -> UNKNOWN -> UNMATCHED
    const b11 = classifyOffer(
      makeOffer({ title: '卡游 小马宝莉 卡包 一整盒' }),
      products,
      'ok',
      policy,
    );
    assert.equal(b11.confidence, 'UNMATCHED');
    assert.equal(b11.category, 'UNKNOWN');

    // B-12: CASE (24 boxes) vs SINGLE_BOX -> UNMATCHED
    const b12 = classifyOffer(
      makeOffer({ title: '泡泡玛特 整箱 24 盒 LABUBU 马卡龙' }),
      singleOnly,
      'ok',
      policy,
    );
    assert.equal(b12.confidence, 'UNMATCHED');

    // B-13: MINI_BEAN pendant vs FIGURINE -> UNMATCHED
    const b13 = classifyOffer(
      makeOffer({ title: '泡泡玛特 MOLLY 萌粒 挂件' }),
      products,
      'ok',
      policy,
    );
    assert.equal(b13.confidence, 'UNMATCHED');

    // Seed PDD listing for Labubu vinyl pendant blind box
    const seedPddLabubu = classifyOffer(
      makeOffer({ title: 'Labubu 心动马卡龙搪胶挂件 盲盒现货' }),
      products,
      'ok',
      policy,
    );
    assert.equal(seedPddLabubu.confidence, 'MATCHED');
    assert.equal(seedPddLabubu.productId, 'prod-labubu-mac-single');
  });

  it('enforces margin threshold, unknown category, and L4 price guard', () => {
    // Unknown category -> UNMATCHED
    const c10 = classifyOffer(makeOffer({ title: '无意义测试商品 ABC' }), products, 'ok', policy);
    assert.equal(c10.confidence, 'UNMATCHED');
    assert.equal(c10.productId, null);

    // Price guard checks
    assert.equal(applyPriceGuard(38000, 36000, 35000, false, policy), 'ok');
    assert.equal(applyPriceGuard(10000, 36000, null, false, policy), 'price_outlier');
    assert.equal(applyPriceGuard(120000, 36000, null, false, policy), 'price_outlier');
    assert.equal(applyPriceGuard(20000, 36000, 35000, false, policy), 'price_suspicious');
    assert.equal(applyPriceGuard(12000, null, null, false, policy), 'ok');

    // Ambiguous margin when two nearly identical products compete
    const tiePool = [
      extractProductSignals({
        id: 'tie-1',
        name: 'MG 1/100 独角兽高达',
        aliases: ['独角兽'],
        category: 'GUNDAM',
        series: 'MG 1/100',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: 30000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'tie-2',
        name: 'MG 1/100 独角兽高达 动画版',
        aliases: ['独角兽'],
        category: 'GUNDAM',
        series: 'MG 1/100',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: 30000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];
    const tieResult = classifyOffer(
      makeOffer({ title: '万代 MG 1/100 RX-0 独角兽高达' }),
      tiePool,
      'ok',
      policy,
    );
    assert.equal(tieResult.confidence, 'AMBIGUOUS');
    assert.equal(tieResult.reason, 'ambiguous_margin');

    // DeepSeek Review 回归：SP01 不误判为 SKULLPANDA；RX78-2 兼容无首连字符；UPC-12 归一化；title_internal_conflict 返回 score=null
    const spSku = parseOfferSignals('泡泡玛特 MOLLY 开学季 SP01 盲盒 单盒');
    assert.equal(spSku.category, 'BLIND_BOX');
    assert.equal(spSku.blindBox.ipKey, 'MOLLY');

    const gradeCode = parseOfferSignals('万代 HG-1 SD-EX 自由高达');
    assert.equal(gradeCode.category, 'GUNDAM');
    assert.deepEqual(gradeCode.gundam.modelFamilies, []);

    const rx78NoDash = classifyOffer(
      makeOffer({ title: '万代 MG 1/100 RX78-2 Ver.3.0' }),
      products,
      'ok',
      policy,
    );
    assert.equal(rx78NoDash.confidence, 'MATCHED');
    assert.equal(rx78NoDash.productId, 'prod-mg-rx78-2');

    const conflictRes = classifyOffer(
      makeOffer({ title: 'MG 1/144 独角兽' }),
      products,
      'ok',
      policy,
    );
    assert.equal(conflictRes.confidence, 'AMBIGUOUS');
    assert.equal(conflictRes.reason, 'title_internal_conflict');
    assert.equal(conflictRes.score, null);
    assert.equal(conflictRes.margin, null);

    // 12 位 UPC-A（对应 012345678905）归一化匹配
    const upcProducts = [
      extractProductSignals({
        id: 'prod-upc',
        name: 'MG 1/100 自由高达',
        aliases: [],
        category: 'GUNDAM',
        series: 'MG 1/100',
        modelCode: null,
        barcode: '012345678905',
        officialPriceCents: 20000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];
    const upcRes = classifyOffer(
      makeOffer({ title: '万代 自由高达 0012345678905' }),
      upcProducts,
      'ok',
      policy,
    );
    assert.equal(upcRes.confidence, 'MATCHED');
    assert.equal(upcRes.productId, 'prod-upc');

    // Barcode exact match short-circuits score to 1.0 and skips minObservedWeight
    const barcodeRes = classifyOffer(
      makeOffer({ title: '万代 自由高达 4573102615886' }),
      products,
      'ok',
      policy,
    );
    assert.equal(barcodeRes.confidence, 'MATCHED');
    assert.equal(barcodeRes.productId, 'prod-mg-freedom-2');
    assert.equal(barcodeRes.score, 1);
    assert.equal(barcodeRes.candidates[0].observedWeight, 1);
    assert.equal(barcodeRes.candidates[0].sufficientEvidence, true);

    // 严格 > matchedScore 边界测试（0.8000 不放行）
    const exactBoundary = classifyOffer(
      makeOffer({ title: '万代 MG 1/100 RX-93 ν高达 Ver.Ka' }),
      products,
      'ok',
      createMatchPolicy({ matchedScore: 1.0 }),
    );
    assert.equal(exactBoundary.confidence, 'AMBIGUOUS');
    assert.equal(exactBoundary.reason, 'low_score');
  });
});
