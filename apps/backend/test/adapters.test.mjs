import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { URLSearchParams } from 'node:url';
import { MockAdapter } from '../dist/adapters/mock.adapter.js';
import {
  TaobaoAdapter,
  extractTaobaoPromotionUrl,
  formatTaobaoTimestamp,
  isTaobaoPromotionUrl,
  mapTaobaoItemToOffer,
  normalizeTaobaoJumpUrl,
  signTaobaoParams,
} from '../dist/adapters/taobao.adapter.js';
import { PddAdapter, mapPddItemToOffer, signPddParams } from '../dist/adapters/pdd.adapter.js';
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
          tbk_dg_material_optional_response: {
            result_list: {
              map_data: [
                {
                  item_id: 'tb-100',
                  title: '淘宝测试高达',
                  zk_final_price: '200.00',
                  coupon_amount: '20',
                  item_url: 'https://item.taobao.com/item.htm?id=100',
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
    assert.equal(calls[0].body.includes('method=taobao.tbk.dg.material.optional'), true);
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
        tbk_dg_material_optional_response: {
          result_list: {
            map_data: [
              {
                item_id: '10001',
                title: '高达 A',
                zk_final_price: '120.00',
                click_url: 'https://s.click.taobao.com/a',
              },
              {
                item_id: '10002',
                title: '高达 B',
                zk_final_price: '130.00',
                click_url: 'https://s.click.taobao.com/b',
              },
              {
                item_id: '10003',
                title: '高达 C',
                zk_final_price: '140.00',
                click_url: 'https://s.click.taobao.com/c',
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
    assert.equal(requests[0].method, 'taobao.tbk.dg.material.optional');
    assert.equal(requests[0].app_key, 'tb-key');
    assert.equal(requests[0].q, '自由高达');
    assert.equal(requests[0].adzone_id, '987654321');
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
});
