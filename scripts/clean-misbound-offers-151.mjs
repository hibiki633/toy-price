import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

export const CLEANUP_HELP_TEXT = [
  '用法: node scripts/clean-misbound-offers-151.mjs [options]',
  '',
  '说明: 定向核对并清理任务 151 已确认的 5 类高危串台脏报价（仅按精确商品名 + 标题正则 + 记录 ID 精准删除，严禁全表操作）。',
  '',
  '选项:',
  '  --apply      执行实际删除（默认 dry-run 演练，仅核对打印，不修改数据库）',
  '  -h, --help   显示此帮助信息',
].join('\n');

/**
 * 本轮巡检确认的 5 类精准串台定向清理规则（仅针对指定 ToyProduct 下的指定脏标题）
 */
export const DIRTY_OFFER_CLEANUP_RULES = [
  {
    id: 'rg-eva01-dx-multi-option',
    productName: 'RG EVA 初号机 DX 运输台套装',
    description: '普通版 DX豪华版 / 空格缩写多机体（初号机 零 八号）低价多选项串台',
    titlePatterns: [
      /(?<![非无不])(?:普通|常规|标准)(?:版|款)(?:\s*[/／、,+＋]\s*|\s+)(?:DX\s*豪华|豪华\s*DX|豪华|DX)(?:版|款|输送台|运输台)?/i,
      /初号机?[\s/／、,+＋]+(?:(?:试作)?零|二|三|四|六|八)(?:号机?)?(?:[\s/／、,+＋]+(?:(?:试作)?零|二|三|四|六|八)(?:号机?)?)*[\s/／、,+＋]*号机?/,
    ],
  },
  {
    id: 'rg-sazabi-clear-guangzhou-event',
    productName: 'RG 1/144 MSN-04 沙扎比[彩色透明版]',
    description: '广州会场（高达动客广州）地区限定串台进普通彩透版',
    titlePatterns: [/广州\s*会场/],
  },
  {
    id: 'rg-nu-clear-hws',
    productName: 'RG 1/144 RX-93 ν高达[彩色透明版]',
    description: 'NuHWS / 重牛串台进普通牛高达彩透版',
    titlePatterns: [/(?<![A-Z0-9])(?:NU\s*)?HWS(?![A-Z0-9])/i, /重装?牛/],
  },
  {
    id: 'rg-00r-clear-trans-am',
    productName: 'RG 1/144 GN-0000+GNR-010 00 RAISER 彩色透明Ver.',
    description: '三红 / TRANS-AM 串台进普通 00 RAISER 彩色透明Ver.',
    titlePatterns: [/三红/, /(?<![A-Z0-9])TRANS[\s-]?AM(?![A-Z0-9])/i],
  },
  {
    id: 'rg-gold-frame-mina-artillery',
    productName: 'RG 1/144 #24 异端高达金色机天 蜜纳',
    description: '金色异端炮击型串台进异端高达金色机天 蜜纳',
    titlePatterns: [/炮击型/],
  },
];

export function parseCleanArgs(argv) {
  const options = {
    help: false,
    apply: false,
  };
  for (const token of argv) {
    if (token === '--help' || token === '-h') {
      options.help = true;
    } else if (token === '--apply') {
      options.apply = true;
    } else {
      throw new Error(`未知参数: ${token}（支持 --apply / --help）`);
    }
  }
  return options;
}

export function matchDirtyListingRule(productName, title) {
  const normalizedTitle =
    typeof title === 'string' ? title.normalize('NFKC').replace(/\s+/g, ' ').trim() : '';
  if (!normalizedTitle) {
    return null;
  }
  for (const rule of DIRTY_OFFER_CLEANUP_RULES) {
    if (rule.productName !== productName) {
      continue;
    }
    for (const pattern of rule.titlePatterns) {
      if (pattern.test(normalizedTitle)) {
        return rule;
      }
    }
  }
  return null;
}

/**
 * 执行定向串台报价核对与清理（幂等；默认 dry-run，仅当 options.apply === true 时按精确 ID 删除）
 */
export async function runCleanup(options, deps = {}) {
  const log = deps.log ?? console.log;
  if (options.help) {
    log(CLEANUP_HELP_TEXT);
    return {
      mode: 'help',
      productsChecked: 0,
      missingProducts: [],
      matchedListings: [],
      deletedCount: 0,
    };
  }

  const ownedPrisma = !deps.prisma;
  const prisma = deps.prisma ?? new PrismaClient();
  const modeLabel = options.apply ? 'APPLY' : 'DRY-RUN';

  try {
    const targetNames = DIRTY_OFFER_CLEANUP_RULES.map((rule) => rule.productName);
    const products = await prisma.toyProduct.findMany({
      where: {
        name: { in: targetNames },
      },
      select: {
        id: true,
        name: true,
      },
    });
    const productByName = new Map(products.map((p) => [p.name, p]));
    const missingProducts = targetNames.filter((name) => !productByName.has(name));

    const matchedListings = [];
    const summaryByRule = [];

    log(`[clean-151] 启动模式=${modeLabel} 目标规则数=${DIRTY_OFFER_CLEANUP_RULES.length}`);

    for (const rule of DIRTY_OFFER_CLEANUP_RULES) {
      const product = productByName.get(rule.productName);
      if (!product) {
        log(`  [SKIP] 未找到目标商品: ${rule.productName}`);
        summaryByRule.push({
          ruleId: rule.id,
          productName: rule.productName,
          productId: null,
          scanned: 0,
          matched: 0,
        });
        continue;
      }

      const listings = await prisma.platformListing.findMany({
        where: {
          productId: product.id,
        },
        select: {
          id: true,
          productId: true,
          platform: true,
          externalItemId: true,
          title: true,
          cnyPriceCents: true,
          inStock: true,
        },
        orderBy: { cnyPriceCents: 'asc' },
      });

      const hits = [];
      for (const listing of listings) {
        if (matchDirtyListingRule(rule.productName, listing.title)) {
          hits.push({
            ruleId: rule.id,
            productId: product.id,
            productName: product.name,
            listingId: listing.id,
            platform: listing.platform,
            externalItemId: listing.externalItemId,
            cnyPriceCents: listing.cnyPriceCents,
            title: listing.title,
          });
        }
      }

      summaryByRule.push({
        ruleId: rule.id,
        productName: rule.productName,
        productId: product.id,
        scanned: listings.length,
        matched: hits.length,
      });

      log(
        `  [${rule.id}] ${product.name} (id=${product.id}) | scanned=${listings.length} matched=${hits.length}`,
      );
      for (const hit of hits) {
        matchedListings.push(hit);
        log(
          `    -> [${hit.platform}] ¥${(hit.cnyPriceCents / 100).toFixed(2)} | id=${hit.listingId} | ${hit.title}`,
        );
      }
    }

    let deletedCount = 0;
    if (options.apply && matchedListings.length > 0) {
      const idsToDelete = matchedListings.map((item) => item.listingId);
      const result = await prisma.platformListing.deleteMany({
        where: {
          id: { in: idsToDelete },
        },
      });
      deletedCount = Number(result?.count ?? idsToDelete.length);
      log(`[clean-151] 已精准删除 ${deletedCount} 条串台脏报价（仅按精确 listing.id 过滤）`);
    } else if (!options.apply) {
      log(
        `[clean-151] DRY-RUN 完成：共检出 ${matchedListings.length} 条待清理脏报价，未执行写操作；确认无误后请追加 --apply 执行`,
      );
    } else {
      log('[clean-151] APPLY 完成：当前库内无可清理的目标串台脏报价（0 条），保持幂等退出');
    }

    return {
      mode: modeLabel,
      productsChecked: products.length,
      missingProducts,
      summaryByRule,
      matchedListings,
      deletedCount,
    };
  } finally {
    if (ownedPrisma && typeof prisma.$disconnect === 'function') {
      await prisma.$disconnect();
    }
  }
}

async function main() {
  const options = parseCleanArgs(process.argv.slice(2));
  await runCleanup(options);
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error('[clean-151] 执行失败:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
