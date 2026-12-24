/**
 * 解析 TCP 端口环境变量（1-65535 整数）；空字符串、空白或非法值回退 fallback，避免 Number('') 误解析为 0
 */
export function parsePortEnv(raw: string | number | undefined | null, fallback: number): number {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return fallback;
    }
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : fallback;
  }
  return Number.isInteger(raw) && raw >= 1 && raw <= 65535 ? raw : fallback;
}

/**
 * 解析布尔型环境变量；未设置或无法识别时返回 fallback
 */
export function parseBooleanEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return fallback;
  }
  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return fallback;
}

/**
 * 判断是否启用 Swagger /docs：
 * - 显式配置 ENABLE_SWAGGER（或 SWAGGER_ENABLED）时以配置为准
 * - 默认在 production 环境关闭，非 production 环境开启
 */
export function shouldEnableSwagger(env: NodeJS.ProcessEnv = process.env): boolean {
  const nodeEnv = String(env['NODE_ENV'] ?? 'development')
    .trim()
    .toLowerCase();
  const explicitFlag = env['ENABLE_SWAGGER'] ?? env['SWAGGER_ENABLED'];
  return parseBooleanEnv(explicitFlag, nodeEnv !== 'production');
}

/**
 * 解析 Express trust proxy 配置：
 * - 空值 / false / 0 / off -> false
 * - true / on -> true
 * - 正整数字符串（如 "1"）-> 对应跳数 number
 * - 其余非空字符串（如 "loopback" / "127.0.0.1"）-> 原样传给 Express
 */
export function parseTrustProxy(raw?: string): boolean | number | string {
  if (typeof raw !== 'string') {
    return false;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') {
    return false;
  }
  if (lower === 'true' || lower === 'on' || lower === 'yes') {
    return true;
  }
  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    return Number.isSafeInteger(hops) && hops > 0 ? hops : false;
  }
  return trimmed;
}

/**
 * 解析 CORS 允许的 Origin 策略：
 * - 支持通过 CORS_ORIGINS（或 CORS_ORIGIN）配置逗号分隔的白名单，或 "*" 放行全部
 * - 未配置时：production 环境默认禁用跨站 CORS（false），非 production 环境默认放行本地开发调试（true）
 */
export function resolveCorsOrigin(env: NodeJS.ProcessEnv = process.env): boolean | string[] {
  const nodeEnv = String(env['NODE_ENV'] ?? 'development')
    .trim()
    .toLowerCase();
  const raw = (env['CORS_ORIGINS'] ?? env['CORS_ORIGIN'] ?? '').trim();
  if (!raw) {
    return nodeEnv !== 'production';
  }
  if (raw === '*') {
    return true;
  }
  const allowlist = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (allowlist.length === 0) {
    return nodeEnv !== 'production';
  }
  return allowlist;
}
