import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { JumpType, PlatformCode, type CurrencyCode } from '@toy-price/api-types';
import { convertToCnyCents } from '@toy-price/shared';
import { AdaptersService } from '../adapters/adapters.service';
import { normalizeHttpImageUrl } from '../adapters/image-url.util';
import {
  buildOfferDedupeKey,
  filterAndDedupeOffers,
  isMbCrossboneX3BaseExemptionCandidate,
  normalizeOfferTitle,
  type OfferFilterOptions,
  type RejectedOffer,
} from '../adapters/offer-filter';
import type {
  AdapterSearchOptions,
  AdapterSearchResult,
  NormalizedOffer,
  PlatformSearchStat,
} from '../adapters/platform-adapter.interface';
import {
  extractTaobaoPromotionUrl,
  extractTaobaoStableItemId,
  isTaobaoDynamicItemId,
} from '../adapters/taobao.adapter';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { normalizeSnapshotDate } from '../common/snapshot-date.util';
import {
  DEFAULT_PAGINATION_EMPTY_PAGE_STOP,
  DEFAULT_PAGINATION_MAX_PAGES,
  DEFAULT_PAGINATION_PAGE_DELAY_MS,
  paginateSinglePlatform,
} from './discover-pagination';
import {
  type BackfillTaobaoPromoItem,
  type BackfillTaobaoPromoOptions,
  type BackfillTaobaoPromoReport,
  type ClassificationResult,
  type ClassifiedOfferEntry,
  type ClassifyReport,
  createMatchPolicy,
  type MatchPolicy,
  type OfferCategory,
  type OfferSignals,
  type PlatformPaginationStat,
  type ProductMatchProjection,
  type ProductSignals,
  type ScoredCandidate,
  type TaobaoBackfillProductInput,
} from './matching.types';
import {
  applyPriceGuard,
  decide,
  extractProductSignals,
  isMbCrossboneX3Product,
  isSpecialProductSignals,
  parseOfferSignals,
  rankCandidates,
} from './offer-matcher';

const PRODUCT_POOL_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_PREFIX = 'products:search:';
const DEFAULT_TAOBAO_BACKFILL_DELAY_MS = 250;
const MAX_BACKFILL_KEYWORD_LENGTH = 100;
const BACKFILL_SCALE_TOKEN_REGEX = /(?<!\d)1\s*[/／]\s*(?:144|100|60|72|48|12)(?!\d)/g;
const BACKFILL_SERIAL_PREFIX_REGEX = /(?:^|\s)#\d{1,3}(?=\s|$)/g;
const BACKFILL_PG_SERIAL_REGEX = /(?<=\bPG\s+)PG\d{2}(?=\s|$)/gi;
const BACKFILL_BOX_SET_REGEX = /(?:端盒|整盒|整端)/;
const BACKFILL_BOX_SET_VERBOSE_PREFIX_REGEX = /^THE\s+MONSTERS\s+/i;
const BACKFILL_BOX_SET_VERBOSE_SUFFIX_REGEX = /(?:搪胶(?:脸|毛绒)?|毛绒)(?:系列)?盲盒$/;
const BACKFILL_EXCESS_PUNCTUATION_REGEX =
  /[【】[\]［］()（）<>＜＞《》“”‘’"&＆|｜、，,；;：:！!？?·•—–~～/／\\]+/g;
const BACKFILL_EDGE_HYPHEN_START_REGEX = /(?:^|\s)-+(?=[^\s-])/g;
const BACKFILL_EDGE_HYPHEN_END_REGEX = /(?<=[^\s-])-(?=\s|$)/g;
const BACKFILL_OVERLONG_COMPLEX_MODEL_CODE_REGEX =
  /(?<![A-Z0-9])(?:ZGMF-X42S-REVOULTION|RX-0\[N\]|[A-Z]{2,5}-[A-Z0-9]{2,}\/[A-Z0-9-]{2,}|[A-Z]{2,5}-[A-Z0-9]{6,}\/[A-Z0-9-]+)(?![A-Z0-9])/gi;
const BACKFILL_PLAIN_CHASSIS_MODEL_CODE_REGEX =
  /(?<![A-Z0-9-/])(?:ZGMF-X\d{2}[A-Z]?|XXXG-00W0|XXXG-01W|MSN-0[246]S?|GN-00[12]|GNT-0000|GAT-X105|MBF-P0[123]|MBF-02|OZ-00MS2?B?|OZ-13MS|RX-178|RX-93|RX-0|MSZ-006|MS-06F|MSM-07|ORB-01)(?![A-Z0-9-/])/gi;
const BACKFILL_CROSSBONE_CHASSIS_CODE_REGEX = /(?<![A-Z0-9-/])XM-X([0-3])(?![A-Z0-9-/])/gi;
const BACKFILL_SERIES_LINE_REGEX =
  /(?:(?<![A-Z0-9])(?:METAL\s*BUILD|METAL\s*ROBOT魂|METAL\s*COMPOSITE|GFFMC|ROBOT魂|PG\s*UNLEASHED|PGU|MGEX|MGSD|HGCE|HGUC|HGAC|HGAW|RG|PG|MG|HG|EG|FM|SD|SHF|FRS|MB)(?![A-Z0-9])|超合金魂|MR魂)/i;
const BACKFILL_SERIES_LINE_GLOBAL_REGEX =
  /(?:(?<![A-Z0-9])(?:METAL\s*BUILD|METAL\s*ROBOT魂|METAL\s*COMPOSITE|GFFMC|ROBOT魂|PG\s*UNLEASHED|PGU|MGEX|MGSD|HGCE|HGUC|HGAC|HGAW|RG|PG|MG|HG|EG|FM|SD|SHF|FRS|MB)(?![A-Z0-9])|超合金魂|MR魂)/gi;
const BACKFILL_GENERIC_EDITION_FOR_MS_CHECK_REGEX =
  /(?:钛电镀版?|机械光泽注塑版?|光泽注塑版?|特殊涂层版?|特别涂层版?|电镀质感|珍珠电镀|珍珠色版?|电镀版?|金属色版?|实色透明版?|机械透明版?|彩色透明版?|透明配色版?|透明版?|彩透版?|限定版?|特别版?|纪念版?|联名版?|普通版?|豪华版?|海外版?|实战配色|动画配色|出厂配色|配色版?|涂装版?|涂层版?|三红|未启动模式|装甲未启动模式|特效件套装|武器套装|配件套装|扩展套装|改造套装|套装|配件|部件|扩展包)/g;
const MAX_COMPACT_BACKFILL_KEYWORD_LENGTH = 30;
const BACKFILL_ENGLISH_EDITION_ZH_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bTITANIUM\s*FINISH\b/gi, '钛电镀'],
  [/\bMETALLIC\s*GLOSS\s*INJECTION\b/gi, '机械光泽注塑'],
  [/\bBANDE\s*DESSINEE(?:\s*VER\.?)?/gi, 'BD'],
  [/\bTRANS-?AM(?:\s*MODE)?\b/gi, '三红'],
  [/\bEXTRA\s*FINI?SH(?:\s*VER\.?)?(?:版)?/gi, '电镀'],
  [/\bCLEAR\s*COLOR(?:\s*VER\.?)?/gi, '彩透'],
  [/\bCLEAR\s*VER\.?/gi, '彩透'],
];
const BACKFILL_CHINESE_EDITION_ORAL_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<![A-Z0-9-])X-(\d{1,2})(?![A-Z0-9-])/gi, 'X$1'],
  [/彩色透明(?:\s*Ver\.?(?![A-Z0-9.])|版)?/gi, '彩透'],
  [
    /(珍珠电镀|珍珠色|电镀质感|电镀|特殊涂层|特别涂层|金属色|机械光泽注塑|光泽注塑|透明|真实配色|出厂配色|动画配色|真实比例|中国红)\s*Ver\.?(?![A-Z0-9.])/gi,
    '$1',
  ],
];
const BACKFILL_MB_KEYWORD_ORAL_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  // 179 (#34-#37 & #21): 消除二次重复 METAL BUILD、剥离冷门副线前缀与长尾英文副标、去噪音短词与消重名（三端同步）
  [/(?<=\S)\s+METAL\s+BUILD(?=\s|$)/gi, ''],
  [/\bDRAGON\s+SCALE\b/gi, ''],
  [/\bEX\s+PROJECT\b/gi, ''],
  [/兰斯洛特[·\s]+阿尔比昂/g, '兰斯洛特 阿尔比昂'],
  [/贝尔拜恩[\s/]+维尔宾(?:\s+那之国近卫骑士团长式样)?/g, '贝尔拜恩'],
  [/EVA零号机[\s/]+零号机/gi, 'EVA零号机'],
  [/强袭自由高达\s+光之翼配件套装\s+Re[\s:]*PACKAGE/gi, '强袭自由 光之翼'],
  [/\bRe\s*:\s*PACKAGE\b/gi, 'RePACKAGE'],
  [/\bI\.W\.S\.P\.?\s*配件包/gi, 'IWSP 配件包'],
  [/\bI\.W\.S\.P\.?/gi, 'IWSP'],
  [/\bAlternative\s+Strike\b/gi, ''],
  [/\bSTORE\s+LIMITED(?:\s+EDITION)?\b/gi, ''],
  [/10周年\s+三红\s+RAISER\s+Full\s+Particle/gi, '10周年 三红 00R'],
  [/\bFull\s+Particle\b/gi, ''],
  [/\bPROJECT\s+ASTRAY\b/gi, ''],
  [/异端高达红色机\s+Red\s+Dragonics/gi, '红异端 红龙'],
  [/\bRed\s+Dragonics\b/gi, '红龙'],
  [/异端高达红色机\s+Ddraig头部配件套装/gi, '红异端 头部配件'],
  [/\bDdraig\b/gi, ''],
  [/\bthe\s+spear\s+Another\s+color\b/gi, ''],
  [/\bver\.?\s*J(?=\s|$)/gi, ''],
  [/自由高达\s+CONCEPT\s+2\s+SNOW\s+SPARKLE(?:\s+Ver\.?)?/gi, '自由高达 雪耀'],
  [/\bSNOW\s+SPARKLE(?:\s+Ver\.?)?/gi, '雪耀'],
  [/(?<!海牛\s*)超级米加火箭筒发射器/g, '海牛 米加粒子炮'],
  [/GN马甲\s+TYPE-K(?:\s+配件套装)?/gi, 'GN装甲 TYPE-K'],
  [/命运高达\s+SOUL\s+RED(?:\s+Ver\.?)?/gi, '命运高达 魂红'],
  [/\bSOUL\s+RED(?:\s+Ver\.?)?/gi, '魂红'],
  [/异端高达蓝色机\s+限定版?/g, '蓝异端 限定'],
  [/(\d{2})周年(?:纪念)?版/g, '$1周年'],
  [/\bGNT-0000\s+00\s+QAN\s*T\b/gi, '量子型00'],
  [/\bARX-7\s+Arbalest\s+Ver\.?\s*IV\b/gi, 'ARX-7 强弩'],
  [/\bINFINITY\s+Ver\.?(?=\s|$)/gi, ''],
  [/F-?91高达\s+Chronicle\s+White(?:\s+Ver\.?)?\s+MSV\s+扩充武装/gi, 'F91 白色编年史'],
  [/异端高达金色机\s*天\s*蜜娜/g, '金异端 天蜜娜'],
  [/异端高达金色机天米娜\s+天空的皇女(?:\s*ver\.?)?/gi, '金异端 天空皇女'],
  [/异端高达红色机用飞行背包/g, '红异端 飞行背包'],
  [/异端高达蓝色机(?=\s|$)/g, '蓝异端'],
  [/00高达七剑型G/gi, '00高达七剑G'],
  [/翔翼型强袭高达/g, '空装强袭高达'],
  [/光翼套装(?=\s|$)/g, '光翼'],
  [/命运高达\s+FULL\s+PACKAGE/g, '命运高达 光翼套装'],
  // 170 (#17 & #18) + 172 (D): MB 长尾修饰词精简与纯英文/书面词中文化（三端同步）
  [/\bTAMASHII(?:\s+NATIONS?)?\b/gi, ''],
  [/(?:\b20\d{2}\s*)?会场限定/g, ''],
  [/\bO{1,2}\s+Raiser\s+GN\s+Sword\s+III\b/gi, '00R GN剑3'],
  [/\b00\s+Gundam\s+三红\s+Raiser\b/gi, '三红 00R'],
  [/\b(?:00|OO)\s+Raiser(?:高达)?\s+海老川配色/gi, '00R 海老川配色'],
  [/\b(?:00|OO)\s+Raiser(?:高达)?(?=\s|$)/gi, '00R'],
  [/新标识(?:\s*Ver\.?)?/gi, ''],
  [/\bEXIA\b/gi, '能天使'],
  [/能天使高达\s+三红/g, '三红 能天使'],
  [/雪崩型(?=能天使)/g, '雪崩'],
  [/\bRepair\s+(?:I{1,3}|IV|[1-4])\b/gi, ''],
  [/\bREVIVAL版?/gi, ''],
  [/武器追加版/g, ''],
  [/突进型装备/g, ''],
  [/EVA专用武装套装/gi, 'EVA 武器包'],
  [/命运高达\s+海涅专用机/g, '命运高达 海涅'],
  [/命运高达\s+Full\s+Package/g, '命运高达 光翼'],
  [/命运高达用光之翼\s*Option\s*Set/gi, '命运高达 光翼'],
  [/异端高达红色机用配件\s+POWERED\s+RED\s+150菊一文字/gi, '红异端 猩猩臂'],
  [/战术复合兵装\s*IIL\s+虎彻\s+配件包/gi, '战术复合兵装'],
  [/高达F-?91\s+MSV\s+配件包\s*SET/gi, 'F91 MSV 配件包'],
  [/GN剑II爆裂步枪/gi, 'GN剑II'],
  [/\bANNIVERSARY(?:\s+EDITION)?\b/gi, ''],
  [/正义女神高达F\s+GN\s+HEAVY\s+WEAPON\s+SET/gi, '正义女神F'],
  [/正义女神高达F型用雪崩装备/g, '正义女神 雪崩'],
  [/强袭自由高达\s+SOUL\s+BLUE(?:\s+Ver\.?)?/gi, '强袭自由 魂蓝'],
  [/\bSOUL\s+BLUE(?:\s+Ver\.?)?/gi, '魂蓝'],
  [/\bGUNBURRELL\s+STRIKER\b/gi, '炮筒强袭'],
  [/\bM9\s+卡恩兹巴克\s+Ver\.?\s*IV\b/gi, 'M9 卡恩兹巴克'],
  [/正义女神\s+GN\s+HIGH\s+MEGA\s+LAUNCHE(?:R)?/gi, '正义女神'],
  [/强袭高达[·\s]+王者之剑装备/g, '王者之剑'],
  [/飞行背包配件套装(?=\s|$)/g, '强袭 飞行背包'],
  [/正义女神高达用高机动实验装备/g, '正义女神 高机动'],
  [/异端高达蓝色机二型R/gi, '蓝异端 2R'],
  [/\bAQM[\s/]E-X03\s+炮战强袭高达\s+炮战型装备/gi, '强袭 炮装'],
  [/\bAQM[\s/]E-X02\s+剑装强袭高达\s+剑装备/gi, '强袭 剑装'],
  [/\b(\d{2})th\b/gi, '$1周年'],
  [/能天使高达\s+10周年/g, '能天使 10周年'],
  [/(?<![A-Z0-9])Ver\.?(?=\s|$)/gi, ''],
];
const KEYWORD_ROMAN_NUMERAL_MAP: Readonly<Record<string, string>> = {
  Ⅰ: 'I',
  Ⅱ: 'II',
  Ⅲ: 'III',
  Ⅳ: 'IV',
  Ⅴ: 'V',
  ⅰ: 'i',
  ⅱ: 'ii',
  ⅲ: 'iii',
  ⅳ: 'iv',
  ⅴ: 'v',
};
const KEYWORD_CORE_PARENTHETICAL_REGEX =
  /(?:泰坦斯|提坦斯|奥古|(?<![A-Z0-9])GEP(?![A-Z0-9])|赛博配色|星夜涂装|偏光涂层|钛电镀|特殊涂层|透明配色|实色透明|彩透|电镀|涂装|配色|涂层|透明|TRANS-?AM|(?<![A-Z0-9])NT\s*VER|(?<![A-Z0-9])NARRATIVE|剧场版|夜间战斗|最终决战|大鹫|双翼状浮游炮|英格拉姆|Keroro|第[1-6一二三四五六]形态|FULL\s*PACKAGE|DEVISE|动画配色|出厂配色|VER\.|式样|样式|周年|明镜止水|拼凑型|限定)/i;
const KEYWORD_NOISE_PARENTHETICAL_REGEX =
  /^(?:单盒|端盒.*|整盒.*|整端.*|普通版|初版|再版|再贩|PB限定|网络限定版?|仅括号.*|含外甲.*|\d+只|1\s*[/／]\s*\d+|TM)$/i;
const KEYWORD_COMPOUND_MODEL_CODE_REGEX =
  /(?<![A-Z0-9])[A-Z]{2,5}(?:[-/][A-Z0-9]+)+\s*[+＋]\s*[A-Z]{2,5}(?:[-/][A-Z0-9]+)+(?:[×xX]\d+)?(?![A-Z0-9])/gi;
const KEYWORD_STANDALONE_COMBO_MODEL_CODE_REGEX =
  /(?<![A-Z0-9])[A-Z]{2,5}(?:[-/][A-Z0-9]+){1,3}(?![A-Z0-9])/g;
const KEYWORD_PRESERVED_COMBO_CODES: ReadonlySet<string> = new Set(['TRANS-AM', 'MK-II', 'MK-2']);

function normalizeKeywordSpecialChars(text: string): string {
  let result = text
    .replace(/[“”‘’"]/g, '')
    .replace(/\u2027/g, ' ')
    .replace(/武裝/g, '武装')
    .replace(/裝備/g, '装备')
    .replace(/裝/g, '装')
    .replace(/機動/g, '机动')
    .replace(/戰士/g, '战士')
    .replace(/鋼彈/g, '高达')
    .replace(/(?<=[\u4e00-\u9fa5])\.(?=[\u4e00-\u9fa5])/g, ' ')
    .replace(/RX-93-?[νΝ]-?2/gi, 'RX-93-v2')
    .replace(/Hi-?[νΝ](?=高达|敢达|$|\s|[（(【[])/gi, '海牛')
    .replace(/[νΝ]/g, '牛')
    .replace(/[ⅠⅡⅢⅣⅤⅰⅱⅲⅳⅴ]/g, (ch) => KEYWORD_ROMAN_NUMERAL_MAP[ch] ?? ch);

  for (const [pattern, replacement] of BACKFILL_ENGLISH_EDITION_ZH_REPLACEMENTS) {
    result = result.replace(pattern, ` ${replacement} `);
  }
  return result;
}

function hasBackfillSeriesAndRecognizableChineseMsName(
  fullText: string,
  candidateWithoutCode: string,
): boolean {
  if (!BACKFILL_SERIES_LINE_REGEX.test(fullText)) {
    return false;
  }
  const remaining = candidateWithoutCode
    .replace(BACKFILL_SERIES_LINE_GLOBAL_REGEX, ' ')
    .replace(BACKFILL_GENERIC_EDITION_FOR_MS_CHECK_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!remaining) {
    return false;
  }
  if (
    /[\u4e00-\u9fa5](?:高|敢)达/.test(remaining) ||
    /(?<![A-Z0-9])[A-Z0-9]{1,4}(?:高|敢)达/i.test(remaining) ||
    /(?:高|敢)达\s*MK-?(?:II|2|III|3)(?![A-Z0-9])/i.test(remaining)
  ) {
    return true;
  }
  const nonGenericCjkCount = (remaining.replace(/(?:高|敢)达/g, '').match(/[\u4e00-\u9fa5]/g) ?? [])
    .length;
  return nonGenericCjkCount >= 2;
}

function compactOverlongBackfillKeyword(text: string): string {
  let work = text.replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of BACKFILL_CHINESE_EDITION_ORAL_REPLACEMENTS) {
    work = work.replace(pattern, replacement);
  }
  work = work.replace(/\s+/g, ' ').trim();
  if (/^METAL\s+BUILD\b/i.test(work)) {
    for (const [pattern, replacement] of BACKFILL_MB_KEYWORD_ORAL_REPLACEMENTS) {
      work = work.replace(pattern, replacement);
    }
    work = work.replace(/\s+/g, ' ').trim();
  }

  const cjkCount = (work.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  if (cjkCount >= 4) {
    work = work
      .replace(BACKFILL_OVERLONG_COMPLEX_MODEL_CODE_REGEX, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const candidateWithoutPlainCode = work
    .replace(BACKFILL_PLAIN_CHASSIS_MODEL_CODE_REGEX, ' ')
    .replace(BACKFILL_CROSSBONE_CHASSIS_CODE_REGEX, (match, unit: string) =>
      new RegExp(`(?<![A-Z0-9-])X${unit}(?![A-Z0-9])`, 'i').test(work) ? ' ' : match,
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (
    candidateWithoutPlainCode !== work &&
    hasBackfillSeriesAndRecognizableChineseMsName(work, candidateWithoutPlainCode)
  ) {
    work = candidateWithoutPlainCode;
  }

  if (work.length <= MAX_COMPACT_BACKFILL_KEYWORD_LENGTH || cjkCount < 4) {
    return work;
  }

  work = work
    .replace(/(?<!\bbilibili\s)(?<![A-Z0-9])VER\.(?=\s|$)/gi, ' ')
    .replace(/(?<![A-Z0-9])EDITION(?=\s|$)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (work.length <= MAX_COMPACT_BACKFILL_KEYWORD_LENGTH) {
    return work;
  }

  if (/Ver\.?TWC|发光不可动/i.test(work)) {
    work = work
      .replace(/毁灭模式/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return work;
}

function processParenthesesForKeyword(text: string): string {
  let work = text;
  let prev: string;
  do {
    prev = work;
    work = work
      .replace(/（[^（）]*[（(][^（）()]*[）)][^（）]*）/g, ' ')
      .replace(/\([^()]*[（(][^（）()]*[）)][^()]*\)/g, ' ');
  } while (work !== prev);

  const outerLower = work
    .replace(/（[^（）]*）/g, ' ')
    .replace(/\([^()]*\)/g, ' ')
    .toLowerCase();

  return work.replace(
    /（([^（）]*)）|\(([^()]*)\)/g,
    (_match, zhInner: string | undefined, enInner: string | undefined) => {
      const inner = (zhInner ?? enInner ?? '').trim();
      if (!inner || KEYWORD_NOISE_PARENTHETICAL_REGEX.test(inner)) {
        return ' ';
      }
      if (outerLower.includes(inner.toLowerCase())) {
        return ' ';
      }
      if (KEYWORD_CORE_PARENTHETICAL_REGEX.test(inner)) {
        return ` ${inner} `;
      }
      return ' ';
    },
  );
}

function simplifyComboKeyword(text: string): string {
  if (!/[+＋]/.test(text)) {
    return text;
  }
  const hasCompoundCode = KEYWORD_COMPOUND_MODEL_CODE_REGEX.test(text);
  KEYWORD_COMPOUND_MODEL_CODE_REGEX.lastIndex = 0;
  const standaloneCodes = (text.match(KEYWORD_STANDALONE_COMBO_MODEL_CODE_REGEX) ?? []).filter(
    (code) => !KEYWORD_PRESERVED_COMBO_CODES.has(code.toUpperCase()),
  );
  const cjkCount = (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;

  let simplified = text;
  if (hasCompoundCode || (standaloneCodes.length >= 2 && cjkCount >= 4)) {
    simplified = simplified.replace(KEYWORD_COMPOUND_MODEL_CODE_REGEX, ' ');
    simplified = simplified.replace(KEYWORD_STANDALONE_COMBO_MODEL_CODE_REGEX, (token) =>
      KEYWORD_PRESERVED_COMBO_CODES.has(token.toUpperCase()) ? token : ' ',
    );
  }
  simplified = simplified
    .replace(/\s*[+＋]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return simplified.length >= 4
    ? simplified
    : text
        .replace(/\s*[+＋]\s*/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function hasValidTaobaoCopyCode(jumpType?: string | null, jumpPayload?: string | null): boolean {
  if (jumpType !== JumpType.COPY_CODE || typeof jumpPayload !== 'string') {
    return false;
  }
  const trimmed = jumpPayload.trim();
  return Boolean(trimmed) && !/^\d+$/.test(trimmed);
}

/**
 * 判断一条淘宝平台报价是否属于受污染/非推广链接记录：
 * - 非有效淘口令（非 COPY_CODE、空白或裸数字 ID）且 jumpPayload 无法通过 extractTaobaoPromotionUrl 校验
 */
export function isPollutedTaobaoListing(listing: {
  jumpType?: string | null;
  jumpPayload?: string | null;
}): boolean {
  if (hasValidTaobaoCopyCode(listing.jumpType, listing.jumpPayload)) {
    return false;
  }
  return extractTaobaoPromotionUrl(listing.jumpPayload) === undefined;
}

/**
 * 为淘宝定向回填派生简洁、确定性的搜索关键词：
 * - 规范化 ν → 牛、全角罗马数字 Ⅱ → II，保留括号内核心区分词（如泰坦斯、GEP、星夜涂装版等），剥离噪声括号与比例词
 * - 针对超长“双型号 +”组合套装精简冗余型号与 + 拼接
 * - 若原始名称含端盒/整盒/整端语义且清洗后丢失，则在精简后的核心词末尾追加「端盒」
 * - 清洗结果为空时安全回退至去空白后的 product.name（若仍为空则回退 modelCode / series / brand / id）
 */
export function deriveTaobaoBackfillKeyword(product: TaobaoBackfillProductInput): string {
  const rawName = typeof product.name === 'string' ? product.name.trim() : '';
  const isBoxSet = BACKFILL_BOX_SET_REGEX.test(rawName);
  const cleanedName = rawName
    ? compactOverlongBackfillKeyword(
        simplifyComboKeyword(
          processParenthesesForKeyword(
            normalizeKeywordSpecialChars(rawName).replace(
              BACKFILL_OVERLONG_COMPLEX_MODEL_CODE_REGEX,
              (match) => ((rawName.match(/[\u4e00-\u9fa5]/g) ?? []).length >= 4 ? ' ' : match),
            ),
          )
            .replace(BACKFILL_SCALE_TOKEN_REGEX, ' ')
            .replace(BACKFILL_SERIAL_PREFIX_REGEX, ' ')
            .replace(/\s+/g, ' ')
            .replace(BACKFILL_PG_SERIAL_REGEX, ' ')
            .trim(),
        )
          .replace(BACKFILL_EXCESS_PUNCTUATION_REGEX, ' ')
          .replace(BACKFILL_EDGE_HYPHEN_START_REGEX, ' ')
          .replace(BACKFILL_EDGE_HYPHEN_END_REGEX, ' ')
          .replace(/(?:^|\s)[-_.]+(?=\s|$)/g, ' ')
          .replace(/\.{2,}/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      )
    : '';

  let keywordFromName = cleanedName;
  if (cleanedName && isBoxSet && !BACKFILL_BOX_SET_REGEX.test(cleanedName)) {
    const relaxedBoxSetBase = cleanedName
      .replace(BACKFILL_BOX_SET_VERBOSE_PREFIX_REGEX, '')
      .replace(BACKFILL_BOX_SET_VERBOSE_SUFFIX_REGEX, '')
      .replace(/\s+/g, ' ')
      .trim();
    const boxSetBase = relaxedBoxSetBase.length >= 2 ? relaxedBoxSetBase : cleanedName;
    keywordFromName = `${boxSetBase} 端盒`;
  }

  const fallbackCandidates = [
    rawName,
    typeof product.modelCode === 'string' ? product.modelCode.trim() : '',
    typeof product.series === 'string' ? product.series.trim() : '',
    typeof product.brand?.nameZh === 'string' ? product.brand.nameZh.trim() : '',
    typeof product.brand?.name === 'string' ? product.brand.name.trim() : '',
    typeof product.id === 'string' ? product.id.trim() : '',
  ];

  const chosen =
    keywordFromName || fallbackCandidates.find((candidate) => candidate.length > 0) || '';
  return chosen.slice(0, MAX_BACKFILL_KEYWORD_LENGTH).trim();
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 判断商品封面图 URL 是否为空或占位图
 */
export function isPlaceholderCoverUrl(url: string | null | undefined): boolean {
  if (!url) {
    return true;
  }
  const trimmed = url.trim();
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

export interface ClassifyBatchOptions {
  now?: Date;
  dryRun?: boolean;
  allowRebind?: boolean;
  writeSnapshots?: boolean;
  manualLockedKeys?: ReadonlySet<string>;
  policyOverrides?: Partial<MatchPolicy>;
  filterOptions?: OfferFilterOptions;
  limitByPlatform?: Partial<Record<PlatformCode, number>>;
  /** 目标商品 ID（启用 targetValidPerPlatform 时必填） */
  targetProductId?: string;
  /** 每平台目标有效命中数（1..50；设置后启用按平台动态翻页早停） */
  targetValidPerPlatform?: number;
  /** 每平台最大翻页数（1..5，默认 3） */
  maxPages?: number;
  /** 连续无新增有效目标命中的早停阈值（1..3，默认 1） */
  emptyPageStop?: number;
  /** 单平台累计上游原始条目上限（1..200，默认 maxPages * 单页条数） */
  maxRawPerPlatform?: number;
  /** 同平台翻页间隔毫秒数（0..10000，默认 1000） */
  pageDelayMs?: number;
  /** 是否扣除库内现有在售目标报价数补齐差额（默认 false） */
  topUpExisting?: boolean;
  /** 可注入休眠函数（便于离线单测验证翻页节流） */
  sleep?: (ms: number) => Promise<void>;
}

const DISCOVER_PAGINATION_PLATFORMS: readonly PlatformCode[] = [
  PlatformCode.TAOBAO,
  PlatformCode.PINDUODUO,
];

function validateBoundedIntOption(
  value: number | undefined,
  min: number,
  max: number,
  fieldName: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    throw new BadRequestException(`${fieldName} 必须为 ${min} 到 ${max} 之间的整数`);
  }
  return value;
}

function resolvePlatformPageSize(
  platform: PlatformCode,
  defaultLimit: number,
  limitByPlatform?: Partial<Record<PlatformCode, number>>,
): number {
  const override = limitByPlatform?.[platform];
  const candidate = override !== undefined ? override : defaultLimit;
  if (!Number.isFinite(candidate)) {
    return Math.max(0, Math.floor(defaultLimit));
  }
  return Math.max(0, Math.floor(candidate));
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

interface ExistingListingRecord {
  id: string;
  productId: string;
  platform: string;
  externalItemId: string;
  shopName?: string | null;
  title?: string | null;
  jumpType?: string | null;
  jumpPayload?: string | null;
  lastSyncedAt?: Date | string | null;
  updatedAt?: Date | string | null;
}

/**
 * 构造淘宝同商品回退去重指纹（仅在 shopName 与 title 均非空时生效，避免无店名报价误合并）
 */
export function buildTaobaoFallbackDedupeKey(
  productId: string,
  shopName?: string | null,
  title?: string | null,
): string | null {
  if (!productId || typeof shopName !== 'string' || typeof title !== 'string') {
    return null;
  }
  const shopKey = normalizeOfferTitle(shopName).toLowerCase();
  const titleKey = normalizeOfferTitle(title)
    .toLowerCase()
    .replace(/[\s【】[\]()（）\-—_·.,，。!！?？/\\|]+/g, '');
  if (!shopKey || !titleKey) {
    return null;
  }
  return JSON.stringify([PlatformCode.TAOBAO, productId, shopKey, titleKey]);
}

function toTimestampMs(value?: Date | string | null): number {
  if (!value) {
    return 0;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function isBetterCanonicalListing(
  candidate: ExistingListingRecord,
  current: ExistingListingRecord,
): boolean {
  const candidateSynced = toTimestampMs(candidate.lastSyncedAt);
  const currentSynced = toTimestampMs(current.lastSyncedAt);
  if (candidateSynced !== currentSynced) {
    return candidateSynced > currentSynced;
  }
  const candidateHasPromo = extractTaobaoPromotionUrl(candidate.jumpPayload) !== undefined ? 1 : 0;
  const currentHasPromo = extractTaobaoPromotionUrl(current.jumpPayload) !== undefined ? 1 : 0;
  if (candidateHasPromo !== currentHasPromo) {
    return candidateHasPromo > currentHasPromo;
  }
  return toTimestampMs(candidate.updatedAt) > toTimestampMs(current.updatedAt);
}

function shouldKeepExistingTaobaoJumpOnUpdate(
  existing: Pick<ExistingListingRecord, 'jumpType' | 'jumpPayload'>,
  incoming: Pick<NormalizedOffer, 'jumpType' | 'jumpPayload'>,
): boolean {
  const existingHasPromo = extractTaobaoPromotionUrl(existing.jumpPayload) !== undefined;
  const existingHasValidCopyCode = hasValidTaobaoCopyCode(existing.jumpType, existing.jumpPayload);

  if (!existingHasPromo && !existingHasValidCopyCode) {
    return false;
  }

  const incomingHasPromo = extractTaobaoPromotionUrl(incoming.jumpPayload) !== undefined;
  if (incomingHasPromo) {
    return false;
  }
  if (hasValidTaobaoCopyCode(incoming.jumpType, incoming.jumpPayload)) {
    return false;
  }
  return true;
}

function isPrismaUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * 内存索引：支持精确 (platform, externalItemId)、淘宝稳定后缀、淘宝同商品店铺+标题回退去重
 */
class ExistingListingIndex {
  private readonly byExactKey = new Map<string, ExistingListingRecord>();
  private readonly byTaobaoProductStable = new Map<string, ExistingListingRecord>();
  private readonly byTaobaoGlobalStable = new Map<string, ExistingListingRecord>();
  private readonly byTaobaoFallback = new Map<string, ExistingListingRecord>();

  add(row: ExistingListingRecord): void {
    const exactKey = `${row.platform}:${row.externalItemId}`;
    this.byExactKey.set(exactKey, row);

    if (row.platform === PlatformCode.TAOBAO) {
      const stableId = extractTaobaoStableItemId(row.externalItemId);
      if (stableId) {
        const prodKey = `${row.productId}:${stableId}`;
        const prevProd = this.byTaobaoProductStable.get(prodKey);
        if (!prevProd || prevProd.id === row.id || isBetterCanonicalListing(row, prevProd)) {
          this.byTaobaoProductStable.set(prodKey, row);
        }
        if (isTaobaoDynamicItemId(row.externalItemId)) {
          const prevGlobal = this.byTaobaoGlobalStable.get(stableId);
          if (
            !prevGlobal ||
            prevGlobal.id === row.id ||
            isBetterCanonicalListing(row, prevGlobal)
          ) {
            this.byTaobaoGlobalStable.set(stableId, row);
          }
        }
      }

      const fallbackKey = buildTaobaoFallbackDedupeKey(row.productId, row.shopName, row.title);
      if (fallbackKey) {
        const prevFallback = this.byTaobaoFallback.get(fallbackKey);
        if (
          !prevFallback ||
          prevFallback.id === row.id ||
          isBetterCanonicalListing(row, prevFallback)
        ) {
          this.byTaobaoFallback.set(fallbackKey, row);
        }
      }
    }
  }

  findMatch(offer: NormalizedOffer, matchedProductId: string): ExistingListingRecord | undefined {
    const exactKey = `${offer.platform}:${offer.externalItemId}`;
    const exact = this.byExactKey.get(exactKey);
    if (exact) {
      return exact;
    }

    if (offer.platform !== PlatformCode.TAOBAO) {
      return undefined;
    }

    const stableId = extractTaobaoStableItemId(offer.externalItemId);
    if (stableId) {
      const sameProduct = this.byTaobaoProductStable.get(`${matchedProductId}:${stableId}`);
      if (sameProduct) {
        return sameProduct;
      }
      if (isTaobaoDynamicItemId(offer.externalItemId)) {
        const crossProduct = this.byTaobaoGlobalStable.get(stableId);
        if (crossProduct) {
          return crossProduct;
        }
      }
    }

    const fallbackKey = buildTaobaoFallbackDedupeKey(matchedProductId, offer.shopName, offer.title);
    if (fallbackKey) {
      return this.byTaobaoFallback.get(fallbackKey);
    }

    return undefined;
  }

  hasOtherRowWithExternalId(platform: string, externalItemId: string, ownId: string): boolean {
    const existing = this.byExactKey.get(`${platform}:${externalItemId}`);
    return Boolean(existing && existing.id !== ownId);
  }

  replaceRow(previous: ExistingListingRecord, updated: ExistingListingRecord): void {
    const oldExactKey = `${previous.platform}:${previous.externalItemId}`;
    if (this.byExactKey.get(oldExactKey)?.id === previous.id) {
      this.byExactKey.delete(oldExactKey);
    }
    this.add(updated);
  }
}

/**
 * L4 服务层：批量将外部平台报价自动归类并安全落库到 PlatformListing / PriceSnapshot
 */
@Injectable()
export class OfferClassifyService {
  private readonly logger = new Logger(OfferClassifyService.name);
  private cachedPool: { loadedAtMs: number; signals: ProductSignals[] } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly adaptersService: AdaptersService,
  ) {}

  /** 显式失效标准商品信号缓存（ToyProduct 变更后调用） */
  invalidateProductCache(): void {
    this.cachedPool = null;
  }

  private async loadProductSignals(nowMs: number): Promise<ProductSignals[]> {
    if (this.cachedPool && nowMs - this.cachedPool.loadedAtMs < PRODUCT_POOL_CACHE_TTL_MS) {
      return this.cachedPool.signals;
    }

    const rows = await this.prisma.toyProduct.findMany({
      select: {
        id: true,
        name: true,
        aliases: true,
        category: true,
        series: true,
        modelCode: true,
        barcode: true,
        officialPriceCents: true,
        brand: {
          select: {
            name: true,
            nameZh: true,
          },
        },
      },
    });

    const signals = rows.map((row) => extractProductSignals(row as ProductMatchProjection));
    this.cachedPool = { loadedAtMs: nowMs, signals };
    return signals;
  }

  /**
   * 按关键词检索各平台并立即进行自动归类（附带按平台可观测统计 byPlatform；
   * 传入 targetValidPerPlatform 时启用按平台独立动态分页与有效目标早停）
   */
  async discoverAndClassify(
    keyword: string,
    limitPerPlatform = 5,
    options: ClassifyBatchOptions = {},
  ): Promise<ClassifyReport> {
    if (options.targetValidPerPlatform !== undefined) {
      return this.discoverAndClassifyPaginated(keyword, limitPerPlatform, options);
    }

    const searchOptions = options.limitByPlatform
      ? { limitByPlatform: options.limitByPlatform }
      : undefined;

    if (typeof this.adaptersService.searchAllRawWithStats === 'function') {
      const { offers, byPlatform } = await this.adaptersService.searchAllRawWithStats(
        keyword,
        limitPerPlatform,
        searchOptions,
      );
      const report = await this.classifyOffers(offers, options);
      return {
        ...report,
        byPlatform,
      };
    }

    const offers = searchOptions
      ? await this.adaptersService.searchAllRaw(keyword, limitPerPlatform, searchOptions)
      : await this.adaptersService.searchAllRaw(keyword, limitPerPlatform);
    return this.classifyOffers(offers, options);
  }

  private async countExistingInStockByPlatform(
    targetProductId: string,
    platforms: readonly PlatformCode[],
  ): Promise<Map<PlatformCode, number>> {
    const counts = new Map<PlatformCode, number>();
    for (const platform of platforms) {
      counts.set(platform, 0);
    }

    if (typeof this.prisma.platformListing.count === 'function') {
      const perPlatform = await Promise.all(
        platforms.map((platform) =>
          this.prisma.platformListing.count({
            where: {
              productId: targetProductId,
              platform,
              inStock: true,
            },
          }),
        ),
      );
      platforms.forEach((platform, idx) => {
        const value = perPlatform[idx];
        counts.set(platform, Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0);
      });
      return counts;
    }

    const rows = await this.prisma.platformListing.findMany({
      where: {
        productId: targetProductId,
        inStock: true,
      },
      select: {
        productId: true,
        platform: true,
        inStock: true,
      },
    });
    for (const row of rows) {
      const record = row as { productId?: string; platform?: string; inStock?: boolean };
      if (record.productId && record.productId !== targetProductId) {
        continue;
      }
      if (record.inStock === false) {
        continue;
      }
      const platform = record.platform as PlatformCode | undefined;
      if (platform && counts.has(platform)) {
        counts.set(platform, (counts.get(platform) ?? 0) + 1);
      }
    }
    return counts;
  }

  private async fetchPlatformPageForPagination(
    platform: PlatformCode,
    keyword: string,
    limit: number,
    searchOptions: AdapterSearchOptions,
  ): Promise<AdapterSearchResult> {
    if (typeof this.adaptersService.searchPlatformRawWithStats === 'function') {
      return this.adaptersService.searchPlatformRawWithStats(
        platform,
        keyword,
        limit,
        searchOptions,
      );
    }
    const adapter =
      typeof this.adaptersService.getAdapter === 'function'
        ? this.adaptersService.getAdapter(platform)
        : undefined;
    if (!adapter || !adapter.isConfigured) {
      return {
        offers: [],
        stat: {
          platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'NOT_CONFIGURED',
        },
      };
    }
    if (typeof adapter.searchByKeywordWithMeta === 'function') {
      return adapter.searchByKeywordWithMeta(keyword, limit, searchOptions);
    }
    const offers = await adapter.searchByKeyword(keyword, limit, searchOptions);
    return {
      offers,
      stat: {
        platform,
        status: 'ok',
        rawCount: offers.length,
        upstreamRawCount: offers.length,
        durationMs: 0,
        retryCount: 0,
      },
    };
  }

  private async discoverAndClassifyPaginated(
    keyword: string,
    limitPerPlatform: number,
    options: ClassifyBatchOptions,
  ): Promise<ClassifyReport> {
    const targetProductId =
      typeof options.targetProductId === 'string' ? options.targetProductId.trim() : '';
    if (!targetProductId) {
      throw new BadRequestException(
        '指定 targetValidPerPlatform 动态分页时必须提供非空 targetProductId',
      );
    }

    const targetValidPerPlatform = validateBoundedIntOption(
      options.targetValidPerPlatform,
      1,
      50,
      'targetValidPerPlatform',
    )!;
    const maxPages =
      validateBoundedIntOption(options.maxPages, 1, 5, 'maxPages') ?? DEFAULT_PAGINATION_MAX_PAGES;
    const emptyPageStop =
      validateBoundedIntOption(options.emptyPageStop, 1, 3, 'emptyPageStop') ??
      DEFAULT_PAGINATION_EMPTY_PAGE_STOP;
    const maxRawPerPlatform = validateBoundedIntOption(
      options.maxRawPerPlatform,
      1,
      200,
      'maxRawPerPlatform',
    );
    const pageDelayMs =
      validateBoundedIntOption(options.pageDelayMs, 0, 10_000, 'pageDelayMs') ??
      DEFAULT_PAGINATION_PAGE_DELAY_MS;
    const topUpExisting = options.topUpExisting === true;
    const sleep = options.sleep ?? defaultSleep;

    const now = options.now ?? new Date();
    const policy = createMatchPolicy(options.policyOverrides);
    const pool = await this.loadProductSignals(now.getTime());
    const productById = new Map<string, ProductSignals>(pool.map((p) => [p.productId, p]));
    const categoryCounts = new Map<OfferCategory, number>();
    for (const product of pool) {
      categoryCounts.set(product.category, (categoryCounts.get(product.category) ?? 0) + 1);
    }
    const historicalMedians = await this.loadHistoricalMedians([targetProductId]);
    const existingCountsByPlatform = topUpExisting
      ? await this.countExistingInStockByPlatform(targetProductId, DISCOVER_PAGINATION_PLATFORMS)
      : new Map<PlatformCode, number>();
    const targetProduct = productById.get(targetProductId);
    const isTargetOfficialLed = Boolean(
      targetProduct?.category === 'GUNDAM' &&
      targetProduct.gundam?.isPureExpansion &&
      targetProduct.gundam.variantKey === 'LED_UNIT',
    );
    const effectiveFilterOptions: OfferFilterOptions | undefined = isTargetOfficialLed
      ? { ...options.filterOptions, allowOfficialLedContext: true }
      : options.filterOptions;

    const evalContext = {
      targetProductId,
      productPool: pool,
      productById,
      categoryCounts,
      historicalMedianByProduct: historicalMedians.overall,
      historicalMedianByProductPlatform: historicalMedians.byPlatform,
      policy,
      filterOptions: effectiveFilterOptions,
    };

    // 各平台独立并行翻页：淘宝早停不影响拼多多，反之亦然
    const platformResults = await Promise.all(
      DISCOVER_PAGINATION_PLATFORMS.map((platform) => {
        const pageSize = resolvePlatformPageSize(
          platform,
          limitPerPlatform,
          options.limitByPlatform,
        );
        return paginateSinglePlatform({
          platform,
          keyword,
          pageSize,
          targetValidPerPlatform,
          maxPages,
          emptyPageStop,
          maxRawPerPlatform,
          pageDelayMs,
          topUpExisting,
          existingTargetCount: existingCountsByPlatform.get(platform) ?? 0,
          evalContext,
          fetchPage: (p, kw, lim, searchOpts) =>
            this.fetchPlatformPageForPagination(p, kw, lim, searchOpts),
          sleep,
        });
      }),
    );

    const combinedOffers: NormalizedOffer[] = [];
    const byPlatform: Partial<Record<PlatformCode, PlatformSearchStat>> = {};
    const paginationByPlatform: Partial<Record<PlatformCode, PlatformPaginationStat>> = {};

    for (const result of platformResults) {
      combinedOffers.push(...result.offers);
      byPlatform[result.stat.platform] = result.stat;
      paginationByPlatform[result.pagination.platform] = result.pagination;
    }

    // 所有平台翻页结束后对合并去重池统一执行一次权威分类与落库，确保跨平台价格中位数一致且无重复写库
    const report = await this.classifyOffers(combinedOffers, {
      ...options,
      ...(effectiveFilterOptions ? { filterOptions: effectiveFilterOptions } : {}),
    });

    const finalValidByPlatform = new Map<PlatformCode, number>();
    for (const entry of report.matched) {
      if (entry.classification.productId === targetProductId) {
        const platform = entry.offer.platform;
        finalValidByPlatform.set(platform, (finalValidByPlatform.get(platform) ?? 0) + 1);
      }
    }

    for (const platform of DISCOVER_PAGINATION_PLATFORMS) {
      const stat = paginationByPlatform[platform];
      if (stat) {
        paginationByPlatform[platform] = {
          ...stat,
          newValidTargetCount: finalValidByPlatform.get(platform) ?? 0,
        };
      }
    }

    return {
      ...report,
      byPlatform,
      paginationByPlatform,
    };
  }

  /**
   * 盘点并按商品分页定向回填受污染的淘宝非推广链接报价（严格跳过拼多多，默认 dryRun=true）
   */
  async backfillTaobaoPromo(
    options: BackfillTaobaoPromoOptions = {},
  ): Promise<BackfillTaobaoPromoReport> {
    const auditOnly = options.auditOnly === true;
    const dryRun = options.dryRun !== false;
    const maxProducts =
      typeof options.maxProducts === 'number' && Number.isFinite(options.maxProducts)
        ? Math.min(30, Math.max(1, Math.trunc(options.maxProducts)))
        : 10;
    const offset =
      typeof options.offset === 'number' && Number.isFinite(options.offset)
        ? Math.min(1000, Math.max(0, Math.trunc(options.offset)))
        : 0;
    const taobaoLimit =
      typeof options.taobaoLimit === 'number' && Number.isFinite(options.taobaoLimit)
        ? Math.min(30, Math.max(1, Math.trunc(options.taobaoLimit)))
        : 15;
    const writeSnapshots = options.writeSnapshots === true;
    const delayMs =
      typeof options.delayMs === 'number' && Number.isFinite(options.delayMs)
        ? Math.max(0, Math.trunc(options.delayMs))
        : DEFAULT_TAOBAO_BACKFILL_DELAY_MS;
    const sleep = options.sleep ?? defaultSleep;

    const normalizedProductIds =
      options.productIds !== undefined
        ? Array.from(
            new Set(
              options.productIds
                .map((id) => (typeof id === 'string' ? id.trim() : ''))
                .filter((id) => id.length > 0),
            ),
          )
        : undefined;

    const taobaoListings =
      normalizedProductIds && normalizedProductIds.length === 0
        ? []
        : await this.prisma.platformListing.findMany({
            where: {
              platform: PlatformCode.TAOBAO,
              ...(normalizedProductIds ? { productId: { in: normalizedProductIds } } : {}),
            },
            select: {
              id: true,
              productId: true,
              jumpType: true,
              jumpPayload: true,
            },
          });

    const affectedByProduct = new Map<string, string[]>();
    let totalAffectedListings = 0;
    for (const row of taobaoListings) {
      if (!isPollutedTaobaoListing(row)) {
        continue;
      }
      totalAffectedListings += 1;
      const ids = affectedByProduct.get(row.productId);
      if (ids) {
        ids.push(row.id);
      } else {
        affectedByProduct.set(row.productId, [row.id]);
      }
    }

    const sortedProductIds = Array.from(affectedByProduct.keys()).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const totalAffectedProducts = sortedProductIds.length;
    const selectedProductIds = sortedProductIds.slice(offset, offset + maxProducts);
    const remainingProducts = Math.max(
      0,
      totalAffectedProducts - (offset + selectedProductIds.length),
    );
    const nextOffset = remainingProducts > 0 ? offset + selectedProductIds.length : undefined;

    const productRows =
      selectedProductIds.length > 0
        ? await this.prisma.toyProduct.findMany({
            where: { id: { in: selectedProductIds } },
            select: {
              id: true,
              name: true,
              series: true,
              modelCode: true,
              brand: {
                select: {
                  name: true,
                  nameZh: true,
                },
              },
            },
          })
        : [];
    const productById = new Map(productRows.map((row) => [row.id, row]));

    const items: BackfillTaobaoPromoItem[] = [];
    let totalRepairedListings = 0;

    if (auditOnly) {
      for (const productId of selectedProductIds) {
        const affectedListingIds = affectedByProduct.get(productId) ?? [];
        const product = productById.get(productId);
        const productName = product?.name ?? productId;
        const searchKeyword = deriveTaobaoBackfillKeyword(
          product ?? { id: productId, name: productName },
        );
        items.push({
          productId,
          productName,
          searchKeyword,
          affectedListingCount: affectedListingIds.length,
          matchedCount: 0,
          persistedCount: 0,
          repairedCount: 0,
          remainingAffectedListingCount: affectedListingIds.length,
          taobaoStatus: 'skipped',
        });
      }

      return {
        auditOnly: true,
        dryRun,
        totalAffectedListings,
        totalAffectedProducts,
        processedProducts: 0,
        remainingProducts,
        ...(nextOffset !== undefined ? { nextOffset } : {}),
        ...(!dryRun ? { totalRepairedListings: 0 } : {}),
        items,
      };
    }

    for (let index = 0; index < selectedProductIds.length; index += 1) {
      if (index > 0 && delayMs > 0) {
        await sleep(delayMs);
      }

      const productId = selectedProductIds[index];
      const affectedListingIds = affectedByProduct.get(productId) ?? [];
      const product = productById.get(productId);
      const productName = product?.name ?? productId;
      const searchKeyword = deriveTaobaoBackfillKeyword(
        product ?? { id: productId, name: productName },
      );

      if (!searchKeyword) {
        items.push({
          productId,
          productName,
          searchKeyword: '',
          affectedListingCount: affectedListingIds.length,
          matchedCount: 0,
          persistedCount: 0,
          repairedCount: 0,
          remainingAffectedListingCount: affectedListingIds.length,
          taobaoStatus: 'skipped',
          warning: 'EMPTY_KEYWORD',
        });
        continue;
      }

      try {
        const report = await this.discoverAndClassify(searchKeyword, taobaoLimit, {
          dryRun,
          allowRebind: false,
          writeSnapshots,
          limitByPlatform: {
            [PlatformCode.TAOBAO]: taobaoLimit,
            [PlatformCode.PINDUODUO]: 0,
          },
        });

        const taobaoStat = report.byPlatform?.[PlatformCode.TAOBAO];
        const taobaoStatus = taobaoStat?.status ?? 'ok';

        let warning: string | undefined;
        if (taobaoStat && taobaoStat.status !== 'ok') {
          const code = taobaoStat.errorCode?.trim();
          const msg = taobaoStat.errorMessage
            ? sanitizeErrorSummary(taobaoStat.errorMessage)
            : undefined;
          warning =
            code && msg ? `[${code}] ${msg}` : (code ?? msg ?? `taobao_${taobaoStat.status}`);
        } else if (report.warnings.length > 0) {
          warning = report.warnings
            .slice(0, 3)
            .map((entry) => sanitizeErrorSummary(entry))
            .join('; ');
        }

        let repairedCount = 0;
        if (!dryRun && affectedListingIds.length > 0) {
          const refreshedRows = await this.prisma.platformListing.findMany({
            where: {
              id: { in: affectedListingIds },
              platform: PlatformCode.TAOBAO,
            },
            select: {
              id: true,
              jumpType: true,
              jumpPayload: true,
            },
          });
          for (const refreshed of refreshedRows) {
            if (!isPollutedTaobaoListing(refreshed)) {
              repairedCount += 1;
            }
          }
          totalRepairedListings += repairedCount;
        }

        items.push({
          productId,
          productName,
          searchKeyword,
          affectedListingCount: affectedListingIds.length,
          matchedCount: report.matched.length,
          persistedCount: report.persistedCount,
          repairedCount,
          remainingAffectedListingCount: Math.max(0, affectedListingIds.length - repairedCount),
          taobaoStatus,
          ...(warning ? { warning } : {}),
        });
      } catch (error) {
        const safeError = sanitizeErrorSummary(error);
        this.logger.warn(`淘宝推广链接定向回填失败 productId=${productId}: ${safeError}`);
        items.push({
          productId,
          productName,
          searchKeyword,
          affectedListingCount: affectedListingIds.length,
          matchedCount: 0,
          persistedCount: 0,
          repairedCount: 0,
          remainingAffectedListingCount: affectedListingIds.length,
          taobaoStatus: 'error',
          warning: safeError,
        });
      }
    }

    return {
      auditOnly: false,
      dryRun,
      totalAffectedListings,
      totalAffectedProducts,
      processedProducts: selectedProductIds.length,
      remainingProducts,
      ...(nextOffset !== undefined ? { nextOffset } : {}),
      ...(!dryRun ? { totalRepairedListings } : {}),
      items,
    };
  }

  /**
   * 对一批外部报价执行 L0 过滤 → L1-L3 纯函数匹配 → L4 价格校验与幂等持久化
   */
  async classifyOffers(
    offers: NormalizedOffer[],
    options: ClassifyBatchOptions = {},
  ): Promise<ClassifyReport> {
    if (offers.length === 0) {
      return {
        totalInput: 0,
        matched: [],
        ambiguous: [],
        unmatched: [],
        rejected: [],
        persistedCount: 0,
        snapshotsUpserted: 0,
        coversUpdated: 0,
        warnings: [],
      };
    }

    const now = options.now ?? new Date();
    const policy = createMatchPolicy(options.policyOverrides);
    const pool = await this.loadProductSignals(now.getTime());
    const productById = new Map<string, ProductSignals>(pool.map((p) => [p.productId, p]));
    const targetProduct = options.targetProductId
      ? productById.get(options.targetProductId.trim())
      : undefined;
    const isTargetOfficialLed = Boolean(
      targetProduct?.category === 'GUNDAM' &&
      targetProduct.gundam?.isPureExpansion &&
      targetProduct.gundam.variantKey === 'LED_UNIT',
    );
    const effectiveFilterOptions: OfferFilterOptions | undefined = isTargetOfficialLed
      ? { ...options.filterOptions, allowOfficialLedContext: true }
      : options.filterOptions;
    const filtered = filterAndDedupeOffers(offers, effectiveFilterOptions);

    interface PreparedOffer {
      offer: NormalizedOffer;
      offerKey: string;
      cnyPriceCents: number;
      signals: OfferSignals;
      ranked: readonly ScoredCandidate[];
      categoryCount: number;
      x3BaseExemption?: boolean;
    }

    const prepared: PreparedOffer[] = [];
    const finalRejected: RejectedOffer[] = [];
    const candidateProductIds = new Set<string>();
    const batchPricesByProduct = new Map<string, number[]>();
    const batchPricesByProductPlatform = new Map<string, number[]>();
    const categoryCounts = new Map<OfferCategory, number>();
    for (const product of pool) {
      categoryCounts.set(product.category, (categoryCounts.get(product.category) ?? 0) + 1);
    }

    const keptDedupeKeys = new Set<string>(
      filtered.kept.map((offer) => buildOfferDedupeKey(offer)),
    );
    const x3BaseExemptByDedupeKey = new Map<
      string,
      {
        offer: NormalizedOffer;
        offerKey: string;
        cnyPriceCents: number;
        signals: OfferSignals;
        ranked: readonly ScoredCandidate[];
        categoryCount: number;
      }
    >();

    for (const rej of filtered.rejected) {
      if (rej.reason !== 'accessory:base') {
        finalRejected.push(rej);
        continue;
      }
      let cnyPriceCents: number;
      try {
        cnyPriceCents = convertToCnyCents(
          rej.offer.originalPriceAmount,
          rej.offer.currency as CurrencyCode,
        );
      } catch {
        finalRejected.push(rej);
        continue;
      }
      if (
        !isMbCrossboneX3BaseExemptionCandidate(
          rej.offer.title,
          cnyPriceCents,
          effectiveFilterOptions,
        )
      ) {
        finalRejected.push(rej);
        continue;
      }
      const offerKey = `${rej.offer.platform}:${rej.offer.externalItemId}`;
      const signals = parseOfferSignals(rej.offer.title);
      const categoryCount = categoryCounts.get(signals.category) ?? 0;
      const ranked = rankCandidates(signals, pool, policy);
      const prePriceDecision = decide(offerKey, signals, ranked, 'ok', policy, categoryCount);
      const matchedProduct =
        prePriceDecision.confidence === 'MATCHED' && prePriceDecision.productId
          ? productById.get(prePriceDecision.productId)
          : undefined;
      if (!isMbCrossboneX3Product(matchedProduct)) {
        finalRejected.push(rej);
        continue;
      }
      const dedupeKey = buildOfferDedupeKey(rej.offer);
      if (keptDedupeKeys.has(dedupeKey)) {
        finalRejected.push({ offer: rej.offer, reason: 'duplicate_higher_price' });
        continue;
      }
      const existingExempt = x3BaseExemptByDedupeKey.get(dedupeKey);
      if (!existingExempt) {
        x3BaseExemptByDedupeKey.set(dedupeKey, {
          offer: rej.offer,
          offerKey,
          cnyPriceCents,
          signals,
          ranked,
          categoryCount,
        });
      } else if (cnyPriceCents < existingExempt.cnyPriceCents) {
        finalRejected.push({ offer: existingExempt.offer, reason: 'duplicate_higher_price' });
        x3BaseExemptByDedupeKey.set(dedupeKey, {
          offer: rej.offer,
          offerKey,
          cnyPriceCents,
          signals,
          ranked,
          categoryCount,
        });
      } else {
        finalRejected.push({ offer: rej.offer, reason: 'duplicate_higher_price' });
      }
    }

    const recordPreMatchedPrice = (
      productId: string,
      platform: PlatformCode,
      cnyPriceCents: number,
    ): void => {
      candidateProductIds.add(productId);
      const preProduct = productById.get(productId);
      const preStaticPriceGuard = preProduct
        ? applyPriceGuard(
            cnyPriceCents,
            preProduct.officialPriceCents,
            null,
            isSpecialProductSignals(preProduct),
            policy,
            preProduct,
          )
        : 'ok';
      if (preStaticPriceGuard === 'ok') {
        const list = batchPricesByProduct.get(productId) ?? [];
        list.push(cnyPriceCents);
        batchPricesByProduct.set(productId, list);
        const platformKey = `${productId}::${platform}`;
        const platformList = batchPricesByProductPlatform.get(platformKey) ?? [];
        platformList.push(cnyPriceCents);
        batchPricesByProductPlatform.set(platformKey, platformList);
      }
    };

    for (const offer of filtered.kept) {
      const cnyPriceCents = convertToCnyCents(
        offer.originalPriceAmount,
        offer.currency as CurrencyCode,
      );
      const offerKey = `${offer.platform}:${offer.externalItemId}`;
      const signals = parseOfferSignals(offer.title);
      const categoryCount = categoryCounts.get(signals.category) ?? 0;
      const ranked = rankCandidates(signals, pool, policy);
      const prePriceDecision = decide(offerKey, signals, ranked, 'ok', policy, categoryCount);

      if (prePriceDecision.confidence === 'MATCHED' && prePriceDecision.productId) {
        recordPreMatchedPrice(prePriceDecision.productId, offer.platform, cnyPriceCents);
      }
      prepared.push({
        offer,
        offerKey,
        cnyPriceCents,
        signals,
        ranked,
        categoryCount,
      });
    }

    for (const exemptItem of x3BaseExemptByDedupeKey.values()) {
      const topId = exemptItem.ranked[0]?.productId;
      if (topId) {
        recordPreMatchedPrice(topId, exemptItem.offer.platform, exemptItem.cnyPriceCents);
      }
      prepared.push({
        ...exemptItem,
        x3BaseExemption: true,
      });
    }

    const effectiveKeptOffers = prepared.map((item) => item.offer);
    const historicalMedians = await this.loadHistoricalMedians(Array.from(candidateProductIds));
    const existingListings = options.dryRun
      ? new ExistingListingIndex()
      : await this.loadExistingListings(effectiveKeptOffers, Array.from(candidateProductIds));

    const matched: ClassifiedOfferEntry[] = [];
    const ambiguous: ClassifiedOfferEntry[] = [];
    const unmatched: ClassifiedOfferEntry[] = [];
    const warnings: string[] = [];

    let persistedCount = 0;
    const coverCandidateByProduct = new Map<string, string>();
    const lowestSnapshotByKey = new Map<
      string,
      { productId: string; platform: PlatformCode; cnyPriceCents: number }
    >();

    for (const item of prepared) {
      const topId = item.ranked[0]?.productId;
      const topProduct = topId ? productById.get(topId) : undefined;
      const platformKey = topId ? `${topId}::${item.offer.platform}` : '';
      const samePlatformHistorical = topId
        ? (historicalMedians.byPlatform.get(platformKey) ?? null)
        : null;
      const samePlatformBatchPrices = topId
        ? (batchPricesByProductPlatform.get(platformKey) ?? [])
        : [];
      const samePlatformBatch =
        samePlatformBatchPrices.length >= 2 ? computeMedian(samePlatformBatchPrices) : null;
      const samePlatformMedian = samePlatformHistorical ?? samePlatformBatch;

      const overallHistorical = topId ? (historicalMedians.overall.get(topId) ?? null) : null;
      const overallBatch =
        topId && (batchPricesByProduct.get(topId)?.length ?? 0) >= 3
          ? computeMedian(batchPricesByProduct.get(topId) ?? [])
          : null;
      const crossPlatformMedian = overallHistorical ?? overallBatch;

      const effectiveMedian = samePlatformMedian ?? crossPlatformMedian;
      const isCrossPlatformMedian = samePlatformMedian === null && crossPlatformMedian !== null;
      const isBatchMedian =
        samePlatformMedian !== null
          ? samePlatformHistorical === null
          : crossPlatformMedian !== null && overallHistorical === null;

      const priceGuard = topProduct
        ? applyPriceGuard(
            item.cnyPriceCents,
            topProduct.officialPriceCents,
            effectiveMedian,
            isSpecialProductSignals(topProduct),
            policy,
            topProduct,
            isCrossPlatformMedian,
            isBatchMedian,
          )
        : 'ok';

      const classification: ClassificationResult = decide(
        item.offerKey,
        item.signals,
        item.ranked,
        priceGuard,
        policy,
        item.categoryCount,
      );

      if (
        item.x3BaseExemption &&
        (classification.confidence !== 'MATCHED' ||
          !classification.productId ||
          !isMbCrossboneX3Product(productById.get(classification.productId)))
      ) {
        finalRejected.push({ offer: item.offer, reason: 'accessory:base' });
        continue;
      }

      if (classification.confidence === 'UNMATCHED') {
        unmatched.push({ offer: item.offer, cnyPriceCents: item.cnyPriceCents, classification });
        continue;
      }

      if (classification.confidence === 'AMBIGUOUS' || !classification.productId) {
        ambiguous.push({ offer: item.offer, cnyPriceCents: item.cnyPriceCents, classification });
        continue;
      }

      if (options.dryRun) {
        matched.push({
          offer: item.offer,
          cnyPriceCents: item.cnyPriceCents,
          classification,
          action: 'dry_run',
        });
        continue;
      }

      const existing = existingListings.findMatch(item.offer, classification.productId);
      const taobaoStableId =
        item.offer.platform === PlatformCode.TAOBAO
          ? extractTaobaoStableItemId(item.offer.externalItemId)
          : '';
      const isManualLocked = Boolean(
        options.manualLockedKeys?.has(item.offerKey) ||
        (existing &&
          options.manualLockedKeys?.has(`${existing.platform}:${existing.externalItemId}`)) ||
        (taobaoStableId && options.manualLockedKeys?.has(`TAOBAO:${taobaoStableId}`)),
      );

      let effectiveProductId = classification.productId;
      let action: ClassifiedOfferEntry['action'] = existing ? 'updated' : 'created';
      let isCrossProductBlocked = false;

      if (existing && existing.productId !== classification.productId) {
        if (isManualLocked) {
          effectiveProductId = existing.productId;
          action = 'manual_binding_preserved';
          warnings.push(`manual_binding_preserved:${item.offerKey}`);
          isCrossProductBlocked = true;
        } else if (!options.allowRebind) {
          effectiveProductId = existing.productId;
          action = 'rebind_pending';
          warnings.push(
            `rebind_pending:${item.offerKey}:${existing.productId}->${classification.productId}`,
          );
          isCrossProductBlocked = true;
        } else {
          action = 'rebound';
        }
      } else if (existing && isManualLocked) {
        action = 'manual_binding_preserved';
      }

      if (isCrossProductBlocked) {
        matched.push({
          offer: item.offer,
          cnyPriceCents: item.cnyPriceCents,
          classification,
          action,
        });
        continue;
      }

      const preserveJump =
        Boolean(existing) &&
        item.offer.platform === PlatformCode.TAOBAO &&
        shouldKeepExistingTaobaoJumpOnUpdate(existing!, item.offer);

      if (
        existing &&
        existing.externalItemId !== item.offer.externalItemId &&
        typeof this.prisma.platformListing.update === 'function'
      ) {
        const canUpdateExternalItemId = !existingListings.hasOtherRowWithExternalId(
          item.offer.platform,
          item.offer.externalItemId,
          existing.id,
        );
        const baseUpdateData = {
          ...(action === 'rebound' ? { productId: effectiveProductId } : {}),
          title: item.offer.title,
          ...(item.offer.shopName ? { shopName: item.offer.shopName } : {}),
          condition: item.offer.condition,
          currency: item.offer.currency,
          originalPriceAmount: item.offer.originalPriceAmount,
          cnyPriceCents: item.cnyPriceCents,
          inStock: item.offer.inStock,
          ...(!preserveJump
            ? {
                jumpType: item.offer.jumpType,
                jumpPayload: item.offer.jumpPayload,
              }
            : {}),
          lastSyncedAt: now,
        };

        let persistedExternalItemId = existing.externalItemId;
        if (canUpdateExternalItemId) {
          try {
            await this.prisma.platformListing.update({
              where: { id: existing.id },
              data: {
                ...baseUpdateData,
                externalItemId: item.offer.externalItemId,
              },
            });
            persistedExternalItemId = item.offer.externalItemId;
          } catch (error) {
            if (!isPrismaUniqueConstraintError(error)) {
              throw error;
            }
            this.logger.warn(
              `淘宝报价更新 externalItemId 触发唯一约束冲突，保留原 externalItemId 原地更新 id=${existing.id}`,
            );
            await this.prisma.platformListing.update({
              where: { id: existing.id },
              data: baseUpdateData,
            });
          }
        } else {
          await this.prisma.platformListing.update({
            where: { id: existing.id },
            data: baseUpdateData,
          });
        }

        existingListings.replaceRow(existing, {
          ...existing,
          productId: effectiveProductId,
          externalItemId: persistedExternalItemId,
          title: item.offer.title,
          shopName: item.offer.shopName ?? existing.shopName,
          jumpType: preserveJump ? existing.jumpType : item.offer.jumpType,
          jumpPayload: preserveJump ? existing.jumpPayload : item.offer.jumpPayload,
          lastSyncedAt: now,
          updatedAt: now,
        });
      } else {
        const persistedRow = await this.prisma.platformListing.upsert({
          where: {
            platform_externalItemId: {
              platform: item.offer.platform,
              externalItemId: item.offer.externalItemId,
            },
          },
          update: {
            ...(action === 'rebound' ? { productId: effectiveProductId } : {}),
            title: item.offer.title,
            ...(item.offer.shopName ? { shopName: item.offer.shopName } : {}),
            condition: item.offer.condition,
            currency: item.offer.currency,
            originalPriceAmount: item.offer.originalPriceAmount,
            cnyPriceCents: item.cnyPriceCents,
            inStock: item.offer.inStock,
            ...(!preserveJump
              ? {
                  jumpType: item.offer.jumpType,
                  jumpPayload: item.offer.jumpPayload,
                }
              : {}),
            lastSyncedAt: now,
          },
          create: {
            productId: effectiveProductId,
            platform: item.offer.platform,
            externalItemId: item.offer.externalItemId,
            title: item.offer.title,
            ...(item.offer.shopName ? { shopName: item.offer.shopName } : {}),
            condition: item.offer.condition,
            currency: item.offer.currency,
            originalPriceAmount: item.offer.originalPriceAmount,
            cnyPriceCents: item.cnyPriceCents,
            inStock: item.offer.inStock,
            jumpType: item.offer.jumpType,
            jumpPayload: item.offer.jumpPayload,
            lastSyncedAt: now,
          },
        });

        const persistedId =
          typeof (persistedRow as { id?: unknown } | null)?.id === 'string'
            ? (persistedRow as { id: string }).id
            : (existing?.id ?? `persisted:${item.offerKey}`);
        existingListings.add({
          id: persistedId,
          productId: effectiveProductId,
          platform: item.offer.platform,
          externalItemId: item.offer.externalItemId,
          title: item.offer.title,
          shopName: item.offer.shopName ?? existing?.shopName,
          jumpType: preserveJump ? existing?.jumpType : item.offer.jumpType,
          jumpPayload: preserveJump ? existing?.jumpPayload : item.offer.jumpPayload,
          lastSyncedAt: now,
          updatedAt: now,
        });
      }
      persistedCount += 1;

      if (action !== 'rebind_pending' && !coverCandidateByProduct.has(effectiveProductId)) {
        const candidateUrl = normalizeHttpImageUrl(item.offer.imageUrl);
        if (candidateUrl && !isPlaceholderCoverUrl(candidateUrl)) {
          coverCandidateByProduct.set(effectiveProductId, candidateUrl);
        }
      }

      if (options.writeSnapshots !== false && item.offer.inStock) {
        const snapKey = `${effectiveProductId}::${item.offer.platform}`;
        const prev = lowestSnapshotByKey.get(snapKey);
        if (!prev || item.cnyPriceCents < prev.cnyPriceCents) {
          lowestSnapshotByKey.set(snapKey, {
            productId: effectiveProductId,
            platform: item.offer.platform,
            cnyPriceCents: item.cnyPriceCents,
          });
        }
      }

      matched.push({
        offer: item.offer,
        cnyPriceCents: item.cnyPriceCents,
        classification,
        action,
      });
    }

    let snapshotsUpserted = 0;
    if (!options.dryRun && lowestSnapshotByKey.size > 0) {
      const { dateObj } = normalizeSnapshotDate(now);
      const persistSnapshots = async (
        db: Pick<PrismaService, 'priceSnapshot'>,
      ): Promise<number> => {
        let count = 0;
        for (const entry of lowestSnapshotByKey.values()) {
          const existingSnap = await db.priceSnapshot.findUnique({
            where: {
              productId_platform_snapshotDate: {
                productId: entry.productId,
                platform: entry.platform,
                snapshotDate: dateObj,
              },
            },
            select: { cnyPriceCents: true },
          });
          if (existingSnap && existingSnap.cnyPriceCents <= entry.cnyPriceCents) {
            continue;
          }

          await db.priceSnapshot.upsert({
            where: {
              productId_platform_snapshotDate: {
                productId: entry.productId,
                platform: entry.platform,
                snapshotDate: dateObj,
              },
            },
            update: { cnyPriceCents: entry.cnyPriceCents },
            create: {
              productId: entry.productId,
              platform: entry.platform,
              cnyPriceCents: entry.cnyPriceCents,
              snapshotDate: dateObj,
            },
          });
          count += 1;
        }
        return count;
      };

      snapshotsUpserted =
        typeof this.prisma.$transaction === 'function'
          ? await this.prisma.$transaction((tx) => persistSnapshots(tx))
          : await persistSnapshots(this.prisma);
    }

    let coversUpdated = 0;
    if (
      !options.dryRun &&
      coverCandidateByProduct.size > 0 &&
      typeof this.prisma.toyProduct?.update === 'function'
    ) {
      const candidateIds = Array.from(coverCandidateByProduct.keys());
      const productRows = await this.prisma.toyProduct.findMany({
        where: { id: { in: candidateIds } },
        select: { id: true, coverUrl: true },
      });
      for (const row of productRows) {
        if (!isPlaceholderCoverUrl(row.coverUrl)) {
          continue;
        }
        const candidateUrl = coverCandidateByProduct.get(row.id);
        if (!candidateUrl) {
          continue;
        }
        try {
          await this.prisma.toyProduct.update({
            where: { id: row.id },
            data: { coverUrl: candidateUrl },
          });
          coversUpdated += 1;
        } catch (error) {
          const message = sanitizeErrorSummary(error);
          this.logger.warn(`更新商品封面图失败 productId=${row.id}: ${message}`);
        }
      }
      if (coversUpdated > 0) {
        this.invalidateProductCache();
      }
    }

    if (persistedCount > 0 || snapshotsUpserted > 0 || coversUpdated > 0) {
      await this.redisService.delByPrefix(SEARCH_CACHE_PREFIX);
    }

    this.logger.log(
      `报价自动归类完成 total=${offers.length} matched=${matched.length} ambiguous=${ambiguous.length} unmatched=${unmatched.length} rejected=${finalRejected.length} persisted=${persistedCount} coversUpdated=${coversUpdated}`,
    );

    return {
      totalInput: offers.length,
      matched,
      ambiguous,
      unmatched,
      rejected: finalRejected,
      persistedCount,
      snapshotsUpserted,
      coversUpdated,
      warnings,
    };
  }

  private async loadHistoricalMedians(
    productIds: string[],
  ): Promise<{ overall: Map<string, number>; byPlatform: Map<string, number> }> {
    const overall = new Map<string, number>();
    const byPlatform = new Map<string, number>();
    if (productIds.length === 0) return { overall, byPlatform };

    const perProductSnapshots = await Promise.all(
      productIds.map((productId) =>
        this.prisma.priceSnapshot.findMany({
          where: { productId },
          select: { productId: true, platform: true, cnyPriceCents: true },
          orderBy: { snapshotDate: 'desc' },
          take: 60,
        }),
      ),
    );

    for (let i = 0; i < productIds.length; i += 1) {
      const productId = productIds[i];
      const rows = perProductSnapshots[i];
      const allPrices: number[] = [];
      const pricesByPlatform = new Map<string, number[]>();
      for (const snap of rows) {
        allPrices.push(snap.cnyPriceCents);
        const plat = (snap as { platform?: string }).platform;
        if (typeof plat === 'string' && plat.trim()) {
          const list = pricesByPlatform.get(plat) ?? [];
          list.push(snap.cnyPriceCents);
          pricesByPlatform.set(plat, list);
        }
      }
      const overallMedian = computeMedian(allPrices);
      if (overallMedian !== null) {
        overall.set(productId, overallMedian);
      }
      for (const [platform, prices] of pricesByPlatform.entries()) {
        const platMedian = computeMedian(prices);
        if (platMedian !== null) {
          byPlatform.set(`${productId}::${platform}`, platMedian);
        }
      }
    }
    return { overall, byPlatform };
  }

  private async loadExistingListings(
    offers: NormalizedOffer[],
    candidateProductIds: string[],
  ): Promise<ExistingListingIndex> {
    const index = new ExistingListingIndex();
    if (offers.length === 0) return index;

    const orConditions: Array<Record<string, unknown>> = offers.map((offer) => ({
      platform: offer.platform,
      externalItemId: offer.externalItemId,
    }));

    const hasTaobao = offers.some((offer) => offer.platform === PlatformCode.TAOBAO);
    if (hasTaobao) {
      if (candidateProductIds.length > 0) {
        orConditions.push({
          platform: PlatformCode.TAOBAO,
          productId: { in: candidateProductIds },
        });
      }

      const taobaoDynamicSuffixes = new Set<string>();
      for (const offer of offers) {
        if (offer.platform === PlatformCode.TAOBAO && isTaobaoDynamicItemId(offer.externalItemId)) {
          const stableId = extractTaobaoStableItemId(offer.externalItemId);
          if (stableId) {
            taobaoDynamicSuffixes.add(stableId);
          }
        }
      }
      for (const suffix of taobaoDynamicSuffixes) {
        orConditions.push({
          platform: PlatformCode.TAOBAO,
          externalItemId: { endsWith: `-${suffix}` },
        });
      }
    }

    const rows = await this.prisma.platformListing.findMany({
      where: {
        OR: orConditions,
      },
      select: {
        id: true,
        productId: true,
        platform: true,
        externalItemId: true,
        shopName: true,
        title: true,
        jumpType: true,
        jumpPayload: true,
        lastSyncedAt: true,
        updatedAt: true,
      },
    });

    for (const row of rows) {
      index.add(row as ExistingListingRecord);
    }
    return index;
  }
}
