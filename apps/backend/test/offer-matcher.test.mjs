import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { filterAndDedupeOffers } from '../dist/adapters/offer-filter.js';
import { GUNDAM_FLAG_PATTERNS } from '../dist/matching/matching-dictionaries.js';
import {
  SEARCH_ONLY_LINE_SUBLABEL_CONFIGS,
  applyPriceGuard,
  classifyOffer,
  createMatchPolicy,
  evaluateCandidate,
  extractAliasKeys,
  extractBarcodes,
  extractCollabKey,
  extractProductSignals,
  extractVariantKey,
  isMbCrossboneX3Product,
  isSpecialProductSignals,
  isValidEan13,
  parseGundamSignals,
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
    assert.deepEqual(extractBarcodes('万代 4573102615886 自由高达 1234567890123'), [
      '4573102615886',
    ]);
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

    // G-04: 170 (#2) 取消品类固定比例互斥后，MG 1/144 独角兽仍由 SKU 级 scale_mismatch 硬否决 -> UNMATCHED
    const g04 = classifyOffer(makeOffer({ title: 'MG 1/144 独角兽' }), products, 'ok', policy);
    assert.equal(g04.confidence, 'UNMATCHED');
    assert.equal(g04.reason, 'all_vetoed');

    // G-05: PLATED flag veto
    const g05 = classifyOffer(
      makeOffer({ title: 'PG 1/60 独角兽 电镀版' }),
      products,
      'ok',
      policy,
    );
    assert.equal(g05.confidence, 'UNMATCHED');

    // G-06: third-party brand DABAN vs BANDAI veto
    const g06 = classifyOffer(makeOffer({ title: '大班 MG 1/100 沙扎比' }), products, 'ok', policy);
    assert.equal(g06.confidence, 'UNMATCHED');

    // G-07: 170 (#7) 存在同机体「普通版 vs PB版」双生冲突时执行严格 PB 隔离；无双生冲突时不因多写 PB 硬否决
    const gxPbTwin = extractProductSignals({
      id: 'prod-mg-gundam-x-pb',
      name: 'MG 1/100 高达X（PB限定）',
      aliases: ['GX-9900'],
      category: 'GUNDAM',
      series: 'MG 1/100',
      modelCode: 'GX-9900',
      barcode: null,
      officialPriceCents: 24000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    const g07Twin = classifyOffer(
      makeOffer({ title: 'PB 网络限定 MG 1/100 高达X' }),
      [...products, gxPbTwin],
      'ok',
      policy,
    );
    assert.equal(g07Twin.confidence, 'MATCHED');
    assert.equal(g07Twin.productId, 'prod-mg-gundam-x-pb');

    // G-08: MGEX vs MG grade veto
    const g08 = classifyOffer(makeOffer({ title: 'MGEX 1/100 强袭自由' }), products, 'ok', policy);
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
    const g10 = classifyOffer(makeOffer({ title: 'MG 1/100 RX-78-20' }), products, 'ok', policy);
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

    // v2 + 170 (#1) 回归：仅别名无有效线别锚点 -> UNMATCHED (missing_line_anchor)
    const weakOnlyAlias = classifyOffer(
      makeOffer({ title: '万代 自由高达 现货' }),
      products,
      'ok',
      policy,
    );
    assert.equal(weakOnlyAlias.confidence, 'UNMATCHED');
    assert.equal(weakOnlyAlias.reason, 'missing_line_anchor');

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

    // 170 (#2): 取消固定线别比例互斥后，MG 1/144 独角兽仍被每款 1/100 SKU 的 scale_mismatch 硬否决，score/margin 均为 null
    const conflictRes = classifyOffer(
      makeOffer({ title: 'MG 1/144 独角兽' }),
      products,
      'ok',
      policy,
    );
    assert.equal(conflictRes.confidence, 'UNMATCHED');
    assert.equal(conflictRes.reason, 'all_vetoed');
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

  it('recognizes enriched gundam grades, versions, aliases, and shinchan blind box IP (1B tuning)', () => {
    // 1. PGU / PG UNLEASHED -> grade: 'PG'
    const pguSignals = parseOfferSignals('万代 PGU 1/60 RX-78-2 元祖高达');
    assert.equal(pguSignals.category, 'GUNDAM');
    assert.deepEqual(pguSignals.gundam.grades, ['PG']);
    assert.deepEqual(pguSignals.gundam.aliasKeys, ['RX78_2']);

    const pgUnleashedSignals = parseOfferSignals('万代 PG UNLEASHED 1/60 RX-78-2 元祖高达');
    assert.equal(pgUnleashedSignals.category, 'GUNDAM');
    assert.deepEqual(pgUnleashedSignals.gundam.grades, ['PG']);

    // 2. Spec II 版本识别（Spec II / SpecII / Spec2；不误判 Spec 2.0）
    for (const title of [
      '万代 RG 1/144 威力型脉冲高达 Spec II',
      '万代 RG 脉冲 SpecII 现货',
      '万代 RG 脉冲高达 Spec2',
    ]) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM');
      assert.equal(sig.gundam.version, 'Spec II');
      assert.deepEqual(sig.gundam.aliasKeys, ['IMPULSE']);
    }

    const specDecimalSig = parseOfferSignals('万代 RG 1/144 脉冲高达 Spec 2.0');
    assert.equal(specDecimalSig.category, 'GUNDAM');
    assert.notEqual(specDecimalSig.gundam.version, 'Spec II');

    // 3. 非凡强袭自由不被强袭自由误吞，且不误绑普通 MG 强袭自由
    for (const title of [
      '万代 HGCE 1/144 非凡强袭自由高达',
      '万代 HG 非凡强自 现货',
      'BANDAI HGCE Mighty Strike Freedom ZGMF/A-262PD-P',
    ]) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM');
      assert.deepEqual(sig.gundam.aliasKeys, ['MIGHTY_STRIKE_FREEDOM']);
    }

    const mightyVsNormalSf = classifyOffer(
      makeOffer({ title: '万代 MG 1/100 非凡强袭自由高达' }),
      products,
      'ok',
      policy,
    );
    assert.equal(mightyVsNormalSf.confidence, 'UNMATCHED');

    // 4. 异灵 / 神高达（含死神高达防误吞）/ 红异端改 / 脉冲编号
    const calibarnSig = parseOfferSignals('万代 HG 1/144 X-EX01 异灵高达 水星的魔女');
    assert.equal(calibarnSig.category, 'GUNDAM');
    assert.deepEqual(calibarnSig.gundam.aliasKeys, ['CALIBARN']);

    const calibarnShort = parseOfferSignals('万代 HG 异灵 现货');
    assert.equal(calibarnShort.category, 'GUNDAM');
    assert.deepEqual(calibarnShort.gundam.aliasKeys, ['CALIBARN']);

    const godSig = parseOfferSignals('万代 RG 1/144 GF13-017NJII 神高达');
    assert.equal(godSig.category, 'GUNDAM');
    assert.deepEqual(godSig.gundam.aliasKeys, ['GOD_GUNDAM']);

    const deathscytheSig = parseOfferSignals('万代 MG 1/100 地狱死神高达 EW');
    assert.equal(deathscytheSig.category, 'GUNDAM');
    assert.deepEqual(deathscytheSig.gundam.aliasKeys, []);

    for (const title of [
      '万代 MG 1/100 异端高达红色机改',
      '万代 MG 红异端改 拼装模型',
      'BANDAI MG MBF-P02KAI Red Frame Kai',
    ]) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM');
      assert.deepEqual(sig.gundam.aliasKeys, ['RED_FRAME_KAI']);
    }

    const impulseCodeSig = parseOfferSignals('万代 RG 1/144 ZGMF-56E2/α 脉冲高达 Spec II');
    assert.equal(impulseCodeSig.category, 'GUNDAM');
    assert.deepEqual(impulseCodeSig.gundam.aliasKeys, ['IMPULSE']);
    assert.equal(impulseCodeSig.gundam.version, 'Spec II');

    // 端到端匹配：新增词条商品可稳定 MATCHED
    const enrichedPool = [
      extractProductSignals({
        id: 'prod-pgu-rx78',
        name: 'PG UNLEASHED 1/60 RX-78-2 元祖高达',
        aliases: ['PGU元祖'],
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-78-2',
        barcode: null,
        officialPriceCents: 130000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-rg-impulse-spec2',
        name: 'RG 1/144 威力型脉冲高达 Spec II',
        aliases: ['脉冲SpecII', 'ZGMF-56E2/α'],
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'ZGMF-56E2/α',
        barcode: null,
        officialPriceCents: 17000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-shinchan-daily-single',
        name: '52TOYS 蜡笔小新 日常系列盲盒（单盒）',
        aliases: ['Crayon Shin-chan 日常'],
        category: 'BLIND_BOX',
        series: '蜡笔小新 日常',
        modelCode: 'SHINCHAN-DAILY-01',
        barcode: null,
        officialPriceCents: 6900,
        brand: { name: '52TOYS', nameZh: '52TOYS' },
      }),
    ];

    const pguMatch = classifyOffer(
      makeOffer({ title: '万代 PGU 1/60 RX-78-2 元祖高达 正版现货', originalPriceAmount: 128000 }),
      enrichedPool,
      'ok',
      policy,
    );
    assert.equal(pguMatch.confidence, 'MATCHED');
    assert.equal(pguMatch.productId, 'prod-pgu-rx78');

    const impulseMatch = classifyOffer(
      makeOffer({ title: '万代 RG 1/144 脉冲高达 Spec2 拼装模型', originalPriceAmount: 16500 }),
      enrichedPool,
      'ok',
      policy,
    );
    assert.equal(impulseMatch.confidence, 'MATCHED');
    assert.equal(impulseMatch.productId, 'prod-rg-impulse-spec2');

    // 5. 蜡笔小新 IP 识别与 seriesKey 噪声剥离，同时保持单盒/端盒防误绑
    const shinchanSig = parseOfferSignals('52TOYS 蜡笔小新 日常系列盲盒 单盒');
    assert.equal(shinchanSig.category, 'BLIND_BOX');
    assert.equal(shinchanSig.blindBox.ipKey, 'SHINCHAN');
    assert.equal(shinchanSig.blindBox.seriesKey, '日常');

    const shinchanEnSig = parseOfferSignals('52TOYS Crayon Shin-chan 日常盲盒 单盒');
    assert.equal(shinchanEnSig.category, 'BLIND_BOX');
    assert.equal(shinchanEnSig.blindBox.ipKey, 'SHINCHAN');
    assert.equal(shinchanEnSig.blindBox.seriesKey, '日常');

    const shinchanMatch = classifyOffer(
      makeOffer({ title: '52TOYS 蜡笔小新 日常系列 盲盒 单盒', originalPriceAmount: 6500 }),
      enrichedPool,
      'ok',
      policy,
    );
    assert.equal(shinchanMatch.confidence, 'MATCHED');
    assert.equal(shinchanMatch.productId, 'prod-shinchan-daily-single');

    const shinchanBoxSetVeto = classifyOffer(
      makeOffer({ title: '52TOYS 蜡笔小新 日常系列 盲盒 端盒 8只', originalPriceAmount: 52000 }),
      enrichedPool,
      'ok',
      policy,
    );
    assert.equal(shinchanBoxSetVeto.confidence, 'UNMATCHED');
  });

  it('handles real PDD blind-box promo noise stripping and Xingdong third-party gundam brand veto', () => {
    // 1. 拼多多盲盒营销/赠礼噪声词剥离 -> 精确提取 seriesKey='温度' 并拿到满分强证据 MATCHED
    const spTempGiftTitle = 'POPMART泡泡玛特 SKULLPANDA 温度系列 手办盲盒玩具摆件节日礼物';
    const spTempGiftSig = parseOfferSignals(spTempGiftTitle);
    assert.equal(spTempGiftSig.category, 'BLIND_BOX');
    assert.equal(spTempGiftSig.blindBox.ipKey, 'SKULLPANDA');
    assert.equal(spTempGiftSig.blindBox.seriesKey, '温度');

    const spTempGiftMatch = classifyOffer(
      makeOffer({ platform: 'PDD', title: spTempGiftTitle, originalPriceAmount: 6500 }),
      products,
      'ok',
      policy,
    );
    assert.equal(spTempGiftMatch.confidence, 'MATCHED');
    assert.equal(spTempGiftMatch.productId, 'prod-sp-temp');

    // 2. 方括号短营销词与物流词剥离（【随机款】、【7天内发货】等）
    const spTempShipTitle =
      '【随机款】POPMART泡泡玛特 SKULLPANDA 温度系列手办盲盒玩具【7天内发货】';
    const spTempShipSig = parseOfferSignals(spTempShipTitle);
    assert.equal(spTempShipSig.category, 'BLIND_BOX');
    assert.equal(spTempShipSig.blindBox.ipKey, 'SKULLPANDA');
    assert.equal(spTempShipSig.blindBox.seriesKey, '温度');

    const spBracketTagSig = parseOfferSignals(
      '【百】【秒】【现货】POPMART泡泡玛特 SKULLPANDA 温度系列 正品保障 官方正品 次日达',
    );
    assert.equal(spBracketTagSig.category, 'BLIND_BOX');
    assert.equal(spBracketTagSig.blindBox.seriesKey, '温度');

    // 3. 含空格的“盲 盒”与时尚/潮流/可爱/摆件/礼物剥离 -> 精确提取 seriesKey='声音'
    const spSoundTitle = 'POPMART泡泡玛特SKULLPANDA声音系列盲 盒时尚潮流可爱摆件礼物';
    const spSoundSig = parseOfferSignals(spSoundTitle);
    assert.equal(spSoundSig.category, 'BLIND_BOX');
    assert.equal(spSoundSig.blindBox.ipKey, 'SKULLPANDA');
    assert.equal(spSoundSig.blindBox.seriesKey, '声音');

    // 4. 真实系列名防误伤回归检查
    const realSeriesCases = [
      ['POPMART SKULLPANDA 温度系列盲盒', '温度'],
      ['POPMART SKULLPANDA 声音系列盲盒', '声音'],
      ['POPMART HIRONO 小野 默剧系列盲盒', '默剧'],
      ['POPMART SKULLPANDA 漫相集系列盲盒', '漫相集'],
      ['POPMART DIMOO 动物王国系列盲盒', '动物王国'],
      ['POPMART DIMOO 梦里梦外系列盲盒', '梦里梦外'],
      ['POPMART MOLLY 每日幻想系列盲盒', '每日幻想'],
      ['POPMART CRYBABY 眼泪工厂系列盲盒', '眼泪工厂'],
      ['POPMART CRYBABY 度假模式系列盲盒', '度假模式'],
      ['POPMART LABUBU 心动马卡龙系列盲盒', '心动马卡龙'],
      ['POPMART LABUBU 坐坐派对系列盲盒', '坐坐派对'],
      ['POPMART PUCKY 美食大作战系列盲盒', '美食大作战'],
      ['52TOYS 蜡笔小新 动感新生活系列盲盒', '动感新生活'],
    ];
    for (const [title, expectedSeries] of realSeriesCases) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'BLIND_BOX', `expected BLIND_BOX for ${title}`);
      assert.equal(sig.blindBox.seriesKey, expectedSeries, `series mismatch for ${title}`);
    }

    // 5. 同 IP 下 2 字真实系列名被多余修饰词包裹时计为 partial (0.25) 但非强证据（不会误判 MATCHED）
    const spTempProd = products.find((p) => p.productId === 'prod-sp-temp');
    assert.ok(spTempProd);
    const wrappedTempSig = parseOfferSignals('POPMART泡泡玛特 SKULLPANDA 温度典藏纪念款盲盒');
    assert.equal(wrappedTempSig.category, 'BLIND_BOX');
    assert.equal(wrappedTempSig.blindBox.seriesKey, '温度典藏纪念款');
    const wrappedEval = evaluateCandidate(wrappedTempSig, spTempProd, policy);
    const seriesDim = wrappedEval.dimensions.find((d) => d.dimension === 'seriesKey');
    assert.equal(seriesDim?.status, 'partial');
    assert.equal(seriesDim?.earned, 0.25);
    assert.equal(wrappedEval.strongEvidence.includes('seriesKey'), false);

    const wrappedClassify = classifyOffer(
      makeOffer({ platform: 'PDD', title: 'POPMART泡泡玛特 SKULLPANDA 温度典藏纪念款盲盒' }),
      [spTempProd],
      'ok',
      policy,
    );
    assert.equal(wrappedClassify.confidence, 'AMBIGUOUS');
    assert.equal(wrappedClassify.reason, 'missing_strong_evidence');

    // 缺少 IP 时，2 字系列名被包裹不应触发同 IP 放宽的 partial
    const noIpWrappedSig = parseOfferSignals('泡泡玛特 温度典藏纪念款盲盒');
    assert.equal(noIpWrappedSig.category, 'BLIND_BOX');
    assert.equal(noIpWrappedSig.blindBox.ipKey, null);
    const noIpWrappedEval = evaluateCandidate(noIpWrappedSig, spTempProd, policy);
    const noIpSeriesDim = noIpWrappedEval.dimensions.find((d) => d.dimension === 'seriesKey');
    assert.equal(noIpSeriesDim?.status, 'mismatch');
    assert.equal(noIpSeriesDim?.earned, 0);

    // 6. 拼多多国产第三方品牌“星动”识别并触发品牌 Hard Veto，不影响万代正品 HG 风灵高达匹配
    const hgAerialPool = [
      extractProductSignals({
        id: 'prod-hg-aerial',
        name: 'HG 1/144 风灵高达',
        aliases: ['HG风灵', '风灵高达', 'Gundam Aerial', 'XVX-016'],
        category: 'GUNDAM',
        series: 'HG 水星的魔女',
        modelCode: 'XVX-016',
        barcode: '4573102630308',
        officialPriceCents: 6500,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];

    const xingdongTitle = '现货星动高达模型HG风灵1/144水星的魔女主角机AERIAL拼装手玩具';
    const xingdongSig = parseOfferSignals(xingdongTitle);
    assert.equal(xingdongSig.category, 'GUNDAM');
    assert.equal(xingdongSig.gundam.brandKey, 'XINGDONG');

    const xingdongEval = evaluateCandidate(xingdongSig, hgAerialPool[0], policy);
    assert.ok(xingdongEval.hardVetoes.includes('brand_mismatch'));

    const xingdongClassify = classifyOffer(
      makeOffer({ platform: 'PDD', title: xingdongTitle, originalPriceAmount: 1500 }),
      hgAerialPool,
      'ok',
      policy,
    );
    assert.equal(xingdongClassify.confidence, 'UNMATCHED');
    assert.equal(xingdongClassify.reason, 'all_vetoed');

    const genuineAerialClassify = classifyOffer(
      makeOffer({
        platform: 'PDD',
        title: '万代正品 HG 1/144 风灵高达 水星的魔女 拼装模型',
        originalPriceAmount: 6899,
      }),
      hgAerialPool,
      'ok',
      policy,
    );
    assert.equal(genuineAerialClassify.confidence, 'MATCHED');
    assert.equal(genuineAerialClassify.productId, 'prod-hg-aerial');
  });

  it('handles PGU default Ver.2.0, tight-joined versions, finished-figure grades, and gundam low-price guard (030)', () => {
    const pguPool = [
      extractProductSignals({
        id: 'prod-pgu-rx78',
        name: 'PG UNLEASHED 1/60 RX-78-2 元祖高达',
        aliases: ['PGU元祖'],
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-78-2',
        barcode: null,
        officialPriceCents: 130000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];

    // 1. 截图三条真实标题对 PG UNLEASHED 1/60 RX-78-2 元祖高达 的匹配与拦截结果
    const pg10Title = '【万代】 正版PG 1/60 RX-78-2 高达 元祖 1.0 头号玩家 拼装模型';
    const pg10Sig = parseOfferSignals(pg10Title);
    assert.equal(pg10Sig.category, 'GUNDAM');
    assert.deepEqual(pg10Sig.gundam.grades, ['PG']);
    assert.equal(pg10Sig.gundam.version, 'Ver.1.0');

    const pg10Eval = evaluateCandidate(pg10Sig, pguPool[0], policy);
    assert.ok(pg10Eval.hardVetoes.includes('version_mismatch'));
    const pg10Match = classifyOffer(makeOffer({ title: pg10Title }), pguPool, 'ok', policy);
    assert.equal(pg10Match.confidence, 'UNMATCHED');
    assert.equal(pg10Match.reason, 'all_vetoed');

    const pgu20Title = '【万代】 PG UNLEASHED 1/60 RX-78-2 PGU 元祖2.0 拼装模型';
    const pgu20Sig = parseOfferSignals(pgu20Title);
    assert.equal(pgu20Sig.category, 'GUNDAM');
    assert.deepEqual(pgu20Sig.gundam.grades, ['PG']);
    assert.equal(pgu20Sig.gundam.version, 'Ver.2.0');

    const pgu20Match = classifyOffer(
      makeOffer({ title: pgu20Title, originalPriceAmount: 128000 }),
      pguPool,
      'ok',
      policy,
    );
    assert.equal(pgu20Match.confidence, 'MATCHED');
    assert.equal(pgu20Match.productId, 'prod-pgu-rx78');

    // 未显式写版本的 PGU 默认 Ver.2.0，普通 MG/RG/HG/成品线别不强行填充默认版本
    const pguDefaultSig = parseOfferSignals('万代 PG UNLEASHED 1/60 RX-78-2 元祖高达');
    assert.equal(pguDefaultSig.category, 'GUNDAM');
    assert.deepEqual(pguDefaultSig.gundam.grades, ['PG']);
    assert.equal(pguDefaultSig.gundam.version, 'Ver.2.0');

    for (const noVerTitle of [
      '万代 MG 1/100 独角兽高达',
      '万代 RG 1/144 沙扎比',
      '万代 HG 1/144 风灵高达',
      '万代 METAL BUILD 强袭自由高达',
      '万代 SHF 赛罗奥特曼',
    ]) {
      const sig = parseOfferSignals(noVerTitle);
      assert.equal(sig.category, 'GUNDAM');
      assert.equal(sig.gundam.version, null, `should not force default version for ${noVerTitle}`);
    }

    // 2. Ver.1.0 / Ver.1.5 / Ver.2.0 / Ver.3.0 在 PG/MG/RG/HG 下的紧贴写法
    const tightVersionCases = [
      ['万代 PGU2.0 1/60 RX-78-2 元祖高达', ['PG'], 'Ver.2.0'],
      ['万代 MG2.0 自由高达 ZGMF-X10A', ['MG'], 'Ver.2.0'],
      ['万代 RG2.0 RX-78-2 元祖高达', ['RG'], 'Ver.2.0'],
      ['万代 HG1.0 元祖高达 RX-78-2', ['HG'], 'Ver.1.0'],
      ['万代 MG 高达1.5 1/100 RX-78-2', ['MG'], 'Ver.1.5'],
      ['万代 MG 1/100 元祖3.0 RX-78-2', ['MG'], 'Ver.3.0'],
      ['万代 PG 元祖1.0 1/60 RX-78-2', ['PG'], 'Ver.1.0'],
      ['万代 MG 自由2.0 1/100', ['MG'], 'Ver.2.0'],
    ];
    for (const [title, expectedGrades, expectedVersion] of tightVersionCases) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM', `expected GUNDAM for ${title}`);
      assert.deepEqual(sig.gundam.grades, expectedGrades, `grade mismatch for ${title}`);
      assert.equal(sig.gundam.version, expectedVersion, `version mismatch for ${title}`);
    }

    // 数字边界与单位保护：不误吞 12.0 / 2.00 / 2.0.1 / 2.0cm / 3.0m / 1.5米
    for (const nonVerTitle of [
      '万代 MG 1/100 独角兽 高12.0 现货',
      '万代 MG 1/100 独角兽 2.00 现货',
      '万代 MG 1/100 独角兽 2.0.1 现货',
      '万代 MG 1/100 独角兽 2.0cm 现货',
      '万代 MG 1/100 独角兽 3.0m 现货',
      '万代 MG 1/100 独角兽 1.5米 现货',
    ]) {
      const sig = parseOfferSignals(nonVerTitle);
      assert.equal(sig.category, 'GUNDAM');
      assert.equal(sig.gundam.version, null, `false version match for ${nonVerTitle}`);
    }

    // 3. 全部 7 个成品线别识别与长词优先防误吞
    const finishedGradeCases = [
      ['万代 METAL ROBOT魂 强袭自由高达', ['METAL_ROBOT_SPIRITS']],
      ['万代 金属ROBOT魂 命运高达', ['METAL_ROBOT_SPIRITS']],
      ['万代 MR魂 非凡强袭自由高达', ['METAL_ROBOT_SPIRITS']],
      ['万代 METAL BUILD 强袭自由高达', ['METAL_BUILD']],
      ['万代 MB 命运高达 成品模型', ['METAL_BUILD']],
      ['万代 ROBOT魂 RX-78-2 元祖高达', ['ROBOT_SPIRITS']],
      ['万代 R魂 沙扎比 成品', ['ROBOT_SPIRITS']],
      ['万代 GFFMC RX-78-2 元祖高达', ['GFFMC']],
      ['BANDAI GUNDAM FIX FIGURATION METAL COMPOSITE RX-78-2', ['GFFMC']],
      ['万代 FIX金属 独角兽高达', ['GFFMC']],
      ['万代 超合金魂 GX-105 魔神Z', ['SOUL_OF_CHOGOKIN']],
      ['万代 超合金 RX-93ff 牛高达', ['CHOGOKIN']],
      ['万代 S.H.Figuarts 孙悟空', ['SHF']],
      ['万代 SHF 假面骑士极狐', ['SHF']],
    ];
    for (const [title, expectedGrades] of finishedGradeCases) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM', `expected GUNDAM for ${title}`);
      assert.deepEqual(sig.gundam.grades, expectedGrades, `grade mismatch for ${title}`);
      assert.deepEqual(sig.gundam.internalConflicts, [], `unexpected conflict for ${title}`);
    }

    // 4. 成品线别与拼装线别之间、以及成品线别彼此之间触发 grade_mismatch Hard Veto
    const mbSfSig = parseOfferSignals('万代 METAL BUILD 强袭自由高达 ZGMF-X20A');
    const mgSfProd = products.find((p) => p.productId === 'prod-mg-sf');
    assert.ok(mgSfProd);
    assert.ok(evaluateCandidate(mbSfSig, mgSfProd, policy).hardVetoes.includes('grade_mismatch'));
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL BUILD 强袭自由高达 ZGMF-X20A' }),
        [mgSfProd],
        'ok',
        policy,
      ).confidence,
      'UNMATCHED',
    );

    const mrVsRPool = [
      extractProductSignals({
        id: 'prod-robot-rx78',
        name: 'ROBOT魂 RX-78-2 元祖高达',
        aliases: ['R魂元祖'],
        category: 'GUNDAM',
        series: 'ROBOT魂',
        modelCode: 'RX-78-2',
        barcode: null,
        officialPriceCents: 36000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-chogokin-rx93',
        name: '超合金 RX-93 牛高达',
        aliases: ['超合金牛'],
        category: 'GUNDAM',
        series: '超合金',
        modelCode: 'RX-93',
        barcode: null,
        officialPriceCents: 150000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];
    const mrOfferSig = parseOfferSignals('万代 METAL ROBOT魂 RX-78-2 元祖高达');
    assert.ok(
      evaluateCandidate(mrOfferSig, mrVsRPool[0], policy).hardVetoes.includes('grade_mismatch'),
    );
    const socOfferSig = parseOfferSignals('万代 超合金魂 RX-93 牛高达');
    assert.ok(
      evaluateCandidate(socOfferSig, mrVsRPool[1], policy).hardVetoes.includes('grade_mismatch'),
    );

    // 5. 高达约 3.1 折低价被 L4 priceGuard（priceRatioFloor = 0.4 >= 0.36）拦截
    assert.equal(applyPriceGuard(40300, 130000, null, false, policy), 'price_outlier');
    assert.equal(applyPriceGuard(46000, 130000, null, false, policy), 'price_outlier');
    assert.equal(applyPriceGuard(118000, 130000, null, false, policy), 'ok');
  });

  it('recognizes Japanese robot, tokusatsu, and classic anime aliases with anti-false-positive & long-term-first guardrails (033)', () => {
    // 1. 高频成品角色/机体标题的 grade 与 aliasKeys 识别
    const recognitionCases = [
      ['SHF 斯莱塔·墨丘利', ['SHF'], ['CHAR_SULETTA']],
      ['万代 S.H.Figuarts 斯莱塔 水星的魔女', ['SHF'], ['CHAR_SULETTA']],
      ['超合金魂 魔神Z', ['SOUL_OF_CHOGOKIN'], ['MAZINGER_Z']],
      ['BANDAI SOUL OF CHOGOKIN GX-105 Mazinger Z', ['SOUL_OF_CHOGOKIN'], ['MAZINGER_Z']],
      ['ROBOT魂 EVA初号机', ['ROBOT_SPIRITS'], ['EVANGELION_01']],
      ['BANDAI ROBOT SPIRITS EVA-01', ['ROBOT_SPIRITS'], ['EVANGELION_01']],
      ['SHF 假面骑士空我', ['SHF'], ['KR_KUUGA']],
      ['SHF 迪迦奥特曼', ['SHF'], ['ULTRAMAN_TIGA']],
      ['SHF 孙悟空', ['SHF'], ['ANIME_GOKU']],
      ['SHF 超级赛亚人 孙悟空 龙珠', ['SHF'], ['ANIME_GOKU']],
      ['SHF 假面骑士555 真骨雕', ['SHF'], ['KR_FAIZ']],
      ['SHF 真骨雕 555 法伊兹', ['SHF'], ['KR_FAIZ']],
      ['SHF 假面骑士W 疾风王牌', ['SHF'], ['KR_W']],
      ['SHF 假面骑士OOO 欧兹', ['SHF'], ['KR_OOO']],
      ['SHF 假面骑士BUILD 创骑', ['SHF'], ['KR_BUILD']],
      ['SHF 假面骑士1号 新1号', ['SHF'], ['KR_ICHIGO']],
      ['SHF 赛罗奥特曼', ['SHF'], ['ULTRAMAN_ZERO']],
      ['SHF Ultraman Zero', ['SHF'], ['ULTRAMAN_ZERO']],
      ['超合金魂 大兽神 恐龙战队', ['SOUL_OF_CHOGOKIN'], ['SENTAI_DAIZYUJIN']],
      ['DX超合金 VF-1S 女武神 超时空要塞', ['CHOGOKIN'], ['MACROSS_VF1']],
      ['超合金魂 勇者王 我王凯牙', ['SOUL_OF_CHOGOKIN'], ['GAOGAIGAR']],
      ['SHF 五条悟 咒术回战', ['SHF'], ['ANIME_GOJO']],
      ['SHF 初音未来', ['SHF'], ['ANIME_MIKU']],
      ['SHF 蒙奇·D·路飞 鬼岛讨伐', ['SHF'], ['ANIME_LUFFY']],
      ['SHF 葬送的芙莉莲', ['SHF'], ['ANIME_FREIREN']],
      ['SHF 黑崎一护 ICHIGO', ['SHF'], ['ANIME_ICHIGO_BLEACH']],
    ];
    for (const [title, expectedGrades, expectedAliases] of recognitionCases) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM', `expected GUNDAM for ${title}`);
      assert.deepEqual(sig.gundam.grades, expectedGrades, `grade mismatch for ${title}`);
      assert.deepEqual(sig.gundam.aliasKeys, expectedAliases, `alias mismatch for ${title}`);
      assert.deepEqual(sig.gundam.internalConflicts, [], `unexpected conflict for ${title}`);
    }

    // 2. 长词优先与兜底边界保护
    const longTermFirstCases = [
      ['超合金魂 真盖塔', ['SHIN_GETTER']],
      ['超合金魂 真盖塔机器人 1号', ['SHIN_GETTER']],
      ['BANDAI SOUL OF CHOGOKIN SHIN GETTER ROBO', ['SHIN_GETTER']],
      ['超合金魂 盖塔机器人', ['GETTER_ROBO']],
      ['超合金魂 大魔神', ['GREAT_MAZINGER']],
      ['超合金魂 魔神凯撒', ['MAZINKAISER']],
      ['超合金魂 魔神ZERO', ['MAZINGER_ZERO']],
      ['SHF 机械哥斯拉', ['MECHAGODZILLA']],
      ['SHF 哥斯拉', ['GODZILLA']],
      ['SHF 迪迦奥特曼', ['ULTRAMAN_TIGA']],
      ['SHF 真骨雕 迪迦 复合型 奥特曼', ['ULTRAMAN_TIGA']],
      ['SHF 初代奥特曼', ['ULTRAMAN_CLASSIC']],
      ['SHF 真奥特曼', ['ULTRAMAN_CLASSIC']],
      ['SHF 奥特曼', ['ULTRAMAN_CLASSIC']],
      ['超合金魂 超电磁侠 孔巴特拉V', ['COMBATTLER_V']],
      ['超合金魂 超电磁侠', ['VOLTES_V']],
      ['超合金魂 红莲螺岩 天元突破', ['GURREN_LAGANN']],
      ['ROBOT魂 红莲圣天八极式', ['CODE_GEASS_GUREN']],
    ];
    for (const [title, expectedAliases] of longTermFirstCases) {
      assert.deepEqual(
        extractAliasKeys(title),
        expectedAliases,
        `long-term-first alias mismatch for ${title}`,
      );
    }

    // 3. 防误伤回归：不得被短词、数字价格、英文子串或作品名误吞
    const mbSfSig = parseOfferSignals('万代 METAL BUILD 强袭自由高达');
    assert.equal(mbSfSig.category, 'GUNDAM');
    assert.deepEqual(mbSfSig.gundam.grades, ['METAL_BUILD']);
    assert.deepEqual(mbSfSig.gundam.aliasKeys, ['STRIKE_FREEDOM']);

    const mbDragoonSig = parseOfferSignals('万代 METAL BUILD 强袭自由 超级龙骑兵');
    assert.equal(mbDragoonSig.category, 'GUNDAM');
    assert.deepEqual(mbDragoonSig.gundam.aliasKeys, ['STRIKE_FREEDOM']);

    for (const zeroTitle of [
      '万代 MG 1/100 飞翼零式 EW',
      'BANDAI MG Wing Gundam Zero Custom',
      '超合金魂 魔神ZERO',
      'SHF 假面骑士零一 ZERO-ONE',
    ]) {
      const keys = extractAliasKeys(zeroTitle);
      assert.equal(
        keys.includes('ULTRAMAN_ZERO'),
        false,
        `should not mis-match ULTRAMAN_ZERO for ${zeroTitle}`,
      );
    }

    for (const price555Title of [
      '万代 MG 1/100 自由高达 ¥555',
      '万代 MG 1/100 自由高达 555元 现货',
      '万代 MG 1/100 RX-555 自由高达',
      'SHF 迪迦奥特曼 ¥555 现货',
    ]) {
      const keys = extractAliasKeys(price555Title);
      assert.equal(
        keys.includes('KR_FAIZ'),
        false,
        `should not mis-match KR_FAIZ for ${price555Title}`,
      );
    }

    assert.deepEqual(extractAliasKeys('万代 MG 1/100 沙扎比 Ver.Ka 逆袭的夏亚'), ['SAZABI']);
    const charZakuKeys = extractAliasKeys('万代 HG 1/144 夏亚专用扎古II');
    assert.equal(charZakuKeys.includes('CHAR_CHAR'), false);
    assert.deepEqual(charZakuKeys, ['CHAR_ZAKU_II']);
    assert.deepEqual(extractAliasKeys('万代 HG 1/144 盖亚高达'), []);
    const sevenSwordKeys = extractAliasKeys('万代 METAL BUILD 00 GUNDAM SEVEN SWORD');
    assert.equal(sevenSwordKeys.includes('ULTRAMAN_SEVEN'), false);
    assert.deepEqual(sevenSwordKeys, ['OO_SEVEN_SWORD']);
    assert.equal(
      extractAliasKeys('万代 MG 1/100 独角兽高达2号机 报丧女妖').includes('EVANGELION_02'),
      false,
    );
    assert.deepEqual(extractAliasKeys('万代 HG 1/144 高达试作2号机 GP02A'), []);
    // 170 (#8): 无 EVA 语境的裸「2号机」不得误触 EVANGELION_02；具备 EVA 语境时正常提取
    assert.deepEqual(extractAliasKeys('ROBOT魂 2号机'), []);
    assert.deepEqual(extractAliasKeys('ROBOT魂 EVA 2号机'), ['EVANGELION_02']);
    assert.deepEqual(extractAliasKeys('ZERO 2代空气净化器'), []);
    assert.deepEqual(extractAliasKeys('SHF 迪迦 初代奥特曼 套装'), [
      'ULTRAMAN_TIGA',
      'ULTRAMAN_CLASSIC',
    ]);

    const socEnSig = parseOfferSignals('BANDAI SOUL OF CHOGOKIN Mazinger Z');
    assert.equal(socEnSig.category, 'GUNDAM');
    assert.deepEqual(socEnSig.gundam.grades, ['SOUL_OF_CHOGOKIN']);
    const chogokinEnSig = parseOfferSignals('BANDAI CHOGOKIN RX-93ff');
    assert.equal(chogokinEnSig.category, 'GUNDAM');
    assert.deepEqual(chogokinEnSig.gundam.grades, ['CHOGOKIN']);
    assert.deepEqual(extractAliasKeys('万代 RG 能天使高达 GN Blade'), ['EXIA']);
    assert.deepEqual(extractAliasKeys('BANDAI MG 10th Decade Anniversary 独角兽'), ['UNICORN']);
    assert.deepEqual(extractAliasKeys('万代 SHF W 未知款'), []);

    // 4. 端到端成品归类验证：无 modelCode 且无 barcode 时，明确 grade + alias 满足 structuralObservedWeight >= 0.45 稳定 MATCHED
    const finishedPool = [
      extractProductSignals({
        id: 'prod-shf-suletta',
        name: 'SHF 斯莱塔·墨丘利',
        aliases: ['S.H.Figuarts 斯莱塔', 'SHF水星的魔女', 'S.H.Figuarts Suletta'],
        category: 'GUNDAM',
        series: 'SHF',
        modelCode: null,
        barcode: null,
        officialPriceCents: 38000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-soc-mazinger-z',
        name: '超合金魂 魔神Z',
        aliases: ['超合金魂GX-105', 'SOUL OF CHOGOKIN Mazinger Z'],
        category: 'GUNDAM',
        series: '超合金魂',
        modelCode: null,
        barcode: null,
        officialPriceCents: 58000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-robot-eva01',
        name: 'ROBOT魂 EVA初号机',
        aliases: ['R魂初号机', 'ROBOT SPIRITS EVA-01'],
        category: 'GUNDAM',
        series: 'ROBOT魂',
        modelCode: null,
        barcode: null,
        officialPriceCents: 36000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-shf-kuuga',
        name: 'SHF 假面骑士空我',
        aliases: ['S.H.Figuarts Kuuga'],
        category: 'GUNDAM',
        series: 'SHF',
        modelCode: null,
        barcode: null,
        officialPriceCents: 45000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-shf-tiga',
        name: 'SHF 迪迦奥特曼（复合型）',
        aliases: ['S.H.Figuarts Ultraman Tiga'],
        category: 'GUNDAM',
        series: 'SHF',
        modelCode: null,
        barcode: null,
        officialPriceCents: 42000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-shf-goku',
        name: 'SHF 孙悟空',
        aliases: ['S.H.Figuarts Son Goku'],
        category: 'GUNDAM',
        series: 'SHF',
        modelCode: null,
        barcode: null,
        officialPriceCents: 26000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];

    const finishedE2eCases = [
      ['万代 SHF 斯莱塔·墨丘利 正版现货', 'prod-shf-suletta'],
      ['万代 超合金魂 魔神Z 现货', 'prod-soc-mazinger-z'],
      ['BANDAI SOUL OF CHOGOKIN GX-105 Mazinger Z', 'prod-soc-mazinger-z'],
      ['万代 ROBOT魂 EVA初号机 成品模型', 'prod-robot-eva01'],
      ['万代 SHF 真骨雕 假面骑士空我 现货', 'prod-shf-kuuga'],
      ['万代 S.H.Figuarts 迪迦奥特曼 复合型', 'prod-shf-tiga'],
      ['万代 SHF 超级赛亚人 孙悟空 现货', 'prod-shf-goku'],
    ];
    for (const [title, expectedProductId] of finishedE2eCases) {
      const res = classifyOffer(makeOffer({ title }), finishedPool, 'ok', policy);
      assert.equal(res.confidence, 'MATCHED', `expected MATCHED for ${title}, got ${res.reason}`);
      assert.equal(res.productId, expectedProductId, `wrong productId for ${title}`);
    }

    // 170 (#1): grade 下调为 0.02 后，SHF 凭 grade(0.02) + alias(0.30) 精确达到 0.32 结构权重门槛
    const sulettaEval = evaluateCandidate(
      parseOfferSignals('万代 SHF 斯莱塔·墨丘利 正版现货'),
      finishedPool[0],
      policy,
    );
    assert.equal(sulettaEval.structuralObservedWeight, 0.32);
    assert.equal(sulettaEval.sufficientEvidence, true);

    // 缺少线别锚点由前置门禁直接拦为 UNMATCHED (missing_line_anchor)
    const noGradeSuletta = classifyOffer(
      makeOffer({ title: '万代 斯莱塔·墨丘利 现货' }),
      finishedPool,
      'ok',
      policy,
    );
    assert.equal(noGradeSuletta.confidence, 'UNMATCHED');
    assert.equal(noGradeSuletta.reason, 'missing_line_anchor');
  });

  it('demotes generic 铁甲万能侠 to MAZINGER_Z fallback and distinguishes GX-105 catalog code (036)', () => {
    // 1. 仅含「铁甲万能侠」时仍可兜底提取 MAZINGER_Z
    assert.deepEqual(extractAliasKeys('铁甲万能侠'), ['MAZINGER_Z']);
    const fallbackOnlySig = parseOfferSignals('万代 超合金魂 铁甲万能侠 现货');
    assert.equal(fallbackOnlySig.category, 'GUNDAM');
    assert.deepEqual(fallbackOnlySig.gundam.grades, ['SOUL_OF_CHOGOKIN']);
    assert.deepEqual(fallbackOnlySig.gundam.aliasKeys, ['MAZINGER_Z']);
    assert.deepEqual(fallbackOnlySig.gundam.internalConflicts, []);

    // 2. 同时含「魔神凯撒 / 大魔神 / 魔神ZERO」与「铁甲万能侠」时，不误抽出 MAZINGER_Z 且不触发 multi_model
    const excludeFallbackCases = [
      ['超合金魂 GX102 魔神凯撒 SKL 铁甲万能侠', ['MAZINKAISER']],
      ['超合金魂 魔神凯撒 铁甲万能侠', ['MAZINKAISER']],
      ['超合金魂 大魔神 铁甲万能侠', ['GREAT_MAZINGER']],
      ['超合金魂 魔神ZERO 铁甲万能侠', ['MAZINGER_ZERO']],
    ];
    for (const [title, expectedAliases] of excludeFallbackCases) {
      assert.deepEqual(extractAliasKeys(title), expectedAliases, `alias mismatch for ${title}`);
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM', `expected GUNDAM for ${title}`);
      assert.deepEqual(sig.gundam.aliasKeys, expectedAliases, `signal alias mismatch for ${title}`);
      assert.deepEqual(
        sig.gundam.internalConflicts,
        [],
        `should not trigger internal conflict for ${title}`,
      );
    }

    // 3. 明确 GX-105 目录编号后，可匹配 GX-105 革进并拦截 GX-110 与魔神凯撒 SKL 标题
    const gx105Pool = [
      extractProductSignals({
        id: 'prod-soc-gx105',
        name: '超合金魂 GX-105 魔神Z（革进）',
        aliases: ['超合金魂GX-105', 'SOUL OF CHOGOKIN Mazinger Z'],
        category: 'GUNDAM',
        series: '超合金魂',
        modelCode: 'GX-105',
        barcode: null,
        officialPriceCents: 58000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];

    const gx105Match = classifyOffer(
      makeOffer({ title: '万代 超合金魂 GX-105 魔神Z 革进 现货' }),
      gx105Pool,
      'ok',
      policy,
    );
    assert.equal(gx105Match.confidence, 'MATCHED');
    assert.equal(gx105Match.productId, 'prod-soc-gx105');

    const gx110Veto = classifyOffer(
      makeOffer({ title: '万代 超合金魂 GX-110 真魔神Z 暗黑大将军' }),
      gx105Pool,
      'ok',
      policy,
    );
    assert.equal(gx110Veto.confidence, 'UNMATCHED');
    assert.equal(gx110Veto.reason, 'all_vetoed');

    const sklVeto = classifyOffer(
      makeOffer({ title: '超合金魂 GX102 魔神凯撒 SKL 铁甲万能侠' }),
      gx105Pool,
      'ok',
      policy,
    );
    assert.equal(sklVeto.confidence, 'UNMATCHED');
    assert.equal(sklVeto.reason, 'all_vetoed');
  });

  it('enforces symmetric variantKey and collabKey Hard Veto rules with boundary guards (056)', () => {
    const mbExiaBase = extractProductSignals({
      id: 'prod-mb-exia-base',
      name: 'METAL BUILD 能天使高达',
      aliases: ['MB能天使', 'METAL BUILD Exia'],
      category: 'GUNDAM',
      series: 'METAL BUILD',
      modelCode: 'GN-001',
      barcode: null,
      officialPriceCents: 110000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    assert.equal(mbExiaBase.gundam.variantKey, null);
    assert.equal(mbExiaBase.gundam.collabKey, null);

    // 1. METAL BUILD 能天使高达（基础版 GN-001）拒绝 R1/R2/R3/R4/Repair IV/修复型/战损型/概念型/Devise/雪崩等变体报价
    const exiaVariantRejectCases = [
      ['万代 METAL BUILD 能天使高达 GN-001 R1 现货', 'REPAIR_1'],
      ['万代 METAL BUILD 能天使高达 GN-001 R2 现货', 'REPAIR_2'],
      ['万代 METAL BUILD 能天使高达 GN-001 R3 现货', 'REPAIR_3'],
      ['万代 METAL BUILD 能天使高达 GN-001 R4 现货', 'REPAIR_4'],
      ['BANDAI METAL BUILD Gundam Exia Repair IV GN-001', 'REPAIR_4'],
      ['万代 METAL BUILD 能天使高达 修复型 现货', 'REPAIR'],
      ['万代 METAL BUILD 能天使高达 战损型 现货', 'REPAIR'],
      ['万代 METAL BUILD 概念型能天使高达 GN-001 现货', 'DEVISE'],
      ['BANDAI METAL BUILD Gundam Devise Exia GN-001', 'DEVISE'],
      ['万代 METAL BUILD 能天使高达 概念设计 现货', 'DEVISE'],
      ['万代 METAL BUILD 雪崩能天使高达 GN-001 现货', 'AVALANCHE'],
      ['BANDAI METAL BUILD Avalanche Exia GN-001', 'AVALANCHE'],
      ['万代 METAL BUILD 暗物质能天使高达 GN-001', 'DARK_MATTER'],
      ['万代 METAL BUILD 惊异能天使高达 GN-001', 'AMAZING'],
    ];
    for (const [title, expectedVariantKey] of exiaVariantRejectCases) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM', `expected GUNDAM for ${title}`);
      assert.equal(sig.gundam.variantKey, expectedVariantKey, `variantKey mismatch for ${title}`);

      const evalRes = evaluateCandidate(sig, mbExiaBase, policy);
      assert.ok(
        evalRes.hardVetoes.includes('variant_mismatch'),
        `expected variant_mismatch for ${title}, got ${JSON.stringify(evalRes.hardVetoes)}`,
      );

      const classifyRes = classifyOffer(makeOffer({ title }), [mbExiaBase], 'ok', policy);
      assert.equal(classifyRes.confidence, 'UNMATCHED', `expected UNMATCHED for ${title}`);
      assert.equal(classifyRes.reason, 'all_vetoed', `expected all_vetoed for ${title}`);
    }

    // 2. 基础版 METAL BUILD 能天使高达接收干净的基础版报价
    const cleanBaseExia = classifyOffer(
      makeOffer({ title: '万代 METAL BUILD 能天使高达 GN-001 现货' }),
      [mbExiaBase],
      'ok',
      policy,
    );
    assert.equal(cleanBaseExia.confidence, 'MATCHED');
    assert.equal(cleanBaseExia.productId, 'prod-mb-exia-base');

    // 3. 对称隔离：R3 目标商品接受 R3 / Repair III，拒绝基础版和 R4 / Repair IV
    const mbExiaR3 = extractProductSignals({
      id: 'prod-mb-exia-r3',
      name: 'METAL BUILD 能天使高达 R3',
      aliases: ['MB能天使R3', 'METAL BUILD Exia Repair III'],
      category: 'GUNDAM',
      series: 'METAL BUILD',
      modelCode: 'GN-001',
      barcode: null,
      officialPriceCents: 130000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    assert.equal(mbExiaR3.gundam.variantKey, 'REPAIR_3');

    const r3Match = classifyOffer(
      makeOffer({ title: '万代 METAL BUILD 能天使高达 GN-001 R3 现货' }),
      [mbExiaR3],
      'ok',
      policy,
    );
    assert.equal(r3Match.confidence, 'MATCHED');
    assert.equal(r3Match.productId, 'prod-mb-exia-r3');

    const r3RepairMatch = classifyOffer(
      makeOffer({ title: 'BANDAI METAL BUILD Exia Repair III GN-001' }),
      [mbExiaR3],
      'ok',
      policy,
    );
    assert.equal(r3RepairMatch.confidence, 'MATCHED');
    assert.equal(r3RepairMatch.productId, 'prod-mb-exia-r3');

    for (const badForR3 of [
      '万代 METAL BUILD 能天使高达 GN-001 现货',
      '万代 METAL BUILD 能天使高达 GN-001 R4 现货',
      'BANDAI METAL BUILD Gundam Exia Repair IV GN-001',
    ]) {
      const evalRes = evaluateCandidate(parseOfferSignals(badForR3), mbExiaR3, policy);
      assert.ok(
        evalRes.hardVetoes.includes('variant_mismatch'),
        `expected variant_mismatch against R3 for ${badForR3}`,
      );
      const clsRes = classifyOffer(makeOffer({ title: badForR3 }), [mbExiaR3], 'ok', policy);
      assert.equal(clsRes.confidence, 'UNMATCHED');
      assert.equal(clsRes.reason, 'all_vetoed');
    }

    // 4. RG 1/144 ν高达 拒绝双浮游炮扩展包 / 膨胀单元 / 扩展包报价，同时保留本体报价
    const rgNuBase = extractProductSignals({
      id: 'prod-rg-nu',
      name: 'RG 1/144 ν高达（牛高达）',
      aliases: ['RG牛', '牛高达', 'Nu Gundam', 'RX-93'],
      category: 'GUNDAM',
      series: 'RG 1/144',
      modelCode: 'RX-93',
      barcode: '4573102578426',
      officialPriceCents: 21000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });

    const nuExpansionTitles = [
      '万代 RG 1/144 ν高达 双浮游炮扩展包 现货',
      '万代 RG 1/144 ν高达 浮游炮扩展套装',
      '万代 RG 1/144 牛高达 扩展包',
      '日本直邮RG 1/144 ν高达 双翅片漏斗膨胀单元塑料模型万代',
      'BANDAI RG 1/144 Nu Gundam Double Fin Funnel Expansion Set',
    ];
    for (const title of nuExpansionTitles) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM', `expected GUNDAM for ${title}`);
      assert.ok(sig.gundam.variantKey !== null, `expected non-null variantKey for ${title}`);

      const evalRes = evaluateCandidate(sig, rgNuBase, policy);
      assert.ok(
        evalRes.hardVetoes.includes('variant_mismatch'),
        `expected variant_mismatch for ${title}`,
      );

      const clsRes = classifyOffer(makeOffer({ title }), [rgNuBase], 'ok', policy);
      assert.equal(clsRes.confidence, 'UNMATCHED');
      assert.equal(clsRes.reason, 'all_vetoed');
    }

    const cleanRgNu = classifyOffer(
      makeOffer({ title: '包邮现货 万代模型 RG 32 1/144 RX-93 Nu GUNDAM 牛高达 ν敢达' }),
      [rgNuBase],
      'ok',
      policy,
    );
    assert.equal(cleanRgNu.confidence, 'MATCHED');
    assert.equal(cleanRgNu.productId, 'prod-rg-nu');

    // 其他常见形态变体覆盖（全装甲 / 高机动 / 重装 / 光翼）
    assert.equal(extractVariantKey('万代 MG 1/100 全装甲独角兽高达'), 'FULL_ARMOR');
    assert.equal(extractVariantKey('BANDAI MG Full Armor Unicorn'), 'FULL_ARMOR');
    assert.equal(extractVariantKey('万代 MG 1/100 高机动型扎古'), 'HIGH_MOBILITY');
    assert.equal(extractVariantKey('万代 MG 1/100 重装高达'), 'HEAVY_ARMOR');
    assert.equal(extractVariantKey('万代 METAL BUILD 命运高达 光之翼'), 'WINGS_OF_LIGHT');
    assert.equal(extractVariantKey('万代 METAL BUILD 强袭自由 光翼套装'), 'WINGS_OF_LIGHT');

    // 5. collabKey 对称 Hard Veto：基础商品拒绝联名 / 电镀 / 彩透 / 透明版 / 钛合金 / 原色 / 纪念版 / 展限 / 周年限定
    const collabRejectCases = [
      ['万代 METAL BUILD 能天使高达 GN-001 联名款', 'COLLAB'],
      ['万代 METAL BUILD 能天使高达 GN-001 合作款', 'COLLAB'],
      ['BANDAI METAL BUILD Exia GN-001 Crossover', 'COLLAB'],
      ['万代 METAL BUILD 能天使高达 GN-001 电镀版', 'PLATED'],
      ['万代 METAL BUILD 能天使高达 GN-001 彩透版', 'CLEAR_COLOR'],
      ['万代 METAL BUILD 能天使高达 GN-001 透明版', 'CLEAR_COLOR'],
      ['万代 METAL BUILD 能天使高达 GN-001 钛合金版', 'TITANIUM'],
      ['万代 METAL BUILD 能天使高达 GN-001 原色版', 'ORIGINAL_COLOR'],
      ['万代 METAL BUILD 能天使高达 GN-001 10周年纪念版', 'ANNIVERSARY'],
      ['万代 METAL BUILD 能天使高达 GN-001 周年限定', 'ANNIVERSARY'],
      ['万代 METAL BUILD 能天使高达 GN-001 展限', 'EVENT_EXCLUSIVE'],
    ];
    for (const [title, expectedCollabKey] of collabRejectCases) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM', `expected GUNDAM for ${title}`);
      assert.equal(sig.gundam.collabKey, expectedCollabKey, `collabKey mismatch for ${title}`);

      const evalRes = evaluateCandidate(sig, mbExiaBase, policy);
      assert.ok(
        evalRes.hardVetoes.includes('collab_mismatch'),
        `expected collab_mismatch for ${title}, got ${JSON.stringify(evalRes.hardVetoes)}`,
      );

      const clsRes = classifyOffer(makeOffer({ title }), [mbExiaBase], 'ok', policy);
      assert.equal(clsRes.confidence, 'UNMATCHED');
      assert.equal(clsRes.reason, 'all_vetoed');
    }

    // 同款特殊涂装 / 联名目标商品接受匹配报价，并拒绝基础版或不同特殊涂装报价
    const platedTarget = extractProductSignals({
      id: 'prod-mb-exia-plated',
      name: 'METAL BUILD 能天使高达 电镀版',
      aliases: ['MB能天使电镀'],
      category: 'GUNDAM',
      series: 'METAL BUILD',
      modelCode: 'GN-001',
      barcode: null,
      officialPriceCents: 180000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    assert.equal(platedTarget.gundam.collabKey, 'PLATED');

    const platedMatch = classifyOffer(
      makeOffer({ title: '万代 METAL BUILD 能天使高达 GN-001 电镀版 现货' }),
      [platedTarget],
      'ok',
      policy,
    );
    assert.equal(platedMatch.confidence, 'MATCHED');
    assert.equal(platedMatch.productId, 'prod-mb-exia-plated');

    for (const badForPlated of [
      '万代 METAL BUILD 能天使高达 GN-001 现货',
      '万代 METAL BUILD 能天使高达 GN-001 彩透版 现货',
      '万代 METAL BUILD 能天使高达 GN-001 联名款 现货',
    ]) {
      const evalRes = evaluateCandidate(parseOfferSignals(badForPlated), platedTarget, policy);
      assert.ok(
        evalRes.hardVetoes.includes('collab_mismatch'),
        `expected collab_mismatch against plated target for ${badForPlated}`,
      );
      const clsRes = classifyOffer(
        makeOffer({ title: badForPlated }),
        [platedTarget],
        'ok',
        policy,
      );
      assert.equal(clsRes.confidence, 'UNMATCHED');
      assert.equal(clsRes.reason, 'all_vetoed');
    }

    const collabTarget = extractProductSignals({
      id: 'prod-mb-exia-collab',
      name: 'METAL BUILD 能天使高达 联名款',
      aliases: ['MB能天使联名'],
      category: 'GUNDAM',
      series: 'METAL BUILD',
      modelCode: 'GN-001',
      barcode: null,
      officialPriceCents: 160000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    assert.equal(collabTarget.gundam.collabKey, 'COLLAB');

    const collabMatch = classifyOffer(
      makeOffer({ title: '万代 METAL BUILD 能天使高达 GN-001 联名款 现货' }),
      [collabTarget],
      'ok',
      policy,
    );
    assert.equal(collabMatch.confidence, 'MATCHED');
    assert.equal(collabMatch.productId, 'prod-mb-exia-collab');

    // 6. 边界防误伤检查：无关数字、字母、英文近形词及常见描述不得误触发 variantKey / collabKey
    const cleanBoundaryTitles = [
      '万代 METAL BUILD 能天使高达 GN-001 现货',
      '万代 MG 1/100 RX-78-2 元祖高达 Ver.3.0',
      '万代 RG 1/144 Hi-Nu 海牛高达 RX-93-v2',
      '万代 HG 1/144 夏亚专用扎古II',
      '万代 METAL ROBOT魂 强袭自由高达',
      '万代 ROBOT魂 R魂 沙扎比',
      '万代 MG 1/100 独角兽 R200 R144 R18 MR4 DDR4 R2-D2',
      '万代 MG 1/100 独角兽 R2mm R3.5 R4 cm',
      'BANDAI TAMASHII NATIONS METAL BUILD Exia Device',
      '万代 MG 1/100 自由高达 高还原色彩 店铺10周年庆 现货',
      '万代 METAL BUILD 能天使高达 非电镀 非彩透 非联名 非展限 现货',
    ];
    for (const title of cleanBoundaryTitles) {
      assert.equal(
        extractVariantKey(title),
        null,
        `unexpected variantKey for clean title: ${title}`,
      );
      assert.equal(extractCollabKey(title), null, `unexpected collabKey for clean title: ${title}`);
    }

    // 比例 "1/100" 不被误吞为 "战损型 1" -> 保持泛化 REPAIR 而非 REPAIR_1
    assert.equal(extractVariantKey('万代 MG 战损型 1/100 能天使高达'), 'REPAIR');
    // 同义组合不产生重复键
    assert.equal(extractVariantKey('万代 METAL BUILD 能天使高达 R4 Repair IV 修复型'), 'REPAIR_4');
    assert.equal(extractVariantKey('万代 METAL BUILD 概念型能天使 Devise'), 'DEVISE');
    // Spec II / 二式 在 058 升级为独立 variantKey
    assert.equal(extractVariantKey('万代 RG 1/144 脉冲高达 Spec II'), 'SPEC_II');
  });

  it('enforces tokusatsu/edition/bundle/weapon isolation, pure reissue exemption, pilot co-occurrence fix, and full catalog SKU split (058)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const { ImportProductsDto } = await import('../dist/products/dto/import-products.dto.js');

    // 1. SHF 迪迦奥特曼（复合型）严格隔离 30周年纪念版 / 30周年豪华版 / 形态变体 / 怪兽 / 合拍链接
    const shfTigaBase = extractProductSignals({
      id: 'prod-shf-tiga-multi',
      name: 'SHF 迪迦奥特曼（复合型）',
      aliases: ['S.H.Figuarts 迪迦奥特曼', 'SHF真骨雕迪迦', 'S.H.Figuarts Ultraman Tiga'],
      category: 'GUNDAM',
      series: 'SHF',
      modelCode: null,
      barcode: null,
      officialPriceCents: 39600,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    assert.equal(shfTigaBase.gundam.variantKey, 'MULTI_TYPE');
    assert.equal(shfTigaBase.gundam.collabKey, null);

    const tigaRejectTitles = [
      '现货万代 SHF真骨雕 迪迦奥特曼复合型30周年纪念版 可动模型玩具',
      '全新 万代 真骨雕 SHF 迪迦奥特曼 TIGA 复合型 30周年豪华版',
      '万代 SHF 真骨雕 迪迦奥特曼 复合型 30周年 现货',
      '万代 SHF 真骨雕 迪迦奥特曼 复合型 豪华版',
      '万代 SHF 真骨雕 迪迦奥特曼 复合型 纪念版',
      '万代 SHF 真骨雕 迪迦奥特曼 复合型 周年限定',
      '现货 万代 SHF 真骨雕 迪迦奥特曼 强力型 力量形态 手办',
      '万代 SHF 真骨雕 迪迦奥特曼 Power Type 力量形态',
      'Shf迪迦真骨雕 空中型态奥特曼 特摄可动手办',
      'BANDAI S.H.Figuarts Ultraman Tiga Sky Type',
      '万代 SHF 真骨雕 闪耀迪迦奥特曼 Glitter',
      '万代 SHF 真骨雕 黑暗迪迦奥特曼 Dark',
      '万代 SHF 真骨雕 真理迪迦奥特曼 Truth',
      '万代 SHF 真骨雕 邪恶迪迦奥特曼 Evil',
      '月枭 万代 SHF 迪迦奥特曼 哥尔赞 怪兽 30周年版 可动手办',
      '万代 SHF 迪迦奥特曼 超古代龙 美尔巴 MELBA 先行',
      '万代 SHF 迪迦奥特曼 加坦杰厄 怪兽',
      '万代 SHF 迪迦奥特曼 基里艾洛德 怪兽套装',
      '万代 SHF 迪迦奥特曼 巴尔坦星人 哥莫拉 杰顿',
      '万代 SHF 迪迦奥特曼 贝利亚 卡蜜拉 达拉姆 希特拉',
      '现货 万代 shf SHF 真骨雕 迪迦奥特曼 复合强力型双形态合拍 任选多款',
      '万代 SHF 迪迦奥特曼 复合型 合集 拍前联系',
    ];
    for (const title of tigaRejectTitles) {
      const sig = parseOfferSignals(title);
      const evalRes = evaluateCandidate(sig, shfTigaBase, policy);
      assert.ok(
        evalRes.hardVetoes.length > 0,
        `expected hard veto against SHF Tiga base for: ${title}`,
      );
      const cls = classifyOffer(makeOffer({ title }), [shfTigaBase], 'ok', policy);
      assert.notEqual(cls.confidence, 'MATCHED', `SHF Tiga base must reject: ${title}`);
    }

    // 2. 纯粹再版豁免：再版 / 再贩 / 再发 / 初版 / 再版现货 不产生 variantKey / collabKey，匹配同款基础或拆分 SKU
    for (const reissueWord of ['再版', '再贩', '再发', '初版', '再版现货']) {
      const exiaTitle = `万代 METAL BUILD 能天使高达 GN-001 ${reissueWord}`;
      assert.equal(extractVariantKey(exiaTitle), null);
      assert.equal(extractCollabKey(exiaTitle), null);

      const tigaTitle = `万代 SHF 真骨雕 迪迦奥特曼 复合型 ${reissueWord}`;
      assert.equal(extractVariantKey(tigaTitle), 'MULTI_TYPE');
      assert.equal(extractCollabKey(tigaTitle), null);
      const tigaRes = classifyOffer(makeOffer({ title: tigaTitle }), [shfTigaBase], 'ok', policy);
      assert.equal(tigaRes.confidence, 'MATCHED', `pure reissue should match for ${tigaTitle}`);
      assert.equal(tigaRes.productId, 'prod-shf-tiga-multi');
    }

    // 3. 驾驶员 + 机体合法共现不再误报 title_internal_conflict；跨 IP 冲突与错误驾驶员严格拦截
    const pilotPool = [
      extractProductSignals({
        id: 'prod-mg-sazabi-ka',
        name: 'MG 1/100 沙扎比 Ver.Ka（卡沙）',
        aliases: ['MG卡沙', '卡版沙扎比', 'Sazabi Ver.Ka', 'MSN-04'],
        category: 'GUNDAM',
        series: 'MG Ver.Ka',
        modelCode: 'MSN-04',
        barcode: null,
        officialPriceCents: 45000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-rg-sazabi',
        name: 'RG 1/144 沙扎比',
        aliases: ['RG沙扎比', 'RG Sazabi', 'MSN-04'],
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'MSN-04',
        barcode: null,
        officialPriceCents: 22500,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-rg-nu',
        name: 'RG 1/144 ν高达（牛高达）',
        aliases: ['RG牛', '牛高达', 'Nu Gundam', 'RX-93'],
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'RX-93',
        barcode: null,
        officialPriceCents: 21000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-rg-hinu',
        name: 'RG 1/144 Hi-ν高达（海牛高达）',
        aliases: ['RG海牛', '海牛高达', 'Hi-Nu Gundam', 'RX-93-v2'],
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'RX-93-ν2',
        barcode: null,
        officialPriceCents: 22500,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'prod-mr-sf-base',
        name: 'METAL ROBOT魂 强袭自由高达',
        aliases: ['MR魂强袭自由', 'MR魂强自'],
        category: 'GUNDAM',
        series: 'METAL ROBOT魂',
        modelCode: 'ZGMF-X20A',
        barcode: null,
        officialPriceCents: 99000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];

    const pilotValidCases = [
      ['【万代】MG 1/100 沙扎比高达 SAZABI 夏亚Ver.KA卡版 拼装模型 卡沙', 'prod-mg-sazabi-ka'],
      ['现货 万代 RG 29 1/144 沙扎比 SAZABI 夏亚 沙煞比 高达 拼装', 'prod-rg-sazabi'],
      ['万代 RG 32 1/144 逆袭的夏亚 RX-93 ν 牛高达 阿姆罗 拼装模型', 'prod-rg-nu'],
      ['万代 RG 1/144 Hi-ν 海牛高达 阿姆罗 拼装模型 现货', 'prod-rg-hinu'],
    ];
    for (const [title, expectedId] of pilotValidCases) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'GUNDAM');
      assert.deepEqual(
        sig.gundam.internalConflicts,
        [],
        `pilot+MS should not trigger internal conflict for: ${title}`,
      );
      const res = classifyOffer(makeOffer({ title }), pilotPool, 'ok', policy);
      assert.equal(res.confidence, 'MATCHED', `expected MATCHED for ${title}, got ${res.reason}`);
      assert.equal(res.productId, expectedId);
    }

    // 强袭自由二式 + 初音未来 必须严格拦截（不匹配基础版 MR魂 强袭自由）
    for (const mikuTitle of [
      '万代 METAL ROBOT魂 强袭自由二式 初音未来',
      '【万代】 MR魂 强袭自由 二式 初音未来联动 METAL ROBOT魂 高达模型',
    ]) {
      const sig = parseOfferSignals(mikuTitle);
      const mrBase = pilotPool.find((p) => p.productId === 'prod-mr-sf-base');
      const evalRes = evaluateCandidate(sig, mrBase, policy);
      assert.ok(evalRes.hardVetoes.includes('collab_mismatch'));
      assert.ok(evalRes.hardVetoes.includes('variant_mismatch'));
      const clsRes = classifyOffer(makeOffer({ title: mikuTitle }), pilotPool, 'ok', policy);
      assert.notEqual(clsRes.confidence, 'MATCHED');
    }

    // 4. 武器/扩展包拦截（RG Hi-ν 拒绝巴祖卡；HG 风灵拒绝机动飞行背包；MG 自由 2.0 带支架不误伤）
    const rgHiNuBase = pilotPool.find((p) => p.productId === 'prod-rg-hinu');
    for (const bazookaTitle of [
      '日本直邮Bandai RG 1/144 Hi-ν高达专用级巨型巴祖卡发射器 模',
      '万代 RG 1/144 Hi-ν高达 巨型巴祖卡 武器包',
      '万代 RG 1/144 Hi-ν高达 巴祖卡发射器 扩展包',
      '万代 RG 1/144 Hi-ν高达 配件包 特效件',
      '万代 RG 1/144 Hi-ν高达 膨胀单元',
    ]) {
      const evalRes = evaluateCandidate(parseOfferSignals(bazookaTitle), rgHiNuBase, policy);
      assert.ok(
        evalRes.hardVetoes.includes('variant_mismatch'),
        `RG Hi-Nu should veto: ${bazookaTitle}`,
      );
      const clsRes = classifyOffer(makeOffer({ title: bazookaTitle }), [rgHiNuBase], 'ok', policy);
      assert.equal(clsRes.confidence, 'UNMATCHED');
      assert.equal(clsRes.reason, 'all_vetoed');
    }

    const hgAerialBase = extractProductSignals({
      id: 'prod-hg-aerial',
      name: 'HG 1/144 风灵高达',
      aliases: ['HG风灵', '风灵高达', 'Gundam Aerial', 'XVX-016'],
      category: 'GUNDAM',
      series: 'HG 水星的魔女',
      modelCode: 'XVX-016',
      barcode: '4573102630308',
      officialPriceCents: 6500,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    for (const backpackTitle of [
      '万代高达拼装模型 HG 1/144 水星的魔女 风灵机动背包 飞行背包',
      '万代 HG 1/144 风灵高达 机动飞行背包 现货',
    ]) {
      const evalRes = evaluateCandidate(parseOfferSignals(backpackTitle), hgAerialBase, policy);
      assert.ok(evalRes.hardVetoes.includes('variant_mismatch'));
      const clsRes = classifyOffer(
        makeOffer({ title: backpackTitle }),
        [hgAerialBase],
        'ok',
        policy,
      );
      assert.equal(clsRes.confidence, 'UNMATCHED');
    }

    // MG 自由 2.0 带支架：L0 与 Matcher 均不得误拦
    const freedomStandOffer = makeOffer({
      externalItemId: 'mg-freedom-stand',
      title: '万代 MG 1/100 自由高达 Ver.2.0 带支架 拼装模型 现货',
      originalPriceAmount: 22900,
    });
    const freedomL0 = filterAndDedupeOffers([freedomStandOffer]);
    assert.equal(freedomL0.kept.length, 1);
    const freedomMatch = classifyOffer(freedomStandOffer, products, 'ok', policy);
    assert.equal(freedomMatch.confidence, 'MATCHED');
    assert.equal(freedomMatch.productId, 'prod-mg-freedom-2');

    // 5. 非ROBOT魂 / 一番赏 / 眼镜厂 / 景品 / 涂装 / 魂会场 / NBA湖人 / 代拼装 / 议价 拦截
    const robotRx78Base = extractProductSignals({
      id: 'prod-robot-rx78',
      name: 'ROBOT魂 RX-78-2 元祖高达',
      aliases: ['R魂元祖', 'ROBOT魂元祖'],
      category: 'GUNDAM',
      series: 'ROBOT魂',
      modelCode: 'RX-78-2',
      barcode: null,
      officialPriceCents: 39600,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    const shfLuffyBase = extractProductSignals({
      id: 'prod-shf-luffy',
      name: 'SHF 蒙奇·D·路飞',
      aliases: ['SHF路飞'],
      category: 'GUNDAM',
      series: 'SHF',
      modelCode: null,
      barcode: null,
      officialPriceCents: 22000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    const rgGodBase = extractProductSignals({
      id: 'prod-rg-god',
      name: 'RG 1/144 神高达',
      aliases: ['RG神高达'],
      category: 'GUNDAM',
      series: 'RG 1/144',
      modelCode: 'GF13-017NJII',
      barcode: null,
      officialPriceCents: 17500,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    const mbSfBase = extractProductSignals({
      id: 'prod-mb-sf',
      name: 'METAL BUILD 强袭自由高达',
      aliases: ['MB强袭自由'],
      category: 'GUNDAM',
      series: 'METAL BUILD',
      modelCode: 'ZGMF-X20A',
      barcode: null,
      officialPriceCents: 185000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    const gffmcRx78Base = extractProductSignals({
      id: 'prod-gffmc-rx78',
      name: 'GFFMC RX-78-2 元祖高达',
      aliases: ['FIX金属元祖'],
      category: 'GUNDAM',
      series: 'GFFMC',
      modelCode: 'RX-78-2',
      barcode: null,
      officialPriceCents: 132000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });

    const matcherRejectionMatrix = [
      [
        '万代 RX-78-2 元祖高达 爱美号 艾尔美斯 场景 非 ROBOT魂 一番赏',
        robotRx78Base,
        'missing_line_anchor',
      ],
      ['SCM EX RX-78-2 元祖高达 眼镜厂 非 万代 ROBOT魂', robotRx78Base, 'missing_line_anchor'],
      ['眼镜厂 RX-78-2 元祖高达 景品 非 RO魂', robotRx78Base, 'missing_line_anchor'],
      ['万代 ROBOT魂 RX-78-2 元祖高达 TNT 彩色透明', robotRx78Base, 'all_vetoed'],
      ['万代 RG 1/144 沙扎比 电镜红沙煞比', pilotPool[1], 'all_vetoed'],
      ['万代 RG 1/144 神高达 金属着色RG神高达明镜止水', rgGodBase, 'all_vetoed'],
      ['万代 METAL BUILD 强袭自由 魂会场 重生版', mbSfBase, 'all_vetoed'],
      ['SHF 海贼王 蒙奇D路飞 洛杉矶湖人 NBA队服 紫金', shfLuffyBase, 'all_vetoed'],
      ['万代官方正版 全新 GFFMC FIX周杰伦联名元祖高达Rx78-2', gffmcRx78Base, 'all_vetoed'],
      ['现货 日本万代 GFFMC FIX CLOT 冠希联名 元祖高达 RX-78-2', gffmcRx78Base, 'all_vetoed'],
    ];
    for (const [title, target, expectedReason] of matcherRejectionMatrix) {
      const cls = classifyOffer(makeOffer({ title }), [target], 'ok', policy);
      assert.equal(cls.confidence, 'UNMATCHED', `expected UNMATCHED for: ${title}`);
      assert.equal(cls.reason, expectedReason, `expected ${expectedReason} for: ${title}`);
    }

    // L0 过滤：代拼装 / 议价 拦截，同时万代拼装模型不被误伤
    const l0CommissionCheck = filterAndDedupeOffers([
      makeOffer({
        externalItemId: 'comm-1',
        title: '【万代】RG牛高达 ν高达RG高达拼装模型 店铺定制代拼装成品模型直发',
        originalPriceAmount: 45500,
      }),
      makeOffer({
        externalItemId: 'neg-1',
        title: '议价万代 HG 异灵高达 卡利班 拼装模型 议价',
        originalPriceAmount: 24000,
      }),
      makeOffer({
        externalItemId: 'kit-ok',
        title: '万代拼装模型 RG 1/144 RX-93 牛高达 全新现货',
        originalPriceAmount: 22900,
      }),
    ]);
    assert.equal(l0CommissionCheck.kept.length, 1);
    assert.equal(l0CommissionCheck.kept[0].externalItemId, 'kit-ok');
    assert.deepEqual(
      l0CommissionCheck.rejected.map((r) => r.reason),
      ['custom:commission', 'service_link:negotiable'],
    );

    // 6. 全量目录 JSON（含新建独立变体/联名/扩展包 SKU）干跑验证：DTO 合法、自匹配通过、兄弟/基础交叉硬否决、纯再版匹配
    const repoRoot = resolve(process.cwd(), '..', '..');
    const initialCatalog = JSON.parse(
      readFileSync(resolve(repoRoot, 'database/catalog/initial-catalog.json'), 'utf8'),
    );
    const finishedCatalog = JSON.parse(
      readFileSync(resolve(repoRoot, 'database/catalog/finished-figures-catalog.json'), 'utf8'),
    );
    const allCatalogRaw = [...initialCatalog, ...finishedCatalog];
    assert.equal(allCatalogRaw.length, 59);

    // 校验所有目录项通过 ImportProductsDto 校验（无非法字段/枚举）
    const importDto = plainToInstance(ImportProductsDto, { items: allCatalogRaw, dryRun: true });
    const dtoErrors = await validate(importDto, { whitelist: true, forbidNonWhitelisted: true });
    assert.equal(
      dtoErrors.length,
      0,
      `catalog DTO validation errors: ${JSON.stringify(dtoErrors)}`,
    );

    const fullCatalogPool = allCatalogRaw.map((item, idx) =>
      extractProductSignals({
        id: `catalog-${idx + 1}:${item.name}`,
        name: item.name,
        aliases: item.aliases ?? [],
        category: item.category,
        series: item.series ?? null,
        modelCode: item.modelCode ?? null,
        barcode: item.barcode ?? null,
        officialPriceCents: item.officialPriceCents ?? null,
        brand: { name: item.brandName, nameZh: item.brandNameZh },
      }),
    );

    const byName = (name) => {
      const found = fullCatalogPool.find((p) => p.productId.endsWith(`:${name}`));
      assert.ok(found, `missing catalog SKU: ${name}`);
      return found;
    };

    // 校验所有 GUNDAM 目录 SKU 自匹配与纯粹再版匹配全部通过
    for (const raw of allCatalogRaw) {
      if (raw.category !== 'GUNDAM') continue;
      const target = byName(raw.name);
      const selfTitle = `${raw.brandNameZh} ${raw.name} 现货`;
      const selfRes = classifyOffer(makeOffer({ title: selfTitle }), fullCatalogPool, 'ok', policy);
      assert.equal(
        selfRes.confidence,
        'MATCHED',
        `self-match failed for ${raw.name}: ${selfRes.reason}`,
      );
      assert.equal(selfRes.productId, target.productId);

      const reissueTitle = `${raw.brandNameZh} ${raw.name} 再版现货`;
      const reissueRes = classifyOffer(
        makeOffer({ title: reissueTitle }),
        fullCatalogPool,
        'ok',
        policy,
      );
      assert.equal(
        reissueRes.confidence,
        'MATCHED',
        `reissue self-match failed for ${raw.name}: ${reissueRes.reason}`,
      );
      assert.equal(reissueRes.productId, target.productId);
    }

    // 校验单盒官方 SKU 归并路由：单变体 R2 -> MB 能天使 R1；30周年豪华版 -> SHF 迪迦 30周年纪念版
    // （任务 172 起，R1 R2 多变体堆词拦截为 title_internal_conflict；L2746 官盒含 Exia & Repair III 承接 EIXA R3）
    const alignedRouteCases = [
      ['万代 METAL BUILD 能天使高达 GN-001 R2 现货', 'METAL BUILD 能天使高达 R1'],
      ['万代 METAL BUILD MB 高达OO EIXA R3 能天使 初版 再版 全新现货', 'METAL BUILD 能天使高达'],
      [
        '全新 万代 真骨雕 SHF 迪迦奥特曼 TIGA 复合型 30周年豪华版',
        'SHF 迪迦奥特曼（复合型）30周年纪念版',
      ],
    ];
    for (const [title, expectedName] of alignedRouteCases) {
      const cls = classifyOffer(makeOffer({ title }), fullCatalogPool, 'ok', policy);
      assert.equal(
        cls.confidence,
        'MATCHED',
        `expected aligned MATCHED for ${title}: ${cls.reason}`,
      );
      assert.equal(cls.productId, byName(expectedName).productId);
    }
    const r1r2Blocked = classifyOffer(
      makeOffer({ title: '万代 BANDAI METAL BUILD MB R1 R2 能天使 Exia 高达OO 战损现货' }),
      fullCatalogPool,
      'ok',
      policy,
    );
    assert.equal(r1r2Blocked.confidence, 'AMBIGUOUS');
    assert.equal(r1r2Blocked.reason, 'title_internal_conflict');

    // 拆分 SKU 兄弟交叉否决检查（官方单盒 SKU 间严格互斥）
    const crossVetoGroups = [
      [
        'METAL BUILD 能天使高达',
        'METAL BUILD 能天使高达 概念型（Devise）',
        'METAL BUILD 能天使高达 R1',
        'METAL BUILD 能天使高达 R4',
        'METAL BUILD 雪崩能天使高达（Avalanche）',
      ],
      [
        'GFFMC RX-78-2 元祖高达',
        'GFFMC RX-78-2 元祖高达 周杰伦联名款',
        'GFFMC RX-78-2 元祖高达 CLOT联名款',
      ],
      [
        'SHF 迪迦奥特曼（复合型）',
        'SHF 迪迦奥特曼 强力型',
        'SHF 迪迦奥特曼 空中型',
        'SHF 迪迦奥特曼（复合型）30周年纪念版',
      ],
      ['RG 1/144 ν高达（牛高达）', 'RG 1/144 ν高达 双翅片漏斗膨胀单元'],
      ['RG 1/144 Hi-ν高达（海牛高达）', 'RG 1/144 Hi-ν高达 专用级巨型巴祖卡发射器'],
      ['HG 1/144 风灵高达', 'HG 1/144 风灵高达 机动飞行背包'],
      [
        'METAL ROBOT魂 强袭自由高达',
        'METAL ROBOT魂 强袭自由高达 二式',
        'METAL ROBOT魂 强袭自由高达 二式 初音未来联动',
      ],
      ['METAL BUILD 强袭自由高达', 'METAL BUILD 强袭自由高达 光翼套装'],
      ['MG 1/100 独角兽高达 Ver.Ka', 'MG 1/100 全武装独角兽高达 Ver.Ka'],
      ['ROBOT魂 RX-78-2 元祖高达', 'ROBOT魂 RX-78-2 元祖高达 15周年版'],
    ];

    for (const group of crossVetoGroups) {
      for (const sourceName of group) {
        const offerSig = parseOfferSignals(`万代 ${sourceName} 现货`);
        for (const targetName of group) {
          const targetProd = byName(targetName);
          const evalRes = evaluateCandidate(offerSig, targetProd, policy);
          if (sourceName === targetName) {
            assert.deepEqual(
              evalRes.hardVetoes,
              [],
              `self-eval should have no vetoes for ${sourceName}`,
            );
          } else {
            assert.ok(
              evalRes.hardVetoes.length > 0,
              `cross-eval should veto "${sourceName}" against "${targetName}"`,
            );
          }
        }
      }
    }
  });

  it('fixes 3 zero-offer blind-box matchers while preserving strict isolation guardrails (075)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const repoRoot = resolve(process.cwd(), '..', '..');
    const initialCatalog = JSON.parse(
      readFileSync(resolve(repoRoot, 'database/catalog/initial-catalog.json'), 'utf8'),
    );
    const finishedCatalog = JSON.parse(
      readFileSync(resolve(repoRoot, 'database/catalog/finished-figures-catalog.json'), 'utf8'),
    );
    const fullCatalogPool = [...initialCatalog, ...finishedCatalog].map((item, idx) =>
      extractProductSignals({
        id: `catalog-${idx + 1}:${item.name}`,
        name: item.name,
        aliases: item.aliases ?? [],
        category: item.category,
        series: item.series ?? null,
        modelCode: item.modelCode ?? null,
        barcode: item.barcode ?? null,
        officialPriceCents: item.officialPriceCents ?? null,
        brand: { name: item.brandName, nameZh: item.brandNameZh },
      }),
    );

    const byName = (name) => {
      const found = fullCatalogPool.find((p) => p.productId.endsWith(`:${name}`));
      assert.ok(found, `missing catalog SKU: ${name}`);
      return found;
    };

    // 1. 52TOYS 蜡笔小新动感新生活系列盲盒（单盒）
    const shinchanProd = byName('52TOYS 蜡笔小新动感新生活系列盲盒（单盒）');
    for (const title of [
      '正版52TOYS蜡笔小新动感新生活系列盲盒发条可动公仔生日礼物',
      '52TOYS正品蜡笔小新动感新生活系列盲盒周边会动摆件爬行玩具礼物',
      '正版52TOYS蜡笔小新盲盒动感新生活系列可动手办发条爬行玩具摆件',
      '正版52TOYS蜡笔小新动感新生活系列盲盒男女生模型礼物',
    ]) {
      const sig = parseOfferSignals(title);
      assert.equal(sig.category, 'BLIND_BOX');
      assert.equal(sig.blindBox.seriesKey, '动感新生活', `unexpected seriesKey for: ${title}`);
      const res = classifyOffer(makeOffer({ title }), fullCatalogPool, 'ok', policy);
      assert.equal(res.confidence, 'MATCHED', `expected MATCHED for ${title}, got ${res.reason}`);
      assert.equal(res.productId, shinchanProd.productId);
    }

    // 负向：单盒 SKU 不得匹配端盒/整端，也不得匹配其他系列
    for (const badShinchan of [
      '正版52TOYS蜡笔小新动感新生活系列盲盒 整端 6只',
      '正版52TOYS蜡笔小新动感新生活系列盲盒 端盒',
      '正版52TOYS蜡笔小新日常系列盲盒发条可动公仔',
    ]) {
      const res = classifyOffer(makeOffer({ title: badShinchan }), [shinchanProd], 'ok', policy);
      assert.notEqual(res.confidence, 'MATCHED', `should reject: ${badShinchan}`);
    }

    // 2. MEGA SPACE MOLLY 100% 周年系列盲盒（单盒）
    const mollyAnnivProd = byName('MEGA SPACE MOLLY 100% 周年系列盲盒（单盒）');
    assert.equal(mollyAnnivProd.blindBox.seriesKey, '100%周年');

    // 兼容历史 DB 中 series="MEGA SPACE MOLLY 100%" 未含「周年」的记录
    const legacyMollyAnnivProd = extractProductSignals({
      id: 'legacy-molly-100-anniv',
      name: 'MEGA SPACE MOLLY 100% 周年系列盲盒（单盒）',
      aliases: ['宇航员Molly', 'SPACE MOLLY 100%', '太空茉莉盲盒'],
      category: 'BLIND_BOX',
      series: 'MEGA SPACE MOLLY 100%',
      modelCode: 'MOLLY-SPACE-100',
      barcode: '6941848200099',
      officialPriceCents: 7900,
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    });
    assert.equal(legacyMollyAnnivProd.blindBox.seriesKey, '100%周年');

    // 连写 <IP>100% 边界词元化（保留 MOLLYWOOD / SP01 等严格边界防误伤）
    const concatMollySig = parseOfferSignals(
      'POPMART泡泡玛特MEGA SPACE MOLLY100%周年系列5代手办盲盒礼物',
    );
    assert.equal(concatMollySig.category, 'BLIND_BOX');
    assert.equal(concatMollySig.blindBox.ipKey, 'MOLLY');
    assert.equal(concatMollySig.blindBox.seriesKey, '100%周年');

    const concatDimooSig = parseOfferSignals('POPMART泡泡玛特DIMOO100%动物王国盲盒单盒');
    assert.equal(concatDimooSig.category, 'BLIND_BOX');
    assert.equal(concatDimooSig.blindBox.ipKey, 'DIMOO');

    const mollywoodSig = parseOfferSignals('泡泡玛特 MOLLYWOOD 盲盒单盒');
    assert.equal(mollywoodSig.category, 'BLIND_BOX');
    assert.equal(mollywoodSig.blindBox.ipKey, null);

    // 正向：真实淘宝周年系列 4/5/5代 与连写标题均可稳定命中
    for (const title of [
      'POPMART泡泡玛特MEGA SPACE MOLLY 100% 周年系列 5 手办盲盒礼物',
      '正版MEGA SPACE MOLLY 100% 周年系列4盲盒潮流公仔玩具礼物',
      'POPMART泡泡玛特MEGA SPACE MOLLY100%周年系列5代手办盲盒礼物',
      'POPMART泡泡玛特MEGA SPACE MOLLY 100% 周年系列盲盒单盒',
    ]) {
      const res = classifyOffer(makeOffer({ title }), fullCatalogPool, 'ok', policy);
      assert.equal(res.confidence, 'MATCHED', `expected MATCHED for ${title}, got ${res.reason}`);
      assert.equal(res.productId, mollyAnnivProd.productId);

      const legacyRes = classifyOffer(makeOffer({ title }), [legacyMollyAnnivProd], 'ok', policy);
      assert.equal(legacyRes.confidence, 'MATCHED');
      assert.equal(legacyRes.productId, legacyMollyAnnivProd.productId);
    }

    // 负向隔离：非周年 100%、400%/1000%、端盒/整端、确认款、收纳盒均不得混入周年单盒 SKU
    for (const badMolly of [
      'POPMART泡泡玛特MEGA SPACE MOLLY 100% 盲盒 单盒',
      'POPMART泡泡玛特MEGA SPACE MOLLY 100% 宇航员盲盒',
      'POPMART泡泡玛特MEGA SPACE MOLLY 100% 可口可乐联名盲盒',
      'POPMART泡泡玛特MEGA SPACE MOLLY 400% 周年系列 5 手办',
      'POPMART泡泡玛特MEGA SPACE MOLLY 1000% 周年系列手办',
      'POPMART泡泡玛特MEGA SPACE MOLLY 100% 周年系列 5 整端',
      'POPMART泡泡玛特MEGA SPACE MOLLY 100% 周年系列 4 端盒',
      'POPMART泡泡玛特MEGA SPACE MOLLY 100% 周年系列 5 确认款 拆盒未拆袋',
      '适用MEGA SPACE MOLLY 100% 周年系列场景收纳盒',
    ]) {
      const res = classifyOffer(makeOffer({ title: badMolly }), [mollyAnnivProd], 'ok', policy);
      assert.notEqual(
        res.confidence,
        'MATCHED',
        `non-matching SPACE MOLLY must not match: ${badMolly}`,
      );
    }

    // 3. THE MONSTERS 坐坐派对搪胶毛绒盲盒（端盒6只）
    const seatSingleProd = byName('THE MONSTERS 坐坐派对搪胶毛绒盲盒（单盒）');
    const seatBoxSetProd = byName('THE MONSTERS 坐坐派对搪胶毛绒盲盒（端盒6只）');
    const spBoxSetProd = byName('SKULLPANDA 漫相集系列盲盒（端盒12只）');

    // 整端识别为 BOX_SET；BOX_SET + PLUSH 不触发 multi_spec；BOX_SET + SINGLE_BOX 仍触发 multi_spec
    const seatListingA = '泡泡玛特坐坐派对搪胶毛绒盲盒，整端带塑封，有概率出隐藏';
    const seatListingB = '泡泡玛特 正品现货 坐坐派对 搪胶毛绒公仔 端盒';
    const sigA = parseOfferSignals(seatListingA);
    assert.equal(sigA.category, 'BLIND_BOX');
    assert.deepEqual(sigA.blindBox.specs, ['BOX_SET']);
    assert.equal(sigA.blindBox.seriesKey, '坐坐派对');
    assert.deepEqual(sigA.blindBox.internalConflicts, []);

    const sigB = parseOfferSignals(seatListingB);
    assert.equal(sigB.category, 'BLIND_BOX');
    assert.deepEqual(sigB.blindBox.specs, ['BOX_SET', 'PLUSH']);
    assert.equal(sigB.blindBox.seriesKey, '坐坐派对');
    assert.deepEqual(sigB.blindBox.internalConflicts, []);

    const conflictBoxSingle = parseOfferSignals('泡泡玛特 坐坐派对 搪胶毛绒盲盒 端盒 单盒');
    assert.equal(conflictBoxSingle.category, 'BLIND_BOX');
    assert.ok(conflictBoxSingle.blindBox.internalConflicts.includes('multi_spec'));

    // 正向：省略英文 IP 前缀的两条真实端盒在全量 59 SKU 池中均可稳定 MATCHED 到坐坐派对端盒
    for (const title of [seatListingA, seatListingB]) {
      const res = classifyOffer(makeOffer({ title }), fullCatalogPool, 'ok', policy);
      assert.equal(res.confidence, 'MATCHED', `expected MATCHED for ${title}, got ${res.reason}`);
      assert.equal(res.productId, seatBoxSetProd.productId);
    }

    // 负向隔离：
    // 3a) 单盒 SKU 必须硬否决 整端 / 端盒
    for (const boxTitle of [seatListingA, seatListingB]) {
      const vsSingle = classifyOffer(
        makeOffer({ title: boxTitle }),
        [seatSingleProd],
        'ok',
        policy,
      );
      assert.equal(vsSingle.confidence, 'UNMATCHED');
      assert.equal(vsSingle.reason, 'all_vetoed');
    }

    // 3b) 端盒 SKU 必须拒绝单盒或无端盒声明的标题
    for (const singleTitle of [
      '泡泡玛特 THE MONSTERS 坐坐派对搪胶毛绒盲盒 单盒',
      '泡泡玛特 坐坐派对 搪胶毛绒盲盒 现货',
    ]) {
      const vsBox = classifyOffer(
        makeOffer({ title: singleTitle }),
        [seatBoxSetProd],
        'ok',
        policy,
      );
      assert.equal(vsBox.confidence, 'UNMATCHED');
      assert.equal(vsBox.reason, 'all_vetoed');
    }

    // 3c) 异 IP 同名（咒术回战）、无品牌无 IP、错品牌、错 IP 必须全部拒绝
    for (const badSeat of [
      '【正版】新品 咒术回战周边官谷官周猫猫坐坐派对毛绒盲盒整盒端',
      '正版现货 坐坐派对 搪胶毛绒盲盒 端盒',
      '52TOYS 坐坐派对 搪胶毛绒盲盒 端盒',
      '泡泡玛特 DIMOO 坐坐派对 搪胶毛绒盲盒 端盒',
    ]) {
      const res = classifyOffer(makeOffer({ title: badSeat }), fullCatalogPool, 'ok', policy);
      assert.notEqual(res.confidence, 'MATCHED', `must reject unsafe box-set listing: ${badSeat}`);
    }

    // 3d) 非毛绒端盒 SKU 不得匹配含毛绒公仔的 BOX_SET+PLUSH 报价
    const plushOnNonPlush = classifyOffer(
      makeOffer({ title: '泡泡玛特 SKULLPANDA 漫相集 毛绒公仔 端盒' }),
      [spBoxSetProd],
      'ok',
      policy,
    );
    assert.equal(plushOnNonPlush.confidence, 'UNMATCHED');
    assert.equal(plushOnNonPlush.reason, 'all_vetoed');

    // 3e) 若同品牌同系列存在多个 IP 的端盒竞争，省略 IP 时必须落入 ambiguous_margin
    const competingBoxPool = [
      seatBoxSetProd,
      extractProductSignals({
        id: 'prod-dimoo-seat-box6',
        name: 'DIMOO 坐坐派对搪胶毛绒盲盒（端盒6只）',
        aliases: [],
        category: 'BLIND_BOX',
        series: 'DIMOO 坐坐派对',
        modelCode: 'DIMOO-SEAT-BOX6',
        barcode: null,
        officialPriceCents: 59400,
        brand: { name: 'POP MART', nameZh: '泡泡玛特' },
      }),
    ];
    const tieSeatRes = classifyOffer(
      makeOffer({ title: seatListingA }),
      competingBoxPool,
      'ok',
      policy,
    );
    assert.equal(tieSeatRes.confidence, 'AMBIGUOUS');
    assert.equal(tieSeatRes.reason, 'ambiguous_margin');
  });

  it('flags multi-version gundam and multi-size/multi-edition/bundle blind-box conflicts as AMBIGUOUS (audit #11)', () => {
    // 1. 高达多版本混写（1.0 + 2.0）触发 multi_version -> AMBIGUOUS / title_internal_conflict
    const multiVersionTitle = '万代 MG 自由高达 1.0 2.0 可选';
    const multiVersionSig = parseOfferSignals(multiVersionTitle);
    assert.equal(multiVersionSig.category, 'GUNDAM');
    assert.ok(multiVersionSig.gundam.internalConflicts.includes('multi_version'));

    const multiVersionRes = classifyOffer(
      makeOffer({ title: multiVersionTitle }),
      products,
      'ok',
      policy,
    );
    assert.equal(multiVersionRes.confidence, 'AMBIGUOUS');
    assert.equal(multiVersionRes.reason, 'title_internal_conflict');
    assert.ok(multiVersionRes.warnings.includes('multi_version'));

    // 同一版本中英文同写（Ver.Ka + 卡版）不误报 multi_version
    const singleVersionDupRes = classifyOffer(
      makeOffer({ title: '万代 MG 1/100 RX-93 ν高达 Ver.Ka 卡版' }),
      products,
      'ok',
      policy,
    );
    assert.equal(singleVersionDupRes.confidence, 'MATCHED');
    assert.equal(singleVersionDupRes.productId, 'prod-rx93-ka');

    // 2. 盲盒多尺寸百分比混写（400% + 1000%）触发 multi_size_pct -> AMBIGUOUS / title_internal_conflict
    const multiSizeTitle = '泡泡玛特 MEGA SPACE MOLLY 400% 1000% 宇航员';
    const multiSizeSig = parseOfferSignals(multiSizeTitle);
    assert.equal(multiSizeSig.category, 'BLIND_BOX');
    assert.ok(multiSizeSig.blindBox.internalConflicts.includes('multi_size_pct'));

    const multiSizeRes = classifyOffer(
      makeOffer({ title: multiSizeTitle }),
      products,
      'ok',
      policy,
    );
    assert.equal(multiSizeRes.confidence, 'AMBIGUOUS');
    assert.equal(multiSizeRes.reason, 'title_internal_conflict');
    assert.ok(multiSizeRes.warnings.includes('multi_size_pct'));

    // 3. 盲盒多代数/复刻混写（一代 二代 / 一代 复刻）触发 multi_edition -> AMBIGUOUS / title_internal_conflict
    for (const multiEditionTitle of [
      '泡泡玛特 MOLLY 开学季 一代 二代 盲盒 单盒',
      '泡泡玛特 MOLLY 开学季 一代 复刻 盲盒 单盒',
    ]) {
      const sig = parseOfferSignals(multiEditionTitle);
      assert.equal(sig.category, 'BLIND_BOX');
      assert.ok(
        sig.blindBox.internalConflicts.includes('multi_edition'),
        `expected multi_edition for: ${multiEditionTitle}`,
      );
      const res = classifyOffer(makeOffer({ title: multiEditionTitle }), products, 'ok', policy);
      assert.equal(res.confidence, 'AMBIGUOUS');
      assert.equal(res.reason, 'title_internal_conflict');
      assert.ok(res.warnings.includes('multi_edition'));
    }

    // 4. 盲盒多款/任选/合集/合拍/拍前联系等选款风险词触发 bundle_conflict -> AMBIGUOUS / title_internal_conflict
    for (const bundleTitle of [
      '泡泡玛特 LABUBU 心动马卡龙 盲盒 多款任选',
      '泡泡玛特 SKULLPANDA 温度系列盲盒 合集 拍前联系',
      '泡泡玛特 MOLLY 开学季 一代 盲盒 单盒 合拍',
    ]) {
      const sig = parseOfferSignals(bundleTitle);
      assert.equal(sig.category, 'BLIND_BOX');
      assert.ok(
        sig.blindBox.internalConflicts.includes('bundle_conflict'),
        `expected bundle_conflict for: ${bundleTitle}`,
      );
      const res = classifyOffer(makeOffer({ title: bundleTitle }), products, 'ok', policy);
      assert.equal(res.confidence, 'AMBIGUOUS');
      assert.equal(res.reason, 'title_internal_conflict');
      assert.ok(res.warnings.includes('bundle_conflict'));
    }
  });

  it('resets negateRegex.lastIndex in GUNDAM_FLAG_PATTERNS and honors explicit null for v2 version & workSeries', () => {
    const limitedEntry = GUNDAM_FLAG_PATTERNS.find((entry) => entry.flag === 'LIMITED');
    assert.ok(limitedEntry?.negateRegex);
    limitedEntry.negateRegex.lastIndex = 999;

    const gundamSignals = parseGundamSignals('万代 MG 1/100 自由高达 非限定 普通版');
    assert.equal(limitedEntry.negateRegex.lastIndex, 0);
    assert.equal(gundamSignals.flags.includes('LIMITED'), false);

    // 结构化 v2 中显式传入 version: null / workSeries: null 应覆盖标题解析值
    const productSignals = extractProductSignals({
      id: 'prod-v2-null-override',
      name: 'MG 1/100 自由高达 Ver.2.0 SEED',
      aliases: {
        v: 2,
        gundam: {
          version: null,
          workSeries: null,
        },
      },
      category: 'GUNDAM',
      series: 'MG 1/100 SEED',
      modelCode: 'ZGMF-X10A',
      barcode: null,
      officialPriceCents: 23800,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });

    assert.equal(productSignals.category, 'GUNDAM');
    assert.equal(productSignals.gundam.version, null);
    assert.equal(productSignals.gundam.workSeries, null);

    // 未提供（undefined）时仍正常回退标题解析结果
    const fallbackSignals = extractProductSignals({
      id: 'prod-v2-undefined-fallback',
      name: 'MG 1/100 自由高达 Ver.2.0 SEED',
      aliases: {
        v: 2,
        gundam: {},
      },
      category: 'GUNDAM',
      series: 'MG 1/100 SEED',
      modelCode: 'ZGMF-X10A',
      barcode: null,
      officialPriceCents: 23800,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });

    assert.equal(fallbackSignals.gundam.version, 'Ver.2.0');
    assert.equal(fallbackSignals.gundam.workSeries, 'SEED');
  });

  it('isolates batch1 limited/expansion SKUs, expands high-frequency MS aliases, and handles glued grade+serial (139)', () => {
    // 1. 连写线别+2位序号（RG05 / RG14 / PG15）及边界/型号保护
    const rg05Sig = parseOfferSignals('万代 RG05 自由高达 拼装模型');
    assert.equal(rg05Sig.category, 'GUNDAM');
    assert.deepEqual(rg05Sig.gundam.grades, ['RG']);
    assert.deepEqual(rg05Sig.gundam.aliasKeys, ['FREEDOM']);
    assert.deepEqual(rg05Sig.gundam.modelFamilies, []);

    const rg14Sig = parseOfferSignals('万代 RG14 强袭自由高达 现货');
    assert.equal(rg14Sig.category, 'GUNDAM');
    assert.deepEqual(rg14Sig.gundam.grades, ['RG']);
    assert.deepEqual(rg14Sig.gundam.aliasKeys, ['STRIKE_FREEDOM']);

    const pg15Sig = parseOfferSignals('万代 PG15 RX-0 独角兽高达');
    assert.equal(pg15Sig.category, 'GUNDAM');
    assert.deepEqual(pg15Sig.gundam.grades, ['PG']);
    assert.deepEqual(pg15Sig.gundam.aliasKeys, ['UNICORN']);

    // 170 (#1) 边界保护：允许短码紧贴数字（如 RG144 / RG#09），但紧贴英文字母（RGB / RGZ-91B / MBF-02 / combat / number）严禁误识别
    assert.deepEqual(parseGundamSignals('万代 RGB 自由高达').grades, []);
    assert.deepEqual(parseGundamSignals('万代 MBF-02 强袭高达').grades, []);
    assert.deepEqual(parseGundamSignals('万代 HG 1/144 RGZ-91B 灵格斯特装型').grades, ['HG']);
    assert.deepEqual(parseGundamSignals('万代 RG144 自由高达').grades, ['RG']);

    // 2. 翻译变体（敢达）、WING_ZERO、HI_NU（RX-93-ν-2）与高频 MS 别名覆盖
    assert.deepEqual(extractAliasKeys('现货 万代 RG 自由高达 05 敢达模型'), ['FREEDOM']);
    assert.deepEqual(extractAliasKeys('万代 RG 自由敢达 拼装模型'), ['FREEDOM']);
    assert.deepEqual(extractAliasKeys('万代 RG 命运敢达 拼装模型'), ['DESTINY']);
    assert.deepEqual(extractAliasKeys('万代 RG 牛敢达 拼装模型'), ['NU_GUNDAM']);
    assert.deepEqual(extractAliasKeys('万代 RG 元祖敢达 拼装模型'), ['RX78_2']);
    assert.deepEqual(extractAliasKeys('万代 RG 脉冲敢达 拼装模型'), ['IMPULSE']);
    assert.deepEqual(extractAliasKeys('万代 MGSD 飞翼高达零式EW'), ['WING_ZERO']);
    assert.deepEqual(extractAliasKeys('METAL ROBOT魂 RX-93-ν-2 Hi-v高达'), ['HI_NU']);
    assert.deepEqual(parseGundamSignals('METAL ROBOT魂 RX-93-ν-2 Hi-v高达').modelFamilies, [
      'RX-93-V2',
    ]);
    assert.deepEqual(extractAliasKeys('万代 MGSD 刹帝利 拼装模型'), ['KSHATRIYA']);
    assert.deepEqual(extractAliasKeys('万代 MGSD 00 raiser 拼装模型'), ['OO_RAISER']);
    assert.deepEqual(extractAliasKeys('万代 RG 00R 拼装模型'), ['OO_RAISER']);
    assert.deepEqual(extractAliasKeys('万代 RG 量子型00 拼装模型'), ['OO_QANT']);
    assert.deepEqual(extractAliasKeys('万代 RG 吉翁号 拼装模型'), ['ZEONG']);
    assert.deepEqual(extractAliasKeys('万代 RG 强袭高达 拼装模型'), ['STRIKE']);
    assert.deepEqual(extractAliasKeys('万代 RG 正义高达 拼装模型'), ['JUSTICE']);
    assert.deepEqual(extractAliasKeys('万代 MR魂 无限正义高达'), ['INFINITE_JUSTICE']);
    assert.deepEqual(extractAliasKeys('万代 RG Z高达 拼装模型'), ['ZETA']);
    assert.deepEqual(extractAliasKeys('万代 RG 高达Mk-II 拼装模型'), ['MK2']);
    assert.deepEqual(extractAliasKeys('万代 RG 艾比安高达 拼装模型'), ['EPHION']);
    assert.deepEqual(extractAliasKeys('万代 RG 托鲁基斯EW 拼装模型'), ['TALLGEESE']);
    assert.deepEqual(extractAliasKeys('万代 RG 海盗高达X1 拼装模型'), ['CROSSBONE']);
    assert.deepEqual(extractAliasKeys('万代 RG 拂晓高达 拼装模型'), ['AKATSUKI']);
    assert.deepEqual(extractAliasKeys('万代 RG 异端高达金色机 拼装模型'), ['GOLD_FRAME']);
    assert.deepEqual(extractAliasKeys('万代 MB 异端高达蓝色机'), ['BLUE_FRAME']);

    // 3. 反向 aliasKeys 碰撞拦截（报丧女妖即使带 ['BANSHEE', 'UNICORN'] 也绝不命中纯 UNICORN 报价）
    const bansheeMultiAliasProd = extractProductSignals({
      id: 'prod-rg-banshee-legacy',
      name: 'RG 1/144 报丧女妖',
      aliases: {
        v: 2,
        gundam: {
          grade: 'RG',
          scale: '1/144',
          aliasKeys: ['BANSHEE', 'UNICORN'],
        },
      },
      category: 'GUNDAM',
      series: 'RG 1/144',
      modelCode: 'RX-0[N]',
      barcode: null,
      officialPriceCents: 22000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    const plainUnicornOffer = parseOfferSignals('万代 RG 1/144 独角兽高达 现货');
    const reverseEval = evaluateCandidate(plainUnicornOffer, bansheeMultiAliasProd, policy);
    assert.ok(reverseEval.hardVetoes.includes('extra_alias_mismatch'));
    assert.deepEqual(extractAliasKeys('RG 1/144 #27 独角兽高达2号机 报丧女妖·命运女神'), [
      'BANSHEE',
    ]);

    // 4. 构建含普通版 + 限定版 + 扩展包 + 同型号形态变体的真实 Batch 1 候选池
    const batch1Pool = [
      extractProductSignals({
        id: 'rg-05-freedom',
        name: 'RG 1/144 #05 自由高达',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG 自由高达', 'RG #05 自由高达'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '普通版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'ZGMF-X10A',
        barcode: null,
        officialPriceCents: 16000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-freedom-pb-deactive',
        name: 'RG 1/144 ZGMF-X10A 自由高达 PS装甲未启动模式',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG ZGMF-X10A 自由高达 PS装甲未启动模式'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '网络限定版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'ZGMF-X10A',
        barcode: null,
        officialPriceCents: 19000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-freedom-gcp',
        name: 'RG 1/144 自由高达 Ver.GCP',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG 自由高达 Ver.GCP'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '其他限定版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'ZGMF-X10A',
        barcode: null,
        officialPriceCents: 22000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-freedom-pack-fallback',
        name: 'RG 1/144 自由高达 专用光翼件',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          classification: 'EXPANSION_PACK',
          names: ['RG 自由高达 专用光翼件'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '网络限定版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144 扩展装备',
        modelCode: null,
        barcode: null,
        officialPriceCents: 8000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-freedom-plain-pack',
        name: 'RG 1/144 自由高达 特效地台组件',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          classification: 'EXPANSION_PACK',
          names: ['RG 自由高达 特效地台组件'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '网络限定版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144 扩展装备',
        modelCode: null,
        barcode: null,
        officialPriceCents: 8000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-strike-pb-plain',
        name: 'RG 1/144 GAT-X105 强袭高达',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG GAT-X105 强袭高达'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '网络限定版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'GAT-X105',
        barcode: null,
        officialPriceCents: 16000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-freedom',
        name: 'MGSD ZGMF-X10A 自由高达',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD ZGMF-X10A 自由高达'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '普通版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ZGMF-X10A',
        barcode: null,
        officialPriceCents: 23000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-freedom-clear',
        name: 'MGSD 自由高达 [彩色透明]',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD 自由高达 [彩色透明]'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '限定版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ZGMF-X10A',
        barcode: null,
        officialPriceCents: 26000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-freedom-silver',
        name: 'MGSD 自由高达 银耀配色版',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD 自由高达 银耀配色版'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '限定版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ZGMF-X10A',
        barcode: null,
        officialPriceCents: 26000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-barbatos',
        name: 'MGSD 高达巴巴托斯',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD 高达巴巴托斯'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '普通版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ASW-G-08',
        barcode: null,
        officialPriceCents: 23000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-barbatos-iron',
        name: 'MGSD 巴巴托斯高达 [铁血涂层版]',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD 巴巴托斯高达 [铁血涂层版]'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '限定版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ASW-G-08',
        barcode: null,
        officialPriceCents: 32000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-wing-zero-ew',
        name: 'MGSD 飞翼高达零式EW',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD 飞翼高达零式EW'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '普通版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'XXXG-00W0',
        barcode: null,
        officialPriceCents: 26000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-wing-zero-coating',
        name: 'MGSD 飞翼高达零式EW [特殊涂层]',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD 飞翼高达零式EW [特殊涂层]'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '限定版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'XXXG-00W0',
        barcode: null,
        officialPriceCents: 42000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-wing-zero-clear',
        name: 'MGSD 飞翼高达零式EW [透明配色]',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD 飞翼高达零式EW [透明配色]'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '限定版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'XXXG-00W0',
        barcode: null,
        officialPriceCents: 28000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-kshatriya',
        name: 'MGSD 刹帝利',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD 刹帝利'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '普通版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'NZ-666',
        barcode: null,
        officialPriceCents: 30000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-00-raiser',
        name: 'MGSD 00 raiser',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['MGSD 00 raiser'],
          source: { provider: 'jiao6quan', category: 'MGSD系列', subCategory: '普通版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'GN-0000+GNR-010',
        barcode: null,
        officialPriceCents: 28000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-impulse-force-spec2',
        name: 'RG 1/144 脉冲高达 Spec II',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG 威力型脉冲高达 SpecII'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '普通版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'ZGMF-56E2/α',
        barcode: null,
        officialPriceCents: 17000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-impulse-sword-spec2',
        name: 'RG 1/144 巨剑型脉冲高达 SpecII',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG 巨剑型脉冲高达 SpecII'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '网络限定版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'ZGMF-56E2/β',
        barcode: null,
        officialPriceCents: 20000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-impulse-blast-spec2',
        name: 'RG 1/144 轰击型脉冲高达 SpecII',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG 轰击型脉冲高达 SpecII'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '网络限定版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'ZGMF-56E2/γ',
        barcode: null,
        officialPriceCents: 20000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-unicorn-base',
        name: 'RG 1/144 #25 RX-0 独角兽高达 (GEP)',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG RX-0 独角兽高达'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '普通版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: 20000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-unicorn-fa',
        name: 'RG 1/144 #30 全装备独角兽高达 最终决战式样',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG 全装备独角兽高达 最终决战式样'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '普通版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: 28000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-unicorn-perfect',
        name: 'RG 1/144 RX-0 完美独角兽高达',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          names: ['RG RX-0 完美独角兽高达'],
          source: { provider: 'jiao6quan', category: 'RG系列拼装模型', subCategory: '其他限定版' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: 38000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];

    // 验证 Step 1 兜底隔离信号：EXPANSION_PACK 自动补 variantKey，纯网络限定版自动补 PB，已有涂层限定版不额外强加 LIMITED
    const plainPackProd = batch1Pool.find((p) => p.productId === 'rg-freedom-plain-pack');
    assert.equal(plainPackProd.gundam.variantKey, 'EXPANSION_PACK');
    const pbPlainStrikeProd = batch1Pool.find((p) => p.productId === 'rg-strike-pb-plain');
    assert.ok(pbPlainStrikeProd.gundam.flags.includes('PB'));
    const mgsdClearProd = batch1Pool.find((p) => p.productId === 'mgsd-freedom-clear');
    assert.ok(mgsdClearProd.gundam.flags.includes('CLEAR_COLOR'));
    assert.equal(mgsdClearProd.gundam.flags.includes('LIMITED'), false);

    // 5. 典型电商真实标题正向匹配
    const positiveCases = [
      ['万代 拼装模型 RG 1/144 05 自由高达 144比例', 'rg-05-freedom'],
      ['现货 万代 RG 自由高达 05 敢达模型', 'rg-05-freedom'],
      ['万代 RG05 自由高达 拼装模型', 'rg-05-freedom'],
      ['万代 MGSD 自由高达 拼装模型', 'mgsd-freedom'],
      ['万代 MGSD 飞翼高达零式EW 拼装模型', 'mgsd-wing-zero-ew'],
      ['万代 MGSD 巴巴托斯 拼装模型', 'mgsd-barbatos'],
      ['万代 MGSD 刹帝利 拼装模型', 'mgsd-kshatriya'],
      ['万代 MGSD 00 raiser 拼装模型', 'mgsd-00-raiser'],
      ['万代 RG 1/144 脉冲高达 Spec II 拼装模型', 'rg-impulse-force-spec2'],
      ['万代 RG 1/144 巨剑型脉冲高达 SpecII 拼装模型', 'rg-impulse-sword-spec2'],
      ['万代 RG 1/144 轰击型脉冲高达 SpecII 拼装模型', 'rg-impulse-blast-spec2'],
      ['万代 RG 1/144 独角兽高达 拼装模型', 'rg-unicorn-base'],
      ['万代 RG 1/144 完美独角兽高达 拼装模型', 'rg-unicorn-perfect'],
      ['万代 RG 1/144 全装备独角兽高达 最终决战', 'rg-unicorn-fa'],
      // 真实限定版报价仍可命中对应限定 SKU（未被 fallback 过度惩罚）
      ['万代 MGSD 飞翼高达零式EW 特殊涂层', 'mgsd-wing-zero-coating'],
      ['万代 MGSD 飞翼高达零式EW 透明配色', 'mgsd-wing-zero-clear'],
      ['万代 MGSD 巴巴托斯 铁血涂层版', 'mgsd-barbatos-iron'],
    ];
    for (const [title, expectedId] of positiveCases) {
      const res = classifyOffer(makeOffer({ title }), batch1Pool, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId, `wrong SKU for "${title}"`);
    }

    // 6. 硬隔离负向测试：限定/透明/涂层/光翼/扩展包报价绝不得命中普通版 SKU
    const regularOnlyPool = batch1Pool.filter((p) =>
      ['rg-05-freedom', 'mgsd-freedom', 'mgsd-wing-zero-ew', 'mgsd-barbatos'].includes(p.productId),
    );
    const specialOffers = [
      '万代 RG 1/144 自由高达 透明配色版',
      '万代 RG 1/144 自由高达 Ver.GCP',
      '万代 RG 1/144 自由高达 光之翼 扩充特效零件',
      '万代 RG 1/144 自由高达 扩展套装',
      '万代 RG 1/144 自由高达 PS装甲未启动模式',
      '万代 MGSD 自由高达 彩色透明',
      '万代 MGSD 自由高达 银耀配色版',
      '万代 MGSD 飞翼高达零式EW 特殊涂层',
      '万代 MGSD 飞翼高达零式EW 透明配色',
      '万代 MGSD 巴巴托斯 铁血涂层版',
    ];
    for (const title of specialOffers) {
      const res = classifyOffer(makeOffer({ title }), regularOnlyPool, 'ok', policy);
      assert.notEqual(
        res.confidence,
        'MATCHED',
        `special/expansion offer must NOT match regular SKU: ${title}`,
      );
    }

    // 7. 硬隔离负向测试：普通版报价绝不得命中限定版或扩展包 SKU
    const restrictedOnlyPool = batch1Pool.filter((p) =>
      [
        'rg-freedom-pb-deactive',
        'rg-freedom-gcp',
        'rg-freedom-pack-fallback',
        'rg-freedom-plain-pack',
        'rg-strike-pb-plain',
        'mgsd-freedom-clear',
        'mgsd-freedom-silver',
        'mgsd-barbatos-iron',
        'mgsd-wing-zero-coating',
        'mgsd-wing-zero-clear',
      ].includes(p.productId),
    );
    const regularOffers = [
      '万代 拼装模型 RG 1/144 05 自由高达 144比例',
      '现货 万代 RG 自由高达 05 敢达模型',
      '万代 RG 1/144 强袭高达 现货',
      '万代 MGSD 自由高达 拼装模型',
      '万代 MGSD 飞翼高达零式EW 拼装模型',
      '万代 MGSD 巴巴托斯 拼装模型',
    ];
    for (const title of regularOffers) {
      const res = classifyOffer(makeOffer({ title }), restrictedOnlyPool, 'ok', policy);
      assert.equal(
        res.confidence,
        'UNMATCHED',
        `regular offer must NOT match limited/expansion SKU: ${title}`,
      );
    }

    // 8. 反盗版 / 反定金 / 反补件 / 反配件零回归校验（offer-filter.ts 阈值与规则不可放宽）
    const blockedFilterOffers = [
      { title: '万代 RG05 自由高达 国产 拼装模型', expectedReason: 'bootleg:domestic' },
      { title: '万代 MGSD 自由高达 祖国版 现货', expectedReason: 'bootleg:zuguo' },
      { title: '万代 MGSD 刹帝利 定金 预售', expectedReason: 'non_full_payment:deposit' },
      { title: '万代 RG 自由高达 补件 拆卖', expectedReason: 'non_body:replacement_part' },
      { title: '万代 RG 自由高达 散件 零件', expectedReason: 'non_body:parts' },
      { title: '万代 MGSD 00 raiser 水贴 另拍', expectedReason: 'accessory:decal' },
    ];
    for (const { title, expectedReason } of blockedFilterOffers) {
      const filtered = filterAndDedupeOffers([makeOffer({ title })]);
      assert.equal(filtered.kept.length, 0, `offer-filter must reject: ${title}`);
      assert.equal(filtered.rejected[0].reason, expectedReason);
    }
    assert.equal(policy.matchedScore, 0.8);
    assert.equal(policy.minMargin, 0.12);
  });

  it('resolves batch1 matching, conflict, isolation, and low-price floor fixes (143)', () => {
    const batch143Pool = [
      extractProductSignals({
        id: 'rg-05-freedom',
        name: 'RG 1/144 #05 自由高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG', scale: '1/144' } },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'ZGMF-X10A',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-14-sf',
        name: 'RG 1/144 #14 强袭自由高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG', scale: '1/144' } },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'ZGMF-X20A',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-19-red',
        name: 'RG 1/144 #19 异端高达红色机',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG', scale: '1/144' } },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'MBF-P02',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-38-ephion',
        name: 'RG 1/144 #38 艾比安高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG', scale: '1/144' } },
        category: 'GUNDAM',
        series: 'RG 1/144',
        modelCode: 'OZ-13MS',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-barbatos',
        name: 'MGSD 高达巴巴托斯',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'MGSD' } },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ASW-G-08',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mg-barbatos',
        name: 'MG 1/100 巴巴托斯高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'MG', scale: '1/100' } },
        category: 'GUNDAM',
        series: 'MG 1/100',
        modelCode: 'ASW-G-08',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-barbatos-iron',
        name: 'MGSD 巴巴托斯高达 [铁血涂层版]',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '限定版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ASW-G-08',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-freedom',
        name: 'MGSD ZGMF-X10A 自由高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'MGSD' } },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ZGMF-X10A',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-freedom-clear',
        name: 'MGSD 自由高达 [彩色透明]',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '限定版' },
          gundam: { grade: 'MGSD' },
        },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ZGMF-X10A',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-kshatriya',
        name: 'MGSD 刹帝利',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'MGSD' } },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'NZ-666',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mgsd-00-raiser',
        name: 'MGSD 00 raiser',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'MGSD' } },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'GN-0000+GNR-010',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-eva01-limited',
        name: 'PG EVA初号机 限定涂装版',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '其他限定版' },
          gundam: { grade: 'PG' },
        },
        category: 'GUNDAM',
        series: 'PG',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-char-zaku',
        name: 'PG 1/60 MS-06S 指挥官型扎古Ⅱ[夏亚·阿兹纳布尔专用机]',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG', scale: '1/60' } },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'MS-06S',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-yamato',
        name: 'PG Yamato',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG' } },
        category: 'GUNDAM',
        series: 'PG',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-rx78-3-g3',
        name: 'PG 1/60 RX-78-3 G3 Extra finish Ver.',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '其他限定版' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-78-3',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-phenex-nt',
        name: 'PG 1/60 独角兽高达3号机菲尼克斯(NT ver.)',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '网络限定版' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-phenex-expansion',
        name: 'PG 1/60 独角兽高达3号机菲尼克斯用NT ver.扩张套装',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60 扩展装备',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-perfectibility-divine',
        name: 'PG 1/60 完美独角兽高达用神圣扩展套装',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60 扩展装备',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-nu-led',
        name: 'PG 1/60 ν高达专用LED组件',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60 扩展装备',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pgu-nu-body',
        name: 'PG UNLEASHED 1/60 RX-93 ν高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG', scale: '1/60' } },
        category: 'GUNDAM',
        series: 'PG UNLEASHED 1/60',
        modelCode: 'RX-93',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pgu-rx78-clear-armor',
        name: 'PG UNLEASHED 1/60 RX-78-2 高达 彩透装甲套装',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG UNLEASHED 1/60 扩展装备',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pgu-rx78-body',
        name: 'PG UNLEASHED 1/60 RX-78-2 元祖高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG', scale: '1/60' } },
        category: 'GUNDAM',
        series: 'PG UNLEASHED 1/60',
        modelCode: 'RX-78-2',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-rx78-10',
        name: 'PG 1/60 RX-78-2 高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG', scale: '1/60' } },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-78-2',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-gp01-fb',
        name: 'PG 1/60 RX-78GP01/Fb 高达GP01/Fb',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG', scale: '1/60' } },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-78GP01/Fb',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];

    // Item 1: 突击自由 -> STRIKE_FREEDOM（不被 FREEDOM 吞并）
    const sfRes = classifyOffer(
      makeOffer({ title: '现货 万代 RG 1/144 突击自由高达' }),
      batch143Pool,
      'ok',
      policy,
    );
    assert.equal(sfRes.confidence, 'MATCHED');
    assert.equal(sfRes.productId, 'rg-14-sf');

    // Item 2: 多款合集标题（>=3 个裸机体简称）触发 title_internal_conflict
    for (const bundleTitle of [
      '【自营】万代RG突击自由强袭命运正义飞翼强化红异端高达拼装模型',
      '万代 拼装模型 RG 高达异端 强袭 自由 命运 00飞翼神闪光艾比安',
    ]) {
      const res = classifyOffer(makeOffer({ title: bundleTitle }), batch143Pool, 'ok', policy);
      assert.equal(res.confidence, 'AMBIGUOUS', `expected AMBIGUOUS for ${bundleTitle}`);
      assert.equal(res.reason, 'title_internal_conflict');
    }

    // Item 5: 限定版与扩展包自匹配，同时与普通版严格硬隔离
    const limitedMatchCases = [
      ['【万代】 基地限定 MGSD 巴巴托斯 铁血配色涂层电镀 拼装模型', 'mgsd-barbatos-iron'],
      ['【万代】 高达基地限定 MGSD 高达巴巴托斯 铁血 电镀配色 拼装模型', 'mgsd-barbatos-iron'],
      ['万代正品 高达基地限定 MGSD 自由高达 彩色透明版 拼装模型现货', 'mgsd-freedom-clear'],
      ['【万代】 高达基地 MGSD ZGMF-X10A自由高达 彩色透明拼装 模型', 'mgsd-freedom-clear'],
      ['【万代】正版 基地限定 MGSD 自由高达 彩色透明版 无支架 拼装模型', 'mgsd-freedom-clear'],
      ['【万代】 PB限定 PGU 1/60 高达 元祖 RX-78-2 彩透装甲 拼装模型', 'pgu-rx78-clear-armor'],
    ];
    for (const [title, expectedId] of limitedMatchCases) {
      const res = classifyOffer(makeOffer({ title }), batch143Pool, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
    }
    // 普通版仍严格拦截渠道限定与工艺限定
    const regularOnly = batch143Pool.filter((p) =>
      ['mgsd-barbatos', 'mgsd-freedom', 'pgu-rx78-body'].includes(p.productId),
    );
    for (const [title] of limitedMatchCases) {
      const res = classifyOffer(makeOffer({ title }), regularOnly, 'ok', policy);
      assert.equal(res.confidence, 'UNMATCHED', `regular SKU must veto "${title}"`);
    }

    // Item 6 (172 更新): MGSD 仅吸收描述性 MASTER GRADE / SD，严格拦截与独立 MG 或 BB战士 的跨线堆词
    for (const mgsdTitle of [
      '现货万代MGSD巴巴托斯第四形态sd q版bb高达拼装模型',
      '现货万代MGSD巴巴托斯MASTER GRADE铁血的奥尔芬斯SD高达模型',
    ]) {
      const res = classifyOffer(makeOffer({ title: mgsdTitle }), batch143Pool, 'ok', policy);
      assert.equal(res.confidence, 'MATCHED', `expected MATCHED for "${mgsdTitle}"`);
      assert.equal(res.productId, 'mgsd-barbatos');
    }
    // 真实跨线别 / 合拍 MG+MGSD / MGSD+BB战士 均触发 title_internal_conflict
    for (const crossGradeTitle of [
      '现货 万代 MG MGSD 高达巴巴托斯 第四形态 Q版 BB战士 拼装模型',
      '现货包邮 万代 MG MGSD 高达巴巴托斯 第四形态 Q版 BB战士 拼装',
      '现货 万代 MG MGSD 高达巴巴托斯 第四形态 Q版 BB战士 拼装',
      '万代 MG 1/100 MGSD 高达巴巴托斯 拼装模型',
      '万代 MG/MGSD 高达巴巴托斯 多款任选',
    ]) {
      const res = classifyOffer(makeOffer({ title: crossGradeTitle }), batch143Pool, 'ok', policy);
      assert.equal(res.confidence, 'AMBIGUOUS');
      assert.equal(res.reason, 'title_internal_conflict');
    }

    // Item 7: 非PG + SEGA/海洋堂/千值练硬隔离
    const evaLeakTitle = '超稀有 日版 初号机 EVA TV版 1000体限定 MEGA SEGA 非PG 海洋堂';
    const evaLeakSig = parseOfferSignals(evaLeakTitle);
    assert.equal(evaLeakSig.category, 'GUNDAM');
    assert.deepEqual(evaLeakSig.gundam.grades, []);
    assert.ok(evaLeakSig.gundam.negatedGrades.includes('PG'));
    assert.equal(evaLeakSig.gundam.brandKey, 'SEGA');
    const evaLeakRes = classifyOffer(
      makeOffer({ title: evaLeakTitle }),
      batch143Pool,
      'ok',
      policy,
    );
    assert.equal(evaLeakRes.confidence, 'UNMATCHED');
    assert.equal(evaLeakRes.reason, 'missing_line_anchor');

    const sentinelRes = classifyOffer(
      makeOffer({ title: '千值练 自由高达 非万代 拼装模型' }),
      batch143Pool,
      'ok',
      policy,
    );
    assert.equal(sentinelRes.confidence, 'UNMATCHED');

    // Item 8: 红扎古 + ZakuⅡ、菲尼克斯 + 独角兽3号机无自冲突；PG Yamato / RX-78-3 G3 不再误作候选
    const redZakuRes = classifyOffer(
      makeOffer({ title: '【万代】 PG 红扎古 1/60 MS-06S ZakuⅡ 夏亚专用红扎古 拼装模型' }),
      batch143Pool,
      'ok',
      policy,
    );
    assert.equal(redZakuRes.confidence, 'MATCHED');
    assert.equal(redZakuRes.productId, 'pg-char-zaku');
    assert.equal(
      redZakuRes.candidates.some((c) => c.productId === 'pg-yamato'),
      false,
    );

    for (const phenexTitle of [
      '顺丰 万代 PG菲尼克斯 NT 1/60 独角兽3号机金鸟电镀高达拼装',
      '现货SF万代 PG 1/60 菲尼克斯NT 独角兽3号机 金鸟电镀高达拼装',
    ]) {
      const sig = parseOfferSignals(phenexTitle);
      assert.equal(sig.category, 'GUNDAM');
      assert.deepEqual(sig.gundam.aliasKeys, ['PHENEX']);
      assert.deepEqual(sig.gundam.internalConflicts, []);
      const res = classifyOffer(makeOffer({ title: phenexTitle }), batch143Pool, 'ok', policy);
      assert.equal(
        res.candidates.some((c) => c.productId === 'pg-rx78-3-g3'),
        false,
      );
    }

    // Item 9 & 10d: 官方扩展包/原装LED 精确匹配 EXPANSION_PACK SKU，且绝不污染本体 SKU
    const expansionCases = [
      ['现货 万代 PGU ν高达 牛高达 RX-93 原装LED灯组 拼装模型', 'pg-nu-led'],
      ['现货万代PGU牛高达用LED灯发光单元1/60 RX-93ν高达正品拼装模型', 'pg-nu-led'],
      [
        '【万代】 PB限定 PG 1/60 神圣 完美独角兽高达 RX-0 配件包 不含本体',
        'pg-perfectibility-divine',
      ],
      ['【万代】 PG 1/60 独角兽3号机 菲尼克斯NT扩张组件 高达模型配件包', 'pg-phenex-expansion'],
    ];
    for (const [title, expectedId] of expansionCases) {
      const res = classifyOffer(makeOffer({ title }), batch143Pool, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
      // 严防污染普通本体
      const bodyOnly = batch143Pool.filter(
        (p) =>
          !['pg-nu-led', 'pg-perfectibility-divine', 'pg-phenex-expansion'].includes(p.productId),
      );
      const vsBody = classifyOffer(makeOffer({ title }), bodyOnly, 'ok', policy);
      assert.equal(vsBody.confidence, 'UNMATCHED', `expansion must veto regular body: ${title}`);
    }

    // Item 10a/10b/10c: PG GP01 FB、RX78 2 空格归一化、PG 元祖 1.0 非pgu
    const pgClassicCases = [
      ['【万代】 PG 试作一号机 RX 78 GP01 FB 带整备架 1/60 高达拼装模型', 'pg-gp01-fb'],
      ['【万代】PG 1/60 RX78 2、元祖PGU高达2.0新版拼装模型', 'pgu-rx78-body'],
      ['初红标 万代 PG 元祖 1.0 rx-78-2 高达 拼装模型 日版 非pgu', 'pg-rx78-10'],
    ];
    for (const [title, expectedId] of pgClassicCases) {
      const res = classifyOffer(makeOffer({ title }), batch143Pool, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
    }

    // Item 11: 单条无官方价/无中位数低价底线防护（MGSD 40 元拦截为 price_suspicious，平价 HG/扩展包放行）
    const mgsd00Prod = batch143Pool.find((p) => p.productId === 'mgsd-00-raiser');
    assert.equal(applyPriceGuard(4000, null, null, false, policy, mgsd00Prod), 'price_suspicious');
    assert.equal(applyPriceGuard(24000, null, null, false, policy, mgsd00Prod), 'ok');

    const pgNuLedProd = batch143Pool.find((p) => p.productId === 'pg-nu-led');
    assert.equal(applyPriceGuard(61740, null, null, false, policy, pgNuLedProd), 'ok');
    assert.equal(applyPriceGuard(4000, null, null, false, policy, pgNuLedProd), 'price_suspicious');

    const hgBodyProd = extractProductSignals({
      id: 'hg-aerial',
      name: 'HG 1/144 风灵高达',
      aliases: [],
      category: 'GUNDAM',
      series: 'HG 1/144',
      modelCode: 'XVX-016',
      barcode: null,
      officialPriceCents: null,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    });
    assert.equal(applyPriceGuard(4800, null, null, false, policy, hgBodyProd), 'ok');
    assert.equal(applyPriceGuard(1000, null, null, false, policy, hgBodyProd), 'price_suspicious');

    // Item 13: 作品副标题“独角兽高达0096”不与刹帝利冲突，但真多机体合集仍严格拦截
    const kshatriyaRes = classifyOffer(
      makeOffer({ title: '现货 万代 MGSD 刹帝利 大青椒 独角兽高达0096 拼装模型' }),
      batch143Pool,
      'ok',
      policy,
    );
    assert.equal(kshatriyaRes.confidence, 'MATCHED');
    assert.equal(kshatriyaRes.productId, 'mgsd-kshatriya');

    for (const trueMultiUnicorn of [
      '现货 万代 MGSD 独角兽 刹帝利 套装 拼装模型',
      '万代 RG 元祖2.0 海牛 红异端 独角兽 拼装模型',
    ]) {
      const res = classifyOffer(makeOffer({ title: trueMultiUnicorn }), batch143Pool, 'ok', policy);
      assert.equal(res.confidence, 'AMBIGUOUS');
      assert.equal(res.reason, 'title_internal_conflict');
    }
  });

  it('resolves Task 146 matching accuracy, isolation, disambiguation, and non-Gundam RG recall fixes', () => {
    const pool146 = [
      extractProductSignals({
        id: 'mgsd-barbatos',
        name: 'MGSD 高达巴巴托斯',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'MGSD' } },
        category: 'GUNDAM',
        series: 'MGSD',
        modelCode: 'ASW-G-08',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mr-barbatos-lupus',
        name: 'METAL ROBOT魂 高达巴巴托斯 天狼座',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'METAL_ROBOT_SPIRITS' } },
        category: 'GUNDAM',
        series: 'METAL ROBOT魂',
        modelCode: 'ASW-G-08',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'mr-barbatos-lupus-rex',
        name: 'METAL ROBOT魂 高达巴巴托斯 天狼座 帝王',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'METAL_ROBOT_SPIRITS' } },
        category: 'GUNDAM',
        series: 'METAL ROBOT魂',
        modelCode: 'ASW-G-08',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-unicorn-base',
        name: 'PG 1/60 PG15 RX-0 独角兽高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG', scale: '1/60' } },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-unicorn-fa-exp',
        name: 'PG 1/60 RX-0 独角兽高达用FA扩展包',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60 扩展装备',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-unicorn-led',
        name: 'PG 1/60 独角兽高达用LED发光组件',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60 扩展装备',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-phenex-uc',
        name: 'PG 1/60 独角兽3号机PHENEX',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '网络限定版' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-phenex-nt',
        name: 'PG 1/60 独角兽高达3号机菲尼克斯(NT ver.)',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '网络限定版' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-perfectibility',
        name: 'PG 1/60 完美独角兽高达',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '网络限定版' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'RX-0',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-perfectibility-divine',
        name: 'PG 1/60 完美独角兽高达用神圣扩展套装',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60 扩展装备',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-exia-regular',
        name: 'PG 1/60 能天使高达',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG', scale: '1/60' } },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'GN-001',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-exia-gep',
        name: 'PG 1/60 能天使高达 豪华版（GEP）',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG', scale: '1/60' } },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'GN-001',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-exia-cyber-set',
        name: 'PG 1/60 能天使高达+战损用配件(赛博配色)',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '其他限定版' },
          gundam: { grade: 'PG', scale: '1/60' },
        },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'GN-001',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'pg-strike-rouge-sky',
        name: 'PG 1/60 MBF-02+AQM/E-X01 空装强袭嫣红 + FX-550 空中霸王',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'PG', scale: '1/60' } },
        category: 'GUNDAM',
        series: 'PG 1/60',
        modelCode: 'MBF-02',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-eva-01',
        name: 'RG EVA 初号机',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-eva-01-movie',
        name: 'RG EVA 初号机 (新·福音战士剧场版)',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-eva-01-night',
        name: 'RG EVA 初号机 (夜间战斗式样)',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-eva-01-dx',
        name: 'RG EVA 初号机 DX 运输台套装',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-eva-mark06',
        name: 'RG EVA Mark.06',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-eva-04',
        name: 'RG EVA 4号机',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-eva-03',
        name: 'RG EVA 3号机 ESV盾牌套装',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-eva-08',
        name: 'RG EVA 正规实用型 8号机α',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-av98-plus',
        name: 'RG AV-98Plus(英格拉姆·Plus)',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG 机动警察',
        modelCode: 'AV-98Plus',
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-goldy-marg',
        name: 'RG 黄金玛格',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG 勇者王',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
      extractProductSignals({
        id: 'rg-gaogaigar',
        name: 'RG 勇者王我王凯牙（GAOGAIGAR）',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG 勇者王',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      }),
    ];

    // Item 1: 巴巴托斯狼王/天狼座/帝王形态与 MGSD 常规巴巴托斯硬隔离
    for (const lupusTitle of [
      '万代 MGSD 巴巴托斯狼王 拼装模型',
      '万代 MGSD 巴巴托斯 天狼座 拼装模型',
      '万代 MGSD 巴巴托斯 帝王形态 拼装模型',
      '铁血科技 MGSD 巴巴托斯狼王 拼装模型',
    ]) {
      const res = classifyOffer(makeOffer({ title: lupusTitle }), pool146, 'ok', policy);
      assert.equal(res.confidence, 'UNMATCHED', `must hard-isolate: ${lupusTitle}`);
    }
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 MGSD 高达巴巴托斯 第四形态 拼装模型' }),
        pool146,
        'ok',
        policy,
      ).productId,
      'mgsd-barbatos',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL ROBOT魂 巴巴托斯狼王 天狼座帝王形态' }),
        pool146,
        'ok',
        policy,
      ).productId,
      'mr-barbatos-lupus-rex',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL ROBOT魂 巴巴托斯 天狼座 成品' }),
        pool146,
        'ok',
        policy,
      ).productId,
      'mr-barbatos-lupus',
    );

    // Item 2: applyPriceGuard 跨平台回退中位数阈值（淘宝 231 元对比拼多多 380 元中位数放行，明显低价 150 元仍拦截）
    assert.equal(applyPriceGuard(23100, null, 38000, true, policy, undefined, true), 'ok');
    assert.equal(
      applyPriceGuard(15000, null, 38000, true, policy, undefined, true),
      'price_suspicious',
    );
    // 同平台中位数保持严格 0.3 偏离阈值
    assert.equal(
      applyPriceGuard(23100, null, 38000, true, policy, undefined, false),
      'price_suspicious',
    );

    // Item 3 & 4: PG 独角兽 FA 扩展包 vs PG 独角兽 LED 发光组件完全隔离、零 ambiguous_margin
    const faAndLedCases = [
      ['【万代】 PB限定 PG 1/60 RX-0 独角兽高达用FA扩展包 拼装模型', 'pg-unicorn-fa-exp'],
      ['万代 PB PG 1/60 独角兽高达 FA 全装甲 扩展包', 'pg-unicorn-fa-exp'],
      ['万代 PG 1/60 独角兽二号机 报丧女妖 独角兽高达 LED发光灯30枚 拼装模型', 'pg-unicorn-led'],
      ['万代 PG 1/60 独角兽二号机 报丧女妖 LED发光灯30枚 灯组', 'pg-unicorn-led'],
      ['现货 万代 PG 1/60 独角兽高达 LED发光组件 拼装模型', 'pg-unicorn-led'],
    ];
    for (const [title, expectedId] of faAndLedCases) {
      const res = classifyOffer(makeOffer({ title }), pool146, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
    }

    // Item 5: 菲尼克斯 NT ver. / PHENEX / 完美独角兽 / 能天使豪华版(GEP) 精准归类无互杀
    const item5Cases = [
      ['【万代】 PB限定 PG 1/60 独角兽高达3号机 菲尼克斯 NT ver. 电镀金色', 'pg-phenex-nt'],
      ['顺丰 万代 PG菲尼克斯 NT 1/60 独角兽3号机金鸟电镀高达拼装', 'pg-phenex-nt'],
      ['【万代】 PB限定 PG 1/60 独角兽3号机 PHENEX 金鸟', 'pg-phenex-uc'],
      ['万代 PG 1/60 独角兽3号机 PHENEX 金鸟电镀', 'pg-phenex-uc'],
      ['【万代】 PB限定 PG 1/60 完美独角兽高达 RX-0 拼装模型', 'pg-perfectibility'],
      ['万代 PG 1/60 完美独角兽高达 拼装模型', 'pg-perfectibility'],
      ['现货 万代 PG 1/60 能天使高达 豪华版 GEP 带LED灯组 拼装模型', 'pg-exia-gep'],
      ['现货 万代 PG 1/60 能天使高达 灯光版 拼装模型', 'pg-exia-gep'],
      ['现货 万代 PG 1/60 能天使高达 GEP 拼装模型', 'pg-exia-gep'],
      ['现货 万代 PG 1/60 能天使高达 普通版 拼装模型', 'pg-exia-regular'],
    ];
    for (const [title, expectedId] of item5Cases) {
      const res = classifyOffer(makeOffer({ title }), pool146, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
    }

    // Item 7: PG 空装强袭嫣红 + 空中霸王组合套装正常匹配，不触发 multi_model
    const strikeRougeSkyRes = classifyOffer(
      makeOffer({ title: '万代 PG 1/60 空装强袭嫣红 空中霸王 拼装模型' }),
      pool146,
      'ok',
      policy,
    );
    assert.equal(strikeRougeSkyRes.confidence, 'MATCHED');
    assert.equal(strikeRougeSkyRes.productId, 'pg-strike-rouge-sky');

    // Item 8: 单配件包严禁串台到「本体 + 配件」套装 SKU，仅允许纯配件/扩展装备匹配
    for (const standaloneAccessoryTitle of [
      '【万代】 PG 1/60 能天使高达 战损用配件 赛博配色 配件包 不含主体',
      '万代 PG 1/60 能天使高达 战损 赛博配色 仅配件 不含本体',
      '万代 PG 1/60 能天使高达 战损用配件 赛博配色 单配件',
      '万代 PG 1/60 能天使高达 战损 赛博配色 配件包',
    ]) {
      const evalVsBodySet = evaluateCandidate(
        parseOfferSignals(standaloneAccessoryTitle),
        pool146.find((p) => p.productId === 'pg-exia-cyber-set'),
        policy,
      );
      assert.ok(
        evalVsBodySet.hardVetoes.includes('standalone_accessory_vs_body'),
        `expected standalone_accessory_vs_body veto for: ${standaloneAccessoryTitle}`,
      );
      const clsRes = classifyOffer(
        makeOffer({ title: standaloneAccessoryTitle }),
        pool146,
        'ok',
        policy,
      );
      assert.notEqual(clsRes.productId, 'pg-exia-cyber-set');
    }
    // 正品「本体 + 配件」套装报价正常命中本体+配件 SKU；纯配件包仍可命中纯扩展装备 SKU
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 PG 1/60 能天使高达+战损用配件 赛博配色 拼装模型' }),
        pool146,
        'ok',
        policy,
      ).productId,
      'pg-exia-cyber-set',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 PB限定 PG 1/60 神圣 完美独角兽高达 RX-0 配件包 不含本体' }),
        pool146,
        'ok',
        policy,
      ).productId,
      'pg-perfectibility-divine',
    );

    // Item 10: 非高达 RG（EVA / 勇者王 / 机动警察等）全部精准召回且互不串台
    const nonGundamRgCases = [
      ['万代 RG EVA Mark.06 新世纪福音战士 拼装模型', 'rg-eva-mark06'],
      ['万代 RG EVA 4号机 拼装模型', 'rg-eva-04'],
      ['万代 RG EVA 3号机 ESV盾牌套装 拼装模型', 'rg-eva-03'],
      ['万代 RG EVA 8号机α 新世纪福音战士 拼装模型', 'rg-eva-08'],
      ['万代 RG AV-98Plus 英格拉姆 Plus 机动警察 拼装模型', 'rg-av98-plus'],
      ['万代 RG 机动警察 AV-98Plus 英格拉姆 1号机 2号机 拼装模型', 'rg-av98-plus'],
      ['万代 RG AV-98Plus 拼装模型', 'rg-av98-plus'],
      ['万代 RG 黄金玛格 高鲁帝马克 勇者王 拼装模型', 'rg-goldy-marg'],
      ['万代 RG 黄金玛格 勇者王 拼装模型', 'rg-goldy-marg'],
      ['万代 RG 勇者王 我王凯牙 GAOGAIGAR 拼装模型', 'rg-gaogaigar'],
      ['万代 RG EVA 初号机 新·福音战士剧场版 拼装模型', 'rg-eva-01-movie'],
      ['万代 RG EVA 初号机 夜间战斗式样 拼装模型', 'rg-eva-01-night'],
      ['万代 RG EVA 初号机 DX 运输台套装 拼装模型', 'rg-eva-01-dx'],
      ['万代 RG EVA 初号机 拼装模型', 'rg-eva-01'],
    ];
    for (const [title, expectedId] of nonGundamRgCases) {
      const res = classifyOffer(makeOffer({ title }), pool146, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
    }
  });

  it('fixes RG 1/48 scale, SIDE-F/FF isolation, #40 RGU vs #01, EVA night/multi-edition & aliases, cross-grade RG+HG, plating/event-clear, and Guangzhou vs first-lot (148)', () => {
    const mkProduct = (id, name, extra = {}) =>
      extractProductSignals({
        id,
        name,
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          ...(extra.classification ? { classification: extra.classification } : {}),
          ...(extra.subCategory ? { source: { subCategory: extra.subCategory } } : {}),
          gundam: {
            grade: 'RG',
            ...(extra.scale !== undefined
              ? extra.scale
                ? { scale: extra.scale }
                : {}
              : { scale: '1/144' }),
          },
        },
        category: 'GUNDAM',
        series: extra.series ?? 'RG 1/144',
        modelCode: extra.modelCode ?? null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      });

    const pool148 = [
      mkProduct('rg-av98-plus', 'RG AV-98Plus(英格拉姆·Plus)', {
        series: 'RG 机动警察',
        modelCode: 'AV-98Plus',
        scale: null,
      }),
      mkProduct('rg-custom-48', 'RG 1/48 机动战舰抚子号 艾斯特巴利斯', {
        series: 'RG 非高达',
        modelCode: 'AE-01',
        scale: '1/48',
      }),
      mkProduct('rg-sazabi', 'RG 1/144 沙扎比', { modelCode: 'MSN-04' }),
      mkProduct('rg-sazabi-ff', 'RG 1/144 MSN-04FF 沙扎比', {
        modelCode: 'MSN-04FF',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-sazabi-ff-clear', 'RG 1/144 MSN-04FF 沙扎比 [透明配色]', {
        modelCode: 'MSN-04FF',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-sazabi-clear', 'RG 1/144 MSN-04 沙扎比[彩色透明版]', {
        modelCode: 'MSN-04',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-sazabi-special-coating', 'RG 1/144 MSN-04 沙扎比 特殊涂层版', {
        modelCode: 'MSN-04',
        subCategory: '网络限定版',
      }),
      mkProduct('rg-sazabi-mcp', 'RG 1/144 沙扎比 [Mechanical Core Plating]', {
        modelCode: 'MSN-04',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-sazabi-gz', 'RG 1/144 沙扎比 [彩色透明版] 高达动客广州', {
        modelCode: 'MSN-04',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-nu', 'RG 1/144 ν高达（牛高达）', { modelCode: 'RX-93' }),
      mkProduct('rg-nu-clear', 'RG 1/144 RX-93 ν高达[彩色透明版]', {
        modelCode: 'RX-93',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-nu-ff', 'RG 1/144 RX-93ff ν高达', {
        modelCode: 'RX-93ff',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-nu-ff-clear', 'RG 1/144 RX-93ff ν高达 彩透版', {
        modelCode: 'RX-93ff',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-nu-effect-set', 'RG 1/144 ν高达 浮游炮特效件套装', {
        modelCode: 'RX-93',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-nu-gz', 'RG 1/144 ν高达 [彩色透明版] 高达动客广州', {
        modelCode: 'RX-93',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-nu-first-lot', 'RG 1/144 ν高达(初次出厂配色Ver.)', {
        modelCode: 'RX-93',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-rx78-01', 'RG 1/144 #01 RX-78-2 高达', { modelCode: 'RX-78-2' }),
      mkProduct('rg-rx78-40', 'RG 1/144 #40 RX-78-2 高达 Ver.2.0', { modelCode: 'RX-78-2' }),
      mkProduct('rg-eva-01', 'RG EVA 初号机', { series: 'RG EVANGELION', scale: null }),
      mkProduct('rg-eva-01-night', 'RG EVA 初号机 (夜间战斗式样)', {
        series: 'RG EVANGELION',
        scale: null,
      }),
      mkProduct('rg-eva-01-dx', 'RG EVA 初号机 DX 运输台套装', {
        series: 'RG EVANGELION',
        scale: null,
      }),
      mkProduct('rg-eva-01-bili', 'RG EVA 初号机 彩透联名版 bilibili Ver.', {
        series: 'RG EVANGELION',
        scale: null,
      }),
      mkProduct('rg-eva-04', 'RG EVA 4号机', { series: 'RG EVANGELION', scale: null }),
      mkProduct('rg-akatsuki-base', 'RG 1/144 #41 拂晓高达(“大鹫”装备)', { modelCode: 'ORB-01' }),
      mkProduct('rg-akatsuki-shiranui', 'RG 1/144 拂晓高达用不知火背包＆HG宙斯魅影用连接件', {
        series: 'RG 1/144 扩展装备',
        subCategory: '网络限定版',
        classification: 'EXPANSION_PACK',
      }),
      mkProduct(
        'rg-akatsuki-zeus-set',
        'RG 1/144 拂晓高达(大鹫装备) & HG 1/144 宙斯魅影 + 连接件套装',
        { modelCode: 'ORB-01', subCategory: '其他限定版' },
      ),
      mkProduct('rg-seed-20th', 'RG 1/144 <机动战士高达SEED> 20周年纪念MS套装[金属色]', {
        subCategory: '其他限定版',
      }),
      mkProduct('rg-freedom', 'RG 1/144 #05 自由高达', { modelCode: 'ZGMF-X10A' }),
      mkProduct('rg-epyon-base', 'RG 1/144 #38 艾比安高达', { modelCode: 'OZ-13MS' }),
      mkProduct('rg-epyon-coated', 'RG 1/144 艾比安高达 [特别涂层版]', {
        modelCode: 'OZ-13MS',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-god-base', 'RG 1/144 神高达', { modelCode: 'GF13-017NJII' }),
      mkProduct('rg-god-hyper', 'RG 1/144 神高达 超级模式', {
        modelCode: 'GF13-017NJII',
        subCategory: '其他限定版',
      }),
      mkProduct('rg-god-clear', 'RG 1/144 神高达 实色透明版', {
        modelCode: 'GF13-017NJII',
        subCategory: '其他限定版',
      }),
    ];

    const byId = (id) => pool148.find((p) => p.productId === id);

    // 1. RG AV-98Plus(英格拉姆·Plus) 1/48 及非 1/144 RG 豁免比例冲突；普通 1/144 RG 高达仍拦截
    for (const title of [
      '万代 正品 RG 1/48 机动警察 AV-98Plus 英格拉姆 拼装模型',
      '现货 万代 RG 1/48 AV-98Plus 英格拉姆Plus 拼装模型',
    ]) {
      const res = classifyOffer(makeOffer({ title }), pool148, 'ok', policy);
      assert.equal(res.confidence, 'MATCHED', `expected MATCHED for: ${title}`);
      assert.equal(res.productId, 'rg-av98-plus');
    }
    const custom48Res = classifyOffer(
      makeOffer({ title: '万代 RG 1/48 AE-01 艾斯特巴利斯 拼装模型' }),
      pool148,
      'ok',
      policy,
    );
    assert.equal(custom48Res.confidence, 'MATCHED');
    assert.equal(custom48Res.productId, 'rg-custom-48');

    // 170 (#2): 取消固定线别比例互斥后，RG 1/48 与 RG 1/100 仍由 SKU 级 scale_mismatch 硬否决为 UNMATCHED
    for (const conflictTitle of [
      '万代 RG 1/48 RX-78-2 元祖高达 拼装模型',
      '万代 RG 1/100 自由高达 拼装模型',
    ]) {
      const res = classifyOffer(makeOffer({ title: conflictTitle }), pool148, 'ok', policy);
      assert.equal(res.confidence, 'UNMATCHED');
      assert.equal(res.reason, 'all_vetoed');
    }

    // 2. 福冈限定 SIDE-F / MSN-04FF / RX-93ff / RX93FF 不再触发 title_internal_conflict，并与普通版/普通彩透对称硬隔离
    const fukuokaPositiveCases = [
      ['万代 RG 1/144 MSN-04FF 沙扎比 SIDE-F 福冈限定 拼装模型', 'rg-sazabi-ff'],
      ['万代 基地限定 RG 1/144 MSN-04FF 沙扎比 SIDE-F 拼装模型', 'rg-sazabi-ff'],
      ['万代 RG 1/144 MSN-04FF 沙扎比 彩透版 SIDE-F 福冈限定', 'rg-sazabi-ff-clear'],
      ['万代 RG 1/144 RX-93ff ν高达 SIDE-F 福冈牛 拼装模型', 'rg-nu-ff'],
      ['万代 RG 1/144 彩透福冈牛高达 RX93FF SIDE-F 拼装模型', 'rg-nu-ff-clear'],
      ['万代 RG 1/144 彩透福冈牛高达 RX93FF', 'rg-nu-ff-clear'],
      ['万代 RG 1/144 RX-93 ν高达 彩色透明版 拼装模型', 'rg-nu-clear'],
    ];
    for (const [title, expectedId] of fukuokaPositiveCases) {
      const res = classifyOffer(makeOffer({ title }), pool148, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
    }
    // 彩透福冈牛高达 RX93FF 严禁串台进普通彩透牛；普通彩透牛亦严禁串台进福冈牛彩透
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 彩透福冈牛高达 RX93FF', originalPriceAmount: 39832 }),
        [byId('rg-nu-clear'), byId('rg-nu')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 福冈沙扎比 SIDE-F 拼装模型' }),
        [byId('rg-sazabi'), byId('rg-sazabi-clear')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 RX-93 ν高达 彩色透明版' }),
        [byId('rg-nu-ff-clear'), byId('rg-nu-ff')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );

    // 4. RG 元祖 #40 RGU 与 #01 硬隔离
    for (const rguTitle of [
      '现货 RG 元祖高达 #40 RGU 拼装模型正品 1/144',
      '万代 RGU 1/144 元祖高达 拼装模型',
      '万代 RG 1/144 #40 RX-78-2 元祖高达 拼装模型',
    ]) {
      const fullRes = classifyOffer(makeOffer({ title: rguTitle }), pool148, 'ok', policy);
      assert.equal(fullRes.confidence, 'MATCHED', `expected MATCHED for: ${rguTitle}`);
      assert.equal(fullRes.productId, 'rg-rx78-40');

      const vsV1 = classifyOffer(
        makeOffer({ title: rguTitle }),
        [byId('rg-rx78-01')],
        'ok',
        policy,
      );
      assert.equal(vsV1.confidence, 'UNMATCHED');
      assert.equal(vsV1.reason, 'all_vetoed');
    }
    const v1Match = classifyOffer(
      makeOffer({ title: '万代 RG 1/144 #01 RX-78-2 元祖高达 拼装模型' }),
      pool148,
      'ok',
      policy,
    );
    assert.equal(v1Match.confidence, 'MATCHED');
    assert.equal(v1Match.productId, 'rg-rx78-01');
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 #01 RX-78-2 元祖高达 1.0' }),
        [byId('rg-rx78-40')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );

    // 5. RG EVA 初号机夜战版对称硬隔离 + 普通豪华夜战版多选项标题拦截
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG EVA 初号机 夜战版 拼装模型' }),
        pool148,
        'ok',
        policy,
      ).productId,
      'rg-eva-01-night',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG EVA 初号机 夜战版 拼装模型' }),
        [byId('rg-eva-01')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG EVA 初号机 拼装模型 现货' }),
        [byId('rg-eva-01-night')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );
    for (const multiEditionTitle of [
      '万代 RG EVA 初号机 普通豪华夜战版 拼装模型',
      '万代 RG EVA 初号机 普通/豪华/夜战版 拼装模型',
      '万代 RG EVA 初号机 普通版 豪华版 拼装模型',
    ]) {
      const res = classifyOffer(makeOffer({ title: multiEditionTitle }), pool148, 'ok', policy);
      assert.equal(res.confidence, 'UNMATCHED', `must reject multi-edition: ${multiEditionTitle}`);
      assert.equal(res.reason, 'all_vetoed');
    }

    // 6. EVA 关键别名映射（B站联名/哔哩哔哩、输送台/豪华版DX带输送台套装、四号机/EVA-04/四号机白银装甲）
    const evaAliasCases = [
      ['万代 RG EVA 初号机 B站联名 彩透版 拼装模型', 'rg-eva-01-bili'],
      ['万代 RG EVA 初号机 哔哩哔哩 彩透版 拼装模型', 'rg-eva-01-bili'],
      ['万代 RG EVA 初号机 豪华版DX带输送台套装 拼装模型', 'rg-eva-01-dx'],
      ['万代 RG EVA 初号机 输送台套装 拼装模型', 'rg-eva-01-dx'],
      ['万代 RG EVA-04 四号机 拼装模型', 'rg-eva-04'],
      ['万代 RG EVA 新世纪福音战士 日版现货 四号机白银装甲 拼装模型', 'rg-eva-04'],
    ];
    for (const [title, expectedId] of evaAliasCases) {
      const res = classifyOffer(makeOffer({ title }), pool148, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
    }
    // 170 (#1): 无明确线别锚点（缺 RG）由前置线别门禁直接拦为 UNMATCHED (missing_line_anchor)
    const noLineEva04 = classifyOffer(
      makeOffer({ title: '日版现货 四号机白银装甲 拼装模型' }),
      pool148,
      'ok',
      policy,
    );
    assert.equal(noLineEva04.confidence, 'UNMATCHED');
    assert.equal(noLineEva04.reason, 'missing_line_anchor');

    // 7. 跨系列官方套装/连接件豁免 RG+HG 冲突，普通单系列仍拦 title_internal_conflict
    const crossSeriesCases = [
      ['万代 RG 1/144 拂晓高达用不知火背包 HG宙斯魅影用连接件', 'rg-akatsuki-shiranui'],
      ['万代 PB限定 RG 1/144 拂晓高达用不知火背包＆HG宙斯魅影用连接件', 'rg-akatsuki-shiranui'],
      ['万代 RG 1/144 拂晓高达 大鹫装备 HG 1/144 宙斯魅影 连接件套装', 'rg-akatsuki-zeus-set'],
      ['万代 RG 1/144 SEED 20周年纪念MS套装 自由正义神意 金属色', 'rg-seed-20th'],
      ['万代 RG自由 RG正义 HG神意 20周年纪念MS套装 金属漆', 'rg-seed-20th'],
      ['万代 RG自由 RG正义 HG神意 金属漆 拼装模型', 'rg-seed-20th'],
    ];
    for (const [title, expectedId] of crossSeriesCases) {
      const res = classifyOffer(makeOffer({ title }), pool148, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
    }
    const nonCrossSeriesConflict = classifyOffer(
      makeOffer({ title: '万代 RG HG 1/144 自由高达 拼装模型' }),
      pool148,
      'ok',
      policy,
    );
    assert.equal(nonCrossSeriesConflict.confidence, 'AMBIGUOUS');
    assert.equal(nonCrossSeriesConflict.reason, 'title_internal_conflict');

    // 8. 电镀/机械透明电镀/会场彩透/神高达明镜止水/艾比安EW电镀/特殊涂层无歧义/官方豪华版支架套装
    const finishAndEditionCases = [
      ['万代 RG 1/144 沙扎比 机械透明电镀 基地限定 拼装模型', 'rg-sazabi-mcp'],
      ['万代 RG 1/144 沙扎比 彩色机械透明电镀 拼装模型', 'rg-sazabi-mcp'],
      ['万代 RG 1/144 MSN-04 沙扎比 特殊涂层版 拼装模型', 'rg-sazabi-special-coating'],
      ['万代 RG 1/144 MSN-04 沙扎比 彩色透明 会场限定 拼装模型', 'rg-sazabi-clear'],
      ['万代 RG 1/144 艾比安EW 电镀 基地限定 拼装模型', 'rg-epyon-coated'],
      ['万代 RG 1/144 神高达 明镜止水超级模式 金色电镀 拼装模型', 'rg-god-hyper'],
      ['万代 RG 1/144 牛高达 支架浮游炮特效豪华版 拼装模型', 'rg-nu-effect-set'],
    ];
    for (const [title, expectedId] of finishAndEditionCases) {
      const res = classifyOffer(makeOffer({ title }), pool148, 'ok', policy);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId);
    }
    // 机械透明电镀与特殊涂层版互不串台；神高达明镜止水电镀不串台到普通版或实色透明版
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 沙扎比 机械透明电镀' }),
        [byId('rg-sazabi-special-coating'), byId('rg-sazabi-clear'), byId('rg-sazabi')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 神高达 明镜止水超级模式 金色电镀' }),
        [byId('rg-god-base'), byId('rg-god-clear')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );

    // 9. 地区/活动限定彩透（广州限定/动客广州/高达动客）与初次出厂配色Ver. 硬隔离
    const guangzhouRes = classifyOffer(
      makeOffer({
        title: '万代 RG 1/144 牛高达 广州限定 透明 拼装模型',
        originalPriceAmount: 35500,
      }),
      pool148,
      'ok',
      policy,
    );
    assert.equal(guangzhouRes.confidence, 'MATCHED');
    assert.equal(guangzhouRes.productId, 'rg-nu-gz');

    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 沙扎比 动客广州 彩透 拼装模型' }),
        pool148,
        'ok',
        policy,
      ).productId,
      'rg-sazabi-gz',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 ν高达 初次出厂配色Ver. 基地限定' }),
        pool148,
        'ok',
        policy,
      ).productId,
      'rg-nu-first-lot',
    );
    for (const gzTitle of [
      '万代 RG 1/144 牛高达 广州限定 透明 拼装模型',
      '万代 RG 1/144 牛高达 动客广州 彩透 拼装模型',
      '万代 RG 1/144 牛高达 高达动客 拼装模型',
    ]) {
      const vsFirstLot = classifyOffer(
        makeOffer({ title: gzTitle }),
        [byId('rg-nu-first-lot')],
        'ok',
        policy,
      );
      assert.equal(
        vsFirstLot.confidence,
        'UNMATCHED',
        `must hard-isolate from first-lot: ${gzTitle}`,
      );
      assert.equal(vsFirstLot.reason, 'all_vetoed');
    }
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 ν高达 初次出厂配色Ver.' }),
        [byId('rg-nu-gz'), byId('rg-nu-clear'), byId('rg-nu')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );
  });

  it('covers Task 151 global matching rules: multi-option isolation, regional/variant/family isolation, mis-reject fixes, and normalization (151)', () => {
    const policy = createMatchPolicy();
    const mkProduct = (id, name, opts = {}) =>
      extractProductSignals({
        id,
        name,
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          ...(opts.classification ? { classification: opts.classification } : {}),
          ...(opts.subCategory ? { source: { subCategory: opts.subCategory } } : {}),
          gundam: {
            grade: opts.grade ?? 'RG',
            ...(opts.scale !== undefined ? { scale: opts.scale } : {}),
          },
        },
        category: 'GUNDAM',
        series: opts.series ?? 'RG 1/144',
        modelCode: opts.modelCode ?? null,
        barcode: null,
        officialPriceCents: opts.officialPriceCents ?? null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      });

    const pool151 = [
      mkProduct('rg-eva01', 'RG EVA 初号机', {
        series: 'RG EVANGELION',
        subCategory: 'EVANGELION系列',
        officialPriceCents: 21600,
      }),
      mkProduct('rg-eva01-dx', 'RG EVA 初号机 DX 运输台套装', {
        series: 'RG EVANGELION',
        subCategory: 'EVANGELION系列',
        officialPriceCents: 31200,
      }),
      mkProduct('rg-eva01-bili', 'RG EVA 初号机 彩透联名版 bilibili Ver.', {
        series: 'RG EVANGELION',
        subCategory: 'EVANGELION系列',
        officialPriceCents: 33300,
      }),
      mkProduct('rg-eva02', 'RG EVA 正规实用型 2号机', {
        series: 'RG EVANGELION',
        subCategory: 'EVANGELION系列',
        officialPriceCents: 21600,
      }),
      mkProduct('rg-eva04', 'RG EVA 4号机', {
        series: 'RG EVANGELION',
        subCategory: 'EVANGELION系列',
        officialPriceCents: 28800,
      }),
      mkProduct('mb-eva00', 'METAL BUILD EVA零号机/零号机(改)', {
        grade: 'METAL_BUILD',
        series: 'METAL BUILD',
        subCategory: '普通版',
        officialPriceCents: 132000,
      }),
      mkProduct('rg-sazabi-clear', 'RG 1/144 MSN-04 沙扎比[彩色透明版]', {
        modelCode: 'MSN-04',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 21600,
      }),
      mkProduct('rg-sazabi-gz', 'RG 1/144 沙扎比 [彩色透明版] 高达动客广州', {
        modelCode: 'MSN-04',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 44200,
      }),
      mkProduct('rg-nu-clear', 'RG 1/144 RX-93 ν高达[彩色透明版]', {
        modelCode: 'RX-93',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 22560,
      }),
      mkProduct('rg-nu-hws-clear', 'RG 1/144 ν高达HWS 透明版', {
        modelCode: 'FA-93HWS',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 28800,
      }),
      mkProduct('rg-nu-ti', 'RG 1/144 RX-93 ν高达 [Titanium Finish]', {
        modelCode: 'RX-93',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 40800,
      }),
      mkProduct('rg-00r-clear', 'RG 1/144 GN-0000+GNR-010 00 RAISER 彩色透明Ver.', {
        modelCode: 'GN-0000+GNR-010',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 14400,
      }),
      mkProduct('rg-00r-ta-clear', 'RG 1/144 00高达+00 Raiser (TRANS-AM彩透)', {
        modelCode: 'GN-0000+GNR-010',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 15840,
      }),
      mkProduct('rg-00r-ta-trans', 'RG 1/144 GN-0000+GNR-010 00 RAISER Trans-AM 透明Ver.', {
        modelCode: 'GN-0000+GNR-010',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 14400,
      }),
      mkProduct('rg-gold-mina', 'RG 1/144 #24 异端高达金色机天 蜜纳', {
        modelCode: 'MBF-P01',
        scale: '1/144',
        subCategory: '普通版',
        officialPriceCents: 14400,
      }),
      mkProduct('rg-gold-amatsu', 'RG 1/144 MBF-P01-Re 异端高达金色机 天', {
        modelCode: 'MBF-P01-Re',
        scale: '1/144',
        subCategory: '网络限定版',
        officialPriceCents: 15360,
      }),
      mkProduct('mgsd-wing-clear', 'MGSD 飞翼高达零式EW [透明配色]', {
        grade: 'MGSD',
        series: 'MGSD',
        modelCode: 'XXXG-00W0',
        subCategory: '限定版',
        officialPriceCents: 26400,
      }),
      mkProduct('rg-unicorn-twc', 'RG 1/144 RX-0 独角兽高达 Ver.TWC', {
        modelCode: 'RX-0',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 19200,
      }),
      mkProduct('rg-unicorn-twc-light', 'RG 1/144 RX-0 独角兽高达[毁灭模式] Ver.TWC 发光不可动版', {
        modelCode: 'RX-0',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 48000,
      }),
      mkProduct('rg-unicorn-gold', 'RG 1/144 RX-0 独角兽高达 金色电镀限定版', {
        modelCode: 'RX-0',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 38400,
      }),
      mkProduct('rg-unicorn-bili10', 'RG 1/144 RX-0 独角兽高达 哔哩哔哩10周年Ver.', {
        modelCode: 'RX-0',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 29900,
      }),
      mkProduct('rg-phenex-nt', 'RG 1/144 RX-0 独角兽高达3号机 菲尼克斯(Narrative Ver.)', {
        modelCode: 'RX-0',
        scale: '1/144',
        subCategory: '网络限定版',
        officialPriceCents: 55680,
      }),
      mkProduct('rg-zeta3', 'RG 1/144 MSZ-006-3 Z高达3号机', {
        modelCode: 'MSZ-006-3',
        scale: '1/144',
        subCategory: '网络限定版',
        officialPriceCents: 15360,
      }),
      mkProduct('rg-strike-sky-clear', 'RG 1/144 空装强袭高达&空中霸王 炮装/剑装背包套装[彩透版]', {
        modelCode: 'GAT-X105',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 24000,
      }),
      mkProduct('rg-06-skygrasper', 'RG 1/144 #06 空中霸王+强袭高达炮击/剑装背包', {
        series: 'RG 1/144 扩展装备',
        scale: '1/144',
        classification: 'EXPANSION_PACK',
        subCategory: '普通版',
        officialPriceCents: 12000,
      }),
      mkProduct('rg-exia-r2', 'RG 1/144 GN-001REII 能天使高达 R2', {
        modelCode: 'GN-001REII',
        scale: '1/144',
        subCategory: '网络限定版',
        officialPriceCents: 12000,
      }),
      mkProduct('rg-perfect-strike-sh', 'RG 1/144 完美强袭[机械光泽注塑版] Ver.高达动客上海', {
        modelCode: 'GAT-X105',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 39900,
      }),
      mkProduct('rg-rouge-grand-slam', 'RG 1/144 MBF-02 嫣红强袭高达 Grand Slam装备型', {
        modelCode: 'MBF-02',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 14400,
      }),
      mkProduct('mb-rouge-grand-slam', 'METAL BUILD 嫣红强袭高达 斩舰刀装备型', {
        grade: 'METAL_BUILD',
        series: 'METAL BUILD',
        modelCode: 'MBF-02',
        subCategory: '限定版',
        officialPriceCents: 142560,
      }),
      mkProduct('rg-00q-fs-clear', 'RG 1/144 GNT-0000/FS 量子型00全刃式 透明Ver.', {
        modelCode: 'GNT-0000/FS',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 16320,
      }),
      mkProduct('rg-blue-frame', 'RG 1/144 MBF-P03 异端高达蓝色机', {
        modelCode: 'MBF-P03',
        scale: '1/144',
        subCategory: '网络限定版',
        officialPriceCents: 13440,
      }),
      mkProduct('rg-blue-frame-plated', 'RG 1/144 MBF-P03 异端高达蓝色机 珍珠电镀Ver.', {
        modelCode: 'MBF-P03',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 19200,
      }),
      mkProduct('rg-x1-ti', 'RG 1/144 XM-X1 海盗高达X1 [Titanium Finish]', {
        modelCode: 'XM-X1',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 26400,
      }),
      mkProduct('rg-x1-clear', 'RG 1/144 海盗高达 X-1 彩色透明版', {
        modelCode: 'XM-X1',
        scale: '1/144',
        subCategory: '其他限定版',
        officialPriceCents: 12000,
      }),
    ];
    const byId = (id) => pool151.find((p) => p.productId === id);

    // #1 多选项与空格缩写多机体拦截（不误伤单品 DX 套装和 MB 零号机/零号机(改)）
    for (const badTitle of [
      '万代 RG EVA 初号机 普通版 DX豪华版 拼装模型',
      '万代 RG EVA 初号机 普通版 DX豪华版输送台 拼装模型',
      '万代 RG EVA 初号机 零 八号 DX 运输台 拼装模型',
    ]) {
      const res = classifyOffer(makeOffer({ title: badTitle }), pool151, 'ok', policy);
      assert.equal(res.confidence, 'UNMATCHED', `must block multi-option/unit: ${badTitle}`);
      assert.equal(res.reason, 'all_vetoed');
    }
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL BUILD EVA零号机/零号机(改) 现货' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'mb-eva00',
    );

    // #2 广州会场 -> 高达动客广州，并与普通彩透版硬隔离
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 Rg 沙扎比 彩透 广州会场基地限定 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-sazabi-gz',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 Rg 沙扎比 彩透 广州会场基地限定' }),
        [byId('rg-sazabi-clear')],
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );

    // #3 NuHWS / 重牛 与 三红 / TRANS-AM 硬隔离与精准归类
    for (const hwsTitle of [
      '万代 RG 1/144 NuHWS 彩透 透明版 拼装模型',
      '万代 RG 1/144 重牛 彩色透明 拼装模型',
      '万代 RG 1/144 RX-93 ν高达 NuHWS 透明版',
    ]) {
      assert.equal(
        classifyOffer(makeOffer({ title: hwsTitle }), pool151, 'ok', policy).productId,
        'rg-nu-hws-clear',
      );
      assert.equal(
        classifyOffer(makeOffer({ title: hwsTitle }), [byId('rg-nu-clear')], 'ok', policy).reason,
        'all_vetoed',
      );
    }
    for (const taTitle of [
      '万代 RG 1/144 00 RAISER 三红 彩色透明Ver.',
      '万代 RG 00R 00 RAISER 三红彩色透带地台 拼装模型',
    ]) {
      assert.equal(
        classifyOffer(makeOffer({ title: taTitle }), pool151, 'ok', policy).productId,
        'rg-00r-ta-clear',
      );
      assert.equal(
        classifyOffer(makeOffer({ title: taTitle }), [byId('rg-00r-clear')], 'ok', policy).reason,
        'all_vetoed',
      );
    }
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 00 RAISER 三红 透明Ver.' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-00r-ta-trans',
    );

    // #4 金色异端炮击型硬隔离 + 连字符归一化 MBF-P-01-Re <-> MBF-P01-Re + 金异端 天
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 异端高达金色机 金色异端 炮击型 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 MBF-P-01-Re 金异端 天 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-gold-amatsu',
    );
    assert.equal(
      classifyOffer(makeOffer({ title: '万代 RG 1/144 金异端 天 拼装模型' }), pool151, 'ok', policy)
        .productId,
      'rg-gold-amatsu',
    );

    // #5 SDCS 在 L2 也硬隔离不漂移进 MGSD
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 SDCS 飞翼高达零式 掉毛 EW 彩色透明' }),
        pool151,
        'ok',
        policy,
      ).reason,
      'all_vetoed',
    );

    // #6 常规款官价锚定保护：高价直邮拉高空库/历史中位数至 600 元时，202-398 元正品放行，80 元异常低价仍拦截
    const evaRegular = byId('rg-eva01');
    assert.equal(
      applyPriceGuard(20200, 21600, 60000, false, policy, evaRegular, false, true),
      'ok',
    );
    assert.equal(
      applyPriceGuard(39800, 21600, 60000, false, policy, evaRegular, false, true),
      'ok',
    );
    assert.equal(
      applyPriceGuard(9500, 21600, 60000, false, policy, evaRegular, false, false),
      'price_suspicious',
    );

    // #10 Ver.TWC 与 发光不可动版 精准区分且兼容粘连/空格写法
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 RX-0 独角兽高达TWC 基地限定' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-unicorn-twc',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 RX-0 独角兽高达 TWC 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-unicorn-twc',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 RX-0 独角兽高达 Ver.TWC 发光不可动版' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-unicorn-twc-light',
    );

    // #11 金色电镀版、菲尼克斯NT、阿姆罗Z3 误杀修复
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 RX-0 独角兽高达 金色电镀版' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-unicorn-gold',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG RX-0 电镀3号机 菲尼克斯NT拼装独角兽' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-phenex-nt',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 MSZ-006-3 ZETA高达三号机 阿姆罗Z3高达' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-zeta3',
    );

    // #12 强袭&空中霸王彩透套装 与 #06 FX-550 空中霸王 误杀修复
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 强袭 突击 彩透 剑炮 空装背包 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-strike-sky-clear',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 06 FX-550 空中霸王 重炮+巨剑强袭背包 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-06-skygrasper',
    );

    // #13 PB/会场限定溢价上限放宽：RG 能天使 R2（官价 120 元）378 元放行，超 6x（750 元）仍拦截
    const exiaR2 = byId('rg-exia-r2');
    assert.equal(isSpecialProductSignals(exiaR2), true);
    assert.equal(applyPriceGuard(37800, 12000, null, true, policy, exiaR2), 'ok');
    assert.equal(applyPriceGuard(75000, 12000, null, true, policy, exiaR2), 'price_outlier');

    // #14 RG EVA 4号机 召回修复（含无 PB 与带 PB限定 两种写法）
    assert.equal(
      classifyOffer(
        makeOffer({ title: '新世纪福音战士4号机 RG EVA四号机白银装甲' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-eva04',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 PB限定 新世纪福音战士4号机 RG EVA四号机白银装甲' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-eva04',
    );

    // #15 B站联名 EVA 初号机 彩透省略豁免
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG EVA 初号机 B站联名 bilibili 限定 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-eva01-bili',
    );

    // #16 限定后缀与装备别名补齐（RG + METAL BUILD 全库生效）
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 完美强袭 机械光泽注塑 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-perfect-strike-sh',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 MBF-02 嫣红强袭高达 斩舰刀 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-rouge-grand-slam',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL BUILD 嫣红强袭高达 Grand Slam装备型 现货' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'mb-rouge-grand-slam',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 全刃式00Q 透明版 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-00q-fs-clear',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 00Q全刃 彩透版 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-00q-fs-clear',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 蓝色异端 异端高达蓝色机 电镀透明版' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-blue-frame-plated',
    );

    // #17 Titanium Finish <-> 钛电镀 / 钛合金钛电镀色 双向等价
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 海盗高达X1 钛合金钛电镀色 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-x1-ti',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 RX-93 牛高达 钛电镀 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-nu-ti',
    );

    // #18 中文数字与型号符号全局归一化
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 独角兽高达 哔哩哔哩十周年Ver.' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-unicorn-bili10',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG EVA 二号机 正规实用型 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-eva02',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 海盗X1 彩色透明版 拼装模型' }),
        pool151,
        'ok',
        policy,
      ).productId,
      'rg-x1-clear',
    );
  });

  it('covers Task 161 consolidated 24 matching fixes with anti-regression guards', () => {
    const makeProduct = (overrides) => ({
      category: 'GUNDAM',
      barcode: null,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      ...overrides,
    });
    const pool161 = [
      extractProductSignals(
        makeProduct({
          id: 'rg-z-base',
          name: 'RG 1/144 #10 Z高达',
          series: 'RG 1/144',
          modelCode: 'MSZ-006',
          officialPriceCents: 12382,
          aliases: {
            v: 2,
            source: { subCategory: '普通版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-z3',
          name: 'RG 1/144 MSZ-006-3 Z高达3号机',
          series: 'RG 1/144',
          modelCode: 'MSZ-006-3',
          officialPriceCents: 13207,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-z-biosensor',
          name: 'RG 1/144 MSZ-006 Z高达 生体感知器发动配色版',
          series: 'RG 1/144',
          modelCode: 'MSZ-006',
          officialPriceCents: 12382,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-z-limited-color',
          name: 'RG 1/144 MSZ-006 Z高达 LIMITED COLOR Ver.',
          series: 'RG 1/144',
          modelCode: 'MSZ-006',
          officialPriceCents: 13207,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-sf-sky-wings',
          name: 'RG 1/144 强袭自由高达扩充特效零件“天空之翼”',
          series: 'RG 1/144 扩展装备',
          modelCode: null,
          officialPriceCents: 7429,
          aliases: {
            v: 2,
            classification: 'EXPANSION_PACK',
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-perfectibility',
          name: 'RG 1/144 RX-0 完美独角兽高达',
          series: 'RG 1/144',
          modelCode: 'RX-0',
          officialPriceCents: 28890,
          aliases: {
            v: 2,
            source: { subCategory: '其他限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-perfectibility-bd',
          name: 'RG 1/144 RX-0 完美独角兽高达 BD Ver.',
          series: 'RG 1/144',
          modelCode: 'RX-0',
          officialPriceCents: 268268,
          aliases: {
            v: 2,
            source: { subCategory: '其他限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-rouge-iwsp',
          name: 'RG 1/144 嫣红强袭高达 I.W.S.P.装备',
          series: 'RG 1/144',
          modelCode: 'MBF-02',
          officialPriceCents: 12382,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-rouge-base',
          name: 'RG 1/144 MBF-02 嫣红强袭高达',
          series: 'RG 1/144',
          modelCode: 'MBF-02',
          officialPriceCents: 10318,
          aliases: {
            v: 2,
            source: { subCategory: '其他限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-destiny-deactive',
          name: 'RG 1/144 ZGMF-X42S 命运高达 PS装甲未启动模式',
          series: 'RG 1/144',
          modelCode: 'ZGMF-X42S',
          officialPriceCents: 10318,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-strike-deactive',
          name: 'RG 1/144 GAT-X105 强袭高达 PS装甲未启动模式',
          series: 'RG 1/144',
          modelCode: 'GAT-X105',
          officialPriceCents: 8254,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-g3-v1',
          name: 'RG 1/144 RX-78-3 G-3高达',
          series: 'RG 1/144',
          modelCode: 'RX-78-3',
          officialPriceCents: 10731,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-rx78-v2',
          name: 'RG 1/144 #40 RX-78-2 高达 Ver.2.0',
          series: 'RG 1/144',
          modelCode: 'RX-78-2',
          officialPriceCents: 15683,
          aliases: {
            v: 2,
            source: { subCategory: '普通版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-rx78-ca',
          name: 'RG 1/144 RX-78/C.A 夏亚专用高达',
          series: 'RG 1/144',
          modelCode: 'RX-78/C.A',
          officialPriceCents: 10318,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-exia-astraea-exp',
          name: 'RG 1/144 GNY-001 能天使高达用正义女神高达配件',
          series: 'RG 1/144 扩展装备',
          modelCode: 'GNY-001',
          officialPriceCents: 7429,
          aliases: {
            v: 2,
            classification: 'EXPANSION_PACK',
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-char-zaku',
          name: 'RG 1/144 #02 夏亚专用扎古II',
          series: 'RG 1/144',
          modelCode: 'MS-06S',
          officialPriceCents: 10318,
          aliases: {
            v: 2,
            source: { subCategory: '普通版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-char-zgok',
          name: 'RG 1/144 #16 夏亚专用魔蟹',
          series: 'RG 1/144',
          modelCode: 'MSM-07S',
          officialPriceCents: 10318,
          aliases: {
            v: 2,
            source: { subCategory: '普通版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-mass-zgok',
          name: 'RG 1/144 MSM-07 量产型魔蟹',
          series: 'RG 1/144',
          modelCode: 'MSM-07',
          officialPriceCents: 10318,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'mr-seed-zgok',
          name: 'METAL ROBOT魂 魔蟹（SEED FREEDOM Ver.）',
          series: 'METAL ROBOT魂',
          modelCode: 'ZGMF-MM07',
          officialPriceCents: 86258,
          aliases: {
            v: 2,
            source: { subCategory: '限定及特别版' },
            gundam: { grade: 'METAL_ROBOT_SPIRITS' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-00-7s',
          name: 'RG 1/144 GN-0000 GNHW/7S 00七剑高达',
          series: 'RG 1/144',
          modelCode: 'GN-0000GNHW/7S',
          officialPriceCents: 12382,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-00-7sgd2',
          name: 'RG 1/144 GN-0000GNHW/7SGD2 七剑/G00高达监察者型',
          series: 'RG 1/144',
          modelCode: 'GN-0000GNHW/7SGD2',
          officialPriceCents: 14445,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-gold-mina',
          name: 'RG 1/144 #24 异端高达金色机天 蜜纳',
          series: 'RG 1/144',
          modelCode: 'MBF-P01',
          officialPriceCents: 12382,
          aliases: {
            v: 2,
            source: { subCategory: '普通版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-gold-hana',
          name: 'RG 1/144 MBF-P01-Re3 异端高达金色机天 哈娜',
          series: 'RG 1/144',
          modelCode: 'MBF-P01-Re3',
          officialPriceCents: 12382,
          aliases: {
            v: 2,
            source: { subCategory: '网络限定版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
      extractProductSignals(
        makeProduct({
          id: 'rg-shining',
          name: 'RG 1/144 #42 闪光高达',
          series: 'RG 1/144',
          modelCode: 'GF13-017NJ',
          officialPriceCents: 14445,
          aliases: {
            v: 2,
            source: { subCategory: '普通版' },
            gundam: { grade: 'RG', scale: '1/144' },
          },
        }),
      ),
    ];

    // #1: Z3 Z高达3号 / ZETA三号机 归正至 Z3，绝不串台至生体感知器；BIO_SENSOR 独立隔离；非高达语境裸 Z3 不误触
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 PB限定 RG 1/144 Z3 Z高达3号 ZETA三号机 阿姆罗配色' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-z3',
    );
    assert.equal(extractCollabKey('RG 1/144 MSZ-006 Z高达 生体感知器发动配色版'), 'BIO_SENSOR');
    assert.deepEqual(extractAliasKeys('宝马 Z3 车模 1/18 合金模型'), []);

    // #2 & #14: 天空之翼映射 WINGS_OF_LIGHT + RG1/144 连写识别 + 扩展包 50 元 L4 底线
    assert.equal(
      extractVariantKey('RG 1/144 强袭自由高达扩充特效零件“天空之翼”'),
      'WINGS_OF_LIGHT',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】拼装模型 RG1/144 强袭自由天空之翼光之翼配件包PB限定模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-sf-sky-wings',
    );
    const rgSkyWingsProd = pool161.find((p) => p.productId === 'rg-sf-sky-wings');
    assert.equal(
      applyPriceGuard(2800, null, null, true, policy, rgSkyWingsProd),
      'price_suspicious',
    );

    // #3: 独角兽高达完美版 -> PERFECTIBILITY，且与 BD Ver. 隔离不触发 ambiguous_margin
    assert.equal(
      classifyOffer(
        makeOffer({ title: '日本直邮RG 1/144 独角兽高达完美版 高达基地限定 模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-perfectibility',
    );
    assert.equal(extractVariantKey('万代 RG 1/144 独角兽高达 完美品相 盒好'), null);

    // #4: IWSP 硬隔离通贩嫣红强袭，且 PB 独占 IWSP 兼容 offer 省略 PB
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【孩仕宝】玩具模型 高达 RG SEED 嫣红强袭高达 I.W.S.P装备' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-rouge-iwsp',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 1/144 嫣红强袭高达 拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      null,
    );

    // #8: DEACTIVE_MODE 覆盖未启动配色 / 独立未启动，排除否定表述
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 拼装模型 RG 1/144 Destiny 命运高达 未启动配色 PB限定' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-destiny-deactive',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】PB限定RG 1/144 SEED 未启动 命运高达 Destiny Gundam' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-destiny-deactive',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 RG 1/144 AT-X105 强袭未启动 突击 高达 PB限定 拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-strike-deactive',
    );
    assert.equal(extractCollabKey('万代 RG 1/144 命运高达 非未启动版 普通配色'), null);

    // #9 & #13: RX-78-3 + G-3 折叠无 multi_model；纯 PB RX78_3 兼容“限定”
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 PB限定 RG 1/144 RX-78-3 G-3高达 元祖G3配色 拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-g3-v1',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 限定 RG 1/144 RX-78-3 G3 高达 元祖G3配色 拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-g3-v1',
    );

    // #10: 官配跨机扩展包 EXIA + ASTRAEA 豁免 multi_model，非扩展双机体仍触发 title_internal_conflict
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 PB限定 RG 1/144 EXIA 能天使正义女神配件包 拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-exia-astraea-exp',
    );
    const nonExpDualRes = classifyOffer(
      makeOffer({ title: '万代 RG 1/144 能天使高达 正义女神高达 拼装模型' }),
      pool161,
      'ok',
      policy,
    );
    assert.equal(nonExpDualRes.confidence, 'AMBIGUOUS');
    assert.equal(nonExpDualRes.reason, 'title_internal_conflict');

    // #11 L2 协同: 万代 RG RX-78-2 元祖 Ver.2.0 修复版 不误打 REPAIR 变体，精准匹配 #40 Ver.2.0
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代现货正品 RG 1/144 RX-78-2高达 元祖Ver.2.0修复版 拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-rx78-v2',
    );

    // #12: CHAR_ZAKU_II + 空格“夏亚 红扎古”不再误触发 multi_model
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 拼装模型 RG 02 2 1/144 MS-06S Zaku II 夏亚 红扎古 现货' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-char-zaku',
    );

    // #14 + 170 (#1): RG1/144 / MG1/100 / PG1/60 / RG00R / RG17144 紧贴数字保留 grade，字母粘连 RGZ/RGB 仍排除
    assert.deepEqual(parseOfferSignals('万代 MG1/100 自由高达2.0').gundam.grades, ['MG']);
    assert.deepEqual(parseOfferSignals('万代 PG1/60 独角兽高达').gundam.grades, ['PG']);
    assert.deepEqual(parseOfferSignals('万代 RG00R 三红 拼装模型').gundam.grades, ['RG']);
    assert.deepEqual(
      parseOfferSignals('【万代】RG17144飞翼高达零式EWZEROWING拼装模型').gundam.grades,
      ['RG'],
    );
    assert.equal(extractVariantKey('【万代】RG17144飞翼高达零式EWZEROWING拼装模型'), 'EW');

    // #15: RX-78/C.A 保留完整型号并拥有专属 RX78_CA alias，不再沦为漂移磁铁
    const rx78CaSig = parseOfferSignals('RG 1/144 RX-78/C.A 夏亚专用高达');
    assert.deepEqual(rx78CaSig.gundam.modelFamilies, ['RX-78/C.A']);
    assert.deepEqual(rx78CaSig.gundam.aliasKeys, ['RX78_CA']);

    // #17: 连续否定线别完整屏蔽后续线别与比例
    const chainNeg1 = parseOfferSignals('日版万代 HCM PRO 08 RX-78-3 高达 G-3 非 ROBOT魂 RG');
    assert.deepEqual(chainNeg1.gundam.grades, []);
    assert.ok(chainNeg1.gundam.negatedGrades.includes('ROBOT_SPIRITS'));
    assert.ok(chainNeg1.gundam.negatedGrades.includes('RG'));
    const chainNeg2 = parseOfferSignals(
      '日版万代 透明限定版 量产型魔蟹 1/288 非HGUC 1/144 RG ROBOT魂',
    );
    assert.deepEqual(chainNeg2.gundam.grades, []);
    assert.ok(chainNeg2.gundam.negatedGrades.includes('HGUC'));
    assert.ok(chainNeg2.gundam.negatedGrades.includes('RG'));
    assert.ok(chainNeg2.gundam.negatedGrades.includes('ROBOT_SPIRITS'));

    // #18: 量产型魔蟹 MSM 07 空格归正、绝不串台夏亚专用魔蟹；存量 SEED 魔蟹回归不断裂
    assert.equal(
      classifyOffer(
        makeOffer({ title: '日本直邮Bandai万代 手办模型RG 1/144 MSM 07 量产型Z′Gok魔蟹' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-mass-zgok',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 PB RG 1/144 MSM-07 量产型魔蟹 水陆两用 高达 限定' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-mass-zgok',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 RG 16 1/144 红彗星夏亚专用魔蟹 Z′Gok MSM-07S 拼装' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-char-zgok',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL ROBOT魂 魔蟹 ZGMF-MM07 限定 现货' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'mr-seed-zgok',
    );

    // #19: OO_SEVEN_SWORD 完整覆盖 + INSPECTION 隔离红七剑/检察官 + 裸 Seven Sword/G 不误归 INSPECTION + 00R+七剑抑制 OO_RAISER
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 正版PB限定 RG00高达 00 OO Seven Swords/G 七剑G 拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-00-7s',
    );
    assert.equal(extractVariantKey('PG 1/60 00高达七剑/G'), null);
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】PB限定RG 00高达 OO Seven Swords/G 七剑G 检察官拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-00-7sgd2',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】拼装 PB限定 RG 监察者型 00高达 红七剑 GN 检察型 高达模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-00-7sgd2',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】PB限定 RG 00R高达七剑 1/144 SevenSword 7剑 拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-00-7s',
    );
    // 若同时显式写 Raiser/强化模组 + 七剑，不抑制 OO_RAISER（保持冲突拦截）
    const realDual00 = parseOfferSignals('万代 RG 00R 强化模组 + 七剑 拼装模型');
    assert.ok(realDual00.gundam.internalConflicts.includes('multi_model'));

    // #21: LIMITED_COLOR 兼容“限定配色版”，且仅在无更具体配色/联名 key 时生效（防撞车）
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 RG PB限定 1/144 MSZ-006 Zeta Z高达 限定配色版' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-z-limited-color',
    );
    assert.equal(extractCollabKey('万代 RG 1/144 自由高达 彩色透明 限定配色版'), 'CLEAR_COLOR');
    assert.equal(extractCollabKey('万代 RG 1/144 Z高达 生体感知器 限定配色版'), 'BIO_SENSOR');

    // #22: GOLD_FRAME_AMATSU 消除父子并发 multi_model + 引号“天”哈娜 + 密纳/迷娜
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 RG 24 1/144异端金色机天密纳 蜜娜 迷茫金异端高达拼装模型' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-gold-mina',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '日本直邮万代拼装模型RG 1/144 异端高达金色机"天"哈娜' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-gold-hana',
    );

    // #24: SHINING_GUNDAM 覆盖中插线别“闪光rg敢达”
    assert.equal(
      classifyOffer(
        makeOffer({ title: '正版闪光rg敢达节日礼物欢快拼装机动战士系模玩电脑桌面展示摆件' }),
        pool161,
        'ok',
        policy,
      ).productId,
      'rg-shining',
    );
  });

  it('consolidates 21 METAL BUILD rules without regressing model kit lines (166)', () => {
    const makeMbProduct = (overrides) =>
      extractProductSignals({
        category: 'GUNDAM',
        barcode: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
        series: 'METAL BUILD',
        modelCode: null,
        ...overrides,
      });

    const mbPool = [
      makeMbProduct({
        id: 'mb-sf',
        name: 'METAL BUILD 强袭自由高达',
        modelCode: 'ZGMF-X20A',
        officialPriceCents: 113498,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-sf-revival',
        name: 'METAL BUILD 强袭自由高达 ＜REVIVAL版＞',
        modelCode: 'ZGMF-X20A',
        officialPriceCents: 158897,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-sf-2024',
        name: 'METAL BUILD 强袭自由高达[METAL BUILD FESTIVAL 2024]',
        modelCode: 'ZGMF-X20A',
        officialPriceCents: 158897,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-sf-soul-blue',
        name: 'METAL BUILD 强袭自由高达 SOUL BLUE Ver.',
        modelCode: 'ZGMF-X20A',
        officialPriceCents: 113498,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-sf-wings',
        name: 'METAL BUILD 强袭自由高达 光翼套装',
        series: 'METAL BUILD 扩展装备',
        modelCode: 'ZGMF-X20A',
        officialPriceCents: 31779,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-sf-sb-wings',
        name: 'METAL BUILD 强袭自由高达 SOUL BLUE 光翼',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 31779,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-exia-base',
        name: 'METAL BUILD 能天使高达',
        modelCode: 'GN-001',
        officialPriceCents: 68099,
        aliases: {
          v: 2,
          source: { subCategory: '普通版' },
          gundam: {
            grade: 'METAL_BUILD',
            variantKey: null,
            acceptedVariantKeys: [null, 'REPAIR_3'],
          },
        },
      }),
      makeMbProduct({
        id: 'mb-exia-r1',
        name: 'METAL BUILD 能天使高达 R1',
        modelCode: 'GN-001RE',
        officialPriceCents: 62651,
        aliases: {
          v: 2,
          source: { subCategory: '普通版' },
          gundam: {
            grade: 'METAL_BUILD',
            variantKey: 'REPAIR_1',
            acceptedVariantKeys: ['REPAIR_1', 'REPAIR_2', 'REPAIR_1+REPAIR_2'],
          },
        },
      }),
      makeMbProduct({
        id: 'mb-exia-devise',
        name: 'METAL BUILD 能天使高达 概念型（Devise）',
        modelCode: 'GN-001',
        officialPriceCents: 90798,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-exia-store',
        name: 'METAL BUILD 能天使高达 -STORE LIMITED EDITION-',
        modelCode: 'GN-001',
        officialPriceCents: 113498,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-gn-arms-e',
        name: 'METAL BUILD GNR-001E GN ARMS TYPE-E(GN装甲E型)',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 240616,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-gn-arms-d',
        name: 'METAL BUILD GN ARMS TYPE-D 配件套装',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 99878,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-gn-sword2-blaster',
        name: 'METAL BUILD GN剑II爆裂步枪',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 15890,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-00-7s',
        name: 'METAL BUILD 00七剑高达',
        officialPriceCents: 63559,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-00-7sg',
        name: 'METAL BUILD 00高达七剑型G',
        officialPriceCents: 86258,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-00r-tamashii',
        name: 'METAL BUILD TAMASHII 会场限定 00 Gundam Trans-AM Raiser',
        officialPriceCents: 81719,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-arx8',
        name: 'METAL BUILD ARX-8 烈焰魔剑',
        modelCode: 'ARX-8',
        officialPriceCents: 77179,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-arx8-v4',
        name: 'METAL BUILD ARX-8 烈焰魔剑 Ver.IV',
        modelCode: 'ARX-8',
        officialPriceCents: 86258,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-arx8-arbalest',
        name: 'METAL BUILD 烈焰魔剑 强弩参考配色',
        officialPriceCents: 104418,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-red-base',
        name: 'METAL BUILD 异端高达红色机',
        modelCode: 'MBF-P02',
        officialPriceCents: 81719,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-red-kai-alt',
        name: 'METAL BUILD 异端高达红色机改',
        officialPriceCents: 113498,
        aliases: {
          v: 2,
          names: ['MB 异端高达红色机 改 Alternative强袭ver.', 'MB红异端改'],
          source: { subCategory: '普通版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-red-kai-lim',
        name: 'METAL BUILD 异端高达红色机·改',
        officialPriceCents: 104418,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-red-flight',
        name: 'METAL BUILD 异端高达红色机用飞行背包',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 22700,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '普通版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-alt-flight',
        name: 'METAL BUILD 飞行背包配件套装(Alternative强袭Ver)',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 29509,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-powered-red',
        name: 'METAL BUILD 异端高达红色机用配件 POWERED RED & 150菊一文字',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 90798,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-blue-base',
        name: 'METAL BUILD 异端高达蓝色机',
        modelCode: 'MBF-P03',
        officialPriceCents: 104418,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-blue-2r',
        name: 'METAL BUILD 异端高达蓝色机二型R',
        modelCode: 'MBF-P03R',
        officialPriceCents: 113498,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-blue-lim',
        name: 'METAL BUILD 异端高达蓝色机（限定版）',
        modelCode: 'MBF-P03',
        officialPriceCents: 181597,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-gold-base',
        name: 'METAL BUILD 异端高达金色机(Alternative Strike Ver.)',
        modelCode: 'MBF-P01',
        officialPriceCents: 108958,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-rouge-gs',
        name: 'METAL BUILD 嫣红强袭高达 斩舰刀装备型',
        modelCode: 'MBF-02',
        officialPriceCents: 122578,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-freedom',
        name: 'METAL BUILD 自由高达',
        modelCode: 'ZGMF-X10A',
        officialPriceCents: 68099,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-freedom-2012',
        name: 'METAL BUILD TAMASHII 2012会场限定 自由高达',
        modelCode: 'ZGMF-X10A',
        officialPriceCents: 81719,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-freedom-c2',
        name: 'METAL BUILD 自由高达 CONCEPT 2',
        modelCode: 'ZGMF-X10A',
        officialPriceCents: 108958,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-freedom-snow',
        name: 'METAL BUILD 自由高达 CONCEPT 2 SNOW SPARKLE Ver.',
        modelCode: 'ZGMF-X10A',
        officialPriceCents: 127118,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-destiny',
        name: 'METAL BUILD 命运高达',
        modelCode: 'ZGMF-X42S',
        officialPriceCents: 77179,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-destiny-sr',
        name: 'METAL BUILD 命运高达 SOUL RED Ver.',
        modelCode: 'ZGMF-X42S',
        officialPriceCents: 104418,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-destiny-fp2024',
        name: 'METAL BUILD 命运高达(FULL PACKAGE)',
        modelCode: 'ZGMF-X42S',
        officialPriceCents: 158897,
        aliases: {
          v: 2,
          source: { csvLine: 2859, subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-x1',
        name: 'METAL BUILD 海盗高达X1',
        modelCode: 'XM-X1',
        officialPriceCents: 99878,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-x1-fc',
        name: 'METAL BUILD 海盗高达X1 全覆式',
        modelCode: 'XM-X1',
        officialPriceCents: 136198,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-x1-patchwork',
        name: 'METAL BUILD 海盗高达X1(拼凑型)',
        modelCode: 'XM-X1',
        officialPriceCents: 108958,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-x1-hc',
        name: 'METAL BUILD 海盗高达X1 半覆式 (金凯度搭乘式样)',
        modelCode: 'XM-X1',
        officialPriceCents: 181597,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-f91',
        name: 'METAL BUILD 高达F91',
        officialPriceCents: 86258,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-f91-msv',
        name: 'METAL BUILD 高达F91 MSV 配件包SET',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 31779,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeMbProduct({
        id: 'mb-f91-cw',
        name: 'METAL BUILD F91高达 Chronicle White Ver. + MSV 扩充武裝',
        officialPriceCents: 131658,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-f91-harrison',
        name: 'METAL BUILD 高达F-91哈里逊机',
        officialPriceCents: 95338,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-eva01',
        name: 'METAL BUILD EVA 初号机',
        officialPriceCents: 99878,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-eva01-30th',
        name: 'METAL BUILD EVA初号机 30th & 盖乌斯之枪',
        officialPriceCents: 145277,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-eva01-2020',
        name: 'METAL BUILD EVA初号机 2020 Ver.',
        officialPriceCents: 118038,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-eva01-store',
        name: 'METAL BUILD EVA 初号机 -STORE LIMITED EDITION-',
        officialPriceCents: 99878,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-eva01-50th',
        name: 'METAL BUILD EVA初号机 超合金50周年限定版',
        officialPriceCents: 181597,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-eva02',
        name: 'METAL BUILD EVA 2号机',
        officialPriceCents: 99878,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-eva02-30th',
        name: 'METAL BUILD EVA2号机 30th & 卡西乌斯之枪',
        officialPriceCents: 145277,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-eva02-2020',
        name: 'METAL BUILD EVA二号机 2020 Ver.',
        officialPriceCents: 108958,
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeMbProduct({
        id: 'mb-ryujinmaru-35th',
        name: 'METAL BUILD DRAGON SCALE 龙神丸(35周年版)',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 108958,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
    ];

    // 170 (#2): 取消 MB 固定比例互斥（第三方 1/72 如 MCSHOW 由 L0 黑名单拦截，不再触发 grade_scale_conflict）
    const non100Sig = parseOfferSignals('命运1/72 合金骨架 METAL BUILD 命运高达A01合金成品1/72');
    assert.equal(non100Sig.gundam.internalConflicts.includes('grade_scale_conflict'), false);

    // Item 2 (172 更新): EIXA R3 归入 2013 能天使（L2746 官盒自带 Exia & R3），2025TNS 归入 STORE LIMITED，R1 R2 多变体堆词拦截
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL BUILD MB 高达OO EIXA R3 能天使 初版 再版 全新现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-exia-base',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 METAL BUILD MB 高达00 能天使R3 2025TNS合金成品全新' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-exia-store',
    );
    const r1r2Conflict = classifyOffer(
      makeOffer({ title: '万代 BANDAI METAL BUILD MB R1 R2 能天使 Exia 高达OO 战损现货' }),
      mbPool,
      'ok',
      policy,
    );
    assert.equal(r1r2Conflict.confidence, 'AMBIGUOUS');
    assert.equal(r1r2Conflict.reason, 'title_internal_conflict');

    // Item 3 & 12: 飞行包反向隔离本体，双机通用飞行背包精准命中 Alternative强袭Ver
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 METAL BUILD MB 红异端 红迷惘 背包 飞行包 初版 拼装模型' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-red-flight',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 日版 模型魂限定 METALBUILD MB 红异端 强袭高达 飞行背包' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-alt-flight',
    );

    // Item 4: 海盗高达 X1 变体硬隔离（普通版 / 全覆式 / 拼凑型）
    assert.equal(
      classifyOffer(
        makeOffer({ title: '正版 万代 METAL BUILD MB海盗高达X1 FULLCLOTH 全装备 FC 有货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-x1-fc',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代魂 PB METAL BUILD MB 全装甲 全武装 海盗 高达 X1 FC 现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-x1-fc',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '日本Bandai/万代 METAL BUILD 海盗高达 X1 复活的海贼 合金 现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-x1-patchwork',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 MB 魂限定 METAL BUILD 海盗高达X1 拼凑型 复活的海贼' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-x1-patchwork',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 MB METAL BUILD 超合金 机动战士高达 海盗 高达 X1' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-x1',
    );

    // Item 6: 强袭自由 2026/重生版 隔离初版；猩猩臂+巨剑 隔离普通红异端
    assert.equal(
      classifyOffer(
        makeOffer({ title: '有货 万代 METAL BUILD 强袭自由高达 2026合金成品' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-sf-revival',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '日版 万代 MB 魂会场 METAL BUILD SF 强袭自由高达 强自 重生版' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-sf-revival',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 METAL BUILD MB 猩猩臂 红异端 巨剑 高达 成品' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-powered-red',
    );

    // Item 7 & 8: METAL BUILD + 超合金 / 超合金50周年 放行，但 超合金ANIMA 与 非MB 仍拦截
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 METAL BUILD MB 高达00 DEVISE 能天使 超合金 概念型' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-exia-devise',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 MB 初号机 超合金50周年 CTM EVA METAL BUILD 全新现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-eva01-50th',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '超合金ANIMA SUPER EVA初号机魂限定武器塔万代 METAL BUILD 现货' }),
        mbPool,
        'ok',
        policy,
      ).reason,
      'title_internal_conflict',
    );

    // Item 9: 00七剑 vs 七剑型G、ARX-8 烈焰魔剑 vs Ver.IV 消歧
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代METAL BUILD MB 00R七剑高达 初版 全新现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-00-7s',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代超合金 METAL BUILD GN-000GNHW/7SG 00高达 七剑装备' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-00-7sg',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【正版手办】万代 METAL BUILD ARX-8 烈焰魔剑 Ver.IV' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-arx8-v4',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL BUILD MB 全金属狂潮 ARX-8 烈焰魔剑 再版 全新现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-arx8',
    );

    // Item 10 & 18: EVA 初号机普通版 / 30周年(30th) / 2020 Ver. / 50周年 严格区分
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL BUILD MB EVA 初号机 新世纪福音战士 日版现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-eva01',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代现货 METAL BUILD MB 初号机 盖乌斯之枪 EVA 30周年全新现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-eva01-30th',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 魂限定 METAL BUILD MB 初号机 EVA 2020 朗基努斯之枪 现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-eva01-2020',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 MB METAL BUILD EVA 2号 二号机 卡西乌斯之枪 30周年' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-eva02-30th',
    );

    // Item 11 & 17: 会场限定 / SOUL RED / SOUL BLUE / FESTIVAL 2024 / CONCEPT 2 / 雪耀 / 棱镜外套 / 红异端改 2.0 / 猩猩臂配件包
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 魂限定 METAL BUILD MB 强袭自由高达 2024 再版 日版 现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-sf-2024',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 Metal Build MB Strike Freedom 强袭自由高达 日版魂蓝现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-sf-soul-blue',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代METAL BUILD MB DESTINY命运高达魂红2020会场限定光翼 现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-destiny-sr',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 METAL BUILD MB 魂红 命运 2020会场限定 带光翼 高达' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-destiny-sr',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '日本直邮Bandai 高达模型 METAL BUILD FESTIVAL 2024 命运高达' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-destiny-fp2024',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '日本直邮Metal Build 自由高达 概念2 模型万代' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-freedom-c2',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 Metal Build MB 自由高达 2.0 Concept2 SEED 合金成品' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-freedom-c2',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL BUILD MB雪耀自由2.0高达 全新 未拆封 盒装 现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-freedom-snow',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【日本直邮】METAL BUILD 自由高达 棱镜外套Ver. 手办万代' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-freedom-2012',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 现货 METAL BUILD MB 红异端高达 红色机改 红异端改 2.0' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-red-kai-alt',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 MB METAL BUILD 异端高达红色机改 红异端改2.0猩猩臂配件包' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-powered-red',
    );

    // Item 13 & 14: 纯光翼官价锚定放行 + MB 早期绝版/高溢价上限（6x/8x）且继续拦截 ¥9999 占位天价
    const sfWingsProd = mbPool.find((p) => p.productId === 'mb-sf-wings');
    assert.equal(applyPriceGuard(42000, 31779, 100000, true, policy, sfWingsProd), 'ok');
    assert.equal(applyPriceGuard(8000, 31779, 100000, true, policy, sfWingsProd), 'price_outlier');

    const exiaR1Prod = mbPool.find((p) => p.productId === 'mb-exia-r1');
    assert.equal(applyPriceGuard(212500, 62651, null, false, policy, exiaR1Prod), 'ok');

    const soulBlueProd = mbPool.find((p) => p.productId === 'mb-sf-soul-blue');
    assert.equal(applyPriceGuard(788000, 113498, null, true, policy, soulBlueProd), 'ok');

    const eva02_2020Prod = mbPool.find((p) => p.productId === 'mb-eva02-2020');
    assert.equal(
      applyPriceGuard(999900, 108958, null, true, policy, eva02_2020Prod),
      'price_outlier',
    );

    // Item 15, 16, 19: TNT限定 / 强弩配色 / 马甲E/D / GN剑II爆裂步枪 / F-91 / MSV可选套装 / 金异端 / 蓝异端CTM / 嫣红斩舰装备 / 三红00R
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 TNT限定 METAL BUILD MB 能天使 高达00 EXIA 成品模型 现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-exia-store',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 魂限 Metal Build MB ARX-8 烈焰魔剑 强弩配色 全新现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-arx8-arbalest',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: 'BANDAI 万代 METAL BUILD MB 高达00能天使 GN装甲 马甲E EXIA' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-gn-arms-e',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 METAL BUILD MB 高达OO GN装甲 马甲D TYPE-D背包 全新' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-gn-arms-d',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】魂限定 METAL BUILD MB GN SWORD II BLASTER OO 七剑 配件包' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-gn-sword2-blaster',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 魂限定 METAL BUILD MB 高达00 七剑 GN剑 II 武器配件包' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-gn-sword2-blaster',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '日本直邮Metal Build 高达F91 MSV可选套装 模型万代' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-f91-msv',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货 万代 METAL BUILD MB高达F91 重武装加农炮 30周年成品模型' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-f91-cw',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代 METAL BUILD MB 高达F91 蓝色 哈里逊机 会场限定 全新现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-f91-harrison',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '正品万代 MB 异端高达金色机 MBF-P01金异端 SEED 合金成品 现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-gold-base',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '【万代】 CTM限定 METAL BUILD MB 蓝异端 高达SEED 全装备 新规 现货' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-blue-lim',
    );
    assert.equal(
      classifyOffer(
        makeOffer({ title: '万代现货限定METALBUILD嫣红MB强袭斩舰装备正版高达' }),
        mbPool,
        'ok',
        policy,
      ).productId,
      'mb-rouge-gs',
    );
    // 170 (#4): 2021会场限定 三红00R 与 2011 会场限定硬隔离，准确分流至 2021 Full Particle ver.
    const mb00r2021 = makeMbProduct({
      id: 'mb-00r-2021',
      name: 'METAL BUILD 10周年 TRANS-AM RAISER Full Particle ver.',
      modelCode: 'GN-0000+GNR-010',
      officialPriceCents: 113498,
      aliases: {
        v: 2,
        source: { subCategory: '限定版' },
        gundam: { grade: 'METAL_BUILD' },
      },
    });
    assert.equal(
      classifyOffer(
        makeOffer({ title: '现货万代METAL BUILD MB三红00R 2021会场限定 正品 高达' }),
        [...mbPool, mb00r2021],
        'ok',
        policy,
      ).productId,
      'mb-00r-2021',
    );
  });

  it('enforces global line anchor gate, removes fixed scale mutex, and resolves 18 MB rules (170)', () => {
    const makeSku = ({
      id,
      name,
      series = 'METAL BUILD',
      modelCode = null,
      officialPriceCents = 113498,
      subCategory = '限定版',
      classification,
      grade = 'METAL_BUILD',
      scale,
    }) =>
      extractProductSignals({
        id,
        name,
        aliases: {
          v: 2,
          ...(classification ? { classification } : {}),
          source: { subCategory },
          gundam: { grade, ...(scale ? { scale } : {}) },
        },
        category: 'GUNDAM',
        series,
        modelCode,
        barcode: null,
        officialPriceCents,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      });

    // 0. 核验「默认仅用于小程序搜索映射、不作为抓价硬锚点」的 3 个子标配置常量
    assert.deepEqual(
      SEARCH_ONLY_LINE_SUBLABEL_CONFIGS.map((c) => c.key),
      ['IRON_SPIRITS', 'SHINKOCCHOU_SEIHOU', 'SOC_GX_CODE'],
    );
    for (const cfg of SEARCH_ONLY_LINE_SUBLABEL_CONFIGS) {
      assert.equal(cfg.allowAsScrapingHardAnchor, false);
    }

    // 1. 全品类前置锚点门禁 + 短码边界 + 借名排除 + 父子串防撞 + DRAGON SCALE + ver. A.N.I.M.E. + 3 个非硬锚点子标
    assert.deepEqual(parseGundamSignals('【万代】日版全新METALBUILDMB正义高达').grades, [
      'METAL_BUILD',
    ]);
    assert.deepEqual(parseGundamSignals('现货全新万代METALBUILD 王者之剑MB 万代 高达').grades, [
      'METAL_BUILD',
    ]);
    assert.deepEqual(parseGundamSignals('万代 MG1/100 自由高达').grades, ['MG']);
    assert.deepEqual(parseGundamSignals('万代 RG#09 正义高达').grades, ['RG']);
    assert.deepEqual(parseGundamSignals('万代 HG00 1/144 能天使高达').grades, ['HG']);
    assert.deepEqual(parseGundamSignals('万代 DRAGON SCALE 龙神丸 成品').grades, ['METAL_BUILD']);
    assert.deepEqual(parseGundamSignals('万代 龙鳞 魔神英雄传 龙王丸').grades, ['METAL_BUILD']);

    // 防撞：字母粘连（combat/number/rgb/MBF-02/RGZ-91B）与借名（mb.ver/mb风格/mb样式/mb造型/mb改）
    for (const noGradeTitle of [
      '万代 高达 combat number rgb 手办',
      '万代 MBF-02 嫣红强袭 成品',
      '万代 RGZ-91B 灵格斯 成品',
      '万代 强袭自由 mb.ver 改件',
      '大班 强袭自由 mb风格 拼装',
      '1/100 强袭自由 mb样式 拼装',
      '1/100 红异端 mb造型 合金',
      '1/100 命运高达 mb改 成品',
      // ver. A.N.I.M.E. 禁止单独作为 ROBOT魂 抓价硬锚点
      '万代 ver. A.N.I.M.E. RX-78-2 元祖高达',
      // 3 个搜索专用子标禁止单独作为抓价硬锚点
      '万代 铁魂 强袭自由高达 成品',
      '万代 真骨雕 假面骑士空我 成品',
      '万代 真骨彫 假面骑士空我 成品',
      '万代 GX-105 魔神Z 成品',
      // 裸「超合金」不得进入超合金魂
      '万代 超合金 魔神Z 成品',
    ]) {
      const sig = parseGundamSignals(noGradeTitle);
      if (noGradeTitle.includes('裸') || noGradeTitle === '万代 超合金 魔神Z 成品') {
        assert.deepEqual(sig.grades, ['CHOGOKIN'], `expected CHOGOKIN for ${noGradeTitle}`);
      } else {
        assert.deepEqual(sig.grades, [], `expected empty grades for ${noGradeTitle}`);
      }
    }

    // 父子串防撞：MR魂不进ROBOT魂、MGEX/MGSD不进MG、Figuarts ZERO不进SHF、SR超合金不进超合金魂
    assert.deepEqual(parseGundamSignals('万代 METAL ROBOT魂 强袭自由').grades, [
      'METAL_ROBOT_SPIRITS',
    ]);
    assert.deepEqual(parseGundamSignals('万代 MR魂 强袭自由 超合金').grades, [
      'METAL_ROBOT_SPIRITS',
    ]);
    assert.deepEqual(parseGundamSignals('万代 MGEX 1/100 强袭自由').grades, ['MGEX']);
    assert.deepEqual(parseGundamSignals('万代 MGSD 自由高达').grades, ['MGSD']);
    assert.deepEqual(parseGundamSignals('万代 Figuarts ZERO 路飞').grades, ['FIGUARTS_ZERO']);
    assert.deepEqual(parseGundamSignals('万代 Figuarts ZERO EX 孙悟空').grades, ['FIGUARTS_ZERO']);
    assert.deepEqual(parseGundamSignals('万代 SR超合金 魔神Z').grades, ['SR_CHOGOKIN']);
    assert.deepEqual(parseGundamSignals('万代 METAL BUILD 强袭自由 超合金').grades, [
      'METAL_BUILD',
    ]);
    // 非本库线别硬排除
    assert.deepEqual(parseGundamSignals('万代 G.F.F.M.C. 飞翼零式EW').grades, ['GFFMC']);
    assert.deepEqual(parseGundamSignals('万代 解体匠机 RX-93 牛高达').grades, ['METAL_STRUCTURE']);
    assert.deepEqual(parseGundamSignals('万代 ENTRY GRADE RX-78-2 元祖').grades, ['EG']);
    assert.deepEqual(parseGundamSignals('万代 FULL MECHANICS 1/100 风灵').grades, ['FM']);
    assert.deepEqual(parseGundamSignals('万代 MEGA SIZE 1/48 独角兽').grades, ['MEGA_SIZE']);
    assert.deepEqual(parseGundamSignals('万代 HIRM 异端红色机').grades, ['HIRM']);
    assert.deepEqual(parseGundamSignals('万代 BB战士 海牛高达').grades, ['SD']);

    // ver. A.N.I.M.E. 必须配合明确 ROBOT魂/R魂/robot spirits/robot tamashii 锚点，过门禁后作为版本区分
    const robotRx78Anime = makeSku({
      id: 'robot-rx78-anime',
      name: 'ROBOT魂 RX-78-2 元祖高达 ver. A.N.I.M.E.',
      series: 'ROBOT魂',
      modelCode: 'RX-78-2',
      officialPriceCents: 35000,
      subCategory: '普通版',
      grade: 'ROBOT_SPIRITS',
    });
    const robotRx78Plain = makeSku({
      id: 'robot-rx78-plain',
      name: 'ROBOT魂 RX-78-2 元祖高达',
      series: 'ROBOT魂',
      modelCode: 'RX-78-2',
      officialPriceCents: 35000,
      subCategory: '普通版',
      grade: 'ROBOT_SPIRITS',
    });
    const noRobotAnchor = classifyOffer(
      makeOffer({ title: '万代 RX-78-2 元祖高达 ver. A.N.I.M.E. 现货' }),
      [robotRx78Anime, robotRx78Plain],
      'ok',
      policy,
    );
    assert.equal(noRobotAnchor.confidence, 'UNMATCHED');
    assert.equal(noRobotAnchor.reason, 'missing_line_anchor');
    const withRobotAnchor = classifyOffer(
      makeOffer({ title: '万代 ROBOT TAMASHII RX-78-2 元祖高达 ver. A.N.I.M.E. 现货' }),
      [robotRx78Anime, robotRx78Plain],
      'ok',
      policy,
    );
    assert.equal(withRobotAnchor.confidence, 'MATCHED');
    assert.equal(withRobotAnchor.productId, 'robot-rx78-anime');

    // 3 个搜索专用子标（铁魂 / 真骨雕 / GX-105）单独抓价 -> missing_line_anchor
    const mrSf = makeSku({
      id: 'mr-sf',
      name: 'METAL ROBOT魂 强袭自由高达',
      series: 'METAL ROBOT魂',
      modelCode: 'ZGMF-X20A',
      officialPriceCents: 80000,
      grade: 'METAL_ROBOT_SPIRITS',
    });
    const shfKuuga = makeSku({
      id: 'shf-kuuga',
      name: 'SHF 假面骑士空我',
      series: 'SHF',
      officialPriceCents: 45000,
      subCategory: '普通版',
      grade: 'SHF',
    });
    const socMazinger = makeSku({
      id: 'soc-mz',
      name: '超合金魂 GX-105 魔神Z',
      series: '超合金魂',
      modelCode: 'GX-105',
      officialPriceCents: 58000,
      subCategory: '普通版',
      grade: 'SOUL_OF_CHOGOKIN',
    });
    assert.equal(
      classifyOffer(makeOffer({ title: '万代 铁魂 强袭自由高达 现货' }), [mrSf], 'ok', policy)
        .reason,
      'missing_line_anchor',
    );
    assert.equal(
      classifyOffer(makeOffer({ title: '万代 真骨雕 假面骑士空我 现货' }), [shfKuuga], 'ok', policy)
        .reason,
      'missing_line_anchor',
    );
    assert.equal(
      classifyOffer(makeOffer({ title: '万代 GX-105 魔神Z 现货' }), [socMazinger], 'ok', policy)
        .reason,
      'missing_line_anchor',
    );

    // 2. 18 项 MB 核心规则全量端到端池
    const pool170 = [
      // #4: 00R 2011 vs 2021
      makeSku({
        id: 'mb-00r-2011',
        name: 'METAL BUILD TAMASHII 会场限定 00 Gundam Trans-AM Raiser',
        modelCode: 'GN-0000+GNR-010',
        officialPriceCents: 81719,
      }),
      makeSku({
        id: 'mb-00r-2021',
        name: 'METAL BUILD 10周年 TRANS-AM RAISER Full Particle ver.',
        modelCode: 'GN-0000+GNR-010',
        officialPriceCents: 113498,
      }),
      // #5: 炮装 vs 空装 vs 剑装
      makeSku({
        id: 'mb-aile-pack',
        name: 'METAL BUILD 强袭用空装背包 -METAL BUILD 10th Ver.-',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 45399,
      }),
      makeSku({
        id: 'mb-launcher-pack',
        name: 'METAL BUILD 炮装强袭背包 -METAL BUILD 10th Ver.-',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 45399,
      }),
      makeSku({
        id: 'mb-sword-pack',
        name: 'METAL BUILD 剑装强袭背包 -METAL BUILD 10th Ver.-',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 45399,
      }),
      // #6: 神意高达 vs CLIMAX BATTLE Ver.
      makeSku({
        id: 'mb-providence',
        name: 'METAL BUILD 神意高达',
        modelCode: 'ZGMF-X13A',
        officialPriceCents: 190677,
      }),
      makeSku({
        id: 'mb-providence-climax',
        name: 'METAL BUILD 神意高达 CLIMAX BATTLE Ver.',
        modelCode: 'ZGMF-X13A',
        officialPriceCents: 208836,
      }),
      // #7: 双生冲突对照（蓝异端普通版 vs 限定版）
      makeSku({
        id: 'mb-blue-plain',
        name: 'METAL BUILD 异端高达蓝色机',
        modelCode: 'MBF-P03',
        subCategory: '普通版',
        officialPriceCents: 90798,
      }),
      makeSku({
        id: 'mb-blue-lim',
        name: 'METAL BUILD 异端高达蓝色机（限定版）',
        modelCode: 'MBF-P03',
        subCategory: '限定版',
        officialPriceCents: 99878,
      }),
      // #8 & #9: 正义女神 6+1 子型
      makeSku({
        id: 'mb-astraea-ii',
        name: 'METAL BUILD 正义女神高达II',
        modelCode: 'GNY-001',
        officialPriceCents: 99878,
      }),
      makeSku({
        id: 'mb-astraea-f',
        name: 'METAL BUILD 正义女神高达F GN HEAVY WEAPON SET',
        modelCode: 'GNY-001F',
        officialPriceCents: 99878,
      }),
      makeSku({
        id: 'mb-astraea-white',
        name: 'METAL BUILD 正义女神+GN HIGH MEGA LAUNCHE',
        modelCode: 'GNY-001',
        officialPriceCents: 99878,
      }),
      makeSku({
        id: 'mb-astraea-dark',
        name: 'METAL BUILD 黑暗正义女神高达 TYPE-X',
        modelCode: 'GNY-001X',
        officialPriceCents: 99878,
      }),
      makeSku({
        id: 'mb-astraea-avalanche',
        name: 'METAL BUILD 正义女神高达F型用雪崩装备',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 49939,
      }),
      makeSku({
        id: 'mb-proto-xn',
        name: 'METAL BUILD 试作XN组件',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 36320,
      }),
      // #10: EVA 武装套装 vs EVA 初号机本体
      makeSku({
        id: 'mb-eva01-body',
        name: 'METAL BUILD EVA初号机',
        subCategory: '普通版',
        officialPriceCents: 99878,
      }),
      makeSku({
        id: 'mb-eva-weapon-set',
        name: 'METAL BUILD EVA专用武装套装',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 20430,
      }),
      // #11 & #12: Hi-ν 普通版 / EXPO / HWS / 超绝米加发射器 / 超级米加火箭筒发射器 EXPO
      makeSku({
        id: 'mb-hinu',
        name: 'METAL BUILD Hi-ν高达',
        modelCode: 'RX-93-ν2',
        subCategory: '普通版',
        officialPriceCents: 145277,
      }),
      makeSku({
        id: 'mb-hinu-expo',
        name: 'METAL BUILD Hi-ν高达 [METAL BUILD EXPO]',
        modelCode: 'RX-93-ν2',
        officialPriceCents: 163437,
      }),
      makeSku({
        id: 'mb-hinu-hws',
        name: 'METAL BUILD Hi-ν高达专用 HWS 可选配件包',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 81719,
      }),
      makeSku({
        id: 'mb-hinu-mega',
        name: 'METAL BUILD Hi-ν高达专用超绝米加发射器 配件套装',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 68099,
      }),
      makeSku({
        id: 'mb-hinu-mega-expo',
        name: 'METAL BUILD 超级米加火箭筒发射器 [METAL BUILD EXPO]',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 72639,
      }),
      // #14: 嫣红凤装 vs 斩舰刀 vs 凤装强袭背包
      makeSku({
        id: 'mb-rouge-ootori',
        name: 'METAL BUILD 嫣红强袭高达凤装备',
        modelCode: 'MBF-02',
        officialPriceCents: 113498,
      }),
      makeSku({
        id: 'mb-rouge-gs',
        name: 'METAL BUILD 嫣红强袭高达 斩舰刀装备型',
        modelCode: 'MBF-02',
        officialPriceCents: 122578,
      }),
      makeSku({
        id: 'mb-ootori-pack',
        name: 'METAL BUILD 凤装强袭背包',
        series: 'METAL BUILD 扩展装备',
        classification: 'EXPANSION_PACK',
        officialPriceCents: 63559,
      }),
      // #15: 王者之剑
      makeSku({
        id: 'mb-caletvwlch',
        name: 'METAL BUILD 强袭高达·王者之剑装备',
        modelCode: 'GAT-X105',
        officialPriceCents: 20430,
      }),
      // MR魂 Hi-ν 普通版 vs 阿姆罗特别配色
      makeSku({
        id: 'mr-hinu-base',
        name: 'METAL ROBOT魂 RX-93-ν-2 Hi-v高达',
        series: 'METAL ROBOT魂',
        modelCode: 'RX-93-ν2',
        subCategory: '普通版',
        officialPriceCents: 68000,
        grade: 'METAL_ROBOT_SPIRITS',
      }),
      makeSku({
        id: 'mr-hinu-amuro',
        name: 'METAL ROBOT魂 Hi-ν高达 ~阿姆罗特别配色~',
        series: 'METAL ROBOT魂',
        modelCode: 'RX-93-ν2',
        subCategory: '限定及特别版',
        officialPriceCents: 78000,
        grade: 'METAL_ROBOT_SPIRITS',
      }),
    ];

    const expectMatched = (title, expectedId, priceCents = 150000) => {
      const res = classifyOffer(
        makeOffer({ title, originalPriceAmount: priceCents }),
        pool170,
        'ok',
        policy,
      );
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected MATCHED(${expectedId}) for "${title}", got ${res.confidence}/${res.reason}`,
      );
      assert.equal(res.productId, expectedId, `wrong productId for "${title}"`);
    };

    // #4: 00R 2021 vs 2011
    expectMatched('现货万代METAL BUILD MB三红00R 2021会场限定 正品 高达', 'mb-00r-2021', 155000);
    expectMatched(
      '【万代】 METAL BUILD MB 高达OO 三红OOR 00R 2021会场限定 现货',
      'mb-00r-2021',
      166900,
    );
    expectMatched(
      '万代 METAL BUILD 10周年 TRANS-AM RAISER Full Particle ver.',
      'mb-00r-2021',
      180000,
    );
    expectMatched(
      '万代 METAL BUILD TAMASHII 2011会场限定 00R Trans-AM Raiser',
      'mb-00r-2011',
      160000,
    );

    // #5: 炮装 vs 空装 / 剑装双向硬隔离
    expectMatched(
      '【万代】 10周年魂限 MetalBuild MB  异端强袭高达炮装配件包 现货',
      'mb-launcher-pack',
      55000,
    );
    expectMatched('万代 METAL BUILD 10周年 强袭高达 空装背包 配件包', 'mb-aile-pack', 55000);
    expectMatched('万代 METAL BUILD 10周年 强袭高达 剑装背包 配件包', 'mb-sword-pack', 55000);

    // #6: 神意高达 + 初版非 REISSUE + CLIMAX BATTLE 隔离
    assert.equal(
      parseOfferSignals(
        '初版 全新万代 metal build MB 天意 神意 天帝 高达SEED 正版',
      ).gundam.flags.includes('REISSUE'),
      false,
    );
    expectMatched(
      '初版 全新万代 metal build MB 天意 神意 天帝 高达SEED 正版',
      'mb-providence',
      210000,
    );
    expectMatched(
      '万代 METAL BUILD Providence 神意高达 CLIMAX BATTLE Ver.',
      'mb-providence-climax',
      220000,
    );

    // #7: 双生冲突仍严格隔离（蓝异端普通 vs 限定）
    expectMatched('万代 METAL BUILD MB 异端高达蓝色机 现货', 'mb-blue-plain', 120000);
    expectMatched('万代 魂限定 METAL BUILD MB 异端高达蓝色机 现货', 'mb-blue-lim', 140000);

    // #8 & #9: 正义女神 6+1 细分 + 2号机不误撞 EVA-02 + raw#12 高价合售 price_outlier
    expectMatched(
      '万代 METAL BUILD MB 高达00 正义女神2型II试验机 全新现货',
      'mb-astraea-ii',
      125000,
    );
    expectMatched(
      '万代 魂限定 MB METAL BUILD高达00 正义女神2型II 试验机 有货',
      'mb-astraea-ii',
      144799,
    );
    expectMatched('BANDAI 万代 METAL BUILD MB 红正妹正义女神F高达', 'mb-astraea-f', 110000);
    expectMatched(
      '现货 万代 METAL BUILD MB 高达00 白色 正义女神ASTRAEA 正妹',
      'mb-astraea-white',
      204800,
    );
    expectMatched(
      '万代魂 PB METAL BUILD 正义女神 高达 原型GN 粒子米 发射器现货',
      'mb-astraea-white',
      168800,
    );
    expectMatched(
      '现货 万代 METAL BUILD MB 黑色 正义女神 高达00 TYPE-X 黑正妹',
      'mb-astraea-dark',
      184900,
    );
    expectMatched(
      '万代 有货 魂限 METAL BUILD MB 高达00 TYPE-X 黑色 正义女神',
      'mb-astraea-dark',
      155000,
    );
    expectMatched(
      '万代有货 METAL BUILD MB 高达00 正义女神2 II 2型 配件包 装备',
      'mb-proto-xn',
      48000,
    );
    const astraea2PlusXn = parseOfferSignals(
      '现货 正品万代Metal Build正义女神高达2号机+试作XN组件套装',
    );
    assert.deepEqual(astraea2PlusXn.gundam.aliasKeys, ['ASTRAEA']);
    assert.deepEqual(astraea2PlusXn.gundam.internalConflicts, []);
    const avalanchePackProd = pool170.find((p) => p.productId === 'mb-astraea-avalanche');
    assert.equal(
      applyPriceGuard(200000, 49939, null, true, policy, avalanchePackProd),
      'price_outlier',
    );

    // #10: EVA 专用武装套装不抢本体
    expectMatched(
      '【万代】 METAL BUILD MB 新世纪福音战士 EVA初号机 配件包 武器包',
      'mb-eva-weapon-set',
      29320,
    );
    expectMatched(
      '万代 MB 新世纪福音战士 EVA 武器配件包 成品模型 天鹰战士',
      'mb-eva-weapon-set',
      25100,
    );
    expectMatched('万代 METAL BUILD MB EVA初号机 新世纪福音战士 现货', 'mb-eva01-body', 160000);

    // #11 & #12: Hi-ν EXPO (2026/CTM/EXpO/魂商店限定) / H-iv / 重牛 / HWS / 超级米加火箭筒发射器 EXPO
    expectMatched(
      '万代 CTM限定 METAL BUILD MB Hi-ν 海牛高达 2026版 EXPO 现货',
      'mb-hinu-expo',
      268000,
    );
    expectMatched(
      '正版 MB METAL BUILD Hi-ν 海牛 海牛高达2026 CTM EXpO成品机甲',
      'mb-hinu-expo',
      388900,
    );
    expectMatched(
      '【有货】万代魂限定 METAL BUILD MB 海牛高达2026  Hi-v 超合金',
      'mb-hinu-expo',
      148100,
    );
    expectMatched(
      '顺丰快递 海牛高达2026 CTM魂商店限定METAL BUILD Hi-ν高达现货',
      'mb-hinu-expo',
      319800,
    );
    expectMatched('万代 Metal Build MB 逆袭的夏亚 Hi-v 海牛高达 日版', 'mb-hinu', 235000);
    expectMatched(
      '万代 魂限定 METAL BUILD MB H-iv 海牛高达 重牛 HWS装备 手办',
      'mb-hinu-hws',
      119800,
    );
    expectMatched('万代 魂限 METAL BUILD MB 海牛高达专用HWS重装配件包', 'mb-hinu-hws', 108443);
    expectMatched(
      '万代 Metal Build MB 海牛 高达 米加粒子炮 配件包 套装 有货',
      'mb-hinu-mega',
      127300,
    );
    expectMatched(
      '万代 魂限定 METAL BUILD MB H-iv 海牛高达米加粒子炮配件 EXPO',
      'mb-hinu-mega-expo',
      101000,
    );

    // #14: 嫣红凤装非连续别名 vs 斩舰刀 vs 凤装强袭背包
    expectMatched(
      '现货 万代 METAL BUILD MB 嫣红凤装 强袭 高达 SEED 魂限定',
      'mb-rouge-ootori',
      136900,
    );
    expectMatched('万代现货限定METALBUILD嫣红MB强袭斩舰装备正版高达', 'mb-rouge-gs', 145000);
    expectMatched('万代 魂限定 METAL BUILD 凤装强袭背包 配件包', 'mb-ootori-pack', 72000);

    // #15: 王者之剑 / Caletvwlch 命中强袭高达·王者之剑装备（含扩展包价格底线放行 ¥330）
    expectMatched('现货全新万代METALBUILD 王者之剑MB 万代 高达', 'mb-caletvwlch', 33000);
    expectMatched('万代 METAL BUILD Caletvwlch 强袭高达 王者之剑', 'mb-caletvwlch', 33000);
    const caletProd = pool170.find((p) => p.productId === 'mb-caletvwlch');
    assert.equal(applyPriceGuard(33000, 20430, null, true, policy, caletProd), 'ok');

    // MR魂 Hi-ν 阿姆罗特别配色精确分流，不串台至普通版
    expectMatched('万代 METAL ROBOT魂 MR魂 Hi-ν 海牛高达 阿姆罗 特别配色', 'mr-hinu-amuro', 109900);
    expectMatched(
      '日版 万代 MR 海牛 高达 1.0 超合金 Metal Robot魂 合金成品模型',
      'mr-hinu-base',
      109100,
    );
  });

  it('resolves all Task 172 MB mismatches, high-risk splits, multi-variant/MGSD conflicts, and 10 false-negative groups', () => {
    const policy = createMatchPolicy();
    const makeSku = (overrides) =>
      extractProductSignals({
        category: 'GUNDAM',
        series: 'METAL BUILD',
        modelCode: null,
        barcode: null,
        officialPriceCents: 113498,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
        ...overrides,
      });

    const pool172 = [
      // A.2: 翔翼型强袭 / 裸强 / 10周年裸强 / 赫利奥波利斯(TNT) / 工程版
      makeSku({
        id: 'mb-aile-strike',
        name: 'METAL BUILD GAT-X105 翔翼型强袭高达',
        modelCode: 'GAT-X105',
        officialPriceCents: 108958,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeSku({
        id: 'mb-strike-bare',
        name: 'METAL BUILD 强袭高达',
        modelCode: 'GAT-X105',
        officialPriceCents: 72639,
      }),
      makeSku({
        id: 'mb-strike-10th',
        name: 'METAL BUILD 强袭高达 -METAL BUILD 10th Ver.-',
        modelCode: 'GAT-X105',
        officialPriceCents: 72639,
      }),
      makeSku({
        id: 'mb-strike-heliopolis',
        name: 'METAL BUILD 强袭高达 -赫利奥波利斯 出厂Ver.-',
        modelCode: 'GAT-X105',
        officialPriceCents: 81719,
      }),
      makeSku({
        id: 'mb-strike-engineering',
        name: 'METAL BUILD 强袭高达 工程版',
        modelCode: 'GAT-X105',
        officialPriceCents: 81719,
      }),
      // A.3: 命运普通版 / 2016 Full Package / 2024 Festival(L2859) / Soul Red
      makeSku({
        id: 'mb-destiny-std',
        name: 'METAL BUILD 命运高达',
        modelCode: 'ZGMF-X42S',
        officialPriceCents: 77179,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeSku({
        id: 'mb-destiny-fp-2016',
        name: 'METAL BUILD 命运高达 Full Package',
        modelCode: 'ZGMF-X42S',
        officialPriceCents: 118038,
      }),
      makeSku({
        id: 'mb-destiny-fest-2024',
        name: 'METAL BUILD 命运高达(FULL PACKAGE)',
        modelCode: 'ZGMF-X42S',
        officialPriceCents: 158897,
        aliases: {
          v: 2,
          source: { subCategory: '限定版', csvLine: 2859 },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-destiny-soul-red',
        name: 'METAL BUILD 命运高达 SOUL RED Ver.',
        modelCode: 'ZGMF-X42S',
        officialPriceCents: 104418,
      }),
      // A.3: 强袭自由光翼 2016 vs [Re:PACKAGE] 2024新版
      makeSku({
        id: 'mb-sf-wings-2016',
        name: 'METAL BUILD 强袭自由高达 光翼套装',
        series: 'METAL BUILD 扩展装备',
        modelCode: 'ZGMF-X20A',
        officialPriceCents: 31779,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-sf-wings-repackage',
        name: 'METAL BUILD 强袭自由高达 光之翼配件套装 [Re:PACKAGE]',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 40859,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      // A.3: 00R 2011 vs 2021
      makeSku({
        id: 'mb-00r-2011',
        name: 'METAL BUILD TAMASHII 会场限定 00 Gundam Trans-AM Raiser',
        modelCode: 'GN-0000+GNR-010',
        officialPriceCents: 81719,
      }),
      makeSku({
        id: 'mb-00r-2021',
        name: 'METAL BUILD 10周年 TRANS-AM RAISER Full Particle ver.',
        modelCode: 'GN-0000+GNR-010',
        officialPriceCents: 113498,
      }),
      // B.4: 狙击手背包 & 阳电子炮背包 & 蓝异端普通/限定/2R
      makeSku({
        id: 'mb-astray-sniper',
        name: 'METAL BUILD 异端高达用狙击手背包',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 40859,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-astray-positron',
        name: 'METAL BUILD 异端高达用阳电子炮背包',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 38589,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-blue-frame-std',
        name: 'METAL BUILD 异端高达蓝色机',
        modelCode: 'MBF-P03',
        officialPriceCents: 104418,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeSku({
        id: 'mb-blue-frame-lim',
        name: 'METAL BUILD 异端高达蓝色机（限定版）',
        modelCode: 'MBF-P03',
        officialPriceCents: 181597,
      }),
      makeSku({
        id: 'mb-blue-frame-2r',
        name: 'METAL BUILD 异端高达蓝色机二型R',
        modelCode: 'MBF-P03R',
        officialPriceCents: 113498,
      }),
      // B.5: 嫣红强袭凤装备
      makeSku({
        id: 'mb-rouge-ootori',
        name: 'METAL BUILD 嫣红强袭高达凤装备',
        modelCode: 'MBF-02',
        officialPriceCents: 113498,
      }),
      // B.6: 力天使普通/R3/Devise/SAGA
      makeSku({
        id: 'mb-dynames-plain',
        name: 'METAL BUILD 力天使高达',
        modelCode: 'GN-002',
        officialPriceCents: 136198,
      }),
      makeSku({
        id: 'mb-dynames-r3',
        name: 'METAL BUILD 力天使高达 Repair Ⅲ',
        modelCode: 'GN-002REIII',
        officialPriceCents: 104418,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeSku({
        id: 'mb-dynames-devise',
        name: 'METAL BUILD 力天使高达&Devise力天使',
        modelCode: 'GN-002',
        officialPriceCents: 118038,
      }),
      makeSku({
        id: 'mb-dynames-saga',
        name: 'METAL BUILD 力天使高达SAGA',
        modelCode: 'GN-002/DG014',
        officialPriceCents: 154357,
      }),
      // B.8: 金异端天蜜娜 1.0 vs 天空的皇女(2.0)
      makeSku({
        id: 'mb-mina-1',
        name: 'METAL BUILD 异端高达金色机.天.蜜娜',
        modelCode: 'MBF-P01-Re2',
        officialPriceCents: 99878,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeSku({
        id: 'mb-mina-princess',
        name: 'METAL BUILD 异端高达金色机天米娜 天空的皇女ver.',
        modelCode: 'MBF-P01-Re2',
        officialPriceCents: 113498,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      // B.9: DRAGON SCALE 龙王丸 vs 龙神丸
      makeSku({
        id: 'mb-ds-ryuomaru',
        name: 'METAL BUILD DRAGON SCALE 龙王丸',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 136198,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-ds-ryujinmaru',
        name: 'METAL BUILD DRAGON SCALE 龙神丸',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 90798,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      // B.10: ARX-7 Ver.IV
      makeSku({
        id: 'mb-arx7',
        name: 'METAL BUILD ARX-7 Arbalest Ver.IV',
        modelCode: 'ARX-7',
        officialPriceCents: 95338,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      // B.12: I.W.S.P 配件包
      makeSku({
        id: 'mb-iwsp-pack',
        name: 'METAL BUILD I.W.S.P配件包',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 59019,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
    ];

    const evalWithPrice = (title, priceCents) =>
      classifyOffer(
        makeOffer({ title }),
        pool172,
        (prod) =>
          applyPriceGuard(
            priceCents,
            prod.officialPriceCents,
            null,
            isSpecialProductSignals(prod),
            policy,
            prod,
          ),
        policy,
      );

    // A.2: 赫利奥波利斯/TNT裸强与翔翼型强袭双向硬隔离，精准路由 L2836
    assert.equal(
      evalWithPrice('万代METAL BUILD MB强袭高达空战型空装强袭突击敢达 全新现货', 159800).productId,
      'mb-aile-strike',
    );
    for (const [title, price] of [
      ['有货 万代 Metal Build MB 强袭高达 赫利奥波利斯 裸装 TNT 强袭', 134100],
      ['现货 万代 魂限定 METAL BUILD MB 裸装 强袭高达 TNT 裸强 成品', 116500],
      ['万代 METAL BUILD MB 高达SEED TNT 裸强 强袭 新涂装 现货 限定', 115900],
      ['【万代】正版mb强袭 tnt限定强袭 mb强袭 mb强袭高达 tnt强袭高达', 120000],
    ]) {
      const res = evalWithPrice(title, price);
      assert.equal(res.confidence, 'MATCHED', `expected MATCHED for "${title}": ${res.reason}`);
      assert.equal(res.productId, 'mb-strike-heliopolis');
    }

    // A.3: 命运「灵魂」机翻截断阻断普通版
    const soulTrunc = evalWithPrice(
      '日本直邮Metal Build 机动战士高达 SEED DESTINY 命运高达 灵魂',
      309700,
    );
    assert.equal(soulTrunc.confidence, 'UNMATCHED');
    assert.equal(soulTrunc.reason, 'all_vetoed');
    // A.3: 强袭自由光翼 2024新版精准分流至 [Re:PACKAGE]，不混入 2016 初版
    assert.equal(
      evalWithPrice('万代 魂限定 METALBUILD MB强袭自由光翼2024新版仅光翼没主体', 42000).productId,
      'mb-sf-wings-repackage',
    );
    assert.equal(
      evalWithPrice('【万代】 魂限定 METAL BUILD MB强袭自由光翼 2024新版光翼配件包', 55832)
        .productId,
      'mb-sf-wings-repackage',
    );
    assert.equal(
      evalWithPrice('【万代】 魂限定 METAL BUILD MB 强袭自由高达 光翼配件包 不含模型', 58832)
        .productId,
      'mb-sf-wings-2016',
    );
    // A.3: 无年份「魂会场限定 三红 OOR 00R」不得静默混入 2011 老款
    const noYear00r = evalWithPrice(
      '【有货】 万代 魂会场限定 METAL BUILD MB 高达 三红 OOR 00R',
      144795,
    );
    assert.equal(noYear00r.confidence, 'AMBIGUOUS');
    assert.equal(noYear00r.reason, 'critical_field_missing');
    assert.equal(
      evalWithPrice('万代 METAL BUILD TAMASHII 2011会场限定 00R Trans-AM Raiser', 160000).productId,
      'mb-00r-2011',
    );
    // A.3: 蓝异端 2L 2R 多变体堆词拦截
    const blue2l2r = evalWithPrice(
      '万代 魂限定 METAL BUILD MB 高达SEED蓝异端 2L 2R 大剑有货',
      385900,
    );
    assert.equal(blue2l2r.confidence, 'AMBIGUOUS');
    assert.equal(blue2l2r.reason, 'title_internal_conflict');

    // B.4: 双机通用狙击手背包 & 阳电子炮背包豁免 multi_model 精准路由
    assert.equal(
      evalWithPrice('现货 万代 魂限定METAL BUILD MB蓝异端2R 强袭阳电子炮 配件包', 38800).productId,
      'mb-astray-positron',
    );
    assert.equal(
      evalWithPrice('万代 魂限定 MB 蓝异端2R 强袭高达阳电子炮 METAL BUILD 配件包', 35800).productId,
      'mb-astray-positron',
    );
    assert.equal(
      evalWithPrice('【万代】 魂限定 MB METAL BUILD 蓝异端高达 强袭狙击炮背包 配件包', 48862)
        .productId,
      'mb-astray-sniper',
    );
    assert.equal(
      evalWithPrice('有货万代 魂限定 METAL BUILD MB 红 蓝异端 高达 狙击炮 背包', 34692).productId,
      'mb-astray-sniper',
    );

    // B.5: 强袭高达嫣红凤装非连续语序支持
    assert.equal(
      evalWithPrice('万代正品METAL BUILD强袭高达嫣红凤装 SEED 卡嘉莉 现货 MB', 136900).productId,
      'mb-rouge-ootori',
    );

    // B.6: 力天使 SAGA 双向硬隔离
    assert.equal(
      evalWithPrice('现货 万代 METAL BUILD MB OO高达力天使 SAGA DYNAMES 成品', 178800).productId,
      'mb-dynames-saga',
    );
    assert.equal(
      evalWithPrice('魂限定 MB METAL BUILD 高达00 力天使SAGA 万代 有货', 194456).productId,
      'mb-dynames-saga',
    );

    // B.8: 金异端天蜜娜 1.0 天空的宣言 vs 天空的皇女 vs 2.0
    assert.equal(
      evalWithPrice('万代 METAL BUILD MB金异端 天蜜娜 1.0 天空的宣言 初版全新现货', 120000)
        .productId,
      'mb-mina-1',
    );
    assert.equal(
      evalWithPrice('万代 MB/METAL BUILD 金异端高达 天蜜娜 天空的皇女 全新现货', 159800).productId,
      'mb-mina-princess',
    );
    assert.equal(
      evalWithPrice('正版万代 METAL BUILD MB金异端高达 天蜜娜 2.0 成品模型 现货', 153200).productId,
      'mb-mina-princess',
    );

    // B.9: DRAGON SCALE 龙王丸别名（与龙神丸严格隔离）
    assert.equal(
      evalWithPrice('【万代】 METAL BUILD MB 魔神英雄传 神龙斗士 龙王丸 成品模型', 128832)
        .productId,
      'mb-ds-ryuomaru',
    );
    assert.equal(
      evalWithPrice('万代 METAL BUILD DRAGON SCALE 龙神丸 成品', 110000).productId,
      'mb-ds-ryujinmaru',
    );

    // B.10: ARX-7 强弩兼容省略 Ver.IV
    assert.equal(
      evalWithPrice('万代 METAL BUILD MB ARX-7 强弩 全金属狂潮 合金强弩 全新现货', 146800)
        .productId,
      'mb-arx7',
    );
    assert.equal(
      evalWithPrice('BANDAI 万代 METAL BUILD MB 全金属狂潮 ARX-7 强弩 惊爆危机', 135000).productId,
      'mb-arx7',
    );

    // B.11: METAL + MBBUILD 严格条件锚点（单独 MBBUILD 不放宽）
    assert.equal(
      evalWithPrice('万代现货METAL限定命运2024MBBUILD高达会场', 254900).productId,
      'mb-destiny-fest-2024',
    );
    assert.deepEqual(parseGundamSignals('万代现货限定命运2024MBBUILD高达会场').grades, []);

    // B.12: 蓝异端全武装型 & IWSP 无点号
    assert.equal(
      evalWithPrice('万代超合金 METAL BUILD MBF-P03 蓝色异端高达全武装型', 299800).productId,
      'mb-blue-frame-std',
    );
    assert.equal(
      evalWithPrice('万代 CTM限定 METAL BUILD MB 蓝异端 高达SEED 全装备 新规 现货', 245800)
        .productId,
      'mb-blue-frame-lim',
    );
    assert.equal(
      evalWithPrice('万代METAL BUILD MB强袭高达IWSP全新未拆封武器配件包现货', 63800).productId,
      'mb-iwsp-pack',
    );
  });

  it('covers Task 179 P0 mismatch isolation and dual-pack negative guards (#1-#6)', () => {
    const policy = createMatchPolicy();
    const makeSku = (overrides) =>
      extractProductSignals({
        category: 'GUNDAM',
        series: 'METAL BUILD',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
        ...overrides,
      });

    const pool179P0 = [
      // #1: RG 海牛武器包 vs 浮游炮特效件 vs 双合一套装
      makeSku({
        id: 'rg-hinu-bazooka',
        name: 'RG 1/144 Hi-ν高达 专用级巨型巴祖卡发射器',
        series: 'RG 1/144 扩展装备',
        officialPriceCents: 10318,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
      }),
      makeSku({
        id: 'rg-hinu-funnel-fx',
        name: 'RG 1/144 Hi-ν高达用翼状浮游炮特效件',
        series: 'RG 1/144 扩展装备',
        officialPriceCents: 11143,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
      }),
      makeSku({
        id: 'rg-hinu-combo-fx',
        name: 'RG 1/144 Hi-ν高达专用 超米加火箭炮发射器&浮游炮特效件套装',
        series: 'RG 1/144 扩展装备',
        officialPriceCents: 11556,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '定制部件' },
          gundam: { grade: 'RG', scale: '1/144' },
        },
      }),
      // #2: 双机通用狙击手背包 / 阳电子炮背包
      makeSku({
        id: 'mb-astray-sniper',
        name: 'METAL BUILD 异端/强袭用狙击手背包',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 49939,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-astray-positron',
        name: 'METAL BUILD 强袭高达/蓝异端用 阳电子炮背包',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 45399,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      // #3: 海盗 X3 vs DRAGON SCALE 鞠炽天 / 雪霸 / 雪霸白色秘宝 / 贝尔拜恩
      makeSku({
        id: 'mb-crossbone-x3',
        name: 'METAL BUILD 海盗高达X3',
        modelCode: 'XM-X3',
        officialPriceCents: 118038,
      }),
      makeSku({
        id: 'mb-ds-juchitian',
        name: 'METAL BUILD DRAGON SCALE 鞠炽天',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 172517,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-ds-sirbine',
        name: 'METAL BUILD DRAGON SCALE 雪霸',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 122578,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-ds-sirbine-wt',
        name: 'METAL BUILD DRAGON SCALE 雪霸 -白色秘宝-',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 177057,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-ds-velbine',
        name: 'METAL BUILD DRAGON SCALE 贝尔拜恩/维尔宾 (那之国近卫骑士团长式样)',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 158897,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      // #4: 海盗高达X1 普通版
      makeSku({
        id: 'mb-crossbone-x1',
        name: 'METAL BUILD 海盗高达X1',
        modelCode: 'XM-X1',
        officialPriceCents: 108958,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      // #5: 凤装强袭背包 vs 嫣红强袭高达凤装备本体
      makeSku({
        id: 'mb-ootori-pack',
        name: 'METAL BUILD 凤装强袭背包',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 63559,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-rouge-ootori',
        name: 'METAL BUILD 嫣红强袭高达凤装备',
        modelCode: 'MBF-02',
        officialPriceCents: 113498,
      }),
      // #6 & #12: 神意高达普通版 vs CLIMAX BATTLE Ver.
      makeSku({
        id: 'mb-providence-std',
        name: 'METAL BUILD 神意高达',
        modelCode: 'ZGMF-X13A',
        officialPriceCents: 199756,
      }),
      makeSku({
        id: 'mb-providence-climax',
        name: 'METAL BUILD 神意高达 CLIMAX BATTLE Ver.',
        modelCode: 'ZGMF-X13A',
        officialPriceCents: 208836,
      }),
    ];

    const evalWithPrice = (title, priceCents) =>
      classifyOffer(
        makeOffer({ title }),
        pool179P0,
        (prod) =>
          applyPriceGuard(
            priceCents,
            prod.officialPriceCents,
            null,
            isSpecialProductSignals(prod),
            policy,
            prod,
          ),
        policy,
      );

    // #1: RG 海牛武器包 vs 浮游炮特效件双向硬隔离
    const rgBazookaRes = evalWithPrice(
      '万代 PB RG 海牛高达武器包 超绝米加粒子炮 火箭炮 拼装配件包',
      21832,
    );
    assert.equal(rgBazookaRes.confidence, 'MATCHED');
    assert.equal(rgBazookaRes.productId, 'rg-hinu-bazooka');

    const rgFunnelRes = evalWithPrice('万代 PB RG 1/144 海牛高达 翼状浮游炮特效件 配件包', 22800);
    assert.equal(rgFunnelRes.confidence, 'MATCHED');
    assert.equal(rgFunnelRes.productId, 'rg-hinu-funnel-fx');

    const rgComboRes = evalWithPrice(
      '万代 PB RG 1/144 海牛高达 超米加火箭炮发射器 浮游炮特效件套装',
      29800,
    );
    assert.equal(rgComboRes.confidence, 'MATCHED');
    assert.equal(rgComboRes.productId, 'rg-hinu-combo-fx');

    // 验证即使目录里只有浮游炮特效件，武器包也绝不能回退串台进去
    const bazookaVsFunnelOnly = classifyOffer(
      makeOffer({ title: '万代 PB RG 海牛高达武器包 超绝米加粒子炮 火箭炮 拼装配件包' }),
      [pool179P0[1]],
      'ok',
      policy,
    );
    assert.equal(bazookaVsFunnelOnly.confidence, 'UNMATCHED');

    // #2: 双机通用背包豁免负向守卫（3 条以上负向边界拦截 + 合法正向放行）
    for (const bundleTitle of [
      '万代 METAL BUILD MB 强袭高达 + 红异端 狙击手背包 打包合售',
      '万代 METAL BUILD MB 强袭高达、蓝异端 阳电子炮背包 配件包',
      '万代 METAL BUILD MB 强袭高达本体 蓝异端 狙击手背包',
      '万代 METAL BUILD MB 强袭高达 蓝异端 双机 阳电子炮背包',
    ]) {
      const blocked = evalWithPrice(bundleTitle, 45000);
      assert.notEqual(
        blocked.confidence,
        'MATCHED',
        `dual-pack bundle must be blocked: "${bundleTitle}"`,
      );
    }
    assert.equal(
      evalWithPrice('现货 万代 魂限定METAL BUILD MB蓝异端2R 强袭阳电子炮 配件包 不含本体', 38800)
        .productId,
      'mb-astray-positron',
    );
    assert.equal(
      evalWithPrice('有货万代 魂限定 METAL BUILD MB 红异端 蓝异端 狙击手背包 配件包', 38800)
        .productId,
      'mb-astray-sniper',
    );

    // #3: DRAGON SCALE 鞠炽天等纳入多机冲突词表
    const juchitianConflict = evalWithPrice(
      '万代 METAL BUILD MB海盗 X3骷髅 鞠炽天 鲁鲁外传',
      118000,
    );
    assert.notEqual(juchitianConflict.productId, 'mb-crossbone-x3');
    assert.equal(
      evalWithPrice('万代 METAL BUILD DRAGON SCALE 鞠炽天 叛逆的鲁路修 成品', 175000).productId,
      'mb-ds-juchitian',
    );
    assert.equal(
      evalWithPrice('万代 METAL BUILD DRAGON SCALE 雪霸 圣战士丹拜因 成品', 135000).productId,
      'mb-ds-sirbine',
    );
    assert.equal(
      evalWithPrice('万代 METAL BUILD DRAGON SCALE 雪霸 白色秘宝 成品', 188000).productId,
      'mb-ds-sirbine-wt',
    );
    assert.equal(
      evalWithPrice('万代 METAL BUILD DRAGON SCALE 贝尔拜恩 维尔宾 成品', 165000).productId,
      'mb-ds-velbine',
    );

    // #4: 海盗高达X1 与 X1改 / 骷髅之心互斥
    const x1KaiBlocked = evalWithPrice('万代 METAL BUILD MB 海盗高达X1 X1改 骷髅之心 成品', 158800);
    assert.notEqual(x1KaiBlocked.productId, 'mb-crossbone-x1');
    assert.equal(
      evalWithPrice('万代 METAL BUILD MB 海盗高达X1 全新现货', 138000).productId,
      'mb-crossbone-x1',
    );

    // #5: 凤装背包与嫣红强袭凤装备本体互斥
    const ootoriPackVsBody = evalWithPrice('万代 METAL BUILD MB 嫣红强袭 凤装背包 现货', 131998);
    assert.notEqual(ootoriPackVsBody.productId, 'mb-rouge-ootori');
    assert.equal(
      evalWithPrice('万代 METAL BUILD MB 凤装强袭背包 配件包 全新现货', 69800).productId,
      'mb-ootori-pack',
    );
    assert.equal(
      evalWithPrice('万代正品METAL BUILD 嫣红强袭高达 凤装备 SEED 成品', 136900).productId,
      'mb-rouge-ootori',
    );

    // #6 & #12: 神意高达普通版负向隔离 + 2025会场限定/抽选版归口 CLIMAX BATTLE Ver.
    for (const [title, price] of [
      ['万代 METAL BUILD MB 神意高达 2025会场限定 成品现货', 217429],
      ['万代 METAL BUILD MB 神意高达 2025年会场限定 天帝高达', 288800],
      ['万代 METAL BUILD MB 神意高达 抽选版 现货', 258000],
      ['万代 METAL BUILD MB 神意高达 2025抽选版 天帝', 325800],
    ]) {
      const res = evalWithPrice(title, price);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected CLIMAX MATCHED for "${title}": ${res.reason}`,
      );
      assert.equal(res.productId, 'mb-providence-climax');
    }
    // 即使目录中仅有普通神意，抽选版/会场限定也必须被隔离而不能混入普通版
    const climaxVsStdOnly = classifyOffer(
      makeOffer({ title: '万代 METAL BUILD MB 神意高达 2025会场抽选版' }),
      [pool179P0.find((p) => p.productId === 'mb-providence-std')],
      'ok',
      policy,
    );
    assert.equal(climaxVsStdOnly.confidence, 'UNMATCHED');
    // 普通神意与非抽选版继续命中普通版
    assert.equal(
      evalWithPrice('万代 METAL BUILD MB 神意高达 初版 全新现货', 248000).productId,
      'mb-providence-std',
    );
    assert.equal(
      evalWithPrice('万代 METAL BUILD MB 神意高达 非抽选版 全新现货', 248000).productId,
      'mb-providence-std',
    );
  });

  it('covers Task 179 P1 recall, alias, sibling isolation, EMA-06, SOUL_TRUNCATED, and LOENGRAUN (#7-#20)', () => {
    const policy = createMatchPolicy();
    const makeSku = (overrides) =>
      extractProductSignals({
        category: 'GUNDAM',
        series: 'METAL BUILD',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
        aliases: { v: 2, source: { subCategory: '限定版' }, gundam: { grade: 'METAL_BUILD' } },
        ...overrides,
      });

    const pool179P1 = [
      // #7 & #11: 神高达&神高达贰(Second) vs 神高达（明镜止水）+ SEED Spec II 回归对照
      makeSku({
        id: 'mb-god-second',
        name: 'METAL BUILD 神高达&神高达贰(Second)',
        modelCode: 'GF13-017NJII',
        officialPriceCents: 181597,
      }),
      makeSku({
        id: 'mb-god-hyper',
        name: 'METAL BUILD 神高达（明镜止水）',
        modelCode: 'GF13-017NJII',
        officialPriceCents: 163437,
      }),
      makeSku({
        id: 'mb-sf-normal',
        name: 'METAL BUILD 强袭自由高达',
        modelCode: 'ZGMF-X20A',
        officialPriceCents: 122578,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      // #8: 红莲圣天八极式
      makeSku({
        id: 'mb-ds-guren',
        name: 'METAL BUILD DRAGON SCALE 红莲圣天八极式',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 136198,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      // #9: 量子型00全刃式本体 vs 全刃式用配件套装
      makeSku({
        id: 'mb-00q-fs-body',
        name: 'METAL BUILD 量子型00高达 全刃式',
        modelCode: 'GNT-0000/FS',
        officialPriceCents: 204296,
      }),
      makeSku({
        id: 'mb-00q-fs-pack',
        name: 'METAL BUILD 量子型00高达 全刃式用配件套装',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 29509,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      // #10: 自由高达 CONCEPT 2 vs SNOW SPARKLE Ver.
      makeSku({
        id: 'mb-freedom-c2',
        name: 'METAL BUILD 自由高达 CONCEPT 2',
        modelCode: 'ZGMF-X10A',
        officialPriceCents: 118038,
        aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
      }),
      makeSku({
        id: 'mb-freedom-snow',
        name: 'METAL BUILD 自由高达 CONCEPT 2 SNOW SPARKLE Ver.',
        modelCode: 'ZGMF-X10A',
        officialPriceCents: 140737,
      }),
      // #13: 1.5高达
      makeSku({
        id: 'mb-gundam-15',
        name: 'METAL BUILD 1.5高达',
        modelCode: 'CB-001.5',
        officialPriceCents: 222456,
      }),
      // #14: 尼尔瓦修 type ZERO RS
      makeSku({
        id: 'mb-nirvash',
        name: 'METAL BUILD 尼尔瓦修 type ZERO RS',
        officialPriceCents: 199756,
      }),
      // #15: 京宝梵
      makeSku({
        id: 'mb-kampfer',
        name: 'METAL BUILD 京宝梵',
        modelCode: 'MS-18E',
        officialPriceCents: 163437,
      }),
      // #16: 兰斯洛特三兄弟
      makeSku({
        id: 'mb-ds-lancelot',
        name: 'METAL BUILD DRAGON SCALE 兰斯洛特‧阿尔比昂',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 158897,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-ds-lancelot-zero',
        name: 'METAL BUILD DRAGON SCALE 兰斯洛特·阿尔比昂 ZERO',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 158897,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      makeSku({
        id: 'mb-ds-lancelot-20th',
        name: 'METAL BUILD DRAGON SCALE 兰斯洛特·阿尔比昂（20周年纪念版）',
        series: 'METAL BUILD DRAGON SCALE',
        officialPriceCents: 172517,
        aliases: {
          v: 2,
          source: { subCategory: 'DRAGON SCALE' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
      // #17 & #18: 海盗高达X3
      makeSku({
        id: 'mb-crossbone-x3',
        name: 'METAL BUILD 海盗高达X3',
        modelCode: 'XM-X3',
        officialPriceCents: 118038,
      }),
      // #19: 强袭自由魂蓝 & 命运魂红
      makeSku({
        id: 'mb-sf-soul-blue',
        name: 'METAL BUILD 强袭自由高达 SOUL BLUE Ver.',
        modelCode: 'ZGMF-X20A',
        officialPriceCents: 122578,
      }),
      makeSku({
        id: 'mb-destiny-soul-red',
        name: 'METAL BUILD 命运高达 SOUL RED Ver.',
        modelCode: 'ZGMF-X42S',
        officialPriceCents: 122578,
      }),
      // #20: 阳电子炮背包
      makeSku({
        id: 'mb-astray-positron',
        name: 'METAL BUILD 强袭高达/蓝异端用 阳电子炮背包',
        series: 'METAL BUILD 扩展装备',
        officialPriceCents: 45399,
        aliases: {
          v: 2,
          classification: 'EXPANSION_PACK',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
      }),
    ];

    const evalWithPrice = (title, priceCents) =>
      classifyOffer(
        makeOffer({ title }),
        pool179P1,
        (prod) =>
          applyPriceGuard(
            priceCents,
            prod.officialPriceCents,
            null,
            isSpecialProductSignals(prod),
            policy,
            prod,
          ),
        policy,
      );

    // #7: 神高达二式 / 2式映射至 L2868，不触发 SPEC_II 否决，不破坏 SEED Spec II 隔离，与明镜止水互斥
    for (const [title, price] of [
      ['现货 万代 METAL BUILD 神& Mb神高达二式 成品模型', 142400],
      ['万代 METAL BUILD MB 神高达二式 第二批次 全新现货', 195000],
      ['万代 魂限定 METAL BUILD 神高达 机动武斗传G 二式', 146971],
      ['万代 METAL BUILD MB 神&神二式 神高达2式 现货', 188000],
    ]) {
      const res = evalWithPrice(title, price);
      assert.equal(res.confidence, 'MATCHED', `expected god-second for "${title}": ${res.reason}`);
      assert.equal(res.productId, 'mb-god-second');
    }
    // SEED 系列「强袭自由二式」仍必须被普通强袭自由硬隔离
    const sfSpec2 = evalWithPrice('万代 METAL BUILD MB 强袭自由二式 成品', 180000);
    assert.notEqual(sfSpec2.productId, 'mb-sf-normal');

    // #11: MBMETALBUILD 粘连锚点命中神高达（明镜止水）且不串 L2868
    const hyperRes = evalWithPrice('2026会场限定MBMETALBUILD模型神高达明镜止水mb明镜止水', 153000);
    assert.equal(hyperRes.confidence, 'MATCHED');
    assert.equal(hyperRes.productId, 'mb-god-hyper');

    // #8: 红莲圣天八级式 -> 八极式
    const gurenRes = evalWithPrice('万代 METAL BUILD MB 红莲圣天八级式 叛逆的鲁路修 成品', 146000);
    assert.equal(gurenRes.confidence, 'MATCHED');
    assert.equal(gurenRes.productId, 'mb-ds-guren');

    // #9: 全刃式武器扩展配件包唯一归口配件套装，不串本体
    const fsPackRes = evalWithPrice(
      '万代 METAL BUILD MB 高达00V 全刃式 武器扩展配件包 现货',
      48832,
    );
    assert.equal(fsPackRes.confidence, 'MATCHED');
    assert.equal(fsPackRes.productId, 'mb-00q-fs-pack');

    // #10: MB 雪耀自由 / mb雪耀归口 SNOW SPARKLE Ver.
    for (const title of [
      '万代 METAL BUILD mb雪耀自由 mb雪耀 自由高达 现货',
      '现货 万代 魂限定 MB 雪耀自由 高达SEED 成品',
    ]) {
      const res = evalWithPrice(title, 210000);
      assert.equal(
        res.confidence,
        'MATCHED',
        `expected snow sparkle for "${title}": ${res.reason}`,
      );
      assert.equal(res.productId, 'mb-freedom-snow');
    }

    // #13: METAL BUILD 1.5高达解除 missing_strong_evidence 且不误触发 Ver.1.5
    for (const [title, price] of [
      ['万代 魂限定 METAL BUILD MB 1.5高达 高达00 成品现货', 164500],
      ['现货 万代 METAL BUILD 1.5高达 CB-001.5 再生高达前身', 198000],
      ['万代 MB 1.5 GUNDAM 1.5高达 全新未拆封', 225000],
    ]) {
      const res = evalWithPrice(title, price);
      assert.equal(res.confidence, 'MATCHED', `expected 1.5 gundam for "${title}": ${res.reason}`);
      assert.equal(res.productId, 'mb-gundam-15');
    }

    // #14: 尼尔瓦修 type ZERO RS
    const nirvashRes = evalWithPrice(
      '万代 METAL BUILD 尼尔瓦修 type ZERO RS 交响诗篇 成品',
      239800,
    );
    assert.equal(nirvashRes.confidence, 'MATCHED');
    assert.equal(nirvashRes.productId, 'mb-nirvash');

    // #15: 京宝梵（¥3000 现货放行，¥300 疑定金严守低价底线拦截）
    const kampferSpot = evalWithPrice('万代 魂限定 METAL BUILD MB 京宝梵 MS-18E 成品现货', 300000);
    assert.equal(kampferSpot.confidence, 'MATCHED');
    assert.equal(kampferSpot.productId, 'mb-kampfer');
    const kampferDeposit = evalWithPrice('万代 魂限定 METAL BUILD MB 京宝梵 现货', 30000);
    assert.equal(kampferDeposit.confidence, 'AMBIGUOUS');
    assert.equal(kampferDeposit.reason, 'price_outlier');

    // #16: 兰斯洛特兄弟版本（普通版 vs ZERO/零式 vs 20周年）
    assert.equal(
      evalWithPrice('万代 METAL BUILD DRAGON SCALE 兰斯洛特 阿尔比昂 现货', 140000).productId,
      'mb-ds-lancelot',
    );
    assert.equal(
      evalWithPrice('万代 MB 兰斯洛特阿尔比昂 鲁路修 成品', 156000).productId,
      'mb-ds-lancelot',
    );
    assert.equal(
      evalWithPrice('万代 METAL BUILD 兰斯洛特 阿尔比昂 ZERO 零式 现货', 168000).productId,
      'mb-ds-lancelot-zero',
    );
    assert.equal(
      evalWithPrice('万代 METAL BUILD 兰斯洛特 阿尔比昂 20周年纪念版', 188000).productId,
      'mb-ds-lancelot-20th',
    );

    // #17: 海盗高达X3 EMA-06 不误触发 title_internal_conflict；且 isMbCrossboneX3Product 精准识别
    const x3EmaRes = evalWithPrice('万代 METAL BUILD 海盗 高达 X3 骷髅 EMA-06 全新现货', 188800);
    assert.equal(x3EmaRes.confidence, 'MATCHED');
    assert.equal(x3EmaRes.productId, 'mb-crossbone-x3');
    assert.equal(
      isMbCrossboneX3Product(pool179P1.find((p) => p.productId === 'mb-crossbone-x3')),
      true,
    );
    assert.equal(
      isMbCrossboneX3Product(pool179P1.find((p) => p.productId === 'mb-kampfer')),
      false,
    );

    // #19: SOUL_TRUNCATED 正则兼容「灵魂 蓝 / 灵魂 红」，同时仍拦截裸「灵魂」截断
    assert.equal(
      evalWithPrice('万代 METAL BUILD 强袭自由高达 灵魂 蓝 版 成品', 240000).productId,
      'mb-sf-soul-blue',
    );
    assert.equal(
      evalWithPrice('万代 METAL BUILD 命运高达 灵魂 红 版 成品', 240000).productId,
      'mb-destiny-soul-red',
    );
    assert.equal(extractCollabKey('日本直邮Metal Build 命运高达 灵魂'), 'SOUL_TRUNCATED');
    assert.equal(extractCollabKey('万代 METAL BUILD 强袭自由高达 灵魂 蓝'), 'SOUL_BLUE');
    assert.equal(extractCollabKey('万代 METAL BUILD 命运高达 灵魂 红'), 'SOUL_RED');

    // #20: LOHENGRIN 与 LOENGRAUN 双向识别
    assert.equal(
      evalWithPrice('万代 METAL BUILD 蓝异端 强袭 LOHENGRIN LAUNCHER 配件包', 45000).productId,
      'mb-astray-positron',
    );
    assert.equal(
      evalWithPrice('万代 METAL BUILD 蓝异端 强袭 LOENGRAUN LAUNCHER 配件包', 45000).productId,
      'mb-astray-positron',
    );
  });

  it('enforces Task 179 global <3x officialPriceCents upper-bound exemption without weakening higher caps or low-price guards (#22)', () => {
    const policy = createMatchPolicy();
    const rgNormal = extractProductSignals({
      id: 'rg-normal',
      name: 'RG 1/144 RX-78-2 高达',
      category: 'GUNDAM',
      series: 'RG 1/144',
      modelCode: 'RX-78-2',
      barcode: null,
      officialPriceCents: 20000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'RG', scale: '1/144' } },
    });
    const rgPb = extractProductSignals({
      id: 'rg-pb',
      name: 'RG 1/144 完美独角兽高达',
      category: 'GUNDAM',
      series: 'RG 1/144',
      modelCode: 'RX-0',
      barcode: null,
      officialPriceCents: 35000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      aliases: {
        v: 2,
        source: { subCategory: '网络限定版' },
        gundam: { grade: 'RG', scale: '1/144' },
      },
    });
    const mbExp = extractProductSignals({
      id: 'mb-exp',
      name: 'METAL BUILD 凤装强袭背包',
      category: 'GUNDAM',
      series: 'METAL BUILD 扩展装备',
      modelCode: null,
      barcode: null,
      officialPriceCents: 60000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      aliases: {
        v: 2,
        classification: 'EXPANSION_PACK',
        source: { subCategory: '限定版' },
        gundam: { grade: 'METAL_BUILD' },
      },
    });
    const mbBody = extractProductSignals({
      id: 'mb-body',
      name: 'METAL BUILD 命运高达',
      category: 'GUNDAM',
      series: 'METAL BUILD',
      modelCode: 'ZGMF-X42S',
      barcode: null,
      officialPriceCents: 120000,
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      aliases: { v: 2, source: { subCategory: '普通版' }, gundam: { grade: 'METAL_BUILD' } },
    });

    // 1. 普通通贩（原 priceRatioCeil=2.0，历史中位数 150 元）：低于官价 3 倍（599 元 < 600 元）放行，不触发 price_outlier 或上偏 price_suspicious
    assert.equal(applyPriceGuard(59900, 20000, 15000, false, policy, rgNormal), 'ok');
    // 恰好等于 3.0x 时豁免失效（> 历史中位数 3 倍触发 price_suspicious）；超 3.0x（601 元 / 99,999 元）拦截 price_outlier
    assert.equal(applyPriceGuard(60000, 20000, 15000, false, policy, rgNormal), 'price_suspicious');
    assert.equal(applyPriceGuard(60100, 20000, 15000, false, policy, rgNormal), 'price_outlier');
    assert.equal(applyPriceGuard(9999900, 120000, 180000, false, policy, mbBody), 'price_outlier');

    // 2. 兼容既有更高上限：PB 6.0x、MB 扩展包 3.5x、MB 本体 6.0x 均严禁被反向收紧回 3.0x
    assert.equal(applyPriceGuard(192500, 35000, null, true, policy, rgPb), 'ok'); // 5.5x <= 6.0x
    assert.equal(applyPriceGuard(204000, 60000, null, true, policy, mbExp), 'ok'); // 3.4x <= 3.5x
    assert.equal(applyPriceGuard(600000, 120000, null, false, policy, mbBody), 'ok'); // 5.0x <= 6.0x

    // 3. 严守低价底线：绝不放宽 floorRatio、中位数下偏或 MB 400 元底线
    assert.equal(applyPriceGuard(7900, 20000, 18000, false, policy, rgNormal), 'price_outlier');
    assert.equal(applyPriceGuard(11000, 20000, 22000, false, policy, rgNormal), 'price_suspicious');
    assert.equal(applyPriceGuard(30000, 163437, null, true, policy, mbBody), 'price_outlier');
  });
});
