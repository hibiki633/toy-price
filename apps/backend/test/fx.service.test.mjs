import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_JPY_TO_CNY_RATE } from '@toy-price/shared';
import {
  FX_CACHE_TTL_SECONDS,
  FX_JPY_CNY_CACHE_KEY,
  FX_JPY_CNY_LAST_KNOWN_KEY,
  FX_LAST_KNOWN_TTL_SECONDS,
  FxService,
} from '../dist/fx/fx.service.js';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

function createMemoryRedis(initial = {}) {
  const store = new Map(Object.entries(initial));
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

async function withMockFetch(mockImpl, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockImpl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe('FxService', () => {
  it('returns env override directly when FX_JPY_TO_CNY_RATE is within (0.01, 0.2)', async () => {
    const redis = createMemoryRedis();
    const service = new FxService(createConfig({ FX_JPY_TO_CNY_RATE: '0.051' }), redis);

    let fetchCalled = false;
    const result = await withMockFetch(
      async () => {
        fetchCalled = true;
        throw new Error('should not fetch');
      },
      () => service.getJpyToCnyRate(),
    );

    assert.equal(result.base, 'JPY');
    assert.equal(result.quote, 'CNY');
    assert.equal(result.rate, 0.051);
    assert.equal(result.source, 'env');
    assert.ok(Date.parse(result.updatedAt));
    assert.equal(redis.getCalls.length, 0);
    assert.equal(fetchCalled, false);
  });

  it('reads Redis cache first and populates in-process memory cache', async () => {
    const cachedAt = '2026-12-22T01:00:00.000Z';
    const redis = createMemoryRedis({
      [FX_JPY_CNY_CACHE_KEY]: { rate: 0.0495, updatedAt: cachedAt },
    });
    const service = new FxService(createConfig(), redis);

    const first = await service.getJpyToCnyRate();
    assert.equal(first.rate, 0.0495);
    assert.equal(first.source, 'cache');
    assert.equal(first.updatedAt, cachedAt);
    assert.equal(redis.getCalls.length, 1);

    // 第二次命中进程内存缓存，不再访问 Redis
    const second = await service.getJpyToCnyRate();
    assert.equal(second.rate, 0.0495);
    assert.equal(second.source, 'cache');
    assert.equal(redis.getCalls.length, 1);
  });

  it('fetches live rate with singleflight and writes both cache and last_known keys', async () => {
    const redis = createMemoryRedis();
    const service = new FxService(
      createConfig({
        FX_API_URL: 'https://fx.example.test/latest/JPY',
        FX_TIMEOUT_MS: '3000',
        FX_JPY_TO_CNY_RATE: '0.5', // 非法超范围，应忽略并继续走实时拉取
      }),
      redis,
    );

    let fetchCount = 0;
    let capturedUrl = '';
    const [r1, r2] = await withMockFetch(
      async (url, init) => {
        fetchCount += 1;
        capturedUrl = String(url);
        assert.ok(init?.signal);
        await new Promise((resolve) => setTimeout(resolve, 25));
        return {
          ok: true,
          status: 200,
          async json() {
            return { rates: { CNY: 0.0472 } };
          },
        };
      },
      () => Promise.all([service.getJpyToCnyRate(), service.getJpyToCnyRate()]),
    );

    assert.equal(fetchCount, 1);
    assert.equal(capturedUrl, 'https://fx.example.test/latest/JPY');
    assert.equal(r1.source, 'live');
    assert.equal(r1.rate, 0.0472);
    assert.equal(r2.source, 'live');
    assert.equal(r2.rate, 0.0472);

    const cacheWrite = redis.setCalls.find((c) => c.key === FX_JPY_CNY_CACHE_KEY);
    const lastKnownWrite = redis.setCalls.find((c) => c.key === FX_JPY_CNY_LAST_KNOWN_KEY);
    assert.ok(cacheWrite);
    assert.equal(cacheWrite.ttlSeconds, FX_CACHE_TTL_SECONDS);
    assert.equal(cacheWrite.value.rate, 0.0472);

    assert.ok(lastKnownWrite);
    assert.equal(lastKnownWrite.ttlSeconds, FX_LAST_KNOWN_TTL_SECONDS);
    assert.equal(lastKnownWrite.value.rate, 0.0472);
  });

  it('degrades to stale_cache from last_known when live API fails', async () => {
    const staleAt = '2026-12-10T08:00:00.000Z';
    const redis = createMemoryRedis({
      [FX_JPY_CNY_LAST_KNOWN_KEY]: { rate: 0.0468, updatedAt: staleAt },
    });
    const service = new FxService(createConfig(), redis);

    const result = await withMockFetch(
      async () => {
        throw new Error('network timeout');
      },
      () => service.getJpyToCnyRate(),
    );

    assert.equal(result.rate, 0.0468);
    assert.equal(result.source, 'stale_cache');
    assert.equal(result.updatedAt, staleAt);
  });

  it('falls back to DEFAULT_JPY_TO_CNY_RATE (0.048) when live fails and no valid last_known exists', async () => {
    const redis = createMemoryRedis({
      // 模拟脏数据，必须被范围校验拒绝
      [FX_JPY_CNY_LAST_KNOWN_KEY]: { rate: 9.99, updatedAt: '2026-12-01T00:00:00.000Z' },
    });
    const service = new FxService(createConfig(), redis);

    const result = await withMockFetch(
      async () => ({
        ok: true,
        status: 200,
        async json() {
          return { rates: { CNY: 0.001 } }; // 超出有效区间
        },
      }),
      () => service.getJpyToCnyRate(),
    );

    assert.equal(result.rate, DEFAULT_JPY_TO_CNY_RATE);
    assert.equal(result.rate, 0.048);
    assert.equal(result.source, 'fallback');
  });

  it('gracefully falls back when Redis throws and caches degraded response briefly', async () => {
    const throwingRedis = {
      async getJson() {
        throw new Error('redis unavailable');
      },
      async setJson() {
        throw new Error('redis unavailable');
      },
    };
    const service = new FxService(createConfig(), throwingRedis);

    let fetchCount = 0;
    const [first, second] = await withMockFetch(
      async () => {
        fetchCount += 1;
        throw new Error('upstream down');
      },
      async () => {
        const a = await service.getJpyToCnyRate();
        const b = await service.getJpyToCnyRate();
        return [a, b];
      },
    );

    assert.equal(fetchCount, 1);
    assert.equal(first.rate, DEFAULT_JPY_TO_CNY_RATE);
    assert.equal(first.source, 'fallback');
    assert.equal(second.rate, DEFAULT_JPY_TO_CNY_RATE);
    assert.equal(second.source, 'fallback');
  });
});
