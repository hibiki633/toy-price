# 外部报价匹配引擎 v2 软权重重构方案

> 协作流程：**Antigravity 出方案 → DeepSeek 审查补充 → Antigravity 执行代码 → DeepSeek 交叉代码检查**。

## 1. 目标与背景

在复审 [offer-matching-design.md](./offer-matching-design.md) 时发现原版打分权重存在数学漏洞：

- **高达（GUNDAM）**：`modelVariant`(0.30) + `version`(0.25) + `flags`(0.18) = **0.73** 在“双方均为 null/空”时白拿满分，且缺少 `modelFamily` 精确匹配的独立权重项。
- **盲盒（BLIND_BOX）**：`edition`(0.20) + `sizePct`(0.15) + `determinacy`(0.15) = **0.50** 在“双方均为 null”时白拿满分。

本轮目标：**重构为“显式证据计分 + 可比维度归一化”模型**，杜绝空字段白拿高分，同时保持 `seed.mts` 真实形态标题与 G-01..G-15 / B-01..B-13 全部回归通过。

## 2. 核心原则

1. **Hard Veto 保持不变**：品牌、线别、比例、型号、别名互斥、变体不对称、工艺/限定不对称、盲盒规格、尺寸档位、隐藏/确认/随机互斥、条形码冲突仍在打分前执行。
2. **空字段不白拿分**：双方均为 `null` / 空数组的维度**不进入分子也不进入分母**。
3. **版本/代数“单边缺失”显式扣分**：当商品侧标注了 `version`（如 `Ver.Ka`）或 `edition`（如 `一代`），而报价标题省略该信息时，该维度**计入分母且得 0 分**，防止不同版本/代数错配。
4. **最低可比权重门槛（`minObservedWeight`）**：归一化后即使 `score >= matchedScore`（0.80），若可比总权重 `observedWeight < minObservedWeight`（默认 `0.45`），强制降级为 `AMBIGUOUS`（原因：`insufficient_evidence_weight`）。
5. **条形码命中前置过 Veto**：`barcode` 命中仍需先通过所有 Hard Veto（防单盒条形码贴在端盒链接上），通过后直接给 `score = 1.0`。

## 3. 新权重表设计

### 3.1 高达（GUNDAM）

| 维度 | 权重 | 双方均匹配 | 单边缺失 / 不等 | 双方均空 |
| :--- | :---: | :--- | :--- | :--- |
| `modelFamily` | `0.35` | 分子+0.35，分母+0.35（强证据） | 不等已 Veto；单边缺失不计入分母 | 不计入分母 |
| `alias` | `0.30` | 分子+0.30，分母+0.30（强证据） | 不等已 Veto；单边缺失不计入分母 | 不计入分母 |
| `grade` | `0.15` | 分子+0.15，分母+0.15 | 不等已 Veto；单边缺失不计入分母 | 不计入分母 |
| `scale` | `0.05` | 分子+0.05，分母+0.05 | 不等已 Veto；单边缺失不计入分母 | 不计入分母 |
| `version` | `0.15` | 分子+0.15，分母+0.15 | **分子+0，分母+0.15**（防漏标版本错配） | **不计入分母** |
| `workSeries` | `0.05` | 分子+0.05，分母+0.05 | 分子+0，分母+0.05（仅双方已知不等） | 不计入分母 |
| `nameTokens` | `0.05` | 分子+`0.05 * dice`，分母+0.05 | 常驻分母 | 常驻分母 |

### 3.2 盲盒（BLIND_BOX）

| 维度 | 权重 | 双方均匹配 | 单边缺失 / 不等 | 双方均空 |
| :--- | :---: | :--- | :--- | :--- |
| `seriesKey` | `0.50` | 分子+0.50，分母+0.50（强证据） | 部分包含：分子+0.25，分母+0.50；其他：分子+0，分母+0.50 | 分子+0，分母+0.50 |
| `ipKey` | `0.25` | 分子+0.25，分母+0.25 | 不等已 Veto；单边缺失：分子+0，分母+0.25 | 分子+0，分母+0.25 |
| `edition` | `0.15` | 分子+0.15，分母+0.15 | **分子+0，分母+0.15**（防漏标代数错配） | **不计入分母** |
| `sizePct` | `0.10` | 分子+0.10，分母+0.10 | 不等已 Veto；单边缺失：分子+0，分母+0.10 | **不计入分母** |
| `determinacy` | `0.10` | 分子+0.10，分母+0.10 | 报价缺省且商品为 `RANDOM`/`null` 时不计入分母 | **不计入分母** |
| `nameTokens` | `0.10` | 分子+`0.10 * dice`，分母+0.10 | 常驻分母 | 常驻分母 |

### 3.3 关键推演样例

- `MG 1/100 RX-93 ν高达 Ver.Ka` vs `prod-rx93-ka`（MG/1/100/RX-93/NU_GUNDAM/Ver.Ka）：
  - `earned ≈ 0.35 + 0.30 + 0.15 + 0.05 + 0.15 + 0.04 = 1.04`, `observed = 1.05` → `score ≈ 0.99` → **`MATCHED`**
- `万代 MG 1/100 RX-93 ν高达`（**省略 Ver.Ka**）vs `prod-rx93-ka`：
  - `version` 计入分母得 0 → `score = (0.35+0.30+0.15+0.05+0.03) / (0.35+0.30+0.15+0.05+0.15+0.05) = 0.88 / 1.05 ≈ 0.838`！
  - **注意**：此处若希望“省略 Ver.Ka”稳妥降级为 `AMBIGUOUS`，`version` 权重可能需要略高（如 `0.25`）或将 `version` 单边缺失标记为 `version_missing_penalty` 直接不放行 `MATCHED`！**请 DeepSeek 重点审查这一点。**
- `万代 RG 牛高达 拼装模型 顺丰包邮`（无型号/无比例，真实拼多多标题）vs `RG 1/144 ν高达（牛高达）`：
  - `alias(0.30) + grade(0.15) = 0.45 >= minObservedWeight(0.45)`，归一化得分高 → **`MATCHED`**。
- `泡泡玛特 MOLLY 开学季 二代 单盒` vs `一代`：
  - `edition` 计入分母得 0 → `score = (0.50+0.25+0.05)/(0.50+0.25+0.15+0.10) = 0.80`（刚好卡边界！**请 DeepSeek 审查是否需要提高 `edition` 权重或将 `edition` 不等设为硬否决/更高扣分**）。

## 4. 改动范围与测试计划

- [matching.types.ts](../../apps/backend/src/matching/matching.types.ts)：`MatchPolicy` 新增 `minObservedWeight`（默认 `0.45`）；`MatchReasonCode` 新增 `'insufficient_evidence_weight'`；`ScoredCandidate` 新增 `observedWeight`。
- [offer-matcher.ts](../../apps/backend/src/matching/offer-matcher.ts)：重写 `GUNDAM` / `BLIND_BOX` 评分逻辑，使用 `earned / observedWeight` 归一化，保留全部 Hard Veto 与 `seed.mts` 兼容规则。
- [offer-matcher.test.mjs](../../apps/backend/test/offer-matcher.test.mjs)：补充回归样例（省略版本号、省略代数、仅型号无别名、`observedWeight` 不足、空字段不虚高）。
- 验证命令：`npm run typecheck`、`npm run lint`、`npm test`、`npm run test:integration`。
