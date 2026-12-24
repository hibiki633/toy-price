import {
  CurrencyCode,
  ItemCondition,
  JumpType,
  PlatformCode,
  PrismaClient,
  ToyCategory,
} from '@prisma/client';
import { CurrencyCode as ApiCurrencyCode } from '@toy-price/api-types';
import { convertToCnyCents } from '@toy-price/shared';

if (
  String(process.env['NODE_ENV'] ?? '')
    .trim()
    .toLowerCase() === 'production'
) {
  console.error(
    'Refusing to execute development seed script when NODE_ENV=production. Use "npm run db:import" for production catalog setup.',
  );
  process.exit(1);
}

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const bandai = await prisma.brand.upsert({
    where: { name: 'BANDAI SPIRITS' },
    update: { nameZh: '万代' },
    create: {
      name: 'BANDAI SPIRITS',
      nameZh: '万代',
    },
  });

  const popMart = await prisma.brand.upsert({
    where: { name: 'POP MART' },
    update: { nameZh: '泡泡玛特' },
    create: {
      name: 'POP MART',
      nameZh: '泡泡玛特',
    },
  });

  const products = [
    {
      barcode: '4573102615886',
      name: 'MG 1/100 自由高达 Ver.2.0',
      aliases: ['自由2.0', 'MG自由', 'ZGMF-X10A'],
      category: ToyCategory.GUNDAM,
      brandId: bandai.id,
      series: 'MG 1/100',
      modelCode: 'ZGMF-X10A',
      coverUrl: 'https://placehold.co/400x400?text=MG+Freedom+2.0',
      officialCurrency: CurrencyCode.JPY,
      officialOriginalAmount: 4500,
      officialPriceCents: convertToCnyCents(4500, ApiCurrencyCode.JPY),
      listings: [
        {
          platform: PlatformCode.TAOBAO,
          externalItemId: 'tb_mg_freedom_001',
          title: '万代拼装模型 MG 1/100 自由高达2.0 正版现货',
          shopName: '模玩官方旗舰店',
          condition: ItemCondition.NEW,
          currency: CurrencyCode.CNY,
          originalPriceAmount: 23800,
          jumpType: JumpType.COPY_CODE,
          jumpPayload: '￥MockTKL_Freedom20￥',
        },
        {
          platform: PlatformCode.PINDUODUO,
          externalItemId: 'pdd_mg_freedom_001',
          title: '万代 MG 自由高达 Ver.2.0 拼装模型 百亿补贴',
          shopName: '拼多多模玩专营店',
          condition: ItemCondition.NEW,
          currency: CurrencyCode.CNY,
          originalPriceAmount: 21900,
          jumpType: JumpType.MINI_PROGRAM,
          jumpPayload: 'pages/goods/detail?goods_id=pdd_mg_freedom_001',
        },
        {
          platform: PlatformCode.SURUGAYA,
          externalItemId: 'srg_mg_freedom_001',
          title: '1/100 MG ZGMF-X10A フリーダムガンダム Ver.2.0',
          shopName: '駿河屋本店',
          condition: ItemCondition.USED,
          currency: CurrencyCode.JPY,
          originalPriceAmount: 4200,
          jumpType: JumpType.H5_LINK,
          jumpPayload: 'https://www.suruga-ya.jp/product/detail/603067537',
        },
      ],
    },
    {
      barcode: '4573102578426',
      name: 'RG 1/144 ν高达（牛高达）',
      aliases: ['RG牛', '牛高达', 'RX-93'],
      category: ToyCategory.GUNDAM,
      brandId: bandai.id,
      series: 'RG 1/144',
      modelCode: 'RX-93',
      coverUrl: 'https://placehold.co/400x400?text=RG+Nu+Gundam',
      officialCurrency: CurrencyCode.JPY,
      officialOriginalAmount: 4200,
      officialPriceCents: convertToCnyCents(4200, ApiCurrencyCode.JPY),
      listings: [
        {
          platform: PlatformCode.TAOBAO,
          externalItemId: 'tb_rg_nu_001',
          title: '万代 RG 1/144 RX-93 牛高达 拼装模型',
          shopName: '万代官方旗舰店',
          condition: ItemCondition.NEW,
          currency: CurrencyCode.CNY,
          originalPriceAmount: 22900,
          jumpType: JumpType.COPY_CODE,
          jumpPayload: '￥MockTKL_RGNu01￥',
        },
        {
          platform: PlatformCode.PINDUODUO,
          externalItemId: 'pdd_rg_nu_001',
          title: '万代 RG 牛高达 拼装模型 顺丰包邮',
          shopName: '次元模型馆',
          condition: ItemCondition.NEW,
          currency: CurrencyCode.CNY,
          originalPriceAmount: 20500,
          jumpType: JumpType.MINI_PROGRAM,
          jumpPayload: 'pages/goods/detail?goods_id=pdd_rg_nu_001',
        },
      ],
    },
    {
      barcode: '6941848200011',
      name: 'SKULLPANDA 温度系列盲盒（单盒）',
      aliases: ['SP温度', 'SKULLPANDA温度'],
      category: ToyCategory.BLIND_BOX,
      brandId: popMart.id,
      series: 'SKULLPANDA 温度',
      modelCode: 'SP-TEMP-01',
      coverUrl: 'https://placehold.co/400x400?text=SP+Temperature',
      officialCurrency: CurrencyCode.CNY,
      officialOriginalAmount: 6900,
      officialPriceCents: 6900,
      listings: [
        {
          platform: PlatformCode.TAOBAO,
          externalItemId: 'tb_sp_temp_001',
          title: '泡泡玛特 SKULLPANDA 温度系列盲盒 随机单盒',
          shopName: 'POP MART 官方旗舰店',
          condition: ItemCondition.NEW,
          currency: CurrencyCode.CNY,
          originalPriceAmount: 6900,
          jumpType: JumpType.COPY_CODE,
          jumpPayload: '￥MockTKL_SPTemp01￥',
        },
        {
          platform: PlatformCode.PINDUODUO,
          externalItemId: 'pdd_sp_temp_001',
          title: '泡泡玛特 SKULLPANDA 温度系列盲盒 券后特价',
          shopName: '潮玩集合店',
          condition: ItemCondition.NEW,
          currency: CurrencyCode.CNY,
          originalPriceAmount: 6200,
          jumpType: JumpType.MINI_PROGRAM,
          jumpPayload: 'pages/goods/detail?goods_id=pdd_sp_temp_001',
        },
        {
          platform: PlatformCode.XIANYU,
          externalItemId: 'xy_sp_temp_001',
          title: 'SP温度系列 拆盒未拆袋 常规款参考价',
          shopName: '个人闲置参考',
          condition: ItemCondition.OPENED,
          currency: CurrencyCode.CNY,
          originalPriceAmount: 5500,
          jumpType: JumpType.COPY_CODE,
          jumpPayload: '闲鱼搜索：SP温度系列 拆盒',
        },
      ],
    },
    {
      barcode: '6941848200028',
      name: 'THE MONSTERS 心动马卡龙搪胶脸盲盒（单盒）',
      aliases: ['Labubu马卡龙', '拉布布搪胶'],
      category: ToyCategory.BLIND_BOX,
      brandId: popMart.id,
      series: 'THE MONSTERS 心动马卡龙',
      modelCode: 'LABUBU-MAC-01',
      coverUrl: 'https://placehold.co/400x400?text=Labubu+Macaron',
      officialCurrency: CurrencyCode.CNY,
      officialOriginalAmount: 9900,
      officialPriceCents: 9900,
      listings: [
        {
          platform: PlatformCode.TAOBAO,
          externalItemId: 'tb_labubu_mac_001',
          title: 'THE MONSTERS 心动马卡龙搪胶脸盲盒 全新未拆',
          shopName: '热门潮玩买手店',
          condition: ItemCondition.NEW,
          currency: CurrencyCode.CNY,
          originalPriceAmount: 13900,
          jumpType: JumpType.COPY_CODE,
          jumpPayload: '￥MockTKL_LabubuMac01￥',
        },
        {
          platform: PlatformCode.PINDUODUO,
          externalItemId: 'pdd_labubu_mac_001',
          title: 'Labubu 心动马卡龙搪胶挂件 盲盒现货',
          shopName: '百亿潮玩屋',
          condition: ItemCondition.NEW,
          currency: CurrencyCode.CNY,
          originalPriceAmount: 12800,
          jumpType: JumpType.MINI_PROGRAM,
          jumpPayload: 'pages/goods/detail?goods_id=pdd_labubu_mac_001',
        },
      ],
    },
  ];

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  for (const item of products) {
    const product = await prisma.toyProduct.upsert({
      where: { barcode: item.barcode },
      update: {
        name: item.name,
        aliases: item.aliases,
        category: item.category,
        brandId: item.brandId,
        series: item.series,
        modelCode: item.modelCode,
        coverUrl: item.coverUrl,
        officialCurrency: item.officialCurrency,
        officialOriginalAmount: item.officialOriginalAmount,
        officialPriceCents: item.officialPriceCents,
      },
      create: {
        barcode: item.barcode,
        name: item.name,
        aliases: item.aliases,
        category: item.category,
        brandId: item.brandId,
        series: item.series,
        modelCode: item.modelCode,
        coverUrl: item.coverUrl,
        officialCurrency: item.officialCurrency,
        officialOriginalAmount: item.officialOriginalAmount,
        officialPriceCents: item.officialPriceCents,
      },
    });

    for (const listing of item.listings) {
      const apiCurrency =
        listing.currency === CurrencyCode.JPY ? ApiCurrencyCode.JPY : ApiCurrencyCode.CNY;
      const cnyPriceCents = convertToCnyCents(listing.originalPriceAmount, apiCurrency);

      await prisma.platformListing.upsert({
        where: {
          platform_externalItemId: {
            platform: listing.platform,
            externalItemId: listing.externalItemId,
          },
        },
        update: {
          productId: product.id,
          title: listing.title,
          shopName: listing.shopName,
          condition: listing.condition,
          currency: listing.currency,
          originalPriceAmount: listing.originalPriceAmount,
          cnyPriceCents,
          jumpType: listing.jumpType,
          jumpPayload: listing.jumpPayload,
          lastSyncedAt: new Date(),
        },
        create: {
          productId: product.id,
          platform: listing.platform,
          externalItemId: listing.externalItemId,
          title: listing.title,
          shopName: listing.shopName,
          condition: listing.condition,
          currency: listing.currency,
          originalPriceAmount: listing.originalPriceAmount,
          cnyPriceCents,
          jumpType: listing.jumpType,
          jumpPayload: listing.jumpPayload,
        },
      });

      // 生成近 7 天价格快照，方便后续历史趋势图联调
      for (let offset = 6; offset >= 0; offset -= 1) {
        const snapshotDate = new Date(today);
        snapshotDate.setUTCDate(today.getUTCDate() - offset);
        const fluctuation = offset === 0 ? 0 : ((offset % 3) - 1) * 300;
        const snapshotCnyPrice = Math.max(100, cnyPriceCents + fluctuation);

        await prisma.priceSnapshot.upsert({
          where: {
            productId_platform_snapshotDate: {
              productId: product.id,
              platform: listing.platform,
              snapshotDate,
            },
          },
          update: { cnyPriceCents: snapshotCnyPrice },
          create: {
            productId: product.id,
            platform: listing.platform,
            cnyPriceCents: snapshotCnyPrice,
            snapshotDate,
          },
        });
      }
    }
  }

  console.log(`Seeded ${products.length} toy products successfully.`);
}

main()
  .catch((error: unknown) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
