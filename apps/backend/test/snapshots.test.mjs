import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SnapshotsService,
  buildDiscoverKeyword,
  normalizeSnapshotDate,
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
        name: 'THE MONSTERS 坐坐派对搪胶毛绒盲盒（端盒6只）',
        modelCode: 'LABUBU-SEAT-BOX',
        expected: 'THE MONSTERS 坐坐派对搪胶毛绒盲盒 端盒',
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
});
