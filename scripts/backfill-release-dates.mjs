import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import {
  DEFAULT_FINISHED_CATALOG,
  DEFAULT_INITIAL_CATALOG,
  DEFAULT_OUTPUT_CATALOG,
} from './build-batch1-catalog.mjs';
import { extractCatalogKeyFromAliases } from './import-batch1-638.mjs';

export const DEFAULT_CATALOG_FILES = Object.freeze([
  DEFAULT_INITIAL_CATALOG,
  DEFAULT_FINISHED_CATALOG,
  DEFAULT_OUTPUT_CATALOG,
]);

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

function normalizeOptionalText(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseBackfillReleaseDateArgs(argv) {
  const explicitFiles = [];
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
      explicitFiles.push(argv[++i]);
    } else if (token.startsWith('--file=')) {
      explicitFiles.push(token.slice('--file='.length));
    } else if (!token.startsWith('--')) {
      explicitFiles.push(token);
    }
  }

  if (explicitDryRun && apply) {
    throw new Error('不能同时指定 --dry-run 与 --apply');
  }

  return {
    filePaths: explicitFiles.length > 0 ? explicitFiles : [...DEFAULT_CATALOG_FILES],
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
 * 判断库内商品是否已经拥有非空 releaseDate（严禁覆盖已有非空值）
 */
export function hasExistingReleaseDate(row) {
  return row.releaseDate !== null && row.releaseDate !== undefined;
}

/**
 * 校验并解析目录项 releaseDate（兼容 YYYY-MM 与 YYYY-MM-DD，与前端 formatReleaseDate 口径对齐）
 * - YYYY-MM 自动规范化为当月 1 日 UTC 零点（YYYY-MM-01T00:00:00.000Z）
 * - YYYY-MM-DD 校验真实日历日期（拒绝 2024-02-30 / 2024-13-01 等非法日期）
 */
export function parseIncomingReleaseDate(rawValue, itemName = 'unknown') {
  if (rawValue === undefined || rawValue === null) {
    return null;
  }
  if (typeof rawValue !== 'string') {
    throw new Error(`非法 releaseDate 类型 (${itemName}): ${String(rawValue)}`);
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }

  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(trimmed);
  if (!match) {
    throw new Error(
      `非法 releaseDate 格式 (${itemName}): ${trimmed}（仅支持 YYYY-MM 或 YYYY-MM-DD）`,
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = match[3] ? Number(match[3]) : 1;
  if (year < 1990 || year > 2035 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`非法 releaseDate 范围 (${itemName}): ${trimmed}`);
  }

  const iso = `${match[1]}-${match[2]}-${String(day).padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    throw new Error(`非法日历日期 (${itemName}): ${trimmed}`);
  }

  return { date, iso };
}

/**
 * 幂等增量回填发售日期核心引擎：
 * - 默认 dry-run（只读，不写库）
 * - 默认汇总 initial-catalog / finished-figures-catalog / batch1-638-catalog 全库目录
 * - 仅回填数据库内 releaseDate 为 null 的既有 SKU
 * - 严禁清库、严禁删除、严禁修改官方参考价及 PlatformListing、严禁覆盖已有非空 releaseDate
 * - 事务内采用条件 updateMany（where releaseDate: null）防止并发覆盖
 */
export async function executeReleaseDateBackfill(options = {}) {
  const rootDir = options.rootDir ?? process.cwd();
  const dryRun = options.dryRun !== false;
  const filePaths =
    Array.isArray(options.filePaths) && options.filePaths.length > 0
      ? options.filePaths
      : options.filePath
        ? [options.filePath]
        : [...DEFAULT_CATALOG_FILES];

  const loadedEntries = [];
  for (const filePath of filePaths) {
    const absPath = resolve(rootDir, filePath);
    if (!existsSync(absPath)) {
      throw new Error(`找不到商品目录文件: ${absPath}`);
    }
    const payload = JSON.parse(readFileSync(absPath, 'utf8'));
    const items = Array.isArray(payload) ? payload : payload?.items;
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error(`商品目录文件缺少有效非空 items 数组: ${absPath}`);
    }
    for (const item of items) {
      loadedEntries.push({ filePath, item });
    }
  }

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
          series: true,
          barcode: true,
          aliases: true,
          releaseDate: true,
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
        series: row.series ?? null,
        brandName: row.brand?.name ?? '',
        barcode: row.barcode ?? null,
        aliases: row.aliases ?? null,
        releaseDate: row.releaseDate ?? null,
      }));
    } catch (err) {
      throw new Error(`连接数据库失败: ${sanitizeDbError(err)}`, { cause: err });
    }

    const index = buildExistingIndex(dbRows);
    const bySourceFile = {};
    for (const filePath of filePaths) {
      bySourceFile[filePath] = {
        catalogItems: 0,
        plannedBackfill: 0,
        skippedAlreadyHasDate: 0,
        skippedNoCatalogDate: 0,
        skippedDuplicateInFiles: 0,
        unmatchedInDb: 0,
      };
    }

    const plan = [];
    const seenProductIds = new Set();
    let skippedAlreadyHasDate = 0;
    let skippedNoCatalogDate = 0;
    let unmatchedInDb = 0;
    let skippedDuplicateInFiles = 0;

    for (const { filePath, item } of loadedEntries) {
      const bucket = bySourceFile[filePath];
      bucket.catalogItems += 1;

      const parsedDate = parseIncomingReleaseDate(item?.releaseDate, item?.name ?? 'unknown');
      if (!parsedDate) {
        skippedNoCatalogDate += 1;
        bucket.skippedNoCatalogDate += 1;
        continue;
      }

      const { row: matchedRow, matchedBy } = findMatchingDbRow(item, index);
      if (!matchedRow) {
        unmatchedInDb += 1;
        bucket.unmatchedInDb += 1;
        continue;
      }

      if (seenProductIds.has(matchedRow.id)) {
        skippedDuplicateInFiles += 1;
        bucket.skippedDuplicateInFiles += 1;
        continue;
      }
      seenProductIds.add(matchedRow.id);

      if (hasExistingReleaseDate(matchedRow)) {
        skippedAlreadyHasDate += 1;
        bucket.skippedAlreadyHasDate += 1;
        continue;
      }

      bucket.plannedBackfill += 1;
      plan.push({
        productId: matchedRow.id,
        productName: matchedRow.name,
        matchedBy,
        sourceFile: filePath,
        releaseDateIso: parsedDate.iso,
        releaseDate: parsedDate.date,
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
                releaseDate: null,
              },
              data: {
                releaseDate: step.releaseDate,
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
    const dbWithDateBefore = dbRows.filter((r) => hasExistingReleaseDate(r)).length;
    const dbMissingDateBefore = dbTotalSkus - dbWithDateBefore;
    const projectedWithDateAfter = dbWithDateBefore + (dryRun ? plan.length : appliedBackfills);
    const projectedMissingDateAfter = dbTotalSkus - projectedWithDateAfter;

    return {
      mode: dryRun ? 'dry-run' : 'apply',
      filePaths,
      dbTotalSkus,
      dbWithDateBefore,
      dbMissingDateBefore,
      catalogTotalItems: loadedEntries.length,
      plannedBackfills: plan.length,
      appliedBackfills,
      skippedAlreadyHasDate,
      skippedNoCatalogDate,
      unmatchedInDb,
      skippedDuplicateInFiles,
      skippedByConcurrentGuard,
      projectedWithDateAfter,
      projectedMissingDateAfter,
      bySourceFile,
    };
  } finally {
    if (ownsPrisma && prisma) {
      await prisma.$disconnect().catch(() => {});
    }
  }
}

function printHumanReport(result) {
  console.log('');
  console.log(`=== 发售日期幂等增量回填报告 [${result.mode.toUpperCase()}] ===`);
  console.log(`目录文件: ${result.filePaths.join(', ')}`);
  console.log(
    `数据库现状: 总SKU=${result.dbTotalSkus} | 已有发售日期=${result.dbWithDateBefore} | 缺失发售日期=${result.dbMissingDateBefore}`,
  );
  console.log(
    `目录统计: 扫描条目=${result.catalogTotalItems} | 计划回填=${result.plannedBackfills} | 跳过(库内已有日期)=${result.skippedAlreadyHasDate} | 跳过(目录暂无日期)=${result.skippedNoCatalogDate} | 跨文件去重=${result.skippedDuplicateInFiles} | 库内未命中=${result.unmatchedInDb}`,
  );
  if (result.mode === 'apply') {
    console.log(
      `实跑落库: appliedBackfills=${result.appliedBackfills} | skippedByConcurrentGuard=${result.skippedByConcurrentGuard}`,
    );
  }
  console.log(
    `回填后覆盖: 有发售日期=${result.projectedWithDateAfter}/${result.dbTotalSkus} (${((result.projectedWithDateAfter / Math.max(1, result.dbTotalSkus)) * 100).toFixed(1)}%) | 仍缺失=${result.projectedMissingDateAfter}`,
  );
  console.log('');
  console.log('来源文件 | 目录总数 | 计划回填 | 已有跳过 | 无日期跳过 | 跨文件去重 | 未命中库');
  console.log('--- | ---: | ---: | ---: | ---: | ---: | ---:');
  for (const [file, stats] of Object.entries(result.bySourceFile)) {
    console.log(
      `${file} | ${stats.catalogItems} | ${stats.plannedBackfill} | ${stats.skippedAlreadyHasDate} | ${stats.skippedNoCatalogDate} | ${stats.skippedDuplicateInFiles} | ${stats.unmatchedInDb}`,
    );
  }
  if (result.mode === 'dry-run') {
    console.log('');
    console.log(
      '[DRY-RUN] 未写入任何数据库记录。确认无误后执行: node scripts/backfill-release-dates.mjs --apply',
    );
  }
}

function printHelp() {
  console.log(`用法:
  node scripts/backfill-release-dates.mjs --dry-run
  node scripts/backfill-release-dates.mjs --apply

选项:
  --dry-run        只读校验并输出回填计划（默认行为，不写库）
  --apply          执行事务化幂等增量回填（仅更新 releaseDate 为空的 SKU，严禁覆盖非空值）
  --file <path>    指定目录 JSON 文件路径（可重复指定；默认依次加载 initial / finished-figures / batch1-638）
  --json           以 JSON 格式输出结构化报告
  --help, -h       显示帮助信息`);
}

async function main() {
  const args = parseBackfillReleaseDateArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const result = await executeReleaseDateBackfill({
    rootDir: process.cwd(),
    filePaths: args.filePaths,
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
      '[backfill-release-dates] 执行失败:',
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  });
}
