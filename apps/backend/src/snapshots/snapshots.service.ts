import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JumpType, PlatformCode, type CurrencyCode } from '@toy-price/api-types';
import { convertToCnyCents } from '@toy-price/shared';
import { AdaptersService } from '../adapters/adapters.service';
import type { PlatformAdapter } from '../adapters/platform-adapter.interface';
import { extractTaobaoPromotionUrl } from '../adapters/taobao.adapter';
import { PriceAlertsService, type AlertEvaluationSummary } from '../alerts/price-alerts.service';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { parseBooleanEnv } from '../common/runtime-config.util';
import { normalizeSnapshotDate } from '../common/snapshot-date.util';
import { OfferClassifyService } from '../matching/offer-classify.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

export { normalizeSnapshotDate, sanitizeErrorSummary };

export const SNAPSHOTS_RUNTIME_OPTIONS = Symbol('SNAPSHOTS_RUNTIME_OPTIONS');

const DEFAULT_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_DISCOVER_LIMIT_PER_PLATFORM = 5;
const MAX_DISCOVER_LIMIT_PER_PLATFORM = 50;
const MAX_DISCOVER_KEYWORD_LENGTH = 100;
const DEFAULT_PLATFORM_FAILURE_ALERT_THRESHOLD = 3;
const DEFAULT_RUN_FAILURE_RATE_ALERT_THRESHOLD = 0.5;
const HOUR_MS = 60 * 60 * 1000;
export const DEFAULT_SYNC_TIER_HOT_INTERVAL_HOURS = 6;
export const DEFAULT_SYNC_TIER_WARM_INTERVAL_HOURS = 24;
export const DEFAULT_SYNC_TIER_COLD_INTERVAL_HOURS = 72;
export const DEFAULT_SYNC_BATCH_MAX_PRODUCTS = 50;
export const DEFAULT_SYNC_PDD_TIERS: readonly SyncTier[] = ['HOT', 'WARM'];
export const DEFAULT_LISTING_NOT_FOUND_OFFLINE_THRESHOLD = 2;
const MAX_LISTING_NOT_FOUND_OFFLINE_THRESHOLD = 10;
const LISTING_NOT_FOUND_REDIS_PREFIX = 'snapshots:listing:not_found:';
const LISTING_NOT_FOUND_COUNTER_TTL_SECONDS = 14 * 24 * 60 * 60;
const LISTING_NOT_FOUND_COUNTER_TTL_MS = LISTING_NOT_FOUND_COUNTER_TTL_SECONDS * 1000;
const MAX_IN_MEMORY_NOT_FOUND_STREAKS = 10_000;
const MAX_SYNC_TIER_HOT_INTERVAL_HOURS = 168;
const MAX_SYNC_TIER_WARM_INTERVAL_HOURS = 336;
const MAX_SYNC_TIER_COLD_INTERVAL_HOURS = 720;
const MAX_SYNC_BATCH_MAX_PRODUCTS = 500;
const SYNC_TIER_ORDER: readonly SyncTier[] = ['HOT', 'WARM', 'COLD'];
const SYNC_TIER_PRIORITY: Record<SyncTier, number> = {
  HOT: 0,
  WARM: 1,
  COLD: 2,
};
const SNAPSHOT_LOCK_KEY = 'snapshots:sync:lock';
const SNAPSHOT_LOCK_TTL_SECONDS = 300;
const DEFAULT_SNAPSHOT_LOCK_RENEW_INTERVAL_MS = Math.max(
  10_000,
  Math.floor((SNAPSHOT_LOCK_TTL_SECONDS * 1000) / 3),
);
const DEFAULT_SYNC_ERROR_COOLDOWN_BASE_MS = 15 * 60 * 1000;
const MAX_SYNC_ERROR_COOLDOWN_MS = 6 * HOUR_MS;
const SEARCH_CACHE_PREFIX = 'products:search:';
const DISCOVER_SCALE_TOKEN_REGEX = /(?<!\d)1\s*[/／]\s*(?:144|100|60|72|48|12)(?!\d)/g;
const DISCOVER_SERIAL_PREFIX_REGEX = /(?:^|\s)#\d{1,3}(?=\s|$)/g;
const DISCOVER_PG_SERIAL_REGEX = /(?<=\bPG\s+)PG\d{2}(?=\s|$)/gi;
const DISCOVER_BRACKET_AMP_REGEX = /[[\]［］<>＜＞《》【】（）()“”‘’"&＆]+/g;
const DISCOVER_EDGE_HYPHEN_START_REGEX = /(?:^|\s)-+(?=[^\s-])/g;
const DISCOVER_EDGE_HYPHEN_END_REGEX = /(?<=[^\s-])-(?=\s|$)/g;
const DISCOVER_OVERLONG_COMPLEX_MODEL_CODE_REGEX =
  /(?<![A-Z0-9])(?:ZGMF-X42S-REVOULTION|RX-0\[N\]|[A-Z]{2,5}-[A-Z0-9]{2,}\/[A-Z0-9-]{2,}|[A-Z]{2,5}-[A-Z0-9]{6,}\/[A-Z0-9-]+)(?![A-Z0-9])/gi;
const DISCOVER_PLAIN_CHASSIS_MODEL_CODE_REGEX =
  /(?<![A-Z0-9-/])(?:ZGMF-X\d{2}[A-Z]?|XXXG-00W0|XXXG-01W|MSN-0[246]S?|GN-00[12]|GNT-0000|GAT-X105|MBF-P0[123]|MBF-02|OZ-00MS2?B?|OZ-13MS|RX-178|RX-93|RX-0|MSZ-006|MS-06F|MSM-07|ORB-01)(?![A-Z0-9-/])/gi;
const DISCOVER_CROSSBONE_CHASSIS_CODE_REGEX = /(?<![A-Z0-9-/])XM-X([0-3])(?![A-Z0-9-/])/gi;
const DISCOVER_SERIES_LINE_REGEX =
  /(?:(?<![A-Z0-9])(?:METAL\s*BUILD|METAL\s*ROBOT魂|METAL\s*COMPOSITE|GFFMC|ROBOT魂|PG\s*UNLEASHED|PGU|MGEX|MGSD|HGCE|HGUC|HGAC|HGAW|RG|PG|MG|HG|EG|FM|SD|SHF|FRS|MB)(?![A-Z0-9])|超合金魂|MR魂)/i;
const DISCOVER_SERIES_LINE_GLOBAL_REGEX =
  /(?:(?<![A-Z0-9])(?:METAL\s*BUILD|METAL\s*ROBOT魂|METAL\s*COMPOSITE|GFFMC|ROBOT魂|PG\s*UNLEASHED|PGU|MGEX|MGSD|HGCE|HGUC|HGAC|HGAW|RG|PG|MG|HG|EG|FM|SD|SHF|FRS|MB)(?![A-Z0-9])|超合金魂|MR魂)/gi;
const DISCOVER_GENERIC_EDITION_FOR_MS_CHECK_REGEX =
  /(?:钛电镀版?|机械光泽注塑版?|光泽注塑版?|特殊涂层版?|特别涂层版?|电镀质感|珍珠电镀|珍珠色版?|电镀版?|金属色版?|实色透明版?|机械透明版?|彩色透明版?|透明配色版?|透明版?|彩透版?|限定版?|特别版?|纪念版?|联名版?|普通版?|豪华版?|海外版?|实战配色|动画配色|出厂配色|配色版?|涂装版?|涂层版?|三红|未启动模式|装甲未启动模式|特效件套装|武器套装|配件套装|扩展套装|改造套装|套装|配件|部件|扩展包)/g;
const MAX_COMPACT_DISCOVER_KEYWORD_LENGTH = 30;
const DISCOVER_ENGLISH_EDITION_ZH_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bTITANIUM\s*FINISH\b/gi, '钛电镀'],
  [/\bMETALLIC\s*GLOSS\s*INJECTION\b/gi, '机械光泽注塑'],
  [/\bBANDE\s*DESSINEE(?:\s*VER\.?)?/gi, 'BD'],
  [/\bTRANS-?AM(?:\s*MODE)?\b/gi, '三红'],
  [/\bEXTRA\s*FINI?SH(?:\s*VER\.?)?(?:版)?/gi, '电镀'],
  [/\bCLEAR\s*COLOR(?:\s*VER\.?)?/gi, '彩透'],
  [/\bCLEAR\s*VER\.?/gi, '彩透'],
];
const DISCOVER_CHINESE_EDITION_ORAL_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<![A-Z0-9-])X-(\d{1,2})(?![A-Z0-9-])/gi, 'X$1'],
  [/彩色透明(?:\s*Ver\.?(?![A-Z0-9.])|版)?/gi, '彩透'],
  [
    /(珍珠电镀|珍珠色|电镀质感|电镀|特殊涂层|特别涂层|金属色|机械光泽注塑|光泽注塑|透明|真实配色|出厂配色|动画配色|真实比例|中国红)\s*Ver\.?(?![A-Z0-9.])/gi,
    '$1',
  ],
];
const DISCOVER_MB_KEYWORD_ORAL_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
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
const BOX_SET_KEYWORD_REGEX = /(?:端盒|整盒|整端)/;
const BOX_SET_VERBOSE_PREFIX_REGEX = /^THE\s+MONSTERS\s+/i;
const BOX_SET_VERBOSE_SUFFIX_REGEX = /(?:搪胶(?:脸|毛绒)?|毛绒)(?:系列)?盲盒$/;
const DISCOVER_ROMAN_NUMERAL_MAP: Readonly<Record<string, string>> = {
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
const DISCOVER_CORE_PARENTHETICAL_REGEX =
  /(?:泰坦斯|提坦斯|奥古|(?<![A-Z0-9])GEP(?![A-Z0-9])|赛博配色|星夜涂装|偏光涂层|钛电镀|特殊涂层|透明配色|实色透明|彩透|电镀|涂装|配色|涂层|透明|TRANS-?AM|(?<![A-Z0-9])NT\s*VER|(?<![A-Z0-9])NARRATIVE|剧场版|夜间战斗|最终决战|大鹫|双翼状浮游炮|英格拉姆|Keroro|第[1-6一二三四五六]形态|FULL\s*PACKAGE|DEVISE|动画配色|出厂配色|VER\.|式样|样式|周年|明镜止水|拼凑型|限定)/i;
const DISCOVER_NOISE_PARENTHETICAL_REGEX =
  /^(?:单盒|端盒.*|整盒.*|整端.*|普通版|初版|再版|再贩|PB限定|网络限定版?|仅括号.*|含外甲.*|\d+只|1\s*[/／]\s*\d+|TM)$/i;
const DISCOVER_COMPOUND_MODEL_CODE_REGEX =
  /(?<![A-Z0-9])[A-Z]{2,5}(?:[-/][A-Z0-9]+)+\s*[+＋]\s*[A-Z]{2,5}(?:[-/][A-Z0-9]+)+(?:[×xX]\d+)?(?![A-Z0-9])/gi;
const DISCOVER_STANDALONE_COMBO_MODEL_CODE_REGEX =
  /(?<![A-Z0-9])[A-Z]{2,5}(?:[-/][A-Z0-9]+){1,3}(?![A-Z0-9])/g;
const DISCOVER_PRESERVED_COMBO_CODES: ReadonlySet<string> = new Set(['TRANS-AM', 'MK-II', 'MK-2']);
const ALL_SYNC_STAGES: readonly SnapshotSyncStage[] = [
  'discover',
  'sync_listings',
  'capture_snapshots',
  'cache_invalidation',
  'price_alerts',
  'scheduled_sync',
];
function isValidHttpUrl(raw?: string | null): boolean {
  if (typeof raw !== 'string') {
    return false;
  }
  const trimmed = raw.trim();
  if (!trimmed || !/^https?:\/\/\S+$/i.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function hasValidTaobaoCopyCode(jumpType?: string | null, jumpPayload?: string | null): boolean {
  if (jumpType !== JumpType.COPY_CODE || typeof jumpPayload !== 'string') {
    return false;
  }
  const trimmed = jumpPayload.trim();
  return Boolean(trimmed) && !/^\d+$/.test(trimmed);
}

function hasValidTaobaoJumpInfo(jumpType?: string | null, jumpPayload?: string | null): boolean {
  if (typeof jumpPayload !== 'string') {
    return false;
  }
  const trimmed = jumpPayload.trim();
  if (!trimmed) {
    return false;
  }
  if (jumpType === JumpType.H5_LINK) {
    return isValidHttpUrl(trimmed);
  }
  if (jumpType === JumpType.COPY_CODE) {
    // 历史遗留裸数字 ID 不应视为有效淘口令，允许刷新升级为合法链接
    return !/^\d+$/.test(trimmed);
  }
  return jumpType === JumpType.MINI_PROGRAM;
}

function hasProtectedTaobaoPromotionJump(
  jumpType?: string | null,
  jumpPayload?: string | null,
): boolean {
  return (
    hasValidTaobaoCopyCode(jumpType, jumpPayload) ||
    extractTaobaoPromotionUrl(jumpPayload) !== undefined
  );
}

/**
 * 判断定时刷新淘宝报价时是否应保留库内既有跳转信息，采用推广链接白名单策略与入库归类逻辑对齐，
 * 避免合法推广链/淘口令被普通详情页（含 uland.taobao.com/item/edetail、click.mz.simba 等）或无效跳转覆盖降级
 */
export function shouldPreserveExistingTaobaoJump(
  existing: { jumpType?: string | null; jumpPayload?: string | null },
  incoming: { jumpType?: string | null; jumpPayload?: string | null },
): boolean {
  if (!hasValidTaobaoJumpInfo(existing.jumpType, existing.jumpPayload)) {
    return false;
  }
  if (!hasValidTaobaoJumpInfo(incoming.jumpType, incoming.jumpPayload)) {
    return true;
  }
  if (!hasProtectedTaobaoPromotionJump(existing.jumpType, existing.jumpPayload)) {
    return false;
  }
  return !hasProtectedTaobaoPromotionJump(incoming.jumpType, incoming.jumpPayload);
}

function normalizeDiscoverSpecialChars(text: string): string {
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
    .replace(/[ⅠⅡⅢⅣⅤⅰⅱⅲⅳⅴ]/g, (ch) => DISCOVER_ROMAN_NUMERAL_MAP[ch] ?? ch);

  for (const [pattern, replacement] of DISCOVER_ENGLISH_EDITION_ZH_REPLACEMENTS) {
    result = result.replace(pattern, ` ${replacement} `);
  }
  return result;
}

function hasDiscoverSeriesAndRecognizableChineseMsName(
  fullText: string,
  candidateWithoutCode: string,
): boolean {
  if (!DISCOVER_SERIES_LINE_REGEX.test(fullText)) {
    return false;
  }
  const remaining = candidateWithoutCode
    .replace(DISCOVER_SERIES_LINE_GLOBAL_REGEX, ' ')
    .replace(DISCOVER_GENERIC_EDITION_FOR_MS_CHECK_REGEX, ' ')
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

function compactOverlongDiscoverKeyword(text: string): string {
  let work = text.replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of DISCOVER_CHINESE_EDITION_ORAL_REPLACEMENTS) {
    work = work.replace(pattern, replacement);
  }
  work = work.replace(/\s+/g, ' ').trim();
  if (/^METAL\s+BUILD\b/i.test(work)) {
    for (const [pattern, replacement] of DISCOVER_MB_KEYWORD_ORAL_REPLACEMENTS) {
      work = work.replace(pattern, replacement);
    }
    work = work.replace(/\s+/g, ' ').trim();
  }

  const cjkCount = (work.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  if (cjkCount >= 4) {
    work = work
      .replace(DISCOVER_OVERLONG_COMPLEX_MODEL_CODE_REGEX, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const candidateWithoutPlainCode = work
    .replace(DISCOVER_PLAIN_CHASSIS_MODEL_CODE_REGEX, ' ')
    .replace(DISCOVER_CROSSBONE_CHASSIS_CODE_REGEX, (match, unit: string) =>
      new RegExp(`(?<![A-Z0-9-])X${unit}(?![A-Z0-9])`, 'i').test(work) ? ' ' : match,
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (
    candidateWithoutPlainCode !== work &&
    hasDiscoverSeriesAndRecognizableChineseMsName(work, candidateWithoutPlainCode)
  ) {
    work = candidateWithoutPlainCode;
  }

  if (work.length <= MAX_COMPACT_DISCOVER_KEYWORD_LENGTH || cjkCount < 4) {
    return work;
  }

  work = work
    .replace(/(?<!\bbilibili\s)(?<![A-Z0-9])VER\.(?=\s|$)/gi, ' ')
    .replace(/(?<![A-Z0-9])EDITION(?=\s|$)/gi, ' ')
    .replace(/·/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (work.length <= MAX_COMPACT_DISCOVER_KEYWORD_LENGTH) {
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

function processDiscoverParentheses(text: string): string {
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
      if (!inner || DISCOVER_NOISE_PARENTHETICAL_REGEX.test(inner)) {
        return ' ';
      }
      if (outerLower.includes(inner.toLowerCase())) {
        return ' ';
      }
      if (DISCOVER_CORE_PARENTHETICAL_REGEX.test(inner)) {
        return ` ${inner} `;
      }
      return ' ';
    },
  );
}

function simplifyDiscoverComboKeyword(text: string): string {
  if (!/[+＋]/.test(text)) {
    return text;
  }
  const hasCompoundCode = DISCOVER_COMPOUND_MODEL_CODE_REGEX.test(text);
  DISCOVER_COMPOUND_MODEL_CODE_REGEX.lastIndex = 0;
  const standaloneCodes = (text.match(DISCOVER_STANDALONE_COMBO_MODEL_CODE_REGEX) ?? []).filter(
    (code) => !DISCOVER_PRESERVED_COMBO_CODES.has(code.toUpperCase()),
  );
  const cjkCount = (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;

  let simplified = text;
  if (hasCompoundCode || (standaloneCodes.length >= 2 && cjkCount >= 4)) {
    simplified = simplified.replace(DISCOVER_COMPOUND_MODEL_CODE_REGEX, ' ');
    simplified = simplified.replace(DISCOVER_STANDALONE_COMBO_MODEL_CODE_REGEX, (token) =>
      DISCOVER_PRESERVED_COMBO_CODES.has(token.toUpperCase()) ? token : ' ',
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

/**
 * 构造自动发现阶段使用的电商检索词（与 scripts/discover-catalog.mjs 的 buildSearchKeyword 保持一致）
 * - 优先使用清洗后的中文商品名：规范化 ν → 牛 与全角罗马数字 Ⅱ → II，保留括号内核心区分词并去除噪声括号与比例词
 * - 针对超长双型号 + 组合套装精简冗余编号与 + 拼接
 * - 若原始名称含端盒/整盒/整端语义且清洗后丢失，则末尾追加「端盒」
 * - 仅当清洗后为空时回退 modelCode
 */
export function buildDiscoverKeyword(name?: string | null, modelCode?: string | null): string {
  const rawName = typeof name === 'string' ? name.trim() : '';
  const isBoxSet = BOX_SET_KEYWORD_REGEX.test(rawName);
  const cleanedName = rawName
    ? compactOverlongDiscoverKeyword(
        simplifyDiscoverComboKeyword(
          processDiscoverParentheses(
            normalizeDiscoverSpecialChars(rawName).replace(
              DISCOVER_OVERLONG_COMPLEX_MODEL_CODE_REGEX,
              (match) => ((rawName.match(/[\u4e00-\u9fa5]/g) ?? []).length >= 4 ? ' ' : match),
            ),
          )
            .replace(DISCOVER_BRACKET_AMP_REGEX, ' ')
            .replace(DISCOVER_EDGE_HYPHEN_START_REGEX, ' ')
            .replace(DISCOVER_EDGE_HYPHEN_END_REGEX, ' ')
            .replace(DISCOVER_SCALE_TOKEN_REGEX, ' ')
            .replace(DISCOVER_SERIAL_PREFIX_REGEX, ' ')
            .replace(/\s+/g, ' ')
            .replace(DISCOVER_PG_SERIAL_REGEX, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
        ),
      )
    : '';
  let keywordFromName = cleanedName;
  if (cleanedName && isBoxSet && !BOX_SET_KEYWORD_REGEX.test(cleanedName)) {
    const relaxedBoxSetBase = cleanedName
      .replace(BOX_SET_VERBOSE_PREFIX_REGEX, '')
      .replace(BOX_SET_VERBOSE_SUFFIX_REGEX, '')
      .replace(/\s+/g, ' ')
      .trim();
    const boxSetBase = relaxedBoxSetBase.length >= 2 ? relaxedBoxSetBase : cleanedName;
    keywordFromName = `${boxSetBase} 端盒`;
  }
  const fallbackModelCode = typeof modelCode === 'string' ? modelCode.trim() : '';
  const chosen = keywordFromName || fallbackModelCode;
  return chosen.slice(0, MAX_DISCOVER_KEYWORD_LENGTH).trim();
}

export type SnapshotSyncStage =
  | 'discover'
  | 'sync_listings'
  | 'capture_snapshots'
  | 'cache_invalidation'
  | 'price_alerts'
  | 'scheduled_sync';

export type SnapshotHealthStatus = 'idle' | 'healthy' | 'degraded' | 'unhealthy';

export type SyncTier = 'HOT' | 'WARM' | 'COLD';

export interface SyncTierCounts {
  HOT: number;
  WARM: number;
  COLD: number;
}

export interface SyncSchedulingPolicyDto {
  intervalsHours: Record<SyncTier, number>;
  batchMaxProducts: number;
  pddTiers: SyncTier[];
}

export interface SyncPlatformPolicySummary {
  pddTiers: SyncTier[];
  pddCircuitOpen: boolean;
  pddSkippedByTier: number;
  pddSkippedByCircuitBreaker: number;
}

export interface SnapshotSchedulingSummary {
  totalProducts: number;
  tierCounts: SyncTierCounts;
  dueCount: number;
  dueByTier: SyncTierCounts;
  selectedCount: number;
  selectedByTier: SyncTierCounts;
  skippedNotDue: number;
  deferredByBudget: number;
  batchMaxProducts: number;
  bypassed: boolean;
  platformPolicy: SyncPlatformPolicySummary;
}

export interface SnapshotsRuntimeOptions {
  now?: () => Date | number;
  lockRenewIntervalMs?: number;
}

export interface RunScheduledSyncOptions {
  /** 为 true 时跳过分层周期、单轮预算上限与 PDD 分层门控（用于显式全量覆盖） */
  ignoreTierSchedule?: boolean;
  /** 可选指定仅同步部分商品 ID */
  productIds?: string[];
}

export interface SyncProductTierSignals {
  activeAlertCount: number;
  favoriteCount: number;
  inStockListingCount: number;
}

export interface SyncProductScheduleInput extends SyncProductTierSignals {
  id: string;
  lastSyncedAt: Date | null;
  retryAfterAt?: Date | null;
}

export interface ScheduledSyncCandidate<T extends SyncProductScheduleInput> {
  product: T;
  tier: SyncTier;
}

export interface SyncScheduleSelectionResult<T extends SyncProductScheduleInput> {
  selected: Array<ScheduledSyncCandidate<T>>;
  tierCounts: SyncTierCounts;
  dueCount: number;
  dueByTier: SyncTierCounts;
  selectedCount: number;
  selectedByTier: SyncTierCounts;
  skippedNotDue: number;
  deferredByBudget: number;
}

function createEmptyTierCounts(): SyncTierCounts {
  return { HOT: 0, WARM: 0, COLD: 0 };
}

function parseBoundedInt(
  rawValue: string | number | undefined | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (
    rawValue === undefined ||
    rawValue === null ||
    (typeof rawValue === 'string' && rawValue.trim() === '')
  ) {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/**
 * 解析 SYNC_PDD_TIERS 环境变量：
 * - 空值/未配置回退默认 ['HOT', 'WARM']
 * - 显式配置 NONE 表示定时同步全分层禁用拼多多（紧急保护 duoId 配额）
 * - 其余按逗号解析并去重归一化为 HOT/WARM/COLD 规范顺序；全部无效时安全回退默认
 */
export function parseSyncPddTiers(raw?: string | null): SyncTier[] {
  if (typeof raw !== 'string') {
    return [...DEFAULT_SYNC_PDD_TIERS];
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return [...DEFAULT_SYNC_PDD_TIERS];
  }
  if (trimmed.toUpperCase() === 'NONE') {
    return [];
  }
  const parsedSet = new Set<SyncTier>();
  for (const token of trimmed.split(',')) {
    const normalized = token.trim().toUpperCase();
    if (normalized === 'HOT' || normalized === 'WARM' || normalized === 'COLD') {
      parsedSet.add(normalized);
    }
  }
  if (parsedSet.size === 0) {
    return [...DEFAULT_SYNC_PDD_TIERS];
  }
  return SYNC_TIER_ORDER.filter((tier) => parsedSet.has(tier));
}

/**
 * 基于既有 DB 信号将标准商品划分为 HOT / WARM / COLD 三层：
 * - HOT: 存在启用中的降价提醒（PriceAlert.enabled=true）或用户收藏（Favorite）
 * - WARM: 非 HOT 且当前存在 >= 1 条有货报价（PlatformListing.inStock=true）
 * - COLD: 其余零有货报价且无用户需求信号的低活跃商品
 */
export function classifySyncTier(signals: SyncProductTierSignals): SyncTier {
  if (signals.activeAlertCount > 0 || signals.favoriteCount > 0) {
    return 'HOT';
  }
  if (signals.inStockListingCount > 0) {
    return 'WARM';
  }
  return 'COLD';
}

/**
 * 判断商品在当前时钟下是否达到其分层同步周期（lastSyncedAt 为 null 视为立即到期；若处于异常退避冷却窗口内则暂不到期）
 */
export function isProductSyncDue(
  tier: SyncTier,
  lastSyncedAt: Date | null,
  now: Date,
  intervalsHours: Record<SyncTier, number>,
  retryAfterAt?: Date | null,
): boolean {
  if (retryAfterAt) {
    const retryAfterMs = retryAfterAt.getTime();
    if (Number.isFinite(retryAfterMs) && now.getTime() < retryAfterMs) {
      return false;
    }
  }
  if (!lastSyncedAt) {
    return true;
  }
  const lastMs = lastSyncedAt.getTime();
  if (!Number.isFinite(lastMs)) {
    return true;
  }
  const intervalMs = Math.max(1, intervalsHours[tier]) * HOUR_MS;
  return now.getTime() - lastMs >= intervalMs;
}

/**
 * 执行分层筛选、公平排序与单轮预算截断：
 * - 仅筛选已到期商品（lastSyncedAt 超过分层周期或为 null）
 * - 按 HOT > WARM > COLD 优先；同层内未同步（null）优先，其次按最久未同步（oldest lastSyncedAt）升序，最后按 id 稳定兜底
 * - 按 batchMaxProducts 截断本轮处理上限
 */
export function selectProductsForScheduledSync<T extends SyncProductScheduleInput>(
  products: readonly T[],
  now: Date,
  policy: SyncSchedulingPolicyDto,
): SyncScheduleSelectionResult<T> {
  const tierCounts = createEmptyTierCounts();
  const dueByTier = createEmptyTierCounts();
  const selectedByTier = createEmptyTierCounts();
  const dueCandidates: Array<ScheduledSyncCandidate<T>> = [];

  for (const product of products) {
    const tier = classifySyncTier(product);
    tierCounts[tier] += 1;
    if (
      isProductSyncDue(tier, product.lastSyncedAt, now, policy.intervalsHours, product.retryAfterAt)
    ) {
      dueByTier[tier] += 1;
      dueCandidates.push({ product, tier });
    }
  }

  dueCandidates.sort((a, b) => {
    const tierDiff = SYNC_TIER_PRIORITY[a.tier] - SYNC_TIER_PRIORITY[b.tier];
    if (tierDiff !== 0) {
      return tierDiff;
    }
    const aMs = a.product.lastSyncedAt
      ? a.product.lastSyncedAt.getTime()
      : Number.NEGATIVE_INFINITY;
    const bMs = b.product.lastSyncedAt
      ? b.product.lastSyncedAt.getTime()
      : Number.NEGATIVE_INFINITY;
    if (aMs !== bMs) {
      return aMs - bMs;
    }
    return a.product.id.localeCompare(b.product.id);
  });

  const cap = Math.max(1, Math.trunc(policy.batchMaxProducts));
  const selected = dueCandidates.slice(0, cap);
  for (const item of selected) {
    selectedByTier[item.tier] += 1;
  }

  const dueCount = dueCandidates.length;
  const selectedCount = selected.length;
  return {
    selected,
    tierCounts,
    dueCount,
    dueByTier,
    selectedCount,
    selectedByTier,
    skippedNotDue: products.length - dueCount,
    deferredByBudget: Math.max(0, dueCount - selectedCount),
  };
}

function toValidDate(value?: Date | string | null): Date | null {
  if (!value) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

interface CatalogProductScheduleRow {
  id: string;
  name?: string | null;
  modelCode?: string | null;
  listings?: Array<{
    inStock?: boolean | null;
    lastSyncedAt?: Date | string | null;
  }>;
  _count?: {
    favorites?: number;
    priceAlerts?: number;
  };
  favorites?: Array<unknown>;
  priceAlerts?: Array<{ enabled?: boolean | null }>;
}

interface ResolvedCatalogProduct extends SyncProductScheduleInput {
  name?: string | null;
  modelCode?: string | null;
  dbLastSyncedAt: Date | null;
}

interface SyncProductListingsInternalOptions {
  now?: Date;
  allowPdd?: boolean;
  respectPddCircuitBreaker?: boolean;
}

interface SyncProductListingsInternalResult {
  checked: number;
  updated: number;
  notFound: number;
  errors: number;
  skippedByTier: number;
  skippedByCircuitBreaker: number;
}

export interface PlatformFailureStats {
  platform: PlatformCode;
  totalChecks: number;
  totalFailures: number;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
}

export interface StageFailureStats {
  stage: SnapshotSyncStage;
  totalFailures: number;
  consecutiveFailures: number;
  lastFailureAt: string | null;
  lastError: string | null;
}

export interface SnapshotRunFailureBreakdown {
  byPlatform: Partial<Record<PlatformCode, number>>;
  byStage: Partial<Record<SnapshotSyncStage, number>>;
}

export interface SnapshotRunSummary {
  startedAt: string;
  finishedAt: string;
  durationMs?: number;
  snapshotDate: string;
  listingsChecked: number;
  listingsUpdated: number;
  snapshotsUpserted: number;
  discoveredMatched?: number;
  discoveredPersisted?: number;
  errors: number;
  failureRate?: number;
  failureBreakdown?: SnapshotRunFailureBreakdown;
  skipped: boolean;
  reason?: string;
  scheduling?: SnapshotSchedulingSummary;
  alerts?: AlertEvaluationSummary;
}

export interface SnapshotsLastRunStats {
  snapshotDate: string;
  durationMs: number;
  listingsChecked: number;
  listingsUpdated: number;
  snapshotsUpserted: number;
  errors: number;
  failureRate: number;
  skipped: boolean;
}

export interface SnapshotsHealthSummary {
  status: SnapshotHealthStatus;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  totalRuns: number;
  totalFailedRuns: number;
  lastError: string | null;
  lastRunStats: SnapshotsLastRunStats | null;
}

export interface SnapshotsFailureMetrics {
  byPlatform: Record<string, PlatformFailureStats>;
  byStage: Record<string, StageFailureStats>;
}

export interface PddCircuitBreakerStatusDto {
  open: boolean;
  cooldownRemainingMs: number;
  cooldownUntil: string | null;
}

export interface SnapshotsStatusDto {
  enabled: boolean;
  discoverEnabled: boolean;
  intervalMs: number;
  isRunning: boolean;
  adapters: Array<{ platform: PlatformCode; configured: boolean }>;
  pddCircuitBreaker: PddCircuitBreakerStatusDto;
  schedulingPolicy: SyncSchedulingPolicyDto;
  lastRun: SnapshotRunSummary | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  health: SnapshotsHealthSummary;
  failures: SnapshotsFailureMetrics;
}

interface SyncRunFailureContext {
  byPlatform: Partial<Record<PlatformCode, number>>;
  byStage: Partial<Record<SnapshotSyncStage, number>>;
  lastError: string | null;
}

/**
 * 价格同步与每日价格快照服务
 * - 刷新已配置平台（淘宝 / 拼多多）的现有 PlatformListing 报价
 * - 汇总每个商品各平台当前有货最低价，幂等写入 PriceSnapshot
 * - 通过 SNAPSHOT_SYNC_ENABLED 与 SNAPSHOT_SYNC_INTERVAL_MS 控制定时调度
 */
@Injectable()
export class SnapshotsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SnapshotsService.name);
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private lastRun: SnapshotRunSummary | null = null;
  private lastSuccessAt: string | null = null;
  private lastFailureAt: string | null = null;
  private lastError: string | null = null;
  private consecutiveFailures = 0;
  private totalRuns = 0;
  private totalFailedRuns = 0;
  private readonly platformStats = new Map<PlatformCode, PlatformFailureStats>();
  private readonly lastCleanAttemptByProduct = new Map<string, number>();
  private readonly syncErrorCooldownByProduct = new Map<
    string,
    { consecutiveErrors: number; retryAfterMs: number }
  >();
  private readonly listingNotFoundStreaks = new Map<
    string,
    { count: number; expiresAtMs: number }
  >();
  private readonly nowFn: () => Date;
  private readonly lockRenewIntervalMs: number;
  private readonly stageStats = new Map<SnapshotSyncStage, StageFailureStats>(
    ALL_SYNC_STAGES.map((stage) => [
      stage,
      {
        stage,
        totalFailures: 0,
        consecutiveFailures: 0,
        lastFailureAt: null,
        lastError: null,
      },
    ]),
  );

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly adaptersService: AdaptersService,
    @Optional() private readonly priceAlertsService?: PriceAlertsService,
    @Optional() private readonly offerClassifyService?: OfferClassifyService,
    @Optional()
    @Inject(SNAPSHOTS_RUNTIME_OPTIONS)
    runtimeOptions?: SnapshotsRuntimeOptions,
  ) {
    this.nowFn = () => {
      if (!runtimeOptions?.now) {
        return new Date();
      }
      const value = runtimeOptions.now();
      return value instanceof Date ? new Date(value.getTime()) : new Date(value);
    };
    const configuredRenewMs = runtimeOptions?.lockRenewIntervalMs;
    this.lockRenewIntervalMs =
      typeof configuredRenewMs === 'number' &&
      Number.isFinite(configuredRenewMs) &&
      configuredRenewMs > 0
        ? Math.trunc(configuredRenewMs)
        : DEFAULT_SNAPSHOT_LOCK_RENEW_INTERVAL_MS;
  }

  get isEnabled(): boolean {
    const raw = this.configService.get<string | boolean>('SNAPSHOT_SYNC_ENABLED');
    return parseBooleanEnv(raw !== undefined && raw !== null ? String(raw) : undefined, false);
  }

  get isDiscoverEnabled(): boolean {
    const raw = this.configService.get<string | boolean>('SNAPSHOT_DISCOVER_ENABLED');
    return parseBooleanEnv(raw !== undefined && raw !== null ? String(raw) : undefined, false);
  }

  get discoverLimitPerPlatform(): number {
    const rawValue = this.configService.get<string | number>(
      'SNAPSHOT_DISCOVER_LIMIT_PER_PLATFORM',
      DEFAULT_DISCOVER_LIMIT_PER_PLATFORM,
    );
    if (
      rawValue === undefined ||
      rawValue === null ||
      (typeof rawValue === 'string' && rawValue.trim() === '')
    ) {
      return DEFAULT_DISCOVER_LIMIT_PER_PLATFORM;
    }
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) {
      return DEFAULT_DISCOVER_LIMIT_PER_PLATFORM;
    }
    return Math.min(MAX_DISCOVER_LIMIT_PER_PLATFORM, Math.max(1, Math.trunc(parsed)));
  }

  get intervalMs(): number {
    const raw = Number(
      this.configService.get<string | number>(
        'SNAPSHOT_SYNC_INTERVAL_MS',
        DEFAULT_SYNC_INTERVAL_MS,
      ),
    );
    return Number.isFinite(raw) && raw >= 60_000 ? raw : DEFAULT_SYNC_INTERVAL_MS;
  }

  get platformFailureAlertThreshold(): number {
    const raw = Number(
      this.configService.get<string | number>(
        'SNAPSHOT_PLATFORM_FAILURE_ALERT_THRESHOLD',
        DEFAULT_PLATFORM_FAILURE_ALERT_THRESHOLD,
      ),
    );
    return Number.isFinite(raw) && raw >= 1
      ? Math.trunc(raw)
      : DEFAULT_PLATFORM_FAILURE_ALERT_THRESHOLD;
  }

  get runFailureRateAlertThreshold(): number {
    const raw = Number(
      this.configService.get<string | number>(
        'SNAPSHOT_RUN_FAILURE_RATE_ALERT_THRESHOLD',
        DEFAULT_RUN_FAILURE_RATE_ALERT_THRESHOLD,
      ),
    );
    return Number.isFinite(raw) && raw > 0 && raw <= 1
      ? raw
      : DEFAULT_RUN_FAILURE_RATE_ALERT_THRESHOLD;
  }

  get syncTierHotIntervalHours(): number {
    return parseBoundedInt(
      this.configService.get<string | number>(
        'SYNC_TIER_HOT_INTERVAL_HOURS',
        DEFAULT_SYNC_TIER_HOT_INTERVAL_HOURS,
      ),
      DEFAULT_SYNC_TIER_HOT_INTERVAL_HOURS,
      1,
      MAX_SYNC_TIER_HOT_INTERVAL_HOURS,
    );
  }

  get syncTierWarmIntervalHours(): number {
    return parseBoundedInt(
      this.configService.get<string | number>(
        'SYNC_TIER_WARM_INTERVAL_HOURS',
        DEFAULT_SYNC_TIER_WARM_INTERVAL_HOURS,
      ),
      DEFAULT_SYNC_TIER_WARM_INTERVAL_HOURS,
      1,
      MAX_SYNC_TIER_WARM_INTERVAL_HOURS,
    );
  }

  get syncTierColdIntervalHours(): number {
    return parseBoundedInt(
      this.configService.get<string | number>(
        'SYNC_TIER_COLD_INTERVAL_HOURS',
        DEFAULT_SYNC_TIER_COLD_INTERVAL_HOURS,
      ),
      DEFAULT_SYNC_TIER_COLD_INTERVAL_HOURS,
      1,
      MAX_SYNC_TIER_COLD_INTERVAL_HOURS,
    );
  }

  get syncBatchMaxProducts(): number {
    return parseBoundedInt(
      this.configService.get<string | number>(
        'SYNC_BATCH_MAX_PRODUCTS',
        DEFAULT_SYNC_BATCH_MAX_PRODUCTS,
      ),
      DEFAULT_SYNC_BATCH_MAX_PRODUCTS,
      1,
      MAX_SYNC_BATCH_MAX_PRODUCTS,
    );
  }

  get syncPddTiers(): SyncTier[] {
    return parseSyncPddTiers(
      this.configService.get<string>('SYNC_PDD_TIERS', DEFAULT_SYNC_PDD_TIERS.join(',')),
    );
  }

  get listingNotFoundOfflineThreshold(): number {
    return parseBoundedInt(
      this.configService.get<string | number>(
        'LISTING_NOT_FOUND_OFFLINE_THRESHOLD',
        DEFAULT_LISTING_NOT_FOUND_OFFLINE_THRESHOLD,
      ),
      DEFAULT_LISTING_NOT_FOUND_OFFLINE_THRESHOLD,
      0,
      MAX_LISTING_NOT_FOUND_OFFLINE_THRESHOLD,
    );
  }

  private getListingNotFoundRedisKey(listingId: string): string {
    return `${LISTING_NOT_FOUND_REDIS_PREFIX}${listingId}`;
  }

  private evictInMemoryNotFoundStreaksIfNeeded(nowMs: number): void {
    if (this.listingNotFoundStreaks.size < MAX_IN_MEMORY_NOT_FOUND_STREAKS) {
      return;
    }
    for (const [key, entry] of this.listingNotFoundStreaks.entries()) {
      if (nowMs >= entry.expiresAtMs) {
        this.listingNotFoundStreaks.delete(key);
      }
    }
    while (this.listingNotFoundStreaks.size >= MAX_IN_MEMORY_NOT_FOUND_STREAKS) {
      const oldestKey = this.listingNotFoundStreaks.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.listingNotFoundStreaks.delete(oldestKey);
    }
  }

  private async incrementListingNotFoundStreak(listingId: string, nowMs: number): Promise<number> {
    const canTryRedis =
      Boolean(this.redisService) &&
      typeof this.redisService.incrementSlidingCounter === 'function' &&
      (typeof this.redisService.isEnabled !== 'function' || this.redisService.isEnabled());

    if (canTryRedis) {
      try {
        const redisCount = await this.redisService.incrementSlidingCounter(
          this.getListingNotFoundRedisKey(listingId),
          LISTING_NOT_FOUND_COUNTER_TTL_SECONDS,
        );
        if (redisCount !== null) {
          this.listingNotFoundStreaks.delete(listingId);
          return redisCount;
        }
      } catch {
        // Redis 计数异常时优雅降级至进程内存 Map
      }
    }

    const existing = this.listingNotFoundStreaks.get(listingId);
    const nextCount = existing && nowMs < existing.expiresAtMs ? existing.count + 1 : 1;
    if (!existing) {
      this.evictInMemoryNotFoundStreaksIfNeeded(nowMs);
    }
    this.listingNotFoundStreaks.set(listingId, {
      count: nextCount,
      expiresAtMs: nowMs + LISTING_NOT_FOUND_COUNTER_TTL_MS,
    });
    return nextCount;
  }

  private async clearListingNotFoundStreak(listingId: string): Promise<void> {
    this.listingNotFoundStreaks.delete(listingId);
    const canDelRedis =
      Boolean(this.redisService) &&
      typeof this.redisService.del === 'function' &&
      (typeof this.redisService.isEnabled !== 'function' || this.redisService.isEnabled());
    if (canDelRedis) {
      try {
        await this.redisService.del(this.getListingNotFoundRedisKey(listingId));
      } catch {
        // 忽略 Redis 清理异常，交由 TTL 自动过期
      }
    }
  }

  getSchedulingPolicy(): SyncSchedulingPolicyDto {
    return {
      intervalsHours: {
        HOT: this.syncTierHotIntervalHours,
        WARM: this.syncTierWarmIntervalHours,
        COLD: this.syncTierColdIntervalHours,
      },
      batchMaxProducts: this.syncBatchMaxProducts,
      pddTiers: this.syncPddTiers,
    };
  }

  private isPlatformConfigured(platform: PlatformCode): boolean {
    const statusList = this.adaptersService.getStatus?.() ?? [];
    if (statusList.length > 0) {
      return statusList.some((item) => item.platform === platform && item.configured);
    }
    return Boolean(this.adaptersService.getAdapter?.(platform)?.isConfigured);
  }

  private getPddCircuitBreakerStatus(): PddCircuitBreakerStatusDto {
    const pddAdapter = this.adaptersService.getAdapter?.(PlatformCode.PINDUODUO) as
      | (PlatformAdapter & {
          getDuoLimitCooldownRemainingMs?: () => number;
          getDuoLimitCooldownUntilMs?: () => number;
        })
      | undefined;
    if (!pddAdapter || typeof pddAdapter.getDuoLimitCooldownRemainingMs !== 'function') {
      return {
        open: false,
        cooldownRemainingMs: 0,
        cooldownUntil: null,
      };
    }

    const rawRemaining = pddAdapter.getDuoLimitCooldownRemainingMs();
    const cooldownRemainingMs =
      Number.isFinite(rawRemaining) && rawRemaining > 0 ? Math.trunc(rawRemaining) : 0;
    if (cooldownRemainingMs <= 0) {
      return {
        open: false,
        cooldownRemainingMs: 0,
        cooldownUntil: null,
      };
    }

    const explicitUntilMs =
      typeof pddAdapter.getDuoLimitCooldownUntilMs === 'function'
        ? pddAdapter.getDuoLimitCooldownUntilMs()
        : 0;
    const untilMs =
      Number.isFinite(explicitUntilMs) && explicitUntilMs > 0
        ? explicitUntilMs
        : this.nowFn().getTime() + cooldownRemainingMs;

    return {
      open: true,
      cooldownRemainingMs,
      cooldownUntil: new Date(untilMs).toISOString(),
    };
  }

  private isPddCircuitOpen(): boolean {
    return this.getPddCircuitBreakerStatus().open;
  }

  private cloneSchedulingSummary(scheduling: SnapshotSchedulingSummary): SnapshotSchedulingSummary {
    return {
      ...scheduling,
      tierCounts: { ...scheduling.tierCounts },
      dueByTier: { ...scheduling.dueByTier },
      selectedByTier: { ...scheduling.selectedByTier },
      platformPolicy: {
        ...scheduling.platformPolicy,
        pddTiers: [...scheduling.platformPolicy.pddTiers],
      },
    };
  }

  private resolveCatalogProductForSchedule(row: CatalogProductScheduleRow): ResolvedCatalogProduct {
    const listings = Array.isArray(row.listings) ? row.listings : [];
    let inStockListingCount = 0;
    let latestSyncedMs: number | null = null;
    for (const listing of listings) {
      if (listing.inStock === true) {
        inStockListingCount += 1;
      }
      const syncedAt = toValidDate(listing.lastSyncedAt);
      if (syncedAt) {
        const ms = syncedAt.getTime();
        if (latestSyncedMs === null || ms > latestSyncedMs) {
          latestSyncedMs = ms;
        }
      }
    }

    const dbLastSyncedAt = latestSyncedMs !== null ? new Date(latestSyncedMs) : null;
    const recordedCleanMs = this.lastCleanAttemptByProduct.get(row.id);
    if (
      dbLastSyncedAt !== null &&
      recordedCleanMs !== undefined &&
      dbLastSyncedAt.getTime() >= recordedCleanMs
    ) {
      this.lastCleanAttemptByProduct.delete(row.id);
    }
    const effectiveAttemptMs = this.lastCleanAttemptByProduct.get(row.id);
    let effectiveLastSyncedAt = dbLastSyncedAt;
    if (
      effectiveAttemptMs !== undefined &&
      (effectiveLastSyncedAt === null || effectiveAttemptMs > effectiveLastSyncedAt.getTime())
    ) {
      effectiveLastSyncedAt = new Date(effectiveAttemptMs);
    }

    const errorCooldown = this.syncErrorCooldownByProduct.get(row.id);
    const retryAfterAt = errorCooldown ? new Date(errorCooldown.retryAfterMs) : null;

    const favoriteCount =
      typeof row._count?.favorites === 'number'
        ? row._count.favorites
        : Array.isArray(row.favorites)
          ? row.favorites.length
          : 0;
    const activeAlertCount =
      typeof row._count?.priceAlerts === 'number'
        ? row._count.priceAlerts
        : Array.isArray(row.priceAlerts)
          ? row.priceAlerts.filter((alert) => alert.enabled !== false).length
          : 0;

    return {
      id: row.id,
      name: row.name,
      modelCode: row.modelCode,
      activeAlertCount,
      favoriteCount,
      inStockListingCount,
      dbLastSyncedAt,
      lastSyncedAt: effectiveLastSyncedAt,
      retryAfterAt,
    };
  }

  onModuleInit(): void {
    if (!this.isEnabled) {
      this.logger.log('定时价格快照任务未启用（SNAPSHOT_SYNC_ENABLED != true）');
      return;
    }

    this.logger.log(`定时价格快照任务已启动，间隔 ${this.intervalMs}ms`);
    this.timer = setInterval(() => {
      void this.runScheduledSync().catch((error: unknown) => {
        const message = sanitizeErrorSummary(error);
        this.logger.error(`定时价格快照任务异常 stage=scheduled_sync error="${message}"`);
      });
    }, this.intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private getOrCreatePlatformStats(platform: PlatformCode): PlatformFailureStats {
    let entry = this.platformStats.get(platform);
    if (!entry) {
      entry = {
        platform,
        totalChecks: 0,
        totalFailures: 0,
        consecutiveFailures: 0,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastError: null,
      };
      this.platformStats.set(platform, entry);
    }
    return entry;
  }

  private getOrCreateStageStats(stage: SnapshotSyncStage): StageFailureStats {
    let entry = this.stageStats.get(stage);
    if (!entry) {
      entry = {
        stage,
        totalFailures: 0,
        consecutiveFailures: 0,
        lastFailureAt: null,
        lastError: null,
      };
      this.stageStats.set(stage, entry);
    }
    return entry;
  }

  private recordStageSuccess(stage: SnapshotSyncStage): void {
    const stats = this.getOrCreateStageStats(stage);
    stats.consecutiveFailures = 0;
  }

  private recordStageFailure(
    stage: SnapshotSyncStage,
    sanitizedError: string,
    occurredAt: string,
    runContext?: SyncRunFailureContext,
  ): StageFailureStats {
    const stats = this.getOrCreateStageStats(stage);
    stats.totalFailures += 1;
    stats.consecutiveFailures += 1;
    stats.lastFailureAt = occurredAt;
    stats.lastError = sanitizedError;
    if (runContext) {
      runContext.byStage[stage] = (runContext.byStage[stage] ?? 0) + 1;
      runContext.lastError = sanitizedError;
    }
    return stats;
  }

  private computeHealthStatus(): SnapshotHealthStatus {
    const hasPlatformConsecutiveBreach = Array.from(this.platformStats.values()).some(
      (item) => item.consecutiveFailures >= this.platformFailureAlertThreshold,
    );
    const hasPlatformActiveFailure = Array.from(this.platformStats.values()).some(
      (item) => item.consecutiveFailures > 0,
    );
    const hasStageActiveFailure = Array.from(this.stageStats.values()).some(
      (item) => item.consecutiveFailures > 0,
    );

    if (
      this.totalRuns === 0 &&
      this.lastFailureAt === null &&
      !hasPlatformActiveFailure &&
      !hasStageActiveFailure
    ) {
      return 'idle';
    }

    const lastRunHighFailureRate =
      this.lastRun !== null &&
      !this.lastRun.skipped &&
      this.lastRun.errors > 0 &&
      (this.lastRun.failureRate ?? 0) >= this.runFailureRateAlertThreshold;

    if (
      this.consecutiveFailures >= this.platformFailureAlertThreshold ||
      hasPlatformConsecutiveBreach ||
      lastRunHighFailureRate
    ) {
      return 'unhealthy';
    }

    if (this.consecutiveFailures > 0 || hasPlatformActiveFailure || hasStageActiveFailure) {
      return 'degraded';
    }

    return 'healthy';
  }

  getStatus(): SnapshotsStatusDto {
    const adapters = this.adaptersService.getStatus();
    const byPlatform: Record<string, PlatformFailureStats> = {};
    for (const adapter of adapters) {
      const existing = this.platformStats.get(adapter.platform);
      byPlatform[adapter.platform] = existing
        ? { ...existing }
        : {
            platform: adapter.platform,
            totalChecks: 0,
            totalFailures: 0,
            consecutiveFailures: 0,
            lastSuccessAt: null,
            lastFailureAt: null,
            lastError: null,
          };
    }
    for (const [platform, stats] of this.platformStats.entries()) {
      byPlatform[platform] = { ...stats };
    }

    const byStage: Record<string, StageFailureStats> = {};
    for (const [stage, stats] of this.stageStats.entries()) {
      byStage[stage] = { ...stats };
    }

    const lastRunCopy: SnapshotRunSummary | null = this.lastRun
      ? {
          ...this.lastRun,
          ...(this.lastRun.failureBreakdown
            ? {
                failureBreakdown: {
                  byPlatform: { ...this.lastRun.failureBreakdown.byPlatform },
                  byStage: { ...this.lastRun.failureBreakdown.byStage },
                },
              }
            : {}),
          ...(this.lastRun.scheduling
            ? { scheduling: this.cloneSchedulingSummary(this.lastRun.scheduling) }
            : {}),
          ...(this.lastRun.alerts ? { alerts: { ...this.lastRun.alerts } } : {}),
        }
      : null;

    const lastRunStats: SnapshotsLastRunStats | null = this.lastRun
      ? {
          snapshotDate: this.lastRun.snapshotDate,
          durationMs: this.lastRun.durationMs ?? 0,
          listingsChecked: this.lastRun.listingsChecked,
          listingsUpdated: this.lastRun.listingsUpdated,
          snapshotsUpserted: this.lastRun.snapshotsUpserted,
          errors: this.lastRun.errors,
          failureRate: this.lastRun.failureRate ?? 0,
          skipped: this.lastRun.skipped,
        }
      : null;

    return {
      enabled: this.isEnabled,
      discoverEnabled: this.isDiscoverEnabled,
      intervalMs: this.intervalMs,
      isRunning: this.isRunning,
      adapters,
      pddCircuitBreaker: this.getPddCircuitBreakerStatus(),
      schedulingPolicy: this.getSchedulingPolicy(),
      lastRun: lastRunCopy,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureAt: this.lastFailureAt,
      consecutiveFailures: this.consecutiveFailures,
      health: {
        status: this.computeHealthStatus(),
        lastSuccessAt: this.lastSuccessAt,
        lastFailureAt: this.lastFailureAt,
        consecutiveFailures: this.consecutiveFailures,
        totalRuns: this.totalRuns,
        totalFailedRuns: this.totalFailedRuns,
        lastError: this.lastError,
        lastRunStats,
      },
      failures: {
        byPlatform,
        byStage,
      },
    };
  }

  /**
   * 同步单个商品下已配置平台的最新报价（手动/单品入口，不受分层周期与 PDD 分层门控限制）
   */
  async syncProductListings(productId: string): Promise<{
    checked: number;
    updated: number;
    errors: number;
  }> {
    const result = await this.syncProductListingsInternal(productId, undefined, {
      now: this.nowFn(),
      allowPdd: true,
      respectPddCircuitBreaker: false,
    });
    if (result.errors === 0 && result.updated > 0) {
      this.syncErrorCooldownByProduct.delete(productId);
    }
    return {
      checked: result.checked,
      updated: result.updated,
      errors: result.errors,
    };
  }

  private async syncProductListingsInternal(
    productId: string,
    runContext?: SyncRunFailureContext,
    options?: SyncProductListingsInternalOptions,
  ): Promise<SyncProductListingsInternalResult> {
    const listings = await this.prisma.platformListing.findMany({
      where: { productId },
    });

    const allowPdd = options?.allowPdd ?? true;
    const respectPddCircuitBreaker = options?.respectPddCircuitBreaker ?? false;
    const syncedAt = options?.now ?? this.nowFn();

    let checked = 0;
    let updated = 0;
    let notFound = 0;
    let errors = 0;
    let skippedByTier = 0;
    let skippedByCircuitBreaker = 0;
    const alertThreshold = this.platformFailureAlertThreshold;

    for (const listing of listings) {
      const platform = listing.platform as PlatformCode;
      const adapter = this.adaptersService.getAdapter(platform);
      if (!adapter || !adapter.isConfigured) {
        continue;
      }

      if (platform === PlatformCode.PINDUODUO) {
        if (!allowPdd) {
          skippedByTier += 1;
          continue;
        }
        if (respectPddCircuitBreaker && this.isPddCircuitOpen()) {
          skippedByCircuitBreaker += 1;
          continue;
        }
      }

      checked += 1;
      const platformStats = this.getOrCreatePlatformStats(platform);
      platformStats.totalChecks += 1;
      const itemStartedAtMs = Date.now();

      try {
        let offer = null;
        let isExplicitNotFound = false;
        if (typeof this.adaptersService.fetchByExternalIdWithMeta === 'function') {
          const fetchResult = await this.adaptersService.fetchByExternalIdWithMeta(
            platform,
            listing.externalItemId,
          );
          if (fetchResult.status === 'skipped') {
            checked -= 1;
            platformStats.totalChecks -= 1;
            if (
              platform === PlatformCode.PINDUODUO &&
              fetchResult.errorCode === 'CIRCUIT_OPEN_DUO_LIMIT'
            ) {
              skippedByCircuitBreaker += 1;
            }
            continue;
          }
          if (fetchResult.status === 'error') {
            const detail = fetchResult.errorCode
              ? `[${fetchResult.errorCode}] ${fetchResult.errorMessage ?? 'upstream fetch failed'}`
              : (fetchResult.errorMessage ?? 'upstream fetch failed');
            throw new Error(detail);
          }
          if (fetchResult.status === 'not_found') {
            isExplicitNotFound = true;
          }
          offer = fetchResult.offer;
        } else {
          offer = await this.adaptersService.fetchByExternalId(platform, listing.externalItemId);
        }

        if (!offer) {
          notFound += 1;
          const durationMs = Date.now() - itemStartedAtMs;
          const offlineThreshold = this.listingNotFoundOfflineThreshold;
          const safeExternalItemId = sanitizeErrorSummary(listing.externalItemId);

          if (isExplicitNotFound && offlineThreshold > 0 && listing.inStock === true) {
            const streak = await this.incrementListingNotFoundStreak(
              listing.id,
              syncedAt.getTime(),
            );
            if (streak >= offlineThreshold) {
              await this.prisma.platformListing.update({
                where: { id: listing.id },
                data: {
                  inStock: false,
                  lastSyncedAt: syncedAt,
                },
              });
              updated += 1;
              await this.clearListingNotFoundStreak(listing.id);
              this.logger.warn(
                `[LISTING_AUTO_OFFLINE] 报价连续返回 not_found 达到阈值已自动标为无货 stage=sync_listings platform=${platform} productId=${productId} listingId=${listing.id} externalItemId=${safeExternalItemId} streak=${streak} threshold=${offlineThreshold} durationMs=${durationMs}`,
              );
              continue;
            }

            this.logger.warn(
              `报价未返回或可能已下架 stage=sync_listings platform=${platform} productId=${productId} listingId=${listing.id} externalItemId=${safeExternalItemId} notFoundStreak=${streak}/${offlineThreshold} durationMs=${durationMs}`,
            );
            continue;
          }

          this.logger.warn(
            `报价未返回或可能已下架 stage=sync_listings platform=${platform} productId=${productId} externalItemId=${safeExternalItemId} durationMs=${durationMs}`,
          );
          continue;
        }

        const cnyPriceCents = convertToCnyCents(
          offer.originalPriceAmount,
          offer.currency as CurrencyCode,
        );

        const preserveJump =
          platform === PlatformCode.TAOBAO &&
          shouldPreserveExistingTaobaoJump(
            { jumpType: listing.jumpType, jumpPayload: listing.jumpPayload },
            { jumpType: offer.jumpType, jumpPayload: offer.jumpPayload },
          );

        await this.prisma.platformListing.update({
          where: { id: listing.id },
          data: {
            title: offer.title,
            ...(offer.shopName ? { shopName: offer.shopName } : {}),
            currency: offer.currency,
            originalPriceAmount: offer.originalPriceAmount,
            cnyPriceCents,
            inStock: offer.inStock,
            ...(!preserveJump
              ? {
                  jumpType: offer.jumpType,
                  jumpPayload: offer.jumpPayload,
                }
              : {}),
            lastSyncedAt: syncedAt,
          },
        });
        await this.clearListingNotFoundStreak(listing.id);
        updated += 1;
        platformStats.consecutiveFailures = 0;
        platformStats.lastSuccessAt = new Date().toISOString();
        this.recordStageSuccess('sync_listings');
      } catch (error) {
        errors += 1;
        const durationMs = Date.now() - itemStartedAtMs;
        const failedAt = new Date().toISOString();
        const sanitizedError = sanitizeErrorSummary(error);

        platformStats.totalFailures += 1;
        platformStats.consecutiveFailures += 1;
        platformStats.lastFailureAt = failedAt;
        platformStats.lastError = sanitizedError;
        this.recordStageFailure('sync_listings', sanitizedError, failedAt, runContext);
        if (runContext) {
          runContext.byPlatform[platform] = (runContext.byPlatform[platform] ?? 0) + 1;
        } else {
          this.lastFailureAt = failedAt;
          this.lastError = sanitizedError;
        }

        this.logger.warn(
          `刷新报价失败 stage=sync_listings platform=${platform} productId=${productId} externalItemId=${listing.externalItemId} durationMs=${durationMs} consecutiveFailures=${platformStats.consecutiveFailures} error="${sanitizedError}"`,
        );

        if (platformStats.consecutiveFailures >= alertThreshold) {
          this.logger.error(
            `[SNAPSHOT_ALERT] type=platform_consecutive_failures stage=sync_listings platform=${platform} productId=${productId} externalItemId=${listing.externalItemId} consecutiveFailures=${platformStats.consecutiveFailures} threshold=${alertThreshold} durationMs=${durationMs} error="${sanitizedError}"`,
          );
        }
      }
    }

    return { checked, updated, notFound, errors, skippedByTier, skippedByCircuitBreaker };
  }

  /**
   * 汇总所有商品各平台当前有货最低价，幂等写入当日 PriceSnapshot
   */
  async captureDailySnapshots(date: Date = new Date()): Promise<number> {
    const { dateObj } = normalizeSnapshotDate(date);
    const listings = await this.prisma.platformListing.findMany({
      where: { inStock: true },
      select: {
        productId: true,
        platform: true,
        cnyPriceCents: true,
      },
    });

    const lowestMap = new Map<
      string,
      { productId: string; platform: PlatformCode; cnyPriceCents: number }
    >();

    for (const listing of listings) {
      const key = `${listing.productId}::${listing.platform}`;
      const existing = lowestMap.get(key);
      if (!existing || listing.cnyPriceCents < existing.cnyPriceCents) {
        lowestMap.set(key, {
          productId: listing.productId,
          platform: listing.platform as PlatformCode,
          cnyPriceCents: listing.cnyPriceCents,
        });
      }
    }

    let upserted = 0;
    for (const entry of lowestMap.values()) {
      const existingSnap = await this.prisma.priceSnapshot.findUnique({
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

      await this.prisma.priceSnapshot.upsert({
        where: {
          productId_platform_snapshotDate: {
            productId: entry.productId,
            platform: entry.platform,
            snapshotDate: dateObj,
          },
        },
        update: {
          cnyPriceCents: entry.cnyPriceCents,
        },
        create: {
          productId: entry.productId,
          platform: entry.platform,
          cnyPriceCents: entry.cnyPriceCents,
          snapshotDate: dateObj,
        },
      });
      upserted += 1;
    }

    return upserted;
  }

  /**
   * 执行一次完整的价格同步 + 每日快照写入（带进程内锁与 Redis 分布式锁防重入，支持分层调度与预算控制）
   */
  async runScheduledSync(
    date: Date = this.nowFn(),
    options: RunScheduledSyncOptions = {},
  ): Promise<SnapshotRunSummary> {
    const runStartedAtMs = Date.now();
    const startedAt = new Date(runStartedAtMs).toISOString();
    const { dateStr } = normalizeSnapshotDate(date);

    if (this.isRunning) {
      return {
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: 0,
        snapshotDate: dateStr,
        listingsChecked: 0,
        listingsUpdated: 0,
        snapshotsUpserted: 0,
        errors: 0,
        failureRate: 0,
        skipped: true,
        reason: '任务正在执行中',
      };
    }

    const lockToken = randomUUID();
    const acquired = await this.redisService.acquireLock(
      SNAPSHOT_LOCK_KEY,
      lockToken,
      SNAPSHOT_LOCK_TTL_SECONDS,
    );
    if (!acquired) {
      return {
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - runStartedAtMs,
        snapshotDate: dateStr,
        listingsChecked: 0,
        listingsUpdated: 0,
        snapshotsUpserted: 0,
        errors: 0,
        failureRate: 0,
        skipped: true,
        reason: '未获取到分布式锁，其他实例正在执行',
      };
    }

    this.isRunning = true;
    let lockRenewTimer: NodeJS.Timeout | null = null;
    if (typeof this.redisService.renewLock === 'function') {
      let isRenewing = false;
      lockRenewTimer = setInterval(() => {
        if (isRenewing || !lockRenewTimer) {
          return;
        }
        isRenewing = true;
        void Promise.resolve()
          .then(() =>
            this.redisService.renewLock(SNAPSHOT_LOCK_KEY, lockToken, SNAPSHOT_LOCK_TTL_SECONDS),
          )
          .then((renewed) => {
            if (!renewed && lockRenewTimer) {
              this.logger.warn(`分布式锁续期未生效 stage=scheduled_sync snapshotDate=${dateStr}`);
            }
          })
          .catch((renewError: unknown) => {
            const sanitizedError = sanitizeErrorSummary(renewError);
            this.logger.warn(
              `分布式锁续期异常 stage=scheduled_sync snapshotDate=${dateStr} error="${sanitizedError}"`,
            );
          })
          .finally(() => {
            isRenewing = false;
          });
      }, this.lockRenewIntervalMs);
      lockRenewTimer.unref?.();
    }
    let listingsChecked = 0;
    let listingsUpdated = 0;
    let discoveredMatched = 0;
    let discoveredPersisted = 0;
    let discoverAttempts = 0;
    let discoverRan = false;
    let snapshotsUpserted = 0;
    let errors = 0;
    let alerts: AlertEvaluationSummary | undefined;
    let scheduling: SnapshotSchedulingSummary | undefined;
    const runContext: SyncRunFailureContext = {
      byPlatform: {},
      byStage: {},
      lastError: null,
    };
    let currentStage: SnapshotSyncStage = 'scheduled_sync';

    try {
      if (this.adaptersService.hasConfiguredAdapter()) {
        const policy = this.getSchedulingPolicy();
        const bypassed = options.ignoreTierSchedule === true;
        const pddTierSet = new Set<SyncTier>(policy.pddTiers);
        const pddConfigured = this.isPlatformConfigured(PlatformCode.PINDUODUO);
        let pddSkippedByTier = 0;
        let pddSkippedByCircuitBreaker = 0;
        let pddCircuitOpenObserved = this.isPddCircuitOpen();

        const productIdFilter =
          Array.isArray(options.productIds) && options.productIds.length > 0
            ? options.productIds
            : undefined;
        const rawProducts = (await this.prisma.toyProduct.findMany({
          ...(productIdFilter ? { where: { id: { in: productIdFilter } } } : {}),
          select: {
            id: true,
            name: true,
            modelCode: true,
            listings: {
              select: {
                inStock: true,
                lastSyncedAt: true,
              },
            },
            _count: {
              select: {
                favorites: true,
                priceAlerts: {
                  where: { enabled: true },
                },
              },
            },
          },
        })) as CatalogProductScheduleRow[];

        const resolvedProducts = rawProducts.map((row) =>
          this.resolveCatalogProductForSchedule(row),
        );

        let selectedCandidates: Array<ScheduledSyncCandidate<ResolvedCatalogProduct>>;
        if (bypassed) {
          const tierCounts = createEmptyTierCounts();
          const allCandidates = resolvedProducts.map((product) => {
            const tier = classifySyncTier(product);
            tierCounts[tier] += 1;
            return { product, tier };
          });
          allCandidates.sort((a, b) => {
            const tierDiff = SYNC_TIER_PRIORITY[a.tier] - SYNC_TIER_PRIORITY[b.tier];
            if (tierDiff !== 0) {
              return tierDiff;
            }
            const aMs = a.product.lastSyncedAt
              ? a.product.lastSyncedAt.getTime()
              : Number.NEGATIVE_INFINITY;
            const bMs = b.product.lastSyncedAt
              ? b.product.lastSyncedAt.getTime()
              : Number.NEGATIVE_INFINITY;
            if (aMs !== bMs) {
              return aMs - bMs;
            }
            return a.product.id.localeCompare(b.product.id);
          });
          selectedCandidates = allCandidates;
          scheduling = {
            totalProducts: resolvedProducts.length,
            tierCounts,
            dueCount: resolvedProducts.length,
            dueByTier: { ...tierCounts },
            selectedCount: selectedCandidates.length,
            selectedByTier: { ...tierCounts },
            skippedNotDue: 0,
            deferredByBudget: 0,
            batchMaxProducts: policy.batchMaxProducts,
            bypassed: true,
            platformPolicy: {
              pddTiers: [...policy.pddTiers],
              pddCircuitOpen: pddCircuitOpenObserved,
              pddSkippedByTier: 0,
              pddSkippedByCircuitBreaker: 0,
            },
          };
        } else {
          const selection = selectProductsForScheduledSync(resolvedProducts, date, policy);
          selectedCandidates = selection.selected;
          scheduling = {
            totalProducts: resolvedProducts.length,
            tierCounts: selection.tierCounts,
            dueCount: selection.dueCount,
            dueByTier: selection.dueByTier,
            selectedCount: selection.selectedCount,
            selectedByTier: selection.selectedByTier,
            skippedNotDue: selection.skippedNotDue,
            deferredByBudget: selection.deferredByBudget,
            batchMaxProducts: policy.batchMaxProducts,
            bypassed: false,
            platformPolicy: {
              pddTiers: [...policy.pddTiers],
              pddCircuitOpen: pddCircuitOpenObserved,
              pddSkippedByTier: 0,
              pddSkippedByCircuitBreaker: 0,
            },
          };
        }

        const productErrorsById = new Map<string, number>();

        if (this.isDiscoverEnabled && this.offerClassifyService) {
          discoverRan = true;
          currentStage = 'discover';
          const limitPerPlatform = this.discoverLimitPerPlatform;
          const seenKeywords = new Set<string>();
          for (const candidate of selectedCandidates) {
            const { product, tier } = candidate;
            const keyword = buildDiscoverKeyword(product.name, product.modelCode);
            const dedupeKey = keyword.toLowerCase();
            if (!keyword || seenKeywords.has(dedupeKey)) {
              continue;
            }
            seenKeywords.add(dedupeKey);
            discoverAttempts += 1;
            const discoverStartedAtMs = Date.now();

            let limitByPlatform: Partial<Record<PlatformCode, number>> | undefined;
            if (pddConfigured) {
              const pddAllowedByTier = bypassed || pddTierSet.has(tier);
              if (!pddAllowedByTier) {
                limitByPlatform = { [PlatformCode.PINDUODUO]: 0 };
                pddSkippedByTier += 1;
              } else if (this.isPddCircuitOpen()) {
                limitByPlatform = { [PlatformCode.PINDUODUO]: 0 };
                pddCircuitOpenObserved = true;
                pddSkippedByCircuitBreaker += 1;
              }
            }

            try {
              const report = await this.offerClassifyService.discoverAndClassify(
                keyword,
                limitPerPlatform,
                {
                  dryRun: false,
                  writeSnapshots: false,
                  now: date,
                  ...(limitByPlatform ? { limitByPlatform } : {}),
                },
              );
              discoveredMatched += report.matched.length;
              discoveredPersisted += report.persistedCount;
              let discoverPlatformErrors = 0;
              if (report.byPlatform) {
                const checkedAt = new Date().toISOString();
                for (const stat of Object.values(report.byPlatform)) {
                  if (!stat) {
                    continue;
                  }
                  if (stat.status === 'skipped') {
                    if (
                      stat.platform === PlatformCode.PINDUODUO &&
                      stat.errorCode === 'CIRCUIT_OPEN_DUO_LIMIT'
                    ) {
                      pddCircuitOpenObserved = true;
                      pddSkippedByCircuitBreaker += 1;
                    }
                    continue;
                  }
                  const pStats = this.getOrCreatePlatformStats(stat.platform);
                  pStats.totalChecks += 1;
                  if (stat.status === 'ok') {
                    pStats.consecutiveFailures = 0;
                    pStats.lastSuccessAt = checkedAt;
                  } else {
                    const sanitizedErr = sanitizeErrorSummary(
                      stat.errorMessage ?? stat.errorCode ?? 'platform discover error',
                    );
                    pStats.totalFailures += 1;
                    pStats.consecutiveFailures += 1;
                    pStats.lastFailureAt = checkedAt;
                    pStats.lastError = sanitizedErr;
                    errors += 1;
                    discoverPlatformErrors += 1;
                    productErrorsById.set(product.id, (productErrorsById.get(product.id) ?? 0) + 1);
                    this.recordStageFailure('discover', sanitizedErr, checkedAt, runContext);
                    runContext.byPlatform[stat.platform] =
                      (runContext.byPlatform[stat.platform] ?? 0) + 1;
                  }
                }
              }
              if (this.isPddCircuitOpen()) {
                pddCircuitOpenObserved = true;
              }
              if (discoverPlatformErrors === 0) {
                this.recordStageSuccess('discover');
              }
            } catch (error) {
              errors += 1;
              productErrorsById.set(product.id, (productErrorsById.get(product.id) ?? 0) + 1);
              const durationMs = Date.now() - discoverStartedAtMs;
              const failedAt = new Date().toISOString();
              const sanitizedError = sanitizeErrorSummary(error);
              const stageStats = this.recordStageFailure(
                'discover',
                sanitizedError,
                failedAt,
                runContext,
              );
              this.logger.warn(
                `自动发现报价失败 stage=discover productId=${product.id} keyword="${keyword}" durationMs=${durationMs} consecutiveFailures=${stageStats.consecutiveFailures} error="${sanitizedError}"`,
              );
            }
          }
        }

        currentStage = 'sync_listings';
        for (const candidate of selectedCandidates) {
          const { product, tier } = candidate;
          const pddAllowedByTier = bypassed || pddTierSet.has(tier);
          const productStartedAtMs = Date.now();
          let productUpdated = 0;
          let productSkippedByBreaker = 0;
          try {
            const result = await this.syncProductListingsInternal(product.id, runContext, {
              now: date,
              allowPdd: pddAllowedByTier,
              respectPddCircuitBreaker: true,
            });
            listingsChecked += result.checked;
            listingsUpdated += result.updated;
            productUpdated = result.updated;
            productSkippedByBreaker = result.skippedByCircuitBreaker;
            errors += result.errors;
            pddSkippedByTier += result.skippedByTier;
            pddSkippedByCircuitBreaker += result.skippedByCircuitBreaker;
            if (result.skippedByCircuitBreaker > 0 || this.isPddCircuitOpen()) {
              pddCircuitOpenObserved = true;
            }
            if (result.errors > 0) {
              productErrorsById.set(
                product.id,
                (productErrorsById.get(product.id) ?? 0) + result.errors,
              );
            }
          } catch (error) {
            errors += 1;
            productErrorsById.set(product.id, (productErrorsById.get(product.id) ?? 0) + 1);
            const durationMs = Date.now() - productStartedAtMs;
            const failedAt = new Date().toISOString();
            const sanitizedError = sanitizeErrorSummary(error);
            const stageStats = this.recordStageFailure(
              'sync_listings',
              sanitizedError,
              failedAt,
              runContext,
            );
            this.logger.warn(
              `同步商品报价列表失败 stage=sync_listings productId=${product.id} durationMs=${durationMs} consecutiveFailures=${stageStats.consecutiveFailures} error="${sanitizedError}"`,
            );
          }

          const productErrorCount = productErrorsById.get(product.id) ?? 0;
          if (productErrorCount === 0) {
            this.syncErrorCooldownByProduct.delete(product.id);
            if (
              productSkippedByBreaker === 0 &&
              (product.dbLastSyncedAt === null || productUpdated === 0)
            ) {
              this.lastCleanAttemptByProduct.set(product.id, date.getTime());
            }
          } else {
            const prevCooldown = this.syncErrorCooldownByProduct.get(product.id);
            const consecutiveErrors = (prevCooldown?.consecutiveErrors ?? 0) + 1;
            const tierIntervalMs = Math.max(1, policy.intervalsHours[tier]) * HOUR_MS;
            const backoffMs =
              DEFAULT_SYNC_ERROR_COOLDOWN_BASE_MS * 2 ** Math.min(consecutiveErrors - 1, 5);
            const cooldownMs = Math.min(tierIntervalMs, MAX_SYNC_ERROR_COOLDOWN_MS, backoffMs);
            this.syncErrorCooldownByProduct.set(product.id, {
              consecutiveErrors,
              retryAfterMs: date.getTime() + cooldownMs,
            });
          }
        }

        scheduling.platformPolicy = {
          pddTiers: [...policy.pddTiers],
          pddCircuitOpen: pddCircuitOpenObserved || this.isPddCircuitOpen(),
          pddSkippedByTier,
          pddSkippedByCircuitBreaker,
        };
      }

      currentStage = 'capture_snapshots';
      snapshotsUpserted = await this.captureDailySnapshots(date);
      this.recordStageSuccess('capture_snapshots');

      if (listingsUpdated > 0 || snapshotsUpserted > 0 || discoveredPersisted > 0) {
        currentStage = 'cache_invalidation';
        const cacheStartedAtMs = Date.now();
        try {
          await this.redisService.delByPrefix(SEARCH_CACHE_PREFIX);
          this.recordStageSuccess('cache_invalidation');
        } catch (error) {
          errors += 1;
          const durationMs = Date.now() - cacheStartedAtMs;
          const failedAt = new Date().toISOString();
          const sanitizedError = sanitizeErrorSummary(error);
          const stageStats = this.recordStageFailure(
            'cache_invalidation',
            sanitizedError,
            failedAt,
            runContext,
          );
          this.logger.warn(
            `清理搜索缓存失败 stage=cache_invalidation snapshotDate=${dateStr} durationMs=${durationMs} consecutiveFailures=${stageStats.consecutiveFailures} error="${sanitizedError}"`,
          );
        }
      }

      if (this.priceAlertsService) {
        currentStage = 'price_alerts';
        const alertsStartedAtMs = Date.now();
        try {
          alerts = await this.priceAlertsService.evaluateAndNotify(lockToken, date);
          this.recordStageSuccess('price_alerts');
        } catch (error) {
          errors += 1;
          const durationMs = Date.now() - alertsStartedAtMs;
          const failedAt = new Date().toISOString();
          const sanitizedError = sanitizeErrorSummary(error);
          const stageStats = this.recordStageFailure(
            'price_alerts',
            sanitizedError,
            failedAt,
            runContext,
          );
          this.logger.warn(
            `降价提醒评估失败 stage=price_alerts snapshotDate=${dateStr} durationMs=${durationMs} consecutiveFailures=${stageStats.consecutiveFailures} error="${sanitizedError}"`,
          );
        }
      }
    } catch (error) {
      const finishedAtMs = Date.now();
      const finishedAt = new Date(finishedAtMs).toISOString();
      const durationMs = finishedAtMs - runStartedAtMs;
      const sanitizedError = sanitizeErrorSummary(error);
      errors += 1;
      const fatalStage = currentStage;
      this.recordStageFailure(fatalStage, sanitizedError, finishedAt, runContext);
      if (fatalStage !== 'scheduled_sync') {
        this.recordStageFailure('scheduled_sync', sanitizedError, finishedAt);
      }

      this.totalRuns += 1;
      this.totalFailedRuns += 1;
      this.consecutiveFailures += 1;
      this.lastFailureAt = finishedAt;
      this.lastError = sanitizedError;

      const totalAttempts = Math.max(discoverAttempts + listingsChecked, errors);
      const failureRate =
        totalAttempts > 0 ? Math.min(1, Number((errors / totalAttempts).toFixed(4))) : 1;

      this.lastRun = {
        startedAt,
        finishedAt,
        durationMs,
        snapshotDate: dateStr,
        listingsChecked,
        listingsUpdated,
        snapshotsUpserted,
        ...(discoverRan ? { discoveredMatched, discoveredPersisted } : {}),
        errors,
        failureRate,
        failureBreakdown: {
          byPlatform: { ...runContext.byPlatform },
          byStage: { ...runContext.byStage },
        },
        ...(scheduling ? { scheduling: this.cloneSchedulingSummary(scheduling) } : {}),
        skipped: false,
        reason: sanitizedError,
      };

      this.logger.error(
        `[SNAPSHOT_ALERT] type=scheduled_sync_fatal stage=${fatalStage} snapshotDate=${dateStr} durationMs=${durationMs} consecutiveFailures=${this.consecutiveFailures} errors=${errors} error="${sanitizedError}"`,
      );
      throw error;
    } finally {
      if (lockRenewTimer) {
        clearInterval(lockRenewTimer);
        lockRenewTimer = null;
      }
      this.isRunning = false;
      try {
        await this.redisService.releaseLock(SNAPSHOT_LOCK_KEY, lockToken);
      } catch (releaseError) {
        const sanitizedError = sanitizeErrorSummary(releaseError);
        this.logger.warn(
          `释放分布式锁失败 stage=scheduled_sync snapshotDate=${dateStr} error="${sanitizedError}"`,
        );
      }
    }

    const finishedAtMs = Date.now();
    const finishedAt = new Date(finishedAtMs).toISOString();
    const durationMs = finishedAtMs - runStartedAtMs;
    const totalAttempts = discoverAttempts + listingsChecked;
    const denominator = totalAttempts > 0 ? totalAttempts : errors;
    const failureRate =
      errors > 0 && denominator > 0 ? Math.min(1, Number((errors / denominator).toFixed(4))) : 0;

    this.totalRuns += 1;
    if (errors === 0) {
      this.consecutiveFailures = 0;
      this.lastSuccessAt = finishedAt;
      for (const stage of ALL_SYNC_STAGES) {
        this.recordStageSuccess(stage);
      }
    } else {
      this.totalFailedRuns += 1;
      this.consecutiveFailures += 1;
      this.lastFailureAt = finishedAt;
      this.lastError = runContext.lastError ?? 'sync completed with errors';
      this.recordStageFailure('scheduled_sync', this.lastError, finishedAt);
    }

    const summary: SnapshotRunSummary = {
      startedAt,
      finishedAt,
      durationMs,
      snapshotDate: dateStr,
      listingsChecked,
      listingsUpdated,
      snapshotsUpserted,
      ...(discoverRan ? { discoveredMatched, discoveredPersisted } : {}),
      errors,
      failureRate,
      failureBreakdown: {
        byPlatform: { ...runContext.byPlatform },
        byStage: { ...runContext.byStage },
      },
      ...(scheduling ? { scheduling: this.cloneSchedulingSummary(scheduling) } : {}),
      skipped: false,
      ...(alerts ? { alerts } : {}),
    };
    this.lastRun = summary;

    const failedPlatforms = Object.keys(runContext.byPlatform).join(',') || 'none';
    const failedStages = Object.keys(runContext.byStage).join(',') || 'none';
    const rateThreshold = this.runFailureRateAlertThreshold;
    const consecutiveThreshold = this.platformFailureAlertThreshold;

    if (errors > 0 && failureRate >= rateThreshold) {
      const alertLog = `[SNAPSHOT_ALERT] type=run_failure_rate_high stage=${failedStages} platforms=${failedPlatforms} snapshotDate=${dateStr} errors=${errors} attempts=${denominator} failureRate=${failureRate} threshold=${rateThreshold} consecutiveFailures=${this.consecutiveFailures} durationMs=${durationMs}`;
      if (failureRate >= 0.8 || this.consecutiveFailures >= consecutiveThreshold) {
        this.logger.error(alertLog);
      } else {
        this.logger.warn(alertLog);
      }
    } else if (this.consecutiveFailures >= consecutiveThreshold) {
      this.logger.error(
        `[SNAPSHOT_ALERT] type=run_consecutive_failures stage=${failedStages} platforms=${failedPlatforms} snapshotDate=${dateStr} errors=${errors} consecutiveFailures=${this.consecutiveFailures} threshold=${consecutiveThreshold} durationMs=${durationMs}`,
      );
    }

    const schedulingLog = scheduling
      ? ` tiers=H:${scheduling.tierCounts.HOT}/W:${scheduling.tierCounts.WARM}/C:${scheduling.tierCounts.COLD} due=${scheduling.dueCount} selected=${scheduling.selectedCount} skippedNotDue=${scheduling.skippedNotDue} deferred=${scheduling.deferredByBudget} pddTiers=${scheduling.platformPolicy.pddTiers.join(',') || 'NONE'} pddSkipTier=${scheduling.platformPolicy.pddSkippedByTier} pddSkipBreaker=${scheduling.platformPolicy.pddSkippedByCircuitBreaker} pddBreakerOpen=${scheduling.platformPolicy.pddCircuitOpen}`
      : '';
    this.logger.log(
      `价格快照任务完成 date=${dateStr} durationMs=${durationMs} checked=${listingsChecked} updated=${listingsUpdated} snapshots=${snapshotsUpserted}${discoverRan ? ` discoveredMatched=${discoveredMatched} discoveredPersisted=${discoveredPersisted}` : ''}${schedulingLog} errors=${errors} failureRate=${failureRate}`,
    );
    return summary;
  }
}
