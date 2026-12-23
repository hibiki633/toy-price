import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { URLSearchParams } from 'node:url';
import { MockAdapter } from '../dist/adapters/mock.adapter.js';
import {
  TaobaoAdapter,
  mapTaobaoItemToOffer,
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
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () =>
      createJsonResponse({
        error_response: { code: 15, msg: 'Remote service error', sub_msg: 'invalid key' },
      });

    const taobao = new TaobaoAdapter(
      createConfig({
        TAOBAO_APP_KEY: 'bad-key',
        TAOBAO_APP_SECRET: 'bad-secret',
      }),
    );
    const offer = await taobao.fetchByExternalId('999');
    assert.equal(offer, null);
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
});
