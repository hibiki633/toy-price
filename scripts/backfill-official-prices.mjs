import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { convertToCnyCents, DEFAULT_JPY_TO_CNY_RATE } from '@toy-price/shared';
import { DEFAULT_OUTPUT_CATALOG, TARGET_CATEGORIES } from './build-batch1-catalog.mjs';
import { extractCatalogKeyFromAliases } from './import-batch1-638.mjs';

const VALID_CURRENCIES = new Set(['CNY', 'JPY']);
const MIN_VALID_JPY_TO_CNY_RATE = 0.01;
const MAX_VALID_JPY_TO_CNY_RATE = 0.2;

function loadEnvSilently() {
  if (process.env.DATABASE_URL) return;
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

function sanitizeDbError(err) {
  const raw = err instanceof Error ? err.message : String(err ?? 'unknown');
  const firstMeaningful = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) =>
      /can't reach|connect|refused|timeout|denied|unknown database|not found|prisma/i.test(line),
    );
  const picked = firstMeaningful || raw.split(/\r?\n/)[0] || 'database connection failed';
  return picked
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+)@/g, '$1[REDACTED]@')
    .slice(0, 180);
}

function resolveJpyToCnyRate(env = process.env) {
  const raw = env.FX_JPY_TO_CNY_RATE?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (
      Number.isFinite(parsed) &&
      parsed > MIN_VALID_JPY_TO_CNY_RATE &&
      parsed < MAX_VALID_JPY_TO_CNY_RATE
    ) {
      return { rate: parsed, source: 'env' };
    }
  }
  return { rate: DEFAULT_JPY_TO_CNY_RATE, source: 'fallback' };
}

function normalizeOptionalText(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseBackfillArgs(argv) {
  let filePath = DEFAULT_OUTPUT_CATALOG;
  let explicitDryRun = false;
  let apply = false;
  let jsonOutput = false;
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
    } else if (token === '--file' && argv[i + 1]) {
      filePath = argv[++i];
    } else if (token.startsWith('--file=')) {
      filePath = token.slice('--file='.length);
    } else if (!token.startsWith('--')) {
      filePath = token;
    }
  }

  if (explicitDryRun && apply) {
    throw new Error('不能同时指定 --dry-run 与 --apply');
  }

  return {
    filePath,
    dryRun: !apply,
    apply,
    jsonOutput,
    help,
  };
}

function buildExistingIndex(rows) {
  const byBarcode = new Map();
  const byCatalogKey = new Map();
  const byBrandAndName = new Map();

  for (const row of rows) {
    const barcode = normalizeOptionalText(row.barcode);
    if (barcode) {
      byBarcode.set(barcode, row);
    }
    const cKey = extractCatalogKeyFromAliases(row.aliases);
    if (cKey) {
      byCatalogKey.set(cKey, row);
    }
    if (row.brandName && row.name) {
      byBrandAndName.set(`${row.brandName}\0${row.name}`, row);
    }
  }

  return { byBarcode, byCatalogKey, byBrandAndName };
}

function findMatchingDbRow(item, index) {
  const barcode = normalizeOptionalText(item.barcode);
  if (barcode && index.byBarcode.has(barcode)) {
    return { row: index.byBarcode.get(barcode), matchedBy: 'barcode' };
  }
  const catalogKey = normalizeOptionalText(item.catalogKey);
  if (catalogKey && index.byCatalogKey.has(catalogKey)) {
    return { row: index.byCatalogKey.get(catalogKey), matchedBy: 'catalogKey' };
  }
  if (item.brandName && item.name) {
    const key = `${item.brandName}\0${item.name}`;
    if (index.byBrandAndName.has(key)) {
      return { row: index.byBrandAndName.get(key), matchedBy: 'brandAndName' };
    }
  }
  return { row: null, matchedBy: null };
}

/**
 * 判断库内商品是否已经拥有非空官方参考价（任一官方价字段非空即视为已有价，严格禁止覆盖）
 */
export function hasExistingOfficialPrice(row) {
  return (
    row.officialCurrency !== null ||
    row.officialOriginalAmount !== null ||
    row.officialPriceCents !== null
  );
}

/**
 * 校验并计算单条目录项待回填的官方参考价字段（与 import-catalog / import-batch1-638 换算口径 100% 一致）
 */
export function resolveIncomingOfficialPrice(item, jpyToCnyRate) {
  const currency = item?.officialCurrency;
  const originalAmount = item?.officialOriginalAmount;

  if (currency === undefined && originalAmount === undefined) {
    return null;
  }
  if (!VALID_CURRENCIES.has(currency)) {
    throw new Error(`非法 officialCurrency (${item?.name ?? 'unknown'}): ${String(currency)}`);
  }
  if (!Number.isInteger(originalAmount) || originalAmount <= 0) {
    throw new Error(
      `非法 officialOriginalAmount (${item?.name ?? 'unknown'}): ${String(originalAmount)}`,
    );
  }

  const officialPriceCents =
    item.officialPriceCents !== undefined && item.officialPriceCents !== null
      ? item.officialPriceCents
      : convertToCnyCents(originalAmount, currency, jpyToCnyRate);

  if (!Number.isInteger(officialPriceCents) || officialPriceCents <= 0) {
    throw new Error(
      `非法折算 officialPriceCents (${item?.name ?? 'unknown'}): ${String(officialPriceCents)}`,
    );
  }

  return {
    officialCurrency: currency,
    officialOriginalAmount: originalAmount,
    officialPriceCents,
  };
}

/**
 * 幂等增量回填官方参考价核心引擎：
 * - 默认 dry-run（只读，不写库）
 * - 仅回填数据库内官方参考价全部为空的既有 SKU
 * - 严禁清库、严禁删除、严禁修改 PlatformListing、严禁覆盖已有非空官方参考价
 * - 事务内采用条件 updateMany（where officialCurrency/officialOriginalAmount/officialPriceCents 均为 null）防止并发覆盖
 */
export async function executeOfficialPriceBackfill(options = {}) {
  const rootDir = options.rootDir ?? process.cwd();
  const dryRun = options.dryRun !== false;
  const filePath = options.filePath ?? DEFAULT_OUTPUT_CATALOG;
  const absPath = resolve(rootDir, filePath);

  if (!existsSync(absPath)) {
    throw new Error(`找不到商品目录文件: ${absPath}`);
  }

  const payload = JSON.parse(readFileSync(absPath, 'utf8'));
  const items = Array.isArray(payload) ? payload : payload?.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(`商品目录文件缺少有效非空 items 数组: ${absPath}`);
  }

  const { rate: jpyToCnyRate, source: rateSource } = resolveJpyToCnyRate(options.env);

  let prisma = options.prisma ?? null;
  const ownsPrisma = !prisma;
  if (!prisma) {
    loadEnvSilently();
    prisma = new PrismaClient();
  }

  try {
    let dbRows;
    try {
      const rawRows = await prisma.toyProduct.findMany({
        select: {
          id: true,
          name: true,
          barcode: true,
          aliases: true,
          officialCurrency: true,
          officialOriginalAmount: true,
          officialPriceCents: true,
          brand: {
            select: {
              name: true,
            },
          },
        },
      });
      dbRows = rawRows.map((row) => ({
        id: row.id,
        name: row.name,
        brandName: row.brand?.name ?? '',
        barcode: row.barcode ?? null,
        aliases: row.aliases ?? null,
        officialCurrency: row.officialCurrency ?? null,
        officialOriginalAmount: row.officialOriginalAmount ?? null,
        officialPriceCents: row.officialPriceCents ?? null,
      }));
    } catch (err) {
      throw new Error(`连接数据库失败: ${sanitizeDbError(err)}`, { cause: err });
    }

    const index = buildExistingIndex(dbRows);
    const byCategory = {};
    for (const cfg of TARGET_CATEGORIES) {
      byCategory[cfg.name] = {
        catalogItems: 0,
        plannedBackfill: 0,
        skippedAlreadyHasPrice: 0,
        skippedNoCatalogPrice: 0,
        unmatchedInDb: 0,
      };
    }

    const plan = [];
    const seenProductIds = new Set();
    let skippedAlreadyHasPrice = 0;
    let skippedNoCatalogPrice = 0;
    let unmatchedInDb = 0;
    let skippedDuplicateInFile = 0;

    for (const item of items) {
      const catKey = item.sourceCategory || 'OTHER';
      if (!byCategory[catKey]) {
        byCategory[catKey] = {
          catalogItems: 0,
          plannedBackfill: 0,
          skippedAlreadyHasPrice: 0,
          skippedNoCatalogPrice: 0,
          unmatchedInDb: 0,
        };
      }
      const bucket = byCategory[catKey];
      bucket.catalogItems += 1;

      const incomingPrice = resolveIncomingOfficialPrice(item, jpyToCnyRate);
      if (!incomingPrice) {
        skippedNoCatalogPrice += 1;
        bucket.skippedNoCatalogPrice += 1;
        continue;
      }

      const { row: matchedRow, matchedBy } = findMatchingDbRow(item, index);
      if (!matchedRow) {
        unmatchedInDb += 1;
        bucket.unmatchedInDb += 1;
        continue;
      }

      if (seenProductIds.has(matchedRow.id)) {
        skippedDuplicateInFile += 1;
        continue;
      }
      seenProductIds.add(matchedRow.id);

      if (hasExistingOfficialPrice(matchedRow)) {
        skippedAlreadyHasPrice += 1;
        bucket.skippedAlreadyHasPrice += 1;
        continue;
      }

      bucket.plannedBackfill += 1;
      plan.push({
        productId: matchedRow.id,
        productName: matchedRow.name,
        matchedBy,
        sourceCategory: catKey,
        data: incomingPrice,
      });
    }

    let appliedBackfills = 0;
    let skippedByConcurrentGuard = 0;

    if (!dryRun && plan.length > 0) {
      await prisma.$transaction(
        async (tx) => {
          for (const step of plan) {
            const res = await tx.toyProduct.updateMany({
              where: {
                id: step.productId,
                officialCurrency: null,
                officialOriginalAmount: null,
                officialPriceCents: null,
              },
              data: {
                officialCurrency: step.data.officialCurrency,
                officialOriginalAmount: step.data.officialOriginalAmount,
                officialPriceCents: step.data.officialPriceCents,
              },
            });
            if (res.count === 1) {
              appliedBackfills += 1;
            } else {
              skippedByConcurrentGuard += 1;
            }
          }
        },
        { maxWait: 15_000, timeout: 120_000 },
      );
    }

    const dbTotalSkus = dbRows.length;
    const dbWithPriceBefore = dbRows.filter((r) => hasExistingOfficialPrice(r)).length;
    const dbMissingPriceBefore = dbTotalSkus - dbWithPriceBefore;
    const projectedWithPriceAfter = dbWithPriceBefore + (dryRun ? plan.length : appliedBackfills);
    const projectedMissingPriceAfter = dbTotalSkus - projectedWithPriceAfter;

    return {
      mode: dryRun ? 'dry-run' : 'apply',
      filePath,
      jpyToCnyRate,
      rateSource,
      dbTotalSkus,
      dbWithPriceBefore,
      dbMissingPriceBefore,
      catalogTotalItems: items.length,
      plannedBackfills: plan.length,
      appliedBackfills,
      skippedAlreadyHasPrice,
      skippedNoCatalogPrice,
      unmatchedInDb,
      skippedDuplicateInFile,
      skippedByConcurrentGuard,
      projectedWithPriceAfter,
      projectedMissingPriceAfter,
      byCategory,
    };
  } finally {
    if (ownsPrisma && prisma) {
      await prisma.$disconnect().catch(() => {});
    }
  }
}

function printHumanReport(result) {
  console.log('');
  console.log(`=== 官方参考价幂等增量回填报告 [${result.mode.toUpperCase()}] ===`);
  console.log(`目录文件: ${result.filePath}`);
  console.log(`日元汇率: ${result.jpyToCnyRate} (${result.rateSource})`);
  console.log(
    `数据库现状: 总SKU=${result.dbTotalSkus} | 已有官价=${result.dbWithPriceBefore} | 缺失官价=${result.dbMissingPriceBefore}`,
  );
  console.log(
    `目录统计: 总条目=${result.catalogTotalItems} | 计划回填=${result.plannedBackfills} | 跳过(库内已有官价)=${result.skippedAlreadyHasPrice} | 跳过(目录暂无官价)=${result.skippedNoCatalogPrice} | 库内未命中=${result.unmatchedInDb}`,
  );
  if (result.mode === 'apply') {
    console.log(
      `实跑落库: appliedBackfills=${result.appliedBackfills} | skippedByConcurrentGuard=${result.skippedByConcurrentGuard}`,
    );
  }
  console.log(
    `回填后覆盖: 有官价=${result.projectedWithPriceAfter}/${result.dbTotalSkus} (${((result.projectedWithPriceAfter / Math.max(1, result.dbTotalSkus)) * 100).toFixed(1)}%) | 仍缺失=${result.projectedMissingPriceAfter}`,
  );
  console.log('');
  console.log('分类 | 目录总数 | 计划回填 | 已有跳过 | 无官价跳过 | 未命中库');
  console.log('--- | ---: | ---: | ---: | ---: | ---:');
  for (const [cat, stats] of Object.entries(result.byCategory)) {
    if (stats.catalogItems === 0) continue;
    console.log(
      `${cat} | ${stats.catalogItems} | ${stats.plannedBackfill} | ${stats.skippedAlreadyHasPrice} | ${stats.skippedNoCatalogPrice} | ${stats.unmatchedInDb}`,
    );
  }
  if (result.mode === 'dry-run') {
    console.log('');
    console.log(
      '[DRY-RUN] 未写入任何数据库记录。确认无误后执行: node scripts/backfill-official-prices.mjs --apply',
    );
  }
}

function printHelp() {
  console.log(`用法:
  node scripts/backfill-official-prices.mjs --dry-run
  node scripts/backfill-official-prices.mjs --apply

选项:
  --dry-run        只读校验并输出回填计划（默认行为，不写库）
  --apply          执行事务化幂等增量回填（仅更新官方参考价为空的 SKU，严禁覆盖非空值）
  --file <path>    指定目录 JSON 文件路径（默认 ${DEFAULT_OUTPUT_CATALOG}）
  --json           以 JSON 格式输出结构化报告
  --help, -h       显示帮助信息`);
}

async function main() {
  const args = parseBackfillArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const result = await executeOfficialPriceBackfill({
    rootDir: process.cwd(),
    filePath: args.filePath,
    dryRun: args.dryRun,
  });

  if (args.jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHumanReport(result);
  }
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error(
      '[backfill-official-prices] 执行失败:',
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  });
}
