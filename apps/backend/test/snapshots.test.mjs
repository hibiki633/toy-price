import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SnapshotsService,
  buildDiscoverKeyword,
  classifySyncTier,
  isProductSyncDue,
  normalizeSnapshotDate,
  parseSyncPddTiers,
  sanitizeErrorSummary,
  selectProductsForScheduledSync,
  shouldPreserveExistingTaobaoJump,
} from '../dist/snapshots/snapshots.service.js';
import { RedisService } from '../dist/redis/redis.service.js';
import { AdaptersService } from '../dist/adapters/adapters.service.js';
import { MockAdapter } from '../dist/adapters/mock.adapter.js';
import { PddAdapter } from '../dist/adapters/pdd.adapter.js';
import { TaobaoAdapter } from '../dist/adapters/taobao.adapter.js';
import { OfferClassifyService } from '../dist/matching/offer-classify.service.js';
import { buildSearchKeyword } from '../../../scripts/discover-catalog.mjs';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

describe('SnapshotsService', () => {
  it('normalizes snapshot date using Asia/Shanghai (UTC+8) calendar date across CST midnight', () => {
    // 2026-12-21T15:59:59.999Z -> CST 2026-12-21 23:59:59.999
    const beforeMidnight = normalizeSnapshotDate(new Date('2026-12-21T15:59:59.999Z'));
    assert.equal(beforeMidnight.dateStr, '2026-12-21');
    assert.equal(beforeMidnight.dateObj.toISOString(), '2026-12-21T00:00:00.000Z');

    // 2026-12-21T16:00:00.000Z -> CST 2026-12-22 00:00:00.000（零点翻日）
    const atMidnight = normalizeSnapshotDate(new Date('2026-12-21T16:00:00.000Z'));
    assert.equal(atMidnight.dateStr, '2026-12-22');
    assert.equal(atMidnight.dateObj.toISOString(), '2026-12-22T00:00:00.000Z');

    // 2026-12-21T23:59:59.999Z -> CST 2026-12-22 07:59:59.999（不再错位到前一天）
    const earlyMorning = normalizeSnapshotDate(new Date('2026-12-21T23:59:59.999Z'));
    assert.equal(earlyMorning.dateStr, '2026-12-22');
    assert.equal(earlyMorning.dateObj.toISOString(), '2026-12-22T00:00:00.000Z');

    // 2026-12-31T16:30:00.000Z -> CST 2027-01-01 00:30:00.000（跨年边界）
    const crossYear = normalizeSnapshotDate(new Date('2026-12-31T16:30:00.000Z'));
    assert.equal(crossYear.dateStr, '2027-01-01');
    assert.equal(crossYear.dateObj.toISOString(), '2027-01-01T00:00:00.000Z');
  });

  it('builds Chinese-first discovery keywords by stripping parentheses and scales with modelCode fallback', () => {
    const cases = [
      {
        name: 'RG 1/144 ν高达（牛高达）',
        modelCode: 'RX-93',
        expected: 'RG 牛高达',
      },
      {
        name: 'PG UNLEASHED 1/60 RX-93 ν高达',
        modelCode: 'RX-93',
        expected: 'PG UNLEASHED RX-93 牛高达',
      },
      {
        name: 'PG 1/60 RX-178 高达MK-Ⅱ（泰坦斯）',
        modelCode: 'RX-178',
        expected: 'PG RX-178 高达MK-II 泰坦斯',
      },
      {
        name: 'PG 1/60 能天使高达 豪华版（GEP）',
        modelCode: 'GN-001',
        expected: 'PG 能天使高达 豪华版 GEP',
      },
      {
        name: 'PG UNLEASHED 1/60 RX-78-2 高达(星夜涂装版)',
        modelCode: 'RX-78-2',
        expected: 'PG UNLEASHED RX-78-2 高达 星夜涂装版',
      },
      {
        name: 'PG UNLEASHED 1/60 RX-78-2高达(偏光涂层版)',
        modelCode: 'RX-78-2',
        expected: 'PG UNLEASHED RX-78-2高达 偏光涂层版',
      },
      {
        name: 'RG EVA 初号机 (新·福音战士剧场版)',
        modelCode: null,
        expected: 'RG EVA 初号机 新·福音战士剧场版',
      },
      {
        name: 'PG 1/60 MBF-02+AQM/E-X01 空装强袭嫣红 + FX-550 空中霸王',
        modelCode: 'MBF-02',
        expected: 'PG 空装强袭嫣红 空中霸王',
      },
      {
        name: 'THE MONSTERS 心动马卡龙搪胶脸盲盒（单盒）',
        modelCode: 'LABUBU-MAC-01',
        expected: 'THE MONSTERS 心动马卡龙搪胶脸盲盒',
      },
      {
        name: 'PG UNLEASHED 1/60 RX-78-2 元祖高达',
        modelCode: 'RX-78-2',
        expected: 'PG UNLEASHED RX-78-2 元祖高达',
      },
      {
        name: 'SKULLPANDA 温度系列盲盒 (端盒12只)',
        modelCode: 'SP-TEMP-01',
        expected: 'SKULLPANDA 温度系列盲盒 端盒',
      },
      {
        name: 'SKULLPANDA 漫相集系列盲盒（端盒12只）',
        modelCode: 'SP-MXJ-BOX',
        expected: 'SKULLPANDA 漫相集系列盲盒 端盒',
      },
      {
        name: 'THE MONSTERS 坐坐派对搪胶毛绒盲盒（单盒）',
        modelCode: 'LABUBU-SEAT-01',
        expected: 'THE MONSTERS 坐坐派对搪胶毛绒盲盒',
      },
      {
        name: 'THE MONSTERS 坐坐派对搪胶毛绒盲盒（端盒6只）',
        modelCode: 'LABUBU-SEAT-BOX',
        expected: '坐坐派对 端盒',
      },
      {
        name: 'SKULLPANDA 温度系列盲盒（单盒）',
        modelCode: 'SP-TEMP-SINGLE',
        expected: 'SKULLPANDA 温度系列盲盒',
      },
      {
        name: '某系列盲盒（整盒12只）',
        modelCode: 'BOX-ZH-01',
        expected: '某系列盲盒 端盒',
      },
      {
        name: '某系列盲盒（整端6只）',
        modelCode: 'BOX-ZD-01',
        expected: '某系列盲盒 端盒',
      },
      {
        name: '某系列盲盒端盒（12只）',
        modelCode: 'BOX-DUP-01',
        expected: '某系列盲盒端盒',
      },
      {
        name: '某系列盲盒整盒（12只）',
        modelCode: 'BOX-DUP-02',
        expected: '某系列盲盒整盒',
      },
      {
        name: '（端盒12只）',
        modelCode: 'BOX-FALLBACK-01',
        expected: 'BOX-FALLBACK-01',
      },
      {
        name: 'MG 1/100 自由高达（含外甲（限定说明））',
        modelCode: 'ZGMF-X10A',
        expected: 'MG 自由高达',
      },
      {
        name: '（仅括号说明）',
        modelCode: '  ZGMF-X10A  ',
        expected: 'ZGMF-X10A',
      },
      {
        name: '',
        modelCode: 'ERR-001',
        expected: 'ERR-001',
      },
      {
        name: `${'万代高达'.repeat(30)}`,
        modelCode: 'LONG-01',
        expected: `${'万代高达'.repeat(25)}`,
      },
    ];

    for (const item of cases) {
      const backendKeyword = buildDiscoverKeyword(item.name, item.modelCode);
      const scriptKeyword = buildSearchKeyword(item);
      assert.equal(backendKeyword, item.expected);
      assert.equal(scriptKeyword, backendKeyword);
    }

    assert.notEqual(
      buildDiscoverKeyword('MG 1/100 自由高达 Ver.2.0', 'ZGMF-X10A'),
      buildDiscoverKeyword('MG 1/100 自由高达', 'ZGMF-X10A'),
    );

    // 148 #3: 剥离 [...] <...> & ＆ 符号并保留核心限定词，与 scripts/discover-catalog.mjs 保持一致
    const bracketCases = [
      {
        name: 'RG 1/144 艾比安高达 [特别涂层版]',
        modelCode: 'OZ-13MS',
        expected: 'RG 艾比安高达 特别涂层版',
      },
      {
        name: 'RG 1/144 RX-93 ν高达[彩色透明版]',
        modelCode: 'RX-93',
        expected: 'RG RX-93 牛高达 彩色透明版',
      },
      {
        name: 'RG 1/144 <机动战士高达SEED> 20周年纪念MS套装[金属色]',
        modelCode: null,
        expected: 'RG 机动战士高达SEED 20周年纪念MS套装 金属色',
      },
      {
        name: 'RG 1/144 拂晓高达用不知火背包＆HG宙斯魅影用连接件',
        modelCode: null,
        expected: 'RG 拂晓高达用不知火背包 HG宙斯魅影用连接件',
      },
    ];
    for (const item of bracketCases) {
      assert.equal(buildDiscoverKeyword(item.name, item.modelCode), item.expected);
      assert.equal(buildSearchKeyword(item), item.expected);
    }
  });

  it('captures lowest in-stock price per product and platform idempotently', async () => {
    const upserts = [];
    const prisma = {
      platformListing: {
        async findMany() {
          return [
            { productId: 'p1', platform: 'TAOBAO', cnyPriceCents: 19900 },
            { productId: 'p1', platform: 'TAOBAO', cnyPriceCents: 18500 },
            { productId: 'p1', platform: 'PINDUODUO', cnyPriceCents: 17900 },
          ];
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert(args) {
          upserts.push(args);
        },
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [],
      hasConfiguredAdapter: () => false,
    };

    const service = new SnapshotsService(createConfig(), prisma, redis, adapters);
    const count = await service.captureDailySnapshots(new Date('2026-12-21T08:00:00Z'));

    assert.equal(count, 2);
    assert.equal(upserts.length, 2);
    assert.equal(upserts[0].create.cnyPriceCents, 18500);
    assert.equal(upserts[1].create.cnyPriceCents, 17900);
  });

  it('syncs product listings, captures snapshots, clears cache, and updates status', async () => {
    const updatedListings = [];
    const upserts = [];
    let clearedPrefix = '';
    let lockReleased = false;

    const prisma = {
      toyProduct: {
        async findMany() {
          return [{ id: 'p1' }];
        },
      },
      platformListing: {
        async findMany(args) {
          if (args.where?.productId === 'p1') {
            return [
              {
                id: 'l1',
                productId: 'p1',
                platform: 'TAOBAO',
                externalItemId: 'tb-1',
              },
            ];
          }
          return [{ productId: 'p1', platform: 'TAOBAO', cnyPriceCents: 17500 }];
        },
        async update(args) {
          updatedListings.push(args);
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert(args) {
          upserts.push(args);
        },
      },
    };

    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {
        lockReleased = true;
      },
      async delByPrefix(prefix) {
        clearedPrefix = prefix;
        return 1;
      },
    };

    const adapters = {
      getStatus: () => [
        { platform: 'TAOBAO', configured: true },
        { platform: 'PINDUODUO', configured: false },
      ],
      hasConfiguredAdapter: () => true,
      getAdapter(platform) {
        return platform === 'TAOBAO' ? { isConfigured: true } : { isConfigured: false };
      },
      async fetchByExternalId(platform, externalItemId) {
        assert.equal(platform, 'TAOBAO');
        assert.equal(externalItemId, 'tb-1');
        return {
          platform: 'TAOBAO',
          externalItemId: 'tb-1',
          title: '最新高达报价',
          shopName: '官方店',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 17500,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: 'https://item.taobao.com/item.htm?id=tb-1',
        };
      },
    };

    const service = new SnapshotsService(
      createConfig({ SNAPSHOT_SYNC_ENABLED: 'true', SNAPSHOT_SYNC_INTERVAL_MS: '60000' }),
      prisma,
      redis,
      adapters,
    );

    const summary = await service.runScheduledSync(new Date('2026-12-21T12:00:00Z'));
    assert.equal(summary.skipped, false);
    assert.equal(summary.listingsChecked, 1);
    assert.equal(summary.listingsUpdated, 1);
    assert.equal(summary.snapshotsUpserted, 1);
    assert.equal(summary.errors, 0);
    assert.equal(updatedListings.length, 1);
    assert.equal(updatedListings[0].data.cnyPriceCents, 17500);
    assert.equal(upserts.length, 1);
    assert.equal(clearedPrefix, 'products:search:');
    assert.equal(lockReleased, true);

    const status = service.getStatus();
    assert.equal(status.enabled, true);
    assert.equal(status.intervalMs, 60000);
    assert.equal(status.lastRun?.snapshotsUpserted, 1);
  });

  it('skips execution when distributed lock is held by another instance', async () => {
    const prisma = {};
    const redis = {
      async acquireLock() {
        return false;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [],
      hasConfiguredAdapter: () => false,
    };

    const service = new SnapshotsService(createConfig(), prisma, redis, adapters);
    const summary = await service.runScheduledSync(new Date('2026-12-21T12:00:00Z'));
    assert.equal(summary.skipped, true);
  });

  it('does not overwrite a lower existing daily snapshot with a higher price', async () => {
    const upserts = [];
    const existingByKey = new Map([
      ['p1::TAOBAO', { cnyPriceCents: 18000 }],
      ['p1::PINDUODUO', { cnyPriceCents: 19500 }],
    ]);

    const prisma = {
      platformListing: {
        async findMany() {
          return [
            { productId: 'p1', platform: 'TAOBAO', cnyPriceCents: 19200 },
            { productId: 'p1', platform: 'PINDUODUO', cnyPriceCents: 17800 },
          ];
        },
      },
      priceSnapshot: {
        async findUnique(args) {
          const { productId, platform } = args.where.productId_platform_snapshotDate;
          return existingByKey.get(`${productId}::${platform}`) ?? null;
        },
        async upsert(args) {
          upserts.push(args);
        },
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [],
      hasConfiguredAdapter: () => false,
    };

    const service = new SnapshotsService(createConfig(), prisma, redis, adapters);
    const count = await service.captureDailySnapshots(new Date('2026-12-21T20:00:00Z'));

    assert.equal(count, 1);
    assert.equal(upserts.length, 1);
    assert.equal(upserts[0].where.productId_platform_snapshotDate.platform, 'PINDUODUO');
    assert.equal(upserts[0].update.cnyPriceCents, 17800);
  });

  it('does not invoke offerClassifyService when SNAPSHOT_DISCOVER_ENABLED is false', async () => {
    let discoverCalled = false;
    const prisma = {
      toyProduct: {
        async findMany() {
          return [{ id: 'p1', name: 'MG 自由高达 2.0', modelCode: 'ZGMF-X10A' }];
        },
      },
      platformListing: {
        async findMany() {
          return [];
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [{ platform: 'TAOBAO', configured: true }],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
    };
    const offerClassifyService = {
      async discoverAndClassify() {
        discoverCalled = true;
        return { matched: [], persistedCount: 0 };
      },
    };

    const service = new SnapshotsService(
      createConfig({ SNAPSHOT_DISCOVER_ENABLED: 'false' }),
      prisma,
      redis,
      adapters,
      undefined,
      offerClassifyService,
    );

    assert.equal(service.getStatus().discoverEnabled, false);
    const summary = await service.runScheduledSync(new Date('2026-12-22T08:00:00Z'));
    assert.equal(discoverCalled, false);
    assert.equal(summary.discoveredMatched, undefined);
    assert.equal(summary.discoveredPersisted, undefined);
  });

  it('discovers and classifies per product when SNAPSHOT_DISCOVER_ENABLED is true and continues on error', async () => {
    const discoverCalls = [];
    let clearedPrefix = '';
    const runDate = new Date('2026-12-22T08:00:00Z');

    const prisma = {
      toyProduct: {
        async findMany() {
          return [
            { id: 'p1', name: 'MG 1/100 自由高达 2.0（普通版）', modelCode: ' ZGMF-X10A ' },
            { id: 'p2', name: 'SKULLPANDA 温度系列盲盒（单盒）', modelCode: 'SP-TEMP-01' },
            { id: 'p2-dup', name: 'skullpanda 温度系列盲盒（普通单盒）', modelCode: 'SP-TEMP-01B' },
            { id: 'p2-box', name: 'SKULLPANDA 温度系列盲盒（端盒12只）', modelCode: 'SP-TEMP-BOX' },
            { id: 'p3', name: '（仅说明）', modelCode: 'ERR-001' },
          ];
        },
      },
      platformListing: {
        async findMany() {
          return [];
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix(prefix) {
        clearedPrefix = prefix;
        return 1;
      },
    };
    const adapters = {
      getStatus: () => [{ platform: 'TAOBAO', configured: true }],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
    };
    const offerClassifyService = {
      async discoverAndClassify(keyword, limitPerPlatform, options) {
        discoverCalls.push({ keyword, limitPerPlatform, options });
        if (keyword === 'ERR-001') {
          throw new Error('upstream discover error');
        }
        return {
          matched: [{ offer: {} }, { offer: {} }],
          persistedCount: 1,
        };
      },
    };

    const service = new SnapshotsService(
      createConfig({
        SNAPSHOT_DISCOVER_ENABLED: 'true',
        SNAPSHOT_DISCOVER_LIMIT_PER_PLATFORM: '80',
      }),
      prisma,
      redis,
      adapters,
      undefined,
      offerClassifyService,
    );

    assert.equal(service.getStatus().discoverEnabled, true);
    assert.equal(service.discoverLimitPerPlatform, 50);

    const summary = await service.runScheduledSync(runDate);
    assert.equal(summary.skipped, false);
    assert.equal(summary.discoveredMatched, 6);
    assert.equal(summary.discoveredPersisted, 3);
    assert.equal(summary.errors, 1);
    assert.equal(clearedPrefix, 'products:search:');

    assert.equal(discoverCalls.length, 4);
    assert.equal(discoverCalls[0].keyword, 'MG 自由高达 2.0');
    assert.equal(discoverCalls[1].keyword, 'SKULLPANDA 温度系列盲盒');
    assert.equal(discoverCalls[2].keyword, 'SKULLPANDA 温度系列盲盒 端盒');
    assert.equal(discoverCalls[3].keyword, 'ERR-001');
    for (const call of discoverCalls) {
      assert.equal(call.limitPerPlatform, 50);
      assert.deepEqual(call.options, {
        dryRun: false,
        writeSnapshots: false,
        now: runDate,
      });
    }
  });

  it('preserves existing Taobao promotion jump info during syncProductListings when refreshed offer downgrades or lacks valid jump', async () => {
    const updateCalls = [];
    const listings = [
      {
        id: 'tb-promo-keep-detail',
        productId: 'p1',
        platform: 'TAOBAO',
        externalItemId: '10001',
        jumpType: 'H5_LINK',
        jumpPayload: 'https://s.click.taobao.com/promo-10001',
      },
      {
        id: 'tb-copy-keep-empty',
        productId: 'p1',
        platform: 'TAOBAO',
        externalItemId: 'open_10002',
        jumpType: 'COPY_CODE',
        jumpPayload: '￥ValidTKL10002￥',
      },
      {
        id: 'tb-promo-upgrade',
        productId: 'p1',
        platform: 'TAOBAO',
        externalItemId: '10003',
        jumpType: 'H5_LINK',
        jumpPayload: 'https://s.click.taobao.com/old-10003',
      },
      {
        id: 'tb-empty-backfill',
        productId: 'p1',
        platform: 'TAOBAO',
        externalItemId: '10004',
        jumpType: 'H5_LINK',
        jumpPayload: '',
      },
      {
        id: 'tb-legacy-bare-copy-repair',
        productId: 'p1',
        platform: 'TAOBAO',
        externalItemId: '10005',
        jumpType: 'COPY_CODE',
        jumpPayload: '10005',
      },
      {
        id: 'tb-promo-tracked-detail-update',
        productId: 'p1',
        platform: 'TAOBAO',
        externalItemId: '10006',
        jumpType: 'H5_LINK',
        jumpPayload: 'https://s.click.taobao.com/old-10006',
      },
      {
        id: 'pdd-normal',
        productId: 'p1',
        platform: 'PINDUODUO',
        externalItemId: 'Y9pdd1',
        jumpType: 'MINI_PROGRAM',
        jumpPayload: 'pages/goods/detail?goods_sign=old',
      },
    ];

    const refreshedById = new Map([
      [
        '10001',
        {
          platform: 'TAOBAO',
          externalItemId: '10001',
          title: '更新标题 10001',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 15900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: 'https://item.taobao.com/item.htm?id=10001',
        },
      ],
      [
        'open_10002',
        {
          platform: 'TAOBAO',
          externalItemId: 'open_10002',
          title: '更新标题 10002',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 16900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: '',
        },
      ],
      [
        '10003',
        {
          platform: 'TAOBAO',
          externalItemId: '10003',
          title: '更新标题 10003',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 17900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: 'https://uland.taobao.com/coupon/edetail?e=newpromo',
        },
      ],
      [
        '10004',
        {
          platform: 'TAOBAO',
          externalItemId: '10004',
          title: '补齐链接 10004',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 18900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: 'https://item.taobao.com/item.htm?id=10004',
        },
      ],
      [
        '10005',
        {
          platform: 'TAOBAO',
          externalItemId: '10005',
          title: '修复旧裸ID 10005',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 19900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: 'https://item.taobao.com/item.htm?id=10005',
        },
      ],
      [
        '10006',
        {
          platform: 'TAOBAO',
          externalItemId: '10006',
          title: '带追踪参数深链 10006',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 20900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: 'https://detail.tmall.com/item.htm?id=10006&union_lens=track-xyz',
        },
      ],
      [
        'Y9pdd1',
        {
          platform: 'PINDUODUO',
          externalItemId: 'Y9pdd1',
          title: '拼多多刷新',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 9900,
          inStock: true,
          jumpType: 'MINI_PROGRAM',
          jumpPayload: 'pages/goods/detail?goods_sign=Y9pdd1',
        },
      ],
    ]);

    const prisma = {
      platformListing: {
        async findMany() {
          return listings;
        },
        async update(args) {
          updateCalls.push(args);
        },
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
      async fetchByExternalId(_platform, externalItemId) {
        return refreshedById.get(externalItemId) ?? null;
      },
    };

    const service = new SnapshotsService(createConfig(), prisma, redis, adapters);
    const result = await service.syncProductListings('p1');

    assert.deepEqual(result, { checked: 7, updated: 7, errors: 0 });
    const byId = new Map(updateCalls.map((call) => [call.where.id, call.data]));

    // 1. 普通 item.taobao.com 详情页不覆盖既有推广链，但价格与标题照常刷新
    assert.equal(byId.get('tb-promo-keep-detail').cnyPriceCents, 15900);
    assert.equal('jumpType' in byId.get('tb-promo-keep-detail'), false);
    assert.equal('jumpPayload' in byId.get('tb-promo-keep-detail'), false);

    // 2. 空跳转不覆盖既有有效淘口令
    assert.equal(byId.get('tb-copy-keep-empty').cnyPriceCents, 16900);
    assert.equal('jumpType' in byId.get('tb-copy-keep-empty'), false);
    assert.equal('jumpPayload' in byId.get('tb-copy-keep-empty'), false);

    // 3. 新推广链允许更新替换旧推广链
    assert.equal(byId.get('tb-promo-upgrade').jumpType, 'H5_LINK');
    assert.equal(
      byId.get('tb-promo-upgrade').jumpPayload,
      'https://uland.taobao.com/coupon/edetail?e=newpromo',
    );

    // 4. 库内空跳转允许用新详情链接补齐
    assert.equal(byId.get('tb-empty-backfill').jumpType, 'H5_LINK');
    assert.equal(
      byId.get('tb-empty-backfill').jumpPayload,
      'https://item.taobao.com/item.htm?id=10004',
    );

    // 5. 历史遗留裸数字 COPY_CODE 不被误保护，允许修复为合法 H5_LINK
    assert.equal(byId.get('tb-legacy-bare-copy-repair').jumpType, 'H5_LINK');
    assert.equal(
      byId.get('tb-legacy-bare-copy-repair').jumpPayload,
      'https://item.taobao.com/item.htm?id=10005',
    );

    // 6. 非白名单详情页（即便带 union_lens 参数）不得降级覆盖既有 s.click 推广链
    assert.equal(byId.get('tb-promo-tracked-detail-update').cnyPriceCents, 20900);
    assert.equal('jumpType' in byId.get('tb-promo-tracked-detail-update'), false);
    assert.equal('jumpPayload' in byId.get('tb-promo-tracked-detail-update'), false);

    // 7. 拼多多不受淘宝逻辑影响
    assert.equal(byId.get('pdd-normal').jumpPayload, 'pages/goods/detail?goods_sign=Y9pdd1');

    // 直接断言辅助函数对普通详情页、空跳转回退及非白名单短链的保护逻辑
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: 'https://s.click.taobao.com/promo' },
        { jumpType: 'H5_LINK', jumpPayload: 'https://detail.tmall.com/item.htm?id=123' },
      ),
      true,
    );
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: 'https://item.taobao.com/item.htm?id=123' },
        { jumpType: 'H5_LINK', jumpPayload: '' },
      ),
      true,
    );
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: '' },
        { jumpType: 'H5_LINK', jumpPayload: '' },
      ),
      false,
    );
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: 'https://s.click.taobao.com/promo' },
        { jumpType: 'H5_LINK', jumpPayload: 'https://m.tb.cn/h.demo?r=item.taobao.com' },
      ),
      true,
    );
  });

  it('preserves valid Taobao promo links and COPY_CODE against uland /item/edetail and simba links while upgrading /item/edetail to s.click', async () => {
    const itemEdetailUrl =
      'https://uland.taobao.com/item/edetail?id=yDYkpqncRt2KoPkbkBizQ8tvtA-4V446A3bf9kx5nbbvTOz';
    const simbaUrl = 'https://click.mz.simba.taobao.com/cc_im?p=123&s=456';
    const sClickUrl = 'https://s.click.taobao.com/t?e=valid-promo-token';
    const couponEdetailUrl = 'https://uland.taobao.com/coupon/edetail?e=valid-coupon-token';

    // 1. 库内为 s.click 或 uland/coupon/edetail 时，刷新返回 uland/item/edetail 或 simba 均保留既有推广链
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: sClickUrl },
        { jumpType: 'H5_LINK', jumpPayload: itemEdetailUrl },
      ),
      true,
    );
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: couponEdetailUrl },
        { jumpType: 'H5_LINK', jumpPayload: itemEdetailUrl },
      ),
      true,
    );
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: sClickUrl },
        { jumpType: 'H5_LINK', jumpPayload: simbaUrl },
      ),
      true,
    );
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: couponEdetailUrl },
        { jumpType: 'H5_LINK', jumpPayload: simbaUrl },
      ),
      true,
    );

    // 2. 库内为有效 COPY_CODE 时，刷新返回 uland/item/edetail 保留原淘口令
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'COPY_CODE', jumpPayload: '￥ValidTKL999￥' },
        { jumpType: 'H5_LINK', jumpPayload: itemEdetailUrl },
      ),
      true,
    );

    // 3. 库内为 uland/item/edetail 时，刷新返回合法 s.click 或 coupon/edetail 推广链允许干净升级覆盖
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: itemEdetailUrl },
        { jumpType: 'H5_LINK', jumpPayload: sClickUrl },
      ),
      false,
    );
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: itemEdetailUrl },
        { jumpType: 'H5_LINK', jumpPayload: couponEdetailUrl },
      ),
      false,
    );

    // 4. 库内为 uland/item/edetail 时，刷新返回空跳转仍保留原跳转不置空
    assert.equal(
      shouldPreserveExistingTaobaoJump(
        { jumpType: 'H5_LINK', jumpPayload: itemEdetailUrl },
        { jumpType: 'H5_LINK', jumpPayload: '' },
      ),
      true,
    );

    // 5. syncProductListings 端到端路径验证：保留既有推广链/淘口令且正常升级 /item/edetail
    const updateCalls = [];
    const listings = [
      {
        id: 'tb-sclick-keep-against-edetail',
        productId: 'p-promo',
        platform: 'TAOBAO',
        externalItemId: 'tb-dyn-1',
        jumpType: 'H5_LINK',
        jumpPayload: sClickUrl,
      },
      {
        id: 'tb-coupon-keep-against-simba',
        productId: 'p-promo',
        platform: 'TAOBAO',
        externalItemId: 'tb-dyn-2',
        jumpType: 'H5_LINK',
        jumpPayload: couponEdetailUrl,
      },
      {
        id: 'tb-copy-keep-against-edetail',
        productId: 'p-promo',
        platform: 'TAOBAO',
        externalItemId: 'tb-dyn-3',
        jumpType: 'COPY_CODE',
        jumpPayload: '￥KeepMe888￥',
      },
      {
        id: 'tb-edetail-upgrade-to-sclick',
        productId: 'p-promo',
        platform: 'TAOBAO',
        externalItemId: 'tb-dyn-4',
        jumpType: 'H5_LINK',
        jumpPayload: itemEdetailUrl,
      },
    ];
    const refreshedById = new Map([
      [
        'tb-dyn-1',
        {
          platform: 'TAOBAO',
          externalItemId: 'tb-dyn-1',
          title: '刷新价格1',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 19900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: itemEdetailUrl,
        },
      ],
      [
        'tb-dyn-2',
        {
          platform: 'TAOBAO',
          externalItemId: 'tb-dyn-2',
          title: '刷新价格2',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 20900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: simbaUrl,
        },
      ],
      [
        'tb-dyn-3',
        {
          platform: 'TAOBAO',
          externalItemId: 'tb-dyn-3',
          title: '刷新价格3',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 21900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: itemEdetailUrl,
        },
      ],
      [
        'tb-dyn-4',
        {
          platform: 'TAOBAO',
          externalItemId: 'tb-dyn-4',
          title: '升级推广链4',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 22900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: sClickUrl,
        },
      ],
    ]);

    const prisma = {
      platformListing: {
        async findMany() {
          return listings;
        },
        async update(args) {
          updateCalls.push(args);
        },
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
      async fetchByExternalId(_platform, externalItemId) {
        return refreshedById.get(externalItemId) ?? null;
      },
    };

    const service = new SnapshotsService(createConfig(), prisma, redis, adapters);
    const result = await service.syncProductListings('p-promo');

    assert.deepEqual(result, { checked: 4, updated: 4, errors: 0 });
    const byId = new Map(updateCalls.map((call) => [call.where.id, call.data]));

    assert.equal(byId.get('tb-sclick-keep-against-edetail').cnyPriceCents, 19900);
    assert.equal('jumpType' in byId.get('tb-sclick-keep-against-edetail'), false);
    assert.equal('jumpPayload' in byId.get('tb-sclick-keep-against-edetail'), false);

    assert.equal(byId.get('tb-coupon-keep-against-simba').cnyPriceCents, 20900);
    assert.equal('jumpType' in byId.get('tb-coupon-keep-against-simba'), false);
    assert.equal('jumpPayload' in byId.get('tb-coupon-keep-against-simba'), false);

    assert.equal(byId.get('tb-copy-keep-against-edetail').cnyPriceCents, 21900);
    assert.equal('jumpType' in byId.get('tb-copy-keep-against-edetail'), false);
    assert.equal('jumpPayload' in byId.get('tb-copy-keep-against-edetail'), false);

    assert.equal(byId.get('tb-edetail-upgrade-to-sclick').cnyPriceCents, 22900);
    assert.equal(byId.get('tb-edetail-upgrade-to-sclick').jumpType, 'H5_LINK');
    assert.equal(byId.get('tb-edetail-upgrade-to-sclick').jumpPayload, sClickUrl);
  });

  it('sanitizes error summaries to strip secrets, tokens, URL credentials, and env values without mangling business IDs', () => {
    const rawError = new Error(
      [
        'HTTP 401 from https://admin:SuperPass99@gw.api.taobao.com/router?app_key=KEY123&app_secret=TOP_SECRET_ABC&sign=DEADBEAF&goods_sign=Y9pdd123',
        'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.payload',
        'TAOBAO_APP_SECRET=env-tb-secret-val',
        'PDD_CLIENT_SECRET="env-pdd-secret-val"',
        'x-admin-token: my-admin-secret-token',
        '{"access_token":"tok_secret_777"}',
        'key=sk-live1234567890abcdef',
      ].join('\n'),
    );

    const summary = sanitizeErrorSummary(rawError, 500);
    assert.equal(summary.includes('\n'), false);
    assert.equal(summary.includes('SuperPass99'), false);
    assert.equal(summary.includes('KEY123'), false);
    assert.equal(summary.includes('TOP_SECRET_ABC'), false);
    assert.equal(summary.includes('DEADBEAF'), false);
    assert.equal(summary.includes('eyJhbGciOiJIUzI1NiJ9'), false);
    assert.equal(summary.includes('env-tb-secret-val'), false);
    assert.equal(summary.includes('env-pdd-secret-val'), false);
    assert.equal(summary.includes('my-admin-secret-token'), false);
    assert.equal(summary.includes('tok_secret_777'), false);
    assert.equal(summary.includes('sk-live1234567890abcdef'), false);
    // 普通业务标识 goods_sign 不应被误脱敏
    assert.equal(summary.includes('goods_sign=Y9pdd123'), true);
    assert.equal(summary.includes('[REDACTED]'), true);

    // 截断与空错误兜底
    const truncated = sanitizeErrorSummary(new Error('a'.repeat(300)), 50);
    assert.equal(truncated.length, 50);
    assert.equal(truncated.endsWith('...'), true);
    assert.equal(sanitizeErrorSummary('   '), 'unknown error');
  });

  it('isolates single-platform failures so other platforms complete and accumulates per-platform/stage metrics', async () => {
    const updatedListings = [];
    const upserts = [];
    const prisma = {
      toyProduct: {
        async findMany() {
          return [
            {
              id: 'p1',
              name: 'RG 牛高达',
              modelCode: 'RX-93',
              listings: [
                { inStock: true, lastSyncedAt: null },
                { inStock: true, lastSyncedAt: null },
              ],
            },
          ];
        },
      },
      platformListing: {
        async findMany(args) {
          if (args.where?.productId === 'p1') {
            return [
              {
                id: 'l-tb',
                productId: 'p1',
                platform: 'TAOBAO',
                externalItemId: 'tb-fail-1',
              },
              {
                id: 'l-pdd',
                productId: 'p1',
                platform: 'PINDUODUO',
                externalItemId: 'pdd-ok-1',
              },
            ];
          }
          return [{ productId: 'p1', platform: 'PINDUODUO', cnyPriceCents: 16800 }];
        },
        async update(args) {
          updatedListings.push(args);
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert(args) {
          upserts.push(args);
        },
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 1;
      },
    };
    const adapters = {
      getStatus: () => [
        { platform: 'TAOBAO', configured: true },
        { platform: 'PINDUODUO', configured: true },
      ],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
      async fetchByExternalId(platform, externalItemId) {
        if (platform === 'TAOBAO') {
          throw new Error(
            'taobao timeout app_secret=LEAK_TB_SECRET_999 Authorization: Bearer secret-jwt-token',
          );
        }
        return {
          platform: 'PINDUODUO',
          externalItemId,
          title: '拼多多正常报价',
          shopName: '模玩优选',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 16800,
          inStock: true,
          jumpType: 'MINI_PROGRAM',
          jumpPayload: 'pages/goods/detail?goods_sign=pdd-ok-1',
        };
      },
    };

    const service = new SnapshotsService(
      createConfig({ SNAPSHOT_RUN_FAILURE_RATE_ALERT_THRESHOLD: '0.8' }),
      prisma,
      redis,
      adapters,
    );

    const summary = await service.runScheduledSync(new Date('2026-12-23T10:00:00Z'));
    assert.equal(summary.skipped, false);
    assert.equal(summary.listingsChecked, 2);
    assert.equal(summary.listingsUpdated, 1);
    assert.equal(summary.snapshotsUpserted, 1);
    assert.equal(summary.errors, 1);
    assert.equal(summary.failureRate, 0.5);
    assert.equal(summary.failureBreakdown?.byPlatform?.TAOBAO, 1);
    assert.equal(summary.failureBreakdown?.byPlatform?.PINDUODUO, undefined);
    assert.equal(summary.failureBreakdown?.byStage?.sync_listings, 1);
    assert.equal(updatedListings.length, 1);
    assert.equal(updatedListings[0].where.id, 'l-pdd');
    assert.equal(upserts.length, 1);

    const status = service.getStatus();
    assert.equal(status.lastSuccessAt, null);
    assert.ok(status.lastFailureAt);
    assert.equal(status.consecutiveFailures, 1);
    assert.equal(status.health.status, 'degraded');
    assert.equal(status.health.totalRuns, 1);
    assert.equal(status.health.totalFailedRuns, 1);
    assert.equal(status.health.lastError?.includes('LEAK_TB_SECRET_999'), false);
    assert.equal(status.health.lastError?.includes('secret-jwt-token'), false);
    assert.equal(status.health.lastError?.includes('[REDACTED]'), true);

    assert.equal(status.failures.byPlatform.TAOBAO.totalChecks, 1);
    assert.equal(status.failures.byPlatform.TAOBAO.totalFailures, 1);
    assert.equal(status.failures.byPlatform.TAOBAO.consecutiveFailures, 1);
    assert.ok(status.failures.byPlatform.TAOBAO.lastFailureAt);
    assert.equal(
      status.failures.byPlatform.TAOBAO.lastError?.includes('LEAK_TB_SECRET_999'),
      false,
    );
    assert.equal(status.failures.byPlatform.PINDUODUO.totalChecks, 1);
    assert.equal(status.failures.byPlatform.PINDUODUO.totalFailures, 0);
    assert.equal(status.failures.byPlatform.PINDUODUO.consecutiveFailures, 0);
    assert.ok(status.failures.byPlatform.PINDUODUO.lastSuccessAt);
    assert.equal(status.failures.byStage.sync_listings.totalFailures, 1);
  });

  it('resets consecutive failure counters and records lastSuccessAt after a clean recovery sync', async () => {
    let shouldFail = true;
    const prisma = {
      toyProduct: {
        async findMany() {
          return [{ id: 'p1', name: 'MG 自由高达', modelCode: 'ZGMF-X10A' }];
        },
      },
      platformListing: {
        async findMany(args) {
          if (args.where?.productId === 'p1') {
            return [
              {
                id: 'l1',
                productId: 'p1',
                platform: 'TAOBAO',
                externalItemId: 'tb-1',
              },
            ];
          }
          return [{ productId: 'p1', platform: 'TAOBAO', cnyPriceCents: 19900 }];
        },
        async update() {},
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 1;
      },
    };
    const adapters = {
      getStatus: () => [{ platform: 'TAOBAO', configured: true }],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
      async fetchByExternalId(_platform, externalItemId) {
        if (shouldFail) {
          throw new Error('temporary network reset');
        }
        return {
          platform: 'TAOBAO',
          externalItemId,
          title: '恢复后的报价',
          shopName: '官方店',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 19900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: 'https://s.click.taobao.com/recover-1',
        };
      },
    };

    const service = new SnapshotsService(createConfig(), prisma, redis, adapters);

    // 初始空闲态校验（向后兼容旧字段 + 新增健康字段）
    const initialStatus = service.getStatus();
    assert.equal(initialStatus.enabled, false);
    assert.equal(initialStatus.discoverEnabled, false);
    assert.equal(typeof initialStatus.intervalMs, 'number');
    assert.equal(initialStatus.isRunning, false);
    assert.deepEqual(initialStatus.adapters, [{ platform: 'TAOBAO', configured: true }]);
    assert.equal(initialStatus.lastRun, null);
    assert.equal(initialStatus.lastSuccessAt, null);
    assert.equal(initialStatus.lastFailureAt, null);
    assert.equal(initialStatus.consecutiveFailures, 0);
    assert.equal(initialStatus.health.status, 'idle');

    // 第 1 轮失败
    await service.runScheduledSync(new Date('2026-12-23T08:00:00Z'));
    const failedStatus = service.getStatus();
    assert.equal(failedStatus.consecutiveFailures, 1);
    assert.equal(failedStatus.lastSuccessAt, null);
    assert.ok(failedStatus.lastFailureAt);
    assert.equal(failedStatus.failures.byPlatform.TAOBAO.consecutiveFailures, 1);

    // 第 2 轮恢复成功
    shouldFail = false;
    const recoveredSummary = await service.runScheduledSync(new Date('2026-12-23T09:00:00Z'));
    assert.equal(recoveredSummary.errors, 0);
    assert.equal(recoveredSummary.failureRate, 0);

    const recoveredStatus = service.getStatus();
    assert.equal(recoveredStatus.consecutiveFailures, 0);
    assert.ok(recoveredStatus.lastSuccessAt);
    assert.equal(recoveredStatus.lastFailureAt, failedStatus.lastFailureAt);
    assert.equal(recoveredStatus.health.status, 'healthy');
    assert.equal(recoveredStatus.health.lastSuccessAt, recoveredStatus.lastSuccessAt);
    assert.equal(recoveredStatus.health.totalRuns, 2);
    assert.equal(recoveredStatus.health.totalFailedRuns, 1);
    assert.equal(recoveredStatus.health.lastRunStats?.errors, 0);
    assert.equal(recoveredStatus.health.lastRunStats?.listingsUpdated, 1);
    assert.equal(recoveredStatus.failures.byPlatform.TAOBAO.consecutiveFailures, 0);
    assert.equal(recoveredStatus.failures.byPlatform.TAOBAO.totalFailures, 1);
    assert.ok(recoveredStatus.failures.byPlatform.TAOBAO.lastSuccessAt);
    assert.equal(recoveredStatus.failures.byStage.sync_listings.consecutiveFailures, 0);

    // 返回值应为防御性拷贝，修改返回对象不影响内部状态
    recoveredStatus.failures.byPlatform.TAOBAO.consecutiveFailures = 99;
    assert.equal(service.getStatus().failures.byPlatform.TAOBAO.consecutiveFailures, 0);
  });

  it('emits structured alert logs when platform consecutive failures or run failure rate reach threshold', async () => {
    const warnLogs = [];
    const errorLogs = [];

    const prisma = {
      toyProduct: {
        async findMany() {
          return [
            {
              id: 'p-alert',
              name: 'LABUBU 盲盒',
              modelCode: 'LB-01',
              listings: [
                { inStock: true, lastSyncedAt: null },
                { inStock: true, lastSyncedAt: null },
                { inStock: true, lastSyncedAt: null },
                { inStock: true, lastSyncedAt: null },
              ],
            },
          ];
        },
      },
      platformListing: {
        async findMany(args) {
          if (args.where?.productId === 'p-alert') {
            return [
              { id: 'l1', productId: 'p-alert', platform: 'TAOBAO', externalItemId: 'tb-e1' },
              { id: 'l2', productId: 'p-alert', platform: 'TAOBAO', externalItemId: 'tb-e2' },
              { id: 'l3', productId: 'p-alert', platform: 'TAOBAO', externalItemId: 'tb-e3' },
              { id: 'l4', productId: 'p-alert', platform: 'PINDUODUO', externalItemId: 'pdd-ok' },
            ];
          }
          return [{ productId: 'p-alert', platform: 'PINDUODUO', cnyPriceCents: 9900 }];
        },
        async update() {},
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 1;
      },
    };
    const adapters = {
      getStatus: () => [
        { platform: 'TAOBAO', configured: true },
        { platform: 'PINDUODUO', configured: true },
      ],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
      async fetchByExternalId(platform, externalItemId) {
        if (platform === 'TAOBAO') {
          throw new Error(
            `rate limit 429 client_secret=NEVER_LOG_SECRET externalItemId=${externalItemId}`,
          );
        }
        return {
          platform: 'PINDUODUO',
          externalItemId,
          title: '拼多多正常商品',
          shopName: '潮玩店',
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 9900,
          inStock: true,
          jumpType: 'MINI_PROGRAM',
          jumpPayload: 'pages/goods/detail?goods_sign=pdd-ok',
        };
      },
    };

    const service = new SnapshotsService(
      createConfig({
        SNAPSHOT_PLATFORM_FAILURE_ALERT_THRESHOLD: '3',
        SNAPSHOT_RUN_FAILURE_RATE_ALERT_THRESHOLD: '0.5',
      }),
      prisma,
      redis,
      adapters,
    );

    // 捕获服务内部 logger 的 warn / error 输出
    service.logger.warn = (msg) => {
      warnLogs.push(String(msg));
    };
    service.logger.error = (msg) => {
      errorLogs.push(String(msg));
    };

    const summary = await service.runScheduledSync(new Date('2026-12-23T11:00:00Z'));
    assert.equal(summary.listingsChecked, 4);
    assert.equal(summary.listingsUpdated, 1);
    assert.equal(summary.errors, 3);
    assert.equal(summary.failureRate, 0.75);

    const status = service.getStatus();
    assert.equal(status.health.status, 'unhealthy');
    assert.equal(status.failures.byPlatform.TAOBAO.consecutiveFailures, 3);

    // 单平台连续失败达到阈值（3）触发结构化 error 告警日志，附带平台、商品、阶段、耗时且脱敏
    const platformAlerts = errorLogs.filter((line) =>
      line.includes('[SNAPSHOT_ALERT] type=platform_consecutive_failures'),
    );
    assert.equal(platformAlerts.length, 1);
    assert.equal(platformAlerts[0].includes('platform=TAOBAO'), true);
    assert.equal(platformAlerts[0].includes('productId=p-alert'), true);
    assert.equal(platformAlerts[0].includes('stage=sync_listings'), true);
    assert.match(platformAlerts[0], /durationMs=\d+/);
    assert.equal(platformAlerts[0].includes('consecutiveFailures=3'), true);
    assert.equal(platformAlerts[0].includes('NEVER_LOG_SECRET'), false);

    // 整轮失败率 0.75 >= 0.5 触发结构化失败率告警日志（0.5 <= 0.75 < 0.8 且 consecutiveFailures=1 < 3 时为 warn）
    const rateAlerts = [...warnLogs, ...errorLogs].filter((line) =>
      line.includes('[SNAPSHOT_ALERT] type=run_failure_rate_high'),
    );
    assert.equal(rateAlerts.length, 1);
    assert.equal(rateAlerts[0].includes('platforms=TAOBAO'), true);
    assert.equal(rateAlerts[0].includes('stage=sync_listings'), true);
    assert.equal(rateAlerts[0].includes('failureRate=0.75'), true);
    assert.match(rateAlerts[0], /durationMs=\d+/);

    // 确保所有告警与警告日志均不包含敏感密钥
    for (const logLine of [...warnLogs, ...errorLogs]) {
      assert.equal(logLine.includes('NEVER_LOG_SECRET'), false);
    }
  });

  it('degrades gracefully when cache invalidation or price alerts fail after snapshots are captured', async () => {
    const warnLogs = [];
    const prisma = {
      platformListing: {
        async findMany() {
          return [{ productId: 'p1', platform: 'TAOBAO', cnyPriceCents: 15000 }];
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        throw new Error('redis://:RedisSecretPass@127.0.0.1:6379 ECONNRESET');
      },
    };
    const adapters = {
      getStatus: () => [],
      hasConfiguredAdapter: () => false,
    };
    const priceAlerts = {
      async evaluateAndNotify() {
        throw new Error('wechat api failed access_token=WX_SECRET_TOKEN_123');
      },
    };

    const service = new SnapshotsService(createConfig(), prisma, redis, adapters, priceAlerts);
    service.logger.warn = (msg) => {
      warnLogs.push(String(msg));
    };

    const summary = await service.runScheduledSync(new Date('2026-12-23T12:00:00Z'));
    assert.equal(summary.skipped, false);
    assert.equal(summary.snapshotsUpserted, 1);
    assert.equal(summary.errors, 2);
    assert.equal(summary.failureBreakdown?.byStage?.cache_invalidation, 1);
    assert.equal(summary.failureBreakdown?.byStage?.price_alerts, 1);

    const status = service.getStatus();
    assert.equal(status.failures.byStage.cache_invalidation.totalFailures, 1);
    assert.equal(
      status.failures.byStage.cache_invalidation.lastError?.includes('RedisSecretPass'),
      false,
    );
    assert.equal(status.failures.byStage.price_alerts.totalFailures, 1);
    assert.equal(
      status.failures.byStage.price_alerts.lastError?.includes('WX_SECRET_TOKEN_123'),
      false,
    );
    assert.equal(
      warnLogs.some((line) => line.includes('stage=cache_invalidation')),
      true,
    );
    assert.equal(
      warnLogs.some((line) => line.includes('stage=price_alerts')),
      true,
    );
  });

  it('tracks discover report.byPlatform failures in /snapshots/status without changing response schema', async () => {
    const prisma = {
      toyProduct: {
        async findMany() {
          return [{ id: 'p1', name: 'MG 自由高达 2.0', modelCode: 'ZGMF-X10A' }];
        },
      },
      platformListing: {
        async findMany() {
          return [];
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [
        { platform: 'TAOBAO', configured: true },
        { platform: 'PINDUODUO', configured: true },
      ],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
    };
    const offerClassifyService = {
      async discoverAndClassify() {
        return {
          totalInput: 5,
          matched: [],
          ambiguous: [],
          unmatched: [],
          rejected: [],
          persistedCount: 0,
          snapshotsUpserted: 0,
          warnings: [],
          byPlatform: {
            TAOBAO: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 5,
              durationMs: 80,
              retryCount: 0,
            },
            PINDUODUO: {
              platform: 'PINDUODUO',
              status: 'error',
              rawCount: 0,
              durationMs: 250,
              retryCount: 2,
              errorCode: 'RATE_LIMIT',
              errorMessage: 'rate limit client_secret=SHOULD_NOT_LEAK',
            },
          },
        };
      },
    };

    const service = new SnapshotsService(
      createConfig({ SNAPSHOT_DISCOVER_ENABLED: 'true' }),
      prisma,
      redis,
      adapters,
      undefined,
      offerClassifyService,
    );

    const summary = await service.runScheduledSync(new Date('2026-12-24T08:00:00Z'));
    assert.equal(summary.failureBreakdown?.byPlatform?.PINDUODUO, 1);
    assert.equal(summary.failureBreakdown?.byPlatform?.TAOBAO, undefined);

    const status = service.getStatus();
    assert.equal(status.failures.byPlatform.TAOBAO.totalChecks, 1);
    assert.equal(status.failures.byPlatform.TAOBAO.totalFailures, 0);
    assert.equal(status.failures.byPlatform.PINDUODUO.totalChecks, 1);
    assert.equal(status.failures.byPlatform.PINDUODUO.totalFailures, 1);
    assert.equal(status.failures.byPlatform.PINDUODUO.consecutiveFailures, 1);
    assert.equal(
      status.failures.byPlatform.PINDUODUO.lastError?.includes('SHOULD_NOT_LEAK'),
      false,
    );
  });

  it('classifies HOT/WARM/COLD tiers from alerts, favorites, and in-stock offers and clamps scheduling env config', () => {
    // HOT: active PriceAlert 或 Favorite 任一存在即视为高优先级（即使当前无报价）
    assert.equal(
      classifySyncTier({ activeAlertCount: 1, favoriteCount: 0, inStockListingCount: 0 }),
      'HOT',
    );
    assert.equal(
      classifySyncTier({ activeAlertCount: 0, favoriteCount: 2, inStockListingCount: 0 }),
      'HOT',
    );
    assert.equal(
      classifySyncTier({ activeAlertCount: 1, favoriteCount: 1, inStockListingCount: 3 }),
      'HOT',
    );
    // WARM: 非 HOT 且存在 >= 1 条在售报价
    assert.equal(
      classifySyncTier({ activeAlertCount: 0, favoriteCount: 0, inStockListingCount: 1 }),
      'WARM',
    );
    // COLD: 零在售报价且无活跃提醒/收藏
    assert.equal(
      classifySyncTier({ activeAlertCount: 0, favoriteCount: 0, inStockListingCount: 0 }),
      'COLD',
    );

    // SYNC_PDD_TIERS 解析与安全回退
    assert.deepEqual(parseSyncPddTiers(undefined), ['HOT', 'WARM']);
    assert.deepEqual(parseSyncPddTiers(''), ['HOT', 'WARM']);
    assert.deepEqual(parseSyncPddTiers('NONE'), []);
    assert.deepEqual(parseSyncPddTiers('none'), []);
    assert.deepEqual(parseSyncPddTiers('cold, hot, hot, invalid'), ['HOT', 'COLD']);
    assert.deepEqual(parseSyncPddTiers('INVALID_ONLY'), ['HOT', 'WARM']);

    const prisma = {};
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [],
      hasConfiguredAdapter: () => false,
    };

    // 默认策略
    const defaultService = new SnapshotsService(createConfig(), prisma, redis, adapters);
    assert.deepEqual(defaultService.getSchedulingPolicy(), {
      intervalsHours: { HOT: 6, WARM: 24, COLD: 72 },
      batchMaxProducts: 50,
      pddTiers: ['HOT', 'WARM'],
    });

    // 越界夹紧与非法值回退
    const clampedService = new SnapshotsService(
      createConfig({
        SYNC_TIER_HOT_INTERVAL_HOURS: '0',
        SYNC_TIER_WARM_INTERVAL_HOURS: '999',
        SYNC_TIER_COLD_INTERVAL_HOURS: 'not-a-number',
        SYNC_BATCH_MAX_PRODUCTS: '1000',
        SYNC_PDD_TIERS: 'HOT',
      }),
      prisma,
      redis,
      adapters,
    );
    assert.deepEqual(clampedService.getSchedulingPolicy(), {
      intervalsHours: { HOT: 1, WARM: 336, COLD: 72 },
      batchMaxProducts: 500,
      pddTiers: ['HOT'],
    });
  });

  it('filters due/not-due products with injectable clock and enforces HOT > WARM > COLD oldest-first ordering with batch cap', async () => {
    let clockMs = Date.parse('2026-12-24T12:00:00Z');
    const hoursAgo = (hours) => new Date(clockMs - hours * 3_600_000);
    const intervals = { HOT: 6, WARM: 24, COLD: 72 };

    // 边界判定：未同步必到期；差 1ms 不到期；恰好等于周期到期
    assert.equal(isProductSyncDue('HOT', null, new Date(clockMs), intervals), true);
    assert.equal(
      isProductSyncDue('HOT', new Date(clockMs - 6 * 3_600_000 + 1), new Date(clockMs), intervals),
      false,
    );
    assert.equal(
      isProductSyncDue('HOT', new Date(clockMs - 6 * 3_600_000), new Date(clockMs), intervals),
      true,
    );
    assert.equal(isProductSyncDue('WARM', hoursAgo(23), new Date(clockMs), intervals), false);
    assert.equal(isProductSyncDue('WARM', hoursAgo(24), new Date(clockMs), intervals), true);
    assert.equal(isProductSyncDue('COLD', hoursAgo(71), new Date(clockMs), intervals), false);
    assert.equal(isProductSyncDue('COLD', hoursAgo(72), new Date(clockMs), intervals), true);

    // 纯函数排序与单轮预算截断校验
    const pureSelection = selectProductsForScheduledSync(
      [
        {
          id: 'cold-due',
          activeAlertCount: 0,
          favoriteCount: 0,
          inStockListingCount: 0,
          lastSyncedAt: null,
        },
        {
          id: 'warm-not-due',
          activeAlertCount: 0,
          favoriteCount: 0,
          inStockListingCount: 2,
          lastSyncedAt: hoursAgo(12),
        },
        {
          id: 'warm-due-newer',
          activeAlertCount: 0,
          favoriteCount: 0,
          inStockListingCount: 1,
          lastSyncedAt: hoursAgo(25),
        },
        {
          id: 'warm-due-older',
          activeAlertCount: 0,
          favoriteCount: 0,
          inStockListingCount: 1,
          lastSyncedAt: hoursAgo(40),
        },
        {
          id: 'hot-due-recent',
          activeAlertCount: 1,
          favoriteCount: 0,
          inStockListingCount: 1,
          lastSyncedAt: hoursAgo(7),
        },
        {
          id: 'hot-due-oldest',
          activeAlertCount: 0,
          favoriteCount: 1,
          inStockListingCount: 0,
          lastSyncedAt: hoursAgo(15),
        },
        {
          id: 'hot-due-never',
          activeAlertCount: 1,
          favoriteCount: 0,
          inStockListingCount: 0,
          lastSyncedAt: null,
        },
        {
          id: 'hot-not-due',
          activeAlertCount: 1,
          favoriteCount: 0,
          inStockListingCount: 1,
          lastSyncedAt: hoursAgo(2),
        },
      ],
      new Date(clockMs),
      { intervalsHours: intervals, batchMaxProducts: 4, pddTiers: ['HOT', 'WARM'] },
    );

    assert.deepEqual(pureSelection.tierCounts, { HOT: 4, WARM: 3, COLD: 1 });
    assert.equal(pureSelection.dueCount, 6);
    assert.deepEqual(pureSelection.dueByTier, { HOT: 3, WARM: 2, COLD: 1 });
    assert.equal(pureSelection.selectedCount, 4);
    assert.deepEqual(pureSelection.selectedByTier, { HOT: 3, WARM: 1, COLD: 0 });
    assert.equal(pureSelection.skippedNotDue, 2);
    assert.equal(pureSelection.deferredByBudget, 2);
    assert.deepEqual(
      pureSelection.selected.map((entry) => entry.product.id),
      ['hot-due-never', 'hot-due-oldest', 'hot-due-recent', 'warm-due-older'],
    );

    // 端到端多轮调度验证：首轮按预算处理前 2 个，同步后更新 lastSyncedAt，次轮顺延处理剩余到期商品且不再重复同步已刷新商品
    const catalog = [
      {
        id: 'p-cold-zero',
        name: '冷门零报价款',
        modelCode: 'COLD-0',
        listings: [],
        _count: { favorites: 0, priceAlerts: 0 },
      },
      {
        id: 'p-warm-old',
        name: '温层老报价款',
        modelCode: 'WARM-1',
        listings: [{ inStock: true, lastSyncedAt: hoursAgo(30) }],
        _count: { favorites: 0, priceAlerts: 0 },
      },
      {
        id: 'p-hot-fresh',
        name: '热层未到期款',
        modelCode: 'HOT-FRESH',
        listings: [{ inStock: true, lastSyncedAt: hoursAgo(2) }],
        _count: { favorites: 1, priceAlerts: 0 },
      },
      {
        id: 'p-hot-due',
        name: '热层到期款',
        modelCode: 'HOT-DUE',
        listings: [{ inStock: true, lastSyncedAt: hoursAgo(8) }],
        _count: { favorites: 0, priceAlerts: 1 },
      },
    ];
    const listingsByProduct = new Map([
      [
        'p-warm-old',
        [{ id: 'l-warm', productId: 'p-warm-old', platform: 'TAOBAO', externalItemId: 'tb-warm' }],
      ],
      [
        'p-hot-fresh',
        [
          {
            id: 'l-hot-fresh',
            productId: 'p-hot-fresh',
            platform: 'TAOBAO',
            externalItemId: 'tb-hf',
          },
        ],
      ],
      [
        'p-hot-due',
        [{ id: 'l-hot-due', productId: 'p-hot-due', platform: 'TAOBAO', externalItemId: 'tb-hd' }],
      ],
    ]);
    const syncedProductOrder = [];

    const prisma = {
      toyProduct: {
        async findMany(args) {
          const ids = args?.where?.id?.in;
          if (Array.isArray(ids)) {
            return catalog.filter((item) => ids.includes(item.id));
          }
          return catalog;
        },
      },
      platformListing: {
        async findMany(args) {
          if (args.where?.productId) {
            syncedProductOrder.push(args.where.productId);
            return listingsByProduct.get(args.where.productId) ?? [];
          }
          return [];
        },
        async update(args) {
          for (const product of catalog) {
            const target = listingsByProduct
              .get(product.id)
              ?.find((item) => item.id === args.where.id);
            if (target) {
              product.listings[0].lastSyncedAt = args.data.lastSyncedAt;
            }
          }
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 1;
      },
    };
    const adapters = {
      getStatus: () => [{ platform: 'TAOBAO', configured: true }],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
      async fetchByExternalId(platform, externalItemId) {
        return {
          platform,
          externalItemId,
          title: `刷新-${externalItemId}`,
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 19900,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: `https://s.click.taobao.com/${externalItemId}`,
        };
      },
    };

    const service = new SnapshotsService(
      createConfig({
        SYNC_TIER_HOT_INTERVAL_HOURS: '6',
        SYNC_TIER_WARM_INTERVAL_HOURS: '24',
        SYNC_TIER_COLD_INTERVAL_HOURS: '72',
        SYNC_BATCH_MAX_PRODUCTS: '2',
      }),
      prisma,
      redis,
      adapters,
      undefined,
      undefined,
      { now: () => new Date(clockMs) },
    );

    // 第 1 轮：HOT-DUE 与 WARM-OLD 优先选中，COLD-ZERO 因预算顺延，HOT-FRESH 未到期跳过
    const run1 = await service.runScheduledSync();
    assert.deepEqual(syncedProductOrder, ['p-hot-due', 'p-warm-old']);
    assert.deepEqual(run1.scheduling?.tierCounts, { HOT: 2, WARM: 1, COLD: 1 });
    assert.equal(run1.scheduling?.dueCount, 3);
    assert.equal(run1.scheduling?.selectedCount, 2);
    assert.equal(run1.scheduling?.skippedNotDue, 1);
    assert.equal(run1.scheduling?.deferredByBudget, 1);

    // 第 2 轮（推进 1 小时）：HOT-DUE / WARM-OLD / HOT-FRESH 均未到期，仅顺延的 COLD-ZERO 被处理
    syncedProductOrder.length = 0;
    clockMs += 1 * 3_600_000;
    const run2 = await service.runScheduledSync();
    assert.deepEqual(syncedProductOrder, ['p-cold-zero']);
    assert.equal(run2.scheduling?.dueCount, 1);
    assert.equal(run2.scheduling?.selectedCount, 1);
    assert.equal(run2.scheduling?.skippedNotDue, 3);

    // 第 3 轮（再推进 2 小时）：零报价 COLD-ZERO 在 72h 冷却内不再反复触发，全量跳过
    syncedProductOrder.length = 0;
    clockMs += 2 * 3_600_000;
    const run3 = await service.runScheduledSync();
    assert.deepEqual(syncedProductOrder, []);
    assert.equal(run3.scheduling?.dueCount, 0);
    assert.equal(run3.scheduling?.selectedCount, 0);
    assert.equal(run3.scheduling?.skippedNotDue, 4);

    // getStatus 暴露 schedulingPolicy 与防御性拷贝的 lastRun.scheduling
    const status = service.getStatus();
    assert.deepEqual(status.schedulingPolicy.intervalsHours, { HOT: 6, WARM: 24, COLD: 72 });
    assert.equal(status.schedulingPolicy.batchMaxProducts, 2);
    status.lastRun.scheduling.tierCounts.HOT = 999;
    assert.equal(service.getStatus().lastRun.scheduling.tierCounts.HOT, 2);
  });

  it('skips Pinduoduo for COLD tier by default in both sync_listings and discover while respecting PDD circuit breaker cooldown', async () => {
    const fetchCalls = [];
    const discoverCalls = [];
    let pddCooldownRemainingMs = 0;

    const catalog = [
      {
        id: 'p-hot',
        name: '热层高达',
        modelCode: 'HOT-1',
        listings: [{ inStock: true, lastSyncedAt: null }],
        _count: { favorites: 0, priceAlerts: 1 },
      },
      {
        id: 'p-warm',
        name: '温层高达',
        modelCode: 'WARM-1',
        listings: [{ inStock: true, lastSyncedAt: null }],
        _count: { favorites: 0, priceAlerts: 0 },
      },
      {
        id: 'p-cold',
        name: '冷层缺货款',
        modelCode: 'COLD-1',
        listings: [{ inStock: false, lastSyncedAt: null }],
        _count: { favorites: 0, priceAlerts: 0 },
      },
    ];
    const listingsByProduct = new Map([
      [
        'p-hot',
        [
          { id: 'l-hot-tb', productId: 'p-hot', platform: 'TAOBAO', externalItemId: 'tb-hot' },
          { id: 'l-hot-pdd', productId: 'p-hot', platform: 'PINDUODUO', externalItemId: 'pdd-hot' },
        ],
      ],
      [
        'p-warm',
        [
          { id: 'l-warm-tb', productId: 'p-warm', platform: 'TAOBAO', externalItemId: 'tb-warm' },
          {
            id: 'l-warm-pdd',
            productId: 'p-warm',
            platform: 'PINDUODUO',
            externalItemId: 'pdd-warm',
          },
        ],
      ],
      [
        'p-cold',
        [
          { id: 'l-cold-tb', productId: 'p-cold', platform: 'TAOBAO', externalItemId: 'tb-cold' },
          {
            id: 'l-cold-pdd',
            productId: 'p-cold',
            platform: 'PINDUODUO',
            externalItemId: 'pdd-cold',
          },
        ],
      ],
    ]);

    const prisma = {
      toyProduct: {
        async findMany(args) {
          const ids = args?.where?.id?.in;
          if (Array.isArray(ids)) {
            return catalog.filter((item) => ids.includes(item.id));
          }
          return catalog;
        },
      },
      platformListing: {
        async findMany(args) {
          if (args.where?.productId) {
            return listingsByProduct.get(args.where.productId) ?? [];
          }
          return [];
        },
        async update() {},
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 1;
      },
    };
    const adapters = {
      getStatus: () => [
        { platform: 'TAOBAO', configured: true },
        { platform: 'PINDUODUO', configured: true },
      ],
      hasConfiguredAdapter: () => true,
      getAdapter(platform) {
        if (platform === 'PINDUODUO') {
          return {
            isConfigured: true,
            getDuoLimitCooldownRemainingMs: () => pddCooldownRemainingMs,
          };
        }
        return { isConfigured: true };
      },
      async fetchByExternalId(platform, externalItemId) {
        fetchCalls.push(`${platform}:${externalItemId}`);
        return {
          platform,
          externalItemId,
          title: `报价-${externalItemId}`,
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 15000,
          inStock: true,
          jumpType: platform === 'TAOBAO' ? 'H5_LINK' : 'MINI_PROGRAM',
          jumpPayload:
            platform === 'TAOBAO'
              ? `https://s.click.taobao.com/${externalItemId}`
              : `pages/goods/detail?goods_sign=${externalItemId}`,
        };
      },
    };
    const offerClassifyService = {
      async discoverAndClassify(keyword, limitPerPlatform, options) {
        discoverCalls.push({ keyword, limitPerPlatform, options });
        return { matched: [], persistedCount: 0 };
      },
    };

    const service = new SnapshotsService(
      createConfig({ SNAPSHOT_DISCOVER_ENABLED: 'true' }),
      prisma,
      redis,
      adapters,
      undefined,
      offerClassifyService,
    );

    // 默认 SYNC_PDD_TIERS=HOT,WARM：HOT/WARM 同步淘宝+拼多多；COLD 仅同步淘宝（discover 与 sync_listings 均跳过拼多多）
    const summary = await service.runScheduledSync(new Date('2026-12-24T12:00:00Z'));
    assert.equal(summary.errors, 0);
    assert.deepEqual(fetchCalls, [
      'TAOBAO:tb-hot',
      'PINDUODUO:pdd-hot',
      'TAOBAO:tb-warm',
      'PINDUODUO:pdd-warm',
      'TAOBAO:tb-cold',
    ]);
    assert.equal(discoverCalls.length, 3);
    assert.equal(discoverCalls[0].options.limitByPlatform, undefined);
    assert.equal(discoverCalls[1].options.limitByPlatform, undefined);
    assert.deepEqual(discoverCalls[2].options.limitByPlatform, { PINDUODUO: 0 });
    assert.deepEqual(summary.scheduling?.platformPolicy, {
      pddTiers: ['HOT', 'WARM'],
      pddCircuitOpen: false,
      pddSkippedByTier: 2, // 1 discover + 1 listing
      pddSkippedByCircuitBreaker: 0,
    });

    // 当拼多多 duoId 熔断冷却开启时：HOT/WARM 也干净跳过拼多多，完全不阻塞淘宝，也不产生误报错误
    fetchCalls.length = 0;
    discoverCalls.length = 0;
    pddCooldownRemainingMs = 600_000;
    const breakerSummary = await service.runScheduledSync(new Date('2026-12-28T12:00:00Z'));
    assert.equal(breakerSummary.errors, 0);
    assert.deepEqual(fetchCalls, ['TAOBAO:tb-hot', 'TAOBAO:tb-warm', 'TAOBAO:tb-cold']);
    assert.deepEqual(discoverCalls[0].options.limitByPlatform, { PINDUODUO: 0 });
    assert.deepEqual(discoverCalls[1].options.limitByPlatform, { PINDUODUO: 0 });
    assert.deepEqual(discoverCalls[2].options.limitByPlatform, { PINDUODUO: 0 });
    assert.equal(breakerSummary.scheduling?.platformPolicy.pddCircuitOpen, true);
    assert.equal(breakerSummary.scheduling?.platformPolicy.pddSkippedByTier, 2);
    assert.equal(breakerSummary.scheduling?.platformPolicy.pddSkippedByCircuitBreaker, 4);
  });

  it('keeps manual single-SKU syncProductListings and explicit ignoreTierSchedule override backwards-compatible', async () => {
    const fetchCalls = [];
    const now = new Date('2026-12-24T12:00:00Z');
    const recentlySynced = new Date('2026-12-24T11:30:00Z');

    const prisma = {
      toyProduct: {
        async findMany() {
          return [
            {
              id: 'p-cold-recent',
              name: '冷层刚同步款',
              modelCode: 'COLD-R',
              listings: [{ inStock: false, lastSyncedAt: recentlySynced }],
              _count: { favorites: 0, priceAlerts: 0 },
            },
          ];
        },
      },
      platformListing: {
        async findMany(args) {
          if (args.where?.productId === 'p-cold-recent') {
            return [
              {
                id: 'l-tb',
                productId: 'p-cold-recent',
                platform: 'TAOBAO',
                externalItemId: 'tb-manual-1',
              },
              {
                id: 'l-pdd',
                productId: 'p-cold-recent',
                platform: 'PINDUODUO',
                externalItemId: 'pdd-manual-1',
              },
            ];
          }
          return [];
        },
        async update() {},
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 1;
      },
    };
    const adapters = {
      getStatus: () => [
        { platform: 'TAOBAO', configured: true },
        { platform: 'PINDUODUO', configured: true },
      ],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
      async fetchByExternalId(platform, externalItemId) {
        fetchCalls.push(`${platform}:${externalItemId}`);
        return {
          platform,
          externalItemId,
          title: `手动刷新-${externalItemId}`,
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 12000,
          inStock: true,
          jumpType: platform === 'TAOBAO' ? 'H5_LINK' : 'MINI_PROGRAM',
          jumpPayload:
            platform === 'TAOBAO'
              ? `https://s.click.taobao.com/${externalItemId}`
              : `pages/goods/detail?goods_sign=${externalItemId}`,
        };
      },
    };

    const service = new SnapshotsService(
      createConfig({ SYNC_PDD_TIERS: 'NONE', SYNC_BATCH_MAX_PRODUCTS: '1' }),
      prisma,
      redis,
      adapters,
    );

    // 1. 手动单品 syncProductListings 不受分层周期与 SYNC_PDD_TIERS=NONE 限制，仍同步全部已配置平台
    const manualResult = await service.syncProductListings('p-cold-recent');
    assert.deepEqual(manualResult, { checked: 2, updated: 2, errors: 0 });
    assert.deepEqual(fetchCalls, ['TAOBAO:tb-manual-1', 'PINDUODUO:pdd-manual-1']);

    // 2. 定时调度显式传 ignoreTierSchedule=true 可覆盖周期/预算/PDD 分层门控
    fetchCalls.length = 0;
    const overrideSummary = await service.runScheduledSync(now, { ignoreTierSchedule: true });
    assert.equal(overrideSummary.listingsChecked, 2);
    assert.equal(overrideSummary.listingsUpdated, 2);
    assert.equal(overrideSummary.scheduling?.bypassed, true);
    assert.equal(overrideSummary.scheduling?.selectedCount, 1);
    assert.deepEqual(fetchCalls, ['TAOBAO:tb-manual-1', 'PINDUODUO:pdd-manual-1']);
  });

  it('surfaces upstream errors from fetchByExternalIdWithMeta and prevents zombie due loops on null/not_found and repeated failures', async () => {
    let clockMs = Date.parse('2026-12-24T12:00:00Z');
    const staleSyncedAt = new Date(clockMs - 48 * 3_600_000);
    const fetchCalls = [];
    const warnLogs = [];
    const errorLogs = [];
    let tbMode = 'error';

    const taobaoAdapter = {
      platform: 'TAOBAO',
      isConfigured: true,
      async searchByKeyword() {
        return [];
      },
      async fetchByExternalId() {
        return null;
      },
      async fetchByExternalIdWithMeta(externalItemId) {
        fetchCalls.push(`TAOBAO:${externalItemId}`);
        if (tbMode === 'error') {
          return {
            status: 'error',
            offer: null,
            errorCode: 'HTTP_502',
            errorMessage: 'HTTP 502 upstream gateway error',
          };
        }
        if (tbMode === 'not_found') {
          return { status: 'not_found', offer: null };
        }
        return {
          status: 'ok',
          offer: {
            platform: 'TAOBAO',
            externalItemId,
            title: '恢复正常报价',
            condition: 'NEW',
            currency: 'CNY',
            originalPriceAmount: 19900,
            inStock: true,
            jumpType: 'H5_LINK',
            jumpPayload: `https://s.click.taobao.com/${externalItemId}`,
          },
        };
      },
    };
    const pddAdapter = {
      platform: 'PINDUODUO',
      isConfigured: false,
      async searchByKeyword() {
        return [];
      },
      async fetchByExternalId() {
        return null;
      },
    };
    const adapters = new AdaptersService(taobaoAdapter, pddAdapter, new MockAdapter());

    const catalog = [
      {
        id: 'p-err',
        name: '上游故障测试款',
        modelCode: 'ERR-LOOP',
        listings: [{ inStock: true, lastSyncedAt: staleSyncedAt }],
        _count: { favorites: 0, priceAlerts: 0 },
      },
      {
        id: 'p-delisted',
        name: '已下架空返回测试款',
        modelCode: 'DELISTED-1',
        listings: [{ inStock: true, lastSyncedAt: staleSyncedAt }],
        _count: { favorites: 0, priceAlerts: 0 },
      },
    ];
    const listingsByProduct = new Map([
      [
        'p-err',
        [{ id: 'l-err', productId: 'p-err', platform: 'TAOBAO', externalItemId: 'tb-err' }],
      ],
      [
        'p-delisted',
        [
          {
            id: 'l-delisted',
            productId: 'p-delisted',
            platform: 'TAOBAO',
            externalItemId: 'tb-delisted',
          },
        ],
      ],
    ]);

    const prisma = {
      toyProduct: {
        async findMany(args) {
          const ids = args?.where?.id?.in;
          if (Array.isArray(ids)) {
            return catalog.filter((item) => ids.includes(item.id));
          }
          return catalog;
        },
      },
      platformListing: {
        async findMany(args) {
          if (args.where?.productId) {
            return listingsByProduct.get(args.where.productId) ?? [];
          }
          return [];
        },
        async update(args) {
          for (const product of catalog) {
            const target = listingsByProduct
              .get(product.id)
              ?.find((item) => item.id === args.where.id);
            if (target) {
              product.listings[0].lastSyncedAt = args.data.lastSyncedAt;
            }
          }
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };

    const service = new SnapshotsService(
      createConfig({
        SNAPSHOT_PLATFORM_FAILURE_ALERT_THRESHOLD: '1',
        SNAPSHOT_RUN_FAILURE_RATE_ALERT_THRESHOLD: '0.5',
        SYNC_TIER_WARM_INTERVAL_HOURS: '24',
      }),
      prisma,
      redis,
      adapters,
      undefined,
      undefined,
      { now: () => new Date(clockMs) },
    );
    service.logger.warn = (msg) => warnLogs.push(String(msg));
    service.logger.error = (msg) => errorLogs.push(String(msg));

    // 1. 上游返回 status=error 时不再盲区静默：errors/failureRate/platformStats/[SNAPSHOT_ALERT] 全部准确暴露
    const run1 = await service.runScheduledSync(new Date(clockMs), { productIds: ['p-err'] });
    assert.equal(run1.listingsChecked, 1);
    assert.equal(run1.listingsUpdated, 0);
    assert.equal(run1.errors, 1);
    assert.equal(run1.failureRate, 1);
    assert.equal(run1.failureBreakdown?.byPlatform?.TAOBAO, 1);
    assert.equal(service.getStatus().failures.byPlatform.TAOBAO.totalFailures, 1);
    assert.equal(service.getStatus().failures.byPlatform.TAOBAO.consecutiveFailures, 1);
    assert.equal(
      errorLogs.some((line) =>
        line.includes('[SNAPSHOT_ALERT] type=platform_consecutive_failures'),
      ),
      true,
    );

    // 2. 5 分钟内再次调度：p-err 处于异常退避冷却窗口，不会无限重复打上游烧配额
    fetchCalls.length = 0;
    clockMs += 5 * 60_000;
    const run2 = await service.runScheduledSync(new Date(clockMs), { productIds: ['p-err'] });
    assert.deepEqual(fetchCalls, []);
    assert.equal(run2.scheduling?.dueCount, 0);
    assert.equal(run2.scheduling?.skippedNotDue, 1);

    // 3. 超过 15 分钟冷却窗口后恢复重试并成功清零错误冷却
    tbMode = 'ok';
    clockMs += 15 * 60_000;
    const run3 = await service.runScheduledSync(new Date(clockMs), { productIds: ['p-err'] });
    assert.deepEqual(fetchCalls, ['TAOBAO:tb-err']);
    assert.equal(run3.errors, 0);
    assert.equal(run3.listingsUpdated, 1);
    assert.equal(service.getStatus().failures.byPlatform.TAOBAO.consecutiveFailures, 0);

    // 4. 已有旧 lastSyncedAt 的下架商品返回 not_found/null：记告警日志但不计为平台错误，且记录尝试时间避免下一轮无限 due
    tbMode = 'not_found';
    fetchCalls.length = 0;
    warnLogs.length = 0;
    const delistedRun1 = await service.runScheduledSync(new Date(clockMs), {
      productIds: ['p-delisted'],
    });
    assert.deepEqual(fetchCalls, ['TAOBAO:tb-delisted']);
    assert.equal(delistedRun1.listingsChecked, 1);
    assert.equal(delistedRun1.listingsUpdated, 0);
    assert.equal(delistedRun1.errors, 0);
    assert.equal(
      warnLogs.some(
        (line) => line.includes('报价未返回或可能已下架') && line.includes('tb-delisted'),
      ),
      true,
    );

    // 6 小时后仍在 WARM 24h 周期内，不应被当作僵尸商品反复拉取
    fetchCalls.length = 0;
    clockMs += 6 * 3_600_000;
    const delistedRun2 = await service.runScheduledSync(new Date(clockMs), {
      productIds: ['p-delisted'],
    });
    assert.deepEqual(fetchCalls, []);
    assert.equal(delistedRun2.scheduling?.dueCount, 0);
    assert.equal(delistedRun2.scheduling?.skippedNotDue, 1);

    // 满 24 小时后正常重新到期检查
    clockMs += 18 * 3_600_000;
    const delistedRun3 = await service.runScheduledSync(new Date(clockMs), {
      productIds: ['p-delisted'],
    });
    assert.deepEqual(fetchCalls, ['TAOBAO:tb-delisted']);
    assert.equal(delistedRun3.scheduling?.dueCount, 1);
  });

  it('renews distributed lock periodically via Lua CAS during scheduled sync and clears timer in finally', async () => {
    // 1. 直接验证 RedisService.renewLock 的 Lua CAS 行为与异常降级
    const redisService = new RedisService(createConfig());
    const evalCalls = [];
    let evalMode = 'match';
    redisService.client = {
      status: 'end',
      async eval(script, numKeys, key, token, ttl) {
        evalCalls.push({ script, numKeys, key, token, ttl });
        if (evalMode === 'error') {
          throw new Error('redis down');
        }
        return evalMode === 'match' ? 1 : 0;
      },
      async quit() {},
      disconnect() {},
    };

    assert.equal(await redisService.renewLock('snapshots:sync:lock', 'tok-1', 300), true);
    assert.equal(evalCalls.length, 1);
    assert.equal(evalCalls[0].numKeys, 1);
    assert.equal(evalCalls[0].key, 'snapshots:sync:lock');
    assert.equal(evalCalls[0].token, 'tok-1');
    assert.equal(evalCalls[0].ttl, '300');
    assert.equal(evalCalls[0].script.includes('redis.call("get", KEYS[1]) == ARGV[1]'), true);
    assert.equal(evalCalls[0].script.includes('redis.call("expire", KEYS[1], ARGV[2])'), true);

    evalMode = 'mismatch';
    assert.equal(await redisService.renewLock('snapshots:sync:lock', 'tok-wrong', 300), false);

    evalMode = 'error';
    assert.equal(await redisService.renewLock('snapshots:sync:lock', 'tok-1', 300), false);

    // 2. 验证 SnapshotsService.runScheduledSync 启动锁续期心跳并在正常完成/异常退出时都在 finally 清理定时器
    const events = [];
    let acquiredToken = null;
    let shouldThrowInCapture = false;

    const prisma = {
      platformListing: {
        async findMany() {
          await new Promise((resolve) => setTimeout(resolve, 65));
          if (shouldThrowInCapture) {
            throw new Error('db connection lost during snapshot capture');
          }
          return [];
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock(key, token, ttl) {
        acquiredToken = token;
        events.push(`acquire:${key}:${ttl}`);
        return true;
      },
      async renewLock(key, token, ttl) {
        assert.equal(key, 'snapshots:sync:lock');
        assert.equal(token, acquiredToken);
        assert.equal(ttl, 300);
        events.push('renew');
        return true;
      },
      async releaseLock(key, token) {
        assert.equal(key, 'snapshots:sync:lock');
        assert.equal(token, acquiredToken);
        events.push('release');
      },
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [],
      hasConfiguredAdapter: () => false,
    };

    const service = new SnapshotsService(
      createConfig(),
      prisma,
      redis,
      adapters,
      undefined,
      undefined,
      { lockRenewIntervalMs: 20 },
    );

    const summary = await service.runScheduledSync(new Date('2026-12-24T12:00:00Z'));
    assert.equal(summary.skipped, false);
    const renewCountAfterRun = events.filter((e) => e === 'renew').length;
    assert.ok(
      renewCountAfterRun >= 1,
      `expected at least 1 lock renewal, got ${renewCountAfterRun}`,
    );
    assert.equal(events[events.length - 1], 'release');

    // 等待超过 2 个续期间隔，确认定时器已被清理，不再触发 renewLock
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(events.filter((e) => e === 'renew').length, renewCountAfterRun);

    // 异常分支下同样必须在 finally 清理定时器并释放锁
    events.length = 0;
    shouldThrowInCapture = true;
    await assert.rejects(
      () => service.runScheduledSync(new Date('2026-12-24T13:00:00Z')),
      /db connection lost during snapshot capture/,
    );
    const renewCountAfterError = events.filter((e) => e === 'renew').length;
    assert.ok(
      renewCountAfterError >= 1,
      `expected at least 1 lock renewal before error, got ${renewCountAfterError}`,
    );
    assert.equal(events[events.length - 1], 'release');

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(events.filter((e) => e === 'renew').length, renewCountAfterError);
  });

  it('counts discover report.byPlatform errors in lastRun.errors, failureRate, consecutiveFailures, and trims boolean env flags', async () => {
    const prisma = {
      toyProduct: {
        async findMany() {
          return [
            {
              id: 'p-disc-err',
              name: 'MG 1/100 自由高达 Ver.2.0',
              modelCode: 'ZGMF-X10A',
              listings: [],
              _count: { favorites: 1, priceAlerts: 0 },
            },
          ];
        },
      },
      platformListing: {
        async findMany() {
          return [];
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      getStatus: () => [
        { platform: 'TAOBAO', configured: true },
        { platform: 'PINDUODUO', configured: true },
      ],
      hasConfiguredAdapter: () => true,
      getAdapter: () => ({ isConfigured: true }),
    };
    const offerClassifyService = {
      async discoverAndClassify() {
        return {
          totalInput: 3,
          matched: [],
          ambiguous: [],
          unmatched: [],
          rejected: [],
          persistedCount: 0,
          snapshotsUpserted: 0,
          warnings: [],
          byPlatform: {
            TAOBAO: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 3,
              durationMs: 60,
              retryCount: 0,
            },
            PINDUODUO: {
              platform: 'PINDUODUO',
              status: 'error',
              rawCount: 0,
              durationMs: 120,
              retryCount: 0,
              errorCode: 'DUO_ID_RESTRICTED',
              errorMessage: 'duoId restricted client_secret=TOP_SECRET_999',
            },
          },
        };
      },
    };

    const service = new SnapshotsService(
      createConfig({
        SNAPSHOT_SYNC_ENABLED: '  true  ',
        SNAPSHOT_DISCOVER_ENABLED: '  TRUE\t',
      }),
      prisma,
      redis,
      adapters,
      undefined,
      offerClassifyService,
    );

    assert.equal(service.isEnabled, true);
    assert.equal(service.isDiscoverEnabled, true);

    const summary = await service.runScheduledSync(new Date('2026-12-24T12:00:00Z'));
    assert.equal(summary.errors, 1);
    assert.equal(summary.failureRate, 1);
    assert.equal(summary.failureBreakdown?.byPlatform?.PINDUODUO, 1);
    assert.equal(summary.failureBreakdown?.byStage?.discover, 1);

    const status = service.getStatus();
    assert.equal(status.lastRun?.errors, 1);
    assert.equal(status.consecutiveFailures, 1);
    assert.equal(status.health.totalFailedRuns, 1);
    assert.ok(status.health.lastError);
    assert.equal(status.health.lastError.includes('TOP_SECRET_999'), false);
    assert.equal(status.failures.byStage.discover.totalFailures, 1);
    assert.equal(status.failures.byStage.discover.consecutiveFailures, 1);
  });

  it('auto-offlines inStock listing after consecutive not_found reaches threshold (Redis & memory fallback) and excludes it from snapshots', async () => {
    let clockMs = Date.parse('2026-12-25T08:00:00Z');
    let listingState = {
      id: 'l-offline-1',
      productId: 'p-offline-1',
      platform: 'TAOBAO',
      externalItemId: 'tb-delisted-100',
      cnyPriceCents: 18800,
      inStock: true,
      jumpType: 'H5_LINK',
      jumpPayload: 'https://s.click.taobao.com/tb-delisted-100',
      lastSyncedAt: new Date(clockMs - 48 * 3_600_000),
    };
    const updateCalls = [];
    const upserts = [];
    const warnLogs = [];
    const redisCounters = new Map();
    const redisDeletedKeys = [];
    let redisFailing = false;

    const prisma = {
      platformListing: {
        async findMany(args) {
          if (args.where?.productId === 'p-offline-1') {
            return [{ ...listingState }];
          }
          if (args.where?.inStock === true) {
            return listingState.inStock ? [{ ...listingState }] : [];
          }
          return [];
        },
        async update(args) {
          updateCalls.push(args);
          listingState = {
            ...listingState,
            ...args.data,
          };
          return listingState;
        },
      },
      priceSnapshot: {
        async findUnique() {
          return null;
        },
        async upsert(args) {
          upserts.push(args);
        },
      },
    };

    const redis = {
      isEnabled: () => true,
      async incrementSlidingCounter(key) {
        if (redisFailing) {
          throw new Error('redis disconnected');
        }
        const next = (redisCounters.get(key) ?? 0) + 1;
        redisCounters.set(key, next);
        return next;
      },
      async del(key) {
        redisDeletedKeys.push(key);
        redisCounters.delete(key);
      },
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };

    let fetchResponse = { status: 'not_found', offer: null };
    const adapters = {
      getStatus: () => [{ platform: 'TAOBAO', configured: true }],
      hasConfiguredAdapter: () => true,
      getAdapter: (platform) => (platform === 'TAOBAO' ? { isConfigured: true } : undefined),
      async fetchByExternalIdWithMeta() {
        return fetchResponse;
      },
    };

    const service = new SnapshotsService(
      createConfig({ LISTING_NOT_FOUND_OFFLINE_THRESHOLD: '2' }),
      prisma,
      redis,
      adapters,
      undefined,
      undefined,
      { now: () => new Date(clockMs) },
    );
    service.logger.warn = (msg) => warnLogs.push(String(msg));

    // 第 1 次 not_found：未达阈值（1/2），不改写 inStock
    const first = await service.syncProductListings('p-offline-1');
    assert.equal(first.checked, 1);
    assert.equal(first.updated, 0);
    assert.equal(first.errors, 0);
    assert.equal(listingState.inStock, true);
    assert.equal(updateCalls.length, 0);
    assert.equal(redisCounters.get('snapshots:listing:not_found:l-offline-1'), 1);

    // 第 2 次 not_found：达到阈值（2/2），自动标为 inStock=false 并清理计数键与输出告警
    clockMs += 3_600_000;
    const second = await service.syncProductListings('p-offline-1');
    assert.equal(second.checked, 1);
    assert.equal(second.updated, 1);
    assert.equal(second.errors, 0);
    assert.equal(listingState.inStock, false);
    assert.equal(updateCalls.length, 1);
    assert.equal(updateCalls[0].data.inStock, false);
    assert.equal(redisDeletedKeys.includes('snapshots:listing:not_found:l-offline-1'), true);
    assert.equal(
      warnLogs.some(
        (line) => line.includes('[LISTING_AUTO_OFFLINE]') && line.includes('l-offline-1'),
      ),
      true,
    );

    // 已下线报价不得进入每日快照最低价汇总
    const snapped = await service.captureDailySnapshots(new Date(clockMs));
    assert.equal(snapped, 0);
    assert.equal(upserts.length, 0);

    // 上游恢复 status=ok 且有货：重新标为 inStock=true，随后切换为 Redis 故障降级至进程内存计数
    fetchResponse = {
      status: 'ok',
      offer: {
        platform: 'TAOBAO',
        externalItemId: 'tb-delisted-100',
        title: '重新上架报价',
        condition: 'NEW',
        currency: 'CNY',
        originalPriceAmount: 19500,
        inStock: true,
        jumpType: 'H5_LINK',
        jumpPayload: 'https://s.click.taobao.com/tb-delisted-100',
      },
    };
    const recovered = await service.syncProductListings('p-offline-1');
    assert.equal(recovered.updated, 1);
    assert.equal(listingState.inStock, true);

    // Redis 故障时降级内存 Map 计数，同样在连续 2 次 not_found 后自动下线
    redisFailing = true;
    fetchResponse = { status: 'not_found', offer: null };
    await service.syncProductListings('p-offline-1');
    assert.equal(listingState.inStock, true);
    await service.syncProductListings('p-offline-1');
    assert.equal(listingState.inStock, false);
  });

  it('never increments not_found streak or offlines on error/skipped, resets streak on ok, and honors threshold=0 disable', async () => {
    let clockMs = Date.parse('2026-12-25T10:00:00Z');
    const makeListing = () => ({
      id: 'l-guard-1',
      productId: 'p-guard-1',
      platform: 'PINDUODUO',
      externalItemId: 'pdd-item-1',
      cnyPriceCents: 12900,
      inStock: true,
      jumpType: 'MINI_PROGRAM',
      jumpPayload: 'pdd-item-1',
      lastSyncedAt: new Date(clockMs - 48 * 3_600_000),
    });

    let listing = makeListing();
    const updates = [];
    const prisma = {
      platformListing: {
        async findMany() {
          return [{ ...listing }];
        },
        async update(args) {
          updates.push(args);
          listing = { ...listing, ...args.data };
          return listing;
        },
      },
    };
    const redis = {
      isEnabled: () => false,
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };

    let fetchResponse = { status: 'not_found', offer: null };
    const adapters = {
      getStatus: () => [{ platform: 'PINDUODUO', configured: true }],
      hasConfiguredAdapter: () => true,
      getAdapter: (platform) => (platform === 'PINDUODUO' ? { isConfigured: true } : undefined),
      async fetchByExternalIdWithMeta() {
        return fetchResponse;
      },
    };

    const service = new SnapshotsService(
      createConfig({ LISTING_NOT_FOUND_OFFLINE_THRESHOLD: '2' }),
      prisma,
      redis,
      adapters,
      undefined,
      undefined,
      { now: () => new Date(clockMs) },
    );

    // 1. 先出现 1 次 not_found（streak=1），再连续出现 error 和 skipped（如拼多多 40009 熔断）：严禁累加或误杀
    await service.syncProductListings('p-guard-1');
    assert.equal(listing.inStock, true);

    fetchResponse = {
      status: 'error',
      offer: null,
      errorCode: 'TIMEOUT',
      errorMessage: 'upstream request timeout',
    };
    const errRes = await service.syncProductListings('p-guard-1');
    assert.equal(errRes.errors, 1);
    assert.equal(listing.inStock, true);

    fetchResponse = {
      status: 'skipped',
      offer: null,
      errorCode: 'CIRCUIT_OPEN_DUO_LIMIT',
    };
    const skipRes = await service.syncProductListings('p-guard-1');
    assert.equal(skipRes.checked, 0);
    assert.equal(skipRes.errors, 0);
    assert.equal(listing.inStock, true);
    assert.equal(updates.length, 0);

    // 2. 收到 status=ok 重置连续 not_found 计数并更新在售状态，之后单次 not_found 不会触发下线
    fetchResponse = {
      status: 'ok',
      offer: {
        platform: 'PINDUODUO',
        externalItemId: 'pdd-item-1',
        title: '拼多多正常在售',
        condition: 'NEW',
        currency: 'CNY',
        originalPriceAmount: 12500,
        inStock: true,
        jumpType: 'MINI_PROGRAM',
        jumpPayload: 'pdd-item-1',
      },
    };
    const okRes = await service.syncProductListings('p-guard-1');
    assert.equal(okRes.updated, 1);
    assert.equal(listing.inStock, true);

    fetchResponse = { status: 'not_found', offer: null };
    await service.syncProductListings('p-guard-1');
    assert.equal(listing.inStock, true);
    assert.equal(updates.length, 1);

    // 3. LISTING_NOT_FOUND_OFFLINE_THRESHOLD=0 时完全禁用自动下线，且越界配置自动钳制到 0..10
    const disabledService = new SnapshotsService(
      createConfig({ LISTING_NOT_FOUND_OFFLINE_THRESHOLD: '0' }),
      prisma,
      redis,
      adapters,
      undefined,
      undefined,
      { now: () => new Date(clockMs) },
    );
    assert.equal(disabledService.listingNotFoundOfflineThreshold, 0);
    for (let i = 0; i < 4; i += 1) {
      await disabledService.syncProductListings('p-guard-1');
    }
    assert.equal(listing.inStock, true);
    assert.equal(updates.length, 1);

    const clampedHighService = new SnapshotsService(
      createConfig({ LISTING_NOT_FOUND_OFFLINE_THRESHOLD: '99' }),
      prisma,
      redis,
      adapters,
    );
    assert.equal(clampedHighService.listingNotFoundOfflineThreshold, 10);
  });

  it('treats Taobao upgrade [15/50001] empty result as healthy discover run with errors === 0', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          error_response: {
            code: 15,
            msg: 'Remote service error',
            sub_code: '50001',
            sub_msg: '无结果',
          },
        };
      },
    });

    const prisma = {
      toyProduct: {
        async findMany() {
          return [
            {
              id: 'p-empty-tb',
              name: 'SKULLPANDA 极冷门限定盲盒（单盒）',
              aliases: [],
              category: 'BLIND_BOX',
              series: 'SKULLPANDA',
              modelCode: 'SP-RARE-001',
              barcode: null,
              officialPriceCents: 6900,
              brand: { name: 'POP MART', nameZh: '泡泡玛特' },
              listings: [],
              _count: { favorites: 1, priceAlerts: 0 },
            },
          ];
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
        async findUnique() {
          return null;
        },
        async upsert() {},
      },
    };
    const redis = {
      async acquireLock() {
        return true;
      },
      async releaseLock() {},
      async delByPrefix() {
        return 0;
      },
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );
    const taobaoWarnLogs = [];
    taobao.logger.warn = (msg) => taobaoWarnLogs.push(String(msg));

    const pdd = new PddAdapter(createConfig());
    const adapters = new AdaptersService(taobao, pdd, new MockAdapter());
    const offerClassifyService = new OfferClassifyService(prisma, redis, adapters);

    const service = new SnapshotsService(
      createConfig({
        SNAPSHOT_SYNC_ENABLED: 'true',
        SNAPSHOT_DISCOVER_ENABLED: 'true',
      }),
      prisma,
      redis,
      adapters,
      undefined,
      offerClassifyService,
    );

    const summary = await service.runScheduledSync(new Date('2026-12-25T12:00:00Z'));
    assert.equal(summary.skipped, false);
    assert.equal(summary.errors, 0);
    assert.equal(summary.discoveredMatched, 0);
    assert.equal(summary.discoveredPersisted, 0);
    assert.equal(service.getStatus().consecutiveFailures, 0);
    assert.equal(service.getStatus().failures.byPlatform.TAOBAO?.totalFailures ?? 0, 0);
    assert.equal(taobaoWarnLogs.length, 0);
  });
});
