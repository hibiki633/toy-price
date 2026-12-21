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
4. 同步数据库表结构并写入首发品类种子数据：
   ```powershell
   npm run db:push
   npm run db:seed
   ```
5. 构建并启动后端服务：
   ```powershell
   npm run build
   npm run build -w @toy-price/backend
   npm run start -w @toy-price/backend
   ```
   - API 前缀：`http://127.0.0.1:3000/api/v1`
   - Swagger 文档：`http://127.0.0.1:3000/docs`

## 3. 小程序预览
1. 使用微信开发者工具打开 `apps/miniprogram`。
2. 执行菜单 **工具 → 构建 npm**（将 `tdesign-miniprogram` 输出至 `miniprogram_npm/`）。
3. 本地调试时保持 `project.config.json` 中 `urlCheck: false`，即可请求 `http://127.0.0.1:3000/api/v1`。

## 4. 常用校验命令
- 全量类型检查：`npm run typecheck`、`npm --prefix apps/miniprogram run typecheck`
- Lint：`npm run lint`
- 单元测试：`npm test`
- 集成测试（需确保 MySQL/Redis 已启动）：`npm run test:integration`
