import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_JPY_TO_CNY_RATE } from '@toy-price/shared';
import {
  DEFAULT_FX_FALLBACK_API_URL,
  DEFAULT_FX_PRIMARY_API_URL,
  FX_CACHE_TTL_SECONDS,
  FX_JPY_CNY_CACHE_KEY,
  FX_JPY_CNY_LAST_KNOWN_KEY,
  FX_LAST_KNOWN_TTL_SECONDS,
  FX_MAX_SAFE_JPY_TO_CNY_RATE,
  FX_MIN_SAFE_JPY_TO_CNY_RATE,
  FX_OFFICIAL_PRICE_LAST_SYNCED_DATE_KEY,
  FX_OFFICIAL_PRICE_SYNC_LOCK_KEY,
  FxService,
  computeDelayUntilNextBeijingTimeMs,
  isValidJpyToCnyRate,
} from '../dist/fx/fx.service.js';
import {
  executeRefreshFxOfficialPrices,
  parseRefreshFxArgs,
} from '../../../scripts/refresh-fx-official-prices.mjs';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

function createMemoryRedis(initial = {}, options = {}) {
  const store = new Map(Object.entries(initial));
  const getCalls = [];
  const setCalls = [];
  const delPrefixCalls = [];
  const locks = new Map();
  let lockShouldFail = Boolean(options.lockShouldFail);

  return {
    store,
    getCalls,
    setCalls,
    delPrefixCalls,
    locks,
    setLockShouldFail(val) {
      lockShouldFail = val;
    },
    async getJson(key) {
      getCalls.push(key);
      return store.has(key) ? store.get(key) : null;
    },
    async setJson(key, value, ttlSeconds) {
      setCalls.push({ key, value, ttlSeconds });
      store.set(key, value);
    },
    async delByPrefix(prefix) {
      delPrefixCalls.push(prefix);
      return 1;
    },
    async acquireLock(key, token) {
      if (lockShouldFail || locks.has(key)) {
        return false;
      }
      locks.set(key, token);
      return true;
    },
    async releaseLock(key, token) {
      if (locks.get(key) === token) {
        locks.delete(key);
      }
    },
  };
}

function createMockPrisma(initialProducts = []) {
  const products = initialProducts.map((p) => ({ ...p }));
  const updateCalls = [];
  const findManyCalls = [];

  return {
    products,
    updateCalls,
    findManyCalls,
    async $transaction(ops) {
      return Promise.all(ops);
    },
    toyProduct: {
      async findMany(args) {
        findManyCalls.push(args);
        return products
          .filter((item) => {
            if (
              args?.where?.officialCurrency &&
              item.officialCurrency !== args.where.officialCurrency
            ) {
              return false;
            }
            if (args?.where?.officialOriginalAmount?.gt !== undefined) {
              if (
                typeof item.officialOriginalAmount !== 'number' ||
                item.officialOriginalAmount <= args.where.officialOriginalAmount.gt
              ) {
                return false;
              }
            }
            return true;
          })
          .map((item) => ({ ...item }));
      },
      async update(args) {
        updateCalls.push(args);
        const target = products.find((item) => item.id === args.where.id);
        if (target) {
          Object.assign(target, args.data);
        }
        return target;
      },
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
  it('validates safe JPY->CNY circuit breaker boundaries [0.035, 0.065]', () => {
    assert.equal(FX_MIN_SAFE_JPY_TO_CNY_RATE, 0.035);
    assert.equal(FX_MAX_SAFE_JPY_TO_CNY_RATE, 0.065);
    assert.equal(isValidJpyToCnyRate(0.035), true);
    assert.equal(isValidJpyToCnyRate(0.048), true);
    assert.equal(isValidJpyToCnyRate(0.065), true);
    assert.equal(isValidJpyToCnyRate(0.0349), false);
    assert.equal(isValidJpyToCnyRate(0.0651), false);
    assert.equal(isValidJpyToCnyRate(0), false);
    assert.equal(isValidJpyToCnyRate(-0.048), false);
    assert.equal(isValidJpyToCnyRate(Number.NaN), false);
    assert.equal(isValidJpyToCnyRate('0.048'), false);
  });

  it('computes delay until next Beijing 10:00 accurately before and after 10:00 CST', () => {
    // 北京时间 2026-12-27 09:30:00 = UTC 2026-12-27T01:30:00Z -> 距离今日 10:00 为 30 分钟
    const before10 = new Date('2026-12-27T01:30:00.000Z');
    assert.equal(computeDelayUntilNextBeijingTimeMs(before10), 30 * 60 * 1000);

    // 北京时间 2026-12-27 10:00:00 = UTC 2026-12-27T02:00:00Z -> 距离明日 10:00 为 24 小时
    const exact10 = new Date('2026-12-27T02:00:00.000Z');
    assert.equal(computeDelayUntilNextBeijingTimeMs(exact10), 24 * 60 * 60 * 1000);

    // 北京时间 2026-12-27 23:00:00 = UTC 2026-12-27T15:00:00Z -> 距离明日 10:00 为 11 小时
    const lateNight = new Date('2026-12-27T15:00:00.000Z');
    assert.equal(computeDelayUntilNextBeijingTimeMs(lateNight), 11 * 60 * 60 * 1000);
  });

  it('returns env override directly when FX_JPY_TO_CNY_RATE is within [0.035, 0.065]', async () => {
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
    assert.equal(r1.provider, 'fx.example.test');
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

  it('falls back to backup provider (frankfurter.app) when primary source fails or breaches circuit breaker', async () => {
    const redis = createMemoryRedis();
    const service = new FxService(createConfig(), redis);

    const requestedUrls = [];
    const result = await withMockFetch(
      async (url) => {
        const strUrl = String(url);
        requestedUrls.push(strUrl);
        if (strUrl === DEFAULT_FX_PRIMARY_API_URL) {
          // 主源返回超安全区间异常值 (< 0.035)，触发熔断并自动回退备源
          return {
            ok: true,
            status: 200,
            async json() {
              return { rates: { CNY: 0.012 } };
            },
          };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return { amount: 1, base: 'JPY', rates: { CNY: 0.0465 } };
          },
        };
      },
      () => service.getJpyToCnyRate(),
    );

    assert.deepEqual(requestedUrls, [DEFAULT_FX_PRIMARY_API_URL, DEFAULT_FX_FALLBACK_API_URL]);
    assert.equal(result.source, 'live');
    assert.equal(result.rate, 0.0465);
    assert.equal(result.provider, 'api.frankfurter.app');
  });

  it('degrades to stale_cache from last_known when both primary and backup live APIs fail', async () => {
    const staleAt = '2026-12-10T08:00:00.000Z';
    const redis = createMemoryRedis({
      [FX_JPY_CNY_LAST_KNOWN_KEY]: { rate: 0.0468, updatedAt: staleAt },
    });
    const service = new FxService(createConfig(), redis);

    const requestedUrls = [];
    const result = await withMockFetch(
      async (url) => {
        requestedUrls.push(String(url));
        throw new Error('network timeout');
      },
      () => service.getJpyToCnyRate(),
    );

    assert.equal(requestedUrls.length, 2);
    assert.equal(result.rate, 0.0468);
    assert.equal(result.source, 'stale_cache');
    assert.equal(result.updatedAt, staleAt);
  });

  it('falls back to DEFAULT_JPY_TO_CNY_RATE (0.048) when all sources exceed [0.035, 0.065] and no valid last_known exists', async () => {
    const redis = createMemoryRedis({
      // 模拟脏数据，必须被区间校验拒绝
      [FX_JPY_CNY_LAST_KNOWN_KEY]: { rate: 0.089, updatedAt: '2026-12-01T00:00:00.000Z' },
    });
    const service = new FxService(createConfig(), redis);

    let callIdx = 0;
    const result = await withMockFetch(
      async () => {
        callIdx += 1;
        return {
          ok: true,
          status: 200,
          async json() {
            // 主源 < 0.035，备源 > 0.065，均被熔断拦截
            return { rates: { CNY: callIdx === 1 ? 0.029 : 0.072 } };
          },
        };
      },
      () => service.getJpyToCnyRate(),
    );

    assert.equal(callIdx, 2);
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

    // 第一次尝试主备 2 个源失败后写入短时降级缓存，第二次直接命中不再重复请求上游
    assert.equal(fetchCount, 2);
    assert.equal(first.rate, DEFAULT_JPY_TO_CNY_RATE);
    assert.equal(first.source, 'fallback');
    assert.equal(second.rate, DEFAULT_JPY_TO_CNY_RATE);
    assert.equal(second.source, 'fallback');
  });

  it('recomputes all JPY ToyProduct officialPriceCents once per Shanghai day and invalidates search cache', async () => {
    let currentTime = new Date('2026-12-27T02:00:00.000Z'); // 北京时间 2026-12-27 10:00
    const redis = createMemoryRedis();
    const prisma = createMockPrisma([
      {
        id: 'p-jpy-1',
        officialCurrency: 'JPY',
        officialOriginalAmount: 4500,
        officialPriceCents: 21600, // 旧汇率 0.048
      },
      {
        id: 'p-jpy-2',
        officialCurrency: 'JPY',
        officialOriginalAmount: 10000,
        officialPriceCents: 46000, // 已等于新汇率 0.046 -> 应跳过无谓写库
      },
      {
        id: 'p-cny-1',
        officialCurrency: 'CNY',
        officialOriginalAmount: 6900,
        officialPriceCents: 6900,
      },
      {
        id: 'p-jpy-null',
        officialCurrency: 'JPY',
        officialOriginalAmount: null,
        officialPriceCents: null,
      },
    ]);

    const service = new FxService(createConfig(), redis, prisma, {
      now: () => currentTime,
      disableAutoSchedule: true,
    });

    let fetchCount = 0;
    const first = await withMockFetch(
      async () => {
        fetchCount += 1;
        return {
          ok: true,
          status: 200,
          async json() {
            return { rates: { CNY: 0.046 } };
          },
        };
      },
      () => service.ensureDailyOfficialPricesSynced({ trigger: 'daily_10am_timer' }),
    );

    assert.equal(fetchCount, 1);
    assert.equal(first.skipped, false);
    assert.equal(first.circuitBroken, false);
    assert.equal(first.date, '2026-12-27');
    assert.equal(first.rate, 0.046);
    assert.equal(first.totalJpyProducts, 2);
    assert.equal(first.changedCount, 1);
    assert.equal(first.updatedCount, 1);
    assert.equal(first.unchangedCount, 1);
    assert.equal(prisma.updateCalls.length, 1);
    assert.equal(prisma.products.find((p) => p.id === 'p-jpy-1').officialPriceCents, 20700);
    assert.equal(prisma.products.find((p) => p.id === 'p-jpy-2').officialPriceCents, 46000);
    assert.equal(prisma.products.find((p) => p.id === 'p-cny-1').officialPriceCents, 6900);
    assert.equal(service.getLastSyncedDate(), '2026-12-27');
    assert.equal(redis.store.get(FX_OFFICIAL_PRICE_LAST_SYNCED_DATE_KEY).date, '2026-12-27');
    assert.deepEqual(redis.delPrefixCalls, ['products:search:']);

    // 同一天再次触发直接跳过，不请求上游也不写库
    const second = await service.ensureDailyOfficialPricesSynced({ trigger: 'lazy_request' });
    assert.equal(second.skipped, true);
    assert.equal(second.reason, 'already_synced_today');
    assert.equal(prisma.updateCalls.length, 1);

    // 跨到北京时间次日 2026-12-28 00:05（UTC 2026-12-27T16:05:00Z）再次触发可重算
    currentTime = new Date('2026-12-27T16:05:00.000Z');
    const nextDay = await withMockFetch(
      async () => ({
        ok: true,
        status: 200,
        async json() {
          return { rates: { CNY: 0.047 } };
        },
      }),
      () => service.ensureDailyOfficialPricesSynced({ trigger: 'lazy_request' }),
    );
    assert.equal(nextDay.skipped, false);
    assert.equal(nextDay.date, '2026-12-28');
    assert.equal(nextDay.updatedCount, 2);
    assert.equal(prisma.products.find((p) => p.id === 'p-jpy-1').officialPriceCents, 21150);
    assert.equal(prisma.products.find((p) => p.id === 'p-jpy-2').officialPriceCents, 47000);
  });

  it('blocks DB write and falls back safely when rate breaches [0.035, 0.065] circuit breaker', async () => {
    const redis = createMemoryRedis({
      [FX_JPY_CNY_LAST_KNOWN_KEY]: {
        rate: 0.0475,
        updatedAt: '2026-12-26T02:00:00.000Z',
        provider: 'open.er-api.com',
      },
    });
    const prisma = createMockPrisma([
      {
        id: 'p-guard-1',
        officialCurrency: 'JPY',
        officialOriginalAmount: 5000,
        officialPriceCents: 24000,
      },
    ]);
    const service = new FxService(createConfig(), redis, prisma, {
      now: () => new Date('2026-12-27T02:00:00.000Z'),
      disableAutoSchedule: true,
    });

    // 场景 A：外部传入低于下限 (< 0.035)
    const tooLow = await service.ensureDailyOfficialPricesSynced({
      trigger: 'test_low',
      rateOverride: 0.02,
    });
    assert.equal(tooLow.skipped, true);
    assert.equal(tooLow.circuitBroken, true);
    assert.equal(tooLow.reason, 'rate_out_of_range');
    assert.equal(tooLow.source, 'stale_cache');
    assert.equal(tooLow.rate, 0.0475);
    assert.equal(prisma.updateCalls.length, 0);
    assert.equal(service.getLastSyncedDate(), null);

    // 场景 B：外部传入高于上限 (> 0.065)
    const tooHigh = await service.ensureDailyOfficialPricesSynced({
      trigger: 'test_high',
      rateOverride: 0.09,
    });
    assert.equal(tooHigh.skipped, true);
    assert.equal(tooHigh.circuitBroken, true);
    assert.equal(tooHigh.reason, 'rate_out_of_range');
    assert.equal(prisma.updateCalls.length, 0);

    // 场景 C：上游主备源全部返回异常值 -> 触发熔断降级，拒绝覆盖数据库
    const allBadUpstream = await withMockFetch(
      async () => ({
        ok: true,
        status: 200,
        async json() {
          return { rates: { CNY: 0.99 } };
        },
      }),
      () => service.ensureDailyOfficialPricesSynced({ trigger: 'daily_10am_timer' }),
    );
    assert.equal(allBadUpstream.skipped, true);
    assert.equal(allBadUpstream.circuitBroken, true);
    assert.equal(allBadUpstream.source, 'stale_cache');
    assert.equal(allBadUpstream.rate, 0.0475);
    assert.equal(prisma.updateCalls.length, 0);
    assert.equal(prisma.products[0].officialPriceCents, 24000);
  });

  it('prevents re-entrancy on concurrent lazy refreshes and respects Redis distributed lock', async () => {
    const redis = createMemoryRedis();
    const prisma = createMockPrisma([
      {
        id: 'p-lazy-1',
        officialCurrency: 'JPY',
        officialOriginalAmount: 3000,
        officialPriceCents: 14400,
      },
    ]);
    const service = new FxService(createConfig(), redis, prisma, {
      now: () => new Date('2026-12-27T04:00:00.000Z'),
      disableAutoSchedule: true,
    });

    let fetchCount = 0;
    await withMockFetch(
      async () => {
        fetchCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 30));
        return {
          ok: true,
          status: 200,
          async json() {
            return { rates: { CNY: 0.045 } };
          },
        };
      },
      async () => {
        // 连续触发 3 次惰性补刷，只有第 1 次实际入队，且均同步返回不阻塞
        const t1 = service.triggerLazyDailyRefreshIfNeeded('req-1');
        const t2 = service.triggerLazyDailyRefreshIfNeeded('req-2');
        const t3 = service.triggerLazyDailyRefreshIfNeeded('req-3');
        assert.equal(t1, true);
        assert.equal(t2, false);
        assert.equal(t3, false);

        // 等待正在进行的刷新完成
        const result = await service.ensureDailyOfficialPricesSynced({ trigger: 'req-wait' });
        assert.equal(result.skipped, false);
        assert.equal(result.updatedCount, 1);
      },
    );

    assert.equal(fetchCount, 1);
    assert.equal(prisma.updateCalls.length, 1);
    assert.equal(prisma.products[0].officialPriceCents, 13500);
    assert.equal(redis.locks.has(FX_OFFICIAL_PRICE_SYNC_LOCK_KEY), false);

    // 另一实例场景：分布式锁被占用时跳过写库
    const lockedRedis = createMemoryRedis({}, { lockShouldFail: true });
    const lockedService = new FxService(createConfig(), lockedRedis, prisma, {
      now: () => new Date('2026-12-27T04:00:00.000Z'),
      disableAutoSchedule: true,
    });
    const lockRes = await lockedService.ensureDailyOfficialPricesSynced({ trigger: 'replica-2' });
    assert.equal(lockRes.skipped, true);
    assert.equal(lockRes.reason, 'lock_busy');
    assert.equal(prisma.updateCalls.length, 1);
  });

  it('supports manual CLI script dry-run, apply, and circuit-breaker guard', async () => {
    assert.deepEqual(parseRefreshFxArgs(['--dry-run']), {
      dryRun: true,
      apply: false,
      jsonOutput: false,
      allowFallback: false,
      rateOverride: undefined,
      help: false,
    });
    assert.throws(() => parseRefreshFxArgs(['--dry-run', '--apply']), /不能同时指定/);

    const prisma = createMockPrisma([
      {
        id: 'cli-jpy-1',
        name: 'RG 沙扎比',
        officialCurrency: 'JPY',
        officialOriginalAmount: 4500,
        officialPriceCents: 21600,
      },
    ]);

    // dry-run 不写库且能汇报多源回退和预计更新条数
    const dryRes = await executeRefreshFxOfficialPrices({
      dryRun: true,
      prisma,
      env: {},
      fetchImpl: async (url) => {
        if (String(url) === DEFAULT_FX_PRIMARY_API_URL) {
          throw new Error('primary timeout');
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return { rates: { CNY: 0.046 } };
          },
        };
      },
    });

    assert.equal(dryRes.mode, 'dry-run');
    assert.equal(dryRes.source, 'live');
    assert.equal(dryRes.provider, 'api.frankfurter.app');
    assert.equal(dryRes.validationStatus, 'PASS');
    assert.equal(dryRes.totalJpyProducts, 1);
    assert.equal(dryRes.plannedUpdates, 1);
    assert.equal(dryRes.appliedUpdates, 0);
    assert.equal(prisma.updateCalls.length, 0);

    // 区间熔断：超区间 --rate 在 --apply 下拒绝落库
    const blockedRes = await executeRefreshFxOfficialPrices({
      dryRun: false,
      prisma,
      rateOverride: 0.08,
    });
    assert.equal(blockedRes.circuitBroken, true);
    assert.equal(blockedRes.validationStatus, 'BLOCKED_CIRCUIT_BREAKER');
    assert.equal(blockedRes.appliedUpdates, 0);
    assert.ok(blockedRes.skippedWriteReason);
    assert.equal(prisma.updateCalls.length, 0);
  });
});
