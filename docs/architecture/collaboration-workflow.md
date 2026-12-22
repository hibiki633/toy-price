# 双模型协作交接板（Antigravity × DeepSeek）

> 目的：让两个模型围绕**同一份仓库事实与测试标准**高效分工，避免并行改代码导致冲突或上下文漂移。

## 1. 角色分工

| 角色 | 职责 |
| :--- | :--- |
| **你（总调度）** | 决定优先级、确认业务规则、对关键决策拍板 |
| **Antigravity（主设计 & 落地）** | 先出结构化技术方案、按最终方案编写/重构代码、补齐单测与集成测试、运行验证并针对审查意见收口 |
| **DeepSeek（审查 & 补充）** | 审查并补充技术方案（边界条件、异常场景、并发/数据一致性风险）、在代码完成后做交叉代码检查（Cross Code Review） |

## 2. 标准 4 步协作流程（固定）

1. **出方案（Antigravity）**：围绕本轮 **1 个小任务**，基于仓库现状输出结构化方案（目标、接口/数据结构、关键规则、边界条件、改动范围与测试计划），写入 `docs/architecture/` 或直接呈现。
2. **审查补充（DeepSeek）**：通过 `scripts/ask-deepseek.mjs`（复杂架构/算法优先 `--model deepseek-reasoner`）将方案与相关上下文文件交给 DeepSeek 审查补充，识别遗漏、风险与边界条件，由 Antigravity 整合修订方案。
3. **执行代码（Antigravity）**：按修订后的方案实现代码与单测/集成测试，严格遵循仓库规范（严格 TypeScript、ESLint、Prettier、NestJS 分层），并跑通 `typecheck` / `lint` / `test`（涉及接口/DB 时加跑 `test:integration`）。
4. **交叉代码检查（DeepSeek → Antigravity 收口）**：代码完成后，将新增/变更文件或 `git diff` 交给 DeepSeek 做交叉 Code Review（按 P0/P1/P2 分级定位真实漏洞、边界漏网、并发/幂等隐患），Antigravity 对有价值的问题定向修复并重跑验证。

## 3. 共同约束（给两边都适用）

- **单写入者原则**：同一时间只有 Antigravity 修改仓库文件。
- **金额规范**：人民币统一使用整数“分”（`cnyPriceCents`），禁止浮点直接比较金额。
- **容错规范**：外部平台 API 失败或返回异常时优雅降级，不阻塞其他平台或主流程。
- **验收标准**：每次变更必须通过 `npm run build`、`npm run lint`、`npm test`（涉及接口/DB 时加跑 `npm run test:integration`）。

## 4. 推荐任务队列

- [x] 淘宝/拼多多真实 API 适配器（MD5 签名、字段映射、容错降级）
- [x] 定时价格快照模块（分布式防重入锁、幂等写入 `PriceSnapshot`、status/run 接口）
- [x] 淘宝/拼多多商品标题清洗与异常报价过滤（DeepSeek 出方案 → Antigravity 落地 → DeepSeek Code Review → 定向修复与单测）
- [x] 降价提醒触发器与防打扰冷却策略（`deepseek-reasoner` 出方案 → CAS 抢占 + 单用户限流 + 通知端口抽象 → 单测）
- [x] 外部商品报价自动归类匹配（`deepseek-reasoner` 设计 → 纯函数匹配引擎 + L4 `OfferClassifyService` + DeepSeek Code Review P0/P1 修复 → 单测）
- [x] `offer-matcher` v2 软权重重构（Antigravity 出方案 → `deepseek-reasoner` 审查补充 → 执行代码与单测 → DeepSeek 交叉检查收口）
- [x] `PriceAlert.lastNotifiedPriceCents` 迁移与微信订阅消息 Adapter（Antigravity 出方案 → `deepseek-reasoner` 审查补充 → `db:push` + `WechatSubscribeNotifier` → DeepSeek 交叉检查收口）
- [ ] **下一轮（建议）**：真实凭据联调（淘宝/拼多多 API & 微信订阅消息模板 ID）与小程序前端订阅授权引导

## 5. 当前任务交接区

- **任务名称**：`PriceAlert.lastNotifiedPriceCents` 迁移与微信订阅消息 Adapter（已完成）
- **涉及代码**：
  - `database/prisma/schema.prisma`
  - `.env.example`
  - `apps/backend/src/alerts/price-alert-notifier.interface.ts`
  - `apps/backend/src/alerts/wechat-subscribe.notifier.ts`
  - `apps/backend/src/alerts/price-alerts.service.ts`
  - `apps/backend/src/alerts/price-alerts.module.ts`
  - `apps/backend/test/price-alerts.test.mjs`
  - `apps/backend/test/wechat-subscribe.notifier.test.mjs`
- **设计稿**：`docs/architecture/price-alert-wechat-migration.md`
- **状态**：已同步 MySQL、生成 Prisma Client，并通过全部单测与集成测试验证
