import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { convertToCnyCents, DEFAULT_JPY_TO_CNY_RATE } from '@toy-price/shared';

const DEFAULT_CATALOG_PATH = 'database/catalog/initial-catalog.json';
const MIN_VALID_JPY_TO_CNY_RATE = 0.01;
const MAX_VALID_JPY_TO_CNY_RATE = 0.2;

function loadEnvIfNeeded() {
  if (process.env.DATABASE_URL) return;
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

function parseArgs(argv) {
  let filePath = DEFAULT_CATALOG_PATH;
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') {
      dryRun = true;
    } else if (token === '--file' && argv[i + 1]) {
      filePath = argv[++i];
    } else if (token.startsWith('--file=')) {
      filePath = token.slice('--file='.length);
    } else if (!token.startsWith('--')) {
      filePath = token;
    }
  }

  return { filePath, dryRun };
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
    console.warn(
      `[db:import] 忽略非法 FX_JPY_TO_CNY_RATE="${raw}"，回退默认汇率 ${DEFAULT_JPY_TO_CNY_RATE}`,
    );
  }
  return { rate: DEFAULT_JPY_TO_CNY_RATE, source: 'fallback' };
}

function normalizeOptionalText(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * 判断商品封面图 URL 是否为空或占位图（须与后端 OfferClassifyService 的 isPlaceholderCoverUrl 保持同步）
 */
export function isPlaceholderCoverUrl(url) {
  if (!url) {
    return true;
  }
  const trimmed = String(url).trim();
  if (!trimmed) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  return (
    lower.includes('placehold.co') ||
    lower.includes('via.placeholder.com') ||
    lower.includes('placeholder.com')
  );
}

/**
 * 决策更新已有商品时是否应写入新的 coverUrl（须与后端 ProductsImportService 的 resolveCoverUrlForUpdate 保持同步）
 * 返回 undefined 表示省略 coverUrl 字段以保留库内现有主图
 */
export function resolveCoverUrlForUpdate(existingCoverUrl, incomingCoverUrl) {
  const normalizedIncoming = normalizeOptionalText(incomingCoverUrl);
  if (!normalizedIncoming) {
    return undefined;
  }
  if (!isPlaceholderCoverUrl(existingCoverUrl) && isPlaceholderCoverUrl(normalizedIncoming)) {
    return undefined;
  }
  return normalizedIncoming;
}

function parseReleaseDate(value) {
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

async function main() {
  loadEnvIfNeeded();

  const { filePath, dryRun } = parseArgs(process.argv.slice(2));
  const absPath = resolve(process.cwd(), filePath);
  if (!existsSync(absPath)) {
    throw new Error(`找不到商品目录文件: ${absPath}`);
  }

  const rawContent = readFileSync(absPath, 'utf8');
  const parsedJson = JSON.parse(rawContent);
  const items = Array.isArray(parsedJson) ? parsedJson : parsedJson?.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(`商品目录文件为空或格式不正确: ${absPath}`);
  }

  const { rate: jpyToCnyRate, source: rateSource } = resolveJpyToCnyRate();
  const prisma = new PrismaClient();

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const brandCache = new Map();
  const upsertedBrands = new Set();
  const seenBarcodes = new Set();
  const seenBrandNames = new Set();

  try {
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const name = normalizeOptionalText(item?.name);
      const brandName = normalizeOptionalText(item?.brandName);
      const brandNameZh = normalizeOptionalText(item?.brandNameZh);
      const coverUrl = normalizeOptionalText(item?.coverUrl);
      const category = item?.category;

      if (!name || !brandName || !brandNameZh || !category) {
        throw new Error(`第 ${index + 1} 条商品缺少必填字段 (name/brandName/brandNameZh/category)`);
      }

      const barcode = normalizeOptionalText(item.barcode);
      const dedupeKey = `${brandName}\0${name}`;
      if ((barcode && seenBarcodes.has(barcode)) || (!barcode && seenBrandNames.has(dedupeKey))) {
        skipped += 1;
        continue;
      }

      const releaseDate = parseReleaseDate(item.releaseDate);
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

      let brand = brandCache.get(brandName);
      if (brand === undefined) {
        brand = await prisma.brand.findUnique({ where: { name: brandName } });
        brandCache.set(brandName, brand);
      }

      let existing = null;
      if (barcode) {
        existing = await prisma.toyProduct.findUnique({
          where: { barcode },
          select: { id: true, barcode: true, coverUrl: true },
        });
        if (!existing && brand) {
          const byName = await prisma.toyProduct.findFirst({
            where: { brandId: brand.id, name },
            select: { id: true, barcode: true, coverUrl: true },
          });
          if (byName && !byName.barcode) {
            existing = byName;
          }
        }
      } else if (brand) {
        existing = await prisma.toyProduct.findFirst({
          where: { brandId: brand.id, name },
          select: { id: true, barcode: true, coverUrl: true },
        });
      }

      if (!existing && !coverUrl) {
        throw new Error(`第 ${index + 1} 条新商品缺少必填字段 coverUrl`);
      }
      if (existing && !normalizeOptionalText(existing.coverUrl) && !coverUrl) {
        throw new Error(`第 ${index + 1} 条商品库内主图为空且导入项缺少 coverUrl`);
      }

      if (barcode) seenBarcodes.add(barcode);
      else seenBrandNames.add(dedupeKey);

      if (dryRun) {
        if (existing) updated += 1;
        else created += 1;
        continue;
      }

      if (!upsertedBrands.has(brandName)) {
        brand = await prisma.brand.upsert({
          where: { name: brandName },
          update: { nameZh: brandNameZh },
          create: { name: brandName, nameZh: brandNameZh },
        });
        brandCache.set(brandName, brand);
        upsertedBrands.add(brandName);
      }

      const series = normalizeOptionalText(item.series);
      const modelCode = normalizeOptionalText(item.modelCode);
      const optionalFields = {
        ...(series !== undefined ? { series } : {}),
        ...(modelCode !== undefined ? { modelCode } : {}),
        ...(barcode !== undefined ? { barcode } : {}),
        ...(item.aliases !== undefined ? { aliases: item.aliases } : {}),
        ...(releaseDate !== undefined ? { releaseDate } : {}),
        ...(item.officialCurrency !== undefined ? { officialCurrency: item.officialCurrency } : {}),
        ...(item.officialOriginalAmount !== undefined
          ? { officialOriginalAmount: item.officialOriginalAmount }
          : {}),
        ...(officialPriceCents !== undefined ? { officialPriceCents } : {}),
      };

      if (existing) {
        const nextCoverUrl = resolveCoverUrlForUpdate(existing.coverUrl, coverUrl);
        await prisma.toyProduct.update({
          where: { id: existing.id },
          data: {
            name,
            category,
            brandId: brand.id,
            ...(nextCoverUrl !== undefined ? { coverUrl: nextCoverUrl } : {}),
            ...optionalFields,
          },
        });
        updated += 1;
      } else {
        await prisma.toyProduct.create({
          data: {
            name,
            category,
            brandId: brand.id,
            coverUrl,
            ...optionalFields,
          },
        });
        created += 1;
      }
    }

    console.log(
      `[db:import] 完成 (${dryRun ? 'dry-run' : 'apply'}) file=${filePath} rate=${jpyToCnyRate}(${rateSource}) total=${items.length} created=${created} updated=${updated} skipped=${skipped}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error('[db:import] 导入失败:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
