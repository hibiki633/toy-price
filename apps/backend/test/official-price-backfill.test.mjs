import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { convertToCnyCents, DEFAULT_JPY_TO_CNY_RATE } from '@toy-price/shared';
import {
  executeOfficialPriceBackfill,
  hasExistingOfficialPrice,
  parseBackfillArgs,
  resolveIncomingOfficialPrice,
} from '../../../scripts/backfill-official-prices.mjs';
import {
  DEFAULT_FINISHED_CATALOG,
  DEFAULT_INITIAL_CATALOG,
  DEFAULT_OUTPUT_CATALOG,
} from '../../../scripts/build-batch1-catalog.mjs';
import {
  convertJpyTaxBasis,
  DEFAULT_OFFICIAL_PRICES_FILE,
  parseJiao6quanPriceText,
} from '../../../scripts/enrich-batch1-official-prices.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

function createMockBackfillPrisma(initialRows, options = {}) {
  const rows = new Map(initialRows.map((row) => [row.id, { ...row }]));
  const listings = new Map([['listing_1', { id: 'listing_1', cnyPriceCents: 21900 }]]);
  let updateManyCalls = 0;
  let transactionCalls = 0;

  const client = {
    toyProduct: {
      async findMany() {
        return Array.from(rows.values()).map((r) => ({
          ...r,
          brand: { name: r.brandName },
        }));
      },
      async updateMany({ where, data }) {
        updateManyCalls += 1;
        if (options.simulateConcurrentFillId && where.id === options.simulateConcurrentFillId) {
          const target = rows.get(where.id);
          if (target) {
            target.officialCurrency = 'JPY';
            target.officialOriginalAmount = 9999;
            target.officialPriceCents = 47995;
          }
        }
        const existing = rows.get(where.id);
        if (!existing) return { count: 0 };
        if (where.officialCurrency === null && existing.officialCurrency !== null) {
          return { count: 0 };
        }
        if (where.officialOriginalAmount === null && existing.officialOriginalAmount !== null) {
          return { count: 0 };
        }
        if (where.officialPriceCents === null && existing.officialPriceCents !== null) {
          return { count: 0 };
        }
        rows.set(where.id, {
          ...existing,
          officialCurrency: data.officialCurrency,
          officialOriginalAmount: data.officialOriginalAmount,
          officialPriceCents: data.officialPriceCents,
        });
        return { count: 1 };
      },
    },
    async $transaction(fn) {
      transactionCalls += 1;
      return fn(client);
    },
    _stats() {
      return {
        totalProducts: rows.size,
        totalListings: listings.size,
        updateManyCalls,
        transactionCalls,
      };
    },
    _get(id) {
      return rows.get(id);
    },
  };

  return client;
}

test('convertJpyTaxBasis and parseJiao6quanPriceText align strictly with live pre-tax (MODEL_KIT) and 10%-tax-in (FINISHED_FIGURE) conventions', () => {
  // 税基转换单元测试
  assert.deepEqual(convertJpyTaxBasis(4500, 'TAX_EXCLUDED', 'MODEL_KIT'), {
    amount: 4500,
    taxBasis: 'PRE_TAX_JPY',
  });
  assert.deepEqual(convertJpyTaxBasis(25000, 'TAX_EXCLUDED', 'FINISHED_FIGURE'), {
    amount: 27500,
    taxBasis: 'TAX_INCLUDED_10_JPY',
  });
  assert.deepEqual(convertJpyTaxBasis(24200, 'TAX_INCLUDED_10', 'FINISHED_FIGURE'), {
    amount: 24200,
    taxBasis: 'TAX_INCLUDED_10_JPY',
  });
  assert.deepEqual(convertJpyTaxBasis(40000, 'TAX_INCLUDED_5', 'MODEL_KIT'), {
    amount: 38095,
    taxBasis: 'PRE_TAX_JPY',
  });

  // 拼装模型：税前日元、调价、逗号、含税标注、双币种、纯人民币
  assert.deepEqual(parseJiao6quanPriceText('4500日元', 'MODEL_KIT'), {
    resolved: true,
    officialCurrency: 'JPY',
    officialOriginalAmount: 4500,
    taxBasis: 'PRE_TAX_JPY',
    sourceTaxMode: 'TAX_EXCLUDED',
    rawPriceText: '4500日元',
  });
  assert.equal(parseJiao6quanPriceText('2500→2800日元', 'MODEL_KIT').officialOriginalAmount, 2500);
  assert.equal(
    parseJiao6quanPriceText('22000日元->23000日元', 'MODEL_KIT').officialOriginalAmount,
    22000,
  );
  assert.equal(parseJiao6quanPriceText('14,000日元', 'MODEL_KIT').officialOriginalAmount, 14000);
  assert.equal(
    parseJiao6quanPriceText('4000（2025年再版4400）日元', 'MODEL_KIT').officialOriginalAmount,
    4000,
  );
  assert.equal(parseJiao6quanPriceText('4700/4200日元', 'MODEL_KIT').officialOriginalAmount, 4700);
  assert.equal(
    parseJiao6quanPriceText('1050元/15000日元', 'MODEL_KIT').officialOriginalAmount,
    15000,
  );
  assert.equal(
    parseJiao6quanPriceText('40000(含5%税)日元', 'MODEL_KIT').officialOriginalAmount,
    38095,
  );

  // 成品部：jiao6quan 税前日元自动换算为含 10% 税；已标税込不重复加税；双币种优先日元
  assert.deepEqual(parseJiao6quanPriceText('18000日元/950人民币', 'FINISHED_FIGURE'), {
    resolved: true,
    officialCurrency: 'JPY',
    officialOriginalAmount: 19800,
    taxBasis: 'TAX_INCLUDED_10_JPY',
    sourceTaxMode: 'TAX_EXCLUDED',
    rawPriceText: '18000日元/950人民币',
  });
  assert.deepEqual(parseJiao6quanPriceText('24200（税込）', 'FINISHED_FIGURE'), {
    resolved: true,
    officialCurrency: 'JPY',
    officialOriginalAmount: 24200,
    taxBasis: 'TAX_INCLUDED_10_JPY',
    sourceTaxMode: 'TAX_INCLUDED_10',
    rawPriceText: '24200（税込）',
  });
  assert.equal(
    parseJiao6quanPriceText('36000日元->40000日元', 'FINISHED_FIGURE').officialOriginalAmount,
    39600,
  );

  // 纯人民币中国限定（单位转换为分）
  assert.deepEqual(parseJiao6quanPriceText('299人民币', 'MODEL_KIT'), {
    resolved: true,
    officialCurrency: 'CNY',
    officialOriginalAmount: 29900,
    officialPriceCents: 29900,
    taxBasis: 'CNY_RETAIL',
    sourceTaxMode: 'CNY_RETAIL',
    rawPriceText: '299人民币',
  });
  assert.equal(
    parseJiao6quanPriceText('589元/优惠价499元', 'MODEL_KIT').officialOriginalAmount,
    58900,
  );

  // 非卖品、一番赏抽奖、海外小币种与空值严格拒绝编造
  assert.equal(parseJiao6quanPriceText('非卖品日元', 'MODEL_KIT').resolved, false);
  assert.equal(parseJiao6quanPriceText('每发800(含10%税)日元', 'MODEL_KIT').resolved, false);
  assert.equal(parseJiao6quanPriceText('260港币人民币', 'MODEL_KIT').resolved, false);
  assert.equal(parseJiao6quanPriceText('SG$55美元', 'MODEL_KIT').resolved, false);
  assert.equal(parseJiao6quanPriceText('1800泰铢日元', 'MODEL_KIT').resolved, false);
  assert.equal(parseJiao6quanPriceText('日元', 'MODEL_KIT').resolved, false);
  assert.equal(parseJiao6quanPriceText(null, 'MODEL_KIT').resolved, false);
});

test('batch1-official-prices.json and batch1-638-catalog.json preserve all 19 baseline prices and populate 600 net-new SKUs', () => {
  const initial = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_INITIAL_CATALOG), 'utf8'));
  const finished = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_FINISHED_CATALOG), 'utf8'));
  const baselineByName = new Map([...initial, ...finished].map((item) => [item.name, item]));

  const pricesDataset = JSON.parse(
    readFileSync(resolve(REPO_ROOT, DEFAULT_OFFICIAL_PRICES_FILE), 'utf8'),
  );
  const batch1 = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_OUTPUT_CATALOG), 'utf8'));

  assert.equal(pricesDataset.summary.totalMissingTarget, 619);
  assert.equal(pricesDataset.summary.resolvedTotal, 600);
  assert.equal(pricesDataset.summary.unresolvedTotal, 19);
  assert.equal(Object.keys(pricesDataset.prices).length, 600);
  assert.equal(pricesDataset.unresolved.length, 19);

  // 全部 19 条基线重叠项保持与基线目录 100% 一致
  const overlaps = batch1.items.filter((item) => item.mergeAction === 'MERGE_UPDATE');
  assert.equal(overlaps.length, 19);
  for (const item of overlaps) {
    const base = baselineByName.get(item.name);
    assert.ok(base, `基线中应存在 ${item.name}`);
    assert.equal(item.officialCurrency, base.officialCurrency);
    assert.equal(item.officialOriginalAmount, base.officialOriginalAmount);
    assert.equal(pricesDataset.prices[item.catalogKey], undefined);
  }

  // 619 条净新增中 600 条已补全、19 条留空
  const netNew = batch1.items.filter((item) => item.mergeAction === 'INSERT_NEW');
  const netNewWithPrice = netNew.filter((item) => item.officialOriginalAmount !== undefined);
  assert.equal(netNewWithPrice.length, 600);
  assert.equal(batch1.summary.officialPriceCount, 619);

  // 校验典型抽样税前/税后口径
  const byKey = new Map(batch1.items.map((item) => [item.catalogKey, item]));
  assert.equal(byKey.get('rg-01-rx-78-2-b1f2a608').officialOriginalAmount, 2500);
  assert.equal(byKey.get('mr-zgmf-x56s-alpha-9aa1a460')?.officialOriginalAmount ?? null, null);
  assert.equal(byKey.get('mr-oz-13ms-00e4ee20').officialOriginalAmount, 15950);
  assert.equal(byKey.get('mb-zgmf-x20a-442edfd7').officialOriginalAmount, 49500);
  assert.equal(byKey.get('pg-rx-0-54875e98').officialCurrency, 'CNY');
  assert.equal(byKey.get('pg-rx-0-54875e98').officialOriginalAmount, 159900);
  assert.equal(byKey.get('pg-ms-06s-730c2913').officialOriginalAmount, 22000);
});

test('backfill-official-prices enforces dry-run default, never overwrites existing prices, and is 100% idempotent', async () => {
  assert.equal(parseBackfillArgs([]).dryRun, true);
  assert.equal(parseBackfillArgs(['--dry-run']).dryRun, true);
  assert.equal(parseBackfillArgs(['--apply']).dryRun, false);
  assert.throws(() => parseBackfillArgs(['--dry-run', '--apply']), /不能同时指定/);

  assert.equal(
    hasExistingOfficialPrice({
      officialCurrency: null,
      officialOriginalAmount: null,
      officialPriceCents: null,
    }),
    false,
  );
  assert.equal(
    hasExistingOfficialPrice({
      officialCurrency: 'JPY',
      officialOriginalAmount: null,
      officialPriceCents: null,
    }),
    true,
  );
  assert.deepEqual(
    resolveIncomingOfficialPrice(
      { name: 'test', officialCurrency: 'JPY', officialOriginalAmount: 4500 },
      DEFAULT_JPY_TO_CNY_RATE,
    ),
    {
      officialCurrency: 'JPY',
      officialOriginalAmount: 4500,
      officialPriceCents: convertToCnyCents(4500, 'JPY', DEFAULT_JPY_TO_CNY_RATE),
    },
  );

  // 构造模拟库：包含全部 638 条 Batch 1（19 条基线有价 + 1 条人工已有价的净新增 + 618 条空价）
  const batch1 = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_OUTPUT_CATALOG), 'utf8'));
  const customPricedKey = 'rg-01-rx-78-2-b1f2a608';
  const mockRows = batch1.items.map((item, idx) => {
    const isBaseline = item.mergeAction === 'MERGE_UPDATE';
    if (isBaseline) {
      return {
        id: `sku_${idx + 1}`,
        name: item.name,
        brandName: item.brandName,
        barcode: item.barcode ?? null,
        aliases: item.aliases,
        officialCurrency: item.officialCurrency,
        officialOriginalAmount: item.officialOriginalAmount,
        officialPriceCents: convertToCnyCents(
          item.officialOriginalAmount,
          item.officialCurrency,
          DEFAULT_JPY_TO_CNY_RATE,
        ),
      };
    }
    if (item.catalogKey === customPricedKey) {
      // 模拟线上已有非空官价的净新增 SKU，验证严禁覆盖
      return {
        id: `sku_${idx + 1}`,
        name: item.name,
        brandName: item.brandName,
        barcode: null,
        aliases: item.aliases,
        officialCurrency: 'JPY',
        officialOriginalAmount: 2800,
        officialPriceCents: 13440,
      };
    }
    return {
      id: `sku_${idx + 1}`,
      name: item.name,
      brandName: item.brandName,
      barcode: null,
      aliases: item.aliases,
      officialCurrency: null,
      officialOriginalAmount: null,
      officialPriceCents: null,
    };
  });

  const mockPrisma = createMockBackfillPrisma(mockRows);

  // 1. Dry-run：0 写库，计划回填 599 条（600 - 1 条已有自定义价）
  const dryRes = await executeOfficialPriceBackfill({
    rootDir: REPO_ROOT,
    dryRun: true,
    prisma: mockPrisma,
    env: {},
  });
  assert.equal(dryRes.mode, 'dry-run');
  assert.equal(dryRes.plannedBackfills, 599);
  assert.equal(dryRes.appliedBackfills, 0);
  assert.equal(dryRes.skippedAlreadyHasPrice, 20);
  assert.equal(dryRes.skippedNoCatalogPrice, 19);
  assert.equal(mockPrisma._stats().updateManyCalls, 0);
  assert.equal(mockPrisma._stats().transactionCalls, 0);

  // 2. 首次 --apply：落库 599 条，未覆盖已有自定义价与 19 条基线价，未改动报价表
  const applyRes = await executeOfficialPriceBackfill({
    rootDir: REPO_ROOT,
    dryRun: false,
    prisma: mockPrisma,
    env: {},
  });
  assert.equal(applyRes.mode, 'apply');
  assert.equal(applyRes.appliedBackfills, 599);
  assert.equal(applyRes.skippedByConcurrentGuard, 0);
  assert.equal(applyRes.projectedWithPriceAfter, 619);
  assert.equal(applyRes.projectedMissingPriceAfter, 19);
  assert.equal(mockPrisma._stats().transactionCalls, 1);
  assert.equal(mockPrisma._stats().totalListings, 1);

  const customRowAfter = mockPrisma._get('sku_1');
  assert.equal(customRowAfter.officialOriginalAmount, 2800);
  assert.equal(customRowAfter.officialPriceCents, 13440);

  // 3. 第二次 --apply：100% 幂等，0 更新、0 事务写库
  const secondRes = await executeOfficialPriceBackfill({
    rootDir: REPO_ROOT,
    dryRun: false,
    prisma: mockPrisma,
    env: {},
  });
  assert.equal(secondRes.plannedBackfills, 0);
  assert.equal(secondRes.appliedBackfills, 0);
  assert.equal(secondRes.skippedAlreadyHasPrice, 619);
  assert.equal(mockPrisma._stats().transactionCalls, 1);

  // 4. 并发防覆盖守卫测试：若在事务前被并发写入，updateMany where null 守卫拦截且不覆盖
  const concurrentPrisma = createMockBackfillPrisma(
    [
      {
        id: 'sku_concurrent',
        name: batch1.items[1].name,
        brandName: batch1.items[1].brandName,
        barcode: null,
        aliases: batch1.items[1].aliases,
        officialCurrency: null,
        officialOriginalAmount: null,
        officialPriceCents: null,
      },
    ],
    { simulateConcurrentFillId: 'sku_concurrent' },
  );
  const concurrentRes = await executeOfficialPriceBackfill({
    rootDir: REPO_ROOT,
    dryRun: false,
    prisma: concurrentPrisma,
    env: {},
  });
  assert.equal(concurrentRes.plannedBackfills, 1);
  assert.equal(concurrentRes.appliedBackfills, 0);
  assert.equal(concurrentRes.skippedByConcurrentGuard, 1);
  assert.equal(concurrentPrisma._get('sku_concurrent').officialOriginalAmount, 9999);
});
