import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { convertToCnyCents, DEFAULT_JPY_TO_CNY_RATE } from '@toy-price/shared';
import {
  ANTI_BOOTLEG_PARTS_REGEX,
  DEFAULT_FINISHED_CATALOG,
  DEFAULT_INITIAL_CATALOG,
  DEFAULT_OUTPUT_CATALOG,
  TARGET_CATEGORIES,
} from './build-batch1-catalog.mjs';

const VALID_CATEGORIES = new Set(['GUNDAM', 'BLIND_BOX']);
const VALID_MERGE_ACTIONS = new Set(['MERGE_UPDATE', 'INSERT_NEW']);
const VALID_CURRENCIES = new Set(['CNY', 'JPY']);
const CATALOG_KEY_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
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

function resolveJpyToCnyRate() {
  const raw = process.env.FX_JPY_TO_CNY_RATE?.trim();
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

export function parseImportArgs(argv) {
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

function normalizeOptionalText(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isValidHttpUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseOptionalReleaseDate(value) {
  const trimmed = normalizeOptionalText(value);
  if (!trimmed) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error(`非法发售日期格式: ${trimmed}`);
  }
  const date = new Date(`${trimmed}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== trimmed) {
    throw new Error(`非法日历日期: ${trimmed}`);
  }
  return date;
}

function canonicalStableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalStableStringify(entry)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalStableStringify(value[key])}`).join(',')}}`;
}

/** 从 aliases JSON 提取 catalogKey（兼容 string[] 与 v2 对象） */
export function extractCatalogKeyFromAliases(aliases) {
  if (!aliases || Array.isArray(aliases) || typeof aliases !== 'object') {
    return null;
  }
  const key = aliases.catalogKey;
  return typeof key === 'string' && key.trim() ? key.trim() : null;
}

/**
 * 校验 Batch 1 目录 JSON 的 schema、唯一性、长度约束与关键词安全性
 */
export function validateCatalogPayload(payload) {
  const errors = [];
  const items = Array.isArray(payload) ? payload : payload?.items;

  if (!Array.isArray(items) || items.length === 0) {
    return { valid: false, errors: ['目录文件缺少有效的非空 items 数组'], items: [] };
  }

  const seenCatalogKeys = new Set();
  const seenBrandNameKeys = new Set();
  const seenBarcodes = new Set();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const loc = `items[${i}]`;

    if (!item || typeof item !== 'object') {
      errors.push(`${loc} 不是对象`);
      continue;
    }

    const catalogKey = normalizeOptionalText(item.catalogKey);
    if (!catalogKey || !CATALOG_KEY_REGEX.test(catalogKey) || catalogKey.length > 80) {
      errors.push(`${loc}.catalogKey 非法: ${String(item.catalogKey)}`);
    } else if (seenCatalogKeys.has(catalogKey)) {
      errors.push(`${loc}.catalogKey 重复: ${catalogKey}`);
    } else {
      seenCatalogKeys.add(catalogKey);
    }

    const name = normalizeOptionalText(item.name);
    if (!name || name.length > 200) {
      errors.push(`${loc}.name 缺失或超过 200 字符`);
    } else if (/(?:^|\s)#00(?:\s|$)/.test(name)) {
      errors.push(`${loc}.name 包含异常 #00 前缀: ${name}`);
    } else if (ANTI_BOOTLEG_PARTS_REGEX.test(name)) {
      errors.push(`${loc}.name 命中反盗版/补件/缺件黑名单: ${name}`);
    }

    const brandName = normalizeOptionalText(item.brandName);
    const brandNameZh = normalizeOptionalText(item.brandNameZh);
    if (!brandName || brandName.length > 100) {
      errors.push(`${loc}.brandName 缺失或超过 100 字符`);
    }
    if (!brandNameZh || brandNameZh.length > 100) {
      errors.push(`${loc}.brandNameZh 缺失或超过 100 字符`);
    }

    if (brandName && name) {
      const brandNameKey = `${brandName}\0${name}`;
      if (seenBrandNameKeys.has(brandNameKey)) {
        errors.push(`${loc} 重复的 (brandName, name): ${brandName} / ${name}`);
      } else {
        seenBrandNameKeys.add(brandNameKey);
      }
    }

    if (!VALID_CATEGORIES.has(item.category)) {
      errors.push(`${loc}.category 非法枚举值: ${String(item.category)}`);
    }

    if (!VALID_MERGE_ACTIONS.has(item.mergeAction)) {
      errors.push(`${loc}.mergeAction 非法值: ${String(item.mergeAction)}`);
    }

    const series = normalizeOptionalText(item.series);
    if (series && series.length > 100) {
      errors.push(`${loc}.series 超过 100 字符: ${series}`);
    }

    if (item.modelCode !== null && item.modelCode !== undefined) {
      if (typeof item.modelCode !== 'string' || item.modelCode.trim().length === 0) {
        errors.push(`${loc}.modelCode 必须为非空字符串或 null`);
      } else if (item.modelCode.trim().length > 100) {
        errors.push(`${loc}.modelCode 超过 100 字符`);
      }
    }

    const barcode = normalizeOptionalText(item.barcode);
    if (barcode) {
      if (barcode.length > 64) {
        errors.push(`${loc}.barcode 超过 64 字符`);
      } else if (seenBarcodes.has(barcode)) {
        errors.push(`${loc}.barcode 重复: ${barcode}`);
      } else {
        seenBarcodes.add(barcode);
      }
    }

    const coverUrl = normalizeOptionalText(item.coverUrl);
    if (!coverUrl || coverUrl.length > 500 || !isValidHttpUrl(coverUrl)) {
      errors.push(`${loc}.coverUrl 缺失、非法 URL 或超过 500 字符`);
    }

    if (item.officialCurrency !== undefined && !VALID_CURRENCIES.has(item.officialCurrency)) {
      errors.push(`${loc}.officialCurrency 非法币种: ${String(item.officialCurrency)}`);
    }

    if (!item.aliases || typeof item.aliases !== 'object' || Array.isArray(item.aliases)) {
      errors.push(`${loc}.aliases 必须为 v2 结构化对象`);
    } else {
      if (item.aliases.v !== 2) {
        errors.push(`${loc}.aliases.v 必须为 2`);
      }
      if (item.aliases.catalogKey !== catalogKey) {
        errors.push(`${loc}.aliases.catalogKey 与顶层 catalogKey 不一致`);
      }
      if (!Array.isArray(item.aliases.names) || item.aliases.names.length === 0) {
        errors.push(`${loc}.aliases.names 必须为非空字符串数组`);
      }
      if (item.isExpansionPack && item.aliases.classification !== 'EXPANSION_PACK') {
        errors.push(`${loc} 独立配件包缺少 aliases.classification="EXPANSION_PACK"`);
      }
    }

    const searchKeywords = Array.isArray(item.searchKeywords) ? item.searchKeywords : [];
    if (searchKeywords.length === 0) {
      errors.push(`${loc}.searchKeywords 不能为空`);
    }
    for (const kw of searchKeywords) {
      if (typeof kw !== 'string' || !kw.trim()) {
        errors.push(`${loc}.searchKeywords 包含空项`);
      } else if (ANTI_BOOTLEG_PARTS_REGEX.test(kw)) {
        errors.push(`${loc}.searchKeywords 命中反盗版/补件/缺件黑名单: ${kw}`);
      } else if (/(?:^|\s)#\d{1,3}(?:\s|$)/.test(kw)) {
        errors.push(`${loc}.searchKeywords 未剥离展示序号前缀: ${kw}`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    items,
  };
}

/**
 * 为精确重叠项（或二次幂等重跑）安全合并 aliases 元数据：
 * - 完整保留既有 aliases.names / classification / brandKey / gundam（如 acceptedVariantKeys）
 * - 非破坏性补充 Batch 1 的 catalogKey、searchKeywords、serialNumber、displayNameWithSerial、source
 */
export function mergeSafeAliases(existingAliases, incomingAliases) {
  const existingNames = [];
  let baseObj = {};

  if (Array.isArray(existingAliases)) {
    for (const entry of existingAliases) {
      if (typeof entry === 'string' && entry.trim()) {
        existingNames.push(entry.trim());
      }
    }
  } else if (existingAliases && typeof existingAliases === 'object') {
    baseObj = { ...existingAliases };
    if (Array.isArray(existingAliases.names)) {
      for (const entry of existingAliases.names) {
        if (typeof entry === 'string' && entry.trim()) {
          existingNames.push(entry.trim());
        }
      }
    }
  }

  const incomingObj =
    incomingAliases && typeof incomingAliases === 'object' && !Array.isArray(incomingAliases)
      ? incomingAliases
      : {};
  const incomingNames = Array.isArray(incomingObj.names)
    ? incomingObj.names.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim())
    : [];

  const mergedNames = Array.from(new Set([...existingNames, ...incomingNames]));

  const existingSearchKws = Array.isArray(baseObj.searchKeywords)
    ? baseObj.searchKeywords.filter((s) => typeof s === 'string' && s.trim())
    : [];
  const incomingSearchKws = Array.isArray(incomingObj.searchKeywords)
    ? incomingObj.searchKeywords.filter((s) => typeof s === 'string' && s.trim())
    : [];
  const mergedSearchKeywords = Array.from(new Set([...existingSearchKws, ...incomingSearchKws]));

  const existingGundam =
    baseObj.gundam && typeof baseObj.gundam === 'object' ? baseObj.gundam : undefined;
  const incomingGundam =
    incomingObj.gundam && typeof incomingObj.gundam === 'object' ? incomingObj.gundam : undefined;
  const mergedGundam =
    existingGundam || incomingGundam
      ? {
          ...(incomingGundam ?? {}),
          ...(existingGundam ?? {}),
        }
      : undefined;

  return {
    ...baseObj,
    v: 2,
    catalogKey: baseObj.catalogKey ?? incomingObj.catalogKey,
    brandKey: baseObj.brandKey ?? incomingObj.brandKey,
    productLineType: baseObj.productLineType ?? incomingObj.productLineType,
    ipGroup: baseObj.ipGroup ?? incomingObj.ipGroup,
    ...(baseObj.nonGundamIp ?? incomingObj.nonGundamIp
      ? { nonGundamIp: baseObj.nonGundamIp ?? incomingObj.nonGundamIp }
      : {}),
    ...(baseObj.classification ?? incomingObj.classification
      ? { classification: baseObj.classification ?? incomingObj.classification }
      : {}),
    ...(baseObj.serialNumber ?? incomingObj.serialNumber
      ? { serialNumber: baseObj.serialNumber ?? incomingObj.serialNumber }
      : {}),
    ...(baseObj.displayNameWithSerial ?? incomingObj.displayNameWithSerial
      ? { displayNameWithSerial: baseObj.displayNameWithSerial ?? incomingObj.displayNameWithSerial }
      : {}),
    ...(baseObj.hardIsolation ?? incomingObj.hardIsolation
      ? { hardIsolation: baseObj.hardIsolation ?? incomingObj.hardIsolation }
      : {}),
    ...(mergedSearchKeywords.length > 0 ? { searchKeywords: mergedSearchKeywords } : {}),
    names: mergedNames,
    ...(baseObj.source ?? incomingObj.source ? { source: baseObj.source ?? incomingObj.source } : {}),
    ...(mergedGundam ? { gundam: mergedGundam } : {}),
  };
}

/** 回退加载权威 59 SKU 官方目录基线（仅 --dry-run 且本地 MySQL 未启动时使用） */
export function loadBaselineProductsFallback(rootDir = process.cwd()) {
  const initialPath = resolve(rootDir, DEFAULT_INITIAL_CATALOG);
  const finishedPath = resolve(rootDir, DEFAULT_FINISHED_CATALOG);
  const initial = JSON.parse(readFileSync(initialPath, 'utf8'));
  const finished = JSON.parse(readFileSync(finishedPath, 'utf8'));
  const all = [...initial, ...finished];

  return all.map((item, idx) => ({
    id: item.barcode ? `baseline-jan-${item.barcode}` : `baseline-idx-${idx + 1}`,
    name: item.name,
    category: item.category,
    brandName: item.brandName,
    brandNameZh: item.brandNameZh,
    series: item.series ?? null,
    modelCode: item.modelCode ?? null,
    barcode: item.barcode ?? null,
    aliases: item.aliases ?? null,
    coverUrl: item.coverUrl,
  }));
}

/** 构建内存查找索引，按 barcode / catalogKey / (brandName, name) 精确定位已有商品 */
function buildExistingProductIndex(existingRows) {
  const byBarcode = new Map();
  const byCatalogKey = new Map();
  const byBrandAndName = new Map();

  for (const row of existingRows) {
    if (row.barcode) {
      byBarcode.set(row.barcode.trim(), row);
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

/** 解析单条导入项对应的已有商品 */
function findExistingMatch(item, index) {
  const barcode = normalizeOptionalText(item.barcode);
  if (barcode && index.byBarcode.has(barcode)) {
    return { matched: index.byBarcode.get(barcode), matchedBy: 'barcode' };
  }
  const catalogKey = normalizeOptionalText(item.catalogKey);
  if (catalogKey && index.byCatalogKey.has(catalogKey)) {
    return { matched: index.byCatalogKey.get(catalogKey), matchedBy: 'catalogKey' };
  }
  const brandNameKey = `${item.brandName}\0${item.name}`;
  if (index.byBrandAndName.has(brandNameKey)) {
    return { matched: index.byBrandAndName.get(brandNameKey), matchedBy: 'brandAndName' };
  }
  return { matched: null, matchedBy: null };
}

/**
 * 核心执行引擎（支持真实 Prisma、注入 Mock Prisma 用于单测、以及 dry-run 离线基线回退）
 */
export async function executeBatch1Import(options = {}) {
  const rootDir = options.rootDir ?? process.cwd();
  const dryRun = options.dryRun !== false;
  const filePath = options.filePath ?? DEFAULT_OUTPUT_CATALOG;
  const absPath = resolve(rootDir, filePath);

  if (!existsSync(absPath)) {
    throw new Error(`找不到 Batch 1 目录文件: ${absPath}`);
  }

  const payload = JSON.parse(readFileSync(absPath, 'utf8'));
  const validation = validateCatalogPayload(payload);
  if (!validation.valid) {
    throw new Error(
      `目录 Schema 校验失败（共 ${validation.errors.length} 项）:\n- ${validation.errors.slice(0, 10).join('\n- ')}`,
    );
  }

  const items = validation.items;
  const { rate: jpyToCnyRate, source: rateSource } = resolveJpyToCnyRate();

  let prisma = options.prisma ?? null;
  const ownsPrisma = !prisma;
  let dbStatus;
  let dbNotice;
  let existingRows;

  if (!prisma) {
    loadEnvSilently();
    prisma = new PrismaClient();
  }

  try {
    try {
      const dbProducts = await prisma.toyProduct.findMany({
        select: {
          id: true,
          name: true,
          category: true,
          series: true,
          modelCode: true,
          barcode: true,
          aliases: true,
          coverUrl: true,
          brand: {
            select: {
              id: true,
              name: true,
              nameZh: true,
            },
          },
        },
      });
      existingRows = dbProducts.map((row) => ({
        id: row.id,
        name: row.name,
        category: row.category,
        brandId: row.brand?.id ?? null,
        brandName: row.brand?.name ?? '',
        brandNameZh: row.brand?.nameZh ?? '',
        series: row.series ?? null,
        modelCode: row.modelCode ?? null,
        barcode: row.barcode ?? null,
        aliases: row.aliases ?? null,
        coverUrl: row.coverUrl ?? null,
      }));
      dbStatus = 'connected';
      dbNotice = `本地 MySQL 连接成功（当前库内已有 ${existingRows.length} 条 SKU）`;
    } catch (err) {
      const safeReason = sanitizeDbError(err);
      if (!dryRun) {
        throw new Error(`--apply 模式要求连接本地 MySQL，当前不可达: ${safeReason}`, {
          cause: err,
        });
      }
      existingRows = loadBaselineProductsFallback(rootDir);
      dbStatus = 'offline_fallback_baseline';
      dbNotice = `本地 MySQL 当前未启动（${safeReason}），已自动回退至权威 59 SKU 基线目录（initial-catalog.json 34 + finished-figures-catalog.json 25）完成只读 dry-run 校验`;
    }

    const index = buildExistingProductIndex(existingRows);
    const plan = [];
    const byCategory = {};

    for (const cfg of TARGET_CATEGORIES) {
      byCategory[cfg.name] = {
        total: 0,
        overlapMerge: 0,
        netNewInsert: 0,
        unchanged: 0,
        hardIsolation: 0,
        nonGundamIp: 0,
        accessoryCount: 0,
        modelCodeCount: 0,
        modelCodeCoveragePercent: 0,
      };
    }

    for (const item of items) {
      const { matched, matchedBy } = findExistingMatch(item, index);
      const catKey = item.sourceCategory || 'OTHER';
      if (!byCategory[catKey]) {
        byCategory[catKey] = {
          total: 0,
          overlapMerge: 0,
          netNewInsert: 0,
          unchanged: 0,
          hardIsolation: 0,
          nonGundamIp: 0,
          accessoryCount: 0,
          modelCodeCount: 0,
          modelCodeCoveragePercent: 0,
        };
      }

      const bucket = byCategory[catKey];
      bucket.total += 1;
      if (item.hardIsolation) bucket.hardIsolation += 1;
      if (item.ipGroup === 'NON_GUNDAM') bucket.nonGundamIp += 1;
      if (item.isExpansionPack) bucket.accessoryCount += 1;
      if (item.modelCode) bucket.modelCodeCount += 1;

      if (item.mergeAction === 'MERGE_UPDATE') {
        if (!matched) {
          throw new Error(
            `精确重叠项未在目标库中命中既有 SKU，拒绝误建重复项: ${item.name} (barcode=${item.barcode ?? 'none'})`,
          );
        }
        const mergedAliases = mergeSafeAliases(matched.aliases, item.aliases);
        const nextModelCode = !matched.modelCode && item.modelCode ? item.modelCode : undefined;
        const aliasesChanged =
          canonicalStableStringify(matched.aliases ?? null) !==
          canonicalStableStringify(mergedAliases);
        const needsUpdate = aliasesChanged || nextModelCode !== undefined;

        if (needsUpdate) {
          bucket.overlapMerge += 1;
          plan.push({
            op: 'UPDATE_OVERLAP',
            matchedBy,
            existingId: matched.id,
            existingName: matched.name,
            item,
            updateData: {
              aliases: mergedAliases,
              ...(nextModelCode !== undefined ? { modelCode: nextModelCode } : {}),
            },
          });
        } else {
          bucket.unchanged += 1;
          plan.push({
            op: 'UNCHANGED',
            matchedBy,
            existingId: matched.id,
            existingName: matched.name,
            item,
          });
        }
      } else {
        // INSERT_NEW（619 条净新增，含 70 硬隔离变体、72 非高达、103 独立配件）
        if (matched) {
          // 幂等二次重跑：已通过 catalogKey 或同品牌同名入库
          const matchedCatalogKey = extractCatalogKeyFromAliases(matched.aliases);
          if (matchedBy === 'barcode' && matchedCatalogKey !== item.catalogKey) {
            throw new Error(
              `硬隔离冲突：净新增项 ${item.name} 意外碰撞既有条码 ${item.barcode}`,
            );
          }
          const mergedAliases = mergeSafeAliases(matched.aliases, item.aliases);
          const aliasesChanged =
            canonicalStableStringify(matched.aliases ?? null) !==
            canonicalStableStringify(mergedAliases);
          if (aliasesChanged) {
            bucket.overlapMerge += 1;
            plan.push({
              op: 'UPDATE_EXISTING_NET_NEW',
              matchedBy,
              existingId: matched.id,
              existingName: matched.name,
              item,
              updateData: { aliases: mergedAliases },
            });
          } else {
            bucket.unchanged += 1;
            plan.push({
              op: 'UNCHANGED',
              matchedBy,
              existingId: matched.id,
              existingName: matched.name,
              item,
            });
          }
        } else {
          bucket.netNewInsert += 1;
          plan.push({
            op: 'INSERT_NEW',
            matchedBy: null,
            existingId: null,
            existingName: null,
            item,
          });
        }
      }
    }

    for (const stats of Object.values(byCategory)) {
      stats.modelCodeCoveragePercent =
        stats.total > 0 ? Number(((stats.modelCodeCount / stats.total) * 100).toFixed(1)) : 0;
    }

    const plannedInserts = plan.filter((p) => p.op === 'INSERT_NEW').length;
    const plannedUpdates = plan.filter(
      (p) => p.op === 'UPDATE_OVERLAP' || p.op === 'UPDATE_EXISTING_NET_NEW',
    ).length;
    const plannedOverlapUpdates = plan.filter((p) => p.op === 'UPDATE_OVERLAP').length;
    const plannedUnchanged = plan.filter((p) => p.op === 'UNCHANGED').length;

    let appliedInserts = 0;
    let appliedUpdates = 0;

    if (!dryRun && (plannedInserts > 0 || plannedUpdates > 0)) {
      await prisma.$transaction(
        async (tx) => {
          const brandIdByName = new Map();
          const ensureBrandId = async (brandName, brandNameZh) => {
            if (brandIdByName.has(brandName)) {
              return brandIdByName.get(brandName);
            }
            const brand = await tx.brand.upsert({
              where: { name: brandName },
              update: { nameZh: brandNameZh },
              create: { name: brandName, nameZh: brandNameZh },
              select: { id: true },
            });
            brandIdByName.set(brandName, brand.id);
            return brand.id;
          };

          for (const step of plan) {
            if (step.op === 'UNCHANGED') continue;

            if (step.op === 'UPDATE_OVERLAP' || step.op === 'UPDATE_EXISTING_NET_NEW') {
              await tx.toyProduct.update({
                where: { id: step.existingId },
                data: step.updateData,
              });
              appliedUpdates += 1;
              continue;
            }

            if (step.op === 'INSERT_NEW') {
              const { item } = step;
              const brandId = await ensureBrandId(item.brandName, item.brandNameZh);
              const releaseDate = parseOptionalReleaseDate(item.releaseDate);
              let officialPriceCents = item.officialPriceCents;
              if (
                officialPriceCents === undefined &&
                item.officialCurrency !== undefined &&
                item.officialOriginalAmount !== undefined
              ) {
                officialPriceCents = convertToCnyCents(
                  item.officialOriginalAmount,
                  item.officialCurrency,
                  jpyToCnyRate,
                );
              }

              await tx.toyProduct.create({
                data: {
                  name: item.name,
                  aliases: item.aliases,
                  category: item.category,
                  brandId,
                  ...(item.series ? { series: item.series } : {}),
                  ...(item.modelCode ? { modelCode: item.modelCode } : {}),
                  ...(item.barcode ? { barcode: item.barcode } : {}),
                  coverUrl: item.coverUrl,
                  ...(releaseDate ? { releaseDate } : {}),
                  ...(item.officialCurrency ? { officialCurrency: item.officialCurrency } : {}),
                  ...(item.officialOriginalAmount !== undefined
                    ? { officialOriginalAmount: item.officialOriginalAmount }
                    : {}),
                  ...(officialPriceCents !== undefined ? { officialPriceCents } : {}),
                },
              });
              appliedInserts += 1;
            }
          }
        },
        { maxWait: 15_000, timeout: 120_000 },
      );
    }

    const totalModelCode = items.filter((x) => Boolean(x.modelCode)).length;
    const totalAccessories = items.filter((x) => x.isExpansionPack).length;
    const totalHardIsolation = items.filter((x) => x.hardIsolation).length;
    const totalNonGundam = items.filter((x) => x.ipGroup === 'NON_GUNDAM').length;

    return {
      mode: dryRun ? 'dry-run' : 'apply',
      filePath,
      dbStatus,
      dbNotice,
      jpyToCnyRate,
      rateSource,
      existingCountBefore: existingRows.length,
      totalProcessed: items.length,
      exactOverlapMatched: items.filter((x) => x.mergeAction === 'MERGE_UPDATE').length,
      plannedOverlapUpdates,
      plannedUpdates,
      plannedInserts,
      plannedUnchanged,
      appliedUpdates,
      appliedInserts,
      projectedTotalDbSkus: existingRows.length + plannedInserts,
      totalModelCode,
      modelCodeCoveragePercent: Number(((totalModelCode / items.length) * 100).toFixed(1)),
      totalAccessories,
      totalHardIsolation,
      totalNonGundam,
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
  console.log(`=== Batch 1 (638 SKUs) 幂等导入报告 [${result.mode.toUpperCase()}] ===`);
  console.log(`目录文件: ${result.filePath}`);
  console.log(`数据库状态: ${result.dbStatus} — ${result.dbNotice}`);
  console.log(
    `汇总: 处理=${result.totalProcessed} | 精确重叠合并更新=${result.plannedUpdates} (其中19基线重叠=${result.plannedOverlapUpdates}) | 净新增插入=${result.plannedInserts} | 无变化跳过=${result.plannedUnchanged}`,
  );
  console.log(
    `库存预测: 现有=${result.existingCountBefore} -> 预计总计=${result.projectedTotalDbSkus} SKU`,
  );
  console.log(
    `质量指标: modelCode=${result.totalModelCode}/${result.totalProcessed} (${result.modelCodeCoveragePercent}%) | 独立配件包=${result.totalAccessories} | 硬隔离变体=${result.totalHardIsolation} | 非高达IP=${result.totalNonGundam}`,
  );
  if (result.mode === 'apply') {
    console.log(
      `实跑落库: appliedUpdates=${result.appliedUpdates} appliedInserts=${result.appliedInserts}`,
    );
  }
  console.log('');
  console.log(
    '分类 | Total | Overlap Merge | Net New | Unchanged | Model Code Coverage | Accessory Count',
  );
  console.log('--- | ---: | ---: | ---: | ---: | ---: | ---:');
  for (const cfg of TARGET_CATEGORIES) {
    const s = result.byCategory[cfg.name];
    if (!s) continue;
    console.log(
      `${cfg.name} | ${s.total} | ${s.overlapMerge} | ${s.netNewInsert} | ${s.unchanged} | ${s.modelCodeCount}/${s.total} (${s.modelCodeCoveragePercent}%) | ${s.accessoryCount}`,
    );
  }
  if (result.mode === 'dry-run') {
    console.log('');
    console.log(
      '提示: 当前为 --dry-run 只读校验模式，未对数据库执行任何写入。启动本地 MySQL 并确认抽样无误后，可执行:',
    );
    console.log('  node scripts/import-batch1-638.mjs --apply');
  }
}

async function main() {
  const args = parseImportArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      [
        '用法: node scripts/import-batch1-638.mjs [options]',
        '',
        '选项:',
        '  --dry-run       只读校验模式（默认），验证 schema、去重与 diff，绝不写库',
        '  --apply         事务性幂等写入本地 MySQL（重复执行第二次预期 0 inserts）',
        `  --file <path>   指定目录 JSON 路径（默认 ${DEFAULT_OUTPUT_CATALOG}）`,
        '  --json          以 JSON 格式输出执行报告',
        '  -h, --help      显示帮助',
      ].join('\n'),
    );
    return;
  }

  const result = await executeBatch1Import({
    dryRun: args.dryRun,
    filePath: args.filePath,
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
  main().catch((error) => {
    console.error(
      '[import-batch1-638] 执行失败:',
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  });
}
