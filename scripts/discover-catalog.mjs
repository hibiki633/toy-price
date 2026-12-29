import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_API_URL = 'http://127.0.0.1:3000/api/v1';
const DEFAULT_LIMIT = 10;
const DEFAULT_DELAY_MS = 400;
export const DEFAULT_MAX_PAGES = 3;
export const DEFAULT_EMPTY_PAGE_STOP = 1;
export const DEFAULT_PAGE_DELAY_MS = 1000;
const MAX_SKU_LIMIT = 2000;
const MAX_OFFSET = 100_000;
export const DEFAULT_PDD_CONSERVATIVE_LIMIT = 10;
export const DEFAULT_PDD_CONSERVATIVE_DELAY_MS = 1200;
const SERIES_FILTER_ALIASES = new Map([
  ['mb', ['mb', 'metal build', 'dragon scale']],
  ['metalbuild', ['mb', 'metal build', 'dragon scale']],
  ['dragon scale', ['metal build', 'dragon scale']],
  ['龙鳞', ['metal build', 'dragon scale']],
  ['mr', ['mr', 'metal robot魂', 'metal robot spirits']],
  ['mr魂', ['mr魂', 'metal robot魂', 'metal robot spirits']],
  ['铁魂', ['metal robot魂', 'metal robot spirits']],
  ['robot魂', ['robot魂', 'robot spirits']],
  ['r魂', ['robot魂', 'robot spirits']],
  ['shf', ['shf', 's.h.figuarts']],
  ['真骨雕', ['shf', 's.h.figuarts']],
  ['soc', ['soc', '超合金魂', 'soul of chogokin']],
  ['gffmc', ['gffmc', 'metal composite']],
  ['pgu', ['pgu', 'pg unleashed']],
]);
const DEFAULT_TIMEOUT_MS = 30_000;
// 后端 SearchProductsDto 限制 pageSize 最大为 50（MAX_PAGE_SIZE）
const PRODUCTS_PAGE_SIZE = 50;
const MAX_PRODUCTS_PAGES = 200;
/** 抓价巡检拉取目录使用的确定性稳定排序键（createdAt ASC, id ASC，避免 updatedAt 变更打乱 offset 切片） */
export const CATALOG_FETCH_SORT = 'CREATED_ASC';
const MAX_KEYWORD_LENGTH = 100;
const SCALE_TOKEN_REGEX = /(?<!\d)1\s*[/／]\s*(?:144|100|60|72|48|12)(?!\d)/g;
const SERIAL_PREFIX_TOKEN_REGEX = /(?:^|\s)#\d{1,3}(?=\s|$)/g;
const PG_SERIAL_TOKEN_REGEX = /(?<=\bPG\s+)PG\d{2}(?=\s|$)/gi;
const BRACKET_AMP_SYMBOL_REGEX = /[[\]［］<>＜＞《》【】（）()“”‘’"&＆]+/g;
const EDGE_HYPHEN_START_REGEX = /(?:^|\s)-+(?=[^\s-])/g;
const EDGE_HYPHEN_END_REGEX = /(?<=[^\s-])-(?=\s|$)/g;
const OVERLONG_COMPLEX_MODEL_CODE_REGEX =
  /(?<![A-Z0-9])(?:ZGMF-X42S-REVOULTION|RX-0\[N\]|[A-Z]{2,5}-[A-Z0-9]{2,}\/[A-Z0-9-]{2,}|[A-Z]{2,5}-[A-Z0-9]{6,}\/[A-Z0-9-]+)(?![A-Z0-9])/gi;
const PLAIN_CHASSIS_MODEL_CODE_REGEX =
  /(?<![A-Z0-9-/])(?:ZGMF-X\d{2}[A-Z]?|XXXG-00W0|XXXG-01W|MSN-0[246]S?|GN-00[12]|GNT-0000|GAT-X105|MBF-P0[123]|MBF-02|OZ-00MS2?B?|OZ-13MS|RX-178|RX-93|RX-0|MSZ-006|MS-06F|MSM-07|ORB-01)(?![A-Z0-9-/])/gi;
const CROSSBONE_CHASSIS_CODE_REGEX = /(?<![A-Z0-9-/])XM-X([0-3])(?![A-Z0-9-/])/gi;
const SERIES_LINE_REGEX =
  /(?:(?<![A-Z0-9])(?:METAL\s*BUILD|METAL\s*ROBOT魂|METAL\s*COMPOSITE|GFFMC|ROBOT魂|PG\s*UNLEASHED|PGU|MGEX|MGSD|HGCE|HGUC|HGAC|HGAW|RG|PG|MG|HG|EG|FM|SD|SHF|FRS|MB)(?![A-Z0-9])|超合金魂|MR魂)/i;
const SERIES_LINE_GLOBAL_REGEX =
  /(?:(?<![A-Z0-9])(?:METAL\s*BUILD|METAL\s*ROBOT魂|METAL\s*COMPOSITE|GFFMC|ROBOT魂|PG\s*UNLEASHED|PGU|MGEX|MGSD|HGCE|HGUC|HGAC|HGAW|RG|PG|MG|HG|EG|FM|SD|SHF|FRS|MB)(?![A-Z0-9])|超合金魂|MR魂)/gi;
const GENERIC_EDITION_FOR_MS_CHECK_REGEX =
  /(?:钛电镀版?|机械光泽注塑版?|光泽注塑版?|特殊涂层版?|特别涂层版?|电镀质感|珍珠电镀|珍珠色版?|电镀版?|金属色版?|实色透明版?|机械透明版?|彩色透明版?|透明配色版?|透明版?|彩透版?|限定版?|特别版?|纪念版?|联名版?|普通版?|豪华版?|海外版?|实战配色|动画配色|出厂配色|配色版?|涂装版?|涂层版?|三红|未启动模式|装甲未启动模式|特效件套装|武器套装|配件套装|扩展套装|改造套装|套装|配件|部件|扩展包)/g;
const MAX_COMPACT_KEYWORD_LENGTH = 30;
const ENGLISH_EDITION_ZH_REPLACEMENTS = [
  [/\bTITANIUM\s*FINISH\b/gi, '钛电镀'],
  [/\bMETALLIC\s*GLOSS\s*INJECTION\b/gi, '机械光泽注塑'],
  [/\bBANDE\s*DESSINEE(?:\s*VER\.?)?/gi, 'BD'],
  [/\bTRANS-?AM(?:\s*MODE)?\b/gi, '三红'],
  [/\bEXTRA\s*FINI?SH(?:\s*VER\.?)?(?:版)?/gi, '电镀'],
  [/\bCLEAR\s*COLOR(?:\s*VER\.?)?/gi, '彩透'],
  [/\bCLEAR\s*VER\.?/gi, '彩透'],
];
const CHINESE_EDITION_ORAL_REPLACEMENTS = [
  [/(?<![A-Z0-9-])X-(\d{1,2})(?![A-Z0-9-])/gi, 'X$1'],
  [/彩色透明(?:\s*Ver\.?(?![A-Z0-9.])|版)?/gi, '彩透'],
  [
    /(珍珠电镀|珍珠色|电镀质感|电镀|特殊涂层|特别涂层|金属色|机械光泽注塑|光泽注塑|透明|真实配色|出厂配色|动画配色|真实比例|中国红)\s*Ver\.?(?![A-Z0-9.])/gi,
    '$1',
  ],
];
const MB_KEYWORD_ORAL_REPLACEMENTS = [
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
const ROMAN_NUMERAL_MAP = {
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
const CORE_PARENTHETICAL_REGEX =
  /(?:泰坦斯|提坦斯|奥古|(?<![A-Z0-9])GEP(?![A-Z0-9])|赛博配色|星夜涂装|偏光涂层|钛电镀|特殊涂层|透明配色|实色透明|彩透|电镀|涂装|配色|涂层|透明|TRANS-?AM|(?<![A-Z0-9])NT\s*VER|(?<![A-Z0-9])NARRATIVE|剧场版|夜间战斗|最终决战|大鹫|双翼状浮游炮|英格拉姆|Keroro|第[1-6一二三四五六]形态|FULL\s*PACKAGE|DEVISE|动画配色|出厂配色|VER\.|式样|样式|周年|明镜止水|拼凑型|限定)/i;
const NOISE_PARENTHETICAL_REGEX =
  /^(?:单盒|端盒.*|整盒.*|整端.*|普通版|初版|再版|再贩|PB限定|网络限定版?|仅括号.*|含外甲.*|\d+只|1\s*[/／]\s*\d+|TM)$/i;
const COMPOUND_MODEL_CODE_REGEX =
  /(?<![A-Z0-9])[A-Z]{2,5}(?:[-/][A-Z0-9]+)+\s*[+＋]\s*[A-Z]{2,5}(?:[-/][A-Z0-9]+)+(?:[×xX]\d+)?(?![A-Z0-9])/gi;
const STANDALONE_COMBO_MODEL_CODE_REGEX =
  /(?<![A-Z0-9])[A-Z]{2,5}(?:[-/][A-Z0-9]+){1,3}(?![A-Z0-9])/g;
const PRESERVED_COMBO_CODES = new Set(['TRANS-AM', 'MK-II', 'MK-2']);
const PLATFORM_DISPLAY_ORDER = ['TAOBAO', 'PINDUODUO'];
const PLATFORM_SHORT_LABELS = {
  TAOBAO: 'TAOBAO',
  PINDUODUO: 'PDD',
};

const CLI_URL_CRED_REGEX = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+)@/g;
const CLI_SIGNED_URL_REGEX =
  /(https?:\/\/[^\s?]+)\?([^\s]*\b(?:sign|signature|client_secret|app_secret|access_token|token|secret|password|app_key|client_id)\s*=[^\s]*)/gi;
const CLI_SENSITIVE_KV_REGEX =
  /((?:[A-Za-z0-9_-]*(?:secret|token|password|passwd|pwd|api[_-]?key|app[_-]?key|client[_-]?id))|(?:(?<![A-Za-z0-9_-])(?:authorization|cookie|sign|signature)))(["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,&;)}\]"']+)/gi;

export const DISCOVER_HELP_TEXT = [
  '用法: npm run db:discover -- [options]',
  '',
  '选项:',
  '  --apply                    实际落库（默认 dry-run 演练，不写数据库）',
  '  --platform <all|taobao|pdd> 限定运行平台（默认 all；单平台模式自动将另一平台条数置 0，严防误触限流）',
  '  --save-raw <path>          将各 SKU 原始抓价结果落盘为本地 JSON/JSONL 快照（便于后续离线回放）',
  '  --replay-raw <path>        从本地 JSON/JSONL 快照离线回放匹配引擎（零外部淘宝/拼多多 API 请求）',
  '  --limit <1..50>            全平台默认每关键词检索条数（默认 10）',
  '  --taobao-limit <0..50>     覆盖淘宝单次检索条数（0 表示跳过淘宝；默认沿用 --limit）',
  '  --pdd-limit <0..50>        覆盖拼多多单次检索条数（0 表示跳过拼多多；省略时保守封顶 min(--limit, 10)）',
  '  --delay <0..60000>         目标关键词间基础间隔毫秒数（默认 400）',
  '  --delay-ms <0..60000>      --delay 的别名，保留 --pdd-delay 优先级规则',
  '  --pdd-delay <0..60000>     拼多多启用时的目标间最小间隔毫秒数',
  '  --max-skus <1..2000>       过滤与偏移后单次最多处理的目标 SKU 数（别名 --sku-limit）',
  '  --sku-limit <1..2000>      --max-skus 的别名',
  '  --offset <0..100000>       跳过前 N 个过滤后的目标 SKU（用于分批续跑，默认 0）',
  '  --only-empty               仅处理当前无有效报价的 SKU（offerCount=0 或最低价为空）',
  '  --series <name1,name2>     按系列/分类/名称过滤（逗号分隔，大小写不敏感，如 MGSD,PG,MR魂,MB）',
  '  --keyword <text>           仅检索单个关键词（不传则遍历全部标准商品）',
  '  --target-valid-per-platform <1..50>  启用按平台动态翻页早停，每平台目标有效命中条数',
  '  --max-pages <1..5>         启用动态翻页时每平台最大翻页数（默认 3）',
  '  --empty-page-stop <1..3>   连续无新增目标有效命中的早停页数阈值（默认 1）',
  '  --max-raw-per-platform <1..200>      单平台累计上游原始条目上限（默认 maxPages * 单页条数）',
  '  --page-delay-ms <0..10000> 同平台翻页间隔毫秒数（默认 1000；PDD 保留 500ms 下限）',
  '  --top-up-existing          扣除库内现有在售目标报价数补齐差额（已满则跳过上游请求）',
  '  --target-overrides <path>  按 SKU/系列覆盖动态分页参数的 JSON 配置文件路径',
  '  --api-url <url>            后端 API 根地址（默认 http://127.0.0.1:3000/api/v1）',
  '  -v, --verbose              输出每条报价的匹配/过滤/未命中明细（便于排查）',
  '  -h, --help                 显示此帮助信息',
  '',
  '动态分页配置覆盖优先级（--target-overrides）:',
  '  byProductId > byKeyword > bySeries > default > CLI 选项',
  '',
  '按平台限流与延迟优先级说明:',
  '  1. 淘宝条数: --taobao-limit > --limit（默认 10）。',
  '  2. 拼多多条数: --pdd-limit > min(--limit, 10)（避免高 --limit 触发 PDD 限流）。',
  '  3. 目标间隔 (ms):',
  '     - 若 --pdd-limit 0（跳过拼多多），仅使用 --delay / --delay-ms（默认 400ms）。',
  '     - 若启用拼多多且显式指定 --pdd-delay，取 max(--delay/--delay-ms, --pdd-delay)。',
  '     - 若启用拼多多且省略 --pdd-delay：显式指定 --delay/--delay-ms 时沿用之；均省略时使用保守默认 1200ms。',
].join('\n');

/**
 * CLI 端二次脱敏，防止上游或网络错误信息泄露密钥、令牌或完整签名 URL
 */
export function sanitizeCliError(raw, maxLength = 120) {
  const text =
    raw instanceof Error
      ? raw.message || raw.name
      : typeof raw === 'string'
        ? raw
        : String(raw ?? '');
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (!singleLine) {
    return 'unknown';
  }
  const redacted = singleLine
    .replace(CLI_URL_CRED_REGEX, '$1[REDACTED]@')
    .replace(CLI_SIGNED_URL_REGEX, '$1?[REDACTED]')
    .replace(CLI_SENSITIVE_KV_REGEX, '$1$2[REDACTED]');
  if (redacted.length <= maxLength) {
    return redacted;
  }
  return `${redacted.slice(0, Math.max(16, maxLength) - 3)}...`;
}

/**
 * 清洗商品名用于电商平台检索（须与后端 SnapshotsService 的 buildDiscoverKeyword 保持同步）
 * - 优先使用中文商品名：规范化 ν → 牛 与全角罗马数字 Ⅱ → II，保留括号内核心区分词，剥离噪声括号与比例词
 * - 针对超长双型号 + 组合套装精简冗余编号与 + 拼接
 * - 若原始名称含端盒/整盒/整端语义且清洗后丢失，则末尾追加「端盒」
 * - 仅当清洗后为空时回退 modelCode
 */
function normalizeSpecialCharsForKeyword(text) {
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
    .replace(/[ⅠⅡⅢⅣⅤⅰⅱⅲⅳⅴ]/g, (ch) => ROMAN_NUMERAL_MAP[ch] ?? ch);

  for (const [pattern, replacement] of ENGLISH_EDITION_ZH_REPLACEMENTS) {
    result = result.replace(pattern, ` ${replacement} `);
  }
  return result;
}

function hasSeriesAndRecognizableChineseMsName(fullText, candidateWithoutCode) {
  if (!SERIES_LINE_REGEX.test(fullText)) {
    return false;
  }
  const remaining = candidateWithoutCode
    .replace(SERIES_LINE_GLOBAL_REGEX, ' ')
    .replace(GENERIC_EDITION_FOR_MS_CHECK_REGEX, ' ')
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

function compactOverlongKeyword(text) {
  let work = text.replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of CHINESE_EDITION_ORAL_REPLACEMENTS) {
    work = work.replace(pattern, replacement);
  }
  work = work.replace(/\s+/g, ' ').trim();
  if (/^METAL\s+BUILD\b/i.test(work)) {
    for (const [pattern, replacement] of MB_KEYWORD_ORAL_REPLACEMENTS) {
      work = work.replace(pattern, replacement);
    }
    work = work.replace(/\s+/g, ' ').trim();
  }

  const cjkCount = (work.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  if (cjkCount >= 4) {
    work = work.replace(OVERLONG_COMPLEX_MODEL_CODE_REGEX, ' ').replace(/\s+/g, ' ').trim();
  }

  const candidateWithoutPlainCode = work
    .replace(PLAIN_CHASSIS_MODEL_CODE_REGEX, ' ')
    .replace(CROSSBONE_CHASSIS_CODE_REGEX, (match, unit) =>
      new RegExp(`(?<![A-Z0-9-])X${unit}(?![A-Z0-9])`, 'i').test(work) ? ' ' : match,
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (
    candidateWithoutPlainCode !== work &&
    hasSeriesAndRecognizableChineseMsName(work, candidateWithoutPlainCode)
  ) {
    work = candidateWithoutPlainCode;
  }

  if (work.length <= MAX_COMPACT_KEYWORD_LENGTH || cjkCount < 4) {
    return work;
  }

  work = work
    .replace(/(?<!\bbilibili\s)(?<![A-Z0-9])VER\.(?=\s|$)/gi, ' ')
    .replace(/(?<![A-Z0-9])EDITION(?=\s|$)/gi, ' ')
    .replace(/·/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (work.length <= MAX_COMPACT_KEYWORD_LENGTH) {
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

function processParenthesesForKeyword(text) {
  let work = text;
  let prev;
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

  return work.replace(/（([^（）]*)）|\(([^()]*)\)/g, (_match, zhInner, enInner) => {
    const inner = String(zhInner ?? enInner ?? '').trim();
    if (!inner || NOISE_PARENTHETICAL_REGEX.test(inner)) {
      return ' ';
    }
    if (outerLower.includes(inner.toLowerCase())) {
      return ' ';
    }
    if (CORE_PARENTHETICAL_REGEX.test(inner)) {
      return ` ${inner} `;
    }
    return ' ';
  });
}

function simplifyComboKeyword(text) {
  if (!/[+＋]/.test(text)) {
    return text;
  }
  const hasCompoundCode = COMPOUND_MODEL_CODE_REGEX.test(text);
  COMPOUND_MODEL_CODE_REGEX.lastIndex = 0;
  const standaloneCodes = (text.match(STANDALONE_COMBO_MODEL_CODE_REGEX) ?? []).filter(
    (code) => !PRESERVED_COMBO_CODES.has(code.toUpperCase()),
  );
  const cjkCount = (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;

  let simplified = text;
  if (hasCompoundCode || (standaloneCodes.length >= 2 && cjkCount >= 4)) {
    simplified = simplified.replace(COMPOUND_MODEL_CODE_REGEX, ' ');
    simplified = simplified.replace(STANDALONE_COMBO_MODEL_CODE_REGEX, (token) =>
      PRESERVED_COMBO_CODES.has(token.toUpperCase()) ? token : ' ',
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

export function buildSearchKeyword(item) {
  const rawName = typeof item?.name === 'string' ? item.name.trim() : '';
  const isBoxSet = BOX_SET_KEYWORD_REGEX.test(rawName);
  const cleanedName = rawName
    ? compactOverlongKeyword(
        simplifyComboKeyword(
          processParenthesesForKeyword(
            normalizeSpecialCharsForKeyword(rawName).replace(
              OVERLONG_COMPLEX_MODEL_CODE_REGEX,
              (match) => ((rawName.match(/[\u4e00-\u9fa5]/g) ?? []).length >= 4 ? ' ' : match),
            ),
          )
            .replace(BRACKET_AMP_SYMBOL_REGEX, ' ')
            .replace(EDGE_HYPHEN_START_REGEX, ' ')
            .replace(EDGE_HYPHEN_END_REGEX, ' ')
            .replace(SCALE_TOKEN_REGEX, ' ')
            .replace(SERIAL_PREFIX_TOKEN_REGEX, ' ')
            .replace(/\s+/g, ' ')
            .replace(PG_SERIAL_TOKEN_REGEX, ' ')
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
  const modelCode = typeof item?.modelCode === 'string' ? item.modelCode.trim() : '';
  const chosen = keywordFromName || modelCode;
  return chosen.slice(0, MAX_KEYWORD_LENGTH).trim();
}

/**
 * 读取本地 .env 中的 SNAPSHOT_ADMIN_TOKEN（不覆盖已有 process.env，不打印任何密钥）
 */
function loadAdminTokenFromEnv() {
  const existing = process.env.SNAPSHOT_ADMIN_TOKEN?.trim();
  if (existing) {
    return existing;
  }
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) {
    return '';
  }
  try {
    const content = readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const normalized = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
      const eqIndex = normalized.indexOf('=');
      if (eqIndex <= 0) continue;
      const key = normalized.slice(0, eqIndex).trim();
      if (key !== 'SNAPSHOT_ADMIN_TOKEN') continue;
      let value = normalized.slice(eqIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      } else {
        const commentIdx = value.indexOf(' #');
        if (commentIdx >= 0) {
          value = value.slice(0, commentIdx);
        }
      }
      return value.trim();
    }
  } catch {
    return '';
  }
  return '';
}

function parseBoundedInt(raw, min, max, label) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    throw new Error(`参数 ${label} 缺少整数值`);
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`参数 ${label} 必须为 ${min} 到 ${max} 之间的整数，收到: ${raw}`);
  }
  return parsed;
}

function parseSeriesList(raw, label) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    throw new Error(`参数 ${label} 缺少非空系列值`);
  }
  const parsed = String(raw)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parsed.length === 0) {
    throw new Error(`参数 ${label} 至少需要一个非空系列名称，收到: ${raw}`);
  }
  return parsed;
}

function parsePlatformMode(raw, label) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    throw new Error(`参数 ${label} 缺少平台值（可选: all, taobao, pdd）`);
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'all') return 'all';
  if (normalized === 'taobao' || normalized === 'tb') return 'taobao';
  if (normalized === 'pdd' || normalized === 'pinduoduo') return 'pdd';
  throw new Error(`参数 ${label} 仅支持 all / taobao / pdd，收到: ${raw}`);
}

export function parseArgs(argv) {
  const options = {
    help: false,
    apply: false,
    verbose: false,
    platform: 'all',
    saveRaw: undefined,
    replayRaw: undefined,
    limit: DEFAULT_LIMIT,
    taobaoLimit: undefined,
    pddLimit: undefined,
    delay: DEFAULT_DELAY_MS,
    delayExplicit: false,
    pddDelay: undefined,
    maxSkus: undefined,
    offset: 0,
    onlyEmpty: false,
    series: [],
    apiUrl: DEFAULT_API_URL,
    keyword: '',
    targetValidPerPlatform: undefined,
    maxPages: DEFAULT_MAX_PAGES,
    maxPagesExplicit: false,
    emptyPageStop: DEFAULT_EMPTY_PAGE_STOP,
    emptyPageStopExplicit: false,
    maxRawPerPlatform: undefined,
    pageDelayMs: DEFAULT_PAGE_DELAY_MS,
    pageDelayMsExplicit: false,
    topUpExisting: false,
    topUpExistingExplicit: false,
    targetOverrides: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      options.help = true;
    } else if (token === '--verbose' || token === '-v') {
      options.verbose = true;
    } else if (token === '--apply') {
      options.apply = true;
    } else if (token === '--platform') {
      options.platform = parsePlatformMode(argv[++i], '--platform');
    } else if (token.startsWith('--platform=')) {
      options.platform = parsePlatformMode(token.slice('--platform='.length), '--platform');
    } else if (token === '--save-raw') {
      const value = argv[++i];
      if (!value || !String(value).trim()) {
        throw new Error('参数 --save-raw 缺少快照文件路径');
      }
      options.saveRaw = String(value).trim();
    } else if (token.startsWith('--save-raw=')) {
      const value = token.slice('--save-raw='.length).trim();
      if (!value) {
        throw new Error('参数 --save-raw 缺少快照文件路径');
      }
      options.saveRaw = value;
    } else if (token === '--replay-raw') {
      const value = argv[++i];
      if (!value || !String(value).trim()) {
        throw new Error('参数 --replay-raw 缺少快照文件路径');
      }
      options.replayRaw = String(value).trim();
    } else if (token.startsWith('--replay-raw=')) {
      const value = token.slice('--replay-raw='.length).trim();
      if (!value) {
        throw new Error('参数 --replay-raw 缺少快照文件路径');
      }
      options.replayRaw = value;
    } else if (token === '--limit') {
      options.limit = parseBoundedInt(argv[++i], 1, 50, '--limit');
    } else if (token.startsWith('--limit=')) {
      options.limit = parseBoundedInt(token.slice('--limit='.length), 1, 50, '--limit');
    } else if (token === '--taobao-limit') {
      options.taobaoLimit = parseBoundedInt(argv[++i], 0, 50, '--taobao-limit');
    } else if (token.startsWith('--taobao-limit=')) {
      options.taobaoLimit = parseBoundedInt(
        token.slice('--taobao-limit='.length),
        0,
        50,
        '--taobao-limit',
      );
    } else if (token === '--pdd-limit') {
      options.pddLimit = parseBoundedInt(argv[++i], 0, 50, '--pdd-limit');
    } else if (token.startsWith('--pdd-limit=')) {
      options.pddLimit = parseBoundedInt(token.slice('--pdd-limit='.length), 0, 50, '--pdd-limit');
    } else if (token === '--delay') {
      options.delay = parseBoundedInt(argv[++i], 0, 60_000, '--delay');
      options.delayExplicit = true;
    } else if (token.startsWith('--delay=')) {
      options.delay = parseBoundedInt(token.slice('--delay='.length), 0, 60_000, '--delay');
      options.delayExplicit = true;
    } else if (token === '--delay-ms') {
      options.delay = parseBoundedInt(argv[++i], 0, 60_000, '--delay-ms');
      options.delayExplicit = true;
    } else if (token.startsWith('--delay-ms=')) {
      options.delay = parseBoundedInt(token.slice('--delay-ms='.length), 0, 60_000, '--delay-ms');
      options.delayExplicit = true;
    } else if (token === '--pdd-delay') {
      options.pddDelay = parseBoundedInt(argv[++i], 0, 60_000, '--pdd-delay');
    } else if (token.startsWith('--pdd-delay=')) {
      options.pddDelay = parseBoundedInt(
        token.slice('--pdd-delay='.length),
        0,
        60_000,
        '--pdd-delay',
      );
    } else if (token === '--max-skus') {
      options.maxSkus = parseBoundedInt(argv[++i], 1, MAX_SKU_LIMIT, '--max-skus');
    } else if (token.startsWith('--max-skus=')) {
      options.maxSkus = parseBoundedInt(
        token.slice('--max-skus='.length),
        1,
        MAX_SKU_LIMIT,
        '--max-skus',
      );
    } else if (token === '--sku-limit') {
      options.maxSkus = parseBoundedInt(argv[++i], 1, MAX_SKU_LIMIT, '--sku-limit');
    } else if (token.startsWith('--sku-limit=')) {
      options.maxSkus = parseBoundedInt(
        token.slice('--sku-limit='.length),
        1,
        MAX_SKU_LIMIT,
        '--sku-limit',
      );
    } else if (token === '--offset') {
      options.offset = parseBoundedInt(argv[++i], 0, MAX_OFFSET, '--offset');
    } else if (token.startsWith('--offset=')) {
      options.offset = parseBoundedInt(token.slice('--offset='.length), 0, MAX_OFFSET, '--offset');
    } else if (token === '--only-empty') {
      options.onlyEmpty = true;
    } else if (token === '--series') {
      options.series.push(...parseSeriesList(argv[++i], '--series'));
    } else if (token.startsWith('--series=')) {
      options.series.push(...parseSeriesList(token.slice('--series='.length), '--series'));
    } else if (token === '--target-valid-per-platform') {
      options.targetValidPerPlatform = parseBoundedInt(
        argv[++i],
        1,
        50,
        '--target-valid-per-platform',
      );
    } else if (token.startsWith('--target-valid-per-platform=')) {
      options.targetValidPerPlatform = parseBoundedInt(
        token.slice('--target-valid-per-platform='.length),
        1,
        50,
        '--target-valid-per-platform',
      );
    } else if (token === '--max-pages') {
      options.maxPages = parseBoundedInt(argv[++i], 1, 5, '--max-pages');
      options.maxPagesExplicit = true;
    } else if (token.startsWith('--max-pages=')) {
      options.maxPages = parseBoundedInt(token.slice('--max-pages='.length), 1, 5, '--max-pages');
      options.maxPagesExplicit = true;
    } else if (token === '--empty-page-stop') {
      options.emptyPageStop = parseBoundedInt(argv[++i], 1, 3, '--empty-page-stop');
      options.emptyPageStopExplicit = true;
    } else if (token.startsWith('--empty-page-stop=')) {
      options.emptyPageStop = parseBoundedInt(
        token.slice('--empty-page-stop='.length),
        1,
        3,
        '--empty-page-stop',
      );
      options.emptyPageStopExplicit = true;
    } else if (token === '--max-raw-per-platform') {
      options.maxRawPerPlatform = parseBoundedInt(argv[++i], 1, 200, '--max-raw-per-platform');
    } else if (token.startsWith('--max-raw-per-platform=')) {
      options.maxRawPerPlatform = parseBoundedInt(
        token.slice('--max-raw-per-platform='.length),
        1,
        200,
        '--max-raw-per-platform',
      );
    } else if (token === '--page-delay-ms') {
      options.pageDelayMs = parseBoundedInt(argv[++i], 0, 10_000, '--page-delay-ms');
      options.pageDelayMsExplicit = true;
    } else if (token.startsWith('--page-delay-ms=')) {
      options.pageDelayMs = parseBoundedInt(
        token.slice('--page-delay-ms='.length),
        0,
        10_000,
        '--page-delay-ms',
      );
      options.pageDelayMsExplicit = true;
    } else if (token === '--top-up-existing') {
      options.topUpExisting = true;
      options.topUpExistingExplicit = true;
    } else if (token === '--target-overrides') {
      const value = argv[++i];
      if (!value || !String(value).trim()) {
        throw new Error('参数 --target-overrides 缺少配置文件路径');
      }
      options.targetOverrides = String(value).trim();
    } else if (token.startsWith('--target-overrides=')) {
      const value = token.slice('--target-overrides='.length).trim();
      if (!value) {
        throw new Error('参数 --target-overrides 缺少配置文件路径');
      }
      options.targetOverrides = value;
    } else if (token === '--api-url' && argv[i + 1]) {
      options.apiUrl = argv[++i].trim();
    } else if (token.startsWith('--api-url=')) {
      options.apiUrl = token.slice('--api-url='.length).trim();
    } else if (token === '--keyword' && argv[i + 1]) {
      options.keyword = argv[++i].trim();
    } else if (token.startsWith('--keyword=')) {
      options.keyword = token.slice('--keyword='.length).trim();
    }
  }

  options.apiUrl = (options.apiUrl || DEFAULT_API_URL).replace(/\/+$/, '');
  if (options.saveRaw && options.replayRaw) {
    throw new Error('参数 --save-raw 与 --replay-raw 不能同时使用');
  }
  return options;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateOverrideEntry(raw, label) {
  if (!isPlainObject(raw)) {
    throw new Error(`--target-overrides 配置项 ${label} 必须为 JSON 对象`);
  }
  const entry = {};
  if (raw.targetValidPerPlatform !== undefined) {
    entry.targetValidPerPlatform = parseBoundedInt(
      raw.targetValidPerPlatform,
      1,
      50,
      `${label}.targetValidPerPlatform`,
    );
  }
  if (raw.maxPages !== undefined) {
    entry.maxPages = parseBoundedInt(raw.maxPages, 1, 5, `${label}.maxPages`);
  }
  if (raw.emptyPageStop !== undefined) {
    entry.emptyPageStop = parseBoundedInt(raw.emptyPageStop, 1, 3, `${label}.emptyPageStop`);
  }
  if (raw.maxRawPerPlatform !== undefined) {
    entry.maxRawPerPlatform = parseBoundedInt(
      raw.maxRawPerPlatform,
      1,
      200,
      `${label}.maxRawPerPlatform`,
    );
  }
  if (raw.pageDelayMs !== undefined) {
    entry.pageDelayMs = parseBoundedInt(raw.pageDelayMs, 0, 10_000, `${label}.pageDelayMs`);
  }
  if (raw.topUpExisting !== undefined) {
    if (typeof raw.topUpExisting !== 'boolean') {
      throw new Error(`--target-overrides 配置项 ${label}.topUpExisting 必须为布尔值`);
    }
    entry.topUpExisting = raw.topUpExisting;
  }
  return entry;
}

function validateOverrideMap(raw, sectionName) {
  if (raw === undefined) {
    return {};
  }
  if (!isPlainObject(raw)) {
    throw new Error(`--target-overrides 配置节 ${sectionName} 必须为 JSON 对象`);
  }
  const result = {};
  for (const [key, value] of Object.entries(raw)) {
    const trimmedKey = key.trim();
    if (!trimmedKey) {
      continue;
    }
    result[trimmedKey] = validateOverrideEntry(value, `${sectionName}.${trimmedKey}`);
  }
  return result;
}

/**
 * 校验并标准化 --target-overrides 配置对象（支持 default / bySeries / byProductId / byKeyword）
 */
export function normalizeTargetOverridesConfig(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('--target-overrides 配置文件根节点必须为 JSON 对象');
  }
  return {
    default: raw.default !== undefined ? validateOverrideEntry(raw.default, 'default') : undefined,
    bySeries: validateOverrideMap(raw.bySeries, 'bySeries'),
    byProductId: validateOverrideMap(raw.byProductId, 'byProductId'),
    byKeyword: validateOverrideMap(raw.byKeyword, 'byKeyword'),
  };
}

/**
 * 从磁盘读取并校验 --target-overrides JSON 配置文件
 */
export function loadTargetOverrides(filePath) {
  const resolvedPath = resolve(process.cwd(), filePath);
  if (!existsSync(resolvedPath)) {
    throw new Error(`找不到 --target-overrides 配置文件: ${filePath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(resolvedPath, 'utf8'));
  } catch (error) {
    throw new Error(`解析 --target-overrides JSON 失败: ${sanitizeCliError(error)}`, {
      cause: error,
    });
  }
  return normalizeTargetOverridesConfig(parsed);
}

function findSeriesOverride(bySeries, productItem, target) {
  if (!bySeries || Object.keys(bySeries).length === 0) {
    return undefined;
  }
  const normalizedProductSeries = normalizeLookupText(productItem?.series);
  if (normalizedProductSeries) {
    for (const [key, entry] of Object.entries(bySeries)) {
      if (normalizeLookupText(key) === normalizedProductSeries) {
        return entry;
      }
    }
  }
  const candidateItem = productItem ?? {
    name: target?.name,
    series: target?.series,
  };
  const sortedEntries = Object.entries(bySeries).sort((a, b) => b[0].length - a[0].length);
  for (const [key, entry] of sortedEntries) {
    if (matchesSeriesFilter(candidateItem, [key])) {
      return entry;
    }
  }
  return undefined;
}

function findKeywordOverride(byKeyword, keyword) {
  if (!byKeyword || !keyword) {
    return undefined;
  }
  if (Object.prototype.hasOwnProperty.call(byKeyword, keyword)) {
    return byKeyword[keyword];
  }
  const normalizedKw = normalizeLookupText(keyword);
  if (!normalizedKw) {
    return undefined;
  }
  for (const [key, entry] of Object.entries(byKeyword)) {
    if (normalizeLookupText(key) === normalizedKw) {
      return entry;
    }
  }
  return undefined;
}

function applyPaginationLayer(acc, layer) {
  if (!layer) {
    return;
  }
  if (layer.targetValidPerPlatform !== undefined) {
    acc.targetValidPerPlatform = layer.targetValidPerPlatform;
  }
  if (layer.maxPages !== undefined) {
    acc.maxPages = layer.maxPages;
  }
  if (layer.emptyPageStop !== undefined) {
    acc.emptyPageStop = layer.emptyPageStop;
  }
  if (layer.maxRawPerPlatform !== undefined) {
    acc.maxRawPerPlatform = layer.maxRawPerPlatform;
  }
  if (layer.pageDelayMs !== undefined) {
    acc.pageDelayMs = layer.pageDelayMs;
  }
  if (layer.topUpExisting !== undefined) {
    acc.topUpExisting = layer.topUpExisting;
  }
}

/**
 * 解析单个目标最终生效的动态分页参数（无 targetValidPerPlatform 时返回 null）
 * 优先级：byProductId > byKeyword > bySeries > default > CLI 选项
 */
export function resolveTargetPaginationConfig(target, cliOptions, overrides, productItem) {
  const acc = {
    targetValidPerPlatform: undefined,
    maxPages: undefined,
    emptyPageStop: undefined,
    maxRawPerPlatform: undefined,
    pageDelayMs: undefined,
    topUpExisting: undefined,
  };

  // 1. CLI 选项（最低优先级）
  if (cliOptions) {
    applyPaginationLayer(acc, {
      targetValidPerPlatform: cliOptions.targetValidPerPlatform,
      maxPages:
        cliOptions.maxPages !== undefined && cliOptions.maxPagesExplicit !== false
          ? cliOptions.maxPages
          : undefined,
      emptyPageStop:
        cliOptions.emptyPageStop !== undefined && cliOptions.emptyPageStopExplicit !== false
          ? cliOptions.emptyPageStop
          : undefined,
      maxRawPerPlatform: cliOptions.maxRawPerPlatform,
      pageDelayMs:
        cliOptions.pageDelayMs !== undefined && cliOptions.pageDelayMsExplicit !== false
          ? cliOptions.pageDelayMs
          : undefined,
      topUpExisting:
        cliOptions.topUpExisting !== undefined && cliOptions.topUpExistingExplicit !== false
          ? cliOptions.topUpExisting
          : undefined,
    });
  }

  // 2. default -> bySeries -> byKeyword -> byProductId（逐层向上覆盖）
  if (overrides) {
    applyPaginationLayer(acc, overrides.default);
    applyPaginationLayer(acc, findSeriesOverride(overrides.bySeries, productItem, target));
    applyPaginationLayer(acc, findKeywordOverride(overrides.byKeyword, target?.keyword));
    const productId = normalizeProductId(target?.targetProductId);
    if (
      productId &&
      overrides.byProductId &&
      Object.prototype.hasOwnProperty.call(overrides.byProductId, productId)
    ) {
      applyPaginationLayer(acc, overrides.byProductId[productId]);
    }
  }

  if (acc.targetValidPerPlatform === undefined) {
    return null;
  }

  return {
    targetValidPerPlatform: acc.targetValidPerPlatform,
    maxPages: acc.maxPages ?? DEFAULT_MAX_PAGES,
    emptyPageStop: acc.emptyPageStop ?? DEFAULT_EMPTY_PAGE_STOP,
    ...(acc.maxRawPerPlatform !== undefined ? { maxRawPerPlatform: acc.maxRawPerPlatform } : {}),
    pageDelayMs: acc.pageDelayMs ?? DEFAULT_PAGE_DELAY_MS,
    topUpExisting: acc.topUpExisting ?? false,
  };
}

/**
 * 解析按平台最终生效的抓取条数与目标间延迟配置（支持 --platform taobao / pdd 单平台隔离模式）
 */
export function resolveEffectivePlatformConfig(options) {
  const platform = options?.platform ?? 'all';
  const limit = Number.isFinite(options?.limit) ? options.limit : DEFAULT_LIMIT;

  if (platform === 'taobao' && options?.pddLimit !== undefined && options.pddLimit > 0) {
    throw new Error('单平台模式 --platform taobao 不能与 --pdd-limit > 0 同时使用');
  }
  if (platform === 'pdd' && options?.taobaoLimit !== undefined && options.taobaoLimit > 0) {
    throw new Error('单平台模式 --platform pdd 不能与 --taobao-limit > 0 同时使用');
  }

  const taobaoLimit =
    platform === 'pdd' ? 0 : options?.taobaoLimit !== undefined ? options.taobaoLimit : limit;
  const pddLimit =
    platform === 'taobao'
      ? 0
      : options?.pddLimit !== undefined
        ? options.pddLimit
        : Math.min(limit, DEFAULT_PDD_CONSERVATIVE_LIMIT);
  const baseDelay = Number.isFinite(options?.delay) ? options.delay : DEFAULT_DELAY_MS;
  const pddActive = pddLimit > 0;

  let effectiveDelay = baseDelay;
  if (pddActive) {
    if (options?.pddDelay !== undefined) {
      effectiveDelay = Math.max(baseDelay, options.pddDelay);
    } else if (options?.delayExplicit === false) {
      effectiveDelay = Math.max(baseDelay, DEFAULT_PDD_CONSERVATIVE_DELAY_MS);
    }
  }

  const limitByPlatform = {};
  if (platform === 'pdd' || options?.taobaoLimit !== undefined || taobaoLimit !== limit) {
    limitByPlatform.TAOBAO = taobaoLimit;
  }
  if (platform === 'taobao' || options?.pddLimit !== undefined || pddLimit !== limit) {
    limitByPlatform.PINDUODUO = pddLimit;
  }

  return {
    platform,
    limit,
    taobaoLimit,
    pddLimit,
    effectiveDelay,
    limitByPlatform: Object.keys(limitByPlatform).length > 0 ? limitByPlatform : undefined,
  };
}

function sleep(ms) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function unwrapApiResponse(payload) {
  if (
    payload &&
    typeof payload === 'object' &&
    typeof payload.code === 'number' &&
    'data' in payload
  ) {
    if (payload.code !== 0) {
      throw new Error(`API 返回错误 code=${payload.code} message=${payload.message ?? 'unknown'}`);
    }
    return payload.data;
  }
  return payload;
}

async function fetchJson(url, init = {}) {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const detail = parsed?.message ?? text.slice(0, 200) ?? response.statusText;
    throw new Error(`HTTP ${response.status} ${detail}`);
  }
  return unwrapApiResponse(parsed);
}

export async function fetchAllProducts(apiUrl, fetchJsonFn = fetchJson) {
  const allItems = [];
  const seenIds = new Set();
  let page = 1;

  while (page <= MAX_PRODUCTS_PAGES) {
    const url = `${apiUrl}/products?page=${page}&pageSize=${PRODUCTS_PAGE_SIZE}&sort=${CATALOG_FETCH_SORT}`;
    const data = await fetchJsonFn(url, { method: 'GET' });
    const items = Array.isArray(data?.items) ? data.items : [];

    let added = 0;
    for (const item of items) {
      const id = item?.id;
      if (id && seenIds.has(id)) {
        continue;
      }
      if (id) {
        seenIds.add(id);
      }
      allItems.push(item);
      added += 1;
    }

    const hasMore = Boolean(data?.hasMore) && added > 0;
    if (!hasMore) {
      break;
    }
    page += 1;
  }

  return allItems;
}

export function buildDiscoverRequestBody(keyword, limit, apply, requestOptions = {}) {
  return {
    keyword,
    limitPerPlatform: limit,
    dryRun: !apply,
    ...(requestOptions?.limitByPlatform ? { limitByPlatform: requestOptions.limitByPlatform } : {}),
    ...(requestOptions?.targetProductId !== undefined
      ? { targetProductId: requestOptions.targetProductId }
      : {}),
    ...(requestOptions?.targetValidPerPlatform !== undefined
      ? { targetValidPerPlatform: requestOptions.targetValidPerPlatform }
      : {}),
    ...(requestOptions?.maxPages !== undefined ? { maxPages: requestOptions.maxPages } : {}),
    ...(requestOptions?.emptyPageStop !== undefined
      ? { emptyPageStop: requestOptions.emptyPageStop }
      : {}),
    ...(requestOptions?.maxRawPerPlatform !== undefined
      ? { maxRawPerPlatform: requestOptions.maxRawPerPlatform }
      : {}),
    ...(requestOptions?.pageDelayMs !== undefined
      ? { pageDelayMs: requestOptions.pageDelayMs }
      : {}),
    ...(requestOptions?.topUpExisting !== undefined
      ? { topUpExisting: requestOptions.topUpExisting }
      : {}),
  };
}

async function discoverKeyword(apiUrl, adminToken, keyword, limit, apply, requestOptions = {}) {
  const headers = {
    'content-type': 'application/json',
    ...(adminToken ? { 'x-admin-token': adminToken } : {}),
  };
  const body = buildDiscoverRequestBody(keyword, limit, apply, requestOptions);
  return fetchJson(`${apiUrl}/matching/discover`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

/**
 * 调用后端 /matching/classify 对本地原始报价列表执行纯匹配归类（零外部淘宝/拼多多 API 请求）
 */
async function classifyRawOffers(apiUrl, adminToken, offers, apply, requestOptions = {}) {
  const safeOffers = Array.isArray(offers) ? offers : [];
  if (safeOffers.length === 0) {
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
  const headers = {
    'content-type': 'application/json',
    ...(adminToken ? { 'x-admin-token': adminToken } : {}),
  };
  const body = {
    offers: safeOffers,
    dryRun: !apply,
    ...(requestOptions?.targetProductId ? { targetProductId: requestOptions.targetProductId } : {}),
  };
  return fetchJson(`${apiUrl}/matching/classify`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

/**
 * 从单次 discover 报告的 matched / ambiguous / unmatched / rejected 完整还原原始 NormalizedOffer 列表
 */
export function extractRawOffersFromReport(report) {
  const offers = [];
  const sections = [report?.matched, report?.ambiguous, report?.unmatched, report?.rejected];
  for (const section of sections) {
    if (!Array.isArray(section)) continue;
    for (const entry of section) {
      if (entry?.offer && typeof entry.offer === 'object') {
        offers.push(entry.offer);
      }
    }
  }
  return offers;
}

function sanitizeByPlatformForSnapshot(byPlatform) {
  if (!byPlatform || typeof byPlatform !== 'object') {
    return undefined;
  }
  const sanitized = {};
  for (const [platform, stat] of Object.entries(byPlatform)) {
    if (!stat || typeof stat !== 'object') continue;
    sanitized[platform] = {
      ...stat,
      ...(stat.errorMessage ? { errorMessage: sanitizeCliError(stat.errorMessage, 120) } : {}),
    };
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

/**
 * 构建单条 SKU 原始快照记录（用于 --save-raw 落盘与 --replay-raw 离线回放）
 */
export function buildRawSnapshotRecord(target, report, savedAt = new Date().toISOString()) {
  return {
    version: 1,
    savedAt,
    target: {
      name: target?.name ?? '',
      keyword: target?.keyword ?? '',
      targetProductId: normalizeProductId(target?.targetProductId),
      targetStatus: target?.targetStatus ?? 'unknown',
    },
    rawOffers: extractRawOffersFromReport(report),
    ...(report?.byPlatform ? { byPlatform: sanitizeByPlatformForSnapshot(report.byPlatform) } : {}),
    ...(report?.paginationByPlatform ? { paginationByPlatform: report.paginationByPlatform } : {}),
  };
}

function isJsonlPath(filePath) {
  return typeof filePath === 'string' && /\.jsonl$/i.test(filePath.trim());
}

/**
 * 读取本地 raw 快照文件（自动兼容 JSONL 按行与 JSON { records } / 数组格式）
 */
export function loadRawSnapshotFile(filePath) {
  const resolvedPath = resolve(process.cwd(), filePath);
  if (!existsSync(resolvedPath)) {
    throw new Error(`找不到 --replay-raw 快照文件: ${filePath}`);
  }
  const content = readFileSync(resolvedPath, 'utf8');
  const trimmed = content.trim();
  if (!trimmed) {
    return [];
  }

  if (isJsonlPath(resolvedPath) || (!trimmed.startsWith('[') && !trimmed.startsWith('{'))) {
    const records = [];
    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx].trim();
      if (!line) continue;
      try {
        records.push(JSON.parse(line));
      } catch (error) {
        throw new Error(
          `解析 --replay-raw JSONL 第 ${idx + 1} 行失败: ${sanitizeCliError(error)}`,
          { cause: error },
        );
      }
    }
    return records;
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // 兼容无 .jsonl 扩展名但实际为 JSONL 多行对象的文件
    const records = [];
    for (const line of content.split(/\r?\n/)) {
      const item = line.trim();
      if (!item) continue;
      records.push(JSON.parse(item));
    }
    return records;
  }

  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.records)) {
    return parsed.records;
  }
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.rawOffers)) {
    return [parsed];
  }
  throw new Error('--replay-raw 快照文件格式无效，需要 JSONL、记录数组或包含 records 的 JSON 对象');
}

/**
 * 按 --platform 过滤离线回放中的 rawOffers，并生成离线按平台统计
 */
export function filterRawOffersByPlatform(rawOffers, platformMode = 'all') {
  const safeOffers = Array.isArray(rawOffers) ? rawOffers : [];
  if (platformMode === 'taobao') {
    return safeOffers.filter((offer) => offer?.platform === 'TAOBAO');
  }
  if (platformMode === 'pdd') {
    return safeOffers.filter((offer) => offer?.platform === 'PINDUODUO');
  }
  return safeOffers;
}

function buildReplayByPlatformStats(offers, platformMode = 'all') {
  const counts = { TAOBAO: 0, PINDUODUO: 0 };
  for (const offer of offers) {
    if (offer?.platform === 'TAOBAO' || offer?.platform === 'PINDUODUO') {
      counts[offer.platform] += 1;
    }
  }
  return {
    TAOBAO:
      platformMode === 'pdd'
        ? {
            platform: 'TAOBAO',
            status: 'skipped',
            rawCount: 0,
            durationMs: 0,
            retryCount: 0,
            errorCode: 'LIMIT_ZERO',
          }
        : {
            platform: 'TAOBAO',
            status: 'ok',
            rawCount: counts.TAOBAO,
            durationMs: 0,
            retryCount: 0,
          },
    PINDUODUO:
      platformMode === 'taobao'
        ? {
            platform: 'PINDUODUO',
            status: 'skipped',
            rawCount: 0,
            durationMs: 0,
            retryCount: 0,
            errorCode: 'LIMIT_ZERO',
          }
        : {
            platform: 'PINDUODUO',
            status: 'ok',
            rawCount: counts.PINDUODUO,
            durationMs: 0,
            retryCount: 0,
          },
  };
}

export const DISCOVER_TABLE_HEADER =
  'name | keyword | input | matched | target | cross | persisted | coversUpdated';

/**
 * 归一化商品 ID：仅接受非空字符串，其余一律视为缺失（null）
 */
export function normalizeProductId(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * 统一反查与去重文本规范化（NFKC + 压缩含全角/不换行空白 + 小写）
 */
export function normalizeLookupText(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .normalize('NFKC')
    .replace(/[\s\u3000\u00A0]+/g, ' ')
    .trim()
    .toLowerCase();
}

function resolveUniqueProduct(candidates) {
  if (candidates.length === 0) {
    return { status: 'none', productId: null, productName: null };
  }

  const distinctIds = new Set();
  let missingIdCount = 0;
  let firstName = null;

  for (const item of candidates) {
    if (firstName === null && typeof item?.name === 'string' && item.name.trim()) {
      firstName = item.name.trim();
    }
    const id = normalizeProductId(item?.id);
    if (id) {
      distinctIds.add(id);
    } else {
      missingIdCount += 1;
    }
  }

  if (distinctIds.size === 1 && missingIdCount === 0) {
    return {
      status: 'unique',
      productId: [...distinctIds][0],
      productName: firstName,
    };
  }

  if (distinctIds.size === 0 && missingIdCount === 1) {
    return { status: 'missing_id', productId: null, productName: null };
  }

  return { status: 'ambiguous', productId: null, productName: null };
}

/**
 * 从标准商品列表中按严格优先级反查唯一目标商品：
 * 1) 精确 name 匹配
 * 2) 精确 buildSearchKeyword(item) 匹配
 * 3) 关键词按 buildSearchKeyword 清洗后与 buildSearchKeyword(item) 精确匹配
 * 4) 精确 modelCode 或 barcode 匹配
 * 任一层出现多商品歧义或缺 ID 时立即停止，不降级到更宽松层，不做模糊子串匹配。
 */
export function resolveTargetProduct(keyword, products) {
  const trimmedKeyword = typeof keyword === 'string' ? keyword.trim() : '';
  const normalizedKw = normalizeLookupText(trimmedKeyword);
  if (!normalizedKw || !Array.isArray(products) || products.length === 0) {
    return { productId: null, productName: null, reason: 'not_found' };
  }

  const normalizedCleanedKw = normalizeLookupText(buildSearchKeyword({ name: trimmedKeyword }));

  const tiers = [
    {
      reason: 'exact_name',
      match: (item) => normalizeLookupText(item?.name) === normalizedKw,
    },
    {
      reason: 'exact_keyword',
      match: (item) => normalizeLookupText(buildSearchKeyword(item)) === normalizedKw,
    },
    ...(normalizedCleanedKw &&
    normalizedCleanedKw.length >= 4 &&
    normalizedCleanedKw !== normalizedKw
      ? [
          {
            reason: 'cleaned_keyword',
            match: (item) => normalizeLookupText(buildSearchKeyword(item)) === normalizedCleanedKw,
          },
        ]
      : []),
    {
      reason: 'exact_code',
      match: (item) =>
        normalizeLookupText(item?.modelCode) === normalizedKw ||
        normalizeLookupText(item?.barcode) === normalizedKw,
    },
  ];

  for (const tier of tiers) {
    const matched = products.filter(tier.match);
    const resolved = resolveUniqueProduct(matched);
    if (resolved.status === 'unique') {
      return {
        productId: resolved.productId,
        productName: resolved.productName,
        reason: tier.reason,
      };
    }
    if (resolved.status === 'ambiguous') {
      return { productId: null, productName: null, reason: 'ambiguous' };
    }
    if (resolved.status === 'missing_id') {
      return { productId: null, productName: null, reason: 'missing_id' };
    }
  }

  return { productId: null, productName: null, reason: 'not_found' };
}

/**
 * 判断商品是否当前无有效报价（兼容 GET /api/v1/products 的 ProductSummaryDto 及常见别名字段）
 */
export function isEmptyOfferProduct(item) {
  if (!item || typeof item !== 'object') {
    return true;
  }
  if (typeof item.offerCount === 'number' && Number.isFinite(item.offerCount)) {
    return item.offerCount <= 0;
  }
  if (typeof item.listingCount === 'number' && Number.isFinite(item.listingCount)) {
    return item.listingCount <= 0;
  }
  const lowest = item.lowestCnyPriceCents ?? item.lowestPriceCents ?? item.lowestPrice ?? null;
  return lowest === null || lowest === undefined;
}

/**
 * 判断商品是否命中 --series 过滤条件（大小写不敏感，匹配 series / category / name，支持常见简称别名）
 */
export function matchesSeriesFilter(item, seriesFilters) {
  if (!Array.isArray(seriesFilters) || seriesFilters.length === 0) {
    return true;
  }
  const haystack = [item?.series, item?.category, item?.name]
    .map((field) => normalizeLookupText(field))
    .filter(Boolean);
  if (haystack.length === 0) {
    return false;
  }

  for (const rawTerm of seriesFilters) {
    const normalizedTerm = normalizeLookupText(rawTerm);
    if (!normalizedTerm) {
      continue;
    }
    const candidates = SERIES_FILTER_ALIASES.get(normalizedTerm) ?? [normalizedTerm];
    for (const candidate of candidates) {
      if (haystack.some((text) => text.includes(candidate))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 对拉取的商品应用 --only-empty / --series 过滤，构建目标列表后应用 --offset / --max-skus 切片
 */
export function selectCatalogTargets(products, options = {}) {
  const safeProducts = Array.isArray(products) ? products : [];
  const onlyEmpty = Boolean(options?.onlyEmpty);
  const series = Array.isArray(options?.series) ? options.series : [];
  const offset = Number.isInteger(options?.offset) && options.offset > 0 ? options.offset : 0;
  const maxSkus =
    Number.isInteger(options?.maxSkus) && options.maxSkus > 0 ? options.maxSkus : undefined;

  const filteredProducts = safeProducts.filter((item) => {
    if (onlyEmpty && !isEmptyOfferProduct(item)) {
      return false;
    }
    if (series.length > 0 && !matchesSeriesFilter(item, series)) {
      return false;
    }
    return true;
  });

  const allTargets = buildCatalogTargets(filteredProducts);
  const afterOffset = offset > 0 ? allTargets.slice(offset) : allTargets;
  const targets = maxSkus !== undefined ? afterOffset.slice(0, maxSkus) : afterOffset;

  return {
    totalFetched: safeProducts.length,
    matchedProducts: filteredProducts.length,
    totalTargets: allTargets.length,
    targets,
    offset,
    maxSkus,
  };
}

/**
 * 基于单次拉取的标准商品快照构建检索目标列表：
 * - 遍历目标 SKU 时商品本身已持有唯一 product.id，直接透传 targetProductId（仅按有效 product.id 去重，不再因关键词相同合并丢失 targetProductId）
 * - 缺少有效 id 的商品仍按关键词去重并标记 targetStatus: 'missing_id' 以防误归属
 */
export function buildCatalogTargets(products) {
  if (!Array.isArray(products) || products.length === 0) {
    return [];
  }

  const targets = [];
  const seenProductIds = new Set();
  const seenMissingIdKeywords = new Set();

  for (const item of products) {
    const keyword = buildSearchKeyword(item);
    const dedupeKey = normalizeLookupText(keyword);
    if (!keyword || !dedupeKey) {
      continue;
    }

    const name =
      typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : '(未命名商品)';
    const id = normalizeProductId(item?.id);

    if (id) {
      if (seenProductIds.has(id)) {
        continue;
      }
      seenProductIds.add(id);
      targets.push({
        name,
        keyword,
        targetProductId: id,
        targetStatus: 'unique',
      });
    } else {
      if (seenMissingIdKeywords.has(dedupeKey)) {
        continue;
      }
      seenMissingIdKeywords.add(dedupeKey);
      targets.push({
        name,
        keyword,
        targetProductId: null,
        targetStatus: 'missing_id',
      });
    }
  }

  return targets;
}

/**
 * 拆分单次 discover 报告的命中统计：
 * - matched：总命中数（report.matched 长度）
 * - targetMatched：归属目标商品自身 productId 的命中数（目标未解析时为 null）
 * - crossMatched：落到库内其他商品 productId 的命中数（目标未解析时为 null）
 * - unknownTargetMatched：因目标商品未解析而无法归属的命中数
 * - unknownProductIdMatched：目标已解析但单条命中缺少有效 classification.productId 的数量
 * 恒等式：matched === (targetMatched ?? 0) + (crossMatched ?? 0) + unknownTargetMatched + unknownProductIdMatched
 */
export function classifyMatchBreakdown(report, targetProductId) {
  const resolvedTargetId = normalizeProductId(targetProductId);
  const input = Number(report?.totalInput ?? 0);
  const entries = Array.isArray(report?.matched) ? report.matched : [];
  const matched = entries.length;
  const persisted = Number(report?.persistedCount ?? 0);
  const coversUpdated = Number(report?.coversUpdated ?? 0);

  if (!resolvedTargetId) {
    return {
      input,
      matched,
      targetMatched: null,
      crossMatched: null,
      unknownTargetMatched: matched,
      unknownProductIdMatched: 0,
      targetResolved: false,
      persisted,
      coversUpdated,
    };
  }

  let targetMatched = 0;
  let crossMatched = 0;
  let unknownProductIdMatched = 0;

  for (const entry of entries) {
    const matchedProductId = normalizeProductId(entry?.classification?.productId);
    if (!matchedProductId) {
      unknownProductIdMatched += 1;
    } else if (matchedProductId === resolvedTargetId) {
      targetMatched += 1;
    } else {
      crossMatched += 1;
    }
  }

  return {
    input,
    matched,
    targetMatched,
    crossMatched,
    unknownTargetMatched: 0,
    unknownProductIdMatched,
    targetResolved: true,
    persisted,
    coversUpdated,
  };
}

function getOrderedPlatformKeys(byPlatform) {
  if (!byPlatform || typeof byPlatform !== 'object') {
    return [];
  }
  const present = Object.keys(byPlatform).filter(
    (k) => byPlatform[k] && typeof byPlatform[k] === 'object',
  );
  const ordered = [];
  for (const preferred of PLATFORM_DISPLAY_ORDER) {
    if (present.includes(preferred)) {
      ordered.push(preferred);
    }
  }
  for (const key of present) {
    if (!ordered.includes(key)) {
      ordered.push(key);
    }
  }
  return ordered;
}

/**
 * 格式化单目标的按平台状态片段：
 * 仅当任一平台失败、返回 0 条、被跳过或触发重试时返回非空字符串（如 TAOBAO=30(ok), PDD=0(err:RATE_LIMIT)）
 */
export function formatPlatformStatusInline(byPlatform) {
  const keys = getOrderedPlatformKeys(byPlatform);
  if (keys.length === 0) {
    return '';
  }

  const hasNotableState = keys.some((key) => {
    const stat = byPlatform[key];
    const rawCount = Number(stat?.rawCount ?? 0);
    const retryCount = Number(stat?.retryCount ?? 0);
    return stat?.status !== 'ok' || rawCount === 0 || retryCount > 0;
  });

  if (!hasNotableState) {
    return '';
  }

  return keys
    .map((key) => {
      const stat = byPlatform[key];
      const label = PLATFORM_SHORT_LABELS[key] ?? key;
      const rawCount = Number(stat?.rawCount ?? 0);
      const retryCount = Number(stat?.retryCount ?? 0);
      const retrySuffix = retryCount > 0 ? `,r=${retryCount}` : '';

      if (stat?.status === 'ok') {
        return `${label}=${rawCount}(ok${retrySuffix})`;
      }
      if (stat?.status === 'skipped') {
        const reason = stat?.errorCode ? `skip:${stat.errorCode}` : 'skip';
        return `${label}=${rawCount}(${reason})`;
      }
      const code = stat?.errorCode || 'ERR';
      return `${label}=${rawCount}(err:${code}${retrySuffix})`;
    })
    .join(', ');
}

export function accumulateByPlatform(byPlatformTotals, reportByPlatform) {
  const keys = getOrderedPlatformKeys(reportByPlatform);
  for (const platform of keys) {
    const stat = reportByPlatform[platform];
    if (!byPlatformTotals[platform]) {
      byPlatformTotals[platform] = {
        succeeded: 0,
        failed: 0,
        skipped: 0,
        totalRaw: 0,
        totalRetries: 0,
        errorCounts: {},
        skipCounts: {},
      };
    }
    const bucket = byPlatformTotals[platform];
    const rawCount = Number(stat?.rawCount ?? 0);
    const retryCount = Number(stat?.retryCount ?? 0);
    bucket.totalRaw += Number.isFinite(rawCount) ? rawCount : 0;
    bucket.totalRetries += Number.isFinite(retryCount) ? retryCount : 0;

    if (stat?.status === 'ok') {
      bucket.succeeded += 1;
    } else if (stat?.status === 'skipped') {
      bucket.skipped += 1;
      const skipCode =
        typeof stat?.errorCode === 'string' && stat.errorCode.trim() ? stat.errorCode.trim() : '';
      if (skipCode) {
        if (!bucket.skipCounts) {
          bucket.skipCounts = {};
        }
        bucket.skipCounts[skipCode] = (bucket.skipCounts[skipCode] ?? 0) + 1;
      }
    } else {
      bucket.failed += 1;
      const code =
        typeof stat?.errorCode === 'string' && stat.errorCode.trim()
          ? stat.errorCode.trim()
          : 'UNKNOWN_ERROR';
      if (!bucket.errorCounts[code]) {
        bucket.errorCounts[code] = {
          count: 0,
          sampleReason: stat?.errorMessage ? sanitizeCliError(stat.errorMessage, 80) : '',
        };
      }
      bucket.errorCounts[code].count += 1;
      if (!bucket.errorCounts[code].sampleReason && stat?.errorMessage) {
        bucket.errorCounts[code].sampleReason = sanitizeCliError(stat.errorMessage, 80);
      }
    }
  }
}

export function formatByPlatformSummary(byPlatformTotals) {
  const keys = getOrderedPlatformKeys(byPlatformTotals);
  if (keys.length === 0) {
    return [];
  }

  const lines = [
    '[db:discover] 平台汇总 (byPlatform):',
    'platform | succeeded | failed | skipped | totalRaw | totalRetries | topErrors',
  ];

  for (const platform of keys) {
    const bucket = byPlatformTotals[platform];
    const topErrors = Object.entries(bucket.errorCounts ?? {})
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 3)
      .map(([code, info]) =>
        info.sampleReason
          ? `${code}(${info.count}: ${info.sampleReason})`
          : `${code}(${info.count})`,
      );
    const topSkips = Object.entries(bucket.skipCounts ?? {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([code, count]) => `skip:${code}(${count})`);
    const detailItems = [...topErrors, ...topSkips];
    const topErrorsStr = detailItems.length > 0 ? detailItems.join(', ') : '-';
    lines.push(
      `${platform} | ${bucket.succeeded} | ${bucket.failed} | ${bucket.skipped} | ${bucket.totalRaw} | ${bucket.totalRetries} | ${topErrorsStr}`,
    );
  }

  return lines;
}

/**
 * 格式化动态分页模式下的按平台分页进度摘要：
 * 例如 TAOBAO=2p/20raw/5valid(target_reached), PDD=3p/30raw/3valid(max_pages_reached)
 */
export function formatPaginationStatusInline(paginationByPlatform) {
  const keys = getOrderedPlatformKeys(paginationByPlatform);
  if (keys.length === 0) {
    return '';
  }

  return keys
    .map((key) => {
      const stat = paginationByPlatform[key];
      const label = PLATFORM_SHORT_LABELS[key] ?? key;
      const pages = Number(stat?.pagesFetched ?? 0);
      const raw = Number(stat?.upstreamRawTotal ?? 0);
      const valid = Number(stat?.newValidTargetCount ?? 0);
      const existing = Number(stat?.existingTargetCount ?? 0);
      const validPart = existing > 0 ? `${existing}+${valid}valid` : `${valid}valid`;
      const stopReason = stat?.stopReason || 'unknown';
      const stopLabel =
        (stopReason === 'rate_limit_or_circuit' || stopReason === 'error') && stat?.errorCode
          ? `${stopReason}:${stat.errorCode}`
          : stopReason;
      return `${label}=${pages}p/${raw}raw/${validPart}(${stopLabel})`;
    })
    .join(', ');
}

export function formatDiscoverRow(target, breakdown, byPlatform, paginationByPlatform) {
  const targetCol = breakdown.targetResolved ? String(breakdown.targetMatched) : 'unknown';
  const crossCol = breakdown.targetResolved ? String(breakdown.crossMatched) : 'unknown';
  const base = `${target.name} | ${target.keyword} | ${breakdown.input} | ${breakdown.matched} | ${targetCol} | ${crossCol} | ${breakdown.persisted} | ${breakdown.coversUpdated}`;
  const inlinePagination = formatPaginationStatusInline(paginationByPlatform);
  if (inlinePagination) {
    return `${base} | ${inlinePagination}`;
  }
  const inlinePlatforms = formatPlatformStatusInline(byPlatform);
  return inlinePlatforms ? `${base} | ${inlinePlatforms}` : base;
}

function formatVerbosePrice(entry) {
  const cnyPriceCents = entry?.cnyPriceCents;
  if (typeof cnyPriceCents === 'number' && Number.isFinite(cnyPriceCents)) {
    return (cnyPriceCents / 100).toFixed(2);
  }
  const amount = entry?.offer?.originalPriceAmount;
  if (typeof amount === 'number' && Number.isFinite(amount)) {
    const currency = entry?.offer?.currency;
    if (!currency || currency === 'CNY') {
      return (amount / 100).toFixed(2);
    }
    return `${amount} ${currency}`;
  }
  return 'N/A';
}

function formatVerboseTitle(offer) {
  const raw = typeof offer?.title === 'string' ? offer.title.replace(/\s+/g, ' ').trim() : '';
  return raw || '(无标题)';
}

function formatVerbosePlatform(offer) {
  const platform = typeof offer?.platform === 'string' ? offer.platform.trim() : '';
  if (!platform) {
    return 'UNKNOWN';
  }
  return PLATFORM_SHORT_LABELS[platform] ?? platform;
}

function resolveVerboseProductLabel(productId, productNameById) {
  const id = normalizeProductId(productId);
  if (!id) {
    return 'unknown';
  }
  if (productNameById instanceof Map && productNameById.has(id)) {
    return productNameById.get(id);
  }
  return id;
}

function formatVerboseScore(score) {
  return typeof score === 'number' && Number.isFinite(score) ? score.toFixed(2) : 'N/A';
}

function formatTopCandidateSuffix(classification, productNameById) {
  const candidates = Array.isArray(classification?.candidates) ? classification.candidates : [];
  if (candidates.length === 0) {
    return '';
  }
  const top = candidates[0];
  const label = resolveVerboseProductLabel(top?.productId, productNameById);
  const score = formatVerboseScore(top?.score);
  return ` | top=${label} (${score})`;
}

/**
 * 格式化 --verbose 模式下的单目标报价明细（含 MATCHED / AMBIGUOUS / UNMATCHED / FILTERED）
 */
export function formatVerboseDetails(report, productNameById = new Map()) {
  const lines = [];
  const matched = Array.isArray(report?.matched) ? report.matched : [];
  const ambiguous = Array.isArray(report?.ambiguous) ? report.ambiguous : [];
  const unmatched = Array.isArray(report?.unmatched) ? report.unmatched : [];
  const rejected = Array.isArray(report?.rejected) ? report.rejected : [];

  for (const entry of matched) {
    const platform = formatVerbosePlatform(entry?.offer);
    const title = formatVerboseTitle(entry?.offer);
    const price = formatVerbosePrice(entry);
    const productLabel = resolveVerboseProductLabel(
      entry?.classification?.productId,
      productNameById,
    );
    const score = formatVerboseScore(entry?.classification?.score);
    lines.push(
      `  [${platform}] ${title} | price=${price} | status=MATCHED -> ${productLabel} (${score})`,
    );
  }

  for (const entry of ambiguous) {
    const platform = formatVerbosePlatform(entry?.offer);
    const title = formatVerboseTitle(entry?.offer);
    const price = formatVerbosePrice(entry);
    const reason = entry?.classification?.reason || 'unknown';
    const topSuffix = formatTopCandidateSuffix(entry?.classification, productNameById);
    lines.push(
      `  [${platform}] ${title} | price=${price} | status=AMBIGUOUS | reason=${reason}${topSuffix}`,
    );
  }

  for (const entry of unmatched) {
    const platform = formatVerbosePlatform(entry?.offer);
    const title = formatVerboseTitle(entry?.offer);
    const price = formatVerbosePrice(entry);
    const reason = entry?.classification?.reason || 'unknown';
    const topSuffix = formatTopCandidateSuffix(entry?.classification, productNameById);
    lines.push(
      `  [${platform}] ${title} | price=${price} | status=UNMATCHED | reason=${reason}${topSuffix}`,
    );
  }

  for (const entry of rejected) {
    const platform = formatVerbosePlatform(entry?.offer);
    const title = formatVerboseTitle(entry?.offer);
    const price = formatVerbosePrice(entry);
    const reason = entry?.reason || 'filtered';
    lines.push(`  [${platform}] ${title} | price=${price} | status=FILTERED | reason=${reason}`);
  }

  if (lines.length === 0) {
    lines.push('  (无报价明细)');
  }

  return lines;
}

export function formatDiscoverSummary(totals, modeLabel) {
  const hasResolvedTargets = totals.resolvedTargets > 0;
  const targetMatchedStr = hasResolvedTargets ? String(totals.targetMatched) : 'unknown';
  const crossMatchedStr = hasResolvedTargets ? String(totals.crossMatched) : 'unknown';

  const parts = [
    `[db:discover] 总计 (${modeLabel})`,
    `targets=${totals.targets}`,
    `failed=${totals.failed}`,
    `input=${totals.input}`,
    `matched=${totals.matched}`,
    `targetMatched=${targetMatchedStr}`,
    `crossMatched=${crossMatchedStr}`,
  ];

  if (totals.unresolvedTargets > 0 || totals.unknownTargetMatched > 0) {
    parts.push(`unknownTargets=${totals.unresolvedTargets}`);
    parts.push(`unknownTargetMatched=${totals.unknownTargetMatched}`);
  }
  if (totals.unknownProductIdMatched > 0) {
    parts.push(`unknownProductIdMatched=${totals.unknownProductIdMatched}`);
  }

  parts.push(`persisted=${totals.persisted}`);
  parts.push(`coversUpdated=${totals.coversUpdated}`);
  return parts.join(' ');
}

export async function runDiscover(options, deps = {}) {
  const fetchProducts = deps.fetchAllProducts ?? fetchAllProducts;
  const discoverFn = deps.discoverKeyword ?? discoverKeyword;
  const classifyFn = deps.classifyRawOffers ?? classifyRawOffers;
  const sleepFn = deps.sleep ?? sleep;
  const log = deps.log ?? console.log;
  const warn = deps.warn ?? console.warn;
  const logError = deps.error ?? console.error;
  const adminToken = deps.adminToken ?? loadAdminTokenFromEnv();
  const isReplayMode = Boolean(options.replayRaw);
  const modeLabel = isReplayMode
    ? options.apply
      ? 'APPLY/REPLAY'
      : 'DRY-RUN/REPLAY'
    : options.apply
      ? 'APPLY'
      : 'DRY-RUN';

  if (options.help) {
    log(DISCOVER_HELP_TEXT);
    return { targets: [], totals: null };
  }

  const effective = resolveEffectivePlatformConfig(options);
  const loadedOverrides =
    deps.targetOverrides ??
    (options.targetOverrides ? loadTargetOverrides(options.targetOverrides) : null);
  const paginationConfiguredGlobally =
    !isReplayMode && (options.targetValidPerPlatform !== undefined || loadedOverrides !== null);

  const startupBase = `[db:discover] 启动模式=${modeLabel} platform=${effective.platform} apiUrl=${options.apiUrl} limit=${effective.limit} taobaoLimit=${effective.taobaoLimit} pddLimit=${effective.pddLimit} delay=${isReplayMode ? 0 : effective.effectiveDelay}ms`;
  if (isReplayMode) {
    log(`${startupBase} replayRaw=${options.replayRaw} (零外部API请求)`);
  } else if (paginationConfiguredGlobally) {
    const targetValidLabel =
      options.targetValidPerPlatform !== undefined
        ? String(options.targetValidPerPlatform)
        : 'overrides';
    const maxPagesLabel = options.maxPages ?? DEFAULT_MAX_PAGES;
    const emptyStopLabel = options.emptyPageStop ?? DEFAULT_EMPTY_PAGE_STOP;
    const pageDelayLabel = options.pageDelayMs ?? DEFAULT_PAGE_DELAY_MS;
    const topUpSuffix = options.topUpExisting ? ' topUpExisting=true' : '';
    const overridesSuffix = options.targetOverrides ? ` overrides=${options.targetOverrides}` : '';
    const saveRawSuffix = options.saveRaw ? ` saveRaw=${options.saveRaw}` : '';
    log(
      `${startupBase} targetValid=${targetValidLabel} maxPages=${maxPagesLabel} emptyPageStop=${emptyStopLabel} pageDelay=${pageDelayLabel}ms${topUpSuffix}${overridesSuffix}${saveRawSuffix}`,
    );
  } else {
    const saveRawSuffix = options.saveRaw ? ` saveRaw=${options.saveRaw}` : '';
    log(`${startupBase}${saveRawSuffix}`);
  }

  let targets;
  const productNameById = new Map();
  const productById = new Map();
  const indexProducts = (products) => {
    if (!Array.isArray(products)) return;
    for (const item of products) {
      const id = normalizeProductId(item?.id);
      const name = typeof item?.name === 'string' ? item.name.trim() : '';
      if (id) {
        productById.set(id, item);
        if (name) {
          productNameById.set(id, name);
        }
      }
    }
  };

  if (isReplayMode) {
    try {
      const products = await fetchProducts(options.apiUrl);
      indexProducts(products);
    } catch (error) {
      warn(
        `[db:discover] 提示: 离线回放阶段拉取商品目录失败，将直接使用快照内目标信息: ${sanitizeCliError(error)}`,
      );
    }

    const rawRecords = deps.replayRecords ?? loadRawSnapshotFile(options.replayRaw);
    const normalizedFilterKeyword = normalizeLookupText(options.keyword);
    let filteredRecords = rawRecords.filter((rec) => {
      const recTarget = rec?.target ?? {};
      const recName = typeof recTarget.name === 'string' ? recTarget.name : '';
      const recKeyword = typeof recTarget.keyword === 'string' ? recTarget.keyword : '';
      const recProductId = normalizeProductId(recTarget.targetProductId);
      const productItem = recProductId ? productById.get(recProductId) : undefined;

      if (normalizedFilterKeyword) {
        const kwHit =
          normalizeLookupText(recKeyword) === normalizedFilterKeyword ||
          normalizeLookupText(recName) === normalizedFilterKeyword ||
          normalizeLookupText(recName).includes(normalizedFilterKeyword) ||
          normalizeLookupText(recKeyword).includes(normalizedFilterKeyword);
        if (!kwHit) return false;
      }

      if (Array.isArray(options.series) && options.series.length > 0) {
        const candidateItem = productItem ?? { name: recName, series: recTarget.series };
        if (!matchesSeriesFilter(candidateItem, options.series)) {
          return false;
        }
      }
      return true;
    });

    const offset = Number.isInteger(options.offset) && options.offset > 0 ? options.offset : 0;
    if (offset > 0) {
      filteredRecords = filteredRecords.slice(offset);
    }
    if (Number.isInteger(options.maxSkus) && options.maxSkus > 0) {
      filteredRecords = filteredRecords.slice(0, options.maxSkus);
    }

    targets = filteredRecords.map((rec) => {
      const recTarget = rec?.target ?? {};
      return {
        name:
          typeof recTarget.name === 'string' && recTarget.name.trim()
            ? recTarget.name.trim()
            : recTarget.keyword || '(快照目标)',
        keyword:
          typeof recTarget.keyword === 'string' && recTarget.keyword.trim()
            ? recTarget.keyword.trim()
            : recTarget.name || '',
        targetProductId: normalizeProductId(recTarget.targetProductId),
        targetStatus: recTarget.targetStatus ?? (recTarget.targetProductId ? 'unique' : 'unknown'),
        replayRawOffers: Array.isArray(rec?.rawOffers) ? rec.rawOffers : [],
      };
    });

    log(
      `[db:discover] 离线回放加载: snapshotRecords=${rawRecords.length} selected=${targets.length} platform=${effective.platform}`,
    );
  } else if (options.keyword) {
    const keyword = options.keyword.slice(0, MAX_KEYWORD_LENGTH).trim();
    if (!keyword) {
      log('[db:discover] 未找到可检索的商品或关键词');
      return { targets: [], totals: null };
    }

    let resolved;
    try {
      const products = await fetchProducts(options.apiUrl);
      indexProducts(products);
      resolved = resolveTargetProduct(keyword, products);
    } catch (error) {
      const message = sanitizeCliError(error);
      warn(
        `[db:discover] 警告: 反查标准商品失败，将仅展示总命中（target/cross 标示为 unknown）: ${message}`,
      );
      resolved = { productId: null, productName: null, reason: 'fetch_failed' };
    }

    targets = [
      {
        name: resolved.productName || keyword,
        keyword,
        targetProductId: resolved.productId,
        targetStatus: resolved.reason,
      },
    ];

    const singleTarget = targets[0];
    const singleProduct = singleTarget.targetProductId
      ? productById.get(singleTarget.targetProductId)
      : undefined;
    const singlePagination = resolveTargetPaginationConfig(
      singleTarget,
      options,
      loadedOverrides,
      singleProduct,
    );
    if (singlePagination && !normalizeProductId(singleTarget.targetProductId)) {
      throw new Error(
        `启用动态分页 (--target-valid-per-platform) 时必须唯一解析目标商品 ID，但关键词 "${keyword}" 未能唯一匹配标准商品 (reason=${singleTarget.targetStatus})`,
      );
    }
  } else {
    const products = await fetchProducts(options.apiUrl);
    indexProducts(products);
    const selection = selectCatalogTargets(products, options);
    targets = selection.targets;
    const seriesLabel =
      Array.isArray(options.series) && options.series.length > 0 ? options.series.join(',') : 'ALL';
    log(
      `[db:discover] 目标筛选: fetched=${selection.totalFetched} matched=${selection.matchedProducts} targets=${selection.totalTargets} selected=${targets.length} onlyEmpty=${Boolean(options.onlyEmpty)} series=${seriesLabel} offset=${selection.offset} maxSkus=${selection.maxSkus ?? 'ALL'}`,
    );
  }

  if (targets.length === 0) {
    log('[db:discover] 未找到可检索的商品或关键词');
    return { targets: [], totals: null };
  }

  log(DISCOVER_TABLE_HEADER);

  const totals = {
    targets: targets.length,
    resolvedTargets: 0,
    unresolvedTargets: 0,
    failed: 0,
    input: 0,
    matched: 0,
    targetMatched: 0,
    crossMatched: 0,
    unknownTargetMatched: 0,
    unknownProductIdMatched: 0,
    persisted: 0,
    coversUpdated: 0,
    byPlatform: {},
  };

  for (const target of targets) {
    if (normalizeProductId(target.targetProductId)) {
      totals.resolvedTargets += 1;
    } else {
      totals.unresolvedTargets += 1;
    }
  }

  const saveRawPath = options.saveRaw ? resolve(process.cwd(), options.saveRaw) : null;
  const saveRawAsJsonl = saveRawPath ? isJsonlPath(saveRawPath) : false;
  const savedRawRecords = [];
  if (saveRawPath) {
    mkdirSync(dirname(saveRawPath), { recursive: true });
    if (saveRawAsJsonl) {
      writeFileSync(saveRawPath, '', 'utf8');
    }
  }

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    const targetProduct = target.targetProductId
      ? productById.get(target.targetProductId)
      : undefined;
    const targetPagination = isReplayMode
      ? null
      : resolveTargetPaginationConfig(target, options, loadedOverrides, targetProduct);

    if (targetPagination && !normalizeProductId(target.targetProductId)) {
      totals.failed += 1;
      logError(
        `${target.name} | ${target.keyword} | ERROR: 动态分页要求唯一 targetProductId，跳过未唯一解析目标 (status=${target.targetStatus})`,
      );
      continue;
    }

    const requestOptions = targetPagination
      ? {
          ...(effective.limitByPlatform ? { limitByPlatform: effective.limitByPlatform } : {}),
          targetProductId: target.targetProductId,
          targetValidPerPlatform: targetPagination.targetValidPerPlatform,
          maxPages: targetPagination.maxPages,
          emptyPageStop: targetPagination.emptyPageStop,
          ...(targetPagination.maxRawPerPlatform !== undefined
            ? { maxRawPerPlatform: targetPagination.maxRawPerPlatform }
            : {}),
          pageDelayMs: targetPagination.pageDelayMs,
          topUpExisting: targetPagination.topUpExisting,
        }
      : effective.limitByPlatform
        ? { limitByPlatform: effective.limitByPlatform }
        : undefined;

    try {
      let report;
      if (isReplayMode) {
        const filteredOffers = filterRawOffersByPlatform(
          target.replayRawOffers,
          effective.platform,
        );
        const rawReport = await classifyFn(
          options.apiUrl,
          adminToken,
          filteredOffers,
          options.apply,
          { targetProductId: target.targetProductId },
        );
        report = {
          ...rawReport,
          byPlatform:
            rawReport?.byPlatform ?? buildReplayByPlatformStats(filteredOffers, effective.platform),
        };
      } else {
        report = await discoverFn(
          options.apiUrl,
          adminToken,
          target.keyword,
          effective.limit,
          options.apply,
          requestOptions,
        );
        if (saveRawPath) {
          const snapshotRecord = buildRawSnapshotRecord(target, report);
          savedRawRecords.push(snapshotRecord);
          if (saveRawAsJsonl) {
            appendFileSync(saveRawPath, `${JSON.stringify(snapshotRecord)}\n`, 'utf8');
          }
        }
      }
      const breakdown = classifyMatchBreakdown(report, target.targetProductId);

      totals.input += breakdown.input;
      totals.matched += breakdown.matched;
      if (breakdown.targetResolved) {
        totals.targetMatched += breakdown.targetMatched;
        totals.crossMatched += breakdown.crossMatched;
        totals.unknownProductIdMatched += breakdown.unknownProductIdMatched;
      } else {
        totals.unknownTargetMatched += breakdown.unknownTargetMatched;
      }
      totals.persisted += breakdown.persisted;
      totals.coversUpdated += breakdown.coversUpdated;

      if (report?.byPlatform) {
        accumulateByPlatform(totals.byPlatform, report.byPlatform);
      }

      log(formatDiscoverRow(target, breakdown, report?.byPlatform, report?.paginationByPlatform));
      if (options.verbose) {
        for (const detailLine of formatVerboseDetails(report, productNameById)) {
          log(detailLine);
        }
      }
    } catch (error) {
      totals.failed += 1;
      const message = sanitizeCliError(error, 200);
      logError(`${target.name} | ${target.keyword} | ERROR: ${message}`);
    }

    if (!isReplayMode && effective.effectiveDelay > 0 && i < targets.length - 1) {
      await sleepFn(effective.effectiveDelay);
    }
  }

  if (saveRawPath) {
    if (!saveRawAsJsonl) {
      const payload = {
        version: 1,
        savedAt: new Date().toISOString(),
        platform: effective.platform,
        records: savedRawRecords,
      };
      writeFileSync(saveRawPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    }
    log(`[db:discover] 原始快照已落盘: path=${options.saveRaw} records=${savedRawRecords.length}`);
  }

  log(formatDiscoverSummary(totals, modeLabel));
  const platformSummaryLines = formatByPlatformSummary(totals.byPlatform);
  for (const line of platformSummaryLines) {
    log(line);
  }
  if (totals.unresolvedTargets > 0) {
    log(
      `[db:discover] 提示: 有 ${totals.unresolvedTargets} 个检索目标未能反查到唯一标准商品，表格中 target/cross 以 unknown 标示且不计入 targetMatched/crossMatched`,
    );
  }
  if (!options.apply) {
    log('[db:discover] 当前为 dry-run 演练模式，未写入数据库；如需实际落库请追加 --apply');
  }

  return { targets, totals };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  await runDiscover(options);
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error('[db:discover] 执行失败:', sanitizeCliError(error, 200));
    process.exit(1);
  });
}
