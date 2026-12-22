以下按「可直接落地的规则 + 数据结构 + 边界测试样例」给出方案，聚焦两个品类、人民币整数分。

---

## 1. 金额与价格的统一表示

**规则**

1. 所有金额字段以「分」为唯一存储单位，`int`，禁止 float/double。
2. `price_cents > 0`，`0` 表示「无报价/未抓取」，不参与比价，写入 `price_status`。
3. 价格区间（盲盒抽盒价、拼团阶梯价）用 `min_price_cents` / `max_price_cents` 两个字段，不用字符串。
4. 禁止在库里存 `¥199`、`199.0`、`1.99万` 这类原始文本；原始文本存 `raw_price_text` 供审计。
5. 运费 `shipping_cents` 单独存，`total_cents = price_cents + shipping_cents`；「包邮」→ `shipping_cents = 0` 且 `shipping_is_free = true`；未标运费 → `shipping_cents = null`，不算 total，标记 `total_incomplete = true`。
6. 币种字段 `currency = 'CNY'` 强制，非 CNY 直接丢弃并记 `reject_reason = 'non_cny'`。

**解析函数契约**

```
parse_price(raw: str, ctx: PriceContext) -> ParseResult
ParseResult = { price_cents: int|null, price_status: enum, raw: str, reason: str|null }
price_status = OK | RANGE | NO_QUOTE | NON_CNY | PARSE_FAIL | NEED_MANUAL
```

---

## 2. 价格文本清洗规则（按执行顺序）

### 2.1 预处理
1. Unicode 归一化 NFKC：全角数字/`￥`→半角、`９９`→`99`。
2. 去除首尾空白、零宽字符 `\u200b-\u200d\ufeff`、BOM。
3. 中文字符间空白删除，保留数字与小数点/符号间空白。

### 2.2 符号与单位规范化
| 原始 | 规范 |
|---|---|
| `￥` `¥` `RMB` `CNY` `元` `块` `软妹币` | 人民币标识，删除 |
| `$` `USD` `US$` `$` `美元` | 记 `non_cny`，拒收 |
| `k` `K` `千` `w` `W` `万` | 乘数，见 2.4 |
| `包邮` `免运费` `含邮` | `shipping_cents=0, shipping_is_free=true` |
| `邮费到付` `不含邮` `运费另计` | `shipping_cents=null, total_incomplete=true` |

### 2.3 分隔符处理
- 千分位：`1,999` → `1999`（仅当逗号后恰 3 位数字且前段 1–3 位数字）。
- 小数点：`199.00` → 19900 分；`19.9` → 1990 分。**小数最多 2 位**，超过 2 位按四舍五入到分并记 `rounding_applied=true`。
- 区间：`199-299`、`199~299`、`199至299`、`199起` → `RANGE`；`199起` 记为 `min=19900, max=null`。
- 禁止把 `199-` 尾连字符（型号如 `MG-199`）误认为区间：**区间符号两侧必须都是金额单位或数字**，且整串不含字母/汉字型号词。

### 2.4 乘数换算（仅千/万，且必须紧跟数字）
- `1.99万` → `19900`*100 = `1,990,000` 分？**否**：换算为 199 元 → `19900` 分。即先算元值 `1.99 * 10000 = 19900 元` → `1,990,000 分`。**规则**：`1.99万` = 19900 元 = `1_990_000` 分。
- `199千` → 199000 元 = `19_900_000` 分。
- 出现 `k/w` 与人民币同时出现时，按上述换算，但 `w` 单独出现在型号词（如 `WG-1000`、`RG 1/144`）不得触发乘数。**判定**：乘数前必须是数字，后不接数字或字母。

### 2.5 品类特有规则

**高达/拼装模型**
- 套件型号词（`HG` `MG` `RG` `PG` `EG` `BB` `SD` `HGUC` `MGEX` `FM` `RE/100`、`1/144` `1/100` `1/60`）**不参与价格解析**，解析前用型号词典剥离，避免 `1/100` 被当分数。
- `199 元含税` → 税不单独拆，`tax_included=true`，价格原样。
- 预定/补款：`定金 50 元，尾款 149 元` → 分别存 `deposit_cents=5000`、`balance_cents=14900`，`price_cents=19900`（合计），`price_type=DEPOSIT_BALANCE`。**不得**只取定金参与比价。
- `已售罄`、`暂无报价`、`预订中` → `price_status = NO_QUOTE`，不建价格点。

**盲盒/潮玩**
- `69 元/个` `69/只` `69 元一发` → 单价 `6900`，`price_type=UNIT`。
- `690 元/端` `整盒` `整箱` → `price_type=CASE`，需记录 `units_per_case`（若有，如 `12 个/端`），并计算 `unit_equivalent_cents = case_cents / units_per_case`（整除下取整 + 余数存 `unit_equiv_remainder`），用于跨端比价。
- `690/端(12个)` → 同上，括号内数量填入 `units_per_case`。
- `抽盒 69，端盒 690` → 两条 `SkuPrice`，共用 `sku_id`，`price_type` 区分。
- `隐藏款 2999 元` → 稀有款单独 SKU，`price_type=RARE`，不与普通款同款比价（`compare_group` 区分）。
- `1/6 概率`、`6 只装` 中的 `1/6`、`6` **不参与金额解析**。

---

## 3. 数据结构

```json
{
  "product": {
    "product_id": "str",
    "category": "GUNPLA | BLIND_BOX | TREND_TOY",
    "title_raw": "str",
    "title_norm": "str",
    "kit_code": "MGEX-1000 | null",
    "scale": "1/100 | null",
    "line_series": "MG | HG | RG | null",
    "ip": "高达 | 泡泡玛特 | null",
    "sku_group_id": "str"
  },
  "offer": {
    "offer_id": "str",
    "product_id": "str",
    "source": "taobao | jd | pdd | ...",
    "shop_id": "str",
    "currency": "CNY",
    "price_cents": 19900,
    "min_price_cents": null,
    "max_price_cents": null,
    "shipping_cents": 0,
    "shipping_is_free": true,
    "total_cents": 19900,
    "total_incomplete": false,
    "price_type": "UNIT | CASE | DEPOSIT_BALANCE | RARE | RANGE",
    "units_per_case": null,
    "unit_equivalent_cents": null,
    "unit_equiv_remainder": null,
    "tax_included": false,
    "raw_price_text": "￥199 包邮",
    "price_status": "OK",
    "parse_reason": null,
    "fetched_at": "ISO8601",
    "compare_eligible": true
  }
}
```

**比价准入规则（`compare_eligible`）**
- `price_status != OK`（RANGE 除外）→ false。
- `total_incomplete = true` → false（或参与但标注「运费未计」）。
- `price_type = DEPOSIT_BALANCE` 但缺 `balance_cents` → false。
- 非 CNY → false。
- `CASE` 类型必须有 `units_per_case` 才可折算 `unit_equivalent_cents`，否则只进同类型比价。

---

## 4. 边界测试样例（表驱动）

| # | 品类 | raw_price_text | 期望 price_cents | 期望状态/备注 |
|---|---|---|---|---|
| 1 | 高达 | `￥199.00 包邮` | 19900 | OK, shipping=0, free=true |
| 2 | 高达 | `199元` | 19900 | OK |
| 3 | 高达 | `¥1,999` | 199900 | OK（千分位） |
| 4 | 高达 | `1.99万` | 1990000 | OK（乘数） |
| 5 | 高达 | `199 起` | 19900 | RANGE, max=null |
| 6 | 高达 | `199-299` | null | RANGE, min=19900,max=29900 |
| 7 | 高达 | `MG-199` | null | PARSE_FAIL（型号词，非金额） |
| 8 | 高达 | `RG 1/144 199元` | 19900 | OK（`1/144` 已剥离） |
| 9 | 高达 | `定金50尾款149` | 19900 | DEPOSIT_BALANCE, deposit=5000,balance=14900 |
| 10 | 高达 | `仅定金50` | null | NO_QUOTE（缺尾款，不参与比价） |
| 11 | 高达 | `$29.9` | null | NON_CNY |
| 12 | 高达 | `暂无报价` | null | NO_QUOTE |
| 13 | 盲盒 | `69元/个` | 6900 | UNIT |
| 14 | 盲盒 | `690元/端(12个)` | 69000 | CASE, units_per_case=12, unit_equiv=5750 |
| 15 | 盲盒 | `690/端(12个)` | 69000 | CASE, 同 14 |
| 16 | 盲盒 | `抽盒69，端盒690` | 6900 | 生成 2 条 offer（UNIT+CASE） |
| 17 | 盲盒 | `1/6隐藏款 2999元` | 299900 | RARE, `1/6` 不参与 |
| 18 | 盲盒 | `69 元 运费到付` | 6900 | total_incomplete=true, shipping=null |
| 19 | 盲盒 | `69.999元` | 7000 | OK, rounding_applied=true |
| 20 | 通用 | `￥199\u200b` | 19900 | 零宽字符清理 |
| 21 | 通用 | `１９９元` | 19900 | 全角归一化 |
| 22 | 通用 | `199,99` | null | PARSE_FAIL（非合法千分位） |
| 23 | 通用 | `0元` | 0 | 视为 NO_QUOTE，不建价格点 |
| 24 | 通用 | `-199` | null | PARSE_FAIL（负价拒收） |
| 25 | 通用 | `999999999999元` | null | PARSE_FAIL（超 int32 上限，防溢出） |

**关键断言**
- `parse_price("199-299").price_status == RANGE` 且 `min=19900,max=29900`。
- `parse_price("MG-199").price_cents is None`，`reason="kit_code_collision"`。
- `parse_price("1.99万").price_cents == 1990000`。
- 盲盒 `CASE` 折算 `unit_equiv_remainder`：`69000 / 12` 整除=5750 余 0；`70000/12` → 5833 余 4，须落库。

---

## 5. 实现常量

```python
MULTIPLIERS = {"千": 1000, "k": 1000, "K": 1000, "万": 10000, "w": 10000, "W": 10000}
MAX_PRICE_CENTS = 2_147_483_647  # int32 上限
KIT_CODE_PATTERN = r"(HGUC|HGCE|MGEX|RG|MG|HG|PG|EG|BB|SD|FM|RE/100|1/1(?:44|00|60))"
RANGE_SEPARATORS = ["-", "~", "～", "至", "到"]
CASE_KEYWORDS = ["整盒", "整箱", "端盒", "端", "/端", "/箱", "盒装"]
UNIT_KEYWORDS = ["/个", "/只", "/发", "一发", "单抽", "抽盒"]
```

**落地顺序建议**：先归一化 → 剥离型号词 → 币种检测 → 区间/类型判定 → 数值与乘数解析 → 分转换 → 状态与原因落库。所有 `PARSE_FAIL`/`NON_CNY` 写审计表，供人工复核与规则迭代。
