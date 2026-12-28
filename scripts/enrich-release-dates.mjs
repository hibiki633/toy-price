import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildBatch1Catalog,
  DEFAULT_OUTPUT_CATALOG,
  DEFAULT_RELEASE_DATES_JSON,
  DEFAULT_SOURCE_CSV,
  parseCsv,
  TARGET_CATEGORIES,
} from './build-batch1-catalog.mjs';

export const DEFAULT_RELEASE_DATES_FILE = DEFAULT_RELEASE_DATES_JSON;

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
 * 公开权威资料核实补全表（key = catalogKey）
 * - 补全 jiao6quan.cn 缺失发售时间、仅记录年份或标为“待定/0”的 27 款 SKU
 * - 所有日期均按万代官方（Bandai Hobby / Tamashii Web / P-Bandai / Gundam Base）初版发售/发货时间核实
 * - 仅月级日期统一规范化为 YYYY-MM-01，以兼容 Prisma DateTime 及前端 formatReleaseDate（YYYY年MM月发售）
 */
export const PUBLIC_VERIFIED_RELEASE_DATE_OVERRIDES = Object.freeze({
  'rg-rx-78-2-a38d2240': {
    releaseDate: '2026-05-30',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'RG 1/144 RX-78-2 高达 Ver.2.0 [初音未来Ver.] 高达基地等特别发售 2026年5月30日（PB 2026年6月発送）',
  },
  'rg-zgmf-x10a-b52ca613': {
    releaseDate: '2026-07-25',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'RG 自由高达 -APEX LEGENDS 暗码士 Ver.- 高达基地店頭发售 2026年7月25日（PB 2026年7月発送）',
  },
  'rg-oz-13ms-4de26a76': {
    releaseDate: '2026-07-25',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'RG 艾比安高达 -APEX LEGENDS 变幻 Ver.- 高达基地店頭发售 2026年7月25日（PB 2026年7月発送）',
  },
  'rg-xxxg-00w0-96c915e8': {
    releaseDate: '2026-07-25',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'RG 飞翼高达零式EW -APEX LEGENDS 瓦尔基里 Ver.- 高达基地店頭发售 2026年7月25日（PB 2026年7月発送）',
  },
  'rg-mbf-p02-09792e08': {
    releaseDate: '2016-02-19',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://www.gundam.info/',
    note: 'RG 异端高达红色机 珍珠电镀Ver. C3 in Hong Kong 2016 会场限定（2016年2月19日）',
  },
  'rg-zgmf-x42s-revolution-02a310b5': {
    releaseDate: '2016-03-01',
    precision: 'MONTH',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'RG 海涅专用命运高达 电镀Ver. 《EXVS-FORCE》100名抽选限定奖品（2016年3月発送）',
  },
  'rg-orb-01-ef41efa9': {
    releaseDate: '2026-08-08',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://www.gundam-base.net/',
    note: 'RG 拂晓高达(大鹫装备) & HG 宙斯魅影 + 连接件套装 高达基地限定（2026年8月8日）',
  },
  'pg-6a1ef653': {
    releaseDate: '2017-08-28',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG 1/72 千年隼 初版发售日 2017年8月28日（jiao6quan 仅标初版年份 2017，避免误取再版 2020.7）',
  },
  'pg-rx-78-c-a-c135f3b8': {
    releaseDate: '2002-08-31',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG RX-78/C.A 夏亚专用高达 Extra Finish（C3 2002 会场限定，2002年8月31日）',
  },
  'pg-rx-78-2-44d77d9f': {
    releaseDate: '2006-08-23',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG RX-78-2 高达 动画配色（GUNPLA EXPO 2006 会场限定，2006年8月23日）',
  },
  'pg-rx-78-2-5c29febf': {
    releaseDate: '2007-08-18',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG RX-78-2 高达 大河原邦男配色（C3×HOBBY 2007 限定，2007年8月18日）',
  },
  'pg-msz-006-4be57ce4': {
    releaseDate: '2004-10-01',
    precision: 'MONTH',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG Z高达 Multi Coating Ver.（2004年10月会场限定）',
  },
  'pg-ms-06f-46fc40d4': {
    releaseDate: '2010-03-25',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG 30周年限定 MS-06F 扎古II Extra Finish（2010年3月25日）',
  },
  'pg-rx-178-9b4159e6': {
    releaseDate: '2005-08-01',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG 高达Mk-II Multi Coating / Extra Finish Ver.（2005年8月1日）',
  },
  'pg-rx-78-2-a51417c3': {
    releaseDate: '2010-03-25',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG 30周年限定 RX-78-2 高达 Extra Finish（2010年3月25日）',
  },
  'pg-gat-x105-0f67c5b3': {
    releaseDate: '2010-03-25',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG 30周年限定 彩色透明强袭高达（2010年3月25日）',
  },
  'pg-ms-06f-e9aedc0a': {
    releaseDate: '2008-08-30',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG MS-06F 扎古II + 武器 动画配色（C3×HOBBY 2008 会场限定，2008年8月30日）',
  },
  'pg-rx-78-2-1ad7c161': {
    releaseDate: '2013-08-17',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://www.gundam.info/',
    note: 'PG RX-78-2 高达 mastermind JAPAN Ver.（STRICT-G 联动，2013年8月17日）',
  },
  'pg-mbf-p02-546447b4': {
    releaseDate: '2017-08-19',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://www.gundam-base.net/',
    note: 'PG 异端高达红色机 金属色Ver.（高达基地东京开业限定，2017年8月19日）',
  },
  'pg-ms-06s-23578a22': {
    releaseDate: '2006-08-23',
    precision: 'DAY',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG MS-06S 扎古II EXPO Full Color Coating Ver.（GUNPLA EXPO 2006，2006年8月23日）',
  },
  'pg-00-f574d539': {
    releaseDate: '2010-01-01',
    precision: 'MONTH',
    source: 'web_verified',
    sourceUrl: 'https://bandai-hobby.net/',
    note: 'PG 00 Raiser 彩色透明外甲 初回购入券网限（2009.11.28 受理、2010年1月下旬首批发货）',
  },
  'mr-msa-0011-a202941e': {
    releaseDate: '2018-09-01',
    precision: 'MONTH',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL ROBOT魂 (Ka signature) S高达 魂商店限定（2018年9月発送）',
  },
  'mr-ms-15-h-2b418f9d': {
    releaseDate: '2026-07-01',
    precision: 'MONTH',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL ROBOT魂 泽维尔专用强人（白瓷装备） 魂商店限定（2026年7月発送）',
  },
  'mr-oz-00ms-b08d59f5': {
    releaseDate: '2026-08-01',
    precision: 'MONTH',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL ROBOT魂 多鲁基斯 魂商店限定（2026年8月発送）',
  },
  'mb-gat-x105-a56bc1ba': {
    releaseDate: '2019-06-01',
    precision: 'MONTH',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL BUILD 强袭高达（METAL BUILD ∞ 活动先行 2019年6月，魂商店 2020年1月）',
  },
  'mb-alternative-ver-ed92f407': {
    releaseDate: '2020-10-01',
    precision: 'MONTH',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL BUILD 飞行背包配件套装 Alternative Strike Ver.（魂商店 2020年10月発送）',
  },
  'mb-rx-93-nu2-fe072dea': {
    releaseDate: '2026-10-01',
    precision: 'MONTH',
    source: 'web_verified',
    sourceUrl: 'https://tamashiiweb.com/',
    note: 'METAL BUILD Hi-ν高达 [METAL BUILD EXPO] 活动纪念商品（2026年10月発送）',
  },
});

/** 确实无公开权威发售月份/日期的非卖品或早期绝版条目（严格留空，严禁编造） */
export const KNOWN_UNRESOLVED_RELEASE_DATE_REASONS = Object.freeze({
  'rg-rx-78-2-7ecdd033': {
    reason: 'NON_RETAIL_NO_PUBLIC_MONTH',
    note: 'jiao6quan 标为 BMC 限定非卖品，仅记年份 2010，公开渠道无确切公开发售月份',
  },
  'pg-rx-78-3-bbc39e32': {
    reason: 'AMBIGUOUS_EARLY_LIMITED',
    note: 'jiao6quan 原始发售时间为 "0"，无法确认对应 2003 博物馆电镀版或其他早期会展限定，留空待核',
  },
  'pg-rx-78-2-bb11c539': {
    reason: 'NO_VERIFIED_PUBLIC_DATE',
    note: '早期绝版彩色电镀限定，jiao6quan 与公开资料均缺失确切发售月份',
  },
  'pg-rx-78-2-351d18ec': {
    reason: 'NON_RETAIL_PRIZE_NO_MONTH',
    note: 'jiao6quan 原始值为 "0"，对应 2002 年 MG 贴纸活动 30 体抽选纯金非卖品，无零售发售月份',
  },
  'pg-ms-06s-df51d8d6': {
    reason: 'NON_RETAIL_PRIZE_NO_MONTH',
    note: '2002–2003 年 MG 贴纸活动 300 名抽选限定非卖品（红扎古电镀版），无零售发售月份',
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

function formatValidatedIsoDate(rawYear, rawMonth, rawDay) {
  const year = Number(rawYear);
  const month = Number(rawMonth);
  const hasDay = rawDay !== undefined && rawDay !== null && String(rawDay).trim() !== '';
  const day = hasDay ? Number(rawDay) : 1;

  if (
    !Number.isInteger(year) ||
    year < 1990 ||
    year > 2035 ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }

  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const dt = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== iso) {
    return null;
  }

  return {
    releaseDate: iso,
    precision: hasDay ? 'DAY' : 'MONTH',
  };
}

/**
 * 解析 jiao6quan.cn 详情页「发售时间」原始字符串，输出标准 YYYY-MM-DD（仅月级日期补 -01）：
 * - 支持 YYYY.MM.DD / YYYY.M.D / YYYY.MM / YYYY.M / YYYY年MM月DD日 / YYYY年MM月 / YYYY-MM-DD / YYYY-MM
 * - 支持多批次/再版字符串（优先取初版/第一批日期）
 * - 支持「原定YYYY年M月延期至 YYYY.MM(.DD)」取实际延期后发售日期
 * - 支持活动年份粘连（如 "东京高达EXPO 20192019.10.25"、"香港C32018.2.10"）
 * - 若初版仅标年份后接再版（如 "2017 再版：2020.7"），拒绝误取再版日期，返回 YEAR_ONLY_BEFORE_REISSUE
 * - 空值、"0"、"待定/未定"、纯年份（如 "2016"）返回 resolved: false
 */
export function parseJiao6quanReleaseDate(rawText) {
  const text = cleanText(rawText);
  if (!text) {
    return { resolved: false, unresolvedReason: 'MISSING_ON_SOURCE', rawDateText: null };
  }

  if (/^0+$/.test(text)) {
    return { resolved: false, unresolvedReason: 'ZERO_PLACEHOLDER', rawDateText: text };
  }

  if (/待定|未定/.test(text)) {
    return { resolved: false, unresolvedReason: 'TBD', rawDateText: text };
  }

  // 1. 延期表述优先取“延期至”后的实际发售日
  const delayMatch = text.match(
    /延期至\s*((?:199\d|20\d{2}))[.\-/年](\d{1,2})(?:[.\-/月](\d{1,2}))?/,
  );
  if (delayMatch) {
    const formatted = formatValidatedIsoDate(delayMatch[1], delayMatch[2], delayMatch[3]);
    if (formatted) {
      return { resolved: true, ...formatted, rawDateText: text };
    }
  }

  // 2. 防止首段仅标年份后接再版/涨价再版（如 "2017 再版：2020.7"）被误解析成再版日期
  if (/^(?:初版\s*)?(?:199\d|20\d{2})\s+(?:再版|涨价再版|二次贩售)/.test(text)) {
    return { resolved: false, unresolvedReason: 'YEAR_ONLY_BEFORE_REISSUE', rawDateText: text };
  }

  // 3. 兼容活动年份粘连日期（如 "东京高达EXPO 20192019.10.25"）
  const gluedMatch = text.match(
    /(?:199\d|20\d{2})((?:199\d|20\d{2})[.\-/年]\d{1,2}(?:[.\-/月]\d{1,2})?)/,
  );
  if (gluedMatch) {
    const inner = gluedMatch[1].match(/(\d{4})[.\-/年](\d{1,2})(?:[.\-/月](\d{1,2}))?/);
    if (inner) {
      const formatted = formatValidatedIsoDate(inner[1], inner[2], inner[3]);
      if (formatted) {
        return { resolved: true, ...formatted, rawDateText: text };
      }
    }
  }

  // 4. 提取首个合法的 YYYY.MM(.DD) / YYYY年MM月(DD日) / YYYY-MM(-DD)
  const fullMatch = text.match(/((?:199\d|20\d{2}))[.\-/年](\d{1,2})(?:[.\-/月](\d{1,2}))?/);
  if (fullMatch) {
    const formatted = formatValidatedIsoDate(fullMatch[1], fullMatch[2], fullMatch[3]);
    if (formatted) {
      return { resolved: true, ...formatted, rawDateText: text };
    }
  }

  // 5. 纯年份（无月份）不猜测月份，交给公开权威资料核实表处理
  if (/(?:199\d|20\d{2})/.test(text)) {
    return { resolved: false, unresolvedReason: 'YEAR_ONLY', rawDateText: text };
  }

  return { resolved: false, unresolvedReason: 'UNRECOGNIZED_FORMAT', rawDateText: text };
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

function parseDetailReleaseDateFromHtml(html) {
  const itemRe =
    /<div class="info-base-view-item">\s*<span class="info-base-view-item-title">([^<]*)<\/span>\s*<span class="info-base-view-item-value">([\s\S]*?)<\/span>\s*<\/div>/g;
  let m;
  let releaseDateRaw = null;
  while ((m = itemRe.exec(html)) !== null) {
    const title = cleanText(decodeHtmlEntities(m[1]));
    const value = cleanText(decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' ')));
    if (title === '发售时间') releaseDateRaw = value;
  }
  return { releaseDateRaw };
}

async function fetchLiveRawReleaseDates(rootDir) {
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
      existingReleaseDate: item.releaseDate ?? null,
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
        results[i] = { ...t, detailUrl: null, releaseDateRaw: null };
      } else {
        const detailUrl = `https://jiao6quan.cn/web/modelDetail/${t.j6qId}`;
        const html = await fetchTextWithRetry(detailUrl);
        const parsed = parseDetailReleaseDateFromHtml(html);
        results[i] = {
          ...t,
          detailUrl,
          releaseDateRaw: parsed.releaseDateRaw,
        };
      }
      completed += 1;
      if (completed % 100 === 0 || completed === tasks.length) {
        console.error(`[enrich-release-dates] 已抓取 ${completed}/${tasks.length}`);
      }
      await sleep(120);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

/**
 * 基于抓取结果 + 公开权威资料核实表生成可溯源的 batch1-release-dates.json 结构
 * 严格跳过已有基线非空 releaseDate 的重叠项，绝不覆盖历史已核实发售日期
 */
export function buildReleaseDatesDataset(rawRecords) {
  const dates = {};
  const unresolved = [];
  const stats = {
    totalBatch1: rawRecords.length,
    skippedExistingBaseline: 0,
    totalMissingTarget: 0,
    resolvedTotal: 0,
    resolvedFromJiao6quan: 0,
    resolvedFromPublicOverride: 0,
    unresolvedTotal: 0,
    byPrecision: {
      DAY: 0,
      MONTH: 0,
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
    if (rec.mergeAction === 'MERGE_UPDATE' && rec.existingReleaseDate) {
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

    const override = PUBLIC_VERIFIED_RELEASE_DATE_OVERRIDES[rec.catalogKey];
    if (override) {
      dates[rec.catalogKey] = {
        name: rec.name,
        sourceCategory: rec.sourceCategory,
        releaseDate: override.releaseDate,
        precision: override.precision,
        source: override.source,
        sourceUrl: override.sourceUrl,
        ...(rec.releaseDateRaw ? { jiao6quanRawDate: rec.releaseDateRaw } : {}),
        note: override.note,
      };
      stats.resolvedTotal += 1;
      stats.resolvedFromPublicOverride += 1;
      stats.byPrecision[override.precision] = (stats.byPrecision[override.precision] ?? 0) + 1;
      catBucket.resolved += 1;
      catBucket.fromPublicOverride += 1;
      continue;
    }

    const parsed = parseJiao6quanReleaseDate(rec.releaseDateRaw);
    if (parsed.resolved) {
      dates[rec.catalogKey] = {
        name: rec.name,
        sourceCategory: rec.sourceCategory,
        releaseDate: parsed.releaseDate,
        precision: parsed.precision,
        source: 'jiao6quan',
        sourceUrl: rec.detailUrl ?? null,
        jiao6quanRawDate: parsed.rawDateText,
      };
      stats.resolvedTotal += 1;
      stats.resolvedFromJiao6quan += 1;
      stats.byPrecision[parsed.precision] = (stats.byPrecision[parsed.precision] ?? 0) + 1;
      catBucket.resolved += 1;
      catBucket.fromJiao6quan += 1;
    } else {
      const known = KNOWN_UNRESOLVED_RELEASE_DATE_REASONS[rec.catalogKey];
      const reason = known?.reason ?? parsed.unresolvedReason ?? 'UNKNOWN';
      const note = known?.note ?? `jiao6quan 原始值="${rec.releaseDateRaw ?? ''}"`;
      unresolved.push({
        catalogKey: rec.catalogKey,
        name: rec.name,
        sourceCategory: rec.sourceCategory,
        sourceUrl: rec.detailUrl ?? null,
        jiao6quanRawDate: rec.releaseDateRaw ?? null,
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
    dateConvention:
      'YYYY-MM-DD（精确到日保留原日，仅公布月份时规范化为当月 01 日，前端 formatReleaseDate 统一展示为 YYYY年MM月发售）',
    summary: stats,
    dates,
    unresolved,
  };
}

function parseArgs(argv) {
  let fromRaw = null;
  let liveFetch = false;
  let outFile = DEFAULT_RELEASE_DATES_FILE;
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
    rawRecords = await fetchLiveRawReleaseDates(rootDir);
  } else {
    throw new Error('请指定 --fetch（实时抓取 jiao6quan.cn）或 --from-raw <json路径>');
  }

  const dataset = buildReleaseDatesDataset(rawRecords);
  const absOut = resolve(rootDir, outFile);
  mkdirSync(dirname(absOut), { recursive: true });
  writeFileSync(absOut, `${JSON.stringify(dataset, null, 2)}\n`, 'utf8');

  if (!skipRebuildCatalog) {
    const catalog = buildBatch1Catalog({ rootDir, releaseDatesPath: outFile });
    const catalogOut = resolve(rootDir, DEFAULT_OUTPUT_CATALOG);
    writeFileSync(catalogOut, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  }

  const s = dataset.summary;
  console.log(
    `[enrich-release-dates] 完成: totalMissing=${s.totalMissingTarget} resolved=${s.resolvedTotal} (jiao6quan=${s.resolvedFromJiao6quan}, publicOverride=${s.resolvedFromPublicOverride}) unresolved=${s.unresolvedTotal}`,
  );
  console.log(`[enrich-release-dates] 精度分布: ${JSON.stringify(s.byPrecision)}`);
  console.log(`[enrich-release-dates] 仍缺失原因: ${JSON.stringify(s.unresolvedByReason)}`);
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error(
      '[enrich-release-dates] 执行失败:',
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  });
}
