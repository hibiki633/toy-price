# PriceAlert.lastNotifiedPriceCents 迁移与微信订阅消息 Adapter 方案

> 协作流程：**Antigravity 出方案 → DeepSeek 审查补充 → Antigravity 执行代码 → DeepSeek 交叉代码检查**。

## 1. 目标

1. 为 `PriceAlert` 表增加可空列 `lastNotifiedPriceCents Int?`，打通 `decidePriceAlert()` 中已预留的 **10% 大幅降价穿透冷却（`big_drop`）** 逻辑。
2. 实现 `WechatSubscribeNotifier`（实现 `PriceAlertNotifier` 端口），在配置微信凭据与模板 ID 后通过小程序订阅消息 API 推送降价提醒；未配置时优雅降级为 `LogPriceAlertNotifier`。

## 2. 数据库变更（Additive，零破坏）

```prisma
model PriceAlert {
  id                     String     @id @default(cuid())
  userId                 String
  user                   User       @relation(fields: [userId], references: [id], onDelete: Cascade)
  productId              String
  product                ToyProduct @relation(fields: [productId], references: [id], onDelete: Cascade)
  targetCnyPriceCents    Int
  enabled                Boolean    @default(true)
  lastNotifiedAt         DateTime?
  lastNotifiedPriceCents Int?
  createdAt              DateTime   @default(now())
  updatedAt              DateTime   @updatedAt

  @@unique([userId, productId])
}
```

- 迁移命令：`npm run db:push && npm run db:generate`（仓库当前使用 `db push` 管理 schema）。
- 兼容性：新增列可空，旧记录 `lastNotifiedPriceCents = NULL` 时自动退化为普通 24h 冷却，不影响既有提醒逻辑。

## 3. 降价提醒服务联动（`PriceAlertsService`）

- `prisma.priceAlert.findMany` 增加：
  - 标量字段自动返回 `lastNotifiedPriceCents`
  - `user: { select: { openId: true } }`
- `decidePriceAlert` 入参补传 `lastNotifiedPriceCents: alert.lastNotifiedPriceCents`。
- CAS 乐观锁抢占 `updateMany` 同步原子写入：
  ```ts
  data: {
    lastNotifiedAt: now,
    lastNotifiedPriceCents: candidate.currentLowest,
  }
  ```
- `PriceAlertNotification` 增加可选字段 `recipientOpenId?: string`，由 `PriceAlertsService` 填入 `alert.user.openId`。

## 4. 微信订阅消息 Adapter（`WechatSubscribeNotifier`）

- 新增文件：`apps/backend/src/alerts/wechat-subscribe.notifier.ts`。
- 环境变量（全部可选，同步更新 `.env.example`）：
  - `WECHAT_APP_ID` / `WECHAT_APP_SECRET`（复用 auth 已有变量）
  - `WECHAT_SUBSCRIBE_TEMPLATE_ID`（订阅消息模板 ID）
  - `WECHAT_SUBSCRIBE_PAGE_TEMPLATE`（默认 `pages/detail/detail?id={productId}`）
  - `WECHAT_MINIPROGRAM_STATE`（`developer` | `trial` | `formal`，未配时非生产默认 `trial`，生产默认 `formal`）
  - `WECHAT_API_URL`（默认 `https://api.weixin.qq.com`）
  - `WECHAT_TIMEOUT_MS`（默认 `5000`）
- **降级规则**：
  - 未完整配置 `WECHAT_APP_ID` + `WECHAT_APP_SECRET` + `WECHAT_SUBSCRIBE_TEMPLATE_ID` 时，直接委托 `LogPriceAlertNotifier`。
  - 缺少 `recipientOpenId` 时返回 `{ ok: false, errorCode: 'MISSING_OPEN_ID' }`，不抛异常。
  - 非生产环境下 `openId` 以 `dev_` 开头时跳过真实 HTTP 请求，记录日志并返回 `{ ok: true, messageId: 'dev_skip:...' }`。
- **`access_token` 缓存与刷新**：
  - 使用 `RedisService` 缓存 key `wechat:access_token`，TTL = `max(60, expires_in - 300)`；Redis 不可用时退化为进程内内存缓存。
  - 若 `subscribe/send` 返回 `errcode === 40001` 或 `42001`，清除缓存并**最多重试 1 次**。
- **模板字段映射**（遵循微信小程序订阅消息 `thing` / `amount` / `time` 格式限制）：
  - `thing1`: 商品名称（截断至 20 个字符以内）
  - `amount2`: 当前最低价（如 `199.00元`，由整数分换算，无浮点比较）
  - `amount3`: 目标价（如 `210.00元`）
  - `thing4`: 提醒原因（`首次达到目标价` / `已过冷却再次提醒` / `大幅降价突破提醒`）
  - `time5`: `YYYY-MM-DD HH:mm`（UTC+8）
- **错误处理**：
  - `errcode === 43101`（用户未订阅/已拒绝）：返回 `{ ok: false, errorCode: '43101' }`，不重试。
  - 其他 HTTP/超时/业务错误：记录警告日志，返回 `{ ok: false, errorCode }`，不抛出导致批次中断。

## 5. 改动范围与测试计划

- `database/prisma/schema.prisma`：新增 `PriceAlert.lastNotifiedPriceCents Int?`
- `.env.example`：补充微信订阅消息可选环境变量
- `apps/backend/src/alerts/price-alert-notifier.interface.ts`：`PriceAlertNotification` 补 `recipientOpenId?: string`
- `apps/backend/src/alerts/wechat-subscribe.notifier.ts`：新建微信订阅消息 Adapter
- `apps/backend/src/alerts/price-alerts.service.ts`：传入 `lastNotifiedPriceCents`、`recipientOpenId` 并原子更新 `lastNotifiedPriceCents`
- `apps/backend/src/alerts/price-alerts.module.ts`：切换 `PRICE_ALERT_NOTIFIER` 为 `WechatSubscribeNotifier`（内部未配置时自动降级 `LogPriceAlertNotifier`）
- `apps/backend/test/price-alerts.test.mjs`：补充 `lastNotifiedPriceCents` 穿透冷却回归测试（CAS 写回、10% 大幅降价穿透）
- `apps/backend/test/wechat-subscribe.notifier.test.mjs`：单测覆盖未配置降级、`dev_` 跳过、token 缓存复用、`40001` 自动刷新重试 1 次、`43101` 不重试、商品名称 20 字符截断与金额格式化
- 验证命令：`npm run db:push`、`npm run db:generate`、`npm run typecheck`、`npm run lint`、`npm test`、`npm run test:integration`
