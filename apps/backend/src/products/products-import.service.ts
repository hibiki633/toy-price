import { Injectable, Logger, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { convertToCnyCents } from '@toy-price/shared';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { FxService } from '../fx/fx.service';
import { isPlaceholderCoverUrl, OfferClassifyService } from '../matching/offer-classify.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import {
  type ImportProductItemDto,
  type ImportProductsDto,
  isValidIsoDateString,
} from './dto/import-products.dto';

const SEARCH_CACHE_PREFIX = 'products:search:';

export interface ImportProductError {
  index: number;
  name: string;
  message: string;
}

export interface ImportProductsResult {
  dryRun: boolean;
  total: number;
  created: number;
  updated: number;
  skipped: number;
  errors: ImportProductError[];
  jpyToCnyRate: number;
}

interface NormalizedProductImportItem {
  name: string;
  category: ImportProductItemDto['category'];
  brandName: string;
  brandNameZh: string;
  series?: string;
  modelCode?: string;
  barcode?: string;
  aliases?: string[] | Record<string, unknown>;
  coverUrl?: string;
  releaseDate?: Date;
  officialCurrency?: ImportProductItemDto['officialCurrency'];
  officialOriginalAmount?: number;
  officialPriceCents?: number;
}

function normalizeOptionalText(value?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * 决策更新已有商品时是否应写入新的 coverUrl：
 * - 返回 string：写入新的 coverUrl
 * - 返回 undefined：省略 coverUrl 更新字段，保留库内现有主图
 *
 * 规则：
 * 1) 导入项 coverUrl 为空：保留库内现有主图（由调用方确保库内原值非空）
 * 2) 库内已有非占位真实主图 且 导入项为占位图：保留库内现有真实主图
 * 3) 其他情况（库内为空/占位图，或导入项为新真实主图）：写入导入项的 coverUrl
 */
export function resolveCoverUrlForUpdate(
  existingCoverUrl: string | null | undefined,
  incomingCoverUrl?: string,
): string | undefined {
  const normalizedIncoming = normalizeOptionalText(incomingCoverUrl);
  if (!normalizedIncoming) {
    return undefined;
  }
  if (!isPlaceholderCoverUrl(existingCoverUrl) && isPlaceholderCoverUrl(normalizedIncoming)) {
    return undefined;
  }
  return normalizedIncoming;
}

function parseImportItem(
  item: ImportProductItemDto,
  jpyToCnyRate: number,
): NormalizedProductImportItem {
  const name = item.name?.trim();
  const brandName = item.brandName?.trim();
  const brandNameZh = item.brandNameZh?.trim();
  const coverUrl = normalizeOptionalText(item.coverUrl);

  if (!name) throw new Error('商品名称不能为空');
  if (!brandName) throw new Error('品牌英文名不能为空');
  if (!brandNameZh) throw new Error('品牌中文名不能为空');

  let releaseDate: Date | undefined;
  const releaseDateStr = normalizeOptionalText(item.releaseDate);
  if (releaseDateStr !== undefined) {
    if (!isValidIsoDateString(releaseDateStr)) {
      throw new Error(`非法发售日期: ${releaseDateStr}`);
    }
    releaseDate = new Date(`${releaseDateStr}T00:00:00.000Z`);
  }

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

  return {
    name,
    category: item.category,
    brandName,
    brandNameZh,
    series: normalizeOptionalText(item.series),
    modelCode: normalizeOptionalText(item.modelCode),
    barcode: normalizeOptionalText(item.barcode),
    aliases: item.aliases,
    coverUrl,
    releaseDate,
    officialCurrency: item.officialCurrency,
    officialOriginalAmount: item.officialOriginalAmount,
    officialPriceCents,
  };
}

/**
 * 标准商品库批量导入服务
 * 支持 dryRun 预演、动态日元汇率自动折算、按 barcode / (brandId + name) 幂等 upsert，以及落库后缓存失效
 */
@Injectable()
export class ProductsImportService {
  private readonly logger = new Logger(ProductsImportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly fxService: FxService,
    @Optional() private readonly offerClassifyService?: OfferClassifyService,
  ) {}

  async importProducts(dto: ImportProductsDto): Promise<ImportProductsResult> {
    const dryRun = dto.dryRun !== false;
    const fx = await this.fxService.getJpyToCnyRate();
    const jpyToCnyRate = fx.rate;

    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors: ImportProductError[] = [];

    const brandCache = new Map<string, { id: string; name: string; nameZh: string } | null>();
    const upsertedBrands = new Set<string>();
    const seenBarcodes = new Set<string>();
    const seenBrandNames = new Set<string>();

    for (let index = 0; index < dto.items.length; index += 1) {
      const rawItem = dto.items[index];
      const itemLabel = rawItem?.name?.trim() || `item#${index}`;

      try {
        const parsed = parseImportItem(rawItem, jpyToCnyRate);

        // 同批次去重防护，避免批次内同键重复触发唯一约束冲突
        const dedupeBrandNameKey = `${parsed.brandName}\0${parsed.name}`;
        if (
          (parsed.barcode && seenBarcodes.has(parsed.barcode)) ||
          (!parsed.barcode && seenBrandNames.has(dedupeBrandNameKey))
        ) {
          skipped += 1;
          continue;
        }

        // 先只读解析品牌（避免校验失败项触发无谓写库），实跑且校验通过后再 upsert
        let brand = brandCache.get(parsed.brandName);
        if (brand === undefined) {
          brand = await this.prisma.brand.findUnique({
            where: { name: parsed.brandName },
            select: { id: true, name: true, nameZh: true },
          });
          brandCache.set(parsed.brandName, brand);
        }

        // 幂等查找已有商品：优先按 barcode；若按 barcode 未命中且已有同名无条码商品，则复用补齐 barcode；无 barcode 时按 brandId + name
        let existingProduct: {
          id: string;
          barcode?: string | null;
          coverUrl?: string | null;
        } | null = null;
        if (parsed.barcode) {
          existingProduct = await this.prisma.toyProduct.findUnique({
            where: { barcode: parsed.barcode },
            select: { id: true, barcode: true, coverUrl: true },
          });
          if (!existingProduct && brand) {
            const byName = await this.prisma.toyProduct.findFirst({
              where: { brandId: brand.id, name: parsed.name },
              select: { id: true, barcode: true, coverUrl: true },
            });
            if (byName && !byName.barcode) {
              existingProduct = byName;
            }
          }
        } else if (brand) {
          existingProduct = await this.prisma.toyProduct.findFirst({
            where: { brandId: brand.id, name: parsed.name },
            select: { id: true, barcode: true, coverUrl: true },
          });
        }

        // 校验 coverUrl 必填语义：新建商品或库内原封面图为空时，导入项必须提供非空 coverUrl
        if (!existingProduct && !parsed.coverUrl) {
          throw new Error('封面图 URL 不能为空');
        }
        if (
          existingProduct &&
          !normalizeOptionalText(existingProduct.coverUrl) &&
          !parsed.coverUrl
        ) {
          throw new Error('封面图 URL 不能为空');
        }

        // 校验通过后再登记同批次去重集合，避免失败项污染后续同键项
        if (parsed.barcode) {
          seenBarcodes.add(parsed.barcode);
        } else {
          seenBrandNames.add(dedupeBrandNameKey);
        }

        if (dryRun) {
          if (existingProduct) {
            updated += 1;
          } else {
            created += 1;
          }
          continue;
        }

        if (!upsertedBrands.has(parsed.brandName)) {
          brand = await this.prisma.brand.upsert({
            where: { name: parsed.brandName },
            update: { nameZh: parsed.brandNameZh },
            create: { name: parsed.brandName, nameZh: parsed.brandNameZh },
            select: { id: true, name: true, nameZh: true },
          });
          brandCache.set(parsed.brandName, brand);
          upsertedBrands.add(parsed.brandName);
        }

        if (!brand) {
          throw new Error(`品牌初始化失败: ${parsed.brandName}`);
        }

        const optionalFields: {
          series?: string;
          modelCode?: string;
          barcode?: string;
          aliases?: Prisma.InputJsonValue;
          releaseDate?: Date;
          officialCurrency?: ImportProductItemDto['officialCurrency'];
          officialOriginalAmount?: number;
          officialPriceCents?: number;
        } = {
          ...(parsed.series !== undefined ? { series: parsed.series } : {}),
          ...(parsed.modelCode !== undefined ? { modelCode: parsed.modelCode } : {}),
          ...(parsed.barcode !== undefined ? { barcode: parsed.barcode } : {}),
          ...(parsed.aliases !== undefined
            ? { aliases: parsed.aliases as Prisma.InputJsonValue }
            : {}),
          ...(parsed.releaseDate !== undefined ? { releaseDate: parsed.releaseDate } : {}),
          ...(parsed.officialCurrency !== undefined
            ? { officialCurrency: parsed.officialCurrency }
            : {}),
          ...(parsed.officialOriginalAmount !== undefined
            ? { officialOriginalAmount: parsed.officialOriginalAmount }
            : {}),
          ...(parsed.officialPriceCents !== undefined
            ? { officialPriceCents: parsed.officialPriceCents }
            : {}),
        };

        if (existingProduct) {
          const nextCoverUrl = resolveCoverUrlForUpdate(existingProduct.coverUrl, parsed.coverUrl);
          await this.prisma.toyProduct.update({
            where: { id: existingProduct.id },
            data: {
              name: parsed.name,
              category: parsed.category,
              brandId: brand.id,
              ...(nextCoverUrl !== undefined ? { coverUrl: nextCoverUrl } : {}),
              ...optionalFields,
            },
          });
          updated += 1;
        } else {
          const createCoverUrl = parsed.coverUrl;
          if (!createCoverUrl) {
            throw new Error('封面图 URL 不能为空');
          }
          await this.prisma.toyProduct.create({
            data: {
              name: parsed.name,
              category: parsed.category,
              brandId: brand.id,
              coverUrl: createCoverUrl,
              ...optionalFields,
            },
          });
          created += 1;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ index, name: itemLabel, message });
      }
    }

    if (!dryRun && (created > 0 || updated > 0)) {
      if (this.offerClassifyService) {
        this.offerClassifyService.invalidateProductCache();
      } else {
        this.logger.warn('OfferClassifyService 未注入，跳过商品特征缓存失效');
      }
      try {
        await this.redisService.delByPrefix(SEARCH_CACHE_PREFIX);
      } catch (error) {
        const reason = sanitizeErrorSummary(error);
        this.logger.warn(`清理商品搜索缓存失败: ${reason}`);
      }
    }

    this.logger.log(
      `标准商品批量导入完成 dryRun=${dryRun} total=${dto.items.length} created=${created} updated=${updated} skipped=${skipped} errors=${errors.length} jpyToCnyRate=${jpyToCnyRate}`,
    );

    return {
      dryRun,
      total: dto.items.length,
      created,
      updated,
      skipped,
      errors,
      jpyToCnyRate,
    };
  }
}
