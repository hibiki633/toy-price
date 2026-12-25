import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException } from '@nestjs/common';
import { AdminTokenGuard } from '../dist/common/admin-token.guard.js';

function createConfig(values = {}) {
  return {
    get(key, defaultValue) {
      return key in values ? values[key] : defaultValue;
    },
  };
}

function createExecutionContext(headers = {}) {
  return {
    switchToHttp() {
      return {
        getRequest() {
          return { headers };
        },
      };
    },
  };
}

describe('AdminTokenGuard', () => {
  it('allows request when SNAPSHOT_ADMIN_TOKEN is configured and header matches', () => {
    const guard = new AdminTokenGuard(
      createConfig({
        SNAPSHOT_ADMIN_TOKEN: 'secret-token-123',
        NODE_ENV: 'production',
      }),
    );

    const allowed = guard.canActivate(
      createExecutionContext({ 'x-admin-token': 'secret-token-123' }),
    );
    assert.equal(allowed, true);
  });

  it('rejects request when SNAPSHOT_ADMIN_TOKEN is configured and header is missing or mismatched', () => {
    const guard = new AdminTokenGuard(
      createConfig({
        SNAPSHOT_ADMIN_TOKEN: 'secret-token-123',
        NODE_ENV: 'development',
      }),
    );

    assert.throws(
      () => guard.canActivate(createExecutionContext({})),
      (err) => err instanceof ForbiddenException,
    );
    assert.throws(
      () => guard.canActivate(createExecutionContext({ 'x-admin-token': 'wrong' })),
      (err) => err instanceof ForbiddenException,
    );
    assert.throws(
      () => guard.canActivate(createExecutionContext({ 'x-admin-token': 'secret-token-124' })),
      (err) => err instanceof ForbiddenException,
    );
    assert.throws(
      () =>
        guard.canActivate(
          createExecutionContext({ 'x-admin-token': ['secret-token-123', 'extra'] }),
        ),
      (err) => err instanceof ForbiddenException,
    );
  });

  it('rejects request in non-production environment by default when SNAPSHOT_ADMIN_TOKEN is not configured', () => {
    const guard = new AdminTokenGuard(
      createConfig({
        SNAPSHOT_ADMIN_TOKEN: '',
        NODE_ENV: 'development',
      }),
    );

    assert.throws(
      () => guard.canActivate(createExecutionContext({})),
      (err) => err instanceof ForbiddenException,
    );
  });

  it('allows request in non-production when SNAPSHOT_ADMIN_TOKEN is unset and ADMIN_ALLOW_ANONYMOUS_DEV=true', () => {
    const guard = new AdminTokenGuard(
      createConfig({
        SNAPSHOT_ADMIN_TOKEN: '   ',
        NODE_ENV: 'development',
        ADMIN_ALLOW_ANONYMOUS_DEV: 'true',
      }),
    );

    const allowed = guard.canActivate(createExecutionContext({}));
    assert.equal(allowed, true);
  });

  it('still enforces SNAPSHOT_ADMIN_TOKEN when configured even if ADMIN_ALLOW_ANONYMOUS_DEV=true', () => {
    const guard = new AdminTokenGuard(
      createConfig({
        SNAPSHOT_ADMIN_TOKEN: 'secret-token-123',
        NODE_ENV: 'development',
        ADMIN_ALLOW_ANONYMOUS_DEV: 'true',
      }),
    );

    assert.throws(
      () => guard.canActivate(createExecutionContext({})),
      (err) => err instanceof ForbiddenException,
    );
    assert.equal(
      guard.canActivate(createExecutionContext({ 'x-admin-token': 'secret-token-123' })),
      true,
    );
  });

  it('rejects request in production environment when SNAPSHOT_ADMIN_TOKEN is not configured even if ADMIN_ALLOW_ANONYMOUS_DEV=true', () => {
    const guard = new AdminTokenGuard(
      createConfig({
        SNAPSHOT_ADMIN_TOKEN: '   ',
        NODE_ENV: 'production',
        ADMIN_ALLOW_ANONYMOUS_DEV: 'true',
      }),
    );

    assert.throws(
      () => guard.canActivate(createExecutionContext({})),
      (err) => err instanceof ForbiddenException,
    );
  });
});
