import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { URL } from 'node:url';
import {
  WechatSubscribeNotifier,
  formatWechatAmount,
  formatWechatThing,
  formatWechatTime,
  maskOpenId,
} from '../dist/alerts/wechat-subscribe.notifier.js';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

function createRedisMock() {
  const store = new Map();
  return {
    store,
    async getJson(key) {
      return store.get(key) ?? null;
    },
    async setJson(key, value) {
      store.set(key, value);
    },
    async acquireLock() {
      return true;
    },
    async releaseLock() {},
  };
}

function makePayload(overrides = {}) {
  return {
    alertId: 'alert-1',
    userId: 'user-1',
    recipientOpenId: 'oRealOpenId123456789',
    productId: 'prod/freedom 2.0',
    productName: '万代 MG 1/100 自由高达 Ver.2.0',
    currentCnyPriceCents: 19900,
    targetCnyPriceCents: 21000,
    reason: 'first_hit',
    dedupeKey: 'alert-1:run-1',
    occurredAt: new Date('2026-12-21T16:30:00.000Z'), // UTC+8 次日 00:30
    ...overrides,
  };
}

describe('WechatSubscribeNotifier', () => {
  it('formats amount, thing, UTC+8 cross-day time, and masks openId safely', () => {
    assert.equal(formatWechatAmount(19900), '199.00元');
    assert.equal(formatWechatAmount(5), '0.05元');
    assert.equal(formatWechatAmount(0), '0.00元');

    assert.equal(formatWechatThing('123456'), '商品 123456');
    assert.equal(formatWechatThing('  \n\t  '), '玩具商品');
    const emojiText = '高达🔥'.repeat(10);
    assert.equal(Array.from(formatWechatThing(emojiText)).length, 20);

    // 2026-12-21 16:30 UTC == 2026-12-22 00:30 UTC+8
    assert.equal(
      formatWechatTime(new Date('2026-12-21T16:30:00.000Z')),
      '2026年12月22日 00:30',
    );
    assert.equal(maskOpenId('oRealOpenId123456789'), 'oRea****6789');
    assert.equal(maskOpenId('short'), '***');
  });

  it('delegates to fallback LogPriceAlertNotifier when credentials are incomplete', async () => {
    let fallbackCalled = 0;
    const notifier = new WechatSubscribeNotifier(
      createConfig({ WECHAT_APP_ID: 'wx123' }),
      createRedisMock(),
      {
        channel: 'log',
        async send(payload) {
          fallbackCalled += 1;
          return { ok: true, messageId: `log:${payload.dedupeKey}` };
        },
      },
    );

    const res = await notifier.send(makePayload());
    assert.equal(res.ok, true);
    assert.equal(fallbackCalled, 1);
  });

  it('skips real HTTP request for dev_ openId in non-production', async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('should not call fetch');
    };

    try {
      const notifier = new WechatSubscribeNotifier(
        createConfig({
          WECHAT_APP_ID: 'wx123',
          WECHAT_APP_SECRET: 'sec123',
          WECHAT_SUBSCRIBE_TEMPLATE_ID: 'tpl123',
          NODE_ENV: 'development',
        }),
        createRedisMock(),
        { channel: 'log', async send() { return { ok: true }; } },
      );

      const res = await notifier.send(makePayload({ recipientOpenId: 'dev_test_001' }));
      assert.equal(res.ok, true);
      assert.ok(res.messageId?.startsWith('dev_skip:'));
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('caches stable_token across concurrent calls via singleflight and sends formatted message', async () => {
    const originalFetch = globalThis.fetch;
    let tokenCalls = 0;
    let sendCalls = 0;
    let capturedBody = null;

    globalThis.fetch = async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes('/cgi-bin/stable_token')) {
        tokenCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return {
          ok: true,
          async json() {
            return { access_token: 'tok-1', expires_in: 7200 };
          },
        };
      }
      sendCalls += 1;
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        async json() {
          return { errcode: 0, msgid: 987654 };
        },
      };
    };

    try {
      const redis = createRedisMock();
      const notifier = new WechatSubscribeNotifier(
        createConfig({
          WECHAT_APP_ID: 'wx_app_1',
          WECHAT_APP_SECRET: 'sec_1',
          WECHAT_SUBSCRIBE_TEMPLATE_ID: 'tpl_1',
          NODE_ENV: 'production',
        }),
        redis,
        { channel: 'log', async send() { return { ok: true }; } },
      );

      const results = await Promise.all([
        notifier.send(makePayload({ dedupeKey: 'k1' })),
        notifier.send(makePayload({ dedupeKey: 'k2' })),
        notifier.send(makePayload({ dedupeKey: 'k3' })),
      ]);

      assert.equal(tokenCalls, 1);
      assert.equal(sendCalls, 3);
      assert.ok(results.every((r) => r.ok && r.messageId === '987654'));
      assert.equal(capturedBody.miniprogram_state, 'formal');
      assert.equal(capturedBody.page, 'pages/detail/index?id=prod%2Ffreedom%202.0');
      assert.equal(capturedBody.data.amount2.value, '199.00元');
      assert.equal(capturedBody.data.amount3.value, '210.00元');
      assert.equal(capturedBody.data.time5.value, '2026年12月22日 00:30');
      assert.ok(redis.store.has('wechat:access_token:wx_app_1'));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('re-reads Redis on 42001 before refreshing token and retries once', async () => {
    const originalFetch = globalThis.fetch;
    const redis = createRedisMock();
    let tokenCalls = 0;
    const usedTokens = [];

    redis.store.set('wechat:access_token:wx_app_2', {
      accessToken: 'stale-tok',
      expiresAtMs: Date.now() + 3600_000,
    });

    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/cgi-bin/stable_token')) {
        tokenCalls += 1;
        return {
          ok: true,
          async json() {
            return { access_token: 'refetched-tok', expires_in: 7200 };
          },
        };
      }
      const parsed = new URL(urlStr);
      const tok = parsed.searchParams.get('access_token');
      usedTokens.push(tok);
      if (tok === 'stale-tok') {
        // 模拟其他实例已刷新 Redis 中的 token
        redis.store.set('wechat:access_token:wx_app_2', {
          accessToken: 'peer-fresh-tok',
          expiresAtMs: Date.now() + 3600_000,
        });
        return { ok: true, async json() { return { errcode: 42001, errmsg: 'token expired' }; } };
      }
      return { ok: true, async json() { return { errcode: 0, msgid: 111 }; } };
    };

    try {
      const notifier = new WechatSubscribeNotifier(
        createConfig({
          WECHAT_APP_ID: 'wx_app_2',
          WECHAT_APP_SECRET: 'sec_2',
          WECHAT_SUBSCRIBE_TEMPLATE_ID: 'tpl_2',
          NODE_ENV: 'production',
        }),
        redis,
        { channel: 'log', async send() { return { ok: true }; } },
      );

      const res = await notifier.send(makePayload());
      assert.equal(res.ok, true);
      assert.equal(tokenCalls, 0);
      assert.deepEqual(usedTokens, ['stale-tok', 'peer-fresh-tok']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('does not retry permanent or rate-limit errors (43101 / 47003 / 40037 / 45009)', async () => {
    const originalFetch = globalThis.fetch;
    for (const errcode of [43101, 47003, 40037, 45009]) {
      let sendCalls = 0;
      const redis = createRedisMock();
      redis.store.set('wechat:access_token:wx_app_3', {
        accessToken: 'valid-tok',
        expiresAtMs: Date.now() + 3600_000,
      });

      globalThis.fetch = async () => {
        sendCalls += 1;
        return { ok: true, async json() { return { errcode, errmsg: 'err' }; } };
      };

      const notifier = new WechatSubscribeNotifier(
        createConfig({
          WECHAT_APP_ID: 'wx_app_3',
          WECHAT_APP_SECRET: 'sec_3',
          WECHAT_SUBSCRIBE_TEMPLATE_ID: 'tpl_3',
          NODE_ENV: 'production',
        }),
        redis,
        { channel: 'log', async send() { return { ok: true }; } },
      );

      const res = await notifier.send(makePayload());
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, String(errcode));
      assert.equal(sendCalls, 1);
    }
    globalThis.fetch = originalFetch;
  });
});
