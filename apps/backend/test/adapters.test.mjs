import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
});
