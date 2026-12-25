# 微信云托管过渡部署指引

本文档记录 `toy-price` 后端服务在**微信云托管（WeChat CloudRun）过渡期**的最小可用部署步骤、健康检查策略、环境变量清单、首次数据库迁移方法与上线前小程序收口清单。

> **安全提示**：本文档仅包含参数名与占位符，严禁将真实密钥、数据库密码、平台凭据或未确认的生产域名写入仓库或提交记录。

## 1. 镜像构建与服务配置

在微信云托管控制台创建服务（本地代码/Git 仓库构建）时，按以下参数配置：

| 配置项                | 推荐值                    | 说明                                                                                                                     |
| --------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Dockerfile 路径       | `apps/backend/Dockerfile` | 多阶段构建（`node:24-alpine`），输出轻量 `runner` 镜像                                                                   |
| 构建上下文（Context） | `.`                       | 必须为仓库根目录，以便读取根 `package.json`、`packages/` 与 `database/prisma/`                                           |
| 服务监听端口          | `3000`                    | 与容器 `EXPOSE 3000` 及默认 `PORT=3000` 一致                                                                             |
| 镜像排除校验          | `.dockerignore`           | 已递归排除 `**/.env`、`**/.env.*`、`**/node_modules`、`outbox`、`apps/miniprogram`、`docs`、`tests` 等非后端运行必需文件 |

## 2. 健康检查与探针配置

| 探针类型                                      | 路径                      | 用途与注意事项                                                                                                                                                                                                                            |
| --------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **存活探针（Liveness / 云托管常规健康检查）** | `GET /api/v1/health/live` | **推荐作为默认存活探针**。该接口仅返回进程存活状态，**不查询 MySQL、不执行 Redis PING**，避免高频探活阻止云托管 MySQL 自动休眠或产生额外计费。`apps/backend/Dockerfile` 内置 `HEALTHCHECK` 已指向此路径。                                 |
| **就绪探针 / 发布验收（Readiness，按需）**    | `GET /api/v1/health`      | 会实际探测 MySQL（`SELECT 1`）与 Redis（`PING`）。MySQL 异常返回 HTTP `503`；未启用 Redis 时返回 HTTP `200` 且 `data.status="degraded"`、`database=true`、`redis=false`。仅建议用于发布后人工验收或按需就绪检查，不建议作为高频存活探针。 |

## 3. 必需环境变量清单

在微信云托管「服务设置 → 环境变量」中配置以下变量（请用高熵随机值与真实连接串替换占位符）：

### 3.1 过渡期核心必需项

| 环境变量                | 示例 / 占位值                                                    | 说明                                                                                                                    |
| ----------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`              | `production`                                                     | 必须设为 `production`（自动关闭 Swagger `/docs`，禁用开发态登录兜底与匿名管理接口）                                     |
| `PORT`                  | `3000`                                                           | 服务监听端口，与云托管服务端口保持一致                                                                                  |
| `DATABASE_URL`          | `mysql://<user>:<password>@<cloudrun-mysql-host>:3306/<db_name>` | 云托管 MySQL 连接串（优先使用内网地址）                                                                                 |
| `JWT_SECRET`            | `<at-least-32-chars-random-secret>`                              | JWT 签名密钥，**长度必须 ≥ 32 位**，严禁使用 `CHANGE_ME_IN_PRODUCTION` 等默认值                                         |
| `TRUST_PROXY`           | `1`                                                              | 微信云托管前置单层反向代理，设为 `1` 以正确识别客户端真实 IP 供限流使用；**避免设为 `true`**                            |
| `SNAPSHOT_ADMIN_TOKEN`  | `<strong-random-admin-token>`                                    | 保护 `/api/v1/admin/*` 管理接口的静态访问令牌                                                                           |
| `REDIS_ENABLED`         | `false`                                                          | 过渡期无外部 Redis 实例时显式设为 `false`，后端静默降级直连 DB，不产生重连报错                                          |
| `SNAPSHOT_SYNC_ENABLED` | `false`                                                          | 过渡期默认关闭自动定时抓取任务，保护电商联盟 API 配额；若后续按需开启定时同步但暂不抓拼多多，可设 `SYNC_PDD_TIERS=NONE` |

### 3.2 微信小程序认证与后续扩展项

| 环境变量                                          | 示例 / 占位值             | 说明                                                                         |
| ------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------- |
| `WECHAT_APP_ID`                                   | `<your-wechat-appid>`     | 生产环境 `wx.login` 必需（`AUTH_DEV_FALLBACK` 在 `production` 下始终被忽略） |
| `WECHAT_APP_SECRET`                               | `<your-wechat-appsecret>` | 生产环境 `wx.login` 必需                                                     |
| `WECHAT_SUBSCRIBE_TEMPLATE_ID`                    | `<subscribe-template-id>` | 降价提醒订阅消息模板 ID（可留空，拿到模板 ID 后再补齐，需与小程序前端一致）  |
| `TAOBAO_ENABLED` / `TAOBAO_*`                     | 按 `.env.example` 配置    | 过渡期按需启用淘宝联盟适配器                                                 |
| `PDD_CLIENT_ID` / `PDD_CLIENT_SECRET` / `PDD_PID` | 按 `.env.example` 配置    | 过渡期按需启用多多进宝适配器；注意遵循 `SYNC_PDD_TIERS` 与冷却配额控制       |

## 4. 首装与升级数据库迁移（`prisma migrate deploy`）

> **关键注意事项**：`apps/backend/Dockerfile` 的 `runner` 镜像通过 `npm ci --omit=dev` 安装生产依赖，**容器内不包含 `prisma` CLI**，因此无法在运行中的业务容器内直接执行 Prisma 迁移命令。

首次建库或后续 schema 变更发布前，请在**本地受信任环境、CI/CD 流水线或云托管临时一次性任务**（具备 Node 24 与完整 `devDependencies`，且网络可连通云托管 MySQL）中执行：

```bash
# 1. 在当前 Shell 会话临时注入目标数据库地址（勿写入仓库文件）
# Linux/macOS: export DATABASE_URL="mysql://<user>:<password>@<host>:3306/<db_name>"
# PowerShell:  $env:DATABASE_URL="mysql://<user>:<password>@<host>:3306/<db_name>"

# 2. 只读检查迁移状态
npm run db:migrate:status

# 3. 执行正式迁移（等价于 prisma migrate deploy）
npm run db:migrate:deploy
```

**生产迁移红线**：

- **严禁**在生产数据库执行 `npm run db:push`（`prisma db push` 会绕过迁移记录，可能引发不可逆表结构变更）。
- **严禁**在生产数据库执行 `npm run db:seed`（防止写入本地测试/演示数据或污染线上目录）。
- 每次对生产库执行 `prisma migrate deploy` 前，务必先在云托管控制台完成 MySQL 备份/快照。

## 5. 上线前小程序端配置收口

在云托管服务首次启动并通过 `GET /api/v1/health/live` 与 `GET /api/v1/health` 验证、且拿到云托管默认 HTTPS 域名与订阅消息模板 ID 后，按顺序完成以下收口动作：

1. **更新小程序配置**（[apps/miniprogram/miniprogram/config.ts](../../apps/miniprogram/miniprogram/config.ts)）：
   - 将 `DEFAULT_API_BASE_URL` 更新为 `https://<your-cloudrun-domain>/api/v1`。
   - 将 `PRICE_ALERT_SUBSCRIBE_TEMPLATE_ID` 更新为微信公众平台申请的真实订阅消息模板 ID（需与后端 `WECHAT_SUBSCRIBE_TEMPLATE_ID` 完全一致）。
2. **配置微信后台合法域名**：
   - 登录微信公众平台「开发管理 → 开发设置 → 服务器域名」，将 `https://<your-cloudrun-domain>` 加入 `request` 合法域名列表。
3. **核对订阅消息模板字段**（若已启用订阅消息）：
   - 核对微信后台模板字段键名与后端默认值（`thing1` / `amount2` / `amount3` / `thing4` / `time5`）是否一致；如有差异，通过 `WECHAT_SUBSCRIBE_FIELD_*` 环境变量显式映射。
4. **体验版真机回归验证**：
   - 确认 `project.config.json` 发布前域名校验配置符合提审要求，在真机验证微信登录、首页/搜索/详情、收藏与降价提醒及失败重试交互正常后，再提交微信审核。
