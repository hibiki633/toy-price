import { CurrencyCode } from '@toy-price/api-types';
import { DEFAULT_JPY_TO_CNY_RATE } from './constants.js';

/**
 * 将人民币分格式化为元字符串（保留两位小数）
 */
export function centsToYuan(cents: number): string {
  if (!Number.isFinite(cents)) {
    throw new RangeError('cents must be a finite number');
  }
  return (cents / 100).toFixed(2);
}

/**
 * 将元金额转换为整数分（四舍五入）
 */
export function yuanToCents(yuan: number | string): number {
  let numeric: number;
  if (typeof yuan === 'string') {
    const trimmed = yuan.trim();
    if (trimmed === '') {
      throw new RangeError('yuan must be a finite number');
    }
    numeric = Number(trimmed);
  } else {
    numeric = yuan;
  }
  if (!Number.isFinite(numeric)) {
    throw new RangeError('yuan must be a finite number');
  }
  return Math.round(numeric * 100);
}

/**
 * 将原币种金额统一折算为人民币分
 * - CNY: originalAmount 单位为分
 * - JPY: originalAmount 单位为日元（整数）
 */
export function convertToCnyCents(
  originalAmount: number,
  currency: CurrencyCode,
  jpyToCnyRate: number = DEFAULT_JPY_TO_CNY_RATE,
): number {
  if (!Number.isFinite(originalAmount) || originalAmount < 0) {
    throw new RangeError('originalAmount must be a non-negative finite number');
  }

  switch (currency) {
    case CurrencyCode.CNY:
      return Math.round(originalAmount);
    case CurrencyCode.JPY:
      if (!Number.isFinite(jpyToCnyRate) || jpyToCnyRate <= 0) {
        throw new RangeError('jpyToCnyRate must be a positive finite number');
      }
      return Math.round(originalAmount * jpyToCnyRate * 100);
    default: {
      const exhaustiveCheck: never = currency;
      throw new Error(`Unsupported currency: ${String(exhaustiveCheck)}`);
    }
  }
}

/**
 * 计算当前价格相对官方发售价的折溢价百分比（保留 1 位小数）
 * 例如：官方 100 元，现价 115 元 -> 返回 15；现价 80 元 -> 返回 -20
 */
export function calculatePremiumRate(
  currentCnyCents: number,
  officialCnyCents: number | null | undefined,
): number | null {
  if (
    officialCnyCents == null ||
    !Number.isFinite(officialCnyCents) ||
    officialCnyCents <= 0 ||
    !Number.isFinite(currentCnyCents) ||
    currentCnyCents < 0
  ) {
    return null;
  }

  const rate = ((currentCnyCents - officialCnyCents) / officialCnyCents) * 100;
  return Math.round(rate * 10) / 10;
}

/**
 * 计算当前人民币价格折合日元官价的“算率”（保留 1 位小数）
 * 例如：官价 4500 日元、现价 ¥219.00（21900 分）-> 21900 / 4500 = 4.866... -> 返回 4.9
 */
export function calculateYenMultiplier(
  currentCnyCents: number,
  officialJpyAmount: number | null | undefined,
): number | null {
  if (
    officialJpyAmount == null ||
    !Number.isFinite(officialJpyAmount) ||
    officialJpyAmount <= 0 ||
    !Number.isFinite(currentCnyCents) ||
    currentCnyCents < 0
  ) {
    return null;
  }

  return Math.round((currentCnyCents * 10) / officialJpyAmount) / 10;
}
