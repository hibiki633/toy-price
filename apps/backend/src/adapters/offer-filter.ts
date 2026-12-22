import type { CurrencyCode } from '@toy-price/api-types';
import { convertToCnyCents } from '@toy-price/shared';
import type { NormalizedOffer } from './platform-adapter.interface';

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
  /** 命中的黑名单词 */
  keyword: string;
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
 * - 当 shopName 缺失时附带 externalItemId，避免跨店误合并
 */
export function buildOfferDedupeKey(offer: NormalizedOffer): string {
  const shop = normalizeOfferTitle(offer.shopName ?? '').toLowerCase();
  if (!shop) {
    return JSON.stringify([offer.platform, '__no_shop__', offer.externalItemId]);
  }
  const titleKey = normalizeOfferTitle(offer.title)
    .toLowerCase()
    .replace(/[【】[\]()（）\-—_·.,，。!！?？/\\|]+/g, '');
  return JSON.stringify([offer.platform, shop, titleKey]);
}

/**
 * 检查关键词的某一次出现是否处于安全的“随本体附赠”上下文
 */
function isSafeOccurrence(normalized: string, rule: TitleBlacklistRule, idx: number): boolean {
  if (rule.safeContains?.some((phrase) => normalized.includes(phrase))) {
    return true;
  }

  if (!rule.safePrefixes || idx === 0) {
    return false;
  }

  const afterKeyword = normalized.slice(idx + rule.keyword.length, idx + rule.keyword.length + 4);
  if (STANDALONE_SUFFIX_PATTERN.test(afterKeyword.trim())) {
    return false;
  }

  const lookback = normalized.slice(Math.max(0, idx - 4), idx).trimEnd();
  const matchedPrefix = rule.safePrefixes.find((prefix) => lookback.endsWith(prefix));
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
 * 判定标题是否为非本体商品（定金/尾款/配件/展示盒/运费等）
 * 会逐一检查关键词的所有出现位置，只要存在任一非安全出现即拦截
 */
export function checkOfferTitle(title: string): string | null {
  const normalized = normalizeOfferTitle(title);
  if (!normalized) {
    return 'empty_title';
  }

  for (const rule of TITLE_BLACKLIST_RULES) {
    let idx = normalized.indexOf(rule.keyword);
    while (idx !== -1) {
      if (!isSafeOccurrence(normalized, rule, idx)) {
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
 * 过滤非本体与异常报价，并对同平台同店铺重复铺货保留最低有效价
 */
export function filterAndDedupeOffers(
  offers: NormalizedOffer[],
  options: OfferFilterOptions = {},
): OfferFilterResult {
  const rejected: RejectedOffer[] = [];
  const bestByKey = new Map<string, { offer: NormalizedOffer; cnyPriceCents: number }>();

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

    const key = buildOfferDedupeKey(offer);
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, { offer, cnyPriceCents });
    } else if (cnyPriceCents < existing.cnyPriceCents) {
      rejected.push({ offer: existing.offer, reason: 'duplicate_higher_price' });
      bestByKey.set(key, { offer, cnyPriceCents });
    } else {
      rejected.push({ offer, reason: 'duplicate_higher_price' });
    }
  }

  return {
    kept: Array.from(bestByKey.values()).map((entry) => entry.offer),
    rejected,
  };
}
