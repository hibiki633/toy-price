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
}

const NEGATED_PREFIX_PATTERN = /[不无没非另单]$/;
const STANDALONE_SUFFIX_PATTERN = /^(?:另拍|另售|单拍|单卖|单出|补拍|专拍)/;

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
  { keyword: '差价', reason: 'service_link:price_diff' },
  { keyword: '空盒', reason: 'non_body:empty_box' },
  { keyword: '说明书', reason: 'non_body:manual', safePrefixes: ['含', '带', '附', '送', '有'] },
  {
    keyword: '水贴',
    reason: 'accessory:decal',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
  },
  {
    keyword: '灯组',
    reason: 'accessory:led',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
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
  },
  {
    keyword: '地台',
    reason: 'accessory:base',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
  },
  { keyword: '散件', reason: 'non_body:parts' },
  {
    keyword: '零件',
    reason: 'non_body:parts',
    safePrefixes: ['含', '带', '附', '送', '赠', '附带', '附赠'],
  },
  {
    keyword: '配件',
    reason: 'accessory:parts',
    safePrefixes: ['含', '带', '附', '送', '赠', '配', '附带', '附赠'],
  },
  // 盗版 / 第三方翻模类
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
  // 改色 / 板喷 / 定制类
  { keyword: '改色', reason: 'custom:repaint', safeContains: ['非改色'] },
  { keyword: '板喷', reason: 'custom:pre_painted', safeContains: ['非板喷'] },
  { keyword: '重涂', reason: 'custom:repaint', safeContains: ['非重涂'] },
  { keyword: '喷涂版', reason: 'custom:painted' },
  { keyword: '改件', reason: 'custom:conversion_kit' },
  { keyword: '改造件', reason: 'custom:conversion_kit' },
  { keyword: '代工', reason: 'custom:commission', safeContains: ['非代工'] },
  {
    pattern: /(?<!万)代拼装?/g,
    reason: 'custom:commission',
    safeContains: ['非代拼', '非代拼装', '不是代拼'],
  },
  { keyword: '免拼装', reason: 'custom:commission', safeContains: ['非免拼装'] },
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

/**
 * 检查关键词的某一次出现是否处于安全的“随本体附赠”上下文
 */
function isSafeOccurrence(
  normalized: string,
  rule: TitleBlacklistRule,
  idx: number,
  matchLength: number,
): boolean {
  if (isCoveredBySafeContains(normalized, rule, idx, matchLength)) {
    return true;
  }

  if (!rule.safePrefixes || idx === 0) {
    return false;
  }

  const afterKeyword = normalized.slice(idx + matchLength, idx + matchLength + 4);
  if (STANDALONE_SUFFIX_PATTERN.test(afterKeyword.trim())) {
    return false;
  }

  const lookback = normalized.slice(Math.max(0, idx - 6), idx).trimEnd();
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
 * 判定标题是否为非本体/盗版/改色/残缺商品（定金/尾款/配件/盗版/改色/补件等）
 * 会逐一检查关键词的所有出现位置，只要存在任一非安全出现即拦截
 */
export function checkOfferTitle(title: string): string | null {
  const normalized = normalizeOfferTitle(title);
  if (!normalized) {
    return 'empty_title';
  }

  for (const rule of TITLE_BLACKLIST_RULES) {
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
        if (!isSafeOccurrence(normalized, rule, match.index, match[0].length)) {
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
      if (!isSafeOccurrence(normalized, rule, idx, rule.keyword.length)) {
        return rule.reason;
      }
      idx = normalized.indexOf(rule.keyword, idx + rule.keyword.length);
    }
  }

  return null;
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
    const titleReason = checkOfferTitle(offer.title);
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
