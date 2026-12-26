import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  buildBatch1Catalog,
  DEFAULT_OUTPUT_CATALOG,
} from '../../../scripts/build-batch1-catalog.mjs';
import { buildSearchKeyword } from '../../../scripts/discover-catalog.mjs';
import {
  executeBatch1Import,
  loadBaselineProductsFallback,
  parseImportArgs,
  validateCatalogPayload,
} from '../../../scripts/import-batch1-638.mjs';
import { checkOfferTitle } from '../dist/adapters/offer-filter.js';
import { deriveTaobaoBackfillKeyword } from '../dist/matching/offer-classify.service.js';
import { extractProductSignals } from '../dist/matching/offer-matcher.js';
import { expandSearchGradeAliases } from '../dist/products/products.service.js';
import { buildDiscoverKeyword } from '../dist/snapshots/snapshots.service.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

function createInMemoryPrisma(initialProducts) {
  let nextId = 1;
  const brands = new Map();
  const products = new Map();

  const ensureBrand = (name, nameZh) => {
    let brand = brands.get(name);
    if (!brand) {
      brand = { id: `brand_${nextId++}`, name, nameZh };
      brands.set(name, brand);
    }
    return brand;
  };

  for (const raw of initialProducts) {
    const brand = ensureBrand(raw.brandName, raw.brandNameZh);
    const id = raw.id;
    products.set(id, {
      id,
      name: raw.name,
      category: raw.category,
      brandId: brand.id,
      brand,
      series: raw.series ?? null,
      modelCode: raw.modelCode ?? null,
      barcode: raw.barcode ?? null,
      aliases: raw.aliases ?? null,
      coverUrl: raw.coverUrl,
      releaseDate: raw.releaseDate ?? null,
      officialCurrency: raw.officialCurrency ?? null,
      officialOriginalAmount: raw.officialOriginalAmount ?? null,
      officialPriceCents: raw.officialPriceCents ?? null,
    });
  }

  let createCalls = 0;
  let updateCalls = 0;
  let transactionCalls = 0;

  const client = {
    brand: {
      async upsert({ where, update, create }) {
        const existing = brands.get(where.name);
        if (existing) {
          existing.nameZh = update.nameZh ?? existing.nameZh;
          return { ...existing };
        }
        const created = ensureBrand(create.name, create.nameZh);
        return { ...created };
      },
    },
    toyProduct: {
      async findMany() {
        return Array.from(products.values()).map((row) => ({
          ...row,
          brand: { ...row.brand },
        }));
      },
      async update({ where, data }) {
        updateCalls += 1;
        const existing = products.get(where.id);
        if (!existing) {
          throw new Error(`Product not found: ${where.id}`);
        }
        const updated = { ...existing, ...data };
        products.set(where.id, updated);
        return { ...updated };
      },
      async create({ data }) {
        createCalls += 1;
        const id = `new_sku_${nextId++}`;
        const brand = Array.from(brands.values()).find((b) => b.id === data.brandId);
        const created = {
          id,
          name: data.name,
          category: data.category,
          brandId: data.brandId,
          brand,
          series: data.series ?? null,
          modelCode: data.modelCode ?? null,
          barcode: data.barcode ?? null,
          aliases: data.aliases ?? null,
          coverUrl: data.coverUrl,
          releaseDate: data.releaseDate ?? null,
          officialCurrency: data.officialCurrency ?? null,
          officialOriginalAmount: data.officialOriginalAmount ?? null,
          officialPriceCents: data.officialPriceCents ?? null,
        };
        products.set(id, created);
        return { ...created };
      },
    },
    async $transaction(fn) {
      transactionCalls += 1;
      return fn(client);
    },
    _stats() {
      return {
        totalProducts: products.size,
        createCalls,
        updateCalls,
        transactionCalls,
      };
    },
    _getProduct(id) {
      return products.get(id);
    },
  };

  return client;
}

test('buildBatch1Catalog generates 638 validated SKUs matching Task 128 invariants', () => {
  const catalog = buildBatch1Catalog({ rootDir: REPO_ROOT });
  const validation = validateCatalogPayload(catalog);

  assert.equal(validation.valid, true, `校验失败: ${validation.errors.join('; ')}`);
  assert.equal(catalog.items.length, 638);
  assert.equal(catalog.summary.exactOverlapUpdates, 19);
  assert.equal(catalog.summary.netNew, 619);
  assert.equal(catalog.summary.hardIsolationVariants, 70);
  assert.equal(catalog.summary.nonGundamIp, 72);
  assert.equal(catalog.summary.accessoryExpansionPacks, 103);
  assert.equal(catalog.summary.projectedTotalDbSkus, 678);

  // 校验 5 大分类计数
  assert.equal(catalog.summary.byCategory['MGSD系列'].total, 13);
  assert.equal(catalog.summary.byCategory['PG系列拼装模型'].total, 86);
  assert.equal(catalog.summary.byCategory['METAL ROBOT魂'].total, 137);
  assert.equal(catalog.summary.byCategory['METAL BUILD系列成品玩具'].total, 167);
  assert.equal(catalog.summary.byCategory['RG系列拼装模型'].total, 235);

  // 校验 #01–#43 与 PG12–PG16 保留，且 2 条异常 00 行不加 #00
  const byLine = new Map(catalog.items.map((item) => [item.aliases.source.csvLine, item]));
  assert.equal(byLine.get(1678).name, 'RG 1/144 #01 RX-78-2 高达');
  assert.equal(byLine.get(1678).searchKeywords[0], 'RG RX-78-2 高达');
  assert.equal(byLine.get(1678).modelCode, 'RX-78-2');

  assert.equal(byLine.get(1928).name, 'PG 1/60 PG12 MBF-P02 异端高达红色机');
  assert.equal(byLine.get(1928).searchKeywords[0], 'PG MBF-P02 异端高达红色机');
  assert.equal(byLine.get(1928).modelCode, 'MBF-P02');

  assert.equal(byLine.get(1788).name, 'RG 1/144 00 XN RAISER');
  assert.ok(!byLine.get(1788).name.includes('#00'));
  assert.equal(byLine.get(2673).name, 'METAL ROBOT魂 00 XN Raiser+七剑+GN剑II爆裂步枪套装');
  assert.ok(!byLine.get(2673).name.includes('#00'));

  // 校验源表错别字 L2881 与重复名消歧 L2754/L2857
  assert.equal(byLine.get(2881).name, 'METAL BUILD 高达巴巴托斯选配套装');
  assert.equal(byLine.get(2754).name, 'METAL BUILD 异端高达蓝色机');
  assert.equal(byLine.get(2857).name, 'METAL BUILD 异端高达蓝色机（限定版）');

  // 校验 L2782 OO Raiser 正确提取 modelCode
  assert.equal(byLine.get(2782).modelCode, 'GN-0000+GNR-010');

  // 校验搜索缩写展开（mb / mr魂）与反盗版过滤兼容
  assert.ok(expandSearchGradeAliases('mb').includes('METAL BUILD'));
  assert.ok(expandSearchGradeAliases('mr魂').includes('METAL ROBOT魂'));
  for (const item of catalog.items) {
    if (item.sourceCategory === 'METAL BUILD系列成品玩具') {
      assert.ok(
        item.name.includes('METAL BUILD') || item.series.includes('METAL BUILD'),
        `MB 条目应能命中 mb 展开搜索: ${item.name}`,
      );
    }
    if (item.sourceCategory === 'METAL ROBOT魂') {
      assert.ok(
        item.name.includes('METAL ROBOT魂') || item.series.includes('METAL ROBOT魂'),
        `MR魂 条目应能命中 mr/mr魂 展开搜索: ${item.name}`,
      );
    }
    // 校验 extractProductSignals 正常解析线别
    const sig = extractProductSignals({
      id: item.catalogKey,
      name: item.name,
      aliases: item.aliases,
      category: item.category,
      series: item.series,
      modelCode: item.modelCode,
      barcode: item.barcode ?? null,
      officialPriceCents: item.officialPriceCents ?? null,
      brand: { name: item.brandName, nameZh: item.brandNameZh },
    });
    assert.equal(sig.gundam.grades.length, 1, `商品线别解析异常: ${item.name}`);
  }

  // 验证反盗版 / 反补件 / 反缺件过滤仍对恶意电商标题生效
  assert.equal(checkOfferTitle('万代 RG RX-78-2 高达 盗版'), 'bootleg:pirated');
  assert.equal(checkOfferTitle('METAL BUILD 强袭自由 补件 拆卖'), 'non_body:replacement_part');
  assert.equal(checkOfferTitle('PG 异端红色机 缺件'), 'incomplete:missing_parts');
});

test('search keyword cleaners strip #01 and PG12 serial prefixes while preserving #1 inside pack names', () => {
  assert.equal(buildSearchKeyword({ name: 'RG 1/144 #01 RX-78-2 高达' }), 'RG RX-78-2 高达');
  assert.equal(
    buildSearchKeyword({ name: 'PG 1/60 PG12 MBF-P02 异端高达红色机' }),
    'PG MBF-P02 异端高达红色机',
  );
  assert.equal(
    buildSearchKeyword({ name: 'PG 1/60 RX-78-2 高达改造套装#1 透明身体&光剑' }),
    'PG RX-78-2 高达改造套装#1 透明身体&光剑',
  );
  assert.equal(buildDiscoverKeyword('RG 1/144 #36 RX-93-ν2 Hi-ν高达（海牛高达）'), 'RG RX-93-ν2 Hi-ν高达');
  assert.equal(
    buildDiscoverKeyword('PG 1/60 PG15 RX-0 独角兽高达'),
    'PG RX-0 独角兽高达',
  );
  assert.equal(
    deriveTaobaoBackfillKeyword({ id: 'p1', name: 'RG 1/144 #14 强袭自由高达' }),
    'RG 强袭自由高达',
  );
  assert.equal(
    deriveTaobaoBackfillKeyword({ id: 'p2', name: 'PG 1/60 PG14 强袭自由高达' }),
    'PG 强袭自由高达',
  );
});

test('import-batch1-638 enforces dry-run default, preserves existing 19 SKUs, and is 100% idempotent on second --apply', async () => {
  assert.equal(parseImportArgs([]).dryRun, true);
  assert.equal(parseImportArgs(['--dry-run']).dryRun, true);
  assert.equal(parseImportArgs(['--apply']).dryRun, false);
  assert.throws(() => parseImportArgs(['--dry-run', '--apply']), /不能同时指定/);

  const baseline = loadBaselineProductsFallback(REPO_ROOT);
  assert.equal(baseline.length, 59);
  const mockPrisma = createInMemoryPrisma(baseline);

  // 1. Dry-run：0 写库，精确识别 19 overlaps + 619 inserts
  const dryRunResult = await executeBatch1Import({
    rootDir: REPO_ROOT,
    dryRun: true,
    filePath: DEFAULT_OUTPUT_CATALOG,
    prisma: mockPrisma,
  });
  assert.equal(dryRunResult.mode, 'dry-run');
  assert.equal(dryRunResult.totalProcessed, 638);
  assert.equal(dryRunResult.plannedOverlapUpdates, 19);
  assert.equal(dryRunResult.plannedInserts, 619);
  assert.equal(dryRunResult.projectedTotalDbSkus, 678);
  assert.equal(mockPrisma._stats().createCalls, 0);
  assert.equal(mockPrisma._stats().updateCalls, 0);
  assert.equal(mockPrisma._stats().totalProducts, 59);

  // 2. 首次 --apply：事务写入 19 updates + 619 inserts，总数 59 -> 678
  const firstApply = await executeBatch1Import({
    rootDir: REPO_ROOT,
    dryRun: false,
    filePath: DEFAULT_OUTPUT_CATALOG,
    prisma: mockPrisma,
  });
  assert.equal(firstApply.mode, 'apply');
  assert.equal(firstApply.appliedUpdates, 19);
  assert.equal(firstApply.appliedInserts, 619);
  assert.equal(mockPrisma._stats().transactionCalls, 1);
  assert.equal(mockPrisma._stats().totalProducts, 678);

  // 验证已有重叠 SKU（如 MB 能天使、RG 沙扎比、MB 强自光翼）保留原始 ID / name / barcode / acceptedVariantKeys / classification
  const mbExia = mockPrisma._getProduct('baseline-jan-4543112778123');
  assert.equal(mbExia.name, 'METAL BUILD 能天使高达');
  assert.equal(mbExia.barcode, '4543112778123');
  assert.deepEqual(mbExia.aliases.gundam.acceptedVariantKeys, [null, 'REPAIR_3']);
  assert.ok(mbExia.aliases.catalogKey);

  const rgSazabi = mockPrisma._getProduct('baseline-jan-4573102553720');
  assert.equal(rgSazabi.name, 'RG 1/144 沙扎比');
  assert.equal(rgSazabi.aliases.serialNumber, '#29');
  assert.equal(rgSazabi.aliases.displayNameWithSerial, 'RG 1/144 #29 沙扎比');

  const mbSfWings = mockPrisma._getProduct('baseline-jan-4549660051800');
  assert.equal(mbSfWings.aliases.classification, 'EXPANSION_PACK');

  // 3. 第二次 --apply：100% 幂等，0 inserts、0 updates、638 unchanged
  const secondApply = await executeBatch1Import({
    rootDir: REPO_ROOT,
    dryRun: false,
    filePath: DEFAULT_OUTPUT_CATALOG,
    prisma: mockPrisma,
  });
  assert.equal(secondApply.appliedInserts, 0);
  assert.equal(secondApply.appliedUpdates, 0);
  assert.equal(secondApply.plannedInserts, 0);
  assert.equal(secondApply.plannedUpdates, 0);
  assert.equal(secondApply.plannedUnchanged, 638);
  assert.equal(mockPrisma._stats().totalProducts, 678);
});

test('import-batch1-638 gracefully falls back to 59-SKU baseline in dry-run when MySQL is unreachable and refuses --apply', async () => {
  const unreachablePrisma = {
    toyProduct: {
      async findMany() {
        throw new Error("Can't reach database server at `localhost:3306`");
      },
    },
  };

  const fallbackDryRun = await executeBatch1Import({
    rootDir: REPO_ROOT,
    dryRun: true,
    filePath: DEFAULT_OUTPUT_CATALOG,
    prisma: unreachablePrisma,
  });
  assert.equal(fallbackDryRun.dbStatus, 'offline_fallback_baseline');
  assert.equal(fallbackDryRun.existingCountBefore, 59);
  assert.equal(fallbackDryRun.plannedOverlapUpdates, 19);
  assert.equal(fallbackDryRun.plannedInserts, 619);
  assert.equal(fallbackDryRun.projectedTotalDbSkus, 678);

  await assert.rejects(
    () =>
      executeBatch1Import({
        rootDir: REPO_ROOT,
        dryRun: false,
        filePath: DEFAULT_OUTPUT_CATALOG,
        prisma: unreachablePrisma,
      }),
    /--apply 模式要求连接本地 MySQL/,
  );
});
