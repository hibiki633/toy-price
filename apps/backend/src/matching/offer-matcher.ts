import { normalizeOfferTitle } from '../adapters/offer-filter';
import type { NormalizedOffer } from '../adapters/platform-adapter.interface';
import { hasLineAnchorMatch, MB_BORROWED_STYLE_REGEX } from './line-anchor-dictionary';
import {
  type AliasCanonicalEntry,
  BARE_MS_SHORT_NAME_PATTERNS,
  BLINDBOX_BRAND_PATTERNS,
  BLINDBOX_IP_PATTERNS,
  BLINDBOX_NON_TOY_REGEX,
  BLINDBOX_SPEC_MIN_PRICE_CENTS,
  BLINDBOX_SPEC_PATTERNS,
  EXPANSION_VARIANT_KEYS,
  EXPLICIT_COLLAB_MARKER_REGEX,
  GRADE_PATTERNS,
  GUNDAM_ALIAS_CANONICAL,
  GUNDAM_ASYMMETRIC_FLAGS,
  GUNDAM_BRAND_PATTERNS,
  GUNDAM_BUNDLE_PATTERNS,
  GUNDAM_CHANNEL_FLAGS,
  GUNDAM_COLLAB_PATTERNS,
  GUNDAM_EXPANSION_MIN_PRICE_CENTS,
  GUNDAM_FINISH_FLAGS,
  GUNDAM_FLAG_PATTERNS,
  GUNDAM_GRADE_MIN_PRICE_CENTS,
  GUNDAM_MS_ALIAS_CANONICAL,
  GUNDAM_SERIES_SUBTITLE_UNICORN_REGEX,
  GUNDAM_VARIANT_PATTERNS,
  GUNDAM_VERSION_PATTERNS,
  GUNDAM_WORK_SERIES,
  MODEL_CODE_FALSE_POSITIVES,
  NEGATED_BANDAI_REGEX,
  NEGATED_BRAND_REGEX,
  NEGATED_GRADE_PATTERNS,
  NEGATED_PGU_REGEX,
  PRIZE_FIGURE_REGEX,
  SERIES_NOISE_PATTERNS,
  TOKUSATSU_KAIJU_PATTERNS,
  VALID_MS_PILOT_PAIRS,
} from './matching-dictionaries';
import {
  type BlindBoxSignals,
  type BlindBoxSpec,
  type ClassificationResult,
  DEFAULT_MATCH_POLICY,
  type Determinacy,
  type DimensionName,
  type DimensionResult,
  type Grade,
  type GundamFlag,
  type GundamSignals,
  type MatchPolicy,
  type OfferCategory,
  type OfferSignals,
  type PriceGuardStatus,
  type ProductMatchProjection,
  type ProductSignals,
  type Scale,
  type ScoredCandidate,
} from './matching.types';

function roundScore(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function uniqueOrdered<T>(items: readonly T[]): T[] {
  return Array.from(new Set(items));
}

function maskSpan(text: string, start: number, length: number): string {
  return `${text.slice(0, start)}${' '.repeat(length)}${text.slice(start + length)}`;
}

/**
 * 全局高达/玩具语义归一化（用于信号提取，不改变原始展示标题）：
 * - 中文周年数字归一化：十周年 ↔ 10周年（含二十/三十/四十/五十周年）
 * - 英文周年后缀归一化：10th/20th/30th/35th/40th/50th ↔ N周年
 * - 中文号机编号归一化：二号机 ↔ 2号机、三号机 ↔ 3号机、四号机 ↔ 4号机（含六/八/十三号机）
 * - 型号符号与繁简归一化：海盗X-1 ↔ 海盗X1、F-91 ↔ F91、武裝/裝備 ↔ 武装/装备
 */
export function normalizeGundamSemantics(text: string): string {
  return text
    .replace(/武裝/g, '武装')
    .replace(/裝備/g, '装备')
    .replace(/五十\s*周年/g, '50周年')
    .replace(/四十\s*周年/g, '40周年')
    .replace(/三十\s*周年/g, '30周年')
    .replace(/二十\s*周年/g, '20周年')
    .replace(/(?<![一二三四五六七八九\d])十\s*周年/g, '10周年')
    .replace(/(?<![A-Z0-9])(10|15|20|25|30|35|40|45|50)\s*TH(?![A-Z0-9])/gi, '$1周年')
    .replace(/十三\s*号机/g, '13号机')
    .replace(/(?<![一二三四五六七八九十\d])二\s*号机/g, '2号机')
    .replace(/(?<![一二三四五六七八九十\d])三\s*号机/g, '3号机')
    .replace(/(?<![一二三四五六七八九十\d])四\s*号机/g, '4号机')
    .replace(/(?<![一二三四五六七八九十\d])六\s*号机/g, '6号机')
    .replace(/(?<![一二三四五六七八九十\d])八\s*号机/g, '8号机')
    .replace(/(海盗\s*(?:(?:高|敢)达)?)\s*X-([0123])(?![0-9])/gi, '$1X$2')
    .replace(/(?<![A-Z0-9])F-91(?![A-Z0-9])/gi, 'F91')
    .replace(/(?<![A-Z0-9])H-I([VνΝ])(?![A-Z0-9])/gi, 'Hi-$1')
    .replace(/(?<![A-Z0-9])EIXA(?![A-Z0-9])/gi, 'EXIA')
    .replace(/(?:蜜纳|米娜|密纳|密娜|迷娜)/g, '蜜娜')
    .replace(/红莲圣天八级式/g, '红莲圣天八极式')
    .replace(/(?<![A-Z0-9])I\.?W\.?S\.?P\.?(?![A-Z0-9])/gi, 'I.W.S.P');
}

/** 归一化机体型号编码（剥离连字符与空白转大写，支持 MBF-P-01-Re ↔ MBF-P01-Re 等全库等价比对） */
export function normalizeModelFamilyCode(code: string): string {
  return code.replace(/[\s-]+/g, '').toUpperCase();
}

function hasNormalizedModelFamilyIntersection(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const setB = new Set(b.map(normalizeModelFamilyCode));
  return a.some((item) => setB.has(normalizeModelFamilyCode(item)));
}

/** 校验 EAN-13 / JAN-13 条形码校验位 */
export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const digit = Number(code[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return checkDigit === Number(code[12]);
}

/** 校验 12 位 UPC-A 校验位 */
export function isValidUpc12(code: string): boolean {
  if (!/^\d{12}$/.test(code)) return false;
  return isValidEan13(`0${code}`);
}

/** 将合法的 12 位 UPC-A 或 13 位 EAN/JAN-13 统一归一化为 13 位字符串 */
export function normalizeBarcode13(code: string): string {
  const trimmed = code.trim();
  return /^\d{12}$/.test(trimmed) ? `0${trimmed}` : trimmed;
}

/** 从标题提取合法的 13 位 EAN/JAN 或 12 位 UPC-A 条形码 */
export function extractBarcodes(title: string): string[] {
  const normalized = normalizeOfferTitle(title);
  const ean13 = (normalized.match(/(?<!\d)\d{13}(?!\d)/g) ?? []).filter(isValidEan13);
  const upc12 = (normalized.match(/(?<!\d)\d{12}(?!\d)/g) ?? [])
    .filter(isValidUpc12)
    .map(normalizeBarcode13);
  return uniqueOrdered([...ean13, ...upc12]);
}

/** 将文本切分为用于温和相似度比对的词元集合 */
export function tokenizeForSimilarity(text: string): string[] {
  const normalized = normalizeGundamSemantics(normalizeOfferTitle(text))
    .toLowerCase()
    .replace(/[【】[\]()（）\-—_·.,，。!！?？/\\|:：]+/g, ' ');
  const tokens: string[] = [];
  for (const part of normalized.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]+$/.test(part)) {
      if (part.length >= 2) tokens.push(part);
      continue;
    }
    const cjkSegments = part.match(/[\u4e00-\u9fa5]+|[a-z0-9]+/g) ?? [];
    for (const seg of cjkSegments) {
      if (/^[a-z0-9]+$/.test(seg)) {
        if (seg.length >= 2) tokens.push(seg);
      } else if (seg.length <= 2) {
        tokens.push(seg);
      } else {
        for (let i = 0; i < seg.length - 1; i += 1) {
          tokens.push(seg.slice(i, i + 2));
        }
      }
    }
  }
  return uniqueOrdered(tokens);
}

function computeTokenDice(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b);
  let intersection = 0;
  for (const token of a) {
    if (setB.has(token)) intersection += 1;
  }
  return (2 * intersection) / (a.length + b.length);
}

function matchBrandKey(
  normalizedUpper: string,
  patterns: ReadonlyArray<{ key: string; patterns: readonly string[] }>,
): string | null {
  for (const entry of patterns) {
    for (const pat of entry.patterns) {
      const target = pat.toUpperCase();
      if (/^[A-Z0-9\s]+$/.test(target)) {
        const escaped = target.replace(/\s+/g, '\\s*');
        if (new RegExp(`(?<![A-Z0-9])${escaped}(?![A-Z0-9])`).test(normalizedUpper)) {
          return entry.key;
        }
      } else if (normalizedUpper.includes(target)) {
        return entry.key;
      }
    }
  }
  return null;
}

const PGU_DEFAULT_VERSION_REGEX = /(?<![A-Z0-9])PG(?:\s*UNLEASHED|U)(?![A-Z0-9])/i;
const PGU_RX78_2_CONTEXT_REGEX = /(?<![A-Z0-9])RX[\s-]?78[\s-]?2(?![0-9A-Z])|元祖/i;
const RGU_TOKEN_REGEX = /(?<![A-Z0-9])RGU(?![A-Z0-9])/i;
const RG_RX78_40_REGEX =
  /(?<![A-Z0-9])RGU(?![A-Z0-9])|(?<![A-Z0-9])#40(?![0-9])|(?<![A-Z0-9])RG\s*40(?![0-9])/i;
const FUKUOKA_FF_CONTEXT_REGEX =
  /(?<![A-Z0-9])SIDE[\s-]*F(?![A-Z0-9])|福冈(?:牛|沙扎比|限定|立像|基地)/i;
const LIGHTING_DELUXE_REGEX = /灯光版|亮灯版|发光版|带灯版|LIGHTING\s*MODEL/i;
const SEED_20TH_MS_SET_MASK_REGEX =
  /(?:RG\s*)?自由\s*[/／、,+＋\s]*\s*(?:RG\s*)?正义\s*[/／、,+＋\s]*\s*(?:HG\s*)?神意(?:套装|三机)?/gi;
const MODEL_KIT_GRADES: ReadonlySet<Grade> = new Set([
  'PG',
  'MG',
  'MGEX',
  'MGSD',
  'RG',
  'HG',
  'HGUC',
  'HGCE',
  'HGIBO',
  'HGTWFM',
  'FM',
  'RE100',
  'EG',
  'SD',
]);
const MGSD_GRADE_TOKEN_REGEX = /(?<![A-Z0-9])MGSD(?![A-Z0-9])/i;
const MGSD_MULTI_GRADE_CHOICE_REGEX =
  /(?:(?<![A-Z0-9])MG\s*[/／+＋、,，]\s*MGSD|MGSD\s*[/／+＋、,，]\s*(?:MG|SD)|(?<![A-Z0-9])SD\s*[/／+＋、,，]\s*MGSD)(?![A-Z0-9])/i;
const MGSD_MASTER_GRADE_REGEX = /MASTER\s*GRADE/gi;
const MGSD_REDUNDANT_SD_REGEX =
  /(?<![/／+＋、,，和与及A-Z0-9])SD(?=\s*(?:Q版|BB(?!战士)|高达|敢达|拼装|模型|系列))/gi;
const GUNDAM_MS_ALIAS_KEY_SET: ReadonlySet<string> = new Set(
  GUNDAM_MS_ALIAS_CANONICAL.map((entry) => entry.key),
);
const STANDALONE_ACCESSORY_EXPLICIT_REGEX =
  /不含\s*(?:主体|本体|机体|高达本体|模型本体)|(?:无|没|没有)\s*(?:主体|本体)|仅\s*(?:光翼|光之翼|背包|飞行包|飞行背包|配件|部件|配件包|扩展包|装备|武器|特效件|外甲|装甲)|单\s*(?:光翼|光之翼|背包|飞行包|飞行背包|配件|部件|配件包|扩展包)/;
const STANDALONE_PARTS_PACK_REGEX =
  /配件包|可选套装|选项套装|(?<![A-Z0-9])OPTION\s*SET(?![A-Z0-9])/i;
const BODY_INCLUDED_WITH_PARTS_REGEX =
  /(?:含|带|附带|包含)\s*(?:主体|本体)|(?:主体|本体)\s*[+＋&＆]|[+＋&＆]\s*(?:战损用配件|配件包)/;
const BODY_PLUS_ACCESSORY_PRODUCT_REGEX =
  /(?:[+＋&＆]\s*(?:战损用配件|配件包?|武器|特效件|装备))|(?:特效件套装|配件包套装)/;
const PG_EXIA_DELUXE_HINT_REGEX =
  /(?<![A-Z0-9])GEP(?![A-Z0-9])|(?<![非无不没])(?:含|带|配|附带|附赠)\s*(?:原装|官方)?\s*(?:LED|灯组|灯光|灯)/i;
const PG_EXIA_NON_LIGHTING_REGEX = /不含灯|无灯|不带灯|非灯光|普通版/;
const UNICORN_LED_FAMILY_KEYS: ReadonlySet<string> = new Set(['UNICORN', 'BANSHEE', 'PHENEX']);
const UNICORN_MULTI_MS_CONNECTOR_REGEX =
  /(?:套装|含|带|双机|全套|加)[^\n]{0,6}(?:报丧|菲尼克斯|独角兽)|独角兽\s*[/／、,+＋和与及]\s*(?:报丧|菲尼克斯|2号机|3号机)|(?:报丧女妖?|菲尼克斯|2号机|3号机)\s*[/／、,+＋和与及]\s*独角兽/;
const PB_ONLY_MS_ALIASES: ReadonlySet<string> = new Set([
  'PHENEX',
  'GOLD_FRAME',
  'GOLD_FRAME_AMATSU',
  'GOLD_FRAME_AMATSU_HANA',
  'BLUE_FRAME',
  'ZETA_3',
  'EVANGELION_04',
  'RX78_3',
  'RX78_CA',
  'MASS_PRODUCTION_ZGOK',
]);
const NEGATED_GRADE_CONTINUATION_BRIDGE_REGEX =
  /^(?:[\s/／、,+＋|｜和与及]|万代|BANDAI|1\s*[/／:：]\s*(?:12|48|60|72|100|144)(?!\d))+/i;
const NEGATED_GRADE_SINGLE_TOKENS: ReadonlyArray<{ grade: Grade; regex: RegExp }> = [
  {
    grade: 'METAL_ROBOT_SPIRITS',
    regex: /^(?:METAL\s*ROBOT(?:\s*(?:魂|SPIRITS|TAMASHII))?|金属\s*ROBOT\s*魂|MR\s*魂)/i,
  },
  { grade: 'METAL_BUILD', regex: /^(?:METAL\s*BUILD|DRAGON\s*SCALE|龙鳞|MB(?![A-Z]))/i },
  { grade: 'METAL_STRUCTURE', regex: /^(?:解体匠机|METAL\s*STRUCTURE(?![A-Z]))/i },
  { grade: 'ROBOT_SPIRITS', regex: /^(?:ROBOT\s*(?:魂|SPIRITS|TAMASHII)|RO魂|R\s*魂)/i },
  {
    grade: 'GFFMC',
    regex: /^(?:G\.?F\.?F\.?M\.?C\.?(?![A-Z])|FIX\s*FIGURATION|METAL\s*COMPOSITE|FIX金属)/i,
  },
  { grade: 'SR_CHOGOKIN', regex: /^(?:SR\s*超合金|SUPER\s*ROBOT\s*CHOGOKIN(?![A-Z]))/i },
  {
    grade: 'SOUL_OF_CHOGOKIN',
    regex: /^(?:超合金魂|SOUL\s*OF\s*CHOGOKIN(?![A-Z])|S\.?O\.?C\.?(?![A-Z]))/i,
  },
  { grade: 'CHOGOKIN', regex: /^(?:超合金|CHOGOKIN(?![A-Z0-9∞]))/i },
  { grade: 'FIGUARTS_ZERO', regex: /^FIGUARTS\s*ZERO(?:\s*EX)?(?![A-Z])/i },
  {
    grade: 'SHF',
    regex: /^(?:S\.?H\.?\s*FIGUARTS|SHFIGUARTS(?![A-Z])|S\.?H\.?F\.?(?![A-Z]))/i,
  },
  { grade: 'HIRM', regex: /^(?:HI[\s-]*RESOLUTION(?:\s*MODEL)?(?![A-Z])|HIRM(?![A-Z]))/i },
  { grade: 'MEGA_SIZE', regex: /^MEGA\s*SIZE(?:\s*MODEL)?(?![A-Z])/i },
  { grade: 'MGEX', regex: /^MGEX(?![A-Z])/i },
  { grade: 'MGSD', regex: /^MGSD(?![A-Z])/i },
  { grade: 'HGUC', regex: /^HGUC(?![A-Z])/i },
  { grade: 'HGCE', regex: /^HGCE(?![A-Z])/i },
  { grade: 'HGIBO', regex: /^HGIBO(?![A-Z])/i },
  { grade: 'HGTWFM', regex: /^HGTWFM(?![A-Z])/i },
  { grade: 'RE100', regex: /^RE\s*[/-]?\s*100(?![0-9])/i },
  { grade: 'PG', regex: /^(?:PG(?!(?:\s*UNLEASHED|U|[A-Z]))|PERFECT\s*GRADE(?![A-Z]))/i },
  { grade: 'MG', regex: /^(?:MG(?![A-Z])|MASTER\s*GRADE(?![A-Z]))/i },
  { grade: 'RG', regex: /^(?:RG(?![A-Z])|REAL\s*GRADE(?![A-Z]))/i },
  { grade: 'HG', regex: /^(?:HG(?![A-Z])|HIGH\s*GRADE(?![A-Z]))/i },
  { grade: 'FM', regex: /^(?:FM(?![A-Z])|FULL\s*MECHANICS(?![A-Z]))/i },
  { grade: 'EG', regex: /^(?:EG(?![A-Z])|ENTRY\s*GRADE(?![A-Z]))/i },
  { grade: 'SD', regex: /^(?:SD(?![A-Z])|BB战士)/i },
];
const TRANS_AM_COLOR_CLEAR_REGEX = /彩透|彩色透/;
const TRANS_AM_DUAL_CLEAR_FAMILY_KEYS: ReadonlySet<string> = new Set([
  'OO_RAISER',
  'EXIA',
  'OO_QANT',
]);
const CROSSBONE_UNIT_MODEL_REGEX =
  /(?:海盗\s*(?:(?:高|敢)达)?|(?<![A-Z0-9])CROSSBONE(?:\s*GUNDAM)?)\s*X-?([0123])(?![0-9])/gi;
const FA_93_HWS_REGEX = /(?<![A-Z0-9])FA-?93\s*HWS(?![A-Z0-9])/gi;
const MB_CHOGOKIN_REAL_LINE_REGEX = /(?:DX\s*超合金|SR\s*超合金|超合金\s*ANIMA|超合金\s*[×xX])/i;
const CHOGOKIN_50TH_REGEX = /超合金\s*50\s*周年/i;
const MB_SEVEN_SWORD_G_REGEX =
  /(?:(?:七剑|7剑)\s*型?\s*[/／]?\s*G(?![A-Z0-9])|SEVEN\s*SWORDS?\s*[/／]?\s*G(?![A-Z0-9])|(?<![A-Z0-9])7SG(?:D2)?(?![A-Z0-9]))/i;
const ANNIVERSARY_NUMBER_REGEX =
  /(?<![非无不])(?<!店铺\s*)(10|15|20|25|30|35|40|45|50)\s*周年(?!庆)/;
const ALTERNATIVE_STRIKE_CONTEXT_REGEX = /ALTERNATIVE\s*(?:STRIKE|强袭)/gi;
const MB_REDUNDANT_EVENT_COLLAB_KEYS: ReadonlySet<string> = new Set([
  'SOUL_RED',
  'SOUL_BLUE',
  'FESTIVAL',
  'REVIVAL',
  'STORE_LIMITED',
  'CONCEPT_2',
  'SNOW_SPARKLE',
  'HEINE',
  'HARRISON',
  'CHRONICLE_WHITE',
  'ARBALEST_COLOR',
  'EDITION_2020',
  'TRANS_AM',
  'ANNIVERSARY',
  'CLIMAX_BATTLE',
  'FULL_PARTICLE',
  'RE_PACKAGE',
  'HYPER_MODE',
]);
const EVA_CONTEXT_REGEX = /(?<![A-Z0-9])EVA(?:NGELION)?(?![A-Z])|福音战士|天鹰战士/i;
const EVA_WEAPON_PACK_REGEX = /(?:专用)?(?:武装套装|武器配件包|武器包|武装包|武器套装)/;
const EVA_UNIT_ALIASES: ReadonlySet<string> = new Set([
  'EVANGELION_00',
  'EVANGELION_01',
  'EVANGELION_02',
]);
const HI_NU_HEAVY_NU_REGEX = /重装?牛(?:(?:高|敢)达)?/g;
const MB_HI_NU_EXPO_CONTEXT_REGEX =
  /(?<!\d)2026(?:版)?(?!\d)|(?<![A-Z0-9])CTM(?:\s*(?:限定|魂商店))?(?![A-Z0-9])|(?<![A-Z0-9])EXPO(?![A-Z0-9])/i;
const MB_HI_NU_HWS_EXPANSION_HINT_REGEX =
  /(?<![A-Z0-9])HWS\s*(?:重装)?(?:装备|配件包?|可选配件包?|组件|武装)/i;
const ASTRAEA_DARK_REGEX =
  /(?:黑暗|黑色|黑正妹|(?<![A-Z0-9])TYPE-X(?![A-Z0-9])|(?<![A-Z0-9])GNY-001X(?![A-Z0-9]))/i;
const ASTRAEA_WHITE_REGEX =
  /(?:白色|白正妹|GN\s*HIGH\s*MEGA\s*LAUNCHE(?:R)?|原型\s*GN\s*粒子米\s*发射器|粒子米\s*发射器)/i;
const ASTRAEA_II_REGEX =
  /(?:正义女神(?:(?:高|敢)达)?\s*(?:II|Ⅱ|2型?|2号机)|(?<![A-Z0-9])II\s*2型|2型\s*II|(?<!高机动)试验机)/i;
const ASTRAEA_F_REGEX =
  /(?:红正妹|正义女神(?:(?:高|敢)达)?\s*F(?:型|(?![A-Z0-9]))|(?<![A-Z0-9])GNY-001F(?![A-Z0-9])|HEAVY\s*WEAPON\s*SET)/i;
const ASTRAEA_BODY_PLUS_XN_REGEX = /[+＋&＆]\s*试作\s*XN/i;
const EXIA_NON_R3_REPAIR_VARIANT_KEYS: ReadonlySet<string> = new Set([
  'REPAIR',
  'REPAIR_1',
  'REPAIR_2',
  'REPAIR_4',
]);
const REPAIR_NUMBERED_VARIANT_KEYS: ReadonlySet<string> = new Set([
  'REPAIR_1',
  'REPAIR_2',
  'REPAIR_3',
  'REPAIR_4',
]);
const MB_STRIKE_AILE_BODY_REGEX = /翔翼型?|空装|空战型?/;
const MB_STRIKE_BARE_HINT_REGEX = /裸装|裸强/;
const MB_STRIKE_HELIOPOLIS_TNT_REGEX =
  /赫利奥波利斯|(?<![A-Z0-9])HELIOPOLIS(?![A-Z0-9])|(?<![A-Z0-9])TNT(?![A-Z0-9])/i;
const MB_SF_WINGS_2024_NEW_REGEX =
  /2024\s*新版|新版\s*2024|(?<!\d)2024(?!\d)\s*光之?翼|光之?翼\s*2024|(?<!\d)2024\s*版/i;
const MB_00R_2011_EXPLICIT_HINT_REGEX =
  /(?<!\d)2011(?!\d)|初版|老版|(?<![A-Z0-9])TAMASHII(?![A-Z0-9])/i;
const MB_METAL_TOKEN_REGEX = /(?<![A-Z])METAL(?![A-Z])/i;
const MB_MBBUILD_TOKEN_REGEX = /(?<![A-Z])MBBUILD(?![A-Z])/i;
const MB_ASTRAY_DUAL_PACK_CONTEXT_REGEX =
  /(?:背包|配件包|SNIPER\s*PACK|(?:LOHENGRIN|LOENGRAUN)\s*LAUNCHER)/i;
const MB_ASTRAY_DUAL_PACK_BUNDLE_GUARD_REGEX =
  /(?:(?<!不含|不带|没有|无|没)\s*本体|打包|合售|双机)/;
const MB_ASTRAY_DUAL_HOST_PAIR_REGEX =
  /(?:强袭(?:(?:高|敢)达)?|STRIKE|GAT-X105|(?:红|蓝|金)(?:色)?异端(?:(?:高|敢)达)?(?:二型\s*R|2R|改)?|异端(?:(?:高|敢)达)?(?:红|蓝|金)色机(?:二型\s*R|2R|改)?|ASTRAY)\s*[+＋、]\s*(?:强袭(?:(?:高|敢)达)?|STRIKE|GAT-X105|(?:红|蓝|金)(?:色)?异端(?:(?:高|敢)达)?(?:二型\s*R|2R|改)?|异端(?:(?:高|敢)达)?(?:红|蓝|金)色机(?:二型\s*R|2R|改)?|ASTRAY)/i;
const MB_ASTRAY_DUAL_PACK_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'STRIKE',
  'BLUE_FRAME',
  'RED_FRAME',
  'RED_FRAME_KAI',
  'GOLD_FRAME',
]);
const OOTORI_PACK_STANDALONE_REGEX = /凤装(?:强袭)?背包/;
const RG_HINU_MEGA_BAZOOKA_REGEX =
  /超(?:绝|级)?米加(?:粒子炮|发射器|火箭[炮筒](?:发射器)?)|火箭炮|巨型巴祖卡|HYPER\s*MEGA\s*BAZOOKA/i;
const RG_HINU_FIN_FUNNEL_EFFECT_REGEX = /(?:翼状)?浮游炮特效(?:件)?/;
const MB_PROVIDENCE_CLIMAX_HINT_REGEX =
  /(?<![非无不])(?:2025\s*年?\s*(?:会场(?:限定)?|魂展|抽选版?)|抽选版)/i;
const LANCELOT_ZERO_HINT_REGEX = /(?:(?<![A-Z0-9])ZERO(?![A-Z0-9])|零式)/i;
const EXPLICIT_SPEC_II_ENGLISH_REGEX = /(?<![A-Z0-9])SPEC\s*(?:II|2)(?![A-Z0-9]|\.\d)/i;
const SKU_SHIPPING_CODE_FALSE_POSITIVE_REGEX = /^EMA-\d{1,3}$/;
const STRIKE_SKYGRASPER_FAMILY_CODES: ReadonlySet<string> = new Set([
  'MBF-02',
  'GAT-X105',
  'FX-550',
  'E-X01',
]);

function isExpansionVariantKey(variantKey: string | null | undefined): boolean {
  if (!variantKey) return false;
  return variantKey.split('+').some((part) => EXPANSION_VARIANT_KEYS.has(part));
}

function detectStandaloneAccessory(normalized: string): boolean {
  if (STANDALONE_ACCESSORY_EXPLICIT_REGEX.test(normalized)) {
    return true;
  }
  if (
    OOTORI_PACK_STANDALONE_REGEX.test(normalized) &&
    !BODY_INCLUDED_WITH_PARTS_REGEX.test(normalized)
  ) {
    return true;
  }
  if (
    STANDALONE_PARTS_PACK_REGEX.test(normalized) &&
    !BODY_INCLUDED_WITH_PARTS_REGEX.test(normalized)
  ) {
    return true;
  }
  return false;
}

function isOfficialPairedAliases(aliases: readonly string[]): boolean {
  return (
    aliases.length === 2 &&
    aliases.includes('SKYGRASPER') &&
    (aliases.includes('STRIKE') || aliases.includes('STRIKE_ROUGE'))
  );
}

function isOfficialPairedFamilies(families: readonly string[]): boolean {
  return families.length >= 2 && families.every((code) => STRIKE_SKYGRASPER_FAMILY_CODES.has(code));
}

function maskAllMatches(text: string, regex: RegExp): { masked: string; matched: boolean } {
  regex.lastIndex = 0;
  let work = text;
  let matched = false;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(work)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    matched = true;
    work = maskSpan(work, match.index, match[0].length);
    regex.lastIndex = match.index + match[0].length;
  }
  return { masked: work, matched };
}

/**
 * 通用两阶段 canonical 词典提取（长词优先全量遮罩 + 条件兜底）
 */
function extractCanonicalKeys(title: string, entries: readonly AliasCanonicalEntry[]): string[] {
  let work = normalizeGundamSemantics(normalizeOfferTitle(title));
  const keys: string[] = [];

  for (const entry of entries) {
    let matchedEntry = false;
    for (const pat of entry.patterns) {
      pat.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pat.exec(work)) !== null) {
        if (match[0].length === 0) {
          pat.lastIndex += 1;
          continue;
        }
        matchedEntry = true;
        work = maskSpan(work, match.index, match[0].length);
        pat.lastIndex = match.index + match[0].length;
      }
    }
    if (matchedEntry) {
      keys.push(entry.key);
    }
  }

  for (const entry of entries) {
    if (!entry.fallbackPatterns || entry.fallbackPatterns.length === 0) continue;
    if (keys.includes(entry.key)) continue;
    if (entry.fallbackOnlyWhenEmpty && keys.length > 0) {
      continue;
    }
    if (
      entry.fallbackExcludeKeys &&
      entry.fallbackExcludeKeys.some((excluded) => keys.includes(excluded))
    ) {
      continue;
    }
    if (
      entry.fallbackExcludePrefix &&
      keys.some((matched) => matched.startsWith(entry.fallbackExcludePrefix!))
    ) {
      continue;
    }

    let matchedFallback = false;
    for (const pat of entry.fallbackPatterns) {
      pat.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pat.exec(work)) !== null) {
        if (match[0].length === 0) {
          pat.lastIndex += 1;
          continue;
        }
        matchedFallback = true;
        work = maskSpan(work, match.index, match[0].length);
        pat.lastIndex = match.index + match[0].length;
      }
    }
    if (matchedFallback) {
      keys.push(entry.key);
    }
  }

  return uniqueOrdered(keys);
}

/**
 * 提取机体/角色 canonical 别名键：
 * 1. 第一阶段按词典顺序执行主正则并对命中区间等长遮罩，保证长词优先不二次触发短词；
 * 2. 第二阶段对未命中排除前提（如具体奥特曼、黑崎一护、孔巴特拉V）的条目执行兜底正则；
 * 3. 收紧 零号机/初号机/2号机/二号机 -> EVANGELION_*，要求标题具备 EVA/福音战士/天鹰战士/EVANGELION 语境（170 #8）。
 */
export function extractAliasKeys(title: string): string[] {
  const normalized = normalizeGundamSemantics(normalizeOfferTitle(title));
  const raw = extractCanonicalKeys(normalized, GUNDAM_ALIAS_CANONICAL);
  if (!EVA_CONTEXT_REGEX.test(normalized)) {
    return raw.filter((key) => !EVA_UNIT_ALIASES.has(key));
  }
  return raw;
}

/** 提取装备/修复/衍生形态变体键（多变体按字典序稳定拼接，无变体返回 null） */
export function extractVariantKey(title: string): string | null {
  const keys = extractCanonicalKeys(title, GUNDAM_VARIANT_PATTERNS).sort();
  return keys.length > 0 ? keys.join('+') : null;
}

/** 提取联名/特殊涂装/展限纪念版键（多标签按字典序稳定拼接，无标记返回 null） */
export function extractCollabKey(title: string): string | null {
  const keys = extractCanonicalKeys(title, GUNDAM_COLLAB_PATTERNS).sort();
  return keys.length > 0 ? keys.join('+') : null;
}

/** 提取特摄怪兽/反派角色键 */
export function extractKaijuKeys(title: string): string[] {
  return extractCanonicalKeys(title, TOKUSATSU_KAIJU_PATTERNS).sort();
}

/** 提取合拍/多款/选款链接风险标记 */
export function extractBundleTerms(title: string): string[] {
  return extractCanonicalKeys(title, GUNDAM_BUNDLE_PATTERNS).sort();
}

/** 解析高达拼装模型/成品标题特征 */
export function parseGundamSignals(title: string): GundamSignals {
  const normalized = normalizeGundamSemantics(normalizeOfferTitle(title));
  const upper = normalized.toUpperCase();

  // 先遮罩“非万代 / 非海洋堂 / 非kosmos”等否定品牌声明，防止误提为正向品牌
  const { masked: brandWork } = maskAllMatches(upper, NEGATED_BRAND_REGEX);
  const matchedBrand = matchBrandKey(brandWork, GUNDAM_BRAND_PATTERNS);
  const brandKey = matchedBrand ?? (NEGATED_BANDAI_REGEX.test(upper) ? 'NON_BANDAI' : null);

  // 1. 先全量提取并遮罩版本号（同步遮罩 gradeWork 与 codeWork，避免 PGU2.0/MG2.0/RG2.0/HG1.0 紧贴数字阻塞线别边界，同时识别多版本混写冲突）
  const versions: string[] = [];
  let gradeWork = upper;
  let codeWork = upper;
  for (const entry of GUNDAM_VERSION_PATTERNS) {
    entry.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = entry.regex.exec(codeWork)) !== null) {
      if (match[0].length === 0) {
        entry.regex.lastIndex += 1;
        continue;
      }
      versions.push(entry.version);
      gradeWork = maskSpan(gradeWork, match.index, match[0].length);
      codeWork = maskSpan(codeWork, match.index, match[0].length);
      entry.regex.lastIndex = match.index + match[0].length;
    }
  }

  // 先遮罩“非PGU / 非PG UNLEASHED”（仅否定 PGU/Ver.2.0，避免被误提为正向 PGU 或否定掉 PG 1.0）
  const negatedPguResult = maskAllMatches(gradeWork, NEGATED_PGU_REGEX);
  gradeWork = negatedPguResult.masked;

  const uniqueVersions = uniqueOrdered(versions);
  let resolvedVersions = uniqueVersions;
  let version: string | null = resolvedVersions[0] ?? null;
  // 仅对 RX-78-2 / 元祖 语境下的 PGU 默认推导 Ver.2.0（区分 PG 1.0 与 PGU 2.0，避免误伤 PGU ν高达 LED 等无 1.0 对照的商品）
  if (
    !version &&
    PGU_DEFAULT_VERSION_REGEX.test(gradeWork) &&
    PGU_RX78_2_CONTEXT_REGEX.test(upper)
  ) {
    version = 'Ver.2.0';
  } else if (!version && negatedPguResult.matched && PGU_RX78_2_CONTEXT_REGEX.test(upper)) {
    version = 'Ver.1.0';
  }

  // RG 元祖 #40 / RGU 强绑定 Ver.2.0（并与 #01 老版隔离；若标题同现 Ver.1.0 与 #40/RGU 则记入版本冲突）
  const hasRgRx78V2Marker =
    RGU_TOKEN_REGEX.test(gradeWork) ||
    (RG_RX78_40_REGEX.test(upper) &&
      PGU_RX78_2_CONTEXT_REGEX.test(upper) &&
      /(?<![A-Z0-9])RG(?:U|\d{2})?(?![A-Z0-9])/i.test(gradeWork));
  if (hasRgRx78V2Marker) {
    if (!version) {
      version = 'Ver.2.0';
    } else if (!uniqueVersions.includes('Ver.2.0')) {
      uniqueVersions.push('Ver.2.0');
    }
  }

  // 2. 先检测并遮罩前置否定线别（含连续否定，如“非 ROBOT魂 RG”“非HGUC 1/144 RG ROBOT魂”“非 MG/RG/HG”），再提取正向线别
  const negatedGrades: Grade[] = [];
  for (const { grade, regex } of NEGATED_GRADE_PATTERNS) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(gradeWork)) !== null) {
      negatedGrades.push(grade);
      let chainEnd = match.index + match[0].length;
      while (chainEnd < gradeWork.length) {
        const tail = gradeWork.slice(chainEnd);
        const bridgeMatch = NEGATED_GRADE_CONTINUATION_BRIDGE_REGEX.exec(tail);
        if (!bridgeMatch) {
          break;
        }
        const afterBridge = tail.slice(bridgeMatch[0].length);
        let nextToken: { grade: Grade; len: number } | null = null;
        for (const candidate of NEGATED_GRADE_SINGLE_TOKENS) {
          const tokenMatch = candidate.regex.exec(afterBridge);
          if (tokenMatch) {
            nextToken = { grade: candidate.grade, len: tokenMatch[0].length };
            break;
          }
        }
        if (!nextToken) {
          break;
        }
        negatedGrades.push(nextToken.grade);
        chainEnd += bridgeMatch[0].length + nextToken.len;
      }
      gradeWork = maskSpan(gradeWork, match.index, chainEnd - match.index);
      regex.lastIndex = chainEnd;
    }
  }
  const uniqueNegatedGrades = uniqueOrdered(negatedGrades);

  // 先提取合拍词与比例，辅助判定 MGSD 冗余线别吸收条件
  const bundleTerms = extractBundleTerms(normalized);
  const scales: Scale[] = [];
  const scaleRegex = /1\s*[/／:：]\s*(12|48|60|72|100|144)(?!\d)/g;
  let scaleMatch: RegExpExecArray | null;
  while ((scaleMatch = scaleRegex.exec(gradeWork)) !== null) {
    scales.push(`1/${scaleMatch[1]}` as Scale);
  }
  const uniqueScales = uniqueOrdered(scales);

  // 172: 仅吸收 MGSD 同现时的描述性 MASTER GRADE / SD（严格保留独立 MG 与 BB战士 以拦截跨线堆词）
  if (
    MGSD_GRADE_TOKEN_REGEX.test(gradeWork) &&
    bundleTerms.length === 0 &&
    !uniqueScales.includes('1/100') &&
    !MGSD_MULTI_GRADE_CHOICE_REGEX.test(gradeWork)
  ) {
    gradeWork = maskAllMatches(gradeWork, MGSD_MASTER_GRADE_REGEX).masked;
    gradeWork = maskAllMatches(gradeWork, MGSD_REDUNDANT_SD_REGEX).masked;
  }

  // 170 (#1): 提取线别正向锚点前，先遮罩借名修饰（mb.ver / mb风格 / mb样式 / mb造型 / mb改），不算有效 MB 锚点
  gradeWork = maskAllMatches(gradeWork, MB_BORROWED_STYLE_REGEX).masked;

  const grades: Grade[] = [];
  for (const { grade, regex } of GRADE_PATTERNS) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(gradeWork)) !== null) {
      grades.push(grade);
      gradeWork = maskSpan(gradeWork, match.index, match[0].length);
      regex.lastIndex = match.index + match[0].length;
    }
  }
  // 172 (#11): 严格条件兼容乱序粘连 METAL + MBBUILD（仅当两者同时出现且非否定/借名时识别为 METAL_BUILD）
  if (
    !grades.includes('METAL_BUILD') &&
    !uniqueNegatedGrades.includes('METAL_BUILD') &&
    MB_METAL_TOKEN_REGEX.test(gradeWork) &&
    MB_MBBUILD_TOKEN_REGEX.test(gradeWork)
  ) {
    grades.push('METAL_BUILD');
  }
  let uniqueGrades = uniqueOrdered(grades);
  // METAL BUILD 与 METAL ROBOT魂 标题常附带描述性「超合金」或「超合金50周年限定版」；非超合金魂/SR/DX/ANIMA 语境下吸收冗余 CHOGOKIN
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueGrades.includes('CHOGOKIN') &&
    !uniqueGrades.includes('SOUL_OF_CHOGOKIN') &&
    !uniqueGrades.includes('SR_CHOGOKIN') &&
    !uniqueNegatedGrades.includes('METAL_BUILD') &&
    (CHOGOKIN_50TH_REGEX.test(normalized) || !MB_CHOGOKIN_REAL_LINE_REGEX.test(normalized))
  ) {
    uniqueGrades = uniqueGrades.filter((g) => g !== 'CHOGOKIN');
  } else if (
    uniqueGrades.includes('METAL_ROBOT_SPIRITS') &&
    uniqueGrades.includes('CHOGOKIN') &&
    !uniqueGrades.includes('SOUL_OF_CHOGOKIN') &&
    !uniqueGrades.includes('SR_CHOGOKIN') &&
    !uniqueNegatedGrades.includes('METAL_ROBOT_SPIRITS') &&
    (CHOGOKIN_50TH_REGEX.test(normalized) || !MB_CHOGOKIN_REAL_LINE_REGEX.test(normalized))
  ) {
    uniqueGrades = uniqueGrades.filter((g) => g !== 'CHOGOKIN');
  }

  // 4. 提取机体型号与变体（RX-93-v2 / RX-93ff / RX-93 / RX-78-2 / RX-78-3）
  const modelFamilies: string[] = [];
  const modelVariants: string[] = [];

  const hiNuCodeRegex = /(?<![A-Z0-9])RX-93-?[VΝ]-?2(?![A-Z0-9])/g;
  let hiNuMatch: RegExpExecArray | null;
  while ((hiNuMatch = hiNuCodeRegex.exec(codeWork)) !== null) {
    modelFamilies.push('RX-93-V2');
    codeWork = maskSpan(codeWork, hiNuMatch.index, hiNuMatch[0].length);
    hiNuCodeRegex.lastIndex = hiNuMatch.index + hiNuMatch[0].length;
  }

  // 支持 RX-93ff / RX93FF 及 MSN-04FF / MSN04FF（含无连字符写法）与福冈限定 SIDE-F 变体提取
  const ffRx93Regex = /(?<![A-Z0-9])RX[\s-]?93[\s-]?FF(?![A-Z0-9])/g;
  let ffMatch: RegExpExecArray | null;
  while ((ffMatch = ffRx93Regex.exec(codeWork)) !== null) {
    modelFamilies.push('RX-93');
    modelVariants.push('ff');
    codeWork = maskSpan(codeWork, ffMatch.index, ffMatch[0].length);
    ffRx93Regex.lastIndex = ffMatch.index + ffMatch[0].length;
  }

  const ffMsn04Regex = /(?<![A-Z0-9])MSN[\s-]?04[\s-]?FF(?![A-Z0-9])/g;
  let ffSazabiMatch: RegExpExecArray | null;
  while ((ffSazabiMatch = ffMsn04Regex.exec(codeWork)) !== null) {
    modelFamilies.push('MSN-04');
    modelVariants.push('ff');
    codeWork = maskSpan(codeWork, ffSazabiMatch.index, ffSazabiMatch[0].length);
    ffMsn04Regex.lastIndex = ffSazabiMatch.index + ffSazabiMatch[0].length;
  }

  if (FUKUOKA_FF_CONTEXT_REGEX.test(normalized)) {
    modelVariants.push('ff');
  }

  // 完整保留夏亚专用高达型号 RX-78/C.A（兼容 RX-78C.A / RX78/CA / RX-78 CA，避免丢 /C.A 落成 RX-78）
  const rx78CaRegex = /(?<![A-Z0-9])RX[\s-]?78(?:\s*[/／]\s*|\s*)C\.?\s*A\.?(?![A-Z0-9])/g;
  let rx78CaMatch: RegExpExecArray | null;
  while ((rx78CaMatch = rx78CaRegex.exec(codeWork)) !== null) {
    modelFamilies.push('RX-78/C.A');
    codeWork = maskSpan(codeWork, rx78CaMatch.index, rx78CaMatch[0].length);
    rx78CaRegex.lastIndex = rx78CaMatch.index + rx78CaMatch[0].length;
  }

  // 兼容空格/缺连字符写法（如 RX78 2、RX 78 2、RX78-2）
  const rx78SpaceRegex = /(?<![A-Z0-9])RX[\s-]?78[\s-]?([23])(?![0-9A-Z])/g;
  let rx78Match: RegExpExecArray | null;
  while ((rx78Match = rx78SpaceRegex.exec(codeWork)) !== null) {
    modelFamilies.push(`RX-78-${rx78Match[1]}`);
    codeWork = maskSpan(codeWork, rx78Match.index, rx78Match[0].length);
    rx78SpaceRegex.lastIndex = rx78Match.index + rx78Match[0].length;
  }

  // G-3 与 RX-78-3 同机异名归一化折叠（防止同时出现 RX-78-3 与 G-3 时误触发 multi_model）
  const g3FoldRegex = /(?<![A-Z0-9])G-3(?![A-Z0-9])/g;
  let g3Match: RegExpExecArray | null;
  while ((g3Match = g3FoldRegex.exec(codeWork)) !== null) {
    const afterG3 = normalized.slice(
      g3Match.index + g3Match[0].length,
      g3Match.index + g3Match[0].length + 6,
    );
    if (modelFamilies.includes('RX-78-3') || /^\s*(?:高|敢)达/.test(afterG3)) {
      modelFamilies.push('RX-78-3');
      codeWork = maskSpan(codeWork, g3Match.index, g3Match[0].length);
      g3FoldRegex.lastIndex = g3Match.index + g3Match[0].length;
    }
  }

  // 兼容魔蟹空格/无连字符写法（如 MSM 07 / MSM07S → MSM-07 / MSM-07S）
  const msm07Regex = /(?<![A-Z0-9])MSM[\s-]?07(S)?(?![A-Z0-9])/g;
  let msm07Match: RegExpExecArray | null;
  while ((msm07Match = msm07Regex.exec(codeWork)) !== null) {
    modelFamilies.push(msm07Match[1] ? 'MSM-07S' : 'MSM-07');
    codeWork = maskSpan(codeWork, msm07Match.index, msm07Match[0].length);
    msm07Regex.lastIndex = msm07Match.index + msm07Match[0].length;
  }

  // 强袭/突击高达明确语境下兼容缺首字母 G 的截断错拼 AT-X105 → GAT-X105
  if (/强袭|突击|STRIKE/i.test(normalized)) {
    const atX105Regex = /(?<![A-Z0-9])AT-X105(?![A-Z0-9])/g;
    let atX105Match: RegExpExecArray | null;
    while ((atX105Match = atX105Regex.exec(codeWork)) !== null) {
      modelFamilies.push('GAT-X105');
      codeWork = maskSpan(codeWork, atX105Match.index, atX105Match[0].length);
      atX105Regex.lastIndex = atX105Match.index + atX105Match[0].length;
    }
  }

  // FA-93HWS 与 RX-93 归属同一 ν高达 机体家族（与普通牛靠 variantKey='HWS' 严格硬隔离）
  FA_93_HWS_REGEX.lastIndex = 0;
  let fa93Match: RegExpExecArray | null;
  while ((fa93Match = FA_93_HWS_REGEX.exec(codeWork)) !== null) {
    modelFamilies.push('RX-93');
    codeWork = maskSpan(codeWork, fa93Match.index, fa93Match[0].length);
    FA_93_HWS_REGEX.lastIndex = fa93Match.index + fa93Match[0].length;
  }

  // 海盗X1 / 海盗高达X-1 归一化至 XM-X1（同时隔离 X0/X1/X2/X3）
  CROSSBONE_UNIT_MODEL_REGEX.lastIndex = 0;
  let crossboneMatch: RegExpExecArray | null;
  while ((crossboneMatch = CROSSBONE_UNIT_MODEL_REGEX.exec(normalized)) !== null) {
    modelFamilies.push(`XM-X${crossboneMatch[1]}`);
  }

  const genericCodeRegex = /(?<![A-Z0-9])([A-Z]{1,5}(?:-[A-Z0-9]{1,5}){1,3})(?![A-Z0-9])/g;
  let codeMatch: RegExpExecArray | null;
  while ((codeMatch = genericCodeRegex.exec(codeWork)) !== null) {
    const token = codeMatch[1];
    if (
      MODEL_CODE_FALSE_POSITIVES.has(token) ||
      SKU_SHIPPING_CODE_FALSE_POSITIVE_REGEX.test(token) ||
      /^VER-/.test(token) ||
      /^(?:PG|MG|MGEX|MGSD|RG|HG|HGUC|HGCE|HGIBO|HGTWFM|FM|EG|SD|RE|MB|SHF|GFFMC)\d{0,2}-/.test(
        token,
      )
    ) {
      continue;
    }
    if (/^\d+-\d+$/.test(token)) {
      continue;
    }
    modelFamilies.push(token);
  }
  const uniqueFamilies = uniqueOrdered(modelFamilies);
  const uniqueVariants = uniqueOrdered(modelVariants);

  // 5. 提取工艺与限定标记（先匹配基地/PB/钛电镀并遮罩，再匹配通用“限定”与电镀）
  const flags: GundamFlag[] = [];
  let flagWork = normalized;
  for (const entry of GUNDAM_FLAG_PATTERNS) {
    if (entry.negateRegex) {
      entry.negateRegex.lastIndex = 0;
      if (entry.negateRegex.test(flagWork)) {
        continue;
      }
    }
    entry.regex.lastIndex = 0;
    const match = entry.regex.exec(flagWork);
    if (match) {
      flags.push(entry.flag);
      if (
        entry.flag === 'GUNDAM_BASE' ||
        entry.flag === 'PB' ||
        entry.flag === 'TITANIUM' ||
        (entry.flag === 'PLATED' && /机械透明电镀/.test(match[0]))
      ) {
        flagWork = maskSpan(flagWork, match.index, match[0].length);
      }
    }
  }

  // 6. 提取作品线
  let workSeries: string | null = null;
  for (const entry of GUNDAM_WORK_SERIES) {
    entry.regex.lastIndex = 0;
    if (entry.regex.test(normalized)) {
      workSeries = entry.key;
      break;
    }
  }

  // 7. 提取装备/修复/衍生变体键、联名/特殊涂装键、周年数字、怪兽标记、独立配件包与景品线标志
  let variantKey = extractVariantKey(normalized);
  let collabKey = extractCollabKey(normalized);
  const annivNumMatch = ANNIVERSARY_NUMBER_REGEX.exec(normalized);
  let anniversaryNumber: number | null = annivNumMatch ? Number(annivNumMatch[1]) : null;
  const kaijuKeys = extractKaijuKeys(normalized);
  const isPrizeFigure = PRIZE_FIGURE_REGEX.test(normalized);
  const isStandaloneAccessory = detectStandaloneAccessory(normalized);

  // 8. 提取机体/角色别名 canonical 键，豁免合法“机体 + 驾驶员”共现、显式联名角色以及明确作品副标题（如“独角兽高达0096”）
  const rawAliases = extractAliasKeys(normalized);
  let resolvedAliases = rawAliases;
  if (resolvedAliases.length > 1 && resolvedAliases.includes('UNICORN')) {
    const subtitleMasked = maskAllMatches(normalized, GUNDAM_SERIES_SUBTITLE_UNICORN_REGEX);
    if (subtitleMasked.matched && !/独角兽|UNICORN/i.test(subtitleMasked.masked)) {
      resolvedAliases = resolvedAliases.filter((key) => key !== 'UNICORN');
    } else if (
      resolvedAliases.length === 2 &&
      (resolvedAliases.includes('PHENEX') || resolvedAliases.includes('BANSHEE')) &&
      !UNICORN_MULTI_MS_CONNECTOR_REGEX.test(normalized)
    ) {
      // 标题把“3号机菲尼克斯”/“2号机报丧女妖”与“独角兽”分开书写时（如“电镀3号机 菲尼克斯NT拼装独角兽”），折叠通用 UNICORN 避免 multi_model 误杀
      resolvedAliases = resolvedAliases.filter((key) => key !== 'UNICORN');
    }
  }
  // PG 独角兽官方 LED 发光组件通用于独角兽/二号机报丧女妖/三号机菲尼克斯，统一折叠为 UNICORN
  if (
    variantKey === 'LED_UNIT' &&
    uniqueGrades.includes('PG') &&
    resolvedAliases.length > 0 &&
    resolvedAliases.every((key) => UNICORN_LED_FAMILY_KEYS.has(key))
  ) {
    resolvedAliases = ['UNICORN'];
  }
  if (resolvedAliases.length > 1 && !uniqueGrades.includes('SHF')) {
    const allowedPilots = new Set<string>();
    let hasMsAlias = false;
    for (const key of resolvedAliases) {
      if (GUNDAM_MS_ALIAS_KEY_SET.has(key)) {
        hasMsAlias = true;
      }
      const pairedPilots = VALID_MS_PILOT_PAIRS[key];
      if (pairedPilots) {
        for (const pilot of pairedPilots) {
          allowedPilots.add(pilot);
        }
      }
    }
    const suppressMikuAsCollab =
      hasMsAlias &&
      resolvedAliases.includes('ANIME_MIKU') &&
      EXPLICIT_COLLAB_MARKER_REGEX.test(normalized);
    if (allowedPilots.size > 0 || suppressMikuAsCollab) {
      resolvedAliases = resolvedAliases.filter(
        (key) => !allowedPilots.has(key) && !(suppressMikuAsCollab && key === 'ANIME_MIKU'),
      );
    }
  }
  // 仅限标题含 00R + 七剑/7剑 且不含 Raiser/强化模组 语境时，抑制 OO_RAISER 抢占 OO_SEVEN_SWORD
  if (
    resolvedAliases.includes('OO_SEVEN_SWORD') &&
    resolvedAliases.includes('OO_RAISER') &&
    !/(?:RAISER|强化模组|双零强化)/i.test(normalized)
  ) {
    resolvedAliases = resolvedAliases.filter((key) => key !== 'OO_RAISER');
  }
  // 00 XN Raiser 套装内含 GN剑II爆裂步枪时保留主体 OO_XN_RAISER；独立 GN剑II爆裂步枪配件包抑制宿主 OO_SEVEN_SWORD
  if (resolvedAliases.includes('OO_XN_RAISER') && resolvedAliases.includes('GN_SWORD_II_BLASTER')) {
    resolvedAliases = resolvedAliases.filter((key) => key !== 'GN_SWORD_II_BLASTER');
  } else if (
    resolvedAliases.includes('GN_SWORD_II_BLASTER') &&
    resolvedAliases.includes('OO_SEVEN_SWORD')
  ) {
    resolvedAliases = resolvedAliases.filter((key) => key !== 'OO_SEVEN_SWORD');
  }
  // GN ARMS 马甲 E/D/K 配件包抑制宿主能天使/力天使，避免 multi_model 误杀
  if (resolvedAliases.includes('GN_ARMS_TYPE_E') && resolvedAliases.includes('EXIA')) {
    resolvedAliases = resolvedAliases.filter((key) => key !== 'EXIA');
  }
  if (resolvedAliases.includes('GN_ARMS_TYPE_D') && resolvedAliases.includes('DYNAMES')) {
    resolvedAliases = resolvedAliases.filter((key) => key !== 'DYNAMES');
  }
  if (resolvedAliases.includes('GN_ARMS_TYPE_K')) {
    resolvedAliases = resolvedAliases.filter((key) => key !== 'EXIA' && key !== 'DYNAMES');
  }
  // Alternative Strike / Alternative强袭 企划副标不与红异端等他机产生伪 STRIKE 冲突
  if (
    resolvedAliases.length > 1 &&
    resolvedAliases.includes('STRIKE') &&
    /ALTERNATIVE\s*(?:STRIKE|强袭)/i.test(normalized)
  ) {
    const withoutAltStrike = maskAllMatches(normalized, ALTERNATIVE_STRIKE_CONTEXT_REGEX).masked;
    if (!extractAliasKeys(withoutAltStrike).includes('STRIKE')) {
      resolvedAliases = resolvedAliases.filter((key) => key !== 'STRIKE');
    }
  }
  // 170 (#15): 王者之剑装备抑制宿主 STRIKE，兼容「强袭高达·王者之剑装备」与「王者之剑MB」同归 CALETVWLCH
  if (resolvedAliases.includes('CALETVWLCH') && resolvedAliases.includes('STRIKE')) {
    resolvedAliases = resolvedAliases.filter((key) => key !== 'STRIKE');
  }
  // 172 (#4) + 179 (#2): MB 官方双机通用配件包（狙击手背包 / 阳电子炮背包）在明确背包/配件包语境下豁免双机 multi_model 冲突；
  // 命中「本体|打包|合售|双机」或双机体「+ / 、」负向守卫时拒绝豁免以防合售混入纯配件包
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    (resolvedAliases.includes('SNIPER_PACK') || resolvedAliases.includes('POSITRON_CANNON_PACK')) &&
    MB_ASTRAY_DUAL_PACK_CONTEXT_REGEX.test(normalized) &&
    !MB_ASTRAY_DUAL_PACK_BUNDLE_GUARD_REGEX.test(normalized) &&
    !MB_ASTRAY_DUAL_HOST_PAIR_REGEX.test(normalized)
  ) {
    const packKey = resolvedAliases.includes('SNIPER_PACK')
      ? 'SNIPER_PACK'
      : 'POSITRON_CANNON_PACK';
    if (
      resolvedAliases.every((key) => key === packKey || MB_ASTRAY_DUAL_PACK_ALLOWED_HOSTS.has(key))
    ) {
      resolvedAliases = [packKey];
      const nextVars = (variantKey ? variantKey.split('+') : []).filter(
        (part) => part !== 'SECOND_REVISE',
      );
      if (!nextVars.includes('EXPANSION_PACK')) {
        nextVars.push('EXPANSION_PACK');
      }
      variantKey = uniqueOrdered(nextVars).sort().join('+');
    }
  }
  // 172 (#12): MB I.W.S.P 配件包独立强证据别名（不影响 RG 嫣红强袭 I.W.S.P. 本体）
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    variantKey !== null &&
    variantKey.split('+').includes('IWSP') &&
    (isStandaloneAccessory || /配件包/.test(normalized)) &&
    resolvedAliases.every((key) => key === 'STRIKE' || key === 'STRIKE_ROUGE')
  ) {
    resolvedAliases = ['IWSP_PACK'];
  }
  // 170 (#10): EVA 武装包 / 武器配件包识别，兼容“EVA初号机 配件包 武器包”不误抢 EVA 本体
  if (EVA_CONTEXT_REGEX.test(normalized) && EVA_WEAPON_PACK_REGEX.test(normalized)) {
    if (!resolvedAliases.includes('EVANGELION_WEAPON_SET')) {
      resolvedAliases = [...resolvedAliases, 'EVANGELION_WEAPON_SET'];
    }
    if (
      !BODY_INCLUDED_WITH_PARTS_REGEX.test(normalized) &&
      resolvedAliases.some((key) => EVA_UNIT_ALIASES.has(key))
    ) {
      resolvedAliases = resolvedAliases.filter((key) => !EVA_UNIT_ALIASES.has(key));
    }
  }
  // 170 (#12): 海牛/HWS 语境下“重牛”不误撞 NU_GUNDAM 触发 multi_model
  if (resolvedAliases.includes('HI_NU') && resolvedAliases.includes('NU_GUNDAM')) {
    const withoutHeavyNu = maskAllMatches(normalized, HI_NU_HEAVY_NU_REGEX).masked;
    if (!extractAliasKeys(withoutHeavyNu).includes('NU_GUNDAM')) {
      resolvedAliases = resolvedAliases.filter((key) => key !== 'NU_GUNDAM');
    }
  }
  // 179 (#9): 高达语境下「全刃式 / Full Saber」专属归口量子型00（OO_QANT），解除省略 00Q 时的 missing_strong_evidence 误杀
  if (
    resolvedAliases.length === 0 &&
    variantKey !== null &&
    variantKey.split('+').includes('FULL_SABER') &&
    (uniqueGrades.length > 0 || /高达|敢达|00V|00Q|GUNDAM/i.test(normalized))
  ) {
    resolvedAliases = ['OO_QANT'];
  }
  const uniqueAliases = uniqueOrdered(resolvedAliases);

  // 179 (#1): RG 海牛超绝米加粒子炮/火箭炮武器包 vs 翼状浮游炮特效件双向硬隔离（同时兼容两者合一的双套装 L1798）
  if (uniqueGrades.includes('RG') && uniqueAliases.includes('HI_NU')) {
    const hasMegaBazooka = RG_HINU_MEGA_BAZOOKA_REGEX.test(normalized);
    const hasFinFunnelEffect = RG_HINU_FIN_FUNNEL_EFFECT_REGEX.test(normalized);
    if (hasMegaBazooka || hasFinFunnelEffect) {
      const nextVars = (variantKey ? variantKey.split('+') : []).filter(
        (part) => part !== 'EXPANSION_PACK',
      );
      if (hasMegaBazooka && !nextVars.includes('HYPER_MEGA_BAZOOKA')) {
        nextVars.push('HYPER_MEGA_BAZOOKA');
      }
      if (hasFinFunnelEffect && !nextVars.includes('FIN_FUNNEL_EFFECT_SET')) {
        nextVars.push('FIN_FUNNEL_EFFECT_SET');
      }
      variantKey = uniqueOrdered(nextVars).sort().join('+');
    }
  }

  // 179 (#6 & #12): MB 神意高达 2025 会场限定 / 抽选版归口 CLIMAX BATTLE Ver.，与初版普通神意双向硬隔离
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.includes('PROVIDENCE') &&
    MB_PROVIDENCE_CLIMAX_HINT_REGEX.test(normalized)
  ) {
    const cParts = (collabKey ? collabKey.split('+') : []).filter(
      (part) => part !== 'EVENT_EXCLUSIVE',
    );
    if (!cParts.includes('CLIMAX_BATTLE')) {
      cParts.push('CLIMAX_BATTLE');
    }
    collabKey = uniqueOrdered(cParts).sort().join('+');
  }

  // 179 (#7): MB 神高达二式 / 2式 归口 L2868「神高达&神高达贰(Second)」，豁免通用 SPEC_II 否决（不影响 SEED Spec II 与明镜止水隔离）
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.length === 1 &&
    uniqueAliases[0] === 'GOD_GUNDAM' &&
    !EXPLICIT_SPEC_II_ENGLISH_REGEX.test(normalized)
  ) {
    if (resolvedVersions.includes('Spec II')) {
      resolvedVersions = resolvedVersions.filter((v) => v !== 'Spec II');
      version = resolvedVersions[0] ?? null;
    }
    if (variantKey !== null && variantKey.split('+').includes('SPEC_II')) {
      const remaining = variantKey.split('+').filter((part) => part !== 'SPEC_II');
      variantKey = remaining.length > 0 ? remaining.sort().join('+') : null;
    }
  }

  // 179 (#16): 兰斯洛特·阿尔比昂 ZERO / 零式 独立变体键，与普通版及 20 周年版双向硬隔离
  if (uniqueAliases.includes('CODE_GEASS_LANCELOT') && LANCELOT_ZERO_HINT_REGEX.test(normalized)) {
    const vParts = variantKey ? variantKey.split('+') : [];
    if (!vParts.includes('LANCELOT_ZERO')) {
      variantKey = uniqueOrdered([...vParts, 'LANCELOT_ZERO'])
        .sort()
        .join('+');
    }
  }

  // 170 (#12): HWS 语义即重装武器系统，剥离冗余 HEAVY_ARMOR 避免 EXPANSION_PACK+HEAVY_ARMOR+HWS 触发 variant_mismatch
  if (variantKey !== null) {
    const hwsParts = variantKey.split('+');
    if (hwsParts.includes('HWS') && hwsParts.includes('HEAVY_ARMOR')) {
      variantKey = hwsParts
        .filter((p) => p !== 'HEAVY_ARMOR')
        .sort()
        .join('+');
    }
  }
  // 170 (#12): METAL BUILD 海牛 HWS 装备/重装统一对齐至 EXPANSION_PACK+HWS
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.includes('HI_NU') &&
    variantKey !== null &&
    variantKey.split('+').includes('HWS') &&
    !variantKey.split('+').includes('EXPANSION_PACK') &&
    MB_HI_NU_HWS_EXPANSION_HINT_REGEX.test(normalized)
  ) {
    variantKey = uniqueOrdered([...variantKey.split('+'), 'EXPANSION_PACK'])
      .sort()
      .join('+');
  }

  // 170 (#11): METAL BUILD Hi-ν 2026 / CTM / EXpO 映射至 [METAL BUILD EXPO]（EVENT_EXCLUSIVE），与 2022 普通版硬隔离
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.includes('HI_NU') &&
    variantKey === null &&
    MB_HI_NU_EXPO_CONTEXT_REGEX.test(normalized)
  ) {
    const cParts = collabKey ? collabKey.split('+') : [];
    if (!cParts.includes('EVENT_EXCLUSIVE')) {
      collabKey = uniqueOrdered([...cParts, 'EVENT_EXCLUSIVE'])
        .sort()
        .join('+');
    }
  }

  // 170 (#4): METAL BUILD 00R Trans-AM 2021会场限定 / 10周年 / Full Particle 归一至 FULL_PARTICLE+TRANS_AM，与 2011 会场限定硬隔离
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.includes('OO_RAISER') &&
    collabKey !== null &&
    collabKey.split('+').includes('TRANS_AM')
  ) {
    const cParts = collabKey.split('+');
    if (
      anniversaryNumber === 10 ||
      cParts.includes('FULL_PARTICLE') ||
      /(?<!\d)2021(?!\d)/.test(normalized)
    ) {
      collabKey = uniqueOrdered(
        cParts
          .filter((p) => p !== 'ANNIVERSARY' && p !== 'EVENT_EXCLUSIVE')
          .concat('FULL_PARTICLE'),
      )
        .sort()
        .join('+');
      anniversaryNumber = null;
    }
  }

  // 170 (#9): METAL BUILD 正义女神 6+1 子型细分（II/2型/2号机/试验机、F/红正妹、白色/白正妹/GN HIGH MEGA LAUNCHE(R)、黑色/黑正妹↔DARK、试作XN组件）
  if (uniqueGrades.includes('METAL_BUILD') && uniqueAliases.includes('ASTRAEA')) {
    const vParts = variantKey ? variantKey.split('+') : [];
    if (vParts.includes('PROTO_XN')) {
      if (
        !isStandaloneAccessory &&
        ASTRAEA_BODY_PLUS_XN_REGEX.test(normalized) &&
        ASTRAEA_II_REGEX.test(normalized)
      ) {
        variantKey = uniqueOrdered([...vParts, 'ASTRAEA_II'])
          .sort()
          .join('+');
      }
    } else if (
      isStandaloneAccessory &&
      variantKey === 'EXPANSION_PACK' &&
      ASTRAEA_II_REGEX.test(normalized)
    ) {
      variantKey = 'PROTO_XN';
    } else if (!isExpansionVariantKey(variantKey)) {
      if (ASTRAEA_DARK_REGEX.test(normalized)) {
        if (!vParts.includes('DARK')) {
          variantKey = uniqueOrdered([...vParts, 'DARK'])
            .sort()
            .join('+');
        }
      } else if (ASTRAEA_WHITE_REGEX.test(normalized)) {
        if (!vParts.includes('ASTRAEA_WHITE')) {
          variantKey = uniqueOrdered([...vParts, 'ASTRAEA_WHITE'])
            .sort()
            .join('+');
        }
      } else if (ASTRAEA_II_REGEX.test(normalized)) {
        if (!vParts.includes('ASTRAEA_II')) {
          variantKey = uniqueOrdered([...vParts, 'ASTRAEA_II'])
            .sort()
            .join('+');
        }
      } else if (ASTRAEA_F_REGEX.test(normalized)) {
        if (!vParts.includes('ASTRAEA_F')) {
          variantKey = uniqueOrdered([...vParts, 'ASTRAEA_F'])
            .sort()
            .join('+');
        }
      }
    }
  }

  // 海盗高达全装甲/全武装与全覆式归并至 FULL_CLOTH，避免 FULL_ARMOR+FULL_CLOTH 拆裂
  if (variantKey !== null) {
    const vParts = variantKey.split('+');
    if (vParts.includes('FULL_CLOTH') && vParts.includes('FULL_ARMOR')) {
      variantKey = vParts
        .filter((p) => p !== 'FULL_ARMOR')
        .sort()
        .join('+');
    } else if (
      uniqueAliases.includes('CROSSBONE') &&
      vParts.includes('FULL_ARMOR') &&
      !vParts.includes('FULL_CLOTH')
    ) {
      variantKey = uniqueOrdered(vParts.map((p) => (p === 'FULL_ARMOR' ? 'FULL_CLOTH' : p)))
        .sort()
        .join('+');
    }
  }

  // METAL BUILD 语境下区分 00七剑高达 与 00高达七剑型G（不影响 RG / PG）
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.includes('OO_SEVEN_SWORD') &&
    MB_SEVEN_SWORD_G_REGEX.test(normalized)
  ) {
    const vParts = variantKey ? variantKey.split('+') : [];
    if (!vParts.includes('SEVEN_SWORD_G')) {
      variantKey = uniqueOrdered([...vParts, 'SEVEN_SWORD_G'])
        .sort()
        .join('+');
    }
  }

  // GN ARMS 马甲 E/D/K 默认归属扩展装备变体
  if (
    variantKey === null &&
    uniqueAliases.some(
      (key) => key === 'GN_ARMS_TYPE_E' || key === 'GN_ARMS_TYPE_D' || key === 'GN_ARMS_TYPE_K',
    )
  ) {
    variantKey = 'EXPANSION_PACK';
  }

  // METAL BUILD F91 30周年 / 白色编年史 / 重武装加农炮统一归并至 CHRONICLE_WHITE（并吸收冗余全武装与30周年）
  if (uniqueAliases.includes('F91') && uniqueGrades.includes('METAL_BUILD')) {
    if (collabKey !== null) {
      let cParts = collabKey.split('+');
      if (cParts.includes('ANNIVERSARY') && anniversaryNumber === 30) {
        cParts = uniqueOrdered(cParts.filter((p) => p !== 'ANNIVERSARY').concat('CHRONICLE_WHITE'));
        anniversaryNumber = null;
      } else if (cParts.includes('CHRONICLE_WHITE') && cParts.includes('ANNIVERSARY')) {
        cParts = cParts.filter((p) => p !== 'ANNIVERSARY');
        anniversaryNumber = null;
      }
      collabKey = cParts.sort().join('+');
    }
    if (collabKey?.split('+').includes('CHRONICLE_WHITE') && variantKey !== null) {
      const remainingVar = variantKey.split('+').filter((p) => p !== 'FULL_ARMOR');
      variantKey = remainingVar.length > 0 ? remainingVar.sort().join('+') : null;
    }
  }

  // 172 (#2): MB 强袭本体（非纯背包扩展）严格隔离「翔翼/空装强袭本体」与「裸装强袭」，并将赫利奥波利斯/TNT 裸强归口 STORE_LIMITED
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.includes('STRIKE') &&
    !isStandaloneAccessory &&
    !isExpansionVariantKey(variantKey)
  ) {
    if (
      variantKey === null &&
      MB_STRIKE_AILE_BODY_REGEX.test(normalized) &&
      !MB_STRIKE_BARE_HINT_REGEX.test(normalized) &&
      !MB_STRIKE_HELIOPOLIS_TNT_REGEX.test(normalized)
    ) {
      variantKey = 'AILE_STRIKE';
    } else if (
      variantKey === null &&
      anniversaryNumber !== 10 &&
      MB_STRIKE_HELIOPOLIS_TNT_REGEX.test(normalized)
    ) {
      const cParts = collabKey ? collabKey.split('+') : [];
      if (!cParts.includes('STORE_LIMITED')) {
        collabKey = uniqueOrdered([...cParts, 'STORE_LIMITED'])
          .sort()
          .join('+');
      }
    }
  }

  // 172 (#3): MB 强袭自由 2024新版光翼分流至独立 SKU [Re:PACKAGE]，与 2016 初版光翼硬隔离
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.includes('STRIKE_FREEDOM') &&
    variantKey === 'WINGS_OF_LIGHT' &&
    MB_SF_WINGS_2024_NEW_REGEX.test(normalized)
  ) {
    const cParts = collabKey ? collabKey.split('+') : [];
    const nextCollab = cParts.filter((part) => part !== 'FESTIVAL');
    if (!nextCollab.includes('RE_PACKAGE')) {
      nextCollab.push('RE_PACKAGE');
    }
    collabKey = uniqueOrdered(nextCollab).sort().join('+');
  }

  // 172 (#8): MB 金异端天蜜娜 2.0 归一至「天空的皇女ver.」(PRINCESS_OF_THE_SKY)，与 1.0/天空的宣言硬隔离
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.includes('GOLD_FRAME_AMATSU_MINA') &&
    version === 'Ver.2.0'
  ) {
    version = null;
    const cParts = collabKey ? collabKey.split('+') : [];
    if (!cParts.includes('PRINCESS_OF_THE_SKY')) {
      collabKey = uniqueOrdered([...cParts, 'PRINCESS_OF_THE_SKY'])
        .sort()
        .join('+');
    }
  }

  // 172 (#12): MB 蓝色机标准形态即为全武装装备，吸收冗余 FULL_ARMOR（仍按 CTM/限定与普通版严格隔离）
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    uniqueAliases.includes('BLUE_FRAME') &&
    variantKey === 'FULL_ARMOR'
  ) {
    variantKey = null;
  }

  // METAL BUILD 高频民间 2.0 俗称归一化：自由 2.0 -> CONCEPT 2；雪耀自由隐含 CONCEPT 2；红异端改 2.0 -> Alternative Strike Ver.
  if (uniqueGrades.includes('METAL_BUILD') && uniqueAliases.includes('FREEDOM')) {
    if (version === 'Ver.2.0') {
      version = null;
      const cParts = collabKey ? collabKey.split('+') : [];
      if (!cParts.includes('CONCEPT_2')) {
        collabKey = uniqueOrdered([...cParts, 'CONCEPT_2'])
          .sort()
          .join('+');
      }
    }
    if (collabKey !== null) {
      const cParts = collabKey.split('+');
      if (cParts.includes('SNOW_SPARKLE') && !cParts.includes('CONCEPT_2')) {
        collabKey = uniqueOrdered([...cParts, 'CONCEPT_2'])
          .sort()
          .join('+');
      }
    }
  }
  if (
    uniqueGrades.includes('METAL_BUILD') &&
    version === 'Ver.2.0' &&
    (uniqueAliases.includes('RED_FRAME_KAI') ||
      (uniqueAliases.includes('RED_FRAME') && variantKey === 'POWERED_RED'))
  ) {
    version = null;
  }

  // EVA 4号机 / 四号机白银装甲 / EVA-04 统一补齐 EVA-04 型号强证据，提升匹配证据权重
  if (uniqueAliases.includes('EVANGELION_04') && !uniqueFamilies.includes('EVA-04')) {
    uniqueFamilies.push('EVA-04');
  }

  // DX 套装（如 EVA 豪华版DX带输送台套装）及浮游炮特效豪华版伴生的非灯光版 DELUXE 标签归一化，避免误触发 collab_mismatch
  if (
    collabKey !== null &&
    variantKey !== null &&
    !LIGHTING_DELUXE_REGEX.test(normalized) &&
    variantKey.split('+').some((part) => part === 'DX_SET' || part === 'FIN_FUNNEL_EFFECT_SET')
  ) {
    const remainingCollab = collabKey.split('+').filter((part) => part !== 'DELUXE');
    collabKey = remainingCollab.length > 0 ? remainingCollab.join('+') : null;
  }

  // SEED 20周年纪念MS套装三机简称（自由正义神意 / RG自由 RG正义 HG神意 金属漆）隐含 ANNIVERSARY 标记
  if (
    uniqueAliases.includes('SEED_20TH_MS_SET') &&
    collabKey !== null &&
    collabKey.split('+').includes('METALLIC') &&
    !collabKey.split('+').includes('ANNIVERSARY')
  ) {
    collabKey = uniqueOrdered([...collabKey.split('+'), 'ANNIVERSARY'])
      .sort()
      .join('+');
  }

  // PG 能天使豪华版（GEP/灯光版）语境：带 LED/含灯/GEP 且非普通版/不含灯时归一至 DELUXE，防止分流到普通版
  if (
    collabKey === null &&
    variantKey === null &&
    !isStandaloneAccessory &&
    uniqueGrades.includes('PG') &&
    uniqueAliases.includes('EXIA') &&
    !PG_EXIA_NON_LIGHTING_REGEX.test(normalized) &&
    PG_EXIA_DELUXE_HINT_REGEX.test(normalized)
  ) {
    collabKey = 'DELUXE';
  }

  // 9. 标题自检（含 >=3 个不同裸机体简称的多款/合集链接防护，豁免官方套装双机共现）
  const internalConflicts: string[] = [];
  if (uniqueGrades.length > 1) internalConflicts.push('multi_grade');
  if (uniqueScales.length > 1) internalConflicts.push('multi_scale');
  if (resolvedVersions.length > 1) internalConflicts.push('multi_version');
  if (variantKey !== null) {
    const vParts = variantKey.split('+');
    const repairNumbers = vParts.filter((part) => REPAIR_NUMBERED_VARIANT_KEYS.has(part));
    if (
      repairNumbers.length > 1 ||
      (vParts.includes('SECOND_L') && vParts.includes('SECOND_REVISE'))
    ) {
      internalConflicts.push('multi_variant');
    }
  }
  const hasMultiFamilyConflict =
    uniqueFamilies.length > 1 && !isOfficialPairedFamilies(uniqueFamilies);
  const hasMultiAliasConflict = uniqueAliases.length > 1 && !isOfficialPairedAliases(uniqueAliases);
  if (hasMultiFamilyConflict || hasMultiAliasConflict) {
    internalConflicts.push('multi_model');
  }
  const bareMsSource = maskAllMatches(
    maskAllMatches(normalized, GUNDAM_SERIES_SUBTITLE_UNICORN_REGEX).masked,
    SEED_20TH_MS_SET_MASK_REGEX,
  ).masked;
  const bareMsKeys = extractCanonicalKeys(bareMsSource, BARE_MS_SHORT_NAME_PATTERNS);
  if (bareMsKeys.length >= 3) {
    internalConflicts.push('multi_kit_bundle');
  }
  // 170 (#2): 取消按品类锁死固定比例互斥（具体比例差异改由 SKU 级 scale_mismatch 校验，第三方仿品由 L0 兜底）

  return {
    brandKey,
    scales: uniqueScales,
    grades: uniqueGrades,
    negatedGrades: uniqueNegatedGrades,
    modelFamilies: uniqueFamilies,
    modelVariants: uniqueVariants,
    variantKey,
    collabKey,
    anniversaryNumber,
    kaijuKeys,
    bundleTerms,
    isPrizeFigure,
    version,
    flags: uniqueOrdered(flags),
    workSeries,
    aliasKeys: uniqueAliases,
    isStandaloneAccessory,
    isTransAmColorClear: TRANS_AM_COLOR_CLEAR_REGEX.test(normalized),
    internalConflicts: uniqueOrdered(internalConflicts),
  };
}

/** 解析盲盒/潮玩标题特征 */
export function parseBlindBoxSignals(title: string): BlindBoxSignals {
  const normalized = normalizeOfferTitle(title);
  const upper = normalized.toUpperCase();

  const brandKey = matchBrandKey(upper, BLINDBOX_BRAND_PATTERNS);

  // 提取 IP（多个不同 IP 共现视为标题自检冲突）
  const ips: string[] = [];
  let ipWork = normalized;
  for (const entry of BLINDBOX_IP_PATTERNS) {
    entry.regex.lastIndex = 0;
    const match = entry.regex.exec(ipWork);
    if (match) {
      ips.push(entry.key);
      ipWork = maskSpan(ipWork, match.index, match[0].length);
    }
  }
  const uniqueIps = uniqueOrdered(ips);

  // 提取规格（MEGA / 整箱 / 端盒 先于单盒匹配并遮罩）
  const specs: BlindBoxSpec[] = [];
  let specWork = normalized;
  for (const entry of BLINDBOX_SPEC_PATTERNS) {
    entry.regex.lastIndex = 0;
    const match = entry.regex.exec(specWork);
    if (match) {
      specs.push(entry.spec);
      specWork = maskSpan(specWork, match.index, match[0].length);
    }
  }
  const uniqueSpecs = uniqueOrdered(specs);

  // 提取确定性（隐藏/确认/整套/随机）
  const determinacies: Determinacy[] = [];
  if (/隐藏款|小隐藏|大隐藏|超隐|异色隐藏/.test(normalized)) determinacies.push('HIDDEN');
  if (/确认款|拆盒不拆袋|拆盒未拆袋|明盒|指定款/.test(normalized)) determinacies.push('CONFIRM');
  if (/整套不重复|端盒不重复|不重款|全套不重复/.test(normalized)) determinacies.push('FULL_SET');
  if (/随机盲盒|随机单盒|随机发|盲抽/.test(normalized)) determinacies.push('RANDOM');

  // 提取百分比尺寸（全量收集，避免 400%/1000% 混写被静默忽略）
  const sizePcts: number[] = [];
  if (/(?<!\d)1000%/.test(normalized)) sizePcts.push(1000);
  if (/(?<!\d)400%/.test(normalized)) sizePcts.push(400);
  const uniqueSizePcts = uniqueOrdered(sizePcts);
  const sizePct: number | null = uniqueSizePcts[0] ?? null;

  // 提取代数/版本（全量收集，避免多代数/复刻混写被静默忽略）
  const editions: string[] = [];
  if (/一代|第一代|第一弹|(?<![A-Z0-9])V1(?![A-Z0-9])/i.test(normalized)) editions.push('1');
  if (/二代|第二代|第二弹|(?<![A-Z0-9])V2(?![A-Z0-9])/i.test(normalized)) editions.push('2');
  if (/三代|第三代|第三弹|(?<![A-Z0-9])V3(?![A-Z0-9])/i.test(normalized)) editions.push('3');
  if (/复刻/.test(normalized)) editions.push('REISSUE');
  const uniqueEditions = uniqueOrdered(editions);
  const edition: string | null = uniqueEditions[0] ?? null;

  // 检测合拍/多款/任选等跨 SKU 选款链接风险词
  const bundleTerms = extractBundleTerms(normalized);

  // 提取纯系列名（剥离品牌、IP、通用噪词）
  let seriesWork = normalized;
  for (const noiseRegex of SERIES_NOISE_PATTERNS) {
    seriesWork = seriesWork.replace(noiseRegex, ' ');
  }
  const seriesKey = seriesWork.replace(/\s+/g, '').trim();

  const internalConflicts: string[] = [];
  if (uniqueIps.length > 1) internalConflicts.push('multi_ip');
  const isAllowedSpecPair =
    uniqueSpecs.length === 2 &&
    ((uniqueSpecs.includes('MINI_BEAN') && uniqueSpecs.includes('PENDANT')) ||
      (uniqueSpecs.includes('BOX_SET') && uniqueSpecs.includes('PLUSH')));
  if (uniqueSpecs.length > 1 && !isAllowedSpecPair) {
    internalConflicts.push('multi_spec');
  }
  if (determinacies.length > 1) internalConflicts.push('multi_determinacy');
  if (uniqueSizePcts.length > 1) internalConflicts.push('multi_size_pct');
  if (uniqueEditions.length > 1) internalConflicts.push('multi_edition');
  if (bundleTerms.length > 0) internalConflicts.push('bundle_conflict');

  return {
    brandKey,
    ipKey: uniqueIps[0] ?? null,
    seriesKey: seriesKey.length >= 2 ? seriesKey : null,
    specs: uniqueSpecs,
    determinacy: determinacies[0] ?? null,
    edition,
    sizePct,
    internalConflicts: uniqueOrdered(internalConflicts),
  };
}

/** 根据已提取特征路由报价所属品类 */
export function detectCategory(
  gundam: GundamSignals,
  blindBox: BlindBoxSignals,
  normalizedTitle = '',
): OfferCategory {
  if (BLINDBOX_NON_TOY_REGEX.test(normalizedTitle)) {
    return 'UNKNOWN';
  }

  const gundamScore =
    gundam.grades.length * 2 +
    gundam.negatedGrades.length * 2 +
    gundam.scales.length * 2 +
    gundam.modelFamilies.length * 2 +
    gundam.aliasKeys.length * 2 +
    gundam.kaijuKeys.length * 2 +
    (gundam.brandKey ? 1 : 0) +
    (/高达|拼装模型|GUNPLA/i.test(normalizedTitle) ? 1 : 0);

  const blindBoxScore =
    (blindBox.ipKey ? 3 : 0) +
    blindBox.specs.length * 2 +
    (blindBox.determinacy ? 2 : 0) +
    (blindBox.brandKey ? 1 : 0) +
    (/盲盒|潮玩/.test(normalizedTitle) ? 1 : 0);

  if (gundamScore === 0 && blindBoxScore === 0) {
    return 'UNKNOWN';
  }
  if (gundamScore > 0 && blindBoxScore === 0) {
    return 'GUNDAM';
  }
  if (blindBoxScore > 0 && gundamScore === 0) {
    return 'BLIND_BOX';
  }
  if (gundamScore > blindBoxScore) return 'GUNDAM';
  if (blindBoxScore > gundamScore) return 'BLIND_BOX';
  return 'UNKNOWN';
}

/** 解析外部报价标题的完整特征 */
export function parseOfferSignals(title: string): OfferSignals {
  const normalizedTitle = normalizeOfferTitle(title);
  const barcodes = extractBarcodes(normalizedTitle);
  const gundam = parseGundamSignals(normalizedTitle);
  const blindBox = parseBlindBoxSignals(normalizedTitle);
  const category = detectCategory(gundam, blindBox, normalizedTitle);
  const nameTokens = tokenizeForSimilarity(normalizedTitle);

  if (category === 'GUNDAM') {
    return { category: 'GUNDAM', barcodes, gundam, nameTokens, normalizedTitle };
  }
  if (category === 'BLIND_BOX') {
    return { category: 'BLIND_BOX', barcodes, blindBox, nameTokens, normalizedTitle };
  }
  return {
    category: 'UNKNOWN',
    barcodes,
    reason: BLINDBOX_NON_TOY_REGEX.test(normalizedTitle)
      ? 'non_toy_category'
      : 'insufficient_signals',
    nameTokens,
    normalizedTitle,
  };
}

interface StructuredAliasesV2 {
  v?: number;
  brandKey?: string | null;
  classification?: string;
  nonGundamIp?: string;
  names?: string[];
  source?: {
    provider?: string;
    csvLine?: number;
    category?: string;
    subCategory?: string;
  };
  gundam?: Partial<{
    modelFamily: string | null;
    modelVariant: string | null;
    variantKey: string | null;
    acceptedVariantKeys: Array<string | null>;
    collabKey: string | null;
    grade: Grade | null;
    scale: Scale | null;
    version: string | null;
    flags: GundamFlag[];
    workSeries: string | null;
    aliasKeys: string[];
  }>;
  blindBox?: Partial<{
    ipKey: string | null;
    seriesKey: string | null;
    spec: BlindBoxSpec | null;
    determinacy: Determinacy | null;
    edition: string | null;
    sizePct: number | null;
  }>;
}

const BATCH1_LIMITED_SUBCATEGORIES: ReadonlySet<string> = new Set([
  '网络限定版',
  '其他限定版',
  '限定版',
  '限定及特别版',
  'BMC限定版',
]);

function resolveBrandKeyFromProduct(
  product: ProductMatchProjection,
  category: OfferCategory,
): string | null {
  const brandText = `${product.brand?.name ?? ''} ${product.brand?.nameZh ?? ''}`.toUpperCase();
  if (!brandText.trim()) return null;
  return category === 'GUNDAM'
    ? matchBrandKey(brandText, GUNDAM_BRAND_PATTERNS)
    : matchBrandKey(brandText, BLINDBOX_BRAND_PATTERNS);
}

/** 从标准库 ToyProduct 投影提取用于比对的结构化特征（兼容旧版 string[] 与新版 v2 aliases） */
export function extractProductSignals(product: ProductMatchProjection): ProductSignals {
  const category: OfferCategory =
    product.category === 'GUNDAM' || product.category === 'BLIND_BOX'
      ? product.category
      : 'UNKNOWN';

  const legacyAliases: string[] = [];
  let structured: StructuredAliasesV2 | null = null;
  if (Array.isArray(product.aliases)) {
    for (const item of product.aliases) {
      if (typeof item === 'string' && item.trim()) {
        legacyAliases.push(item.trim());
      }
    }
  } else if (product.aliases && typeof product.aliases === 'object') {
    structured = product.aliases as StructuredAliasesV2;
    if (Array.isArray(structured.names)) {
      for (const item of structured.names) {
        if (typeof item === 'string' && item.trim()) {
          legacyAliases.push(item.trim());
        }
      }
    }
  }

  const combinedText = [
    product.name,
    product.series ?? '',
    product.modelCode ?? '',
    ...legacyAliases,
  ]
    .filter(Boolean)
    .join(' ');
  const nameTokens = tokenizeForSimilarity(combinedText);

  if (category === 'GUNDAM') {
    const evaIpHint =
      typeof structured?.nonGundamIp === 'string' &&
      EVA_CONTEXT_REGEX.test(structured.nonGundamIp) &&
      !EVA_CONTEXT_REGEX.test(combinedText)
        ? ' EVA'
        : '';
    const parsed = parseGundamSignals(`${combinedText}${evaIpHint}`);
    const s = structured?.gundam;
    const brandKey =
      structured?.brandKey ?? parsed.brandKey ?? resolveBrandKeyFromProduct(product, 'GUNDAM');
    let variantKey = s?.variantKey !== undefined ? s.variantKey : parsed.variantKey;
    if (structured?.classification === 'EXPANSION_PACK' && variantKey === null) {
      variantKey = 'EXPANSION_PACK';
    }
    let collabKey = s?.collabKey !== undefined ? s.collabKey : parsed.collabKey;
    const resolvedAliasKeys = s?.aliasKeys ? s.aliasKeys : parsed.aliasKeys;
    let acceptedVariantKeys = Array.isArray(s?.acceptedVariantKeys)
      ? uniqueOrdered(s.acceptedVariantKeys)
      : undefined;
    // 能天使普通版（L2746 官盒自带 Exia & Repair III）保留 DB 对 REPAIR_3 的宽容，仍强制与 R1/R2/R4 硬隔离；
    // L2867（2025 TNS 魂店限定能天使）同样附带 R3 换装件，精确承接 2025TNS 能天使 R3
    if (variantKey === null && resolvedAliasKeys.includes('EXIA') && acceptedVariantKeys) {
      const filteredAccepted = acceptedVariantKeys.filter(
        (key) => key === null || !EXIA_NON_R3_REPAIR_VARIANT_KEYS.has(key),
      );
      acceptedVariantKeys = filteredAccepted.length > 1 ? filteredAccepted : undefined;
    }
    if (
      (s?.grade === 'METAL_BUILD' || parsed.grades.includes('METAL_BUILD')) &&
      resolvedAliasKeys.includes('EXIA') &&
      collabKey === 'STORE_LIMITED' &&
      variantKey === null
    ) {
      acceptedVariantKeys = [null, 'REPAIR_3'];
    }
    // 目录 L2859 为 2024 Festival 命运高达(FULL PACKAGE)，与 2016 Full Package 硬隔离并承接 2024 会场限定
    if (
      structured?.source?.csvLine === 2859 &&
      resolvedAliasKeys.includes('DESTINY') &&
      variantKey === 'FULL_PACKAGE' &&
      collabKey === null
    ) {
      collabKey = 'FESTIVAL';
      acceptedVariantKeys = [null, 'FULL_PACKAGE'];
    }
    let flags = s?.flags ? [...s.flags] : [...parsed.flags];
    const subCategory = structured?.source?.subCategory;
    const isLimitedEdition = Boolean(subCategory && BATCH1_LIMITED_SUBCATEGORIES.has(subCategory));
    const isPureExpansion =
      structured?.classification === 'EXPANSION_PACK' ||
      /扩展装备|定制部件/.test(product.series ?? '') ||
      resolvedAliasKeys.includes('CALETVWLCH') ||
      (structured?.classification === undefined &&
        isExpansionVariantKey(variantKey) &&
        !BODY_PLUS_ACCESSORY_PRODUCT_REGEX.test(product.name));
    const modelVariants = s?.modelVariant ? [s.modelVariant] : parsed.modelVariants;
    const isOfficialRgHgCrossGrade =
      (parsed.grades.includes('RG') && parsed.grades.includes('HG')) ||
      parsed.aliasKeys.includes('SEED_20TH_MS_SET');
    const crossSeriesGrades: readonly Grade[] | undefined = isOfficialRgHgCrossGrade
      ? uniqueOrdered<Grade>([...(s?.grade ? [s.grade] : []), ...parsed.grades, 'RG', 'HG'])
      : undefined;
    const hasAsymmetricFlag = flags.some((flag) => GUNDAM_ASYMMETRIC_FLAGS.has(flag));
    if (
      isLimitedEdition &&
      !hasAsymmetricFlag &&
      collabKey === null &&
      variantKey === null &&
      modelVariants.length === 0
    ) {
      flags = uniqueOrdered([...flags, subCategory === '网络限定版' ? 'PB' : 'LIMITED']);
    }
    const gundam: GundamSignals = {
      brandKey,
      scales: s?.scale ? [s.scale] : parsed.scales,
      grades: s?.grade ? [s.grade] : parsed.grades,
      ...(crossSeriesGrades ? { crossSeriesGrades } : {}),
      negatedGrades: parsed.negatedGrades,
      modelFamilies: s?.modelFamily ? [s.modelFamily] : parsed.modelFamilies,
      modelVariants,
      variantKey,
      ...(acceptedVariantKeys ? { acceptedVariantKeys } : {}),
      collabKey,
      anniversaryNumber: parsed.anniversaryNumber ?? null,
      kaijuKeys: parsed.kaijuKeys,
      bundleTerms: parsed.bundleTerms,
      isPrizeFigure: parsed.isPrizeFigure,
      version: s?.version !== undefined ? s.version : parsed.version,
      flags,
      workSeries: s?.workSeries !== undefined ? s.workSeries : parsed.workSeries,
      aliasKeys: resolvedAliasKeys,
      isStandaloneAccessory: false,
      isPureExpansion,
      isLimitedEdition,
      isTransAmColorClear: parsed.isTransAmColorClear,
      internalConflicts: [],
    };
    return {
      productId: product.id,
      category,
      brandKey,
      barcode: product.barcode?.trim() || null,
      gundam,
      officialPriceCents: product.officialPriceCents ?? null,
      nameTokens,
    };
  }

  if (category === 'BLIND_BOX') {
    const parsedName = parseBlindBoxSignals(product.name);
    const parsedSeries = parseBlindBoxSignals(product.series || product.name);
    const s = structured?.blindBox;
    const brandKey =
      structured?.brandKey ??
      parsedName.brandKey ??
      resolveBrandKeyFromProduct(product, 'BLIND_BOX');
    const derivedSeriesKey =
      parsedSeries.seriesKey &&
      /^\d+%$/.test(parsedSeries.seriesKey) &&
      parsedName.seriesKey &&
      parsedName.seriesKey.includes(parsedSeries.seriesKey) &&
      parsedName.seriesKey.length > parsedSeries.seriesKey.length
        ? parsedName.seriesKey
        : (parsedSeries.seriesKey ?? parsedName.seriesKey);
    const blindBox: BlindBoxSignals = {
      brandKey,
      ipKey: s?.ipKey ?? parsedSeries.ipKey ?? parsedName.ipKey,
      seriesKey: s?.seriesKey !== undefined ? s.seriesKey : derivedSeriesKey,
      specs: s?.spec ? [s.spec] : parsedName.specs,
      determinacy: s?.determinacy !== undefined ? s.determinacy : parsedName.determinacy,
      edition: s?.edition !== undefined ? s.edition : parsedName.edition,
      sizePct: s?.sizePct !== undefined ? s.sizePct : parsedName.sizePct,
      internalConflicts: [],
    };
    return {
      productId: product.id,
      category,
      brandKey,
      barcode: product.barcode?.trim() || null,
      blindBox,
      officialPriceCents: product.officialPriceCents ?? null,
      nameTokens,
    };
  }

  return {
    productId: product.id,
    category: 'UNKNOWN',
    brandKey: null,
    barcode: product.barcode?.trim() || null,
    officialPriceCents: product.officialPriceCents ?? null,
    nameTokens,
  };
}

function hasIntersection(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const setB = new Set(b);
  return a.some((item) => setB.has(item));
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((item) => setB.has(item));
}

function makeVetoedCandidate(
  productId: string,
  hardVetoes: readonly string[],
  strongEvidence: readonly DimensionName[] = [],
  dimensions: readonly DimensionResult[] = [],
): ScoredCandidate {
  return {
    productId,
    score: 0,
    observedWeight: 0,
    structuralObservedWeight: 0,
    sufficientEvidence: false,
    criticalMissing: [],
    hardVetoes,
    strongEvidence,
    dimensions,
  };
}

export interface CandidateEvaluationContext {
  /** 目录中存在「普通版 vs PB/魂限定版」双生冲突的 SKU ID 集合（170 #7） */
  readonly twinChannelConflictProductIds?: ReadonlySet<string>;
}

/**
 * 扫描目录池，识别同线别、同机体、同变体/联名/版本下同时存在「普通版」与「PB/魂限定版」双生冲突的 SKU 集合（170 #7）。
 * 仅对处于该集合中的双生 SKU 执行严格 PB/LIMITED 渠道对称隔离；无双生冲突的 SKU 不因卖家多写 PB/魂限定/魂限 而硬否决。
 */
export function computeTwinChannelConflictProductIds(
  products: readonly ProductSignals[],
): Set<string> {
  const groups = new Map<string, ProductSignals[]>();
  for (const product of products) {
    if (product.category !== 'GUNDAM' || !product.gundam) continue;
    const pg = product.gundam;
    if (pg.grades.length === 0 || pg.aliasKeys.length === 0) continue;
    const key = JSON.stringify([
      [...pg.grades].sort(),
      [...pg.aliasKeys].sort(),
      pg.variantKey ?? '',
      pg.collabKey ?? '',
      pg.version ?? '',
      [...pg.modelVariants].sort(),
      Boolean(pg.isPureExpansion),
    ]);
    const list = groups.get(key);
    if (list) {
      list.push(product);
    } else {
      groups.set(key, [product]);
    }
  }

  const conflictIds = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i += 1) {
      const a = group[i];
      const ag = a.gundam!;
      const aHasChannel =
        ag.isLimitedEdition === true || ag.flags.some((f) => GUNDAM_CHANNEL_FLAGS.has(f));
      for (let j = i + 1; j < group.length; j += 1) {
        const b = group[j];
        const bg = b.gundam!;
        const bHasChannel =
          bg.isLimitedEdition === true || bg.flags.some((f) => GUNDAM_CHANNEL_FLAGS.has(f));
        if (aHasChannel === bHasChannel) continue;
        // 排除不同机体编号（如海盗X1 XM-X1 vs 海盗X2 XM-X2）误判为同机体双生
        if (
          ag.modelFamilies.length > 0 &&
          bg.modelFamilies.length > 0 &&
          !hasNormalizedModelFamilyIntersection(ag.modelFamilies, bg.modelFamilies)
        ) {
          continue;
        }
        conflictIds.add(a.productId);
        conflictIds.add(b.productId);
      }
    }
  }
  return conflictIds;
}

/** 评估单个候选标准商品对外部报价的匹配度与 Hard Veto（v2：前置线别锚点门禁 + 显式证据 + 可比维度归一化 + 关键缺失门禁） */
export function evaluateCandidate(
  offer: OfferSignals,
  product: ProductSignals,
  policy: MatchPolicy = DEFAULT_MATCH_POLICY,
  context?: CandidateEvaluationContext,
): ScoredCandidate {
  const hardVetoes: string[] = [];
  const strongEvidence: DimensionName[] = [];
  const criticalMissing: DimensionName[] = [];
  const dimensions: DimensionResult[] = [];

  if (offer.category === 'UNKNOWN' || offer.category !== product.category) {
    hardVetoes.push('category_mismatch');
    return makeVetoedCandidate(product.productId, hardVetoes, strongEvidence, dimensions);
  }

  let barcodeMatched = false;
  if (offer.barcodes.length > 0 && product.barcode) {
    const normalizedProdBarcode = normalizeBarcode13(product.barcode);
    if (
      offer.barcodes.includes(normalizedProdBarcode) ||
      offer.barcodes.includes(product.barcode)
    ) {
      barcodeMatched = true;
      strongEvidence.push('barcode');
      dimensions.push({ dimension: 'barcode', status: 'match', weight: 1, earned: 1 });
    } else {
      hardVetoes.push('barcode_mismatch');
      dimensions.push({ dimension: 'barcode', status: 'mismatch', weight: 1, earned: 0 });
    }
  }

  if (offer.category === 'GUNDAM' && product.gundam) {
    const og = offer.gundam;
    const pg = product.gundam;

    // 170 (#1): 全品类前置「品类正向锚点门禁」（逐线别白名单准入，条码精确命中除外）
    if (!barcodeMatched && pg.grades.length > 0) {
      if (og.grades.length === 0) {
        hardVetoes.push('missing_line_anchor');
      } else if (!hasLineAnchorMatch(og.grades, pg.grades)) {
        hardVetoes.push('grade_mismatch');
      }
    }

    if (og.brandKey && pg.brandKey && og.brandKey !== pg.brandKey) {
      hardVetoes.push('brand_mismatch');
    }
    if (
      og.negatedGrades.length > 0 &&
      pg.grades.length > 0 &&
      hasIntersection(og.negatedGrades, pg.grades)
    ) {
      hardVetoes.push('negated_grade_mismatch');
    }
    if (og.isPrizeFigure !== pg.isPrizeFigure) {
      hardVetoes.push('prize_line_mismatch');
    }
    if (og.scales.length > 0 && pg.scales.length > 0 && !hasIntersection(og.scales, pg.scales)) {
      hardVetoes.push('scale_mismatch');
    }
    if (
      og.modelFamilies.length > 0 &&
      pg.modelFamilies.length > 0 &&
      !hasNormalizedModelFamilyIntersection(og.modelFamilies, pg.modelFamilies)
    ) {
      hardVetoes.push('model_family_mismatch');
    }
    const isPairedStrikePackMatch =
      isOfficialPairedAliases(pg.aliasKeys) &&
      og.aliasKeys.length === 1 &&
      (og.aliasKeys[0] === 'STRIKE' || og.aliasKeys[0] === 'STRIKE_ROUGE') &&
      pg.aliasKeys.includes(og.aliasKeys[0]) &&
      og.variantKey === 'STRIKE_PACK_SET';
    const isSkygrasperPackWithStrikeMention =
      pg.isPureExpansion === true &&
      pg.aliasKeys.length === 1 &&
      pg.aliasKeys[0] === 'SKYGRASPER' &&
      isOfficialPairedAliases(og.aliasKeys) &&
      og.variantKey === 'STRIKE_PACK_SET';
    // METAL BUILD Alternative Strike 飞行背包配件套装官方通用红异端 + 强袭高达
    const isMbDualFlightUnitMatch =
      pg.grades.includes('METAL_BUILD') &&
      pg.isPureExpansion === true &&
      pg.variantKey === 'FLIGHT_UNIT' &&
      pg.aliasKeys.length === 1 &&
      pg.aliasKeys[0] === 'STRIKE' &&
      og.variantKey === 'FLIGHT_UNIT' &&
      sameStringSet(og.aliasKeys, ['RED_FRAME', 'STRIKE']);
    // METAL BUILD 猩猩臂配件包（POWERED RED）兼容红异端改宿主写法
    const isMbPoweredRedForKai =
      pg.grades.includes('METAL_BUILD') &&
      pg.isPureExpansion === true &&
      pg.variantKey === 'POWERED_RED' &&
      pg.aliasKeys.includes('RED_FRAME') &&
      og.variantKey === 'POWERED_RED' &&
      og.aliasKeys.length === 1 &&
      og.aliasKeys[0] === 'RED_FRAME_KAI';
    if (og.aliasKeys.length > 0 && pg.aliasKeys.length > 0) {
      if (!hasIntersection(og.aliasKeys, pg.aliasKeys) && !isMbPoweredRedForKai) {
        hardVetoes.push('alias_mismatch');
      } else if (
        !sameStringSet(og.aliasKeys, pg.aliasKeys) &&
        !isPairedStrikePackMatch &&
        !isSkygrasperPackWithStrikeMention &&
        !isMbDualFlightUnitMatch &&
        !isMbPoweredRedForKai
      ) {
        hardVetoes.push('extra_alias_mismatch');
      }
    }
    if (!sameStringSet(og.kaijuKeys, pg.kaijuKeys)) {
      hardVetoes.push('kaiju_mismatch');
    }
    if (og.bundleTerms.some((term) => !pg.bundleTerms.includes(term))) {
      hardVetoes.push('bundle_mismatch');
    }
    if (!sameStringSet(og.modelVariants, pg.modelVariants)) {
      hardVetoes.push('model_variant_mismatch');
    }
    if (og.isStandaloneAccessory && !pg.isPureExpansion) {
      hardVetoes.push('standalone_accessory_vs_body');
    }
    const variantMatched = pg.acceptedVariantKeys
      ? pg.acceptedVariantKeys.includes(og.variantKey)
      : og.variantKey === pg.variantKey;
    // RG 艾比安官方为单一 EW 设计，报价写“艾比安EW”时豁免与无 EW 标商品名的 variant_mismatch
    const isRgEphionInherentEw =
      pg.grades.includes('RG') &&
      pg.aliasKeys.includes('EPHION') &&
      pg.variantKey === null &&
      og.variantKey === 'EW';
    // 纯空中霸王扩展包（如 RG #06 FX-550 空中霸王）报价省略“炮击/剑装背包”时豁免 variant_mismatch
    const isSkygrasperStandaloneOmittedPack =
      pg.isPureExpansion === true &&
      pg.aliasKeys.length === 1 &&
      pg.aliasKeys[0] === 'SKYGRASPER' &&
      (pg.variantKey === 'STRIKE_PACK_SET' || pg.variantKey === 'EXPANSION_PACK') &&
      og.variantKey === null;
    // METAL BUILD 命运高达 SOUL RED Ver. 官方整盒固有含光之翼，非「仅光翼」时兼容报价写“带光翼/光翼”
    const isMbDestinySoulRedInherentWings =
      pg.grades.includes('METAL_BUILD') &&
      pg.aliasKeys.includes('DESTINY') &&
      pg.collabKey === 'SOUL_RED' &&
      pg.variantKey === null &&
      og.variantKey === 'WINGS_OF_LIGHT' &&
      !og.isStandaloneAccessory;
    if (
      !variantMatched &&
      !isRgEphionInherentEw &&
      !isSkygrasperStandaloneOmittedPack &&
      !isMbDestinySoulRedInherentWings
    ) {
      hardVetoes.push('variant_mismatch');
    }

    const offerAsym = og.flags.filter((f) => GUNDAM_ASYMMETRIC_FLAGS.has(f));
    const prodAsym = pg.flags.filter((f) => GUNDAM_ASYMMETRIC_FLAGS.has(f));
    const offerFinish = offerAsym.filter((f) => GUNDAM_FINISH_FLAGS.has(f));
    const prodFinish = prodAsym.filter((f) => GUNDAM_FINISH_FLAGS.has(f));
    const offerChannel = offerAsym.filter((f) => GUNDAM_CHANNEL_FLAGS.has(f));
    const prodChannel = prodAsym.filter((f) => GUNDAM_CHANNEL_FLAGS.has(f));

    const isInherentPhenexPlated =
      pg.aliasKeys.includes('PHENEX') && pg.collabKey === null && og.collabKey === 'PLATED';
    const offerCollabParts = og.collabKey ? og.collabKey.split('+') : [];
    const prodCollabParts = pg.collabKey ? pg.collabKey.split('+') : [];
    // RG 神高达 超级模式（明镜止水）固有金色电镀/金属色工艺，兼容报价附带的电镀/金属色标签（仍严格隔离彩透版与普通版）
    const isGodHyperModeInherentFinish =
      pg.aliasKeys.includes('GOD_GUNDAM') &&
      pg.collabKey === 'HYPER_MODE' &&
      offerCollabParts.includes('HYPER_MODE') &&
      offerCollabParts.every((p) => p === 'HYPER_MODE' || p === 'PLATED' || p === 'METALLIC');
    // 拼装线含工艺限定 SKU（如彩透/电镀）兼容卖家附带的“会场限定/展限”渠道词；普通无工艺版与成品线依然严格硬隔离
    const offerCollabWithoutEvent = offerCollabParts.filter((p) => p !== 'EVENT_EXCLUSIVE');
    const isModelKitFinishRedundantEventExclusive =
      pg.grades.some((g) => MODEL_KIT_GRADES.has(g)) &&
      prodFinish.length > 0 &&
      !prodCollabParts.includes('EVENT_EXCLUSIVE') &&
      offerCollabParts.includes('EVENT_EXCLUSIVE') &&
      sameStringSet(offerCollabWithoutEvent, prodCollabParts);
    // METAL BUILD 已具备专属会场/重生/限定配色 collabKey 时，兼容报价附带的通用「会场限定 / 魂会场 / 展限」说明（普通版仍严格硬隔离）
    const isMbSpecialRedundantEventExclusive =
      pg.grades.includes('METAL_BUILD') &&
      pg.collabKey !== null &&
      !prodCollabParts.includes('EVENT_EXCLUSIVE') &&
      offerCollabParts.includes('EVENT_EXCLUSIVE') &&
      prodCollabParts.some((p) => MB_REDUNDANT_EVENT_COLLAB_KEYS.has(p)) &&
      sameStringSet(offerCollabWithoutEvent, prodCollabParts);
    // RG EVA 初号机 bilibili 联名版唯一形态即为彩透，标题含 B站联名/bilibili 时免强制要求“彩透”二字
    const isBilibiliEva01OmittedClear =
      pg.aliasKeys.includes('EVANGELION_01') &&
      pg.collabKey === 'BILIBILI+CLEAR_COLOR' &&
      og.collabKey === 'BILIBILI' &&
      offerFinish.length === 0;
    // 完美强袭 机械光泽注塑免强制校验 Ver.高达动客上海
    const isPerfectStrikeMetallicOmittedDocks =
      pg.variantKey === 'PERFECT_STRIKE' &&
      pg.collabKey === 'GUNDAM_DOCKS+METALLIC' &&
      og.collabKey === 'METALLIC';
    // RG 蓝色异端 / 红色异端 珍珠电镀Ver. 兼容卖家“电镀透明版”/“电镀版”写法（仍严格隔离普通版与纯透明版）
    const isRgAstrayPlatedClearAlias =
      pg.grades.includes('RG') &&
      (pg.aliasKeys.includes('BLUE_FRAME') || pg.aliasKeys.includes('RED_FRAME')) &&
      (pg.collabKey === 'PLATED' || pg.collabKey === 'METALLIC+PLATED') &&
      (og.collabKey === 'CLEAR_COLOR+PLATED' || og.collabKey === 'PLATED') &&
      offerFinish.includes('PLATED') &&
      offerFinish.every((f) => f === 'PLATED' || f === 'CLEAR_COLOR' || f === 'METALLIC');
    // RG 00 系双透明版本区分：TRANS-AM彩透（带“彩”字）vs 老款 Trans-AM 透明Ver.（不含“彩”字）
    const isTransAmClearColorSplitMismatch =
      og.collabKey === pg.collabKey &&
      offerCollabParts.includes('TRANS_AM') &&
      offerCollabParts.includes('CLEAR_COLOR') &&
      pg.grades.includes('RG') &&
      pg.variantKey !== 'FULL_SABER' &&
      pg.aliasKeys.some((key) => TRANS_AM_DUAL_CLEAR_FAMILY_KEYS.has(key)) &&
      Boolean(og.isTransAmColorClear) !== Boolean(pg.isTransAmColorClear);
    if (
      (og.collabKey !== pg.collabKey &&
        !isInherentPhenexPlated &&
        !isGodHyperModeInherentFinish &&
        !isModelKitFinishRedundantEventExclusive &&
        !isMbSpecialRedundantEventExclusive &&
        !isBilibiliEva01OmittedClear &&
        !isPerfectStrikeMetallicOmittedDocks &&
        !isRgAstrayPlatedClearAlias) ||
      isTransAmClearColorSplitMismatch
    ) {
      hardVetoes.push('collab_mismatch');
    }
    if (
      og.anniversaryNumber !== null &&
      og.anniversaryNumber !== undefined &&
      pg.anniversaryNumber !== null &&
      pg.anniversaryNumber !== undefined &&
      og.anniversaryNumber !== pg.anniversaryNumber
    ) {
      hardVetoes.push('anniversary_number_mismatch');
    }
    const isRgRx78V2VsV1Base =
      og.version !== null &&
      og.version !== 'Ver.1.0' &&
      pg.version === null &&
      pg.grades.includes('RG') &&
      pg.aliasKeys.includes('RX78_2');
    const isArx8VerIvMismatch =
      pg.aliasKeys.includes('ARX8_LAEVATEIN') &&
      ((og.version === 'Ver.IV' && pg.version === null) ||
        (og.version === null && pg.version === 'Ver.IV'));
    if (
      (og.version && pg.version && og.version !== pg.version) ||
      isRgRx78V2VsV1Base ||
      isArx8VerIvMismatch
    ) {
      hardVetoes.push('version_mismatch');
    }

    // 物理工艺/材质标记（电镀/彩透/钛合金/金属色/夜光）始终严格对称（豁免固有金镀的菲尼克斯、神高达超级模式、B站初号机彩透省略及RG异端电镀透明映射）
    const phenexInherentFinishAllowed =
      pg.aliasKeys.includes('PHENEX') &&
      pg.collabKey === null &&
      prodFinish.length === 0 &&
      offerFinish.length === 1 &&
      offerFinish[0] === 'PLATED';
    const godHyperModeInherentFinishAllowed =
      pg.aliasKeys.includes('GOD_GUNDAM') &&
      pg.collabKey === 'HYPER_MODE' &&
      prodFinish.length === 0 &&
      offerFinish.length > 0 &&
      offerFinish.every((f) => f === 'PLATED' || f === 'METALLIC');
    if (
      !sameStringSet(offerFinish, prodFinish) &&
      !phenexInherentFinishAllowed &&
      !godHyperModeInherentFinishAllowed &&
      !isBilibiliEva01OmittedClear &&
      !isRgAstrayPlatedClearAlias
    ) {
      hardVetoes.push('flag_asymmetry');
    } else if (!sameStringSet(offerChannel, prodChannel)) {
      // 若目标 SKU 已具备工艺/联名/扩展包/型号变体(如福冈ff)/限定子类专属特征且目录名未标注渠道，允许报价附带基地限定/PB限定等渠道说明；普通版仍严格硬隔离
      const prodIsSpecialOrExpansion =
        prodFinish.length > 0 ||
        pg.collabKey !== null ||
        pg.modelVariants.length > 0 ||
        isExpansionVariantKey(pg.variantKey) ||
        pg.isLimitedEdition === true ||
        pg.aliasKeys.includes('EVANGELION_04');
      const allowRedundantOfferChannel =
        prodIsSpecialOrExpansion && prodChannel.length === 0 && offerChannel.length > 0;
      // 目标 SKU 已具备物理工艺或专属限定 collab 硬隔离且目录仅标通用“限定”时，兼容报价省略“限定”二字（如 金色电镀版 ↔ 金色电镀限定版、棱镜外套Ver. ↔ 2012会场限定）
      const allowOmittedGenericLimitedOnFinish =
        (prodFinish.length > 0 || (pg.collabKey !== null && og.collabKey !== null)) &&
        offerChannel.length === 0 &&
        prodChannel.length > 0 &&
        prodChannel.every((f) => f === 'LIMITED');
      const allowPbOnlyMsChannelFlexibility =
        pg.aliasKeys.some(
          (key) =>
            PB_ONLY_MS_ALIASES.has(key) &&
            !(key === 'BLUE_FRAME' && pg.grades.includes('METAL_BUILD')),
        ) &&
        pg.collabKey === null &&
        prodChannel.every((f) => f === 'PB' || f === 'LIMITED') &&
        offerChannel.every((f) => f === 'PB' || f === 'LIMITED');
      // 报价将“PB限定”拆写为独立的 PB + 限定 时（如“PB RG ... 限定”），等价于 PB 渠道（不放宽普通通贩与基地限定）
      const allowSplitPbLimitedChannel =
        sameStringSet(prodChannel, ['PB']) && sameStringSet(offerChannel, ['PB', 'LIMITED']);
      // 170 (#7): 仅当目录中存在同机体「普通版 vs PB/魂限定版」双生冲突 SKU 时执行严格 PB/LIMITED 渠道隔离；
      // 无双生冲突时：不因卖家多写 PB/魂限定/魂限 而硬否决；成品线限定 SKU（如 MB 神意）兼容卖家省略限定字样，拼装线仍防普通报价误撞 PB 限定（高达基地限定始终严格隔离）
      const hasTwinChannelConflict = context?.twinChannelConflictProductIds
        ? context.twinChannelConflictProductIds.has(product.productId)
        : true;
      const allowNonTwinPbOrLimitedFlexibility =
        !hasTwinChannelConflict &&
        !offerChannel.includes('GUNDAM_BASE') &&
        !prodChannel.includes('GUNDAM_BASE') &&
        (offerChannel.length > 0 || !pg.grades.some((g) => MODEL_KIT_GRADES.has(g)));
      // 双生冲突中，若两端均明确标注 PB/限定（不含普通版与基地限定），则 魂限定(PB) 与 限定版(LIMITED) 等价放行，仍严格隔离普通版
      const allowTwinBothLimitedChannel =
        prodChannel.length > 0 &&
        offerChannel.length > 0 &&
        prodChannel.every((f) => f === 'PB' || f === 'LIMITED') &&
        offerChannel.every((f) => f === 'PB' || f === 'LIMITED');
      if (
        !allowNonTwinPbOrLimitedFlexibility &&
        !allowTwinBothLimitedChannel &&
        !allowRedundantOfferChannel &&
        !allowOmittedGenericLimitedOnFinish &&
        !allowPbOnlyMsChannelFlexibility &&
        !allowSplitPbLimitedChannel
      ) {
        hardVetoes.push('flag_asymmetry');
      }
    }

    // 计算当前目标 SKU 合法豁免的标题内部冲突（非 1/144 RG 的 1/48 比例豁免 + 跨系列官方套装 RG+HG 豁免 + 官配跨机纯扩展包双 alias 豁免）
    const exemptedConflicts: string[] = [];
    if (
      og.internalConflicts.includes('grade_scale_conflict') &&
      og.grades.length === 1 &&
      og.grades[0] === 'RG' &&
      og.scales.length === 1 &&
      og.scales[0] === '1/48' &&
      pg.grades.includes('RG') &&
      !pg.scales.includes('1/144')
    ) {
      exemptedConflicts.push('grade_scale_conflict');
    }
    const allowedGradesForCrossSeries = pg.crossSeriesGrades ?? pg.grades;
    if (
      og.internalConflicts.includes('multi_grade') &&
      allowedGradesForCrossSeries.length > 1 &&
      og.grades.length > 0 &&
      og.grades.every((g) => allowedGradesForCrossSeries.includes(g))
    ) {
      exemptedConflicts.push('multi_grade');
    }
    if (
      og.internalConflicts.includes('multi_model') &&
      pg.isPureExpansion === true &&
      og.aliasKeys.length === 2 &&
      (sameStringSet(og.aliasKeys, pg.aliasKeys) || isMbDualFlightUnitMatch) &&
      !(og.modelFamilies.length > 1 && !isOfficialPairedFamilies(og.modelFamilies))
    ) {
      exemptedConflicts.push('multi_model');
    }

    const familyMatch = hasNormalizedModelFamilyIntersection(og.modelFamilies, pg.modelFamilies);
    if (familyMatch) strongEvidence.push('modelFamily');

    const aliasMatch = hasIntersection(og.aliasKeys, pg.aliasKeys) || isMbPoweredRedForKai;
    if (aliasMatch) strongEvidence.push('alias');

    if (hardVetoes.length > 0) {
      return makeVetoedCandidate(product.productId, hardVetoes, strongEvidence, dimensions);
    }

    if (barcodeMatched) {
      return {
        productId: product.productId,
        score: 1,
        observedWeight: 1,
        structuralObservedWeight: 1,
        sufficientEvidence: true,
        criticalMissing: [],
        hardVetoes,
        strongEvidence,
        dimensions,
      };
    }

    let earned = 0;
    let structuralWeight = 0;
    let totalWeight = 0;

    const addDim = (
      dimension: DimensionName,
      status: DimensionResult['status'],
      weight: number,
      dimEarned: number,
      structural: boolean,
    ) => {
      dimensions.push({ dimension, status, weight, earned: roundScore(dimEarned) });
      totalWeight += weight;
      earned += dimEarned;
      if (structural && status === 'match') structuralWeight += weight;
    };

    // 1. 核心型号（0.35）：双方已知命中才计入，不惩罚标题省略型号的真实报价
    if (familyMatch) {
      addDim('modelFamily', 'match', 0.35, 0.35, true);
    }

    // 2. canonical 别名（0.30）：双方有交集才计入，单边有别名不得分
    if (aliasMatch) {
      addDim('alias', 'match', 0.3, 0.3, true);
    }

    // 3. 线别（0.02）：170 (#1) 线别已由前置正向锚点门禁硬校验，大幅降权避免无关候选仅凭线别词虚高到 0.80+
    if (og.grades.length > 0 && pg.grades.length > 0) {
      addDim('grade', 'match', 0.02, 0.02, true);
    }

    // 4. 比例（0.05）
    if (og.scales.length > 0 && pg.scales.length > 0) {
      addDim('scale', 'match', 0.05, 0.05, true);
    }

    // 5. 变体（0.10）：仅双方非空一致时加分（双方均空不白拿分）
    if (og.modelVariants.length > 0 && pg.modelVariants.length > 0) {
      addDim('modelVariant', 'match', 0.1, 0.1, true);
    }
    if (og.variantKey && (pg.variantKey || pg.acceptedVariantKeys?.includes(og.variantKey))) {
      addDim('variantKey', 'match', 0.1, 0.1, true);
    }
    if (og.collabKey && pg.collabKey) {
      addDim('collabKey', 'match', 0.1, 0.1, true);
    }

    // 6. 版本（0.15）：不等已 Veto；单边缺失计入分母得 0 且记入 criticalMissing；
    // 例外：① 报价显式标注 Ver.1.0 而目标商品为未标版本的初代款（pg.version === null）时不视为关键缺失；
    //       ② MB ARX-7 强弩库内仅此一版 Ver.IV（无双生冲突），兼容卖家省略 Ver.IV
    const allowArx7OmittedVerIv =
      og.version === null &&
      pg.version === 'Ver.IV' &&
      pg.grades.includes('METAL_BUILD') &&
      pg.aliasKeys.includes('ARX7_ARBALEST');
    if (og.version && pg.version) {
      addDim('version', 'match', 0.15, 0.15, true);
    } else if ((og.version === 'Ver.1.0' && pg.version === null) || allowArx7OmittedVerIv) {
      // 初代未标版本 SKU 与显式 1.0 报价语义一致，或无双生冲突的 ARX-7 Ver.IV 省略版本号，不触发 missing:version
    } else if (og.version || pg.version) {
      addDim('version', 'unknown', 0.15, 0, true);
      criticalMissing.push('version');
    }

    // 172 (#3): MB 00R Trans-AM 双生会场限定（2011 vs 2021）防护：命中 2011 老款时要求标题具备明确年份/初版/TAMASHII 线索，阻断无年份「魂会场限定 三红 00R」混入 2011
    if (
      pg.grades.includes('METAL_BUILD') &&
      pg.aliasKeys.includes('OO_RAISER') &&
      pg.collabKey === 'EVENT_EXCLUSIVE+TRANS_AM' &&
      !MB_00R_2011_EXPLICIT_HINT_REGEX.test(offer.normalizedTitle) &&
      !criticalMissing.includes('version')
    ) {
      criticalMissing.push('version');
    }

    // 7. 工艺/限定标记（0.10）：仅双方非空一致时加分（双方均空不白拿分）
    if (offerAsym.length > 0 && prodAsym.length > 0) {
      addDim('flags', 'match', 0.1, 0.1, true);
    }

    // 8. 作品线（0.05）：双方已知才计入
    if (og.workSeries && pg.workSeries) {
      const matched = og.workSeries === pg.workSeries;
      addDim('workSeries', matched ? 'match' : 'mismatch', 0.05, matched ? 0.05 : 0, true);
    }

    // 9. 名称词元相似度（0.05）：常驻归一化分母，但不计入 structuralObservedWeight 门槛
    const dice = computeTokenDice(offer.nameTokens, product.nameTokens);
    addDim('nameTokens', dice > 0 ? 'partial' : 'unknown', 0.05, 0.05 * dice, false);

    const observedWeight = roundScore(totalWeight);
    const structuralObservedWeight = roundScore(structuralWeight);
    const score = observedWeight > 0 ? roundScore(earned / observedWeight) : 0;
    // 加 1e-9 容差防止 0.30(alias) + 0.02(grade) 在 0.32 门禁处出现浮点误差
    const sufficientEvidence =
      strongEvidence.length > 0 &&
      structuralObservedWeight + 1e-9 >= policy.minGundamStructuralWeight;

    return {
      productId: product.productId,
      score,
      observedWeight,
      structuralObservedWeight,
      sufficientEvidence,
      criticalMissing,
      hardVetoes,
      ...(exemptedConflicts.length > 0 ? { exemptedConflicts } : {}),
      strongEvidence,
      dimensions,
    };
  }

  if (offer.category === 'BLIND_BOX' && product.blindBox) {
    const ob = offer.blindBox;
    const pb = product.blindBox;

    if (ob.brandKey && pb.brandKey && ob.brandKey !== pb.brandKey) {
      hardVetoes.push('brand_mismatch');
    }
    if (ob.ipKey && pb.ipKey && ob.ipKey !== pb.ipKey) {
      hardVetoes.push('ip_mismatch');
    }
    if (ob.specs.length > 0 && pb.specs.length > 0 && !hasIntersection(ob.specs, pb.specs)) {
      hardVetoes.push('spec_mismatch');
    }
    if (
      ob.specs.includes('BOX_SET') &&
      ob.specs.includes('PLUSH') &&
      !pb.specs.includes('PLUSH') &&
      !product.nameTokens.includes('毛绒')
    ) {
      hardVetoes.push('spec_mismatch');
    }
    // 规格双向护栏：任一方为特殊非单盒规格而另一方缺省时硬否决
    if (ob.specs.length === 0 && pb.specs.some((s) => s !== 'SINGLE_BOX')) {
      hardVetoes.push('spec_missing_for_special_product');
    }
    if (pb.specs.length === 0 && ob.specs.some((s) => s !== 'SINGLE_BOX')) {
      hardVetoes.push('spec_missing_for_special_offer');
    }
    if (ob.sizePct !== null && pb.sizePct !== null && ob.sizePct !== pb.sizePct) {
      hardVetoes.push('size_pct_mismatch');
    }
    if (ob.edition && pb.edition && ob.edition !== pb.edition) {
      hardVetoes.push('edition_mismatch');
    }
    if ((ob.determinacy === 'HIDDEN') !== (pb.determinacy === 'HIDDEN')) {
      hardVetoes.push('hidden_mismatch');
    }
    if (
      (ob.determinacy === 'CONFIRM' && pb.determinacy === 'RANDOM') ||
      (ob.determinacy === 'RANDOM' && pb.determinacy === 'CONFIRM') ||
      (ob.determinacy === 'FULL_SET' && pb.determinacy === 'RANDOM') ||
      (ob.determinacy === 'RANDOM' && pb.determinacy === 'FULL_SET')
    ) {
      hardVetoes.push('determinacy_conflict');
    }

    const seriesExact = Boolean(ob.seriesKey && pb.seriesKey && ob.seriesKey === pb.seriesKey);
    if (seriesExact) {
      strongEvidence.push('seriesKey');
    }

    if (hardVetoes.length > 0) {
      return makeVetoedCandidate(product.productId, hardVetoes, strongEvidence, dimensions);
    }

    if (barcodeMatched) {
      return {
        productId: product.productId,
        score: 1,
        observedWeight: 1,
        structuralObservedWeight: 1,
        sufficientEvidence: true,
        criticalMissing: [],
        hardVetoes,
        strongEvidence,
        dimensions,
      };
    }

    let earned = 0;
    let structuralWeight = 0;
    let totalWeight = 0;

    const addDim = (
      dimension: DimensionName,
      status: DimensionResult['status'],
      weight: number,
      dimEarned: number,
      structural: boolean,
    ) => {
      dimensions.push({ dimension, status, weight, earned: roundScore(dimEarned) });
      totalWeight += weight;
      earned += dimEarned;
      if (structural && status === 'match') structuralWeight += weight;
    };

    const matchedSpecialSpec =
      ob.specs.length > 0 &&
      pb.specs.length > 0 &&
      ob.specs.some((s) => s !== 'SINGLE_BOX' && pb.specs.includes(s));
    const matchedBoxSet = ob.specs.includes('BOX_SET') && pb.specs.includes('BOX_SET');
    const sameBrand = Boolean(ob.brandKey && pb.brandKey && ob.brandKey === pb.brandKey);
    const allowOmittedIpBoxSet = Boolean(
      !ob.ipKey &&
      pb.ipKey &&
      seriesExact &&
      matchedBoxSet &&
      sameBrand &&
      pb.seriesKey &&
      pb.seriesKey.length >= 3,
    );

    // 1. 系列名（0.50）：双方均空不计入分母；单边缺失计入分母得 0；部分包含非强证据
    if (ob.seriesKey && pb.seriesKey) {
      if (seriesExact) {
        addDim('seriesKey', 'match', 0.5, 0.5, true);
      } else {
        const shorterLen = Math.min(ob.seriesKey.length, pb.seriesKey.length);
        const sameIp = Boolean(ob.ipKey && pb.ipKey && ob.ipKey === pb.ipKey);
        const isPartial =
          (shorterLen >= 3 &&
            (pb.seriesKey.includes(ob.seriesKey) || ob.seriesKey.includes(pb.seriesKey))) ||
          (sameIp && pb.seriesKey.length >= 2 && ob.seriesKey.includes(pb.seriesKey));
        addDim('seriesKey', isPartial ? 'partial' : 'mismatch', 0.5, isPartial ? 0.25 : 0, true);
      }
    } else if (ob.seriesKey || pb.seriesKey) {
      addDim('seriesKey', 'unknown', 0.5, 0, true);
    }

    // 1.5 特殊规格（0.15）：双方精确命中同一非单盒规格（如端盒/整箱/MEGA）时计入结构证据
    if (matchedSpecialSpec) {
      addDim('spec', 'match', 0.15, 0.15, true);
    }

    // 2. IP（0.25）：双方均空不计入分母；单边缺失计入分母得 0（同品牌+精确长系列名+端盒允许省略英文 IP 前缀）；不等已 Veto
    if (ob.ipKey && pb.ipKey) {
      addDim('ip', 'match', 0.25, 0.25, true);
    } else if ((ob.ipKey || pb.ipKey) && !allowOmittedIpBoxSet) {
      addDim('ip', 'unknown', 0.25, 0, true);
    }

    // 3. 代数/版本（0.15）：不等已 Veto；单边缺失计入分母得 0 且记入 criticalMissing；双方均空不计入
    if (ob.edition && pb.edition) {
      addDim('edition', 'match', 0.15, 0.15, true);
    } else if (ob.edition || pb.edition) {
      addDim('edition', 'unknown', 0.15, 0, true);
      criticalMissing.push('edition');
    }

    // 4. 尺寸档位（0.10）：双方已知才计入；不等已 Veto；单边缺失记入 criticalMissing 防 400%/1000% 混配
    if (ob.sizePct !== null && pb.sizePct !== null) {
      addDim('sizePct', 'match', 0.1, 0.1, true);
    } else if (ob.sizePct !== null || pb.sizePct !== null) {
      addDim('sizePct', 'unknown', 0.1, 0, true);
      criticalMissing.push('sizePct');
    }

    // 5. 确定性（0.10）：双方均为 null 或 (offer=null, product=RANDOM) 不计入；单边为 CONFIRM/FULL_SET 记 criticalMissing
    if (ob.determinacy && pb.determinacy && ob.determinacy === pb.determinacy) {
      addDim('determinacy', 'match', 0.1, 0.1, true);
    } else if (
      (ob.determinacy === 'CONFIRM' || ob.determinacy === 'FULL_SET') &&
      pb.determinacy === null
    ) {
      addDim('determinacy', 'unknown', 0.1, 0, true);
      criticalMissing.push('determinacy');
    } else if (
      (pb.determinacy === 'CONFIRM' || pb.determinacy === 'FULL_SET') &&
      ob.determinacy === null
    ) {
      addDim('determinacy', 'unknown', 0.1, 0, true);
      criticalMissing.push('determinacy');
    }

    // 6. 名称词元相似度（0.10）：常驻归一化分母，不计入 structuralObservedWeight 门槛
    const dice = computeTokenDice(offer.nameTokens, product.nameTokens);
    addDim('nameTokens', dice > 0 ? 'partial' : 'unknown', 0.1, 0.1 * dice, false);

    const observedWeight = roundScore(totalWeight);
    const structuralObservedWeight = roundScore(structuralWeight);
    const score = observedWeight > 0 ? roundScore(earned / observedWeight) : 0;
    const sufficientEvidence =
      strongEvidence.length > 0 && structuralObservedWeight >= policy.minBlindBoxStructuralWeight;

    return {
      productId: product.productId,
      score,
      observedWeight,
      structuralObservedWeight,
      sufficientEvidence,
      criticalMissing,
      hardVetoes,
      strongEvidence,
      dimensions,
    };
  }

  return makeVetoedCandidate(product.productId, ['category_mismatch'], strongEvidence, dimensions);
}

/** 对同品类候选商品执行 Hard Veto 过滤并按“证据充足优先 → 得分降序 → 结构权重降序”排序 */
export function rankCandidates(
  offer: OfferSignals,
  products: readonly ProductSignals[],
  policy: MatchPolicy = DEFAULT_MATCH_POLICY,
): readonly ScoredCandidate[] {
  const twinChannelConflictProductIds =
    offer.category === 'GUNDAM' ? computeTwinChannelConflictProductIds(products) : undefined;
  const evalContext: CandidateEvaluationContext | undefined = twinChannelConflictProductIds
    ? { twinChannelConflictProductIds }
    : undefined;
  const scored: ScoredCandidate[] = [];
  for (const product of products) {
    if (product.category !== offer.category) continue;
    const candidate = evaluateCandidate(offer, product, policy, evalContext);
    if (candidate.hardVetoes.length === 0) {
      scored.push(candidate);
    }
  }

  const offerConflicts =
    offer.category === 'GUNDAM'
      ? offer.gundam.internalConflicts
      : offer.category === 'BLIND_BOX'
        ? offer.blindBox.internalConflicts
        : [];
  const resolvesAllConflicts = (candidate: ScoredCandidate): boolean => {
    if (offerConflicts.length === 0) return true;
    const exempted = new Set(candidate.exemptedConflicts ?? []);
    return offerConflicts.every((conflict) => exempted.has(conflict));
  };

  scored.sort((a, b) => {
    if (offerConflicts.length > 0) {
      const aResolved = resolvesAllConflicts(a);
      const bResolved = resolvesAllConflicts(b);
      if (aResolved !== bResolved) {
        return aResolved ? -1 : 1;
      }
    }
    if (a.sufficientEvidence !== b.sufficientEvidence) {
      return a.sufficientEvidence ? -1 : 1;
    }
    if (b.score !== a.score) return b.score - a.score;
    if (b.structuralObservedWeight !== a.structuralObservedWeight) {
      return b.structuralObservedWeight - a.structuralObservedWeight;
    }
    return a.productId.localeCompare(b.productId);
  });
  return scored;
}

/** 计算商品线别/规格的保守最低合理价下限（人民币分），用于无官方价与无中位数时的单条/小批次防漏 */
export function resolveMinPriceFloorCents(product?: ProductSignals): number | null {
  if (!product) return null;
  if (product.category === 'GUNDAM' && product.gundam) {
    const grade = product.gundam.grades[0];
    if (!grade) return null;
    const isPureExp =
      product.gundam.isPureExpansion !== undefined
        ? product.gundam.isPureExpansion
        : isExpansionVariantKey(product.gundam.variantKey);
    if (isPureExp) {
      return GUNDAM_EXPANSION_MIN_PRICE_CENTS[grade] ?? 1_500;
    }
    return GUNDAM_GRADE_MIN_PRICE_CENTS[grade] ?? null;
  }
  if (product.category === 'BLIND_BOX' && product.blindBox) {
    let floor: number | null = null;
    for (const spec of product.blindBox.specs) {
      const candidate = BLINDBOX_SPEC_MIN_PRICE_CENTS[spec];
      if (candidate !== undefined && (floor === null || candidate > floor)) {
        floor = candidate;
      }
    }
    return floor;
  }
  return null;
}

/** L4 产品级价格二次守卫（相对官方发售价 + 历史/分平台中位数 + 线别/规格保守底价保护） */
export function applyPriceGuard(
  offerCnyPriceCents: number,
  productOfficialPriceCents: number | null,
  historicalMedianCents: number | null,
  isSpecialEdition = false,
  policy: MatchPolicy = DEFAULT_MATCH_POLICY,
  product?: ProductSignals,
  isCrossPlatformMedian = false,
  isBatchMedian = false,
): PriceGuardStatus {
  if (!Number.isFinite(offerCnyPriceCents) || offerCnyPriceCents <= 0) {
    return 'price_outlier';
  }

  if (productOfficialPriceCents !== null && productOfficialPriceCents > 0) {
    const isMetalBuild = Boolean(
      product?.category === 'GUNDAM' && product.gundam?.grades.includes('METAL_BUILD'),
    );
    const isPureExpansion = Boolean(
      product?.category === 'GUNDAM' && product.gundam?.isPureExpansion === true,
    );
    const floorRatio = isSpecialEdition ? policy.specialPriceRatioFloor : policy.priceRatioFloor;
    const rawCeilRatio = isMetalBuild
      ? isPureExpansion
        ? policy.metalBuildExpansionPriceRatioCeil
        : isSpecialEdition
          ? policy.metalBuildSpecialPriceRatioCeil
          : policy.metalBuildPriceRatioCeil
      : isSpecialEdition
        ? policy.specialPriceRatioCeil
        : policy.priceRatioCeil;
    // 179 (#22): 全局上界保底豁免——低于官方参考价 3.0 倍均可放行，同时兼容既有更高上限（max(3.0, 原适用上限)）
    const ceilRatio = Math.max(3.0, rawCeilRatio);
    if (
      offerCnyPriceCents < Math.floor(productOfficialPriceCents * floorRatio) ||
      offerCnyPriceCents > Math.ceil(productOfficialPriceCents * ceilRatio)
    ) {
      return 'price_outlier';
    }
  }

  if (historicalMedianCents !== null && historicalMedianCents > 0) {
    const baseDeviationRatio = isCrossPlatformMedian
      ? policy.crossPlatformMedianDeviationRatio
      : policy.medianDeviationRatio;
    const deviationRatio = isBatchMedian
      ? Math.max(baseDeviationRatio, policy.crossPlatformMedianDeviationRatio)
      : baseDeviationRatio;

    // 官价锚定保护：当普通款存在官方发售价时，向下偏离校验的参考中位数不得高于官价 1.15 倍，
    // 防止高价直邮/溢价样本拉高历史或空库批次中位数，导致接近官价的正品集体触发 price_suspicious
    const lowerRefMedian =
      productOfficialPriceCents !== null && productOfficialPriceCents > 0 && !isSpecialEdition
        ? Math.min(historicalMedianCents, Math.ceil(productOfficialPriceCents * 1.15))
        : historicalMedianCents;
    const isPureExpansion = Boolean(
      product?.category === 'GUNDAM' && product.gundam?.isPureExpansion === true,
    );
    const skipSpecialBatchFloorCheck =
      (isBatchMedian || isPureExpansion) &&
      isSpecialEdition &&
      productOfficialPriceCents !== null &&
      productOfficialPriceCents > 0 &&
      offerCnyPriceCents >= Math.floor(productOfficialPriceCents * 0.85);
    const isBelowOfficial3xCap =
      productOfficialPriceCents !== null &&
      productOfficialPriceCents > 0 &&
      offerCnyPriceCents < productOfficialPriceCents * 3;

    if (
      (!isBelowOfficial3xCap && offerCnyPriceCents > Math.ceil(historicalMedianCents * 3)) ||
      (!skipSpecialBatchFloorCheck &&
        offerCnyPriceCents < Math.floor(lowerRefMedian * (1 - deviationRatio)))
    ) {
      return 'price_suspicious';
    }
  }

  const gradeFloorCents = resolveMinPriceFloorCents(product);
  if (gradeFloorCents !== null && offerCnyPriceCents < gradeFloorCents) {
    return 'price_suspicious';
  }

  return 'ok';
}

export function isMbCrossboneX3Product(product?: ProductSignals): boolean {
  if (!product || product.category !== 'GUNDAM' || !product.gundam) {
    return false;
  }
  const pg = product.gundam;
  return (
    pg.grades.includes('METAL_BUILD') &&
    pg.aliasKeys.includes('CROSSBONE') &&
    pg.modelFamilies.some((code) => normalizeModelFamilyCode(code) === 'XMX3') &&
    pg.variantKey === null &&
    pg.collabKey === null &&
    !pg.isPureExpansion
  );
}

export function isSpecialProductSignals(product?: ProductSignals): boolean {
  if (!product) return false;
  if (product.category === 'GUNDAM' && product.gundam) {
    return (
      product.gundam.collabKey !== null ||
      product.gundam.isLimitedEdition === true ||
      product.gundam.flags.some((f) => GUNDAM_ASYMMETRIC_FLAGS.has(f))
    );
  }
  if (product.category === 'BLIND_BOX' && product.blindBox) {
    return (
      product.blindBox.determinacy === 'HIDDEN' ||
      product.blindBox.specs.some((s) => s !== 'SINGLE_BOX')
    );
  }
  return false;
}

/** 结合候选排序与价格守卫产出确定性归类决策 */
export function decide(
  offerKey: string,
  offer: OfferSignals,
  ranked: readonly ScoredCandidate[],
  priceGuard: PriceGuardStatus,
  policy: MatchPolicy = DEFAULT_MATCH_POLICY,
  totalCategoryCandidates = ranked.length,
): ClassificationResult {
  const reported = ranked.slice(0, policy.maxCandidatesReported);
  const warnings: string[] = [];

  if (offer.category === 'UNKNOWN') {
    return {
      offerKey,
      confidence: 'UNMATCHED',
      category: 'UNKNOWN',
      productId: null,
      score: null,
      margin: null,
      reason: 'unclassifiable_category',
      candidates: [],
      warnings,
    };
  }

  const internalConflicts =
    offer.category === 'GUNDAM' ? offer.gundam.internalConflicts : offer.blindBox.internalConflicts;
  if (internalConflicts.length > 0) {
    const top1Exempted = new Set(ranked[0]?.exemptedConflicts ?? []);
    const unresolvedConflicts = internalConflicts.filter((conflict) => !top1Exempted.has(conflict));
    if (unresolvedConflicts.length > 0) {
      warnings.push(...unresolvedConflicts);
      return {
        offerKey,
        confidence: 'AMBIGUOUS',
        category: offer.category,
        productId: null,
        score: null,
        margin: null,
        reason: 'title_internal_conflict',
        candidates: reported,
        warnings,
      };
    }
  }

  if (totalCategoryCandidates === 0) {
    return {
      offerKey,
      confidence: 'UNMATCHED',
      category: offer.category,
      productId: null,
      score: null,
      margin: null,
      reason: 'no_candidate',
      candidates: [],
      warnings,
    };
  }

  if (ranked.length === 0) {
    const missingLineAnchor =
      offer.category === 'GUNDAM' &&
      offer.gundam.grades.length === 0 &&
      offer.barcodes.length === 0;
    return {
      offerKey,
      confidence: 'UNMATCHED',
      category: offer.category,
      productId: null,
      score: null,
      margin: null,
      reason: missingLineAnchor ? 'missing_line_anchor' : 'all_vetoed',
      candidates: [],
      warnings,
    };
  }

  const top1 = ranked[0];
  const sameTierSecond =
    ranked.slice(1).find((c) => c.sufficientEvidence === top1.sufficientEvidence) ?? null;
  const margin = sameTierSecond ? roundScore(top1.score - sameTierSecond.score) : null;

  if (top1.strongEvidence.length === 0) {
    return {
      offerKey,
      confidence: 'AMBIGUOUS',
      category: offer.category,
      productId: null,
      score: top1.score,
      margin,
      reason: 'missing_strong_evidence',
      candidates: reported,
      warnings,
    };
  }

  if (!top1.sufficientEvidence) {
    return {
      offerKey,
      confidence: 'AMBIGUOUS',
      category: offer.category,
      productId: null,
      score: top1.score,
      margin,
      reason: 'insufficient_evidence_weight',
      candidates: reported,
      warnings,
    };
  }

  if (top1.criticalMissing.length > 0) {
    warnings.push(...top1.criticalMissing.map((field) => `missing:${field}`));
    return {
      offerKey,
      confidence: 'AMBIGUOUS',
      category: offer.category,
      productId: null,
      score: top1.score,
      margin,
      reason: 'critical_field_missing',
      candidates: reported,
      warnings,
    };
  }

  if (top1.score < policy.ambiguousScore) {
    return {
      offerKey,
      confidence: 'UNMATCHED',
      category: offer.category,
      productId: null,
      score: top1.score,
      margin,
      reason: 'low_score',
      candidates: reported,
      warnings,
    };
  }

  if (top1.score <= policy.matchedScore) {
    return {
      offerKey,
      confidence: 'AMBIGUOUS',
      category: offer.category,
      productId: null,
      score: top1.score,
      margin,
      reason: 'low_score',
      candidates: reported,
      warnings,
    };
  }

  if (margin !== null && margin < policy.minMargin) {
    return {
      offerKey,
      confidence: 'AMBIGUOUS',
      category: offer.category,
      productId: null,
      score: top1.score,
      margin,
      reason: 'ambiguous_margin',
      candidates: reported,
      warnings,
    };
  }

  if (priceGuard !== 'ok') {
    return {
      offerKey,
      confidence: 'AMBIGUOUS',
      category: offer.category,
      productId: null,
      score: top1.score,
      margin,
      reason: priceGuard,
      candidates: reported,
      warnings,
    };
  }

  return {
    offerKey,
    confidence: 'MATCHED',
    category: offer.category,
    productId: top1.productId,
    score: top1.score,
    margin,
    reason: 'ok',
    candidates: reported,
    warnings,
  };
}

/** 组合纯函数：完成单条报价的解析、候选排序、价格校验与归类决策 */
export function classifyOffer(
  offer: Pick<NormalizedOffer, 'platform' | 'externalItemId' | 'title'>,
  products: readonly ProductSignals[],
  priceGuardOrResolver:
    PriceGuardStatus | ((topProduct: ProductSignals) => PriceGuardStatus) = 'ok',
  policy: MatchPolicy = DEFAULT_MATCH_POLICY,
): ClassificationResult {
  const offerKey = `${offer.platform}:${offer.externalItemId}`;
  const signals = parseOfferSignals(offer.title);
  const categoryCount = products.filter((p) => p.category === signals.category).length;
  const ranked = rankCandidates(signals, products, policy);

  let priceGuard: PriceGuardStatus = 'ok';
  if (typeof priceGuardOrResolver === 'function') {
    const topId = ranked[0]?.productId;
    const topProduct = topId ? products.find((p) => p.productId === topId) : undefined;
    if (topProduct) {
      priceGuard = priceGuardOrResolver(topProduct);
    }
  } else {
    priceGuard = priceGuardOrResolver;
  }

  return decide(offerKey, signals, ranked, priceGuard, policy, categoryCount);
}
