/** 数据库 ToyProduct.coverUrl 列最大长度（@db.VarChar(500)） */
export const MAX_IMAGE_URL_LENGTH = 500;

function isLocalhostHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

/**
 * 规范化外部商品主图 URL：
 * - 去首尾空白，以 // 开头时自动补全 https:
 * - 非本地回环域名的明文 http:// 自动升级为 https://（兼容微信小程序真机与 iOS ATS）
 * - 仅保留合法的 http(s):// 非空白 URL，且长度不超过 500 字符
 */
export function normalizeHttpImageUrl(raw?: string): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  if (!/^https?:\/\/\S+$/i.test(candidate)) {
    return undefined;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    const normalized =
      parsed.protocol === 'http:' && !isLocalhostHostname(parsed.hostname)
        ? candidate.replace(/^http:\/\//i, 'https://')
        : candidate;
    if (normalized.length > MAX_IMAGE_URL_LENGTH) {
      return undefined;
    }
    return normalized;
  } catch {
    return undefined;
  }
}
