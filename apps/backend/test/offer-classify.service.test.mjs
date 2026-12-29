import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { DiscoverOffersDto } from '../dist/matching/dto/discover-offers.dto.js';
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

function makePaginatedHarness({
  products,
  existingListings = [],
  snapshots = [],
  pageHandler,
} = {}) {
  const listingUpserts = [];
  const snapshotUpserts = [];
  const platformCalls = [];
  const searchAllRawCalls = [];
  const sleeps = [];

  const catalog = products ?? [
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
    {
      id: 'prod-sp-temp',
      name: 'SKULLPANDA 温度系列盲盒（单盒）',
      aliases: ['SP温度', 'SKULLPANDA温度'],
      category: 'BLIND_BOX',
      series: 'SKULLPANDA 温度',
      modelCode: 'SP-TEMP-01',
      barcode: '6941848200011',
      officialPriceCents: 6900,
      coverUrl: 'https://cdn.example.com/sp.jpg',
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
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

  const prisma = {
    toyProduct: {
      async findMany(args) {
        const ids = args?.where?.id?.in;
        if (Array.isArray(ids)) {
          return catalog
            .filter((p) => ids.includes(p.id))
            .map((p) => ({ id: p.id, coverUrl: p.coverUrl }));
        }
        return catalog;
      },
    },
    platformListing: {
      async count({ where }) {
        return existingListings.filter(
          (row) =>
            row.productId === where.productId &&
            row.platform === where.platform &&
            (where.inStock === undefined || row.inStock === where.inStock),
        ).length;
      },
      async findMany() {
        return existingListings;
      },
      async upsert(args) {
        listingUpserts.push(args);
        return { id: `persisted-${listingUpserts.length}`, ...args.create };
      },
    },
    priceSnapshot: {
      async findMany({ where }) {
        return snapshots.filter((s) => s.productId === where.productId);
      },
      async findUnique() {
        return null;
      },
      async upsert(args) {
        snapshotUpserts.push(args);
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
    async searchPlatformRawWithStats(platform, keyword, limit, options) {
      platformCalls.push({ platform, keyword, limit, options });
      if (pageHandler) {
        return pageHandler(platform, keyword, limit, options);
      }
      return {
        offers: [],
        stat: {
          platform,
          status: 'ok',
          rawCount: 0,
          upstreamRawCount: 0,
          hasMore: false,
          durationMs: 10,
          retryCount: 0,
        },
      };
    },
    async searchAllRawWithStats(keyword, limit, options) {
      searchAllRawCalls.push({ keyword, limit, options });
      return {
        offers: [makeOffer({ externalItemId: 'tb-single-1' })],
        byPlatform: {
          TAOBAO: {
            platform: 'TAOBAO',
            status: 'ok',
            rawCount: 1,
            upstreamRawCount: 1,
            durationMs: 12,
            retryCount: 0,
          },
        },
      };
    },
  };

  const service = new OfferClassifyService(prisma, redis, adapters);
  const sleep = async (ms) => {
    sleeps.push(ms);
  };
  return {
    service,
    platformCalls,
    searchAllRawCalls,
    listingUpserts,
    snapshotUpserts,
    sleeps,
    sleep,
  };
}

describe('OfferClassifyService dynamic per-platform pagination & early-stop', () => {
  it('rejects targetValidPerPlatform without targetProductId with 400 BadRequest (service + DTO)', async () => {
    const harness = makePaginatedHarness();

    await assert.rejects(
      () =>
        harness.service.discoverAndClassify('MG 自由高达 2.0', 10, {
          dryRun: true,
          targetValidPerPlatform: 5,
        }),
      (err) => err instanceof BadRequestException && err.getStatus() === 400,
    );

    await assert.rejects(
      () =>
        harness.service.discoverAndClassify('MG 自由高达 2.0', 10, {
          dryRun: true,
          targetProductId: '   ',
          targetValidPerPlatform: 5,
        }),
      (err) => err instanceof BadRequestException && err.getStatus() === 400,
    );
    assert.equal(harness.platformCalls.length, 0);

    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    await assert.rejects(
      () =>
        pipe.transform(
          { keyword: 'MG 自由高达 2.0', targetValidPerPlatform: 5 },
          { type: 'body', metatype: DiscoverOffersDto },
        ),
      (err) => err instanceof BadRequestException && err.getStatus() === 400,
    );

    const validDto = await pipe.transform(
      {
        keyword: 'MG 自由高达 2.0',
        targetProductId: ' prod-freedom-2 ',
        targetValidPerPlatform: 5,
        maxPages: 3,
        emptyPageStop: 1,
        pageDelayMs: 1200,
        topUpExisting: true,
      },
      { type: 'body', metatype: DiscoverOffersDto },
    );
    assert.equal(validDto.targetProductId, 'prod-freedom-2');
    assert.equal(validDto.targetValidPerPlatform, 5);
  });

  it('stops early on target_reached counting ONLY deduplicated targetMatched (ignores crossMatched & cross-page duplicates, keeps lowest price)', async () => {
    const dynamicSuffix = 'STABLE1234567890ABCD';
    const harness = makePaginatedHarness({
      pageHandler: async (platform, _kw, _limit, opts) => {
        if (platform === 'PINDUODUO') {
          return {
            offers: [],
            stat: {
              platform: 'PINDUODUO',
              status: 'ok',
              rawCount: 0,
              upstreamRawCount: 0,
              hasMore: false,
              durationMs: 5,
              retryCount: 0,
            },
          };
        }
        if (opts.page === 1) {
          return {
            offers: [
              // 1 valid target
              makeOffer({
                externalItemId: `PREFIXAAAAAAAAAAAAAAAAAAAA-${dynamicSuffix}`,
                shopName: '模玩A店',
                originalPriceAmount: 23000,
              }),
              // crossMatched to SP blind box -> MUST NOT count toward target
              makeOffer({
                externalItemId: 'tb-cross-sp',
                title: '泡泡玛特 SKULLPANDA 温度系列盲盒 单盒 现货',
                shopName: '潮玩店',
                originalPriceAmount: 6900,
              }),
              // filtered deposit -> MUST NOT count
              makeOffer({
                externalItemId: 'tb-deposit',
                title: '万代 MG 1/100 自由高达2.0 定金',
                shopName: '预售店',
                originalPriceAmount: 5000,
              }),
            ],
            stat: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 3,
              upstreamRawCount: 3,
              durationMs: 20,
              retryCount: 0,
            },
          };
        }
        if (opts.page === 2) {
          return {
            offers: [
              // Same Taobao stable suffix with rotated prefix & lower price -> deduped, NOT inflated
              makeOffer({
                externalItemId: `PREFIXBBBBBBBBBBBBBBBBBBBB-${dynamicSuffix}`,
                shopName: '模玩A店',
                originalPriceAmount: 21500,
              }),
              // 2nd unique valid target -> hits targetValidPerPlatform=2
              makeOffer({
                externalItemId: 'tb-target-2',
                shopName: '模玩B店',
                originalPriceAmount: 22600,
              }),
            ],
            stat: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 2,
              upstreamRawCount: 2,
              durationMs: 25,
              retryCount: 0,
            },
          };
        }
        throw new Error('Should not fetch page 3 after target_reached');
      },
    });

    const report = await harness.service.discoverAndClassify('MG 自由高达 2.0', 10, {
      dryRun: false,
      targetProductId: 'prod-freedom-2',
      targetValidPerPlatform: 2,
      maxPages: 3,
      emptyPageStop: 1,
      pageDelayMs: 500,
      sleep: harness.sleep,
    });

    assert.equal(report.paginationByPlatform.TAOBAO.pagesFetched, 2);
    assert.equal(report.paginationByPlatform.TAOBAO.upstreamRawTotal, 5);
    assert.equal(report.paginationByPlatform.TAOBAO.dedupedUniqueTotal, 4);
    assert.equal(report.paginationByPlatform.TAOBAO.newValidTargetCount, 2);
    assert.equal(report.paginationByPlatform.TAOBAO.stopReason, 'target_reached');
    assert.equal(report.paginationByPlatform.PINDUODUO.stopReason, 'upstream_exhausted');
    // 跨页重复商品保留更低价 21500
    const targetMatches = report.matched.filter(
      (m) => m.classification.productId === 'prod-freedom-2',
    );
    assert.equal(targetMatches.length, 2);
    assert.equal(
      targetMatches.some((m) => m.cnyPriceCents === 21500),
      true,
    );
    // 统一落库仅执行一次，无重复写入
    assert.equal(harness.listingUpserts.length, 3); // 2 target + 1 crossMatched
    assert.deepEqual(harness.sleeps, [500]);
  });

  it('paginates platforms independently (Taobao stops page 1, PDD continues to page 2 with list_id from page 1)', async () => {
    const harness = makePaginatedHarness({
      pageHandler: async (platform, _kw, _limit, opts) => {
        if (platform === 'TAOBAO') {
          assert.equal(opts.page, 1);
          return {
            offers: [
              makeOffer({ externalItemId: 'tb-1', shopName: '店1', originalPriceAmount: 22500 }),
              makeOffer({ externalItemId: 'tb-2', shopName: '店2', originalPriceAmount: 22800 }),
            ],
            stat: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 2,
              upstreamRawCount: 2,
              durationMs: 10,
              retryCount: 0,
            },
          };
        }
        if (opts.page === 1) {
          assert.equal(opts.listId, undefined);
          return {
            offers: [
              makeOffer({
                platform: 'PINDUODUO',
                externalItemId: 'pdd-1',
                shopName: '拼多多1店',
                originalPriceAmount: 21900,
              }),
            ],
            stat: {
              platform: 'PINDUODUO',
              status: 'ok',
              rawCount: 1,
              upstreamRawCount: 10,
              listId: 'cursor-page-1-xyz',
              totalCount: 25,
              hasMore: true,
              durationMs: 15,
              retryCount: 0,
            },
          };
        }
        assert.equal(opts.page, 2);
        assert.equal(opts.listId, 'cursor-page-1-xyz');
        return {
          offers: [
            makeOffer({
              platform: 'PINDUODUO',
              externalItemId: 'pdd-2',
              shopName: '拼多多2店',
              originalPriceAmount: 22100,
            }),
          ],
          stat: {
            platform: 'PINDUODUO',
            status: 'ok',
            rawCount: 1,
            upstreamRawCount: 10,
            listId: 'cursor-page-1-xyz',
            totalCount: 25,
            hasMore: true,
            durationMs: 15,
            retryCount: 0,
          },
        };
      },
    });

    const report = await harness.service.discoverAndClassify('MG 自由高达 2.0', 10, {
      dryRun: true,
      targetProductId: 'prod-freedom-2',
      targetValidPerPlatform: 2,
      maxPages: 3,
      pageDelayMs: 0,
      sleep: harness.sleep,
    });

    assert.equal(report.paginationByPlatform.TAOBAO.pagesFetched, 1);
    assert.equal(report.paginationByPlatform.TAOBAO.stopReason, 'target_reached');
    assert.equal(report.paginationByPlatform.PINDUODUO.pagesFetched, 2);
    assert.equal(report.paginationByPlatform.PINDUODUO.stopReason, 'target_reached');
    assert.equal(report.paginationByPlatform.PINDUODUO.listIdUsed, true);
    const pddPage2Call = harness.platformCalls.find(
      (c) => c.platform === 'PINDUODUO' && c.options.page === 2,
    );
    assert.equal(pddPage2Call?.options.listId, 'cursor-page-1-xyz');
  });

  it('supports topUpExisting: stops with already_satisfied (0 calls) and fetches remaining shortfall', async () => {
    const harness = makePaginatedHarness({
      existingListings: [
        { id: 'e1', productId: 'prod-freedom-2', platform: 'TAOBAO', inStock: true },
        { id: 'e2', productId: 'prod-freedom-2', platform: 'TAOBAO', inStock: true },
        { id: 'e3', productId: 'prod-freedom-2', platform: 'TAOBAO', inStock: true },
        { id: 'e4', productId: 'prod-freedom-2', platform: 'PINDUODUO', inStock: true },
        { id: 'e5', productId: 'prod-freedom-2', platform: 'PINDUODUO', inStock: true },
        // out of stock should NOT count
        { id: 'e6', productId: 'prod-freedom-2', platform: 'PINDUODUO', inStock: false },
      ],
      pageHandler: async (platform, _kw, _limit, opts) => {
        if (platform === 'TAOBAO') {
          throw new Error('TAOBAO should not be called when already_satisfied');
        }
        assert.equal(opts.page, 1);
        return {
          offers: [
            makeOffer({
              platform: 'PINDUODUO',
              externalItemId: 'pdd-topup-1',
              shopName: '补齐店铺',
              originalPriceAmount: 22000,
            }),
          ],
          stat: {
            platform: 'PINDUODUO',
            status: 'ok',
            rawCount: 1,
            upstreamRawCount: 1,
            durationMs: 10,
            retryCount: 0,
          },
        };
      },
    });

    const report = await harness.service.discoverAndClassify('MG 自由高达 2.0', 10, {
      dryRun: true,
      targetProductId: 'prod-freedom-2',
      targetValidPerPlatform: 3,
      topUpExisting: true,
      maxPages: 3,
      pageDelayMs: 0,
      sleep: harness.sleep,
    });

    assert.equal(report.paginationByPlatform.TAOBAO.pagesFetched, 0);
    assert.equal(report.paginationByPlatform.TAOBAO.existingTargetCount, 3);
    assert.equal(report.paginationByPlatform.TAOBAO.stopReason, 'already_satisfied');
    assert.equal(report.byPlatform.TAOBAO.status, 'skipped');
    assert.equal(report.paginationByPlatform.PINDUODUO.pagesFetched, 1);
    assert.equal(report.paginationByPlatform.PINDUODUO.existingTargetCount, 2);
    assert.equal(report.paginationByPlatform.PINDUODUO.newValidTargetCount, 1);
    assert.equal(report.paginationByPlatform.PINDUODUO.stopReason, 'target_reached');
    assert.equal(harness.platformCalls.length, 1);
  });

  it('stops on duplicate_tail, empty_page_stop (including all-presale Taobao page), max_pages_reached, max_raw_reached, and rate_limit_or_circuit while retaining prior pages', async () => {
    // 1. duplicate_tail (TAOBAO) + empty_page_stop on all-presale page (PINDUODUO simulated with upstreamRawCount > 0, offers=[])
    const h1 = makePaginatedHarness({
      pageHandler: async (platform, _kw, _limit, _opts) => {
        if (platform === 'TAOBAO') {
          return {
            offers: [
              makeOffer({
                externalItemId: 'tb-dup-1',
                shopName: '重复店',
                originalPriceAmount: 22900,
              }),
            ],
            stat: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 1,
              upstreamRawCount: 5,
              durationMs: 10,
              retryCount: 0,
            },
          };
        }
        // All-presale filtered page: upstreamRawCount = 8, offers = []
        return {
          offers: [],
          stat: {
            platform: 'PINDUODUO',
            status: 'ok',
            rawCount: 0,
            upstreamRawCount: 8,
            durationMs: 10,
            retryCount: 0,
          },
        };
      },
    });
    const r1 = await h1.service.discoverAndClassify('MG 自由高达 2.0', 10, {
      dryRun: true,
      targetProductId: 'prod-freedom-2',
      targetValidPerPlatform: 5,
      maxPages: 3,
      emptyPageStop: 1,
      pageDelayMs: 0,
      sleep: h1.sleep,
    });
    assert.equal(r1.paginationByPlatform.TAOBAO.pagesFetched, 2);
    assert.equal(r1.paginationByPlatform.TAOBAO.stopReason, 'duplicate_tail');
    assert.equal(r1.paginationByPlatform.PINDUODUO.pagesFetched, 1);
    assert.equal(r1.paginationByPlatform.PINDUODUO.upstreamRawTotal, 8);
    assert.equal(r1.paginationByPlatform.PINDUODUO.stopReason, 'empty_page_stop');

    // 2. max_pages_reached (TAOBAO) + max_raw_reached (PINDUODUO)
    const h2 = makePaginatedHarness({
      pageHandler: async (platform, _kw, _limit, opts) => ({
        offers: [
          makeOffer({
            platform,
            externalItemId: `${platform}-p${opts.page}`,
            shopName: `店铺-${opts.page}`,
            originalPriceAmount: 22000 + opts.page * 100,
          }),
        ],
        stat: {
          platform,
          status: 'ok',
          rawCount: 1,
          upstreamRawCount: platform === 'PINDUODUO' ? 10 : 5,
          durationMs: 10,
          retryCount: 0,
        },
      }),
    });
    const r2 = await h2.service.discoverAndClassify('MG 自由高达 2.0', 10, {
      dryRun: true,
      targetProductId: 'prod-freedom-2',
      targetValidPerPlatform: 10,
      maxPages: 3,
      maxRawPerPlatform: 18,
      pageDelayMs: 0,
      sleep: h2.sleep,
    });
    // TAOBAO: 3 pages * 5 raw = 15 < 18 -> max_pages_reached
    assert.equal(r2.paginationByPlatform.TAOBAO.pagesFetched, 3);
    assert.equal(r2.paginationByPlatform.TAOBAO.stopReason, 'max_pages_reached');
    // PDD: 2 pages * 10 raw = 20 >= 18 -> max_raw_reached
    assert.equal(r2.paginationByPlatform.PINDUODUO.pagesFetched, 2);
    assert.equal(r2.paginationByPlatform.PINDUODUO.stopReason, 'max_raw_reached');

    // 3. rate_limit_or_circuit on page 2 retains page 1 offers
    const h3 = makePaginatedHarness({
      pageHandler: async (platform, _kw, _limit, opts) => {
        if (platform === 'TAOBAO') {
          return {
            offers: [],
            stat: {
              platform: 'TAOBAO',
              status: 'skipped',
              rawCount: 0,
              durationMs: 0,
              retryCount: 0,
              errorCode: 'LIMIT_ZERO',
            },
          };
        }
        if (opts.page === 1) {
          return {
            offers: [
              makeOffer({
                platform: 'PINDUODUO',
                externalItemId: 'pdd-before-limit',
                shopName: '限流前店铺',
                originalPriceAmount: 22200,
              }),
            ],
            stat: {
              platform: 'PINDUODUO',
              status: 'ok',
              rawCount: 1,
              upstreamRawCount: 10,
              durationMs: 10,
              retryCount: 0,
            },
          };
        }
        return {
          offers: [],
          stat: {
            platform: 'PINDUODUO',
            status: 'error',
            rawCount: 0,
            durationMs: 5,
            retryCount: 0,
            errorCode: 'DUO_ID_RESTRICTED',
            errorMessage: '[50001/40009] restricted',
          },
        };
      },
    });
    const r3 = await h3.service.discoverAndClassify('MG 自由高达 2.0', 10, {
      dryRun: true,
      targetProductId: 'prod-freedom-2',
      targetValidPerPlatform: 5,
      maxPages: 3,
      pageDelayMs: 0,
      sleep: h3.sleep,
    });
    assert.equal(r3.paginationByPlatform.PINDUODUO.stopReason, 'rate_limit_or_circuit');
    assert.equal(r3.paginationByPlatform.PINDUODUO.newValidTargetCount, 1);
    assert.equal(r3.matched.length, 1);
    assert.equal(r3.matched[0].offer.externalItemId, 'pdd-before-limit');
  });

  it('does NOT count Task 143 low-price floor (MGSD 00 raiser 40 CNY) toward targetValidPerPlatform', async () => {
    const harness = makePaginatedHarness({
      pageHandler: async (platform, _kw, _limit, opts) => {
        if (platform === 'PINDUODUO') {
          return {
            offers: [],
            stat: {
              platform: 'PINDUODUO',
              status: 'ok',
              rawCount: 0,
              upstreamRawCount: 0,
              hasMore: false,
              durationMs: 5,
              retryCount: 0,
            },
          };
        }
        if (opts.page === 1) {
          return {
            offers: [
              // 40 CNY -> below MGSD floor -> price_suspicious -> MUST NOT count
              makeOffer({
                externalItemId: 'tb-mgsd-40',
                title: '万代 MGSD 高达OOR 00 Raiser 00R 双零强化模组 拼装模型',
                shopName: '低价定金店',
                originalPriceAmount: 4000,
              }),
            ],
            stat: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 1,
              upstreamRawCount: 1,
              durationMs: 10,
              retryCount: 0,
            },
          };
        }
        return {
          offers: [
            // 240 CNY -> valid MGSD match
            makeOffer({
              externalItemId: 'tb-mgsd-240',
              title: '万代 MGSD 高达OOR 00 Raiser 00R 双零强化模组 拼装模型',
              shopName: '正规模玩店',
              originalPriceAmount: 24000,
            }),
          ],
          stat: {
            platform: 'TAOBAO',
            status: 'ok',
            rawCount: 1,
            upstreamRawCount: 1,
            durationMs: 10,
            retryCount: 0,
          },
        };
      },
    });

    const report = await harness.service.discoverAndClassify('MGSD 00 raiser', 10, {
      dryRun: true,
      targetProductId: 'prod-mgsd-00r',
      targetValidPerPlatform: 1,
      maxPages: 3,
      emptyPageStop: 2,
      pageDelayMs: 0,
      sleep: harness.sleep,
    });

    // Page 1's 40 CNY offer must NOT satisfy targetValidPerPlatform=1, so Taobao must proceed to page 2
    assert.equal(report.paginationByPlatform.TAOBAO.pagesFetched, 2);
    assert.equal(report.paginationByPlatform.TAOBAO.newValidTargetCount, 1);
    assert.equal(report.paginationByPlatform.TAOBAO.stopReason, 'target_reached');
    assert.equal(report.matched.length, 1);
    assert.equal(report.matched[0].offer.externalItemId, 'tb-mgsd-240');
    assert.equal(report.ambiguous.length, 1);
    assert.equal(report.ambiguous[0].classification.reason, 'price_suspicious');
  });

  it('preserves 100% backward compatibility when dynamic pagination fields are omitted', async () => {
    const harness = makePaginatedHarness();

    const report = await harness.service.discoverAndClassify('MG 自由高达 2.0', 5, {
      dryRun: true,
    });

    assert.equal(harness.searchAllRawCalls.length, 1);
    assert.equal(harness.platformCalls.length, 0);
    assert.equal(report.paginationByPlatform, undefined);
    assert.equal(report.totalInput, 1);
    assert.equal(report.matched.length, 1);
  });

  it('prevents inflated PDD median from misclassifying normal Taobao spot deals as price_suspicious while still catching deposits (146 #2)', async () => {
    const products = [
      {
        id: 'prod-mgsd-freedom-clear',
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
      },
    ];
    // 历史快照仅有拼多多高价样本（中位数 380 元）
    const pddSnapshots = [
      { productId: 'prod-mgsd-freedom-clear', platform: 'PINDUODUO', cnyPriceCents: 37500 },
      { productId: 'prod-mgsd-freedom-clear', platform: 'PINDUODUO', cnyPriceCents: 38000 },
      { productId: 'prod-mgsd-freedom-clear', platform: 'PINDUODUO', cnyPriceCents: 41000 },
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
          return pddSnapshots;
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

    // 场景 A：拼多多高溢价 380~420 元 + 淘宝单条正常现货好价 231 元 + 淘宝异常低价 80 元
    const report = await service.classifyOffers(
      [
        makeOffer({
          platform: 'PINDUODUO',
          externalItemId: 'pdd-1',
          shopName: '拼多多A店',
          title: '万代 高达基地限定 MGSD 自由高达 彩色透明版 拼装模型',
          originalPriceAmount: 38000,
        }),
        makeOffer({
          platform: 'PINDUODUO',
          externalItemId: 'pdd-2',
          shopName: '拼多多B店',
          title: '万代 高达基地限定 MGSD 自由高达 彩色透明版 拼装模型',
          originalPriceAmount: 40500,
        }),
        makeOffer({
          platform: 'PINDUODUO',
          externalItemId: 'pdd-3',
          shopName: '拼多多C店',
          title: '万代 高达基地限定 MGSD 自由高达 彩色透明版 拼装模型',
          originalPriceAmount: 42000,
        }),
        makeOffer({
          platform: 'TAOBAO',
          externalItemId: 'tb-good-231',
          shopName: '淘宝正规模玩店',
          title: '万代 高达基地限定 MGSD 自由高达 彩色透明版 拼装模型 现货',
          originalPriceAmount: 23100,
        }),
        makeOffer({
          platform: 'TAOBAO',
          externalItemId: 'tb-deposit-80',
          shopName: '淘宝低价异常店',
          title: '万代 高达基地限定 MGSD 自由高达 彩色透明版 拼装模型',
          originalPriceAmount: 8000,
        }),
      ],
      { dryRun: true },
    );

    const matchedIds = report.matched.map((m) => m.offer.externalItemId);
    assert.ok(matchedIds.includes('tb-good-231'), '淘宝 231 元彩透自由好价不应被拼多多中位数误杀');
    assert.equal(matchedIds.includes('tb-deposit-80'), false, '80 元异常低价仍应拦截');
    const suspicious = report.ambiguous.find((a) => a.offer.externalItemId === 'tb-deposit-80');
    assert.equal(suspicious?.classification.reason, 'price_suspicious');
  });

  it('enables official LED L0 context when targetProductId is an official LED SKU while blocking cheap/third-party LEDs (146 #4)', async () => {
    const products = [
      {
        id: 'prod-pg-unicorn-led',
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
        return [];
      },
    };
    const service = new OfferClassifyService(prisma, redis, adapters);

    const report = await service.classifyOffers(
      [
        makeOffer({
          externalItemId: 'tb-official-led-30',
          shopName: '官方模型店',
          title: '万代 PG 1/60 独角兽二号机 报丧女妖 LED发光灯30枚 灯组',
          originalPriceAmount: 78850,
        }),
        makeOffer({
          externalItemId: 'tb-official-led-ctx',
          shopName: '万代模型专营',
          title: '万代 PG 1/60 独角兽高达 LED灯组 现货',
          originalPriceAmount: 69900,
        }),
        makeOffer({
          externalItemId: 'tb-generic-led',
          shopName: '副厂灯组店',
          title: '通用 副厂 万代 PG 1/60 独角兽 LED灯组',
          originalPriceAmount: 19900,
        }),
        makeOffer({
          externalItemId: 'tb-cheap-led',
          shopName: '廉价灯组店',
          title: '万代 PG 1/60 独角兽 LED灯组',
          originalPriceAmount: 5900,
        }),
      ],
      { dryRun: true, targetProductId: 'prod-pg-unicorn-led' },
    );

    assert.deepEqual(
      report.matched.map((m) => m.offer.externalItemId),
      ['tb-official-led-30', 'tb-official-led-ctx'],
    );
    assert.deepEqual(
      report.rejected.map((r) => ({ id: r.offer.externalItemId, reason: r.reason })),
      [
        { id: 'tb-generic-led', reason: 'accessory:led' },
        { id: 'tb-cheap-led', reason: 'accessory:led' },
      ],
    );
  });

  it('blocks multi-edition 普通豪华夜战版 listings so normal RG EVA-01 offers (210-305 CNY) avoid price_suspicious (148 #5)', async () => {
    const products = [
      {
        id: 'rg-eva-01-regular',
        name: 'RG EVA 初号机',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      },
      {
        id: 'rg-eva-01-night',
        name: 'RG EVA 初号机 (夜间战斗式样)',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      },
      {
        id: 'rg-eva-01-dx',
        name: 'RG EVA 初号机 DX 运输台套装',
        aliases: { v: 2, brandKey: 'BANDAI', gundam: { grade: 'RG' } },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: null,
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
        return [];
      },
    };
    const service = new OfferClassifyService(prisma, redis, adapters);

    const report = await service.classifyOffers(
      [
        makeOffer({
          externalItemId: 'eva-multi-1',
          shopName: '多选店A',
          title: '万代 RG EVA 初号机 普通豪华夜战版 拼装模型',
          originalPriceAmount: 60900,
        }),
        makeOffer({
          externalItemId: 'eva-multi-2',
          shopName: '多选店B',
          title: '万代 RG EVA 初号机 普通豪华夜战版 现货',
          originalPriceAmount: 68000,
        }),
        makeOffer({
          externalItemId: 'eva-night-1',
          shopName: '夜战店',
          title: '万代 RG EVA 初号机 夜战版 拼装模型',
          originalPriceAmount: 49900,
        }),
        makeOffer({
          externalItemId: 'eva-reg-1',
          shopName: '现货店1',
          title: '万代 RG EVA 初号机 拼装模型 现货',
          originalPriceAmount: 21000,
        }),
        makeOffer({
          externalItemId: 'eva-reg-2',
          shopName: '现货店2',
          title: '万代 RG EVA 初号机 新世纪福音战士 拼装模型',
          originalPriceAmount: 26800,
        }),
        makeOffer({
          externalItemId: 'eva-reg-3',
          shopName: '现货店3',
          title: '万代 RG EVA 初号机 拼装模型',
          originalPriceAmount: 30500,
        }),
      ],
      { dryRun: true },
    );

    const matchedRegularIds = report.matched
      .filter((m) => m.classification.productId === 'rg-eva-01-regular')
      .map((m) => m.offer.externalItemId);
    assert.deepEqual(matchedRegularIds, ['eva-reg-1', 'eva-reg-2', 'eva-reg-3']);

    const matchedNightIds = report.matched
      .filter((m) => m.classification.productId === 'rg-eva-01-night')
      .map((m) => m.offer.externalItemId);
    assert.deepEqual(matchedNightIds, ['eva-night-1']);

    assert.equal(report.ambiguous.length, 0);
    assert.deepEqual(
      report.unmatched.map((u) => u.offer.externalItemId),
      ['eva-multi-1', 'eva-multi-2'],
    );
  });

  it('prevents high-priced direct-mail/outlier offers from triggering price_suspicious on normal RG EVA-01 (202-398 CNY) in empty-DB batch (151 #6)', async () => {
    const products = [
      {
        id: 'rg-eva-01-regular',
        name: 'RG EVA 初号机',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: 'EVANGELION系列' },
          gundam: { grade: 'RG' },
        },
        category: 'GUNDAM',
        series: 'RG EVANGELION',
        modelCode: null,
        barcode: null,
        officialPriceCents: 21600,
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
        return [];
      },
    };
    const service = new OfferClassifyService(prisma, redis, adapters);

    const normalPrices = [
      20200, 21500, 22800, 24500, 25900, 26800, 28500, 29900, 31800, 34500, 36900, 39800,
    ];
    const inflatedDirectMailPrices = [
      58000, 59900, 61000, 62000, 63000, 64000, 64500, 72000, 88000, 99900, 120000, 128000, 135000,
    ];
    const offers = [
      ...normalPrices.map((price, idx) =>
        makeOffer({
          externalItemId: `eva-normal-${idx + 1}`,
          shopName: `国内现货店${idx + 1}`,
          title: '万代 RG EVA 初号机 新世纪福音战士 拼装模型 现货',
          originalPriceAmount: price,
        }),
      ),
      ...inflatedDirectMailPrices.map((price, idx) =>
        makeOffer({
          externalItemId: `eva-jp-${idx + 1}`,
          shopName: `日本直邮高价店${idx + 1}`,
          title: '日本直邮 万代 RG EVA 初号机 拼装模型',
          originalPriceAmount: price,
        }),
      ),
    ];

    const report = await service.classifyOffers(offers, { dryRun: true });
    const matchedIds = new Set(report.matched.map((m) => m.offer.externalItemId));

    // 全部 12 条 202-398 元正常市价正品必须顺利放行，0 条触发 price_suspicious
    for (let i = 1; i <= normalPrices.length; i += 1) {
      assert.ok(
        matchedIds.has(`eva-normal-${i}`),
        `expected normal RG EVA-01 offer eva-normal-${i} (${normalPrices[i - 1] / 100} CNY) to be MATCHED`,
      );
    }
    const suspicious = report.ambiguous.filter(
      (entry) => entry.classification.reason === 'price_suspicious',
    );
    assert.equal(suspicious.length, 0);

    // 超官价 3 倍（> 648 元）的高价链接仍被拦为 price_outlier
    const outlierIds = report.ambiguous
      .filter((entry) => entry.classification.reason === 'price_outlier')
      .map((entry) => entry.offer.externalItemId);
    assert.ok(outlierIds.includes('eva-jp-8'));
    assert.ok(outlierIds.includes('eva-jp-13'));
  });

  it('exempts accessory:base strictly for METAL BUILD Crossbone Gundam X3 candidates and enforces <3x cap end-to-end (179 #18 & #22)', async () => {
    const products = [
      {
        id: 'mb-crossbone-x3',
        name: 'METAL BUILD 海盗高达X3',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '限定版' },
          gundam: { grade: 'METAL_BUILD' },
        },
        category: 'GUNDAM',
        series: 'METAL BUILD',
        modelCode: 'XM-X3',
        barcode: null,
        officialPriceCents: 118038,
        brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
      },
      {
        id: 'mb-crossbone-x1',
        name: 'METAL BUILD 海盗高达X1',
        aliases: {
          v: 2,
          brandKey: 'BANDAI',
          source: { subCategory: '普通版' },
          gundam: { grade: 'METAL_BUILD' },
        },
        category: 'GUNDAM',
        series: 'METAL BUILD',
        modelCode: 'XM-X1',
        barcode: null,
        officialPriceCents: 108958,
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
        return [];
      },
    };
    const service = new OfferClassifyService(prisma, redis, adapters);

    const offers = [
      // #18 放行：178 #3 & #4 高价 X3 含裸「地台」描述（会被常规 L0 判 accessory:base，仅 X3 候选定向豁免）
      makeOffer({
        externalItemId: 'x3-base-ok-1410',
        shopName: 'X3店A',
        title: '万代 魂限定 METAL BUILD MB 海盗高达X3 地台骷髅 日版全新有货',
        originalPriceAmount: 141000,
      }),
      makeOffer({
        externalItemId: 'x3-base-ok-1899',
        shopName: 'X3店B',
        title: '万代 魂限定 MB海盗高达X3 METAL BUILD 骷髅敢达 UC系地台现货',
        originalPriceAmount: 189900,
      }),
      // #18 继续拦截：显式纯地台 / <100 元 / 其他 L0 原因（散货）/ 非 X3 SKU（海盗 X1）
      makeOffer({
        externalItemId: 'x3-pure-base-blocked',
        shopName: '纯地台店',
        title: '万代 METAL BUILD 海盗高达X3 单独地台 现货',
        originalPriceAmount: 141000,
      }),
      makeOffer({
        externalItemId: 'x3-cheap-base-blocked',
        shopName: '低价地台店',
        title: '万代 METAL BUILD 海盗高达X3 地台骷髅',
        originalPriceAmount: 8800,
      }),
      makeOffer({
        externalItemId: 'x3-bulk-blocked',
        shopName: '散货店',
        title: '现货正版散货万代 魂限定 METAL BUILD MB 海盗高达X3 地台骷髅',
        originalPriceAmount: 25000,
      }),
      makeOffer({
        externalItemId: 'x1-base-must-not-exempt',
        shopName: 'X1店',
        title: '万代 METAL BUILD 海盗高达X1 地台骷髅 全新现货',
        originalPriceAmount: 150000,
      }),
      // #22 放行：< 3.0x 官价（3400 元 < 1180.38 * 3 = 3541.14 元）放行；¥99,999 仍拦截 price_outlier
      makeOffer({
        externalItemId: 'x3-under-3x-ok',
        shopName: '高价现货店',
        title: '万代 METAL BUILD 海盗高达X3 全新现货',
        originalPriceAmount: 340000,
      }),
      makeOffer({
        externalItemId: 'x3-99999-outlier',
        shopName: '占位天价店',
        title: '万代 METAL BUILD 海盗高达X3 全新现货',
        originalPriceAmount: 9999900,
      }),
    ];

    const report = await service.classifyOffers(offers, { dryRun: true });

    // 恒等式校验
    assert.equal(
      report.matched.length +
        report.ambiguous.length +
        report.unmatched.length +
        report.rejected.length,
      report.totalInput,
    );

    const matchedById = new Map(report.matched.map((m) => [m.offer.externalItemId, m]));
    assert.equal(matchedById.get('x3-base-ok-1410')?.classification.productId, 'mb-crossbone-x3');
    assert.equal(matchedById.get('x3-base-ok-1899')?.classification.productId, 'mb-crossbone-x3');
    assert.equal(matchedById.get('x3-under-3x-ok')?.classification.productId, 'mb-crossbone-x3');

    const rejectedById = new Map(report.rejected.map((r) => [r.offer.externalItemId, r.reason]));
    assert.equal(rejectedById.get('x3-pure-base-blocked'), 'accessory:base');
    assert.equal(rejectedById.get('x3-cheap-base-blocked'), 'accessory:base');
    assert.equal(rejectedById.get('x3-bulk-blocked'), 'bootleg:bulk_goods');
    assert.equal(rejectedById.get('x1-base-must-not-exempt'), 'accessory:base');

    const outlier = report.ambiguous.find((a) => a.offer.externalItemId === 'x3-99999-outlier');
    assert.equal(outlier?.classification.reason, 'price_outlier');
  });
});
