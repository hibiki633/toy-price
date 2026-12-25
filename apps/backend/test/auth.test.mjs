import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { URL } from 'node:url';
import {
  BadGatewayException,
  InternalServerErrorException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { resolveJwtSecret } from '../dist/auth/auth.module.js';
import { AuthService } from '../dist/auth/auth.service.js';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

describe('resolveJwtSecret production guard', () => {
  it('rejects empty, placeholder, dev-default, and short JWT_SECRET values in production', () => {
    const invalidCases = [
      { NODE_ENV: 'production' },
      { NODE_ENV: 'production', JWT_SECRET: '' },
      { NODE_ENV: '  PRODUCTION  ', JWT_SECRET: '   ' },
      { NODE_ENV: 'production', JWT_SECRET: 'CHANGE_ME_IN_PRODUCTION' },
      {
        NODE_ENV: 'production',
        JWT_SECRET: 'CHANGE_ME_123456789012345678901234567890',
      },
      {
        NODE_ENV: 'production',
        JWT_SECRET: 'toy-price-dev-jwt-secret-change-me',
      },
      {
        NODE_ENV: 'production',
        JWT_SECRET: 'toy-price-dev-jwt-secret-custom-0123456789',
      },
      { NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(31) },
      { NODE_ENV: 'production', JWT_SECRET: `  ${'a'.repeat(31)}  ` },
    ];

    for (const env of invalidCases) {
      assert.throws(() => resolveJwtSecret(createConfig(env)), /JWT_SECRET/);
    }
  });

  it('accepts strong >= 32-char JWT_SECRET in production and trims surrounding whitespace', () => {
    const strongSecret = 'p9X!kL2#mQ8$vR4@zT6^wB1&nH5*cJ9%eF3';
    assert.equal(
      resolveJwtSecret(
        createConfig({
          NODE_ENV: ' PRODUCTION ',
          JWT_SECRET: `  ${strongSecret}  `,
        }),
      ),
      strongSecret,
    );
  });

  it('rejects omitted/blank JWT_SECRET in non-production unless AUTH_DEV_FALLBACK=true is explicitly set', () => {
    assert.throws(() => resolveJwtSecret(createConfig({ NODE_ENV: 'development' })), /JWT_SECRET/);
    assert.throws(
      () => resolveJwtSecret(createConfig({ NODE_ENV: 'development', JWT_SECRET: '   ' })),
      /JWT_SECRET/,
    );
    assert.throws(
      () =>
        resolveJwtSecret(
          createConfig({ NODE_ENV: 'development', JWT_SECRET: '', AUTH_DEV_FALLBACK: 'false' }),
        ),
      /JWT_SECRET/,
    );
    // production 环境即使显式设置 AUTH_DEV_FALLBACK=true 也必须拒绝空密钥
    assert.throws(
      () =>
        resolveJwtSecret(
          createConfig({ NODE_ENV: 'production', JWT_SECRET: '', AUTH_DEV_FALLBACK: 'true' }),
        ),
      /JWT_SECRET/,
    );

    assert.equal(
      resolveJwtSecret(createConfig({ NODE_ENV: 'development', AUTH_DEV_FALLBACK: 'true' })),
      'toy-price-dev-jwt-secret-change-me',
    );
    assert.equal(
      resolveJwtSecret(
        createConfig({ NODE_ENV: 'development', JWT_SECRET: '   ', AUTH_DEV_FALLBACK: 'true' }),
      ),
      'toy-price-dev-jwt-secret-change-me',
    );
    assert.equal(
      resolveJwtSecret(createConfig({ NODE_ENV: 'development', JWT_SECRET: '  local-secret  ' })),
      'local-secret',
    );
  });
});

describe('AuthService WeChat jscode2session error handling & env normalization', () => {
  function createAuthService(configValues = {}) {
    const upsertedUsers = [];
    const prisma = {
      user: {
        async upsert(args) {
          upsertedUsers.push(args);
          return {
            id: 'user-1',
            openId: args.where.openId,
            nickname: '玩具玩家',
            avatarUrl: null,
          };
        },
      },
    };
    const jwtService = {
      async signAsync(payload) {
        return `jwt:${payload.sub}:${payload.openId}`;
      },
    };
    const service = new AuthService(prisma, jwtService, createConfig(configValues));
    const warnings = [];
    service.logger.warn = (msg) => warnings.push(String(msg));
    return { service, warnings, upsertedUsers };
  }

  it('throws ServiceUnavailableException on fetch timeout and sanitizes secret from logs', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (url) => {
      const err = new Error(`request timeout for ${String(url)}`);
      err.name = 'TimeoutError';
      throw err;
    };

    const { service, warnings } = createAuthService({
      NODE_ENV: 'production',
      WECHAT_APP_ID: '  wx-app-123  ',
      WECHAT_APP_SECRET: '  super-secret-wechat-key  ',
    });

    await assert.rejects(() => service.loginWithWechatCode('code-1'), ServiceUnavailableException);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].includes('super-secret-wechat-key'), false);
    assert.equal(warnings[0].includes('[REDACTED]'), true);
  });

  it('throws BadGatewayException on network error, non-2xx HTTP status, and invalid JSON', async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    const { service, warnings } = createAuthService({
      NODE_ENV: 'production',
      WECHAT_APP_ID: 'wx-app-123',
      WECHAT_APP_SECRET: 'super-secret-wechat-key',
    });

    globalThis.fetch = async () => {
      throw new Error('fetch failed: secret=super-secret-wechat-key ECONNRESET');
    };
    await assert.rejects(() => service.loginWithWechatCode('code-net'), BadGatewayException);

    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      async json() {
        return {};
      },
    });
    await assert.rejects(() => service.loginWithWechatCode('code-502'), BadGatewayException);

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        throw new SyntaxError('Unexpected token < in JSON at position 0');
      },
    });
    await assert.rejects(() => service.loginWithWechatCode('code-bad-json'), BadGatewayException);

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return null;
      },
    });
    await assert.rejects(() => service.loginWithWechatCode('code-null-json'), BadGatewayException);

    assert.equal(warnings.length, 4);
    assert.equal(
      warnings.some((line) => line.includes('super-secret-wechat-key')),
      false,
    );
  });

  it('normalizes trimmed WeChat credentials and NODE_ENV and preserves 401 on WeChat errcode', async (t) => {
    const requestedUrls = [];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      return {
        ok: true,
        status: 200,
        async json() {
          return { errcode: 40029, errmsg: 'invalid code' };
        },
      };
    };

    const { service: errService } = createAuthService({
      NODE_ENV: ' PRODUCTION ',
      WECHAT_APP_ID: '  wx-trimmed-id  ',
      WECHAT_APP_SECRET: '  wx-trimmed-secret  ',
    });
    await assert.rejects(() => errService.loginWithWechatCode('bad-code'), UnauthorizedException);
    assert.equal(requestedUrls.length, 1);
    const parsedUrl = new URL(requestedUrls[0]);
    assert.equal(parsedUrl.searchParams.get('appid'), 'wx-trimmed-id');
    assert.equal(parsedUrl.searchParams.get('secret'), 'wx-trimmed-secret');

    // 生产环境空白凭据在 trim 后应按未配置处理并抛出 500
    const { service: prodMissingService } = createAuthService({
      NODE_ENV: '  PRODUCTION  ',
      WECHAT_APP_ID: '   ',
      WECHAT_APP_SECRET: '   ',
      AUTH_DEV_FALLBACK: 'true',
    });
    await assert.rejects(
      () => prodMissingService.loginWithWechatCode('code-prod-missing'),
      InternalServerErrorException,
    );
  });

  it('rejects dev_${code} login fallback in non-production by default and allows it only when AUTH_DEV_FALLBACK=true', async () => {
    const { service: defaultDenyService } = createAuthService({
      NODE_ENV: 'development',
      WECHAT_APP_ID: '',
      WECHAT_APP_SECRET: '',
    });
    await assert.rejects(
      () => defaultDenyService.loginWithWechatCode('wx-code-1'),
      InternalServerErrorException,
    );

    const { service: explicitFalseService } = createAuthService({
      NODE_ENV: 'development',
      AUTH_DEV_FALLBACK: 'false',
    });
    await assert.rejects(
      () => explicitFalseService.loginWithWechatCode('wx-code-2'),
      InternalServerErrorException,
    );

    const {
      service: devAllowedService,
      upsertedUsers,
      warnings,
    } = createAuthService({
      NODE_ENV: 'development',
      AUTH_DEV_FALLBACK: 'true',
    });
    const loginRes = await devAllowedService.loginWithWechatCode('wx-code-3');
    assert.equal(loginRes.accessToken, 'jwt:user-1:dev_wx-code-3');
    assert.equal(upsertedUsers.length, 1);
    assert.equal(upsertedUsers[0].where.openId, 'dev_wx-code-3');
    assert.equal(warnings.length, 1);
  });
});
