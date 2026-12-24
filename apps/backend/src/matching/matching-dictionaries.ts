import type { BlindBoxSpec, Grade, GundamFlag, Scale } from './matching.types';

/** 高达品牌词典（含第三方品牌，按长度/精确度排序） */
export const GUNDAM_BRAND_PATTERNS: ReadonlyArray<{ key: string; patterns: readonly string[] }> = [
  { key: 'DABAN', patterns: ['大班', 'DABAN'] },
  { key: 'LONGTAOZI', patterns: ['龙桃子', 'LONGTAOZI'] },
  { key: 'GAOGAO', patterns: ['高高', 'GAOGAO'] },
  { key: 'MJH', patterns: ['模匠魂', 'MJH'] },
  { key: 'MOTOR_NUCLEAR', patterns: ['摩动核', '魔动核'] },
  { key: 'KUKU', patterns: ['库库'] },
  { key: 'XINGDONG', patterns: ['星动'] },
  { key: 'BANDAI', patterns: ['BANDAI SPIRITS', 'BANDAI', '万代南梦宫', '万代'] },
];

/** 高达/成品线别与固定比例映射 */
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
};

/** 线别匹配顺序（长前缀优先，避免 METAL ROBOT魂 被 ROBOT魂、超合金魂 被 超合金、MGEX 被 MG 误吞） */
export const GRADE_PATTERNS: ReadonlyArray<{ grade: Grade; regex: RegExp }> = [
  {
    grade: 'METAL_ROBOT_SPIRITS',
    regex: /METAL\s*ROBOT\s*(?:魂|SPIRITS)|金属\s*ROBOT\s*魂|(?<![A-Z0-9])MR魂/gi,
  },
  { grade: 'METAL_BUILD', regex: /METAL\s*BUILD|(?<![A-Z0-9])MB(?![A-Z0-9])/gi },
  { grade: 'ROBOT_SPIRITS', regex: /ROBOT\s*(?:魂|SPIRITS)|(?<![A-Z0-9])R魂/gi },
  {
    grade: 'GFFMC',
    regex: /(?<![A-Z0-9])GFFMC(?![A-Z0-9])|FIX\s*FIGURATION|METAL\s*COMPOSITE|FIX金属/gi,
  },
  {
    grade: 'SOUL_OF_CHOGOKIN',
    regex: /超合金魂|(?<![A-Z0-9])SOUL\s*OF\s*CHOGOKIN(?![A-Z0-9])/gi,
  },
  // 排除 CHOGOKIN∞ 等特殊衍生标识，且保持在 SOUL_OF_CHOGOKIN 之后避免误吞
  { grade: 'CHOGOKIN', regex: /超合金|(?<![A-Z0-9])CHOGOKIN(?![A-Z0-9∞])/gi },
  { grade: 'SHF', regex: /S\.?H\.?\s*FIGUARTS|(?<![A-Z0-9])SHF(?![A-Z0-9])/gi },
  { grade: 'MGEX', regex: /(?<![A-Z0-9])MGEX(?![A-Z0-9])/gi },
  { grade: 'MGSD', regex: /(?<![A-Z0-9])MGSD(?![A-Z0-9])/gi },
  { grade: 'HGUC', regex: /(?<![A-Z0-9])HGUC(?![A-Z0-9])/gi },
  { grade: 'HGCE', regex: /(?<![A-Z0-9])HGCE(?![A-Z0-9])/gi },
  { grade: 'HGIBO', regex: /(?<![A-Z0-9])HGIBO(?![A-Z0-9])/gi },
  { grade: 'HGTWFM', regex: /(?<![A-Z0-9])HGTWFM(?![A-Z0-9])/gi },
  { grade: 'RE100', regex: /(?<![A-Z0-9])RE\s*[/-]?\s*100(?![0-9])/gi },
  { grade: 'PG', regex: /(?<![A-Z0-9])PG(?:\s*UNLEASHED|U)?(?![A-Z0-9])/gi },
  { grade: 'MG', regex: /(?<![A-Z0-9])MG(?![A-Z0-9])/gi },
  { grade: 'RG', regex: /(?<![A-Z0-9])RG(?![A-Z0-9])/gi },
  { grade: 'HG', regex: /(?<![A-Z0-9])HG(?![A-Z0-9])/gi },
  { grade: 'FM', regex: /(?<![A-Z0-9])FM(?![A-Z0-9])/gi },
  { grade: 'EG', regex: /(?<![A-Z0-9])EG(?![A-Z0-9])/gi },
  { grade: 'SD', regex: /(?<![A-Z0-9])SD(?![A-Z0-9])/gi },
];

/** 前置否定线别词典（拦截“非ROBOT魂”“非 RO魂”“非 万代 ROBOT魂”等反冒充声明） */
export const NEGATED_GRADE_PATTERNS: ReadonlyArray<{ grade: Grade; regex: RegExp }> = [
  {
    grade: 'METAL_ROBOT_SPIRITS',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:METAL\s*ROBOT\s*(?:魂|SPIRITS)|金属\s*ROBOT\s*魂|MR魂)/gi,
  },
  {
    grade: 'METAL_BUILD',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:METAL\s*BUILD|MB(?![A-Z0-9]))/gi,
  },
  {
    grade: 'ROBOT_SPIRITS',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:ROBOT\s*(?:魂|SPIRITS)|RO魂|R魂)/gi,
  },
  {
    grade: 'GFFMC',
    regex:
      /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:GFFMC(?![A-Z0-9])|FIX\s*FIGURATION|METAL\s*COMPOSITE|FIX金属)/gi,
  },
  {
    grade: 'SOUL_OF_CHOGOKIN',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:超合金魂|SOUL\s*OF\s*CHOGOKIN(?![A-Z0-9]))/gi,
  },
  {
    grade: 'CHOGOKIN',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:超合金|CHOGOKIN(?![A-Z0-9∞]))/gi,
  },
  {
    grade: 'SHF',
    regex: /(?:非|不是)\s*(?:万代\s*|BANDAI\s*)?(?:S\.?H\.?\s*FIGUARTS|SHF(?![A-Z0-9]))/gi,
  },
];

/** 景品 / 一番赏 / 眼镜厂等非成品可动线识别正则 */
export const PRIZE_FIGURE_REGEX =
  /(?<![非无不])(?:一番赏|眼镜厂|景品)|(?<![A-Z0-9])(?:BANPRESTO|ICHIBAN\s*KUJI|SCM\s*EX)(?![A-Z0-9])/i;

export const VALID_SCALES: readonly Scale[] = ['1/12', '1/48', '1/60', '1/72', '1/100', '1/144'];

/** 高达版本词典 */
export const GUNDAM_VERSION_PATTERNS: ReadonlyArray<{ version: string; regex: RegExp }> = [
  { version: 'Ver.Ka', regex: /(?<![A-Z0-9])VER\.?\s*KA(?![A-Z0-9])|卡版/gi },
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
      /(?<![A-Z0-9])VER\.?\s*1\.5(?![0-9.])|(?<![0-9.])1\.5(?![0-9.]|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z]))/gi,
  },
  {
    version: 'Ver.1.0',
    regex:
      /(?<![A-Z0-9])VER\.?\s*1\.0(?![0-9.])|(?<![0-9.])1\.0(?![0-9.]|\s*(?:CM|MM|M|KG|ML|米|厘米|毫米|克|斤|寸)(?![A-Z]))/gi,
  },
];

/** 高达工艺/限定标记（不对称时触发 Hard Veto） */
export const GUNDAM_ASYMMETRIC_FLAGS: ReadonlySet<GundamFlag> = new Set<GundamFlag>([
  'LIMITED',
  'PB',
  'GUNDAM_BASE',
  'PLATED',
  'CLEAR_COLOR',
  'TITANIUM',
  'METALLIC',
  'GLOW',
]);

export const GUNDAM_FLAG_PATTERNS: ReadonlyArray<{
  flag: GundamFlag;
  regex: RegExp;
  negateRegex?: RegExp;
}> = [
  { flag: 'GUNDAM_BASE', regex: /高达基地|GUNDAM\s*BASE|基地限定/gi },
  { flag: 'PB', regex: /(?<![A-Z0-9])PB(?![A-Z0-9])|魂限|魂商店|网络限定|PREMIUM\s*BANDAI/gi },
  { flag: 'LIMITED', regex: /限定/, negateRegex: /非限定|非基地限定/ },
  { flag: 'PLATED', regex: /电镀|镀金|镀银|电镜(?:红|金|银|蓝|色|版|涂装)?/g },
  {
    flag: 'CLEAR_COLOR',
    regex: /彩透|彩色透明|透明版|透明色|机械透明|(?<![A-Z0-9])CLEAR(?![A-Z0-9])/gi,
  },
  { flag: 'TITANIUM', regex: /钛合金|(?<![A-Z0-9])TITANIUM(?![A-Z0-9])/gi },
  {
    flag: 'METALLIC',
    regex: /金属色|金属着色|金属涂装|珠光|明镜止水|(?<![A-Z0-9])METALLIC(?![A-Z0-9])/gi,
  },
  { flag: 'GLOW', regex: /夜光|荧光/g },
  { flag: 'REISSUE', regex: /再版|再贩|再发|初版/g },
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
      /修复[型版]/g,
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
    key: 'FULL_ARMOR',
    patterns: [/全装甲/g, /全武装/g, /(?<![A-Z0-9])FULL\s*ARMOR(?![A-Z0-9])/gi],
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
    key: 'DOUBLE_FIN_FUNNEL',
    patterns: [/双浮游炮/g, /双翅片漏斗/g, /(?<![A-Z0-9])DOUBLE\s*FIN\s*FUNNEL(?![A-Z0-9])/gi],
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
      /(?<![A-Z0-9])(?:MIRASOUL\s*)?FLIGHT\s*UNIT(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'WINGS_OF_LIGHT',
    patterns: [/光之翼/g, /光翼/g, /(?<![A-Z0-9])WINGS?\s*OF\s*LIGHT(?![A-Z0-9])/gi],
  },
  {
    key: 'EXPANSION_PACK',
    patterns: [],
    fallbackPatterns: [
      /浮游炮扩展/g,
      /扩展包/g,
      /扩展单元/g,
      /膨胀单元/g,
      /扩展组件/g,
      /扩展配件/g,
      /配件包/g,
      /武装包/g,
      /武器包/g,
      /特效件/g,
      /(?<![A-Z0-9])EXPANSION\s*(?:PACK|SET|UNIT|PARTS?)(?![A-Z0-9])/gi,
    ],
    fallbackExcludeKeys: [
      'DOUBLE_FIN_FUNNEL',
      'HYPER_MEGA_BAZOOKA',
      'FLIGHT_UNIT',
      'WINGS_OF_LIGHT',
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
    key: 'COLLAB',
    patterns: [],
    fallbackPatterns: [
      /(?<![非无不])联名(?:款|版)?/g,
      /(?<![非无不])联动(?:款|版)?/g,
      /(?<![非无不])合作[款版]/g,
      /(?<![A-Z0-9])CROSSOVER(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])COLLAB(?:ORATION)?(?![A-Z0-9])/gi,
    ],
    fallbackExcludeKeys: ['JAY_CHOU', 'CLOT', 'MIKU', 'NBA_LAKERS'],
  },
  {
    key: 'PLATED',
    patterns: [
      /(?<![非无不])电镀(?:版|色|金|银)?/g,
      /(?<![非无不])电镜(?:红|金|银|蓝|色|版|涂装)?/g,
      /(?<![非无不])镀[金银]/g,
      /(?<![A-Z0-9])(?:GOLD|SILVER|CHROME|SPECIAL)\s*COATING(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])PLATED(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'CLEAR_COLOR',
    patterns: [
      /(?<![非无不])彩色透明/g,
      /(?<![非无不])彩透(?:版|色)?/g,
      /(?<![非无不])透明[版色]/g,
      /(?<![非无不])机械透明/g,
      /(?<![A-Z0-9])(?:MECHANICAL\s*)?CLEAR\s*COLOR(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])MECHANICAL\s*CLEAR(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])CLEAR(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'TITANIUM',
    patterns: [
      /(?<![非无不])钛合金(?:版|涂装|色)?/g,
      /(?<![A-Z0-9])TITANIUM(?:\s*FINISH)?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'METALLIC',
    patterns: [
      /(?<![非无不])金属(?:着色|色|涂装|质感|光泽)/g,
      /(?<![非无不])珠光(?:色|版|涂装)?/g,
      /明镜止水/g,
      /(?<![A-Z0-9])METALLIC(?:\s*(?:COATING|COLOR|FINISH|GLOSS))?(?![A-Z0-9])/gi,
    ],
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
      /(?<![非无不])豪华[版款]/g,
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
      /(?<![A-Z0-9])EVENT\s*(?:EXCLUSIVE|LIMITED)(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EXPO\s*LIMITED(?![A-Z0-9])/gi,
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
];

/** 合法的“高达机体 ↔ 对应驾驶员”共现映射（消除拼装/机体标题同写驾驶员导致的 multi_model 假阳性） */
export const VALID_MS_PILOT_PAIRS: Readonly<Record<string, readonly string[]>> = {
  SAZABI: ['CHAR_CHAR'],
  NU_GUNDAM: ['CHAR_AMURO'],
  HI_NU: ['CHAR_AMURO'],
  RX78_2: ['CHAR_AMURO'],
  AERIAL: ['CHAR_SULETTA'],
  CALIBARN: ['CHAR_SULETTA'],
};

/** 显式联名/联动限定词（用于在“机体 + 联名角色联动”标题中区分官方联名涂装与多角色合拍） */
export const EXPLICIT_COLLAB_MARKER_REGEX =
  /(?<![非无不])(?:联名|联动|合作[款版])|(?<![A-Z0-9])(?:COLLAB(?:ORATION)?|CROSSOVER)(?![A-Z0-9])/i;

/** 高达机体 canonical 别名表（长词优先，避免“强袭自由”误命中“自由”，“海牛”误命中“牛”） */
export const GUNDAM_MS_ALIAS_CANONICAL: readonly AliasCanonicalEntry[] = [
  {
    key: 'HI_NU',
    patterns: [
      /(?<![A-Z0-9])HI[\s-]*(?:[νΝ]|NU)(?![A-Z0-9])/gi,
      /海牛/g,
      /(?<![A-Z0-9])RX-93-?[Vν]2(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'NU_GUNDAM',
    patterns: [
      /牛高达/g,
      /[νΝ]\s*高达/g,
      /(?<![A-Z0-9])NU\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])RX-93(?!FF|-?[Vν]2|[A-Z0-9])/gi,
    ],
  },
  {
    key: 'MIGHTY_STRIKE_FREEDOM',
    patterns: [
      /非凡强袭自由/g,
      /非凡强自/g,
      /MIGHTY\s*STRIKE\s*FREEDOM/gi,
      /(?<![A-Z0-9])ZGMF\/A-262PD-P(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'STRIKE_FREEDOM',
    patterns: [/强袭自由/g, /STRIKE\s*FREEDOM/gi, /(?<![A-Z0-9])ZGMF-X20A(?![A-Z0-9])/gi],
  },
  {
    key: 'DESTINY',
    patterns: [
      /命运高达/g,
      /(?<![A-Z0-9])DESTINY\s*GUNDAM(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])ZGMF-X42S(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'FREEDOM',
    patterns: [
      /自由高达/g,
      /MG自由/g,
      /自由2\.0/g,
      /FREEDOM\s*GUNDAM/gi,
      /(?<![A-Z0-9])ZGMF-X10A(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'BANSHEE',
    patterns: [/报丧女妖/g, /BANSHEE/gi, /(?<![A-Z0-9])RX-0\[N\](?![A-Z0-9])/gi],
  },
  {
    key: 'UNICORN',
    patterns: [/独角兽/g, /UNICORN/gi],
  },
  {
    key: 'SAZABI',
    patterns: [/沙扎比/g, /SAZABI/gi, /(?<![A-Z0-9])MSN-04(?![A-Z0-9])/gi],
  },
  {
    key: 'SINANJU',
    patterns: [/新安洲/g, /SINANJU/gi, /(?<![A-Z0-9])MSN-06S(?![A-Z0-9])/gi],
  },
  {
    key: 'WING_ZERO',
    patterns: [
      /飞翼零式/g,
      /掉毛/g,
      /WING\s*(?:GUNDAM\s*)?ZERO/gi,
      /(?<![A-Z0-9])XXXG-00W0(?![A-Z0-9])/gi,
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
    key: 'BARBATOS',
    patterns: [/巴巴托斯/g, /BARBATOS/gi, /(?<![A-Z0-9])ASW-G-08(?![A-Z0-9])/gi],
  },
  {
    key: 'GUNDAM_X',
    patterns: [/高达X/gi, /GUNDAM\s*X(?![A-Z0-9])/gi],
  },
  {
    key: 'CALIBARN',
    patterns: [/异灵高达/g, /异灵/g, /CALIBARN/gi, /(?<![A-Z0-9])X-EX01(?![A-Z0-9])/gi],
  },
  {
    key: 'GOD_GUNDAM',
    patterns: [
      /(?<![死邪雷战火魔龙])神高达/g,
      /GOD\s*GUNDAM/gi,
      /BURNING\s*GUNDAM/gi,
      /(?<![A-Z0-9])GF13-017NJII(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'RED_FRAME_KAI',
    patterns: [
      /异端高达红色机改/g,
      /红色异端改/g,
      /红异端改/g,
      /红色机改/g,
      /RED\s*FRAME\s*KAI/gi,
      /(?<![A-Z0-9])MBF-P02KAI(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'IMPULSE',
    patterns: [
      /脉冲高达/g,
      /脉冲/g,
      /IMPULSE/gi,
      /(?<![A-Z0-9])ZGMF-56E2(?:\/[A-Zα])?(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'RX78_2',
    patterns: [/元祖高达/g, /(?<![A-Z0-9])RX-?78-?2(?![0-9A-Z])/gi],
  },
];

/** 日系机器人（含超级系 / 真实系经典）canonical 别名表（长词优先、边界保护） */
export const JAPANESE_ROBOT_ALIAS_CANONICAL: readonly AliasCanonicalEntry[] = [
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
    key: 'EVANGELION_01',
    patterns: [
      /新世纪福音战士\s*初号机/g,
      /(?<![A-Z0-9])EVA\s*初号机/gi,
      /初号机/g,
      /(?<![A-Z0-9])EVANGELION[\s-]*01(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*01(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'EVANGELION_02',
    patterns: [
      /新世纪福音战士\s*(?:二|0?2)号机/g,
      /(?<![A-Z0-9])EVA\s*(?:二|0?2)号机/gi,
      /(?<!(?:高达|试作|独角兽|盖塔)\s*)二号机/g,
      /(?<!(?:高达|试作|独角兽|盖塔)\s*)(?<![1-9])0?2号机/g,
      /(?<![A-Z0-9])EVANGELION[\s-]*02(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*02(?![A-Z0-9])/gi,
    ],
  },
  {
    key: 'EVANGELION_00',
    patterns: [
      /新世纪福音战士\s*零号机/g,
      /(?<![A-Z0-9])EVA\s*零号机/gi,
      /零号机/g,
      /(?<![A-Z0-9])EVANGELION[\s-]*00(?![A-Z0-9])/gi,
      /(?<![A-Z0-9])EVA[\s-]*00(?![A-Z0-9])/gi,
    ],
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
    patterns: [/红莲圣天八极式/g, /红莲二式/g, /(?<![A-Z0-9])GUREN(?![A-Z0-9])/gi],
  },
  {
    key: 'MACROSS_VF1',
    patterns: [/(?<![A-Z0-9])VF-?1[SJA](?![A-Z0-9])/gi, /女武神/g, /超时空要塞/g],
  },
  {
    key: 'GAOGAIGAR',
    patterns: [/勇者王/g, /我王凯牙/g, /(?<![A-Z0-9])GAOGAIGAR(?![A-Z0-9])/gi],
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
    key: 'PATLABOR_INGRAM',
    patterns: [/英格拉姆/g, /机动警察/g, /(?<![A-Z0-9])INGRAM(?![A-Z0-9])/gi],
  },
  {
    key: 'GOLDY_MARG',
    patterns: [/高鲁帝马克/g, /(?<![A-Z0-9])GOLDY\s*MARG(?![A-Z0-9])/gi],
  },
  {
    key: 'MECHAGODZILLA',
    patterns: [/机械哥斯拉/g, /(?<![A-Z0-9])MECHA\s*GODZILLA(?![A-Z0-9])/gi],
  },
  {
    key: 'GODZILLA',
    patterns: [/哥斯拉/g, /(?<![A-Z0-9])GODZILLA(?![A-Z0-9])/gi],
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
      /(?<!逆袭的)夏亚(?!专[用机]|配色|扎古|魔蟹|勇士|大魔|红扎)/g,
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
  { key: 'UC', regex: /(?<![A-Z0-9])UC(?![A-Z0-9])|逆袭的夏亚|独角兽|0079|0083/gi },
  { key: 'SEED', regex: /(?<![A-Z0-9])SEED(?![A-Z0-9])|DESTINY/gi },
  { key: '00', regex: /机动战士高达00|高达00/gi },
  { key: 'IBO', regex: /铁血的奥尔芬斯|(?<![A-Z0-9])IBO(?![A-Z0-9])/gi },
  { key: 'W', regex: /无尽的华尔兹|(?<![A-Z0-9])EW(?![A-Z0-9])/gi },
  { key: 'WITCH', regex: /水星的魔女|(?<![A-Z0-9])TWFM(?![A-Z0-9])/gi },
];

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

/** 模型号误报黑名单（防止把版本号或比例前缀当成机体编号） */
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
]);
