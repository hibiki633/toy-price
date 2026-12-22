# toy-price「外部报价 → 标准商品」自动归类匹配设计文档

> 范围：`NormalizedOffer`（淘宝/拼多多/闲鱼等）→ `ToyProduct`（标准库）的确定性归类匹配。
> 原则：**匹配 = 纯函数（可单测、可重放）**；**写入 = 服务层（幂等、可审计、可人工覆盖）**；**不新增业务表**。

---

## 1. 总体分层与数据流

```
PlatformAdapter.searchByKeyword / fetchByExternalId
        │  NormalizedOffer[]
        ▼
[L0 准入层]  apps/backend/src/adapters/offer-filter.ts（已有）
        │  normalizeOfferTitle / checkOfferTitle / checkOfferPrice / filterAndDedupeOffers
        │  → 剔除：定金/尾款/运费/配件/空盒/异常价/同店重复铺货
        ▼
[L1 解析层]  packages/matcher  —— 纯函数（无 IO / 无 Date / 无随机）
        │  parseGundamSignals / parseBlindBoxSignals / extractProductSignals
        ▼
[L2 打分层]  evaluateCandidate / rankCandidates        —— 纯函数
        │  Hard Veto → 软维度打分 → 强证据校验
        ▼
[L3 决策层]  decide -> ClassificationResult             —— 纯函数
        │  MATCHED / AMBIGUOUS / UNMATCHED
        ▼
[L4 落地层]  OfferClassifyService（服务层，有 IO）
          价格二次校验 → 冲突矩阵判定 → 幂等 upsert PlatformListing / PriceSnapshot
```

**分层边界（强约束）**
- L1–L3 不得 import Prisma、不得读 `process.env`、不得 `new Date()`；所有阈值与 `now` 由 `MatchPolicy` 注入。
- L4 不得包含任何文本解析或打分逻辑，只做 IO 与冲突仲裁。
- `price` 校验分两级：**L0 = offer 级**（相对官方价的粗筛，无产品上下文）；**L4 = product 级**（相对已确定 `product.officialPriceCents` 与历史 `PriceSnapshot` 中位数的二次校验，阈值更严，可按品类/规格放宽）。

---

## 2. 特征模型（Signal Schema）

### 2.1 GUNDAM 特征维度

| 维度 | 归一化值域 | 强度 |
|---|---|---|
| `brandKey` | `BANDAI` / `DABAN 大班` / `LONGTAOZI 龙桃子` / `GAOGAO 高高` / `UNKNOWN` | **Veto** |
| `scale` | `1/12 \| 1/48 \| 1/60 \| 1/72 \| 1/100 \| 1/144 \| UNKNOWN` | **Veto**（两者均已知时） |
| `grade` | `PG \| MG \| MGEX \| RG \| HG \| HGUC \| HGCE \| HGIBO \| HGTWFM \| FM \| RE100 \| SD \| EG \| UNKNOWN` | **Veto** |
| `modelFamily` | 规范化主型号，如 `RX-93`、`MSN-04`、`ZGMF-X20A` | **强证据 / Veto** |
| `modelVariant` | 后缀变体，如 `ff`（RX-93ff）、`-2`（RX-78-2）、`v2`（Hi-ν） | **打分 + 越界禁令** |
| `version` | `Ver.Ka` / `Ver.2.0` / `Ver.3.0` / `Ver.GFT` / `Ver.OVA` / `NONE` | **打分（高权重）** |
| `flags` | `LIMITED`、`PB`、`GUNDAM_BASE`、`PLATED`、`CLEAR_COLOR`、`TITANIUM`、`METALLIC`、`GLOW`、`REISSUE`、`PREORDER`、`SD` | **Veto（LIMITED/PB）/ 打分（工艺）** |
| `workSeries` | `UC \| SEED \| 00 \| W \| IBO \| G复国 \| 水星的魔女` | 打分（软） |
| `aliasHits` | 中文/英文别名命中的 canonical 键，如 `ν高达 / Nu Gundam / 牛高达 → NU_GUNDAM` | **强证据** |

**内部一致性规则（标题自检）**
- `grade ↔ scale` 强绑定：`PG→1/60`、`MG|MGEX|FM|RE100→1/100`、`RG|HG|HGUC|HGCE|HGIBO|HGTWFM|EG→1/144`。若标题同时给出且冲突（如 `MG 1/144`）→ 记录 `internalConflict: 'grade_scale_conflict'`，**整条强制 AMBIGUOUS，不可 MATCHED**（标题来源不可信）。
- 同一标题出现多个 `modelFamily`（拼装 `GA 套件` / `多机体套装`）→ `multiModel`，直接 AMBIGUOUS。

**型号解析关键规则（防误配核心）**
- 归一化：NFKC、全角转半角、去空格、`RX‐93`/`RX—93`/`RX 93` → `RX-93`；`1：100`/`1/100`/`1:100` → `1/100`。
- **禁止包含式匹配**：`modelFamily` 必须 token 级全等，且边界受保护——`RX-78-2` **不得**匹配 `RX-78-20`，`RX-93` **不得**匹配 `RX-93ff`。
- **变体不可跨级**：
  - product 有 `variant=ff`，offer 无 variant → **Veto**（普通 RX-93 报价 ≠ RX-93ff 报价）。
  - product 无 variant，offer 有 variant → **Veto**（不允许反向升格）。
  - 两者 variant 相同 → 匹配。
- `Hi-Nu` 家族用 canonical 表统一：`Hi-Nu / Hi-ν / 海牛 / RX-93-v2 / RX-93-ν2 → canonicalKey="HI_NU"`，与 `RX-93` 主体互斥。

### 2.2 BLIND_BOX 特征维度

| 维度 | 归一化值域 | 强度 |
|---|---|---|
| `brandKey` | `POPMART 泡泡玛特` / `52TOYS` / `TOPTOY` / `KAYOU 卡游` / `MINISO` / `UNKNOWN` | **Veto** |
| `ipKey` | `MOLLY \| DIMOO \| SKULLPANDA \| LABUBU(THE_MONSTERS) \| CRYBABY \| HIRONO \| PUCKY \| NANCI \| DORA \| ZSIGA \| CHIIKAWA \| ...` | **Veto** |
| `spec` | `SINGLE_BOX` / `BOX_SET 端盒` / `CASE 整箱` / `MEGA_400` / `MEGA_1000` / `PLUSH` / `PENDANT` / `UNKNOWN` | **Veto（不可跨级）** |
| `determinacy` | `RANDOM 盲盒/随机` / `CONFIRM 确认款/明盒/拆盒不拆袋` / `HIDDEN 隐藏款` / `FULL_SET 整套不重复` / `UNKNOWN` | **Veto** |
| `seriesKey` | 系列名规范化（去版本后缀、去装饰性词） | **强证据** |
| `edition` | `一代/二代/第 N 弹/v1/v2/复刻` | 打分（高权重） |
| `sizePct` | `100% \| 400% \| 1000% \| 无` | **Veto**（与 spec 互补） |

**规格解析要点**
- 数量词：`单盒` / `一个` / `1只` → `SINGLE_BOX`；`端盒` / `整盒` / `一套6个` / `端盒（6只）` → `BOX_SET`；`整箱` / `一箱` / `×24盒` → `CASE`；`MEGA 400%` / `400%` → `MEGA_400`。
- **规格不可跨级是盲盒的第一护栏**：单盒 vs 端盒价差 6–12×，整箱 24×。`spec` 一方已知一方未知 → **不 MATCHED**（AMBIGUOUS）。
- `HIDDEN` 报价绝不可绑定到 `determinacy=RANDOM` 或 `CONFIRM` 的 product（隐藏款溢价常 3–10×）。
- `CONFIRM`（确认款）与 `RANDOM`（随机盲盒）互斥：product 若在 `aliases` 中标注 `determinacy=RANDOM`，则 `确认款` offer → **Veto**。

### 2.3 产品侧特征抽取：复用现有 `ToyProduct.aliases(Json)`

**不新增表/列的前提下**，把 `ToyProduct.aliases` 升级为**结构化特征单一事实来源**（向后兼容：既支持旧格式 `string[]`，也支持新对象格式）：

```jsonc
// ToyProduct.aliases 约定结构（可缺省，缺省时回退到 name/modelCode/series 文本解析）
{
  "v": 2,
  "category": "GUNDAM",
  "brandKey": "BANDAI",
  "names": ["ν高达", "Nu Gundam", "牛高达"],
  "gundam": {
    "modelFamily": "RX-93", "modelVariant": null,
    "grade": "MG", "scale": "1/100",
    "version": "Ver.Ka",
    "flags": [],
    "workSeries": "UC"
  }
  // 或
  "blindBox": {
    "ipKey": "LABUBU", "seriesKey": "心动马卡龙",
    "spec": "SINGLE_BOX", "determinacy": "RANDOM",
    "edition": "v1", "sizePct": null
  }
}
```

- `extractProductSignals()` 读取顺序：`aliases.v===2` 结构化 → `modelCode/series/name` 文本解析兜底 → `barcode` 精确命中（最强证据，barcode 相等直接短路为 MATCHED）。
- 提供幂等 `backfillProductAliases` 脚本（一次性或后台低频），把历史产品的 `name/modelCode/series` 解析结果写回 `aliases`，**不改动任何既有字段语义**。

---

## 3. 匹配规则与优先级

### 3.1 判定顺序（固定，短路）

```
1. 品类路由     detectCategory(signals) → GUNDAM | BLIND_BOX | UNKNOWN
                UNKNOWN → UNMATCHED（不猜品类）
2. 标题自检     internalConflicts 非空 → AMBIGUOUS
3. 候选打分     rankCandidates（同 category + 同 brand 桶内）
4. Hard Veto    任一 veto 维度冲突 → 该候选直接剔除
5. 强证据门槛   必须命中 ≥1 项强证据（barcode / modelFamily / seriesKey / alias）
6. 分数与间隔   score ≥ 0.80 且 (top1 − top2) ≥ 0.12
7. 价格二次校验 L4 product 级价格区间
8. 输出         MATCHED / AMBIGUOUS / UNMATCHED + 全部证据链
```

### 3.2 GUNDAM 打分权重（软维度合计 1.00，仅在通过 Veto 后计算）

| 维度 | 权重 | 说明 |
|---|---|---|
| `modelVariant` 完全一致 | 0.30 | 无 variant 但 product 有 → 已 Veto，不进入打分 |
| `version` 一致（含"均为 NONE"） | 0.25 | `Ver.Ka` vs `Ver.2.0` → 0 |
| `flags` 工艺完全一致（PLATED/CLEAR/TITANIUM/METALLIC） | 0.18 | 不对称 → 按比例扣分 |
| `workSeries` 一致 | 0.10 | 未知则记 0 不加不减 |
| `aliasHits` 命中 | 0.10 | 中文/英文别名命中 product.aliases |
| 名称 token 相似度（Dice/Jaccard，去噪后） | 0.07 | 仅做微调，不能单独支撑 MATCHED |

> 强证据判定：`barcode 相等` 或 `modelFamily 精确相等` 或 `alias canonical 命中`。

### 3.3 BLIND_BOX 打分权重

| 维度 | 权重 | 说明 |
|---|---|---|
| `seriesKey` 精确一致 | 0.40 | 系列是盲盒最强辨识维度 |
| `edition` 一致 | 0.20 | 一代/二代/复刻 |
| `sizePct` 一致 | 0.15 | 400%/1000% |
| `determinacy` 一致（RANDOM/CONFIRM/FULL_SET） | 0.15 | HIDDEN 已单独 Veto |
| 名称 token 相似度 | 0.10 | 微调 |

> 强证据判定：`seriesKey 精确相等` 或 `barcode 相等`。

### 3.4 硬性 Veto 汇总（任一触发即剔除候选）

| 品类 | Veto 维度 | 触发条件 |
|---|---|---|
| GUNDAM | `brandKey` | 双方均已知且不等（如"大班" vs BANDAI） |
| GUNDAM | `grade` | 双方均已知且不等（MG vs MGEX / MG vs RG） |
| GUNDAM | `scale` | 双方均已知且不等 |
| GUNDAM | `modelFamily` | 双方均已知且不等 |
| GUNDAM | `modelVariant` | 任一方有值且不等（含"一方缺失一方有值"） |
| GUNDAM | `LIMITED / PB / GUNDAM_BASE` | 不对称：一方限定一方通贩 |
| BLIND_BOX | `brandKey` / `ipKey` | 双方已知且不等 |
| BLIND_BOX | `spec` | 双方已知且不等（单盒 vs 端盒 vs 整箱 vs MEGA） |
| BLIND_BOX | `determinacy` | 一方 `HIDDEN`，或 `CONFIRM` vs `RANDOM` 冲突 |
| BLIND_BOX | `sizePct` | 双方已知且不等（400% vs 1000%） |
| 通用 | `category` | 品类不同，直接不进入同一候选池 |

---

## 4. 防误配护栏（Guardrails）

| 编号 | 护栏 | 规则 | 违反后处理 |
|---|---|---|---|
| G1 | **Hard Veto** | 见 3.4 | 剔除候选，记入 `candidates[].hardVetoes` |
| G2 | **必带强证据** | 无 barcode / modelFamily / seriesKey / alias 命中 | 强制 AMBIGUOUS（`missing_strong_evidence`） |
| G3 | **歧义爆炸** | `top1.score − top2.score < 0.12` | 强制 AMBIGUOUS（`ambiguous_margin`） |
| G4 | **双阈值** | `score < 0.50` 或 `gap < 0.12` 时降级 | AMBIGUOUS；<0.40 且 gap<0.08 时降级为 UNMATCHED |
| G5 | **数字边界** | 型号 token 精确比对，禁止 `startsWith/includes` | 见 2.1，永远精确 token 匹配 |
| G6 | **限定不可降级** | offer 含限定词而 product 无限定 → 不绑定通贩版 | Veto / UNMATCHED |
| G7 | **价格二次校验（L4）** | `cnyPriceCents` 相对 `officialPriceCents` 默认 `[0.40×, 3.0×]`；限定/隐藏/MEGA/端盒放宽至 `[0.5×, 5.0×]`；相对 `PriceSnapshot` 中位数偏离 > 3× → `price_outlier` | 强制 AMBIGUOUS，不写价格 |
| G8 | **标题自检** | `grade↔scale` 冲突、多模型、多规格 | AMBIGUOUS（`title_internal_conflict`） |
| G9 | **一 offer 一 product** | 当前 schema 单一 `productId` | 多候选时不做"热门排序"猜测，一律 AMBIGUOUS |
| G10 | **人工绑定免疫** | `matchSource=MANUAL` / `manualLocked=true` | 自动结论不得改写 `productId`；仅允许刷新价格字段 |
| G11 | **同商品价格离散检测** | 同一 product 下 offer 价格低于同批次中位数 30% 以上 | 标记 `price_suspicious`，进 AMBIGUOUS 复核队列 |
| G12 | **文本前置拦截** | 复用 L0 `checkOfferTitle`（定金/尾款/运费/支架/水贴/展示盒/空盒/散件） | L0 直接剔除，不进入匹配 |

**关于「歧义」定义的可解释性**：`ClassificationResult` 必须携带 `candidates[0..2]` 的完整 `dimensions / vetoes / score`，便于人工复核时一眼定位为何未自动归类；不写不可追溯的"魔法分"。

---

## 5. 置信度分级与判定表

| 等级 | 判定条件（全部满足） | 落地行为 |
|---|---|---|
| **MATCHED** | 无色 Veto + 有强证据 + `score ≥ 0.80` + `margin ≥ 0.12` + 无 internalConflict + L4 价格通过 | 写入 `PlatformListing`（`matchConfidence=MATCHED`, `matchSource=AUTO`），并写 `PriceSnapshot` |
| **AMBIGUOUS** | 候选存在但：`0.40 ≤ score < 0.80` / `margin < 0.12` / 缺强证据 / internalConflict / L4 价格异常 / 多候选并列 | **不写 `PlatformListing`**（现状 schema 无 `productId=null` 表达），写入分类报告 `ClassifyReport.ambiguous[]` + 结构化日志，供人工复核 |
| **UNMATCHED** | 品类 UNKNOWN / 候选池为空 / `score < 0.40` / 全部候选被 Veto | 不写库，进 `ClassifyReport.unmatched[]` |

> ⚠️ 关键边界：`PlatformListing.productId` 是**非空外键**，现有表无法表达"未归类报价"。因此 **默认策略是"未归类不落库"**，而非"挂到占位商品"。归类结果通过 `ClassifyReport`（内存/日志）返回，运维可看，风险为零。

---

## 6. TypeScript 接口与纯函数契约（仅契约，不含实现体）

```ts
// packages/matcher/src/types.ts
export type OfferCategory = 'GUNDAM' | 'BLIND_BOX' | 'UNKNOWN';

export type Scale = '1/12' | '1/48' | '1/60' | '1/72' | '1/100' | '1/144';
export type Grade = 'PG' | 'MG' | 'MGEX' | 'RG' | 'HG' | 'HGUC' | 'HGCE'
                  | 'HGIBO' | 'HGTWFM' | 'FM' | 'RE100' | 'SD' | 'EG';
export type GundamFlag = 'LIMITED' | 'PB' | 'GUNDAM_BASE' | 'PLATED'
                       | 'CLEAR_COLOR' | 'TITANIUM' | 'METALLIC' | 'GLOW'
                       | 'REISSUE' | 'PREORDER';
export type BlindBoxSpec = 'SINGLE_BOX' | 'BOX_SET' | 'CASE'
                         | 'MEGA_400' | 'MEGA_1000' | 'PLUSH' | 'PENDANT';
export type Determinacy = 'RANDOM' | 'CONFIRM' | 'HIDDEN' | 'FULL_SET';

export interface Span { readonly start: number; readonly end: number }

export interface GundamSignals {
  readonly brandKey: string | null;
  readonly scales: readonly Scale[];
  readonly grades: readonly Grade[];
  readonly modelFamilies: readonly string[];   // 规范化 token，如 'RX-93'
  readonly modelVariants: readonly string[];   // 如 'ff' | '2' | 'v2'
  readonly version: string | null;             // 'Ver.Ka' | 'Ver.2.0' | null
  readonly flags: ReadonlySet<GundamFlag>;
  readonly workSeries: string | null;
  readonly aliasKeys: readonly string[];       // canonical 别名键
  readonly internalConflicts: readonly string[]; // 'grade_scale_conflict' | 'multi_model'
}

export interface BlindBoxSignals {
  readonly brandKey: string | null;
  readonly ipKey: string | null;
  readonly seriesKey: string | null;
  readonly specs: readonly BlindBoxSpec[];
  readonly determinacy: Determinacy | null;
  readonly edition: string | null;
  readonly sizePct: number | null;             // 400 | 1000
  readonly internalConflicts: readonly string[];
}

export type OfferSignals =
  | { readonly category: 'GUNDAM';   readonly gundam: GundamSignals;   readonly normalizedTitle: string }
  | { readonly category: 'BLIND_BOX'; readonly blindBox: BlindBoxSignals; readonly normalizedTitle: string }
  | { readonly category: 'UNKNOWN';  readonly reason: string;          readonly normalizedTitle: string };

export interface ProductSignals {
  readonly productId: string;
  readonly category: OfferCategory;
  readonly brandKey: string | null;
  readonly barcode: string | null;
  readonly gundam?: GundamSignals;
  readonly blindBox?: BlindBoxSignals;
  readonly officialPriceCents: number | null;
  readonly nameTokens: readonly string[];
}

export type DimensionName =
  | 'barcode' | 'modelFamily' | 'modelVariant' | 'grade' | 'scale' | 'version'
  | 'flags' | 'workSeries' | 'alias' | 'ip' | 'seriesKey' | 'spec'
  | 'determinacy' | 'edition' | 'sizePct' | 'nameTokens';

export interface DimensionResult {
  readonly dimension: DimensionName;
  readonly status: 'match' | 'partial' | 'mismatch' | 'unknown';
  readonly weight: number;
  readonly earned: number;   // 0..weight
}

export interface ScoredCandidate {
  readonly productId: string;
  readonly score: number;                 // 0..1
  readonly hardVetoes: readonly string[];
  readonly strongEvidence: readonly DimensionName[];
  readonly dimensions: readonly DimensionResult[];
}

export type ConfidenceLevel = 'MATCHED' | 'AMBIGUOUS' | 'UNMATCHED';

export type MatchReasonCode =
  | 'ok' | 'unclassifiable_category' | 'title_internal_conflict'
  | 'no_candidate' | 'all_vetoed' | 'missing_strong_evidence' | 'low_score'
  | 'ambiguous_margin' | 'price_outlier' | 'price_suspicious' | 'manual_locked';

export interface MatchPolicy {
  readonly matchedScore: number;        // 0.80
  readonly ambiguousScore: number;      // 0.40
  readonly minMargin: number;           // 0.12
  readonly priceRatioFloor: number;     // 0.40
  readonly priceRatioCeil: number;      // 3.00
  readonly specialPriceRatioFloor: number; // 0.50
  readonly specialPriceRatioCeil: number;  // 5.00
  readonly maxCandidatesReported: number;  // 3
}

export interface ClassificationResult {
  readonly offerKey: string;            // `${platform}:${externalItemId}`
  readonly confidence: ConfidenceLevel;
  readonly category: OfferCategory;
  readonly productId: string | null;
  readonly score: number | null;
  readonly margin: number | null;
  readonly reason: MatchReasonCode;
  readonly candidates: readonly ScoredCandidate[];
  readonly warnings: readonly string[];
}

// ---- 纯函数契约（无 IO / 无副作用 / 确定性）----
export function parseGundamSignals(title: string): GundamSignals;
export function parseBlindBoxSignals(title: string): BlindBoxSignals;
export function detectCategory(g: GundamSignals, b: BlindBoxSignals): OfferCategory;
export function parseOfferSignals(title: string): OfferSignals;

export function extractProductSignals(
  product: Pick<ToyProduct, 'id' | 'name' | 'aliases' | 'modelCode' | 'series' | 'category' | 'barcode' | 'officialPriceCents'>,
): ProductSignals;

export function evaluateCandidate(
  offer: OfferSignals,
  product: ProductSignals,
  policy: MatchPolicy,
): ScoredCandidate;

export function rankCandidates(
  offer: OfferSignals,
  products: readonly ProductSignals[],
  policy: MatchPolicy,
): readonly ScoredCandidate[];          // 已剔除 hardVetoes 非空者，score 降序

export function applyPriceGuard(
  offerCnyPriceCents: number,
  productOfficialPriceCents: number | null,
  historicalMedianCents: number | null,
  isSpecialEdition: boolean,
  policy: MatchPolicy,
): 'ok' | 'price_outlier' | 'price_suspicious';

export function decide(
  offerKey: string,
  offer: OfferSignals,
  ranked: readonly ScoredCandidate[],
  priceGuard: 'ok' | 'price_outlier' | 'price_suspicious',
  policy: MatchPolicy,
): ClassificationResult;

/** 组合纯函数：一次完成解析 + 排序 + 决策（供单测直接使用） */
export function classifyOffer(
  offer: Pick<NormalizedOffer, 'platform' | 'externalItemId' | 'title'>,
  products: readonly ProductSignals[],
  priceGuard: 'ok' | 'price_outlier' | 'price_suspicious',
  policy: MatchPolicy,
): ClassificationResult;
```

**契约不变量（供测试断言）**
1. `parseOfferSignals` 幂等：同一标题重复调用结果深度相等（`Set` 按排序序列化比较）。
2. `rankCandidates` 输出中不存在 `hardVetoes.length > 0` 的项。
3. `classifyOffer(...).confidence === 'MATCHED'` ⟹ `strongEvidence.length ≥ 1 && score ≥ policy.matchedScore && margin ≥ policy.minMargin`。
4. `candidates` 长度上限 `policy.maxCandidatesReported`，且按 `score` 非升序。
5. 任何 `category === 'UNKNOWN'` 必得 `UNMATCHED`，且 `productId === null`。
6. 所有函数对同一输入在不同时区/时间点返回完全一致结果（无 `Date.now()`）。

---

## 7. 边界条件清单（必须显式覆盖）

**GUNDAM**
- `RX-93` / `RX-93ff` / `RX-93-v2`（Hi-Nu）/ `RX-78-2` / `RX-78-20` 的 token 边界与互斥。
- `MG 1/144`、`RG 1/100` 等 `grade↔scale` 标题内部矛盾。
- `MGEX` vs `MG`、`FM` vs `MG`、`RE100` vs `MG` 的线别互斥。
- `Ver.Ka` vs `Ver.2.0` vs `普通版` 三向互斥。
- `PB / 网络限定 / 魂商店 / 高达基地限定` 与通贩的不可互换；限定版 offer 不得绑定通贩 product。
- `电镀 / 彩透 / 钛合金 / 金属色 / 夜光` 工艺标记不对称。
- 第三方品牌（大班/龙桃子/高高/库库/魔动核）与 BANDAI 互斥。
- 标题含 `含支架`/`附赠水贴`/`带展示盒` → L0 `safePrefixes` 放行，仍可进入匹配。
- 标题含 `支架另拍`/`单出地台` → L0 `STANDALONE_SUFFIX_PATTERN` 拦截。
- 中文名与英文名混写：`ν高达` / `牛高达` / `Nu Gundam` / `Hi-Nu` / `海牛`。
- 全角/半角/长破折号/零宽字符标题（复用 `normalizeOfferTitle`）。
- 套装/多机体（`MG 独角兽 + 报丧女妖 套装`）→ `multiModel` → AMBIGUOUS。
- 标题只写 `万代 MG 1/100 独角兽`，无型号 → 靠 `alias` 命中，若产品库有两个独角兽 MG → margin 触发 AMBIGUOUS。

**BLIND_BOX**
- `单盒` vs `端盒（6只）` vs `整箱（24盒）` 三级不可跨；单价差 6×/24×。
- `随机盲盒` vs `确认款 / 拆盒不拆袋 / 明盒` vs `隐藏款 / 小隐藏 / 超隐`。
- `MEGA SPACE MOLLY 400%` vs `1000%`（尺寸档位互斥）。
- 同品牌跨 IP：`MOLLY` vs `DIMOO` vs `SKULLPANDA`。
- 同 IP 跨代：`一代` vs `二代` vs `复刻版`。
- 标题只有 IP 无系列（`泡泡玛特 LABUBU 盲盒`）→ 缺强证据 → AMBIGUOUS。
- 标题只有系列无 IP → 缺 IP → AMBIGUOUS。
- `毛绒 / 萌粒 / 挂件 / 手办摆件` 与盒玩本体不同 spec。
- 非盲盒品类（卡牌包、集卡册、贴纸）→ `detectCategory` = UNKNOWN 或 BLIND_BOX 但缺 IP → UNMATCHED。
- `端盒不重复` vs 单盒随机：`FULL_SET` 与 `RANDOM` 不可互换。
- 预售/定金链接 → L0 已拦截；但 `预售 全款` 应放行（`safeContains` 已覆盖）。

**通用**
- 空标题 / 纯符号标题 → `empty_title`。
- 价格 < 5 元；价格 > `MAX_PRICE_CENTS`；JPY 换算后溢出；非整数分。
- `currency` 不在白名单导致 `convertToCnyCents` 抛错。
- 同一 `platform + externalItemId` 重复分类（幂等）。
- 同店同标题重复铺货取最低价（L0 已实现）。
- 候选池为空（产品库冷启动）。
- 同一 offer 命中多个 product 且分数相同（并列）→ AMBIGUOUS。
- `officialPriceCents` 为 `null` 时跳过价格倍率守卫，仅保留 L0 绝对下限。

---

## 8. 持久化与冲突处理策略（不新增表）

### 8.1 Schema 增量方案（三选一，推荐 A）

| 方案 | 内容 | 破坏性 | 评价 |
|---|---|---|---|
| **A（推荐）** | 在 `PlatformListing` 增加 **可空 / 有默认值** 的元数据列 | 无（additive，可回滚，兼容旧读） | 能持久化置信度与防覆盖锁 |
| B（零 DDL） | 置信度不落库；人工绑定清单以 JSON 配置启动加载进内存 Set | 无 | 重启依赖配置、无审计，仅作降级 |
| C（不推荐） | 把匹配元数据塞进 `jumpPayload` | 无 | 污染业务语义字段，禁止 |

**方案 A 增量列（全部 nullable 或带默认值，不改动任何现有列）**

```prisma
enum MatchConfidence { MATCHED AMBIGUOUS UNMATCHED }
enum MatchSource     { AUTO MANUAL }

model PlatformListing {
  // ... existing fields ...
  matchConfidence MatchConfidence?        // 最近一次判定结果
  matchSource     MatchSource  @default(AUTO)
  matchScore      Float?
  matchEvidence   Json?                   // { version, vetoes[], dimensions[], reason }
  matchedAt       DateTime?
  manualLocked    Boolean      @default(false)

  @@index([matchConfidence])
  @@index([platform, matchSource])
}
```

迁移安全性：所有新列可空或有默认值 → `ALTER TABLE ... ADD COLUMN` 无需回填行、不锁写、可 `DROP COLUMN` 回滚；不新增任何表；不改变 `@@unique([platform, externalItemId])` 与既有索引。

### 8.2 冲突矩阵（`OfferClassifyService.upsert` 的决策表）

| 现有记录 | 新结论 | 动作 | 事件 |
|---|---|---|---|
| 无 | MATCHED + 价格通过 | `create`，`matchConfidence=MATCHED`, `matchSource=AUTO` | — |
| 无 | MATCHED + 价格不通过 | 不写入（`price_outlier`） | `skipped_price_outlier` |
| 无 | AMBIGUOUS / UNMATCHED | 不写入（`productId` 必填，无法表达） | 写 `ClassifyReport` |
| `AUTO` | MATCHED，同 `productId` | `update` 价格/库存/标题/`lastSyncedAt` + `matchEvidence` | `reclassified_same` |
| `AUTO` | MATCHED，不同 `productId` | **默认不改绑**；记录 `rebindCandidate`，连续 2 次同类结论且旧绑定 N 次未再命中 → 才改绑（阈值可配） | `rebind_pending` / `rebound` |
| `AUTO` | AMBIGUOUS / UNMATCHED | **不删记录**（不物理删除、不置 `inStock=false` 以免误下架）；仅更新 `matchConfidence=AMBIGUOUS` + `matchEvidence` | `confidence_downgraded` |
| `MANUAL` / `manualLocked` | 任意自动结论 | **冻结 `productId`**；若结论一致：仅刷新价格/库存/`lastSyncedAt`；若不一致：仅刷新价格，保留绑定，记 `manual_binding_preserved` | 高亮告警 |
| `MANUAL` | 人工显式改绑（`force=true`） | 允许改绑，写 `manualLocked=true`, `matchSource=MANUAL` | `manual_rebind` |

**价格字段的特殊规则**
- `PlatformListing.originalPriceAmount` 与 `cnyPriceCents` 必填 → 若 L4 价格守卫不通过但记录已存在，则 **保留旧价格**，仅更新 `lastSyncedAt` 与 `matchEvidence.warnings`；不写入异常价格。
- `PriceSnapshot` 仅在 `MATCHED` + 价格通过时写入；`@@unique([productId, platform, snapshotDate])` 下采用**当日最低价**语义（`upsert` 取 `min(existing, new)`），避免同日多次抓取的抖动。

### 8.3 幂等与并发

- 幂等键：`@@unique([platform, externalItemId])`，所有写入走 `upsert`；捕获 `P2002` 视为幂等成功。
- 批量：按 `category` 分桶，每批 50–100 条 `upsert`，单事务不超过 200 条，失败重试（指数退避，最多 3 次），重试期间仍具幂等性。
- 人工写入与自动批处理并发：写前 `SELECT ... FOR UPDATE` 或采用乐观并发（读 `updatedAt` → 写入时 `where updatedAt` 匹配），冲突则跳过该条并记 `concurrent_modification`。

### 8.4 候选池加载

不新增表前提下缩小全表扫描：
- 先按 `category` + `brandId`（已有 `@@index([category, brandId])`）分桶；
- 每次任务加载**轻量投影**（`id, name, aliases, modelCode, series, category, barcode, officialPriceCents`）到内存，进程内 LRU 缓存（TTL 5–10 min）；
- 缓存失效在 `ToyProduct` 写入后由服务层显式触发，保证匹配结果可重放。

---

## 9. 服务层批量归类编排

```
OfferClassifyService.classifyBatch(offers: NormalizedOffer[], opts):
  1. filtered = filterAndDedupeOffers(offers, { officialPriceCents: opts.officialPriceCents })
  2. pool     = loadProductSignalPool(categoryBuckets)          // 内存投影
  3. for each offer in filtered.kept:
        signals  = parseOfferSignals(offer.title)
        ranked   = rankCandidates(signals, pool.signals, policy)
        priceGuard = applyPriceGuard(cny(offer), product.officialPriceCents,
                                     medianSnapshot(productId, platform), isSpecial, policy)
        result   = decide(key, signals, ranked, priceGuard, policy)
  4. group results by confidence
  5. MANUAL / manualLocked 快照集合先查一次，命中即在 L4 走"冻结绑定"分支
  6. 事务写入 MATCHED（防覆盖矩阵） + PriceSnapshot
  7. 返回 ClassifyReport { matched[], ambiguous[], unmatched[], rejected[] }
  8. 打点：matched / ambiguous / unmatched / veto 分布 / price_outlier 数
```

**Report 是唯一暴露 AMBIGUOUS/UNMATCHED 的载体**（因 `PlatformListing.productId` 非空，不落库）。可选的运维增强（不改 schema）：把 `ClassifyReport` 以 JSON 写入日志/对象存储，供人工复核后通过后台手工绑定（写入时置 `matchSource=MANUAL`、`manualLocked=true`）。

---

## 10. 单元测试边界样例（`packages/matcher/__tests__`，全部纯函数，无 DB）

### GUNDAM
| # | 输入标题 | 目标 product 特征 | 期望 |
|---|---|---|---|
| G-01 | `万代 MG 1/100 RX-93 ν高达 Ver.Ka` | MG/1/100/RX-93/Ver.Ka | `MATCHED` |
| G-02 | `MG 1/100 RX-93ff 福冈牛 限定` | MG/1/100/RX-93/普通 | `UNMATCHED`（variant + LIMITED 双 Veto） |
| G-03 | `RG 1/144 Hi-Nu 海牛 高达` | RG/1/144/`HI_NU` canonical | `MATCHED`（别名命中） |
| G-04 | `MG 1/144 独角兽` | 任意 | `AMBIGUOUS`（`title_internal_conflict`） |
| G-05 | `PG 1/60 独角兽 电镀版` | PG/1/60/独角兽 普通 | `UNMATCHED`（PLATED Veto） |
| G-06 | `大班 MG 1/100 沙扎比` | BANDAI/MG/1/100/沙扎比 | `UNMATCHED`（brandKey Veto） |
| G-07 | `PB 网络限定 MG 1/100 高达X` | MG/1/100/高达X 通贩 | `UNMATCHED`（PB 不对称） |
| G-08 | `MGEX 1/100 强袭自由` | MG/1/100/强袭自由 | `UNMATCHED`（grade Veto） |
| G-09 | `RG 1/144 独角兽 彩透版` | RG/1/144/独角兽 普通 | `UNMATCHED`（CLEAR_COLOR Veto） |
| G-10 | `MG 1/100 RX-78-20` | MG/1/100/RX-78-2 | `UNMATCHED`（数字边界保护） |
| G-11 | `MG 1/100 ν高达（含支架）` | MG/1/100/`HI_NU` 或 RX-93 | L0 放行 → 正常参与匹配 |
| G-12 | `MG 1/100 支架 另拍` | 任意 | L0 拦截 `accessory:stand` |
| G-13 | `MG 1/100 RX-93 Ver.2.0` | MG/1/100/RX-93/Ver.Ka | `AMBIGUOUS`（version 0 分 + 缺强证据/低分） |
| G-14 | `MG 1/100 独角兽 套装（含报丧女妖）` | MG/1/100/独角兽 | `AMBIGUOUS`（`multi_model`） |
| G-15 | `ＭＧ　１／１００　ＲＸ－９３`（全角） | MG/1/100/RX-93 | `MATCHED`（NFKC 归一化） |

### BLIND_BOX
| # | 输入标题 | 目标 product | 期望 |
|---|---|---|---|
| B-01 | `泡泡玛特 LABUBU 心动马卡龙 盲盒 单盒` | POPMART/LABUBU/心动马卡龙/`SINGLE_BOX` | `MATCHED` |
| B-02 | 同上 | POPMART/LABUBU/心动马卡龙/`BOX_SET` | `UNMATCHED`（spec Veto） |
| B-03 | `端盒 6 只装 泡泡玛特 LABUBU 马卡龙` | 单盒 product | `UNMATCHED`（spec Veto） |
| B-04 | `LABUBU 隐藏款 小隐藏 心动马卡龙` | `RANDOM` product | `UNMATCHED`（determinacy Veto） |
| B-05 | `MOLLY 确认款 拆盒不拆袋` | `RANDOM` product | `UNMATCHED`（CONFIRM vs RANDOM Veto） |
| B-06 | `MEGA SPACE MOLLY 400% 宇航员` | MEGA 1000% product | `UNMATCHED`（sizePct Veto） |
| B-07 | `泡泡玛特 DIMOO 太空旅行` | POPMART/MOLLY/太空旅行 | `UNMATCHED`（ipKey Veto） |
| B-08 | `泡泡玛特 MOLLY 开学季 二代` | MOLLY 开学季 一代 | `AMBIGUOUS`（edition 不匹配 + 低分） |
| B-09 | `泡泡玛特 SKULLPANDA 盲盒` | SKULLPANDA 温度 / 漫相（两个系列） | `AMBIGUOUS`（`ambiguous_margin` 或 `missing_strong_evidence`） |
| B-10 | `LABUBU 盲盒 随机发` | LABUBU 三个系列 | `AMBIGUOUS`（缺 series 强证据） |
| B-11 | `卡游 小马宝莉 卡包 一整盒` | 任意 BLIND_BOX | `UNMATCHED`（ip/spec 均未命中） |
| B-12 | `泡泡玛特 整箱 24 盒 LABUBU 马卡龙` | 单盒 product，单价为整箱价 | `UNMATCHED`（spec Veto）+ L4 价格异常兜底 |
| B-13 | `泡泡玛特 MOLLY 萌粒 挂件` | MOLLY 手办 product | `UNMATCHED`（spec Veto） |

### 通用 / 持久化
| # | 场景 | 期望 |
|---|---|---|
| C-01 | 标题 `""` / `【】` | L0 `empty_title`，不进匹配 |
| C-02 | 价格 499 分（4.99 元） | L0 `price_too_low` |
| C-03 | JPY 1,000,000 → 换算超 `MAX_PRICE_CENTS` | L0 `price_overflow` |
| C-04 | 同一 `platform+externalItemId` 连续 classify 两次 | 第一次 create，第二次 update，行数不变 |
| C-05 | 存在 `matchSource=MANUAL` 绑定，自动结论为另一 product | `productId` 不变，写 `manual_binding_preserved` |
| C-06 | `top1=0.83 / top2=0.72`（margin 0.11 < 0.12） | `AMBIGUOUS`（`ambiguous_margin`） |
| C-07 | `officialPriceCents=null`，价格 12000 分 | 跳过倍率守卫，仅走 L0 绝对下限，可 `MATCHED` |
| C-08 | 同 product 同 platform 当日 3 条 MATCHED 报价 | `PriceSnapshot` 仅 1 行，取当日最低价 |
| C-09 | L4 判定 `price_outlier` 但记录已存在 | 保留旧价格，仅更新 `lastSyncedAt` 与 `matchEvidence` |
| C-10 | `category=UNKNOWN` | `UNMATCHED`，`productId=null`，不写库 |

**测试工程约定**
- 所有 matcher 测试使用 `expect(fn(input)).toEqual(snapshot)` 断言**纯函数确定性**（连续两次调用深度相等）。
- 提供 `createPolicy(overrides)` 工厂，禁止测试中硬编码阈值。
- 提供 `fixtureProducts()` 固定产品池，保证 score/margin 可回归（阈值改动即触发快照失败，强制评审）。

---

## 11. 风险与后续演进

| 风险 | 缓解 |
|---|---|
| `ToyProduct.aliases` 结构化后与旧 `string[]` 混用 | `extractProductSignals` 同时兼容两格式；`backfill` 脚本幂等、可干跑 |
| 型号/别名 canonical 表维护成本 | 抽为独立数据文件（`gundam-canonical.ts` / `blindbox-ip.ts`），纯常量，随匹配器版本管理，变更走 Code Review |
| 阈值（0.80 / 0.12）拍脑袋 | 所有阈值集中在 `MatchPolicy`；上线后以 `ClassifyReport` 做离线回放调参，不改代码 |
| AMBIGUOUS/UNMATCHED 无落库导致不可视 | `ClassifyReport` 结构化日志 + 后台人工复核入口；若后续允许 DDL，可再补 `MatchReviewQueue` 表（本期不做） |
| `PlatformListing.productId` 非空限制 | 明确"未归类不落库"策略；`ClassificationResult.productId` 可为 `null`，但写入层不消费 null |

**演进路线**：`MatchPolicy` 与 canonical 表版本化 → 引入离线回放评测集（当前测试样例即种子集）→ 评估是否需要 `MatchReviewQueue` 持久表（届时属 additive 新表，非破坏）。
