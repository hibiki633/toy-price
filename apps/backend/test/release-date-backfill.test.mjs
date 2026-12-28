import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { formatReleaseDate } from '../../miniprogram/miniprogram/utils/format.ts';
import {
  DEFAULT_CATALOG_FILES,
  executeReleaseDateBackfill,
  hasExistingReleaseDate,
  parseBackfillReleaseDateArgs,
  parseIncomingReleaseDate,
} from '../../../scripts/backfill-release-dates.mjs';
import {
  DEFAULT_FINISHED_CATALOG,
  DEFAULT_INITIAL_CATALOG,
  DEFAULT_OUTPUT_CATALOG,
} from '../../../scripts/build-batch1-catalog.mjs';
import {
  DEFAULT_RELEASE_DATES_FILE,
  parseJiao6quanReleaseDate,
} from '../../../scripts/enrich-release-dates.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

function createMockReleaseDatePrisma(initialRows, options = {}) {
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
            target.releaseDate = new Date('2015-05-05T00:00:00.000Z');
          }
        }
        const existing = rows.get(where.id);
        if (!existing) return { count: 0 };
        if (where.releaseDate === null && existing.releaseDate !== null) {
          return { count: 0 };
        }
        rows.set(where.id, {
          ...existing,
          releaseDate: data.releaseDate,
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

test('parseJiao6quanReleaseDate handles standard, multi-reissue, delayed, glued, and invalid date strings', () => {
  assert.deepEqual(parseJiao6quanReleaseDate('2010.7.24'), {
    resolved: true,
    releaseDate: '2010-07-24',
    precision: 'DAY',
    rawDateText: '2010.7.24',
  });
  assert.deepEqual(parseJiao6quanReleaseDate('2021.06'), {
    resolved: true,
    releaseDate: '2021-06-01',
    precision: 'MONTH',
    rawDateText: '2021.06',
  });
  assert.deepEqual(parseJiao6quanReleaseDate('2025年3月'), {
    resolved: true,
    releaseDate: '2025-03-01',
    precision: 'MONTH',
    rawDateText: '2025年3月',
  });
  assert.deepEqual(parseJiao6quanReleaseDate('2024年11月23日 (土)'), {
    resolved: true,
    releaseDate: '2024-11-23',
    precision: 'DAY',
    rawDateText: '2024年11月23日 (土)',
  });
  assert.equal(
    parseJiao6quanReleaseDate('初版2017.08.05 2022.08.29 2023.05').releaseDate,
    '2017-08-05',
  );
  assert.equal(parseJiao6quanReleaseDate('第一批2023.06 第二批2026.01').releaseDate, '2023-06-01');
  assert.equal(
    parseJiao6quanReleaseDate('原定2022年6月延期至 2022.08.13').releaseDate,
    '2022-08-13',
  );
  assert.equal(parseJiao6quanReleaseDate('原定2025年4月延期至 2025.06').releaseDate, '2025-06-01');
  assert.equal(
    parseJiao6quanReleaseDate('东京高达EXPO 20192019.10.25 广州CICF×AGF2019.10.02').releaseDate,
    '2019-10-25',
  );
  assert.equal(parseJiao6quanReleaseDate('香港C32018.2.10').releaseDate, '2018-02-10');

  // 严禁把“初版仅年份 + 再版年月”误解析成再版日期
  const yearBeforeReissue = parseJiao6quanReleaseDate('2017 再版：2020.7 再版：2022.12');
  assert.equal(yearBeforeReissue.resolved, false);
  assert.equal(yearBeforeReissue.unresolvedReason, 'YEAR_ONLY_BEFORE_REISSUE');

  // 空值、0、待定、纯年份与非法日历日期均不编造
  assert.equal(parseJiao6quanReleaseDate(null).resolved, false);
  assert.equal(parseJiao6quanReleaseDate('').resolved, false);
  assert.equal(parseJiao6quanReleaseDate('0').resolved, false);
  assert.equal(parseJiao6quanReleaseDate('待定').resolved, false);
  assert.equal(parseJiao6quanReleaseDate('2016').resolved, false);
  assert.equal(parseJiao6quanReleaseDate('2024.02.30').resolved, false);
});

test('all three catalog files and batch1-release-dates.json maintain full consistency and preserve historical dates', () => {
  const initial = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_INITIAL_CATALOG), 'utf8'));
  const finished = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_FINISHED_CATALOG), 'utf8'));
  const batch1 = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_OUTPUT_CATALOG), 'utf8'));
  const datesDataset = JSON.parse(
    readFileSync(resolve(REPO_ROOT, DEFAULT_RELEASE_DATES_FILE), 'utf8'),
  );

  // 基线 34 + 25 = 59 条 SKU 已 100% 具备合法 YYYY-MM-DD 发售日期
  assert.equal(initial.length, 34);
  assert.equal(
    initial.filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.releaseDate ?? '')).length,
    34,
  );
  assert.equal(finished.length, 25);
  assert.equal(
    finished.filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.releaseDate ?? '')).length,
    25,
  );

  // Batch 1：633/638 有发售日期，仅 5 条确无公开发售月份的非卖/早期限定留空
  assert.equal(batch1.items.length, 638);
  assert.equal(batch1.summary.releaseDateCount, 633);
  assert.equal(datesDataset.summary.unresolvedTotal, 5);
  assert.equal(datesDataset.unresolved.length, 5);

  const baselineByName = new Map([...initial, ...finished].map((item) => [item.name, item]));
  const overlaps = batch1.items.filter((item) => item.mergeAction === 'MERGE_UPDATE');
  assert.equal(overlaps.length, 19);
  for (const item of overlaps) {
    const base = baselineByName.get(item.name);
    assert.ok(base, `基线中应存在 ${item.name}`);
    assert.equal(item.releaseDate, base.releaseDate, `重叠项发售日期应与基线一致: ${item.name}`);
  }
});

test('backfill-release-dates enforces dry-run default, preserves existing non-null dates, and is 100% idempotent', async () => {
  assert.equal(parseBackfillReleaseDateArgs([]).dryRun, true);
  assert.deepEqual(parseBackfillReleaseDateArgs([]).filePaths, [...DEFAULT_CATALOG_FILES]);
  assert.equal(parseBackfillReleaseDateArgs(['--dry-run']).dryRun, true);
  assert.equal(parseBackfillReleaseDateArgs(['--apply']).dryRun, false);
  assert.throws(() => parseBackfillReleaseDateArgs(['--dry-run', '--apply']), /不能同时指定/);

  assert.equal(hasExistingReleaseDate({ releaseDate: null }), false);
  assert.equal(hasExistingReleaseDate({ releaseDate: undefined }), false);
  assert.equal(hasExistingReleaseDate({ releaseDate: new Date('2019-08-10T00:00:00.000Z') }), true);

  // parseIncomingReleaseDate 同时支持 YYYY-MM 与 YYYY-MM-DD 并校验非法日历日期
  assert.equal(parseIncomingReleaseDate('2025-09').iso, '2025-09-01');
  assert.equal(parseIncomingReleaseDate('2025-09-19').iso, '2025-09-19');
  assert.equal(parseIncomingReleaseDate(null), null);
  assert.equal(parseIncomingReleaseDate(''), null);
  assert.throws(() => parseIncomingReleaseDate('2024-02-30'), /非法日历日期/);
  assert.throws(() => parseIncomingReleaseDate('2024-13-01'), /非法 releaseDate 范围/);
  assert.throws(() => parseIncomingReleaseDate('2024/05/01'), /非法 releaseDate 格式/);

  // 构造全库 678 条模拟数据：49 条已有历史日期 + 1 条净新增已手填日期 + 628 条待回填
  const initial = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_INITIAL_CATALOG), 'utf8'));
  const finished = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_FINISHED_CATALOG), 'utf8'));
  const batch1 = JSON.parse(readFileSync(resolve(REPO_ROOT, DEFAULT_OUTPUT_CATALOG), 'utf8'));

  const mockRows = [];
  const baselineExistingCount = 49;
  const baselineAll = [...initial, ...finished];
  baselineAll.forEach((item, idx) => {
    const keepHistorical = idx < baselineExistingCount;
    mockRows.push({
      id: `base_${idx + 1}`,
      name: item.name,
      series: item.series ?? null,
      brandName: item.brandName,
      barcode: item.barcode ?? null,
      aliases: item.aliases ?? null,
      releaseDate: keepHistorical ? new Date(`${item.releaseDate}T00:00:00.000Z`) : null,
    });
  });

  const customDateKey = 'rg-01-rx-78-2-b1f2a608';
  const customDate = new Date('2010-07-25T00:00:00.000Z');
  for (const item of batch1.items) {
    if (item.mergeAction === 'MERGE_UPDATE') continue;
    mockRows.push({
      id: `net_${item.catalogKey}`,
      name: item.name,
      series: item.series ?? null,
      brandName: item.brandName,
      barcode: item.barcode ?? null,
      aliases: item.aliases ?? null,
      releaseDate: item.catalogKey === customDateKey ? customDate : null,
    });
  }

  assert.equal(mockRows.length, 678);
  const mockPrisma = createMockReleaseDatePrisma(mockRows);

  // 1. Dry-run：0 写入，计划回填 623 条（673 - 49 - 1）
  const dryRes = await executeReleaseDateBackfill({
    rootDir: REPO_ROOT,
    dryRun: true,
    prisma: mockPrisma,
  });
  assert.equal(dryRes.mode, 'dry-run');
  assert.equal(dryRes.dbTotalSkus, 678);
  assert.equal(dryRes.dbWithDateBefore, 50);
  assert.equal(dryRes.plannedBackfills, 623);
  assert.equal(dryRes.appliedBackfills, 0);
  assert.equal(dryRes.skippedAlreadyHasDate, 50);
  assert.equal(dryRes.skippedNoCatalogDate, 5);
  assert.equal(dryRes.unmatchedInDb, 0);
  assert.equal(mockPrisma._stats().updateManyCalls, 0);
  assert.equal(mockPrisma._stats().transactionCalls, 0);

  // 2. 首次 --apply：落库 623 条，绝不覆盖已有自定义日期与基线日期，不碰 PlatformListing
  const applyRes = await executeReleaseDateBackfill({
    rootDir: REPO_ROOT,
    dryRun: false,
    prisma: mockPrisma,
  });
  assert.equal(applyRes.mode, 'apply');
  assert.equal(applyRes.appliedBackfills, 623);
  assert.equal(applyRes.skippedByConcurrentGuard, 0);
  assert.equal(applyRes.projectedWithDateAfter, 673);
  assert.equal(applyRes.projectedMissingDateAfter, 5);
  assert.equal(mockPrisma._stats().transactionCalls, 1);
  assert.equal(mockPrisma._stats().totalListings, 1);
  assert.equal(
    mockPrisma._get(`net_${customDateKey}`).releaseDate.toISOString(),
    customDate.toISOString(),
  );

  // 3. 第二次 --apply：100% 幂等，0 更新、不开启新事务
  const secondRes = await executeReleaseDateBackfill({
    rootDir: REPO_ROOT,
    dryRun: false,
    prisma: mockPrisma,
  });
  assert.equal(secondRes.plannedBackfills, 0);
  assert.equal(secondRes.appliedBackfills, 0);
  assert.equal(secondRes.skippedAlreadyHasDate, 673);
  assert.equal(mockPrisma._stats().transactionCalls, 1);

  // 4. 并发防覆盖守卫：若事务前被并发写入，where releaseDate: null 守卫拦截
  const concurrentPrisma = createMockReleaseDatePrisma(
    [
      {
        id: 'sku_concurrent',
        name: batch1.items[0].name,
        series: batch1.items[0].series,
        brandName: batch1.items[0].brandName,
        barcode: null,
        aliases: batch1.items[0].aliases,
        releaseDate: null,
      },
    ],
    { simulateConcurrentFillId: 'sku_concurrent' },
  );
  const concurrentRes = await executeReleaseDateBackfill({
    rootDir: REPO_ROOT,
    dryRun: false,
    filePaths: [DEFAULT_OUTPUT_CATALOG],
    prisma: concurrentPrisma,
  });
  assert.equal(concurrentRes.plannedBackfills, 1);
  assert.equal(concurrentRes.appliedBackfills, 0);
  assert.equal(concurrentRes.skippedByConcurrentGuard, 1);
  assert.equal(
    concurrentPrisma._get('sku_concurrent').releaseDate.toISOString(),
    '2015-05-05T00:00:00.000Z',
  );
});

test('miniprogram formatReleaseDate handles YYYY-MM, YYYY-MM-DD, ISO timestamps, and invalid boundaries gracefully', () => {
  assert.equal(formatReleaseDate('2024-05-25'), '2024年05月发售');
  assert.equal(formatReleaseDate('2024-5-8'), '2024年05月发售');
  assert.equal(formatReleaseDate('2024-05'), '2024年05月发售');
  assert.equal(formatReleaseDate('2024-5'), '2024年05月发售');
  assert.equal(formatReleaseDate('2024-05-25T00:00:00.000Z'), '2024年05月发售');
  assert.equal(formatReleaseDate('  2019-08-10  '), '2019年08月发售');

  // 无数据及非法输入均返回空字符串，前端 wx:if 优雅隐藏不留白
  assert.equal(formatReleaseDate(undefined), '');
  assert.equal(formatReleaseDate(null), '');
  assert.equal(formatReleaseDate(''), '');
  assert.equal(formatReleaseDate('   '), '');
  assert.equal(formatReleaseDate('2024'), '');
  assert.equal(formatReleaseDate('2024-00-01'), '');
  assert.equal(formatReleaseDate('2024-13-01'), '');
  assert.equal(formatReleaseDate('2024-02-30'), '');
  assert.equal(formatReleaseDate('2024-05-00'), '');
  assert.equal(formatReleaseDate('2024-05-99'), '');
  assert.equal(formatReleaseDate('2024-05abc'), '');
  assert.equal(formatReleaseDate('invalid'), '');
});
