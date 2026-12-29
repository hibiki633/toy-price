import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NotFoundException } from '@nestjs/common';
import { JumpType, PlatformCode, SortOrder } from '@toy-price/api-types';
import {
  ProductsService,
  buildKeywordWhereClause,
  buildSearchCacheKey,
  expandSearchGradeAliases,
  sortSearchCandidates,
  tokenizeSearchKeyword,
} from '../dist/products/products.service.js';

function createMemoryRedis() {
  const store = new Map();
  const getCalls = [];
  const setCalls = [];

  return {
    store,
    getCalls,
    setCalls,
    async getJson(key) {
      getCalls.push(key);
      return store.has(key) ? store.get(key) : null;
    },
    async setJson(key, value, ttlSeconds) {
      setCalls.push({ key, value, ttlSeconds });
      store.set(key, value);
    },
  };
}

function makeProductRecord({
  id,
  name = `商品-${id}`,
  officialPriceCents = 20000,
  createdAt = new Date('2026-12-01T00:00:00.000Z'),
  updatedAt = new Date('2026-12-20T00:00:00.000Z'),
  listings = [],
}) {
  return {
    id,
    name,
    series: 'MG',
    modelCode: `CODE-${id}`,
    brandId: 'brand-1',
    brand: { id: 'brand-1', nameZh: '万代' },
    category: 'GUNDAM',
    coverUrl: `https://example.com/${id}.jpg`,
    officialPriceCents,
    createdAt,
    updatedAt,
    listings,
  };
}

function createTwoStagePrismaMock(allRecords) {
  const findManyCalls = [];
  const countCalls = [];

  const filterListings = (listings, where = {}) => {
    const filtered = listings.filter((item) => {
      if (where.inStock !== undefined && item.inStock !== where.inStock) return false;
      if (where.platform !== undefined && item.platform !== where.platform) return false;
      return true;
    });
    return [...filtered].sort((a, b) => a.cnyPriceCents - b.cnyPriceCents);
  };

  const prisma = {
    findManyCalls,
    countCalls,
    toyProduct: {
      async count(args) {
        countCalls.push(args);
        return allRecords.length;
      },
      async findMany(args) {
        findManyCalls.push(args);

        // 阶段 1：仅 select 轻量排序键
        if (args.select) {
          const listingWhere = args.select.listings?.where ?? {};
          const take = args.select.listings?.take;
          return allRecords.map((record) => {
            const matchedListings = filterListings(record.listings, listingWhere);
            const sliced = take !== undefined ? matchedListings.slice(0, take) : matchedListings;
            return {
              id: record.id,
              officialPriceCents: record.officialPriceCents,
              createdAt: record.createdAt,
              updatedAt: record.updatedAt,
              listings: sliced.map((l) => ({ cnyPriceCents: l.cnyPriceCents })),
            };
          });
        }

        // 阶段 2：按 id in (...) 回表（故意反序返回以验证按 pageIds 顺序重组）
        if (args.where?.id?.in) {
          const idSet = new Set(args.where.id.in);
          const listingWhere = args.include?.listings?.where ?? {};
          return allRecords
            .filter((record) => idSet.has(record.id))
            .reverse()
            .map((record) => ({
              ...record,
              listings: filterListings(record.listings, listingWhere),
            }));
        }

        // RELEVANCE 直接分页路径
        const listingWhere = args.include?.listings?.where ?? {};
        const skip = args.skip ?? 0;
        const take = args.take ?? allRecords.length;
        return allRecords.slice(skip, skip + take).map((record) => ({
          ...record,
          listings: filterListings(record.listings, listingWhere),
        }));
      },
    },
  };

  return prisma;
}

describe('ProductsService.search', () => {
  it('supports deterministic global cross-page sorting for PRICE_ASC, PRICE_DESC, and DISCOUNT_DESC', async () => {
    const records = [
      // p1: 最低价 30000，官方 20000 -> 溢价率 +50%
      makeProductRecord({
        id: 'p1',
        officialPriceCents: 20000,
        updatedAt: new Date('2026-12-21T10:00:00.000Z'),
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 30000 }],
      }),
      // p2: 最低价 15000，官方 20000 -> 溢价率 -25%
      makeProductRecord({
        id: 'p2',
        officialPriceCents: 20000,
        updatedAt: new Date('2026-12-21T09:00:00.000Z'),
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 15000 }],
      }),
      // p3: 最低价 24000，官方 40000 -> 溢价率 -40%（折扣最大）
      makeProductRecord({
        id: 'p3',
        officialPriceCents: 40000,
        updatedAt: new Date('2026-12-21T08:00:00.000Z'),
        listings: [{ platform: 'PINDUODUO', inStock: true, cnyPriceCents: 24000 }],
      }),
      // p4: 最低价 18000，官方 20000 -> 溢价率 -10%
      makeProductRecord({
        id: 'p4',
        officialPriceCents: 20000,
        updatedAt: new Date('2026-12-21T07:00:00.000Z'),
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 18000 }],
      }),
    ];

    const expectedOrders = [
      { sort: SortOrder.PRICE_ASC, ids: ['p2', 'p4', 'p3', 'p1'] },
      { sort: SortOrder.PRICE_DESC, ids: ['p1', 'p3', 'p4', 'p2'] },
      { sort: SortOrder.DISCOUNT_DESC, ids: ['p3', 'p2', 'p4', 'p1'] },
    ];

    for (const { sort, ids } of expectedOrders) {
      const prisma = createTwoStagePrismaMock(records);
      const redis = createMemoryRedis();
      const service = new ProductsService(prisma, redis);

      const page1 = await service.search({ sort, page: 1, pageSize: 2 });
      const page2 = await service.search({ sort, page: 2, pageSize: 2 });

      assert.equal(page1.total, 4);
      assert.equal(page1.hasMore, true);
      assert.equal(page2.total, 4);
      assert.equal(page2.hasMore, false);

      const combinedIds = [...page1.items.map((i) => i.id), ...page2.items.map((i) => i.id)];
      assert.deepEqual(combinedIds, ids);
      assert.equal(new Set(combinedIds).size, 4);

      // 每页仅执行 1 次阶段 1 查询 + 1 次仅包含当前页 2 个 ID 的回表查询
      assert.equal(prisma.findManyCalls.length, 4);
      assert.deepEqual(prisma.findManyCalls[1].where, { id: { in: ids.slice(0, 2) } });
      assert.deepEqual(prisma.findManyCalls[3].where, { id: { in: ids.slice(2, 4) } });
    }
  });

  it('sinks missing prices/official prices to bottom and breaks ties by updatedAt DESC then id ASC', () => {
    const t1 = new Date('2026-12-20T00:00:00.000Z');
    const t2 = new Date('2026-12-21T00:00:00.000Z');

    const candidates = [
      // 同价 10000，同官方价 10000（溢价 0%），时间较早
      { id: 'p-old', officialPriceCents: 10000, updatedAt: t1, lowestCnyPriceCents: 10000 },
      // 同价 10000，同官方价 10000（溢价 0%），时间最新，id 较大
      { id: 'p-new-b', officialPriceCents: 10000, updatedAt: t2, lowestCnyPriceCents: 10000 },
      // 同价 10000，同官方价 10000（溢价 0%），时间最新，id 较小
      { id: 'p-new-a', officialPriceCents: 10000, updatedAt: t2, lowestCnyPriceCents: 10000 },
      // 有报价 8000，但无官方发售价（DISCOUNT_DESC 应沉底）
      { id: 'p-no-official', officialPriceCents: null, updatedAt: t2, lowestCnyPriceCents: 8000 },
      // 无报价，时间较早
      {
        id: 'p-no-offer-old',
        officialPriceCents: 10000,
        updatedAt: t1,
        lowestCnyPriceCents: undefined,
      },
      // 无报价，时间较新
      {
        id: 'p-no-offer-new',
        officialPriceCents: 10000,
        updatedAt: t2,
        lowestCnyPriceCents: undefined,
      },
    ];

    assert.deepEqual(
      sortSearchCandidates(candidates, SortOrder.PRICE_ASC).map((c) => c.id),
      ['p-no-official', 'p-new-a', 'p-new-b', 'p-old', 'p-no-offer-new', 'p-no-offer-old'],
    );

    assert.deepEqual(
      sortSearchCandidates(candidates, SortOrder.PRICE_DESC).map((c) => c.id),
      ['p-new-a', 'p-new-b', 'p-old', 'p-no-official', 'p-no-offer-new', 'p-no-offer-old'],
    );

    assert.deepEqual(
      sortSearchCandidates(candidates, SortOrder.DISCOUNT_DESC).map((c) => c.id),
      ['p-new-a', 'p-new-b', 'p-old', 'p-no-offer-new', 'p-no-official', 'p-no-offer-old'],
    );
  });

  it('prioritizes products with in-stock offers over newer empty-offer products in RELEVANCE sort across pages', async () => {
    const t1 = new Date('2026-12-20T00:00:00.000Z');
    const t2 = new Date('2026-12-21T00:00:00.000Z');
    const t3 = new Date('2026-12-22T00:00:00.000Z');
    const t4 = new Date('2026-12-23T00:00:00.000Z');

    // 无报价商品更新时间最新，但在 RELEVANCE 排序下仍须排在所有有在售报价商品之后
    const candidates = [
      {
        id: 'empty-newest',
        officialPriceCents: 20000,
        updatedAt: t4,
        lowestCnyPriceCents: undefined,
      },
      {
        id: 'empty-newer',
        officialPriceCents: 20000,
        updatedAt: t3,
        lowestCnyPriceCents: undefined,
      },
      { id: 'priced-older', officialPriceCents: 20000, updatedAt: t1, lowestCnyPriceCents: 18000 },
      { id: 'priced-b', officialPriceCents: 20000, updatedAt: t2, lowestCnyPriceCents: 25000 },
      { id: 'priced-a', officialPriceCents: 20000, updatedAt: t2, lowestCnyPriceCents: 15000 },
    ];

    assert.deepEqual(
      sortSearchCandidates(candidates, SortOrder.RELEVANCE).map((c) => c.id),
      ['priced-a', 'priced-b', 'priced-older', 'empty-newest', 'empty-newer'],
    );

    const records = [
      // 无任何报价，updatedAt 最新
      makeProductRecord({
        id: 'empty-newest',
        updatedAt: t4,
        listings: [],
      }),
      // 仅有缺货报价（inStock: false），updatedAt 次新，同样视为无在售报价
      makeProductRecord({
        id: 'out-of-stock-newer',
        updatedAt: t3,
        listings: [{ platform: 'TAOBAO', inStock: false, cnyPriceCents: 12000 }],
      }),
      // 有在售报价，updatedAt 较旧
      makeProductRecord({
        id: 'priced-older',
        updatedAt: t1,
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 18000 }],
      }),
      // 有在售报价，updatedAt 较新
      makeProductRecord({
        id: 'priced-newer',
        updatedAt: t2,
        listings: [{ platform: 'PINDUODUO', inStock: true, cnyPriceCents: 22000 }],
      }),
    ];

    const prisma = createTwoStagePrismaMock(records);
    const service = new ProductsService(prisma, createMemoryRedis());

    const page1 = await service.search({ page: 1, pageSize: 2 });
    const page2 = await service.search({ page: 2, pageSize: 2 });

    assert.equal(page1.total, 4);
    assert.equal(page1.hasMore, true);
    assert.equal(page2.total, 4);
    assert.equal(page2.hasMore, false);

    assert.deepEqual(
      page1.items.map((item) => item.id),
      ['priced-newer', 'priced-older'],
    );
    assert.deepEqual(
      page2.items.map((item) => item.id),
      ['empty-newest', 'out-of-stock-newer'],
    );
    assert.equal(page2.items[0].offerCount, 0);
    assert.equal(page2.items[1].offerCount, 0);

    // RELEVANCE 统一走轻量两阶段查询，每页仅回表当前页 ID
    assert.equal(prisma.countCalls.length, 0);
    assert.equal(prisma.findManyCalls.length, 4);
    assert.deepEqual(prisma.findManyCalls[1].where, {
      id: { in: ['priced-newer', 'priced-older'] },
    });
    assert.deepEqual(prisma.findManyCalls[3].where, {
      id: { in: ['empty-newest', 'out-of-stock-newer'] },
    });
  });

  it('applies consistent inStock + platform filter to both sorting and returned listings', async () => {
    const records = [
      makeProductRecord({
        id: 'p1',
        officialPriceCents: 20000,
        listings: [
          // 淘宝更便宜，但按 PINDUODUO 筛选时不应计入最低价和报价数
          { platform: 'TAOBAO', inStock: true, cnyPriceCents: 10000 },
          { platform: 'PINDUODUO', inStock: true, cnyPriceCents: 18000 },
          { platform: 'PINDUODUO', inStock: false, cnyPriceCents: 9000 },
        ],
      }),
      makeProductRecord({
        id: 'p2',
        officialPriceCents: 20000,
        listings: [
          { platform: 'TAOBAO', inStock: true, cnyPriceCents: 19000 },
          { platform: 'PINDUODUO', inStock: true, cnyPriceCents: 16000 },
          { platform: 'PINDUODUO', inStock: true, cnyPriceCents: 17000 },
        ],
      }),
    ];

    // 1. 两阶段排序（PRICE_ASC）
    const prismaPrice = createTwoStagePrismaMock(records);
    const servicePrice = new ProductsService(prismaPrice, createMemoryRedis());
    const priceRes = await servicePrice.search({
      platform: 'PINDUODUO',
      sort: SortOrder.PRICE_ASC,
      page: 1,
      pageSize: 10,
    });

    assert.deepEqual(
      priceRes.items.map((item) => ({
        id: item.id,
        lowestCnyPriceCents: item.lowestCnyPriceCents,
        offerCount: item.offerCount,
      })),
      [
        { id: 'p2', lowestCnyPriceCents: 16000, offerCount: 2 },
        { id: 'p1', lowestCnyPriceCents: 18000, offerCount: 1 },
      ],
    );

    assert.deepEqual(prismaPrice.findManyCalls[0].where.listings.some, {
      inStock: true,
      platform: 'PINDUODUO',
    });
    assert.deepEqual(prismaPrice.findManyCalls[0].select.listings.where, {
      inStock: true,
      platform: 'PINDUODUO',
    });
    assert.deepEqual(prismaPrice.findManyCalls[1].include.listings.where, {
      inStock: true,
      platform: 'PINDUODUO',
    });

    // 2. RELEVANCE 同样走两阶段查询路径
    const prismaRel = createTwoStagePrismaMock(records);
    const serviceRel = new ProductsService(prismaRel, createMemoryRedis());
    const relRes = await serviceRel.search({
      platform: 'PINDUODUO',
      sort: SortOrder.RELEVANCE,
      page: 1,
      pageSize: 10,
    });

    assert.equal(relRes.items[0].lowestCnyPriceCents, 18000);
    assert.equal(relRes.items[0].offerCount, 1);
    assert.deepEqual(prismaRel.findManyCalls[0].where.listings.some, {
      inStock: true,
      platform: 'PINDUODUO',
    });
    assert.deepEqual(prismaRel.findManyCalls[0].select.listings.where, {
      inStock: true,
      platform: 'PINDUODUO',
    });
    assert.deepEqual(prismaRel.findManyCalls[1].include.listings.where, {
      inStock: true,
      platform: 'PINDUODUO',
    });
  });

  it('short-circuits with empty pagination without querying DB when minPriceCents > maxPriceCents', async () => {
    let dbQueried = false;
    const prisma = {
      toyProduct: {
        async count() {
          dbQueried = true;
          return 1;
        },
        async findMany() {
          dbQueried = true;
          return [];
        },
      },
    };
    const redis = createMemoryRedis();
    const service = new ProductsService(prisma, redis);

    const res = await service.search({
      minPriceCents: 30000,
      maxPriceCents: 10000,
      page: 2,
      pageSize: 10,
      sort: SortOrder.PRICE_ASC,
    });

    assert.deepEqual(res, {
      items: [],
      total: 0,
      page: 2,
      pageSize: 10,
      hasMore: false,
    });
    assert.equal(dbQueried, false);
    assert.equal(redis.getCalls.length, 0);
    assert.equal(redis.setCalls.length, 0);
  });

  it('normalizes cache keys across whitespace-padded keywords and different property orders', async () => {
    const keyA = buildSearchCacheKey(
      {
        keyword: '  自由高达  ',
        category: 'GUNDAM',
        brandId: 'b1',
        platform: 'TAOBAO',
        minPriceCents: 10000,
        maxPriceCents: 50000,
      },
      1,
      20,
      SortOrder.PRICE_ASC,
    );
    const keyB = buildSearchCacheKey(
      {
        maxPriceCents: 50000,
        platform: 'TAOBAO',
        minPriceCents: 10000,
        brandId: 'b1',
        category: 'GUNDAM',
        keyword: '自由高达',
      },
      1,
      20,
      SortOrder.PRICE_ASC,
    );
    assert.equal(keyA, keyB);

    // 仅包含空白字符的 keyword 与省略 keyword 应规范化为同一个 Key
    assert.equal(
      buildSearchCacheKey({ keyword: '   ' }, 1, 20, SortOrder.RELEVANCE),
      buildSearchCacheKey({}, 1, 20, SortOrder.RELEVANCE),
    );

    const records = [
      makeProductRecord({
        id: 'p1',
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 19900 }],
      }),
    ];
    const prisma = createTwoStagePrismaMock(records);
    const redis = createMemoryRedis();
    const service = new ProductsService(prisma, redis);

    const first = await service.search({
      keyword: '  自由高达  ',
      category: 'GUNDAM',
      page: 1,
      pageSize: 10,
      sort: SortOrder.RELEVANCE,
    });
    const second = await service.search({
      sort: SortOrder.RELEVANCE,
      pageSize: 10,
      page: 1,
      category: 'GUNDAM',
      keyword: '自由高达',
    });

    assert.deepEqual(second, first);
    assert.equal(redis.getCalls.length, 2);
    assert.equal(redis.getCalls[0], redis.getCalls[1]);
    assert.equal(redis.setCalls.length, 1);
    assert.equal(redis.setCalls[0].ttlSeconds, 300);
    // 第二次命中缓存，不重复查库（首次两阶段查询共调用 2 次 findMany，无 count 调用）
    assert.equal(prisma.countCalls.length, 0);
    assert.equal(prisma.findManyCalls.length, 2);
  });

  it('skips second-stage hydration query when requested page is beyond total results', async () => {
    const records = [
      makeProductRecord({
        id: 'p1',
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 15000 }],
      }),
    ];
    const prisma = createTwoStagePrismaMock(records);
    const service = new ProductsService(prisma, createMemoryRedis());

    const res = await service.search({
      sort: SortOrder.PRICE_ASC,
      page: 3,
      pageSize: 2,
    });

    assert.deepEqual(res, {
      items: [],
      total: 1,
      page: 3,
      pageSize: 2,
      hasMore: false,
    });
    // 仅调用一次阶段 1 查询，不发空 id: { in: [] } 的阶段 2 查询
    assert.equal(prisma.findManyCalls.length, 1);
  });

  it('expands mb/MB grade abbreviations into METAL BUILD name/series contains while keeping modelCode equals', async () => {
    const records = [
      makeProductRecord({
        id: 'p1',
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 15000 }],
      }),
    ];

    for (const rawKeyword of ['mb', 'MB', '  Mb  ']) {
      const expectedKw = rawKeyword.trim();
      const prisma = createTwoStagePrismaMock(records);
      const service = new ProductsService(prisma, createMemoryRedis());

      await service.search({ keyword: rawKeyword });

      const orClauses = prisma.findManyCalls[0].where.OR;
      assert.deepEqual(orClauses, [
        { name: { contains: expectedKw } },
        { series: { contains: expectedKw } },
        { modelCode: { equals: expectedKw } },
        { barcode: { equals: expectedKw } },
        { name: { contains: 'METAL BUILD' } },
        { series: { contains: 'METAL BUILD' } },
      ]);
      assert.equal(
        orClauses.some((clause) => clause.modelCode?.contains !== undefined),
        false,
      );
      assert.equal(
        orClauses.some((clause) => clause.modelCode?.equals === expectedKw),
        true,
      );
    }
  });

  it('expands mr/mr魂/robot魂/soc/gffmc grade abbreviations without affecting normal or prototype keywords', async () => {
    const records = [
      makeProductRecord({
        id: 'p1',
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 15000 }],
      }),
    ];

    // 纯函数映射覆盖（含空白、普通词、原型链属性名）
    assert.deepEqual(expandSearchGradeAliases(''), []);
    assert.deepEqual(expandSearchGradeAliases('   '), []);
    assert.deepEqual(expandSearchGradeAliases('  MR魂 '), ['METAL ROBOT魂', 'METAL ROBOT SPIRITS']);
    assert.deepEqual(expandSearchGradeAliases('robot魂'), ['ROBOT魂', 'ROBOT SPIRITS']);
    assert.deepEqual(expandSearchGradeAliases('gffmc'), ['GFFMC', 'METAL COMPOSITE']);
    assert.deepEqual(expandSearchGradeAliases('RX-78-2'), []);
    assert.deepEqual(expandSearchGradeAliases('constructor'), []);
    assert.deepEqual(expandSearchGradeAliases('__proto__'), []);
    assert.deepEqual(expandSearchGradeAliases('hasOwnProperty'), []);

    // 纯空白关键词不生成 OR 条件
    {
      const prisma = createTwoStagePrismaMock(records);
      const service = new ProductsService(prisma, createMemoryRedis());
      await service.search({ keyword: '   ' });
      assert.equal(prisma.findManyCalls[0].where.OR, undefined);
    }

    const cases = [
      {
        keyword: 'mr',
        expectedOr: [
          { name: { contains: 'mr' } },
          { series: { contains: 'mr' } },
          { modelCode: { equals: 'mr' } },
          { barcode: { equals: 'mr' } },
          { name: { contains: 'METAL ROBOT魂' } },
          { series: { contains: 'METAL ROBOT魂' } },
          { name: { contains: 'METAL ROBOT SPIRITS' } },
          { series: { contains: 'METAL ROBOT SPIRITS' } },
        ],
      },
      {
        keyword: 'MR魂',
        expectedOr: [
          { name: { contains: 'MR魂' } },
          { series: { contains: 'MR魂' } },
          { modelCode: { equals: 'MR魂' } },
          { barcode: { equals: 'MR魂' } },
          { name: { contains: 'METAL ROBOT魂' } },
          { series: { contains: 'METAL ROBOT魂' } },
          { name: { contains: 'METAL ROBOT SPIRITS' } },
          { series: { contains: 'METAL ROBOT SPIRITS' } },
        ],
      },
      {
        keyword: 'soc',
        expectedOr: [
          { name: { contains: 'soc' } },
          { series: { contains: 'soc' } },
          { modelCode: { equals: 'soc' } },
          { barcode: { equals: 'soc' } },
          { name: { contains: '超合金魂' } },
          { series: { contains: '超合金魂' } },
          { name: { contains: 'SOUL OF CHOGOKIN' } },
          { series: { contains: 'SOUL OF CHOGOKIN' } },
        ],
      },
      {
        // gffmc 忽略大小写去重，不重复生成 GFFMC 冗余 contains，仅追加 METAL COMPOSITE
        keyword: 'gffmc',
        expectedOr: [
          { name: { contains: 'gffmc' } },
          { series: { contains: 'gffmc' } },
          { modelCode: { equals: 'gffmc' } },
          { barcode: { equals: 'gffmc' } },
          { name: { contains: 'METAL COMPOSITE' } },
          { series: { contains: 'METAL COMPOSITE' } },
        ],
      },
      {
        // robot魂 同样忽略大小写去重，仅追加 ROBOT SPIRITS
        keyword: 'robot魂',
        expectedOr: [
          { name: { contains: 'robot魂' } },
          { series: { contains: 'robot魂' } },
          { modelCode: { equals: 'robot魂' } },
          { barcode: { equals: 'robot魂' } },
          { name: { contains: 'ROBOT SPIRITS' } },
          { series: { contains: 'ROBOT SPIRITS' } },
        ],
      },
      {
        // 普通型号关键词不受影响
        keyword: 'RX-78-2',
        expectedOr: [
          { name: { contains: 'RX-78-2' } },
          { series: { contains: 'RX-78-2' } },
          { modelCode: { equals: 'RX-78-2' } },
          { barcode: { equals: 'RX-78-2' } },
        ],
      },
      {
        // 原型链属性名不会误触发展开或抛错
        keyword: 'toString',
        expectedOr: [
          { name: { contains: 'toString' } },
          { series: { contains: 'toString' } },
          { modelCode: { equals: 'toString' } },
          { barcode: { equals: 'toString' } },
        ],
      },
    ];

    for (const { keyword, expectedOr } of cases) {
      const prisma = createTwoStagePrismaMock(records);
      const service = new ProductsService(prisma, createMemoryRedis());

      await service.search({ keyword });

      const orClauses = prisma.findManyCalls[0].where.OR;
      assert.deepEqual(orClauses, expectedOr);
      assert.equal(
        orClauses.some((clause) => clause.modelCode?.contains !== undefined),
        false,
      );
    }
  });

  it('bumps search cache key prefix to products:search:v2: and expands pgu synonym', async () => {
    const cacheKey = buildSearchCacheKey({ keyword: 'rg自由' }, 1, 20, SortOrder.RELEVANCE);
    assert.equal(cacheKey.startsWith('products:search:v2:'), true);

    assert.deepEqual(expandSearchGradeAliases('pgu'), ['PG UNLEASHED']);
    assert.deepEqual(expandSearchGradeAliases('  PGU  '), ['PG UNLEASHED']);

    const prisma = createTwoStagePrismaMock([
      makeProductRecord({
        id: 'p1',
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 15000 }],
      }),
    ]);
    const service = new ProductsService(prisma, createMemoryRedis());
    await service.search({ keyword: 'pgu' });

    assert.deepEqual(prisma.findManyCalls[0].where.OR, [
      { name: { contains: 'pgu' } },
      { series: { contains: 'pgu' } },
      { modelCode: { equals: 'pgu' } },
      { barcode: { equals: 'pgu' } },
      { name: { contains: 'PG UNLEASHED' } },
      { series: { contains: 'PG UNLEASHED' } },
    ]);
  });

  it('tokenizes multi-token, grade+CJK, CJK+grade, grade+serial, and modelCode queries accurately', () => {
    // 空白与全角空白切分、上限 8 token
    assert.deepEqual(tokenizeSearchKeyword(''), []);
    assert.deepEqual(tokenizeSearchKeyword('   　  '), []);
    assert.deepEqual(tokenizeSearchKeyword('rg　自由'), ['rg', '自由']);
    assert.deepEqual(tokenizeSearchKeyword('a b c d e f g h i j'), [
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
    ]);

    // 保留精确同义词键为单 token（不拆分 mr + 魂 / robot + 魂）
    assert.deepEqual(tokenizeSearchKeyword('mr魂'), ['mr魂']);
    assert.deepEqual(tokenizeSearchKeyword('robot魂'), ['robot魂']);
    assert.deepEqual(tokenizeSearchKeyword('mb'), ['mb']);
    assert.deepEqual(tokenizeSearchKeyword('pgu'), ['pgu']);

    // 粘连的线别 + 中文 & 中文 + 线别
    assert.deepEqual(tokenizeSearchKeyword('rg自由'), ['rg', '自由']);
    assert.deepEqual(tokenizeSearchKeyword('rg 自由'), ['rg', '自由']);
    assert.deepEqual(tokenizeSearchKeyword('mb自由'), ['mb', '自由']);
    assert.deepEqual(tokenizeSearchKeyword('mb 自由'), ['mb', '自由']);
    assert.deepEqual(tokenizeSearchKeyword('mr魂自由'), ['mr魂', '自由']);
    assert.deepEqual(tokenizeSearchKeyword('mr魂 自由'), ['mr魂', '自由']);
    assert.deepEqual(tokenizeSearchKeyword('自由rg'), ['自由', 'rg']);
    assert.deepEqual(tokenizeSearchKeyword('pg强袭'), ['pg', '强袭']);
    assert.deepEqual(tokenizeSearchKeyword('mgsd自由'), ['mgsd', '自由']);
    assert.deepEqual(tokenizeSearchKeyword('pgu元祖'), ['pgu', '元祖']);

    // 粘连与空格分隔的线别 + 编号（含 00 保留拆分）
    assert.deepEqual(tokenizeSearchKeyword('rg01'), ['rg', '01']);
    assert.deepEqual(tokenizeSearchKeyword('rg1'), ['rg', '1']);
    assert.deepEqual(tokenizeSearchKeyword('rg#01'), ['rg', '#01']);
    assert.deepEqual(tokenizeSearchKeyword('rg 01'), ['rg', '01']);
    assert.deepEqual(tokenizeSearchKeyword('rg #01'), ['rg', '#01']);
    assert.deepEqual(tokenizeSearchKeyword('rg14'), ['rg', '14']);
    assert.deepEqual(tokenizeSearchKeyword('rg #14'), ['rg', '#14']);
    assert.deepEqual(tokenizeSearchKeyword('robot魂58'), ['robot魂', '58']);
    assert.deepEqual(tokenizeSearchKeyword('robot魂 58'), ['robot魂', '58']);
    assert.deepEqual(tokenizeSearchKeyword('hguc001'), ['hguc', '001']);
    assert.deepEqual(tokenizeSearchKeyword('pg12'), ['pg', '12']);
    assert.deepEqual(tokenizeSearchKeyword('pg 12'), ['pg', '12']);
    assert.deepEqual(tokenizeSearchKeyword('rg00'), ['rg', '00']);
    assert.deepEqual(tokenizeSearchKeyword('mb00'), ['mb', '00']);

    // 不拆分机体型号编码
    assert.deepEqual(tokenizeSearchKeyword('RX-78-2'), ['RX-78-2']);
    assert.deepEqual(tokenizeSearchKeyword('ZGMF-X10A'), ['ZGMF-X10A']);
    assert.deepEqual(tokenizeSearchKeyword('RGZ-91B'), ['RGZ-91B']);
    assert.deepEqual(tokenizeSearchKeyword('MBF-P02'), ['MBF-P02']);
    assert.deepEqual(tokenizeSearchKeyword('rg ZGMF-X10A'), ['rg', 'ZGMF-X10A']);
  });

  it('builds safe multi-token, synonym, serial, and strict modelCode=equals where clauses without false positives', async () => {
    /** 递归断言任意嵌套 where 条件中的所有 modelCode 子句均只使用 equals（绝不使用 contains） */
    function assertModelCodeEqualsOnly(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) assertModelCodeEqualsOnly(item);
        return;
      }
      if ('modelCode' in node) {
        assert.equal(node.modelCode?.contains, undefined);
        assert.equal(typeof node.modelCode?.equals, 'string');
      }
      for (const value of Object.values(node)) {
        if (value && typeof value === 'object') {
          assertModelCodeEqualsOnly(value);
        }
      }
    }

    /** 模拟 MySQL 大小写不敏感匹配以验证 where 子句语义（防止 1/144 或 #10-#19 误命中） */
    function matchesPrismaWhere(product, where) {
      if (!where) return true;
      if (where.AND) {
        const list = Array.isArray(where.AND) ? where.AND : [where.AND];
        if (!list.every((clause) => matchesPrismaWhere(product, clause))) return false;
      }
      if (where.OR) {
        if (!where.OR.some((clause) => matchesPrismaWhere(product, clause))) return false;
      }
      for (const field of ['name', 'series', 'modelCode', 'barcode']) {
        const cond = where[field];
        if (!cond) continue;
        const val = typeof product[field] === 'string' ? product[field].toLowerCase() : '';
        if (cond.contains !== undefined && !val.includes(cond.contains.toLowerCase())) {
          return false;
        }
        if (cond.endsWith !== undefined && !val.endsWith(cond.endsWith.toLowerCase())) {
          return false;
        }
        if (cond.equals !== undefined && val !== cond.equals.toLowerCase()) {
          return false;
        }
      }
      return true;
    }

    const catalogFixtures = [
      {
        id: 'rg-01',
        name: 'RG 1/144 #01 RX-78-2 高达',
        series: 'RG 1/144',
        modelCode: 'RX-78-2',
        barcode: null,
      },
      {
        id: 'rg-05-freedom',
        name: 'RG 1/144 #05 自由高达',
        series: 'RG 1/144',
        modelCode: 'ZGMF-X10A',
        barcode: null,
      },
      {
        id: 'rg-10-z',
        name: 'RG 1/144 #10 Z高达',
        series: 'RG 1/144',
        modelCode: 'MSZ-006',
        barcode: null,
      },
      {
        id: 'rg-14-sf',
        name: 'RG 1/144 #14 强袭自由高达',
        series: 'RG 1/144',
        modelCode: 'ZGMF-X20A',
        barcode: null,
      },
      {
        id: 'rg-18-00r',
        name: 'RG 1/144 #18 00 RAISER',
        series: 'RG 1/144',
        modelCode: 'GN-0000+GNR-010',
        barcode: null,
      },
      {
        id: 'rg-19-astray',
        name: 'RG 1/144 #19 异端高达红色机',
        series: 'RG 1/144',
        modelCode: 'MBF-P02',
        barcode: null,
      },
      {
        id: 'pg-strike',
        name: 'PG 1/60 GAT-X105 强袭高达',
        series: 'PG 1/60',
        modelCode: 'GAT-X105',
        barcode: null,
      },
      {
        id: 'pg-12-astray',
        name: 'PG 1/60 PG12 MBF-P02 异端高达红色机',
        series: 'PG 1/60',
        modelCode: 'MBF-P02',
        barcode: null,
      },
      {
        id: 'pg-1-custom',
        name: 'PG 1/60 RX-78-2 高达改造套装#1 透明身体&光剑',
        series: 'PG 1/60 扩展装备',
        modelCode: null,
        barcode: null,
      },
      {
        id: 'pgu-rx78',
        name: 'PG UNLEASHED 1/60 RX-78-2 元祖高达',
        series: 'PG UNLEASHED 1/60',
        modelCode: 'RX-78-2',
        barcode: null,
      },
      {
        id: 'mgsd-freedom',
        name: 'MGSD ZGMF-X10A 自由高达',
        series: 'MGSD',
        modelCode: 'ZGMF-X10A',
        barcode: null,
      },
      {
        id: 'mb-freedom',
        name: 'METAL BUILD 自由高达',
        series: 'METAL BUILD',
        modelCode: 'ZGMF-X10A',
        barcode: null,
      },
      {
        id: 'mb-00-7s',
        name: 'METAL BUILD 00七剑高达',
        series: 'METAL BUILD',
        modelCode: 'GN-0000GNHW/7S',
        barcode: null,
      },
      {
        id: 'mr-sf',
        name: 'METAL ROBOT魂 强袭自由高达',
        series: 'METAL ROBOT魂',
        modelCode: 'ZGMF-X20A',
        barcode: null,
      },
      {
        id: 'robot-58',
        name: 'ROBOT魂 #58 高达试作1号机',
        series: 'ROBOT魂',
        modelCode: 'RX-78GP01',
        barcode: null,
      },
      {
        id: 'hguc-001',
        name: 'HGUC 1/144 #001 钢加农',
        series: 'HGUC 1/144',
        modelCode: 'RX-77-2',
        barcode: null,
      },
      {
        id: 'mg-freedom',
        name: 'MG 1/100 自由高达 Ver.2.0',
        series: 'MG 1/100',
        modelCode: 'ZGMF-X10A',
        barcode: null,
      },
    ];

    const semanticExpectations = [
      // Grade + CJK / CJK + Grade / 同义词逐词展开
      { keyword: 'rg自由', expectedIds: ['rg-05-freedom', 'rg-14-sf'] },
      { keyword: 'rg 自由', expectedIds: ['rg-05-freedom', 'rg-14-sf'] },
      { keyword: '自由rg', expectedIds: ['rg-05-freedom', 'rg-14-sf'] },
      { keyword: 'mb自由', expectedIds: ['mb-freedom'] },
      { keyword: 'mb 自由', expectedIds: ['mb-freedom'] },
      { keyword: 'mr魂自由', expectedIds: ['mr-sf'] },
      { keyword: 'mr魂 自由', expectedIds: ['mr-sf'] },
      { keyword: 'pg强袭', expectedIds: ['pg-strike'] },
      { keyword: 'mgsd自由', expectedIds: ['mgsd-freedom'] },
      { keyword: 'pgu元祖', expectedIds: ['pgu-rx78'] },
      // Grade + Serial（精准命中，不误命中 1/144 或 #10–#19）
      { keyword: 'rg01', expectedIds: ['rg-01'] },
      { keyword: 'rg1', expectedIds: ['rg-01'] },
      { keyword: 'rg 01', expectedIds: ['rg-01'] },
      { keyword: 'rg #01', expectedIds: ['rg-01'] },
      { keyword: 'rg#01', expectedIds: ['rg-01'] },
      { keyword: 'rg14', expectedIds: ['rg-14-sf'] },
      { keyword: 'rg #14', expectedIds: ['rg-14-sf'] },
      { keyword: 'robot魂58', expectedIds: ['robot-58'] },
      { keyword: 'robot魂 58', expectedIds: ['robot-58'] },
      { keyword: 'hguc001', expectedIds: ['hguc-001'] },
      { keyword: 'pg12', expectedIds: ['pg-12-astray'] },
      { keyword: 'pg 12', expectedIds: ['pg-12-astray'] },
      { keyword: 'pg1', expectedIds: ['pg-1-custom'] },
      // 00 非编号（Gundam 00 保持普通词元匹配）
      { keyword: 'rg00', expectedIds: ['rg-18-00r'] },
      { keyword: 'mb00', expectedIds: ['mb-00-7s'] },
      // 精确机体型号
      { keyword: 'RX-78-2', expectedIds: ['rg-01', 'pg-1-custom', 'pgu-rx78'] },
      {
        keyword: 'ZGMF-X10A',
        expectedIds: ['rg-05-freedom', 'mgsd-freedom', 'mb-freedom', 'mg-freedom'],
      },
      { keyword: 'rg ZGMF-X10A', expectedIds: ['rg-05-freedom'] },
    ];

    for (const { keyword, expectedIds } of semanticExpectations) {
      const where = buildKeywordWhereClause(keyword);
      assert.ok(where, `expected where clause for "${keyword}"`);
      assertModelCodeEqualsOnly(where);

      const matchedIds = catalogFixtures
        .filter((item) => matchesPrismaWhere(item, where))
        .map((item) => item.id);
      assert.deepEqual(matchedIds, expectedIds, `keyword="${keyword}" mismatch`);
    }

    // 显式验证通过 ProductsService.search 传入多 token 时也保持 modelCode 严格 equals
    for (const keyword of ['RX-78-2', 'ZGMF-X10A', 'rg ZGMF-X10A', 'rg01', 'mb自由', 'pg12']) {
      const prisma = createTwoStagePrismaMock([
        makeProductRecord({
          id: 'p1',
          listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 15000 }],
        }),
      ]);
      const service = new ProductsService(prisma, createMemoryRedis());
      await service.search({ keyword });
      assertModelCodeEqualsOnly(prisma.findManyCalls[0].where);
    }

    // 显式验证 rg00 不生成 #00 编号子句，而是普通 token 00
    const rg00Where = buildKeywordWhereClause('rg00');
    const rg00SecondTokenOr = rg00Where.OR[0].AND[1].OR;
    assert.deepEqual(rg00SecondTokenOr, [
      { name: { contains: '00' } },
      { series: { contains: '00' } },
      { modelCode: { equals: '00' } },
      { barcode: { equals: '00' } },
    ]);

    // 显式验证 pg12 包含 #12 / #012 / PG12 边界匹配子句
    const pg12Where = buildKeywordWhereClause('pg12');
    const pg12SecondTokenOr = pg12Where.OR[0].AND[1].OR;
    assert.deepEqual(pg12SecondTokenOr, [
      { name: { contains: '#12 ' } },
      { name: { endsWith: '#12' } },
      { name: { contains: '#012 ' } },
      { name: { endsWith: '#012' } },
      { name: { contains: 'PG12 ' } },
      { name: { endsWith: 'PG12' } },
    ]);

    // Task 179 #21: 小程序搜索「魂蓝 / 魂红 / soul blue / soul red」别名展开（含粘连中文拆分与 modelCode equals 保护）
    const soulCatalog = [
      {
        id: 'mb-sf-soul-blue',
        name: 'METAL BUILD 强袭自由高达 SOUL BLUE Ver.',
        series: 'METAL BUILD',
        modelCode: 'ZGMF-X20A',
        barcode: null,
      },
      {
        id: 'mb-sf-soul-blue-wings',
        name: 'METAL BUILD 强袭自由高达 SOUL BLUE 光翼',
        series: 'METAL BUILD 扩展装备',
        modelCode: null,
        barcode: null,
      },
      {
        id: 'mb-destiny-soul-red',
        name: 'METAL BUILD 命运高达 SOUL RED Ver.',
        series: 'METAL BUILD',
        modelCode: 'ZGMF-X42S',
        barcode: null,
      },
      {
        id: 'mb-sf-std',
        name: 'METAL BUILD 强袭自由高达',
        series: 'METAL BUILD',
        modelCode: 'ZGMF-X20A',
        barcode: null,
      },
    ];
    for (const [keyword, expectedIds] of [
      ['魂蓝', ['mb-sf-soul-blue', 'mb-sf-soul-blue-wings']],
      ['MB 魂蓝', ['mb-sf-soul-blue', 'mb-sf-soul-blue-wings']],
      ['mb魂蓝', ['mb-sf-soul-blue', 'mb-sf-soul-blue-wings']],
      ['强袭自由魂蓝', ['mb-sf-soul-blue', 'mb-sf-soul-blue-wings']],
      ['soul blue', ['mb-sf-soul-blue', 'mb-sf-soul-blue-wings']],
      ['魂红', ['mb-destiny-soul-red']],
      ['MB 魂红', ['mb-destiny-soul-red']],
      ['命运魂红', ['mb-destiny-soul-red']],
      ['soul red', ['mb-destiny-soul-red']],
    ]) {
      const where = buildKeywordWhereClause(keyword);
      assert.ok(where, `expected where clause for "${keyword}"`);
      assertModelCodeEqualsOnly(where);
      const matchedIds = soulCatalog
        .filter((item) => matchesPrismaWhere(item, where))
        .map((item) => item.id);
      assert.deepEqual(matchedIds, expectedIds, `soul alias search mismatch for "${keyword}"`);
    }
    assert.deepEqual(tokenizeSearchKeyword('强袭自由魂蓝'), ['强袭自由', '魂蓝']);
    assert.deepEqual(tokenizeSearchKeyword('命运魂红'), ['命运', '魂红']);
    assert.ok(expandSearchGradeAliases('魂蓝').includes('SOUL BLUE'));
    assert.ok(expandSearchGradeAliases('魂红').includes('SOUL RED'));
  });

  it('supports deterministic CREATED_ASC catalog sort unaffected by updatedAt/offer mutations without altering default RELEVANCE or user sorts', async () => {
    const c1 = new Date('2026-12-01T00:00:00.000Z');
    const c2 = new Date('2026-12-02T00:00:00.000Z');
    const c3 = new Date('2026-12-03T00:00:00.000Z');

    const records = [
      // 故意乱序存放以验证不依赖输入顺序
      makeProductRecord({
        id: 'p-c3',
        createdAt: c3,
        updatedAt: new Date('2026-12-10T00:00:00.000Z'),
        listings: [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 15000 }],
      }),
      makeProductRecord({
        id: 'p-c2-b',
        createdAt: c2,
        updatedAt: new Date('2026-12-11T00:00:00.000Z'),
        listings: [],
      }),
      makeProductRecord({
        id: 'p-c1',
        createdAt: c1,
        updatedAt: new Date('2026-12-05T00:00:00.000Z'),
        listings: [],
      }),
      makeProductRecord({
        id: 'p-c2-a',
        createdAt: c2,
        updatedAt: new Date('2026-12-12T00:00:00.000Z'),
        listings: [{ platform: 'PINDUODUO', inStock: true, cnyPriceCents: 25000 }],
      }),
    ];

    // 1. 纯函数校验 CREATED_ASC 严格按 createdAt ASC, id ASC，忽略 updatedAt 与在售报价
    const sortedBefore = sortSearchCandidates(
      records.map((r) => ({
        id: r.id,
        officialPriceCents: r.officialPriceCents,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        lowestCnyPriceCents: r.listings[0]?.cnyPriceCents,
      })),
      SortOrder.CREATED_ASC,
    );
    assert.deepEqual(
      sortedBefore.map((c) => c.id),
      ['p-c1', 'p-c2-a', 'p-c2-b', 'p-c3'],
    );

    // 2. 分页查询校验：显式传 orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]，且缓存键与 RELEVANCE 隔离
    assert.notEqual(
      buildSearchCacheKey({}, 1, 2, SortOrder.CREATED_ASC),
      buildSearchCacheKey({}, 1, 2, SortOrder.RELEVANCE),
    );

    const prismaBefore = createTwoStagePrismaMock(records);
    const serviceBefore = new ProductsService(prismaBefore, createMemoryRedis());
    const stablePage1Before = await serviceBefore.search({
      sort: SortOrder.CREATED_ASC,
      page: 1,
      pageSize: 2,
    });
    const stablePage2Before = await serviceBefore.search({
      sort: SortOrder.CREATED_ASC,
      page: 2,
      pageSize: 2,
    });
    assert.deepEqual(prismaBefore.findManyCalls[0].orderBy, [{ createdAt: 'asc' }, { id: 'asc' }]);
    assert.deepEqual(
      [...stablePage1Before.items, ...stablePage2Before.items].map((i) => i.id),
      ['p-c1', 'p-c2-a', 'p-c2-b', 'p-c3'],
    );

    // 3. 模拟回填 releaseDate / officialPriceCents 导致部分无报价商品 updatedAt 剧烈跳变并新增在售报价
    records[1].updatedAt = new Date('2026-12-28T15:00:00.000Z'); // p-c2-b
    records[2].updatedAt = new Date('2026-12-28T16:00:00.000Z'); // p-c1
    records[2].listings = [{ platform: 'TAOBAO', inStock: true, cnyPriceCents: 19900 }];

    const prismaAfter = createTwoStagePrismaMock(records);
    const serviceAfter = new ProductsService(prismaAfter, createMemoryRedis());
    const stablePage1After = await serviceAfter.search({
      sort: SortOrder.CREATED_ASC,
      page: 1,
      pageSize: 2,
    });
    const stablePage2After = await serviceAfter.search({
      sort: SortOrder.CREATED_ASC,
      page: 2,
      pageSize: 2,
    });
    // CREATED_ASC 分页切片严格不变
    assert.deepEqual(
      [...stablePage1After.items, ...stablePage2After.items].map((i) => i.id),
      ['p-c1', 'p-c2-a', 'p-c2-b', 'p-c3'],
    );

    // 4. 验证默认查询（小程序首页/搜索页不传 sort，默认 RELEVANCE）与 PRICE_ASC 未受任何副作用影响
    const prismaDefault = createTwoStagePrismaMock(records);
    const serviceDefault = new ProductsService(prismaDefault, createMemoryRedis());
    const defaultRes = await serviceDefault.search({ page: 1, pageSize: 10 });
    assert.equal(prismaDefault.findManyCalls[0].orderBy, undefined);
    // 有报价优先（p-c1 最新 updatedAt -> p-c2-a -> p-c3），无报价 p-c2-b 沉底
    assert.deepEqual(
      defaultRes.items.map((i) => i.id),
      ['p-c1', 'p-c2-a', 'p-c3', 'p-c2-b'],
    );

    const priceAscRes = await serviceDefault.search({
      sort: SortOrder.PRICE_ASC,
      page: 1,
      pageSize: 10,
    });
    assert.deepEqual(
      priceAscRes.items.map((i) => i.id),
      ['p-c3', 'p-c1', 'p-c2-a', 'p-c2-b'],
    );
  });
});

describe('ProductsService.resolveOfferJump', () => {
  function createListingPrismaMock(listingsById) {
    return {
      platformListing: {
        async findUnique({ where }) {
          return listingsById.get(where.id) ?? null;
        },
      },
    };
  }

  it('throws NotFoundException when offer does not exist', async () => {
    const prisma = createListingPrismaMock(new Map());
    const service = new ProductsService(prisma, createMemoryRedis());

    await assert.rejects(() => service.resolveOfferJump('missing-offer'), NotFoundException);
  });

  it('returns fallback directly for unsupported platforms without querying Redis or adapter', async () => {
    const prisma = createListingPrismaMock(
      new Map([
        [
          'offer-xy-1',
          {
            id: 'offer-xy-1',
            platform: PlatformCode.XIANYU,
            externalItemId: 'xy-100',
            jumpType: JumpType.H5_LINK,
            jumpPayload: 'https://h5.m.goofish.com/item?id=100',
          },
        ],
      ]),
    );
    const redis = createMemoryRedis();
    let adapterCalled = 0;
    const adaptersService = {
      async generateOfferJump() {
        adapterCalled += 1;
        return null;
      },
    };

    const service = new ProductsService(prisma, redis, adaptersService);
    const res = await service.resolveOfferJump('offer-xy-1');

    assert.deepEqual(res, {
      offerId: 'offer-xy-1',
      platform: PlatformCode.XIANYU,
      jumpType: JumpType.H5_LINK,
      jumpPayload: 'https://h5.m.goofish.com/item?id=100',
      source: 'fallback',
    });
    assert.equal(redis.getCalls.length, 0);
    assert.equal(redis.setCalls.length, 0);
    assert.equal(adapterCalled, 0);
  });

  it('returns cached PDD miniProgram jump params when Redis hits', async () => {
    const prisma = createListingPrismaMock(
      new Map([
        [
          'offer-pdd-1',
          {
            id: 'offer-pdd-1',
            platform: PlatformCode.PINDUODUO,
            externalItemId: 'Y9cached123',
            jumpType: JumpType.MINI_PROGRAM,
            jumpPayload: 'pages/goods/detail?goods_sign=Y9cached123',
          },
        ],
      ]),
    );
    const redis = createMemoryRedis();
    redis.store.set('offer:jump:pdd:Y9cached123', {
      miniProgram: {
        appId: 'wx32540bd863b27570',
        path: 'package_a/welfare_coupon/welfare_coupon?goods_sign=Y9cached123',
      },
      fallbackUrl: 'https://p.pinduoduo.com/cached-short',
    });

    let adapterCalled = 0;
    const adaptersService = {
      async generateOfferJump() {
        adapterCalled += 1;
        return null;
      },
    };

    const service = new ProductsService(prisma, redis, adaptersService);
    const res = await service.resolveOfferJump('offer-pdd-1');

    assert.deepEqual(res, {
      offerId: 'offer-pdd-1',
      platform: PlatformCode.PINDUODUO,
      jumpType: JumpType.MINI_PROGRAM,
      jumpPayload: 'package_a/welfare_coupon/welfare_coupon?goods_sign=Y9cached123',
      miniProgram: {
        appId: 'wx32540bd863b27570',
        path: 'package_a/welfare_coupon/welfare_coupon?goods_sign=Y9cached123',
      },
      fallbackUrl: 'https://p.pinduoduo.com/cached-short',
      source: 'cache',
    });
    assert.equal(redis.getCalls.length, 1);
    assert.equal(redis.getCalls[0], 'offer:jump:pdd:Y9cached123');
    assert.equal(redis.setCalls.length, 0);
    assert.equal(adapterCalled, 0);
  });

  it('calls adaptersService on cache miss, writes Redis with TTL 1800, and returns source live', async () => {
    const prisma = createListingPrismaMock(
      new Map([
        [
          'offer-pdd-2',
          {
            id: 'offer-pdd-2',
            platform: PlatformCode.PINDUODUO,
            externalItemId: 'Y9live456',
            jumpType: JumpType.MINI_PROGRAM,
            jumpPayload: 'pages/goods/detail?goods_sign=Y9live456',
          },
        ],
      ]),
    );
    const redis = createMemoryRedis();
    const adapterCalls = [];
    const adaptersService = {
      async generateOfferJump(platform, externalItemId) {
        adapterCalls.push({ platform, externalItemId });
        return {
          miniProgram: {
            appId: 'wx32540bd863b27570',
            path: 'package_a/welfare_coupon/welfare_coupon?goods_sign=Y9live456',
          },
          fallbackUrl: 'https://p.pinduoduo.com/live-short',
        };
      },
    };

    const service = new ProductsService(prisma, redis, adaptersService);
    const res = await service.resolveOfferJump('offer-pdd-2');

    assert.deepEqual(res, {
      offerId: 'offer-pdd-2',
      platform: PlatformCode.PINDUODUO,
      jumpType: JumpType.MINI_PROGRAM,
      jumpPayload: 'package_a/welfare_coupon/welfare_coupon?goods_sign=Y9live456',
      miniProgram: {
        appId: 'wx32540bd863b27570',
        path: 'package_a/welfare_coupon/welfare_coupon?goods_sign=Y9live456',
      },
      fallbackUrl: 'https://p.pinduoduo.com/live-short',
      source: 'live',
    });
    assert.deepEqual(adapterCalls, [
      { platform: PlatformCode.PINDUODUO, externalItemId: 'Y9live456' },
    ]);
    assert.equal(redis.setCalls.length, 1);
    assert.equal(redis.setCalls[0].key, 'offer:jump:pdd:Y9live456');
    assert.equal(redis.setCalls[0].ttlSeconds, 1800);
    assert.deepEqual(redis.setCalls[0].value, {
      miniProgram: {
        appId: 'wx32540bd863b27570',
        path: 'package_a/welfare_coupon/welfare_coupon?goods_sign=Y9live456',
      },
      fallbackUrl: 'https://p.pinduoduo.com/live-short',
    });
  });

  it('gracefully falls back when adapter returns null, throws, or lacks miniProgram without exposing non-http placeholder paths', async () => {
    const prisma = createListingPrismaMock(
      new Map([
        [
          'offer-pdd-fallback-url',
          {
            id: 'offer-pdd-fallback-url',
            platform: PlatformCode.PINDUODUO,
            externalItemId: 'Y9fallbackUrl',
            jumpType: JumpType.MINI_PROGRAM,
            jumpPayload: 'pages/goods/detail?goods_sign=Y9fallbackUrl',
          },
        ],
        [
          'offer-pdd-null',
          {
            id: 'offer-pdd-null',
            platform: PlatformCode.PINDUODUO,
            externalItemId: 'Y9null',
            jumpType: JumpType.MINI_PROGRAM,
            jumpPayload: 'pages/goods/detail?goods_sign=Y9null',
          },
        ],
        [
          'offer-pdd-throw',
          {
            id: 'offer-pdd-throw',
            platform: PlatformCode.PINDUODUO,
            externalItemId: 'Y9throw',
            jumpType: JumpType.MINI_PROGRAM,
            jumpPayload: 'pages/goods/detail?goods_sign=Y9throw',
          },
        ],
        [
          'offer-pdd-invalid-fallback',
          {
            id: 'offer-pdd-invalid-fallback',
            platform: PlatformCode.PINDUODUO,
            externalItemId: 'Y9invalidFallback',
            jumpType: JumpType.MINI_PROGRAM,
            jumpPayload: 'pages/goods/detail?goods_sign=Y9invalidFallback',
          },
        ],
        [
          'offer-pdd-empty-ext-placeholder',
          {
            id: 'offer-pdd-empty-ext-placeholder',
            platform: PlatformCode.PINDUODUO,
            externalItemId: '   ',
            jumpType: JumpType.MINI_PROGRAM,
            jumpPayload: 'pages/goods/detail?goods_sign=Y9emptyExt',
          },
        ],
        [
          'offer-pdd-empty-ext-http',
          {
            id: 'offer-pdd-empty-ext-http',
            platform: PlatformCode.PINDUODUO,
            externalItemId: '',
            jumpType: JumpType.H5_LINK,
            jumpPayload: 'https://mobile.yangkeduo.com/goods.html?goods_id=12345',
          },
        ],
      ]),
    );
    const redis = createMemoryRedis();
    const adaptersService = {
      async generateOfferJump(_platform, externalItemId) {
        if (externalItemId === 'Y9fallbackUrl') {
          return { fallbackUrl: 'https://p.pinduoduo.com/only-short' };
        }
        if (externalItemId === 'Y9throw') {
          throw new Error('pdd generate failed');
        }
        if (externalItemId === 'Y9invalidFallback') {
          return { fallbackUrl: 'pages/goods/detail?goods_sign=Y9invalidFallback' };
        }
        return null;
      },
    };

    const service = new ProductsService(prisma, redis, adaptersService);

    const withFallbackUrl = await service.resolveOfferJump('offer-pdd-fallback-url');
    assert.deepEqual(withFallbackUrl, {
      offerId: 'offer-pdd-fallback-url',
      platform: PlatformCode.PINDUODUO,
      jumpType: JumpType.MINI_PROGRAM,
      jumpPayload: 'https://p.pinduoduo.com/only-short',
      fallbackUrl: 'https://p.pinduoduo.com/only-short',
      source: 'fallback',
    });

    const withNull = await service.resolveOfferJump('offer-pdd-null');
    assert.deepEqual(withNull, {
      offerId: 'offer-pdd-null',
      platform: PlatformCode.PINDUODUO,
      jumpType: JumpType.MINI_PROGRAM,
      jumpPayload: '',
      source: 'fallback',
    });

    const withThrow = await service.resolveOfferJump('offer-pdd-throw');
    assert.deepEqual(withThrow, {
      offerId: 'offer-pdd-throw',
      platform: PlatformCode.PINDUODUO,
      jumpType: JumpType.MINI_PROGRAM,
      jumpPayload: '',
      source: 'fallback',
    });

    const withInvalidFallback = await service.resolveOfferJump('offer-pdd-invalid-fallback');
    assert.deepEqual(withInvalidFallback, {
      offerId: 'offer-pdd-invalid-fallback',
      platform: PlatformCode.PINDUODUO,
      jumpType: JumpType.MINI_PROGRAM,
      jumpPayload: '',
      source: 'fallback',
    });

    const withEmptyExtPlaceholder = await service.resolveOfferJump(
      'offer-pdd-empty-ext-placeholder',
    );
    assert.deepEqual(withEmptyExtPlaceholder, {
      offerId: 'offer-pdd-empty-ext-placeholder',
      platform: PlatformCode.PINDUODUO,
      jumpType: JumpType.MINI_PROGRAM,
      jumpPayload: '',
      source: 'fallback',
    });

    const withEmptyExtHttp = await service.resolveOfferJump('offer-pdd-empty-ext-http');
    assert.deepEqual(withEmptyExtHttp, {
      offerId: 'offer-pdd-empty-ext-http',
      platform: PlatformCode.PINDUODUO,
      jumpType: JumpType.H5_LINK,
      jumpPayload: 'https://mobile.yangkeduo.com/goods.html?goods_id=12345',
      fallbackUrl: 'https://mobile.yangkeduo.com/goods.html?goods_id=12345',
      source: 'fallback',
    });

    assert.equal(redis.setCalls.length, 0);
  });

  it('returns cached Taobao copyCode when Redis hits offer:jump:taobao:<externalItemId>', async () => {
    const prisma = createListingPrismaMock(
      new Map([
        [
          'offer-tb-cached',
          {
            id: 'offer-tb-cached',
            platform: PlatformCode.TAOBAO,
            externalItemId: '654321000',
            jumpType: JumpType.H5_LINK,
            jumpPayload: 'https://s.click.taobao.com/t?e=cached',
          },
        ],
      ]),
    );
    const redis = createMemoryRedis();
    redis.store.set('offer:jump:taobao:654321000', {
      copyCode: '07￥ CZ0001 CachedTpwd￥ https://m.tb.cn/h.cached',
      fallbackUrl: 'https://s.click.taobao.com/t?e=cached',
    });

    let adapterCalled = 0;
    const adaptersService = {
      async generateOfferJump() {
        adapterCalled += 1;
        return null;
      },
    };

    const service = new ProductsService(prisma, redis, adaptersService);
    const res = await service.resolveOfferJump('offer-tb-cached');

    assert.deepEqual(res, {
      offerId: 'offer-tb-cached',
      platform: PlatformCode.TAOBAO,
      jumpType: JumpType.COPY_CODE,
      jumpPayload: '07￥ CZ0001 CachedTpwd￥ https://m.tb.cn/h.cached',
      copyCode: '07￥ CZ0001 CachedTpwd￥ https://m.tb.cn/h.cached',
      fallbackUrl: 'https://s.click.taobao.com/t?e=cached',
      source: 'cache',
    });
    assert.equal(redis.getCalls.length, 1);
    assert.equal(redis.getCalls[0], 'offer:jump:taobao:654321000');
    assert.equal(redis.setCalls.length, 0);
    assert.equal(adapterCalled, 0);
  });

  it('generates live Taobao copyCode on cache miss, writes Redis with TTL 1800, and tolerates Redis errors', async () => {
    const prisma = createListingPrismaMock(
      new Map([
        [
          'offer-tb-live',
          {
            id: 'offer-tb-live',
            platform: PlatformCode.TAOBAO,
            externalItemId: '777888999',
            jumpType: JumpType.H5_LINK,
            jumpPayload: '  //s.click.taobao.com/t?e=live123  ',
          },
        ],
      ]),
    );
    const redis = createMemoryRedis();
    const adapterCalls = [];
    const adaptersService = {
      async generateOfferJump(platform, target) {
        adapterCalls.push({ platform, target });
        return {
          copyCode: '08￥ CZ0002 LiveTpwd￥ https://m.tb.cn/h.live',
          fallbackUrl: 'https://s.click.taobao.com/t?e=live123',
        };
      },
    };

    const service = new ProductsService(prisma, redis, adaptersService);
    const res = await service.resolveOfferJump('offer-tb-live');

    assert.deepEqual(res, {
      offerId: 'offer-tb-live',
      platform: PlatformCode.TAOBAO,
      jumpType: JumpType.COPY_CODE,
      jumpPayload: '08￥ CZ0002 LiveTpwd￥ https://m.tb.cn/h.live',
      copyCode: '08￥ CZ0002 LiveTpwd￥ https://m.tb.cn/h.live',
      fallbackUrl: 'https://s.click.taobao.com/t?e=live123',
      source: 'live',
    });
    assert.deepEqual(adapterCalls, [
      { platform: PlatformCode.TAOBAO, target: 'https://s.click.taobao.com/t?e=live123' },
    ]);
    assert.equal(redis.setCalls.length, 1);
    assert.equal(redis.setCalls[0].key, 'offer:jump:taobao:777888999');
    assert.equal(redis.setCalls[0].ttlSeconds, 1800);
    assert.deepEqual(redis.setCalls[0].value, {
      copyCode: '08￥ CZ0002 LiveTpwd￥ https://m.tb.cn/h.live',
      fallbackUrl: 'https://s.click.taobao.com/t?e=live123',
    });

    // Redis 读写均抛异常时仍可实时生成并降级忽略缓存错误
    const brokenRedis = {
      async getJson() {
        throw new Error('redis down');
      },
      async setJson() {
        throw new Error('redis write failed');
      },
    };
    const resilientService = new ProductsService(prisma, brokenRedis, adaptersService);
    const resilientRes = await resilientService.resolveOfferJump('offer-tb-live');
    assert.equal(resilientRes.source, 'live');
    assert.equal(resilientRes.copyCode, '08￥ CZ0002 LiveTpwd￥ https://m.tb.cn/h.live');
  });

  it('gracefully falls back for Taobao offers without affiliate promo URL or when adapter fails', async () => {
    const prisma = createListingPrismaMock(
      new Map([
        [
          'offer-tb-detail-only',
          {
            id: 'offer-tb-detail-only',
            platform: PlatformCode.TAOBAO,
            externalItemId: '555001',
            jumpType: JumpType.H5_LINK,
            jumpPayload: 'https://item.taobao.com/item.htm?id=555001',
          },
        ],
        [
          'offer-tb-adapter-fail',
          {
            id: 'offer-tb-adapter-fail',
            platform: PlatformCode.TAOBAO,
            externalItemId: '555002',
            jumpType: JumpType.H5_LINK,
            jumpPayload: 'https://s.click.taobao.com/t?e=fail',
          },
        ],
        [
          'offer-tb-existing-copy',
          {
            id: 'offer-tb-existing-copy',
            platform: PlatformCode.TAOBAO,
            externalItemId: '555003',
            jumpType: JumpType.COPY_CODE,
            jumpPayload: '￥ExistingCode88￥',
          },
        ],
      ]),
    );
    const redis = createMemoryRedis();
    const adapterCalls = [];
    const adaptersService = {
      async generateOfferJump(platform, target) {
        adapterCalls.push({ platform, target });
        throw new Error('upstream error');
      },
    };

    const service = new ProductsService(prisma, redis, adaptersService);

    // 1. 普通商品详情链接不调适配器，直接降级返回既有详情链接
    const detailOnly = await service.resolveOfferJump('offer-tb-detail-only');
    assert.deepEqual(detailOnly, {
      offerId: 'offer-tb-detail-only',
      platform: PlatformCode.TAOBAO,
      jumpType: JumpType.H5_LINK,
      jumpPayload: 'https://item.taobao.com/item.htm?id=555001',
      fallbackUrl: 'https://item.taobao.com/item.htm?id=555001',
      source: 'fallback',
    });
    assert.equal(adapterCalls.length, 0);

    // 2. 合法推广链但适配器异常时降级返回推广链作为 jumpPayload 与 fallbackUrl
    const adapterFail = await service.resolveOfferJump('offer-tb-adapter-fail');
    assert.deepEqual(adapterFail, {
      offerId: 'offer-tb-adapter-fail',
      platform: PlatformCode.TAOBAO,
      jumpType: JumpType.H5_LINK,
      jumpPayload: 'https://s.click.taobao.com/t?e=fail',
      fallbackUrl: 'https://s.click.taobao.com/t?e=fail',
      source: 'fallback',
    });
    assert.equal(adapterCalls.length, 1);

    // 3. 库内已是合法淘口令时回退保留 copyCode 且不调用 tpwd.create
    const existingCopy = await service.resolveOfferJump('offer-tb-existing-copy');
    assert.deepEqual(existingCopy, {
      offerId: 'offer-tb-existing-copy',
      platform: PlatformCode.TAOBAO,
      jumpType: JumpType.COPY_CODE,
      jumpPayload: '￥ExistingCode88￥',
      copyCode: '￥ExistingCode88￥',
      source: 'fallback',
    });
    assert.equal(adapterCalls.length, 1);
    assert.equal(redis.setCalls.length, 0);
  });

  it('reuses offer:jump:taobao:<stableSuffix> Redis cache across rotated Taobao dynamic prefixes', async () => {
    const listingRow = {
      id: 'offer-tb-dynamic',
      platform: PlatformCode.TAOBAO,
      externalItemId: 'AobN6QPFzt4XvDy7ZnIJVZuvtn-GKppyOWefb64D4obZIno',
      jumpType: JumpType.H5_LINK,
      jumpPayload: 'https://s.click.taobao.com/t?e=dyn1',
    };
    const prisma = createListingPrismaMock(new Map([['offer-tb-dynamic', listingRow]]));
    const redis = createMemoryRedis();
    let adapterCalls = 0;
    const adaptersService = {
      async generateOfferJump(_platform, target) {
        adapterCalls += 1;
        return {
          copyCode: '08￥ CZ0009 StableTpwd￥ https://m.tb.cn/h.stable',
          fallbackUrl: target,
        };
      },
    };

    const service = new ProductsService(prisma, redis, adaptersService);

    // 第 1 次：实时生成淘口令并按稳定后缀写入 Redis
    const first = await service.resolveOfferJump('offer-tb-dynamic');
    assert.equal(first.source, 'live');
    assert.equal(first.copyCode, '08￥ CZ0009 StableTpwd￥ https://m.tb.cn/h.stable');
    assert.equal(redis.setCalls.length, 1);
    assert.equal(redis.setCalls[0].key, 'offer:jump:taobao:GKppyOWefb64D4obZIno');
    assert.equal(adapterCalls, 1);

    // 模拟 discover 更新了动态前缀，再次解析应直接命中同一稳定后缀 Redis 缓存
    listingRow.externalItemId = 'MWr8bdkcKtXeQXRgQgTYD7FQtA-GKppyOWefb64D4obZIno';
    listingRow.jumpPayload = 'https://s.click.taobao.com/t?e=dyn2';
    const second = await service.resolveOfferJump('offer-tb-dynamic');
    assert.equal(second.source, 'cache');
    assert.equal(second.copyCode, '08￥ CZ0009 StableTpwd￥ https://m.tb.cn/h.stable');
    assert.equal(adapterCalls, 1);
  });

  it('deduplicates concurrent cache-miss PDD and Taobao offer jumps via in-process singleflight and cleans up map', async () => {
    const prisma = createListingPrismaMock(
      new Map([
        [
          'offer-pdd-sf',
          {
            id: 'offer-pdd-sf',
            platform: PlatformCode.PINDUODUO,
            externalItemId: 'Y9singleflight1',
            jumpType: JumpType.MINI_PROGRAM,
            jumpPayload: 'pages/goods/detail?goods_sign=Y9singleflight1',
          },
        ],
        [
          'offer-tb-sf',
          {
            id: 'offer-tb-sf',
            platform: PlatformCode.TAOBAO,
            externalItemId: '888999000',
            jumpType: JumpType.H5_LINK,
            jumpPayload: 'https://s.click.taobao.com/t?e=singleflight',
          },
        ],
      ]),
    );
    const redis = createMemoryRedis();
    let pddCalls = 0;
    let tbCalls = 0;
    let releasePdd;
    let releaseTb;
    const pddGate = new Promise((resolve) => {
      releasePdd = resolve;
    });
    const tbGate = new Promise((resolve) => {
      releaseTb = resolve;
    });

    const adaptersService = {
      async generateOfferJump(platform, target) {
        if (platform === PlatformCode.PINDUODUO) {
          pddCalls += 1;
          await pddGate;
          return {
            miniProgram: {
              appId: 'wx32540bd863b27570',
              path: `package_a/welfare_coupon/welfare_coupon?goods_sign=${target}`,
            },
            fallbackUrl: 'https://p.pinduoduo.com/sf-short',
          };
        }
        tbCalls += 1;
        await tbGate;
        if (tbCalls === 1) {
          throw new Error('transient upstream error');
        }
        return {
          copyCode: '08￥ CZ0010 RetryTpwd￥ https://m.tb.cn/h.retry',
          fallbackUrl: target,
        };
      },
    };

    const service = new ProductsService(prisma, redis, adaptersService);

    // 1. PDD 并发 4 次缓存未命中请求仅触发 1 次上游转链
    const pddPromises = [
      service.resolveOfferJump('offer-pdd-sf'),
      service.resolveOfferJump('offer-pdd-sf'),
      service.resolveOfferJump('offer-pdd-sf'),
      service.resolveOfferJump('offer-pdd-sf'),
    ];
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(pddCalls, 1);
    releasePdd();
    const pddResults = await Promise.all(pddPromises);
    assert.equal(pddCalls, 1);
    assert.equal(redis.setCalls.length, 1);
    for (const result of pddResults) {
      assert.equal(result.source, 'live');
      assert.equal(result.miniProgram?.appId, 'wx32540bd863b27570');
    }
    assert.equal(service.offerJumpInFlight.size, 0);

    // 2. Taobao 并发 3 次缓存未命中请求仅触发 1 次上游转链；失败降级后 in-flight key 已清理，下一次可重试成功
    const tbPromises = [
      service.resolveOfferJump('offer-tb-sf'),
      service.resolveOfferJump('offer-tb-sf'),
      service.resolveOfferJump('offer-tb-sf'),
    ];
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(tbCalls, 1);
    releaseTb();
    const tbFirstBatch = await Promise.all(tbPromises);
    assert.equal(tbCalls, 1);
    for (const result of tbFirstBatch) {
      assert.equal(result.source, 'fallback');
    }
    assert.equal(service.offerJumpInFlight.size, 0);

    const tbRetry = await service.resolveOfferJump('offer-tb-sf');
    assert.equal(tbCalls, 2);
    assert.equal(tbRetry.source, 'live');
    assert.equal(tbRetry.copyCode, '08￥ CZ0010 RetryTpwd￥ https://m.tb.cn/h.retry');
    assert.equal(service.offerJumpInFlight.size, 0);
  });
});

describe('ProductsService.getDetail', () => {
  it('fetches latest 120 priceSnapshots in desc order and returns priceHistory in ascending chronological order', async () => {
    const findUniqueCalls = [];
    // 模拟数据库按 snapshotDate desc 取最新 120 条（此处用 3 条代表最新窗口，最新日期在前）
    const descSnapshots = [
      {
        snapshotDate: new Date('2026-12-24T00:00:00.000Z'),
        platform: PlatformCode.TAOBAO,
        cnyPriceCents: 18500,
      },
      {
        snapshotDate: new Date('2026-12-23T00:00:00.000Z'),
        platform: PlatformCode.PINDUODUO,
        cnyPriceCents: 18900,
      },
      {
        snapshotDate: new Date('2026-12-22T00:00:00.000Z'),
        platform: PlatformCode.TAOBAO,
        cnyPriceCents: 19500,
      },
    ];
    const originalOrderSnapshotDates = descSnapshots.map((s) => s.snapshotDate.toISOString());

    const prisma = {
      toyProduct: {
        async findUnique(args) {
          findUniqueCalls.push(args);
          return {
            id: 'prod-1',
            name: 'RG 自由高达',
            series: 'RG',
            modelCode: 'RG-05',
            brand: { id: 'b1', nameZh: '万代' },
            category: 'GUNDAM',
            coverUrl: 'https://example.com/rg-05.jpg',
            barcode: null,
            releaseDate: null,
            officialCurrency: 'JPY',
            officialOriginalAmount: 2500,
            officialPriceCents: 12500,
            listings: [
              {
                id: 'l-1',
                platform: PlatformCode.TAOBAO,
                externalItemId: 'tb-1',
                title: 'RG 自由高达',
                shopName: '模玩店',
                condition: 'NEW',
                currency: 'CNY',
                originalPriceAmount: 18500,
                cnyPriceCents: 18500,
                inStock: true,
                jumpType: JumpType.H5_LINK,
                jumpPayload: 'https://item.taobao.com/item.htm?id=1',
                lastSyncedAt: new Date('2026-12-24T08:00:00.000Z'),
              },
            ],
            priceSnapshots: descSnapshots,
          };
        },
      },
    };

    const service = new ProductsService(prisma, createMemoryRedis());
    const detail = await service.getDetail('prod-1');

    assert.equal(findUniqueCalls.length, 1);
    assert.deepEqual(findUniqueCalls[0].include.priceSnapshots, {
      orderBy: { snapshotDate: 'desc' },
      take: 120,
    });
    assert.deepEqual(detail.priceHistory, [
      { date: '2026-12-22', platform: PlatformCode.TAOBAO, cnyPriceCents: 19500 },
      { date: '2026-12-23', platform: PlatformCode.PINDUODUO, cnyPriceCents: 18900 },
      { date: '2026-12-24', platform: PlatformCode.TAOBAO, cnyPriceCents: 18500 },
    ]);
    // 确认未原地反转 Prisma 返回数组
    assert.deepEqual(
      descSnapshots.map((s) => s.snapshotDate.toISOString()),
      originalOrderSnapshotDates,
    );
  });

  it('computes lowestCnyPriceCents, premiumRatePercent, and offerCount from in-stock listings only while preserving out-of-stock offers in offers[]', async () => {
    const makePrisma = (listings) => ({
      toyProduct: {
        async findUnique() {
          return {
            id: 'prod-stock-1',
            name: 'MG 自由高达 2.0',
            series: 'MG',
            modelCode: 'ZGMF-X10A',
            brand: { id: 'b1', nameZh: '万代' },
            category: 'GUNDAM',
            coverUrl: 'https://example.com/freedom.jpg',
            barcode: null,
            releaseDate: null,
            officialCurrency: 'CNY',
            officialOriginalAmount: 20000,
            officialPriceCents: 20000,
            listings,
            priceSnapshots: [],
          };
        },
      },
    });

    const outOfStockOffer = {
      id: 'l-oos',
      platform: PlatformCode.TAOBAO,
      externalItemId: 'tb-oos',
      title: '缺货低价链接',
      shopName: '模玩店A',
      condition: 'NEW',
      currency: 'CNY',
      originalPriceAmount: 15000,
      cnyPriceCents: 15000,
      inStock: false,
      jumpType: JumpType.H5_LINK,
      jumpPayload: 'https://item.taobao.com/item.htm?id=oos',
      lastSyncedAt: new Date('2026-12-24T08:00:00.000Z'),
    };
    const inStockOffer = {
      id: 'l-in',
      platform: PlatformCode.PINDUODUO,
      externalItemId: 'pdd-in',
      title: '现货在售链接',
      shopName: '模玩店B',
      condition: 'NEW',
      currency: 'CNY',
      originalPriceAmount: 22000,
      cnyPriceCents: 22000,
      inStock: true,
      jumpType: JumpType.MINI_PROGRAM,
      jumpPayload: 'pages/goods/detail?goods_sign=pdd-in',
      lastSyncedAt: new Date('2026-12-24T08:00:00.000Z'),
    };

    // 1. 仅有无货报价时：lowestCnyPriceCents 为 null、premiumRatePercent 为 null、offerCount 为 0，无货报价仍在 offers 中单独展示
    const oosOnlyService = new ProductsService(makePrisma([outOfStockOffer]), createMemoryRedis());
    const oosOnlyDetail = await oosOnlyService.getDetail('prod-stock-1');
    assert.equal(oosOnlyDetail.lowestCnyPriceCents, null);
    assert.equal(oosOnlyDetail.premiumRatePercent, null);
    assert.equal(oosOnlyDetail.offerCount, 0);
    assert.equal(oosOnlyDetail.offers.length, 1);
    assert.equal(oosOnlyDetail.offers[0].id, 'l-oos');
    assert.equal(oosOnlyDetail.offers[0].inStock, false);

    // 2. 同时存在无货低价与在售高价时：最低价与 offerCount 仅统计在售报价，offers 保留全部报价
    const mixedService = new ProductsService(
      makePrisma([outOfStockOffer, inStockOffer]),
      createMemoryRedis(),
    );
    const mixedDetail = await mixedService.getDetail('prod-stock-1');
    assert.equal(mixedDetail.lowestCnyPriceCents, 22000);
    assert.equal(mixedDetail.premiumRatePercent, 10);
    assert.equal(mixedDetail.offerCount, 1);
    assert.equal(mixedDetail.offers.length, 2);

    // 3. 零报价时：lowestCnyPriceCents 为 null、offerCount 为 0
    const emptyService = new ProductsService(makePrisma([]), createMemoryRedis());
    const emptyDetail = await emptyService.getDetail('prod-stock-1');
    assert.equal(emptyDetail.lowestCnyPriceCents, null);
    assert.equal(emptyDetail.premiumRatePercent, null);
    assert.equal(emptyDetail.offerCount, 0);
    assert.deepEqual(emptyDetail.offers, []);
  });

  it('returns releaseDate on list & detail when present, omits when null, and triggers lazy fx sync without blocking', async () => {
    const records = [
      {
        ...makeProductRecord({ id: 'p-with-date' }),
        releaseDate: new Date('2018-08-01T00:00:00.000Z'),
      },
      {
        ...makeProductRecord({ id: 'p-no-date' }),
        releaseDate: null,
      },
    ];
    const prisma = createTwoStagePrismaMock(records);
    prisma.toyProduct.findUnique = async ({ where }) => {
      const found = records.find((r) => r.id === where.id);
      if (!found) return null;
      return {
        ...found,
        barcode: null,
        officialCurrency: 'JPY',
        officialOriginalAmount: 4500,
        priceSnapshots: [],
      };
    };

    const triggered = [];
    const mockFxService = {
      triggerLazyDailyRefreshIfNeeded(trigger) {
        triggered.push(trigger);
        return true;
      },
    };

    const service = new ProductsService(prisma, createMemoryRedis(), undefined, mockFxService);

    const listRes = await service.search({ page: 1, pageSize: 20 });
    const withDateItem = listRes.items.find((item) => item.id === 'p-with-date');
    const noDateItem = listRes.items.find((item) => item.id === 'p-no-date');
    assert.equal(withDateItem.releaseDate, '2018-08-01');
    assert.equal('releaseDate' in noDateItem, false);

    const detailWithDate = await service.getDetail('p-with-date');
    assert.equal(detailWithDate.releaseDate, '2018-08-01');

    const detailNoDate = await service.getDetail('p-no-date');
    assert.equal('releaseDate' in detailNoDate, false);

    assert.deepEqual(triggered, ['products_search', 'products_detail', 'products_detail']);
  });

  it('expands full-category colloquial/shorthand search aliases while keeping exact modelCode matching (170)', () => {
    // 1. 线别俗称/简写映射（含 DRAGON SCALE/龙鳞→MB，铁魂/卡叔萝卜魂→MR魂，ver. A.N.I.M.E.→ROBOT魂，真骨雕/真骨彫/SHF→SHF，SOC→超合金魂，Ver.Ka→MG Ver.Ka，钢普拉→拼装线）
    const synonymExpectations = [
      ['mb', ['METAL BUILD']],
      ['dragon scale', ['METAL BUILD', 'DRAGON SCALE']],
      ['龙鳞', ['METAL BUILD', 'DRAGON SCALE']],
      ['铁魂', ['METAL ROBOT魂']],
      ['mr魂卡版', ['METAL ROBOT魂 (Ka signature)', 'Ka signature']],
      ['mr魂kas', ['METAL ROBOT魂 (Ka signature)', 'Ka signature']],
      ['卡叔萝卜魂', ['METAL ROBOT魂 (Ka signature)', 'Ka signature']],
      ['r魂', ['ROBOT魂']],
      ['ver anime', ['ROBOT魂', 'ROBOT SPIRITS']],
      ['ver. a.n.i.m.e.', ['ROBOT魂', 'ROBOT SPIRITS']],
      ['真骨雕', ['SHF']],
      ['真骨彫', ['SHF']],
      ['s.h.f', ['SHF']],
      ['shfiguarts', ['SHF']],
      ['soc', ['超合金魂']],
      ['s.o.c.', ['超合金魂']],
      ['soul of chogokin', ['超合金魂']],
      ['ver.ka', ['Ver.Ka', 'MG Ver.Ka']],
      ['verka', ['Ver.Ka', 'MG Ver.Ka']],
      ['perfect grade', ['PG']],
      ['master grade', ['MG']],
      ['real grade', ['RG']],
      ['high grade', ['HG']],
      ['钢普拉', ['PG', 'MG', 'RG', 'HG']],
      ['gunpla', ['PG', 'MG', 'RG', 'HG']],
    ];
    for (const [query, expectedTerms] of synonymExpectations) {
      const tokens = tokenizeSearchKeyword(query);
      assert.ok(tokens.length >= 1, `expected non-empty tokens for "${query}"`);
      const expanded = tokens.flatMap((t) => expandSearchGradeAliases(t));
      for (const expected of expectedTerms) {
        assert.ok(
          expanded.includes(expected),
          `expected "${query}" expansion ${JSON.stringify(expanded)} to include "${expected}"`,
        );
      }
    }

    // 2. 多词英文短语切词验证（保留整体短语同时保留后续机体词）
    assert.deepEqual(tokenizeSearchKeyword('dragon scale 龙神丸'), ['dragon scale', '龙神丸']);
    assert.deepEqual(tokenizeSearchKeyword('soul of chogokin 魔神Z'), [
      'soul of chogokin',
      '魔神Z',
    ]);
    assert.deepEqual(tokenizeSearchKeyword('ver. a.n.i.m.e. 元祖'), ['ver. a.n.i.m.e.', '元祖']);

    // 3. 编号类词红线校验：GX-105 / MSZ-006 / RX-93 / ZGMF-X13A 必须坚持 modelCode: { equals } 精确匹配，严禁降级为模糊 contains
    for (const code of ['GX-105', 'MSZ-006', 'RX-93', 'ZGMF-X13A']) {
      const where = buildKeywordWhereClause(code);
      assert.ok(where, `expected non-null where clause for ${code}`);
      const orClauses = Array.isArray(where.AND) ? where.AND[0].OR : where.OR;
      assert.ok(Array.isArray(orClauses), `expected OR clauses for ${code}`);
      const modelCodeClauses = orClauses.filter((c) => 'modelCode' in c);
      assert.deepEqual(
        modelCodeClauses,
        [{ modelCode: { equals: code } }],
        `modelCode must stay exact equals for ${code}`,
      );
      assert.equal(
        modelCodeClauses.some((c) => 'contains' in c.modelCode),
        false,
        `modelCode must never use contains for ${code}`,
      );
    }
  });
});
