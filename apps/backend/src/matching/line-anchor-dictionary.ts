import type { Grade } from './matching.types';

/**
 * 全品类正向锚点门禁与俗称/简写词典（统一维护：抓取硬准入锚点、跨线排除、仅搜索映射词）
 *
 * 业务口径说明（Task 170）：
 * 1. DRAGON SCALE / 龙鳞：归入 METAL_BUILD 品类（抓取过滤与小程序搜索均并入 MB，不单独隔离）。
 * 2. ver. A.N.I.M.E.：禁止单独作为 ROBOT魂 抓取硬准入锚点，仅在过线后作为版本区分词，并在小程序搜索中支持映射。
 * 3. 以下 3 个子标/俗称默认配置为「仅小程序搜索映射、不单独作抓取硬准入」（如需后续放开，可单独在此开关/词表扩展）：
 *    - 铁魂 -> METAL ROBOT魂
 *    - 真骨雕 / 真骨彫 / 真骨彫製法 -> SHF
 *    - GX-数字（如 GX-105）-> 超合金魂（小程序搜索保持 modelCode 精确匹配，不模糊展开）
 */

export interface SearchOnlyLineSublabelConfig {
  readonly key: 'IRON_SPIRITS' | 'SHINKOCCHOU_SEIHOU' | 'SOC_GX_CODE';
  readonly targetGrade: Grade;
  readonly allowAsScrapingHardAnchor: boolean;
  /** 小程序搜索精确整词映射（为空数组表示仅走 modelCode 精确检索，不做模糊展开） */
  readonly searchAliases: readonly string[];
  readonly searchTargets: readonly string[];
  readonly description: string;
}

/**
 * 默认「仅小程序搜索映射、不单独作抓取硬准入」的 3 个子标/俗称配置。
 * 若后续业务需要放开其中某项作为抓取硬准入，请先评估误撞风险后再更新此表与 GRADE_PATTERNS。
 */
export const SEARCH_ONLY_LINE_SUBLABEL_CONFIGS: readonly SearchOnlyLineSublabelConfig[] =
  Object.freeze([
    Object.freeze({
      key: 'IRON_SPIRITS',
      targetGrade: 'METAL_ROBOT_SPIRITS',
      allowAsScrapingHardAnchor: false,
      searchAliases: Object.freeze(['铁魂']),
      searchTargets: Object.freeze(['METAL ROBOT魂', 'METAL ROBOT SPIRITS']),
      description: '「铁魂」默认仅作小程序搜索映射至 METAL ROBOT魂，不单独作抓取硬准入',
    }),
    Object.freeze({
      key: 'SHINKOCCHOU_SEIHOU',
      targetGrade: 'SHF',
      allowAsScrapingHardAnchor: false,
      searchAliases: Object.freeze(['真骨雕', '真骨彫', '真骨彫製法']),
      searchTargets: Object.freeze(['SHF', 'S.H.Figuarts']),
      description:
        '「真骨雕 / 真骨彫 / 真骨彫製法」默认仅作小程序搜索映射至 SHF，不单独作抓取硬准入',
    }),
    Object.freeze({
      key: 'SOC_GX_CODE',
      targetGrade: 'SOUL_OF_CHOGOKIN',
      allowAsScrapingHardAnchor: false,
      searchAliases: Object.freeze([]),
      searchTargets: Object.freeze([]),
      description:
        '「GX-数字」不单独作超合金魂抓取硬准入；小程序搜索维持 modelCode 精确 equals 检索，禁止模糊搜索',
    }),
  ]);

/**
 * MB 借名修饰排除正则（在提取 METAL_BUILD 正向锚点前遮罩，不算有效 MB 锚点）：
 * 覆盖 mb.ver / mb风格 / mb样式 / mb造型 / mb改（不误伤 “MB 零号机 改” 等间隔写法）
 */
export const MB_BORROWED_STYLE_REGEX =
  /(?<![A-Z])MB(?:\s*\.\s*VER\.?(?![A-Z0-9])|\s*(?:风格|样式|造型|改[件色造])|改)/gi;

/** HG 家族同系线别（用于通用 HG 与细分 HGUC/HGCE/HGIBO/HGTWFM 之间的同系门禁兼容，仍严格隔离不同细分线） */
export const HG_FAMILY_GRADES: ReadonlySet<Grade> = new Set<Grade>([
  'HG',
  'HGUC',
  'HGCE',
  'HGIBO',
  'HGTWFM',
]);

/**
 * 逐线别前置正向锚点门禁校验：
 * - 商品标题提取出的正向线别锚点集合 ogGrades 必须与候选 SKU 线别 pgGrades 命中同一线别；
 * - HG 家族内允许通用 HG 与具体子线（HGUC/HGCE/HGIBO/HGTWFM）互通，但不允许不同具体子线互串（如 HGUC vs HGCE）。
 */
export function hasLineAnchorMatch(
  offerGrades: readonly Grade[],
  productGrades: readonly Grade[],
): boolean {
  if (offerGrades.length === 0 || productGrades.length === 0) {
    return false;
  }
  const productGradeSet = new Set<Grade>(productGrades);
  for (const og of offerGrades) {
    if (productGradeSet.has(og)) {
      return true;
    }
    if (og === 'HG' && productGrades.some((pg) => HG_FAMILY_GRADES.has(pg))) {
      return true;
    }
    if (HG_FAMILY_GRADES.has(og) && productGradeSet.has('HG')) {
      return true;
    }
  }
  return false;
}

/**
 * 小程序/后端商品搜索：大品类俗称 / 简写整词同义映射表（仅用于 name/series contains，绝不放宽 modelCode/barcode equals）
 */
export const SEARCH_GRADE_SYNONYMS: ReadonlyMap<string, readonly string[]> = new Map([
  // METAL BUILD（含 DRAGON SCALE / 龙鳞并入 MB，以及魂蓝/魂红简称映射）
  ['mb', Object.freeze(['METAL BUILD'])],
  ['metalbuild', Object.freeze(['METAL BUILD'])],
  ['metal build', Object.freeze(['METAL BUILD'])],
  ['dragon scale', Object.freeze(['METAL BUILD', 'DRAGON SCALE'])],
  ['dragonscale', Object.freeze(['METAL BUILD', 'DRAGON SCALE'])],
  ['龙鳞', Object.freeze(['METAL BUILD', 'DRAGON SCALE'])],
  ['魂蓝', Object.freeze(['SOUL BLUE'])],
  ['魂红', Object.freeze(['SOUL RED'])],
  ['soul blue', Object.freeze(['魂蓝', 'SOUL BLUE'])],
  ['soul red', Object.freeze(['魂红', 'SOUL RED'])],

  // METAL ROBOT魂（含搜索专属映射：mr / 铁魂 / mr魂卡版 / mr魂kas / 卡叔萝卜魂）
  ['mr', Object.freeze(['METAL ROBOT魂', 'METAL ROBOT SPIRITS'])],
  ['mr魂', Object.freeze(['METAL ROBOT魂', 'METAL ROBOT SPIRITS'])],
  ['metal robot', Object.freeze(['METAL ROBOT魂', 'METAL ROBOT SPIRITS'])],
  ['metal robot魂', Object.freeze(['METAL ROBOT魂', 'METAL ROBOT SPIRITS'])],
  ['metal robot spirits', Object.freeze(['METAL ROBOT魂', 'METAL ROBOT SPIRITS'])],
  ['铁魂', Object.freeze(['METAL ROBOT魂', 'METAL ROBOT SPIRITS'])],
  ['mr魂卡版', Object.freeze(['METAL ROBOT魂 (Ka signature)', 'Ka signature'])],
  ['mr魂kas', Object.freeze(['METAL ROBOT魂 (Ka signature)', 'Ka signature'])],
  ['卡叔萝卜魂', Object.freeze(['METAL ROBOT魂 (Ka signature)', 'Ka signature'])],

  // ROBOT魂（含搜索专属映射：r魂 / r魂卡版 / r魂kas / ver anime / ver. a.n.i.m.e.）
  ['robot魂', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['r魂', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['robot spirits', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['robot tamashii', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['r魂卡版', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['r魂kas', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['ver anime', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['ver. a.n.i.m.e.', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['ver.a.n.i.m.e.', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],
  ['ver a.n.i.m.e.', Object.freeze(['ROBOT魂', 'ROBOT SPIRITS'])],

  // S.H.Figuarts（含搜索专属映射：真骨雕 / 真骨彫 / 真骨彫製法）
  ['shf', Object.freeze(['SHF', 'S.H.Figuarts'])],
  ['s.h.f', Object.freeze(['SHF', 'S.H.Figuarts'])],
  ['s.h.figuarts', Object.freeze(['SHF', 'S.H.Figuarts'])],
  ['shfiguarts', Object.freeze(['SHF', 'S.H.Figuarts'])],
  ['真骨雕', Object.freeze(['SHF', 'S.H.Figuarts'])],
  ['真骨彫', Object.freeze(['SHF', 'S.H.Figuarts'])],
  ['真骨彫製法', Object.freeze(['SHF', 'S.H.Figuarts'])],

  // 超合金魂（GX-数字维持 modelCode 精确检索，不在此做模糊展开）
  ['soc', Object.freeze(['超合金魂', 'SOUL OF CHOGOKIN'])],
  ['s.o.c.', Object.freeze(['超合金魂', 'SOUL OF CHOGOKIN'])],
  ['s.o.c', Object.freeze(['超合金魂', 'SOUL OF CHOGOKIN'])],
  ['soul of chogokin', Object.freeze(['超合金魂', 'SOUL OF CHOGOKIN'])],

  // GFFMC
  ['gffmc', Object.freeze(['GFFMC', 'METAL COMPOSITE'])],
  ['g.f.f.m.c.', Object.freeze(['GFFMC', 'METAL COMPOSITE'])],
  ['g.f.f.m.c', Object.freeze(['GFFMC', 'METAL COMPOSITE'])],

  // 拼装线（PG / MGEX / MGSD / MG / RG / HG 及钢普拉聚合）
  ['pgu', Object.freeze(['PG UNLEASHED'])],
  ['perfect grade', Object.freeze(['PG'])],
  ['master grade', Object.freeze(['MG'])],
  ['ver.ka', Object.freeze(['Ver.Ka', 'MG Ver.Ka'])],
  ['verka', Object.freeze(['Ver.Ka', 'MG Ver.Ka'])],
  ['real grade', Object.freeze(['RG'])],
  ['high grade', Object.freeze(['HG'])],
  ['hg00', Object.freeze(['HG'])],
  ['hgbf', Object.freeze(['HG'])],
  ['hgbd', Object.freeze(['HG'])],
  ['hgac', Object.freeze(['HG'])],
  ['hgfc', Object.freeze(['HG'])],
  ['hgseed', Object.freeze(['HG'])],
  ['hgaw', Object.freeze(['HG'])],
  ['hggq', Object.freeze(['HG'])],
  ['钢普拉', Object.freeze(['PG', 'MG', 'MGEX', 'MGSD', 'RG', 'HG'])],
  ['gunpla', Object.freeze(['PG', 'MG', 'MGEX', 'MGSD', 'RG', 'HG'])],
]);

/** 搜索分词前需要保留为整体 token 的多词英文/中英混合品类短语（按长度降序匹配） */
export const SEARCH_MULTI_WORD_ALIASES: readonly string[] = Object.freeze([
  'metal robot spirits',
  'soul of chogokin',
  'ver. a.n.i.m.e.',
  'ver a.n.i.m.e.',
  'robot tamashii',
  'robot spirits',
  'perfect grade',
  'metal robot魂',
  'master grade',
  'dragon scale',
  'metal build',
  'metal robot',
  'real grade',
  'high grade',
  'soul blue',
  'ver anime',
  'soul red',
]);

/** 搜索粘连词切分与编号上下文识别用的已知线别/俗称列表（不含机体型号前缀如 gx/rx/msz/zgmf） */
export const SEARCH_KNOWN_GRADES: readonly string[] = Object.freeze([
  's.h.figuarts',
  'shfiguarts',
  'dragonscale',
  'metalbuild',
  '真骨彫製法',
  '卡叔萝卜魂',
  'g.f.f.m.c.',
  'g.f.f.m.c',
  'mr魂卡版',
  'mr魂kas',
  'robot魂',
  'r魂卡版',
  'r魂kas',
  'hgtwfm',
  'hgseed',
  'hgibo',
  'hgwfm',
  'gffmc',
  's.o.c.',
  's.o.c',
  's.h.f',
  'ver.ka',
  'verka',
  'gunpla',
  '真骨雕',
  '真骨彫',
  '钢普拉',
  'hguc',
  'hgce',
  'hg00',
  'hgbf',
  'hgbd',
  'hgac',
  'hgfc',
  'hggq',
  'hggt',
  'hgto',
  'hgcc',
  'hgaw',
  'mgex',
  'mgsd',
  'sdcs',
  'sdex',
  'mr魂',
  'pgu',
  'soc',
  'shf',
  'frs',
  '龙鳞',
  '铁魂',
  'r魂',
  'rg',
  'mg',
  'pg',
  'hg',
  'sd',
  'eg',
  'fm',
  'mb',
  'mr',
]);
