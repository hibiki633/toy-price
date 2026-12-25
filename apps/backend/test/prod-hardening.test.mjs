import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { normalizeHttpImageUrl } from '../dist/adapters/image-url.util.js';
import { PddAdapter } from '../dist/adapters/pdd.adapter.js';
import { AdminTokenGuard } from '../dist/common/admin-token.guard.js';
import { GlobalExceptionFilter } from '../dist/common/http-exception.filter.js';
import { RATE_LIMIT_METADATA_KEY, RateLimitGuard } from '../dist/common/rate-limit.guard.js';
import {
  parsePortEnv,
  parseTrustProxy,
  resolveCorsOrigin,
  shouldEnableSwagger,
} from '../dist/common/runtime-config.util.js';
import { HealthController } from '../dist/health/health.controller.js';
import { ClassifyOffersDto } from '../dist/matching/dto/classify-offers.dto.js';
import { SearchProductsDto } from '../dist/products/dto/search-products.dto.js';
import { ProductsController } from '../dist/products/products.controller.js';
import { RedisService } from '../dist/redis/redis.service.js';
import { SnapshotsController } from '../dist/snapshots/snapshots.controller.js';
import { SnapshotsService } from '../dist/snapshots/snapshots.service.js';
import { CreatePriceAlertDto } from '../dist/users/dto/price-alert.dto.js';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

describe('Production runtime configuration helpers', () => {
  it('disables Swagger in production by default and honors explicit ENABLE_SWAGGER flag', () => {
    assert.equal(shouldEnableSwagger({ NODE_ENV: 'development' }), true);
    assert.equal(shouldEnableSwagger({ NODE_ENV: 'production' }), false);
    assert.equal(shouldEnableSwagger({ NODE_ENV: 'production', ENABLE_SWAGGER: 'true' }), true);
    assert.equal(shouldEnableSwagger({ NODE_ENV: 'development', ENABLE_SWAGGER: 'false' }), false);
  });

  it('parses TRUST_PROXY across boolean, hop count, and subnet names', () => {
    assert.equal(parseTrustProxy(undefined), false);
    assert.equal(parseTrustProxy('false'), false);
    assert.equal(parseTrustProxy('0'), false);
    assert.equal(parseTrustProxy('true'), true);
    assert.equal(parseTrustProxy('1'), 1);
    assert.equal(parseTrustProxy('2'), 2);
    assert.equal(parseTrustProxy('loopback'), 'loopback');
  });

  it('resolves CORS origins safely for production and development', () => {
    assert.equal(resolveCorsOrigin({ NODE_ENV: 'production' }), false);
    assert.equal(resolveCorsOrigin({ NODE_ENV: 'development' }), true);
    assert.equal(resolveCorsOrigin({ NODE_ENV: 'production', CORS_ORIGINS: '*' }), true);
    assert.deepEqual(
      resolveCorsOrigin({
        NODE_ENV: 'production',
        CORS_ORIGINS: ' https://a.example.com , https://b.example.com ',
      }),
      ['https://a.example.com', 'https://b.example.com'],
    );
  });
});

describe('SnapshotsController & ProductsController security guards', () => {
  it('attaches AdminTokenGuard to both GET /snapshots/status and POST /snapshots/run', () => {
    const statusGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      SnapshotsController.prototype.getStatus,
    );
    const runGuards = Reflect.getMetadata(GUARDS_METADATA, SnapshotsController.prototype.runNow);

    assert.equal(Array.isArray(statusGuards), true);
    assert.equal(statusGuards.includes(AdminTokenGuard), true);
    assert.equal(Array.isArray(runGuards), true);
    assert.equal(runGuards.includes(AdminTokenGuard), true);
  });

  it('attaches RateLimitGuard and metadata to POST /products/offers/:offerId/jump and public GET read endpoints', () => {
    const jumpGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      ProductsController.prototype.resolveOfferJump,
    );
    const jumpRateLimitMeta = Reflect.getMetadata(
      RATE_LIMIT_METADATA_KEY,
      ProductsController.prototype.resolveOfferJump,
    );

    assert.equal(Array.isArray(jumpGuards), true);
    assert.equal(jumpGuards.includes(RateLimitGuard), true);
    assert.equal(jumpRateLimitMeta?.keyPrefix, 'products:offer-jump');
    assert.equal(jumpRateLimitMeta?.defaultMax, 20);
    assert.equal(jumpRateLimitMeta?.defaultWindowMs, 60_000);

    for (const methodName of ['search', 'getDetail']) {
      const guards = Reflect.getMetadata(GUARDS_METADATA, ProductsController.prototype[methodName]);
      const meta = Reflect.getMetadata(
        RATE_LIMIT_METADATA_KEY,
        ProductsController.prototype[methodName],
      );
      assert.equal(
        Array.isArray(guards),
        true,
        `expected guards on ProductsController.${methodName}`,
      );
      assert.equal(guards.includes(RateLimitGuard), true);
      assert.equal(meta?.keyPrefix, 'products:read');
      assert.equal(meta?.maxEnvKey, 'RATE_LIMIT_READ_MAX');
      assert.equal(meta?.windowMsEnvKey, 'RATE_LIMIT_READ_WINDOW_MS');
      assert.equal(meta?.defaultMax, 120);
      assert.equal(meta?.defaultWindowMs, 60_000);
    }
  });
});

describe('RateLimitGuard', () => {
  it('enforces per-IP window limit, sets Retry-After on 429, and resets after window expires', async () => {
    let nowMs = 1_000_000;
    const reflector = new Reflector();
    const guard = new RateLimitGuard(
      reflector,
      createConfig({
        RATE_LIMIT_JUMP_WINDOW_MS: 60_000,
        RATE_LIMIT_JUMP_MAX: 2,
      }),
      () => nowMs,
    );

    const headersSet = [];
    const makeCtx = (ip, handler = ProductsController.prototype.resolveOfferJump) => ({
      getHandler: () => handler,
      getClass: () => ProductsController,
      switchToHttp: () => ({
        getRequest: () => ({ ip }),
        getResponse: () => ({
          setHeader: (name, value) => headersSet.push([name, value]),
        }),
      }),
    });

    assert.equal(await guard.canActivate(makeCtx('10.0.0.1')), true);
    assert.equal(await guard.canActivate(makeCtx('10.0.0.1')), true);
    await assert.rejects(
      () => guard.canActivate(makeCtx('10.0.0.1')),
      (err) => err instanceof HttpException && err.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
    );
    assert.equal(headersSet.length, 1);
    assert.equal(headersSet[0][0], 'Retry-After');
    assert.equal(Number(headersSet[0][1]) >= 1, true);

    // 另一 IP 不受影响
    assert.equal(await guard.canActivate(makeCtx('10.0.0.2')), true);

    // 窗口过期后恢复放行
    nowMs += 60_001;
    assert.equal(await guard.canActivate(makeCtx('10.0.0.1')), true);
  });

  it('bypasses rate limiting when max is explicitly configured as 0 (jump & public read)', async () => {
    const guard = new RateLimitGuard(
      new Reflector(),
      createConfig({ RATE_LIMIT_JUMP_MAX: 0, RATE_LIMIT_READ_MAX: 0 }),
      () => 1_000_000,
    );
    const makeCtx = (handler) => ({
      getHandler: () => handler,
      getClass: () => ProductsController,
      switchToHttp: () => ({
        getRequest: () => ({ ip: '127.0.0.1' }),
        getResponse: () => ({}),
      }),
    });

    for (const handler of [
      ProductsController.prototype.resolveOfferJump,
      ProductsController.prototype.search,
      ProductsController.prototype.getDetail,
    ]) {
      for (let i = 0; i < 5; i += 1) {
        assert.equal(await guard.canActivate(makeCtx(handler)), true);
      }
    }
  });

  it('enforces default 120 req/60s public read limit across list and detail endpoints', async () => {
    let nowMs = 5_000_000;
    const guard = new RateLimitGuard(new Reflector(), createConfig(), () => nowMs);
    const headersSet = [];
    const makeCtx = (handler) => ({
      getHandler: () => handler,
      getClass: () => ProductsController,
      switchToHttp: () => ({
        getRequest: () => ({ ip: '192.168.1.88' }),
        getResponse: () => ({
          setHeader: (name, value) => headersSet.push([name, value]),
        }),
      }),
    });

    for (let i = 0; i < 60; i += 1) {
      assert.equal(await guard.canActivate(makeCtx(ProductsController.prototype.search)), true);
      assert.equal(await guard.canActivate(makeCtx(ProductsController.prototype.getDetail)), true);
    }

    await assert.rejects(
      () => guard.canActivate(makeCtx(ProductsController.prototype.search)),
      (err) => err instanceof HttpException && err.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
    );
    assert.equal(headersSet.length, 1);
    assert.equal(headersSet[0][0], 'Retry-After');
  });

  it('uses shared Redis atomic counter across guard instances when Redis is available', async () => {
    const nowMs = 2_000_000;
    const sharedStore = new Map();
    const calls = [];
    const sharedRedis = {
      isEnabled: () => true,
      async incrementWindowCounter(key, windowMs) {
        calls.push({ key, windowMs });
        const nextCount = (sharedStore.get(key) ?? 0) + 1;
        sharedStore.set(key, nextCount);
        return { count: nextCount, ttlMs: 42_500 };
      },
    };

    const config = createConfig({ RATE_LIMIT_READ_MAX: 2, RATE_LIMIT_READ_WINDOW_MS: 60_000 });
    const guardA = new RateLimitGuard(new Reflector(), config, () => nowMs, sharedRedis);
    const guardB = new RateLimitGuard(new Reflector(), config, () => nowMs, sharedRedis);

    const headersSet = [];
    const makeCtx = (handler) => ({
      getHandler: () => handler,
      getClass: () => ProductsController,
      switchToHttp: () => ({
        getRequest: () => ({ ip: '10.20.30.40' }),
        getResponse: () => ({
          setHeader: (name, value) => headersSet.push([name, value]),
        }),
      }),
    });

    assert.equal(await guardA.canActivate(makeCtx(ProductsController.prototype.search)), true);
    assert.equal(await guardB.canActivate(makeCtx(ProductsController.prototype.getDetail)), true);
    await assert.rejects(
      () => guardA.canActivate(makeCtx(ProductsController.prototype.search)),
      (err) => err instanceof HttpException && err.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
    );

    assert.equal(calls.length, 3);
    assert.equal(calls[0].key, 'ratelimit:products:read:10.20.30.40');
    assert.equal(calls[0].windowMs, 60_000);
    assert.deepEqual(headersSet, [['Retry-After', '43']]);
  });

  it('gracefully falls back to in-memory counter without log spam when Redis is disabled or errors', async () => {
    let nowMs = 3_000_000;

    // 1. Redis 显式禁用（REDIS_ENABLED=false）：零告警且正常回退内存限流
    const disabledRedis = new RedisService(createConfig({ REDIS_ENABLED: 'false' }));
    const disabledGuard = new RateLimitGuard(
      new Reflector(),
      createConfig({ RATE_LIMIT_READ_MAX: 1, RATE_LIMIT_READ_WINDOW_MS: 60_000 }),
      () => nowMs,
      disabledRedis,
    );
    const disabledWarnings = [];
    disabledGuard.logger.warn = (msg) => disabledWarnings.push(String(msg));

    const ctx = {
      getHandler: () => ProductsController.prototype.search,
      getClass: () => ProductsController,
      switchToHttp: () => ({
        getRequest: () => ({ ip: '10.0.1.1' }),
        getResponse: () => ({ setHeader() {} }),
      }),
    };

    assert.equal(await disabledGuard.canActivate(ctx), true);
    await assert.rejects(
      () => disabledGuard.canActivate(ctx),
      (err) => err instanceof HttpException && err.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
    );
    assert.deepEqual(disabledWarnings, []);

    // 2. Redis 运行期报错或返回 null：不阻塞请求、降级内存限流且 60s 内仅记一次脱敏告警不刷屏
    const failingRedis = {
      isEnabled: () => true,
      async incrementWindowCounter() {
        throw new Error('ECONNREFUSED redis://:secret_pw@127.0.0.1:6379');
      },
    };
    const fallbackGuard = new RateLimitGuard(
      new Reflector(),
      createConfig({ RATE_LIMIT_READ_MAX: 2, RATE_LIMIT_READ_WINDOW_MS: 60_000 }),
      () => nowMs,
      failingRedis,
    );
    const fallbackWarnings = [];
    fallbackGuard.logger.warn = (msg) => fallbackWarnings.push(String(msg));

    assert.equal(await fallbackGuard.canActivate(ctx), true);
    assert.equal(await fallbackGuard.canActivate(ctx), true);
    await assert.rejects(
      () => fallbackGuard.canActivate(ctx),
      (err) => err instanceof HttpException && err.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
    );
    assert.equal(fallbackWarnings.length, 1);
    assert.equal(fallbackWarnings[0].includes('secret_pw'), false);
  });
});

describe('HealthController', () => {
  it('returns { status: "ok" } from live() without touching MySQL or Redis', () => {
    let dbTouched = false;
    let redisTouched = false;
    const controller = new HealthController(
      {
        $queryRaw: async () => {
          dbTouched = true;
          throw new Error('should not query DB on live probe');
        },
      },
      {
        ping: async () => {
          redisTouched = true;
          throw new Error('should not ping Redis on live probe');
        },
      },
    );

    const res = controller.live();
    assert.deepEqual(res, { status: 'ok' });
    assert.equal(dbTouched, false);
    assert.equal(redisTouched, false);
  });

  it('returns ok when both MySQL and Redis succeed', async () => {
    const controller = new HealthController(
      { $queryRaw: async () => [{ 1: 1 }] },
      { ping: async () => true },
    );

    const res = await controller.check();
    assert.deepEqual(res, { status: 'ok', database: true, redis: true });
  });

  it('returns degraded when MySQL succeeds and Redis fails', async () => {
    const controller = new HealthController(
      { $queryRaw: async () => [{ 1: 1 }] },
      { ping: async () => false },
    );

    const res = await controller.check();
    assert.deepEqual(res, { status: 'degraded', database: true, redis: false });
  });

  it('throws 503 ServiceUnavailableException when MySQL probe fails', async () => {
    const controller = new HealthController(
      {
        $queryRaw: async () => {
          throw new Error('mysql://toyprice:secret123@db:3306/toy_price connection refused');
        },
      },
      { ping: async () => true },
    );

    await assert.rejects(
      () => controller.check(),
      (err) => err instanceof ServiceUnavailableException,
    );
  });

  it('throws 503 ServiceUnavailableException when MySQL probe times out', async () => {
    const controller = new HealthController(
      { $queryRaw: () => new Promise(() => {}) },
      { ping: async () => true },
      50,
    );

    const startedAt = Date.now();
    await assert.rejects(
      () => controller.check(),
      (err) => err instanceof ServiceUnavailableException,
    );
    assert.equal(Date.now() - startedAt < 1000, true);
  });

  it('returns degraded when Redis probe times out while MySQL succeeds', async () => {
    const controller = new HealthController(
      { $queryRaw: async () => [{ 1: 1 }] },
      { ping: () => new Promise(() => {}) },
      50,
    );

    const startedAt = Date.now();
    const res = await controller.check();
    assert.deepEqual(res, { status: 'degraded', database: true, redis: false });
    assert.equal(Date.now() - startedAt < 1000, true);
  });

  it('returns degraded when Redis probe throws unexpectedly while MySQL succeeds', async () => {
    const controller = new HealthController(
      { $queryRaw: async () => [{ 1: 1 }] },
      {
        ping: async () => {
          throw new Error('redis socket hang up');
        },
      },
      50,
    );

    const res = await controller.check();
    assert.deepEqual(res, { status: 'degraded', database: true, redis: false });
  });
});

describe('SnapshotsService PDD circuit breaker status & log sanitization', () => {
  it('exposes real-time PDD circuit breaker cooldown remaining ms and until timestamp in getStatus()', async (t) => {
    let nowMs = Date.parse('2026-12-24T10:00:00.000Z');
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          error_response: {
            error_code: 50001,
            sub_code: '40009',
            sub_msg: '当前duoId因出单较少被限制使用',
          },
        };
      },
    });

    const pdd = new PddAdapter(
      createConfig({
        PDD_CLIENT_ID: 'cid',
        PDD_CLIENT_SECRET: 'csec',
        PDD_PID: 'pid',
        PDD_DUO_LIMIT_COOLDOWN_MS: 600_000,
      }),
      { now: () => nowMs, sleep: async () => {} },
    );
    const adapters = {
      getStatus: () => [{ platform: 'PINDUODUO', configured: true }],
      getAdapter: (platform) => (platform === 'PINDUODUO' ? pdd : undefined),
    };
    const service = new SnapshotsService(createConfig(), {}, {}, adapters, undefined, undefined, {
      now: () => nowMs,
    });

    assert.deepEqual(service.getStatus().pddCircuitBreaker, {
      open: false,
      cooldownRemainingMs: 0,
      cooldownUntil: null,
    });

    await pdd.searchByKeywordWithMeta('高达', 5);
    nowMs += 120_000;

    const afterTrip = service.getStatus().pddCircuitBreaker;
    assert.equal(afterTrip.open, true);
    assert.equal(afterTrip.cooldownRemainingMs, 480_000);
    assert.equal(afterTrip.cooldownUntil, '2026-12-24T10:10:00.000Z');

    nowMs += 480_000;
    assert.deepEqual(service.getStatus().pddCircuitBreaker, {
      open: false,
      cooldownRemainingMs: 0,
      cooldownUntil: null,
    });
  });

  it('sanitizes secret query params in GlobalExceptionFilter logs', () => {
    const filter = new GlobalExceptionFilter();
    const logged = [];
    filter.logger.error = (msg) => logged.push(String(msg));

    let responseStatus = 0;
    let responseBody = null;
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({
          status(code) {
            responseStatus = code;
            return {
              json(body) {
                responseBody = body;
              },
            };
          },
        }),
      }),
    };

    filter.catch(
      new Error(
        'fetch failed: https://api.weixin.qq.com/sns/jscode2session?secret=topsecret123&access_token=tok999',
      ),
      host,
    );

    assert.equal(responseStatus, 500);
    assert.equal(responseBody.code, 500);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].includes('topsecret123'), false);
    assert.equal(logged[0].includes('tok999'), false);
    assert.equal(logged[0].includes('[REDACTED]'), true);
  });
});

describe('Image URL HTTPS hygiene', () => {
  it('upgrades public http:// URLs to https:// while preserving localhost and rejecting invalid URLs', () => {
    assert.equal(
      normalizeHttpImageUrl('http://img.alicdn.com/bao/uploaded/item.jpg'),
      'https://img.alicdn.com/bao/uploaded/item.jpg',
    );
    assert.equal(
      normalizeHttpImageUrl('http://img.pddpic.com/goods/demo.png?imageView2/2/w/400'),
      'https://img.pddpic.com/goods/demo.png?imageView2/2/w/400',
    );
    assert.equal(
      normalizeHttpImageUrl('//img.alicdn.com/test.jpg'),
      'https://img.alicdn.com/test.jpg',
    );
    assert.equal(
      normalizeHttpImageUrl('https://img.pddpic.com/ok.jpg'),
      'https://img.pddpic.com/ok.jpg',
    );
    assert.equal(
      normalizeHttpImageUrl('http://127.0.0.1:3000/mock.png'),
      'http://127.0.0.1:3000/mock.png',
    );
    assert.equal(normalizeHttpImageUrl('javascript:alert(1)'), undefined);
    assert.equal(normalizeHttpImageUrl(`http://img.alicdn.com/${'a'.repeat(500)}.jpg`), undefined);
  });
});

describe('Seed script production guard', () => {
  it('exits non-zero immediately when NODE_ENV=production without touching DB', () => {
    const seedPath = resolve(process.cwd(), '../../database/seed/seed.mts');
    const result = spawnSync(process.execPath, [seedPath], {
      env: { ...process.env, NODE_ENV: 'production' },
      encoding: 'utf8',
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /NODE_ENV=production/i);
  });
});

describe('Backend Dockerfile Alpine OpenSSL & HEALTHCHECK support', () => {
  it('installs openssl in both builder and runner stages for Prisma v6 musl engine', () => {
    const dockerfilePath = resolve(process.cwd(), 'Dockerfile');
    const content = readFileSync(dockerfilePath, 'utf8');
    const [builderStage = '', runnerStage = ''] = content.split(
      /FROM\s+node:24-alpine\s+AS\s+runner/i,
    );

    assert.match(builderStage, /apk add --no-cache openssl/);
    assert.match(runnerStage, /apk add --no-cache openssl/);
  });

  it('targets lightweight /health/live probe with PORT env support in Dockerfile HEALTHCHECK', () => {
    const dockerfilePath = resolve(process.cwd(), 'Dockerfile');
    const content = readFileSync(dockerfilePath, 'utf8');

    assert.match(content, /HEALTHCHECK[\s\S]*process\.env\.PORT/);
    assert.match(content, /HEALTHCHECK[\s\S]*\/health\/live/);
  });
});

describe('RedisService explicit disable & graceful degradation', () => {
  it('disables Redis without creating ioredis client when REDIS_ENABLED=false or REDIS_HOST is empty/unset', async () => {
    const disabledConfigs = [
      { REDIS_ENABLED: 'false', REDIS_HOST: '127.0.0.1', REDIS_PORT: '6379' },
      { REDIS_ENABLED: '0', REDIS_HOST: '127.0.0.1' },
      { REDIS_HOST: '' },
      { REDIS_HOST: '   ' },
      {},
    ];

    for (const cfg of disabledConfigs) {
      const redisService = new RedisService(createConfig(cfg));
      const warnLogs = [];
      redisService.logger.warn = (msg) => warnLogs.push(String(msg));

      assert.equal(redisService.isEnabled(), false);
      assert.equal(redisService.client, null);

      await redisService.onModuleInit();
      assert.equal(await redisService.getJson('k'), null);
      assert.equal(await redisService.setJson('k', { a: 1 }, 60), undefined);
      assert.equal(await redisService.del('k'), undefined);
      assert.equal(await redisService.delByPrefix('products:'), 0);
      assert.equal(await redisService.acquireLock('lock:k', 'tok', 30), true);
      assert.equal(await redisService.renewLock('lock:k', 'tok', 30), false);
      assert.equal(await redisService.releaseLock('lock:k', 'tok'), undefined);
      assert.equal(await redisService.incrementWindowCounter('rl:k', 60_000), null);
      assert.equal(await redisService.incrementSlidingCounter('nf:k', 3600), null);
      assert.equal(await redisService.ping(), false);
      await redisService.onModuleDestroy();

      assert.deepEqual(warnLogs, []);
    }
  });

  it('executes Lua atomic window and sliding counters and returns null on Redis error', async () => {
    const redisService = new RedisService(createConfig({ REDIS_ENABLED: 'false' }));
    const evalCalls = [];
    let shouldThrow = false;
    redisService.client = {
      status: 'ready',
      async eval(script, numKeys, key, ttlArg) {
        evalCalls.push({ script, numKeys, key, ttlArg });
        if (shouldThrow) {
          throw new Error('redis timeout');
        }
        if (script.includes('PEXPIRE')) {
          return [3, 45_000];
        }
        return 2;
      },
      async quit() {},
      disconnect() {},
    };

    const winRes = await redisService.incrementWindowCounter(
      'ratelimit:products:read:1.2.3.4',
      60_000,
    );
    assert.deepEqual(winRes, { count: 3, ttlMs: 45_000 });
    const slideRes = await redisService.incrementSlidingCounter(
      'snapshots:listing:not_found:l1',
      1200,
    );
    assert.equal(slideRes, 2);
    assert.equal(evalCalls.length, 2);
    assert.equal(evalCalls[0].ttlArg, '60000');
    assert.equal(evalCalls[1].ttlArg, '1200');

    shouldThrow = true;
    assert.equal(await redisService.incrementWindowCounter('ratelimit:k', 60_000), null);
    assert.equal(await redisService.incrementSlidingCounter('snapshots:k', 1200), null);
  });
});

describe('Empty-string numeric guards & DTO validation bounds', () => {
  it('guards PORT and REDIS_PORT via parsePortEnv so empty/invalid strings fall back instead of 0', () => {
    assert.equal(parsePortEnv(undefined, 3000), 3000);
    assert.equal(parsePortEnv('', 3000), 3000);
    assert.equal(parsePortEnv('   ', 3000), 3000);
    assert.equal(parsePortEnv('0', 3000), 3000);
    assert.equal(parsePortEnv('-1', 3000), 3000);
    assert.equal(parsePortEnv('70000', 3000), 3000);
    assert.equal(parsePortEnv('abc', 3000), 3000);
    assert.equal(parsePortEnv('3000.5', 3000), 3000);
    assert.equal(parsePortEnv(' 8080 ', 3000), 8080);
    assert.equal(parsePortEnv(6380, 6379), 6380);

    const redisService = new RedisService(
      createConfig({ REDIS_HOST: '127.0.0.1', REDIS_PORT: '   ', REDIS_PASSWORD: '' }),
    );
    assert.equal(redisService.isEnabled(), true);
    assert.equal(redisService.client.options.host, '127.0.0.1');
    assert.equal(redisService.client.options.port, 6379);
    redisService.client.disconnect();
  });

  it('treats empty/whitespace minPriceCents & maxPriceCents as undefined and enforces keyword @MaxLength(100)', async () => {
    const emptyPriceDto = plainToInstance(SearchProductsDto, {
      keyword: '自由高达',
      minPriceCents: '',
      maxPriceCents: '   ',
    });
    assert.equal(emptyPriceDto.minPriceCents, undefined);
    assert.equal(emptyPriceDto.maxPriceCents, undefined);
    assert.deepEqual(await validate(emptyPriceDto), []);

    const validPriceDto = plainToInstance(SearchProductsDto, {
      minPriceCents: '0',
      maxPriceCents: ' 25000 ',
    });
    assert.equal(validPriceDto.minPriceCents, 0);
    assert.equal(validPriceDto.maxPriceCents, 25000);
    assert.deepEqual(await validate(validPriceDto), []);

    const invalidPriceDto = plainToInstance(SearchProductsDto, {
      minPriceCents: 'not-a-number',
    });
    const invalidPriceErrors = await validate(invalidPriceDto);
    assert.equal(
      invalidPriceErrors.some((err) => err.property === 'minPriceCents'),
      true,
    );

    const tooLongKeywordDto = plainToInstance(SearchProductsDto, {
      keyword: 'a'.repeat(101),
    });
    const keywordErrors = await validate(tooLongKeywordDto);
    assert.equal(
      keywordErrors.some((err) => err.property === 'keyword'),
      true,
    );
  });

  it('enforces @IsNotEmpty() on productId and @Max(2_147_483_647) on targetCnyPriceCents in CreatePriceAlertDto', async () => {
    const validDto = plainToInstance(CreatePriceAlertDto, {
      productId: 'prod-1',
      targetCnyPriceCents: 2_147_483_647,
    });
    assert.deepEqual(await validate(validDto), []);

    const emptyProductDto = plainToInstance(CreatePriceAlertDto, {
      productId: '',
      targetCnyPriceCents: 10000,
    });
    const emptyProductErrors = await validate(emptyProductDto);
    assert.equal(
      emptyProductErrors.some((err) => err.property === 'productId'),
      true,
    );

    const overflowPriceDto = plainToInstance(CreatePriceAlertDto, {
      productId: 'prod-1',
      targetCnyPriceCents: 2_147_483_648,
    });
    const overflowErrors = await validate(overflowPriceDto);
    assert.equal(
      overflowErrors.some((err) => err.property === 'targetCnyPriceCents'),
      true,
    );
  });

  it('enforces @MaxLength and @Max(2_147_483_647) bounds on ClassifyOffersDto / NormalizedOfferDto', async () => {
    const validPayload = {
      offers: [
        {
          platform: 'TAOBAO',
          externalItemId: 'a'.repeat(128),
          title: 't'.repeat(300),
          shopName: 's'.repeat(150),
          condition: 'NEW',
          currency: 'CNY',
          originalPriceAmount: 2_147_483_647,
          inStock: true,
          jumpType: 'H5_LINK',
          jumpPayload: 'u'.repeat(2048),
          imageUrl: 'i'.repeat(500),
        },
      ],
    };
    const validDto = plainToInstance(ClassifyOffersDto, validPayload);
    assert.deepEqual(await validate(validDto), []);

    const invalidCases = [
      { field: 'externalItemId', value: 'a'.repeat(129) },
      { field: 'title', value: 't'.repeat(301) },
      { field: 'shopName', value: 's'.repeat(151) },
      { field: 'jumpPayload', value: 'u'.repeat(2049) },
      { field: 'imageUrl', value: 'i'.repeat(501) },
      { field: 'originalPriceAmount', value: 2_147_483_648 },
    ];

    for (const { field, value } of invalidCases) {
      const dto = plainToInstance(ClassifyOffersDto, {
        offers: [{ ...validPayload.offers[0], [field]: value }],
      });
      const errors = await validate(dto);
      const nestedProps = errors.flatMap((e) =>
        (e.children ?? []).flatMap((item) => (item.children ?? []).map((c) => c.property)),
      );
      assert.equal(
        nestedProps.includes(field),
        true,
        `expected validation error for NormalizedOfferDto.${field}`,
      );
    }
  });
});
