import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { convertToCnyCents, DEFAULT_JPY_TO_CNY_RATE } from '@toy-price/shared';

export const DEFAULT_FX_PRIMARY_API_URL = 'https://open.er-api.com/v6/latest/JPY';
export const DEFAULT_FX_FALLBACK_API_URL = 'https://api.frankfurter.app/latest?from=JPY&to=CNY';
export const FX_MIN_SAFE_JPY_TO_CNY_RATE = 0.035;
export const FX_MAX_SAFE_JPY_TO_CNY_RATE = 0.065;
const DEFAULT_FX_TIMEOUT_MS = 5_000;
const DB_UPDATE_BATCH_SIZE = 50;

function loadEnvSilently() {
  if (process.env.DATABASE_URL) return;
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

function sanitizeError(err) {
  const raw = err instanceof Error ? err.message : String(err ?? 'unknown');
  const firstMeaningful = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) =>
      /can't reach|connect|refused|timeout|denied|unknown database|not found|prisma|http/i.test(
        line,
      ),
    );
  const picked = firstMeaningful || raw.split(/\r?\n/)[0] || 'unknown error';
  return picked
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+)@/g, '$1[REDACTED]@')
    .slice(0, 180);
}

export function isValidJpyToCnyRate(value) {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= FX_MIN_SAFE_JPY_TO_CNY_RATE &&
    value <= FX_MAX_SAFE_JPY_TO_CNY_RATE
  );
}

function extractProviderLabel(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function extractCnyRate(payload) {
  if (!payload || typeof payload !== 'object') return undefined;
  if (payload.rates && typeof payload.rates === 'object' && 'CNY' in payload.rates) {
    return payload.rates.CNY;
  }
  if (
    payload.conversion_rates &&
    typeof payload.conversion_rates === 'object' &&
    'CNY' in payload.conversion_rates
  ) {
    return payload.conversion_rates.CNY;
  }
  return undefined;
}

export function parseRefreshFxArgs(argv) {
  let explicitDryRun = false;
  let apply = false;
  let jsonOutput = false;
  let allowFallback = false;
  let rateOverride = undefined;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      help = true;
    } else if (token === '--dry-run') {
      explicitDryRun = true;
    } else if (token === '--apply') {
      apply = true;
    } else if (token === '--json') {
      jsonOutput = true;
    } else if (token === '--allow-fallback') {
      allowFallback = true;
    } else if (token === '--rate' && argv[i + 1] !== undefined) {
      rateOverride = Number(argv[++i]);
    } else if (token.startsWith('--rate=')) {
      rateOverride = Number(token.slice('--rate='.length));
    } else {
      throw new Error(`未知参数: ${token}`);
    }
  }

  if (explicitDryRun && apply) {
    throw new Error('不能同时指定 --dry-run 与 --apply');
  }

  return {
    dryRun: !apply,
    apply,
    jsonOutput,
    allowFallback,
    rateOverride,
    help,
  };
}

function resolveApiUrls(env = process.env) {
  const primary = env.FX_API_URL?.trim() || DEFAULT_FX_PRIMARY_API_URL;
  const rawFallback = env.FX_FALLBACK_API_URL;
  let fallback;
  if (rawFallback === undefined) {
    fallback = DEFAULT_FX_FALLBACK_API_URL;
  } else {
    const trimmed = rawFallback.trim();
    fallback =
      !trimmed || trimmed.toUpperCase() === 'NONE' || trimmed.toLowerCase() === 'false'
        ? null
        : trimmed;
  }

  const urls = [primary];
  if (fallback && fallback !== primary) {
    urls.push(fallback);
  }
  return urls;
}

function resolveTimeoutMs(env = process.env) {
  const raw = env.FX_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_FX_TIMEOUT_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_FX_TIMEOUT_MS;
}

export async function fetchJpyToCnyRateWithFallback(options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const attempts = [];

  if (options.rateOverride !== undefined) {
    if (!isValidJpyToCnyRate(options.rateOverride)) {
      attempts.push({
        provider: 'cli:--rate',
        status: 'circuit_broken',
        rate: options.rateOverride,
        error: `超出安全区间 [${FX_MIN_SAFE_JPY_TO_CNY_RATE}, ${FX_MAX_SAFE_JPY_TO_CNY_RATE}]`,
      });
      return {
        rate: DEFAULT_JPY_TO_CNY_RATE,
        source: 'fallback',
        provider: 'default_fallback',
        validationStatus: 'BLOCKED_CIRCUIT_BREAKER',
        circuitBroken: true,
        attempts,
      };
    }
    return {
      rate: options.rateOverride,
      source: 'cli',
      provider: 'cli:--rate',
      validationStatus: 'PASS',
      circuitBroken: false,
      attempts: [{ provider: 'cli:--rate', status: 'ok', rate: options.rateOverride }],
    };
  }

  const rawEnvRate = env.FX_JPY_TO_CNY_RATE?.trim();
  if (rawEnvRate) {
    const parsedEnvRate = Number(rawEnvRate);
    if (isValidJpyToCnyRate(parsedEnvRate)) {
      return {
        rate: parsedEnvRate,
        source: 'env',
        provider: 'env:FX_JPY_TO_CNY_RATE',
        validationStatus: 'PASS',
        circuitBroken: false,
        attempts: [{ provider: 'env:FX_JPY_TO_CNY_RATE', status: 'ok', rate: parsedEnvRate }],
      };
    }
    attempts.push({
      provider: 'env:FX_JPY_TO_CNY_RATE',
      status: 'circuit_broken',
      rate: parsedEnvRate,
      error: `超出安全区间 [${FX_MIN_SAFE_JPY_TO_CNY_RATE}, ${FX_MAX_SAFE_JPY_TO_CNY_RATE}]`,
    });
  }

  const urls = resolveApiUrls(env);
  const timeoutMs = resolveTimeoutMs(env);

  for (const url of urls) {
    const provider = extractProviderLabel(url);
    try {
      const response = await fetchImpl(url, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = await response.json();
      const rate = extractCnyRate(payload);
      if (!isValidJpyToCnyRate(rate)) {
        attempts.push({
          provider,
          status: 'circuit_broken',
          rate,
          error: `返回异常汇率 ${String(rate)}，超出安全区间 [${FX_MIN_SAFE_JPY_TO_CNY_RATE}, ${FX_MAX_SAFE_JPY_TO_CNY_RATE}]`,
        });
        continue;
      }
      attempts.push({ provider, status: 'ok', rate });
      return {
        rate,
        source: 'live',
        provider,
        validationStatus: 'PASS',
        circuitBroken: false,
        attempts,
      };
    } catch (err) {
      attempts.push({
        provider,
        status: 'error',
        error: sanitizeError(err),
      });
    }
  }

  return {
    rate: DEFAULT_JPY_TO_CNY_RATE,
    source: 'fallback',
    provider: 'default_fallback',
    validationStatus: 'DEGRADED_FALLBACK',
    circuitBroken: true,
    attempts,
  };
}

export async function executeRefreshFxOfficialPrices(options = {}) {
  const dryRun = options.dryRun !== false;
  const allowFallback = Boolean(options.allowFallback);
  const env = options.env ?? process.env;

  const fx = await fetchJpyToCnyRateWithFallback({
    env,
    fetchImpl: options.fetchImpl,
    rateOverride: options.rateOverride,
  });

  if (!isValidJpyToCnyRate(fx.rate)) {
    throw new Error(
      `[FX熔断] 最终汇率 ${String(fx.rate)} 未通过区间校验 [${FX_MIN_SAFE_JPY_TO_CNY_RATE}, ${FX_MAX_SAFE_JPY_TO_CNY_RATE}]，已拒绝写库`,
    );
  }

  let prisma = options.prisma ?? null;
  const ownsPrisma = !prisma;
  if (!prisma) {
    loadEnvSilently();
    prisma = new PrismaClient();
  }

  try {
    let rows;
    try {
      rows = await prisma.toyProduct.findMany({
        where: {
          officialCurrency: 'JPY',
          officialOriginalAmount: { not: null, gt: 0 },
        },
        select: {
          id: true,
          name: true,
          officialOriginalAmount: true,
          officialPriceCents: true,
        },
        orderBy: { id: 'asc' },
      });
    } catch (err) {
      throw new Error(`连接数据库失败: ${sanitizeError(err)}`, { cause: err });
    }

    const plannedUpdates = [];
    for (const row of rows) {
      if (
        typeof row.officialOriginalAmount !== 'number' ||
        !Number.isInteger(row.officialOriginalAmount) ||
        row.officialOriginalAmount <= 0
      ) {
        continue;
      }
      const nextOfficialPriceCents = convertToCnyCents(row.officialOriginalAmount, 'JPY', fx.rate);
      if (nextOfficialPriceCents !== row.officialPriceCents) {
        plannedUpdates.push({
          id: row.id,
          name: row.name,
          officialOriginalAmount: row.officialOriginalAmount,
          previousOfficialPriceCents: row.officialPriceCents,
          nextOfficialPriceCents,
        });
      }
    }

    let appliedUpdates = 0;
    let skippedWriteReason = undefined;

    if (!dryRun) {
      if (fx.circuitBroken && !allowFallback) {
        skippedWriteReason =
          '汇率触发熔断或降级兜底，已拒绝自动落库（如确认需按兜底汇率落库请显式附加 --allow-fallback）';
      } else if (plannedUpdates.length > 0) {
        for (let i = 0; i < plannedUpdates.length; i += DB_UPDATE_BATCH_SIZE) {
          const batch = plannedUpdates.slice(i, i + DB_UPDATE_BATCH_SIZE);
          await prisma.$transaction(
            batch.map((item) =>
              prisma.toyProduct.update({
                where: { id: item.id },
                data: { officialPriceCents: item.nextOfficialPriceCents },
              }),
            ),
          );
          appliedUpdates += batch.length;
        }
      }
    }

    return {
      mode: dryRun ? 'dry-run' : 'apply',
      rate: fx.rate,
      source: fx.source,
      provider: fx.provider,
      validationStatus: fx.validationStatus,
      safeRange: [FX_MIN_SAFE_JPY_TO_CNY_RATE, FX_MAX_SAFE_JPY_TO_CNY_RATE],
      circuitBroken: fx.circuitBroken,
      attempts: fx.attempts,
      totalJpyProducts: rows.length,
      plannedUpdates: plannedUpdates.length,
      unchangedProducts: rows.length - plannedUpdates.length,
      appliedUpdates,
      ...(skippedWriteReason ? { skippedWriteReason } : {}),
      sampleChanges: plannedUpdates.slice(0, 5),
    };
  } finally {
    if (ownsPrisma && prisma) {
      await prisma.$disconnect().catch(() => {});
    }
  }
}

function formatCents(cents) {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return 'null';
  return `¥${(cents / 100).toFixed(2)}`;
}

function printHumanReport(result) {
  console.log('');
  console.log(`=== 日元官价汇率刷新报告 [${result.mode.toUpperCase()}] ===`);
  console.log(`当前汇率: 1 JPY = ${result.rate} CNY`);
  console.log(`汇率来源: ${result.source} (${result.provider})`);
  console.log(
    `区间校验: ${result.validationStatus} (安全区间 [${result.safeRange[0]}, ${result.safeRange[1]}])`,
  );
  if (result.attempts.length > 0) {
    console.log('源探测记录:');
    for (const attempt of result.attempts) {
      const detail =
        attempt.status === 'ok'
          ? `rate=${attempt.rate}`
          : attempt.error || `rate=${String(attempt.rate)}`;
      console.log(`  - ${attempt.provider}: ${attempt.status} (${detail})`);
    }
  }
  console.log(
    `数据库统计: 日元官价商品=${result.totalJpyProducts} | 预计更新=${result.plannedUpdates} | 无变化=${result.unchangedProducts}`,
  );
  if (result.mode === 'apply') {
    console.log(`实际落库: appliedUpdates=${result.appliedUpdates}`);
    if (result.skippedWriteReason) {
      console.log(`跳过写库原因: ${result.skippedWriteReason}`);
    }
  }
  if (result.sampleChanges.length > 0) {
    console.log('变动预览（前 5 条）:');
    for (const item of result.sampleChanges) {
      console.log(
        `  - ${item.name} (${item.officialOriginalAmount} JPY): ${formatCents(item.previousOfficialPriceCents)} -> ${formatCents(item.nextOfficialPriceCents)}`,
      );
    }
  }
  if (result.mode === 'dry-run') {
    console.log('');
    console.log(
      '[DRY-RUN] 未写入任何数据库记录。确认无误后执行: node scripts/refresh-fx-official-prices.mjs --apply',
    );
  }
}

function printHelp() {
  console.log(`用法:
  node scripts/refresh-fx-official-prices.mjs --dry-run
  node scripts/refresh-fx-official-prices.mjs --apply

选项:
  --dry-run         只读拉取汇率、校验安全区间并输出预计更新条数（默认行为，不写库）
  --apply           按当日有效汇率批量重算并落库更新所有日元官价商品的 officialPriceCents
  --rate <number>   显式指定日元兑人民币汇率（同样受 [0.035, 0.065] 区间熔断保护）
  --allow-fallback  当全部实时源失败降级到 0.048 时仍允许 --apply 落库（默认拒绝覆盖）
  --json            以 JSON 格式输出结构化报告
  --help, -h        显示帮助信息`);
}

async function main() {
  const args = parseRefreshFxArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const result = await executeRefreshFxOfficialPrices({
    dryRun: args.dryRun,
    allowFallback: args.allowFallback,
    rateOverride: args.rateOverride,
  });

  if (args.jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHumanReport(result);
  }

  if (!args.dryRun && result.skippedWriteReason) {
    process.exitCode = 2;
  }
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error('[refresh-fx-official-prices] 执行失败:', sanitizeError(err));
    process.exit(1);
  });
}
