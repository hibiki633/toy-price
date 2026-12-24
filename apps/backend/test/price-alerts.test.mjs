import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PriceAlertsService, decidePriceAlert } from '../dist/alerts/price-alerts.service.js';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

describe('price-alerts', () => {
  const now = new Date('2026-12-21T12:00:00.000Z');
  const HOUR = 60 * 60 * 1000;

  it('triggers strictly on <= targetCnyPriceCents boundary', () => {
    assert.deepEqual(
      decidePriceAlert({
        enabled: true,
        targetCnyPriceCents: 10000,
        currentLowestInStockCnyCents: 10000,
        lastNotifiedAt: null,
        now,
      }),
      { notify: true, reason: 'first_hit' },
    );

    assert.equal(
      decidePriceAlert({
        enabled: true,
        targetCnyPriceCents: 10000,
        currentLowestInStockCnyCents: 10001,
        lastNotifiedAt: null,
        now,
      }).notify,
      false,
    );
  });

  it('does not trigger when no in-stock offer exists', () => {
    const decision = decidePriceAlert({
      enabled: true,
      targetCnyPriceCents: 10000,
      currentLowestInStockCnyCents: null,
      lastNotifiedAt: null,
      now,
    });
    assert.equal(decision.notify, false);
    assert.equal(decision.reason, 'no_in_stock_offer');
  });

  it('enforces cooldown and exact boundary', () => {
    assert.equal(
      decidePriceAlert({
        enabled: true,
        targetCnyPriceCents: 10000,
        currentLowestInStockCnyCents: 9000,
        lastNotifiedAt: new Date(now.getTime() - 2 * HOUR),
        now,
      }).reason,
      'cooldown',
    );

    assert.deepEqual(
      decidePriceAlert({
        enabled: true,
        targetCnyPriceCents: 10000,
        currentLowestInStockCnyCents: 9000,
        lastNotifiedAt: new Date(now.getTime() - 24 * HOUR),
        now,
      }),
      { notify: true, reason: 'cooldown_passed' },
    );

    assert.equal(
      decidePriceAlert({
        enabled: true,
        targetCnyPriceCents: 10000,
        currentLowestInStockCnyCents: 9000,
        lastNotifiedAt: new Date(now.getTime() - (24 * HOUR - 1)),
        now,
      }).notify,
      false,
    );
  });

  it('allows big drop bypass after hardMinIntervalMs but blocks inside hardMinIntervalMs', () => {
    const bypass = decidePriceAlert({
      enabled: true,
      targetCnyPriceCents: 10000,
      currentLowestInStockCnyCents: 8000,
      lastNotifiedAt: new Date(now.getTime() - 3 * HOUR),
      lastNotifiedPriceCents: 9000,
      now,
    });
    assert.equal(bypass.notify, true);
    assert.equal(bypass.reason, 'big_drop');

    const blocked = decidePriceAlert({
      enabled: true,
      targetCnyPriceCents: 10000,
      currentLowestInStockCnyCents: 8000,
      lastNotifiedAt: new Date(now.getTime() - 20 * 60 * 1000),
      lastNotifiedPriceCents: 9000,
      now,
    });
    assert.equal(blocked.notify, false);
    assert.equal(blocked.reason, 'hard_min_interval');
  });

  it('enforces CAS claim idempotency and per-user cap in evaluateAndNotify', async () => {
    const sent = [];
    const claimedIds = new Set();

    const prisma = {
      priceAlert: {
        async findMany() {
          return [
            {
              id: 'a1',
              userId: 'u1',
              productId: 'p1',
              targetCnyPriceCents: 10000,
              enabled: true,
              lastNotifiedAt: null,
              product: { id: 'p1', name: '商品1', listings: [{ cnyPriceCents: 9000 }] },
            },
            {
              id: 'a2',
              userId: 'u1',
              productId: 'p2',
              targetCnyPriceCents: 10000,
              enabled: true,
              lastNotifiedAt: null,
              product: { id: 'p2', name: '商品2', listings: [{ cnyPriceCents: 7000 }] },
            },
            {
              id: 'a3',
              userId: 'u2',
              productId: 'p3',
              targetCnyPriceCents: 10000,
              enabled: true,
              lastNotifiedAt: null,
              product: { id: 'p3', name: '商品3', listings: [{ cnyPriceCents: 8000 }] },
            },
          ];
        },
        async updateMany(args) {
          if (args.where.id === 'a3') {
            return { count: 0 }; // 模拟另一实例已抢占
          }
          if (claimedIds.has(args.where.id)) {
            return { count: 0 };
          }
          claimedIds.add(args.where.id);
          return { count: 1 };
        },
      },
    };

    const notifier = {
      channel: 'mock',
      async send(payload) {
        sent.push(payload);
        return { ok: true, messageId: payload.dedupeKey };
      },
    };

    const service = new PriceAlertsService(createConfig(), prisma, notifier);
    const summary = await service.evaluateAndNotify('run-1', now);

    assert.equal(summary.evaluated, 3);
    assert.equal(summary.matched, 3);
    assert.equal(summary.notified, 1);
    assert.equal(summary.skippedByUserCap, 1);
    assert.equal(summary.skippedByRace, 1);
    assert.equal(sent.length, 1);
    // u1 应发送折扣力度更大的 a2 (7000 vs 10000)
    assert.equal(sent[0].alertId, 'a2');
  });

  it('persists lastNotifiedPriceCents via CAS and rolls back on 43101', async () => {
    const updateCalls = [];
    const prevAt = new Date(now.getTime() - 3 * HOUR);

    const prisma = {
      priceAlert: {
        async findMany() {
          return [
            {
              id: 'a-big-drop',
              userId: 'u1',
              productId: 'p1',
              targetCnyPriceCents: 10000,
              enabled: true,
              lastNotifiedAt: prevAt,
              lastNotifiedPriceCents: 9000,
              user: { openId: 'oUserOpenId001' },
              product: { id: 'p1', name: '商品1', listings: [{ cnyPriceCents: 8000 }] },
            },
          ];
        },
        async updateMany(args) {
          updateCalls.push(args);
          return { count: 1 };
        },
      },
    };

    const notifier = {
      channel: 'mock',
      async send(payload) {
        assert.equal(payload.recipientOpenId, 'oUserOpenId001');
        assert.equal(payload.reason, 'big_drop');
        return { ok: false, errorCode: '43101' };
      },
    };

    const service = new PriceAlertsService(createConfig(), prisma, notifier);
    const summary = await service.evaluateAndNotify('run-43101', now);

    assert.equal(summary.notified, 0);
    assert.equal(summary.notifyFailed, 1);
    assert.equal(summary.permanentFailed, 1);
    assert.equal(updateCalls.length, 2);
    // 第一次为 CAS 抢占写入新基准
    assert.equal(updateCalls[0].where.lastNotifiedPriceCents, 9000);
    assert.equal(updateCalls[0].data.lastNotifiedPriceCents, 8000);
    // 第二次为 43101 明确未送达时的 CAS 回滚
    assert.equal(updateCalls[1].where.lastNotifiedAt.getTime(), now.getTime());
    assert.equal(updateCalls[1].data.lastNotifiedAt.getTime(), prevAt.getTime());
    assert.equal(updateCalls[1].data.lastNotifiedPriceCents, 9000);
  });

  it('does not consume per-user quota when first alert fails with 43101 and tries second alert', async () => {
    const attemptedAlertIds = [];
    const rollbackIds = [];

    const prisma = {
      priceAlert: {
        async findMany() {
          return [
            {
              id: 'a-first',
              userId: 'u1',
              productId: 'p1',
              targetCnyPriceCents: 10000,
              enabled: true,
              lastNotifiedAt: null,
              lastNotifiedPriceCents: null,
              user: { openId: 'oUserOpenId001' },
              product: { id: 'p1', name: '商品1', listings: [{ cnyPriceCents: 7000 }] },
            },
            {
              id: 'a-second',
              userId: 'u1',
              productId: 'p2',
              targetCnyPriceCents: 10000,
              enabled: true,
              lastNotifiedAt: null,
              lastNotifiedPriceCents: null,
              user: { openId: 'oUserOpenId001' },
              product: { id: 'p2', name: '商品2', listings: [{ cnyPriceCents: 8500 }] },
            },
          ];
        },
        async updateMany(args) {
          if (args.data.lastNotifiedAt === null) {
            rollbackIds.push(args.where.id);
          }
          return { count: 1 };
        },
      },
    };

    const notifier = {
      channel: 'mock',
      async send(payload) {
        attemptedAlertIds.push(payload.alertId);
        if (payload.alertId === 'a-first') {
          return { ok: false, errorCode: '43101' };
        }
        return { ok: true, messageId: `msg:${payload.dedupeKey}` };
      },
    };

    const service = new PriceAlertsService(
      createConfig({ PRICE_ALERT_PER_USER_MAX: 1 }),
      prisma,
      notifier,
    );
    const summary = await service.evaluateAndNotify('run-43101-quota', now);

    assert.deepEqual(attemptedAlertIds, ['a-first', 'a-second']);
    assert.deepEqual(rollbackIds, ['a-first']);
    assert.equal(summary.matched, 2);
    assert.equal(summary.notified, 1);
    assert.equal(summary.notifyFailed, 1);
    assert.equal(summary.permanentFailed, 1);
    assert.equal(summary.skippedByUserCap, 0);
  });

  it('falls back to defaults instead of 0 when PRICE_ALERT_* env values are empty or whitespace', async () => {
    const sent = [];
    const prisma = {
      priceAlert: {
        async findMany() {
          return [
            {
              id: 'a-cooldown',
              userId: 'u1',
              productId: 'p1',
              targetCnyPriceCents: 10000,
              enabled: true,
              lastNotifiedAt: new Date(now.getTime() - 2 * HOUR),
              lastNotifiedPriceCents: 9000,
              product: { id: 'p1', name: '冷却中商品', listings: [{ cnyPriceCents: 8900 }] },
            },
            {
              id: 'a-first-1',
              userId: 'u2',
              productId: 'p2',
              targetCnyPriceCents: 10000,
              enabled: true,
              lastNotifiedAt: null,
              lastNotifiedPriceCents: null,
              product: { id: 'p2', name: '首命中商品1', listings: [{ cnyPriceCents: 8000 }] },
            },
            {
              id: 'a-first-2',
              userId: 'u2',
              productId: 'p3',
              targetCnyPriceCents: 10000,
              enabled: true,
              lastNotifiedAt: null,
              lastNotifiedPriceCents: null,
              product: { id: 'p3', name: '首命中商品2', listings: [{ cnyPriceCents: 8500 }] },
            },
          ];
        },
        async updateMany() {
          return { count: 1 };
        },
      },
    };
    const notifier = {
      channel: 'mock',
      async send(payload) {
        sent.push(payload.alertId);
        return { ok: true, messageId: payload.dedupeKey };
      },
    };

    const service = new PriceAlertsService(
      createConfig({
        PRICE_ALERT_COOLDOWN_MS: '',
        PRICE_ALERT_HARD_MIN_INTERVAL_MS: '   ',
        PRICE_ALERT_DROP_BYPASS_RATIO: ' ',
        PRICE_ALERT_PER_USER_MAX: '',
      }),
      prisma,
      notifier,
    );

    const summary = await service.evaluateAndNotify('run-empty-env', now);
    // 若空字符串被误解析为 0，a-cooldown 会被误触发且 u2 配额会变成 0 导致一条都发不出
    assert.equal(summary.skippedByCooldown, 1);
    assert.equal(summary.notified, 1);
    assert.equal(summary.skippedByUserCap, 1);
    assert.deepEqual(sent, ['a-first-1']);
  });
});
