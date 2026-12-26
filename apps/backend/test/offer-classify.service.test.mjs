import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OfferClassifyService,
  isPlaceholderCoverUrl,
} from '../dist/matching/offer-classify.service.js';

function makeOffer(overrides = {}) {
  return {
    platform: 'TAOBAO',
    externalItemId: 'tb-1001',
    title: '万代拼装模型 MG 1/100 自由高达2.0 正版现货',
    shopName: '模玩官方旗舰店',
    condition: 'NEW',
    currency: 'CNY',
    originalPriceAmount: 22900,
    inStock: true,
    jumpType: 'H5_LINK',
    jumpPayload: 'https://item.taobao.com/item.htm?id=tb-1001',
    ...overrides,
  };
}

function makeHarness({ existingListings = [], snapshots = [], rawOffers, coverUrls } = {}) {
  const listingUpserts = [];
  const snapshotUpserts = [];
  const productUpdates = [];
  let deletedCachePrefix = '';
  const adapterCalls = { searchAllRaw: [], searchAll: [] };

  const products = [
    {
      id: 'prod-freedom-2',
      name: 'MG 1/100 自由高达 Ver.2.0',
      aliases: ['自由2.0', 'MG自由', 'ZGMF-X10A'],
      category: 'GUNDAM',
      series: 'MG 1/100',
      modelCode: 'ZGMF-X10A',
      barcode: '4573102615886',
      officialPriceCents: 23800,
      coverUrl: coverUrls?.['prod-freedom-2'] ?? 'https://placehold.co/600x600?text=Freedom',
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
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
      coverUrl: coverUrls?.['prod-sp-temp'] ?? 'https://placehold.co/600x600?text=SP',
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
  ];

  const prisma = {
    toyProduct: {
      async findMany(args) {
        const ids = args?.where?.id?.in;
        if (Array.isArray(ids)) {
          return products
            .filter((p) => ids.includes(p.id))
            .map((p) => ({ id: p.id, coverUrl: p.coverUrl }));
        }
        return products;
      },
      async update(args) {
        productUpdates.push(args);
        const found = products.find((p) => p.id === args.where.id);
        if (found && args.data?.coverUrl) {
          found.coverUrl = args.data.coverUrl;
        }
        return found;
      },
    },
    platformListing: {
      async findMany() {
        return existingListings;
      },
      async upsert(args) {
        listingUpserts.push(args);
        return args.create;
      },
    },
    priceSnapshot: {
      async findMany() {
        return snapshots;
      },
      async findUnique({ where }) {
        const key = where.productId_platform_snapshotDate;
        const found = snapshots.find(
          (s) => s.productId === key.productId && s.platform === key.platform,
        );
        return found ? { cnyPriceCents: found.cnyPriceCents } : null;
      },
      async upsert(args) {
        snapshotUpserts.push(args);
        return args.create;
      },
    },
  };

  const redis = {
    async delByPrefix(prefix) {
      deletedCachePrefix = prefix;
      return 1;
    },
  };

  const adapters = {
    async searchAllRaw(keyword, limitPerPlatform) {
      adapterCalls.searchAllRaw.push({ keyword, limitPerPlatform });
      return rawOffers ?? [makeOffer()];
    },
    async searchAll(keyword, limitPerPlatform) {
      adapterCalls.searchAll.push({ keyword, limitPerPlatform });
      throw new Error('discoverAndClassify should use searchAllRaw instead of searchAll');
    },
  };

  const service = new OfferClassifyService(prisma, redis, adapters);
  return {
    service,
    listingUpserts,
    snapshotUpserts,
    productUpdates,
    adapterCalls,
    getDeletedCachePrefix: () => deletedCachePrefix,
  };
}

describe('OfferClassifyService', () => {
  it('filters L0, classifies MATCHED offers, upserts listing & min snapshot, and invalidates cache', async () => {
    const harness = makeHarness({
      snapshots: [{ productId: 'prod-freedom-2', platform: 'TAOBAO', cnyPriceCents: 23500 }],
    });

    const report = await harness.service.classifyOffers(
      [
        makeOffer({ externalItemId: 'tb-1', originalPriceAmount: 22900 }),
        makeOffer({
          externalItemId: 'tb-2',
          shopName: '另一家模玩店',
          originalPriceAmount: 21500,
        }),
        makeOffer({
          externalItemId: 'tb-deposit',
          title: '万代 MG 1/100 自由高达2.0 定金链接',
          originalPriceAmount: 5000,
        }),
        makeOffer({
          externalItemId: 'tb-unknown',
          title: '神秘手办摆件 无品牌',
          originalPriceAmount: 19900,
        }),
      ],
      { now: new Date('2026-12-21T10:00:00Z') },
    );

    assert.equal(report.totalInput, 4);
    assert.equal(report.rejected.length, 1);
    assert.equal(report.matched.length, 2);
    assert.equal(report.unmatched.length, 1);
    assert.equal(report.persistedCount, 2);
    assert.equal(report.snapshotsUpserted, 1);
    assert.equal(harness.listingUpserts.length, 2);
    assert.equal(harness.snapshotUpserts.length, 1);
    // 当日最低价语义：取两条中更低的 21500，且低于原有快照 23500
    assert.equal(harness.snapshotUpserts[0].create.cnyPriceCents, 21500);
    assert.equal(harness.getDeletedCachePrefix(), 'products:search:');
  });

  it('preserves manualLockedKeys and skips writing old listing, cover, and snapshot on cross-product conflicts', async () => {
    const harness = makeHarness({
      existingListings: [
        {
          id: 'l-manual',
          productId: 'other-product',
          platform: 'TAOBAO',
          externalItemId: 'tb-locked',
        },
        {
          id: 'l-auto',
          productId: 'other-product',
          platform: 'PINDUODUO',
          externalItemId: 'pdd-auto',
        },
      ],
    });

    const report = await harness.service.classifyOffers(
      [
        makeOffer({
          platform: 'TAOBAO',
          externalItemId: 'tb-locked',
          originalPriceAmount: 21800,
          imageUrl: 'https://img.alicdn.com/new-locked.jpg',
        }),
        makeOffer({
          platform: 'PINDUODUO',
          externalItemId: 'pdd-auto',
          originalPriceAmount: 21900,
          imageUrl: 'https://img.pddpic.com/new-rebind.jpg',
        }),
      ],
      {
        manualLockedKeys: new Set(['TAOBAO:tb-locked']),
        now: new Date('2026-12-21T10:00:00Z'),
      },
    );

    assert.equal(report.matched.length, 2);
    assert.equal(report.matched[0].action, 'manual_binding_preserved');
    assert.equal(report.matched[1].action, 'rebind_pending');
    // P0-5：跨商品冲突下完全跳过写旧商品 PlatformListing、封面与当日快照
    assert.equal(report.persistedCount, 0);
    assert.equal(report.snapshotsUpserted, 0);
    assert.equal(report.coversUpdated, 0);
    assert.equal(harness.listingUpserts.length, 0);
    assert.equal(harness.snapshotUpserts.length, 0);
    assert.equal(harness.productUpdates.length, 0);
    assert.equal(harness.getDeletedCachePrefix(), '');
    assert.ok(report.warnings.some((w) => w.startsWith('manual_binding_preserved:')));
    assert.ok(report.warnings.some((w) => w.startsWith('rebind_pending:')));
  });

  it('still updates listing and snapshot when manualLockedKey matches the same product', async () => {
    const harness = makeHarness({
      existingListings: [
        {
          id: 'l-same-manual',
          productId: 'prod-freedom-2',
          platform: 'TAOBAO',
          externalItemId: 'tb-same-locked',
        },
      ],
    });

    const report = await harness.service.classifyOffers(
      [
        makeOffer({
          platform: 'TAOBAO',
          externalItemId: 'tb-same-locked',
          originalPriceAmount: 21600,
        }),
      ],
      {
        manualLockedKeys: new Set(['TAOBAO:tb-same-locked']),
        now: new Date('2026-12-21T10:00:00Z'),
      },
    );

    assert.equal(report.matched.length, 1);
    assert.equal(report.matched[0].action, 'manual_binding_preserved');
    assert.equal(report.persistedCount, 1);
    assert.equal(report.snapshotsUpserted, 1);
    assert.equal(harness.listingUpserts.length, 1);
    assert.equal(harness.snapshotUpserts.length, 1);
    assert.equal(harness.snapshotUpserts[0].create.productId, 'prod-freedom-2');
    assert.equal(report.warnings.length, 0);
  });

  it('blocks price_outlier from overwriting existing listing price', async () => {
    const harness = makeHarness({
      existingListings: [
        {
          id: 'l-1',
          productId: 'prod-freedom-2',
          platform: 'TAOBAO',
          externalItemId: 'tb-outlier',
        },
      ],
    });

    const report = await harness.service.classifyOffers([
      makeOffer({
        externalItemId: 'tb-outlier',
        originalPriceAmount: 7380, // 约 3.1 折（73.8 元 < 238 * 0.4），高于 L0 的 0.25 但被 L4 拦截
      }),
    ]);

    assert.equal(report.matched.length, 0);
    assert.equal(report.ambiguous.length, 1);
    assert.equal(report.ambiguous[0].classification.reason, 'price_outlier');
    assert.equal(harness.listingUpserts.length, 0);
  });

  it('supports discoverAndClassify via AdaptersService.searchAllRaw and preserves rejected stats', async () => {
    const harness = makeHarness({
      rawOffers: [
        makeOffer({ externalItemId: 'tb-valid', originalPriceAmount: 22900 }),
        makeOffer({
          externalItemId: 'tb-deposit-raw',
          title: '万代 MG 1/100 自由高达2.0 预定定金链接',
          originalPriceAmount: 5000,
        }),
      ],
    });
    const report = await harness.service.discoverAndClassify('自由高达', 5, { dryRun: true });
    assert.equal(harness.adapterCalls.searchAllRaw.length, 1);
    assert.deepEqual(harness.adapterCalls.searchAllRaw[0], {
      keyword: '自由高达',
      limitPerPlatform: 5,
    });
    assert.equal(harness.adapterCalls.searchAll.length, 0);
    assert.equal(report.totalInput, 2);
    assert.equal(report.matched.length, 1);
    assert.equal(report.rejected.length, 1);
    assert.equal(report.rejected[0].offer.externalItemId, 'tb-deposit-raw');
    assert.equal(report.matched[0].action, 'dry_run');
    assert.equal(report.persistedCount, 0);
    assert.equal(harness.listingUpserts.length, 0);
  });

  it('does not overwrite lower existing daily snapshot with higher batch price', async () => {
    const harness = makeHarness({
      snapshots: [{ productId: 'prod-freedom-2', platform: 'TAOBAO', cnyPriceCents: 19900 }],
    });
    const report = await harness.service.classifyOffers(
      [makeOffer({ externalItemId: 'tb-higher', originalPriceAmount: 22900 })],
      { now: new Date('2026-12-21T10:00:00Z') },
    );
    assert.equal(report.matched.length, 1);
    assert.equal(report.snapshotsUpserted, 0);
    assert.equal(harness.snapshotUpserts.length, 0);
  });

  it('replaces placeholder coverUrl when matched offer provides valid imageUrl', async () => {
    assert.equal(isPlaceholderCoverUrl('https://placehold.co/600x600?text=Demo'), true);
    assert.equal(isPlaceholderCoverUrl('https://via.placeholder.com/300'), true);
    assert.equal(isPlaceholderCoverUrl('   '), true);
    assert.equal(isPlaceholderCoverUrl('https://img.pddpic.com/real-cover.jpg'), false);

    const harness = makeHarness({
      coverUrls: {
        'prod-freedom-2': 'https://placehold.co/600x600?text=Freedom',
      },
    });

    const report = await harness.service.classifyOffers(
      [
        makeOffer({
          externalItemId: 'tb-cover-1',
          imageUrl: 'https://img.pddpic.com/freedom-real.jpg',
        }),
      ],
      { now: new Date('2026-12-23T08:00:00Z') },
    );

    assert.equal(report.coversUpdated, 1);
    assert.equal(harness.productUpdates.length, 1);
    assert.deepEqual(harness.productUpdates[0], {
      where: { id: 'prod-freedom-2' },
      data: { coverUrl: 'https://img.pddpic.com/freedom-real.jpg' },
    });
    assert.equal(harness.getDeletedCachePrefix(), 'products:search:');
  });

  it('does not overwrite existing real coverUrl and reports coversUpdated === 0', async () => {
    const harness = makeHarness({
      coverUrls: {
        'prod-freedom-2': 'https://cdn.example.com/already-real-cover.jpg',
      },
    });

    const report = await harness.service.classifyOffers(
      [
        makeOffer({
          externalItemId: 'tb-cover-2',
          imageUrl: 'https://img.pddpic.com/another-cover.jpg',
        }),
      ],
      { now: new Date('2026-12-23T08:00:00Z') },
    );

    assert.equal(report.coversUpdated, 0);
    assert.equal(harness.productUpdates.length, 0);
  });

  it('does not trigger toyProduct.update when dryRun is true', async () => {
    const harness = makeHarness({
      coverUrls: {
        'prod-freedom-2': 'https://placehold.co/600x600?text=Freedom',
      },
    });

    const report = await harness.service.classifyOffers(
      [
        makeOffer({
          externalItemId: 'tb-cover-dry',
          imageUrl: 'https://img.pddpic.com/dry-run-cover.jpg',
        }),
      ],
      { dryRun: true, now: new Date('2026-12-23T08:00:00Z') },
    );

    assert.equal(report.coversUpdated, 0);
    assert.equal(harness.productUpdates.length, 0);
    assert.equal(harness.listingUpserts.length, 0);
  });

  it('attaches byPlatform stats and forwards limitByPlatform when searchAllRawWithStats is available', async () => {
    const statsCalls = [];
    const prisma = {
      toyProduct: {
        async findMany() {
          return [
            {
              id: 'prod-freedom-2',
              name: 'MG 1/100 自由高达 Ver.2.0',
              aliases: ['自由2.0'],
              category: 'GUNDAM',
              series: 'MG 1/100',
              modelCode: 'ZGMF-X10A',
              barcode: '4573102615886',
              officialPriceCents: 23800,
              brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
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
      },
    };
    const redis = {
      async delByPrefix() {
        return 0;
      },
    };
    const adapters = {
      async searchAllRawWithStats(keyword, limitPerPlatform, options) {
        statsCalls.push({ keyword, limitPerPlatform, options });
        return {
          offers: [makeOffer({ externalItemId: 'tb-stats-1', originalPriceAmount: 22900 })],
          byPlatform: {
            TAOBAO: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 1,
              durationMs: 120,
              retryCount: 0,
            },
            PINDUODUO: {
              platform: 'PINDUODUO',
              status: 'error',
              rawCount: 0,
              durationMs: 310,
              retryCount: 2,
              errorCode: 'RATE_LIMIT',
              errorMessage: '[70031/] 调用频率超限',
            },
          },
        };
      },
      async searchAllRaw() {
        throw new Error('should prefer searchAllRawWithStats');
      },
    };

    const service = new OfferClassifyService(prisma, redis, adapters);
    const report = await service.discoverAndClassify('MG 自由高达', 30, {
      dryRun: true,
      limitByPlatform: { PINDUODUO: 10 },
    });

    assert.equal(statsCalls.length, 1);
    assert.deepEqual(statsCalls[0], {
      keyword: 'MG 自由高达',
      limitPerPlatform: 30,
      options: { limitByPlatform: { PINDUODUO: 10 } },
    });
    assert.equal(report.matched.length, 1);
    assert.equal(report.byPlatform?.TAOBAO?.status, 'ok');
    assert.equal(report.byPlatform?.PINDUODUO?.status, 'error');
    assert.equal(report.byPlatform?.PINDUODUO?.errorCode, 'RATE_LIMIT');
    assert.equal(report.byPlatform?.PINDUODUO?.retryCount, 2);
  });

  it('updates canonical Taobao row in place across rotated dynamic prefixes and keeps total row count = 1', async () => {
    const rows = [];
    let nextId = 1;
    let simulateUniqueConflictOnce = false;

    const prisma = {
      toyProduct: {
        async findMany() {
          return [
            {
              id: 'prod-freedom-2',
              name: 'MG 1/100 自由高达 Ver.2.0',
              aliases: ['自由2.0', 'MG自由', 'ZGMF-X10A'],
              category: 'GUNDAM',
              series: 'MG 1/100',
              modelCode: 'ZGMF-X10A',
              barcode: '4573102615886',
              officialPriceCents: 23800,
              coverUrl: 'https://cdn.example.com/freedom.jpg',
              brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
            },
          ];
        },
      },
      platformListing: {
        async findMany() {
          return rows.map((row) => ({ ...row }));
        },
        async upsert({ where, create, update }) {
          const { platform, externalItemId } = where.platform_externalItemId;
          const idx = rows.findIndex(
            (r) => r.platform === platform && r.externalItemId === externalItemId,
          );
          if (idx >= 0) {
            rows[idx] = { ...rows[idx], ...update, updatedAt: new Date() };
            return { ...rows[idx] };
          }
          const created = {
            id: `listing-${nextId++}`,
            ...create,
            updatedAt: create.lastSyncedAt ?? new Date(),
          };
          rows.push(created);
          return { ...created };
        },
        async update({ where, data }) {
          if (simulateUniqueConflictOnce && 'externalItemId' in data) {
            simulateUniqueConflictOnce = false;
            const err = new Error('Unique constraint failed');
            err.code = 'P2002';
            throw err;
          }
          const idx = rows.findIndex((r) => r.id === where.id);
          assert.ok(idx >= 0, `expected row ${where.id} to exist`);
          if (data.externalItemId) {
            const clash = rows.find(
              (r, i) =>
                i !== idx &&
                r.platform === rows[idx].platform &&
                r.externalItemId === data.externalItemId,
            );
            if (clash) {
              const err = new Error('Unique constraint failed');
              err.code = 'P2002';
              throw err;
            }
          }
          rows[idx] = { ...rows[idx], ...data, updatedAt: data.lastSyncedAt ?? new Date() };
          return { ...rows[idx] };
        },
      },
      priceSnapshot: {
        async findMany() {
          return [];
        },
        async findUnique() {
          return null;
        },
        async upsert(args) {
          return args.create;
        },
      },
    };
    const redis = {
      async delByPrefix() {
        return 1;
      },
    };
    const adapters = {
      async searchAllRaw() {
        return [];
      },
    };

    const service = new OfferClassifyService(prisma, redis, adapters);

    const t1 = new Date('2026-12-24T05:39:00.000Z');
    const t2 = new Date('2026-12-24T08:22:00.000Z');
    const t3 = new Date('2026-12-24T09:10:00.000Z');
    const t4 = new Date('2026-12-24T10:00:00.000Z');

    // 第 1 次落库：创建 canonical 行（prefix A + stable suffix）
    const r1 = await service.classifyOffers(
      [
        makeOffer({
          externalItemId: 'AobN6QPFzt4XvDy7ZnIJVZuvtn-GKppyOWefb64D4obZIno',
          originalPriceAmount: 22900,
          jumpPayload: 'https://s.click.taobao.com/t?e=promoA',
        }),
      ],
      { now: t1 },
    );
    assert.equal(r1.matched[0].action, 'created');
    assert.equal(rows.length, 1);
    const canonicalId = rows[0].id;

    // 第 2 次落库：同一稳定后缀但动态前缀轮换为 prefix B，价格与推广链均刷新 -> 原地 update，总行数仍为 1
    const r2 = await service.classifyOffers(
      [
        makeOffer({
          externalItemId: 'MWr8bdkcKtXeQXRgQgTYD7FQtA-GKppyOWefb64D4obZIno',
          originalPriceAmount: 21800,
          jumpPayload: 'https://s.click.taobao.com/t?e=promoB',
        }),
      ],
      { now: t2 },
    );
    assert.equal(r2.matched[0].action, 'updated');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, canonicalId);
    assert.equal(rows[0].externalItemId, 'MWr8bdkcKtXeQXRgQgTYD7FQtA-GKppyOWefb64D4obZIno');
    assert.equal(rows[0].cnyPriceCents, 21800);
    assert.equal(rows[0].jumpPayload, 'https://s.click.taobao.com/t?e=promoB');
    assert.equal(rows[0].lastSyncedAt.toISOString(), t2.toISOString());

    // 第 3 次落库：同商品 + 同店铺 + 同归一化标题回退匹配（不同后缀），且新链接只是普通详情页 -> 保留既有推广链不降级，总行数仍为 1
    const r3 = await service.classifyOffers(
      [
        makeOffer({
          externalItemId: 'XzPq9LmNcVbRtYuIoPaSdFgHjK-DifferentSuffix99999',
          title: '【万代拼装模型】MG 1/100 自由高达2.0 正版现货！',
          originalPriceAmount: 21500,
          jumpPayload: 'https://item.taobao.com/item.htm?id=999',
        }),
      ],
      { now: t3 },
    );
    assert.equal(r3.matched[0].action, 'updated');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, canonicalId);
    assert.equal(rows[0].cnyPriceCents, 21500);
    assert.equal(rows[0].jumpPayload, 'https://s.click.taobao.com/t?e=promoB');

    // 第 4 次落库：模拟并发更新 externalItemId 触发 P2002 -> 安全保留原 externalItemId 并更新价格与时间
    simulateUniqueConflictOnce = true;
    const prevExternalId = rows[0].externalItemId;
    const r4 = await service.classifyOffers(
      [
        makeOffer({
          externalItemId: 'QqWwEeRrTtYyUuIiOoPpAaSsDd-DifferentSuffix99999',
          originalPriceAmount: 21200,
          jumpPayload: 'https://s.click.taobao.com/t?e=promoD',
        }),
      ],
      { now: t4 },
    );
    assert.equal(r4.matched[0].action, 'updated');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].externalItemId, prevExternalId);
    assert.equal(rows[0].cnyPriceCents, 21200);
    assert.equal(rows[0].jumpPayload, 'https://s.click.taobao.com/t?e=promoD');
  });

  it('overwrites existing click.mz.simba.taobao.com jumpPayload with a fresh https://s.click.taobao.com promo URL on discover', async () => {
    const harness = makeHarness({
      existingListings: [
        {
          id: 'l-simba-1',
          productId: 'prod-freedom-2',
          platform: 'TAOBAO',
          externalItemId: 'tb-simba-1001',
          title: '万代拼装模型 MG 1/100 自由高达2.0 正版现货',
          shopName: '模玩官方旗舰店',
          jumpType: 'H5_LINK',
          jumpPayload: 'https://click.mz.simba.taobao.com/cc_im?p=legacy_simba_link',
          lastSyncedAt: new Date('2026-12-24T00:00:00.000Z'),
        },
      ],
      rawOffers: [
        makeOffer({
          externalItemId: 'tb-simba-1001',
          originalPriceAmount: 22500,
          jumpType: 'H5_LINK',
          jumpPayload: 'https://s.click.taobao.com/t?e=fresh_promo_token',
        }),
      ],
    });

    const report = await harness.service.discoverAndClassify('MG 自由高达', 5, {
      now: new Date('2026-12-25T10:00:00.000Z'),
    });

    assert.equal(report.matched.length, 1);
    assert.equal(report.matched[0].action, 'updated');
    assert.equal(report.persistedCount, 1);
    assert.equal(harness.listingUpserts.length, 1);
    assert.equal(harness.listingUpserts[0].update.jumpType, 'H5_LINK');
    assert.equal(
      harness.listingUpserts[0].update.jumpPayload,
      'https://s.click.taobao.com/t?e=fresh_promo_token',
    );
  });

  it('overwrites existing uland.taobao.com/item/edetail jumpPayload with a fresh https://s.click.taobao.com promo URL on discover', async () => {
    const harness = makeHarness({
      existingListings: [
        {
          id: 'l-uland-item-1',
          productId: 'prod-freedom-2',
          platform: 'TAOBAO',
          externalItemId: 'tb-uland-item-1001',
          title: '万代拼装模型 MG 1/100 自由高达2.0 正版现货',
          shopName: '模玩官方旗舰店',
          jumpType: 'H5_LINK',
          jumpPayload: 'https://uland.taobao.com/item/edetail?e=legacy_item_edetail',
          lastSyncedAt: new Date('2026-12-24T00:00:00.000Z'),
        },
      ],
      rawOffers: [
        makeOffer({
          externalItemId: 'tb-uland-item-1001',
          originalPriceAmount: 22400,
          jumpType: 'H5_LINK',
          jumpPayload: 'https://s.click.taobao.com/t?e=fresh_sclick_token',
        }),
      ],
    });

    const report = await harness.service.discoverAndClassify('MG 自由高达', 5, {
      now: new Date('2026-12-25T12:00:00.000Z'),
    });

    assert.equal(report.matched.length, 1);
    assert.equal(report.matched[0].action, 'updated');
    assert.equal(report.persistedCount, 1);
    assert.equal(harness.listingUpserts.length, 1);
    assert.equal(harness.listingUpserts[0].update.jumpType, 'H5_LINK');
    assert.equal(
      harness.listingUpserts[0].update.jumpPayload,
      'https://s.click.taobao.com/t?e=fresh_sclick_token',
    );
  });

  it('guards single-offer low-price MGSD deposit leak without officialPriceCents or historical median (143 #11)', async () => {
    const listingUpserts = [];
    const prisma = {
      toyProduct: {
        async findMany() {
          return [
            {
              id: 'prod-mgsd-00r',
              name: 'MGSD 00 raiser',
              aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'MGSD' } },
              category: 'GUNDAM',
              series: 'MGSD',
              modelCode: 'GN-0000+GNR-010',
              barcode: null,
              officialPriceCents: null,
              coverUrl: 'https://cdn.example.com/mgsd-00r.jpg',
              brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
            },
          ];
        },
      },
      platformListing: {
        async findMany() {
          return [];
        },
        async upsert(args) {
          listingUpserts.push(args);
          return args.create;
        },
      },
      priceSnapshot: {
        async findMany() {
          return [];
        },
        async findUnique() {
          return null;
        },
        async upsert(args) {
          return args.create;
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
        return [];
      },
    };

    const service = new OfferClassifyService(prisma, redis, adapters);

    // 40.00 CNY 疑似定金单条报价（同批其余均为定金被 L0 滤除）应被拦截为 AMBIGUOUS / price_suspicious
    const leakReport = await service.classifyOffers([
      makeOffer({
        externalItemId: 'tb-mgsd-00r-40',
        title: '万代 MGSD 高达OOR 00 Raiser 00R 双零强化模组 拼装模型',
        originalPriceAmount: 4000,
      }),
      makeOffer({
        externalItemId: 'tb-mgsd-00r-deposit',
        title: '万代 MGSD 00 Raiser 定金 预定',
        originalPriceAmount: 2000,
      }),
    ]);

    assert.equal(leakReport.rejected.length, 1);
    assert.equal(leakReport.matched.length, 0);
    assert.equal(leakReport.ambiguous.length, 1);
    assert.equal(leakReport.ambiguous[0].classification.reason, 'price_suspicious');
    assert.equal(leakReport.persistedCount, 0);
    assert.equal(listingUpserts.length, 0);

    // 正常价格（240.00 CNY）的 MGSD 00 Raiser 正常 MATCHED 并落库
    const normalReport = await service.classifyOffers([
      makeOffer({
        externalItemId: 'tb-mgsd-00r-normal',
        title: '万代 MGSD 高达OOR 00 Raiser 00R 双零强化模组 拼装模型',
        originalPriceAmount: 24000,
      }),
    ]);

    assert.equal(normalReport.matched.length, 1);
    assert.equal(normalReport.matched[0].classification.productId, 'prod-mgsd-00r');
    assert.equal(normalReport.persistedCount, 1);
    assert.equal(listingUpserts.length, 1);
  });
});
