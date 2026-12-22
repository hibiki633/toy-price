# 本地开发指南

## 1. 环境要求

- Node.js `>=24 <25`
- npm `>=11`
- Docker Desktop（运行 MySQL 8 与 Redis 7）
- 微信开发者工具（预览与调试小程序）

## 2. 启动步骤

1. 安装依赖：
   ```powershell
   npm install
   npm --prefix apps/miniprogram install
   ```
2. 准备环境变量：复制 `.env.example` 为 `.env`，并确认 `DATABASE_URL`、`REDIS_HOST`、`REDIS_PORT`。
3. 启动本地数据库与缓存：
   ```powershell
   .\infrastructure\scripts\dev-infra.ps1 up
   ```
4. 执行数据库迁移并写入首发品类种子数据：
   ```powershell
   npm run db:migrate:deploy
   npm run db:seed
   ```
   - 查看当前迁移状态：`npm run db:migrate:status`（确认输出 `Database schema is up to date!`）
   - 如需在本地快速验证未生成迁移文件的 schema 改动，可使用 `npm run db:push`；正式变更请通过 `database/prisma/migrations/` 维护迁移脚本。
5. 构建并启动后端服务：
   ```powershell
   npm run build
   npm run build -w @toy-price/backend
   npm run start -w @toy-price/backend
   ```
   - 默认监听地址：`http://0.0.0.0:3000/api/v1`（由 `.env` 中 `HOST` 控制）
   - 本机预览地址：`http://127.0.0.1:3000/api/v1`
   - Swagger 文档：`http://127.0.0.1:3000/docs`

## 3. 小程序预览

1. 使用微信开发者工具打开 `apps/miniprogram`。
2. 执行菜单 **工具 → 构建 npm**（将 `tdesign-miniprogram` 输出至 `miniprogram_npm/`）。
3. 本地调试时保持 `apps/miniprogram/project.config.json` 中 `urlCheck: false`，即可请求 `http://127.0.0.1:3000/api/v1`。

## 4. 真机局域网联调

1. **开启后端局域网监听**：
   - 在 `.env` 中配置 `HOST=0.0.0.0`（不配置时默认也是 `0.0.0.0`）并启动后端服务。
   - 若开启了系统防火墙，确保放行后端端口（默认 `3000`）。
2. **获取本机局域网 IP**：
   - 确认手机与开发机连接同一 Wi-Fi / 局域网。
   - 在 PowerShell 执行 `ipconfig`，记录当前无线网卡（Wi-Fi）的 IPv4 地址（例如 `192.168.1.100`）。
   - 可先在手机浏览器访问 `http://<本机IP>:3000/api/v1/health`，返回 `{"code":0,"data":{"status":"ok",...}}` 即表示网络连通。
3. **配置小程序后端地址（二选一）**：
   - **控制台写入 Storage（推荐，免改代码）**：在微信开发者工具控制台或真机 vConsole 中执行：
     ```js
     wx.setStorageSync('toy_price_api_base_url', 'http://<本机IP>:3000/api/v1');
     ```
     重新编译或重启小程序后，`app.ts` 会自动读取该地址（恢复默认地址可执行 `wx.removeStorageSync('toy_price_api_base_url')`）。
   - **修改默认配置**：临时将 `apps/miniprogram/miniprogram/config.ts` 中的 `DEFAULT_API_BASE_URL` 改为 `http://<本机IP>:3000/api/v1`（切勿将个人局域网 IP 提交到仓库）。如需联调微信降价订阅消息，同时将 `PRICE_ALERT_SUBSCRIBE_TEMPLATE_ID` 与后端 `.env` 的 `WECHAT_SUBSCRIBE_TEMPLATE_ID` 设为同一模板 ID。
4. **微信开发者工具真机调试与开启调试模式**：
   - 在微信开发者工具顶部点击 **真机调试**（或 **预览**），使用手机微信扫描二维码进入小程序。
   - 真机请求局域网 HTTP 接口会被微信域名校验拦截，请点击手机端小程序右上角 **「···」→「打开调试」**，待小程序自动重启后即可免校验直连局域网后端，并可通过右下角 vConsole 查看请求与日志。

## 5. 常用校验命令

- 数据库迁移状态 / 部署：`npm run db:migrate:status`、`npm run db:migrate:deploy`
- 全量类型检查：`npm run typecheck`、`npm --prefix apps/miniprogram run typecheck`
- Lint：`npm run lint`
- 单元测试：`npm test`
- 集成测试（需确保 MySQL/Redis 已启动）：`npm run test:integration`
