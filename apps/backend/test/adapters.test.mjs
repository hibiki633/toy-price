import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { URLSearchParams } from 'node:url';
import { MockAdapter } from '../dist/adapters/mock.adapter.js';
import {
  TaobaoAdapter,
  extractTaobaoPromotionUrl,
  extractTaobaoStableItemId,
  formatTaobaoTimestamp,
  isTaobaoDynamicItemId,
  isTaobaoPromotionUrl,
  mapTaobaoItemToOffer,
  normalizeTaobaoJumpUrl,
  signTaobaoParams,
} from '../dist/adapters/taobao.adapter.js';
import {
  DEFAULT_PDD_DUO_LIMIT_COOLDOWN_MS,
  PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE,
  PDD_DUO_ID_RESTRICTED_ERROR_CODE,
  PDD_DUO_LIMIT_COOLDOWN_REDIS_KEY,
  PddAdapter,
  classifyPddErrorResponse,
  classifyPddHttpStatus,
  classifyPddNetworkError,
  computePddRetryDelayMs,
  isPddDuoIdRestrictedError,
  mapPddItemToOffer,
  signPddParams,
} from '../dist/adapters/pdd.adapter.js';
import { AdaptersService } from '../dist/adapters/adapters.service.js';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

function createJsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    },
  };
}

describe('platform adapters', () => {
  it('falls back to MockAdapter when Taobao and PDD are not configured', async () => {
    const mock = new MockAdapter();
    const taobao = new TaobaoAdapter(createConfig());
    const pdd = new PddAdapter(createConfig());
    const service = new AdaptersService(taobao, pdd, mock);

    const status = service.getStatus();
    assert.equal(status.length, 2);
    assert.equal(
      status.every((s) => s.configured === false),
      true,
    );
    assert.equal(service.hasConfiguredAdapter(), false);

    const results = await service.searchAll('自由高达', 2);
    assert.equal(results.length, 2);
    assert.equal(results[0].platform, 'TAOBAO');
    assert.equal(results[1].platform, 'PINDUODUO');
  });

  it('returns empty list for blank keyword in MockAdapter', async () => {
    const mock = new MockAdapter();
    const results = await mock.searchByKeyword('   ');
    assert.deepEqual(results, []);
  });

  it('computes deterministic MD5 signatures for Taobao and PDD', () => {
    const params = { b: '2', a: '1', sign: 'ignored', empty: '' };
    const expected = createHash('md5')
      .update('secreta1b2secret', 'utf8')
      .digest('hex')
      .toUpperCase();
    assert.equal(signTaobaoParams(params, 'secret'), expected);
    assert.equal(signPddParams(params, 'secret'), expected);
  });

  it('maps Taobao item with coupon subtraction and protocol-relative URL normalization', () => {
    const offer = mapTaobaoItemToOffer({
      item_id: '123456',
      title: '万代 RG 自由高达',
      shop_title: '模玩旗舰店',
      zk_final_price: '168.50',
      coupon_amount: '10',
      coupon_share_url: '//s.click.taobao.com/demo',
    });

    assert.ok(offer);
    assert.equal(offer.platform, 'TAOBAO');
    assert.equal(offer.externalItemId, '123456');
    assert.equal(offer.originalPriceAmount, 15850);
    assert.equal(offer.jumpType, 'H5_LINK');
    assert.equal(offer.jumpPayload, 'https://s.click.taobao.com/demo');
  });

  it('maps PDD item with coupon discount in cents', () => {
    const offer = mapPddItemToOffer({
      goods_sign: 'Y9abc123',
      goods_name: '泡泡玛特 SKULLPANDA 盲盒',
      mall_name: '百亿模玩',
      min_group_price: 6900,
      coupon_discount: 500,
    });

    assert.ok(offer);
    assert.equal(offer.platform, 'PINDUODUO');
    assert.equal(offer.externalItemId, 'Y9abc123');
    assert.equal(offer.originalPriceAmount, 6400);
    assert.equal(offer.jumpType, 'MINI_PROGRAM');
    assert.equal(offer.jumpPayload, 'pages/goods/detail?goods_sign=Y9abc123');
  });

  it('calls Taobao and PDD HTTP endpoints and parses responses', async (t) => {
    const calls = [];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), body: String(init?.body ?? '') });
      if (String(url).includes('taobao')) {
        return createJsonResponse({
          tbk_dg_material_optional_upgrade_response: {
            result_list: {
              map_data: [
                {
                  item_id: 'tb-100',
                  item_basic_info: {
                    title: '淘宝测试高达',
                    shop_title: '模玩官方店',
                    pict_url: '//img.alicdn.com/tb-100.jpg',
                  },
                  price_promotion_info: {
                    final_promotion_price: '180.00',
                    zk_final_price: '200.00',
                  },
                  publish_info: {
                    click_url: '//s.click.taobao.com/tb-100',
                  },
                },
              ],
            },
          },
        });
      }

      return createJsonResponse({
        goods_search_response: {
          goods_list: [
            {
              goods_sign: 'pdd-200',
              goods_name: '拼多多测试盲盒',
              min_group_price: 5900,
              coupon_discount: 400,
            },
          ],
        },
      });
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '12345',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );
    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_PID: 'pid-1',
        PDD_API_URL: 'https://mock.pdd.test/router',
      }),
    );
    const service = new AdaptersService(taobao, pdd, new MockAdapter());

    const offers = await service.searchAll('高达', 5);
    assert.equal(offers.length, 2);
    assert.equal(offers[0].originalPriceAmount, 18000);
    assert.equal(offers[1].originalPriceAmount, 5500);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].body.includes('method=taobao.tbk.dg.material.optional.upgrade'), true);
    assert.equal(calls[0].body.includes('platform=2'), true);
    assert.equal(calls[0].body.includes('sign='), true);
    assert.equal(calls[1].body.includes('type=pdd.ddk.goods.search'), true);
    assert.equal(calls[1].body.includes('sign='), true);
  });

  it('gracefully degrades when one platform adapter throws during searchAll', async () => {
    const failingTaobao = {
      platform: 'TAOBAO',
      isConfigured: true,
      async searchByKeyword() {
        throw new Error('upstream timeout');
      },
      async fetchByExternalId() {
        return null;
      },
    };
    const healthyPdd = {
      platform: 'PINDUODUO',
      isConfigured: true,
      async searchByKeyword() {
        return [
          {
            platform: 'PINDUODUO',
            externalItemId: 'ok-1',
            title: '正常报价',
            condition: 'NEW',
            currency: 'CNY',
            originalPriceAmount: 9900,
            inStock: true,
            jumpType: 'MINI_PROGRAM',
            jumpPayload: 'pages/goods/detail?goods_sign=ok-1',
          },
        ];
      },
      async fetchByExternalId() {
        return null;
      },
    };

    const service = new AdaptersService(failingTaobao, healthyPdd, new MockAdapter());
    const results = await service.searchAll('盲盒', 5);
    assert.equal(results.length, 1);
    assert.equal(results[0].externalItemId, 'ok-1');
  });

  it('returns null when Taobao API returns error_response', async (t) => {
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () => {
      fetchCalls += 1;
      return createJsonResponse({
        error_response: { code: 15, msg: 'Remote service error', sub_msg: 'invalid key' },
      });
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'bad-key',
        TAOBAO_APP_SECRET: 'bad-secret',
        TAOBAO_ADZONE_ID: '123456',
      }),
    );
    const offer = await taobao.fetchByExternalId('999');
    assert.equal(offer, null);
    assert.equal(fetchCalls, 1);
  });

  it('validates TaobaoAdapter isConfigured with required adzone_id and TAOBAO_ENABLED kill switch', async (t) => {
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () => {
      fetchCalls += 1;
      return createJsonResponse({});
    };

    const fullConfig = {
      TAOBAO_APP_KEY: 'tb-key',
      TAOBAO_APP_SECRET: 'tb-secret',
      TAOBAO_ADZONE_ID: '11223344',
    };

    assert.equal(new TaobaoAdapter(createConfig(fullConfig)).isConfigured, true);
    assert.equal(
      new TaobaoAdapter(createConfig({ ...fullConfig, TAOBAO_ENABLED: '' })).isConfigured,
      true,
    );
    assert.equal(
      new TaobaoAdapter(createConfig({ ...fullConfig, TAOBAO_ENABLED: 'true' })).isConfigured,
      true,
    );
    assert.equal(
      new TaobaoAdapter(createConfig({ TAOBAO_APP_KEY: 'k', TAOBAO_APP_SECRET: 's' })).isConfigured,
      false,
    );
    assert.equal(
      new TaobaoAdapter(createConfig({ ...fullConfig, TAOBAO_ADZONE_ID: '   ' })).isConfigured,
      false,
    );
    assert.equal(
      new TaobaoAdapter(createConfig({ ...fullConfig, TAOBAO_APP_KEY: '  ' })).isConfigured,
      false,
    );
    assert.equal(
      new TaobaoAdapter(createConfig({ ...fullConfig, TAOBAO_APP_SECRET: '' })).isConfigured,
      false,
    );

    for (const disabledValue of ['false', ' FALSE ', 'False', false]) {
      const disabledAdapter = new TaobaoAdapter(
        createConfig({ ...fullConfig, TAOBAO_ENABLED: disabledValue }),
      );
      assert.equal(disabledAdapter.isConfigured, false);
      assert.deepEqual(await disabledAdapter.searchByKeyword('自由高达', 5), []);
      assert.equal(await disabledAdapter.fetchByExternalId('123456'), null);
    }

    assert.equal(fetchCalls, 0);
  });

  it('formats Taobao TOP API Beijing timestamp deterministically', () => {
    assert.equal(
      formatTaobaoTimestamp(new Date('2026-12-23T01:02:03.000Z')),
      '2026-12-23 09:02:03',
    );
    assert.equal(
      formatTaobaoTimestamp(new Date('2024-02-28T16:05:09.999Z')),
      '2024-02-29 00:05:09',
    );
    assert.equal(
      formatTaobaoTimestamp(new Date('2026-12-31T16:30:00.000Z')),
      '2027-01-01 00:30:00',
    );
  });

  it('guards TaobaoAdapter searchByKeyword boundaries and forwards adzone_id', async (t) => {
    const requests = [];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      requests.push(Object.fromEntries(form.entries()));
      return createJsonResponse({
        tbk_dg_material_optional_upgrade_response: {
          result_list: {
            map_data: [
              {
                item_id: '10001',
                item_basic_info: { title: '高达 A' },
                price_promotion_info: { final_promotion_price: '120.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/a' },
              },
              {
                item_id: '10002',
                item_basic_info: { title: '高达 B' },
                price_promotion_info: { final_promotion_price: '130.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/b' },
              },
              {
                item_id: '10003',
                item_basic_info: { title: '高达 C' },
                price_promotion_info: { final_promotion_price: '140.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/c' },
              },
            ],
          },
        },
      });
    };

    const unconfigured = new TaobaoAdapter(
      createConfig({ TAOBAO_APP_KEY: 'k', TAOBAO_APP_SECRET: 's' }),
    );
    assert.deepEqual(await unconfigured.searchByKeyword('自由高达', 5), []);

    const configured = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: ' tb-key ',
        TAOBAO_APP_SECRET: ' tb-secret ',
        TAOBAO_ADZONE_ID: ' 987654321 ',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    assert.deepEqual(await configured.searchByKeyword('   ', 5), []);
    assert.deepEqual(await configured.searchByKeyword('自由高达', 0), []);
    assert.deepEqual(await configured.searchByKeyword('自由高达', -5), []);
    assert.deepEqual(await configured.searchByKeyword('自由高达', Number.NaN), []);
    assert.deepEqual(await configured.searchByKeyword('自由高达', Number.POSITIVE_INFINITY), []);
    assert.deepEqual(await configured.searchByKeyword('自由高达', 0.5), []);
    assert.equal(requests.length, 0);

    const offers = await configured.searchByKeyword(' 自由高达 ', 2.9);
    assert.equal(offers.length, 2);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'taobao.tbk.dg.material.optional.upgrade');
    assert.equal(requests[0].app_key, 'tb-key');
    assert.equal(requests[0].q, '自由高达');
    assert.equal(requests[0].adzone_id, '987654321');
    assert.equal(requests[0].platform, '2');
    assert.equal(requests[0].page_size, '2');
    assert.equal(requests[0].page_no, '1');
    assert.ok(requests[0].sign);

    await configured.searchByKeyword('自由高达', 150);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].page_size, '100');
  });

  it('handles TaobaoAdapter fetchByExternalId success, non-2xx HTTP status, and network timeout', async (t) => {
    const requests = [];
    let mode = 'ok';
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      requests.push(Object.fromEntries(form.entries()));
      if (mode === 'http_502') {
        return createJsonResponse({ message: 'bad gateway' }, 502);
      }
      if (mode === 'timeout') {
        const timeoutErr = new Error('The operation was aborted due to timeout');
        timeoutErr.name = 'TimeoutError';
        throw timeoutErr;
      }
      return createJsonResponse({
        tbk_item_info_get_response: {
          results: {
            n_tbk_item: [
              {
                num_iid: '654321000',
                title: '万代 RG 沙扎比',
                nick: '  官方模玩铺  ',
                zk_final_price: '245.50',
                item_url: 'https://item.taobao.com/item.htm?id=654321000',
                pict_url: '//img.alicdn.com/sazabi.jpg',
              },
            ],
          },
        },
      });
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    assert.equal(await taobao.fetchByExternalId('   '), null);
    assert.equal(requests.length, 0);

    const offer = await taobao.fetchByExternalId(' 654321000 ');
    assert.ok(offer);
    assert.equal(offer.externalItemId, '654321000');
    assert.equal(offer.title, '万代 RG 沙扎比');
    assert.equal(offer.shopName, '官方模玩铺');
    assert.equal(offer.originalPriceAmount, 24550);
    assert.equal(offer.jumpType, 'H5_LINK');
    assert.equal(offer.jumpPayload, 'https://item.taobao.com/item.htm?id=654321000');
    assert.equal(offer.imageUrl, 'https://img.alicdn.com/sazabi.jpg');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'taobao.tbk.item.info.get');
    assert.equal(requests[0].num_iids, '654321000');
    assert.equal(requests[0].platform, '2');

    mode = 'http_502';
    assert.equal(await taobao.fetchByExternalId('654321000'), null);

    mode = 'timeout';
    assert.equal(await taobao.fetchByExternalId('654321000'), null);
    assert.equal(requests.length, 3);
  });

  it('enforces Taobao coupon_start_fee thresholds, presale_deposit filter, shopName/URL sanitization, and safe jump fallback', () => {
    // 1. 优惠券满减门槛校验
    const belowThreshold = mapTaobaoItemToOffer({
      item_id: '1001',
      title: '未达门槛商品',
      zk_final_price: '99.99',
      coupon_amount: '10',
      coupon_start_fee: '100.00',
      click_url: 'https://s.click.taobao.com/below',
    });
    assert.ok(belowThreshold);
    assert.equal(belowThreshold.originalPriceAmount, 9999);

    const equalThreshold = mapTaobaoItemToOffer({
      item_id: '1002',
      title: '刚好达门槛商品',
      zk_final_price: '100.00',
      coupon_amount: '10',
      coupon_start_fee: '100.00',
      click_url: 'https://s.click.taobao.com/equal',
    });
    assert.ok(equalThreshold);
    assert.equal(equalThreshold.originalPriceAmount, 9000);

    const zeroThreshold = mapTaobaoItemToOffer({
      item_id: '1003',
      title: '无门槛券商品',
      zk_final_price: '80.00',
      coupon_amount: '15',
      coupon_start_fee: '0.00',
      click_url: 'https://s.click.taobao.com/zero',
    });
    assert.ok(zeroThreshold);
    assert.equal(zeroThreshold.originalPriceAmount, 6500);

    const emptyThreshold = mapTaobaoItemToOffer({
      item_id: '1004',
      title: '空门槛字符串商品',
      zk_final_price: '80.00',
      coupon_amount: '15',
      coupon_start_fee: '   ',
      click_url: 'https://s.click.taobao.com/empty',
    });
    assert.ok(emptyThreshold);
    assert.equal(emptyThreshold.originalPriceAmount, 6500);

    for (const invalidStartFee of ['abc', '-5']) {
      const dirtyThreshold = mapTaobaoItemToOffer({
        item_id: '1005',
        title: '异常门槛商品',
        zk_final_price: '120.00',
        coupon_amount: '20',
        coupon_start_fee: invalidStartFee,
        click_url: 'https://s.click.taobao.com/dirty',
      });
      assert.ok(dirtyThreshold);
      assert.equal(dirtyThreshold.originalPriceAmount, 12000);
    }

    const couponExceedsBase = mapTaobaoItemToOffer({
      item_id: '1007',
      title: '大额券兜底一分商品',
      zk_final_price: '10.00',
      coupon_amount: '20.00',
      coupon_start_fee: '10.00',
      click_url: 'https://s.click.taobao.com/floor',
    });
    assert.ok(couponExceedsBase);
    assert.equal(couponExceedsBase.originalPriceAmount, 1);

    assert.equal(
      mapTaobaoItemToOffer({
        item_id: '1006',
        title: '极小价格商品',
        zk_final_price: '0.001',
      }),
      null,
    );

    // 2. 预售定金商品过滤
    assert.equal(
      mapTaobaoItemToOffer({
        item_id: '2001',
        title: '预售高达',
        zk_final_price: '50.00',
        presale_deposit: '50.00',
      }),
      null,
    );
    assert.equal(
      mapTaobaoItemToOffer({
        item_id: '2002',
        title: '数值预售定金',
        zk_final_price: '100.00',
        presale_deposit: 20,
      }),
      null,
    );
    for (const nonDeposit of ['0', ' 0.00 ', 0, '', 'NaN']) {
      const normalItem = mapTaobaoItemToOffer({
        item_id: '2003',
        title: '非预售现货高达',
        zk_final_price: '168.00',
        presale_deposit: nonDeposit,
      });
      assert.ok(normalItem);
      assert.equal(normalItem.originalPriceAmount, 16800);
    }

    // 3. shopName 先 trim 再判空与回退 nick
    const blankShopFallback = mapTaobaoItemToOffer({
      item_id: '3001',
      title: '店铺名回退测试',
      shop_title: '   ',
      nick: '  模型仓  ',
      zk_final_price: '150.00',
    });
    assert.ok(blankShopFallback);
    assert.equal(blankShopFallback.shopName, '模型仓');

    const noShop = mapTaobaoItemToOffer({
      item_id: '3002',
      title: '无店铺名测试',
      shop_title: '   ',
      nick: '\t ',
      zk_final_price: '150.00',
    });
    assert.ok(noShop);
    assert.equal('shopName' in noShop, false);

    // 4. URL trim、// 补全、非法协议过滤与长推广链保留
    const longPromoUrl = `https://s.click.taobao.com/t?e=${'a'.repeat(600)}`;
    assert.equal(normalizeTaobaoJumpUrl(`  ${longPromoUrl}  `), longPromoUrl);
    assert.equal(normalizeTaobaoJumpUrl('javascript:alert(1)'), undefined);
    assert.equal(normalizeTaobaoJumpUrl('ftp://item.taobao.com/item.htm?id=1'), undefined);
    assert.equal(normalizeTaobaoJumpUrl('https://item.taobao.com/with space'), undefined);

    const sanitizedUrlOffer = mapTaobaoItemToOffer({
      item_id: '4001',
      title: '推广链清洗测试',
      zk_final_price: '188.00',
      coupon_share_url: '  javascript:alert(1)  ',
      click_url: '  //s.click.taobao.com/valid-click  ',
      item_url: 'https://item.taobao.com/item.htm?id=4001',
    });
    assert.ok(sanitizedUrlOffer);
    assert.equal(sanitizedUrlOffer.jumpType, 'H5_LINK');
    assert.equal(sanitizedUrlOffer.jumpPayload, 'https://s.click.taobao.com/valid-click');

    // 5. 无有效推广 URL 时不再伪装为 COPY_CODE：纯数字 ID 回退标准详情页，非纯数字 ID 留空
    const numericNoUrl = mapTaobaoItemToOffer({
      item_id: ' 765432109876 ',
      title: '纯数字无链商品',
      zk_final_price: '199.00',
      coupon_share_url: 'not-a-url',
    });
    assert.ok(numericNoUrl);
    assert.equal(numericNoUrl.externalItemId, '765432109876');
    assert.equal(numericNoUrl.jumpType, 'H5_LINK');
    assert.equal(numericNoUrl.jumpPayload, 'https://item.taobao.com/item.htm?id=765432109876');

    const nonNumericNoUrl = mapTaobaoItemToOffer({
      item_id: 'open_iid_xyz',
      title: '非纯数字无链商品',
      zk_final_price: '199.00',
      coupon_share_url: 'javascript:void(0)',
    });
    assert.ok(nonNumericNoUrl);
    assert.equal(nonNumericNoUrl.jumpType, 'H5_LINK');
    assert.equal(nonNumericNoUrl.jumpPayload, '');
    assert.notEqual(nonNumericNoUrl.jumpType, 'COPY_CODE');
    assert.notEqual(nonNumericNoUrl.jumpPayload, 'open_iid_xyz');
  });

  it('maps PDD imageUrl prioritizing goods_image_url, normalizing //, and ignoring invalid URLs', () => {
    const preferred = mapPddItemToOffer({
      goods_sign: 'pdd-img-1',
      goods_name: 'RG 自由高达',
      min_group_price: 15800,
      goods_image_url: ' //img.pddpic.com/main.jpg ',
      goods_thumbnail_url: 'https://img.pddpic.com/thumb.jpg',
    });
    assert.ok(preferred);
    assert.equal(preferred.imageUrl, 'https://img.pddpic.com/main.jpg');

    const fallbackThumb = mapPddItemToOffer({
      goods_sign: 'pdd-img-2',
      goods_name: 'MG 强袭自由',
      min_group_price: 25800,
      goods_image_url: 'javascript:alert(1)',
      goods_thumbnail_url: 'https://img.pddpic.com/thumb-2.jpg',
    });
    assert.ok(fallbackThumb);
    assert.equal(fallbackThumb.imageUrl, 'https://img.pddpic.com/thumb-2.jpg');

    const invalidOnly = mapPddItemToOffer({
      goods_sign: 'pdd-img-3',
      goods_name: 'HG 元祖高达',
      min_group_price: 6800,
      goods_image_url: 'not-a-valid-url',
      goods_thumbnail_url: 'ftp://img.pddpic.com/a.jpg',
    });
    assert.ok(invalidOnly);
    assert.equal('imageUrl' in invalidOnly, false);
  });

  it('clamps PDD search page_size to at least 10 and sends custom_parameters with pid', async (t) => {
    const requests = [];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      requests.push(Object.fromEntries(form.entries()));
      if (form.get('type') === 'pdd.ddk.goods.detail') {
        return createJsonResponse({
          goods_detail_response: {
            goods_details: [
              {
                goods_sign: 'detail-1',
                goods_name: '详情商品',
                min_group_price: 9900,
                goods_image_url: 'https://img.pddpic.com/detail.jpg',
              },
            ],
          },
        });
      }
      return createJsonResponse({
        goods_search_response: {
          goods_list: Array.from({ length: 8 }, (_, idx) => ({
            goods_sign: `g-${idx}`,
            goods_name: `高达 ${idx}`,
            min_group_price: 10000 + idx * 100,
          })),
        },
      });
    };

    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_PID: 'pid-12345',
        PDD_API_URL: 'https://mock.pdd.test/router',
      }),
    );

    const offers = await pdd.searchByKeyword('自由高达', 5);
    assert.equal(offers.length, 5);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].page_size, '10');
    assert.equal(requests[0].pid, 'pid-12345');
    assert.equal(requests[0].custom_parameters, '{"uid":"toy-price"}');

    const detail = await pdd.fetchByExternalId('detail-1');
    assert.ok(detail);
    assert.equal(detail.imageUrl, 'https://img.pddpic.com/detail.jpg');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].pid, 'pid-12345');
    assert.equal(requests[1].custom_parameters, '{"uid":"toy-price"}');

    const zeroOffers = await pdd.searchByKeyword('自由高达', 0);
    assert.deepEqual(zeroOffers, []);
    assert.equal(requests.length, 2);
  });

  it('maps Taobao pict_url and white_image into normalized imageUrl', () => {
    const withPict = mapTaobaoItemToOffer({
      item_id: 'tb-img-1',
      title: '万代 MG 自由高达2.0',
      zk_final_price: '238.00',
      pict_url: '//img.alicdn.com/bao/uploaded/free.jpg',
      white_image: 'https://img.alicdn.com/bao/uploaded/white.jpg',
    });
    assert.ok(withPict);
    assert.equal(withPict.imageUrl, 'https://img.alicdn.com/bao/uploaded/free.jpg');

    const withFallback = mapTaobaoItemToOffer({
      item_id: 'tb-img-2',
      title: '万代 RG 牛高达',
      zk_final_price: '218.00',
      pict_url: 'invalid-url',
      white_image: 'https://img.alicdn.com/bao/uploaded/nu-white.jpg',
    });
    assert.ok(withFallback);
    assert.equal(withFallback.imageUrl, 'https://img.alicdn.com/bao/uploaded/nu-white.jpg');
  });

  it('generates PDD promotion jump params and parses miniProgram and fallbackUrl', async (t) => {
    const requests = [];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      requests.push(Object.fromEntries(form.entries()));
      return createJsonResponse({
        goods_promotion_url_generate_response: {
          goods_promotion_url_list: [
            {
              short_url: ' https://p.pinduoduo.com/short-demo ',
              url: 'https://mobile.yangkeduo.com/goods.html?goods_sign=Y9abc123',
              we_app_info: {
                app_id: ' wx32540bd863b27570 ',
                page_path: ' package_a/welfare_coupon/welfare_coupon?goods_sign=Y9abc123 ',
              },
            },
          ],
        },
      });
    };

    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_PID: 'pid-99999',
        PDD_CUSTOM_PARAMETERS: '{"uid":"custom-user"}',
        PDD_API_URL: 'https://mock.pdd.test/router',
      }),
    );

    const jump = await pdd.generatePromotionJump(' Y9abc123 ');
    assert.deepEqual(jump, {
      miniProgram: {
        appId: 'wx32540bd863b27570',
        path: 'package_a/welfare_coupon/welfare_coupon?goods_sign=Y9abc123',
      },
      fallbackUrl: 'https://p.pinduoduo.com/short-demo',
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].type, 'pdd.ddk.goods.promotion.url.generate');
    assert.equal(requests[0].p_id, 'pid-99999');
    assert.equal(requests[0].pid, undefined);
    assert.equal(requests[0].goods_sign_list, JSON.stringify(['Y9abc123']));
    assert.equal(requests[0].generate_we_app, 'true');
    assert.equal(requests[0].generate_short_url, 'true');
    assert.equal(requests[0].custom_parameters, '{"uid":"custom-user"}');
    assert.ok(requests[0].sign);
  });

  it('short-circuits PDD generatePromotionJump without network call when PDD_PID is missing or ID is numeric', async (t) => {
    let fetchCalled = 0;
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () => {
      fetchCalled += 1;
      return createJsonResponse({});
    };

    const noPidPdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
      }),
    );
    assert.equal(await noPidPdd.generatePromotionJump('Y9abc123'), null);

    const configuredPdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_PID: 'pid-99999',
      }),
    );
    assert.equal(await configuredPdd.generatePromotionJump('123456789'), null);
    assert.equal(await configuredPdd.generatePromotionJump('   '), null);
    assert.equal(fetchCalled, 0);
  });

  it('returns null when PDD generatePromotionJump receives error_response', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () =>
      createJsonResponse({
        error_response: {
          error_code: 50001,
          error_msg: 'invalid goods_sign',
        },
      });

    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_PID: 'pid-99999',
        PDD_API_URL: 'https://mock.pdd.test/router',
      }),
    );

    const service = new AdaptersService(new TaobaoAdapter(createConfig()), pdd, new MockAdapter());
    assert.equal(await pdd.generatePromotionJump('Y9invalid'), null);
    assert.equal(await service.generateOfferJump('PINDUODUO', 'Y9invalid'), null);
  });

  it('generates Taobao tpwd via 11655 with url-only params, prefers data.model, and falls back to password_simple verbatim', async (t) => {
    const requests = [];
    let mode = 'model';
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      requests.push(Object.fromEntries(form.entries()));
      if (mode === 'password_simple') {
        return createJsonResponse({
          tbk_tpwd_create_response: {
            data: {
              model: '   ',
              password_simple: '￥SimpleCode99￥',
            },
          },
        });
      }
      if (mode === 'empty') {
        return createJsonResponse({
          tbk_tpwd_create_response: {
            data: {
              model: '',
              password_simple: '',
            },
          },
        });
      }
      return createJsonResponse({
        tbk_tpwd_create_response: {
          data: {
            model: '07￥ CZ0001 AbCdEf123￥ https://m.tb.cn/h.demo123  RG自由高达',
            password_simple: '￥FallbackCode￥',
          },
        },
      });
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );
    const service = new AdaptersService(taobao, new PddAdapter(createConfig()), new MockAdapter());

    // 1. 优先返回 data.model（原样不篡改文案与短链），且仅传必填 url
    const jumpWithModel = await service.generateOfferJump(
      'TAOBAO',
      '  //s.click.taobao.com/t?e=promo123  ',
    );
    assert.deepEqual(jumpWithModel, {
      copyCode: '07￥ CZ0001 AbCdEf123￥ https://m.tb.cn/h.demo123  RG自由高达',
      fallbackUrl: 'https://s.click.taobao.com/t?e=promo123',
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'taobao.tbk.tpwd.create');
    assert.equal(requests[0].url, 'https://s.click.taobao.com/t?e=promo123');
    assert.equal(requests[0].session, undefined);
    assert.equal(requests[0].text, undefined);
    assert.equal(requests[0].logo, undefined);
    assert.equal(requests[0].ext, undefined);
    assert.equal(requests[0].user_id, undefined);
    assert.ok(requests[0].sign);

    // 2. data.model 为空时兜底取 data.password_simple
    mode = 'password_simple';
    const jumpWithSimple = await taobao.generatePromotionJump(
      'https://uland.taobao.com/coupon/edetail?e=xyz',
    );
    assert.deepEqual(jumpWithSimple, {
      copyCode: '￥SimpleCode99￥',
      fallbackUrl: 'https://uland.taobao.com/coupon/edetail?e=xyz',
    });

    // 3. 均为空时返回 null
    mode = 'empty';
    assert.equal(await taobao.generatePromotionJump('https://s.click.taobao.com/t?e=empty'), null);
    assert.equal(requests.length, 3);
  });

  it('short-circuits Taobao tpwd.create for non-affiliate URLs or unconfigured adapter without network calls', async (t) => {
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () => {
      fetchCalls += 1;
      return createJsonResponse({});
    };

    const unconfigured = new TaobaoAdapter(createConfig());
    assert.equal(
      await unconfigured.generatePromotionJump('https://s.click.taobao.com/t?e=abc'),
      null,
    );

    const configured = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
      }),
    );

    const invalidUrls = [
      '',
      '   ',
      '654321000',
      'https://item.taobao.com/item.htm?id=654321000',
      'https://detail.tmall.com/item.htm?id=654321000',
      'https://detail.m.tmall.com/item.htm?id=654321000',
      'https://h5.m.taobao.com/awp/core/detail.htm?id=654321000',
      'https://s.click.taobao.com.evil.com/t?e=1',
      'https://evil.com/?r=https://s.click.taobao.com/t?e=1',
      'https://user:pass@s.click.taobao.com/t?e=1',
      'javascript:alert(1)',
    ];

    for (const candidate of invalidUrls) {
      assert.equal(isTaobaoPromotionUrl(candidate), false);
      assert.equal(extractTaobaoPromotionUrl(candidate), undefined);
      assert.equal(await configured.generatePromotionJump(candidate), null);
    }

    assert.equal(
      extractTaobaoPromotionUrl(' //s.click.taobao.com/t?e=ok '),
      'https://s.click.taobao.com/t?e=ok',
    );
    assert.equal(isTaobaoPromotionUrl('https://uland.taobao.com/coupon/edetail?e=ok'), true);
    assert.equal(fetchCalls, 0);
  });

  it('returns null on error_response, non-2xx HTTP, or timeout in Taobao tpwd.create', async (t) => {
    let mode = 'error_response';
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () => {
      if (mode === 'error_response') {
        return createJsonResponse({
          error_response: { code: 15, sub_code: 'isv.invalid-parameter', sub_msg: 'invalid url' },
        });
      }
      if (mode === 'http_503') {
        return createJsonResponse({ message: 'service unavailable' }, 503);
      }
      const timeoutErr = new Error('The operation was aborted due to timeout');
      timeoutErr.name = 'TimeoutError';
      throw timeoutErr;
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    assert.equal(await taobao.generatePromotionJump('https://s.click.taobao.com/t?e=err1'), null);
    mode = 'http_503';
    assert.equal(await taobao.generatePromotionJump('https://s.click.taobao.com/t?e=err2'), null);
    mode = 'timeout';
    assert.equal(await taobao.generatePromotionJump('https://s.click.taobao.com/t?e=err3'), null);
  });

  it('supports optional biz_scene_id=2 on item.info.get, prioritizes sale_price, and blocks presale_discount_fee_text', async (t) => {
    const requests = [];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      requests.push(Object.fromEntries(form.entries()));
      return createJsonResponse({
        tbk_item_info_get_response: {
          results: {
            n_tbk_item: [
              {
                num_iid: '888001',
                title: '万代 MGEX 强袭自由',
                sale_price: '799.00',
                zk_final_price: '899.00',
                reserve_price: '999.00',
                item_url: 'https://item.taobao.com/item.htm?id=888001',
              },
            ],
          },
        },
      });
    };

    // 1. 默认仅传 platform=2（不传 biz_scene_id），且优先取 sale_price
    const defaultAdapter = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );
    const offerDefault = await defaultAdapter.fetchByExternalId('888001');
    assert.ok(offerDefault);
    assert.equal(offerDefault.originalPriceAmount, 79900);
    assert.equal(requests[0].platform, '2');
    assert.equal(requests[0].biz_scene_id, undefined);

    // 2. 通过调用参数按需传入 biz_scene_id=2
    await defaultAdapter.fetchByExternalId('888001', { bizSceneId: 2 });
    assert.equal(requests[1].platform, '2');
    assert.equal(requests[1].biz_scene_id, '2');

    // 3. 通过环境变量 TAOBAO_ITEM_INFO_BIZ_SCENE_ID=2 按需启用
    const bizSceneAdapter = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_ITEM_INFO_BIZ_SCENE_ID: '2',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );
    await bizSceneAdapter.fetchByExternalId('888001');
    assert.equal(requests[2].platform, '2');
    assert.equal(requests[2].biz_scene_id, '2');

    // 4. sale_price 缺失或无效时回退 zk_final_price / reserve_price
    const fallbackZk = mapTaobaoItemToOffer({
      num_iid: '888002',
      title: '回退 zk_final_price',
      sale_price: '0',
      zk_final_price: '299.50',
      reserve_price: '350.00',
    });
    assert.ok(fallbackZk);
    assert.equal(fallbackZk.originalPriceAmount, 29950);

    const fallbackReserve = mapTaobaoItemToOffer({
      num_iid: '888003',
      title: '回退 reserve_price',
      sale_price: 'invalid',
      zk_final_price: '',
      reserve_price: '350.00',
    });
    assert.ok(fallbackReserve);
    assert.equal(fallbackReserve.originalPriceAmount, 35000);

    // 5. presale_discount_fee_text 非空拦截，空白字符串不误杀
    assert.equal(
      mapTaobaoItemToOffer({
        num_iid: '888004',
        title: '预售立减定金商品',
        sale_price: '50.00',
        presale_deposit: '0',
        presale_discount_fee_text: '付定金立减30元',
      }),
      null,
    );
    const blankPresaleText = mapTaobaoItemToOffer({
      num_iid: '888005',
      title: '空白预售文案现货商品',
      sale_price: '188.00',
      presale_discount_fee_text: '   ',
    });
    assert.ok(blankPresaleText);
    assert.equal(blankPresaleText.originalPriceAmount, 18800);
  });

  it('maps normal in-stock items from material.optional.upgrade nested fields with fallbacks', () => {
    const standardOffer = mapTaobaoItemToOffer({
      item_id: 712345678901,
      item_basic_info: {
        title: '  万代 RG 1/144 自由高达 现货  ',
        short_title: 'RG 自由高达',
        pict_url: '//img.alicdn.com/bao/uploaded/rg-freedom.jpg',
        white_image: 'https://img.alicdn.com/bao/uploaded/rg-freedom-white.jpg',
        shop_title: '  万代官方模玩旗舰店  ',
      },
      price_promotion_info: {
        final_promotion_price: '158.50',
        zk_final_price: '168.50',
        reserve_price: '198.00',
      },
      publish_info: {
        click_url: '//s.click.taobao.com/t?e=upgrade-click',
        coupon_share_url: '//uland.taobao.com/coupon/edetail?e=upgrade-coupon',
      },
    });

    assert.ok(standardOffer);
    assert.equal(standardOffer.platform, 'TAOBAO');
    assert.equal(standardOffer.externalItemId, '712345678901');
    assert.equal(standardOffer.title, '万代 RG 1/144 自由高达 现货');
    assert.equal(standardOffer.shopName, '万代官方模玩旗舰店');
    assert.equal(standardOffer.imageUrl, 'https://img.alicdn.com/bao/uploaded/rg-freedom.jpg');
    assert.equal(standardOffer.originalPriceAmount, 15850);
    assert.equal(standardOffer.jumpType, 'H5_LINK');
    assert.equal(standardOffer.jumpPayload, 'https://s.click.taobao.com/t?e=upgrade-click');
    assert.equal(standardOffer.inStock, true);

    // short_title、white_image、nullable shop_title 与 coupon_share_url 回退
    const fallbackOffer = mapTaobaoItemToOffer({
      item_id: 'open_item_999',
      item_basic_info: {
        title: '   ',
        short_title: 'MG 强袭自由 现货',
        pict_url: 'javascript:alert(1)',
        white_image: '//img.alicdn.com/bao/uploaded/mg-sf-white.jpg',
        shop_title: null,
      },
      price_promotion_info: {
        final_promotion_price: '269.00',
      },
      publish_info: {
        click_url: '   ',
        coupon_share_url: '//uland.taobao.com/coupon/edetail?e=fallback-coupon',
      },
    });

    assert.ok(fallbackOffer);
    assert.equal(fallbackOffer.externalItemId, 'open_item_999');
    assert.equal(fallbackOffer.title, 'MG 强袭自由 现货');
    assert.equal('shopName' in fallbackOffer, false);
    assert.equal(fallbackOffer.imageUrl, 'https://img.alicdn.com/bao/uploaded/mg-sf-white.jpg');
    assert.equal(fallbackOffer.originalPriceAmount, 26900);
    assert.equal(
      fallbackOffer.jumpPayload,
      'https://uland.taobao.com/coupon/edetail?e=fallback-coupon',
    );
  });

  it('maps upgrade coupon/promotion prices without double-deducting coupons and rejects invalid prices', () => {
    // 1. final_promotion_price 已是券后/促销到手价，不得再次扣减 coupon_amount
    const promoWithCoupon = mapTaobaoItemToOffer({
      item_id: '90001',
      item_basic_info: { title: '万代 RG 牛高达 现货' },
      price_promotion_info: {
        final_promotion_price: '208.00',
        zk_final_price: '228.00',
        reserve_price: '258.00',
        coupon_amount: '20',
        coupon_start_fee: '200',
      },
      publish_info: { click_url: 'https://s.click.taobao.com/90001' },
    });
    assert.ok(promoWithCoupon);
    assert.equal(promoWithCoupon.originalPriceAmount, 20800);

    // 2. final_promotion_price 缺失或非法时回退 zk_final_price，并按门槛扣减券额
    const fallbackZkWithCoupon = mapTaobaoItemToOffer({
      item_id: '90002',
      item_basic_info: { title: '万代 RG 海牛高达 现货' },
      price_promotion_info: {
        final_promotion_price: 'NaN',
        zk_final_price: '248.00',
        reserve_price: '280.00',
        coupon_amount: '15',
        coupon_start_fee: '200',
      },
      publish_info: { click_url: 'https://s.click.taobao.com/90002' },
    });
    assert.ok(fallbackZkWithCoupon);
    assert.equal(fallbackZkWithCoupon.originalPriceAmount, 23300);

    // 3. final_promotion_price 与 zk_final_price 均非法时回退 reserve_price
    const fallbackReserve = mapTaobaoItemToOffer({
      item_id: '90003',
      item_basic_info: { title: '万代 HG 风灵高达 现货' },
      price_promotion_info: {
        final_promotion_price: '0',
        zk_final_price: '-50',
        reserve_price: '88.00',
      },
      publish_info: { click_url: 'https://s.click.taobao.com/90003' },
    });
    assert.ok(fallbackReserve);
    assert.equal(fallbackReserve.originalPriceAmount, 8800);

    // 4. 全部价格为非正数 / NaN / 空字符串时拒绝
    for (const badPrice of ['0', '-12.5', 'NaN', 'abc', '', null, undefined, '0.001']) {
      assert.equal(
        mapTaobaoItemToOffer({
          item_id: '90004',
          item_basic_info: { title: '异常价格商品' },
          price_promotion_info: {
            final_promotion_price: badPrice,
            zk_final_price: badPrice,
            reserve_price: badPrice,
          },
        }),
        null,
      );
    }
  });

  it('filters upgrade presale deposit, presale_tail_start_time, bootleg, and abnormal low-price items out of ranking', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () =>
      createJsonResponse({
        tbk_dg_material_optional_upgrade_response: {
          result_list: {
            map_data: [
              // 1. 嵌套 presale_info.presale_deposit > 0 -> 适配器层直接拦截
              {
                item_id: 'pre-1',
                item_basic_info: { title: '万代 RG 自由高达 现货' },
                price_promotion_info: { final_promotion_price: '30.00' },
                presale_info: { presale_deposit: '30.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/pre-1' },
              },
              // 2. 嵌套 presale_info.presale_tail_start_time（毫秒时间戳）-> 适配器层直接拦截
              {
                item_id: 'pre-2',
                item_basic_info: { title: '万代 RG 自由高达 官店' },
                price_promotion_info: { final_promotion_price: '50.00' },
                presale_info: { presale_tail_start_time: 1761926400000 },
                publish_info: { click_url: 'https://s.click.taobao.com/pre-2' },
              },
              // 3. price_promotion_info.presale_tail_start_time（日期字符串）-> 适配器层直接拦截
              {
                item_id: 'pre-3',
                item_basic_info: { title: '万代 RG 自由高达 官方' },
                price_promotion_info: {
                  final_promotion_price: '40.00',
                  presale_tail_start_time: '2026-11-11 00:00:00',
                },
                publish_info: { click_url: 'https://s.click.taobao.com/pre-3' },
              },
              // 4. 标题含 定金 / 订金 / 补款 / 尾款 / 预售 -> L0 过滤拦截
              {
                item_id: 'title-deposit',
                item_basic_info: { title: '万代 RG 自由高达 定金链接' },
                price_promotion_info: { final_promotion_price: '50.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/title-deposit' },
              },
              {
                item_id: 'title-order-deposit',
                item_basic_info: { title: '万代 RG 自由高达 订金专拍' },
                price_promotion_info: { final_promotion_price: '50.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/title-order-deposit' },
              },
              {
                item_id: 'title-balance',
                item_basic_info: { title: '万代 RG 自由高达 补款尾款链接' },
                price_promotion_info: { final_promotion_price: '99.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/title-balance' },
              },
              {
                item_id: 'title-presale',
                item_basic_info: { title: '万代 RG 自由高达 预售 明年发货' },
                price_promotion_info: { final_promotion_price: '80.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/title-presale' },
              },
              // 5. 盗版/非本体与极低引流价 -> L0 过滤拦截
              {
                item_id: 'bootleg-1',
                item_basic_info: { title: '国产 祖国版 RG 自由高达 拼装' },
                price_promotion_info: { final_promotion_price: '58.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/bootleg-1' },
              },
              {
                item_id: 'lure-1',
                item_basic_info: { title: '万代 RG 自由高达 正品' },
                price_promotion_info: { final_promotion_price: '1.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/lure-1' },
              },
              // 6. 唯一正常现货（携带无害零值 presale 字段）-> 保留进入比价
              {
                item_id: 'valid-in-stock',
                item_basic_info: {
                  title: '万代 RG 1/144 自由高达 现货全款',
                  shop_title: '正版模玩店',
                  pict_url: '//img.alicdn.com/valid.jpg',
                },
                price_promotion_info: {
                  final_promotion_price: '168.00',
                  presale_deposit: '0',
                  presale_tail_start_time: 0,
                },
                publish_info: {
                  click_url: '//s.click.taobao.com/valid-in-stock',
                },
              },
            ],
          },
        },
      });

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );
    const service = new AdaptersService(taobao, new PddAdapter(createConfig()), new MockAdapter());

    const offers = await service.searchAll('自由高达', 20, { officialPriceCents: 20000 });
    assert.equal(offers.length, 1);
    assert.equal(offers[0].externalItemId, 'valid-in-stock');
    assert.equal(offers[0].originalPriceAmount, 16800);
    assert.equal(offers[0].jumpPayload, 'https://s.click.taobao.com/valid-in-stock');
    assert.equal(offers[0].imageUrl, 'https://img.alicdn.com/valid.jpg');
  });

  it('handles missing fields, empty responses, and malformed payloads defensively in material.optional.upgrade', async (t) => {
    // 1. 直接调用 mapper 传入畸形/缺失节点
    assert.equal(mapTaobaoItemToOffer(null), null);
    assert.equal(mapTaobaoItemToOffer(undefined), null);
    assert.equal(mapTaobaoItemToOffer({}), null);
    assert.equal(
      mapTaobaoItemToOffer({
        item_id: 'bad-subobjects',
        item_basic_info: 'not-an-object',
        price_promotion_info: null,
        publish_info: 123,
      }),
      null,
    );

    const minimalOffer = mapTaobaoItemToOffer({
      item_id: '555666777',
      item_basic_info: {},
      price_promotion_info: { reserve_price: '99.00' },
      publish_info: {},
    });
    assert.ok(minimalOffer);
    assert.equal(minimalOffer.title, '淘宝商品 555666777');
    assert.equal(minimalOffer.originalPriceAmount, 9900);
    assert.equal('shopName' in minimalOffer, false);
    assert.equal('imageUrl' in minimalOffer, false);
    assert.equal(minimalOffer.jumpPayload, 'https://item.taobao.com/item.htm?id=555666777');

    // 2. 上游接口返回空对象、空数组、非数组 map_data、null JSON 或畸形响应均安全降级为 []
    const malformedResponses = [
      {},
      { tbk_dg_material_optional_upgrade_response: {} },
      { tbk_dg_material_optional_upgrade_response: { result_list: {} } },
      { tbk_dg_material_optional_upgrade_response: { result_list: { map_data: [] } } },
      { tbk_dg_material_optional_upgrade_response: { result_list: { map_data: null } } },
      { tbk_dg_material_optional_upgrade_response: { result_list: { map_data: 'corrupted' } } },
      null,
      'unexpected-string',
      [1, 2, 3],
      {
        tbk_dg_material_optional_upgrade_response: {
          result_list: {
            map_data: [
              null,
              { item_id: '' },
              { item_id: 'no-price', item_basic_info: { title: '缺价' } },
            ],
          },
        },
      },
    ];

    let callIndex = 0;
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () => {
      const payload = malformedResponses[callIndex++];
      return createJsonResponse(payload);
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    for (let i = 0; i < malformedResponses.length; i += 1) {
      const result = await taobao.searchByKeyword('自由高达', 5);
      assert.deepEqual(result, []);
    }
  });

  it('exposes byPlatform stats with graceful degradation and sanitized errorMessage when one platform rejects', async () => {
    const failingPdd = {
      platform: 'PINDUODUO',
      isConfigured: true,
      async searchByKeyword() {
        throw new Error(
          'Rate limit exceeded for https://gw-api.pinduoduo.com/api/router?client_id=ID999&sign=DEADBEEF1234&client_secret=TOP_SECRET_PDD',
        );
      },
      async fetchByExternalId() {
        return null;
      },
    };
    const healthyTaobao = {
      platform: 'TAOBAO',
      isConfigured: true,
      async searchByKeyword() {
        return [
          {
            platform: 'TAOBAO',
            externalItemId: 'tb-ok-1',
            title: '万代 RG 自由高达',
            condition: 'NEW',
            currency: 'CNY',
            originalPriceAmount: 16800,
            inStock: true,
            jumpType: 'H5_LINK',
            jumpPayload: 'https://s.click.taobao.com/tb-ok-1',
          },
        ];
      },
      async fetchByExternalId() {
        return null;
      },
    };

    const service = new AdaptersService(healthyTaobao, failingPdd, new MockAdapter());
    const result = await service.searchAllRawWithStats('自由高达', 10);

    assert.equal(result.offers.length, 1);
    assert.equal(result.offers[0].externalItemId, 'tb-ok-1');
    assert.equal(result.byPlatform.TAOBAO?.status, 'ok');
    assert.equal(result.byPlatform.TAOBAO?.rawCount, 1);
    assert.equal(result.byPlatform.TAOBAO?.retryCount, 0);
    assert.equal(typeof result.byPlatform.TAOBAO?.durationMs, 'number');

    assert.equal(result.byPlatform.PINDUODUO?.status, 'error');
    assert.equal(result.byPlatform.PINDUODUO?.rawCount, 0);
    assert.equal(result.byPlatform.PINDUODUO?.errorCode, 'RATE_LIMIT');
    assert.equal(result.byPlatform.PINDUODUO?.errorMessage?.includes('TOP_SECRET_PDD'), false);
    assert.equal(result.byPlatform.PINDUODUO?.errorMessage?.includes('DEADBEEF1234'), false);
    assert.equal(result.byPlatform.PINDUODUO?.errorMessage?.includes('[REDACTED]'), true);
  });

  it('supports limitByPlatform overrides and marks skipped platforms accurately in searchAllRawWithStats', async () => {
    const calledLimits = {};
    const taobao = {
      platform: 'TAOBAO',
      isConfigured: true,
      async searchByKeyword(_kw, limit) {
        calledLimits.TAOBAO = limit;
        return [
          {
            platform: 'TAOBAO',
            externalItemId: 'tb-1',
            title: '商品1',
            condition: 'NEW',
            currency: 'CNY',
            originalPriceAmount: 10000,
            inStock: true,
            jumpType: 'H5_LINK',
            jumpPayload: 'https://item.taobao.com/item.htm?id=1',
          },
        ];
      },
      async fetchByExternalId() {
        return null;
      },
    };
    const pdd = {
      platform: 'PINDUODUO',
      isConfigured: true,
      async searchByKeyword(_kw, limit) {
        calledLimits.PINDUODUO = limit;
        return [];
      },
      async fetchByExternalId() {
        return null;
      },
    };

    const service = new AdaptersService(taobao, pdd, new MockAdapter());
    const result = await service.searchAllRawWithStats('自由高达', 30, {
      limitByPlatform: { TAOBAO: 20, PINDUODUO: 0 },
    });

    assert.equal(calledLimits.TAOBAO, 20);
    assert.equal(calledLimits.PINDUODUO, undefined);
    assert.equal(result.byPlatform.TAOBAO?.status, 'ok');
    assert.equal(result.byPlatform.TAOBAO?.rawCount, 1);
    assert.equal(result.byPlatform.PINDUODUO?.status, 'skipped');
    assert.equal(result.byPlatform.PINDUODUO?.errorCode, 'LIMIT_ZERO');
    assert.equal(result.byPlatform.PINDUODUO?.rawCount, 0);
  });

  it('retries PDD transient rate-limit and HTTP 429 errors with bounded exponential backoff and records retryCount', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    let nowMs = 10_000;
    const sleeps = [];
    const runtime = {
      now: () => nowMs,
      sleep: async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
      },
      random: () => 0.4,
    };

    // 1. 第 1 次 HTTP 429，第 2 次 PDD 70031 限流，第 3 次成功 -> retryCount=2
    let attempt = 0;
    globalThis.fetch = async () => {
      attempt += 1;
      if (attempt === 1) {
        return {
          ok: false,
          status: 429,
          headers: {
            get(name) {
              return name.toLowerCase() === 'retry-after' ? '1' : null;
            },
          },
          async json() {
            return {};
          },
        };
      }
      if (attempt === 2) {
        return createJsonResponse({
          error_response: {
            error_code: 70031,
            sub_code: 'isv.rate_limit',
            sub_msg: '调用频率超过限制',
          },
        });
      }
      return createJsonResponse({
        goods_search_response: {
          goods_list: [
            {
              goods_sign: 'pdd-retry-ok',
              goods_name: '重试成功商品',
              min_group_price: 8900,
            },
          ],
        },
      });
    };

    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_API_URL: 'https://mock.pdd.test/router',
        PDD_MIN_INTERVAL_MS: '0',
        PDD_MAX_RETRIES: '2',
        PDD_RETRY_BASE_DELAY_MS: '500',
        PDD_RETRY_MAX_DELAY_MS: '5000',
      }),
      runtime,
    );

    const outcome = await pdd.searchByKeywordWithMeta('自由高达', 10);
    assert.equal(attempt, 3);
    assert.equal(outcome.offers.length, 1);
    assert.equal(outcome.offers[0].externalItemId, 'pdd-retry-ok');
    assert.equal(outcome.stat.status, 'ok');
    assert.equal(outcome.stat.rawCount, 1);
    assert.equal(outcome.stat.retryCount, 2);
    // 第 1 次 Retry-After=1s >= 550ms -> 1000ms；第 2 次 500*2 + 25%*0.4 = 1100ms
    assert.deepEqual(sleeps, [1000, 1100]);

    // 2. 持续限流时在 maxRetries 后停止并返回 sanitized error stat
    let failCalls = 0;
    sleeps.length = 0;
    globalThis.fetch = async () => {
      failCalls += 1;
      return createJsonResponse({
        error_response: {
          error_code: 70032,
          error_msg: '请求过于频繁 client_secret=SUPER_PDD_SECRET sign=ABCD1234',
        },
      });
    };

    const exhausted = await pdd.searchByKeywordWithMeta('自由高达', 10);
    assert.equal(failCalls, 3); // 1 次初始 + 2 次重试
    assert.equal(exhausted.offers.length, 0);
    assert.equal(exhausted.stat.status, 'error');
    assert.equal(exhausted.stat.errorCode, 'RATE_LIMIT');
    assert.equal(exhausted.stat.retryCount, 2);
    assert.equal(exhausted.stat.errorMessage?.includes('SUPER_PDD_SECRET'), false);
    assert.equal(exhausted.stat.errorMessage?.includes('ABCD1234'), false);
    assert.equal(sleeps.length, 2);
  });

  it('does NOT retry non-retryable PDD auth, permission, or invalid-param errors', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    const nonRetryableCases = [
      {
        label: 'auth error',
        payload: { error_response: { error_code: 10002, error_msg: 'invalid sign' } },
        expectedCode: 'AUTH_ERROR',
      },
      {
        label: 'permission error',
        payload: { error_response: { error_code: 20001, error_msg: 'permission denied' } },
        expectedCode: 'PERMISSION_DENIED',
      },
      {
        label: 'invalid param error',
        payload: { error_response: { error_code: 50001, error_msg: 'invalid pid parameter' } },
        expectedCode: 'INVALID_PARAM',
      },
    ];

    for (const testCase of nonRetryableCases) {
      let calls = 0;
      const sleeps = [];
      globalThis.fetch = async () => {
        calls += 1;
        return createJsonResponse(testCase.payload);
      };

      const pdd = new PddAdapter(
        createConfig({
          PDD_CLIENT_ID: 'pdd-id',
          PDD_CLIENT_SECRET: 'pdd-secret',
          PDD_API_URL: 'https://mock.pdd.test/router',
          PDD_MIN_INTERVAL_MS: '0',
          PDD_MAX_RETRIES: '3',
          PDD_RETRY_BASE_DELAY_MS: '500',
        }),
        {
          now: () => 50_000,
          sleep: async (ms) => {
            sleeps.push(ms);
          },
          random: () => 0,
        },
      );

      const result = await pdd.searchByKeywordWithMeta('自由高达', 10);
      assert.equal(calls, 1, `should not retry ${testCase.label}`);
      assert.equal(sleeps.length, 0);
      assert.equal(result.stat.status, 'error');
      assert.equal(result.stat.errorCode, testCase.expectedCode);
      assert.equal(result.stat.retryCount, 0);
    }

    // 校验 HTTP 401/403 也不重试，HTTP 503 与超时可重试
    assert.equal(classifyPddHttpStatus(401).retryable, false);
    assert.equal(classifyPddHttpStatus(403).retryable, false);
    assert.equal(classifyPddHttpStatus(429).retryable, true);
    assert.equal(classifyPddHttpStatus(503).retryable, true);
    assert.equal(
      classifyPddErrorResponse({ error_code: 70031, error_msg: '限流' }).retryable,
      true,
    );
    assert.equal(
      classifyPddErrorResponse({ error_code: 10002, error_msg: '签名错误' }).retryable,
      false,
    );

    const timeoutErr = new Error('The operation was aborted due to timeout');
    timeoutErr.name = 'TimeoutError';
    assert.equal(classifyPddNetworkError(timeoutErr).retryable, true);
    assert.equal(classifyPddNetworkError(timeoutErr).errorCode, 'TIMEOUT');
    assert.equal(computePddRetryDelayMs(0, 800, 5000, 0), 800);
    assert.equal(computePddRetryDelayMs(1, 800, 5000, 1), 2000);
    assert.equal(computePddRetryDelayMs(5, 800, 5000, 1), 5000);
  });

  it('enforces per-adapter minimum spacing/throttle gate across sequential and concurrent PDD calls', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    let virtualNowMs = 1_000;
    const sleepCalls = [];
    const fetchTimestamps = [];

    globalThis.fetch = async () => {
      fetchTimestamps.push(virtualNowMs);
      virtualNowMs += 50; // 模拟请求耗时 50ms
      return createJsonResponse({
        goods_search_response: {
          goods_list: [
            {
              goods_sign: `g-${fetchTimestamps.length}`,
              goods_name: '节流测试商品',
              min_group_price: 9900,
            },
          ],
        },
      });
    };

    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_API_URL: 'https://mock.pdd.test/router',
        PDD_MIN_INTERVAL_MS: '600',
        PDD_MAX_RETRIES: '0',
      }),
      {
        now: () => virtualNowMs,
        sleep: async (ms) => {
          sleepCalls.push(ms);
          virtualNowMs += ms;
        },
        random: () => 0,
      },
    );

    // 并发触发 3 次 PDD 检索，节流门控应将其串行并确保相邻请求发起间隔 >= 600ms
    const results = await Promise.all([
      pdd.searchByKeywordWithMeta('高达A', 10),
      pdd.searchByKeywordWithMeta('高达B', 10),
      pdd.searchByKeywordWithMeta('高达C', 10),
    ]);

    assert.equal(results.length, 3);
    assert.equal(fetchTimestamps.length, 3);
    assert.ok(fetchTimestamps[1] - fetchTimestamps[0] >= 600);
    assert.ok(fetchTimestamps[2] - fetchTimestamps[1] >= 600);
    assert.equal(sleepCalls.length, 2);
  });

  it('classifies PDD 50001/40009 duoId restriction distinctly as non-retryable DUO_ID_RESTRICTED without misclassifying normal 50001 errors', () => {
    const exactStringSubCode = classifyPddErrorResponse({
      error_code: 50001,
      sub_code: '40009',
      sub_msg: '当前duoId因大量调取商品接口但出单较少被限制使用',
    });
    assert.equal(exactStringSubCode.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);
    assert.equal(exactStringSubCode.retryable, false);
    assert.equal(
      isPddDuoIdRestrictedError({
        error_code: 50001,
        sub_code: 40009,
        sub_msg: 'restricted',
      }),
      true,
    );

    const byMessageCode = classifyPddErrorResponse({
      error_code: 50001,
      error_msg: '40009 当前duoId被限制使用 client_secret=LEAK_ME sign=DEAD1234',
    });
    assert.equal(byMessageCode.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);
    assert.equal(byMessageCode.retryable, false);
    assert.equal(byMessageCode.errorMessage.includes('LEAK_ME'), false);
    assert.equal(byMessageCode.errorMessage.includes('DEAD1234'), false);

    const byRestrictionTextOnly = classifyPddErrorResponse({
      error_code: 50001,
      sub_msg: '当前duoId因出单较少被限制使用',
    });
    assert.equal(byRestrictionTextOnly.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);
    assert.equal(byRestrictionTextOnly.retryable, false);

    // 普通 50001 参数错误或仅数字巧合包含 40009123 不可误判为 duoId 熔断
    for (const nonDuoError of [
      { error_code: 50001, error_msg: 'invalid pid parameter' },
      { error_code: 50001, sub_code: '40001', sub_msg: 'invalid goods_sign' },
      { error_code: 50001, error_msg: 'goods_id 40009123 invalid' },
    ]) {
      assert.equal(isPddDuoIdRestrictedError(nonDuoError), false);
      const classified = classifyPddErrorResponse(nonDuoError);
      assert.equal(classified.errorCode, 'INVALID_PARAM');
      assert.equal(classified.retryable, false);
    }
  });

  it('opens PDD cooldown circuit on 50001/40009, skips subsequent search/detail calls without fetch, keeps generatePromotionJump exempt, and auto-resets after cooldown', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    let nowMs = 1_700_000_000_000;
    const sleeps = [];
    const fetchCalls = [];
    let searchMode = 'duo_limit';

    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      const type = form.get('type') ?? '';
      fetchCalls.push({ type, keyword: form.get('keyword') ?? '', at: nowMs });

      if (type === 'pdd.ddk.goods.promotion.url.generate') {
        return createJsonResponse({
          goods_promotion_url_generate_response: {
            goods_promotion_url_list: [
              {
                short_url: 'https://p.pinduoduo.com/promo-exempt',
                we_app_info: {
                  app_id: 'wx32540bd863b27570',
                  page_path: 'pages/goods/detail?goods_sign=Y9exempt',
                },
              },
            ],
          },
        });
      }

      if (searchMode === 'duo_limit') {
        return createJsonResponse({
          error_response: {
            error_code: 50001,
            sub_code: '40009',
            sub_msg: '当前duoId因大量调取商品接口但出单较少被限制使用',
          },
        });
      }

      return createJsonResponse({
        goods_search_response: {
          goods_list: [
            {
              goods_sign: 'pdd-recovered-1',
              goods_name: '恢复后的拼多多商品',
              min_group_price: 12800,
            },
          ],
        },
      });
    };

    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_PID: 'pid-1',
        PDD_API_URL: 'https://mock.pdd.test/router',
        PDD_MIN_INTERVAL_MS: '0',
        PDD_MAX_RETRIES: '3',
        PDD_DUO_LIMIT_COOLDOWN_MS: '60000',
      }),
      {
        now: () => nowMs,
        sleep: async (ms) => {
          sleeps.push(ms);
          nowMs += ms;
        },
        random: () => 0,
      },
    );

    assert.equal(pdd.duoLimitCooldownMs, 60_000);
    assert.equal(
      new PddAdapter(createConfig()).duoLimitCooldownMs,
      DEFAULT_PDD_DUO_LIMIT_COOLDOWN_MS,
    );

    // 1. 首次 50001/40009 -> 返回 DUO_ID_RESTRICTED，不重试，开启 60s 冷却熔断
    const first = await pdd.searchByKeywordWithMeta('RG 自由高达', 10);
    assert.equal(fetchCalls.length, 1);
    assert.equal(sleeps.length, 0);
    assert.equal(first.offers.length, 0);
    assert.equal(first.stat.status, 'error');
    assert.equal(first.stat.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);
    assert.equal(first.stat.retryCount, 0);

    // 2. 冷却期内（now < cooldownUntil）：searchByKeyword / searchByKeywordWithMeta / fetchByExternalId 立即短路且不发 HTTP 请求
    nowMs += 30_000;
    const skippedSearch = await pdd.searchByKeywordWithMeta('MG 强袭自由', 10);
    assert.equal(fetchCalls.length, 1);
    assert.equal(skippedSearch.offers.length, 0);
    assert.equal(skippedSearch.stat.status, 'skipped');
    assert.equal(skippedSearch.stat.errorCode, PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE);
    assert.equal(skippedSearch.stat.durationMs, 0);
    assert.equal(skippedSearch.stat.retryCount, 0);
    assert.match(skippedSearch.stat.errorMessage ?? '', /冷却中/);

    const skippedPlain = await pdd.searchByKeyword('HG 风灵高达', 10);
    assert.deepEqual(skippedPlain, []);
    const skippedDetail = await pdd.fetchByExternalId('Y9detail');
    assert.equal(skippedDetail, null);
    assert.equal(fetchCalls.length, 1);

    // 3. 推广转链 generatePromotionJump 保持豁免（可促成出单），且其成功不会提前解除商品接口冷却
    const jumpDuringCooldown = await pdd.generatePromotionJump('Y9exempt');
    assert.ok(jumpDuringCooldown);
    assert.equal(jumpDuringCooldown.fallbackUrl, 'https://p.pinduoduo.com/promo-exempt');
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].type, 'pdd.ddk.goods.promotion.url.generate');

    const stillSkipped = await pdd.searchByKeywordWithMeta('PG 元祖高达', 10);
    assert.equal(stillSkipped.stat.status, 'skipped');
    assert.equal(stillSkipped.stat.errorCode, PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE);
    assert.equal(fetchCalls.length, 2);

    // 4. 冷却刚好到期（now === cooldownUntil）：自动重置并正常探测网关，成功后保持打开状态
    nowMs += 30_000; // 距首次触发恰好 60_000ms
    searchMode = 'ok';
    const probeSuccess = await pdd.searchByKeywordWithMeta('RG 牛高达', 10);
    assert.equal(fetchCalls.length, 3);
    assert.equal(probeSuccess.stat.status, 'ok');
    assert.equal(probeSuccess.offers.length, 1);
    assert.equal(probeSuccess.offers[0].externalItemId, 'pdd-recovered-1');

    // 5. 恢复后后续请求继续正常放行
    const afterRecovery = await pdd.searchByKeywordWithMeta('RG 沙扎比', 10);
    assert.equal(fetchCalls.length, 4);
    assert.equal(afterRecovery.stat.status, 'ok');
    assert.equal(afterRecovery.offers.length, 1);
  });

  it('does NOT open PDD circuit breaker on non-40009 50001 errors and honors PDD_DUO_LIMIT_COOLDOWN_MS=0', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    let callIndex = 0;
    globalThis.fetch = async () => {
      callIndex += 1;
      if (callIndex === 1) {
        return createJsonResponse({
          error_response: {
            error_code: 50001,
            sub_code: '40001',
            sub_msg: 'invalid keyword parameter',
          },
        });
      }
      return createJsonResponse({
        goods_search_response: {
          goods_list: [
            {
              goods_sign: 'pdd-after-50001',
              goods_name: '非40009后续商品',
              min_group_price: 9900,
            },
          ],
        },
      });
    };

    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_API_URL: 'https://mock.pdd.test/router',
        PDD_MIN_INTERVAL_MS: '0',
        PDD_MAX_RETRIES: '2',
        PDD_DUO_LIMIT_COOLDOWN_MS: '60000',
      }),
      { now: () => 10_000, sleep: async () => {}, random: () => 0 },
    );

    const first = await pdd.searchByKeywordWithMeta('测试参数', 10);
    assert.equal(first.stat.status, 'error');
    assert.equal(first.stat.errorCode, 'INVALID_PARAM');
    assert.equal(callIndex, 1);

    const second = await pdd.searchByKeywordWithMeta('自由高达', 10);
    assert.equal(callIndex, 2);
    assert.equal(second.stat.status, 'ok');
    assert.equal(second.offers.length, 1);

    // PDD_DUO_LIMIT_COOLDOWN_MS=0 时禁用熔断冷却：每次 50001/40009 都识别为 DUO_ID_RESTRICTED 但不短路后续请求
    let disabledCalls = 0;
    globalThis.fetch = async () => {
      disabledCalls += 1;
      return createJsonResponse({
        error_response: {
          error_code: 50001,
          sub_code: '40009',
          sub_msg: '当前duoId因大量调取商品接口但出单较少被限制使用',
        },
      });
    };

    const disabledCooldownPdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_API_URL: 'https://mock.pdd.test/router',
        PDD_MIN_INTERVAL_MS: '0',
        PDD_MAX_RETRIES: '2',
        PDD_DUO_LIMIT_COOLDOWN_MS: '0',
      }),
      { now: () => 20_000, sleep: async () => {}, random: () => 0 },
    );

    const r1 = await disabledCooldownPdd.searchByKeywordWithMeta('A', 10);
    const r2 = await disabledCooldownPdd.searchByKeywordWithMeta('B', 10);
    assert.equal(disabledCalls, 2);
    assert.equal(r1.stat.status, 'error');
    assert.equal(r1.stat.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);
    assert.equal(r2.stat.status, 'error');
    assert.equal(r2.stat.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);
  });

  it('keeps TAOBAO unaffected in AdaptersService.searchAllRawWithStats when PDD duoId circuit is open', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    let nowMs = 500_000;
    let taobaoCalls = 0;
    let pddCalls = 0;

    globalThis.fetch = async (url) => {
      if (String(url).includes('taobao')) {
        taobaoCalls += 1;
        return createJsonResponse({
          tbk_dg_material_optional_upgrade_response: {
            result_list: {
              map_data: [
                {
                  item_id: `tb-${taobaoCalls}`,
                  item_basic_info: { title: `淘宝高达 ${taobaoCalls}` },
                  price_promotion_info: { final_promotion_price: '188.00' },
                  publish_info: { click_url: `https://s.click.taobao.com/tb-${taobaoCalls}` },
                },
              ],
            },
          },
        });
      }

      pddCalls += 1;
      return createJsonResponse({
        error_response: {
          error_code: 50001,
          sub_code: '40009',
          sub_msg: '当前duoId因大量调取商品接口但出单较少被限制使用',
        },
      });
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '12345',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );
    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_API_URL: 'https://mock.pdd.test/router',
        PDD_MIN_INTERVAL_MS: '0',
        PDD_MAX_RETRIES: '2',
        PDD_DUO_LIMIT_COOLDOWN_MS: '120000',
      }),
      { now: () => nowMs, sleep: async () => {}, random: () => 0 },
    );
    const service = new AdaptersService(taobao, pdd, new MockAdapter());

    // 第 1 轮：TAOBAO 正常，PDD 触发 50001/40009 并开启熔断
    const firstBatch = await service.searchAllRawWithStats('RG 自由高达', 10);
    assert.equal(taobaoCalls, 1);
    assert.equal(pddCalls, 1);
    assert.equal(firstBatch.offers.length, 1);
    assert.equal(firstBatch.offers[0].platform, 'TAOBAO');
    assert.equal(firstBatch.byPlatform.TAOBAO?.status, 'ok');
    assert.equal(firstBatch.byPlatform.TAOBAO?.rawCount, 1);
    assert.equal(firstBatch.byPlatform.PINDUODUO?.status, 'error');
    assert.equal(firstBatch.byPlatform.PINDUODUO?.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);

    // 第 2 轮（冷却期内）：TAOBAO 依然正常调用，PDD 短路为 skipped/CIRCUIT_OPEN_DUO_LIMIT 且不调用 fetch
    nowMs += 10_000;
    const secondBatch = await service.searchAllRawWithStats('MG 强袭自由', 10);
    assert.equal(taobaoCalls, 2);
    assert.equal(pddCalls, 1);
    assert.equal(secondBatch.offers.length, 1);
    assert.equal(secondBatch.offers[0].externalItemId, 'tb-2');
    assert.equal(secondBatch.byPlatform.TAOBAO?.status, 'ok');
    assert.equal(secondBatch.byPlatform.TAOBAO?.rawCount, 1);
    assert.equal(secondBatch.byPlatform.PINDUODUO?.status, 'skipped');
    assert.equal(
      secondBatch.byPlatform.PINDUODUO?.errorCode,
      PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE,
    );
    assert.equal(secondBatch.byPlatform.PINDUODUO?.rawCount, 0);
  });

  it('extractTaobaoStableItemId handles rotated .upgrade prefixes, numeric num_iids, and edge cases without breaking fetchByExternalId', async (t) => {
    const idA = 'AobN6QPFzt4XvDy7ZnIJVZuvtn-GKppyOWefb64D4obZIno';
    const idB = 'MWr8bdkcKtXeQXRgQgTYD7FQtA-GKppyOWefb64D4obZIno';
    const id25Prefix19Suffix = 'vbYvnWxcZt67AOWWq5IM58s0t-0vZZKwjAcB4Zxprq4sn';

    assert.equal(isTaobaoDynamicItemId(idA), true);
    assert.equal(isTaobaoDynamicItemId(idB), true);
    assert.equal(isTaobaoDynamicItemId(id25Prefix19Suffix), true);
    assert.equal(extractTaobaoStableItemId(idA), 'GKppyOWefb64D4obZIno');
    assert.equal(extractTaobaoStableItemId(idB), 'GKppyOWefb64D4obZIno');
    assert.equal(extractTaobaoStableItemId(`  ${idA}  `), 'GKppyOWefb64D4obZIno');
    assert.equal(extractTaobaoStableItemId(id25Prefix19Suffix), '0vZZKwjAcB4Zxprq4sn');

    // 纯数字 num_iid、短测试 ID、下划线 seed ID、UUID 及空值应保持原样（不误截断）
    for (const untouched of [
      '654321000',
      'tb-1001',
      'tb_mg_freedom_001',
      '550e8400-e29b-41d4-a716-446655440000',
      'shortprefix-shortsuffix',
    ]) {
      assert.equal(isTaobaoDynamicItemId(untouched), false);
      assert.equal(extractTaobaoStableItemId(untouched), untouched);
    }
    assert.equal(extractTaobaoStableItemId(''), '');
    assert.equal(extractTaobaoStableItemId('   '), '');

    // fetchByExternalId 必须透传完整 <prefix>-<suffix> 给 item.info.get，绝不截断为裸后缀
    const requests = [];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });
    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      requests.push(Object.fromEntries(form.entries()));
      return createJsonResponse({
        tbk_item_info_get_response: {
          results: {
            n_tbk_item: [
              {
                item_id: idB,
                title: '万代 RG 1/144 自由高达 现货',
                sale_price: '168.00',
                item_url: 'https://s.click.taobao.com/t?e=promo1',
              },
            ],
          },
        },
      });
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );
    const fetched = await taobao.fetchByExternalId(idB);
    assert.ok(fetched);
    assert.equal(fetched.externalItemId, idB);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].num_iids, idB);
  });

  it('gates PDD coupon subtraction by has_coupon and coupon_min_order_amount threshold', () => {
    const noCouponFlag = mapPddItemToOffer({
      goods_sign: 'pdd-c1',
      goods_name: '无券标记商品',
      min_group_price: 6900,
      coupon_discount: 500,
      has_coupon: false,
    });
    assert.ok(noCouponFlag);
    assert.equal(noCouponFlag.originalPriceAmount, 6900);

    const belowMinOrder = mapPddItemToOffer({
      goods_sign: 'pdd-c2',
      goods_name: '未达满减门槛商品',
      min_group_price: 6900,
      coupon_discount: 500,
      coupon_min_order_amount: 10000,
      has_coupon: true,
    });
    assert.ok(belowMinOrder);
    assert.equal(belowMinOrder.originalPriceAmount, 6900);

    const equalMinOrder = mapPddItemToOffer({
      goods_sign: 'pdd-c3',
      goods_name: '刚好达满减门槛商品',
      min_group_price: 6900,
      coupon_discount: 500,
      coupon_min_order_amount: 6900,
      has_coupon: true,
    });
    assert.ok(equalMinOrder);
    assert.equal(equalMinOrder.originalPriceAmount, 6400);

    const zeroMinOrder = mapPddItemToOffer({
      goods_sign: 'pdd-c4',
      goods_name: '无门槛券商品',
      min_group_price: 6900,
      coupon_discount: 500,
      coupon_min_order_amount: 0,
      has_coupon: true,
    });
    assert.ok(zeroMinOrder);
    assert.equal(zeroMinOrder.originalPriceAmount, 6400);

    const invalidMinOrder = mapPddItemToOffer({
      goods_sign: 'pdd-c5',
      goods_name: '异常门槛商品',
      min_group_price: 6900,
      coupon_discount: 500,
      coupon_min_order_amount: Number.NaN,
      has_coupon: true,
    });
    assert.ok(invalidMinOrder);
    assert.equal(invalidMinOrder.originalPriceAmount, 6900);
  });

  it('forbids MockAdapter fallback in production when no real adapters are configured', async () => {
    let mockCalls = 0;
    const mock = {
      platform: 'TAOBAO',
      isConfigured: true,
      async searchByKeyword() {
        mockCalls += 1;
        return [
          {
            platform: 'TAOBAO',
            externalItemId: 'mock-1',
            title: 'Mock 商品',
            condition: 'NEW',
            currency: 'CNY',
            originalPriceAmount: 9900,
            inStock: true,
            jumpType: 'H5_LINK',
            jumpPayload: 'https://example.com/mock',
          },
        ];
      },
      async fetchByExternalId() {
        return null;
      },
    };
    const taobao = new TaobaoAdapter(createConfig());
    const pdd = new PddAdapter(createConfig());
    const service = new AdaptersService(
      taobao,
      pdd,
      mock,
      createConfig({ NODE_ENV: '  PRODUCTION  ' }),
    );
    const warnings = [];
    service.logger.warn = (msg) => warnings.push(String(msg));

    const result = await service.searchAllRawWithStats('自由高达', 5);
    assert.deepEqual(result.offers, []);
    assert.equal(result.byPlatform.TAOBAO?.status, 'skipped');
    assert.equal(result.byPlatform.TAOBAO?.errorCode, 'NOT_CONFIGURED');
    assert.equal(result.byPlatform.PINDUODUO?.status, 'skipped');
    assert.equal(result.byPlatform.PINDUODUO?.errorCode, 'NOT_CONFIGURED');
    assert.equal(mockCalls, 0);
    assert.equal(warnings.length, 1);

    const allOffers = await service.searchAll('自由高达', 5);
    assert.deepEqual(allOffers, []);
    assert.equal(mockCalls, 0);
  });

  it('distinguishes ok, not_found, error, and skipped in fetchByExternalIdWithMeta without breaking fetchByExternalId', async (t) => {
    let tbResponse = {
      status: 200,
      payload: { tbk_item_info_get_response: { results: { n_tbk_item: [] } } },
    };
    let pddResponse = {
      status: 200,
      payload: { goods_detail_response: { goods_details: [] } },
    };
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (url) => {
      if (String(url).includes('taobao')) {
        return createJsonResponse(tbResponse.payload, tbResponse.status);
      }
      return createJsonResponse(pddResponse.payload, pddResponse.status);
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );
    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_PID: 'pid-1',
        PDD_MIN_INTERVAL_MS: '0',
        PDD_MAX_RETRIES: '0',
        PDD_API_URL: 'https://mock.pdd.test/router',
      }),
    );
    const service = new AdaptersService(taobao, pdd, new MockAdapter());

    // 1. not_found（上游 200 返回空数组）
    const tbNotFound = await service.fetchByExternalIdWithMeta('TAOBAO', '10001');
    assert.equal(tbNotFound.status, 'not_found');
    assert.equal(tbNotFound.offer, null);

    const pddNotFound = await service.fetchByExternalIdWithMeta('PINDUODUO', 'Y9missing');
    assert.equal(pddNotFound.status, 'not_found');
    assert.equal(pddNotFound.offer, null);

    // 2. error（上游 HTTP 502 / API error_response）
    tbResponse = { status: 502, payload: { message: 'bad gateway' } };
    const tbErr = await service.fetchByExternalIdWithMeta('TAOBAO', '10001');
    assert.equal(tbErr.status, 'error');
    assert.equal(tbErr.offer, null);
    assert.equal(tbErr.errorCode, 'HTTP_502');
    // 旧接口保持兼容返回 null
    assert.equal(await service.fetchByExternalId('TAOBAO', '10001'), null);

    pddResponse = {
      status: 200,
      payload: {
        error_response: {
          error_code: 50001,
          sub_code: '40009',
          sub_msg: '当前duoId被限制使用',
        },
      },
    };
    const pddRestricted = await service.fetchByExternalIdWithMeta('PINDUODUO', 'Y9pdd1');
    assert.equal(pddRestricted.status, 'error');
    assert.equal(pddRestricted.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);

    // 3. duoId 熔断冷却期间再次拉取返回 skipped（不误计为新错误）
    const pddSkipped = await service.fetchByExternalIdWithMeta('PINDUODUO', 'Y9pdd1');
    assert.equal(pddSkipped.status, 'skipped');
    assert.equal(pddSkipped.errorCode, PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE);
  });

  it('trims PDD_CLIENT_ID and PDD_CLIENT_SECRET in isConfigured and request signing', async (t) => {
    const blankCreds = new PddAdapter(
      createConfig({ PDD_CLIENT_ID: '   ', PDD_CLIENT_SECRET: '  \t ' }),
    );
    assert.equal(blankCreds.isConfigured, false);

    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    const sentForms = [];
    globalThis.fetch = async (_url, init) => {
      const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')).entries());
      sentForms.push(form);
      return createJsonResponse({
        goods_search_response: {
          goods_list: [
            {
              goods_sign: 'pdd-trimmed-1',
              goods_name: '万代 RG 自由高达',
              min_group_price: 16800,
            },
          ],
        },
      });
    };

    const trimmedPdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: '  trimmed-id  ',
        PDD_CLIENT_SECRET: '  trimmed-secret\n',
        PDD_API_URL: 'https://mock.pdd.test/router',
        PDD_MIN_INTERVAL_MS: '0',
      }),
      { now: () => 1_700_000_000_000, sleep: async () => {}, random: () => 0 },
    );
    assert.equal(trimmedPdd.isConfigured, true);

    const res = await trimmedPdd.searchByKeywordWithMeta('自由高达', 10);
    assert.equal(res.stat.status, 'ok');
    assert.equal(sentForms.length, 1);
    assert.equal(sentForms[0].client_id, 'trimmed-id');
    const { sign, ...unsignedParams } = sentForms[0];
    assert.equal(sign, signPddParams(unsignedParams, 'trimmed-secret'));
  });

  it('persists and restores PDD duoId cooldown in Redis across restarts and falls back gracefully when Redis throws', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    let nowMs = Date.parse('2026-12-24T12:00:00.000Z');
    const store = new Map();
    const setCalls = [];
    const delCalls = [];
    const redisMock = {
      async getJson(key) {
        const entry = store.get(key);
        if (!entry) return null;
        if (nowMs >= entry.expiresAtMs) {
          store.delete(key);
          return null;
        }
        return entry.value;
      },
      async setJson(key, value, ttlSeconds) {
        setCalls.push({ key, value, ttlSeconds });
        store.set(key, { value, expiresAtMs: nowMs + ttlSeconds * 1000 });
      },
      async del(key) {
        delCalls.push(key);
        store.delete(key);
      },
    };

    let fetchMode = 'restricted';
    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount += 1;
      if (fetchMode === 'restricted') {
        return createJsonResponse({
          error_response: {
            error_code: 50001,
            sub_code: '40009',
            sub_msg: '当前duoId因大量调取商品接口但出单较少被限制使用',
          },
        });
      }
      return createJsonResponse({
        goods_search_response: {
          goods_list: [
            {
              goods_sign: 'pdd-after-redis-cooldown',
              goods_name: '恢复后的拼多多商品',
              min_group_price: 9900,
            },
          ],
        },
      });
    };

    const config = createConfig({
      PDD_CLIENT_ID: 'pdd-id',
      PDD_CLIENT_SECRET: 'pdd-secret',
      PDD_API_URL: 'https://mock.pdd.test/router',
      PDD_MIN_INTERVAL_MS: '0',
      PDD_MAX_RETRIES: '0',
      PDD_DUO_LIMIT_COOLDOWN_MS: '1800000',
    });

    // 1. 实例 A 触发 50001/40009 -> 写入 Redis 冷却键及对应 TTL（1800s）
    const instanceA = new PddAdapter(
      config,
      { now: () => nowMs, sleep: async () => {} },
      redisMock,
    );
    const first = await instanceA.searchByKeywordWithMeta('自由高达', 10);
    assert.equal(first.stat.status, 'error');
    assert.equal(first.stat.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);
    assert.equal(setCalls.length, 1);
    assert.equal(setCalls[0].key, PDD_DUO_LIMIT_COOLDOWN_REDIS_KEY);
    assert.equal(setCalls[0].value, nowMs + 1_800_000);
    assert.equal(setCalls[0].ttlSeconds, 1800);

    // 2. 模拟容器重启：新实例 B 通过 onModuleInit 从 Redis 恢复剩余冷却时间，直接短路不打网关
    nowMs += 300_000;
    const instanceB = new PddAdapter(
      config,
      { now: () => nowMs, sleep: async () => {} },
      redisMock,
    );
    await instanceB.onModuleInit();
    assert.equal(instanceB.getDuoLimitCooldownRemainingMs(), 1_500_000);
    assert.equal(instanceB.getDuoLimitCooldownUntilMs(), nowMs + 1_500_000);

    const skippedAfterRestart = await instanceB.searchByKeywordWithMeta('沙扎比', 10);
    assert.equal(skippedAfterRestart.stat.status, 'skipped');
    assert.equal(skippedAfterRestart.stat.errorCode, PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE);
    assert.equal(fetchCount, 1);

    // 3. 冷却到期后恢复探测成功并清理 Redis 冷却键
    nowMs += 1_500_000;
    fetchMode = 'ok';
    const recovered = await instanceB.searchByKeywordWithMeta('牛高达', 10);
    assert.equal(recovered.stat.status, 'ok');
    assert.equal(fetchCount, 2);
    assert.deepEqual(delCalls, [PDD_DUO_LIMIT_COOLDOWN_REDIS_KEY]);

    // 4. Redis 抛出异常时优雅降级为进程内冷却，不中断业务流程
    const brokenRedis = {
      async getJson() {
        throw new Error('redis read ECONNREFUSED');
      },
      async setJson() {
        throw new Error('redis write ECONNREFUSED');
      },
      async del() {
        throw new Error('redis del ECONNREFUSED');
      },
    };
    fetchMode = 'restricted';
    const fallbackPdd = new PddAdapter(
      config,
      { now: () => nowMs, sleep: async () => {} },
      brokenRedis,
    );
    await fallbackPdd.onModuleInit();
    const tripped = await fallbackPdd.searchByKeywordWithMeta('独角兽', 10);
    assert.equal(tripped.stat.status, 'error');
    assert.equal(tripped.stat.errorCode, PDD_DUO_ID_RESTRICTED_ERROR_CODE);
    assert.equal(fallbackPdd.getDuoLimitCooldownRemainingMs(), 1_800_000);

    const inMemSkipped = await fallbackPdd.searchByKeywordWithMeta('风灵', 10);
    assert.equal(inMemSkipped.stat.status, 'skipped');
    assert.equal(inMemSkipped.stat.errorCode, PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE);
  });

  it('normalizes http/uppercase schemes in extractTaobaoPromotionUrl preserving raw query encoding and rejects root-only URLs and removed non-standard hosts', async (t) => {
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return createJsonResponse({});
    };

    const rawQuery = 'e=abc%2Fdef=123&union_lens=track%2Bval_1&empty=';
    assert.equal(
      extractTaobaoPromotionUrl(`http://s.click.taobao.com/t?${rawQuery}`),
      `https://s.click.taobao.com/t?${rawQuery}`,
    );
    assert.equal(
      extractTaobaoPromotionUrl(`HTTP://s.click.taobao.com/t?${rawQuery}`),
      `https://s.click.taobao.com/t?${rawQuery}`,
    );
    assert.equal(
      extractTaobaoPromotionUrl(`HTTPS://uland.taobao.com/coupon/edetail?${rawQuery}`),
      `https://uland.taobao.com/coupon/edetail?${rawQuery}`,
    );
    assert.equal(
      extractTaobaoPromotionUrl(`  //s.click.taobao.com/t?${rawQuery}  `),
      `https://s.click.taobao.com/t?${rawQuery}`,
    );

    // 核心 4 个官方推广域名放行（含路径或查询参数）
    for (const validUrl of [
      'https://s.click.taobao.com/t?e=1',
      'http://uland.taobao.com/coupon/edetail?e=2',
      'https://temai.m.taobao.com/cheap.htm?pid=3',
      'https://ai.m.taobao.com/index.html?pid=4',
      'https://s.click.taobao.com/?e=query-on-root',
    ]) {
      assert.equal(isTaobaoPromotionUrl(validUrl), true, `expected valid promo url: ${validUrl}`);
    }

    // 空根路径（无 query）拒绝
    for (const rootOnlyUrl of [
      'https://s.click.taobao.com/',
      'https://s.click.taobao.com',
      'http://s.click.taobao.com/',
      'https://s.click.taobao.com/?',
      'https://s.click.taobao.com/#frag',
      'https://uland.taobao.com/',
    ]) {
      assert.equal(
        extractTaobaoPromotionUrl(rootOnlyUrl),
        undefined,
        `expected root-only url rejected: ${rootOnlyUrl}`,
      );
    }

    // 已移除的非标准/不兼容 tpwd 域名必须返回 undefined 且直接短路 generatePromotionJump（零 HTTP 调用）
    const configured = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    for (const removedHostUrl of [
      'https://click.mz.simba.taobao.com/cc_im?p=123&s=456',
      'http://click.mz.simba.taobao.com/cc_im?p=123',
      'https://s.click.tmall.com/t?e=abc',
      'https://mos.m.taobao.com/union/123',
      'https://equity.taobao.com/tm?agentId=1',
      'https://market.m.taobao.com/app/tb-source-app/shop-auction/pages/auction',
    ]) {
      assert.equal(extractTaobaoPromotionUrl(removedHostUrl), undefined);
      assert.equal(isTaobaoPromotionUrl(removedHostUrl), false);
      assert.equal(await configured.generatePromotionJump(removedHostUrl), null);
    }

    assert.equal(fetchCalls, 0);
  });

  it('prefers tpwd-eligible promo URLs in mapTaobaoItemToOffer over non-whitelisted click.mz.simba URLs and upgrades http to https', () => {
    // 1. publish_info.click_url 为 click.mz.simba.taobao.com 时，优先选取有效的 coupon_share_url (uland.taobao.com) 并升级为 https://
    const preferUland = mapTaobaoItemToOffer({
      item_id: '700101',
      item_basic_info: { title: '万代 RG 自由高达 现货' },
      price_promotion_info: { final_promotion_price: '168.00' },
      publish_info: {
        click_url: 'http://click.mz.simba.taobao.com/cc_im?p=simba123',
        coupon_share_url: 'http://uland.taobao.com/coupon/edetail?e=raw%2Ftoken=1&src=tb',
      },
    });
    assert.ok(preferUland);
    assert.equal(
      preferUland.jumpPayload,
      'https://uland.taobao.com/coupon/edetail?e=raw%2Ftoken=1&src=tb',
    );

    // 2. http://s.click.taobao.com/... 归一化为 https://s.click.taobao.com/... 并保留原始编码
    const httpSClick = mapTaobaoItemToOffer({
      item_id: '700102',
      item_basic_info: { title: '万代 MG 自由高达 2.0' },
      price_promotion_info: { final_promotion_price: '229.00' },
      publish_info: {
        click_url: 'http://s.click.taobao.com/t?e=foo%2Fbar=9&k=v',
      },
    });
    assert.ok(httpSClick);
    assert.equal(httpSClick.jumpPayload, 'https://s.click.taobao.com/t?e=foo%2Fbar=9&k=v');

    // 3. 当所有候选均不通过 extractTaobaoPromotionUrl 时，回退到首个合法普通跳转 URL
    const fallbackNonPromo = mapTaobaoItemToOffer({
      item_id: '700103',
      item_basic_info: { title: '万代 HG 风灵高达' },
      price_promotion_info: { final_promotion_price: '88.00' },
      publish_info: {
        click_url: 'https://click.mz.simba.taobao.com/cc_im?p=only-simba',
      },
    });
    assert.ok(fallbackNonPromo);
    assert.equal(
      fallbackNonPromo.jumpPayload,
      'https://click.mz.simba.taobao.com/cc_im?p=only-simba',
    );
  });

  it('uses single URLSearchParams encoding and raw-URL MD5 signature in tpwd.create, and logs only redacted URL metadata on [15/26]', async (t) => {
    const rawBodies = [];
    const parsedRequests = [];
    let mode = 'ok';
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (_url, init) => {
      const bodyStr = String(init?.body ?? '');
      rawBodies.push(bodyStr);
      const form = new URLSearchParams(bodyStr);
      parsedRequests.push(Object.fromEntries(form.entries()));

      if (mode === 'err_15_26') {
        return createJsonResponse({
          error_response: {
            code: 15,
            msg: 'Remote service error',
            sub_code: '26',
            sub_msg: '淘口令生成：链接不符合规范',
          },
        });
      }

      return createJsonResponse({
        tbk_tpwd_create_response: {
          data: {
            model: '07￥ CZ0001 ValidTkl￥ https://m.tb.cn/h.ok',
          },
        },
      });
    };

    const appSecret = 'SUPER_SECRET_TB_KEY_999';
    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: appSecret,
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    const warnLogs = [];
    taobao.logger.warn = (msg) => warnLogs.push(String(msg));

    const inputHttpUrl =
      'http://s.click.taobao.com/t?e=SECRET_QUERY_TOKEN%2Fpart=1&union_lens=HIDDEN_LENS_888';
    const expectedHttpsUrl =
      'https://s.click.taobao.com/t?e=SECRET_QUERY_TOKEN%2Fpart=1&union_lens=HIDDEN_LENS_888';

    // 1. 成功路径：url 经 URLSearchParams 单次编码（不二次编码），MD5 签名基于未编码的 https:// 原始值计算
    const jump = await taobao.generatePromotionJump(inputHttpUrl);
    assert.deepEqual(jump, {
      copyCode: '07￥ CZ0001 ValidTkl￥ https://m.tb.cn/h.ok',
      fallbackUrl: expectedHttpsUrl,
    });
    assert.equal(rawBodies.length, 1);
    assert.equal(
      rawBodies[0].includes(`url=${encodeURIComponent(expectedHttpsUrl).replace(/%20/g, '+')}`),
      true,
    );
    // 确认没有发生二次编码（%2F 单次编码为 %252F，绝不变成 %25252F）
    assert.equal(rawBodies[0].includes('%252F'), true);
    assert.equal(rawBodies[0].includes('%25252F'), false);
    assert.equal(parsedRequests[0].url, expectedHttpsUrl);

    const { sign, ...unsignedParams } = parsedRequests[0];
    assert.equal(sign, signTaobaoParams(unsignedParams, appSecret));

    // 2. [15/26] 失败路径：返回 null，且 warn 日志仅含脱敏元数据（protocol/host/pathname/urlLength），严禁泄露完整 URL、查询参数值或密钥
    mode = 'err_15_26';
    const failedJump = await taobao.generatePromotionJump(inputHttpUrl);
    assert.equal(failedJump, null);
    assert.equal(warnLogs.length >= 1, true);
    const metaLog = warnLogs.find((line) => line.includes('Taobao 淘口令生成失败'));
    assert.ok(metaLog, `expected redacted failure warn log, got: ${warnLogs.join(' | ')}`);
    assert.equal(metaLog.includes('sub_code=26'), true);
    assert.equal(metaLog.includes('protocol=https:'), true);
    assert.equal(metaLog.includes('host=s.click.taobao.com'), true);
    assert.equal(metaLog.includes('pathname=/t'), true);
    assert.equal(metaLog.includes(`urlLength=${expectedHttpsUrl.length}`), true);

    for (const line of warnLogs) {
      assert.equal(line.includes('SECRET_QUERY_TOKEN'), false);
      assert.equal(line.includes('HIDDEN_LENS_888'), false);
      assert.equal(line.includes(appSecret), false);
      assert.equal(line.includes(expectedHttpsUrl), false);
    }
  });

  it('treats upgrade [15/50001] as empty ok result with debug log while preserving error status for other errors and other TOP methods', async (t) => {
    let responseHandler = async () => createJsonResponse({});
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });
    globalThis.fetch = async (...args) => responseHandler(...args);

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    const debugLogs = [];
    const warnLogs = [];
    taobao.logger.debug = (msg) => debugLogs.push(String(msg));
    taobao.logger.warn = (msg) => warnLogs.push(String(msg));

    // 1. .upgrade 返回 [15/50001] 无结果 -> offers: [], stat.status === 'ok', rawCount === 0, 仅打 debug 日志
    responseHandler = async () =>
      createJsonResponse({
        error_response: {
          code: 15,
          msg: 'Remote service error',
          sub_code: '50001',
          sub_msg: '无结果',
        },
      });

    const emptyRes = await taobao.searchByKeywordWithMeta('极冷门不存在玩具关键词', 10);
    assert.deepEqual(emptyRes.offers, []);
    assert.equal(emptyRes.stat.platform, 'TAOBAO');
    assert.equal(emptyRes.stat.status, 'ok');
    assert.equal(emptyRes.stat.rawCount, 0);
    assert.equal(emptyRes.stat.retryCount, 0);
    assert.equal(emptyRes.stat.errorCode, undefined);
    assert.equal(warnLogs.length, 0);
    assert.equal(
      debugLogs.some(
        (line) =>
          line.includes('[15/50001]') &&
          line.includes('reason=EMPTY_50001') &&
          line.includes('极冷门不存在玩具关键词'),
      ),
      true,
    );

    // 2. .upgrade 其他错误码、HTTP 502、超时仍返回 status === 'error'
    const errorCases = [
      {
        label: '15/isv.invalid-parameter',
        handler: async () =>
          createJsonResponse({
            error_response: {
              code: 15,
              sub_code: 'isv.invalid-parameter',
              sub_msg: 'invalid param',
            },
          }),
        expectedCode: 'TAOBAO_15',
      },
      {
        label: 'code 25 invalid signature',
        handler: async () =>
          createJsonResponse({
            error_response: { code: 25, msg: 'Invalid signature' },
          }),
        expectedCode: 'TAOBAO_25',
      },
      {
        label: 'code 7 rate limit',
        handler: async () =>
          createJsonResponse({
            error_response: {
              code: 7,
              sub_code: 'accesscontrol.limited-by-api-access-count',
              msg: 'App Call Limited',
            },
          }),
        expectedCode: 'RATE_LIMIT',
      },
      {
        label: 'HTTP 502',
        handler: async () => createJsonResponse({ message: 'bad gateway' }, 502),
        expectedCode: 'HTTP_502',
      },
      {
        label: 'timeout',
        handler: async () => {
          const timeoutErr = new Error('The operation was aborted due to timeout');
          timeoutErr.name = 'TimeoutError';
          throw timeoutErr;
        },
        expectedCode: 'TIMEOUT',
      },
    ];

    for (const tc of errorCases) {
      responseHandler = tc.handler;
      const errRes = await taobao.searchByKeywordWithMeta('自由高达', 10);
      assert.deepEqual(errRes.offers, [], tc.label);
      assert.equal(errRes.stat.status, 'error', tc.label);
      assert.equal(errRes.stat.errorCode, tc.expectedCode, tc.label);
    }

    // 3. 其他 TOP 方法（item.info.get / tpwd.create）收到 [15/50001] 仍按错误失败处理
    warnLogs.length = 0;
    responseHandler = async () =>
      createJsonResponse({
        error_response: {
          code: 15,
          msg: 'Remote service error',
          sub_code: '50001',
          sub_msg: '无结果',
        },
      });

    const itemInfoErr = await taobao.fetchByExternalIdWithMeta('654321000');
    assert.equal(itemInfoErr.status, 'error');
    assert.equal(itemInfoErr.offer, null);
    assert.equal(itemInfoErr.errorCode, 'TAOBAO_15');

    const tpwdErr = await taobao.generatePromotionJump('https://s.click.taobao.com/t?e=abc');
    assert.equal(tpwdErr, null);
    assert.equal(
      warnLogs.some((line) => line.includes('taobao.tbk.item.info.get') && line.includes('50001')),
      true,
    );
    assert.equal(
      warnLogs.some((line) => line.includes('taobao.tbk.tpwd.create') && line.includes('50001')),
      true,
    );
  });

  it('rejects uland.taobao.com/item/edetail variants from extractTaobaoPromotionUrl while keeping /coupon/edetail and preferring valid s.click links', async (t) => {
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return createJsonResponse({});
    };

    const configured = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    // 1. uland.taobao.com/item/edetail 及其尾斜杠/大小写变体均拒绝，且短路 generatePromotionJump（零 HTTP 调用）
    for (const rejectedUlandUrl of [
      'https://uland.taobao.com/item/edetail?e=abc',
      'https://uland.taobao.com/item/edetail/?e=abc',
      'http://uland.taobao.com/item/edetail?e=abc',
      'https://uland.taobao.com/ITEM/EDETAIL?e=abc',
      'https://ULAND.TAOBAO.COM/Item/eDetail///?e=abc',
    ]) {
      assert.equal(
        extractTaobaoPromotionUrl(rejectedUlandUrl),
        undefined,
        `expected rejected uland url: ${rejectedUlandUrl}`,
      );
      assert.equal(isTaobaoPromotionUrl(rejectedUlandUrl), false);
      assert.equal(await configured.generatePromotionJump(rejectedUlandUrl), null);
    }
    assert.equal(fetchCalls, 0);

    // 2. uland.taobao.com/coupon/edetail 等合法推广路径继续返回归一化 https:// URL
    assert.equal(
      extractTaobaoPromotionUrl('https://uland.taobao.com/coupon/edetail?e=abc'),
      'https://uland.taobao.com/coupon/edetail?e=abc',
    );
    assert.equal(
      extractTaobaoPromotionUrl('http://uland.taobao.com/coupon/edetail?e=abc'),
      'https://uland.taobao.com/coupon/edetail?e=abc',
    );
    assert.equal(isTaobaoPromotionUrl('https://uland.taobao.com/coupon/edetail?e=abc'), true);

    // 3. mapTaobaoItemToOffer 同时存在 uland /item/edetail 与 s.click.taobao.com 时，优先选取 s.click.taobao.com
    const preferSClickOverUlandItem = mapTaobaoItemToOffer({
      item_id: '700201',
      item_basic_info: { title: '万代 MG 自由高达 2.0' },
      price_promotion_info: { final_promotion_price: '229.00' },
      publish_info: {
        click_url: 'https://uland.taobao.com/item/edetail?e=abc',
        coupon_share_url: 'https://s.click.taobao.com/t?e=valid_sclick_token',
      },
    });
    assert.ok(preferSClickOverUlandItem);
    assert.equal(
      preferSClickOverUlandItem.jumpPayload,
      'https://s.click.taobao.com/t?e=valid_sclick_token',
    );

    const preferSClickFlatFields = mapTaobaoItemToOffer({
      item_id: '700202',
      title: '万代 RG 沙扎比',
      zk_final_price: '245.00',
      coupon_share_url: 'https://uland.taobao.com/item/edetail/?e=legacy',
      click_url: 'http://s.click.taobao.com/t?e=flat_sclick_token',
    });
    assert.ok(preferSClickFlatFields);
    assert.equal(
      preferSClickFlatFields.jumpPayload,
      'https://s.click.taobao.com/t?e=flat_sclick_token',
    );

    const preferCouponEdetailOverItemEdetail = mapTaobaoItemToOffer({
      item_id: '700203',
      item_basic_info: { title: '万代 RG 牛高达' },
      price_promotion_info: { final_promotion_price: '218.00' },
      publish_info: {
        click_url: 'https://uland.taobao.com/item/edetail?e=not_tpwd',
        coupon_share_url: 'https://uland.taobao.com/coupon/edetail?e=valid_coupon',
      },
    });
    assert.ok(preferCouponEdetailOverItemEdetail);
    assert.equal(
      preferCouponEdetailOverItemEdetail.jumpPayload,
      'https://uland.taobao.com/coupon/edetail?e=valid_coupon',
    );
  });

  it('distinguishes FILTERED_ALL_PRESALE_OR_PRICE from EMPTY_50001 in searchByKeywordWithMeta logs without leaking secrets', async (t) => {
    let responseHandler = async () => createJsonResponse({});
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });
    globalThis.fetch = async (...args) => responseHandler(...args);

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-obs-key',
        TAOBAO_APP_SECRET: 'tb-obs-secret-xyz',
        TAOBAO_ADZONE_ID: '123456',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    const infoLogs = [];
    const debugLogs = [];
    const warnLogs = [];
    taobao.logger.log = (msg) => infoLogs.push(String(msg));
    taobao.logger.debug = (msg) => debugLogs.push(String(msg));
    taobao.logger.warn = (msg) => warnLogs.push(String(msg));

    // 1. 上游返回多条商品但全部被预售定金或无效价格过滤 -> 打 info log 且标注 FILTERED_ALL_PRESALE_OR_PRICE
    responseHandler = async () =>
      createJsonResponse({
        tbk_dg_material_optional_upgrade_response: {
          result_list: {
            map_data: [
              {
                item_id: 'presale-item-1',
                item_basic_info: { title: '全款预售高达定金' },
                price_promotion_info: { final_promotion_price: '50.00' },
                presale_info: { presale_deposit: '50.00' },
                publish_info: { click_url: 'https://s.click.taobao.com/t?e=p1' },
              },
              {
                item_id: 'invalid-price-item-2',
                item_basic_info: { title: '无有效价格商品' },
                price_promotion_info: { final_promotion_price: '0', zk_final_price: '' },
                publish_info: { click_url: 'https://s.click.taobao.com/t?e=p2' },
              },
            ],
          },
        },
      });

    const filteredRes = await taobao.searchByKeywordWithMeta('预售限定高达', 10);
    assert.deepEqual(filteredRes.offers, []);
    assert.equal(filteredRes.stat.platform, 'TAOBAO');
    assert.equal(filteredRes.stat.status, 'ok');
    assert.equal(filteredRes.stat.rawCount, 0);
    assert.equal(filteredRes.stat.errorCode, undefined);
    assert.equal(warnLogs.length, 0);
    assert.equal(
      debugLogs.some((line) => line.includes('EMPTY_50001')),
      false,
    );
    assert.equal(
      infoLogs.some(
        (line) =>
          line.includes('reason=FILTERED_ALL_PRESALE_OR_PRICE') &&
          line.includes('预售限定高达') &&
          line.includes('upstreamCount=2') &&
          line.includes('mappedCount=0'),
      ),
      true,
    );
    for (const line of [...infoLogs, ...debugLogs, ...warnLogs]) {
      assert.equal(line.includes('tb-obs-secret-xyz'), false);
      assert.equal(line.includes('tb-obs-key'), false);
    }

    // 2. [15/50001] 无匹配结果 -> 打 debug log 且标注 EMPTY_50001，不触发 FILTERED_ALL_PRESALE_OR_PRICE
    infoLogs.length = 0;
    debugLogs.length = 0;
    warnLogs.length = 0;
    responseHandler = async () =>
      createJsonResponse({
        error_response: {
          code: 15,
          msg: 'Remote service error',
          sub_code: '50001',
          sub_msg: '无结果',
        },
      });

    const emptyRes = await taobao.searchByKeywordWithMeta('冷门无结果关键词', 10);
    assert.deepEqual(emptyRes.offers, []);
    assert.equal(emptyRes.stat.platform, 'TAOBAO');
    assert.equal(emptyRes.stat.status, 'ok');
    assert.equal(emptyRes.stat.rawCount, 0);
    assert.equal(emptyRes.stat.errorCode, undefined);
    assert.equal(warnLogs.length, 0);
    assert.equal(infoLogs.length, 0);
    assert.equal(
      debugLogs.some(
        (line) =>
          line.includes('reason=EMPTY_50001') &&
          line.includes('[15/50001]') &&
          line.includes('冷门无结果关键词'),
      ),
      true,
    );

    // 3. 所有日志均不泄露密钥或签名参数
    for (const line of [...infoLogs, ...debugLogs, ...warnLogs]) {
      assert.equal(line.includes('tb-obs-secret-xyz'), false);
      assert.equal(line.includes('tb-obs-key'), false);
    }
  });

  it('forwards Taobao page_no and distinguishes [15/50001] empty from all-presale filtered page via upstreamRawCount', async (t) => {
    const requests = [];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    let callIndex = 0;
    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      requests.push(Object.fromEntries(form.entries()));
      callIndex += 1;

      if (callIndex === 1) {
        // 第 1 页：全预售，upstreamRawCount = 2, offers = []
        return createJsonResponse({
          tbk_dg_material_optional_upgrade_response: {
            result_list: {
              map_data: [
                {
                  item_id: 'tb-pre-1',
                  item_basic_info: { title: '万代 MGSD 00R 预售1' },
                  price_promotion_info: { final_promotion_price: '240.00' },
                  presale_info: { presale_deposit: '50' },
                },
                {
                  item_id: 'tb-pre-2',
                  item_basic_info: { title: '万代 MGSD 00R 预售2' },
                  price_promotion_info: { final_promotion_price: '245.00' },
                  presale_info: { presale_tail_start_time: '2027-01-15 00:00:00' },
                },
              ],
            },
          },
        });
      }

      if (callIndex === 2) {
        // 第 2 页：2 条原始中 1 条有效、1 条预售
        return createJsonResponse({
          tbk_dg_material_optional_upgrade_response: {
            result_list: {
              map_data: [
                {
                  item_id: 'tb-ok-2',
                  item_basic_info: { title: '万代 MGSD 00R 现货' },
                  price_promotion_info: { final_promotion_price: '249.00' },
                  publish_info: { click_url: 'https://s.click.taobao.com/p2' },
                },
                {
                  item_id: 'tb-pre-3',
                  item_basic_info: { title: '万代 MGSD 00R 定金' },
                  price_promotion_info: { final_promotion_price: '30.00' },
                  presale_info: { presale_deposit: '30' },
                },
              ],
            },
          },
        });
      }

      // 第 3 页：[15/50001] 上游空结果
      return createJsonResponse({
        error_response: {
          code: 15,
          msg: 'Remote service error',
          sub_code: '50001',
          sub_msg: '无结果',
        },
      });
    };

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'tb-key',
        TAOBAO_APP_SECRET: 'tb-secret',
        TAOBAO_ADZONE_ID: '12345',
        TAOBAO_API_URL: 'https://mock.taobao.test/router',
      }),
    );

    const p1 = await taobao.searchByKeywordWithMeta('MGSD 00 raiser', 10);
    assert.equal(requests[0].page_no, '1');
    assert.equal(p1.offers.length, 0);
    assert.equal(p1.stat.status, 'ok');
    assert.equal(p1.stat.rawCount, 0);
    assert.equal(p1.stat.upstreamRawCount, 2);
    assert.equal(p1.stat.hasMore, undefined);

    const p2 = await taobao.searchByKeywordWithMeta('MGSD 00 raiser', 10, { page: 2 });
    assert.equal(requests[1].page_no, '2');
    assert.equal(p2.offers.length, 1);
    assert.equal(p2.stat.rawCount, 1);
    assert.equal(p2.stat.upstreamRawCount, 2);
    assert.equal(p2.stat.hasMore, undefined);

    const p3 = await taobao.searchByKeywordWithMeta('MGSD 00 raiser', 10, { page: 3 });
    assert.equal(requests[2].page_no, '3');
    assert.equal(p3.offers.length, 0);
    assert.equal(p3.stat.status, 'ok');
    assert.equal(p3.stat.rawCount, 0);
    assert.equal(p3.stat.upstreamRawCount, 0);
    assert.equal(p3.stat.hasMore, false);
  });

  it('forwards PDD page and list_id, extracts list_id/search_id/total_count/upstreamRawCount/hasMore, and works via AdaptersService.searchPlatformRawWithStats', async (t) => {
    const requests = [];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    let callIndex = 0;
    globalThis.fetch = async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''));
      requests.push(Object.fromEntries(form.entries()));
      callIndex += 1;

      if (callIndex === 1) {
        return createJsonResponse({
          goods_search_response: {
            list_id: 'pdd-list-cursor-001',
            search_id: 'pdd-search-id-001',
            total_count: 15,
            goods_list: [
              {
                goods_sign: 'gs-1',
                goods_name: '万代 MG 自由高达 2.0',
                min_group_price: 22900,
              },
              {
                goods_sign: 'gs-invalid-price',
                goods_name: '无效0元商品',
                min_group_price: 0,
              },
            ],
          },
        });
      }

      return createJsonResponse({
        goods_search_response: {
          list_id: 'pdd-list-cursor-001',
          search_id: 'pdd-search-id-002',
          total_count: 15,
          goods_list: [
            {
              goods_sign: 'gs-2',
              goods_name: '万代 MG 自由高达 2.0 现货',
              min_group_price: 23500,
            },
          ],
        },
      });
    };

    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'pdd-id',
        PDD_CLIENT_SECRET: 'pdd-secret',
        PDD_API_URL: 'https://mock.pdd.test/router',
        PDD_MIN_INTERVAL_MS: '0',
      }),
    );
    const service = new AdaptersService(new TaobaoAdapter(createConfig()), pdd, new MockAdapter());

    const page1 = await service.searchPlatformRawWithStats('PINDUODUO', 'MG 自由高达', 10, {
      page: 1,
    });
    assert.equal(requests[0].page, '1');
    assert.equal(requests[0].list_id, undefined);
    assert.equal(page1.offers.length, 1);
    assert.equal(page1.stat.rawCount, 1);
    assert.equal(page1.stat.upstreamRawCount, 2);
    assert.equal(page1.stat.listId, 'pdd-list-cursor-001');
    assert.equal(page1.stat.searchId, 'pdd-search-id-001');
    assert.equal(page1.stat.totalCount, 15);
    assert.equal(page1.stat.hasMore, true);

    const page2 = await service.searchPlatformRawWithStats('PINDUODUO', 'MG 自由高达', 10, {
      page: 2,
      listId: page1.stat.listId,
    });
    assert.equal(requests[1].page, '2');
    assert.equal(requests[1].list_id, 'pdd-list-cursor-001');
    assert.equal(page2.offers.length, 1);
    assert.equal(page2.stat.rawCount, 1);
    assert.equal(page2.stat.upstreamRawCount, 1);
    assert.equal(page2.stat.totalCount, 15);
    // page 2 * page_size 10 = 20 >= total_count 15 -> hasMore = false
    assert.equal(page2.stat.hasMore, false);
  });
});
