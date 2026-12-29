import type { BlindBoxSpec, Grade, GundamFlag, Scale } from './matching.types';

/** 高达品牌词典（含第三方与非万代成品品牌，按长度/精确度排序；非万代品牌置于 BANDAI 之前确保硬隔离） */
export const GUNDAM_BRAND_PATTERNS: ReadonlyArray<{ key: string; patterns: readonly string[] }> = [
  { key: 'DABAN', patterns: ['大班', 'DABAN'] },
  { key: 'MCSHOW', patterns: ['MCSHOW'] },
  { key: 'MOSHOW', patterns: ['MOSHOW', '模寿'] },
  { key: 'THREEZERO', patterns: ['THREEZERO'] },
  { key: 'LONGTAOZI', patterns: ['龙桃子', 'LONGTAOZI'] },
  { key: 'GAOGAO', patterns: ['高高', 'GAOGAO'] },
  { key: 'MJH', patterns: ['模匠魂', 'MJH'] },
  { key: 'MOTOR_NUCLEAR', patterns: ['摩动核', '魔动核'] },
  { key: 'TIEXUE_TECH', patterns: ['铁血科技'] },
  { key: 'DAGOU', patterns: ['大狗模型'] },
  { key: 'JIAOYOU', patterns: ['胶友模型', '胶友模玩'] },
  { key: 'MOHE', patterns: ['模核工坊'] },
  { key: 'KUKU', patterns: ['库库'] },
  { key: 'XINGDONG', patterns: ['星动'] },
  { key: 'SEGA', patterns: ['SEGA', '世嘉'] },
  { key: 'KAIYODO', patterns: ['海洋堂', 'KAIYODO'] },
  { key: 'SENTINEL', patterns: ['千值练', 'SENTINEL'] },
  { key: 'BANDAI', patterns: ['BANDAI SPIRITS', 'BANDAI', '万代南梦宫', '万代'] },
];

/** 前置否定品牌/第三方灯组修饰词（在品牌与特征提取前遮罩，防止“非万代”“非海洋堂”“非kosmos”误提为正向品牌） */
export const NEGATED_BRAND_REGEX =
  /(?:非|不是)\s*(?:万代南梦宫|万代|BANDAI\s*SPIRITS|BANDAI|SEGA|世嘉|海洋堂|KAIYODO|千值练|SENTINEL|KOSMOS)(?![A-Z0-9])/gi;

/** 显式否定万代声明（若未识别出其他具体品牌，则映射为 NON_BANDAI 触发品牌硬隔离） */
export const NEGATED_BANDAI_REGEX =
  /(?:非|不是)\s*(?:万代南梦宫|万代|BANDAI(?:\s*SPIRITS)?)(?![A-Z0-9])/i;

/** 前置否定 PGU 声明（如“非pgu”：仅排除 PGU/Ver.2.0，不误伤 PG 1.0） */
export const NEGATED_PGU_REGEX =
  /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?PG(?:\s*UNLEASHED|U)(?![A-Z0-9])/gi;

/** 高达/成品线别参考比例映射（历史参考，Task 170 起取消按品类锁死固定比例互斥，具体比例差异仅在 SKU 显式标明比例时由 scale_mismatch 校验） */
export const GRADE_DEFAULT_SCALE: Readonly<Record<Grade, Scale | null>> = {
  PG: '1/60',
  MG: '1/100',
  MGEX: '1/100',
  MGSD: null,
  FM: '1/100',
  RE100: '1/100',
  RG: '1/144',
  HG: '1/144',
  HGUC: '1/144',
  HGCE: '1/144',
  HGIBO: '1/144',
  HGTWFM: '1/144',
  EG: '1/144',
  SD: null,
  METAL_ROBOT_SPIRITS: null,
  METAL_BUILD: null,
  ROBOT_SPIRITS: null,
  GFFMC: null,
  SOUL_OF_CHOGOKIN: null,
  CHOGOKIN: null,
  SHF: null,
  METAL_STRUCTURE: null,
  MEGA_SIZE: null,
  HIRM: null,
  FIGUARTS_ZERO: null,
  SR_CHOGOKIN: null,
};

/**
 * 全品类正向线别锚点词典（长前缀与父子串防撞优先）：
 * - 短英文代号（mb/rg/mg/hg/pg/shf/soc/eg/fm/sd）采用“左右不紧贴其他英文字母”边界，兼容 METALBUILDMB正义 / 王者之剑MB / MG1/100 / RG#09 / HG00，防误撞 combat / number / rgb
 * - DRAGON SCALE / 龙鳞 归入 METAL_BUILD
 * - METAL_ROBOT_SPIRITS 先于 ROBOT_SPIRITS；SR_CHOGOKIN 先于 SOUL_OF_CHOGOKIN 与 CHOGOKIN；FIGUARTS_ZERO 先于 SHF；MGEX/MGSD 先于 MG
 * - ver. A.N.I.M.E. 禁止单独准入 ROBOT_SPIRITS；铁魂 / 真骨雕 / GX-数字 默认仅小程序搜索映射、不单独作抓取硬准入
 */
export const GRADE_PATTERNS: ReadonlyArray<{ grade: Grade; regex: RegExp }> = [
  {
    grade: 'METAL_ROBOT_SPIRITS',
    regex: /METAL\s*ROBOT(?:\s*(?:魂|SPIRITS|TAMASHII))?|金属\s*ROBOT\s*魂|(?<![A-Z])MR\s*魂/gi,
  },
  {
    grade: 'METAL_BUILD',
    regex: /(?:MB\s*)?METAL\s*BUILD|DRAGON\s*SCALE|龙鳞|(?<![A-Z])MB(?![A-Z])/gi,
  },
  {
    grade: 'METAL_STRUCTURE',
    regex: /解体匠机|(?<![A-Z])METAL\s*STRUCTURE(?![A-Z])/gi,
  },
  {
    grade: 'ROBOT_SPIRITS',
    regex: /ROBOT\s*(?:魂|SPIRITS|TAMASHII)|(?<![A-Z])R\s*魂/gi,
  },
  {
    grade: 'GFFMC',
    regex: /(?<![A-Z])G\.?F\.?F\.?M\.?C\.?(?![A-Z])|FIX\s*FIGURATION|METAL\s*COMPOSITE|FIX金属/gi,
  },
  {
    grade: 'SR_CHOGOKIN',
    regex: /(?<![A-Z])SR\s*超合金|(?<![A-Z])SUPER\s*ROBOT\s*CHOGOKIN(?![A-Z])/gi,
  },
  {
    grade: 'SOUL_OF_CHOGOKIN',
    regex: /超合金魂|(?<![A-Z])SOUL\s*OF\s*CHOGOKIN(?![A-Z])|(?<![A-Z])S\.?O\.?C\.?(?![A-Z])/gi,
  },
  // 排除 CHOGOKIN∞ 等特殊衍生标识，且保持在 SR_CHOGOKIN / SOUL_OF_CHOGOKIN 之后避免误吞
  { grade: 'CHOGOKIN', regex: /超合金|(?<![A-Z])CHOGOKIN(?![A-Z0-9∞])/gi },
  {
    grade: 'FIGUARTS_ZERO',
    regex: /(?<![A-Z])FIGUARTS\s*ZERO(?:\s*EX)?(?![A-Z])/gi,
  },
  {
    grade: 'SHF',
    regex: /S\.?H\.?\s*FIGUARTS|(?<![A-Z])SHFIGUARTS(?![A-Z])|(?<![A-Z])S\.?H\.?F\.?(?![A-Z])/gi,
  },
  {
    grade: 'HIRM',
    regex: /(?<![A-Z])HI[\s-]*RESOLUTION(?:\s*MODEL)?(?![A-Z])|(?<![A-Z])HIRM(?![A-Z])/gi,
  },
  {
    grade: 'MEGA_SIZE',
    regex: /(?<![A-Z])MEGA\s*SIZE(?:\s*MODEL)?(?![A-Z])/gi,
  },
  {
    grade: 'MGEX',
    regex: /(?<![A-Z])MGEX(?![A-Z])/gi,
  },
  { grade: 'MGSD', regex: /(?<![A-Z])MGSD(?![A-Z])/gi },
  {
    grade: 'HGUC',
    regex: /(?<![A-Z])HGUC(?![A-Z])/gi,
  },
  {
    grade: 'HGCE',
    regex: /(?<![A-Z])HGCE(?![A-Z])/gi,
  },
  {
    grade: 'HGIBO',
    regex: /(?<![A-Z])HGIBO(?![A-Z])/gi,
  },
  {
    grade: 'HGTWFM',
    regex: /(?<![A-Z])HGTWFM(?![A-Z])/gi,
  },
  { grade: 'RE100', regex: /(?<![A-Z])RE\s*[/-]?\s*100(?![0-9])/gi },
  {
    grade: 'PG',
    regex: /(?<![A-Z])PG(?:\s*UNLEASHED|U)?(?![A-Z])|(?<![A-Z])PERFECT\s*GRADE(?![A-Z])/gi,
  },
  {
    grade: 'MG',
    regex: /(?<![A-Z])MG(?![A-Z])|(?<![A-Z])MASTER\s*GRADE(?![A-Z])/gi,
  },
  {
    grade: 'RG',
    regex: /(?<![A-Z])RG(?:U)?(?![A-Z])|(?<![A-Z])REAL\s*GRADE(?![A-Z])/gi,
  },
  {
    grade: 'HG',
    regex: /(?<![A-Z])HG(?:00|BF|BD|AC|FC|SEED|AW|GQ)?(?![A-Z])|(?<![A-Z])HIGH\s*GRADE(?![A-Z])/gi,
  },
  {
    grade: 'FM',
    regex: /(?<![A-Z])FM(?![A-Z])|(?<![A-Z])FULL\s*MECHANICS(?![A-Z])/gi,
  },
  {
    grade: 'EG',
    regex: /(?<![A-Z])EG(?![A-Z])|(?<![A-Z])ENTRY\s*GRADE(?![A-Z])/gi,
  },
  { grade: 'SD', regex: /(?<![A-Z])SD(?:[\s-]*CS)?(?![A-Z])|BB战士/gi },
];

/** 前置否定线别词典（拦截“非ROBOT魂”“非 RO魂”“非 万代 ROBOT魂”等反冒充声明） */
export const NEGATED_GRADE_PATTERNS: ReadonlyArray<{ grade: Grade; regex: RegExp }> = [
  {
    grade: 'METAL_ROBOT_SPIRITS',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:METAL\s*ROBOT(?:\s*(?:魂|SPIRITS|TAMASHII))?|金属\s*ROBOT\s*魂|MR\s*魂)/gi,
  },
  {
    grade: 'METAL_BUILD',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:METAL\s*BUILD|DRAGON\s*SCALE|龙鳞|MB(?![A-Z]))/gi,
  },
  {
    grade: 'METAL_STRUCTURE',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:解体匠机|METAL\s*STRUCTURE(?![A-Z]))/gi,
  },
  {
    grade: 'ROBOT_SPIRITS',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:ROBOT\s*(?:魂|SPIRITS|TAMASHII)|RO魂|R\s*魂)/gi,
  },
  {
    grade: 'GFFMC',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:G\.?F\.?F\.?M\.?C\.?(?![A-Z])|FIX\s*FIGURATION|METAL\s*COMPOSITE|FIX金属)/gi,
  },
  {
    grade: 'SR_CHOGOKIN',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:SR\s*超合金|SUPER\s*ROBOT\s*CHOGOKIN(?![A-Z]))/gi,
  },
  {
    grade: 'SOUL_OF_CHOGOKIN',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:超合金魂|SOUL\s*OF\s*CHOGOKIN(?![A-Z])|S\.?O\.?C\.?(?![A-Z]))/gi,
  },
  {
    grade: 'CHOGOKIN',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:超合金|CHOGOKIN(?![A-Z0-9∞]))/gi,
  },
  {
    grade: 'FIGUARTS_ZERO',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?FIGUARTS\s*ZERO(?:\s*EX)?(?![A-Z])/gi,
  },
  {
    grade: 'SHF',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:S\.?H\.?\s*FIGUARTS|SHFIGUARTS(?![A-Z])|S\.?H\.?F\.?(?![A-Z]))/gi,
  },
  {
    grade: 'HIRM',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:HI[\s-]*RESOLUTION(?:\s*MODEL)?(?![A-Z])|HIRM(?![A-Z]))/gi,
  },
  {
    grade: 'MEGA_SIZE',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?MEGA\s*SIZE(?:\s*MODEL)?(?![A-Z])/gi,
  },
  {
    grade: 'MGEX',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?MGEX(?![A-Z])/gi,
  },
  {
    grade: 'MGSD',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?MGSD(?![A-Z])/gi,
  },
  {
    grade: 'HGUC',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?HGUC(?![A-Z])/gi,
  },
  {
    grade: 'HGCE',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?HGCE(?![A-Z])/gi,
  },
  {
    grade: 'HGIBO',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?HGIBO(?![A-Z])/gi,
  },
  {
    grade: 'HGTWFM',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?HGTWFM(?![A-Z])/gi,
  },
  {
    grade: 'RE100',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?RE\s*[/-]?\s*100(?![0-9])/gi,
  },
  {
    grade: 'PG',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:PG(?!(?:\s*UNLEASHED|U|[A-Z]))|PERFECT\s*GRADE(?![A-Z]))/gi,
  },
  {
    grade: 'MG',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:MG(?![A-Z])|MASTER\s*GRADE(?![A-Z]))/gi,
  },
  {
    grade: 'RG',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:RG(?![A-Z])|REAL\s*GRADE(?![A-Z]))/gi,
  },
  {
    grade: 'HG',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:HG(?![A-Z])|HIGH\s*GRADE(?![A-Z]))/gi,
  },
  {
    grade: 'FM',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:FM(?![A-Z])|FULL\s*MECHANICS(?![A-Z]))/gi,
  },
  {
    grade: 'EG',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:EG(?![A-Z])|ENTRY\s*GRADE(?![A-Z]))/gi,
  },
  {
    grade: 'SD',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:SD(?![A-Z])|BB战士)/gi,
  },
];

/** 景品 / 一番赏 / 眼镜厂等非成品可动线识别正则 */
export const PRIZE_FIGURE_REGEX =
  /(?<![非无不])(?:一番赏|眼镜厂|景品)|(?<![A-Z0-9])(?:BANPRESTO|ICHIBAN\s*KUJI|SCM\s*EX)(?![A-Z0-9])/i;

export const VALID_SCALES: readonly Scale[] = ['1/12', '1/48', '1/60', '1/72', '1/100', '1/144'];

/** 高达版本词典 */
export const GUNDAM_VERSION_PATTERNS: ReadonlyArray<{ version: string; regex: RegExp }> = [
  { version: 'ver. A.N.I.M.E.', regex: /(?<![A-Z0-9])VER\.?\s*A\.?N\.?I\.?M\.?E\.?(?![A-Z0-9])/gi },
  { version: 'Ver.Ka', regex: /(?<![A-Z0-9])VER\.?\s*KA(?![A-Z0-9])|卡版/gi },
  { version: 'Ver.IV', regex: /(?<![A-Z0-9])VER\.?\s*(?:IV|4)(?![A-Z0-9])/gi },
  { version: 'Ver.GFT', regex: /(?<![A-Z0-9])VER\.?\s*GFT(?![A-Z0-9])/gi },
  { version: 'Ver.OVA', regex: /(?<![A-Z0-9])VER\.?\s*OVA(?![A-Z0-9])/gi },
  { version: 'Ver.RM', regex: /(?<![A-Z0-9])VER\.?\s*RM(?![A-Z0-9])|RM版/gi },
  {
    version: 'Spec II',
    regex: /(?<![A-Z0-9])(?:SPEC|TYPE)\s*(?:II|2)(?![A-Z0-9]|\.\d)|(?<!红莲)二式/gi,
  },
  {
    version: 'Ver.3.0',
    regex:
      /(?<![A-Z0-9])VER\.?\s*3\.0(?![0-9.])|(?<![0-9.])3\.0(?![0-9.]|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z]))/gi,
  },
  {
    version: 'Ver.2.0',
    regex:
      /(?<![A-Z0-9])VER\.?\s*2\.0(?![0-9.])|(?<![0-9.])2\.0(?![0-9.]|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z]))/gi,
  },
  {
    version: 'Ver.1.5',
    regex:
      /(?<![A-Z0-9])VER\.?\s*1\.5(?![0-9.])|(?<![0-9.])1\.5(?![0-9.]|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z])|\s*(?:高|敢)达|\s*GUNDAM(?![A-Z]))/gi,
  },
  {
    version: 'Ver.1.0',
    regex:
      /(?<![A-Z0-9])VER\.?\s*1\.0(?![0-9.])|(?<![0-9.])1\.0(?![0-9.]|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z]))/gi,
  },
];

/** 高达物理工艺/材质标记（任何时候均要求严格对称，绝不混配） */
export const GUNDAM_FINISH_FLAGS: ReadonlySet<GundamFlag> = new Set<GundamFlag>([
  'PLATED',
  'CLEAR_COLOR',
  'TITANIUM',
  'METALLIC',
  'GLOW',
]);

/** 高达渠道限定标记（普通版严格对称隔离；当目标 SKU 已具备工艺/联名/扩展包专属特征且未显式标渠道时，兼容报价附带的渠道限定说明） */
export const GUNDAM_CHANNEL_FLAGS: ReadonlySet<GundamFlag> = new Set<GundamFlag>([
  'LIMITED',
  'PB',
  'GUNDAM_BASE',
]);

/** 高达工艺/限定标记（不对称时触发 Hard Veto） */
export const GUNDAM_ASYMMETRIC_FLAGS: ReadonlySet<GundamFlag> = new Set<GundamFlag>([
  ...GUNDAM_CHANNEL_FLAGS,
  ...GUNDAM_FINISH_FLAGS,
]);

export const GUNDAM_FLAG_PATTERNS: ReadonlyArray<{
  flag: GundamFlag;
  regex: RegExp;
  negateRegex?: RegExp;
}> = [
  { flag: 'GUNDAM_BASE', regex: /高达基地限定|基地限定|高达基地|GUNDAM\s*BASE(?:\s*LIMITED)?/gi },
  {
    flag: 'PB',
    regex:
      /(?<![A-Z0-9])PB\s*限定|(?<![A-Z0-9])PB(?![A-Z0-9])|魂限定?|魂商店(?:限定)?|网络限定|PREMIUM\s*BANDAI(?:\s*LIMITED)?/gi,
  },
  {
    flag: 'LIMITED',
    regex: /(?<![A-Z0-9])CTM(?:\s*限定)?(?![A-Z0-9])|限定/gi,
    negateRegex: /非限定|非基地限定/,
  },
  {
    flag: 'TITANIUM',
    regex:
      /钛合金(?:钛电镀色?|电镀(?:版|色)?)?|钛电镀(?:色|版|涂装)?|(?<![A-Z0-9])TITANIUM(?:\s*FINISH)?(?![A-Z0-9])/gi,
  },
  {
    flag: 'PLATED',
    regex:
      /(?:彩色)?机械透明电镀(?:版)?|机械核心电镀(?:版)?|核心电镀(?:版)?|(?<!钛)电镀(?:涂层|配色)?|镀金|镀银|电镜(?:红|金|银|蓝|色|版|涂装)?|特殊涂层|特别涂层|铁血(?:配色)?涂层|偏光涂层|(?<![A-Z0-9])(?:EXTRA\s*FINISH|MECHANICAL\s*CORE\s*PLATING|(?:GOLD|SILVER|CHROME|SPECIAL|FULL\s*COLOR)\s*COATING|PLATED)(?![A-Z0-9])/gi,
  },
  {
    flag: 'CLEAR_COLOR',
    regex:
      /彩透|彩色透明?|透明配色(?:版)?|透明\s*VER\.?|透明机身|半透明|透明版|透明色|机械透明|(?<![非无不半])透明(?!支架|地台|展示盒|防尘罩|保护[盒壳]|包装|外盒|封膜|塑封|胶袋|水贴|特效)|(?<![A-Z0-9])CLEAR(?![A-Z0-9])/gi,
  },
  {
    flag: 'METALLIC',
    regex:
      /金属色|金属漆|金属着色|金属涂装|珠光|珍珠色|明镜止水|机械光泽注塑|光泽注塑|银耀配色|(?<![A-Z0-9])METALLIC(?![A-Z0-9])/gi,
  },
  { flag: 'GLOW', regex: /夜光|荧光/g },
  // 170 (#6): “初版”非再版，移出 REISSUE 标记
  { flag: 'REISSUE', regex: /再版|再贩|再发/g },
  { flag: 'PREORDER', regex: /预售|预定|预订/g },
];

/** canonical 别名词条定义（支持两阶段匹配：第一阶段主正则按顺序遮罩，第二阶段基于第一阶段命中集执行条件兜底） */
export interface AliasCanonicalEntry {
  readonly key: string;
  readonly patterns: readonly RegExp[];
  /** 仅在第一阶段未命中 excludeKeys / excludePrefix 且剩余未遮罩文本匹配时触发的通用兜底词 */
  readonly fallbackPatterns?: readonly RegExp[];
  readonly fallbackExcludeKeys?: readonly string[];
  readonly fallbackExcludePrefix?: string;
  /** 若为 true，则仅在第一阶段未命中任何其他 canonical key 时才触发 fallbackPatterns */
  readonly fallbackOnlyWhenEmpty?: boolean;
}

/** 高达/成品装备、修复、衍生形态变体词典（长词优先，支持两阶段匹配与严格边界保护） */
export const GUNDAM_VARIANT_PATTERNS: readonly AliasCanonicalEntry[] = [
  {
    key: 'REPAIR_4',
    patterns: [
      /(?<![A-Z0-9])R4(?![A-Z0-9]|\.\d|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z]))/gi,
      /(?<![A-Z0-9])REPAIR\s*(?:IV|4)(?![A-Z0-9/／])/gi,
      /(?:修复|战损)型?\s*(?:IV|4|四)(?![A-Z0-9/／盒只个元])/gi,
    ],
  },
  {
    key: 'REPAIR_3',
    patterns: [
      /(?<![A-Z0-9])R3(?![A-Z0-9]|\.\d|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z]))/gi,
      /(?<![A-Z0-9])REPAIR\s*(?:III|3)(?![A-Z0-9/／])/gi,
      /(?:修复|战损)型?\s*(?:III|3|三)(?![A-Z0-9/／盒只个元])/gi,
    ],
  },
  {
    key: 'REPAIR_2',
    patterns: [
      /(?<![A-Z0-9])R2(?!-D2)(?![A-Z0-9]|\.\d|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z]))/gi,
      /(?<![A-Z0-9])REPAIR\s*(?:II|2)(?![A-Z0-9/／])/gi,
      /(?:修复|战损)型?\s*(?:II|2|二)(?![A-Z0-9/／盒只个元])/gi,
    ],
  },
  {
    key: 'REPAIR_1',
    patterns: [
      /(?<![A-Z0-9])R1(?![A-Z0-9]|\.\d|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z]))/gi,
      /(?<![A-Z0-9])REPAIR\s*(?:I|1)(?![A-Z0-9/／])/gi,
      /(?:修复|战损)型?\s*(?:I|1|一)(?![A-Z0-9/／盒只个元])/gi,
    ],
  },
  {
    key: 'REPAIR',
    patterns: [],
    fallbackPatterns: [
      /(?<![A-Z0-9])REPAIR(?![A-Z0-9])/gi,
      /修复型/g,
      /(?:(?<=(?:能天使|EXIA|力天使|DYNAMES|GN-00[12])[^\n]{0,30})修复版|修复版(?=[^\n]{0,30}(?:能天使|EXIA|力天使|DYNAMES|GN-00[12])))/gi,
      /(?<![非无不])战损[型版]/g,
      /(?<![非无不])战损(?!盒)/g,
    ],
    fallbackExcludePrefix: 'REPAIR_',
  },
  {
    key: 'DEVISE',
    patterns: [/概念型/g, /概念设计/g, /(?<![A-Z0-9])DEVISE(?![A-Z0-9])/gi],
  },
  {
    key: 'AVALANCHE',
    patterns: [/雪崩/g, /(?<![A-Z0-9])AVALANCHE(?![A-Z0-9])/gi],
  },
  {
    key: 'DARK_MATTER',
    patterns: [/暗物质/g, /(?<![A-Z0-9])DARK\s*MATTER(?![A-Z0-9])/gi],
  },
  {
    key: 'AMAZING',
    patterns: [/惊异/g, /(?<![A-Z0-9])AMAZING(?![A-Z0-9])/gi],
  },
  {
    key: 'FULL_CLOTH',
    patterns: [
      /全覆式/g,
      /(?<![A-Z0-9])FULL\s*CLOTH(?![A-Z0-9])/gi,
      /(?<=X-?[0123])FC(?![A-Z0-9])/gi,
      /(?<=(?:海盗\s*(?:(?:高|敢)达)?|骷髅|CROSSBONE|XM-?X-?[0123])[^\n]{0,24})(?:(?<![A-Z0-9])FC(?![A-Z0-9])|全装备)/gi,
      /(?:(?<![A-Z0-9])FC(?![A-Z0-9])|全装备)(?=[^\n]{0,24}(?:海盗\s*(?:(?:高|敢)达)?|骷髅|CROSSBONE|XM-?X-?[0123]))/gi,
    ],
  },
  {
    key: 'HALF_CLOTH',
    patterns: [/半覆式/g, /(?<![A-Z0-9])HALF\s*CLOTH(?![A-Z0-9])/gi],
  },
  {
    key: 'PATCHWORK',
    patterns: [/拼凑型/g, /复活的海贼/g, /(?<![A-Z0-9])PATCHWORK(?![A-Z0-9])/gi],
  },
  {
    key: 'X1_KAI',
    patterns: [
      /(?:海盗\s*(?:(?:高|敢)达)?\s*)?(?<![A-Z0-9])X-?1\s*改/gi,
      /骷髅之心/g,
      /(?<![A-Z0-9])XM-?X-?1\s*KAI(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])SKULL\s*HEART(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SECOND_REVISE',
    patterns: [
      /二型\s*R(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])2R型?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])SECOND\s*REVISE(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MBF-P03R(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SECOND_L',
    patterns: [
      /二型\s*L(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])2-?L型?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])SECOND\s*L(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SAGA',
    patterns: [/(?<![A-Z0-9])SAGA(?![A-Z0-9])/gi, /(?<![A-Z0-9])DG014(?![A-Z0-9])/gi],
  },
  {
    key: 'POWERED_RED',
    patterns: [
      /猩猩臂/g,
      /150\s*菊一文字/g,
      /强力型红异端/g,
      /(?<![A-Z0-9])POWERED\s*RED(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'FULL_ARMOR',
    patterns: [
      /全装甲/g,
      /全武装/g,
      /全装备(?=独角兽)/g,
      /(?<![A-Z0-9-])FA(?![A-Z0-9-])/gi,
      /(?<![A-Z0-9])FULL\s*ARMOR(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'BARBATOS_LUPUS_REX',
    patterns: [
      /天狼座\s*帝王(?:形态)?/g,
      /巴巴托斯\s*狼王/g,
      /狼王(?:形态)?/g,
      /帝王形态/g,
      /(?<![A-Z0-9])LUPUS\s*REX(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'BARBATOS_LUPUS',
    patterns: [],
    fallbackPatterns: [/天狼座/g, /(?<![A-Z0-9])LUPUS(?![A-Z0-9])/gi],
    fallbackExcludeKeys: ['BARBATOS_LUPUS_REX'],
  },
  {
    key: 'NT_VER',
    patterns: [
      /(?<![A-Z0-9])NT\s*VER\.?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])NARRATIVE(?:\s*VER\.?)?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])NT\s*版/gi,
      /(?<=(?:菲尼克斯|PHENEX|[3三]号机)\s*)NT(?![A-Z0-9-])/gi,
    ],
  },
  {
    key: 'DX_SET',
    patterns: [
      /(?:运输台|输送台)(?:套装)?/g,
      /阳电子炮套装/g,
      /(?<!高达\s*)(?<![A-Z0-9])DX(?!\s*超合金)(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'PERFECTIBILITY',
    patterns: [
      /完美独角兽/g,
      /独角兽(?:(?:高|敢)达)?\s*完美版/g,
      /(?<![A-Z0-9])PERFECTIBILITY(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'IWSP',
    patterns: [/(?<![A-Z0-9])I\.?W\.?S\.?P\.?(?![A-Z0-9])/gi],
  },
  {
    key: 'INSPECTION',
    patterns: [
      /监察者型/g,
      /检察[型官]/g,
      /红七剑/g,
      /(?<![A-Z0-9])7SGD2(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])INSPECTION(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SWORD_IMPULSE',
    patterns: [/巨剑型?脉冲/g, /(?<![A-Z0-9])SWORD\s*IMPULSE(?![A-Z0-9])/gi],
  },
  {
    key: 'BLAST_IMPULSE',
    patterns: [/轰击型?脉冲/g, /(?<![A-Z0-9])BLAST\s*IMPULSE(?![A-Z0-9])/gi],
  },
  {
    key: 'DESTINY_IMPULSE',
    patterns: [/命运脉冲/g, /(?<![A-Z0-9])DESTINY\s*IMPULSE(?![A-Z0-9])/gi],
  },
  {
    key: 'PERFECT_STRIKE',
    patterns: [/完美强袭/g, /(?<![A-Z0-9])PERFECT\s*STRIKE(?![A-Z0-9])/gi],
  },
  {
    key: 'HWS',
    patterns: [
      /(?<![A-Z0-9])HWS(?![A-Z0-9])/gi,
      /(?<=(?:NU|93))HWS(?![A-Z0-9])/gi,
      /重装?牛(?:(?:高|敢)达)?/g,
    ],
  },
  {
    key: 'ARTILLERY_TYPE',
    patterns: [/炮击型/g],
  },
  {
    key: 'GRAND_SLAM',
    patterns: [
      /斩舰(?:刀(?:装备型?|型)?|装备型?)/g,
      /(?<![A-Z0-9])GRAND\s*SLAM(?:\s*装备型?)?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'EW',
    patterns: [/(?<![A-Z0-9])EW(?:(?![A-Z0-9])|(?=ZERO))/gi, /无尽的华尔兹/g, /掉毛/g],
  },
  {
    key: 'TITANS',
    patterns: [/提坦斯/g, /泰坦斯/g, /(?<![A-Z0-9])TITANS(?![A-Z0-9])/gi],
  },
  {
    key: 'AEUG',
    patterns: [/奥古/g, /(?<![A-Z0-9])AEUG(?![A-Z0-9])/gi],
  },
  {
    key: 'WEAPON_PLUS',
    patterns: [/武器追加版/g],
  },
  {
    key: 'DASH_UNIT',
    patterns: [/突进型装备/g],
  },
  {
    key: 'HIGH_MOBILITY',
    patterns: [/高机动/g, /(?<![A-Z0-9])HIGH\s*MOBILITY(?![A-Z0-9])/gi],
  },
  {
    key: 'HEAVY_ARMOR',
    patterns: [/重装(?:型|版|甲|备)?/g, /(?<![A-Z0-9])HEAVY\s*ARMS(?![A-Z0-9])/gi],
  },
  {
    key: 'DOUBLE_FIN_FUNNEL_SET',
    patterns: [/双翼状浮游炮装备型/g],
  },
  {
    key: 'DOUBLE_FIN_FUNNEL',
    patterns: [
      /双翼状浮游炮/g,
      /双浮游炮/g,
      /双翅片漏斗/g,
      /(?<![A-Z0-9])DOUBLE\s*FIN\s*FUNNEL(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'FULL_SABER',
    patterns: [/全刃(?:式|型|装备)?/g, /(?<![A-Z0-9])FULL\s*SABER(?![A-Z0-9])/gi],
  },
  {
    key: 'FULL_PACKAGE',
    patterns: [/(?<![A-Z0-9])FULL\s*PACKAGE(?![A-Z0-9])/gi],
  },
  {
    key: 'RED_DRAGON',
    patterns: [/红龙(?:形态|改)?/g, /(?<![A-Z0-9])RED\s*DRAGON(?:ICS)?(?![A-Z0-9])/gi],
  },
  {
    key: 'HYPER_MEGA_BAZOOKA',
    patterns: [
      /专用级巨型巴祖卡发射器/g,
      /巨型巴祖卡发射器/g,
      /巨型巴祖卡/g,
      /巴祖卡发射器/g,
      /(?<![A-Z0-9])HYPER\s*MEGA\s*BAZOOKA(?:\s*LAUNCHER)?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'FLIGHT_UNIT',
    patterns: [
      /机动飞行背包/g,
      /机动背包/g,
      /飞行背包/g,
      /飞行包/g,
      /飞行装备/g,
      /(?<![A-Z0-9])(?:MIRASOUL\s*)?FLIGHT\s*UNIT(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SHIRANUI_PACK',
    patterns: [/不知火(?:背包|装备|单元)/g],
  },
  {
    key: 'ZEUS_SILHOUETTE',
    patterns: [],
    fallbackPatterns: [/宙斯魅影/g],
    fallbackExcludeKeys: ['SHIRANUI_PACK'],
  },
  {
    key: 'FIN_FUNNEL_EFFECT_SET',
    patterns: [
      /支架\s*浮游炮特效(?:件)?(?:豪华)?(?:版|套装)?/g,
      /翼状浮游炮特效(?:件)?(?:豪华版|套装)?/g,
      /浮游炮特效(?:件)?(?:豪华版|套装)/g,
    ],
  },
  {
    key: 'WINGS_OF_LIGHT',
    patterns: [/光之翼/g, /光翼/g, /天空之翼/g, /(?<![A-Z0-9])WINGS?\s*OF\s*LIGHT(?![A-Z0-9])/gi],
  },
  {
    key: 'LED_UNIT',
    patterns: [
      /(?<!(?:含|带|附|配|送|赠|附带|附赠)\s*)LED\s*发光(?:组件|单元|灯组?)/gi,
      /(?<!(?:含|带|附|配|送|赠|附带|附赠)\s*)(?:原装|官方|专用|万代)\s*(?:LED\s*)?灯组/gi,
      /(?<!(?:含|带|附|配|送|赠|附带|附赠)\s*)LED\s*(?:灯组?|组件|单元|UNIT)/gi,
      /(?<!(?:含|带|附|配|送|赠|附带|附赠)\s*)发光(?:组件|单元)/g,
      /(?<!(?:含|带|附|配|送|赠|附带|附赠)\s*(?:原装|官方|专用)?\s*)(?<![A-Z0-9])LED(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'STRIKE_PACK_SET',
    patterns: [
      /(?:炮击|炮装|重炮)\s*[/／+＋、]?\s*(?:剑装|巨剑)(?:强袭)?背包(?:套装)?/g,
      /(?:剑装|巨剑)\s*[/／+＋、]?\s*(?:炮击|炮装|重炮)(?:强袭)?背包(?:套装)?/g,
      /剑装背包\s*[＆&+＋/／、]\s*炮装背包/g,
      /炮装背包\s*[＆&+＋/／、]\s*剑装背包/g,
      /剑炮\s*(?:空装)?背包(?:套装)?/g,
    ],
  },
  {
    key: 'LAUNCHER_PACK',
    patterns: [
      /炮(?:装|战)(?:强袭)?(?:背包|配件包?|型?装备)/g,
      /(?<=(?:强袭(?:高达)?|STRIKE|异端)[^\n]{0,12})炮(?:装|战)(?:背包|配件包?|型?装备)?/gi,
      /(?<![A-Z0-9])AQM\/E-X03(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])LAUNCHER\s*STRIKER(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SWORD_PACK',
    patterns: [
      /(?<!王者之)剑装(?:强袭)?(?:背包|配件包?|装备)/g,
      /(?<=(?:强袭(?:高达)?|STRIKE|异端)[^\n]{0,12})(?<!王者之)剑装(?:背包|配件包?|装备)/gi,
      /(?<![A-Z0-9])AQM\/E-X02(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])SWORD\s*STRIKER(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'AILE_PACK',
    patterns: [
      /空(?:装|战)(?:强袭)?背包/g,
      /强袭用空(?:装|战)(?:背包|装备)/g,
      /强袭(?:高达)?\s*空战装备/g,
      /(?<![A-Z0-9])AILE\s*STRIKER(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'OOTORI_PACK',
    patterns: [/凤装(?:强袭)?背包/g],
  },
  {
    key: 'OOTORI',
    patterns: [/凤装(?:备|强袭)?/g, /(?<![A-Z0-9])OOTORI(?![A-Z0-9])/gi],
  },
  {
    key: 'PROTO_XN',
    patterns: [
      /试作\s*XN\s*(?:组件|配件包?|装备|套装)?/gi,
      /(?<![A-Z0-9])XN\s*(?:配件包?|组件)(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])PROTO\s*XN\s*UNIT(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'EXPANSION_PACK',
    patterns: [],
    fallbackPatterns: [
      /浮游炮扩展/g,
      /扩充特效零件/g,
      /扩张套装/g,
      /扩张单元/g,
      /拓展装备/g,
      /扩展装备/g,
      /扩展套装/g,
      /武器套装/g,
      /武装套装/g,
      /配件套装/g,
      /选配套装/g,
      /改造套装/g,
      /装甲套装/g,
      /彩透装甲/g,
      /透明外甲/g,
      /透明装甲/g,
      /闪电背包/g,
      /高能米加粒子(?:发射器|炮)/g,
      /超绝米加发射器/g,
      /超级米加火箭筒发射器/g,
      /超级?米加粒子炮(?:配件)?/g,
      /米加粒子炮(?:配件)?/g,
      /武装装甲/g,
      /豪华特典/g,
      /用配件/g,
      /扩展包/g,
      /扩展单元/g,
      /膨胀单元/g,
      /扩张组件/g,
      /扩展组件/g,
      /扩张配件/g,
      /扩展配件/g,
      /可选套装/g,
      /可选配件包?/g,
      /选项套装/g,
      /武器配件包/g,
      /配件包\s*SET/gi,
      /配件包/g,
      /武装包/g,
      /武器包/g,
      /特效件/g,
      /(?<![A-Z0-9])OPTION\s*SET(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EXPANSION\s*(?:PACK|SET|UNIT|PARTS?)(?![A-Z0-9])/gi,
    ],
    fallbackExcludeKeys: [
      'LED_UNIT',
      'DOUBLE_FIN_FUNNEL',
      'HYPER_MEGA_BAZOOKA',
      'FLIGHT_UNIT',
      'WINGS_OF_LIGHT',
      'SHIRANUI_PACK',
      'ZEUS_SILHOUETTE',
      'FIN_FUNNEL_EFFECT_SET',
      'STRIKE_PACK_SET',
      'LAUNCHER_PACK',
      'SWORD_PACK',
      'AILE_PACK',
      'OOTORI_PACK',
      'OOTORI',
      'PROTO_XN',
      'POWERED_RED',
    ],
  },
  {
    key: 'MULTI_TYPE',
    patterns: [
      /复合型/g,
      /复合(?=(?:强力|力量|空中|闪耀)型?)/g,
      /(?<![A-Z0-9])MULTI\s*TYPE(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'POWER_TYPE',
    patterns: [
      /强力型/g,
      /力量形态/g,
      /力量型/g,
      /强力(?=(?:空中|复合|闪耀)型?)/g,
      /(?<![A-Z0-9])POWER\s*TYPE(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SKY_TYPE',
    patterns: [/空中型(?:态|態)?/g, /(?<![A-Z0-9])SKY\s*TYPE(?![A-Z0-9])/gi],
  },
  {
    key: 'GLITTER',
    patterns: [
      /永恒闪耀/g,
      /闪耀(?:型|形态|迪迦|奥特曼|版)?/g,
      /(?<![A-Z0-9])GLITTER(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'DARK',
    patterns: [/黑暗(?!大将军)/g, /(?<![A-Z0-9])DARK(?!\s*MATTER)(?![A-Z0-9])/gi],
  },
  {
    key: 'TRUTH',
    patterns: [/真理(?:型|形态|特利迦)?/g, /(?<![A-Z0-9])TRUTH(?![A-Z0-9])/gi],
  },
  {
    key: 'EVIL',
    patterns: [/邪恶(?:迪迦|特利迦|奥特曼|型|形态)?/g, /(?<![A-Z0-9])EVIL(?![A-Z0-9])/gi],
  },
  {
    key: 'SPEC_II',
    patterns: [
      /(?<!红莲)二式/g,
      /(?<![A-Z0-9])SPEC\s*(?:II|2)(?![A-Z0-9]|\.\d)/gi,
      /(?<![A-Z0-9])TYPE\s*(?:II|2)(?![A-Z0-9]|\.\d)/gi,
    ],
  },
];

/** 高达/成品联名、特殊涂装与展限/纪念版词典（对称 Hard Veto，与既有 PB/基地限定标志互不冲突） */
export const GUNDAM_COLLAB_PATTERNS: readonly AliasCanonicalEntry[] = [
  {
    key: 'JAY_CHOU',
    patterns: [/周杰伦/g, /(?<![A-Z0-9])JAY\s*CHOU(?![A-Z0-9])/gi],
  },
  {
    key: 'CLOT',
    patterns: [/(?<![A-Z0-9])CLOT(?![A-Z0-9])/gi, /冠希/g],
  },
  {
    key: 'MIKU',
    patterns: [/初音未来/g, /初音/g, /(?<![A-Z0-9])HATSUNE\s*MIKU(?![A-Z0-9])/gi],
  },
  {
    key: 'NBA_LAKERS',
    patterns: [/(?<![A-Z0-9])NBA(?![A-Z0-9])/gi, /湖人/g, /(?<![A-Z0-9])LAKERS(?![A-Z0-9])/gi],
  },
  {
    key: 'BILIBILI',
    patterns: [
      /(?<![A-Z0-9])BILIBILI(?:\s*VER\.?)?(?![A-Z0-9])/gi,
      /哔哩哔哩(?:联名(?:版|款)?)?/g,
      /(?<![A-Z0-9])B站(?:联名(?:版|款)?)?/gi,
    ],
  },
  {
    key: 'COLLAB',
    patterns: [],
    fallbackPatterns: [
      /(?<![非无不])联名(?:款|版)?/g,
      /(?<![非无不])联动(?:款|版)?/g,
      /(?<![非无不])合作[款版]/g,
      /(?<![A-Z0-9])CROSSOVER(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])COLLAB(?:ORATION)?(?![A-Z0-9])/gi,
    ],
    fallbackExcludeKeys: ['JAY_CHOU', 'CLOT', 'MIKU', 'NBA_LAKERS', 'BILIBILI'],
  },
  {
    key: 'MECHANICAL_CORE_PLATING',
    patterns: [
      /(?<![A-Z0-9])MECHANICAL\s*CORE\s*PLATING(?![A-Z0-9])/gi,
      /(?<![非无不])(?:彩色)?机械透明电镀(?:版)?/g,
      /(?<![非无不])机械核心电镀(?:版)?/g,
      /(?<![非无不])核心电镀(?:版)?/g,
    ],
  },
  {
    key: 'TITANIUM',
    patterns: [
      /(?<![非无不])钛合金(?:钛电镀色?|电镀(?:版|色)?|版|涂装|色)?/g,
      /(?<![非无不])钛电镀(?:色|版|涂装)?/g,
      /(?<![A-Z0-9])TITANIUM(?:\s*FINISH)?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'PLATED',
    patterns: [
      /(?<![非无不钛])电镀(?:涂层|配色|质感|版|色|金|银)?/g,
      /(?<![非无不])电镜(?:红|金|银|蓝|色|版|涂装)?/g,
      /(?<![非无不])镀[金银]/g,
      /(?<![非无不])(?:特殊|特别|铁血(?:配色)?|偏光)涂层/g,
      /(?<![A-Z0-9])EXTRA\s*FINISH(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])(?:GOLD|SILVER|CHROME|SPECIAL|FULL\s*COLOR)\s*COATING(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])PLATED(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'CLEAR_COLOR',
    patterns: [
      /(?<![非无不])彩色透明?/g,
      /(?<![非无不])彩透(?:版|色)?/g,
      /(?<![非无不])透明配色(?:版)?/g,
      /(?<![非无不])透明\s*VER\.?/gi,
      /(?<![非无不])透明机身/g,
      /(?<![非无不])半透明/g,
      /(?<![非无不])透明[版色]/g,
      /(?<![非无不])机械透明/g,
      /(?<![非无不半])透明(?!支架|地台|展示盒|防尘罩|保护[盒壳]|包装|外盒|封膜|塑封|胶袋|水贴|特效)/g,
      /(?<![A-Z0-9])(?:MECHANICAL\s*)?CLEAR\s*COLOR(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MECHANICAL\s*CLEAR(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])CLEAR(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'METALLIC',
    patterns: [
      /(?<![非无不])金属(?:着色|色|漆|涂装|质感|光泽)/g,
      /(?<![非无不])珠光(?:色|版|涂装)?/g,
      /(?<![非无不])珍珠色(?:版)?/g,
      /(?<![非无不])机械光泽注塑/g,
      /(?<![非无不])光泽注塑/g,
      /(?<![非无不])银耀配色(?:版)?/g,
      /(?<![A-Z0-9])METALLIC(?:\s*(?:COATING|COLOR|FINISH|GLOSS))?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'STARLIGHT_COATING',
    patterns: [/(?<![非无不])星夜涂装(?:版)?/g],
  },
  {
    key: 'CYBER_COLOR',
    patterns: [/赛博配色/g, /(?<![A-Z0-9])CYBER\s*COLOR(?![A-Z0-9])/gi],
  },
  {
    key: 'NIGHT_COMBAT',
    patterns: [
      /夜间战斗(?:式样|版)?/g,
      /夜战(?:版|式样|配色|涂装|型)?/g,
      /(?<![A-Z0-9])NIGHT\s*COMBAT(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SHIN_EVA_MOVIE',
    patterns: [/新[·・.\s]?福音战士剧场版/g],
  },
  {
    key: 'VER_GCP',
    patterns: [/(?<![A-Z0-9])VER\.?\s*GCP(?![A-Z0-9])/gi],
  },
  {
    key: 'VER_TWC',
    patterns: [/(?<![A-Z0-9])(?:VER\.?\s*)?TWC(?![A-Z0-9])/gi],
  },
  {
    key: 'GUNDAM_DOCKS_GUANGZHOU',
    patterns: [
      /高达动客\s*广州/g,
      /动客\s*广州/g,
      /广州\s*高达动客/g,
      /广州\s*动客/g,
      /广州\s*会场/g,
      /广州(?:展)?限定/g,
      /(?<![A-Z0-9])GUNDAM\s*DOCKS?\s*(?:AT\s*)?GUANGZHOU(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GUNDAM_DOCKS',
    patterns: [/高达动客/g, /(?<![A-Z0-9])GUNDAM\s*DOCKS?(?![A-Z0-9])/gi],
  },
  {
    key: 'FIRST_LOT_COLOR',
    patterns: [
      /初次出厂配色(?:\s*VER\.?)?/gi,
      /出厂配色(?:\s*VER\.?)?/gi,
      /(?<![A-Z0-9])FIRST\s*LOT\s*COLOR(?:\s*VER\.?)?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'MASTERMIND_JAPAN',
    patterns: [/(?<![A-Z0-9])MASTERMIND\s*JAPAN(?![A-Z0-9])/gi],
  },
  {
    key: 'BANDE_DESSINEE',
    patterns: [
      /(?<![A-Z0-9])BANDE\s*DESSINEE(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])BD\s*VER\.?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'BIO_SENSOR',
    patterns: [/生体感知器/g, /生物传感器/g, /(?<![A-Z0-9])BIO[\s-]*SENSOR(?![A-Z0-9])/gi],
  },
  {
    key: 'HEINE',
    patterns: [/海涅/g, /(?<![A-Z0-9])HEINE(?![A-Z0-9])/gi],
  },
  {
    key: 'HARRISON',
    patterns: [/哈[里利]逊(?:专用)?机?/g, /(?<![A-Z0-9])HARRISON(?:\s*MADIN)?(?![A-Z0-9])/gi],
  },
  {
    key: 'CHRONICLE_WHITE',
    patterns: [
      /(?<![A-Z0-9])CHRONICLE\s*WHITE(?:\s*VER\.?)?(?![A-Z0-9])/gi,
      /白色编年史/g,
      /(?:(?<=(?:F-?91)[^\n]{0,25})(?:重武装\s*加农炮装?|加农炮装|MSV\s*扩充武[装裝])|(?:重武装\s*加农炮装?|加农炮装|MSV\s*扩充武[装裝])(?=[^\n]{0,25}F-?91))/gi,
    ],
  },
  {
    key: 'ARBALEST_COLOR',
    patterns: [/强弩(?:参考)?配色/g, /(?<![A-Z0-9])ARBALEST\s*COLOR(?![A-Z0-9])/gi],
  },
  {
    key: 'EDITION_2020',
    patterns: [
      /(?<![A-Z0-9])2020\s*VER\.?(?![A-Z0-9])/gi,
      /(?:(?<=(?:EVA|初号机|二号机|2号机|福音战士)[^\n]{0,20})(?<!\d)2020(?!\d)|(?<!\d)2020(?!\d)(?=[^\n]{0,20}(?:EVA|初号机|二号机|2号机|福音战士|朗基努斯)))/gi,
    ],
  },
  {
    key: 'SOUL_BLUE',
    patterns: [
      /(?<![A-Z0-9])SOUL\s*BLUE(?![A-Z0-9])/gi,
      /魂蓝(?:版|配色)?/g,
      /灵魂\s*蓝(?:版|配色)?/g,
    ],
  },
  {
    key: 'SOUL_RED',
    patterns: [
      /(?<![A-Z0-9])SOUL\s*RED(?![A-Z0-9])/gi,
      /魂红(?:版|配色)?/g,
      /灵魂\s*红(?:版|配色)?/g,
    ],
  },
  {
    key: 'SOUL_TRUNCATED',
    patterns: [
      /(?:(?<=(?:命运|强袭自由|DESTINY|STRIKE\s*FREEDOM)[^\n]{0,20})灵魂(?!\s*(?:红|蓝))|灵魂(?!\s*(?:红|蓝))(?=[^\n]{0,20}(?:命运|强袭自由|DESTINY|STRIKE\s*FREEDOM)))/gi,
    ],
  },
  {
    key: 'PRINCESS_OF_THE_SKY',
    patterns: [
      /天空的?皇女(?:\s*VER\.?)?/gi,
      /(?<![A-Z0-9])PRINCESS\s*OF\s*THE\s*SKY(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ENGINEERING_VER',
    patterns: [/工程版/g],
  },
  {
    key: 'FESTIVAL',
    patterns: [
      /(?<![A-Z0-9])FESTIVAL\s*20\d{2}(?![A-Z0-9])/gi,
      /(?:(?<=(?:强袭自由|突击自由|强自|STRIKE\s*FREEDOM|命运(?:高|敢)达|DESTINY|ZGMF-X20A|ZGMF-X42S)[^\n]{0,20})2024\s*(?:会场(?:限定)?|再版|展限)|2024\s*会场(?:限定)?(?=[^\n]{0,20}(?:强袭自由|命运|DESTINY|自由))|(?<=(?:强袭自由|突击自由|强自|命运)[^\n]{0,16})(?<!\d)2024(?!\d)(?=[^\n]{0,14}会场))/gi,
    ],
  },
  {
    key: 'STORE_LIMITED',
    patterns: [
      /(?<![A-Z0-9])STORE\s*LIMITED(?:\s*EDITION)?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])TNT\s*(?:限定|魂店|商店限定)/gi,
      /(?<![A-Z0-9])(?:20\d{2}\s*)?TNS(?:\s*限定)?(?![A-Z0-9])/gi,
      /(?<!魂)商店限定(?:版)?/g,
      /魂店限定(?:版)?/g,
    ],
  },
  {
    key: 'LIMITED_COLOR',
    patterns: [/(?<![A-Z0-9])LIMITED\s*COLOR(?![A-Z0-9])/gi],
    fallbackPatterns: [/限定配色(?:版)?/g],
    fallbackOnlyWhenEmpty: true,
  },
  {
    key: 'AMURO_SPECIAL_COLOR',
    patterns: [
      /阿姆罗\s*特别配色(?:版)?/g,
      /(?<![A-Z0-9])AMURO(?:'S)?\s*SPECIAL\s*COLOR(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'REVIVAL',
    patterns: [
      /(?<![A-Z0-9])REVIVAL(?![A-Z0-9])/gi,
      /重生版/g,
      /(?:(?<=(?:强袭自由|突击自由|强自|STRIKE\s*FREEDOM|ZGMF-X20A)[^\n]{0,24})(?<!\d)2026(?!\d)|(?<!\d)2026(?!\d)(?=[^\n]{0,24}(?:强袭自由|突击自由|强自|STRIKE\s*FREEDOM|ZGMF-X20A)))/gi,
    ],
  },
  {
    key: 'RE_COORDINATE',
    patterns: [/(?<![A-Z0-9])RE\s*:\s*COORDINATE(?![A-Z0-9])/gi],
  },
  {
    key: 'RE_PACKAGE',
    patterns: [/(?<![A-Z0-9])RE\s*:\s*PACKAGE(?![A-Z0-9])/gi],
  },
  {
    key: 'APEX_LEGENDS',
    patterns: [/(?<![A-Z0-9])APEX\s*LEGENDS(?![A-Z0-9])/gi],
  },
  {
    key: 'SNOW_SPARKLE',
    patterns: [/雪耀/g, /(?<![A-Z0-9])SNOW\s*SPARKLE(?:\s*VER\.?)?(?![A-Z0-9])/gi],
  },
  {
    key: 'CONCEPT_2',
    patterns: [/(?<![A-Z0-9])CONCEPT\s*2(?![A-Z0-9])/gi, /概念\s*2(?![0-9.])/g],
  },
  {
    key: 'VER_J',
    patterns: [/(?<![A-Z0-9])VER\.?\s*J(?![A-Z0-9])/gi],
  },
  {
    key: 'DEACTIVE_MODE',
    patterns: [
      /V?PS装甲未启动(?:模式|形态|配色|色|版)?/gi,
      /(?<!(?:非|不是|无|不含))未启动(?:模式|形态|配色|色|版)/g,
      /(?:(?<=(?:高达|敢达|GUNDAM|PG|MG|RG|HG(?:CE)?|SEED|强袭|自由|正义|命运|脉冲|DESTINY|STRIKE|FREEDOM|JUSTICE|IMPULSE)[^\n]{0,40})(?<!(?:非|不是|无|不含))未启动|(?<!(?:非|不是|无|不含))未启动(?=[^\n]{0,40}(?:高达|敢达|GUNDAM|强袭|自由|正义|命运|脉冲|DESTINY|STRIKE|FREEDOM|JUSTICE|IMPULSE)))/gi,
    ],
  },
  {
    key: 'CLIMAX_BATTLE',
    patterns: [/(?<![A-Z0-9])CLIMAX\s*BATTLE(?:\s*VER\.?)?(?![A-Z0-9])/gi, /决战配色(?:版)?/g],
  },
  {
    key: 'FULL_PARTICLE',
    patterns: [/(?<![A-Z0-9])FULL\s*PARTICLE(?:\s*VER\.?)?(?![A-Z0-9])/gi, /全粒子(?:版|式样)?/g],
  },
  {
    key: 'TRANS_AM',
    patterns: [/三红/g, /(?<![A-Z0-9])TRANS[\s-]?AM(?![A-Z0-9])/gi],
  },
  {
    key: 'FINAL_BATTLE',
    patterns: [/最终决战/g],
  },
  {
    key: 'HYPER_MODE',
    patterns: [/超级模式/g, /明镜止水/g, /(?<![A-Z0-9])HYPER\s*MODE(?![A-Z0-9])/gi],
  },
  {
    key: 'WHITE_TREASURE',
    patterns: [/白色秘宝/g],
  },
  {
    key: 'ORIGINAL_COLOR',
    patterns: [/(?<![非无不还])原色(?:版|款)?/g, /(?<![A-Z0-9])ORIGINAL\s*COLOR(?![A-Z0-9])/gi],
  },
  {
    key: 'ANNIVERSARY',
    patterns: [
      /(?<![非无不])(?:\d+\s*)?周年(?:限定|纪念[版款]?|豪华[版款]?|[版款])/g,
      /(?<![非无不])(?<!店铺\s*)(?:\d+)\s*周年(?!庆)/g,
      /(?<![非无不])纪念[版款]/g,
      /(?<![A-Z0-9])ANNIVERSARY(?:\s*(?:EDITION|VER\.?|COLOR))?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MEMORIAL(?:\s*(?:EDITION|VER\.?))?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'DELUXE',
    patterns: [
      /(?<![非无不])豪华(?:灯光|亮灯|发光|带灯)?[版款]/g,
      /(?<![非无不])(?:灯光|亮灯|发光|带灯)\s*不可动(?:版|款)?/g,
      /(?<![非无不])不可动\s*(?:灯光|亮灯|发光|带灯)(?:版|款)?/g,
      /(?<![非无不])发光立像(?:版|款)?/g,
      /(?<![非无不])(?:灯光|亮灯|发光|带灯)版/g,
      /(?<![A-Z0-9])LIGHTING\s*MODEL(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])DELUXE(?:\s*(?:EDITION|VER\.?))?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'EVENT_EXCLUSIVE',
    patterns: [
      /(?<![非无不])展限/g,
      /(?<![非无不])展会限定/g,
      /(?<![非无不])会场限定/g,
      /(?<![非无不])魂展限定?/g,
      /(?<![非无不])魂会场/g,
      /棱镜外套(?:\s*VER\.?)?/gi,
      /(?<![A-Z0-9])PRISM\s*COAT(?:\s*VER\.?)?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVENT\s*(?:EXCLUSIVE|LIMITED)(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EXCLUSIVE\s*EDITION(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])METAL\s*BUILD\s*EXPO(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EXPO(?:\s*LIMITED)?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])TAMASHII\s*NATIONS?\s*(?:20\d{2}|LIMITED|EXCLUSIVE)(?![A-Z0-9])/gi,
    ],
  },
];

/** 特摄怪兽 / 反派角色词典（对称 Hard Veto：目标商品不含而报价含之则硬否决） */
export const TOKUSATSU_KAIJU_PATTERNS: readonly AliasCanonicalEntry[] = [
  { key: 'KAIJU_GOLZA', patterns: [/哥尔赞/g, /(?<![A-Z0-9])GOLZA(?![A-Z0-9])/gi] },
  { key: 'KAIJU_MELBA', patterns: [/美尔巴/g, /(?<![A-Z0-9])MELBA(?![A-Z0-9])/gi] },
  { key: 'KAIJU_GATANOTHOA', patterns: [/加坦杰厄/g, /(?<![A-Z0-9])GATANOTHOA(?![A-Z0-9])/gi] },
  { key: 'KAIJU_KYRIELOID', patterns: [/基里艾洛德/g, /(?<![A-Z0-9])KYRIELOID(?![A-Z0-9])/gi] },
  { key: 'KAIJU_BALTAN', patterns: [/巴尔坦/g, /(?<![A-Z0-9])BALTAN(?![A-Z0-9])/gi] },
  { key: 'KAIJU_GOMORA', patterns: [/哥莫拉/g, /(?<![A-Z0-9])GOMORA(?![A-Z0-9])/gi] },
  { key: 'KAIJU_ZETTON', patterns: [/杰顿/g, /(?<![A-Z0-9])ZETTON(?![A-Z0-9])/gi] },
  { key: 'KAIJU_CAMEARRA', patterns: [/卡蜜拉/g, /(?<![A-Z0-9])CAMEARRA(?![A-Z0-9])/gi] },
  { key: 'KAIJU_DARRAMB', patterns: [/达拉姆/g, /(?<![A-Z0-9])DARRAMB(?![A-Z0-9])/gi] },
  { key: 'KAIJU_HUDRA', patterns: [/希特拉/g, /(?<![A-Z0-9])HUDRA(?![A-Z0-9])/gi] },
  {
    key: 'KAIJU_GENERIC',
    patterns: [],
    fallbackPatterns: [/怪兽/g, /(?<![A-Z0-9])KAIJU(?![A-Z0-9])/gi],
    fallbackExcludePrefix: 'KAIJU_',
  },
];

/** 多角色 / 合拍 / 选款链接排斥词典（目标商品不含而报价含之则触发 Hard Veto） */
export const GUNDAM_BUNDLE_PATTERNS: readonly AliasCanonicalEntry[] = [
  { key: 'BUNDLE_KAIJU_SET', patterns: [/怪兽套装/g] },
  { key: 'BUNDLE_PICK_ANY', patterns: [/任选/g] },
  { key: 'BUNDLE_MULTI_STYLE', patterns: [/多款/g] },
  { key: 'BUNDLE_COLLECTION', patterns: [/合集/g] },
  { key: 'BUNDLE_COMBINED', patterns: [/合拍/g] },
  { key: 'BUNDLE_CONTACT_FIRST', patterns: [/拍前联系/g, /拍前沟通/g] },
  {
    key: 'BUNDLE_MULTI_EDITION',
    patterns: [
      /(?<![非无不])(?:普通|常规|标准|普版?)(?:[/／、,+＋])?\s*(?:DX\s*豪华|豪华\s*DX|豪华|DX|夜战|夜间战斗)(?:版|款|式样|套装)?/gi,
      /(?<![非无不])(?:普通|常规|标准)(?:版|款)(?:\s*[/／、,+＋]\s*|\s+)(?:DX\s*豪华|豪华\s*DX|豪华|DX|夜战|夜间战斗|彩透|透明|电镀|运输台|输送台)(?:版|款|式样|套装|输送台|运输台)?/gi,
      /(?<![非无不])(?:DX\s*豪华|豪华\s*DX|豪华|DX)(?:版|款|套装)?(?:\s*[/／、,+＋]\s*|\s+)(?:普通|常规|标准|普版?)(?:版|款)?/gi,
      /(?<![非无不])(?:豪华|DX)\s*(?:[/／、,+＋])?\s*(?:夜战|夜间战斗)(?:版|款|式样)?/gi,
      /(?<![非无不])(?:夜战|夜间战斗)\s*[/／、,+＋]\s*(?:普通|常规|标准|豪华|DX)(?:版|款)?/gi,
    ],
  },
  {
    key: 'BUNDLE_MULTI_UNIT',
    patterns: [
      /初号机?[\s/／、,+＋]+(?:(?:试作)?零|二|三|四|六|八|十三|0?2|0?3|0?4|0?6|0?8)(?:号机?)?(?:[\s/／、,+＋]+(?:(?:试作)?零|二|三|四|六|八|十三|0?2|0?3|0?4|0?6|0?8)(?:号机?)?)*[\s/／、,+＋]*号机?/g,
      /(?:(?:试作)?零|二|三|四|六|八)号机?[\s/／、,+＋]+初号机?/g,
      /(?<![A-Z0-9])(?:0|1|2|3|4|6|8|零|二|三|四|六|八)\s*[/／、]\s*(?:0|1|2|3|4|6|8|零|二|三|四|六|八)(?:\s*[/／、]\s*(?:0|1|2|3|4|6|8|零|二|三|四|六|八))*\s*号机?/g,
    ],
  },
];

/** 合法的“高达机体 ↔ 对应驾驶员”共现映射（消除拼装/机体标题同写驾驶员导致的 multi_model 假阳性） */
export const VALID_MS_PILOT_PAIRS: Readonly<Record<string, readonly string[]>> = {
  SAZABI: ['CHAR_CHAR'],
  CHAR_ZAKU_II: ['CHAR_CHAR'],
  CHAR_ZGOK: ['CHAR_CHAR'],
  RX78_CA: ['CHAR_CHAR'],
  NU_GUNDAM: ['CHAR_AMURO'],
  HI_NU: ['CHAR_AMURO'],
  RX78_2: ['CHAR_AMURO'],
  RX78_3: ['CHAR_AMURO'],
  ZETA_3: ['CHAR_AMURO'],
  ZETA: ['CHAR_AMURO'],
  AERIAL: ['CHAR_SULETTA'],
  CALIBARN: ['CHAR_SULETTA'],
};

/** 显式联名/联动限定词（用于在“机体 + 联名角色联动”标题中区分官方联名涂装与多角色合拍） */
export const EXPLICIT_COLLAB_MARKER_REGEX =
  /(?<![非无不])(?:联名|联动|合作[款版])|(?<![A-Z0-9])(?:COLLAB(?:ORATION)?|CROSSOVER)(?![A-Z0-9])/i;

/** 高达机体 canonical 别名表（长词优先，避免“强袭自由”误命中“自由”，“海牛”误命中“牛”） */
export const GUNDAM_MS_ALIAS_CANONICAL: readonly AliasCanonicalEntry[] = [
  {
    key: 'SEED_20TH_MS_SET',
    patterns: [
      /(?:机动战士高达\s*)?SEED\s*[>》]?\s*20周年(?:纪念)?\s*MS套装/gi,
      /20周年(?:纪念)?\s*MS套装/g,
      /(?:RG\s*)?自由\s*[/／、,+＋\s]*\s*(?:RG\s*)?正义\s*[/／、,+＋\s]*\s*(?:HG\s*)?神意(?:套装|三机)?/gi,
    ],
  },
  {
    key: 'PROVIDENCE',
    patterns: [
      /(?:神意|天意|天帝)(?:\s*(?:高|敢)达)?/g,
      /(?<![A-Z0-9])PROVIDENCE(?:\s*GUNDAM)?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ZGMF-X13A(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'HI_NU',
    patterns: [
      /(?<![A-Z0-9])HI[\s-]*(?:[νΝV]|NU)(?![A-Z0-9])/gi,
      /海牛/g,
      /超级米加火箭筒发射器/g,
      /(?<![A-Z0-9])RX-93-?[VνΝ]-?2(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'NU_GUNDAM',
    patterns: [
      /福冈牛(?:(?:高|敢)达)?/g,
      /重装?牛(?:(?:高|敢)达)?/g,
      /牛(?:高|敢)达/g,
      /[νΝ]\s*(?:高|敢)达/g,
      /(?<![A-Z0-9])NU\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])NU\s*HWS(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])FA-?93\s*HWS(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])RX[\s-]?93[\s-]?FF(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])RX-93(?!FF|-?[VνΝ]-?2|[A-Z0-9])/gi,
    ],
  },
  {
    key: 'MIGHTY_STRIKE_FREEDOM',
    patterns: [
      /非凡(?:强袭|突击)自由(?:(?:高|敢)达)?/g,
      /非凡强自/g,
      /MIGHTY\s*STRIKE\s*FREEDOM/gi,
      /(?<![A-Z0-9])ZGMF\/A-262PD-P(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'STRIKE_FREEDOM',
    patterns: [
      /(?:强袭|突击)自由(?:(?:高|敢)达)?/g,
      /STRIKE\s*FREEDOM/gi,
      /(?<![A-Z0-9])ZGMF-X20A(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'RISING_FREEDOM',
    patterns: [
      /飞升自由(?:(?:高|敢)达)?/g,
      /(?<![A-Z0-9])RISING\s*FREEDOM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])STTS-909(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'DESTINY',
    patterns: [
      /命运\s*(?:高|敢)达/g,
      /命运(?=(?:\s*20\d{2})?\s*(?:MBBUILD|MB|METAL\s*BUILD)?\s*(?:高|敢)达)/gi,
      /(?<=魂红\s*)命运/g,
      /命运(?=\s*魂红)/g,
      /(?<![A-Z0-9])DESTINY\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ZGMF-X42S(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'FREEDOM',
    patterns: [
      /雪耀(?:自由)?(?:(?:高|敢)达)?/g,
      /(?<!突击|强袭|非凡|飞升)自由\s*(?:高|敢)达/g,
      /(?:MG|RG|MGSD)自由/gi,
      /(?<!突击|强袭|非凡|飞升)自由\s*2\.0/g,
      /FREEDOM\s*GUNDAM/gi,
      /(?<![A-Z0-9])ZGMF-X10A(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'INFINITE_JUSTICE',
    patterns: [
      /无限正义(?:(?:高|敢)达)?/g,
      /(?<![A-Z0-9])INFINITE\s*JUSTICE(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ZGMF-X19A(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ZGMF-X1919M2(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'IMMORTAL_JUSTICE',
    patterns: [
      /不朽正义(?:(?:高|敢)达)?/g,
      /(?<![A-Z0-9])IMMORTAL\s*JUSTICE(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])STTS-808(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'JUSTICE',
    patterns: [
      /正义(?:高|敢)达/g,
      /(?<![A-Z0-9])JUSTICE\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ZGMF-X09A(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SKYGRASPER',
    patterns: [
      /空中霸王(?:\s*[+＋ ]?\s*(?:强袭(?:高|敢)达(?:炮击\/剑装背包|空装)|(?:重炮|炮击|炮装|巨剑|剑装)[+＋/／\s]*(?:重炮|炮击|炮装|巨剑|剑装)?强袭背包))?/g,
      /(?<![A-Z0-9])SKYGRASPER(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])FX-550(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'BUILD_STRIKE',
    patterns: [
      /创制强袭(?:(?:高|敢)达)?/g,
      /(?<![A-Z0-9])BUILD\s*STRIKE(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GAT-X105B(?:\/FP)?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'STRIKE_ROUGE',
    patterns: [
      /强袭(?:(?:高|敢)达)?\s*嫣红\s*凤装(?:备)?/g,
      /嫣红强袭(?:(?:高|敢)达)?/g,
      /嫣红\s*凤装(?:备)?(?:\s*强袭)?(?:\s*(?:高|敢)达)?/g,
      /嫣红[^\n]{0,12}强袭(?:(?:高|敢)达)?/g,
      /空装强袭嫣红/g,
      /(?<![A-Z0-9])STRIKE\s*ROUGE(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MBF-02(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'STRIKE_NOIR',
    patterns: [
      /漆黑强袭(?:(?:高|敢)达)?/g,
      /(?<![A-Z0-9])STRIKE\s*NOIR(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GAT-X105E(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SNIPER_PACK',
    patterns: [
      /狙击手背包/g,
      /狙击炮\s*背包/g,
      /狙击背包/g,
      /(?<![A-Z0-9])SNIPER\s*PACK(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'POSITRON_CANNON_PACK',
    patterns: [
      /阳电子炮\s*背包/g,
      /(?<=(?:异端|强袭|ASTRAY|STRIKE)[^\n]{0,20})阳电子炮(?=(?:[^\n]{0,16}(?:配件包|背包))?)/gi,
      /(?<![A-Z0-9])(?:LOHENGRIN|LOENGRAUN)\s*LAUNCHER(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'CALETVWLCH',
    patterns: [/王者之剑(?:装备)?/g, /(?<![A-Z0-9])CALETVWLCH(?![A-Z0-9])/gi],
  },
  {
    key: 'STRIKE',
    patterns: [
      /(?:空战型?|空装|翔翼型?|完美)?强袭(?:高|敢)达/g,
      /完美强袭/g,
      /(?<![A-Z0-9])(?:AILE\s*|PERFECT\s*)?STRIKE\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GAT-X105(?![BE]|[A-Z0-9])/gi,
    ],
    fallbackPatterns: [/(?<![完美创制嫣红漆黑])强袭(?!自由)/g],
    fallbackExcludeKeys: [
      'MIGHTY_STRIKE_FREEDOM',
      'STRIKE_FREEDOM',
      'BUILD_STRIKE',
      'STRIKE_ROUGE',
      'STRIKE_NOIR',
      'SKYGRASPER',
      'CALETVWLCH',
    ],
  },
  {
    key: 'BANSHEE',
    patterns: [
      /独角兽(?:(?:高|敢)达)?\s*[2二]号机(?:\s*报丧女妖)?/gi,
      /报丧女妖/g,
      /BANSHEE/gi,
      /(?<![A-Z0-9])RX-0\[N\](?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'PHENEX',
    patterns: [
      /独角兽(?:(?:高|敢)达)?\s*[3三]号机(?:\s*(?:菲尼克斯|PHENEX))?/gi,
      /菲尼克斯/g,
      /(?<![A-Z0-9])PHENEX(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'UNICORN',
    patterns: [/独角兽/g, /UNICORN/gi],
  },
  {
    key: 'SAZABI',
    patterns: [
      /沙扎比/g,
      /SAZABI/gi,
      /(?<![A-Z0-9])MSN[\s-]?04[\s-]?FF(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MSN-04(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SINANJU',
    patterns: [/新安洲/g, /SINANJU/gi, /(?<![A-Z0-9])MSN-06S(?![A-Z0-9])/gi],
  },
  {
    key: 'KSHATRIYA',
    patterns: [
      /刹帝利/g,
      /(?<![A-Z0-9])KSHATRIYA(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])NZ-666(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ZEONG',
    patterns: [/吉翁号/g, /(?<![A-Z0-9])ZEONG(?![A-Z0-9])/gi, /(?<![A-Z0-9])MSN-02(?![A-Z0-9])/gi],
  },
  {
    key: 'WING_ZERO',
    patterns: [
      /飞翼(?:(?:高|敢)达)?零式/g,
      /零式飞翼/g,
      /W-?(?:高|敢)达零式/gi,
      /掉毛/g,
      /WING\s*(?:GUNDAM\s*)?ZERO/gi,
      /(?<![A-Z0-9])XXXG-00W0(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'WING_GUNDAM',
    patterns: [
      /飞翼(?:高|敢)达/g,
      /(?<![A-Z0-9])WING\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])XXXG-01W(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'EPHION',
    patterns: [
      /艾比安(?:(?:高|敢)达)?/g,
      /(?<![A-Z0-9])EPYON(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])OZ-13MS(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'TALLGEESE',
    patterns: [
      /托鲁基斯/g,
      /多鲁基斯/g,
      /(?<![A-Z0-9])TALLGEESE(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])OZ-00MS(?:2B?)?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'OO_QANT',
    patterns: [
      /量子型\s*00/gi,
      /(?<![A-Z0-9])(?:00|OO)\s*QAN\s*\[?T\]?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])QAN\s*\[?T\]?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])(?:00|OO)\s*Q(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GNT-0000(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'OO_XN_RAISER',
    patterns: [/(?<![A-Z0-9])(?:00|OO)\s*XN\s*RAISER(?:\s*[+＋]\s*七剑)?(?![A-Z0-9])/gi],
  },
  {
    key: 'GN_SWORD_II_BLASTER',
    patterns: [
      /GN\s*剑\s*(?:II|Ⅱ|2)\s*爆裂步枪/gi,
      /(?<![A-Z0-9])GN\s*SWORD\s*(?:II|Ⅱ|2)\s*BLASTER(?![A-Z0-9])/gi,
      /GN\s*剑\s*(?:II|Ⅱ|2)(?=\s*(?:武器)?配件包)/gi,
    ],
  },
  {
    key: 'GN_ARMS_TYPE_E',
    patterns: [
      /(?<![A-Z0-9])GN\s*ARMS\s*TYPE[\s-]*E(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GNR-001E(?![A-Z0-9])/gi,
      /GN\s*(?:装甲|马甲)\s*(?:TYPE[\s-]*)?E型?/gi,
      /马甲\s*E型?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GN_ARMS_TYPE_D',
    patterns: [
      /(?<![A-Z0-9])GN\s*ARMS\s*TYPE[\s-]*D(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GNR-001D(?![A-Z0-9])/gi,
      /GN\s*(?:装甲|马甲)\s*(?:TYPE[\s-]*)?D型?/gi,
      /马甲\s*D型?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GN_ARMS_TYPE_K',
    patterns: [
      /(?<![A-Z0-9])GN\s*ARMS\s*TYPE[\s-]*K(?![A-Z0-9])/gi,
      /GN\s*(?:装甲|马甲)\s*(?:TYPE[\s-]*)?K型?/gi,
      /马甲\s*K型?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'OO_SEVEN_SWORD',
    patterns: [
      /(?<![A-Z0-9])GN-?0000?\s*GNHW\/7S(?:G(?:D2)?)?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])7SGD2(?![A-Z0-9])/gi,
      /(?:00|OO)\s*R?\s*(?:高|敢)达[^\n]{0,18}(?:SEVEN\s*SWORDS?(?:\/G)?|七剑(?:型?\/?G)?|7剑)/gi,
      /(?:00|OO)\s*R?\s*(?:七剑|7剑)(?:型?\/?G)?(?:(?:高|敢)达)?/gi,
      /(?:七剑|7剑)(?:型?\/?G)?\s*(?:00|OO)\s*(?:高|敢)达/gi,
      /(?<![A-Z0-9])(?:00|OO)\s*(?:GUNDAM\s*)?SEVEN\s*SWORDS?(?:\/G)?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])SEVEN\s*SWORDS?(?:\/G)?(?![A-Z0-9])/gi,
      /红七剑/g,
      /(?:七剑|7剑)\s*\/?\s*G(?![A-Z0-9])/gi,
      /(?<=(?:(?:00|OO)\s*(?:高|敢)达|GUNDAM|PG|MG|RG|HG)[^\n]{0,20})(?:七剑|7剑)(?:型)?/gi,
      /(?:七剑|7剑)(?:型)?(?=[^\n]{0,20}(?:(?:00|OO)\s*(?:高|敢)达|SEVEN\s*SWORDS?|监察者型|检察[型官]))/gi,
      /(?<=(?:(?:00|OO)\s*(?:高|敢)达|RG|PG|MG)[^\n]{0,20})(?:监察者型|检察[型官])/gi,
      /(?:监察者型|检察[型官])(?=[^\n]{0,20}(?:(?:00|OO)\s*(?:高|敢)达|红七剑|七剑|7剑))/gi,
    ],
  },
  {
    key: 'OO_RAISER',
    patterns: [
      /(?<![A-Z0-9])(?:00|OO)\s*GUNDAM\s*TRANS[\s-]?AM\s*RAISER(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])TRANS[\s-]?AM\s*RAISER(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])(?:00|OO)[\s-]*RAISER(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])00R(?![A-Z0-9])/gi,
      /00强化模组/g,
      /双零强化/g,
    ],
  },
  {
    key: 'AERIAL',
    patterns: [/风灵/g, /AERIAL/gi, /(?<![A-Z0-9])XVX-016(?![A-Z0-9])/gi],
  },
  {
    key: 'EXIA',
    patterns: [/能天使/g, /EXIA/gi, /(?<![A-Z0-9])GN-001(?![A-Z0-9])/gi],
  },
  {
    key: 'DYNAMES',
    patterns: [
      /力天使(?:(?:高|敢)达)?/g,
      /(?<![A-Z0-9])DYNAMES(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GN-002(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ASTRAEA',
    patterns: [
      /正义女神(?:(?:高|敢)达)?/g,
      /(?:红|白|黑)正妹/g,
      /试作\s*XN\s*(?:组件|配件包?)/gi,
      /(?<![A-Z0-9])ASTRAEA(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GNY-001[FX]?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'BARBATOS',
    patterns: [/巴巴托斯/g, /BARBATOS/gi, /(?<![A-Z0-9])ASW-G-08(?![A-Z0-9])/gi],
  },
  {
    key: 'CROSSBONE',
    patterns: [
      /海盗\s*(?:(?:高|敢)达)?\s*X-?[0123](?![0-9])/gi,
      /海盗\s*(?:高|敢)达/gi,
      /(?<![A-Z0-9])CROSSBONE(?:\s*GUNDAM)?(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])XM-?X-?[0123](?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GUNDAM_X',
    patterns: [/(?<!海盗)(?:高|敢)达X(?!\d)/gi, /GUNDAM\s*X(?![A-Z0-9])/gi],
  },
  {
    key: 'CALIBARN',
    patterns: [/异灵(?:高|敢)达/g, /异灵/g, /CALIBARN/gi, /(?<![A-Z0-9])X-EX01(?![A-Z0-9])/gi],
  },
  {
    key: 'GOD_GUNDAM',
    patterns: [
      /(?<![死邪雷战火魔龙女])神\s*[&＆]\s*(?:MB\s*)?神(?:(?:高|敢)达)?\s*(?:二式|2式|贰)?/gi,
      /(?<![死邪雷战火魔龙女])神(?:(?:高|敢)达)?\s*(?:二式|2式|贰)/g,
      /(?<![死邪雷战火魔龙女])神(?:高|敢)达/g,
      /GOD\s*GUNDAM/gi,
      /BURNING\s*GUNDAM/gi,
      /(?<![A-Z0-9])GF13-017NJII(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GUNDAM_1_5',
    patterns: [
      /(?<![0-9.])1\.5\s*(?:高|敢)达/g,
      /(?<![A-Z0-9])1\.5\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])CB-001\.5(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'KAMPFER',
    patterns: [
      /京宝[梵凡]/g,
      /鸡煲饭/g,
      /(?<![A-Z0-9])KAMPFER(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MS-?18E(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'SHINING_GUNDAM',
    patterns: [
      /闪光(?:\s*(?:PGU|PG|MGEX|MGSD|MG|RG|HG(?:FC|UC)?|FM|EG|SD|MB|MR魂|R魂|ROBOT魂))?\s*(?:高|敢)达/gi,
      /(?<![A-Z0-9])SHINING\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GF13-017NJ(?!II|[A-Z0-9])/gi,
    ],
  },
  {
    key: 'RED_FRAME_KAI',
    patterns: [
      /异端(?:高|敢)达红色机[·.\s]*改/g,
      /红色异端(?:(?:高|敢)达)?改/g,
      /红异端改/g,
      /红色机改/g,
      /RED\s*FRAME\s*KAI/gi,
      /(?<![A-Z0-9])MBF-P02KAI(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'RED_FRAME',
    patterns: [],
    fallbackPatterns: [
      /异端(?:高|敢)达红色机/g,
      /红色异端(?:(?:高|敢)达)?/g,
      /红异端/g,
      /(?<![A-Z0-9])RED\s*FRAME(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MBF-P02(?!KAI|[A-Z0-9])/gi,
    ],
    fallbackExcludeKeys: ['RED_FRAME_KAI'],
  },
  {
    key: 'GOLD_FRAME_AMATSU_HANA',
    patterns: [
      /(?:异端(?:(?:高|敢)达)?金色机|金色?异端(?:(?:高|敢)达)?|金色机)[·.\s"“”'‘’「」『』()（）]*天[\s·."“”'‘’「」『』()（）]*(?:哈娜|风花机|华)/g,
      /(?:异端(?:(?:高|敢)达)?金色机|金色?异端(?:(?:高|敢)达)?|金色机)[^\n]{0,16}天花/g,
      /天[\s·."“”'‘’「」『』()（）]*(?:哈娜|风花机)/g,
      /(?<![A-Z0-9])AMATSU\s*HANA(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MBF-?P-?01-?RE3(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GOLD_FRAME_AMATSU_MINA',
    patterns: [
      /(?:异端(?:(?:高|敢)达)?金色机|金色?异端(?:(?:高|敢)达)?|金色机)[·.\s"“”'‘’「」『』()（）]*天[·.\s"“”'‘’「」『』()（）]*(?:蜜纳|蜜娜|米娜|密纳|密娜|迷娜)/g,
      /天[·.\s"“”'‘’「」『』()（）]*(?:蜜纳|蜜娜|米娜|密纳|密娜|迷娜)/g,
      /(?:蜜纳|蜜娜|米娜|密纳|密娜|迷娜)/g,
      /(?<![A-Z0-9])AMATSU\s*MINA(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MBF-?P-?01-?RE2(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GOLD_FRAME_AMATSU',
    patterns: [],
    fallbackPatterns: [
      /(?:异端(?:(?:高|敢)达)?金色机|金色?异端(?:(?:高|敢)达)?|金色机)[·.\s"“”'‘’「」『』()（）]*天(?![空])/g,
      /(?<![A-Z0-9])GOLD\s*FRAME\s*AMATSU(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MBF-?P-?01-?RE(?![23A-Z0-9])/gi,
    ],
    fallbackExcludeKeys: ['GOLD_FRAME_AMATSU_HANA', 'GOLD_FRAME_AMATSU_MINA'],
  },
  {
    key: 'GOLD_FRAME',
    patterns: [],
    fallbackPatterns: [
      /异端(?:高|敢)达金色机/g,
      /金色异端(?:(?:高|敢)达)?/g,
      /金异端/g,
      /(?<![A-Z0-9])GOLD\s*FRAME(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MBF-?P-?01(?![A-Z0-9])/gi,
    ],
    fallbackExcludeKeys: ['GOLD_FRAME_AMATSU_HANA', 'GOLD_FRAME_AMATSU_MINA', 'GOLD_FRAME_AMATSU'],
  },
  {
    key: 'BLUE_FRAME',
    patterns: [
      /异端(?:高|敢)达蓝色机/g,
      /蓝色异端(?:(?:高|敢)达)?/g,
      /蓝异端/g,
      /(?<![A-Z0-9])BLUE\s*FRAME(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MBF-P03R?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'AKATSUKI',
    patterns: [
      /拂晓(?:(?:高|敢)达)?/g,
      /(?<![A-Z0-9])AKATSUKI(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ORB-01(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'F91',
    patterns: [
      /(?:高|敢)达\s*F-?91/gi,
      /F-?91\s*(?:高|敢)达/gi,
      /(?<![A-Z0-9])GUNDAM\s*F-?91(?![A-Z0-9])/gi,
      /(?:(?<=(?:高达|敢达|机动战士|GUNDAM|METAL\s*BUILD|MB|MG|HG)[^\n]{0,20})(?<![A-Z0-9])F-?91(?![A-Z0-9])|(?<![A-Z0-9])F-?91(?![A-Z0-9])(?=[^\n]{0,20}(?:高达|敢达|机动战士|GUNDAM|MSV)))/gi,
    ],
  },
  {
    key: 'ZZ_GUNDAM',
    patterns: [
      /(?<![A-Z0-9])ZZ\s*(?:高|敢)达/gi,
      /(?<![A-Z0-9])ZZ\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MSZ-010S?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ZETA_3',
    patterns: [
      /(?<![A-Z0-9])Z(?:ETA)?\s*(?:高|敢)达\s*[3三]号机?/gi,
      /(?<![A-Z0-9])ZETA\s*[3三]号机?/gi,
      /(?<![A-Z0-9])Z3\s*(?:高|敢)达/gi,
      /(?<![A-Z0-9])MSZ-006-3(?![A-Z0-9])/gi,
      /(?:(?<=(?:高达|敢达|GUNDAM|ZETA|MSZ-006|阿姆罗|PG|MG|RG|HG(?:UC)?|METAL\s*ROBOT|METAL\s*BUILD)[^\n]{0,30})(?<![A-Z0-9])Z3(?![A-Z0-9])|(?<![A-Z0-9])Z3(?![A-Z0-9])(?=[^\n]{0,30}(?:高达|敢达|GUNDAM|ZETA|MSZ-006|阿姆罗|三号机|3号机)))/gi,
    ],
  },
  {
    key: 'ZETA',
    patterns: [
      /(?<![A-Z0-9])Z(?:ETA)?\s*(?:高|敢)达/gi,
      /(?<![A-Z0-9])ZETA\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MSZ-006(?!-3|C1|A1|[A-Z0-9])/gi,
    ],
  },
  {
    key: 'MK2',
    patterns: [
      /(?:高|敢)达\s*MK[\s-]*(?:II|Ⅱ|2)(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GUNDAM\s*MK[\s-]*(?:II|2)(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])RX-178(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GP01FB',
    patterns: [
      /(?:(?:高|敢)达)?试[做作][1一]号机\s*(?:全方位推进型|(?<![A-Z0-9])FB(?![A-Z0-9]))/gi,
      /全方位推进型/g,
      /(?<![A-Z0-9])RX[\s-]?78\s*GP01\s*[/／]?\s*FB(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GP01\s*[/／]?\s*FB(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GP01',
    patterns: [
      /(?:(?:高|敢)达)?试[做作][1一]号机\s*玉帘/g,
      /玉帘/g,
      /(?<![A-Z0-9])RX[\s-]?78\s*GP01(?!\s*[/／]?\s*FB|[A-Z0-9])/gi,
      /(?<![A-Z0-9])GP01(?!\s*[/／]?\s*FB|[A-Z0-9])/gi,
    ],
    fallbackPatterns: [/(?:(?:高|敢)达)?试[做作][1一]号机/g],
    fallbackExcludeKeys: ['GP01FB'],
  },
  {
    key: 'GUNDAM_GROUND',
    patterns: [/陆战型(?:高|敢)达/g, /(?<![A-Z0-9])RX-79\[G\](?![A-Z0-9])/gi],
  },
  {
    key: 'CHAR_ZGOK',
    patterns: [
      /(?:红彗星\s*)?夏亚(?:专用)?\s*红?魔蟹/g,
      /红魔蟹/g,
      /(?:红彗星|夏亚(?:专用)?)\s*Z['’′`]?GOK/gi,
      /(?<![A-Z0-9])MSM[\s-]?07S(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'MASS_PRODUCTION_ZGOK',
    patterns: [
      /量产型?\s*(?:Z['’′`]?GOK\s*)?魔蟹/gi,
      /量产型?\s*Z['’′`]?GOK/gi,
      /蓝魔蟹/g,
      /(?<![A-Z0-9])MSM[\s-]?07(?!S|[A-Z0-9])/gi,
    ],
  },
  {
    key: 'ZGOK',
    patterns: [],
    fallbackPatterns: [/魔蟹/g, /(?<![A-Z0-9])Z['’′`]?GOK(?![A-Z0-9])/gi],
    fallbackExcludeKeys: ['CHAR_ZGOK', 'MASS_PRODUCTION_ZGOK'],
  },
  {
    key: 'JOHNNY_RIDDEN_ZAKU',
    patterns: [
      /强尼莱登专用高机动型?扎古(?:\s*(?:II|Ⅱ|2))?/gi,
      /强尼莱登.*扎古/g,
      /(?<![A-Z0-9])MS-06R-2(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'CHAR_ZAKU_II',
    patterns: [
      /夏亚专用红?扎古(?:\s*(?:II|Ⅱ|2))?/gi,
      /电镀红扎古/g,
      /红扎古/g,
      /指挥官型扎古.*夏亚/gi,
      /(?<![A-Z0-9])MS-06S(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ZAKU_II',
    patterns: [/量产型?扎古(?:\s*(?:II|Ⅱ|2))?/gi, /绿扎古/g, /(?<![A-Z0-9])MS-06F?(?![A-Z0-9])/gi],
    fallbackPatterns: [
      /扎古(?:\s*(?:II|Ⅱ|2))?/gi,
      /(?<![A-Z0-9])ZAKU(?:\s*(?:II|Ⅱ|2))?(?![A-Z0-9])/gi,
    ],
    fallbackExcludeKeys: ['CHAR_ZAKU_II', 'JOHNNY_RIDDEN_ZAKU'],
  },
  {
    key: 'IMPULSE',
    patterns: [
      /脉冲(?:高|敢)达/g,
      /脉冲/g,
      /IMPULSE/gi,
      /(?<![A-Z0-9])ZGMF-56E2(?:\/[A-Zα])?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'RX78_CA',
    patterns: [
      /(?<![A-Z0-9])RX[\s-]?78(?:\s*[/／]\s*|\s*)C\.?\s*A\.?(?![A-Z0-9])/gi,
      /夏亚(?:专用)?(?:元祖)?(?:高|敢)达/g,
      /夏亚(?:专用)?\s*78/g,
      /红元祖/g,
    ],
  },
  {
    key: 'RX78_3',
    patterns: [
      /(?<![A-Z0-9])RX[\s-]?78[\s-]?3(?![0-9A-Z])/gi,
      /(?<![A-Z0-9])G-?3\s*(?:高|敢)达/gi,
      /(?<![A-Z0-9])G3(?=\s*EXTRA\s*FINISH)/gi,
    ],
  },
  {
    key: 'RX78_2',
    patterns: [
      /元祖(?:\s*(?:PGU|PG|MG|RG|HG|EG))?\s*(?:高|敢)达/gi,
      /(?<![A-Z0-9])RX[\s-]?78[\s-]?2(?![0-9A-Z])/gi,
    ],
  },
];

/** 日系机器人（含超级系 / 真实系经典）canonical 别名表（长词优先、边界保护） */
export const JAPANESE_ROBOT_ALIAS_CANONICAL: readonly AliasCanonicalEntry[] = [
  {
    key: 'ARX8_LAEVATEIN',
    patterns: [
      /烈焰魔剑/g,
      /(?<![A-Z0-9])LAEVATEIN(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ARX-8(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ARX7_ARBALEST',
    patterns: [
      /强弩兵/g,
      /强弩(?!参考配色|配色)/g,
      /(?<![A-Z0-9])ARBALEST(?!\s*COLOR)(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ARX-7(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'RYUOMARU',
    patterns: [/龙王丸/g, /(?<![A-Z0-9])RYUOMARU(?![A-Z0-9])/gi],
  },
  {
    key: 'RYUJINMARU',
    patterns: [/龙神丸/g, /(?<![A-Z0-9])RYUJINMARU(?![A-Z0-9])/gi],
  },
  {
    key: 'GREAT_MAZINGER',
    patterns: [/大魔神/g, /(?<![A-Z0-9])GREAT\s*MAZINGER(?![A-Z0-9])/gi],
  },
  {
    key: 'MAZINGER_ZERO',
    patterns: [/魔神\s*ZERO(?![A-Z0-9])/gi, /(?<![A-Z0-9])MAZINGER\s*ZERO(?![A-Z0-9])/gi],
  },
  {
    key: 'MAZINKAISER',
    patterns: [/魔神凯撒/g, /(?<![A-Z0-9])MAZINKAISER(?![A-Z0-9])/gi],
  },
  {
    key: 'MAZINGER_Z',
    patterns: [
      /魔神\s*Z(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MAZINGER\s*Z(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GX-105(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GX-01(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])GX-70(?![A-Z0-9])/gi,
    ],
    fallbackPatterns: [/铁甲万能侠/g],
    fallbackExcludeKeys: ['GREAT_MAZINGER', 'MAZINKAISER', 'MAZINGER_ZERO'],
  },
  {
    key: 'SHIN_GETTER',
    patterns: [
      /真[·・.\s]{0,2}盖塔(?:\s*机器人|\s*[1一]号)?/g,
      /(?<![A-Z0-9])SHIN\s*GETTER(?:\s*ROBO)?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'GETTER_ROBO',
    patterns: [/盖塔机器人/g, /盖塔1号/g, /盖塔/g, /(?<![A-Z0-9])GETTER\s*ROBO(?![A-Z0-9])/gi],
  },
  {
    key: 'COMBATTLER_V',
    patterns: [
      /超电磁侠\s*孔巴特拉\s*V(?![A-Z0-9])/gi,
      /孔巴特拉\s*V(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])COMBATTLER\s*V(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'VOLTES_V',
    patterns: [
      /超电磁侠\s*波鲁吉斯\s*V(?![A-Z0-9])/gi,
      /波鲁吉斯\s*V(?![A-Z0-9])/gi,
      /雷霆五号/g,
      /(?<![A-Z0-9])VOLTES\s*V(?![A-Z0-9])/gi,
    ],
    fallbackPatterns: [/超电磁侠/g],
    fallbackExcludeKeys: ['COMBATTLER_V'],
  },
  {
    key: 'PATLABOR_INGRAM',
    patterns: [
      /英格拉姆(?:\s*[·・.\s]*PLUS)?/gi,
      /机动警察/g,
      /(?<![A-Z0-9])INGRAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])AV[\s-]*98(?:\s*PLUS)?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'EVANGELION_13',
    patterns: [
      /新世纪福音战士\s*(?:十三|13)号机/g,
      /(?<![A-Z0-9])EVA\s*(?:十三|13)号机/gi,
      /(?<!\d)13号机/g,
      /十三号机/g,
      /(?<![A-Z0-9])EVANGELION[\s-]*13(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*13(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'EVANGELION_MARK06',
    patterns: [
      /(?:新世纪福音战士|(?<![A-Z0-9])EVA)\s*(?:MARK\.?\s*0?6|六号机|0?6号机)/gi,
      /(?<![A-Z0-9])MARK\.?\s*0?6(?![A-Z0-9])/gi,
      /马克[六6]号/g,
    ],
    fallbackPatterns: [/(?<!(?:高达|敢达|试[作做]|独角兽|盖塔)\s*)(?:六|(?<![1-9])0?6)号机/g],
    fallbackExcludeKeys: ['PATLABOR_INGRAM'],
  },
  {
    key: 'EVANGELION_08',
    patterns: [
      /(?:新世纪福音战士|(?<![A-Z0-9])EVA)\s*(?:正规实用型\s*)?(?:八|0?8)号机\s*[αa]?/gi,
      /(?<![A-Z0-9])EVANGELION[\s-]*0?8(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*0?8(?![A-Z0-9])/gi,
      /(?<!(?:高达|敢达|试[作做]|独角兽|盖塔)\s*)(?:八|(?<![1-9])0?8)号机\s*[αa]/gi,
    ],
  },
  {
    key: 'EVANGELION_04',
    patterns: [
      /(?:(?:新世纪)?福音战士|(?<![A-Z0-9])EVA)\s*(?:四|0?4)号机/gi,
      /四号机\s*白银装甲/g,
      /白银装甲\s*四号机/g,
      /(?<![A-Z0-9])EVANGELION[\s-]*0?4(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*0?4(?![A-Z0-9])/gi,
    ],
    fallbackPatterns: [/(?<!(?:高达|敢达|试[作做]|独角兽|盖塔)\s*)(?:四|(?<![1-9])0?4)号机/g],
    fallbackExcludeKeys: ['PATLABOR_INGRAM'],
  },
  {
    key: 'EVANGELION_03',
    patterns: [
      /(?:新世纪福音战士|(?<![A-Z0-9])EVA)\s*(?:正规实用型\s*)?(?:三|0?3)号机/gi,
      /(?<![A-Z0-9])EVANGELION[\s-]*0?3(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*0?3(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ESV盾牌/gi,
    ],
  },
  {
    key: 'EVANGELION_WEAPON_SET',
    patterns: [
      /(?:新世纪福音战士|福音战士|天鹰战士|(?<![A-Z0-9])EVA(?:NGELION)?(?![A-Z0-9]))[^\n]{0,16}(?:专用)?(?:武装套装|武器配件包|武器包|武装包|武器套装)/gi,
      /(?:专用)?(?:武装套装|武器配件包|武器包|武装包|武器套装)[^\n]{0,16}(?:新世纪福音战士|福音战士|天鹰战士|(?<![A-Z0-9])EVA(?:NGELION)?(?![A-Z0-9]))/gi,
    ],
  },
  {
    key: 'EVANGELION_01',
    patterns: [
      /(?:新世纪福音战士|福音战士|天鹰战士)\s*初号机/g,
      /(?<![A-Z0-9])EVA(?:NGELION)?\s*初号机/gi,
      /(?<![A-Z0-9])EVANGELION[\s-]*01(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*01(?![A-Z0-9])/gi,
    ],
    fallbackPatterns: [/初号机/g],
    fallbackExcludeKeys: ['EVANGELION_WEAPON_SET'],
  },
  {
    key: 'EVANGELION_02',
    patterns: [
      /(?:新世纪福音战士|福音战士|天鹰战士)\s*(?:正规实用型\s*)?(?:二|0?2)号机/g,
      /(?<![A-Z0-9])EVA(?:NGELION)?\s*(?:正规实用型\s*)?(?:二|0?2)号机/gi,
      /(?<![A-Z0-9])EVANGELION[\s-]*02(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*02(?![A-Z0-9])/gi,
    ],
    fallbackPatterns: [
      /(?<!(?:高达|敢达|试[作做]|独角兽|盖塔|正义女神)\s*)二号机/g,
      /(?<!(?:高达|敢达|试[作做]|独角兽|盖塔|正义女神)\s*)(?<![1-9])0?2号机/g,
    ],
    fallbackExcludeKeys: ['PATLABOR_INGRAM', 'EVANGELION_WEAPON_SET'],
  },
  {
    key: 'EVANGELION_00',
    patterns: [
      /(?:新世纪福音战士|福音战士|天鹰战士)\s*(?:试[作做]\s*)?零号机/g,
      /(?<![A-Z0-9])EVA(?:NGELION)?\s*(?:试[作做]\s*)?零号机/gi,
      /(?<![A-Z0-9])EVANGELION[\s-]*00(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*00(?![A-Z0-9])/gi,
    ],
    fallbackPatterns: [/零号机/g],
    fallbackExcludeKeys: ['EVANGELION_WEAPON_SET'],
  },
  {
    key: 'GURREN_LAGANN',
    patterns: [/红莲螺岩/g, /天元突破/g, /(?<![A-Z0-9])GURREN\s*LAGANN(?![A-Z0-9])/gi],
  },
  {
    key: 'CODE_GEASS_LANCELOT',
    patterns: [/兰斯洛特/g, /(?<![A-Z0-9])LANCELOT(?![A-Z0-9])/gi],
  },
  {
    key: 'CODE_GEASS_GUREN',
    patterns: [/红莲圣天八[极级]式/g, /红莲二式/g, /(?<![A-Z0-9])GUREN(?![A-Z0-9])/gi],
  },
  {
    key: 'CODE_GEASS_JUCHITIAN',
    patterns: [/鞠炽天/g],
  },
  {
    key: 'DUNBINE_SIRBINE',
    patterns: [/雪霸/g, /(?<![A-Z0-9])SIRBINE(?![A-Z0-9])/gi],
  },
  {
    key: 'DUNBINE_VELBINE',
    patterns: [/贝尔拜[恩因]/g, /维尔宾/g, /(?<![A-Z0-9])VELBINE(?![A-Z0-9])/gi],
  },
  {
    key: 'NIRVASH_TYPE_ZERO',
    patterns: [/尼[尔瓦]{2}修/g, /(?<![A-Z0-9])NIRVASH(?![A-Z0-9])/gi],
  },
  {
    key: 'MACROSS_VF1',
    patterns: [/(?<![A-Z0-9])VF-?1[SJA](?![A-Z0-9])/gi, /女武神/g, /超时空要塞/g],
  },
  {
    key: 'GOLDY_MARG',
    patterns: [
      /黄金[玛马]格/g,
      /高鲁帝[马玛]克/g,
      /高鲁帝[马玛]格/g,
      /黄金锤/g,
      /(?<![A-Z0-9])GOLDY\s*MARG(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'STAR_GAOGAIGAR',
    patterns: [/星际我王凯牙/g, /(?<![A-Z0-9])STAR\s*GAOGAIGAR(?![A-Z0-9])/gi],
  },
  {
    key: 'GAOGAIGAR',
    patterns: [/我王凯牙/g, /(?<![A-Z0-9])GAOGAIGAR(?![A-Z0-9])/gi],
    fallbackPatterns: [/勇者王/g],
    fallbackExcludeKeys: ['GOLDY_MARG', 'STAR_GAOGAIGAR'],
  },
  {
    key: 'DANCUGA',
    patterns: [/断空我/g, /(?<![A-Z0-9])DANCO?UGA(?![A-Z0-9])/gi],
  },
  {
    key: 'GUNBUSTER',
    patterns: [/飞跃巅峰/g, /钢巴斯达/g, /(?<![A-Z0-9])GUNBUSTER(?![A-Z0-9])/gi],
  },
  {
    key: 'MECHAGODZILLA',
    patterns: [/机械哥斯拉/g, /(?<![A-Z0-9])MECHA\s*GODZILLA(?![A-Z0-9])/gi],
  },
  {
    key: 'GODZILLA',
    patterns: [/哥斯拉/g, /(?<![A-Z0-9])GODZILLA(?![A-Z0-9])/gi],
  },
  {
    key: 'YAMATO',
    patterns: [/(?<![A-Z0-9])YAMATO(?![A-Z0-9])/gi, /宇宙战舰大和号/g, /大和号/g],
  },
  {
    key: 'MILLENNIUM_FALCON',
    patterns: [/千年隼/g, /(?<![A-Z0-9])MILLENNIUM\s*FALCON(?![A-Z0-9])/gi],
  },
];

/** 假面骑士 / 超级战队 / 奥特曼角色 canonical 别名表（长词优先、严防短词误伤） */
export const TOKUSATSU_ALIAS_CANONICAL: readonly AliasCanonicalEntry[] = [
  // 假面骑士（Kamen Rider）
  {
    key: 'KR_KUUGA',
    patterns: [/空我/g, /(?<![A-Z0-9])KUUGA(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_AGITO',
    patterns: [/亚极陀/g, /(?<![A-Z0-9])AGITO(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_RYUKI',
    patterns: [/龙骑(?!兵)/g, /(?<![A-Z0-9])RYUKI(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_FAIZ',
    patterns: [
      /法伊兹/g,
      /(?<![A-Z0-9])FAIZ(?![A-Z0-9])/gi,
      /(?:假面骑士|KAMEN\s*RIDER|真骨[雕彫]|S\.?H\.?\s*FIGUARTS|(?<![A-Z0-9])SHF|(?<![A-Z0-9])CSM)\s*555(?![0-9A-Z.\-/]|\s*(?:元|块|折|日元|円|MM|CM|ML|KG|G|RMB|CNY|JPY)(?![A-Z]))/gi,
    ],
  },
  {
    key: 'KR_BLADE',
    patterns: [
      /假面骑士\s*剑/g,
      /(?<![A-Z0-9])KAMEN\s*RIDER\s*BLADE(?![A-Z0-9])/gi,
      /(?<!(?:GN|BEAM|DUEL|SWORD|LASER|ENERGY|THERMAL|HEAT|PLASMA|HYPER|ASTRAL)\s+)(?<![A-Z0-9])BLADE(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'KR_KABUTO',
    patterns: [/甲斗/g, /(?<![A-Z0-9])KABUTO(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_DEN_O',
    patterns: [/电王/g, /(?<![A-Z0-9])DEN-?O(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_DECADE',
    patterns: [
      /帝骑/g,
      /(?<![A-Z0-9])KAMEN\s*RIDER\s*DECADE(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])DECADE(?!\s*(?:ANNIVERSARY|EDITION))(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'KR_W',
    patterns: [/假面骑士\s*W(?![A-Z0-9])/gi, /(?<![A-Z0-9])KAMEN\s*RIDER\s*W(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_OOO',
    patterns: [/欧兹/g, /假面骑士\s*OOO(?![A-Z0-9])/gi, /(?<![A-Z0-9])OOO(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_FOURZE',
    patterns: [/卌骑/g, /(?<![A-Z0-9])FOURZE(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_BUILD',
    patterns: [
      /创骑/g,
      /假面骑士\s*BUILD(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])KAMEN\s*RIDER\s*BUILD(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'KR_ZI_O',
    patterns: [/时王/g, /(?<![A-Z0-9])ZI-?O(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_ZERO_ONE',
    patterns: [
      /假面骑士\s*零一/g,
      /零一/g,
      /假面骑士\s*01(?![0-9])/g,
      /(?<![A-Z0-9])ZERO-ONE(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'KR_GEATS',
    patterns: [/极狐/g, /(?<![A-Z0-9])GEATS(?![A-Z0-9])/gi],
  },
  {
    key: 'KR_ICHIGO',
    patterns: [
      /假面骑士\s*新?\s*[1一]号/g,
      /新\s*1号/g,
      /(?<![A-Z0-9])KAMEN\s*RIDER\s*ICHIGO(?![A-Z0-9])/gi,
    ],
    fallbackPatterns: [/(?<!KUROSAKI[\s-]+)(?<![A-Z0-9])ICHIGO(?![\s-]+KUROSAKI)(?![A-Z0-9])/gi],
    fallbackExcludeKeys: ['ANIME_ICHIGO_BLEACH'],
  },
  {
    key: 'KR_BLACK',
    patterns: [
      /假面骑士\s*BLACK(?:\s*SUN)?(?![A-Z0-9])/gi,
      /影月/g,
      /(?<![A-Z0-9])BLACK\s*SUN(?![A-Z0-9])/gi,
    ],
  },

  // 超级战队（Super Sentai）
  {
    key: 'SENTAI_DAIZYUJIN',
    patterns: [/大兽神/g, /(?<![A-Z0-9])DAIZYUJIN(?![A-Z0-9])/gi, /恐龙战队/g],
  },
  {
    key: 'SENTAI_KING_OHGER',
    patterns: [/虫王战队/g, /君王者/g, /(?<![A-Z0-9])KING-?OHGER(?![A-Z0-9])/gi],
  },
  {
    key: 'SENTAI_DON_MOMOTARO',
    patterns: [/暴太郎/g, /桃太郎/g, /(?<![A-Z0-9])DON\s*MOMOTARO(?![A-Z0-9])/gi],
  },
  {
    key: 'SENTAI_GOKAIGER',
    patterns: [/豪快者/g, /海贼战队/g, /(?<![A-Z0-9])GOKAIGER(?![A-Z0-9])/gi],
  },
  {
    key: 'SENTAI_DEKARANGER',
    patterns: [/特搜战队/g, /(?<![A-Z0-9])DEKARANGER(?![A-Z0-9])/gi],
  },

  // 奥特曼（Ultraman：具体奥特曼优先并吸收紧邻的“奥特曼”，通用 ULTRAMAN_CLASSIC 兜底放最后）
  {
    key: 'ULTRAMAN_TIGA',
    patterns: [
      /(?:奥特曼\s*)?迪迦(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])(?:ULTRAMAN\s*)?TIGA(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_DYNA',
    patterns: [
      /(?:奥特曼\s*)?戴拿(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])(?:ULTRAMAN\s*)?DYNA(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_GAIA',
    patterns: [
      /(?:奥特曼\s*)?盖亚(?!高达)(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])(?:ULTRAMAN\s*)?GAIA(?!\s*GUNDAM)(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_ZERO',
    patterns: [
      /(?:奥特曼\s*)?赛罗(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])ULTRAMAN\s*ZERO(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ZERO\s*奥特曼/gi,
      /奥特曼\s*ZERO(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_BELIAL',
    patterns: [
      /(?:奥特曼\s*)?贝利亚(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])(?:ULTRAMAN\s*)?BELIAL(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_SEVEN',
    patterns: [
      /(?:奥特曼\s*)?赛文(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])ULTRA(?:MAN)?\s*SEVEN(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])SEVEN(?!\s*(?:SWORD|DEADLY|STARS|DAYS))(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_TARO',
    patterns: [
      /(?:奥特曼\s*)?泰罗(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])(?:ULTRAMAN\s*)?TARO(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_Z',
    patterns: [/(?:奥特曼\s*)?泽塔(?:\s*奥特曼)?/g, /(?<![A-Z0-9])ULTRAMAN\s*Z(?![A-Z0-9])/gi],
  },
  {
    key: 'ULTRAMAN_TRIGGER',
    patterns: [
      /(?:奥特曼\s*)?特利迦(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])(?:ULTRAMAN\s*)?TRIGGER(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_DECKER',
    patterns: [
      /(?:奥特曼\s*)?德凯(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])(?:ULTRAMAN\s*)?DECKER(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_BLAZAR',
    patterns: [
      /(?:奥特曼\s*)?布莱泽(?:\s*奥特曼)?/g,
      /(?<![A-Z0-9])(?:ULTRAMAN\s*)?BLAZAR(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ULTRAMAN_ARC',
    patterns: [/(?:奥特曼\s*)?亚刻(?:\s*奥特曼)?/g, /(?<![A-Z0-9])ULTRAMAN\s*ARC(?![A-Z0-9])/gi],
  },
  {
    key: 'ULTRAMAN_CLASSIC',
    patterns: [
      /初代奥特曼/g,
      /真[·・.\s]{0,2}奥特曼/g,
      /(?<![A-Z0-9])SHIN\s*ULTRAMAN(?![A-Z0-9])/gi,
    ],
    fallbackPatterns: [/奥特曼/g, /(?<![A-Z0-9])ULTRAMAN(?![A-Z0-9])/gi],
    fallbackExcludePrefix: 'ULTRAMAN_',
  },
];

/** 经典动画角色（含高达主角 / 热门 SHF 角色）canonical 别名表 */
export const ANIME_CHARACTER_ALIAS_CANONICAL: readonly AliasCanonicalEntry[] = [
  {
    key: 'CHAR_SULETTA',
    patterns: [/斯莱塔/g, /墨丘利/g, /(?<![A-Z0-9])SULETTA(?![A-Z0-9])/gi],
  },
  {
    key: 'CHAR_MIORINE',
    patterns: [/米奥琳涅/g, /(?<![A-Z0-9])MIORINE(?![A-Z0-9])/gi],
  },
  {
    key: 'CHAR_AMURO',
    patterns: [/阿姆罗(?!专[用机]|座驾|配色)/g, /(?<![A-Z0-9])AMURO(?![A-Z0-9])/gi],
  },
  {
    key: 'CHAR_CHAR',
    patterns: [
      /(?<!逆袭的)夏亚(?!\s*(?:专[用机]|配色|扎古|魔蟹|勇士|大魔|红扎|红魔蟹|高达|敢达|78))/g,
      /(?<![A-Z0-9])CHAR\s*AZNABLE(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ANIME_GOKU',
    patterns: [
      /(?:超级赛亚人\d*\s*)?孙悟空/g,
      /(?:超级赛亚人\d*\s*)?卡卡罗特/g,
      /(?<![A-Z0-9])(?:SON\s*)?GOKU(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ANIME_VEGETA',
    patterns: [/贝吉塔/g, /(?<![A-Z0-9])VEGETA(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_LUFFY',
    patterns: [
      /蒙奇[·・.\s]{0,2}D[·・.\s]{0,2}路飞/gi,
      /路飞/g,
      /(?<![A-Z0-9])(?:MONKEY\.?\s*D\.?\s*)?LUFFY(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ANIME_ZORO',
    patterns: [/索隆/g, /(?<![A-Z0-9])(?:RORONOA\s*)?ZORO(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_NARUTO',
    patterns: [/漩涡鸣人/g, /鸣人/g, /(?<![A-Z0-9])(?:UZUMAKI\s*)?NARUTO(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_SASUKE',
    patterns: [/宇智波佐助/g, /佐助/g, /(?<![A-Z0-9])(?:UCHIHA\s*)?SASUKE(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_ICHIGO_BLEACH',
    patterns: [
      /黑崎一护/g,
      /一护/g,
      /(?<![A-Z0-9])KUROSAKI\s*ICHIGO(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ICHIGO\s*KUROSAKI(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ANIME_TANJIRO',
    patterns: [/灶门炭治郎/g, /炭治郎/g, /(?<![A-Z0-9])(?:KAMADO\s*)?TANJIRO(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_NEZUKO',
    patterns: [/灶门祢豆子/g, /祢豆子/g, /(?<![A-Z0-9])(?:KAMADO\s*)?NEZUKO(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_GOJO',
    patterns: [/五条悟/g, /(?<![A-Z0-9])GOJO(?:\s*SATORU)?(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_ITADORI',
    patterns: [/虎杖悠仁/g, /虎杖/g, /(?<![A-Z0-9])ITADORI(?:\s*YUJI)?(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_ANYA',
    patterns: [/阿尼亚/g, /(?<![A-Z0-9])ANYA(?:\s*FORGER)?(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_YOR',
    patterns: [/约尔/g, /(?<![A-Z0-9])YOR(?:\s*FORGER)?(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_SEINT_SEIYA',
    patterns: [
      /圣斗士星矢/g,
      /天马座星矢/g,
      /星矢/g,
      /天马座/g,
      /圣斗士/g,
      /(?<![A-Z0-9])(?:SAINT\s*)?SEIYA(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'ANIME_DENJI',
    patterns: [/电次/g, /链锯人/g, /(?<![A-Z0-9])DENJI(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_FREIREN',
    patterns: [/葬送的芙莉莲/g, /芙莉莲/g, /(?<![A-Z0-9])FRIEREN(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_REM',
    patterns: [/雷姆/g, /(?<![A-Z0-9-])REM(?![A-Z0-9])/gi],
  },
  {
    key: 'ANIME_MIKU',
    patterns: [/初音未来/g, /初音/g, /(?<![A-Z0-9])HATSUNE\s*MIKU(?![A-Z0-9])/gi],
  },
];

/** 统一合并的机体/角色 canonical 别名表（高达机体 → 日系机器人 → 特摄 → 经典动画角色） */
export const GUNDAM_ALIAS_CANONICAL: readonly AliasCanonicalEntry[] = [
  ...GUNDAM_MS_ALIAS_CANONICAL,
  ...JAPANESE_ROBOT_ALIAS_CANONICAL,
  ...TOKUSATSU_ALIAS_CANONICAL,
  ...ANIME_CHARACTER_ALIAS_CANONICAL,
];

/** 高达作品线词典 */
export const GUNDAM_WORK_SERIES: ReadonlyArray<{ key: string; regex: RegExp }> = [
  { key: 'UC', regex: /(?<![A-Z0-9])UC(?![A-Z0-9])|逆袭的夏亚|独角兽|0079|0083|0096/gi },
  { key: 'SEED', regex: /(?<![A-Z0-9])SEED(?![A-Z0-9])|DESTINY/gi },
  { key: '00', regex: /机动战士高达00|高达00/gi },
  { key: 'IBO', regex: /铁血的奥尔芬斯|(?<![A-Z0-9])IBO(?![A-Z0-9])/gi },
  { key: 'W', regex: /无尽的华尔兹|(?<![A-Z0-9])EW(?![A-Z0-9])/gi },
  { key: 'WITCH', regex: /水星的魔女|(?<![A-Z0-9])TWFM(?![A-Z0-9])/gi },
];

/** 明确作品副标题语境（如“独角兽高达0096”），与同作品其他机体共现时不当作竞争机体 */
export const GUNDAM_SERIES_SUBTITLE_UNICORN_REGEX =
  /独角兽(?:(?:高|敢)达)?\s*(?:UC\s*)?0096|(?<![A-Z0-9])UC\s*0096\s*独角兽(?:(?:高|敢)达)?/gi;

/** 扩展包/独立武装/原装灯组变体键集合（用于 L2 隔离与 L4 价格下限分档） */
export const EXPANSION_VARIANT_KEYS: ReadonlySet<string> = new Set([
  'EXPANSION_PACK',
  'LED_UNIT',
  'DOUBLE_FIN_FUNNEL',
  'DOUBLE_FIN_FUNNEL_SET',
  'HYPER_MEGA_BAZOOKA',
  'FLIGHT_UNIT',
  'WINGS_OF_LIGHT',
  'SHIRANUI_PACK',
  'LAUNCHER_PACK',
  'SWORD_PACK',
  'AILE_PACK',
  'OOTORI_PACK',
  'PROTO_XN',
  'POWERED_RED',
]);

/** 裸机体简称多款合集检测词典（长词优先、严防单款复合名/副标题误报；命中 >= 3 个不同机体即触发 title_internal_conflict） */
export const BARE_MS_SHORT_NAME_PATTERNS: readonly AliasCanonicalEntry[] = [
  { key: 'MIGHTY_STRIKE_FREEDOM', patterns: [/非凡(?:强袭|突击)自由/g, /非凡强自/g] },
  { key: 'STRIKE_FREEDOM', patterns: [/(?:强袭|突击)自由/g, /强自/g] },
  { key: 'RISING_FREEDOM', patterns: [/飞升自由/g] },
  { key: 'INFINITE_JUSTICE', patterns: [/无限正义/g] },
  { key: 'IMMORTAL_JUSTICE', patterns: [/不朽正义/g] },
  { key: 'DESTINY_IMPULSE', patterns: [/命运脉冲/g] },
  { key: 'BUILD_STRIKE', patterns: [/创制强袭/g] },
  { key: 'STRIKE_ROUGE', patterns: [/嫣红强袭/g] },
  { key: 'STRIKE_NOIR', patterns: [/漆黑强袭/g] },
  { key: 'PERFECT_STRIKE', patterns: [/完美强袭/g] },
  { key: 'ASTRAEA', patterns: [/正义女神/g] },
  { key: 'WING_ZERO', patterns: [/飞翼(?:(?:高|敢)达)?零式/g, /零式飞翼/g, /掉毛/g] },
  { key: 'HI_NU', patterns: [/海牛/g] },
  { key: 'NU_GUNDAM', patterns: [/牛(?:高|敢)达/g, /[νΝ]\s*(?:高|敢)达/g] },
  { key: 'BANSHEE', patterns: [/独角兽(?:(?:高|敢)达)?\s*[2二]号机/g, /报丧女妖/g] },
  { key: 'PHENEX', patterns: [/独角兽(?:(?:高|敢)达)?\s*[3三]号机/g, /菲尼克斯/g] },
  { key: 'UNICORN', patterns: [/独角兽/g] },
  { key: 'RED_FRAME', patterns: [/红(?:色)?异端/g, /异端(?:(?:高|敢)达)?红色机/g] },
  { key: 'BLUE_FRAME', patterns: [/蓝(?:色)?异端/g, /异端(?:(?:高|敢)达)?蓝色机/g] },
  { key: 'GOLD_FRAME', patterns: [/金(?:色)?异端/g, /异端(?:(?:高|敢)达)?金色机/g] },
  { key: 'ASTRAY', patterns: [/异端/g] },
  { key: 'STRIKE', patterns: [/强袭/g] },
  { key: 'FREEDOM', patterns: [/自由/g] },
  { key: 'DESTINY', patterns: [/命运(?!女神)/g] },
  { key: 'JUSTICE', patterns: [/正义(?!女神)/g] },
  { key: 'WING_GUNDAM', patterns: [/飞翼/g] },
  { key: 'EPHION', patterns: [/艾比安/g] },
  { key: 'TALLGEESE', patterns: [/托鲁基斯/g, /多鲁基斯/g] },
  { key: 'SAZABI', patterns: [/沙扎比/g] },
  { key: 'SINANJU', patterns: [/新安洲/g] },
  { key: 'KSHATRIYA', patterns: [/刹帝利/g] },
  { key: 'ZEONG', patterns: [/吉翁号/g] },
  { key: 'RX78_2', patterns: [/元祖/g] },
  { key: 'ZAKU', patterns: [/红扎古/g, /绿扎古/g, /扎古/g] },
  { key: 'SHINING_GUNDAM', patterns: [/闪光/g] },
  { key: 'GOD_GUNDAM', patterns: [/(?<![死邪雷战火魔龙女])神(?:高|敢)达/g] },
  { key: 'IMPULSE', patterns: [/脉冲/g] },
  { key: 'EXIA', patterns: [/能天使/g] },
  { key: 'DYNAMES', patterns: [/力天使/g] },
  { key: 'BARBATOS', patterns: [/巴巴托斯/g] },
  { key: 'AERIAL', patterns: [/风灵/g] },
  { key: 'CALIBARN', patterns: [/异灵/g] },
  { key: 'AKATSUKI', patterns: [/拂晓/g] },
  { key: 'CROSSBONE', patterns: [/海盗(?:高|敢)达/g] },
  { key: 'ZETA', patterns: [/(?<![A-Z0-9])Z(?:高|敢)达/gi] },
  { key: 'ZZ_GUNDAM', patterns: [/(?<![A-Z0-9])ZZ(?:高|敢)达/gi] },
  { key: 'OO_QANT', patterns: [/量子型\s*00/gi] },
  { key: 'OO_RAISER', patterns: [/00强化模组/g, /双零强化/g, /(?<![A-Z0-9])00R(?![A-Z0-9])/gi] },
  { key: 'CODE_GEASS_JUCHITIAN', patterns: [/鞠炽天/g] },
  { key: 'CODE_GEASS_LANCELOT', patterns: [/兰斯洛特/g] },
  { key: 'CODE_GEASS_GUREN', patterns: [/红莲圣天八[极级]式/g] },
  { key: 'DUNBINE_SIRBINE', patterns: [/雪霸/g] },
  { key: 'DUNBINE_VELBINE', patterns: [/贝尔拜[恩因]/g, /维尔宾/g] },
  { key: 'RYUJINMARU', patterns: [/龙神丸/g] },
  { key: 'RYUOMARU', patterns: [/龙王丸/g] },
];

/** 高达/成品各线别本体最低合理价下限（人民币分，无官方价与历史中位数时防单条定金/假货漏网） */
export const GUNDAM_GRADE_MIN_PRICE_CENTS: Readonly<Record<Grade, number>> = {
  PG: 30_000,
  MGEX: 35_000,
  METAL_BUILD: 40_000,
  GFFMC: 35_000,
  SOUL_OF_CHOGOKIN: 25_000,
  CHOGOKIN: 20_000,
  METAL_ROBOT_SPIRITS: 22_000,
  MGSD: 10_000,
  MG: 8_000,
  FM: 7_500,
  RE100: 7_500,
  RG: 6_500,
  ROBOT_SPIRITS: 8_000,
  SHF: 8_000,
  HG: 2_500,
  HGUC: 2_500,
  HGCE: 2_500,
  HGIBO: 2_500,
  HGTWFM: 2_500,
  EG: 1_500,
  SD: 1_500,
  METAL_STRUCTURE: 100_000,
  MEGA_SIZE: 20_000,
  HIRM: 25_000,
  FIGUARTS_ZERO: 8_000,
  SR_CHOGOKIN: 15_000,
};

/** 独立扩展包/LED 组件最低合理价下限（人民币分，避免误杀合法平价配件包） */
export const GUNDAM_EXPANSION_MIN_PRICE_CENTS: Readonly<Partial<Record<Grade, number>>> = {
  PG: 10_000,
  METAL_BUILD: 10_000,
  METAL_ROBOT_SPIRITS: 8_000,
  MGEX: 5_000,
  MG: 4_000,
  MGSD: 4_000,
  RG: 5_000,
  HG: 1_500,
  HGUC: 1_500,
  HGCE: 1_500,
  HGIBO: 1_500,
  HGTWFM: 1_500,
};

/** 盲盒常见规格最低合理价下限（人民币分，无官方价时兜底防定金漏网） */
export const BLINDBOX_SPEC_MIN_PRICE_CENTS: Readonly<Partial<Record<BlindBoxSpec, number>>> = {
  MEGA_1000: 150_000,
  MEGA_400: 30_000,
  CASE: 50_000,
  BOX_SET: 15_000,
  SINGLE_BOX: 2_000,
};

/** 盲盒品牌词典 */
export const BLINDBOX_BRAND_PATTERNS: ReadonlyArray<{ key: string; patterns: readonly string[] }> =
  [
    { key: 'POPMART', patterns: ['泡泡玛特', 'POP MART', 'POPMART'] },
    { key: '52TOYS', patterns: ['52TOYS'] },
    { key: 'TOPTOY', patterns: ['TOPTOY', 'TOP TOY'] },
    { key: 'MINISO', patterns: ['名创优品', 'MINISO'] },
    { key: 'KAYOU', patterns: ['卡游', 'KAYOU'] },
    { key: 'TNT', patterns: ['TNT SPACE', 'TNTSPACE'] },
    { key: 'ROLIFE', patterns: ['若来', 'ROLIFE'] },
  ];

/** 盲盒 IP 词典 */
export const BLINDBOX_IP_PATTERNS: ReadonlyArray<{ key: string; regex: RegExp }> = [
  { key: 'SKULLPANDA', regex: /SKULLPANDA|(?<![A-Z0-9])SP(?![A-Z0-9])/gi },
  { key: 'LABUBU', regex: /LABUBU|拉布布|THE\s*MONSTERS/gi },
  { key: 'MOLLY', regex: /(?<![A-Z0-9])MOLLY(?=(?:100|400|1000)%|[^A-Z0-9]|$)|茉莉/gi },
  { key: 'DIMOO', regex: /(?<![A-Z0-9])DIMOO(?=(?:100|400|1000)%|[^A-Z0-9]|$)|迪莫/gi },
  { key: 'CRYBABY', regex: /CRYBABY|哭娃/gi },
  { key: 'HIRONO', regex: /HIRONO|小野/gi },
  { key: 'PUCKY', regex: /PUCKY|毕奇/gi },
  { key: 'ZSIGA', regex: /(?<![A-Z0-9])ZSIGA(?=(?:100|400|1000)%|[^A-Z0-9]|$)/gi },
  { key: 'HACIPUPU', regex: /HACIPUPU/gi },
  { key: 'KUBO', regex: /(?<![A-Z0-9])KUBO(?=(?:100|400|1000)%|[^A-Z0-9]|$)/gi },
  { key: 'CHIIKAWA', regex: /CHIIKAWA|吉伊卡哇/gi },
  { key: 'NANCI', regex: /NANCI|囡茜/gi },
  {
    key: 'SHINCHAN',
    regex: /蜡笔小新|(?<![A-Z0-9])(?:CRAYON\s*)?SHIN-?CHAN(?![A-Z0-9])/gi,
  },
];

/** 盲盒非玩具本体排除词（卡牌包/集卡册等） */
export const BLINDBOX_NON_TOY_REGEX = /卡包|集卡册|集换式卡牌|卡牌|贴纸|卡砖/;

/** 盲盒规格匹配 */
export const BLINDBOX_SPEC_PATTERNS: ReadonlyArray<{ spec: BlindBoxSpec; regex: RegExp }> = [
  { spec: 'MEGA_1000', regex: /(?:MEGA|SPACE\s*MOLLY)[^%]*1000%|1000%/gi },
  { spec: 'MEGA_400', regex: /(?:MEGA|SPACE\s*MOLLY)[^%]*400%|400%/gi },
  { spec: 'CASE', regex: /整箱|一箱|端箱|(?:×|\*|共)?\s*(?:24|36|48|72|144)\s*[盒只个]/g },
  {
    spec: 'BOX_SET',
    regex: /端盒|整盒|整端|一整盒|一整套|端套|一套\s*\d+\s*[只个盒]|一盒\s*\d+\s*[只个]/g,
  },
  { spec: 'MINI_BEAN', regex: /萌粒/g },
  { spec: 'PLUSH', regex: /毛绒公仔|毛绒玩偶|大娃/g },
  { spec: 'PENDANT', regex: /钥匙扣|吊坠|(?:萌粒|金属|亚克力)挂件/g },
  {
    spec: 'SINGLE_BOX',
    regex: /单盒|单抽|单个|随机1[只个盒]|(?:^|[\s(（])1[只个盒](?:$|[\s)）])/g,
  },
];

/** 系列名提取时需要剥离的通用噪声词 */
export const SERIES_NOISE_PATTERNS: readonly RegExp[] = [
  /【\s*(?:百亿补贴|百|秒|现货|随机款|\d+天内?发货|\d+小时内?发货|(?:当天|当日|次日|闪电)发货|(?:当日|次日|隔日)达|包邮)\s*】/g,
  /泡泡玛特|POP\s*MART|POPMART|52TOYS|TOPTOY|TOP\s*TOY|MINISO|名创优品/gi,
  /SKULLPANDA|THE\s*MONSTERS|LABUBU|拉布布|MOLLY|茉莉|DIMOO|迪莫|CRYBABY|哭娃|HIRONO|小野|PUCKY|毕奇|ZSIGA|HACIPUPU|KUBO|CHIIKAWA|吉伊卡哇|NANCI|囡茜|蜡笔小新|(?<![A-Z0-9])(?:CRAYON\s*)?SHIN-?CHAN(?![A-Z0-9])|SPACE/gi,
  /(?<![A-Z0-9])SP(?![A-Z0-9])/gi,
  /预售\d+天内?发货|预售\d+天|\d+天内?发货|\d+小时内?发货|(?:当天|当日|次日|闪电)发货|(?:当日|次日|隔日)达/g,
  /正品保障|官方正品|随机款|秒发/g,
  /(?<=周年)(?:系列)?\s*(?:第?\s*[一二三四五六七八九十\d]+\s*代|\d{1,2}(?!\d|\s*(?:%|[只个盒])))/g,
  /(?:有|含)?概率出?隐藏(?:款)?|带(?:塑封|封膜)/g,
  /节日礼物|圣诞礼物|生日礼物|女生礼物|男生礼物|儿童礼物|情人节礼物|新年礼物|伴手礼|礼物|节日|圣诞|生日|男女生|男女|女生|男生|玩具|桌面|可爱|时尚|潮流|精美|精致|创意/g,
  /发条|可动|爬行|会动|周边|模型/g,
  /系列|盲\s*盒|潮玩|手办|摆件|正品|正版|现货|全款|全新|未拆|封膜|塑封/gi,
  /单盒|端盒|整盒|整端|整箱|一箱|套装|一套|随机发?|确认款|拆盒未拆袋|拆盒不拆袋|拆盒|明盒|隐藏款|小隐藏|大隐藏|超隐/gi,
  /搪胶脸|搪胶|挂件|萌粒|毛绒|公仔|顺丰|包邮|百亿补贴|券后|特价|热销|官方|旗舰店/gi,
  /(?<![A-Z0-9])MEGA(?![A-Z0-9])|(?:400|1000)%/gi,
  /一代|二代|三代|第[一二三四五六七八九十\d]+弹|复刻版?|(?<![A-Z0-9])V[1-9](?![A-Z0-9])/gi,
  /\d+\s*[只个盒]/g,
  /[【】[\]()（）\-—_·.,，。!！?？/\\|:：]+/g,
];

/** 模型号误报黑名单（防止把版本号、模式名或比例前缀当成机体编号） */
export const MODEL_CODE_FALSE_POSITIVES: ReadonlySet<string> = new Set([
  'VER-1',
  'VER-2',
  'VER-3',
  'MG-100',
  'HG-144',
  'RG-144',
  'PG-60',
  'FM-100',
  'RE-100',
  'TRANS-AM',
  'MK-II',
  'MK-2',
  'HI-V',
  'HI-NU',
  'SIDE-F',
  'EMA-06',
]);
