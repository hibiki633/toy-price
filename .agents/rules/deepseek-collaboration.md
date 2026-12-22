---
trigger: always_on
description: "toy-price 项目固定的 Antigravity × DeepSeek 4 步协作流程：Antigravity 出方案 → DeepSeek 审查补充 → Antigravity 执行代码 → DeepSeek 交叉代码检查。"
---

# Antigravity × DeepSeek 协作流程规则

在 `toy-price` 项目中推进功能设计、重构或关键缺陷修复时，默认严格遵循以下 4 步流程（详见 `docs/architecture/collaboration-workflow.md`）：

1. **出方案（Antigravity）**：基于仓库现状先输出结构化技术方案（目标、接口/数据结构、核心规则、边界条件、改动范围与测试计划），必要时写入 `docs/architecture/`。
2. **审查补充（DeepSeek）**：调用 `node scripts/ask-deepseek.mjs`（复杂架构/算法优先 `--model deepseek-reasoner`）将方案与相关上下文文件交给 DeepSeek 审查补充，识别遗漏、风险与边界条件，由 Antigravity 整合修订后再动工。
3. **执行代码（Antigravity）**：按修订后的方案编写/重构代码与单测/集成测试，严格遵循仓库规范（严格 TypeScript、ESLint、Prettier、NestJS 分层、人民币统一使用整数“分” `cnyPriceCents`），并跑通 `npm run typecheck`、`npm run lint`、`npm test`（涉及接口/DB 时加跑 `npm run test:integration`）。
4. **交叉代码检查（DeepSeek → Antigravity 收口）**：代码完成后，将新增/变更文件或 `git diff` 交给 DeepSeek 做 P0/P1/P2 分级的交叉 Code Review；Antigravity 对有价值的问题定向修复并重跑验证。
