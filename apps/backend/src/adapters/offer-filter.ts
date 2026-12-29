import { PlatformCode, type CurrencyCode } from '@toy-price/api-types';
import { convertToCnyCents } from '@toy-price/shared';
import type { NormalizedOffer } from './platform-adapter.interface';
import { extractTaobaoStableItemId, isTaobaoDynamicItemId } from './taobao.adapter';

export const MAX_PRICE_CENTS = 2_147_483_647;
export const DEFAULT_MIN_VALID_PRICE_CENTS = 500; // 5 元以下默认视为引流/差价/运费链接

export interface OfferFilterOptions {
  /** 官方发售价（人民币分，可选；传 null/undefined 表示未配置） */
  officialPriceCents?: number | null;
  /** 最低有效价格（默认 500 分 = 5 元） */
  minValidPriceCents?: number;
  /** 相对官方价最低倍率（默认 0.25，低于 2.5 折视为异常） */
  minOfficialRatio?: number;
  /** 相对官方价最高倍率（默认 5.0，高于 5 倍视为异常） */
  maxOfficialRatio?: number;
  /** 目标商品为万代官方 LED 发光组件时启用官方 LED 上下文放行（仍拦截副厂/通用/廉价灯组） */
  allowOfficialLedContext?: boolean;
}

export interface RejectedOffer {
  offer: NormalizedOffer;
  reason: string;
}

export interface OfferFilterResult {
  kept: NormalizedOffer[];
  rejected: RejectedOffer[];
}

interface TitleBlacklistRule {
  /** 命中的黑名单词（与 pattern 二选一） */
  keyword?: string;
  /** 命中的黑名单正则（用于英文词边界等场景） */
  pattern?: RegExp;
  /** 原因编码 */
  reason: string;
  /** 若该关键词前紧跟这些“随本体附赠”上下文，则不视为非本体商品 */
  safePrefixes?: string[];
  /** 若标题包含这些整体白名单表达，则豁免当前规则（仅放无语义冲突的明确表达） */
  safeContains?: string[];
  /** 若判定为官方万代独立扩展包/原装灯组，放行至 L2 由 EXPANSION_PACK 硬隔离处理 */
  allowOfficialExpansion?: (
    normalized: string,
    idx: number,
    matchLength: number,
    options?: OfferFilterOptions,
  ) => boolean;
  /** 在检查 safePrefixes 前从关键词前文剥离的中间修饰语（如“带LED灯组”中的“LED”） */
  safePrefixBridgeRegex?: RegExp;
}

const NEGATED_PREFIX_PATTERN = /[不无没非另单]$/;
const STANDALONE_SUFFIX_PATTERN = /^(?:另拍|另售|单拍|单卖|单出|补拍|专拍)/;
const OFFICIAL_BANDAI_BRAND_REGEX = /(?<![非无不])(?:万代|BANDAI)/i;
const THIRD_PARTY_FOR_BANDAI_REGEX = /(?:适用(?:于)?|适配|配套|兼容|配|给)\s*(?:万代|BANDAI)/i;
const OFFICIAL_BANDAI_GRADE_REGEX =
  /(?:METAL\s*ROBOT(?:\s*(?:魂|SPIRITS|TAMASHII))?|MR\s*魂|METAL\s*BUILD|DRAGON\s*SCALE|龙鳞|ROBOT\s*(?:魂|SPIRITS|TAMASHII)|R\s*魂|G\.?F\.?F\.?M\.?C\.?|超合金魂?|(?<![A-Z])(?:PG(?:\s*UNLEASHED|U)?|PERFECT\s*GRADE|MGEX|MGSD|MG|MASTER\s*GRADE|RG(?:U)?|REAL\s*GRADE|HG(?:UC|CE|00|IBO|BF|BD|AC|FC|SEED|AW|TWFM|GQ)?|HIGH\s*GRADE|FM|FULL\s*MECHANICS|RE\s*[/-]?\s*100|MB|S\.?H\.?F\.?|SHFIGUARTS|S\.?O\.?C\.?)(?![A-Z]))/i;
const OFFICIAL_LED_PREFIX_REGEX = /(?:原装|官方|专用|万代)\s*(?:LED\s*)?(?:发光\s*)?$/i;
const OFFICIAL_LED_SIGNAL_REGEX =
  /(?:(?<![A-Z0-9])PB(?:\s*限定)?(?![A-Z0-9])|魂限定?|万代官方|万代正品|万代原装|LED\s*发光(?:组件|单元|灯组?)|发光(?:组件|单元)|LED\s*组件|(?<![A-Z0-9])LED\s*UNIT(?![A-Z0-9])|发光灯\s*30枚|30枚)/i;
const THIRD_PARTY_OR_GENERIC_LED_REGEX =
  /(?:副厂|通用|第三方|平替|替代|兼容|自制|磁控|遥控|点厂|极光|(?<![A-Z0-9])(?:DIY|KOSMOS)(?![A-Z0-9])|适用(?:于)?\s*(?:万代|BANDAI|PG|MGEX|MG|RG|HG)|适配\s*(?:万代|BANDAI|PG|MGEX|MG|RG|HG))/i;
const LED_SAFE_PREFIX_BRIDGE_REGEX = /(?:(?:原装|官方|专用)\s*)?(?:LED\s*)?(?:发光\s*)?$/i;
const STAND_BASE_SAFE_PREFIX_BRIDGE_REGEX =
  /(?:(?:原装|官方|专用|透明|可动|展示|黑色|白色|彩色|行动|简易|简易展示|底座|支架|地台|发光|浮游炮|特效)\s*){1,2}$/i;
const REPLACEMENT_PARTS_SAFE_PREFIX_BRIDGE_REGEX =
  /(?:(?:多[种款个套]|丰富|全套|完整|造型|手型|表情|面部|头雕)\s*){1,2}$/;
const NEGATED_ACCESSORY_BEFORE_REGEX =
  /(?:不送|不含|不带|不赠|不配|没有|未含|未带|未配|未送|无配|无送|无)\s*(?:(?:透明|专用|展示|原装|官方|可动|底座|荧光|高清|烫金|国产)\s*){0,2}$/;
const MIN_OFFICIAL_STANDALONE_LED_PRICE_CENTS = 10_000;
const MIN_OFFICIAL_DELUXE_STAND_BUNDLE_PRICE_CENTS = 10_000;
const MIN_OFFICIAL_EXPANSION_PARTS_PRICE_CENTS = 5_000;
const MIN_OFFICIAL_HG_EXPANSION_PARTS_PRICE_CENTS = 1_500;
const LOW_PRICE_EXPANSION_GRADE_REGEX =
  /(?<![A-Z0-9])(?:HG(?:UC|CE|IBO|TWFM|\d{0,2})?|EG|SD)(?=(?:1\s*[/／:：]\s*144(?!\d))|[^A-Z0-9]|$)/i;
const OFFICIAL_EXPANSION_KIT_PHRASE_REGEX =
  /(?:扩展装备|扩展包组件|扩展套装|扩张套装|扩张单元|扩展组件|扩展单元|扩充特效零件|武器套装|武装套装|配件套装|选配套装|配件包|米加粒子炮|超绝米加发射器|超级米加(?:火箭筒|粒子炮)?发射器|高能米加粒子(?:发射器|炮)|(?<![A-Z0-9])HWS(?![A-Z0-9])|发射器|武装)/i;
const PARTS_SPLIT_OR_REPLACEMENT_REGEX = /(?:拆件|补件|散件|报编号|非整盒|只有零件)/;
const OFFICIAL_RX78_V2_FIX_BATCH_CONTEXT_REGEX =
  /(?:(?<![A-Z0-9])RX[\s-]?78[\s-]?2(?![0-9A-Z])|元祖)/i;
const OFFICIAL_RX78_V2_VERSION_HINT_REGEX =
  /(?:VER\.?\s*2\.0|(?<![0-9.])2\.0(?![0-9.])|(?<![A-Z0-9])RGU(?![A-Z0-9])|(?<![A-Z0-9])#40(?![0-9])|头雕)/i;
const BOOTLEG_HINT_FOR_REMOLD_REGEX =
  /(?:终极修复版|高高|大班|国产|祖国版|翻模|高仿|盗版|龙桃子|模匠魂|猛虎|星辉模玩|铁血科技|四海模型|高师傅|大狗模型|胶友|模核工坊|(?<![A-Z0-9])(?:KO|DDB|SUPA|GL)(?![A-Z0-9]))/i;
const PURE_OR_THIRD_PARTY_STAND_REGEX =
  /(?:副厂|通用|第三方|平替|兼容|透明支架|展示支架|展示底座|万向支架|可动支架|专用支架|地台支架|模型支架|高达支架|手办支架|纯支架|单支架|仅支架|只有支架|支架单卖|纯地台|单地台|单独地台|仅地台|单拍地台|单卖地台|只有地台|地台单卖|模型地台|高达地台|手办地台|透明地台|展示地台|专用地台|发光地台)/;
const EXPLICIT_PURE_BASE_FOR_X3_REGEX =
  /(?:副厂|通用|第三方|平替|兼容|纯地台|单地台|单独地台|仅地台|单拍地台|单卖地台|只有地台|地台单卖|模型地台|高达地台|手办地台|透明地台|展示地台|专用地台|发光地台|地台支架|不含\s*(?:本体|主体|机体|高达|模型)|(?:无|没|没有)\s*(?:本体|主体))/;
const MIN_MB_CROSSBONE_X3_BASE_EXEMPTION_PRICE_CENTS = 10_000;
const OFFICIAL_DELUXE_STAND_BUNDLE_REGEX =
  /(?:支架\s*(?:浮游炮|特效|水贴|地台){1,3}(?:件)?\s*(?:豪华)?(?:版|套装)|浮游炮特效(?:件)?[^\n]{0,8}(?:支架|地台)[^\n]{0,8}(?:豪华|套装)|(?:支架|地台)[^\n]{0,8}浮游炮特效(?:件)?[^\n]{0,8}(?:豪华|套装)|(?:豪华|特效|DX)[^\n]{0,6}(?:支架|地台)(?:版|套装)?|(?:支架|地台)(?:豪华版|特效(?:件)?(?:豪华)?(?:版|套装))|(?:运输台|输送台|三红|彩透|彩色透)[^\n]{0,8}地台(?:版|套装)?)/;

function isOfficialBandaiDeluxeStandBundle(
  normalized: string,
  idx: number,
  matchLength: number,
): boolean {
  if (
    THIRD_PARTY_FOR_BANDAI_REGEX.test(normalized) ||
    !OFFICIAL_BANDAI_GRADE_REGEX.test(normalized) ||
    PURE_OR_THIRD_PARTY_STAND_REGEX.test(normalized)
  ) {
    return false;
  }
  const hasExplicitBrand = OFFICIAL_BANDAI_BRAND_REGEX.test(normalized);
  const hasStrongDeluxeBundlePhrase =
    /(?:支架\s*(?:浮游炮|特效|水贴|地台){1,3}(?:件)?\s*豪华(?:版|套装)|(?:运输台|输送台|三红|彩透|彩色透)[^\n]{0,8}地台(?:版|套装)?|浮游炮特效(?:件)?[^\n]{0,8}(?:支架|地台)[^\n]{0,8}(?:豪华|套装))/.test(
      normalized,
    );
  if (!hasExplicitBrand && !hasStrongDeluxeBundlePhrase) {
    return false;
  }
  const afterKeyword = normalized.slice(idx + matchLength, idx + matchLength + 4).trim();
  if (STANDALONE_SUFFIX_PATTERN.test(afterKeyword)) {
    return false;
  }
  const beforeKeyword = normalized.slice(Math.max(0, idx - 4), idx).trimEnd();
  if (/[不无没非另单仅纯]$/.test(beforeKeyword)) {
    return false;
  }
  return OFFICIAL_DELUXE_STAND_BUNDLE_REGEX.test(normalized);
}

function isOfficialBandaiExpansionLed(
  normalized: string,
  idx: number,
  matchLength: number,
  options?: OfferFilterOptions,
): boolean {
  if (
    !OFFICIAL_BANDAI_BRAND_REGEX.test(normalized) ||
    THIRD_PARTY_FOR_BANDAI_REGEX.test(normalized) ||
    !OFFICIAL_BANDAI_GRADE_REGEX.test(normalized) ||
    THIRD_PARTY_OR_GENERIC_LED_REGEX.test(normalized)
  ) {
    return false;
  }
  const afterKeyword = normalized.slice(idx + matchLength, idx + matchLength + 4).trim();
  if (STANDALONE_SUFFIX_PATTERN.test(afterKeyword)) {
    return false;
  }
  const lookback = normalized.slice(Math.max(0, idx - 16), idx);
  const immediateBeforeKeyword = lookback.replace(LED_SAFE_PREFIX_BRIDGE_REGEX, '').trimEnd();
  if (NEGATED_PREFIX_PATTERN.test(immediateBeforeKeyword)) {
    return false;
  }

  const prefixMatch = OFFICIAL_LED_PREFIX_REGEX.exec(lookback);
  if (prefixMatch) {
    const beforePrefix = lookback.slice(0, prefixMatch.index).trimEnd();
    return !NEGATED_PREFIX_PATTERN.test(beforePrefix);
  }

  if (OFFICIAL_LED_SIGNAL_REGEX.test(normalized)) {
    return true;
  }

  if (options?.allowOfficialLedContext) {
    return true;
  }

  return false;
}

function isOfficialBandaiRx78V2FixBatch(normalized: string): boolean {
  if (
    !OFFICIAL_BANDAI_BRAND_REGEX.test(normalized) ||
    THIRD_PARTY_FOR_BANDAI_REGEX.test(normalized) ||
    BOOTLEG_HINT_FOR_REMOLD_REGEX.test(normalized)
  ) {
    return false;
  }
  return (
    OFFICIAL_RX78_V2_FIX_BATCH_CONTEXT_REGEX.test(normalized) &&
    OFFICIAL_RX78_V2_VERSION_HINT_REGEX.test(normalized)
  );
}

function isOfficialBandaiExpansionParts(
  normalized: string,
  idx: number,
  matchLength: number,
): boolean {
  if (
    !OFFICIAL_BANDAI_BRAND_REGEX.test(normalized) ||
    THIRD_PARTY_FOR_BANDAI_REGEX.test(normalized) ||
    !OFFICIAL_BANDAI_GRADE_REGEX.test(normalized) ||
    PARTS_SPLIT_OR_REPLACEMENT_REGEX.test(normalized)
  ) {
    return false;
  }
  const afterImmediate = normalized.slice(idx + matchLength, idx + matchLength + 2);
  const beforeImmediate = normalized.slice(Math.max(0, idx - 4), idx);
  const isBodyPlusPartsBundle = /[+＋]\s*(?:战损用|武装|武器|扩展|扩张)?$/.test(beforeImmediate);
  const isExpansionPhrase =
    afterImmediate.startsWith('包') ||
    afterImmediate.startsWith('套装') ||
    beforeImmediate.endsWith('扩展') ||
    beforeImmediate.endsWith('扩张') ||
    beforeImmediate.endsWith('选配') ||
    isBodyPlusPartsBundle;
  const hasExpansionKitPhrase = OFFICIAL_EXPANSION_KIT_PHRASE_REGEX.test(normalized);
  if (!isExpansionPhrase && !hasExpansionKitPhrase) {
    return false;
  }
  const suffixStart = afterImmediate.startsWith('套装')
    ? idx + matchLength + 2
    : afterImmediate.startsWith('包')
      ? idx + matchLength + 1
      : idx + matchLength;
  const afterPhrase = normalized.slice(suffixStart, suffixStart + 4).trim();
  if (STANDALONE_SUFFIX_PATTERN.test(afterPhrase)) {
    return false;
  }
  if (isBodyPlusPartsBundle) {
    return true;
  }
  const beforeStart =
    beforeImmediate.endsWith('扩展') ||
    beforeImmediate.endsWith('扩张') ||
    beforeImmediate.endsWith('选配')
      ? Math.max(0, idx - 2)
      : idx;
  const beforePhrase = normalized.slice(Math.max(0, beforeStart - 2), beforeStart).trimEnd();
  return !/[另单拆散补替]$/.test(beforePhrase);
}

const TITLE_BLACKLIST_RULES: TitleBlacklistRule[] = [
  {
    keyword: '定金',
    reason: 'non_full_payment:deposit',
    safeContains: ['非定金', '无定金', '现货全款', '全款现货'],
  },
  {
    keyword: '订金',
    reason: 'non_full_payment:deposit',
    safeContains: ['非订金', '无订金', '现货全款', '全款现货'],
  },
  {
    keyword: '尾款',
    reason: 'non_full_payment:balance',
    safeContains: ['无需尾款', '无尾款', '非尾款'],
  },
  {
    keyword: '补款',
    reason: 'non_full_payment:balance',
    safeContains: ['无需补款', '不用补款', '无补款'],
  },
  {
    keyword: '预售',
    reason: 'non_full_payment:presale',
    safeContains: ['非预售', '无预售', '现货全款', '全款现货'],
  },
  {
    keyword: '预定',
    reason: 'non_full_payment:presale',
    safeContains: ['非预定', '无预定', '现货全款', '全款现货'],
  },
  {
    keyword: '预订',
    reason: 'non_full_payment:presale',
    safeContains: ['非预订', '无预订', '现货全款', '全款现货'],
  },
  {
    keyword: '议价',
    reason: 'service_link:negotiable',
    safeContains: ['不议价', '谢绝议价', '勿议价', '非议价'],
  },
  {
    keyword: '运费',
    reason: 'service_link:shipping',
    safeContains: ['免运费', '含运费', '包运费'],
  },
  {
    keyword: '邮费',
    reason: 'service_link:shipping',
    safeContains: ['免邮费', '含邮费', '包邮费'],
  },
  // 盗版 / 第三方翻模与第三方灯组/配件品牌（优先于配件/支架规则，确保盗版附赠组合稳定拦为 bootleg:*）
  { keyword: '国产', reason: 'bootleg:domestic', safeContains: ['非国产'] },
  { keyword: '祖国版', reason: 'bootleg:zuguo' },
  { keyword: '翻模', reason: 'bootleg:recast', safeContains: ['非翻模'] },
  { keyword: '高仿', reason: 'bootleg:imitation', safeContains: ['非高仿'] },
  { keyword: '盗版', reason: 'bootleg:pirated', safeContains: ['非盗版', '拒绝盗版'] },
  { keyword: '厂货', reason: 'bootleg:factory_bulk', safeContains: ['非厂货'] },
  { keyword: '散货', reason: 'bootleg:bulk_goods', safeContains: ['非散货'] },
  {
    pattern: /(?<![A-Z0-9])KO(?![A-Z0-9])/gi,
    reason: 'bootleg:ko',
    safeContains: ['非KO', '不是KO'],
  },
  { keyword: '高高', reason: 'bootleg:gaogao', safeContains: ['非高高'] },
  {
    pattern: /(?<![A-Z0-9-])GL(?![A-Z0-9-])/gi,
    reason: 'bootleg:third_party_gl',
    safeContains: ['非GL', '不是GL'],
  },
  {
    pattern: /(?<![A-Z0-9])SUPA(?![A-Z0-9])/gi,
    reason: 'bootleg:supa',
    safeContains: ['非SUPA'],
  },
  { keyword: '大班', reason: 'bootleg:daban', safeContains: ['非大班'] },
  {
    pattern: /(?<![A-Z0-9])MCSHOW(?![A-Z0-9])/gi,
    reason: 'bootleg:third_party_mcshow',
    safeContains: ['非MCSHOW', '不是MCSHOW'],
  },
  {
    pattern: /(?<![A-Z0-9])MOSHOW(?![A-Z0-9])/gi,
    reason: 'bootleg:third_party_moshow',
    safeContains: ['非MOSHOW', '不是MOSHOW'],
  },
  { keyword: '模寿', reason: 'bootleg:third_party_moshow', safeContains: ['非模寿'] },
  {
    pattern: /(?<![A-Z0-9])THREEZERO(?![A-Z0-9])/gi,
    reason: 'bootleg:third_party_threezero',
    safeContains: ['非THREEZERO', '不是THREEZERO'],
  },
  { keyword: '橘猫工业', reason: 'bootleg:third_party_orange_cat', safeContains: ['非橘猫工业'] },
  { keyword: '创模玩', reason: 'bootleg:third_party_chuangmowan', safeContains: ['非创模玩'] },
  { keyword: '铁创', reason: 'bootleg:third_party_tiechuang', safeContains: ['非铁创'] },
  { keyword: '星烁', reason: 'bootleg:third_party_xingshuo', safeContains: ['非星烁'] },
  {
    pattern: /(?<![A-Z0-9])KMR(?![A-Z0-9])/gi,
    reason: 'bootleg:third_party_kmr',
    safeContains: ['非KMR', '不是KMR'],
  },
  { keyword: '云鬼', reason: 'bootleg:third_party_kmr', safeContains: ['非云鬼'] },
  { keyword: '光冕斗士', reason: 'bootleg:third_party_guangmian', safeContains: ['非光冕斗士'] },
  { keyword: '机甲先驱', reason: 'bootleg:third_party_jijiaxianqu', safeContains: ['非机甲先驱'] },
  {
    pattern:
      /(?:(?<![A-Z0-9])MG\s*8801(?![0-9])|(?<=(?:高达|敢达|拼装|模型|机甲|大班|Z高达|ZETA|强袭|自由|能天使)[^\n]{0,30})(?<!\d)8801(?!\d)|(?<!\d)8801(?!\d)(?=[^\n]{0,30}(?:高达|敢达|拼装|模型|机甲|大班|Z高达|ZETA)))/gi,
    reason: 'bootleg:third_party_daban_8801',
    safeContains: ['非8801', '非MG8801', '不是8801'],
  },
  {
    pattern: /(?:共鸣\s*GONG|(?<![A-Z0-9])GONG\s*共鸣)/gi,
    reason: 'bootleg:third_party_gong',
    safeContains: ['非共鸣GONG'],
  },
  { keyword: '钢魔像', reason: 'bootleg:metal_puzzle', safeContains: ['非钢魔像'] },
  { keyword: '狂模', reason: 'bootleg:metal_puzzle', safeContains: ['非狂模'] },
  { keyword: '金属拼图', reason: 'non_body:metal_puzzle', safeContains: ['非金属拼图'] },
  {
    pattern: /(?:3D\s*)?立体(?:手工|金属)?拼图/gi,
    reason: 'non_body:metal_puzzle',
    safeContains: ['非拼图', '非立体拼图'],
  },
  { keyword: '艺模', reason: 'non_body:metal_puzzle', safeContains: ['非艺模'] },
  { keyword: '喵之城', reason: 'non_body:metal_puzzle', safeContains: ['非喵之城'] },
  {
    pattern: /3D\s*打印白模/gi,
    reason: 'non_body:unpainted_resin',
    safeContains: ['非白模'],
  },
  {
    pattern: /3D\s*打印/gi,
    reason: 'custom:3d_print',
    safeContains: ['非3D打印', '非3d打印'],
  },
  { keyword: '金属徽章', reason: 'non_body:badge_merch', safeContains: ['非徽章'] },
  { keyword: '胸针', reason: 'non_body:badge_merch', safeContains: ['非胸针'] },
  { keyword: '星辉模玩', reason: 'bootleg:xinghui', safeContains: ['非星辉模玩'] },
  { keyword: '铁血科技', reason: 'bootleg:tiexue_tech', safeContains: ['非铁血科技'] },
  { keyword: '四海模型', reason: 'bootleg:sihai', safeContains: ['非四海模型'] },
  { keyword: '高师傅', reason: 'bootleg:gaoshifu', safeContains: ['非高师傅'] },
  { keyword: '大狗模型', reason: 'bootleg:dagou', safeContains: ['非大狗模型'] },
  { keyword: '胶友模型', reason: 'bootleg:jiaoyou', safeContains: ['非胶友模型'] },
  { keyword: '胶友模玩', reason: 'bootleg:jiaoyou', safeContains: ['非胶友模玩'] },
  { keyword: '模核工坊', reason: 'bootleg:mohe', safeContains: ['非模核工坊'] },
  { keyword: '猛虎模型', reason: 'bootleg:menghu', safeContains: ['非猛虎模型'] },
  { keyword: '猛虎彩透', reason: 'bootleg:menghu', safeContains: ['非猛虎彩透'] },
  {
    pattern: /(?<![A-Z0-9])(?:RG|HG|MG|PG)\s*放大版/gi,
    reason: 'bootleg:upscaled_ko',
    safeContains: ['非放大版'],
  },
  // 172 (C): L0 第三方/翻模黑名单补漏（带安全语境边界，严防误伤万代正品 2.0 / MS- / NXEDGE / PHENEX）
  {
    pattern:
      /(?:猛虎(?=[^\n]{0,25}(?:MB\s*样式|00R|OOR|板喷|钣喷|模型|模玩|高达|敢达|拼装|彩透))|(?<=(?:MB\s*样式|00R|OOR|板喷|钣喷|高达|敢达)[^\n]{0,25})猛虎)/gi,
    reason: 'bootleg:menghu',
    safeContains: ['非猛虎'],
  },
  {
    pattern: /达达(?:模型|模玩|能模型)/g,
    reason: 'bootleg:third_party_dada',
    safeContains: ['非达达模型', '非达达'],
  },
  { keyword: '星云模型', reason: 'bootleg:third_party_xingyun', safeContains: ['非星云模型'] },
  {
    pattern: /(?<![A-Z0-9])STAR-(?!WARS|LORD|TREK|GAOGAIGAR|BUILD)/gi,
    reason: 'bootleg:third_party_star',
    safeContains: ['非STAR'],
  },
  { keyword: '无限新星', reason: 'bootleg:third_party_inera', safeContains: ['非无限新星'] },
  { keyword: '厨子模型', reason: 'bootleg:third_party_chuzi', safeContains: ['非厨子模型'] },
  {
    pattern:
      /(?:(?<![A-Z0-9])CR\s*铁甲万能侠|(?<=(?:魔神|铁甲万能侠|大魔神|合金|机甲|放大版)[^\n]{0,30})(?<![A-Z0-9])CR02(?![A-Z0-9])|(?<![A-Z0-9])CR02(?![A-Z0-9])(?=[^\n]{0,30}(?:魔神|铁甲万能侠|大魔神|合金|机甲|放大版)))/gi,
    reason: 'bootleg:third_party_cr',
    safeContains: ['非CR', '非CR02'],
  },
  {
    pattern:
      /(?:玄风(?=[^\n]{0,35}(?:高达|敢达|拼装|模型|机甲|(?<![A-Z0-9])(?:HG|RG|MG|PG|MB)(?![A-Z0-9])))|(?<=(?:高达|敢达|拼装|模型|机甲|(?<![A-Z0-9])(?:HG|RG|MG|PG|MB)(?![A-Z0-9]))[^\n]{0,35})玄风)/gi,
    reason: 'bootleg:third_party_xuanfeng',
    safeContains: ['非玄风'],
  },
  { keyword: '赤匠', reason: 'bootleg:third_party_chijiang', safeContains: ['非赤匠'] },
  { keyword: '伊达斯科技', reason: 'bootleg:third_party_yidas', safeContains: ['非伊达斯科技'] },
  {
    pattern:
      /(?:(?<=(?:合金|强袭|1\s*[/／:：]\s*72|蓝武士|MCSHOW|MOSHOW)[^\n]{0,30})(?<![A-Z0-9-])MS\s*2\.0(?![0-9.])|(?<![A-Z0-9-])MS\s*2\.0(?![0-9.])(?=[^\n]{0,30}(?:合金|强袭|1\s*[/／:：]\s*72|蓝武士|MCSHOW|MOSHOW)))/gi,
    reason: 'bootleg:third_party_ms20',
    safeContains: ['非MS2.0', '非MS 2.0'],
  },
  { keyword: '造梦工坊', reason: 'bootleg:third_party_zaomeng', safeContains: ['非造梦工坊'] },
  {
    pattern:
      /(?<![A-Z0-9])NEX(?![A-Z])(?:\s*1\s*[/／:：]\s*(?:144|100|60|72)(?!\d)|(?=[^\n]{0,35}(?:拼装|战士|强袭|高达|敢达|骨架)))/gi,
    reason: 'bootleg:third_party_nex',
    safeContains: ['非NEX', '不是NEX'],
  },
  {
    pattern: /(?<![A-Z0-9])MKMC(?![A-Z0-9])/gi,
    reason: 'bootleg:third_party_mkmc',
    safeContains: ['非MKMC', '不是MKMC'],
  },
  { keyword: '木公开物', reason: 'bootleg:third_party_mugong', safeContains: ['非木公开物'] },
  // 179 (#26-#30): 第三方品牌与国创模型黑名单补漏（带安全语境边界，严防误伤 AK47 / 水瓶座卡妙 / 赠品水贴）
  {
    pattern:
      /(?<![A-Z0-9])AK(?:\s*(?:MB|MG|RG|HG|PG)(?![A-Z0-9])|(?![A-Z0-9])(?=[^\n]{0,35}(?:马甲|改件|配件包)))/gi,
    reason: 'bootleg:third_party_ak',
    safeContains: ['非AK', '不是AK'],
  },
  {
    pattern:
      /(?:爆热模型|(?<=(?:高达|敢达|拼装|模型|神高达|合金骨架|MB\s*造型|1\s*[/／:：]\s*100)[^\n]{0,25})卡妙|卡妙(?=[^\n]{0,25}(?:高达|敢达|拼装|模型|神高达|合金骨架|MB\s*造型|1\s*[/／:：]\s*100)))/gi,
    reason: 'bootleg:third_party_baore',
    safeContains: ['非爆热模型', '非卡妙'],
  },
  {
    pattern:
      /(?:育胶造型|雄鹰脉冲(?=[^\n]{0,30}(?:拼装|模型|合金骨架|板喷|版喷|脉冲|高达|敢达|1\s*[/／:：]\s*100))|(?<=(?:拼装|模型|合金骨架|板喷|版喷|高达|敢达)[^\n]{0,30})雄鹰脉冲)/gi,
    reason: 'bootleg:third_party_yujiao',
    safeContains: ['非育胶造型', '非雄鹰脉冲'],
  },
  {
    pattern: /招财猫玩具|(?<![A-Z0-9])LUCKY\s*CAT(?![A-Z0-9])/gi,
    reason: 'bootleg:third_party_luckycat',
    safeContains: ['非招财猫玩具', '非luckycat', '非LUCKYCAT'],
  },
  {
    pattern: /迪雷克(?:模型)?/g,
    reason: 'bootleg:third_party_dileike',
    safeContains: ['非迪雷克', '非迪雷克模型'],
  },
  { keyword: '国创模型', reason: 'bootleg:domestic_original', safeContains: ['非国创模型'] },
  {
    pattern:
      /(?:(?<=(?:高达|敢达|GUNDAM|PG|MG(?:EX|SD)?|RG|HG(?:UC|CE|IBO|TWFM)?|MB|METAL|机甲|拼装|模型|特效|羽毛|改件|配件|地台|支架|光翼|飞翼|独角兽|强袭|能天使|牛高达|沙扎比)[^\n]{0,40})(?<![A-Z0-9])DDB(?![A-Z0-9])|(?<![A-Z0-9])DDB(?![A-Z0-9])(?=[^\n]{0,40}(?:高达|敢达|GUNDAM|PG|MG(?:EX|SD)?|RG|HG(?:UC|CE|IBO|TWFM)?|MB|METAL|机甲|拼装|模型|特效|羽毛|改件|配件|地台|支架|光翼|飞翼|独角兽|强袭|能天使|牛高达|沙扎比)))/gi,
    reason: 'bootleg:third_party_ddb',
    safeContains: ['非DDB', '不是DDB'],
  },
  {
    pattern: /(?<![A-Z0-9])WG\s*(?:拼装|模型|模玩)/gi,
    reason: 'bootleg:third_party_wg',
    safeContains: ['非WG拼装', '非WG模型', '非WG模玩'],
  },
  {
    pattern: /(?<![A-Z0-9])MB\s*样式/gi,
    reason: 'bootleg:mb_style',
    safeContains: ['非MB样式', '不是MB样式'],
  },
  {
    pattern:
      /(?:港版[^\n]{0,12}台版[^\n]{0,12}日版|港版[^\n]{0,12}日版[^\n]{0,12}台版|台版[^\n]{0,12}港版[^\n]{0,12}日版|台版[^\n]{0,12}日版[^\n]{0,12}港版|日版[^\n]{0,12}港版[^\n]{0,12}台版|日版[^\n]{0,12}台版[^\n]{0,12}港版)/g,
    reason: 'bootleg:multi_region_spam',
  },
  // 非库内系列硬拦截（防止 SDCS / HCM PRO 等高分漂移串台进库内系列）
  {
    pattern: /(?<![A-Z0-9])SD[\s-]*CS(?![A-Z0-9])/gi,
    reason: 'unsupported_series:sdcs',
    safeContains: ['非SDCS', '不是SDCS'],
  },
  {
    pattern: /(?<![A-Z0-9])HCM[\s-]*PRO(?![A-Z0-9])/gi,
    reason: 'unsupported_series:hcm_pro',
    safeContains: ['非HCM PRO', '非HCMPRO', '不是HCM PRO'],
  },
  {
    pattern: /(?<![正成新景精商产藏赠单饰出绝极奖物限])品高(?!达|敢|度|质|级|端|清|配|仿|价)/g,
    reason: 'bootleg:pingao',
    safeContains: ['非品高'],
  },
  { keyword: '妹牌', reason: 'bootleg:third_party_led', safeContains: ['非妹牌'] },
  {
    pattern: /(?<![A-Z0-9])UA牌/gi,
    reason: 'bootleg:third_party_led',
    safeContains: ['非UA牌'],
  },
  {
    pattern: /(?<![A-Z0-9])KOSMOS(?![A-Z0-9])/gi,
    reason: 'bootleg:third_party_led',
    safeContains: ['非KOSMOS', '不是KOSMOS'],
  },
  {
    keyword: '雪焰',
    reason: 'bootleg:third_party_accessory',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非雪焰'],
  },
  { keyword: '终极修复版', reason: 'bootleg:remold', safeContains: ['非终极修复版'] },
  {
    pattern: /(?<!能天使(?:高达)?|EXIA\s*)修复版/gi,
    reason: 'bootleg:remold',
    safeContains: ['非修复版'],
    allowOfficialExpansion: (normalized) => isOfficialBandaiRx78V2FixBatch(normalized),
  },
  { keyword: '差价', reason: 'service_link:price_diff' },
  { keyword: '空盒', reason: 'non_body:empty_box' },
  { keyword: '机箱摆件', reason: 'non_body:display_item', safeContains: ['非机箱摆件'] },
  { keyword: '说明书', reason: 'non_body:manual', safePrefixes: ['含', '带', '附', '送', '有'] },
  {
    keyword: '水贴',
    reason: 'accessory:decal',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
    safeContains: [
      '无水贴',
      '不含水贴',
      '不带水贴',
      '不送水贴',
      '不赠水贴',
      '没有水贴',
      '未含水贴',
      '未带水贴',
      '未配水贴',
      '未送水贴',
      '无配水贴',
      '无送水贴',
      '不配水贴',
    ],
  },
  {
    keyword: '灯组',
    reason: 'accessory:led',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
    safePrefixBridgeRegex: LED_SAFE_PREFIX_BRIDGE_REGEX,
    allowOfficialExpansion: isOfficialBandaiExpansionLed,
  },
  {
    keyword: '展示盒',
    reason: 'accessory:display_case',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
  },
  {
    keyword: '防尘罩',
    reason: 'accessory:display_case',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
  },
  {
    keyword: '支架',
    reason: 'accessory:stand',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
    safePrefixBridgeRegex: STAND_BASE_SAFE_PREFIX_BRIDGE_REGEX,
    safeContains: [
      '无支架',
      '不含支架',
      '不带支架',
      '不送支架',
      '不赠支架',
      '没有支架',
      '未含支架',
      '未带支架',
      '未配支架',
      '未送支架',
      '无配支架',
      '无送支架',
      '不配支架',
    ],
    allowOfficialExpansion: isOfficialBandaiDeluxeStandBundle,
  },
  {
    keyword: '地台',
    reason: 'accessory:base',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
    safePrefixBridgeRegex: STAND_BASE_SAFE_PREFIX_BRIDGE_REGEX,
    safeContains: [
      '基地台场',
      '无地台',
      '不含地台',
      '不带地台',
      '不送地台',
      '不赠地台',
      '没有地台',
      '未含地台',
      '未带地台',
      '未配地台',
      '未送地台',
      '无配地台',
      '无送地台',
      '不配地台',
    ],
    allowOfficialExpansion: isOfficialBandaiDeluxeStandBundle,
  },
  { keyword: '散件', reason: 'non_body:parts' },
  {
    keyword: '板件',
    reason: 'non_body:parts',
    safeContains: ['全新板件', '未拆板件', '完整板件', '全板件'],
  },
  { keyword: '报编号', reason: 'non_body:parts' },
  { keyword: '非整盒', reason: 'non_body:parts' },
  {
    keyword: '零件',
    reason: 'non_body:parts',
    safePrefixes: ['含', '带', '附', '送', '赠', '附带', '附赠'],
  },
  {
    keyword: '替换件',
    reason: 'non_body:parts',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
    safePrefixBridgeRegex: REPLACEMENT_PARTS_SAFE_PREFIX_BRIDGE_REGEX,
    safeContains: ['非替换件', '无替换件', '不含替换件'],
    allowOfficialExpansion: (normalized, idx, matchLength) => {
      const after = normalized.slice(idx + matchLength, idx + matchLength + 4).trim();
      if (
        STANDALONE_SUFFIX_PATTERN.test(after) ||
        PARTS_SPLIT_OR_REPLACEMENT_REGEX.test(normalized)
      ) {
        return false;
      }
      return /(?:替换手|替换脸|替换表情|替换头雕)/.test(normalized);
    },
  },
  {
    keyword: '配件',
    reason: 'accessory:parts',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
    allowOfficialExpansion: isOfficialBandaiExpansionParts,
  },
  // 179 (#32): 模型工具与耗材词拦截（保留“送/赠/附赠”赠品安全前缀）
  {
    keyword: '水口钳',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非水口钳'],
  },
  {
    keyword: '剪钳',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非剪钳'],
  },
  {
    keyword: '渗线液',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非渗线液'],
  },
  {
    keyword: '海绵砂纸',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非海绵砂纸'],
  },
  {
    keyword: '打磨砂纸',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非打磨砂纸'],
  },
  {
    keyword: '补漆笔',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非补漆笔'],
  },
  {
    keyword: '马克笔',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非马克笔'],
  },
  {
    keyword: '水性漆',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非水性漆'],
  },
  {
    keyword: '司特力',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非司特力'],
  },
  {
    pattern: /(?<![A-Z0-9])STEDI(?![A-Z0-9])/gi,
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非STEDI', '非Stedi'],
  },
  {
    keyword: '拼酷',
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非拼酷'],
  },
  {
    pattern: /(?<![A-Z0-9])PIECECOOL(?![A-Z0-9])/gi,
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
    safeContains: ['非PIECECOOL', '非Piececool'],
  },
  {
    pattern:
      /(?:得力|锋芒|蒙玛特)(?=[^\n]{0,30}(?:剪钳|水口钳|模型钳|笔刀|镊子|砂纸|渗线|马克笔|颜料|补漆|补色|模型工具|拼装工具))/g,
    reason: 'non_body:model_tool',
    safePrefixes: ['送', '赠', '附赠'],
  },
  // 改色 / 板喷 / 定制类
  { keyword: '异星电镀', reason: 'custom:commission', safeContains: ['非异星电镀'] },
  { keyword: '改色', reason: 'custom:repaint', safeContains: ['非改色'] },
  { keyword: '板喷', reason: 'custom:pre_painted', safeContains: ['非板喷'] },
  { keyword: '钣喷', reason: 'custom:pre_painted', safeContains: ['非钣喷'] },
  { keyword: '重涂', reason: 'custom:repaint', safeContains: ['非重涂'] },
  { keyword: '喷涂版', reason: 'custom:painted' },
  { keyword: '改件', reason: 'custom:conversion_kit' },
  { keyword: '改造件', reason: 'custom:conversion_kit' },
  { keyword: '蚀刻片', reason: 'custom:conversion_kit', safeContains: ['非蚀刻片'] },
  { keyword: '专用改造', reason: 'custom:conversion_kit', safeContains: ['非专用改造'] },
  { keyword: '细节改造', reason: 'custom:conversion_kit', safeContains: ['非细节改造'] },
  { keyword: '金属补品', reason: 'custom:conversion_kit', safeContains: ['非金属补品'] },
  { keyword: '金属细节', reason: 'custom:conversion_kit', safeContains: ['非金属细节'] },
  { keyword: '金属喷口', reason: 'custom:conversion_kit', safeContains: ['非金属喷口'] },
  { keyword: '树脂件', reason: 'custom:conversion_kit', safeContains: ['非树脂件'] },
  { keyword: '代工', reason: 'custom:commission', safeContains: ['非代工'] },
  {
    pattern: /(?<!万)代拼装?/g,
    reason: 'custom:commission',
    safeContains: ['非代拼', '非代拼装', '不是代拼'],
  },
  { keyword: '免拼装', reason: 'custom:commission', safeContains: ['非免拼装'] },
  { keyword: '免拼成品', reason: 'custom:commission', safeContains: ['非免拼成品'] },
  // 二手 / 中古 / 拆摆等非全新商品过滤（严防误伤「全新未拆封」与盲盒「拆盒未拆袋」）
  { keyword: '二手', reason: 'used:secondhand', safeContains: ['非二手', '不是二手'] },
  { keyword: '中古', reason: 'used:secondhand', safeContains: ['非中古', '不是中古'] },
  {
    keyword: '拆摆',
    reason: 'used:opened',
    safeContains: ['非拆摆', '未拆摆', '无拆摆', '不是拆摆'],
  },
  {
    keyword: '拆检',
    reason: 'used:opened',
    safeContains: ['非拆检', '未拆检', '无拆检', '不是拆检'],
  },
  {
    keyword: '仅开盒',
    reason: 'used:opened',
    safeContains: ['非仅开盒', '未开盒'],
  },
  {
    pattern: /(?<![未非无不])(?:已拆封|已开封|拆封过|开封过|仅拆封|仅开封)/g,
    reason: 'used:opened',
    safeContains: ['全新未拆封', '全新未开封', '未拆封', '未开封'],
  },
  { keyword: '个人闲置', reason: 'used:secondhand', safeContains: ['非个人闲置'] },
  { keyword: '退坑回血', reason: 'used:secondhand' },
  // 补件 / 缺件 / 非全新类
  {
    keyword: '补件',
    reason: 'non_body:replacement_part',
    safeContains: ['支持补件', '免费补件', '包补件', '可补件', '缺件包补'],
  },
  {
    keyword: '缺件',
    reason: 'incomplete:missing_parts',
    safeContains: ['无缺件', '缺件包补', '缺件补发', '不缺件'],
  },
  {
    keyword: '断件',
    reason: 'incomplete:broken_parts',
    safeContains: ['无断件', '不断件'],
  },
  { keyword: '白件', reason: 'non_body:unpainted_resin', safeContains: ['非白件'] },
  {
    keyword: '残次',
    reason: 'incomplete:defective',
    safeContains: ['非残次', '无残次'],
  },
  { keyword: '尸体', reason: 'incomplete:junk_parts' },
  {
    keyword: '素组',
    reason: 'incomplete:assembled',
    safeContains: ['非素组', '未素组', '不是素组'],
  },
  { keyword: '已拼', reason: 'incomplete:assembled', safeContains: ['非已拼'] },
  {
    keyword: '半成品',
    reason: 'incomplete:half_built',
    safeContains: ['非半成品'],
  },
  { keyword: '剪件', reason: 'incomplete:cut_parts', safeContains: ['无剪件', '未剪件'] },
  { keyword: '拆板', reason: 'incomplete:opened_runner', safeContains: ['未拆板', '无拆板'] },
  {
    keyword: '无盒',
    reason: 'incomplete:no_box',
    safeContains: ['非无盒'],
  },
  {
    keyword: '单主体',
    reason: 'incomplete:body_only',
    safeContains: ['非单主体', '不是单主体'],
  },
];

/**
 * 规范化商品标题：
 * - Unicode NFKC（全角转半角）
 * - 去除零宽字符、软连字符与 BOM，统一连字符
 * - 折叠多余空白
 */
export function normalizeOfferTitle(title: string): string {
  return title
    .normalize('NFKC')
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 生成用于同店去重的标题指纹：
 * - 使用 JSON.stringify 避免分隔符碰撞
 * - 当 shopName 缺失时附带稳定商品标识（淘宝动态前缀 ID 提取稳定后缀），避免跨店误合并同时可合并同商品前缀漂移
 */
export function buildOfferDedupeKey(offer: NormalizedOffer): string {
  const shop = normalizeOfferTitle(offer.shopName ?? '').toLowerCase();
  if (!shop) {
    const stableExternalId =
      offer.platform === PlatformCode.TAOBAO
        ? extractTaobaoStableItemId(offer.externalItemId)
        : offer.externalItemId;
    return JSON.stringify([offer.platform, '__no_shop__', stableExternalId]);
  }
  const titleKey = normalizeOfferTitle(offer.title)
    .toLowerCase()
    .replace(/[【】[\]()（）\-—_·.,，。!！?？/\\|]+/g, '');
  return JSON.stringify([offer.platform, shop, titleKey]);
}

/**
 * 判断某次命中 [idx, idx + matchLength) 是否被 safeContains 短语安全覆盖：
 * - 若短语本身包含当前命中的词（如“非散货”含“散货”、“支持补件”含“补件”），必须覆盖本次命中区间，防止标题其他位置的恶意词被误放行；
 * - 若短语不含当前命中的词（如“现货全款”豁免“定金”、“缺件包补”豁免“补件”），作为整体语境白名单生效。
 */
function isCoveredBySafeContains(
  normalized: string,
  rule: TitleBlacklistRule,
  idx: number,
  matchLength: number,
): boolean {
  if (!rule.safeContains || rule.safeContains.length === 0) {
    return false;
  }

  const ignoreCase = Boolean(rule.pattern?.ignoreCase);
  const haystack = ignoreCase ? normalized.toUpperCase() : normalized;
  const matchedToken = haystack.slice(idx, idx + matchLength);
  const matchEnd = idx + matchLength;

  for (const rawPhrase of rule.safeContains) {
    const phrase = ignoreCase ? rawPhrase.toUpperCase() : rawPhrase;
    if (!phrase.includes(matchedToken)) {
      if (haystack.includes(phrase)) {
        return true;
      }
      continue;
    }

    let pos = haystack.indexOf(phrase);
    while (pos !== -1) {
      if (pos <= idx && pos + phrase.length >= matchEnd) {
        return true;
      }
      pos = haystack.indexOf(phrase, pos + 1);
    }
  }

  return false;
}

function isSafePrefixOccurrence(
  normalized: string,
  rule: TitleBlacklistRule,
  idx: number,
  matchLength: number,
): boolean {
  if (!rule.safePrefixes || idx === 0) {
    return false;
  }

  const afterKeyword = normalized.slice(idx + matchLength, idx + matchLength + 4);
  if (STANDALONE_SUFFIX_PATTERN.test(afterKeyword.trim())) {
    return false;
  }

  let lookback = normalized.slice(Math.max(0, idx - 12), idx).trimEnd();
  if (rule.safePrefixBridgeRegex) {
    lookback = lookback.replace(rule.safePrefixBridgeRegex, '').trimEnd();
  }
  // 按前缀长度降序匹配，确保“附带”/“附赠”优先于“带”/“赠”，防止“另附带支架”/“单附赠水贴”绕过否定前缀检查
  let matchedPrefix: string | undefined;
  for (const prefix of rule.safePrefixes) {
    if (lookback.endsWith(prefix) && (!matchedPrefix || prefix.length > matchedPrefix.length)) {
      matchedPrefix = prefix;
    }
  }
  if (!matchedPrefix) {
    return false;
  }

  const beforePrefix = lookback.slice(0, lookback.length - matchedPrefix.length).trimEnd();
  if (NEGATED_PREFIX_PATTERN.test(beforePrefix)) {
    return false;
  }

  return true;
}

/**
 * 检查关键词的某一次出现是否处于安全的“随本体附赠”或官方扩展包上下文
 */
function isSafeOccurrence(
  normalized: string,
  rule: TitleBlacklistRule,
  idx: number,
  matchLength: number,
  options?: OfferFilterOptions,
): boolean {
  if (isCoveredBySafeContains(normalized, rule, idx, matchLength)) {
    return true;
  }

  // 支架/地台/水贴否定表述兜底（覆盖含空格或修饰语的“不送透明支架”“不含专用地台”“不含荧光水贴”等；若紧跟“另拍/单拍”等则不豁免）
  if (
    (rule.keyword === '支架' || rule.keyword === '地台' || rule.keyword === '水贴') &&
    idx > 0 &&
    !STANDALONE_SUFFIX_PATTERN.test(
      normalized.slice(idx + matchLength, idx + matchLength + 4).trim(),
    ) &&
    NEGATED_ACCESSORY_BEFORE_REGEX.test(normalized.slice(Math.max(0, idx - 12), idx))
  ) {
    return true;
  }

  if (isSafePrefixOccurrence(normalized, rule, idx, matchLength)) {
    return true;
  }

  if (rule.allowOfficialExpansion?.(normalized, idx, matchLength, options)) {
    return true;
  }

  return false;
}

/**
 * 判断标题是否仅因“官方独立 LED 扩展包豁免”通过了 L0 灯组检查（用于结合价格拦截廉价灯组）
 */
function isStandaloneOfficialLedTitle(normalized: string, options?: OfferFilterOptions): boolean {
  const ledRule = TITLE_BLACKLIST_RULES.find((r) => r.keyword === '灯组');
  if (!ledRule) return false;
  let idx = normalized.indexOf('灯组');
  let sawOfficialStandalone = false;
  while (idx !== -1) {
    if (
      !isCoveredBySafeContains(normalized, ledRule, idx, 2) &&
      !isSafePrefixOccurrence(normalized, ledRule, idx, 2) &&
      ledRule.allowOfficialExpansion?.(normalized, idx, 2, options)
    ) {
      sawOfficialStandalone = true;
    }
    idx = normalized.indexOf('灯组', idx + 2);
  }
  return sawOfficialStandalone;
}

/**
 * 判断标题是否仅因“官方本体豪华特效支架/地台套装豁免”通过了 L0 检查（用于结合价格拦截廉价副厂支架/地台）
 */
function isDeluxeStandOrBaseBundleExemptionTitle(
  normalized: string,
  keyword: '支架' | '地台',
  options?: OfferFilterOptions,
): boolean {
  const rule = TITLE_BLACKLIST_RULES.find((r) => r.keyword === keyword);
  if (!rule) return false;
  let idx = normalized.indexOf(keyword);
  let sawDeluxeBundleExemption = false;
  while (idx !== -1) {
    const negatedBefore =
      idx > 0 &&
      !STANDALONE_SUFFIX_PATTERN.test(normalized.slice(idx + 2, idx + 6).trim()) &&
      NEGATED_ACCESSORY_BEFORE_REGEX.test(normalized.slice(Math.max(0, idx - 12), idx));
    if (
      !isCoveredBySafeContains(normalized, rule, idx, 2) &&
      !negatedBefore &&
      !isSafePrefixOccurrence(normalized, rule, idx, 2) &&
      rule.allowOfficialExpansion?.(normalized, idx, 2, options)
    ) {
      sawDeluxeBundleExemption = true;
    }
    idx = normalized.indexOf(keyword, idx + 2);
  }
  return sawDeluxeBundleExemption;
}

/**
 * 判断标题是否仅因“官方万代扩展套组豁免”通过了 L0 配件检查（用于结合底价门禁拦截廉价散件/副厂配件）
 */
function isStandaloneOfficialExpansionPartsTitle(
  normalized: string,
  options?: OfferFilterOptions,
): boolean {
  const partsRule = TITLE_BLACKLIST_RULES.find((r) => r.keyword === '配件');
  if (!partsRule) return false;
  let idx = normalized.indexOf('配件');
  let sawOfficialExpansionExemption = false;
  while (idx !== -1) {
    if (
      !isCoveredBySafeContains(normalized, partsRule, idx, 2) &&
      !isSafePrefixOccurrence(normalized, partsRule, idx, 2) &&
      partsRule.allowOfficialExpansion?.(normalized, idx, 2, options)
    ) {
      sawOfficialExpansionExemption = true;
    }
    idx = normalized.indexOf('配件', idx + 2);
  }
  return sawOfficialExpansionExemption;
}

function checkOfferTitleInternal(
  title: string,
  options?: OfferFilterOptions,
  skipBaseKeyword = false,
): string | null {
  const normalized = normalizeOfferTitle(title);
  if (!normalized) {
    return 'empty_title';
  }

  for (const rule of TITLE_BLACKLIST_RULES) {
    if (skipBaseKeyword && rule.keyword === '地台') {
      continue;
    }

    if (rule.pattern) {
      const flags = rule.pattern.flags.includes('g')
        ? rule.pattern.flags
        : `${rule.pattern.flags}g`;
      const regex = new RegExp(rule.pattern.source, flags);
      let match: RegExpExecArray | null;
      while ((match = regex.exec(normalized)) !== null) {
        if (match[0].length === 0) {
          regex.lastIndex += 1;
          continue;
        }
        if (!isSafeOccurrence(normalized, rule, match.index, match[0].length, options)) {
          return rule.reason;
        }
      }
      continue;
    }

    if (!rule.keyword) {
      continue;
    }

    let idx = normalized.indexOf(rule.keyword);
    while (idx !== -1) {
      if (!isSafeOccurrence(normalized, rule, idx, rule.keyword.length, options)) {
        return rule.reason;
      }
      idx = normalized.indexOf(rule.keyword, idx + rule.keyword.length);
    }
  }

  return null;
}

/**
 * 判定标题是否为非本体/盗版/改色/残缺商品（定金/尾款/配件/盗版/改色/补件等）
 * 会逐一检查关键词的所有出现位置，只要存在任一非安全出现即拦截
 */
export function checkOfferTitle(title: string, options?: OfferFilterOptions): string | null {
  return checkOfferTitleInternal(title, options, false);
}

/**
 * 179 (#18): 判断被 L0 拦为 accessory:base 的报价是否具备进入「METAL BUILD 海盗高达X3 专属地台放行」候审的资格：
 * - 价格必须 >= 100 元且通过常规价格合法性校验；
 * - 严禁包含显式纯地台/副厂地台/不含本体词，或“地台”紧跟另拍/单拍/单卖、紧前为另/单/仅/纯；
 * - 除“地台”外不得命中任何其他 L0 黑名单规则（如散货/仅开盒/单主体/3D打印/补件等）；
 * - 最终仅在 L1-L3 确认唯一命中「METAL BUILD 海盗高达X3」本体且通过价格守卫时才放行，绝不污染其他 SKU。
 */
export function isMbCrossboneX3BaseExemptionCandidate(
  title: string,
  cnyPriceCents: number,
  options: OfferFilterOptions = {},
): boolean {
  if (
    !Number.isFinite(cnyPriceCents) ||
    cnyPriceCents < MIN_MB_CROSSBONE_X3_BASE_EXEMPTION_PRICE_CENTS
  ) {
    return false;
  }
  if (checkOfferPrice(cnyPriceCents, options) !== null) {
    return false;
  }
  const normalized = normalizeOfferTitle(title);
  if (!normalized || !normalized.includes('地台')) {
    return false;
  }
  if (EXPLICIT_PURE_BASE_FOR_X3_REGEX.test(normalized)) {
    return false;
  }
  let idx = normalized.indexOf('地台');
  while (idx !== -1) {
    const before = normalized.slice(Math.max(0, idx - 2), idx).trimEnd();
    const after = normalized.slice(idx + 2, idx + 6).trim();
    if (/[另单仅纯]$/.test(before) || STANDALONE_SUFFIX_PATTERN.test(after)) {
      return false;
    }
    idx = normalized.indexOf('地台', idx + 2);
  }
  return checkOfferTitleInternal(normalized, options, true) === null;
}

/**
 * 校验人民币整数分价格是否异常
 * 返回 null 表示正常；否则返回具体 rejectReason
 */
export function checkOfferPrice(
  cnyPriceCents: number,
  options: OfferFilterOptions = {},
): string | null {
  if (!Number.isFinite(cnyPriceCents) || !Number.isInteger(cnyPriceCents) || cnyPriceCents <= 0) {
    return 'invalid_price';
  }

  if (cnyPriceCents > MAX_PRICE_CENTS) {
    return 'price_overflow';
  }

  const minValid = options.minValidPriceCents ?? DEFAULT_MIN_VALID_PRICE_CENTS;
  if (!Number.isFinite(minValid) || minValid <= 0) {
    throw new RangeError('minValidPriceCents must be a positive finite number');
  }
  if (cnyPriceCents < minValid) {
    return 'price_too_low';
  }

  if (options.officialPriceCents !== null && options.officialPriceCents !== undefined) {
    const official = options.officialPriceCents;
    if (!Number.isFinite(official) || official <= 0) {
      throw new RangeError('officialPriceCents must be a positive finite number');
    }

    const minRatio = options.minOfficialRatio ?? 0.25;
    const maxRatio = options.maxOfficialRatio ?? 5.0;
    if (
      !Number.isFinite(minRatio) ||
      !Number.isFinite(maxRatio) ||
      minRatio <= 0 ||
      maxRatio <= 0 ||
      minRatio > maxRatio
    ) {
      throw new RangeError('official price ratios must be positive and min <= max');
    }

    if (cnyPriceCents < Math.floor(official * minRatio)) {
      return 'outlier_below_official';
    }
    if (cnyPriceCents > Math.ceil(official * maxRatio)) {
      return 'outlier_above_official';
    }
  }

  return null;
}

/**
 * 过滤非本体与异常报价，并对同平台同店铺重复铺货与淘宝同稳定后缀重复报价保留最低有效价
 */
export function filterAndDedupeOffers(
  offers: NormalizedOffer[],
  options: OfferFilterOptions = {},
): OfferFilterResult {
  const rejected: RejectedOffer[] = [];
  const bestByKey = new Map<string, { offer: NormalizedOffer; cnyPriceCents: number }>();
  const keyByTaobaoStableId = new Map<string, string>();

  for (const offer of offers) {
    const titleReason = checkOfferTitle(offer.title, options);
    if (titleReason) {
      rejected.push({ offer, reason: titleReason });
      continue;
    }

    let cnyPriceCents: number;
    try {
      cnyPriceCents = convertToCnyCents(offer.originalPriceAmount, offer.currency as CurrencyCode);
    } catch {
      rejected.push({ offer, reason: 'invalid_currency_amount' });
      continue;
    }

    const priceReason = checkOfferPrice(cnyPriceCents, options);
    if (priceReason) {
      rejected.push({ offer, reason: priceReason });
      continue;
    }

    // 廉价独立 LED 灯组（< 100 元）即使含万代字样也视为副厂/廉价灯组拦截
    const normalizedTitle = normalizeOfferTitle(offer.title);
    if (
      cnyPriceCents < MIN_OFFICIAL_STANDALONE_LED_PRICE_CENTS &&
      isStandaloneOfficialLedTitle(normalizedTitle, options)
    ) {
      rejected.push({ offer, reason: 'accessory:led' });
      continue;
    }
    // 廉价支架/地台链接（< 100 元）不得借豪华特效套装豁免绕过 accessory:stand / accessory:base
    if (
      cnyPriceCents < MIN_OFFICIAL_DELUXE_STAND_BUNDLE_PRICE_CENTS &&
      isDeluxeStandOrBaseBundleExemptionTitle(normalizedTitle, '支架', options)
    ) {
      rejected.push({ offer, reason: 'accessory:stand' });
      continue;
    }
    if (
      cnyPriceCents < MIN_OFFICIAL_DELUXE_STAND_BUNDLE_PRICE_CENTS &&
      isDeluxeStandOrBaseBundleExemptionTitle(normalizedTitle, '地台', options)
    ) {
      rejected.push({ offer, reason: 'accessory:base' });
      continue;
    }
    // 廉价扩展配件包（RG/MG/PG/成品线 < 50 元，HG/EG/SD < 15 元）不得借官方扩展套组豁免绕过 accessory:parts
    if (isStandaloneOfficialExpansionPartsTitle(normalizedTitle, options)) {
      const minExpansionPriceCents = LOW_PRICE_EXPANSION_GRADE_REGEX.test(normalizedTitle)
        ? MIN_OFFICIAL_HG_EXPANSION_PARTS_PRICE_CENTS
        : MIN_OFFICIAL_EXPANSION_PARTS_PRICE_CENTS;
      if (cnyPriceCents < minExpansionPriceCents) {
        rejected.push({ offer, reason: 'accessory:parts' });
        continue;
      }
    }

    const taobaoStableId =
      offer.platform === PlatformCode.TAOBAO && isTaobaoDynamicItemId(offer.externalItemId)
        ? extractTaobaoStableItemId(offer.externalItemId)
        : null;
    const rawKey = buildOfferDedupeKey(offer);
    const key =
      taobaoStableId && keyByTaobaoStableId.has(taobaoStableId)
        ? keyByTaobaoStableId.get(taobaoStableId)!
        : rawKey;

    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, { offer, cnyPriceCents });
      if (taobaoStableId) {
        keyByTaobaoStableId.set(taobaoStableId, key);
      }
    } else if (cnyPriceCents < existing.cnyPriceCents) {
      rejected.push({ offer: existing.offer, reason: 'duplicate_higher_price' });
      bestByKey.set(key, { offer, cnyPriceCents });
      if (taobaoStableId) {
        keyByTaobaoStableId.set(taobaoStableId, key);
      }
    } else {
      rejected.push({ offer, reason: 'duplicate_higher_price' });
    }
  }

  return {
    kept: Array.from(bestByKey.values()).map((entry) => entry.offer),
    rejected,
  };
}
