import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import { SortOrder } from '@toy-price/api-types';
import {
  OfferClassifyService,
  deriveTaobaoBackfillKeyword,
} from '../dist/matching/offer-classify.service.js';
import { ProductsService } from '../dist/products/products.service.js';
import { buildDiscoverKeyword } from '../dist/snapshots/snapshots.service.js';
import {
  DIRTY_OFFER_CLEANUP_RULES,
  matchDirtyListingRule,
  parseCleanArgs,
  runCleanup,
} from '../../../scripts/clean-misbound-offers-151.mjs';
import {
  CATALOG_FETCH_SORT,
  DEFAULT_EMPTY_PAGE_STOP,
  DEFAULT_MAX_PAGES,
  DEFAULT_PAGE_DELAY_MS,
  DEFAULT_PDD_CONSERVATIVE_DELAY_MS,
  DEFAULT_PDD_CONSERVATIVE_LIMIT,
  DISCOVER_HELP_TEXT,
  DISCOVER_TABLE_HEADER,
  accumulateByPlatform,
  buildCatalogTargets,
  buildDiscoverRequestBody,
  buildRawSnapshotRecord,
  buildSearchKeyword,
  classifyMatchBreakdown,
  extractRawOffersFromReport,
  fetchAllProducts,
  filterRawOffersByPlatform,
  formatByPlatformSummary,
  formatDiscoverRow,
  formatDiscoverSummary,
  formatPaginationStatusInline,
  formatPlatformStatusInline,
  formatVerboseDetails,
  isEmptyOfferProduct,
  loadRawSnapshotFile,
  loadTargetOverrides,
  matchesSeriesFilter,
  normalizeTargetOverridesConfig,
  parseArgs,
  resolveEffectivePlatformConfig,
  resolveTargetPaginationConfig,
  resolveTargetProduct,
  runDiscover,
  sanitizeCliError,
  selectCatalogTargets,
} from '../../../scripts/discover-catalog.mjs';

function makeMatchedEntry(productId, offerKey = 'TAOBAO:1001') {
  return {
    offer: { platform: 'TAOBAO', externalItemId: offerKey },
    cnyPriceCents: 120000,
    classification: {
      offerKey,
      confidence: 'MATCHED',
      category: 'GUNDAM',
      productId,
      score: 0.92,
      margin: 0.3,
      reason: 'ok',
      candidates: [],
      warnings: [],
    },
    action: 'dry_run',
  };
}

describe('discover-catalog target vs cross-product match breakdown', () => {
  it('counts all target matches when every matched offer belongs to target productId', () => {
    const report = {
      totalInput: 8,
      matched: [
        makeMatchedEntry('prod-mb-red', 'TAOBAO:1'),
        makeMatchedEntry('prod-mb-red', 'PINDUODUO:2'),
        makeMatchedEntry('prod-mb-red', 'TAOBAO:3'),
      ],
      persistedCount: 0,
      coversUpdated: 0,
    };

    const breakdown = classifyMatchBreakdown(report, 'prod-mb-red');

    assert.equal(breakdown.targetResolved, true);
    assert.equal(breakdown.matched, 3);
    assert.equal(breakdown.targetMatched, 3);
    assert.equal(breakdown.crossMatched, 0);
    assert.equal(breakdown.unknownTargetMatched, 0);
    assert.equal(breakdown.unknownProductIdMatched, 0);
  });

  it('counts pure cross-product matches (e.g. searching MB hits MG, searching GFFMC hits PGU)', () => {
    const mbReport = {
      totalInput: 10,
      matched: [
        makeMatchedEntry('prod-mg-red', 'TAOBAO:101'),
        makeMatchedEntry('prod-mg-red', 'PINDUODUO:102'),
      ],
      persistedCount: 0,
      coversUpdated: 0,
    };
    const mbBreakdown = classifyMatchBreakdown(mbReport, 'prod-mb-red');
    assert.equal(mbBreakdown.targetResolved, true);
    assert.equal(mbBreakdown.matched, 2);
    assert.equal(mbBreakdown.targetMatched, 0);
    assert.equal(mbBreakdown.crossMatched, 2);

    const gffmcReport = {
      totalInput: 10,
      matched: [
        makeMatchedEntry('prod-pgu-rx78', 'TAOBAO:201'),
        makeMatchedEntry('prod-pgu-rx78', 'PINDUODUO:202'),
        makeMatchedEntry('prod-pgu-rx78', 'TAOBAO:203'),
      ],
      persistedCount: 0,
      coversUpdated: 0,
    };
    const gffmcBreakdown = classifyMatchBreakdown(gffmcReport, 'prod-gffmc-rx78');
    assert.equal(gffmcBreakdown.targetResolved, true);
    assert.equal(gffmcBreakdown.matched, 3);
    assert.equal(gffmcBreakdown.targetMatched, 0);
    assert.equal(gffmcBreakdown.crossMatched, 3);
  });

  it('splits mixed hits accurately with targetMatched + crossMatched === matched', () => {
    const report = {
      totalInput: 12,
      matched: [
        makeMatchedEntry('prod-mb-sf', 'TAOBAO:301'),
        makeMatchedEntry('prod-mgex-sf', 'TAOBAO:302'),
        makeMatchedEntry('prod-mb-sf', 'PINDUODUO:303'),
        makeMatchedEntry('prod-mr-sf', 'PINDUODUO:304'),
        makeMatchedEntry('prod-mb-sf', 'TAOBAO:305'),
      ],
      persistedCount: 5,
      coversUpdated: 1,
    };

    const breakdown = classifyMatchBreakdown(report, 'prod-mb-sf');

    assert.equal(breakdown.targetResolved, true);
    assert.equal(breakdown.matched, 5);
    assert.equal(breakdown.targetMatched, 3);
    assert.equal(breakdown.crossMatched, 2);
    assert.equal(breakdown.targetMatched + breakdown.crossMatched, breakdown.matched);
    assert.equal(breakdown.persisted, 5);
    assert.equal(breakdown.coversUpdated, 1);
  });

  it('safely falls back to unknown when targetProductId is missing or null', () => {
    const report = {
      totalInput: 6,
      matched: [
        makeMatchedEntry('prod-mg-red', 'TAOBAO:401'),
        makeMatchedEntry('prod-pgu-rx78', 'TAOBAO:402'),
      ],
      persistedCount: 0,
      coversUpdated: 0,
    };

    const breakdown = classifyMatchBreakdown(report, null);

    assert.equal(breakdown.targetResolved, false);
    assert.equal(breakdown.matched, 2);
    assert.equal(breakdown.targetMatched, null);
    assert.equal(breakdown.crossMatched, null);
    assert.equal(breakdown.unknownTargetMatched, 2);
    assert.equal(breakdown.unknownProductIdMatched, 0);
  });

  it('tracks missing/empty/null classification.productId without miscounting as crossMatched', () => {
    const report = {
      totalInput: 5,
      matched: [
        makeMatchedEntry('prod-target', 'TAOBAO:1'),
        makeMatchedEntry('prod-other', 'TAOBAO:2'),
        makeMatchedEntry('', 'TAOBAO:3'),
        makeMatchedEntry(null, 'TAOBAO:4'),
        makeMatchedEntry(undefined, 'TAOBAO:5'),
      ],
      persistedCount: 0,
      coversUpdated: 0,
    };

    const breakdown = classifyMatchBreakdown(report, 'prod-target');

    assert.equal(breakdown.matched, 5);
    assert.equal(breakdown.targetMatched, 1);
    assert.equal(breakdown.crossMatched, 1);
    assert.equal(breakdown.unknownProductIdMatched, 3);
    assert.equal(
      breakdown.targetMatched +
        breakdown.crossMatched +
        breakdown.unknownTargetMatched +
        breakdown.unknownProductIdMatched,
      breakdown.matched,
    );
  });

  it('handles null report or malformed matched field safely', () => {
    const breakdownNull = classifyMatchBreakdown(null, 'prod-target');
    assert.equal(breakdownNull.input, 0);
    assert.equal(breakdownNull.matched, 0);
    assert.equal(breakdownNull.targetMatched, 0);
    assert.equal(breakdownNull.crossMatched, 0);

    const breakdownBadMatched = classifyMatchBreakdown({ totalInput: 3, matched: 'bad' }, null);
    assert.equal(breakdownBadMatched.input, 3);
    assert.equal(breakdownBadMatched.matched, 0);
    assert.equal(breakdownBadMatched.targetResolved, false);
    assert.equal(breakdownBadMatched.targetMatched, null);
  });
});

describe('discover-catalog target product resolution', () => {
  const catalog = [
    {
      id: 'prod-mb-red',
      name: 'METAL BUILD 异端高达红色机改',
      modelCode: 'MBF-P02KAI',
      barcode: '4573102000001',
    },
    {
      id: 'prod-gffmc-rx78',
      name: 'GFFMC RX-78-2 元祖高达',
      modelCode: 'RX-78-2',
    },
    {
      id: 'prod-pgu-rx78',
      name: 'PG UNLEASHED 1/60 RX-78-2 元祖高达',
      modelCode: 'RX-78-2',
    },
    {
      id: 'prod-rg-nu',
      name: 'RG 1/144 ν高达（牛高达）',
      modelCode: 'RX-93',
    },
  ];

  it('resolves unique product by exact name, buildSearchKeyword, cleaned keyword, and unique modelCode', () => {
    assert.deepEqual(resolveTargetProduct('METAL BUILD 异端高达红色机改', catalog), {
      productId: 'prod-mb-red',
      productName: 'METAL BUILD 异端高达红色机改',
      reason: 'exact_name',
    });

    assert.deepEqual(resolveTargetProduct('GFFMC　RX-78-2  元祖高达', catalog), {
      productId: 'prod-gffmc-rx78',
      productName: 'GFFMC RX-78-2 元祖高达',
      reason: 'exact_name',
    });

    assert.deepEqual(resolveTargetProduct('RG 牛高达', catalog), {
      productId: 'prod-rg-nu',
      productName: 'RG 1/144 ν高达（牛高达）',
      reason: 'exact_keyword',
    });

    assert.deepEqual(resolveTargetProduct('RG ν高达', catalog), {
      productId: 'prod-rg-nu',
      productName: 'RG 1/144 ν高达（牛高达）',
      reason: 'cleaned_keyword',
    });

    assert.deepEqual(resolveTargetProduct('RG 1/144 ν高达', catalog), {
      productId: 'prod-rg-nu',
      productName: 'RG 1/144 ν高达（牛高达）',
      reason: 'cleaned_keyword',
    });

    assert.deepEqual(resolveTargetProduct('MBF-P02KAI', catalog), {
      productId: 'prod-mb-red',
      productName: 'METAL BUILD 异端高达红色机改',
      reason: 'exact_code',
    });
  });

  it('returns null when keyword is ambiguous or not found without falling through', () => {
    // 多个商品共享 modelCode RX-78-2 -> 歧义返回 null
    const ambiguousCode = resolveTargetProduct('RX-78-2', catalog);
    assert.equal(ambiguousCode.productId, null);
    assert.equal(ambiguousCode.reason, 'ambiguous');

    // Tier 1 精确名称冲突时直接判歧义，不降级到更宽松层
    const duplicateNameCatalog = [
      { id: 'p1', name: '测试高达', modelCode: 'UNIQUE-A' },
      { id: 'p2', name: '测试高达', modelCode: 'UNIQUE-B' },
    ];
    const tierConflict = resolveTargetProduct('测试高达', duplicateNameCatalog);
    assert.equal(tierConflict.productId, null);
    assert.equal(tierConflict.reason, 'ambiguous');

    // 临时关键词不存在 -> not_found，不做子串误匹配
    const notFound = resolveTargetProduct('异端高达', catalog);
    assert.equal(notFound.productId, null);
    assert.equal(notFound.reason, 'not_found');
  });

  it('builds catalog targets preserving per-product targetProductId even on shared keywords and missing-id safety', () => {
    const products = [
      { id: 'p-1', name: 'METAL BUILD 异端高达红色机改', modelCode: 'MBF-P02KAI' },
      { id: 'p-2', name: 'MG 1/100 自由高达（初版）', modelCode: 'ZGMF-X10A' },
      { id: 'p-3', name: 'MG 1/100 自由高达（再版）', modelCode: 'ZGMF-X10A' },
      { id: 'p-2', name: 'MG 1/100 自由高达（初版）', modelCode: 'ZGMF-X10A' },
      { id: '', name: '缺ID商品', modelCode: 'NO-ID' },
      { id: 'p-empty', name: '', modelCode: '' },
    ];

    const targets = buildCatalogTargets(products);

    assert.equal(targets.length, 4);
    assert.deepEqual(targets[0], {
      name: 'METAL BUILD 异端高达红色机改',
      keyword: 'METAL BUILD 异端高达红色机改',
      targetProductId: 'p-1',
      targetStatus: 'unique',
    });
    assert.deepEqual(targets[1], {
      name: 'MG 1/100 自由高达（初版）',
      keyword: 'MG 自由高达',
      targetProductId: 'p-2',
      targetStatus: 'unique',
    });
    assert.deepEqual(targets[2], {
      name: 'MG 1/100 自由高达（再版）',
      keyword: 'MG 自由高达',
      targetProductId: 'p-3',
      targetStatus: 'unique',
    });
    assert.equal(targets[3].targetProductId, null);
    assert.equal(targets[3].targetStatus, 'missing_id');
  });
});

describe('discover-catalog runDiscover formatting and end-to-end orchestration', () => {
  it('outputs targetMatched=0 and crossMatched>0 for single --keyword dry-run with cross hits', async () => {
    const logs = [];
    const errors = [];
    const warns = [];

    const result = await runDiscover(
      {
        apply: false,
        limit: 10,
        delay: 0,
        apiUrl: 'http://127.0.0.1:3000/api/v1',
        keyword: 'METAL BUILD 异端高达红色机改',
      },
      {
        adminToken: 'test-token',
        fetchAllProducts: async () => [
          { id: 'prod-mb-red', name: 'METAL BUILD 异端高达红色机改', modelCode: 'MBF-P02KAI' },
          { id: 'prod-mg-red', name: 'MG 1/100 异端高达红色机改', modelCode: 'MBF-P02KAI' },
        ],
        discoverKeyword: async () => ({
          totalInput: 10,
          matched: [
            makeMatchedEntry('prod-mg-red', 'TAOBAO:1'),
            makeMatchedEntry('prod-mg-red', 'PINDUODUO:2'),
          ],
          persistedCount: 0,
          coversUpdated: 0,
        }),
        log: (line) => logs.push(line),
        warn: (line) => warns.push(line),
        error: (line) => errors.push(line),
      },
    );

    assert.equal(errors.length, 0);
    assert.equal(warns.length, 0);
    assert.equal(logs[1], DISCOVER_TABLE_HEADER);
    assert.equal(
      logs[2],
      'METAL BUILD 异端高达红色机改 | METAL BUILD 异端高达红色机改 | 10 | 2 | 0 | 2 | 0 | 0',
    );
    assert.match(logs[3], /matched=2 targetMatched=0 crossMatched=2/);
    assert.equal(result.totals.targetMatched, 0);
    assert.equal(result.totals.crossMatched, 2);
  });

  it('safely degrades when --keyword cannot resolve unique target or product fetch fails', async () => {
    const logs = [];
    const warns = [];

    const result = await runDiscover(
      {
        apply: false,
        limit: 5,
        delay: 0,
        apiUrl: 'http://127.0.0.1:3000/api/v1',
        keyword: '临时未知关键词',
      },
      {
        adminToken: '',
        fetchAllProducts: async () => {
          throw new Error('ECONNREFUSED');
        },
        discoverKeyword: async () => ({
          totalInput: 4,
          matched: [makeMatchedEntry('prod-any', 'TAOBAO:99')],
          persistedCount: 0,
          coversUpdated: 0,
        }),
        log: (line) => logs.push(line),
        warn: (line) => warns.push(line),
        error: () => {},
      },
    );

    assert.equal(warns.length, 1);
    assert.match(warns[0], /反查标准商品失败/);
    assert.equal(logs[2], '临时未知关键词 | 临时未知关键词 | 4 | 1 | unknown | unknown | 0 | 0');
    assert.match(
      logs[3],
      /matched=1 targetMatched=unknown crossMatched=unknown unknownTargets=1 unknownTargetMatched=1/,
    );
    assert.match(logs[4], /未能反查到唯一标准商品/);
    assert.equal(result.totals.unknownTargetMatched, 1);
  });

  it('preserves conservation identity across mixed resolved, unresolved, and failed targets', async () => {
    const logs = [];
    const errors = [];

    const { totals } = await runDiscover(
      {
        apply: true,
        limit: 10,
        delay: 0,
        apiUrl: 'http://127.0.0.1:3000/api/v1',
        keyword: '',
      },
      {
        adminToken: 'tok',
        fetchAllProducts: async () => [
          { id: 'p-a', name: '商品A' },
          { id: '', name: '商品B（无ID）' },
          { id: 'p-c', name: '商品C' },
        ],
        discoverKeyword: async (_apiUrl, _token, keyword) => {
          if (keyword === '商品A') {
            return {
              totalInput: 5,
              matched: [makeMatchedEntry('p-a', 'T:1'), makeMatchedEntry('p-c', 'T:2')],
              persistedCount: 2,
              coversUpdated: 1,
            };
          }
          if (keyword === '商品B') {
            return {
              totalInput: 3,
              matched: [makeMatchedEntry('p-b1', 'T:3')],
              persistedCount: 1,
              coversUpdated: 0,
            };
          }
          throw new Error('HTTP 502 Bad Gateway');
        },
        log: (line) => logs.push(line),
        warn: () => {},
        error: (line) => errors.push(line),
      },
    );

    assert.equal(totals.targets, 3);
    assert.equal(totals.failed, 1);
    assert.equal(totals.resolvedTargets, 2);
    assert.equal(totals.unresolvedTargets, 1);
    assert.equal(totals.matched, 3);
    assert.equal(totals.targetMatched, 1);
    assert.equal(totals.crossMatched, 1);
    assert.equal(totals.unknownTargetMatched, 1);
    assert.equal(
      totals.targetMatched +
        totals.crossMatched +
        totals.unknownTargetMatched +
        totals.unknownProductIdMatched,
      totals.matched,
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0], /ERROR: HTTP 502 Bad Gateway/);
  });

  it('truncates overly long --keyword consistently for lookup and discover request', async () => {
    const longPrefix = 'A'.repeat(100);
    const overlyLongKeyword = `${longPrefix}EXTRA_SUFFIX`;
    let requestedKeyword = '';

    const { totals } = await runDiscover(
      {
        apply: false,
        limit: 5,
        delay: 0,
        apiUrl: 'http://127.0.0.1:3000/api/v1',
        keyword: overlyLongKeyword,
      },
      {
        adminToken: '',
        fetchAllProducts: async () => [{ id: 'p-long', name: longPrefix }],
        discoverKeyword: async (_apiUrl, _token, keyword) => {
          requestedKeyword = keyword;
          return {
            totalInput: 2,
            matched: [makeMatchedEntry('p-long', 'T:1')],
            persistedCount: 0,
            coversUpdated: 0,
          };
        },
        log: () => {},
        warn: () => {},
        error: () => {},
      },
    );

    assert.equal(requestedKeyword, longPrefix);
    assert.equal(totals.targetMatched, 1);
    assert.equal(totals.crossMatched, 0);
  });

  it('formats row and summary helpers cleanly', () => {
    const row = formatDiscoverRow(
      { name: 'MB 强袭自由', keyword: 'MB 强袭自由' },
      {
        input: 8,
        matched: 3,
        targetMatched: 1,
        crossMatched: 2,
        targetResolved: true,
        persisted: 0,
        coversUpdated: 0,
      },
    );
    assert.equal(row, 'MB 强袭自由 | MB 强袭自由 | 8 | 3 | 1 | 2 | 0 | 0');

    const summary = formatDiscoverSummary(
      {
        targets: 2,
        resolvedTargets: 2,
        unresolvedTargets: 0,
        failed: 0,
        input: 20,
        matched: 5,
        targetMatched: 2,
        crossMatched: 3,
        unknownTargetMatched: 0,
        unknownProductIdMatched: 0,
        persisted: 0,
        coversUpdated: 0,
      },
      'DRY-RUN',
    );
    assert.equal(
      summary,
      '[db:discover] 总计 (DRY-RUN) targets=2 failed=0 input=20 matched=5 targetMatched=2 crossMatched=3 persisted=0 coversUpdated=0',
    );
  });

  it('integrates directly with real OfferClassifyService ClassifyReport output', async () => {
    const products = [
      {
        id: 'prod-mb-red',
        name: 'METAL BUILD 异端高达红色机改',
        aliases: ['MB红异端改', 'MB红色异端', 'METAL BUILD Astray Red Frame Kai'],
        category: 'GUNDAM',
        series: 'METAL BUILD',
        modelCode: 'MBF-P02KAI',
        barcode: null,
        officialPriceCents: 132000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      },
      {
        id: 'prod-mg-red',
        name: 'MG 1/100 异端高达红色机改',
        aliases: ['MG红异端改', 'MG红色异端', 'MBF-P02KAI'],
        category: 'GUNDAM',
        series: 'MG 1/100',
        modelCode: 'MBF-P02KAI',
        barcode: '4573102615000',
        officialPriceCents: 24000,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      },
    ];

    const prisma = {
      toyProduct: {
        async findMany() {
          return products;
        },
      },
      platformListing: {
        async findMany() {
          return [];
        },
      },
      priceSnapshot: {
        async findMany() {
          return [];
        },
      },
    };
    const redis = {
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      async searchAllRaw() {
        return [
          {
            platform: 'TAOBAO',
            externalItemId: 'tb-mg-red-1',
            title: '万代拼装模型 MG 1/100 异端高达红色机改 MBF-P02KAI 正版现货',
            shopName: '高达旗舰店',
            condition: 'NEW',
            currency: 'CNY',
            originalPriceAmount: 23500,
            inStock: true,
            jumpType: 'H5_LINK',
            jumpPayload: 'https://item.taobao.com/item.htm?id=tb-mg-red-1',
          },
        ];
      },
    };

    const service = new OfferClassifyService(prisma, redis, adapters);
    const report = await service.discoverAndClassify('METAL BUILD 异端高达红色机改', 5, {
      dryRun: true,
    });

    const breakdown = classifyMatchBreakdown(report, 'prod-mb-red');
    assert.equal(breakdown.targetResolved, true);
    assert.equal(breakdown.matched, 1);
    assert.equal(breakdown.targetMatched, 0);
    assert.equal(breakdown.crossMatched, 1);
    assert.equal(breakdown.unknownProductIdMatched, 0);
  });
});

describe('discover-catalog CLI per-platform flags and byPlatform observability', () => {
  it('parses --pdd-limit, --taobao-limit, --pdd-delay, and enforces precedence rules', () => {
    // 1. 默认无参数：PDD 保守封顶 10，默认保守延迟 1200ms
    const defaultParsed = parseArgs([]);
    const defaultEff = resolveEffectivePlatformConfig(defaultParsed);
    assert.equal(defaultEff.limit, 10);
    assert.equal(defaultEff.taobaoLimit, 10);
    assert.equal(defaultEff.pddLimit, DEFAULT_PDD_CONSERVATIVE_LIMIT);
    assert.equal(defaultEff.effectiveDelay, DEFAULT_PDD_CONSERVATIVE_DELAY_MS);
    assert.equal(defaultEff.limitByPlatform, undefined);

    // 2. 高 --limit 30 且省略 --pdd-limit：自动保守限制 PDD=10，且显式 --delay 800 被尊重
    const highLimitParsed = parseArgs(['--apply', '--limit', '30', '--delay', '800']);
    const highLimitEff = resolveEffectivePlatformConfig(highLimitParsed);
    assert.equal(highLimitParsed.apply, true);
    assert.equal(highLimitEff.limit, 30);
    assert.equal(highLimitEff.taobaoLimit, 30);
    assert.equal(highLimitEff.pddLimit, 10);
    assert.equal(highLimitEff.effectiveDelay, 800);
    assert.deepEqual(highLimitEff.limitByPlatform, { PINDUODUO: 10 });

    // 3. 显式 --pdd-limit 与 --pdd-delay：取 max(--delay, --pdd-delay)
    const explicitPdd = parseArgs([
      '--limit=30',
      '--pdd-limit=15',
      '--delay=500',
      '--pdd-delay=1500',
    ]);
    const explicitEff = resolveEffectivePlatformConfig(explicitPdd);
    assert.equal(explicitEff.taobaoLimit, 30);
    assert.equal(explicitEff.pddLimit, 15);
    assert.equal(explicitEff.effectiveDelay, 1500);
    assert.deepEqual(explicitEff.limitByPlatform, { PINDUODUO: 15 });

    // 4. --pdd-limit 0 跳过拼多多：仅使用 --delay，不叠加 --pdd-delay
    const skipPdd = parseArgs([
      '--limit',
      '25',
      '--pdd-limit',
      '0',
      '--delay',
      '300',
      '--pdd-delay',
      '2000',
    ]);
    const skipPddEff = resolveEffectivePlatformConfig(skipPdd);
    assert.equal(skipPddEff.pddLimit, 0);
    assert.equal(skipPddEff.effectiveDelay, 300);
    assert.deepEqual(skipPddEff.limitByPlatform, { PINDUODUO: 0 });

    // 5. 仅拼多多补抓模式：--taobao-limit 0 --pdd-limit 12 --pdd-delay 1500
    const pddOnly = parseArgs(['--taobao-limit', '0', '--pdd-limit', '12', '--pdd-delay', '1500']);
    const pddOnlyEff = resolveEffectivePlatformConfig(pddOnly);
    assert.equal(pddOnlyEff.taobaoLimit, 0);
    assert.equal(pddOnlyEff.pddLimit, 12);
    assert.equal(pddOnlyEff.effectiveDelay, 1500);
    assert.deepEqual(pddOnlyEff.limitByPlatform, { TAOBAO: 0, PINDUODUO: 12 });

    // 6. --help 输出包含优先级文档；越界参数抛错
    assert.equal(parseArgs(['--help']).help, true);
    assert.match(DISCOVER_HELP_TEXT, /--pdd-limit/);
    assert.match(DISCOVER_HELP_TEXT, /--pdd-delay/);
    assert.throws(() => parseArgs(['--pdd-limit', '51']), /--pdd-limit/);
    assert.throws(() => parseArgs(['--pdd-limit']), /--pdd-limit/);
    assert.throws(() => parseArgs(['--pdd-delay', '-1']), /--pdd-delay/);
  });

  it('formats per-target inline platform statuses and aggregate byPlatform summary with sanitized errors', () => {
    // 全部正常且 rawCount > 0 且无重试 -> 不追加 inline 状态
    assert.equal(
      formatPlatformStatusInline({
        TAOBAO: { platform: 'TAOBAO', status: 'ok', rawCount: 30, retryCount: 0 },
        PINDUODUO: { platform: 'PINDUODUO', status: 'ok', rawCount: 10, retryCount: 0 },
      }),
      '',
    );

    // 单平台限流失败 -> 清晰输出平台状态与重试次数
    const inlineErr = formatPlatformStatusInline({
      TAOBAO: { platform: 'TAOBAO', status: 'ok', rawCount: 30, retryCount: 0 },
      PINDUODUO: {
        platform: 'PINDUODUO',
        status: 'error',
        rawCount: 0,
        retryCount: 2,
        errorCode: 'RATE_LIMIT',
      },
    });
    assert.equal(inlineErr, 'TAOBAO=30(ok), PDD=0(err:RATE_LIMIT,r=2)');

    // 单平台返回 0 条（无报错）-> 同样显式展示以区分无结果 vs 报错
    const inlineZero = formatPlatformStatusInline({
      TAOBAO: { platform: 'TAOBAO', status: 'ok', rawCount: 12, retryCount: 0 },
      PINDUODUO: { platform: 'PINDUODUO', status: 'ok', rawCount: 0, retryCount: 0 },
    });
    assert.equal(inlineZero, 'TAOBAO=12(ok), PDD=0(ok)');

    const totals = {};
    accumulateByPlatform(totals, {
      TAOBAO: { platform: 'TAOBAO', status: 'ok', rawCount: 30, retryCount: 0 },
      PINDUODUO: {
        platform: 'PINDUODUO',
        status: 'error',
        rawCount: 0,
        retryCount: 2,
        errorCode: 'RATE_LIMIT',
        errorMessage: 'PDD限流 client_secret=LEAKED_SECRET sign=ABC123',
      },
    });
    accumulateByPlatform(totals, {
      TAOBAO: { platform: 'TAOBAO', status: 'ok', rawCount: 25, retryCount: 0 },
      PINDUODUO: {
        platform: 'PINDUODUO',
        status: 'ok',
        rawCount: 8,
        retryCount: 1,
      },
    });

    const lines = formatByPlatformSummary(totals);
    assert.equal(lines.length, 4);
    assert.match(lines[2], /^TAOBAO \| 2 \| 0 \| 0 \| 55 \| 0 \| -$/);
    assert.match(lines[3], /^PINDUODUO \| 1 \| 1 \| 0 \| 8 \| 3 \| RATE_LIMIT\(1:/);
    assert.equal(lines[3].includes('LEAKED_SECRET'), false);
    assert.equal(lines[3].includes('ABC123'), false);
    assert.equal(
      sanitizeCliError('https://gw-api.pinduoduo.com/api/router?client_id=foo&sign=bar'),
      'https://gw-api.pinduoduo.com/api/router?[REDACTED]',
    );
  });

  it('passes limitByPlatform, applies effectiveDelay, and prints byPlatform summary in runDiscover', async () => {
    const logs = [];
    const sleeps = [];
    const requestCalls = [];

    const options = parseArgs([
      '--limit',
      '30',
      '--pdd-limit',
      '10',
      '--delay',
      '500',
      '--pdd-delay',
      '1500',
    ]);

    const result = await runDiscover(options, {
      adminToken: 'tok',
      fetchAllProducts: async () => [
        { id: 'p-1', name: 'RG 自由高达' },
        { id: 'p-2', name: 'MG 强袭自由' },
      ],
      discoverKeyword: async (_apiUrl, _token, keyword, limit, apply, reqOptions) => {
        requestCalls.push({ keyword, limit, apply, reqOptions });
        if (keyword === 'RG 自由高达') {
          return {
            totalInput: 30,
            matched: [makeMatchedEntry('p-1', 'TAOBAO:1')],
            persistedCount: 0,
            coversUpdated: 0,
            byPlatform: {
              TAOBAO: { platform: 'TAOBAO', status: 'ok', rawCount: 30, retryCount: 0 },
              PINDUODUO: {
                platform: 'PINDUODUO',
                status: 'error',
                rawCount: 0,
                retryCount: 2,
                errorCode: 'RATE_LIMIT',
                errorMessage: '[70031/] 调用频率超限',
              },
            },
          };
        }
        return {
          totalInput: 40,
          matched: [makeMatchedEntry('p-2', 'TAOBAO:2')],
          persistedCount: 0,
          coversUpdated: 0,
          byPlatform: {
            TAOBAO: { platform: 'TAOBAO', status: 'ok', rawCount: 30, retryCount: 0 },
            PINDUODUO: { platform: 'PINDUODUO', status: 'ok', rawCount: 10, retryCount: 1 },
          },
        };
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      log: (line) => logs.push(line),
      warn: () => {},
      error: () => {},
    });

    assert.deepEqual(sleeps, [1500]);
    assert.deepEqual(requestCalls[0].reqOptions, { limitByPlatform: { PINDUODUO: 10 } });
    assert.equal(result.totals.byPlatform.TAOBAO.succeeded, 2);
    assert.equal(result.totals.byPlatform.PINDUODUO.failed, 1);
    assert.equal(result.totals.byPlatform.PINDUODUO.totalRetries, 3);
    assert.ok(logs.some((line) => line.includes('TAOBAO=30(ok), PDD=0(err:RATE_LIMIT,r=2)')));
    assert.ok(logs.some((line) => line.includes('[db:discover] 平台汇总 (byPlatform):')));
    assert.ok(
      logs.some((line) => line.startsWith('PINDUODUO | 1 | 1 | 0 | 10 | 3 | RATE_LIMIT(1:')),
    );
  });

  it('surfaces PDD DUO_ID_RESTRICTED error and subsequent CIRCUIT_OPEN_DUO_LIMIT skips cleanly in row and summary output', () => {
    const inlineSkipped = formatPlatformStatusInline({
      TAOBAO: {
        platform: 'TAOBAO',
        status: 'skipped',
        rawCount: 0,
        retryCount: 0,
        errorCode: 'LIMIT_ZERO',
      },
      PINDUODUO: {
        platform: 'PINDUODUO',
        status: 'skipped',
        rawCount: 0,
        retryCount: 0,
        errorCode: 'CIRCUIT_OPEN_DUO_LIMIT',
      },
    });
    assert.equal(inlineSkipped, 'TAOBAO=0(skip:LIMIT_ZERO), PDD=0(skip:CIRCUIT_OPEN_DUO_LIMIT)');

    const totals = {};
    accumulateByPlatform(totals, {
      PINDUODUO: {
        platform: 'PINDUODUO',
        status: 'error',
        rawCount: 0,
        retryCount: 0,
        errorCode: 'DUO_ID_RESTRICTED',
        errorMessage: '[50001/40009] 当前duoId因大量调取商品接口但出单较少被限制使用',
      },
    });
    accumulateByPlatform(totals, {
      PINDUODUO: {
        platform: 'PINDUODUO',
        status: 'skipped',
        rawCount: 0,
        retryCount: 0,
        errorCode: 'CIRCUIT_OPEN_DUO_LIMIT',
      },
    });
    accumulateByPlatform(totals, {
      PINDUODUO: {
        platform: 'PINDUODUO',
        status: 'skipped',
        rawCount: 0,
        retryCount: 0,
        errorCode: 'CIRCUIT_OPEN_DUO_LIMIT',
      },
    });

    const lines = formatByPlatformSummary(totals);
    assert.equal(lines.length, 3);
    assert.match(
      lines[2],
      /^PINDUODUO \| 0 \| 1 \| 2 \| 0 \| 0 \| DUO_ID_RESTRICTED\(1: \[50001\/40009\].*\), skip:CIRCUIT_OPEN_DUO_LIMIT\(2\)$/,
    );
  });
});

describe('discover-catalog canary and batching CLI filters', () => {
  it('parses and validates --max-skus, --sku-limit, --offset, --only-empty, --series, and --delay-ms', () => {
    const parsed = parseArgs([
      '--max-skus',
      '20',
      '--offset',
      '5',
      '--only-empty',
      '--series',
      'MGSD, PG, MR魂',
      '--delay-ms',
      '1500',
    ]);
    assert.equal(parsed.maxSkus, 20);
    assert.equal(parsed.offset, 5);
    assert.equal(parsed.onlyEmpty, true);
    assert.deepEqual(parsed.series, ['MGSD', 'PG', 'MR魂']);
    assert.equal(parsed.delay, 1500);
    assert.equal(parsed.delayExplicit, true);

    const parsedEquals = parseArgs([
      '--sku-limit=12',
      '--offset=0',
      '--series=MB,METAL BUILD',
      '--delay-ms=800',
      '--pdd-delay=2000',
    ]);
    assert.equal(parsedEquals.maxSkus, 12);
    assert.equal(parsedEquals.offset, 0);
    assert.deepEqual(parsedEquals.series, ['MB', 'METAL BUILD']);
    assert.equal(parsedEquals.delay, 800);
    assert.equal(parsedEquals.delayExplicit, true);

    // --delay-ms 保留 --pdd-delay 优先级规则
    const effWithPdd = resolveEffectivePlatformConfig(parsedEquals);
    assert.equal(effWithPdd.effectiveDelay, 2000);

    const effNoPdd = resolveEffectivePlatformConfig(
      parseArgs(['--delay-ms', '600', '--pdd-limit', '0', '--pdd-delay', '2500']),
    );
    assert.equal(effNoPdd.effectiveDelay, 600);

    // 帮助文档包含全部新增参数
    assert.match(DISCOVER_HELP_TEXT, /--max-skus/);
    assert.match(DISCOVER_HELP_TEXT, /--sku-limit/);
    assert.match(DISCOVER_HELP_TEXT, /--offset/);
    assert.match(DISCOVER_HELP_TEXT, /--only-empty/);
    assert.match(DISCOVER_HELP_TEXT, /--series/);
    assert.match(DISCOVER_HELP_TEXT, /--delay-ms/);

    // 边界与非法值校验
    assert.throws(() => parseArgs(['--max-skus', '0']), /--max-skus/);
    assert.throws(() => parseArgs(['--max-skus', '2001']), /--max-skus/);
    assert.throws(() => parseArgs(['--sku-limit', 'abc']), /--sku-limit/);
    assert.throws(() => parseArgs(['--offset', '-1']), /--offset/);
    assert.throws(() => parseArgs(['--offset', '100001']), /--offset/);
    assert.throws(() => parseArgs(['--delay-ms', '-1']), /--delay-ms/);
    assert.throws(() => parseArgs(['--delay-ms', '60001']), /--delay-ms/);
    assert.throws(() => parseArgs(['--series']), /--series/);
    assert.throws(() => parseArgs(['--series', ' , , ']), /--series/);
  });

  it('filters by --only-empty and --series (case-insensitive + aliases) and applies --offset / --max-skus', () => {
    const products = [
      {
        id: 'p-mgsd-1',
        name: 'MGSD 自由高达',
        series: 'MGSD',
        category: 'GUNDAM',
        offerCount: 0,
        lowestCnyPriceCents: null,
      },
      {
        id: 'p-mgsd-2',
        name: 'MGSD 巴巴托斯',
        series: 'MGSD',
        category: 'GUNDAM',
        offerCount: 3,
        lowestCnyPriceCents: 24500,
      },
      {
        id: 'p-pg-1',
        name: 'PG UNLEASHED 1/60 RX-78-2 元祖高达',
        series: 'PG',
        category: 'GUNDAM',
        listingCount: 0,
      },
      {
        id: 'p-pg-2',
        name: 'PG 1/60 独角兽高达',
        series: 'PG',
        category: 'GUNDAM',
        lowestPrice: null,
      },
      {
        id: 'p-mr-1',
        name: 'METAL ROBOT魂 强袭自由高达二式',
        series: 'METAL ROBOT魂',
        category: 'GUNDAM',
        offerCount: 0,
        lowestCnyPriceCents: null,
      },
      {
        id: 'p-mb-1',
        name: 'METAL BUILD 异端高达红色机改',
        series: 'METAL BUILD',
        category: 'GUNDAM',
        offerCount: 0,
        lowestCnyPriceCents: null,
      },
      {
        id: 'p-rg-1',
        name: 'RG 1/144 ν高达',
        series: 'RG',
        category: 'GUNDAM',
        offerCount: 0,
        lowestCnyPriceCents: null,
      },
    ];

    assert.equal(isEmptyOfferProduct(products[0]), true);
    assert.equal(isEmptyOfferProduct(products[1]), false);
    assert.equal(isEmptyOfferProduct(products[2]), true);
    assert.equal(isEmptyOfferProduct(products[3]), true);

    assert.equal(matchesSeriesFilter(products[4], ['mr魂']), true);
    assert.equal(matchesSeriesFilter(products[5], ['mb']), true);
    assert.equal(matchesSeriesFilter(products[0], ['mgsd', 'pg']), true);
    assert.equal(matchesSeriesFilter(products[6], ['mgsd', 'pg']), false);

    // 组合过滤 + 偏移 + 截断：--only-empty --series MGSD,PG --offset 1 --max-skus 1
    const selection = selectCatalogTargets(products, {
      onlyEmpty: true,
      series: ['mgsd', 'PG'],
      offset: 1,
      maxSkus: 1,
    });
    assert.equal(selection.totalFetched, 7);
    assert.equal(selection.matchedProducts, 3);
    assert.equal(selection.totalTargets, 3);
    assert.equal(selection.targets.length, 1);
    assert.equal(selection.targets[0].targetProductId, 'p-pg-1');
  });

  it('prints execution filter summary and processes only sliced targets in runDiscover', async () => {
    const logs = [];
    const calledKeywords = [];

    const options = parseArgs([
      '--only-empty',
      '--series',
      'MGSD,PG',
      '--offset',
      '1',
      '--max-skus',
      '1',
      '--delay-ms',
      '0',
      '--pdd-limit',
      '0',
    ]);

    const result = await runDiscover(options, {
      adminToken: 'tok',
      fetchAllProducts: async () => [
        { id: 'p-1', name: 'MGSD 自由高达', series: 'MGSD', category: 'GUNDAM', offerCount: 0 },
        { id: 'p-2', name: 'MGSD 巴巴托斯', series: 'MGSD', category: 'GUNDAM', offerCount: 2 },
        { id: 'p-3', name: 'PG 独角兽高达', series: 'PG', category: 'GUNDAM', offerCount: 0 },
        { id: 'p-4', name: 'PG 强袭自由', series: 'PG', category: 'GUNDAM', offerCount: 0 },
      ],
      discoverKeyword: async (_apiUrl, _token, keyword) => {
        calledKeywords.push(keyword);
        return {
          totalInput: 5,
          matched: [makeMatchedEntry('p-3', 'TAOBAO:1')],
          persistedCount: 0,
          coversUpdated: 0,
        };
      },
      log: (line) => logs.push(line),
      warn: () => {},
      error: () => {},
    });

    assert.deepEqual(calledKeywords, ['PG 独角兽高达']);
    assert.equal(result.targets.length, 1);
    assert.equal(result.totals.targets, 1);
    assert.ok(
      logs.some((line) =>
        line.includes(
          '[db:discover] 目标筛选: fetched=4 matched=3 targets=3 selected=1 onlyEmpty=true series=MGSD,PG offset=1 maxSkus=1',
        ),
      ),
    );
  });
});

describe('discover-catalog --verbose / -v option and detail formatting', () => {
  it('parses --verbose and -v flags and documents them in help text', () => {
    assert.equal(parseArgs([]).verbose, false);
    assert.equal(parseArgs(['--verbose']).verbose, true);
    assert.equal(parseArgs(['-v']).verbose, true);
    assert.equal(parseArgs(['--keyword=RG自由高达', '--limit', '10', '--verbose']).verbose, true);
    assert.match(DISCOVER_HELP_TEXT, /-v, --verbose/);
  });

  it('formats matched, ambiguous, unmatched, and filtered offers cleanly', () => {
    const productNameById = new Map([
      ['prod-rg-freedom', 'RG 1/144 自由高达'],
      ['prod-mg-freedom', 'MG 1/100 自由高达 2.0'],
    ]);

    const report = {
      totalInput: 4,
      matched: [
        {
          offer: {
            platform: 'TAOBAO',
            title: '万代 RG 1/144 自由高达 现货',
            originalPriceAmount: 13800,
            currency: 'CNY',
          },
          cnyPriceCents: 13800,
          classification: {
            confidence: 'MATCHED',
            productId: 'prod-rg-freedom',
            score: 0.94,
            reason: 'ok',
            candidates: [{ productId: 'prod-rg-freedom', score: 0.94 }],
          },
        },
      ],
      ambiguous: [
        {
          offer: {
            platform: 'PINDUODUO',
            title: '万代 自由高达 拼装模型',
            originalPriceAmount: 19900,
            currency: 'CNY',
          },
          cnyPriceCents: 19900,
          classification: {
            confidence: 'AMBIGUOUS',
            productId: null,
            score: 0.72,
            reason: 'ambiguous_margin',
            candidates: [{ productId: 'prod-mg-freedom', score: 0.72 }],
          },
        },
      ],
      unmatched: [
        {
          offer: {
            platform: 'TAOBAO',
            title: '国产 自由高达 金属骨架配件',
            originalPriceAmount: 6500,
            currency: 'CNY',
          },
          cnyPriceCents: 6500,
          classification: {
            confidence: 'UNMATCHED',
            productId: null,
            score: 0.31,
            reason: 'low_score',
            candidates: [{ productId: 'prod-rg-freedom', score: 0.31 }],
          },
        },
      ],
      rejected: [
        {
          offer: {
            platform: 'PINDUODUO',
            title: '万代 RG 自由高达 定金 预售',
            originalPriceAmount: 2000,
            currency: 'CNY',
          },
          reason: 'non_full_payment:deposit',
        },
      ],
    };

    const lines = formatVerboseDetails(report, productNameById);
    assert.equal(lines.length, 4);
    assert.equal(
      lines[0],
      '  [TAOBAO] 万代 RG 1/144 自由高达 现货 | price=138.00 | status=MATCHED -> RG 1/144 自由高达 (0.94)',
    );
    assert.equal(
      lines[1],
      '  [PDD] 万代 自由高达 拼装模型 | price=199.00 | status=AMBIGUOUS | reason=ambiguous_margin | top=MG 1/100 自由高达 2.0 (0.72)',
    );
    assert.equal(
      lines[2],
      '  [TAOBAO] 国产 自由高达 金属骨架配件 | price=65.00 | status=UNMATCHED | reason=low_score | top=RG 1/144 自由高达 (0.31)',
    );
    assert.equal(
      lines[3],
      '  [PDD] 万代 RG 自由高达 定金 预售 | price=20.00 | status=FILTERED | reason=non_full_payment:deposit',
    );

    assert.deepEqual(formatVerboseDetails({}), ['  (无报价明细)']);
  });

  it('prints verbose details in runDiscover only when --verbose is enabled', async () => {
    const mockReport = {
      totalInput: 2,
      matched: [
        {
          offer: {
            platform: 'TAOBAO',
            title: '万代 RG 自由高达 正版',
            originalPriceAmount: 14500,
            currency: 'CNY',
          },
          cnyPriceCents: 14500,
          classification: {
            confidence: 'MATCHED',
            productId: 'p-rg-freedom',
            score: 0.91,
            reason: 'ok',
            candidates: [],
          },
        },
      ],
      ambiguous: [],
      unmatched: [],
      rejected: [
        {
          offer: {
            platform: 'PINDUODUO',
            title: 'RG 自由高达 补款链接',
            originalPriceAmount: 1000,
            currency: 'CNY',
          },
          reason: 'non_full_payment:balance',
        },
      ],
      persistedCount: 0,
      coversUpdated: 0,
    };

    const verboseLogs = [];
    await runDiscover(parseArgs(['--keyword=RG自由高达', '--delay=0', '--verbose']), {
      adminToken: 'tok',
      fetchAllProducts: async () => [{ id: 'p-rg-freedom', name: 'RG 1/144 自由高达' }],
      discoverKeyword: async () => mockReport,
      log: (line) => verboseLogs.push(line),
      warn: () => {},
      error: () => {},
    });

    assert.ok(
      verboseLogs.some((line) =>
        line.includes(
          '  [TAOBAO] 万代 RG 自由高达 正版 | price=145.00 | status=MATCHED -> RG 1/144 自由高达 (0.91)',
        ),
      ),
    );
    assert.ok(
      verboseLogs.some((line) =>
        line.includes(
          '  [PDD] RG 自由高达 补款链接 | price=10.00 | status=FILTERED | reason=non_full_payment:balance',
        ),
      ),
    );

    const quietLogs = [];
    await runDiscover(parseArgs(['--keyword=RG自由高达', '--delay=0']), {
      adminToken: 'tok',
      fetchAllProducts: async () => [{ id: 'p-rg-freedom', name: 'RG 1/144 自由高达' }],
      discoverKeyword: async () => mockReport,
      log: (line) => quietLogs.push(line),
      warn: () => {},
      error: () => {},
    });

    assert.equal(
      quietLogs.some((line) => line.includes('status=FILTERED') || line.includes('status=MATCHED')),
      false,
    );
  });
});

describe('discover-catalog dynamic pagination flags, overrides, payload forwarding, and formatting', () => {
  it('parses all dynamic pagination CLI flags and documents them in DISCOVER_HELP_TEXT', () => {
    const defaults = parseArgs([]);
    assert.equal(defaults.targetValidPerPlatform, undefined);
    assert.equal(defaults.maxPages, DEFAULT_MAX_PAGES);
    assert.equal(defaults.maxPagesExplicit, false);
    assert.equal(defaults.emptyPageStop, DEFAULT_EMPTY_PAGE_STOP);
    assert.equal(defaults.emptyPageStopExplicit, false);
    assert.equal(defaults.maxRawPerPlatform, undefined);
    assert.equal(defaults.pageDelayMs, DEFAULT_PAGE_DELAY_MS);
    assert.equal(defaults.pageDelayMsExplicit, false);
    assert.equal(defaults.topUpExisting, false);
    assert.equal(defaults.topUpExistingExplicit, false);
    assert.equal(defaults.targetOverrides, undefined);

    const parsed = parseArgs([
      '--series',
      'MGSD',
      '--target-valid-per-platform',
      '5',
      '--max-pages=4',
      '--empty-page-stop',
      '2',
      '--max-raw-per-platform=60',
      '--page-delay-ms',
      '1200',
      '--top-up-existing',
      '--target-overrides=config/overrides.json',
    ]);
    assert.equal(parsed.targetValidPerPlatform, 5);
    assert.equal(parsed.maxPages, 4);
    assert.equal(parsed.maxPagesExplicit, true);
    assert.equal(parsed.emptyPageStop, 2);
    assert.equal(parsed.emptyPageStopExplicit, true);
    assert.equal(parsed.maxRawPerPlatform, 60);
    assert.equal(parsed.pageDelayMs, 1200);
    assert.equal(parsed.pageDelayMsExplicit, true);
    assert.equal(parsed.topUpExisting, true);
    assert.equal(parsed.topUpExistingExplicit, true);
    assert.equal(parsed.targetOverrides, 'config/overrides.json');

    assert.throws(() => parseArgs(['--target-valid-per-platform', '0']));
    assert.throws(() => parseArgs(['--max-pages', '6']));
    assert.throws(() => parseArgs(['--empty-page-stop', '4']));
    assert.throws(() => parseArgs(['--max-raw-per-platform', '201']));
    assert.throws(() => parseArgs(['--page-delay-ms', '10001']));
    assert.throws(() => parseArgs(['--target-overrides=']));

    assert.match(DISCOVER_HELP_TEXT, /--target-valid-per-platform/);
    assert.match(DISCOVER_HELP_TEXT, /--max-pages/);
    assert.match(DISCOVER_HELP_TEXT, /--empty-page-stop/);
    assert.match(DISCOVER_HELP_TEXT, /--max-raw-per-platform/);
    assert.match(DISCOVER_HELP_TEXT, /--page-delay-ms/);
    assert.match(DISCOVER_HELP_TEXT, /--top-up-existing/);
    assert.match(DISCOVER_HELP_TEXT, /--target-overrides/);
    assert.match(DISCOVER_HELP_TEXT, /byProductId > byKeyword > bySeries > default > CLI/);
  });

  it('enforces --target-overrides priority order: byProductId > byKeyword > bySeries > default > CLI', () => {
    const cli = parseArgs([
      '--target-valid-per-platform',
      '2',
      '--max-pages',
      '2',
      '--empty-page-stop',
      '1',
      '--page-delay-ms',
      '800',
    ]);
    const overrides = normalizeTargetOverridesConfig({
      default: { targetValidPerPlatform: 3, maxPages: 3 },
      bySeries: {
        MGSD: { targetValidPerPlatform: 4, emptyPageStop: 2 },
      },
      byKeyword: {
        'MGSD 00 raiser': { targetValidPerPlatform: 6, maxRawPerPlatform: 40 },
      },
      byProductId: {
        'prod-mgsd-00r': { targetValidPerPlatform: 8, topUpExisting: true },
      },
    });

    // 1. CLI only (no overrides)
    const cliOnly = resolveTargetPaginationConfig(
      { name: 'RG 自由高达', keyword: 'RG 自由高达', targetProductId: 'prod-rg' },
      cli,
      null,
      { id: 'prod-rg', series: 'RG' },
    );
    assert.deepEqual(cliOnly, {
      targetValidPerPlatform: 2,
      maxPages: 2,
      emptyPageStop: 1,
      pageDelayMs: 800,
      topUpExisting: false,
    });

    // 2. default beats CLI
    const withDefault = resolveTargetPaginationConfig(
      { name: 'RG 自由高达', keyword: 'RG 自由高达', targetProductId: 'prod-rg' },
      cli,
      overrides,
      { id: 'prod-rg', series: 'RG' },
    );
    assert.equal(withDefault.targetValidPerPlatform, 3);
    assert.equal(withDefault.maxPages, 3);
    assert.equal(withDefault.pageDelayMs, 800);

    // 3. bySeries beats default
    const withSeries = resolveTargetPaginationConfig(
      { name: 'MGSD 自由高达', keyword: 'MGSD 自由高达', targetProductId: 'prod-mgsd-freedom' },
      cli,
      overrides,
      { id: 'prod-mgsd-freedom', series: 'MGSD' },
    );
    assert.equal(withSeries.targetValidPerPlatform, 4);
    assert.equal(withSeries.emptyPageStop, 2);
    assert.equal(withSeries.maxPages, 3);

    // 4. byKeyword beats bySeries
    const withKeyword = resolveTargetPaginationConfig(
      { name: 'MGSD 00 raiser', keyword: 'MGSD 00 raiser', targetProductId: 'prod-other' },
      cli,
      overrides,
      { id: 'prod-other', series: 'MGSD' },
    );
    assert.equal(withKeyword.targetValidPerPlatform, 6);
    assert.equal(withKeyword.maxRawPerPlatform, 40);
    assert.equal(withKeyword.emptyPageStop, 2);

    // 5. byProductId beats byKeyword
    const withProductId = resolveTargetPaginationConfig(
      { name: 'MGSD 00 raiser', keyword: 'MGSD 00 raiser', targetProductId: 'prod-mgsd-00r' },
      cli,
      overrides,
      { id: 'prod-mgsd-00r', series: 'MGSD' },
    );
    assert.equal(withProductId.targetValidPerPlatform, 8);
    assert.equal(withProductId.topUpExisting, true);
    assert.equal(withProductId.maxRawPerPlatform, 40);

    // 6. Loading JSON file from disk via loadTargetOverrides
    const dir = mkdtempSync(join(tmpdir(), 'discover-overrides-'));
    try {
      const filePath = join(dir, 'overrides.json');
      writeFileSync(
        filePath,
        JSON.stringify({ default: { targetValidPerPlatform: 5, topUpExisting: true } }),
        'utf8',
      );
      const loaded = loadTargetOverrides(filePath);
      assert.equal(loaded.default.targetValidPerPlatform, 5);
      assert.equal(loaded.default.topUpExisting, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('forwards targetProductId and pagination params in request payload and formats pagination inline summary without altering quiet default stdout', async () => {
    const bodyNoPagination = buildDiscoverRequestBody('MG 自由高达', 10, false, {});
    assert.deepEqual(bodyNoPagination, {
      keyword: 'MG 自由高达',
      limitPerPlatform: 10,
      dryRun: true,
    });

    const bodyWithPagination = buildDiscoverRequestBody('MGSD 00 raiser', 10, true, {
      targetProductId: 'prod-mgsd-00r',
      targetValidPerPlatform: 5,
      maxPages: 3,
      emptyPageStop: 1,
      pageDelayMs: 1200,
      topUpExisting: true,
    });
    assert.deepEqual(bodyWithPagination, {
      keyword: 'MGSD 00 raiser',
      limitPerPlatform: 10,
      dryRun: false,
      targetProductId: 'prod-mgsd-00r',
      targetValidPerPlatform: 5,
      maxPages: 3,
      emptyPageStop: 1,
      pageDelayMs: 1200,
      topUpExisting: true,
    });

    const inlineSummary = formatPaginationStatusInline({
      TAOBAO: {
        platform: 'TAOBAO',
        pagesFetched: 2,
        upstreamRawTotal: 20,
        dedupedUniqueTotal: 18,
        existingTargetCount: 0,
        newValidTargetCount: 5,
        stopReason: 'target_reached',
      },
      PINDUODUO: {
        platform: 'PINDUODUO',
        pagesFetched: 3,
        upstreamRawTotal: 30,
        dedupedUniqueTotal: 25,
        existingTargetCount: 0,
        newValidTargetCount: 3,
        stopReason: 'max_pages_reached',
      },
    });
    assert.equal(
      inlineSummary,
      'TAOBAO=2p/20raw/5valid(target_reached), PDD=3p/30raw/3valid(max_pages_reached)',
    );

    const discoverCalls = [];
    const logs = [];
    await runDiscover(
      parseArgs([
        '--series',
        'MGSD',
        '--target-valid-per-platform',
        '5',
        '--max-pages',
        '3',
        '--empty-page-stop',
        '1',
        '--page-delay-ms',
        '1200',
        '--delay',
        '0',
      ]),
      {
        adminToken: 'tok',
        fetchAllProducts: async () => [
          { id: 'prod-mgsd-00r', name: 'MGSD 00 raiser', series: 'MGSD' },
        ],
        discoverKeyword: async (_apiUrl, _token, keyword, limit, apply, requestOptions) => {
          discoverCalls.push({ keyword, limit, apply, requestOptions });
          return {
            totalInput: 43,
            matched: [makeMatchedEntry('prod-mgsd-00r', 'TAOBAO:1')],
            persistedCount: 0,
            coversUpdated: 0,
            byPlatform: {
              TAOBAO: {
                platform: 'TAOBAO',
                status: 'ok',
                rawCount: 18,
                durationMs: 100,
                retryCount: 0,
              },
              PINDUODUO: {
                platform: 'PINDUODUO',
                status: 'ok',
                rawCount: 25,
                durationMs: 200,
                retryCount: 0,
              },
            },
            paginationByPlatform: {
              TAOBAO: {
                platform: 'TAOBAO',
                pagesFetched: 2,
                upstreamRawTotal: 20,
                dedupedUniqueTotal: 18,
                existingTargetCount: 0,
                newValidTargetCount: 5,
                stopReason: 'target_reached',
              },
              PINDUODUO: {
                platform: 'PINDUODUO',
                pagesFetched: 3,
                upstreamRawTotal: 30,
                dedupedUniqueTotal: 25,
                existingTargetCount: 0,
                newValidTargetCount: 3,
                stopReason: 'max_pages_reached',
              },
            },
          };
        },
        log: (line) => logs.push(line),
        warn: () => {},
        error: () => {},
      },
    );

    assert.equal(discoverCalls.length, 1);
    assert.deepEqual(discoverCalls[0].requestOptions, {
      targetProductId: 'prod-mgsd-00r',
      targetValidPerPlatform: 5,
      maxPages: 3,
      emptyPageStop: 1,
      pageDelayMs: 1200,
      topUpExisting: false,
    });
    assert.ok(
      logs.some((line) =>
        line.includes(
          'TAOBAO=2p/20raw/5valid(target_reached), PDD=3p/30raw/3valid(max_pages_reached)',
        ),
      ),
    );
  });

  it('fails loudly before calling /discover when --target-valid-per-platform is combined with unresolvable --keyword', async () => {
    let discoverCalled = false;

    await assert.rejects(
      () =>
        runDiscover(
          parseArgs([
            '--keyword=不存在的自由文本关键词',
            '--target-valid-per-platform=5',
            '--delay=0',
          ]),
          {
            adminToken: 'tok',
            fetchAllProducts: async () => [
              { id: 'prod-mgsd-00r', name: 'MGSD 00 raiser', series: 'MGSD' },
            ],
            discoverKeyword: async () => {
              discoverCalled = true;
              return {};
            },
            log: () => {},
            warn: () => {},
            error: () => {},
          },
        ),
      /target-valid-per-platform|唯一解析目标商品 ID/,
    );

    assert.equal(discoverCalled, false);
  });

  it('normalizes special chars, preserves core parentheticals, simplifies combo keywords, and forwards direct targetProductId under pagination (146 #6/#7/#9)', async () => {
    // Item 6: 特殊字符规范化与核心括号区分词保留（155 同步剥离常规纯底盘编号）
    assert.equal(
      buildSearchKeyword({ name: 'PG UNLEASHED 1/60 RX-93 ν高达' }),
      'PG UNLEASHED 牛高达',
    );
    assert.equal(
      buildSearchKeyword({ name: 'PG 1/60 RX-178 高达MK-Ⅱ（泰坦斯）' }),
      'PG 高达MK-II 泰坦斯',
    );
    assert.equal(
      buildSearchKeyword({ name: 'PG 1/60 能天使高达 豪华版（GEP）' }),
      'PG 能天使高达 豪华版 GEP',
    );
    assert.equal(
      buildSearchKeyword({ name: 'PG UNLEASHED 1/60 RX-78-2 高达(星夜涂装版)' }),
      'PG UNLEASHED RX-78-2 高达 星夜涂装版',
    );
    assert.equal(
      buildSearchKeyword({ name: 'PG UNLEASHED 1/60 RX-78-2高达(偏光涂层版)' }),
      'PG UNLEASHED RX-78-2高达 偏光涂层版',
    );
    assert.equal(
      buildSearchKeyword({ name: 'RG EVA 初号机 (新·福音战士剧场版)' }),
      'RG EVA 初号机 新·福音战士剧场版',
    );

    // Item 7: 超长双型号 + 组合词精简
    assert.equal(
      buildSearchKeyword({
        name: 'PG 1/60 MBF-02+AQM/E-X01 空装强袭嫣红 + FX-550 空中霸王',
      }),
      'PG 空装强袭嫣红 空中霸王',
    );
    assert.equal(
      buildSearchKeyword({
        name: 'PG 1/60 FX-550 空中霸王 + AQM/E-X01 强袭空装',
      }),
      'PG 空中霸王 强袭空装',
    );

    // Item 9: 即使两个 SKU 派生出相同关键词，目录遍历动态分页仍直接透传各自唯一 product.id，不再报 ambiguous_keyword 跳过
    const calls = [];
    const errors = [];
    await runDiscover(
      parseArgs(['--series', 'RG', '--target-valid-per-platform', '3', '--delay', '0']),
      {
        adminToken: 'tok',
        fetchAllProducts: async () => [
          {
            id: 'prod-eva01-regular',
            name: 'RG EVA 初号机（初版）',
            series: 'RG EVANGELION',
          },
          {
            id: 'prod-eva01-reissue',
            name: 'RG EVA 初号机（再版）',
            series: 'RG EVANGELION',
          },
          {
            id: 'prod-eva01-movie',
            name: 'RG EVA 初号机 (新·福音战士剧场版)',
            series: 'RG EVANGELION',
          },
        ],
        discoverKeyword: async (_apiUrl, _token, keyword, _limit, _apply, requestOptions) => {
          calls.push({ keyword, targetProductId: requestOptions?.targetProductId });
          return {
            totalInput: 5,
            matched: [makeMatchedEntry(requestOptions.targetProductId, 'TAOBAO:1')],
            persistedCount: 0,
            coversUpdated: 0,
          };
        },
        log: () => {},
        warn: () => {},
        error: (line) => errors.push(line),
      },
    );

    assert.equal(errors.length, 0);
    assert.deepEqual(calls, [
      { keyword: 'RG EVA 初号机', targetProductId: 'prod-eva01-regular' },
      { keyword: 'RG EVA 初号机', targetProductId: 'prod-eva01-reissue' },
      { keyword: 'RG EVA 初号机 新·福音战士剧场版', targetProductId: 'prod-eva01-movie' },
    ]);
  });

  it('strips [...], <...>, and & symbols into single spaces while keeping core qualifiers (148 #3)', () => {
    assert.equal(
      buildSearchKeyword({ name: 'RG 1/144 艾比安高达 [特别涂层版]' }),
      'RG 艾比安高达 特别涂层版',
    );
    assert.equal(
      buildSearchKeyword({ name: 'RG 1/144 RX-93 ν高达[彩色透明版]' }),
      'RG 牛高达 彩透',
    );
    assert.equal(
      buildSearchKeyword({ name: 'RG 1/144 <机动战士高达SEED> 20周年纪念MS套装[金属色]' }),
      'RG 机动战士高达SEED 20周年纪念MS套装 金属色',
    );
    assert.equal(
      buildSearchKeyword({ name: 'RG 1/144 拂晓高达用不知火背包＆HG宙斯魅影用连接件' }),
      'RG 拂晓高达用不知火背包 HG宙斯魅影用连接件',
    );
    assert.equal(
      buildSearchKeyword({ name: 'RG 1/144 XXXG-00W0 飞翼高达零式EW&矮星炮 [钛电镀]' }),
      'RG 飞翼高达零式EW 矮星炮 钛电镀',
    );
  });

  it('cleans full-width quotes/brackets, collab hyphens, English edition terms, and overlong prefixes consistently across all 3 builders (151 #17, #20-22 & 155)', () => {
    const expectedCases = [
      ['RG 1/144 XM-X1 海盗高达X1 [Titanium Finish]', 'RG 海盗高达X1 钛电镀'],
      ['RG 1/144 RX-93 ν高达 [Titanium Finish]', 'RG 牛高达 钛电镀'],
      ['RG 1/144 MSN-06S 新安洲 METALLIC GLOSS INJECTION', 'RG 新安洲 机械光泽注塑'],
      ['RG 1/144 RX-0 独角兽高达 BANDE DESSINEE Ver.', 'RG 独角兽高达 BD'],
      ['RG 1/144 GN-001 能天使高达 Trans-AM Mode', 'RG 能天使高达 三红'],
      ['RG 1/144 ZGMF-X10A 自由高达 EXTRA FINISH Ver.', 'RG 自由高达 电镀'],
      ['RG 1/144 ZGMF-X20A 强袭自由高达 Clear Ver.', 'RG 强袭自由高达 彩透'],
      ['RG 1/144 自由高达 -APEX LEGENDS(TM) 暗码士 Ver.-', 'RG 自由高达 APEX LEGENDS 暗码士 Ver.'],
      ['RG 1/144 独角兽高达【豪华“独角兽模式”包装版】', 'RG 独角兽高达 豪华独角兽模式包装版'],
      ['RG 1/144 #41 拂晓高达(“大鹫”装备)', 'RG 拂晓高达 大鹫装备'],
      ['RG 1/144 ZGMF-X42S-REVOULTION 海涅专用命运高达 电镀Ver.', 'RG 海涅专用命运高达 电镀'],
      ['RG 1/144 GNT-0000/FS 量子型00全刃式 Trans-AM Mode 透明Ver.', 'RG 量子型00全刃式 三红 透明'],
      [
        'RG 1/144 RX-0[N] 独角兽高达2号机 报丧女妖·命运女神 ［毁灭模式］Ver.TWC 发光不可动版',
        'RG 独角兽高达2号机 报丧女妖 命运女神 Ver.TWC 发光不可动版',
      ],
      // 179 #35 取代旧断言：STORE LIMITED EDITION 长尾英文副标现统一剥离
      ['METAL BUILD EVA 初号机 -STORE LIMITED EDITION-', 'METAL BUILD EVA 初号机'],
    ];

    for (const [rawName, expected] of expectedCases) {
      assert.equal(buildSearchKeyword({ name: rawName }), expected, `CLI builder: ${rawName}`);
      assert.equal(buildDiscoverKeyword(rawName), expected, `SnapshotsService builder: ${rawName}`);
      assert.equal(
        deriveTaobaoBackfillKeyword({ name: rawName }),
        expected,
        `Backfill builder: ${rawName}`,
      );
    }
  });

  it('optimizes short chassis stripping with guardrails, Chinese edition oralization, version protection, and X-1 normalization across all 3 builders (155)', () => {
    const cases = [
      // 1. 常规短型号剥离（同时具备线别 + 可识别中文机体名，不再受长度 > 30 限制）
      ['RG 1/144 RX-0 完美独角兽高达', 'RG 完美独角兽高达'],
      ['RG 1/144 MBF-02 嫣红强袭高达 Grand Slam装备型', 'RG 嫣红强袭高达 Grand Slam装备型'],
      ['RG 1/144 MS-06F 扎古II 实战配色', 'RG 扎古II 实战配色'],
      ['RG 1/144 MSZ-006 Z高达 透明Ver', 'RG Z高达 透明'],
      ['RG 1/144 XXXG-00W0 零式飞翼高达 EW 珍珠色Ver.', 'RG 零式飞翼高达 EW 珍珠色'],
      ['RG 1/144 MBF-P02 异端高达红色机 珍珠电镀Ver.', 'RG 异端高达红色机 珍珠电镀'],
      ['RG 1/144 MBF-P03 异端高达蓝色机 珍珠电镀Ver.', 'RG 异端高达蓝色机 珍珠电镀'],

      // 2. 无可识别中文机体名 / 无线别 / 仅泛词「高达」时保留底盘编号（MB 专属英文机名见下方 166 用例）
      ['RG 1/144 RX-93 彩透', 'RG RX-93 彩透'],
      ['RG 1/144 RX-93 高达 钛电镀', 'RG RX-93 高达 钛电镀'],
      ['RX-93 牛高达 彩透', 'RX-93 牛高达 彩透'],
      ['PG 1/60 RX-78-3', 'PG RX-78-3'],
      ['RG 1/144 XM-X2 海盗高达', 'RG XM-X2 海盗高达'],

      // 3. 强区分型号与非高达依赖编号防误剥
      ['RG 1/144 RX-93ff ν高达', 'RG RX-93ff 牛高达'],
      ['RG 1/144 MSN-04FF 沙扎比', 'RG MSN-04FF 沙扎比'],
      [
        'RG 1/144 MSZ-006-3 Z高达3号机 初期检证型Ver.GFT',
        'RG MSZ-006-3 Z高达3号机 初期检证型Ver.GFT',
      ],
      ['RG 1/144 GN-001REII 能天使高达 R2', 'RG GN-001REII 能天使高达 R2'],
      ['RG 1/144 FA-93HWS ν高达HWS', 'RG FA-93HWS 牛高达HWS'],
      ['RG AV-98 英格拉姆', 'RG AV-98 英格拉姆'],
      ['RG 1/144 RX-78-2 高达 透明Ver.', 'RG RX-78-2 高达 透明'],
      ['PG 1/60 MS-06S 扎古II Mastermind Japan Ver.', 'PG MS-06S 扎古II Mastermind Japan Ver.'],

      // 4. 中文限定后缀口语化与真实版本/联名标识显式保护
      ['RG 1/144 RX-93 ν高达[彩色透明版]', 'RG 牛高达 彩透'],
      ['RG 1/144 MSN-06S 新安洲 彩色透明Ver.', 'RG 新安洲 彩透'],
      ['MGSD 自由高达 [彩色透明]', 'MGSD 自由高达 彩透'],
      ['RG 1/144 GN-0000+GNR-010 00 RAISER Trans-AM 透明Ver.', 'RG 00 RAISER 三红 透明'],
      ['MG 1/100 自由高达 Ver.2.0', 'MG 自由高达 Ver.2.0'],
      ['MG 1/100 自由高达 Ver.1.0', 'MG 自由高达 Ver.1.0'],
      ['MG 1/100 沙扎比 Ver.Ka（卡沙）', 'MG 沙扎比 Ver.Ka'],
      ['RG 1/144 RX-0 独角兽高达 Ver.TWC', 'RG 独角兽高达 Ver.TWC'],
      ['RG EVA 初号机 彩透联名版 bilibili Ver.', 'RG EVA 初号机 彩透联名版 bilibili Ver.'],
      [
        'RG 1/144 RX-0 独角兽高达 全装备 特别纪念联名版 bilibili Ver.',
        'RG 独角兽高达 全装备 特别纪念联名版 bilibili Ver.',
      ],
      ['RG 1/144 RX-78-2 高达 透明 Ver.2.0', 'RG RX-78-2 高达 透明 Ver.2.0'],
      ['MG 1/100 自由高达 彩色透明 Ver.2.0', 'MG 自由高达 彩透 Ver.2.0'],

      // 5. X-1 -> X1 归一化与跨线别样本（PG / MGSD / METAL BUILD / METAL ROBOT魂 / SHF / 超合金魂）
      ['RG 1/144 海盗高达 X-1 彩色透明版', 'RG 海盗高达 X1 彩透'],
      ['METAL BUILD 海盗高达X-0 全覆式', 'METAL BUILD 海盗高达X0 全覆式'],
      ['PG 1/60 PG15 RX-0 独角兽高达', 'PG 独角兽高达'],
      ['PG 1/60 RX-0 独角兽高达 BANDE DESSINEE Ver. [中国红Ver.]', 'PG 独角兽高达 BD 中国红'],
      ['MGSD ZGMF-X10A 自由高达', 'MGSD 自由高达'],
      ['METAL BUILD GAT-X105 翔翼型强袭高达', 'METAL BUILD 空装强袭高达'],
      ['METAL BUILD ARX-8 烈焰魔剑 Ver.IV', 'METAL BUILD ARX-8 烈焰魔剑 Ver.IV'],
      ['METAL ROBOT魂 ZGMF-X10A 自由高达', 'METAL ROBOT魂 自由高达'],
      ['METAL ROBOT魂 正义高达 真实配色ver.', 'METAL ROBOT魂 正义高达 真实配色'],
      ['SHF 迪迦奥特曼 空中型', 'SHF 迪迦奥特曼 空中型'],
      ['超合金魂 GX-111 大魔神（革进）', '超合金魂 GX-111 大魔神'],
    ];

    for (const [rawName, expected] of cases) {
      assert.equal(buildSearchKeyword({ name: rawName }), expected, `CLI builder: ${rawName}`);
      assert.equal(buildDiscoverKeyword(rawName), expected, `SnapshotsService builder: ${rawName}`);
      assert.equal(
        deriveTaobaoBackfillKeyword({ name: rawName }),
        expected,
        `Backfill builder: ${rawName}`,
      );
    }

    // AV-98Plus 含间隔号，三处均完整保留 AV-98Plus 编号
    assert.equal(
      buildSearchKeyword({ name: 'RG AV-98Plus(英格拉姆·Plus)' }),
      'RG AV-98Plus 英格拉姆·Plus',
    );
    assert.equal(buildDiscoverKeyword('RG AV-98Plus(英格拉姆·Plus)'), 'RG AV-98Plus 英格拉姆·Plus');
    assert.equal(
      deriveTaobaoBackfillKeyword({ name: 'RG AV-98Plus(英格拉姆·Plus)' }),
      'RG AV-98Plus 英格拉姆 Plus',
    );
  });

  it('optimizes METAL BUILD 0-raw Taobao keywords across all 3 builders without impacting RG/PG/MG (166 #20-#21)', () => {
    const mbKeywordCases = [
      // Item 20 (MB 163 0-raw)
      ['METAL BUILD 雪崩能天使高达（Avalanche）', 'METAL BUILD 雪崩能天使高达'],
      ['METAL BUILD 强袭自由高达 光翼套装', 'METAL BUILD 强袭自由高达 光翼'],
      ['METAL BUILD 异端高达金色机.天.蜜娜', 'METAL BUILD 金异端 天蜜娜'],
      ['METAL BUILD 异端高达红色机用飞行背包', 'METAL BUILD 红异端 飞行背包'],
      // Item 21 (MB 165 0-raw)
      ['METAL BUILD 异端高达蓝色机', 'METAL BUILD 蓝异端'],
      ['METAL BUILD 00高达七剑型G', 'METAL BUILD 00高达七剑G'],
      ['METAL BUILD GNT-0000 00 QAN[T]', 'METAL BUILD 量子型00'],
      ['METAL BUILD ARX-7 Arbalest Ver.IV', 'METAL BUILD ARX-7 强弩'],
      ['METAL BUILD 魔神Z INFINITY Ver.', 'METAL BUILD 魔神Z'],
      ['METAL BUILD 大魔神 INFINITY Ver.', 'METAL BUILD 大魔神'],
      ['METAL BUILD GAT-X105 翔翼型强袭高达', 'METAL BUILD 空装强袭高达'],
      ['METAL BUILD F91高达 Chronicle White Ver. + MSV 扩充武裝', 'METAL BUILD F91 白色编年史'],
      ['METAL BUILD 异端高达金色机天米娜 天空的皇女ver.', 'METAL BUILD 金异端 天空皇女'],
      // 繁简归一化与拼装线隔离保护
      ['RG 1/144 MBF-P03 异端高达蓝色机 珍珠电镀Ver.', 'RG 异端高达蓝色机 珍珠电镀'],
      ['METAL BUILD 异端高达红色机改', 'METAL BUILD 异端高达红色机改'],
    ];

    for (const [rawName, expected] of mbKeywordCases) {
      assert.equal(buildSearchKeyword({ name: rawName }), expected, `CLI builder: ${rawName}`);
      assert.equal(buildDiscoverKeyword(rawName), expected, `SnapshotsService builder: ${rawName}`);
      assert.equal(
        deriveTaobaoBackfillKeyword({ name: rawName }),
        expected,
        `Backfill builder: ${rawName}`,
      );
    }
  });

  it('supports --platform taobao / pdd single-platform isolation mode and rejects conflicting overrides (151 #23)', async () => {
    const tbOpts = parseArgs(['--platform', 'taobao', '--limit', '20']);
    assert.equal(tbOpts.platform, 'taobao');
    const tbEff = resolveEffectivePlatformConfig(tbOpts);
    assert.equal(tbEff.taobaoLimit, 20);
    assert.equal(tbEff.pddLimit, 0);
    assert.deepEqual(tbEff.limitByPlatform, { PINDUODUO: 0 });
    assert.equal(tbEff.effectiveDelay, 400);

    const pddOpts = parseArgs(['--platform=pdd', '--limit=15']);
    assert.equal(pddOpts.platform, 'pdd');
    const pddEff = resolveEffectivePlatformConfig(pddOpts);
    assert.equal(pddEff.taobaoLimit, 0);
    assert.equal(pddEff.pddLimit, 10);
    assert.deepEqual(pddEff.limitByPlatform, { TAOBAO: 0, PINDUODUO: 10 });
    assert.equal(pddEff.effectiveDelay, DEFAULT_PDD_CONSERVATIVE_DELAY_MS);

    assert.throws(() => parseArgs(['--platform', 'invalid']), /仅支持 all \/ taobao \/ pdd/);
    assert.throws(
      () => resolveEffectivePlatformConfig(parseArgs(['--platform', 'taobao', '--pdd-limit', '5'])),
      /不能与 --pdd-limit > 0 同时使用/,
    );
    assert.throws(
      () => resolveEffectivePlatformConfig(parseArgs(['--platform', 'pdd', '--taobao-limit', '5'])),
      /不能与 --taobao-limit > 0 同时使用/,
    );

    // 验证 runDiscover 在 --platform taobao 下透传 PINDUODUO: 0，不触发拼多多
    const seenRequests = [];
    await runDiscover(parseArgs(['--platform', 'taobao', '--limit', '15']), {
      fetchAllProducts: async () => [{ id: 'p-1', name: 'RG EVA 初号机', series: 'RG EVANGELION' }],
      discoverKeyword: async (_apiUrl, _token, keyword, limit, apply, reqOpts) => {
        seenRequests.push({ keyword, limit, apply, reqOpts });
        return {
          totalInput: 1,
          matched: [makeMatchedEntry('p-1', 'TAOBAO:1')],
          persistedCount: 0,
          coversUpdated: 0,
          byPlatform: {
            TAOBAO: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 1,
              durationMs: 50,
              retryCount: 0,
            },
            PINDUODUO: {
              platform: 'PINDUODUO',
              status: 'skipped',
              rawCount: 0,
              durationMs: 0,
              retryCount: 0,
              errorCode: 'LIMIT_ZERO',
            },
          },
        };
      },
      log: () => {},
      warn: () => {},
      error: () => {},
    });
    assert.equal(seenRequests.length, 1);
    assert.deepEqual(seenRequests[0].reqOpts?.limitByPlatform, { PINDUODUO: 0 });
  });

  it('saves raw offers with --save-raw (JSONL & JSON) and replays offline via --replay-raw with zero external API calls (151 #24)', async () => {
    assert.throws(
      () => parseArgs(['--save-raw', 'a.jsonl', '--replay-raw', 'b.jsonl']),
      /不能同时使用/,
    );

    const tempDir = mkdtempSync(join(tmpdir(), 'discover-raw-151-'));
    try {
      const jsonlPath = join(tempDir, 'snapshot.jsonl');
      const jsonPath = join(tempDir, 'snapshot.json');
      const tbOffer = {
        platform: 'TAOBAO',
        externalItemId: 'tb-raw-1',
        title: '万代 RG EVA 初号机 拼装模型 现货',
        shopName: '模玩店A',
        condition: 'NEW',
        currency: 'CNY',
        originalPriceAmount: 22500,
        inStock: true,
        jumpType: 'H5_LINK',
        jumpPayload: 'https://s.click.taobao.com/t?e=abc',
      };
      const pddOffer = {
        platform: 'PINDUODUO',
        externalItemId: 'pdd-raw-2',
        title: '万代 RG EVA 初号机 定金链接',
        shopName: '拼多多店B',
        condition: 'NEW',
        currency: 'CNY',
        originalPriceAmount: 5000,
        inStock: true,
        jumpType: 'MINI_PROGRAM',
        jumpPayload: 'pdd://item/2',
      };
      const sampleReport = {
        totalInput: 2,
        matched: [
          {
            offer: tbOffer,
            cnyPriceCents: 22500,
            classification: {
              offerKey: 'TAOBAO:tb-raw-1',
              confidence: 'MATCHED',
              category: 'GUNDAM',
              productId: 'p-eva01',
              score: 0.96,
              margin: 0.3,
              reason: 'ok',
              candidates: [],
              warnings: [],
            },
            action: 'dry_run',
          },
        ],
        ambiguous: [],
        unmatched: [],
        rejected: [{ offer: pddOffer, reason: 'non_full_payment:deposit' }],
        persistedCount: 0,
        snapshotsUpserted: 0,
        coversUpdated: 0,
        byPlatform: {
          TAOBAO: { platform: 'TAOBAO', status: 'ok', rawCount: 1, durationMs: 30, retryCount: 0 },
          PINDUODUO: {
            platform: 'PINDUODUO',
            status: 'ok',
            rawCount: 1,
            durationMs: 40,
            retryCount: 0,
          },
        },
      };

      assert.equal(extractRawOffersFromReport(sampleReport).length, 2);
      const builtRecord = buildRawSnapshotRecord(
        {
          name: 'RG EVA 初号机',
          keyword: 'RG EVA 初号机',
          targetProductId: 'p-eva01',
          targetStatus: 'unique',
        },
        sampleReport,
      );
      assert.equal(builtRecord.rawOffers.length, 2);

      // 1. --save-raw 写入 JSONL 与 JSON
      for (const targetFile of [jsonlPath, jsonPath]) {
        await runDiscover(parseArgs(['--save-raw', targetFile]), {
          fetchAllProducts: async () => [
            { id: 'p-eva01', name: 'RG EVA 初号机', series: 'RG EVANGELION' },
          ],
          discoverKeyword: async () => sampleReport,
          log: () => {},
          warn: () => {},
          error: () => {},
        });
        const loaded = loadRawSnapshotFile(targetFile);
        assert.equal(loaded.length, 1);
        assert.equal(loaded[0].target.targetProductId, 'p-eva01');
        assert.equal(loaded[0].rawOffers.length, 2);
      }

      // 2. --replay-raw 离线回放（支持 --platform taobao 过滤 + --verbose 明细，严禁触发 discoverKeyword）
      assert.equal(filterRawOffersByPlatform([tbOffer, pddOffer], 'taobao').length, 1);
      assert.equal(filterRawOffersByPlatform([tbOffer, pddOffer], 'pdd').length, 1);

      let discoverCallCount = 0;
      const classifyCalls = [];
      const logs = [];
      const replayResult = await runDiscover(
        parseArgs(['--replay-raw', jsonlPath, '--platform', 'taobao', '--verbose']),
        {
          fetchAllProducts: async () => [
            { id: 'p-eva01', name: 'RG EVA 初号机', series: 'RG EVANGELION' },
          ],
          discoverKeyword: async () => {
            discoverCallCount += 1;
            throw new Error('replay mode must NEVER call external discoverKeyword');
          },
          classifyRawOffers: async (_apiUrl, _token, offers, apply, reqOpts) => {
            classifyCalls.push({ offers, apply, reqOpts });
            return {
              totalInput: offers.length,
              matched: sampleReport.matched,
              ambiguous: [],
              unmatched: [],
              rejected: [],
              persistedCount: 0,
              snapshotsUpserted: 0,
              coversUpdated: 0,
              warnings: [],
            };
          },
          sleep: async () => {
            throw new Error('replay mode should not sleep between offline targets');
          },
          log: (line) => logs.push(line),
          warn: () => {},
          error: (line) => {
            throw new Error(`unexpected replay error: ${line}`);
          },
        },
      );

      assert.equal(discoverCallCount, 0);
      assert.equal(classifyCalls.length, 1);
      assert.equal(classifyCalls[0].offers.length, 1);
      assert.equal(classifyCalls[0].offers[0].platform, 'TAOBAO');
      assert.equal(classifyCalls[0].reqOpts.targetProductId, 'p-eva01');
      assert.equal(replayResult.totals.matched, 1);
      assert.equal(replayResult.totals.targetMatched, 1);
      assert.ok(logs.some((line) => line.includes('零外部API请求')));
      assert.ok(logs.some((line) => line.includes('status=MATCHED -> RG EVA 初号机 (0.96)')));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('verifies clean-misbound-offers-151.mjs targeted cleanup rules, dry-run safety, and idempotent --apply (151 §5)', async () => {
    assert.equal(DIRTY_OFFER_CLEANUP_RULES.length, 5);
    assert.equal(parseCleanArgs([]).apply, false);
    assert.equal(parseCleanArgs(['--apply']).apply, true);
    assert.throws(() => parseCleanArgs(['--unknown']), /未知参数/);

    // 规则精确匹配与负向保护
    assert.ok(
      matchDirtyListingRule(
        'RG EVA 初号机 DX 运输台套装',
        '万代 RG EVA 初号机 普通版 DX豪华版输送台 拼装模型',
      ),
    );
    assert.ok(
      matchDirtyListingRule(
        'RG EVA 初号机 DX 运输台套装',
        '万代 RG EVA 初号机 零 八号 DX 运输台 拼装模型',
      ),
    );
    assert.equal(
      matchDirtyListingRule('RG EVA 初号机 DX 运输台套装', '万代 RG EVA 初号机 DX 运输台套装 现货'),
      null,
    );
    assert.ok(
      matchDirtyListingRule(
        'RG 1/144 MSN-04 沙扎比[彩色透明版]',
        '万代 Rg 沙扎比 彩透 广州会场基地限定',
      ),
    );
    assert.ok(
      matchDirtyListingRule('RG 1/144 RX-93 ν高达[彩色透明版]', '万代 RG NuHWS 彩透 透明版'),
    );
    assert.ok(matchDirtyListingRule('RG 1/144 RX-93 ν高达[彩色透明版]', '万代 RG 重牛 彩色透明版'));
    assert.ok(
      matchDirtyListingRule(
        'RG 1/144 GN-0000+GNR-010 00 RAISER 彩色透明Ver.',
        '万代 RG 00 RAISER 三红 彩色透明',
      ),
    );
    assert.ok(
      matchDirtyListingRule(
        'RG 1/144 #24 异端高达金色机天 蜜纳',
        '万代 RG 金色异端 炮击型 拼装模型',
      ),
    );
    assert.equal(
      matchDirtyListingRule(
        'RG 1/144 #24 异端高达金色机天 蜜纳',
        '万代 RG 24 异端高达金色机天 蜜纳 拼装模型',
      ),
      null,
    );

    // 内存 Prisma 验证 dry-run 零删除 + --apply 精准按 ID 删除 + 二次执行幂等
    const mockProducts = [
      { id: 'p-dx', name: 'RG EVA 初号机 DX 运输台套装' },
      { id: 'p-sazabi', name: 'RG 1/144 MSN-04 沙扎比[彩色透明版]' },
      { id: 'p-nu', name: 'RG 1/144 RX-93 ν高达[彩色透明版]' },
      { id: 'p-00r', name: 'RG 1/144 GN-0000+GNR-010 00 RAISER 彩色透明Ver.' },
      { id: 'p-gold', name: 'RG 1/144 #24 异端高达金色机天 蜜纳' },
    ];
    let mockListings = [
      {
        id: 'l-dirty-1',
        productId: 'p-dx',
        platform: 'TAOBAO',
        externalItemId: 'e1',
        title: '万代 RG EVA 初号机 普通版 DX豪华版 拼装',
        cnyPriceCents: 19900,
        inStock: true,
      },
      {
        id: 'l-clean-1',
        productId: 'p-dx',
        platform: 'TAOBAO',
        externalItemId: 'e2',
        title: '万代 RG EVA 初号机 DX 运输台套装 现货',
        cnyPriceCents: 31200,
        inStock: true,
      },
      {
        id: 'l-dirty-2',
        productId: 'p-sazabi',
        platform: 'TAOBAO',
        externalItemId: 'e3',
        title: '万代 Rg 沙扎比 彩透 广州会场基地限定',
        cnyPriceCents: 38000,
        inStock: true,
      },
      {
        id: 'l-dirty-3',
        productId: 'p-nu',
        platform: 'TAOBAO',
        externalItemId: 'e4',
        title: '万代 RG NuHWS 彩透 透明版',
        cnyPriceCents: 35000,
        inStock: true,
      },
      {
        id: 'l-dirty-4',
        productId: 'p-00r',
        platform: 'TAOBAO',
        externalItemId: 'e5',
        title: '万代 RG 00R 三红 彩色透明Ver.',
        cnyPriceCents: 26000,
        inStock: true,
      },
      {
        id: 'l-dirty-5',
        productId: 'p-gold',
        platform: 'TAOBAO',
        externalItemId: 'e6',
        title: '万代 RG 金色异端 炮击型 拼装模型',
        cnyPriceCents: 17000,
        inStock: true,
      },
    ];
    const deleteCalls = [];
    const mockPrisma = {
      toyProduct: {
        async findMany({ where }) {
          return mockProducts.filter((p) => where.name.in.includes(p.name));
        },
      },
      platformListing: {
        async findMany({ where }) {
          return mockListings.filter((l) => l.productId === where.productId);
        },
        async deleteMany({ where }) {
          deleteCalls.push(where);
          const idSet = new Set(where.id.in);
          const before = mockListings.length;
          mockListings = mockListings.filter((l) => !idSet.has(l.id));
          return { count: before - mockListings.length };
        },
      },
    };

    const dryRes = await runCleanup(
      { help: false, apply: false },
      { prisma: mockPrisma, log: () => {} },
    );
    assert.equal(dryRes.matchedListings.length, 5);
    assert.equal(dryRes.deletedCount, 0);
    assert.equal(deleteCalls.length, 0);
    assert.equal(mockListings.length, 6);

    const applyRes = await runCleanup(
      { help: false, apply: true },
      { prisma: mockPrisma, log: () => {} },
    );
    assert.equal(applyRes.deletedCount, 5);
    assert.deepEqual(deleteCalls[0], {
      id: { in: ['l-dirty-1', 'l-dirty-2', 'l-dirty-3', 'l-dirty-4', 'l-dirty-5'] },
    });
    assert.deepEqual(
      mockListings.map((l) => l.id),
      ['l-clean-1'],
    );

    const secondApply = await runCleanup(
      { help: false, apply: true },
      { prisma: mockPrisma, log: () => {} },
    );
    assert.equal(secondApply.matchedListings.length, 0);
    assert.equal(secondApply.deletedCount, 0);
    assert.equal(deleteCalls.length, 1);
  });
});

describe('discover-catalog stable pagination sort (CREATED_ASC)', () => {
  it('appends sort=CREATED_ASC on every paginated /products fetch and deduplicates items', async () => {
    const requestedUrls = [];
    const fakeFetchJson = async (url) => {
      requestedUrls.push(url);
      if (url.includes('page=1&')) {
        return {
          items: [
            { id: 'rg-1', name: 'RG 1/144 自由高达', series: 'RG' },
            { id: 'rg-2', name: 'RG 1/144 正义高达', series: 'RG' },
          ],
          hasMore: true,
        };
      }
      return {
        items: [
          { id: 'rg-2', name: 'RG 1/144 正义高达', series: 'RG' },
          { id: 'rg-3', name: 'RG 1/144 命运高达', series: 'RG' },
        ],
        hasMore: false,
      };
    };

    const items = await fetchAllProducts('http://127.0.0.1:3000/api/v1', fakeFetchJson);

    assert.equal(CATALOG_FETCH_SORT, SortOrder.CREATED_ASC);
    assert.deepEqual(requestedUrls, [
      'http://127.0.0.1:3000/api/v1/products?page=1&pageSize=50&sort=CREATED_ASC',
      'http://127.0.0.1:3000/api/v1/products?page=2&pageSize=50&sort=CREATED_ASC',
    ]);
    assert.deepEqual(
      items.map((item) => item.id),
      ['rg-1', 'rg-2', 'rg-3'],
    );
  });

  it('keeps offset slice strictly invariant after releaseDate/officialPrice updatedAt mutations while leaving default RELEVANCE unaffected', async () => {
    const records = [
      {
        id: 'rg-01',
        name: 'RG 1/144 RX-78-2 高达',
        series: 'RG',
        modelCode: 'RX-78-2',
        brandId: 'b1',
        brand: { id: 'b1', nameZh: '万代' },
        category: 'GUNDAM',
        coverUrl: 'https://example.com/1.jpg',
        officialPriceCents: 12500,
        createdAt: new Date('2026-12-01T00:00:01.000Z'),
        updatedAt: new Date('2026-12-20T00:00:01.000Z'),
        listings: [],
      },
      {
        id: 'rg-02',
        name: 'RG 1/144 自由高达',
        series: 'RG',
        modelCode: 'ZGMF-X10A',
        brandId: 'b1',
        brand: { id: 'b1', nameZh: '万代' },
        category: 'GUNDAM',
        coverUrl: 'https://example.com/2.jpg',
        officialPriceCents: 13500,
        createdAt: new Date('2026-12-01T00:00:02.000Z'),
        updatedAt: new Date('2026-12-20T00:00:02.000Z'),
        listings: [],
      },
      {
        id: 'rg-03',
        name: 'RG 1/144 牛高达',
        series: 'RG',
        modelCode: 'RX-93',
        brandId: 'b1',
        brand: { id: 'b1', nameZh: '万代' },
        category: 'GUNDAM',
        coverUrl: 'https://example.com/3.jpg',
        officialPriceCents: 21000,
        createdAt: new Date('2026-12-01T00:00:03.000Z'),
        updatedAt: new Date('2026-12-20T00:00:03.000Z'),
        listings: [],
      },
      {
        id: 'rg-04',
        name: 'RG 1/144 沙扎比',
        series: 'RG',
        modelCode: 'MSN-04',
        brandId: 'b1',
        brand: { id: 'b1', nameZh: '万代' },
        category: 'GUNDAM',
        coverUrl: 'https://example.com/4.jpg',
        officialPriceCents: 22500,
        createdAt: new Date('2026-12-01T00:00:04.000Z'),
        updatedAt: new Date('2026-12-20T00:00:04.000Z'),
        listings: [],
      },
      {
        id: 'rg-05',
        name: 'RG 1/144 海牛高达',
        series: 'RG',
        modelCode: 'RX-93-v2',
        brandId: 'b1',
        brand: { id: 'b1', nameZh: '万代' },
        category: 'GUNDAM',
        coverUrl: 'https://example.com/5.jpg',
        officialPriceCents: 24500,
        createdAt: new Date('2026-12-01T00:00:05.000Z'),
        updatedAt: new Date('2026-12-20T00:00:05.000Z'),
        listings: [],
      },
      {
        id: 'rg-06',
        name: 'RG 1/144 吉翁号',
        series: 'RG',
        modelCode: 'MSN-02',
        brandId: 'b1',
        brand: { id: 'b1', nameZh: '万代' },
        category: 'GUNDAM',
        coverUrl: 'https://example.com/6.jpg',
        officialPriceCents: 27500,
        createdAt: new Date('2026-12-01T00:00:06.000Z'),
        updatedAt: new Date('2026-12-20T00:00:06.000Z'),
        listings: [],
      },
    ];

    const makeService = () => {
      const prisma = {
        toyProduct: {
          async findMany(args) {
            if (args.select) {
              return records.map((r) => ({
                id: r.id,
                officialPriceCents: r.officialPriceCents,
                createdAt: r.createdAt,
                updatedAt: r.updatedAt,
                listings: r.listings
                  .filter((l) => l.inStock)
                  .sort((a, b) => a.cnyPriceCents - b.cnyPriceCents)
                  .slice(0, 1)
                  .map((l) => ({ cnyPriceCents: l.cnyPriceCents })),
              }));
            }
            const idSet = new Set(args.where?.id?.in ?? []);
            return records.filter((r) => idSet.has(r.id));
          },
        },
      };
      const redis = {
        async getJson() {
          return null;
        },
        async setJson() {},
      };
      return new ProductsService(prisma, redis);
    };

    const runPatrolSlice = async () => {
      const service = makeService();
      const fetched = await fetchAllProducts('http://127.0.0.1:3000/api/v1', async (url) => {
        const parsed = new URL(url);
        return service.search({
          page: Number(parsed.searchParams.get('page')),
          pageSize: Number(parsed.searchParams.get('pageSize')),
          sort: parsed.searchParams.get('sort') || undefined,
        });
      });
      return selectCatalogTargets(fetched, { series: ['RG'], offset: 2, maxSkus: 3 });
    };

    const beforeSlice = await runPatrolSlice();
    assert.deepEqual(
      beforeSlice.targets.map((t) => t.targetProductId),
      ['rg-03', 'rg-04', 'rg-05'],
    );

    // 模拟批量回填 releaseDate 触发部分 SKU updatedAt 更新（类似 154 号任务导致 9 款位移）
    records[0].updatedAt = new Date('2026-12-28T14:00:00.000Z');
    records[4].updatedAt = new Date('2026-12-28T14:00:05.000Z');
    records[5].updatedAt = new Date('2026-12-28T14:00:10.000Z');
    records[5].listings = [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 26000 }];

    const afterSlice = await runPatrolSlice();
    assert.deepEqual(
      afterSlice.targets.map((t) => t.targetProductId),
      ['rg-03', 'rg-04', 'rg-05'],
    );

    // 同时确认小程序默认 RELEVANCE 查询不受影响：有报价的 rg-06 置顶，其余按 updatedAt DESC 排列
    const userDefaultRes = await makeService().search({ page: 1, pageSize: 10 });
    assert.deepEqual(
      userDefaultRes.items.map((item) => item.id),
      ['rg-06', 'rg-05', 'rg-01', 'rg-04', 'rg-03', 'rg-02'],
    );
  });

  it('keeps 3-way MB long-tail cleanup and Chinese oralization in sync across discover, snapshots, and backfill (170 + 172)', () => {
    // #17 & #18 (170) + D (172): Phase 1 剩余 4 款 + Phase 2 全部 21 款 TB 0-raw SKU 三端输出完全一致
    const mbKeywordCases = [
      ['METAL BUILD 力天使高达 Repair Ⅲ', 'METAL BUILD 力天使高达'],
      ['METAL BUILD EVA专用武装套装', 'METAL BUILD EVA 武器包'],
      ['METAL BUILD EVA初号机 30th & 盖乌斯之枪', 'METAL BUILD EVA初号机 30周年 盖乌斯之枪'],
      ['METAL BUILD 强袭自由高达 ＜REVIVAL版＞', 'METAL BUILD 强袭自由高达'],
      ['METAL BUILD O Raiser GN Sword III', 'METAL BUILD 00R GN剑3'],
      ['METAL BUILD TAMASHII 会场限定 00 Gundam Trans-AM Raiser', 'METAL BUILD 三红 00R'],
      ['METAL BUILD TAMASHII 2012会场限定 自由高达', 'METAL BUILD 自由高达'],
      ['METAL BUILD OO Raiser 新标识 Ver.', 'METAL BUILD 00R'],
      ['METAL BUILD 能天使高达 Trans-AM Ver.', 'METAL BUILD 三红 能天使'],
      ['METAL BUILD 雪崩型能天使高达 武器追加版', 'METAL BUILD 雪崩能天使高达'],
      ['METAL BUILD 雪崩型EXIA高达 突进型装备', 'METAL BUILD 雪崩能天使高达'],
      // 172 Phase 2 全部 21 款 TB 0-raw 优化词
      ['METAL BUILD 命运高达 海涅专用机', 'METAL BUILD 命运高达 海涅'],
      ['METAL BUILD 命运高达 Full Package', 'METAL BUILD 命运高达 光翼'],
      ['METAL BUILD 命运高达用光之翼Option Set', 'METAL BUILD 命运高达 光翼'],
      ['METAL BUILD 异端高达红色机用配件 POWERED RED & 150菊一文字', 'METAL BUILD 红异端 猩猩臂'],
      ['METAL BUILD 战术复合兵装ⅡL & 虎彻 配件包', 'METAL BUILD 战术复合兵装'],
      ['METAL BUILD 高达F91 MSV 配件包SET', 'METAL BUILD F91 MSV 配件包'],
      ['METAL BUILD GN剑II爆裂步枪', 'METAL BUILD GN剑II'],
      ['METAL BUILD 能天使高达 10th ANNIVERSARY EDITION', 'METAL BUILD 能天使 10周年'],
      ['METAL BUILD 正义女神高达F GN HEAVY WEAPON SET', 'METAL BUILD 正义女神F'],
      ['METAL BUILD 正义女神高达F型用雪崩装备', 'METAL BUILD 正义女神 雪崩'],
      ['METAL BUILD 强袭自由高达 SOUL BLUE Ver.', 'METAL BUILD 强袭自由 魂蓝'],
      ['METAL BUILD GUNBURRELL STRIKER', 'METAL BUILD 炮筒强袭'],
      ['METAL BUILD M9 卡恩兹巴克 Ver.IV', 'METAL BUILD M9 卡恩兹巴克'],
      ['METAL BUILD 正义女神+GN HIGH MEGA LAUNCHE', 'METAL BUILD 正义女神'],
      ['METAL BUILD 强袭高达·王者之剑装备', 'METAL BUILD 王者之剑'],
      ['METAL BUILD 飞行背包配件套装(Alternative强袭Ver)', 'METAL BUILD 强袭 飞行背包'],
      ['METAL BUILD 00 Raiser高达 海老川配色', 'METAL BUILD 00R 海老川配色'],
      ['METAL BUILD 正义女神高达用高机动实验装备', 'METAL BUILD 正义女神 高机动'],
      ['METAL BUILD 异端高达蓝色机二型R', 'METAL BUILD 蓝异端 2R'],
      ['METAL BUILD AQM/E-X03 炮战强袭高达 炮战型装备', 'METAL BUILD 强袭 炮装'],
      ['METAL BUILD AQM/E-X02 剑装强袭高达 剑装备', 'METAL BUILD 强袭 剑装'],
    ];

    for (const [name, expectedKeyword] of mbKeywordCases) {
      const k1 = buildSearchKeyword({ name, modelCode: null });
      const k2 = buildDiscoverKeyword(name, null);
      const k3 = deriveTaobaoBackfillKeyword({ name, modelCode: null });
      assert.equal(k1, expectedKeyword, `discover keyword mismatch for "${name}"`);
      assert.equal(k2, expectedKeyword, `snapshots keyword mismatch for "${name}"`);
      assert.equal(k3, expectedKeyword, `backfill keyword mismatch for "${name}"`);
    }

    // #1: --series MB / DRAGON SCALE / 龙鳞 兼容归口 METAL BUILD
    assert.equal(
      matchesSeriesFilter(
        { series: 'METAL BUILD DRAGON SCALE', name: 'METAL BUILD DRAGON SCALE 龙神丸' },
        ['MB'],
      ),
      true,
    );
    assert.equal(
      matchesSeriesFilter({ series: 'METAL BUILD', name: 'METAL BUILD 强袭自由高达' }, ['龙鳞']),
      true,
    );
  });

  it('keeps Task 179 (#21 & #33-#37) MB keyword cleanup, dedupe, and SOUL_RED/BLUE short aliases in 3-way sync', () => {
    const cases179 = [
      // #33: 保留括号内核心版本后缀（周年 / 明镜止水 / 拼凑型 / 限定）
      ['METAL BUILD DRAGON SCALE 龙神丸(35周年版)', 'METAL BUILD 龙神丸 35周年'],
      [
        'METAL BUILD DRAGON SCALE 兰斯洛特·阿尔比昂（20周年纪念版）',
        'METAL BUILD 兰斯洛特 阿尔比昂 20周年',
      ],
      ['METAL BUILD 神高达（明镜止水）', 'METAL BUILD 神高达 明镜止水'],
      ['METAL BUILD 海盗高达X1(拼凑型)', 'METAL BUILD 海盗高达X1 拼凑型'],
      ['METAL BUILD 异端高达蓝色机（限定版）', 'METAL BUILD 蓝异端 限定'],
      // #34: 消除二次重复的 METAL BUILD（7 款）
      ['METAL BUILD 强袭高达 -METAL BUILD 10th Ver.-', 'METAL BUILD 强袭高达 10周年'],
      ['METAL BUILD 强袭用空装背包 -METAL BUILD 10th Ver.-', 'METAL BUILD 强袭用空装背包 10周年'],
      ['METAL BUILD 剑装强袭背包 -METAL BUILD 10th Ver.-', 'METAL BUILD 剑装强袭背包 10周年'],
      ['METAL BUILD 炮装强袭背包 -METAL BUILD 10th Ver.-', 'METAL BUILD 炮装强袭背包 10周年'],
      [
        'METAL BUILD 强袭自由高达[METAL BUILD FESTIVAL 2024]',
        'METAL BUILD 强袭自由高达 FESTIVAL 2024',
      ],
      ['METAL BUILD Hi-ν高达 [METAL BUILD EXPO]', 'METAL BUILD 海牛高达 EXPO'],
      ['METAL BUILD 超级米加火箭筒发射器 [METAL BUILD EXPO]', 'METAL BUILD 海牛 米加粒子炮 EXPO'],
      // #35: 清理特殊标点与长尾英文副标
      ['METAL BUILD 强袭自由高达 光之翼配件套装 [Re:PACKAGE]', 'METAL BUILD 强袭自由 光之翼'],
      ['METAL BUILD I.W.S.P配件包', 'METAL BUILD IWSP 配件包'],
      ['METAL BUILD 漆黑强袭高达(Alternative Strike Ver.)', 'METAL BUILD 漆黑强袭高达'],
      ['METAL BUILD 闪电强袭背包(Alternative Strike Ver.)', 'METAL BUILD 闪电强袭背包'],
      ['METAL BUILD 异端高达金色机(Alternative Strike Ver.)', 'METAL BUILD 异端高达金色机'],
      ['METAL BUILD 圣约强袭背包(Alternative Strike Ver.)', 'METAL BUILD 圣约强袭背包'],
      ['METAL BUILD EVA 初号机 -STORE LIMITED EDITION-', 'METAL BUILD EVA 初号机'],
      ['METAL BUILD 能天使高达 -STORE LIMITED EDITION-', 'METAL BUILD 能天使高达'],
      ['METAL BUILD 炮装强袭背包 -STORE LIMITED EDITION-', 'METAL BUILD 炮装强袭背包'],
      ['METAL BUILD 剑装强袭背包 -STORE LIMITED EDITION-', 'METAL BUILD 剑装强袭背包'],
      ['METAL BUILD 10周年 TRANS-AM RAISER Full Particle ver.', 'METAL BUILD 10周年 三红 00R'],
      ['METAL BUILD 异端高达红色机 -PROJECT ASTRAY-', 'METAL BUILD 异端高达红色机'],
      ['METAL BUILD 异端高达红色机 Red Dragonics', 'METAL BUILD 红异端 红龙'],
      ['METAL BUILD 异端高达红色机 Ddraig头部配件套装', 'METAL BUILD 红异端 头部配件'],
      [
        'METAL BUILD EVA3杆枪套装 30th & the spear Another color',
        'METAL BUILD EVA3杆枪套装 30周年',
      ],
      ['METAL BUILD 强袭自由高达 ver.J', 'METAL BUILD 强袭自由高达'],
      // #36: 剥离冷门副线前缀（DRAGON SCALE / EX PROJECT），U+2027 转空格，/ 双译名取主译名
      ['METAL BUILD DRAGON SCALE 兰斯洛特‧阿尔比昂', 'METAL BUILD 兰斯洛特 阿尔比昂'],
      ['METAL BUILD DRAGON SCALE 贝尔拜恩/维尔宾 (那之国近卫骑士团长式样)', 'METAL BUILD 贝尔拜恩'],
      ['METAL BUILD EVA零号机/零号机(改)', 'METAL BUILD EVA零号机'],
      ['METAL BUILD EX PROJECT 斑鸠', 'METAL BUILD 斑鸠'],
      ['METAL BUILD EX PROJECT 初音未来', 'METAL BUILD 初音未来'],
      // #37 & #21: 去噪音、雪耀、命运高达(FULL PACKAGE) 消重名、魂蓝 / 魂红简称映射
      ['METAL BUILD GN马甲 TYPE-K 配件套装', 'METAL BUILD GN装甲 TYPE-K'],
      ['METAL BUILD 自由高达 CONCEPT 2 SNOW SPARKLE Ver.', 'METAL BUILD 自由高达 雪耀'],
      ['METAL BUILD 命运高达(FULL PACKAGE)', 'METAL BUILD 命运高达 光翼套装'],
      ['METAL BUILD 命运高达用光之翼Option Set', 'METAL BUILD 命运高达 光翼'],
      ['METAL BUILD 命运高达 SOUL RED Ver.', 'METAL BUILD 命运高达 魂红'],
      ['METAL BUILD 强袭自由高达 SOUL BLUE Ver.', 'METAL BUILD 强袭自由 魂蓝'],
      ['METAL BUILD 强袭自由高达 SOUL BLUE 光翼', 'METAL BUILD 强袭自由 魂蓝 光翼'],
    ];

    for (const [name, expectedKeyword] of cases179) {
      assert.equal(
        buildSearchKeyword({ name, modelCode: null }),
        expectedKeyword,
        `discover: ${name}`,
      );
      assert.equal(buildDiscoverKeyword(name, null), expectedKeyword, `snapshots: ${name}`);
      assert.equal(
        deriveTaobaoBackfillKeyword({ name, modelCode: null }),
        expectedKeyword,
        `backfill: ${name}`,
      );
    }
    assert.notEqual(
      buildSearchKeyword({ name: 'METAL BUILD 命运高达(FULL PACKAGE)' }),
      buildSearchKeyword({ name: 'METAL BUILD 命运高达用光之翼Option Set' }),
    );
  });
});
