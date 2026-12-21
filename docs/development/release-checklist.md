# 上线与提审检查清单

## 1. 数据源与合规
- [ ] **淘宝接入**：在 `.env` / 生产密钥管理中配置 `TAOBAO_APP_KEY` 与 `TAOBAO_APP_SECRET`（淘宝联盟或聚合 API），确认口令引导符合微信平台规范。
- [ ] **拼多多接入**：配置 `PDD_CLIENT_ID` 与 `PDD_CLIENT_SECRET`（多多进宝 API），校验小程序跳转 `appId` 与路径白名单。
- [ ] **闲鱼 / 骏河屋（二期）**：优先使用低频同步 + 长缓存与合规参考价，避免高频抓取触发风控。
- [ ] **价格展示免责提示**：详情页标注“价格仅供参考，以电商平台实际结算价为准”。

## 2. 认证与安全
- [ ] 将开发态 `x-user-id` 请求头替换为 `wx.login` + 后端 JWT 鉴权中间件。
- [ ] 生产环境禁用默认密码 `CHANGE_ME`，通过环境变量/密钥管理注入 `DATABASE_URL` 与 `REDIS_PASSWORD`。
- [ ] 小程序 `request` 合法域名配置为 HTTPS 域名，并关闭 `project.config.json` 的 `urlCheck: false`（仅生产发布前确认）。

## 3. 后端部署
- [ ] 使用 [Dockerfile](../../apps/backend/Dockerfile) 构建生产镜像并验证 `GET /api/v1/health` 返回 `redis: true`。
- [ ] 配置 MySQL 定期备份与 Prisma 正式迁移（`prisma migrate deploy`）。
- [ ] 为第三方电商 API 设置限流与 Redis 短缓存，防止额度耗尽。
