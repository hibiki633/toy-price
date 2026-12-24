import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SnapshotsService,
  buildDiscoverKeyword,
  normalizeSnapshotDate,
  sanitizeErrorSummary,
  shouldPreserveExistingTaobaoJump,
} from '../dist/snapshots/snapshots.service.js';
import { buildSearchKeyword } from '../../../scripts/discover-catalog.mjs';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

describe('SnapshotsService', () => {
  it('normalizes snapshot date to UTC midnight', () => {
    const { dateObj, dateStr } = normalizeSnapshotDate(new Date('2026-12-21T15:30:45.123Z'));
    assert.equal(dateStr, '2026-12-21');
    assert.equal(dateObj.toISOString(), '2026-12-21T00:00:00.000Z');
  });

  it('builds Chinese-first discovery keywords by stripping parentheses and scales with modelCode fallback', () => {
    const cases = [
      {
        name: 'RG 1/144 ν高达（牛高达）',
        modelCode: 'RX-93',
        expected: 'RG ν高达',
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

    // 6. 带联盟推广追踪参数的详情深链允许更新
    assert.equal(
      byId.get('tb-promo-tracked-detail-update').jumpPayload,
      'https://detail.tmall.com/item.htm?id=10006&union_lens=track-xyz',
    );

    // 7. 拼多多不受淘宝逻辑影响
    assert.equal(byId.get('pdd-normal').jumpPayload, 'pages/goods/detail?goods_sign=Y9pdd1');

    // 直接断言辅助函数对其他普通详情域名、空跳转回退及子串防误判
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
      false,
    );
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
          return [{ id: 'p1', name: 'RG 牛高达', modelCode: 'RX-93' }];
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
          return [{ id: 'p-alert', name: 'LABUBU 盲盒', modelCode: 'LB-01' }];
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
});
