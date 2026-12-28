import type { ItemCondition, PlatformCode, ToyCategory } from './types';

export const PLATFORM_LABELS: Record<PlatformCode, string> = {
  TAOBAO: '淘宝',
  PINDUODUO: '拼多多',
  XIANYU: '闲鱼',
  SURUGAYA: '骏河屋',
};

export const CATEGORY_LABELS: Record<ToyCategory, string> = {
  GUNDAM: '成品/模型',
  BLIND_BOX: '盲盒潮玩',
};

export const CONDITION_LABELS: Record<ItemCondition, string> = {
  NEW: '全新',
  OPENED: '拆封',
  USED: '二手',
};

export function formatYuan(cents?: number | null): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) {
    return '--';
  }
  return (cents / 100).toFixed(2);
}

export function formatPremiumText(rate?: number | null): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) {
    return '';
  }
  if (rate > 0) {
    return `溢价 +${rate}%`;
  }
  if (rate < 0) {
    return `低于官方参考价 ${rate}%`;
  }
  return '持平官方参考价';
}

export function calculateYenMultiplier(
  currentCnyCents?: number | null,
  officialJpyAmount?: number | null,
): number | null {
  if (
    typeof officialJpyAmount !== 'number' ||
    !Number.isFinite(officialJpyAmount) ||
    officialJpyAmount <= 0 ||
    typeof currentCnyCents !== 'number' ||
    !Number.isFinite(currentCnyCents) ||
    currentCnyCents < 0
  ) {
    return null;
  }
  return Math.round((currentCnyCents * 10) / officialJpyAmount) / 10;
}

export function formatOfficialJpyNote(
  officialCurrency?: string,
  officialOriginalAmount?: number | null,
  lowestCnyPriceCents?: number | null,
): string {
  if (
    officialCurrency !== 'JPY' ||
    typeof officialOriginalAmount !== 'number' ||
    !Number.isFinite(officialOriginalAmount) ||
    officialOriginalAmount <= 0 ||
    typeof lowestCnyPriceCents !== 'number' ||
    !Number.isFinite(lowestCnyPriceCents) ||
    lowestCnyPriceCents <= 0
  ) {
    return '';
  }
  const multiplier = calculateYenMultiplier(lowestCnyPriceCents, officialOriginalAmount);
  if (multiplier === null) {
    return '';
  }
  return `${officialOriginalAmount}日元 · 约${multiplier.toFixed(1)}算`;
}

export function formatReleaseDate(releaseDate?: string | null): string {
  if (typeof releaseDate !== 'string') {
    return '';
  }
  const trimmed = releaseDate.trim();
  if (!trimmed) {
    return '';
  }
  const match = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?(?:$|T)/.exec(trimmed);
  if (!match) {
    return '';
  }
  const yearNum = Number(match[1]);
  const monthNum = Number(match[2]);
  if (!Number.isInteger(yearNum) || !Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) {
    return '';
  }
  if (match[3] !== undefined) {
    const dayNum = Number(match[3]);
    if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) {
      return '';
    }
    const probe = new Date(Date.UTC(yearNum, monthNum - 1, dayNum));
    if (
      probe.getUTCFullYear() !== yearNum ||
      probe.getUTCMonth() + 1 !== monthNum ||
      probe.getUTCDate() !== dayNum
    ) {
      return '';
    }
  }
  const month = String(monthNum).padStart(2, '0');
  return `${match[1]}年${month}月发售`;
}

export function formatOfficialJpyAmount(
  officialCurrency?: string,
  officialOriginalAmount?: number | null,
): string {
  if (
    officialCurrency !== 'JPY' ||
    typeof officialOriginalAmount !== 'number' ||
    !Number.isFinite(officialOriginalAmount) ||
    officialOriginalAmount <= 0
  ) {
    return '';
  }
  const formatted = String(Math.round(officialOriginalAmount)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ',',
  );
  return `${formatted}日元`;
}
