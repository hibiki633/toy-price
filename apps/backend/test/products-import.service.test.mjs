import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CurrencyCode, ToyCategory } from '@toy-price/api-types';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ImportProductsDto } from '../dist/products/dto/import-products.dto.js';
import { isPlaceholderCoverUrl } from '../dist/matching/offer-classify.service.js';
import {
  ProductsImportService,
  resolveCoverUrlForUpdate,
} from '../dist/products/products-import.service.js';
import {
  isPlaceholderCoverUrl as scriptIsPlaceholderCoverUrl,
  resolveCoverUrlForUpdate as scriptResolveCoverUrlForUpdate,
} from '../../../scripts/import-catalog.mjs';

function createPrismaMock({ brands = [], products = [] } = {}) {
  let idSeq = 1;
  const brandRows = brands.map((b) => ({ ...b }));
  const productRows = products.map((p) => ({ ...p }));
  const calls = {
    brandUpsert: [],
    productCreate: [],
    productUpdate: [],
  };

  return {
    calls,
    brandRows,
    productRows,
    brand: {
      async findUnique({ where }) {
        return brandRows.find((b) => b.name === where.name) ?? null;
      },
      async upsert({ where, update, create }) {
        calls.brandUpsert.push({ where, update, create });
        const existing = brandRows.find((b) => b.name === where.name);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const created = { id: `brand-${idSeq++}`, ...create };
        brandRows.push(created);
        return created;
      },
    },
    toyProduct: {
      async findUnique({ where }) {
        return productRows.find((p) => p.barcode === where.barcode) ?? null;
      },
      async findFirst({ where }) {
        return (
          productRows.find((p) => p.brandId === where.brandId && p.name === where.name) ?? null
        );
      },
      async create({ data }) {
        calls.productCreate.push(data);
        const created = { id: `prod-${idSeq++}`, ...data };
        productRows.push(created);
        return created;
      },
      async update({ where, data }) {
        calls.productUpdate.push({ where, data });
        const existing = productRows.find((p) => p.id === where.id);
        if (!existing) throw new Error(`Product ${where.id} not found`);
        Object.assign(existing, data);
        return existing;
      },
    },
  };
}

function createRedisMock() {
  const deletedPrefixes = [];
  return {
    deletedPrefixes,
    async delByPrefix(prefix) {
      deletedPrefixes.push(prefix);
      return 1;
    },
  };
}

function createFxMock(rate = 0.05) {
  return {
    async getJpyToCnyRate() {
      return {
        base: 'JPY',
        quote: 'CNY',
        rate,
        source: 'live',
        updatedAt: '2026-12-22T12:00:00.000Z',
      };
    },
  };
}

describe('ProductsImportService', () => {
  it('simulates counts in dryRun without writing DB or invalidating caches', async () => {
    const prisma = createPrismaMock({
      brands: [{ id: 'b-bandai', name: 'BANDAI SPIRITS', nameZh: '万代' }],
      products: [
        {
          id: 'p-1',
          name: 'MG 1/100 自由高达 Ver.2.0',
          brandId: 'b-bandai',
          barcode: '4573102615886',
        },
      ],
    });
    const redis = createRedisMock();
    let invalidated = 0;
    const classify = {
      invalidateProductCache() {
        invalidated += 1;
      },
    };
    const service = new ProductsImportService(prisma, redis, createFxMock(0.05), classify);

    const result = await service.importProducts({
      items: [
        {
          name: 'MG 1/100 自由高达 Ver.2.0',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102615886',
          coverUrl: 'https://placehold.co/400x400?text=MG+Freedom+2.0',
          officialCurrency: CurrencyCode.JPY,
          officialOriginalAmount: 4500,
        },
        {
          name: 'RG 1/144 神高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102633583',
          coverUrl: 'https://placehold.co/400x400?text=RG+God+Gundam',
          officialCurrency: CurrencyCode.JPY,
          officialOriginalAmount: 3500,
        },
      ],
    });

    assert.equal(result.dryRun, true);
    assert.equal(result.total, 2);
    assert.equal(result.created, 1);
    assert.equal(result.updated, 1);
    assert.equal(result.skipped, 0);
    assert.deepEqual(result.errors, []);
    assert.equal(result.jpyToCnyRate, 0.05);

    assert.equal(prisma.calls.brandUpsert.length, 0);
    assert.equal(prisma.calls.productCreate.length, 0);
    assert.equal(prisma.calls.productUpdate.length, 0);
    assert.equal(invalidated, 0);
    assert.equal(redis.deletedPrefixes.length, 0);
  });

  it('upserts idempotently by barcode and by brandId+name, converts JPY price, and invalidates caches', async () => {
    const prisma = createPrismaMock({
      brands: [
        { id: 'b-bandai', name: 'BANDAI SPIRITS', nameZh: '万代' },
        { id: 'b-popmart', name: 'POP MART', nameZh: '泡泡玛特' },
      ],
      products: [
        {
          id: 'p-barcode',
          name: 'MG 1/100 自由高达 Ver.2.0',
          brandId: 'b-bandai',
          barcode: '4573102615886',
        },
        {
          id: 'p-brand-name',
          name: 'DIMOO 梦里梦外系列盲盒（单盒）',
          brandId: 'b-popmart',
          barcode: null,
        },
      ],
    });
    const redis = createRedisMock();
    let invalidated = 0;
    const classify = {
      invalidateProductCache() {
        invalidated += 1;
      },
    };
    const service = new ProductsImportService(prisma, redis, createFxMock(0.05), classify);

    const result = await service.importProducts({
      dryRun: false,
      items: [
        // 1. 按 barcode 命中并自动按汇率 0.05 折算：4500 * 0.05 * 100 = 22500
        {
          name: 'MG 1/100 自由高达 Ver.2.0',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102615886',
          aliases: ['自由2.0', 'ZGMF-X10A'],
          coverUrl: 'https://placehold.co/400x400?text=MG+Freedom+2.0',
          releaseDate: '2016-04-29',
          officialCurrency: CurrencyCode.JPY,
          officialOriginalAmount: 4500,
        },
        // 2. 无 barcode 时按 brandId + name 命中已有记录并更新
        {
          name: 'DIMOO 梦里梦外系列盲盒（单盒）',
          category: ToyCategory.BLIND_BOX,
          brandName: 'POP MART',
          brandNameZh: '泡泡玛特',
          coverUrl: 'https://placehold.co/400x400?text=DIMOO+Dream',
          officialCurrency: CurrencyCode.CNY,
          officialOriginalAmount: 6900,
        },
        // 3. 新品牌 + 新商品，显式提供 officialPriceCents 不被覆盖
        {
          name: '52TOYS 蜡笔小新动感新生活系列盲盒（单盒）',
          category: ToyCategory.BLIND_BOX,
          brandName: '52TOYS',
          brandNameZh: '52TOYS',
          barcode: '6958985010016',
          aliases: { names: ['蜡笔小新盲盒'] },
          coverUrl: 'https://placehold.co/400x400?text=52TOYS+Shinchan',
          officialCurrency: CurrencyCode.CNY,
          officialOriginalAmount: 5900,
          officialPriceCents: 5800,
        },
        // 4. 同批次重复 barcode 应跳过不冲突
        {
          name: 'MG 1/100 自由高达 Ver.2.0 重复项',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102615886',
          coverUrl: 'https://placehold.co/400x400?text=MG+Freedom+Dup',
        },
      ],
    });

    assert.equal(result.dryRun, false);
    assert.equal(result.total, 4);
    assert.equal(result.created, 1);
    assert.equal(result.updated, 2);
    assert.equal(result.skipped, 1);
    assert.deepEqual(result.errors, []);
    assert.equal(result.jpyToCnyRate, 0.05);

    const updatedGundam = prisma.productRows.find((p) => p.id === 'p-barcode');
    assert.equal(updatedGundam.officialPriceCents, 22500);
    assert.equal(updatedGundam.releaseDate.toISOString(), '2016-04-29T00:00:00.000Z');

    const updatedDimoo = prisma.productRows.find((p) => p.id === 'p-brand-name');
    assert.equal(updatedDimoo.officialPriceCents, 6900);

    const created52Toys = prisma.productRows.find((p) => p.barcode === '6958985010016');
    assert.ok(created52Toys);
    assert.equal(created52Toys.officialPriceCents, 5800);

    assert.equal(invalidated, 1);
    assert.deepEqual(redis.deletedPrefixes, ['products:search:']);
  });

  it('validates ImportProductsDto with array/object aliases and rejects invalid dates', async () => {
    const validDto = plainToInstance(ImportProductsDto, {
      dryRun: false,
      items: [
        {
          name: 'HG 1/144 风灵高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          aliases: ['HG风灵', 'Aerial'],
          coverUrl: 'https://placehold.co/400x400?text=HG+Aerial',
          releaseDate: '2022-10-01',
          officialCurrency: CurrencyCode.JPY,
          officialOriginalAmount: 1300,
        },
        {
          name: 'SKULLPANDA 温度系列盲盒（单盒）',
          category: ToyCategory.BLIND_BOX,
          brandName: 'POP MART',
          brandNameZh: '泡泡玛特',
          aliases: { names: ['SP温度'] },
          coverUrl: 'https://placehold.co/400x400?text=SP+Temperature',
          officialCurrency: CurrencyCode.CNY,
          officialOriginalAmount: 6900,
        },
      ],
    });
    const validErrors = await validate(validDto, { whitelist: true, forbidNonWhitelisted: true });
    assert.equal(validErrors.length, 0);

    const invalidDto = plainToInstance(ImportProductsDto, {
      items: [
        {
          name: '日期错误商品',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          coverUrl: 'https://placehold.co/400x400?text=Bad+Date',
          releaseDate: '2026-02-31',
        },
      ],
    });
    const invalidErrors = await validate(invalidDto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    assert.ok(invalidErrors.length > 0);
  });

  it('backfills barcode on existing barcode-less product matched by brandId+name', async () => {
    const prisma = createPrismaMock({
      brands: [{ id: 'b-bandai', name: 'BANDAI SPIRITS', nameZh: '万代' }],
      products: [
        {
          id: 'p-no-bc',
          name: 'HG 1/144 风灵高达',
          brandId: 'b-bandai',
          barcode: null,
        },
      ],
    });
    const redis = createRedisMock();
    const service = new ProductsImportService(prisma, redis, createFxMock(0.05));

    const result = await service.importProducts({
      dryRun: false,
      items: [
        {
          name: 'HG 1/144 风灵高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102630308',
          coverUrl: 'https://placehold.co/400x400?text=HG+Aerial',
          officialCurrency: CurrencyCode.JPY,
          officialOriginalAmount: 1300,
        },
      ],
    });

    assert.equal(result.created, 0);
    assert.equal(result.updated, 1);
    assert.equal(prisma.productRows.length, 1);
    assert.equal(prisma.productRows[0].barcode, '4573102630308');
    assert.equal(prisma.productRows[0].officialPriceCents, 6500);
  });

  it('preserves existing real coverUrl when importing placeholder or empty coverUrl (barcode & brandId+name)', async () => {
    const realCoverBarcode = 'https://img.pddpic.com/mms-goods-image/2026-10-01/mb-sf.jpeg';
    const realCoverBrandName = 'https://img.pddpic.com/mms-goods-image/2026-10-01/robot-rx78.jpeg';
    const realCoverEmptyIncoming = 'https://img.pddpic.com/mms-goods-image/2026-10-01/mb-exia.jpeg';
    const realCoverBackfillBarcode = 'https://img.pddpic.com/mms-goods-image/2026-10-01/mr-sf.jpeg';

    const prisma = createPrismaMock({
      brands: [{ id: 'b-bandai', name: 'BANDAI SPIRITS', nameZh: '万代' }],
      products: [
        {
          id: 'p-real-bc',
          name: 'METAL BUILD 强袭自由高达',
          brandId: 'b-bandai',
          barcode: '4573102660001',
          coverUrl: realCoverBarcode,
        },
        {
          id: 'p-real-name',
          name: 'ROBOT魂 RX-78-2 元祖高达',
          brandId: 'b-bandai',
          barcode: null,
          coverUrl: realCoverBrandName,
        },
        {
          id: 'p-real-empty-in',
          name: 'METAL BUILD 能天使高达',
          brandId: 'b-bandai',
          barcode: null,
          coverUrl: realCoverEmptyIncoming,
        },
        {
          id: 'p-real-backfill-bc',
          name: 'METAL ROBOT魂 强袭自由高达',
          brandId: 'b-bandai',
          barcode: null,
          coverUrl: realCoverBackfillBarcode,
        },
      ],
    });
    const service = new ProductsImportService(prisma, createRedisMock(), createFxMock(0.05));

    const result = await service.importProducts({
      dryRun: false,
      items: [
        // 1. barcode 命中：已有真实主图 + 导入占位图 → 保留真实主图
        {
          name: 'METAL BUILD 强袭自由高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102660001',
          coverUrl: 'https://placehold.co/400x400?text=MB+Strike+Freedom',
        },
        // 2. brandId + name 命中：已有真实主图 + 导入占位图 → 保留真实主图
        {
          name: 'ROBOT魂 RX-78-2 元祖高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          coverUrl: 'https://placehold.co/400x400?text=ROBOT+RX-78-2',
        },
        // 3. 已有真实主图 + 导入空主图 → 保留真实主图
        {
          name: 'METAL BUILD 能天使高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          coverUrl: '   ',
        },
        // 4. barcode 未命中回退 brandId + name 补齐条码：已有真实主图 + 导入占位图 → 保留真实主图
        {
          name: 'METAL ROBOT魂 强袭自由高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102660002',
          coverUrl: 'https://via.placeholder.com/400x400',
        },
      ],
    });

    assert.equal(result.created, 0);
    assert.equal(result.updated, 4);
    assert.deepEqual(result.errors, []);

    assert.equal(prisma.productRows.find((p) => p.id === 'p-real-bc').coverUrl, realCoverBarcode);
    assert.equal(
      prisma.productRows.find((p) => p.id === 'p-real-name').coverUrl,
      realCoverBrandName,
    );
    assert.equal(
      prisma.productRows.find((p) => p.id === 'p-real-empty-in').coverUrl,
      realCoverEmptyIncoming,
    );
    assert.equal(
      prisma.productRows.find((p) => p.id === 'p-real-backfill-bc').coverUrl,
      realCoverBackfillBarcode,
    );
    assert.equal(
      prisma.productRows.find((p) => p.id === 'p-real-backfill-bc').barcode,
      '4573102660002',
    );
    // 确认 update payload 省略了 coverUrl 字段，避免覆盖写
    for (const call of prisma.calls.productUpdate) {
      assert.equal('coverUrl' in call.data, false);
    }
  });

  it('updates coverUrl when existing is placeholder/empty or incoming provides a new real coverUrl', async () => {
    const newRealCover1 = 'https://img.pddpic.com/mms-goods-image/2026-10-02/real-1.jpeg';
    const newRealCover2 = 'https://img.pddpic.com/mms-goods-image/2026-10-02/real-2.jpeg';
    const newPlaceholder = 'https://placehold.co/400x400?text=Updated+Placeholder';

    const prisma = createPrismaMock({
      brands: [{ id: 'b-bandai', name: 'BANDAI SPIRITS', nameZh: '万代' }],
      products: [
        {
          id: 'p-placeholder-to-real',
          name: 'HG 1/144 风灵高达',
          brandId: 'b-bandai',
          barcode: '4573102630308',
          coverUrl: 'https://placehold.co/400x400?text=Old+Aerial',
        },
        {
          id: 'p-placeholder-to-placeholder',
          name: 'RG 1/144 沙扎比',
          brandId: 'b-bandai',
          barcode: null,
          coverUrl: 'https://placehold.co/400x400?text=Old+Sazabi',
        },
        {
          id: 'p-real-to-new-real',
          name: 'PGU 1/60 元祖高达',
          brandId: 'b-bandai',
          barcode: '4573102607652',
          coverUrl: 'https://img.pddpic.com/mms-goods-image/2026-09-01/old-pgu.jpeg',
        },
        {
          id: 'p-placeholder-empty-in',
          name: 'MG 1/100 独角兽高达',
          brandId: 'b-bandai',
          barcode: null,
          coverUrl: 'https://placehold.co/400x400?text=Keep+Placeholder',
        },
      ],
    });
    const service = new ProductsImportService(prisma, createRedisMock(), createFxMock(0.05));

    const result = await service.importProducts({
      dryRun: false,
      items: [
        // 1. 已有占位图 + 导入真实主图 → 更新为真实主图
        {
          name: 'HG 1/144 风灵高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102630308',
          coverUrl: newRealCover1,
        },
        // 2. 已有占位图 + 导入占位图 → 正常更新
        {
          name: 'RG 1/144 沙扎比',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          coverUrl: newPlaceholder,
        },
        // 3. 已有真实主图 + 导入新真实主图 → 正常更新
        {
          name: 'PGU 1/60 元祖高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102607652',
          coverUrl: newRealCover2,
        },
        // 4. 已有占位图 + 导入空主图 → 保留已有占位图（不写空串）
        {
          name: 'MG 1/100 独角兽高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          coverUrl: '',
        },
      ],
    });

    assert.equal(result.created, 0);
    assert.equal(result.updated, 4);
    assert.deepEqual(result.errors, []);

    assert.equal(
      prisma.productRows.find((p) => p.id === 'p-placeholder-to-real').coverUrl,
      newRealCover1,
    );
    assert.equal(
      prisma.productRows.find((p) => p.id === 'p-placeholder-to-placeholder').coverUrl,
      newPlaceholder,
    );
    assert.equal(
      prisma.productRows.find((p) => p.id === 'p-real-to-new-real').coverUrl,
      newRealCover2,
    );
    assert.equal(
      prisma.productRows.find((p) => p.id === 'p-placeholder-empty-in').coverUrl,
      'https://placehold.co/400x400?text=Keep+Placeholder',
    );
  });

  it('rejects empty coverUrl when creating a new product in both dryRun and apply without polluting dedupe set', async () => {
    const prisma = createPrismaMock({
      brands: [{ id: 'b-bandai', name: 'BANDAI SPIRITS', nameZh: '万代' }],
      products: [],
    });
    const service = new ProductsImportService(prisma, createRedisMock(), createFxMock(0.05));

    const items = [
      {
        name: '新品空封面',
        category: ToyCategory.GUNDAM,
        brandName: 'BANDAI SPIRITS',
        brandNameZh: '万代',
        barcode: '4573102999999',
        coverUrl: '   ',
      },
      {
        name: '新品空封面',
        category: ToyCategory.GUNDAM,
        brandName: 'BANDAI SPIRITS',
        brandNameZh: '万代',
        barcode: '4573102999999',
        coverUrl: 'https://placehold.co/400x400?text=Valid',
      },
    ];

    const dryResult = await service.importProducts({ dryRun: true, items });
    assert.equal(dryResult.errors.length, 1);
    assert.match(dryResult.errors[0].message, /封面图 URL 不能为空/);
    assert.equal(dryResult.created, 1);
    assert.equal(dryResult.skipped, 0);

    const applyResult = await service.importProducts({ dryRun: false, items });
    assert.equal(applyResult.errors.length, 1);
    assert.equal(applyResult.created, 1);
    assert.equal(applyResult.skipped, 0);
    assert.equal(prisma.productRows.length, 1);
    assert.equal(prisma.productRows[0].coverUrl, 'https://placehold.co/400x400?text=Valid');
  });

  it('keeps scripts/import-catalog.mjs coverUrl protection consistent with backend service', () => {
    const real1 = 'https://img.pddpic.com/mms-goods-image/2026-10-01/a.jpeg';
    const real2 = 'https://img.pddpic.com/mms-goods-image/2026-10-02/b.jpeg';
    const ph1 = 'https://placehold.co/400x400?text=Old';
    const ph2 = 'https://placehold.co/400x400?text=New';

    const urls = [null, undefined, '', '   ', ph1, 'https://VIA.PLACEHOLDER.COM/400', real1];
    for (const url of urls) {
      assert.equal(scriptIsPlaceholderCoverUrl(url), isPlaceholderCoverUrl(url));
    }

    const cases = [
      [real1, ph1, undefined],
      [real1, '', undefined],
      [real1, '   ', undefined],
      [real1, real2, real2],
      [ph1, real1, real1],
      [ph1, ph2, ph2],
      [ph1, '', undefined],
      ['', real1, real1],
      ['', ph1, ph1],
    ];

    for (const [existing, incoming, expected] of cases) {
      assert.equal(resolveCoverUrlForUpdate(existing, incoming), expected);
      assert.equal(scriptResolveCoverUrlForUpdate(existing, incoming), expected);
    }
  });

  it('sanitizes per-item error messages and cross-key deduplicates barcode row followed by same brand+name without barcode', async () => {
    const prisma = createPrismaMock({
      brands: [{ id: 'b-bandai', name: 'BANDAI SPIRITS', nameZh: '万代' }],
      products: [],
    });
    const originalCreate = prisma.toyProduct.create;
    prisma.toyProduct.create = async (args) => {
      if (args.data.name === '触发脱敏错误商品') {
        throw new Error(
          'DB error mysql://toyprice:superSecretPass@127.0.0.1:3306/toy_price token=abc12345',
        );
      }
      return originalCreate(args);
    };

    const service = new ProductsImportService(prisma, createRedisMock(), createFxMock(0.05));
    const result = await service.importProducts({
      dryRun: false,
      items: [
        {
          name: 'RG 1/144 神高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          barcode: '4573102633583',
          coverUrl: 'https://placehold.co/400x400?text=God',
        },
        // 同批次随后出现同品牌同名的无条码重复行，应直接跳过而非二次写入
        {
          name: 'RG 1/144 神高达',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          coverUrl: 'https://placehold.co/400x400?text=GodDup',
        },
        // 触发异常时返回的错误摘要应脱敏
        {
          name: '触发脱敏错误商品',
          category: ToyCategory.GUNDAM,
          brandName: 'BANDAI SPIRITS',
          brandNameZh: '万代',
          coverUrl: 'https://placehold.co/400x400?text=Err',
        },
      ],
    });

    assert.equal(result.created, 1);
    assert.equal(result.skipped, 1);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].name, '触发脱敏错误商品');
    assert.equal(result.errors[0].message.includes('superSecretPass'), false);
    assert.equal(result.errors[0].message.includes('abc12345'), false);
    assert.equal(result.errors[0].message.includes('[REDACTED]'), true);
    assert.equal(prisma.calls.productCreate.length, 1);
  });
});
