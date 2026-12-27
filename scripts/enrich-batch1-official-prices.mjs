import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildBatch1Catalog,
  DEFAULT_OUTPUT_CATALOG,
  DEFAULT_SOURCE_CSV,
  parseCsv,
  TARGET_CATEGORIES,
} from './build-batch1-catalog.mjs';

export const DEFAULT_OFFICIAL_PRICES_FILE = 'database/catalog/batch1-official-prices.json';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UNCOMMERCIALIZED_RE = /未商品化|参考出品|企划中|企划&|开发中商品|开发中\s*企划/;
const JIAO6QUAN_CATEGORIES = [
  { id: 12, name: 'RG系列拼装模型' },
  { id: 3, name: 'PG系列拼装模型' },
  { id: 75, name: 'MGSD系列' },
  { id: 83, name: 'METAL ROBOT魂' },
  { id: 80, name: 'METAL BUILD系列成品玩具' },
];

/**
 * 公开权威资料核实补全 / 口径纠偏表（key = catalogKey）
 * - 补全 jiao6quan.cn 缺失的 11 款官方发售价
 * - 将 3 款日本发售商品从 jiao6quan.cn 的人民币代标纠偏为日本官方日元发售价
 * - 将 1 款 jiao6quan.cn 误录含 8% 税价的拼装 PG（Mastermind Japan Ver.）纠偏为税前日元口径
 */
export const PUBLIC_VERIFIED_PRICE_OVERRIDES = Object.freeze({
  'rg-zgmf-x10a-b52ca613': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 4000,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'RG 自由高达 -APEX LEGENDS 暗码士 Ver.- 官方含10%税 4,400 日元，折算拼装部税前口径 4,000 日元',
  },
  'rg-oz-13ms-4de26a76': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 5000,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'RG 艾比安高达 -APEX LEGENDS 变幻 Ver.- 官方含10%税 5,500 日元，折算拼装部税前口径 5,000 日元',
  },
  'rg-xxxg-00w0-96c915e8': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 4000,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'RG 飞翼高达零式EW -APEX LEGENDS 瓦尔基里 Ver.- 官方含10%税 4,400 日元，折算拼装部税前口径 4,000 日元',
  },
  'rg-mbf-p01-re-46bfb00c': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 5800,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://www.gundam.info/',
    note: 'RG 异端高达金色机天 [特殊涂层版] C3AFA 2019 含8%税 6,264 日元，折算拼装部税前口径 5,800 日元',
  },
  'pg-gn-0000gnhw-7sgd2-022eab6d': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 23000,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://p-bandai.jp/',
    note: 'PG 00高达七剑/G检察型 日版 PB 含10%税 25,300 日元，折算拼装部税前口径 23,000 日元（替代 jiao6quan 1600人民币）',
  },
  'pg-rx-78-c-a-c135f3b8': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 20000,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://www.gundam.info/',
    note: 'PG RX-78/C.A 夏亚专用高达 Extra Finish (C3 2002 限定) 官方税前价 20,000 日元',
  },
  'pg-ms-06f-46fc40d4': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 22000,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG 30周年限定 MS-06F 扎古II Extra Finish 含10%税 24,200 日元，折算拼装部税前口径 22,000 日元',
  },
  'pg-rx-0-54875e98': {
    officialCurrency: 'CNY',
    officialOriginalAmount: 159900,
    officialPriceCents: 159900,
    taxBasis: 'CNY_RETAIL',
    source: 'web_verified',
    sourceUrl: 'https://www.gundam.info/',
    note: 'PG 独角兽高达 中国红 Ver. 为万代中国大陆天猫官方限定，官方发售价 ¥1,599（159900分）',
  },
  'pg-ms-06s-730c2913': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 22000,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://p-bandai.jp/',
    note: 'PG MS-06S 扎古II Mastermind Japan Ver. 官方含8%税 23,760 日元，折算拼装部税前口径 22,000 日元',
  },
  'pg-ms-06s-23578a22': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 23810,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG MS-06S 扎古II EXPO Full Color Coating 官方含10%税换算 26,191 日元（初版含5%税 25,000 日元），税前 23,810 日元',
  },
  'pg-00-f574d539': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 3333,
    taxBasis: 'PRE_TAX_JPY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG 00 Raiser 彩色透明外甲 初回购入券网限价 3,500 日元（含5%税），税前 3,333 日元',
  },
  'mr-oz-13ms-00e4ee20': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 15950,
    taxBasis: 'TAX_INCLUDED_10_JPY',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL ROBOT魂 艾比安高达 魂商店官方含10%税 15,950 日元（替代 jiao6quan 970人民币）',
  },
  'mr-ms-15-h-2b418f9d': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 28600,
    taxBasis: 'TAX_INCLUDED_10_JPY',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL ROBOT魂 泽维尔专用强人（白瓷装备） 魂商店官方含10%税 28,600 日元',
  },
  'mr-oz-00ms-b08d59f5': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 18700,
    taxBasis: 'TAX_INCLUDED_10_JPY',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL ROBOT魂 多鲁基斯 魂商店官方含10%税 18,700 日元',
  },
  'mb-zgmf-x20a-442edfd7': {
    officialCurrency: 'JPY',
    officialOriginalAmount: 49500,
    taxBasis: 'TAX_INCLUDED_10_JPY',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL BUILD PHANTACi 强袭自由高达 ver.J 魂商店官方含10%税 49,500 日元（替代 jiao6quan 2550人民币）',
  },
});

/** 明确确认无零售官方价的特殊条目说明（用于报告溯源，严禁编造价格） */
export const KNOWN_UNRESOLVED_REASONS = Object.freeze({
  'rg-zgmf-x42s-revolution-02a310b5': {
    reason: 'NON_RETAIL_PRIZE',
    note: '《EXVS-FORCE》活动 100 名抽选限定非卖品，无零售官价',
  },
  'rg-gf13-017njii-ab89f796': {
    reason: 'ICHIBAN_KUJI_LOTTERY',
    note: '一番赏抽奖奖品（仅标注单抽 800 日元），无单盒零售官价',
  },
  'rg-rx-78-2-7ecdd033': {
    reason: 'NON_RETAIL_PRIZE',
    note: 'jiao6quan 明确标注非卖品（1/1 高达计划 30 周年纪念非卖品）',
  },
  'pg-ea2c2d5a': {
    reason: 'NON_RETAIL_BONUS',
    note: 'PG 红色异端早期预约/购入附赠特典，非独立零售商品',
  },
  'pg-ms-06s-df51d8d6': {
    reason: 'NON_RETAIL_PRIZE',
    note: '300 只抽选限定版，公开渠道无零售官价',
  },
  'mgsd-asw-g-08-314176ff': {
    reason: 'ICHIBAN_KUJI_LOTTERY',
    note: '一番赏抽奖奖品，无单盒零售官价',
  },
  'rg-xxxg-00w0-ac9385af': {
    reason: 'REGIONAL_NON_JPY_CNY_ONLY',
    note: '香港高达动客 II 展限，无日本本土日元或大陆人民币官价',
  },
  'rg-mbf-p02-a201121d': {
    reason: 'REGIONAL_NON_JPY_CNY_ONLY',
    note: '台湾高达动客展限，无日本本土日元或大陆人民币官价',
  },
  'pg-rx-78-3-bbc39e32': {
    reason: 'NO_VERIFIED_PUBLIC_MSRP',
    note: '早期绝版会场限定，jiao6quan 仅留空单位“日元”且公开资料无确切官价',
  },
  'pg-rx-78-2-5c29febf': {
    reason: 'NO_VERIFIED_PUBLIC_MSRP',
    note: '早期海外会展限定，jiao6quan 与公开资料均缺失确切官价',
  },
  'pg-msz-006-4be57ce4': {
    reason: 'NO_VERIFIED_PUBLIC_MSRP',
    note: '早期绝版彩色电镀限定，公开资料缺失确切官价',
  },
  'pg-rx-78-2-bb11c539': {
    reason: 'NO_VERIFIED_PUBLIC_MSRP',
    note: '早期绝版彩色电镀限定，公开资料缺失确切官价',
  },
  'pg-rx-78-2-351d18ec': {
    reason: 'NO_VERIFIED_PUBLIC_MSRP',
    note: '早期绝版金色电镀限定，jiao6quan 仅留空单位“日元”且公开资料缺失确切官价',
  },
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanText(s) {
  return String(s ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeHtmlEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

/**
 * 按已上线口径统一转换日元税前 / 含 10% 税口径：
 * - MODEL_KIT（RG / PG / MGSD）→ 税前不含税日元（PRE_TAX_JPY，与 initial-catalog.json 100% 对齐）
 * - FINISHED_FIGURE（METAL BUILD / METAL ROBOT魂）→ 含 10% 税日元（TAX_INCLUDED_10_JPY，与 finished-figures-catalog.json 100% 对齐）
 */
export function convertJpyTaxBasis(amount, sourceTaxMode, productLineType) {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new RangeError(`非法日元金额: ${String(amount)}`);
  }

  let preTaxJpy;
  switch (sourceTaxMode) {
    case 'TAX_EXCLUDED':
      preTaxJpy = amount;
      break;
    case 'TAX_INCLUDED_10':
      preTaxJpy = amount / 1.1;
      break;
    case 'TAX_INCLUDED_8':
      preTaxJpy = amount / 1.08;
      break;
    case 'TAX_INCLUDED_5':
      preTaxJpy = amount / 1.05;
      break;
    default:
      throw new Error(`未知税基模式: ${String(sourceTaxMode)}`);
  }

  if (productLineType === 'FINISHED_FIGURE') {
    const finalAmount =
      sourceTaxMode === 'TAX_INCLUDED_10' ? Math.round(amount) : Math.round(preTaxJpy * 1.1);
    return { amount: finalAmount, taxBasis: 'TAX_INCLUDED_10_JPY' };
  }

  const finalAmount = sourceTaxMode === 'TAX_EXCLUDED' ? Math.round(amount) : Math.round(preTaxJpy);
  return { amount: finalAmount, taxBasis: 'PRE_TAX_JPY' };
}

function detectExplicitTaxMode(segment) {
  if (/含\s*5\s*%|税\s*5\s*%/.test(segment)) return 'TAX_INCLUDED_5';
  if (/含\s*8\s*%|税\s*8\s*%/.test(segment)) return 'TAX_INCLUDED_8';
  if (/含\s*10\s*%|税\s*10\s*%|税込|含税/.test(segment)) return 'TAX_INCLUDED_10';
  if (/税抜|不含税|税前/.test(segment)) return 'TAX_EXCLUDED';
  return 'TAX_EXCLUDED';
}

function parsePositiveInt(rawNum) {
  const num = Number(String(rawNum).replace(/,/g, ''));
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * 解析 jiao6quan.cn 详情页「官方价格」原始字符串并按已上线口径归一化：
 * - 多币种（如 "18000日元/950人民币"、"1050元/15000日元"）优先取日元 JPY
 * - 调价格式（如 "2500→2800日元"、"22000日元->23000日元"、"4000（2025年再版4400）日元"、"4700/4200日元"）取初版官价
 * - 识别显式含税标注（税込 / 含5%税 / 含8%税 / 含10%税），避免重复加税
 * - 纯人民币限定（如 "299人民币"、"595元"、"589元/优惠价499元"）按 CNY 分落盘
 * - 非卖品、一番赏单抽价、纯海外小币种（港币/新币/美元/泰铢）与空值返回 resolved: false
 */
export function parseJiao6quanPriceText(rawText, productLineType) {
  const text = cleanText(rawText);
  if (!text) {
    return { resolved: false, unresolvedReason: 'MISSING_ON_SOURCE', rawPriceText: null };
  }

  if (/非卖品|未定|待定/.test(text)) {
    return { resolved: false, unresolvedReason: 'NON_RETAIL_PRIZE', rawPriceText: text };
  }

  if (/每发|每抽|一番赏/.test(text)) {
    return { resolved: false, unresolvedReason: 'ICHIBAN_KUJI_LOTTERY', rawPriceText: text };
  }

  if (/港币|HK\$|SG\$|新币|美元|USD|泰铢|THB|台币|NT\$/i.test(text)) {
    return { resolved: false, unresolvedReason: 'REGIONAL_NON_JPY_CNY_ONLY', rawPriceText: text };
  }

  // 1. 优先识别含明确日元或税込标注的片段
  const explicitJpyTaxIncluded = text.match(
    /^(\d[\d,]*)\s*[（(]?\s*(税込|税\s*10\s*%\s*込|含\s*10\s*%\s*税)\s*[）)]?(?:日元)?$/,
  );
  if (explicitJpyTaxIncluded) {
    const rawAmount = parsePositiveInt(explicitJpyTaxIncluded[1]);
    if (rawAmount) {
      const converted = convertJpyTaxBasis(rawAmount, 'TAX_INCLUDED_10', productLineType);
      return {
        resolved: true,
        officialCurrency: 'JPY',
        officialOriginalAmount: converted.amount,
        taxBasis: converted.taxBasis,
        sourceTaxMode: 'TAX_INCLUDED_10',
        rawPriceText: text,
      };
    }
  }

  // 检查是否包含 "日元"（兼容 "1050元/15000日元"、"3500日元→3800日元/299→329人民币"、"4700/4200日元"、"40000(含5%税)日元"、"4000（2025年再版4400）日元"）
  if (text.includes('日元')) {
    // 剔除斜杠右侧的人民币段（若日元在右侧则提取日元段）
    const slashParts = text.split('/').map((p) => p.trim());
    let jpyPart = text;
    if (slashParts.length > 1) {
      const hasCnyPart = slashParts.some((p) => /人民币|(?<!日)元$/.test(p));
      if (hasCnyPart) {
        const foundJpy = slashParts.find((p) => p.includes('日元'));
        if (foundJpy) jpyPart = foundJpy;
      }
    }

    const firstNumMatch = jpyPart.match(/(\d[\d,]*)/);
    const rawAmount = firstNumMatch ? parsePositiveInt(firstNumMatch[1]) : null;
    if (!rawAmount) {
      return { resolved: false, unresolvedReason: 'EMPTY_PRICE_VALUE', rawPriceText: text };
    }

    const sourceTaxMode = detectExplicitTaxMode(jpyPart);
    const converted = convertJpyTaxBasis(rawAmount, sourceTaxMode, productLineType);
    return {
      resolved: true,
      officialCurrency: 'JPY',
      officialOriginalAmount: converted.amount,
      taxBasis: converted.taxBasis,
      sourceTaxMode,
      rawPriceText: text,
    };
  }

  // 2. 纯人民币区域限定（如 "299人民币"、"595元"、"589元/优惠价499元"）
  if (/人民币|元/.test(text)) {
    const firstNumMatch = text.match(/(\d[\d,]*)(?:\.(\d{1,2}))?/);
    if (firstNumMatch) {
      const yuan = Number(
        `${firstNumMatch[1].replace(/,/g, '')}${firstNumMatch[2] ? `.${firstNumMatch[2]}` : ''}`,
      );
      if (Number.isFinite(yuan) && yuan > 0) {
        const cents = Math.round(yuan * 100);
        return {
          resolved: true,
          officialCurrency: 'CNY',
          officialOriginalAmount: cents,
          officialPriceCents: cents,
          taxBasis: 'CNY_RETAIL',
          sourceTaxMode: 'CNY_RETAIL',
          rawPriceText: text,
        };
      }
    }
  }

  return { resolved: false, unresolvedReason: 'UNRECOGNIZED_FORMAT', rawPriceText: text };
}

function extractNumberAndName(rawShortName, rawName) {
  const base = cleanText(rawShortName || rawName);
  let m = base.match(/^#?(\d{1,4}(?:-[A-Za-z0-9]+)?)\s+(.+)$/);
  if (m) {
    const numStr = m[1];
    const rest = m[2].trim();
    if (numStr === '00' && /^(raiser|qan|gundam|高达|七剑|强化|量子)/i.test(rest)) {
      return { number: '', name: base };
    }
    return { number: numStr, name: rest };
  }
  m = base.match(/^(\d{3})([^\d\s/年].+)$/);
  if (m) return { number: m[1], name: m[2].trim() };
  return { number: '', name: base };
}

async function fetchTextWithRetry(url, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.text();
    } catch (err) {
      if (attempt === retries) throw err;
      await sleep(500 * attempt);
    }
  }
  throw new Error(`Failed to fetch ${url}`);
}

function parseDetailPriceFromHtml(html) {
  const itemRe =
    /<div class="info-base-view-item">\s*<span class="info-base-view-item-title">([^<]*)<\/span>\s*<span class="info-base-view-item-value">([\s\S]*?)<\/span>\s*<\/div>/g;
  let m;
  let officialPrice = null;
  let releaseDateRaw = null;
  while ((m = itemRe.exec(html)) !== null) {
    const title = cleanText(decodeHtmlEntities(m[1]));
    const value = cleanText(decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' ')));
    if (title === '官方价格') officialPrice = value;
    if (title === '发售时间') releaseDateRaw = value;
  }
  return { officialPrice, releaseDateRaw };
}

async function fetchLiveRawPrices(rootDir) {
  const liveMap = new Map();
  for (const cat of JIAO6QUAN_CATEGORIES) {
    const html = await fetchTextWithRetry(`https://jiao6quan.cn/web/type/${cat.id}`);
    await sleep(200);
    const match = html.match(/var\s+handBookList\s*=\s*(\[[\s\S]*?\]);/);
    if (!match) {
      throw new Error(`jiao6quan.cn 分类页缺少 handBookList: ${cat.id}`);
    }
    const list = JSON.parse(match[1]);
    for (const sub of list) {
      const subTitle = cleanText(sub.title);
      if (UNCOMMERCIALIZED_RE.test(subTitle)) continue;
      let items = Array.isArray(sub.modelVoList) ? sub.modelVoList : [];
      if (items.length >= 20) {
        const moreText = await fetchTextWithRetry(
          `https://jiao6quan.cn/web/typeMore?type=${cat.id}&subType=${sub.subType}`,
        );
        await sleep(200);
        const more = JSON.parse(moreText);
        if (Array.isArray(more) && more.length > 0) items = more;
      }
      for (const item of items) {
        const rawShort = cleanText(item.shortName);
        const rawFull = cleanText(item.name);
        if (UNCOMMERCIALIZED_RE.test(rawShort) || UNCOMMERCIALIZED_RE.test(rawFull)) continue;
        const { number, name } = extractNumberAndName(rawShort, rawFull);
        const key = `${cat.name}||${subTitle}||${number}||${name}`;
        if (!liveMap.has(key)) liveMap.set(key, []);
        liveMap.get(key).push({ id: item.id, shortName: rawShort, fullName: rawFull });
      }
    }
  }

  const csvRows = parseCsv(readFileSync(resolve(rootDir, DEFAULT_SOURCE_CSV), 'utf8'));
  const batch1 = JSON.parse(readFileSync(resolve(rootDir, DEFAULT_OUTPUT_CATALOG), 'utf8'));

  const usedCountByKey = new Map();
  const tasks = [];
  for (const item of batch1.items) {
    const csvLine = item.aliases?.source?.csvLine;
    const row = csvRows[csvLine - 1] ?? [];
    const [cat = '', sub = '', num = '', rawName = ''] = row;
    const key = `${cat}||${sub}||${num}||${rawName}`;
    const hits = liveMap.get(key) ?? [];
    const idx = usedCountByKey.get(key) ?? 0;
    usedCountByKey.set(key, idx + 1);
    const hit = hits[idx] ?? hits[0] ?? null;
    tasks.push({
      catalogKey: item.catalogKey,
      name: item.name,
      mergeAction: item.mergeAction,
      productLineType: item.productLineType,
      sourceCategory: item.sourceCategory,
      sourceSubCategory: item.sourceSubCategory,
      csvLine,
      j6qId: hit?.id ?? null,
    });
  }

  const results = new Array(tasks.length);
  let cursor = 0;
  let completed = 0;
  const concurrency = 6;

  async function worker() {
    while (true) {
      const i = cursor;
      cursor += 1;
      if (i >= tasks.length) break;
      const t = tasks[i];
      if (!t.j6qId) {
        results[i] = { ...t, detailUrl: null, officialPriceRaw: null, releaseDateRaw: null };
      } else {
        const detailUrl = `https://jiao6quan.cn/web/modelDetail/${t.j6qId}`;
        const html = await fetchTextWithRetry(detailUrl);
        const parsed = parseDetailPriceFromHtml(html);
        results[i] = {
          ...t,
          detailUrl,
          officialPriceRaw: parsed.officialPrice,
          releaseDateRaw: parsed.releaseDateRaw,
        };
      }
      completed += 1;
      if (completed % 100 === 0 || completed === tasks.length) {
        console.error(`[enrich] 已抓取 ${completed}/${tasks.length}`);
      }
      await sleep(120);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

/**
 * 基于抓取结果 + 公开权威资料核实表生成可溯源的 batch1-official-prices.json 结构
 * 严格跳过 19 条基线重叠项（MERGE_UPDATE），绝不覆盖已有非空官方价
 */
export function buildOfficialPricesDataset(rawRecords) {
  const entries = {};
  const unresolved = [];
  const stats = {
    totalBatch1: rawRecords.length,
    skippedExistingBaseline: 0,
    totalMissingTarget: 0,
    resolvedTotal: 0,
    resolvedFromJiao6quan: 0,
    resolvedFromPublicOverride: 0,
    unresolvedTotal: 0,
    byTaxBasis: {
      PRE_TAX_JPY: 0,
      TAX_INCLUDED_10_JPY: 0,
      CNY_RETAIL: 0,
    },
    byCategory: {},
    unresolvedByReason: {},
  };

  for (const cfg of TARGET_CATEGORIES) {
    stats.byCategory[cfg.name] = {
      missingTarget: 0,
      resolved: 0,
      unresolved: 0,
      fromJiao6quan: 0,
      fromPublicOverride: 0,
    };
  }

  for (const rec of rawRecords) {
    if (rec.mergeAction === 'MERGE_UPDATE') {
      stats.skippedExistingBaseline += 1;
      continue;
    }

    stats.totalMissingTarget += 1;
    const catBucket = stats.byCategory[rec.sourceCategory] ?? {
      missingTarget: 0,
      resolved: 0,
      unresolved: 0,
      fromJiao6quan: 0,
      fromPublicOverride: 0,
    };
    stats.byCategory[rec.sourceCategory] = catBucket;
    catBucket.missingTarget += 1;

    const override = PUBLIC_VERIFIED_PRICE_OVERRIDES[rec.catalogKey];
    if (override) {
      entries[rec.catalogKey] = {
        name: rec.name,
        productLineType: rec.productLineType,
        sourceCategory: rec.sourceCategory,
        officialCurrency: override.officialCurrency,
        officialOriginalAmount: override.officialOriginalAmount,
        ...(override.officialPriceCents !== undefined
          ? { officialPriceCents: override.officialPriceCents }
          : {}),
        taxBasis: override.taxBasis,
        source: override.source,
        sourceUrl: override.sourceUrl,
        ...(rec.officialPriceRaw ? { jiao6quanRawPrice: rec.officialPriceRaw } : {}),
        note: override.note,
      };
      stats.resolvedTotal += 1;
      stats.resolvedFromPublicOverride += 1;
      stats.byTaxBasis[override.taxBasis] = (stats.byTaxBasis[override.taxBasis] ?? 0) + 1;
      catBucket.resolved += 1;
      catBucket.fromPublicOverride += 1;
      continue;
    }

    const parsed = parseJiao6quanPriceText(rec.officialPriceRaw, rec.productLineType);
    if (parsed.resolved) {
      entries[rec.catalogKey] = {
        name: rec.name,
        productLineType: rec.productLineType,
        sourceCategory: rec.sourceCategory,
        officialCurrency: parsed.officialCurrency,
        officialOriginalAmount: parsed.officialOriginalAmount,
        ...(parsed.officialPriceCents !== undefined
          ? { officialPriceCents: parsed.officialPriceCents }
          : {}),
        taxBasis: parsed.taxBasis,
        source: 'jiao6quan',
        sourceUrl: rec.detailUrl ?? null,
        jiao6quanRawPrice: parsed.rawPriceText,
      };
      stats.resolvedTotal += 1;
      stats.resolvedFromJiao6quan += 1;
      stats.byTaxBasis[parsed.taxBasis] = (stats.byTaxBasis[parsed.taxBasis] ?? 0) + 1;
      catBucket.resolved += 1;
      catBucket.fromJiao6quan += 1;
    } else {
      const known = KNOWN_UNRESOLVED_REASONS[rec.catalogKey];
      const reason = known?.reason ?? parsed.unresolvedReason ?? 'UNKNOWN';
      const note = known?.note ?? `jiao6quan 原始值="${rec.officialPriceRaw ?? ''}"`;
      unresolved.push({
        catalogKey: rec.catalogKey,
        name: rec.name,
        productLineType: rec.productLineType,
        sourceCategory: rec.sourceCategory,
        sourceUrl: rec.detailUrl ?? null,
        jiao6quanRawPrice: rec.officialPriceRaw ?? null,
        reason,
        note,
      });
      stats.unresolvedTotal += 1;
      stats.unresolvedByReason[reason] = (stats.unresolvedByReason[reason] ?? 0) + 1;
      catBucket.unresolved += 1;
    }
  }

  return {
    schemaVersion: '1.0.0',
    batchId: 'batch1-638',
    taxConvention: {
      MODEL_KIT: 'PRE_TAX_JPY (税前/不含税日元，对齐 initial-catalog.json)',
      FINISHED_FIGURE:
        'TAX_INCLUDED_10_JPY (含 10% 消费税日元，对齐 finished-figures-catalog.json)',
      CNY_REGIONAL: 'CNY_RETAIL (人民币整数分，用于中国大陆限定发售价)',
    },
    summary: stats,
    prices: entries,
    unresolved,
  };
}

function parseArgs(argv) {
  let fromRaw = null;
  let liveFetch = false;
  let outFile = DEFAULT_OFFICIAL_PRICES_FILE;
  let skipRebuildCatalog = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--fetch') {
      liveFetch = true;
    } else if (token === '--skip-rebuild-catalog') {
      skipRebuildCatalog = true;
    } else if (token === '--from-raw' && argv[i + 1]) {
      fromRaw = argv[++i];
    } else if (token.startsWith('--from-raw=')) {
      fromRaw = token.slice('--from-raw='.length);
    } else if (token === '--out' && argv[i + 1]) {
      outFile = argv[++i];
    } else if (token.startsWith('--out=')) {
      outFile = token.slice('--out='.length);
    }
  }

  return { fromRaw, liveFetch, outFile, skipRebuildCatalog };
}

async function main() {
  const rootDir = process.cwd();
  const { fromRaw, liveFetch, outFile, skipRebuildCatalog } = parseArgs(process.argv.slice(2));

  let rawRecords;
  if (fromRaw) {
    const rawPath = resolve(rootDir, fromRaw);
    if (!existsSync(rawPath)) {
      throw new Error(`找不到原始抓取文件: ${rawPath}`);
    }
    rawRecords = JSON.parse(readFileSync(rawPath, 'utf8'));
  } else if (liveFetch) {
    rawRecords = await fetchLiveRawPrices(rootDir);
  } else {
    throw new Error('请指定 --fetch（实时抓取 jiao6quan.cn）或 --from-raw <json路径>');
  }

  const dataset = buildOfficialPricesDataset(rawRecords);
  const absOut = resolve(rootDir, outFile);
  mkdirSync(dirname(absOut), { recursive: true });
  writeFileSync(absOut, `${JSON.stringify(dataset, null, 2)}\n`, 'utf8');

  if (!skipRebuildCatalog) {
    const catalog = buildBatch1Catalog({ rootDir, officialPricesPath: outFile });
    const catalogOut = resolve(rootDir, DEFAULT_OUTPUT_CATALOG);
    writeFileSync(catalogOut, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  }

  const s = dataset.summary;
  console.log(
    `[enrich-official-prices] 完成: totalMissing=${s.totalMissingTarget} resolved=${s.resolvedTotal} (jiao6quan=${s.resolvedFromJiao6quan}, publicOverride=${s.resolvedFromPublicOverride}) unresolved=${s.unresolvedTotal}`,
  );
  console.log(`[enrich-official-prices] 税基分布: ${JSON.stringify(s.byTaxBasis)}`);
  console.log(`[enrich-official-prices] 仍缺失原因: ${JSON.stringify(s.unresolvedByReason)}`);
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error(
      '[enrich-official-prices] 执行失败:',
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  });
}
