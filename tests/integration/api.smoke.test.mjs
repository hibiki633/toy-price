import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { PrismaClient } from '@prisma/client';

const TEST_PORT = '3100';
const BASE_URL = `http://127.0.0.1:${TEST_PORT}/api/v1`;
const TEST_CODE = 'integration_test_code_001';
let serverProc;
let prisma;
let accessToken;
let testUserId;

async function waitForServer(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) return;
    } catch {
      // 等待服务就绪
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('Backend server did not become ready in time');
}

describe('Toy Price API integration', () => {
  before(async () => {
    prisma = new PrismaClient();
    serverProc = spawn(process.execPath, ['apps/backend/dist/main.js'], {
      stdio: 'ignore',
      env: { ...process.env, PORT: TEST_PORT },
    });
    await waitForServer();
  });

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill();
    }
    if (prisma && testUserId) {
      await prisma.priceAlert.deleteMany({ where: { userId: testUserId } });
      await prisma.favorite.deleteMany({ where: { userId: testUserId } });
      await prisma.user.deleteMany({ where: { id: testUserId } });
      await prisma.$disconnect();
    }
  });

  it('returns healthy status with redis connected', async () => {
    const res = await fetch(`${BASE_URL}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.code, 0);
    assert.equal(body.data.status, 'ok');
    assert.equal(body.data.redis, true);
  });

  it('rejects unauthenticated access to /me endpoints', async () => {
    const res = await fetch(`${BASE_URL}/me/favorites`);
    assert.equal(res.status, 401);
  });

  it('authenticates via wechat-login and issues JWT', async () => {
    const res = await fetch(`${BASE_URL}/auth/wechat-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: TEST_CODE }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.code, 0);
    assert.ok(body.data.accessToken);
    assert.ok(body.data.user.id);
    accessToken = body.data.accessToken;
    testUserId = body.data.user.id;
  });

  it('searches products by category and fetches detail', async () => {
    const listRes = await fetch(`${BASE_URL}/products?category=GUNDAM&sort=PRICE_ASC`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.code, 0);
    assert.ok(listBody.data.items.length >= 1);

    const firstId = listBody.data.items[0].id;
    const detailRes = await fetch(`${BASE_URL}/products/${firstId}`);
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.equal(detailBody.code, 0);
    assert.ok(detailBody.data.offers.length >= 1);
    assert.ok(detailBody.data.priceHistory.length >= 1);
  });

  it('manages favorites and price alerts lifecycle with Bearer JWT', async () => {
    const listRes = await fetch(`${BASE_URL}/products?page=1&pageSize=1`);
    const listBody = await listRes.json();
    const productId = listBody.data.items[0].id;
    const headers = {
      'content-type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    };

    const favAdd = await fetch(`${BASE_URL}/me/favorites/${productId}`, {
      method: 'POST',
      headers,
    });
    assert.equal(favAdd.status, 201);

    const favList = await (await fetch(`${BASE_URL}/me/favorites`, { headers })).json();
    assert.ok(favList.data.some((item) => item.id === productId));

    const alertRes = await fetch(`${BASE_URL}/me/price-alerts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ productId, targetCnyPriceCents: 10000 }),
    });
    assert.equal(alertRes.status, 201);
    const alertBody = await alertRes.json();
    const alertId = alertBody.data.id;

    const alertDel = await fetch(`${BASE_URL}/me/price-alerts/${alertId}`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(alertDel.status, 200);

    const favDel = await fetch(`${BASE_URL}/me/favorites/${productId}`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(favDel.status, 200);
  });

  it('reports snapshot status and runs idempotent daily snapshot sync', async () => {
    const statusRes = await fetch(`${BASE_URL}/snapshots/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.code, 0);
    assert.equal(Array.isArray(statusBody.data.adapters), true);
    assert.equal(statusBody.data.adapters.length, 2);
    assert.equal(typeof statusBody.data.enabled, 'boolean');

    const runRes = await fetch(`${BASE_URL}/snapshots/run`, {
      method: 'POST',
    });
    assert.equal(runRes.status, 201);
    const runBody = await runRes.json();
    assert.equal(runBody.code, 0);
    assert.equal(runBody.data.skipped, false);
    assert.match(runBody.data.snapshotDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(runBody.data.snapshotsUpserted >= 0);
    assert.equal(runBody.data.errors, 0);

    const statusAfterRes = await fetch(`${BASE_URL}/snapshots/status`);
    const statusAfterBody = await statusAfterRes.json();
    assert.equal(statusAfterBody.data.lastRun?.snapshotDate, runBody.data.snapshotDate);
  });
});
