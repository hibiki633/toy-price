import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { AdaptersService } from '../dist/adapters/adapters.service.js';
import { AdminTokenGuard } from '../dist/common/admin-token.guard.js';
import { BackfillTaobaoPromoDto } from '../dist/matching/dto/backfill-taobao-promo.dto.js';
import { MatchingController } from '../dist/matching/matching.controller.js';
import {
  OfferClassifyService,
  deriveTaobaoBackfillKeyword,
  isPollutedTaobaoListing,
} from '../dist/matching/offer-classify.service.js';

function createBackfillHarness({ products = [], listings = [], taobaoSearchImpl } = {}) {
  const rows = listings.map((row) => ({ ...row }));
  const snapshotUpserts = [];
  const pddCalls = [];
  const taobaoCalls = [];
  let deletedCachePrefix = '';

  const prisma = {
    toyProduct: {
      async findMany(args) {
        const ids = args?.where?.id?.in;
        if (Array.isArray(ids)) {
          return products.filter((p) => ids.includes(p.id));
        }
        return products;
      },
      async update(args) {
        const found = products.find((p) => p.id === args.where.id);
        if (found && args.data?.coverUrl) {
          found.coverUrl = args.data.coverUrl;
        }
        return found;
      },
    },
    platformListing: {
      async findMany(args) {
        const where = args?.where ?? {};
        let result = rows.slice();
        if (where.platform) {
          result = result.filter((row) => row.platform === where.platform);
        }
        if (Array.isArray(where.productId?.in)) {
          result = result.filter((row) => where.productId.in.includes(row.productId));
        }
        if (Array.isArray(where.id?.in)) {
          result = result.filter((row) => where.id.in.includes(row.id));
        }
        if (Array.isArray(where.OR)) {
          result = result.filter((row) =>
            where.OR.some((cond) => {
              if (cond.platform && row.platform !== cond.platform) {
                return false;
              }
              if (cond.externalItemId && typeof cond.externalItemId === 'string') {
                return row.externalItemId === cond.externalItemId;
              }
              if (cond.externalItemId?.endsWith) {
                return row.externalItemId.endsWith(cond.externalItemId.endsWith);
              }
              if (Array.isArray(cond.productId?.in)) {
                return cond.productId.in.includes(row.productId);
              }
              return false;
            }),
          );
        }
        return result.map((row) => ({ ...row }));
      },
      async update({ where, data }) {
        const idx = rows.findIndex((row) => row.id === where.id);
        if (idx < 0) {
          throw new Error(`Listing not found: ${where.id}`);
        }
        rows[idx] = { ...rows[idx], ...data, updatedAt: data.lastSyncedAt ?? new Date() };
        return { ...rows[idx] };
      },
      async upsert({ where, update, create }) {
        const key = where.platform_externalItemId;
        const idx = rows.findIndex(
          (row) => row.platform === key.platform && row.externalItemId === key.externalItemId,
        );
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...update, updatedAt: update.lastSyncedAt ?? new Date() };
          return { ...rows[idx] };
        }
        const created = {
          id: `created-${rows.length + 1}`,
          ...create,
          updatedAt: create.lastSyncedAt ?? new Date(),
        };
        rows.push(created);
        return { ...created };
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

  const taobaoAdapter = {
    platform: 'TAOBAO',
    isConfigured: true,
    async searchByKeyword(keyword, limit) {
      const res = await this.searchByKeywordWithMeta(keyword, limit);
      return res.offers;
    },
    async searchByKeywordWithMeta(keyword, limit) {
      taobaoCalls.push({ keyword, limit });
      if (taobaoSearchImpl) {
        return taobaoSearchImpl(keyword, limit);
      }
      return {
        offers: [],
        stat: {
          platform: 'TAOBAO',
          status: 'ok',
          rawCount: 0,
          durationMs: 5,
          retryCount: 0,
        },
      };
    },
    async fetchByExternalId() {
      return null;
    },
  };

  const pddAdapter = {
    platform: 'PINDUODUO',
    isConfigured: true,
    async searchByKeyword(keyword, limit) {
      pddCalls.push({ keyword, limit });
      throw new Error('PDD adapter must never be called during Taobao promo backfill');
    },
    async searchByKeywordWithMeta(keyword, limit) {
      pddCalls.push({ keyword, limit });
      throw new Error('PDD adapter must never be called during Taobao promo backfill');
    },
    async fetchByExternalId() {
      return null;
    },
  };

  const mockAdapter = {
    platform: 'TAOBAO',
    isConfigured: false,
    async searchByKeyword() {
      return [];
    },
    async fetchByExternalId() {
      return null;
    },
  };

  const adaptersService = new AdaptersService(taobaoAdapter, pddAdapter, mockAdapter);
  const service = new OfferClassifyService(prisma, redis, adaptersService);

  return {
    service,
    adaptersService,
    rows,
    taobaoCalls,
    pddCalls,
    snapshotUpserts,
    getDeletedCachePrefix: () => deletedCachePrefix,
  };
}

describe('isPollutedTaobaoListing', () => {
  it('flags non-promotion Taobao URLs and invalid COPY_CODE while ignoring valid promo URLs and COPY_CODE', () => {
    assert.equal(
      isPollutedTaobaoListing({
        jumpType: 'H5_LINK',
        jumpPayload: 'https://uland.taobao.com/item/edetail?e=abc123',
      }),
      true,
    );
    assert.equal(
      isPollutedTaobaoListing({
        jumpType: 'H5_LINK',
        jumpPayload: 'https://uland.taobao.com/ITEM/EDETAIL/?e=abc123',
      }),
      true,
    );
    assert.equal(
      isPollutedTaobaoListing({
        jumpType: 'H5_LINK',
        jumpPayload: 'https://item.taobao.com/item.htm?id=123456',
      }),
      true,
    );
    assert.equal(
      isPollutedTaobaoListing({
        jumpType: 'H5_LINK',
        jumpPayload: 'https://click.mz.simba.taobao.com/cc_im?p=legacy',
      }),
      true,
    );
    assert.equal(
      isPollutedTaobaoListing({
        jumpType: 'COPY_CODE',
        jumpPayload: '   ',
      }),
      true,
    );
    assert.equal(
      isPollutedTaobaoListing({
        jumpType: 'COPY_CODE',
        jumpPayload: '7654321098',
      }),
      true,
    );

    assert.equal(
      isPollutedTaobaoListing({
        jumpType: 'H5_LINK',
        jumpPayload: 'https://s.click.taobao.com/t?e=valid_promo_token',
      }),
      false,
    );
    assert.equal(
      isPollutedTaobaoListing({
        jumpType: 'H5_LINK',
        jumpPayload: 'https://uland.taobao.com/coupon/edetail?e=valid_coupon_token',
      }),
      false,
    );
    assert.equal(
      isPollutedTaobaoListing({
        jumpType: 'COPY_CODE',
        jumpPayload: '87￥aBcDeFgHiJk￥/',
      }),
      false,
    );
  });
});

describe('deriveTaobaoBackfillKeyword', () => {
  it('strips parenthetical annotations, scale tokens, and excessive punctuation while keeping version/model tokens', () => {
    assert.equal(
      deriveTaobaoBackfillKeyword({ name: 'MG 1/100 自由高达 Ver.2.0' }),
      'MG 自由高达 Ver.2.0',
    );
    assert.equal(
      deriveTaobaoBackfillKeyword({ name: 'RG 1/144 Hi-ν高达（海牛高达）' }),
      'RG 海牛高达',
    );
    assert.equal(
      deriveTaobaoBackfillKeyword({ name: 'PG 1/60 RX-178 高达MK-Ⅱ（泰坦斯）' }),
      'PG RX-178 高达MK-II 泰坦斯',
    );
    assert.equal(
      deriveTaobaoBackfillKeyword({
        name: 'PG 1/60 MBF-02+AQM/E-X01 空装强袭嫣红 + FX-550 空中霸王',
      }),
      'PG 空装强袭嫣红 空中霸王',
    );
    assert.equal(
      deriveTaobaoBackfillKeyword({
        name: '  【限定】 HG 1／144 风灵高达 — 修改型！！ (PB限定 (二次再版))  ',
      }),
      '限定 HG 风灵高达 修改型',
    );
    assert.equal(
      deriveTaobaoBackfillKeyword({ name: 'ROBOT魂 RX-78-2 元祖高达' }),
      'ROBOT魂 RX-78-2 元祖高达',
    );
    assert.equal(
      deriveTaobaoBackfillKeyword({ name: 'THE MONSTERS 心动马卡龙搪胶脸盲盒（端盒）' }),
      '心动马卡龙 端盒',
    );
    assert.equal(
      deriveTaobaoBackfillKeyword({
        name: 'RG 1/144 <机动战士高达SEED> 20周年纪念MS套装[金属色]',
      }),
      'RG 机动战士高达SEED 20周年纪念MS套装 金属色',
    );
    assert.equal(
      deriveTaobaoBackfillKeyword({
        name: 'RG 1/144 拂晓高达用不知火背包＆HG宙斯魅影用连接件',
      }),
      'RG 拂晓高达用不知火背包 HG宙斯魅影用连接件',
    );
  });

  it('safely falls back to trimmed product.name when cleaning empties the string, or modelCode if name is empty', () => {
    assert.equal(deriveTaobaoBackfillKeyword({ name: '  （1/144）  ' }), '（1/144）');
    assert.equal(deriveTaobaoBackfillKeyword({ name: ' (仅括号标注) ' }), '(仅括号标注)');
    assert.equal(
      deriveTaobaoBackfillKeyword({ name: '   ', modelCode: ' ZGMF-X10A ' }),
      'ZGMF-X10A',
    );
  });
});

describe('OfferClassifyService.backfillTaobaoPromo', () => {
  const sampleProducts = [
    {
      id: 'prod-01',
      name: 'MG 1/100 自由高达 Ver.2.0（再版）',
      aliases: ['自由2.0', 'MG自由', 'ZGMF-X10A'],
      category: 'GUNDAM',
      series: 'MG 1/100',
      modelCode: 'ZGMF-X10A',
      barcode: '4573102615886',
      officialPriceCents: 23800,
      coverUrl: 'https://img.example.com/freedom.jpg',
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-02',
      name: 'RG 1/144 沙扎比 (普通版)',
      aliases: ['RG沙扎比', 'MSN-04'],
      category: 'GUNDAM',
      series: 'RG 1/144',
      modelCode: 'MSN-04',
      barcode: '4573102553720',
      officialPriceCents: 22000,
      coverUrl: 'https://img.example.com/sazabi.jpg',
      brand: { name: 'BANDAI SPIRITS', nameZh: '万代' },
    },
    {
      id: 'prod-03',
      name: 'SKULLPANDA 温度系列盲盒（单盒）',
      aliases: ['SP温度', 'SKULLPANDA温度'],
      category: 'BLIND_BOX',
      series: 'SKULLPANDA 温度',
      modelCode: 'SP-TEMP-01',
      barcode: '6941848200011',
      officialPriceCents: 6900,
      coverUrl: 'https://img.example.com/sp.jpg',
      brand: { name: 'POP MART', nameZh: '泡泡玛特' },
    },
  ];

  const mixedListings = [
    // prod-01: 2 polluted + 1 valid s.click
    {
      id: 'l-p1-polluted-1',
      productId: 'prod-01',
      platform: 'TAOBAO',
      externalItemId: 'tb-p1-1',
      title: '万代拼装模型 MG 1/100 自由高达2.0 正版现货',
      shopName: '模玩官方旗舰店',
      jumpType: 'H5_LINK',
      jumpPayload: 'https://uland.taobao.com/item/edetail?e=polluted_p1_1',
    },
    {
      id: 'l-p1-polluted-2',
      productId: 'prod-01',
      platform: 'TAOBAO',
      externalItemId: 'tb-p1-2',
      title: '万代 MG 1/100 自由高达2.0 另一家店',
      shopName: '高达模型专营店',
      jumpType: 'H5_LINK',
      jumpPayload: 'https://click.mz.simba.taobao.com/cc_im?p=polluted_p1_2',
    },
    {
      id: 'l-p1-clean',
      productId: 'prod-01',
      platform: 'TAOBAO',
      externalItemId: 'tb-p1-clean',
      title: '万代 MG 1/100 自由高达2.0 有效推广',
      shopName: '推广旗舰店',
      jumpType: 'H5_LINK',
      jumpPayload: 'https://s.click.taobao.com/t?e=already_valid_promo',
    },
    // prod-02: 1 polluted (item.taobao.com) + 1 valid uland coupon
    {
      id: 'l-p2-polluted-1',
      productId: 'prod-02',
      platform: 'TAOBAO',
      externalItemId: 'tb-p2-1',
      title: '万代 RG 1/144 沙扎比 MSN-04 拼装模型现货',
      shopName: '红蟹模型店',
      jumpType: 'H5_LINK',
      jumpPayload: 'https://item.taobao.com/item.htm?id=2002',
    },
    {
      id: 'l-p2-clean-coupon',
      productId: 'prod-02',
      platform: 'TAOBAO',
      externalItemId: 'tb-p2-clean',
      title: '万代 RG 1/144 沙扎比 领券推广',
      shopName: '领券店',
      jumpType: 'H5_LINK',
      jumpPayload: 'https://uland.taobao.com/coupon/edetail?e=valid_coupon',
    },
    // prod-03: 0 polluted (only valid COPY_CODE and PDD row)
    {
      id: 'l-p3-copy-code',
      productId: 'prod-03',
      platform: 'TAOBAO',
      externalItemId: 'tb-p3-clean',
      title: '泡泡玛特 SKULLPANDA 温度系列盲盒 单盒',
      shopName: '泡泡玛特官方店',
      jumpType: 'COPY_CODE',
      jumpPayload: '87￥validTpwdCode￥/',
    },
    {
      id: 'l-p3-pdd',
      productId: 'prod-03',
      platform: 'PINDUODUO',
      externalItemId: 'pdd-p3-1',
      title: '泡泡玛特 SKULLPANDA 温度系列盲盒 单盒',
      shopName: '拼多多旗舰店',
      jumpType: 'H5_LINK',
      jumpPayload: 'https://mobile.yangkeduo.com/goods.html?goods_id=123',
    },
  ];

  it('auditOnly: true makes zero adapter calls and returns accurate inventory and derived keywords', async () => {
    const harness = createBackfillHarness({
      products: sampleProducts,
      listings: mixedListings,
    });
    const sleepCalls = [];

    const report = await harness.service.backfillTaobaoPromo({
      auditOnly: true,
      dryRun: true,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    assert.equal(harness.taobaoCalls.length, 0);
    assert.equal(harness.pddCalls.length, 0);
    assert.equal(sleepCalls.length, 0);
    assert.equal(report.auditOnly, true);
    assert.equal(report.dryRun, true);
    assert.equal(report.totalAffectedListings, 3);
    assert.equal(report.totalAffectedProducts, 2);
    assert.equal(report.processedProducts, 0);
    assert.equal(report.remainingProducts, 0);
    assert.equal('nextOffset' in report, false);
    assert.equal('totalRepairedListings' in report, false);
    assert.equal(report.items.length, 2);
    assert.deepEqual(
      report.items.map((item) => ({
        productId: item.productId,
        searchKeyword: item.searchKeyword,
        affectedListingCount: item.affectedListingCount,
        taobaoStatus: item.taobaoStatus,
      })),
      [
        {
          productId: 'prod-01',
          searchKeyword: 'MG 自由高达 Ver.2.0',
          affectedListingCount: 2,
          taobaoStatus: 'skipped',
        },
        {
          productId: 'prod-02',
          searchKeyword: 'RG 沙扎比',
          affectedListingCount: 1,
          taobaoStatus: 'skipped',
        },
      ],
    );
  });

  it('auditOnly: false strictly skips PDD, passes limitByPlatform, respects dryRun: true vs dryRun: false, and reports partial repair', async () => {
    const harness = createBackfillHarness({
      products: sampleProducts,
      listings: mixedListings,
      taobaoSearchImpl: async (keyword, limit) => {
        if (keyword.includes('自由高达')) {
          return {
            offers: [
              // Only repairs l-p1-polluted-1; l-p1-polluted-2 stays polluted
              {
                platform: 'TAOBAO',
                externalItemId: 'tb-p1-1',
                title: '万代拼装模型 MG 1/100 自由高达2.0 正版现货',
                shopName: '模玩官方旗舰店',
                condition: 'NEW',
                currency: 'CNY',
                originalPriceAmount: 22500,
                inStock: true,
                jumpType: 'H5_LINK',
                jumpPayload: 'https://s.click.taobao.com/t?e=repaired_p1_1',
              },
            ],
            stat: {
              platform: 'TAOBAO',
              status: 'ok',
              rawCount: 1,
              durationMs: 12,
              retryCount: 0,
            },
          };
        }
        return {
          offers: [
            {
              platform: 'TAOBAO',
              externalItemId: 'tb-p2-1',
              title: '万代 RG 1/144 沙扎比 MSN-04 拼装模型现货',
              shopName: '红蟹模型店',
              condition: 'NEW',
              currency: 'CNY',
              originalPriceAmount: 21500,
              inStock: true,
              jumpType: 'H5_LINK',
              jumpPayload: 'https://uland.taobao.com/coupon/edetail?e=repaired_p2_1',
            },
          ],
          stat: {
            platform: 'TAOBAO',
            status: 'ok',
            rawCount: 1,
            durationMs: Math.max(1, limit),
            retryCount: 0,
          },
        };
      },
    });

    const spyDiscoverCalls = [];
    const originalDiscover = harness.service.discoverAndClassify.bind(harness.service);
    harness.service.discoverAndClassify = async (keyword, limitPerPlatform, options) => {
      spyDiscoverCalls.push({ keyword, limitPerPlatform, options });
      return originalDiscover(keyword, limitPerPlatform, options);
    };

    // 1. dryRun: true -> external Taobao calls run, PDD skipped, DB untouched
    const dryReport = await harness.service.backfillTaobaoPromo({
      auditOnly: false,
      dryRun: true,
      taobaoLimit: 12,
      delayMs: 0,
    });

    assert.equal(harness.pddCalls.length, 0);
    assert.equal(harness.taobaoCalls.length, 2);
    assert.equal(spyDiscoverCalls.length, 2);
    for (const call of spyDiscoverCalls) {
      assert.deepEqual(call.options.limitByPlatform, { TAOBAO: 12, PINDUODUO: 0 });
      assert.equal(call.options.dryRun, true);
      assert.equal(call.options.allowRebind, false);
      assert.equal(call.options.writeSnapshots, false);
    }
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.processedProducts, 2);
    assert.equal('totalRepairedListings' in dryReport, false);
    assert.equal(dryReport.items[0].matchedCount, 1);
    assert.equal(dryReport.items[0].persistedCount, 0);
    assert.equal(dryReport.items[0].repairedCount, 0);
    assert.equal(dryReport.items[0].remainingAffectedListingCount, 2);
    assert.equal(
      harness.rows.find((r) => r.id === 'l-p1-polluted-1').jumpPayload,
      'https://uland.taobao.com/item/edetail?e=polluted_p1_1',
    );

    // 2. dryRun: false -> repairs l-p1-polluted-1 and l-p2-polluted-1 in-place, writes 0 snapshots by default
    const sleepDurations = [];
    const applyReport = await harness.service.backfillTaobaoPromo({
      auditOnly: false,
      dryRun: false,
      taobaoLimit: 15,
      delayMs: 250,
      sleep: async (ms) => {
        sleepDurations.push(ms);
      },
    });

    assert.equal(harness.pddCalls.length, 0);
    assert.deepEqual(sleepDurations, [250]);
    assert.equal(harness.snapshotUpserts.length, 0);
    assert.equal(applyReport.dryRun, false);
    assert.equal(applyReport.processedProducts, 2);
    assert.equal(applyReport.totalRepairedListings, 2);
    assert.equal(applyReport.items[0].productId, 'prod-01');
    assert.equal(applyReport.items[0].affectedListingCount, 2);
    assert.equal(applyReport.items[0].repairedCount, 1);
    assert.equal(applyReport.items[0].remainingAffectedListingCount, 1);
    assert.equal(applyReport.items[1].productId, 'prod-02');
    assert.equal(applyReport.items[1].affectedListingCount, 1);
    assert.equal(applyReport.items[1].repairedCount, 1);
    assert.equal(applyReport.items[1].remainingAffectedListingCount, 0);
    assert.equal(
      harness.rows.find((r) => r.id === 'l-p1-polluted-1').jumpPayload,
      'https://s.click.taobao.com/t?e=repaired_p1_1',
    );
    assert.equal(
      harness.rows.find((r) => r.id === 'l-p2-polluted-1').jumpPayload,
      'https://uland.taobao.com/coupon/edetail?e=repaired_p2_1',
    );
  });

  it('respects offset, maxProducts, productIds allowlist, and reports Taobao upstream errors cleanly', async () => {
    const harness = createBackfillHarness({
      products: sampleProducts,
      listings: mixedListings,
      taobaoSearchImpl: async () => ({
        offers: [],
        stat: {
          platform: 'TAOBAO',
          status: 'error',
          rawCount: 0,
          durationMs: 20,
          retryCount: 0,
          errorCode: '15/50001',
          errorMessage: 'Remote service error app_secret=super_secret_value',
        },
      }),
    });

    // Page 1: offset 0, maxProducts 1
    const page1 = await harness.service.backfillTaobaoPromo({
      auditOnly: false,
      dryRun: true,
      offset: 0,
      maxProducts: 1,
      delayMs: 0,
    });
    assert.equal(page1.totalAffectedProducts, 2);
    assert.equal(page1.processedProducts, 1);
    assert.equal(page1.remainingProducts, 1);
    assert.equal(page1.nextOffset, 1);
    assert.equal(page1.items.length, 1);
    assert.equal(page1.items[0].productId, 'prod-01');
    assert.equal(page1.items[0].taobaoStatus, 'error');
    assert.ok(page1.items[0].warning?.includes('15/50001'));
    assert.equal(page1.items[0].warning?.includes('super_secret_value'), false);

    // Page 2: offset 1, maxProducts 1
    const page2 = await harness.service.backfillTaobaoPromo({
      auditOnly: false,
      dryRun: true,
      offset: 1,
      maxProducts: 1,
      delayMs: 0,
    });
    assert.equal(page2.processedProducts, 1);
    assert.equal(page2.remainingProducts, 0);
    assert.equal('nextOffset' in page2, false);
    assert.equal(page2.items[0].productId, 'prod-02');

    // productIds allowlist targeting only prod-02
    const targeted = await harness.service.backfillTaobaoPromo({
      auditOnly: true,
      productIds: ['prod-02'],
    });
    assert.equal(targeted.totalAffectedProducts, 1);
    assert.equal(targeted.totalAffectedListings, 1);
    assert.equal(targeted.items[0].productId, 'prod-02');
  });
});

describe('BackfillTaobaoPromoDto & MatchingController', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  const metadata = {
    type: 'body',
    metatype: BackfillTaobaoPromoDto,
    data: undefined,
  };

  it('applies safe defaults on empty payload and trims productIds', async () => {
    const defaultsDto = await pipe.transform({}, metadata);
    assert.equal(defaultsDto.auditOnly, false);
    assert.equal(defaultsDto.dryRun, true);
    assert.equal(defaultsDto.maxProducts, 10);
    assert.equal(defaultsDto.offset, 0);
    assert.equal(defaultsDto.taobaoLimit, 15);
    assert.equal(defaultsDto.writeSnapshots, false);
    assert.equal(defaultsDto.productIds, undefined);

    const customDto = await pipe.transform(
      {
        auditOnly: true,
        dryRun: false,
        maxProducts: 20,
        offset: 10,
        taobaoLimit: 25,
        writeSnapshots: true,
        productIds: [' prod-1 ', 'prod-2'],
      },
      metadata,
    );
    assert.equal(customDto.auditOnly, true);
    assert.equal(customDto.dryRun, false);
    assert.equal(customDto.maxProducts, 20);
    assert.equal(customDto.offset, 10);
    assert.equal(customDto.taobaoLimit, 25);
    assert.equal(customDto.writeSnapshots, true);
    assert.deepEqual(customDto.productIds, ['prod-1', 'prod-2']);
  });

  it('rejects non-whitelisted properties and out-of-range or invalid fields', async () => {
    await assert.rejects(
      () => pipe.transform({ dryRun: true, unknownField: 'nope' }, metadata),
      BadRequestException,
    );
    await assert.rejects(() => pipe.transform({ maxProducts: 0 }, metadata), BadRequestException);
    await assert.rejects(() => pipe.transform({ maxProducts: 31 }, metadata), BadRequestException);
    await assert.rejects(() => pipe.transform({ offset: -1 }, metadata), BadRequestException);
    await assert.rejects(() => pipe.transform({ offset: 1001 }, metadata), BadRequestException);
    await assert.rejects(() => pipe.transform({ taobaoLimit: 0 }, metadata), BadRequestException);
    await assert.rejects(() => pipe.transform({ taobaoLimit: 31 }, metadata), BadRequestException);
    await assert.rejects(
      () => pipe.transform({ productIds: ['   '] }, metadata),
      BadRequestException,
    );
    await assert.rejects(
      () => pipe.transform({ auditOnly: 'true' }, metadata),
      BadRequestException,
    );
  });

  it('guards MatchingController with AdminTokenGuard and delegates backfillTaobaoPromo safely', async () => {
    const controllerGuards = Reflect.getMetadata(GUARDS_METADATA, MatchingController);
    assert.equal(Array.isArray(controllerGuards), true);
    assert.equal(controllerGuards.includes(AdminTokenGuard), true);

    const calls = [];
    const controller = new MatchingController({
      async backfillTaobaoPromo(opts) {
        calls.push(opts);
        return {
          auditOnly: opts.auditOnly,
          dryRun: opts.dryRun,
          totalAffectedListings: 0,
          totalAffectedProducts: 0,
          processedProducts: 0,
          remainingProducts: 0,
          items: [],
        };
      },
    });

    await controller.backfillTaobaoPromo({});
    assert.deepEqual(calls[0], {
      auditOnly: false,
      dryRun: true,
      maxProducts: 10,
      offset: 0,
      taobaoLimit: 15,
      writeSnapshots: false,
    });
  });
});
