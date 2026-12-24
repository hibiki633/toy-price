const DEFAULT_ERROR_SUMMARY_MAX_LENGTH = 200;
const URL_CREDENTIALS_REGEX = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+)@/g;
const AUTH_SCHEME_TOKEN_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PREFIX_TOKEN_REGEX = /\b(?:sk|pk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_-]{8,}\b/g;
const SENSITIVE_KEY_VALUE_REGEX =
  /((?:[A-Za-z0-9_-]*(?:secret|token|password|passwd|pwd|api[_-]?key|private[_-]?key|access[_-]?key|app[_-]?key|client[_-]?id))|(?:(?<![A-Za-z0-9_-])(?:authorization|cookie|set-cookie|sign|signature)))(["']?\s*[:=]\s*)(?:"([^"]*)"|'([^']*)'|(?:(?:Bearer|Basic)\s+)?([^\s,&;)}\]"']+))/gi;

/**
 * 将异常对象归一化为单行、脱敏、截断后的错误摘要，防止日志、API 响应或终端摘要泄漏凭据、密钥或完整签名 URL
 */
export function sanitizeErrorSummary(
  error: unknown,
  maxLength = DEFAULT_ERROR_SUMMARY_MAX_LENGTH,
): string {
  const raw =
    error instanceof Error
      ? error.message || error.name
      : typeof error === 'string'
        ? error
        : String(error ?? '');
  const singleLine = raw.replace(/\s+/g, ' ').trim();
  if (!singleLine) {
    return 'unknown error';
  }

  const redacted = singleLine
    .replace(URL_CREDENTIALS_REGEX, '$1[REDACTED]@')
    .replace(AUTH_SCHEME_TOKEN_REGEX, '$1 [REDACTED]')
    .replace(
      SENSITIVE_KEY_VALUE_REGEX,
      (_match, key: string, sep: string, dq?: string, sq?: string) => {
        if (dq !== undefined) {
          return `${key}${sep}"[REDACTED]"`;
        }
        if (sq !== undefined) {
          return `${key}${sep}'[REDACTED]'`;
        }
        return `${key}${sep}[REDACTED]`;
      },
    )
    .replace(SECRET_PREFIX_TOKEN_REGEX, '[REDACTED]');

  const safeMax = Number.isFinite(maxLength) && maxLength >= 16 ? Math.trunc(maxLength) : 200;
  if (redacted.length <= safeMax) {
    return redacted;
  }
  return `${redacted.slice(0, safeMax - 3)}...`;
}
