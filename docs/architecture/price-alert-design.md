# 降价提醒触发器设计方案（toy-price）

## 0. 总体流程

`SnapshotsService.runScheduledSync()` 末尾发布内部事件 `snapshot.run.completed { runId, finishedAt }`，由 `PriceAlertEvaluator` 订阅（`@OnEvent` 或直接调用，二者不要都接，避免重复评估）。评估流程按 `runId` 读取快照，确保同一批数据完整一致；不读取尚未写完的数据：

```
for alert in 分页(PriceAlert where enabled=true, cursor by id, size 500):
    price = 本次 run 中该 productId 的「有货最低价」   // 无则跳过
    decision = decide(alert, price, basePrice, now)
    if !decision.notify: continue
    if 乐观锁抢占失败: continue          // 另一实例已处理
    发送通知 -> 失败则写入 outbox
```

依赖注入 `Clock`（`now()`），便于单元测试控制时间。

---

## 1. 触发条件

**输入**：`currentLowestInStockCnyPrice`（本次 run 中 `inStock=true` 且价格非空的最小值）。

| 规则 | 说明 |
|---|---|
| 只取有货报价 | `inStock = false` 的报价不参与 `MIN`；因此当“缺货报价最低但比目标价还低”时，不会触发 |
| 无有货报价 | 跳过，不改动任何状态 |
| 触发阈值 | `currentLowest <= targetCnyPriceCents`（`<=`，取等号也触发，避免差 1 分永远不触发） |
| 前置校验 | `enabled = true`、`targetCnyPriceCents > 0`、用户状态正常（若 User 有停用状态） |
| 是否要求创新低 | 默认**不要求**（只要低于目标价，冷却结束后可再次提醒）；该规则由冷却策略限制 |
| 币种 | 比较均在 `CnyCents` 上，快照层已完成汇率换算并保存，触发器不做换算 |

评估入口以 `runId` 为准做批量查询（一次查完本 run 所有 `productId` 的最低价聚合），避免对每个 alert 单独查询。

---

## 2. 防打扰冷却策略

配置（`PRICE_ALERT_CONFIG`，可被环境变量覆盖）：

| 配置 | 默认值 |
|---|---|
| `cooldownMs`（普通冷却） | 24h |
| `hardMinIntervalMs`（硬间隔下限） | 1h |
| `dropBypassRatio`（穿透降幅） | 0.10（10%） |
| `perUserPerRunMax`（单人单轮最多提醒数） | 1 |

**基准价 `basePrice`**：上次通知时刻的有货最低价。落地建议在 `PriceAlert` 上加一列 `lastNotifiedPriceCents Int?`（一条轻量 migration）；若暂不加列，可退化为按 `lastNotifiedAt` 时间点回溯快照查当时有货最低价（精度较差，且快照清理后不可用，不推荐长期依赖）。

判定顺序：

1. `lastNotifiedAt IS NULL` → 首次提醒，放行。
2. `now - lastNotifiedAt >= cooldownMs` → 放行（冷却结束，重复提醒）。
3. 仍在冷却内：
   - `now - lastNotifiedAt < hardMinIntervalMs` → **拒绝**（硬间隔，防止短时间内连续大促频繁提醒）。
   - `basePrice != null && currentLowest <= floor(basePrice * (1 - dropBypassRatio))` → **放行（穿透冷却）**，理由记为 `big_drop`。
   - 否则拒绝（价格持平或小幅下跌，理由 `cooldown`、`flat`）。
4. 冷却内“回升后再跌破”：若 `currentLowest >= basePrice`（没有比上次更低）→ 拒绝（`not_lower_than_last`），避免同一价位反复提醒。
5. 单用户单轮通知数量限制：同一 run 内同一 `userId` 命中多个 alert 时，按 `discountPercent` 降序只发 `perUserPerRunMax` 条，其余跳过且**不写 `lastNotifiedAt`**（下轮仍可发）。

> 穿透（3.3）不是无条件放行：必须同时满足硬间隔，且降幅达到阈值，才可越过 24h 冷却。

---

## 3. 通知发送接口抽象

Port/Adapter，触发器只依赖接口：

```ts
// 建议结构
PriceAlertNotifierPort {
  readonly channel: NotificationChannel
  send(payload: PriceAlertNotification): Promise<NotifyResult>
}

type PriceAlertNotification = {
  alertId: number; userId: number; productId: number
  productTitle: string; currentPriceCents: number; targetPriceCents: number
  dropPercentFromBase?: number
  reason: 'first_hit' | 'cooldown_passed' | 'big_drop'
  dedupeKey: string   // `${alertId}:${runId}`，下游幂等键
  occurredAt: Date
}

type NotifyResult = { ok: boolean; messageId?: string; errorCode?: 'NO_QUOTA'|'NO_SUBSCRIPTION'|'USER_BLOCKED'|'TIMEOUT'|string }
```

- 注入 `NOTIFIER` 多重绑定（`useFactory` 返回数组，或多 provider 注入 `PriceAlertNotifierPort[]`）；`NotificationDispatcher` 按 `channel` 路由或顺序执行。
- 默认实现 `LogPriceAlertNotifier`（`Logger.log` 结构化输出 payload + dedupeKey），业务默认 `channel = 'log'`。
- 预留 `WeChatSubscribeNotifier`：微信订阅消息属于**一次性授权**，无 quota、用户拒收都会失败，因此：
  - 失败结果写入 `NotificationOutbox`（或通知日志表），由补偿任务重试、降级到日志；
  - 不要把“发送成功”当作 `lastNotifiedAt` 的条件（见 §4）；
  - `dedupeKey` 贯穿到下游，保证重试不重复推送。
- 超时保护：`send` 外层 `Promise.race` + 5s 超时，避免慢通道阻塞整轮评估。
- 扩展点：第三方推送、App 推送时，只需新增 Adapter，并在配置中把用户偏好的 channel 指向该实现；`reason` 字段可让模板区分“首次达标”“降价”等文案。

---

## 4. 数据库并发 / 幂等更新 `lastNotifiedAt`

核心：**先抢占，后发送**（at-most-once 推送语义），用乐观锁 CAS 保证同一 `PriceAlert` 在同一时刻只有一个实例能成功抢占。

读取阶段保存 `expectedLastNotifiedAt = alert.lastNotifiedAt`，抢占语句即 `Prisma.updateMany`：

```ts
const claimed = await prisma.priceAlert.updateMany({
  where: {
    id: alert.id,
    enabled: true,
    lastNotifiedAt: expectedLastNotifiedAt,   // null 时即 IS NULL
  },
  data: {
    lastNotifiedAt: now,
    lastNotifiedPriceCents: currentLowest,    // 可选列
  },
})
if (claimed.count !== 1) return false          // 被其他实例/其他线索抢先，放弃发送
```

要点：
- **单条 `UPDATE`（MySQL 行锁）即可完成原子判断**，不需要显式事务，更不需要 Redis 分布式锁；多实例部署天然安全。
- `lastNotifiedAt` 的列类型必须是 `DATETIME(3)`（Prisma 默认精度即可，但迁移时需确认未被改成 `DATETIME(0)`，否则毫秒被截断，导致 CAS 永远不匹配、重复推送）。
- 一旦 `count === 1` 成功，即视为“本轮已通知”，后续发送失败**不回滚** `lastNotifiedAt`（避免发送失败导致无限重试刷屏）；失败记录写入 outbox 单独补偿，补偿成功不再改动 `lastNotifiedAt`。
- 数据库时间统一来自 `Clock.now()` 并同时写入 `data`，避免 `NOW()` 与应用时间时区、精度不一致导致 CAS 失败。
- 评估写路径限制：一次 `run` 对同一个 `alert.id` 只评估一次（按 `productId` 分组聚合输入），从源头避免同轮双触发。
- 批量优化：先批量 `SELECT` 快照最低价，再对命中候选批量 `updateMany`（逐条 CAS）；命中候选通常很少，逐条即可。
- 可观测：抢占失败、被冷却拒绝都记录统计指标（`alert_eval_total{result}`），便于验证策略有效性。

---

## 5. 六个核心测试边界样例

| # | 场景 | 输入 | 期望 |
|---|---|---|---|
| 1 | 阈值边界（含相等） | `target=10000`，有货最低 `10000` → 触发；`10001` → 不触发 | 严格 `<=`，均满足 |
| 2 | 缺货不触发 | 有货最低 `12000`，缺货报价 `8000`，`target=10000` | 不触发；且 `lastNotifiedAt` 不变 |
| 3 | 冷却内重复命中 | `lastNotifiedAt = now - 2h`，`basePrice=9000`，当前 `9000`，`target=10000` | 拒绝（`cooldown`），不发送 |
| 4 | 冷却内大幅下跌穿透 | `lastNotifiedAt = now - 3h`，`basePrice=9000`，当前 `8000`（降幅 11%），`target=10000` | 穿透触发，`reason='big_drop'`；若间隔仅 20min 则即使降幅达标也拒绝（硬间隔） |
| 5 | 并发幂等 | 两个实例同时评估同一 alert（`lastNotifiedAt` 均读到同一旧值），`now` 相同 | CAS 只有一个 `count=1`，通知只发送 1 条；另一实例静默返回 |
| 6 | 关闭/非目标价与时间点边界 | `enabled=false` 且低于目标价 → 不触发；`lastNotifiedAt = now - cooldownMs` 恰好等于边界 → 允许（冷却已结束），`cooldownMs - 1ms` → 拒绝 | 边界方向明确、可复现（依赖注入 `Clock`） |

可选补充用例：通知 `send` 抛超时 → `lastNotifiedAt` 已被占用、进入 outbox、下一轮不重复发；单用户两产品同时降价 → 只发降幅最大的一条，另一条 `lastNotifiedAt` 保持原值。

---

## 6. 实施顺序建议

1. `PriceAlert` 加可选列 `lastNotifiedPriceCents`（nullable，向后兼容）+ 评估所需的查询索引（`enabled`, `productId` 及快照的 `(runId, productId, inStock, priceCnyCents)`）。
2. 定义 `PriceAlertNotifierPort` + `LogPriceAlertNotifier`，接入 Dispatcher。
3. 实现 `PriceAlertEvaluator`（决策纯函数 `decide()` 与持久化分离，便于测试）+ CAS 抢占。
4. 快照任务末尾发布事件接入；后续再加 outbox 补偿与微信订阅消息 Adapter。
