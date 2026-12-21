import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { PrismaClient } from '@prisma/client';

const BASE_URL = 'http://127.0.0.1:3000/api/v1';
const TEST_USER_OPEN_ID = 'integration-test-openid';
let serverProc;
let prisma;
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
    const user = await prisma.user.upsert({
      where: { openId: TEST_USER_OPEN_ID },
      update: {},
      create: {
        openId: TEST_USER_OPEN_ID,
        nickname: '集成测试用户',
      },
    });
    testUserId = user.id;

    serverProc = spawn(process.execPath, ['apps/backend/dist/main.js'], {
      stdio: 'ignore',
      env: process.env,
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

  it('manages favorites and price alerts lifecycle', async () => {
    const listRes = await fetch(`${BASE_URL}/products?page=1&pageSize=1`);
    const listBody = await listRes.json();
    const productId = listBody.data.items[0].id;
    const headers = {
      'content-type': 'application/json',
      'x-user-id': testUserId,
    };

    // 添加收藏
    const favAdd = await fetch(`${BASE_URL}/me/favorites/${productId}`, {
      method: 'POST',
      headers,
    });
    assert.equal(favAdd.status, 201);

    const favList = await (await fetch(`${BASE_URL}/me/favorites`, { headers })).json();
    assert.ok(favList.data.some((item) => item.id === productId));

    // 创建降价提醒
    const alertRes = await fetch(`${BASE_URL}/me/price-alerts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ productId, targetCnyPriceCents: 10000 }),
    });
    assert.equal(alertRes.status, 201);
    const alertBody = await alertRes.json();
    const alertId = alertBody.data.id;

    // 删除降价提醒与收藏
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
});
