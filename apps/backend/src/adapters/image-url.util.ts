/** 数据库 ToyProduct.coverUrl 列最大长度（@db.VarChar(500)） */
export const MAX_IMAGE_URL_LENGTH = 500;

/**
 * 规范化外部商品主图 URL：
 * - 去首尾空白，以 // 开头时自动补全 https:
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
  if (candidate.length > MAX_IMAGE_URL_LENGTH || !/^https?:\/\/\S+$/i.test(candidate)) {
    return undefined;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    return candidate;
  } catch {
    return undefined;
  }
}
