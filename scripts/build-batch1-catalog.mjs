import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SOURCE_CSV = 'outbox/jiao6quan_8_categories_sku.csv';
export const DEFAULT_OVERLAP_CSV = 'outbox/batch1_638_overlap.csv';
export const DEFAULT_INITIAL_CATALOG = 'database/catalog/initial-catalog.json';
export const DEFAULT_FINISHED_CATALOG = 'database/catalog/finished-figures-catalog.json';
export const DEFAULT_OUTPUT_CATALOG = 'database/catalog/batch1-638-catalog.json';
export const DEFAULT_OFFICIAL_PRICES_JSON = 'database/catalog/batch1-official-prices.json';
export const DEFAULT_RELEASE_DATES_JSON = 'database/catalog/batch1-release-dates.json';
export const DEFAULT_SAMPLES_REPORT = 'outbox/batch1_638_catalog_samples.md';
export const GDRIVE_OUTBOX_DIR = 'G:/我的云端硬盘/agy-queue/outbox';

export const TARGET_CATEGORIES = [
  {
    name: 'MGSD系列',
    expected: 13,
    lineCode: 'MGSD',
    lineSlug: 'mgsd',
    productLineType: 'MODEL_KIT',
    grade: 'MGSD',
    defaultScale: null,
  },
  {
    name: 'PG系列拼装模型',
    expected: 86,
    lineCode: 'PG',
    lineSlug: 'pg',
    productLineType: 'MODEL_KIT',
    grade: 'PG',
    defaultScale: '1/60',
  },
  {
    name: 'METAL ROBOT魂',
    expected: 137,
    lineCode: 'MR',
    lineSlug: 'mr',
    productLineType: 'FINISHED_FIGURE',
    grade: 'METAL_ROBOT_SPIRITS',
    defaultScale: null,
  },
  {
    name: 'METAL BUILD系列成品玩具',
    expected: 167,
    lineCode: 'MB',
    lineSlug: 'mb',
    productLineType: 'FINISHED_FIGURE',
    grade: 'METAL_BUILD',
    defaultScale: null,
  },
  {
    name: 'RG系列拼装模型',
    expected: 235,
    lineCode: 'RG',
    lineSlug: 'rg',
    productLineType: 'MODEL_KIT',
    grade: 'RG',
    defaultScale: '1/144',
  },
];

const CATEGORY_CONFIG_MAP = new Map(TARGET_CATEGORIES.map((cfg) => [cfg.name, cfg]));

/** 反盗版 / 反补件 / 反缺件 / 非全款关键词校验正则（确保生成的搜索词与商品过滤规则兼容） */
export const ANTI_BOOTLEG_PARTS_REGEX =
  /盗版|国产|祖国版|翻模|高仿|厂货|散货|(?<![A-Z0-9])KO(?![A-Z0-9])|补件|缺件|断件|定金|订金|尾款|补款|空盒|代工|素组|已拼|半成品/i;

/** Task 128 复核确认的独立配件/扩展包行号集合（共 103 款，含 PG 定制部件 19 款） */
const EXPLICIT_STANDALONE_PACK_LINES = new Set([
  // PG (1 + 19 定制部件 = 20)
  1917,
  // METAL ROBOT魂 (17)
  2633, 2650, 2653, 2656, 2662, 2668, 2679, 2687, 2695, 2701, 2702, 2709, 2717, 2721, 2732, 2739,
  2743,
  // METAL BUILD (48)
  2753, 2773, 2779, 2786, 2788, 2790, 2791, 2793, 2794, 2795, 2799, 2801, 2807, 2809, 2813, 2814,
  2815, 2819, 2820, 2824, 2828, 2829, 2832, 2833, 2834, 2835, 2837, 2841, 2842, 2844, 2846, 2849,
  2854, 2855, 2856, 2862, 2864, 2869, 2873, 2879, 2880, 2881, 2883, 2884, 2885, 2892, 2893, 2894,
  // RG (18)
  1683, 1728, 1730, 1732, 1734, 1737, 1743, 1762, 1769, 1776, 1781, 1785, 1787, 1789, 1791, 1798,
  1902, 1905,
]);

/** 多机体混合纪念套装（无单一机体型号，不强行赋 modelCode） */
const MULTI_MECHA_BUNDLE_LINES = new Set([1865, 1877, 1910, 1912]);

/** 源数据确定性错别字清洗映射 */
const RAW_NAME_TYPO_FIXES = new Map([
  // Task 128 确认：源表多了一个“达”字
  [2881, 'METAL BUILD 高达巴巴托斯选配套装'],
]);

/** 规范化解析 CSV（支持双引号转义与 CRLF/LF） */
export function parseCsv(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      // 忽略 CR
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** 识别非高达 IP 归属（与 Task 128 保持 100% 一致，共 72 款） */
export function classifyNonGundamIp(row) {
  const { category, subCategory, rawDisplayName } = row;
  if (
    subCategory === 'EVANGELION系列' ||
    /\bEVA\b|EVA初号机|EVA二号机|EVA零号机|EVA2号机|EVA3杆枪|^初号机$/.test(rawDisplayName)
  ) {
    return 'EVANGELION（新世纪福音战士）';
  }
  if (subCategory === '勇者王系列' || /我王凯牙|黄金玛格|GAOGAIGAR/i.test(rawDisplayName)) {
    return '勇者王（GaoGaiGar）';
  }
  if (subCategory === '机动警察系列' || /英格拉姆|AV-98/i.test(rawDisplayName)) {
    return '机动警察（Patlabor）';
  }
  if (/千年隼/.test(rawDisplayName)) {
    return '星球大战（Star Wars）';
  }
  if (/^Yamato$/i.test(rawDisplayName)) {
    return '宇宙战舰大和号（Space Battleship Yamato）';
  }
  if (/兰斯洛特|红莲圣天八极式|蜃气楼|Zi-阿波罗|鞠炽天/.test(rawDisplayName)) {
    return 'Code Geass（反叛的鲁路修 / 夺还的罗赛）';
  }
  if (/凶鸟/.test(rawDisplayName)) {
    return '超级机器人大战（Super Robot Wars）';
  }
  if (/比尔拜因|雪霸|贝尔拜恩|维尔宾/.test(rawDisplayName)) {
    return '圣战士丹拜因（Aura Battler Dunbine）';
  }
  if (/龙神丸|龙王丸/.test(rawDisplayName)) {
    return '魔神英雄传（Mashin Hero Wataru）';
  }
  if (/烈焰魔剑|ARX-7|ARX-8|Arbalest|卡恩兹巴克/i.test(rawDisplayName)) {
    return '全金属狂潮（Full Metal Panic!）';
  }
  if (/魔神Z|大魔神/.test(rawDisplayName)) {
    return '魔神Z / 大魔神（Mazinger）';
  }
  if (/真盖塔/.test(rawDisplayName)) {
    return '盖塔机器人（Getter Robo）';
  }
  if (/尼尔瓦修/.test(rawDisplayName)) {
    return '交响诗篇（Eureka Seven）';
  }
  if (/假面骑士/.test(rawDisplayName)) {
    return '假面骑士（Kamen Rider）';
  }
  if (
    category === 'METAL BUILD系列成品玩具' &&
    subCategory === 'EX PROJECT' &&
    /初音未来/.test(rawDisplayName)
  ) {
    return '初音未来 / VOCALOID（Hatsune Miku）';
  }
  if (
    category === 'METAL BUILD系列成品玩具' &&
    subCategory === 'EX PROJECT' &&
    /斑鸠/.test(rawDisplayName)
  ) {
    return "骑士&魔法（Knight's & Magic）";
  }
  if (['综合系列', 'DRAGON SCALE', 'EX PROJECT'].includes(subCategory)) {
    return `其他非高达IP（${subCategory}）`;
  }
  return null;
}

/** 判断是否为不含本体的独立配件/扩展包（共 103 款） */
export function isAccessoryOrExpansionPack(row) {
  if (row.category === 'PG系列拼装模型' && row.subCategory === '定制部件') {
    return true;
  }
  return EXPLICIT_STANDALONE_PACK_LINES.has(row.csvLine);
}

/**
 * 组装源表展示主体名，并保留编号前缀：
 * - 保留 RG 普通版 #01–#43 及 PG12–PG16
 * - 修复 Task 128 识别的 2 条异常 "00" 拆列记录（L1788、L2673），不拼成 #00
 */
export function formatRawBodyName(csvLine, rawNumber, rawName) {
  const num = (rawNumber || '').trim();
  const fixedName = (RAW_NAME_TYPO_FIXES.get(csvLine) ?? rawName ?? '').trim();

  if (!num) {
    const pgSerialMatch = fixedName.match(/^(PG\d{2})\s+/);
    return {
      bodyName: fixedName,
      serialNumber: pgSerialMatch ? pgSerialMatch[1] : null,
    };
  }

  // 修复 L1788 (00 XN RAISER) 与 L2673 (00 XN Raiser+七剑+GN剑II爆裂步枪套装)
  if (num === '00' && /^XN\s*Raiser/i.test(fixedName)) {
    return {
      bodyName: `00 ${fixedName}`,
      serialNumber: null,
    };
  }

  return {
    bodyName: `#${num} ${fixedName}`,
    serialNumber: `#${num}`,
  };
}

/** 构造规范化系列名（严格对齐 initial-catalog.json & finished-figures-catalog.json） */
export function resolveSeries({ category, subCategory, nonGundamIp, isExpansionPack, csvLine }) {
  if (category === 'MGSD系列') {
    return isExpansionPack ? 'MGSD 扩展装备' : 'MGSD';
  }
  if (category === 'PG系列拼装模型') {
    if (subCategory === 'Unleashed' || csvLine === 1991) {
      return isExpansionPack ? 'PG UNLEASHED 1/60 扩展装备' : 'PG UNLEASHED 1/60';
    }
    if (nonGundamIp) {
      return 'PG';
    }
    return isExpansionPack ? 'PG 1/60 扩展装备' : 'PG 1/60';
  }
  if (category === 'RG系列拼装模型') {
    if (nonGundamIp) {
      if (isExpansionPack) return 'RG 扩展装备';
      if (subCategory === 'EVANGELION系列') return 'RG EVANGELION';
      if (subCategory === '勇者王系列') return 'RG 勇者王';
      if (subCategory === '机动警察系列') return 'RG 机动警察';
      return 'RG';
    }
    return isExpansionPack ? 'RG 1/144 扩展装备' : 'RG 1/144';
  }
  if (category === 'METAL ROBOT魂') {
    if (isExpansionPack) return 'METAL ROBOT魂 扩展装备';
    if (subCategory === 'Ka signature') return 'METAL ROBOT魂 (Ka signature)';
    return 'METAL ROBOT魂';
  }
  if (category === 'METAL BUILD系列成品玩具') {
    if (isExpansionPack) return 'METAL BUILD 扩展装备';
    if (subCategory === 'DRAGON SCALE') return 'METAL BUILD DRAGON SCALE';
    if (subCategory === 'EX PROJECT') return 'METAL BUILD EX PROJECT';
    return 'METAL BUILD';
  }
  return category;
}

/**
 * 构造规范展示名（name）：
 * - 完整保留 #01–#43、PG12–PG16 前缀
 * - 统一带线别前缀（便于前端展示与 ProductsService.search 搜索 mb / mr / rg / pg / mgsd）
 * - 避免重复叠加已有线别前缀（如 MGSD / RG 1/144 / PG 1/60 / METAL BUILD）
 * - 对跨子分类重名条目做确定性消歧（如 MB L2857 异端高达蓝色机 限定版）
 */
export function buildStandardDisplayName({
  csvLine,
  category,
  subCategory,
  bodyName,
  nonGundamIp,
}) {
  const trimmed = bodyName.trim();

  if (category === 'MGSD系列') {
    return /^MGSD\b/i.test(trimmed) ? trimmed : `MGSD ${trimmed}`;
  }

  if (category === 'PG系列拼装模型') {
    if (subCategory === 'Unleashed') {
      return `PG UNLEASHED 1/60 ${trimmed}`;
    }
    if (csvLine === 1991) {
      // 原名 "PGU RX-78-2 高达 彩透装甲套装"
      return `PG UNLEASHED 1/60 ${trimmed.replace(/^PGU\s+/i, '')}`;
    }
    if (/^PG\s+1\/60\b/i.test(trimmed)) {
      return trimmed;
    }
    if (nonGundamIp) {
      return `PG ${trimmed}`;
    }
    return `PG 1/60 ${trimmed}`;
  }

  if (category === 'RG系列拼装模型') {
    if (/^RG\s+1\/144\b/i.test(trimmed)) {
      return trimmed;
    }
    if (nonGundamIp) {
      return `RG ${trimmed}`;
    }
    return `RG 1/144 ${trimmed}`;
  }

  if (category === 'METAL ROBOT魂') {
    if (subCategory === 'Ka signature') {
      return `METAL ROBOT魂 (Ka signature) ${trimmed}`;
    }
    return /^METAL\s*ROBOT魂/i.test(trimmed) ? trimmed : `METAL ROBOT魂 ${trimmed}`;
  }

  if (category === 'METAL BUILD系列成品玩具') {
    // 消歧：L2754(普通版) 与 L2857(限定版) 同为 "异端高达蓝色机"
    if (csvLine === 2857) {
      return `METAL BUILD ${trimmed}（限定版）`;
    }
    if (subCategory === 'DRAGON SCALE') {
      return `METAL BUILD DRAGON SCALE ${trimmed}`;
    }
    if (subCategory === 'EX PROJECT') {
      return `METAL BUILD EX PROJECT ${trimmed}`;
    }
    return /^METAL\s*BUILD\b/i.test(trimmed) ? trimmed : `METAL BUILD ${trimmed}`;
  }

  return trimmed;
}

/**
 * 第一层：从商品名中直接提取显式官方机体编号
 * 仅在名称明确出现合法编号时返回，并做标准化修正
 */
const EXPLICIT_MODEL_CODE_RULES = [
  { regex: /(?<![A-Z0-9])RX-93-?[νv]-?2(?![A-Z0-9])/i, format: () => 'RX-93-ν2' },
  { regex: /(?<![A-Z0-9])RX-93ff(?![A-Z0-9])/i, format: () => 'RX-93ff' },
  { regex: /(?<![A-Z0-9])MSN-04FF(?![A-Z0-9])/i, format: () => 'MSN-04FF' },
  { regex: /(?<![A-Z0-9])FA-93HWS(?![A-Z0-9])/i, format: () => 'FA-93HWS' },
  {
    regex: /(?<![A-Z0-9])ZGMF-X42S-REVO(?:LU|UL)TION(?![A-Z0-9])/i,
    format: () => 'ZGMF-X42S-REVOLUTION',
  },
  { regex: /(?<![A-Z0-9])GN-0000\s*GNHW\/7SGD2(?![A-Z0-9])/i, format: () => 'GN-0000GNHW/7SGD2' },
  { regex: /(?<![A-Z0-9])GN-0000\s*GNHW\/7S(?![A-Z0-9])/i, format: () => 'GN-0000GNHW/7S' },
  { regex: /(?<![A-Z0-9])GN-0000\+GNR-010(?![A-Z0-9])/i, format: () => 'GN-0000+GNR-010' },
  { regex: /(?<![A-Z0-9])GNT-0000\/FS(?![A-Z0-9])/i, format: () => 'GNT-0000/FS' },
  { regex: /(?<![A-Z0-9])GNT-0000(?![A-Z0-9])/i, format: () => 'GNT-0000' },
  { regex: /(?<![A-Z0-9])GN-001REIII(?![A-Z0-9])/i, format: () => 'GN-001REIII' },
  { regex: /(?<![A-Z0-9])GN-001REII(?![A-Z0-9])/i, format: () => 'GN-001REII' },
  { regex: /(?<![A-Z0-9])GN-001REIV(?![A-Z0-9])/i, format: () => 'GN-001REIV' },
  { regex: /(?<![A-Z0-9])GN-001RE(?![A-Z0-9])/i, format: () => 'GN-001RE' },
  { regex: /(?<![A-Z0-9])GN-001(?![A-Z0-9])/i, format: () => 'GN-001' },
  { regex: /(?<![A-Z0-9])GNR-001E(?![A-Z0-9])/i, format: () => 'GNR-001E' },
  { regex: /(?<![A-Z0-9])GNY-001(?![A-Z0-9])/i, format: () => 'GNY-001' },
  { regex: /(?<![A-Z0-9])RX-78\/?C\.A(?![A-Z0-9])/i, format: () => 'RX-78/C.A' },
  { regex: /(?<![A-Z0-9])RX-78GP01\/Fb(?![A-Z0-9])/i, format: () => 'RX-78GP01/Fb' },
  { regex: /(?<![A-Z0-9])RX-78-3(?![A-Z0-9])/i, format: () => 'RX-78-3' },
  { regex: /(?<![A-Z0-9])RX-78-2(?![A-Z0-9])/i, format: () => 'RX-78-2' },
  { regex: /(?<![A-Z0-9])RX-0\[N\](?![A-Z0-9])/i, format: () => 'RX-0[N]' },
  { regex: /(?<![A-Z0-9])RX-0(?![A-Z0-9])/i, format: () => 'RX-0' },
  { regex: /(?<![A-Z0-9])RX-93(?![A-Z0-9])/i, format: () => 'RX-93' },
  { regex: /(?<![A-Z0-9])RX-178(?![A-Z0-9])/i, format: () => 'RX-178' },
  { regex: /(?<![A-Z0-9])RX-124(?:\+FF-X39A)?(?![A-Z0-9])/i, format: () => 'RX-124' },
  { regex: /(?<![A-Z0-9])MSZ-006-3(?![A-Z0-9])/i, format: () => 'MSZ-006-3' },
  { regex: /(?<![A-Z0-9])MSZ-006(?![A-Z0-9])/i, format: () => 'MSZ-006' },
  { regex: /(?<![A-Z0-9])MSN-06S(?![A-Z0-9])/i, format: () => 'MSN-06S' },
  { regex: /(?<![A-Z0-9])MSN-04(?![A-Z0-9])/i, format: () => 'MSN-04' },
  { regex: /(?<![A-Z0-9])MSM-07S?(?![A-Z0-9])/i, format: (m) => m[0].toUpperCase() },
  { regex: /(?<![A-Z0-9])MS-06R-1A(?![A-Z0-9])/i, format: () => 'MS-06R-1A' },
  { regex: /(?<![A-Z0-9])MS-06R-2(?![A-Z0-9])/i, format: () => 'MS-06R-2' },
  { regex: /(?<![A-Z0-9])MS-06S(?![A-Z0-9])/i, format: () => 'MS-06S' },
  { regex: /(?<![A-Z0-9])MS-06F(?![A-Z0-9])/i, format: () => 'MS-06F' },
  { regex: /(?<![A-Z0-9])MS-06(?![A-Z0-9])/i, format: () => 'MS-06' },
  { regex: /(?<![A-Z0-9])GAT-X105B\/FP(?![A-Z0-9])/i, format: () => 'GAT-X105B/FP' },
  { regex: /(?<![A-Z0-9])GAT-X105(?![A-Z0-9])/i, format: () => 'GAT-X105' },
  { regex: /(?<![A-Z0-9])ZGMF-X56S\/β(?![A-Z0-9])/i, format: () => 'ZGMF-X56S/β' },
  { regex: /(?<![A-Z0-9])ZGMF-X42S(?![A-Z0-9])/i, format: () => 'ZGMF-X42S' },
  { regex: /(?<![A-Z0-9])ZGMF-X20A(?![A-Z0-9])/i, format: () => 'ZGMF-X20A' },
  { regex: /(?<![A-Z0-9])ZGMF-X10A(?![A-Z0-9])/i, format: () => 'ZGMF-X10A' },
  { regex: /(?<![A-Z0-9])ZGMF-X09A(?![A-Z0-9])/i, format: () => 'ZGMF-X09A' },
  { regex: /(?<![A-Z0-9])MBF-P01-Re3(?![A-Z0-9])/i, format: () => 'MBF-P01-Re3' },
  { regex: /(?<![A-Z0-9])MBF-P01-Re2(?![A-Z0-9])/i, format: () => 'MBF-P01-Re2' },
  { regex: /(?<![A-Z0-9])MBF-P01-Re(?![A-Z0-9])/i, format: () => 'MBF-P01-Re' },
  { regex: /(?<![A-Z0-9])MBF-P01(?![A-Z0-9])/i, format: () => 'MBF-P01' },
  { regex: /(?<![A-Z0-9])MBF-P02(?![A-Z0-9])/i, format: () => 'MBF-P02' },
  { regex: /(?<![A-Z0-9])MBF-P03(?![A-Z0-9])/i, format: () => 'MBF-P03' },
  { regex: /(?<![A-Z0-9])MBF-02(?:\+AQM\/E-X01)?(?![A-Z0-9])/i, format: () => 'MBF-02' },
  { regex: /(?<![A-Z0-9])ORB-01(?![A-Z0-9])/i, format: () => 'ORB-01' },
  { regex: /(?<![A-Z0-9])XXXG-00W0(?![A-Z0-9])/i, format: () => 'XXXG-00W0' },
  { regex: /(?<![A-Z0-9])OZ-00MS2B(?![A-Z0-9])/i, format: () => 'OZ-00MS2B' },
  { regex: /(?<![A-Z0-9])OZ-00MS2(?![A-Z0-9])/i, format: () => 'OZ-00MS2' },
  { regex: /(?<![A-Z0-9])OZ-00MS(?![A-Z0-9])/i, format: () => 'OZ-00MS' },
  { regex: /(?<![A-Z0-9])XM-X2(?![A-Z0-9])/i, format: () => 'XM-X2' },
  { regex: /(?<![A-Z0-9])XM-X1(?![A-Z0-9])/i, format: () => 'XM-X1' },
  { regex: /(?<![A-Z0-9])FX-550(?![A-Z0-9])/i, format: () => 'FX-550' },
  { regex: /(?<![A-Z0-9])AQM\/E-X03(?![A-Z0-9])/i, format: () => 'AQM/E-X03' },
  { regex: /(?<![A-Z0-9])AQM\/E-X02(?![A-Z0-9])/i, format: () => 'AQM/E-X02' },
  { regex: /(?<![A-Z0-9])AQM\/E-X01(?![A-Z0-9])/i, format: () => 'AQM/E-X01' },
  // 非高达但原名自带真实机甲型号的条目（全金属狂潮 / 机动警察）
  { regex: /(?<![A-Z0-9])ARX-8(?![A-Z0-9])/i, format: () => 'ARX-8' },
  { regex: /(?<![A-Z0-9])ARX-7(?![A-Z0-9])/i, format: () => 'ARX-7' },
  { regex: /(?<![A-Z0-9])AV-98Plus(?![A-Z0-9])/i, format: () => 'AV-98Plus' },
];

/**
 * 第二层：高达 MS 本体中文/英文机体名 → 标准官方机体标号（长词/具体变体优先）
 * 仅用于非独立配件包的高达 MS 本体，避免给配件包或无编号角色强行赋号
 */
const GUNDAM_BODY_MODEL_CODE_RULES = [
  // SEED / SEED DESTINY / SEED FREEDOM
  { regex: /非凡强袭自由/, code: 'ZGMF/A-262PD-P' },
  { regex: /强袭自由高达\s*二式|强袭自由高达二式/, code: 'ZGMF/A-262B' },
  { regex: /强袭自由/, code: 'ZGMF-X20A' },
  { regex: /飞升自由/, code: 'STTS-909' },
  { regex: /自由高达/, code: 'ZGMF-X10A' },
  { regex: /无限正义高达\s*二式|无限正义高达二式/, code: 'ZGMF-X1919M2' },
  { regex: /无限正义/, code: 'ZGMF-X19A' },
  { regex: /不朽正义/, code: 'STTS-808' },
  { regex: /正义高达/, code: 'ZGMF-X09A' },
  { regex: /命运高达\s*Spec\s*II/i, code: 'ZGMF/A-42S2' },
  { regex: /命运高达.*海涅|海涅.*命运高达/, code: 'ZGMF-X42S-REVOLUTION' },
  { regex: /命运脉冲/, code: 'ZGMF-X56S/θ' },
  { regex: /命运高达/, code: 'ZGMF-X42S' },
  { regex: /传说高达/, code: 'ZGMF-X666S' },
  { regex: /神意高达/, code: 'ZGMF-X13A' },
  { regex: /轰击型脉冲高达\s*Spec\s*II/i, code: 'ZGMF-56E2/γ' },
  { regex: /巨剑型脉冲高达\s*Spec\s*II/i, code: 'ZGMF-56E2/β' },
  { regex: /威力型脉冲高达\s*Spec\s*II/i, code: 'ZGMF-56E2/α' },
  { regex: /威力型?脉冲高达|强攻型脉冲高达|空装脉冲高达/, code: 'ZGMF-X56S/α' },
  { regex: /漆黑强袭/, code: 'GAT-X105E' },
  { regex: /嫣红强袭/, code: 'MBF-02' },
  { regex: /创制强袭/, code: 'GAT-X105B/FP' },
  { regex: /完美强袭|空战型强袭|空装强袭|翔翼型强袭|强袭高达/, code: 'GAT-X105' },
  { regex: /异端高达红色机[·.\s]*改|红色异端高达改/, code: 'MBF-P02KAI' },
  { regex: /异端高达红色机|红色异端高达/, code: 'MBF-P02' },
  { regex: /异端高达蓝色机二型R/i, code: 'MBF-P03R' },
  { regex: /异端高达蓝色机|蓝色异端高达/, code: 'MBF-P03' },
  { regex: /绿异端/, code: 'MBF-P04' },
  { regex: /金色机[.\s]*天[.\s]*[蜜米]娜/, code: 'MBF-P01-Re2' },
  { regex: /金色机天.*风花|金色机天.*哈娜/, code: 'MBF-P01-Re3' },
  { regex: /异端高达金色机/, code: 'MBF-P01' },
  { regex: /拂晓高达|拂晓\(/, code: 'ORB-01' },
  { regex: /黑骑士小队\s*迦楼罗/, code: 'NOG-M2D1/E' },
  { regex: /魔蟹（SEED\s*FREEDOM/i, code: 'ZGMF-MM07' },

  // UC 宇宙世纪
  { regex: /Hi-[νv]高达/i, code: 'RX-93-ν2' },
  { regex: /量产型ν高达/, code: 'RX-94' },
  { regex: /ν高达HWS/i, code: 'FA-93HWS' },
  { regex: /ν高达/, code: 'RX-93' },
  { regex: /沙扎比/, code: 'MSN-04' },
  { regex: /报丧女妖/, code: 'RX-0[N]' },
  { regex: /独角兽高达|独角兽3号机/, code: 'RX-0' },
  { regex: /新安洲/, code: 'MSN-06S' },
  { regex: /刹帝利/, code: 'NZ-666' },
  { regex: /灵格斯特装型/, code: 'RGZ-91B' },
  { regex: /Ex-S\s*高达/i, code: 'MSA-0011[Ext]' },
  { regex: /S高达\s*推进器组件装备型/, code: 'MSA-0011[Bst]' },
  { regex: /^S高达$/, code: 'MSA-0011' },
  { regex: /Z\s*Plus\s*C1/i, code: 'MSZ-006C1' },
  { regex: /Z\s*Plus\s*A1/i, code: 'MSZ-006A1' },
  { regex: /强化型ZZ高达/, code: 'MSZ-010S' },
  { regex: /试作型ZZ高达/, code: 'MSZ-009' },
  { regex: /Z高达3号机/, code: 'MSZ-006-3' },
  { regex: /Z高达/, code: 'MSZ-006' },
  { regex: /全装甲百式改/, code: 'FA-100S' },
  { regex: /量产型百式改/, code: 'MSR-00100S' },
  { regex: /高达Mk-?[ⅡII]/i, code: 'RX-178' },
  { regex: /高达试[做作]1号机\s*全方位推进型/, code: 'RX-78GP01Fb' },
  { regex: /高达试[做作]1号机\s*玉帘/, code: 'RX-78GP01' },
  { regex: /陆战型高达/, code: 'RX-79[G]' },
  { regex: /吉翁号/, code: 'MSN-02' },
  { regex: /京宝梵/, code: 'MS-18E' },
  { regex: /夏亚专用魔蟹/, code: 'MSM-07S' },
  { regex: /强尼莱登专用高机动型扎古/, code: 'MS-06R-2' },
  { regex: /高机动型扎古II\s*Team\s*Monstrum/i, code: 'MS-06R-1A' },
  { regex: /夏亚专用扎古|电镀红扎古/, code: 'MS-06S' },
  { regex: /量产型扎古|绿扎古|扎古\s*II|扎古Ⅱ/i, code: 'MS-06F' },
  { regex: /高达F-?91|F91高达/i, code: 'F91' },
  { regex: /海盗高达\s*X-?0/i, code: 'XM-X0' },
  { regex: /海盗高达\s*X-?1/i, code: 'XM-X1' },
  { regex: /海盗高达\s*X-?2/i, code: 'XM-X2' },
  { regex: /海盗高达\s*X-?3/i, code: 'XM-X3' },
  { regex: /高达TR-1\s*\[?海瑟斯雷/, code: 'RX-121-3C' },
  { regex: /高达TR-1.*海兹尔·拉/, code: 'RX-121-1+FF-X29A' },
  { regex: /高达TR-1.*海兹尔改/, code: 'RX-121-1' },
  { regex: /阿希玛TR-3/, code: 'ORX-005' },
  { regex: /高达TR-6/, code: 'RX-124' },
  // GQuuuuuuX
  { regex: /^GQuuuuuuX$/i, code: 'gMS-Ω' },
  { regex: /^GFreD$/i, code: 'gMS-κ' },
  { regex: /^红高达$/, code: 'gMS-α' },
  { regex: /^白高达$/, code: 'RX-78-02' },
  { regex: /泽维尔专用强人/, code: 'MS-15/H' },

  // Gundam 00
  { regex: /量子型00.*全刃式/, code: 'GNT-0000/FS' },
  { regex: /00\s*QAN\[T\]|量子型00/i, code: 'GNT-0000' },
  { regex: /00\s*XN\s*Raiser/i, code: 'GN-0000+GNR-010/XN' },
  { regex: /00高达\s*七剑\/G检察型/, code: 'GN-0000GNHW/7SGD2' },
  { regex: /00高达七剑\/G|00高达七剑型G/, code: 'GN-0000GNHW/7SG' },
  { regex: /00七剑高达/, code: 'GN-0000GNHW/7S' },
  {
    regex: /(?:00|OO)[\s-]*Raiser|00\s*Gundam\s*Trans-AM\s*Raiser|TRANS-AM\s*RAISER/i,
    code: 'GN-0000+GNR-010',
  },
  { regex: /雪崩型?能天使/, code: 'GN-001/hs-A01' },
  { regex: /能天使.*(?:Repair\s*Ⅳ|修复型IV|R4)/i, code: 'GN-001REIV' },
  { regex: /能天使.*Repair\s*Ⅲ/i, code: 'GN-001' },
  { regex: /能天使.*Repair\s*I/i, code: 'GN-001RE' },
  { regex: /能天使高达/, code: 'GN-001' },
  { regex: /力天使高达\s*Repair\s*Ⅲ/i, code: 'GN-002REIII' },
  { regex: /力天使高达\s*SAGA/i, code: 'GN-002/DG014' },
  { regex: /力天使高达/, code: 'GN-002' },
  { regex: /主天使高达/, code: 'GN-003' },
  { regex: /黑暗正义女神.*TYPE-X/i, code: 'GNY-001X' },
  { regex: /正义女神高达\s*F/i, code: 'GNY-001F' },
  { regex: /正义女神高达II/, code: 'GNY-001' },
  { regex: /正义女神/, code: 'GNY-001' },
  { regex: /1\.5高达/, code: 'CB-001.5' },

  // Wing / G / X / AGE / G-Reco / IBO / WfM
  { regex: /飞翼高达零式|飞翼零式高达|零式飞翼高达|W-高达零式改/, code: 'XXXG-00W0' },
  { regex: /飞翼高达/, code: 'XXXG-01W' },
  { regex: /艾比安高达/, code: 'OZ-13MS' },
  { regex: /地狱死神高达/, code: 'XXXG-01D2' },
  { regex: /双头龙高达/, code: 'XXXG-01S2' },
  { regex: /托鲁基斯EW|托鲁基斯|多鲁基斯/, code: 'OZ-00MS' },
  { regex: /神高达/, code: 'GF13-017NJII' },
  { regex: /闪光高达/, code: 'GF13-017NJ' },
  { regex: /高达DX/, code: 'GX-9901-DX' },
  { regex: /高达AGE-FX/i, code: 'AGE-FX' },
  { regex: /高达AGE-2\s*暗黑猎犬/i, code: 'AGE-2DH' },
  { regex: /G-self/i, code: 'YG-111' },
  { regex: /巴巴托斯/, code: 'ASW-G-08' },
  { regex: /高达锡蒙力维达尔/, code: 'ASW-G-66' },
  { regex: /高达维达尔/, code: 'ASW-G-XX' },
  { regex: /高达巴耶力/, code: 'ASW-G-01' },
  { regex: /高达马可西亚斯/, code: 'ASW-G-35' },
  { regex: /风灵高达/, code: 'XVX-016' },
];

/**
 * 提取标准化机体标号（modelCode）：
 * - 精确重叠项直接沿用既有库 modelCode（确保 100% 兼容）
 * - 多机体混装套装留 null
 * - 纯独立配件包仅在原名自带独立装备/支援机编号（如 FX-550、AQM/E-X02、GNR-001E、GN-001RE、GNY-001、RX-124）时提取，否则留 null
 * - 非高达无编号角色（EVA、勇者王、魔神、假面骑士等）仅在原名自带机械编号（ARX-7/8、AV-98Plus）时提取，否则留 null
 * - 高达 MS 本体优先用显式型号提取，再用官方机体号词典精确补全
 */
export function extractStandardModelCode({
  csvLine,
  rawName,
  bodyName,
  nonGundamIp,
  isExpansionPack,
  existingTarget,
}) {
  if (existingTarget) {
    return existingTarget.modelCode || null;
  }
  if (MULTI_MECHA_BUNDLE_LINES.has(csvLine)) {
    return null;
  }

  const text = `${rawName} ${bodyName}`;

  if (isExpansionPack) {
    // 独立配件包：仅提取明确独立的装备/支援机/改造本体编号，否则留 null
    const standalonePackCodeRules = [
      { regex: /(?<![A-Z0-9])FX-550(?![A-Z0-9])/i, code: 'FX-550' },
      { regex: /(?<![A-Z0-9])AQM\/E-X03(?![A-Z0-9])/i, code: 'AQM/E-X03' },
      { regex: /(?<![A-Z0-9])AQM\/E-X02(?![A-Z0-9])/i, code: 'AQM/E-X02' },
      { regex: /(?<![A-Z0-9])AQM\/E-X01(?![A-Z0-9])/i, code: 'AQM/E-X01' },
      { regex: /(?<![A-Z0-9])GNR-001E(?![A-Z0-9])/i, code: 'GNR-001E' },
      { regex: /(?<![A-Z0-9])GN-001RE(?![A-Z0-9])/i, code: 'GN-001RE' },
      { regex: /(?<![A-Z0-9])GNY-001(?![A-Z0-9])/i, code: 'GNY-001' },
      { regex: /(?<![A-Z0-9])RX-124(?![A-Z0-9])/i, code: 'RX-124' },
    ];
    for (const rule of standalonePackCodeRules) {
      if (rule.regex.test(text)) {
        return rule.code;
      }
    }
    return null;
  }

  if (nonGundamIp) {
    // 非高达 IP：仅提取原名中明确存在的机械编号（ARX-7、ARX-8、M9、AV-98Plus）
    if (/(?<![A-Z0-9])ARX-8(?![A-Z0-9])/i.test(text)) return 'ARX-8';
    if (/(?<![A-Z0-9])ARX-7(?![A-Z0-9])/i.test(text)) return 'ARX-7';
    if (/(?<![A-Z0-9])M9(?![A-Z0-9])/i.test(text)) return 'M9';
    if (/(?<![A-Z0-9])AV-98Plus(?![A-Z0-9])/i.test(text)) return 'AV-98Plus';
    return null;
  }

  // 高达本体：第一层显式型号提取
  for (const rule of EXPLICIT_MODEL_CODE_RULES) {
    const match = rule.regex.exec(text);
    if (match) {
      return rule.format(match);
    }
  }

  // 高达本体：第二层官方中文机体名映射
  const stripped = bodyName
    .replace(/^#\d+\s+/, '')
    .replace(/^PG\d{2}\s+/i, '')
    .trim();
  for (const rule of GUNDAM_BODY_MODEL_CODE_RULES) {
    if (rule.regex.test(stripped)) {
      return rule.code;
    }
  }

  return null;
}

/** 剥离展示专用前缀（#01–#43、PG12–PG16）与比例词，生成干净的平台搜索关键词 */
export function stripDisplaySerialPrefixes(text) {
  return String(text ?? '')
    .replace(/(?:^|\s)#\d{1,3}(?=\s|$)/g, ' ')
    .replace(/(?<=\bPG(?:\s+1\/60)?\s+)PG\d{2}(?=\s|$)/gi, ' ')
    .replace(/^PG\d{2}(?=\s)/i, '')
    .replace(/(?<!\d)1\s*[/／]\s*(?:144|100|60|72|48|12)(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripExcessPunctuationForSearch(text) {
  return text
    .replace(/[【】[\]（）()＜＞<>“”"'《》]/g, ' ')
    .replace(/\s*[＆&+]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 生成平台比价与搜索关键词列表（searchKeywords）和别名列表（names）：
 * - 剥离 #01–#43、PG12–PG16 展示序号前缀（但保留在 display name 中）
 * - 保留并覆盖线别简称（RG、PG、PGU、MGSD、MB / METAL BUILD、MR魂 / METAL ROBOT魂）
 * - 保证不引入任何反盗版/反补件/反缺件黑名单词
 */
export function buildSearchKeywordsAndAliases({
  category,
  subCategory,
  displayName,
  bodyName,
  modelCode,
  serialNumber,
  isExpansionPack,
  existingTarget,
}) {
  const cleanFull = stripExcessPunctuationForSearch(stripDisplaySerialPrefixes(displayName));
  const strippedDisplayBody = displayName
    .replace(
      /^(?:MGSD|RG\s+1\/144|RG|PG\s+UNLEASHED\s+1\/60|PG\s+1\/60|PGU|PG|METAL\s*BUILD\s+DRAGON\s+SCALE|METAL\s*BUILD\s+EX\s+PROJECT|METAL\s*BUILD|METAL\s*ROBOT魂\s*\(Ka\s*signature\)|METAL\s*ROBOT魂)\s+/i,
      '',
    )
    .trim();
  const cleanBody = stripExcessPunctuationForSearch(
    stripDisplaySerialPrefixes(strippedDisplayBody || bodyName),
  );

  const keywords = [];
  const aliasNames = [];

  const pushUnique = (arr, val) => {
    const trimmed = String(val ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!trimmed || trimmed.length > 100) return;
    if (ANTI_BOOTLEG_PARTS_REGEX.test(trimmed)) return;
    if (!arr.includes(trimmed)) {
      arr.push(trimmed);
    }
  };

  if (category === 'METAL BUILD系列成品玩具') {
    pushUnique(keywords, cleanFull);
    pushUnique(keywords, `MB ${cleanBody}`);
    if (modelCode && !cleanBody.toUpperCase().includes(modelCode.toUpperCase())) {
      pushUnique(keywords, `METAL BUILD ${modelCode}`);
      pushUnique(keywords, `MB ${modelCode}`);
    }
    pushUnique(aliasNames, `MB ${cleanBody}`);
    pushUnique(aliasNames, `METAL BUILD ${cleanBody}`);
  } else if (category === 'METAL ROBOT魂') {
    pushUnique(keywords, cleanFull);
    pushUnique(keywords, `MR魂 ${cleanBody}`);
    if (modelCode && !cleanBody.toUpperCase().includes(modelCode.toUpperCase())) {
      pushUnique(keywords, `METAL ROBOT魂 ${modelCode}`);
      pushUnique(keywords, `MR魂 ${modelCode}`);
    }
    pushUnique(aliasNames, `MR魂 ${cleanBody}`);
    pushUnique(aliasNames, `METAL ROBOT魂 ${cleanBody}`);
  } else if (category === 'PG系列拼装模型') {
    const isPgu = subCategory === 'Unleashed' || /^PG UNLEASHED/i.test(displayName);
    pushUnique(keywords, cleanFull);
    if (isPgu) {
      pushUnique(keywords, `PGU ${cleanBody}`);
      pushUnique(aliasNames, `PGU ${cleanBody}`);
    } else {
      pushUnique(keywords, `PG ${cleanBody}`);
    }
    if (modelCode && !cleanBody.toUpperCase().includes(modelCode.toUpperCase())) {
      pushUnique(keywords, `${isPgu ? 'PGU' : 'PG'} ${modelCode}`);
    }
    pushUnique(aliasNames, `${isPgu ? 'PGU' : 'PG'} ${cleanBody}`);
    if (serialNumber) {
      pushUnique(aliasNames, `PG ${serialNumber} ${cleanBody}`);
    }
  } else if (category === 'RG系列拼装模型') {
    pushUnique(keywords, cleanFull);
    pushUnique(keywords, `RG ${cleanBody}`);
    if (modelCode && !cleanBody.toUpperCase().includes(modelCode.toUpperCase())) {
      pushUnique(keywords, `RG ${modelCode}`);
    }
    pushUnique(aliasNames, `RG ${cleanBody}`);
    if (serialNumber) {
      pushUnique(aliasNames, `RG ${serialNumber} ${cleanBody}`);
    }
  } else if (category === 'MGSD系列') {
    pushUnique(keywords, cleanFull);
    if (modelCode && !cleanBody.toUpperCase().includes(modelCode.toUpperCase())) {
      pushUnique(keywords, `MGSD ${modelCode}`);
    }
    pushUnique(aliasNames, `MGSD ${cleanBody}`);
  }

  // 对本体附带“配件”字样的商品额外追加去“配件”主搜索词，避免触发平台配件过滤歧义
  if (!isExpansionPack && /配件/.test(cleanFull)) {
    const strippedPartsWord = cleanFull
      .replace(/战损用配件|配件包套装|配件套装|配件包|配件/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (strippedPartsWord.length >= 4) {
      pushUnique(keywords, strippedPartsWord);
    }
  }

  // 合并现有基线别名（针对 19 条精确重叠项）
  if (existingTarget) {
    const existingAliases = Array.isArray(existingTarget.aliases)
      ? existingTarget.aliases
      : Array.isArray(existingTarget.aliases?.names)
        ? existingTarget.aliases.names
        : [];
    for (const oldAlias of existingAliases) {
      pushUnique(aliasNames, oldAlias);
    }
  }

  return {
    searchKeywords: keywords.slice(0, 4),
    aliasNames: aliasNames.slice(0, 12),
  };
}

/** 生成纯 ASCII、100% 确定性的唯一稳定 catalogKey/slug */
export function buildDeterministicCatalogKey({
  lineSlug,
  category,
  subCategory,
  serialNumber,
  bodyName,
  modelCode,
}) {
  const canonicalSeed = `${category}||${subCategory}||${serialNumber ?? ''}||${bodyName}`;
  const hash8 = createHash('sha256').update(canonicalSeed, 'utf8').digest('hex').slice(0, 8);

  const asciiTokens = [];
  if (serialNumber) {
    const cleanSerial = serialNumber.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (cleanSerial) asciiTokens.push(cleanSerial);
  }
  if (modelCode) {
    const cleanCode = modelCode
      .toLowerCase()
      .replace(/ν/g, 'nu')
      .replace(/α/g, 'alpha')
      .replace(/β/g, 'beta')
      .replace(/γ/g, 'gamma')
      .replace(/θ/g, 'theta')
      .replace(/ω/g, 'omega')
      .replace(/κ/g, 'kappa')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (cleanCode) asciiTokens.push(cleanCode);
  } else {
    const asciiFromBody = bodyName
      .replace(/^(?:MGSD|RG\s+1\/144|PG\s+1\/60|PGU|METAL\s*BUILD|METAL\s*ROBOT魂)\s+/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24)
      .replace(/-+$/, '');
    if (asciiFromBody) asciiTokens.push(asciiFromBody);
  }

  const middle = asciiTokens.join('-').slice(0, 32).replace(/-+$/, '');
  return middle ? `${lineSlug}-${middle}-${hash8}` : `${lineSlug}-${hash8}`;
}

/** 构造合法的占位图 URL（不超过 500 字符，纯 ASCII query） */
export function buildPlaceholderCoverUrl(lineCode, catalogKey) {
  const label = `${lineCode}+${catalogKey.replace(/[^a-zA-Z0-9-]+/g, '+').slice(0, 40)}`;
  return `https://placehold.co/400x400?text=${encodeURIComponent(label)}`;
}

/** 加载基线 59 SKU（initial-catalog.json + finished-figures-catalog.json） */
export function loadBaselineCatalog(rootDir = process.cwd()) {
  const initialPath = resolve(rootDir, DEFAULT_INITIAL_CATALOG);
  const finishedPath = resolve(rootDir, DEFAULT_FINISHED_CATALOG);
  const initial = JSON.parse(readFileSync(initialPath, 'utf8'));
  const finished = JSON.parse(readFileSync(finishedPath, 'utf8'));
  return [
    ...initial.map((item) => ({ ...item, _sourceFile: DEFAULT_INITIAL_CATALOG })),
    ...finished.map((item) => ({ ...item, _sourceFile: DEFAULT_FINISHED_CATALOG })),
  ];
}

/** 加载 Task 128 重叠映射表（exact overlap 19 + hard isolation 70） */
export function loadOverlapRules(rootDir = process.cwd()) {
  const overlapPath = resolve(rootDir, DEFAULT_OVERLAP_CSV);
  if (!existsSync(overlapPath)) {
    throw new Error(`找不到 Task 128 重叠分析表: ${overlapPath}`);
  }
  const rows = parseCsv(readFileSync(overlapPath, 'utf8'));
  const [header, ...data] = rows;
  const idx = Object.fromEntries(header.map((col, i) => [col.trim(), i]));

  const exactByCsvLine = new Map();
  const hardIsoByCsvLine = new Map();

  for (const row of data) {
    const relationType = row[idx.relation_type]?.trim();
    const csvLine = Number(row[idx.batch1_csv_line]);
    if (!Number.isInteger(csvLine) || csvLine <= 0) continue;

    const record = {
      relationType,
      existingSkuId: row[idx.existing_sku_id]?.trim() ?? '',
      existingSkuName: row[idx.existing_sku_name]?.trim() ?? '',
      existingSeries: row[idx.existing_series]?.trim() ?? '',
      existingModelCode: row[idx.existing_model_code]?.trim() ?? '',
      notes: row[idx.notes]?.trim() ?? '',
    };

    if (relationType === 'EXACT_OVERLAP') {
      exactByCsvLine.set(csvLine, record);
    } else if (relationType === 'HARD_ISOLATION_VARIANT') {
      hardIsoByCsvLine.set(csvLine, record);
    }
  }

  return { exactByCsvLine, hardIsoByCsvLine };
}

/** 加载已核实/抓取的 Batch 1 净新增官方参考价映射（仅用于 INSERT_NEW，绝不覆盖基线重叠项） */
export function loadOfficialPricesMap(
  rootDir = process.cwd(),
  officialPricesPath = DEFAULT_OFFICIAL_PRICES_JSON,
) {
  const absPath = resolve(rootDir, officialPricesPath);
  if (!existsSync(absPath)) {
    return new Map();
  }
  const payload = JSON.parse(readFileSync(absPath, 'utf8'));
  const pricesObj = payload?.prices && typeof payload.prices === 'object' ? payload.prices : {};
  const map = new Map();
  for (const [catalogKey, entry] of Object.entries(pricesObj)) {
    if (
      entry &&
      typeof entry === 'object' &&
      (entry.officialCurrency === 'JPY' || entry.officialCurrency === 'CNY') &&
      Number.isInteger(entry.officialOriginalAmount) &&
      entry.officialOriginalAmount > 0
    ) {
      map.set(catalogKey, {
        officialCurrency: entry.officialCurrency,
        officialOriginalAmount: entry.officialOriginalAmount,
        ...(Number.isInteger(entry.officialPriceCents) && entry.officialPriceCents > 0
          ? { officialPriceCents: entry.officialPriceCents }
          : {}),
      });
    }
  }
  return map;
}

/** 加载已核实/抓取的 Batch 1 发售日期映射（绝不覆盖基线已有非空 releaseDate） */
export function loadReleaseDatesMap(
  rootDir = process.cwd(),
  releaseDatesPath = DEFAULT_RELEASE_DATES_JSON,
) {
  const absPath = resolve(rootDir, releaseDatesPath);
  if (!existsSync(absPath)) {
    return new Map();
  }
  const payload = JSON.parse(readFileSync(absPath, 'utf8'));
  const datesObj = payload?.dates && typeof payload.dates === 'object' ? payload.dates : {};
  const map = new Map();
  for (const [catalogKey, entry] of Object.entries(datesObj)) {
    const rawDate = typeof entry === 'string' ? entry : entry?.releaseDate;
    if (typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDate.trim())) {
      map.set(catalogKey, rawDate.trim());
    }
  }
  return map;
}

/**
 * 构建完整的 Batch 1（638 SKUs）标准化目录对象
 */
export function buildBatch1Catalog(options = {}) {
  const rootDir = options.rootDir ?? process.cwd();
  const sourceCsvPath = resolve(rootDir, options.sourceCsv ?? DEFAULT_SOURCE_CSV);
  if (!existsSync(sourceCsvPath)) {
    throw new Error(`找不到源 CSV 文件: ${sourceCsvPath}`);
  }

  const baselineSkus = loadBaselineCatalog(rootDir);
  const baselineByName = new Map(baselineSkus.map((sku) => [sku.name, sku]));
  const { exactByCsvLine, hardIsoByCsvLine } = loadOverlapRules(rootDir);
  const officialPricesMap = loadOfficialPricesMap(
    rootDir,
    options.officialPricesPath ?? DEFAULT_OFFICIAL_PRICES_JSON,
  );
  const releaseDatesMap = loadReleaseDatesMap(
    rootDir,
    options.releaseDatesPath ?? DEFAULT_RELEASE_DATES_JSON,
  );

  if (exactByCsvLine.size !== 19) {
    throw new Error(`重叠表 EXACT_OVERLAP 预期 19 条，实际 ${exactByCsvLine.size} 条`);
  }
  if (hardIsoByCsvLine.size !== 70) {
    throw new Error(`重叠表 HARD_ISOLATION_VARIANT 预期 70 条，实际 ${hardIsoByCsvLine.size} 条`);
  }

  const parsedCsv = parseCsv(readFileSync(sourceCsvPath, 'utf8'));
  const [, ...dataRows] = parsedCsv;

  const items = [];
  const seenCatalogKeys = new Set();
  const seenDisplayNames = new Set();

  for (let i = 0; i < dataRows.length; i += 1) {
    const [category = '', subCategory = '', rawNumber = '', rawName = ''] = dataRows[i];
    const catConfig = CATEGORY_CONFIG_MAP.get(category);
    if (!catConfig) continue;

    const csvLine = i + 2;
    const { bodyName, serialNumber } = formatRawBodyName(csvLine, rawNumber, rawName);
    const nonGundamIp = classifyNonGundamIp({
      category,
      subCategory,
      rawDisplayName: bodyName,
    });
    const ipGroup = nonGundamIp ? 'NON_GUNDAM' : 'GUNDAM';
    const isExpansionPack = isAccessoryOrExpansionPack({ csvLine, category, subCategory });

    const exactRule = exactByCsvLine.get(csvLine) ?? null;
    const hardIsoRule = hardIsoByCsvLine.get(csvLine) ?? null;
    if (exactRule && hardIsoRule) {
      throw new Error(`行 L${csvLine} 同时命中 EXACT_OVERLAP 与 HARD_ISOLATION_VARIANT`);
    }

    const existingTarget = exactRule ? baselineByName.get(exactRule.existingSkuName) : null;
    if (exactRule && !existingTarget) {
      throw new Error(`未在 59 SKU 基线中找到精确重叠目标: ${exactRule.existingSkuName}`);
    }

    const generatedDisplayName = buildStandardDisplayName({
      csvLine,
      category,
      subCategory,
      bodyName,
      nonGundamIp,
    });

    // 对 19 条精确重叠项保留既有库内规范 name，避免破坏历史关联；同时在 displayNameWithSerial 保留带序号名
    const finalName = existingTarget ? existingTarget.name : generatedDisplayName;
    const finalSeries = existingTarget
      ? existingTarget.series
      : resolveSeries({ category, subCategory, nonGundamIp, isExpansionPack, csvLine });
    const modelCode = extractStandardModelCode({
      csvLine,
      rawName,
      bodyName,
      nonGundamIp,
      isExpansionPack,
      existingTarget,
    });

    const catalogKey = buildDeterministicCatalogKey({
      lineSlug: catConfig.lineSlug,
      category,
      subCategory,
      serialNumber,
      bodyName,
      modelCode,
    });

    if (seenCatalogKeys.has(catalogKey)) {
      throw new Error(`检测到重复 catalogKey: ${catalogKey} (L${csvLine})`);
    }
    seenCatalogKeys.add(catalogKey);

    if (seenDisplayNames.has(finalName)) {
      throw new Error(`检测到重复商品 name: ${finalName} (L${csvLine})`);
    }
    seenDisplayNames.add(finalName);

    const { searchKeywords, aliasNames } = buildSearchKeywordsAndAliases({
      category,
      subCategory,
      displayName: generatedDisplayName,
      bodyName,
      modelCode,
      serialNumber,
      isExpansionPack,
      existingTarget,
    });

    const scaleForMatcher =
      ipGroup === 'GUNDAM' && catConfig.defaultScale ? catConfig.defaultScale : null;

    // 保留现有重叠项已有的 gundam 结构化匹配配置（如 MB 能天使 acceptedVariantKeys）
    const existingStructuredGundam =
      existingTarget &&
      existingTarget.aliases &&
      !Array.isArray(existingTarget.aliases) &&
      existingTarget.aliases.gundam
        ? existingTarget.aliases.gundam
        : null;

    const aliasesV2 = {
      v: 2,
      catalogKey,
      brandKey: 'BANDAI',
      productLineType: catConfig.productLineType,
      ipGroup,
      ...(nonGundamIp ? { nonGundamIp } : {}),
      ...(isExpansionPack ? { classification: 'EXPANSION_PACK' } : {}),
      ...(serialNumber ? { serialNumber } : {}),
      ...(generatedDisplayName !== finalName
        ? { displayNameWithSerial: generatedDisplayName }
        : {}),
      ...(hardIsoRule
        ? {
            hardIsolation: {
              isolatedFrom: hardIsoRule.existingSkuName,
              reason: hardIsoRule.notes,
            },
          }
        : {}),
      searchKeywords,
      names: aliasNames,
      source: {
        provider: 'jiao6quan',
        csvLine,
        category,
        subCategory,
      },
      gundam: {
        grade: catConfig.grade,
        ...(scaleForMatcher ? { scale: scaleForMatcher } : {}),
        ...(existingStructuredGundam ?? {}),
      },
    };

    // 19 条基线重叠项严格沿用既有官方参考价；仅净新增项合入已核实/抓取的官方参考价
    const enrichedOfficialPrice = existingTarget
      ? null
      : (officialPricesMap.get(catalogKey) ?? null);
    const resolvedOfficialCurrency =
      existingTarget?.officialCurrency ?? enrichedOfficialPrice?.officialCurrency;
    const resolvedOfficialOriginalAmount =
      existingTarget?.officialOriginalAmount !== undefined
        ? existingTarget.officialOriginalAmount
        : enrichedOfficialPrice?.officialOriginalAmount;
    const resolvedOfficialPriceCents =
      existingTarget?.officialPriceCents !== undefined
        ? existingTarget.officialPriceCents
        : enrichedOfficialPrice?.officialPriceCents;

    const resolvedReleaseDate =
      existingTarget?.releaseDate ?? releaseDatesMap.get(catalogKey) ?? undefined;

    const item = {
      catalogKey,
      mergeAction: existingTarget ? 'MERGE_UPDATE' : 'INSERT_NEW',
      ...(existingTarget
        ? {
            matchTarget: {
              barcode: existingTarget.barcode ?? null,
              existingName: existingTarget.name,
              reason: exactRule.notes,
            },
          }
        : {}),
      hardIsolation: Boolean(hardIsoRule),
      ...(hardIsoRule
        ? {
            hardIsolationAnchor: {
              existingName: hardIsoRule.existingSkuName,
              reason: hardIsoRule.notes,
            },
          }
        : {}),
      productLineType: catConfig.productLineType,
      sourceCategory: category,
      sourceSubCategory: subCategory,
      ipGroup,
      ...(nonGundamIp ? { nonGundamIp } : {}),
      isExpansionPack,
      ...(serialNumber ? { serialNumber } : {}),
      displayNameWithSerial: generatedDisplayName,
      searchKeywords,
      // 以下字段严格对齐 Prisma ToyProduct / ImportProductItemDto
      name: finalName,
      category: 'GUNDAM',
      brandName: 'BANDAI SPIRITS',
      brandNameZh: '万代',
      series: finalSeries,
      ...(modelCode ? { modelCode } : { modelCode: null }),
      ...(existingTarget?.barcode ? { barcode: existingTarget.barcode } : {}),
      aliases: aliasesV2,
      coverUrl:
        existingTarget?.coverUrl ?? buildPlaceholderCoverUrl(catConfig.lineCode, catalogKey),
      ...(resolvedReleaseDate ? { releaseDate: resolvedReleaseDate } : {}),
      ...(resolvedOfficialCurrency ? { officialCurrency: resolvedOfficialCurrency } : {}),
      ...(resolvedOfficialOriginalAmount !== undefined
        ? { officialOriginalAmount: resolvedOfficialOriginalAmount }
        : {}),
      ...(resolvedOfficialPriceCents !== undefined
        ? { officialPriceCents: resolvedOfficialPriceCents }
        : {}),
    };

    items.push(item);
  }

  // 严格校验各分类总数与总计
  const byCategory = {};
  for (const cfg of TARGET_CATEGORIES) {
    const catItems = items.filter((x) => x.sourceCategory === cfg.name);
    if (catItems.length !== cfg.expected) {
      throw new Error(`分类 ${cfg.name} 预期 ${cfg.expected} 条，实际 ${catItems.length} 条`);
    }
    const modelCodeCount = catItems.filter((x) => Boolean(x.modelCode)).length;
    const officialPriceCount = catItems.filter(
      (x) => x.officialOriginalAmount !== undefined && x.officialOriginalAmount !== null,
    ).length;
    const releaseDateCount = catItems.filter((x) => Boolean(x.releaseDate)).length;
    byCategory[cfg.name] = {
      total: catItems.length,
      productLineType: cfg.productLineType,
      exactOverlapUpdates: catItems.filter((x) => x.mergeAction === 'MERGE_UPDATE').length,
      netNew: catItems.filter((x) => x.mergeAction === 'INSERT_NEW').length,
      hardIsolationVariants: catItems.filter((x) => x.hardIsolation).length,
      nonGundamIp: catItems.filter((x) => x.ipGroup === 'NON_GUNDAM').length,
      accessoryCount: catItems.filter((x) => x.isExpansionPack).length,
      modelCodeCount,
      modelCodeCoveragePercent: Number(((modelCodeCount / catItems.length) * 100).toFixed(1)),
      officialPriceCount,
      officialPriceCoveragePercent: Number(
        ((officialPriceCount / catItems.length) * 100).toFixed(1),
      ),
      releaseDateCount,
      releaseDateCoveragePercent: Number(((releaseDateCount / catItems.length) * 100).toFixed(1)),
    };
  }

  const exactOverlapUpdates = items.filter((x) => x.mergeAction === 'MERGE_UPDATE').length;
  const netNew = items.filter((x) => x.mergeAction === 'INSERT_NEW').length;
  const hardIsolationVariants = items.filter((x) => x.hardIsolation).length;
  const nonGundamIpCount = items.filter((x) => x.ipGroup === 'NON_GUNDAM').length;
  const accessoryExpansionPacks = items.filter((x) => x.isExpansionPack).length;
  const modelCodeCount = items.filter((x) => Boolean(x.modelCode)).length;
  const officialPriceCount = items.filter(
    (x) => x.officialOriginalAmount !== undefined && x.officialOriginalAmount !== null,
  ).length;
  const releaseDateCount = items.filter((x) => Boolean(x.releaseDate)).length;

  if (items.length !== 638 || exactOverlapUpdates !== 19 || netNew !== 619) {
    throw new Error(
      `总计不符: total=${items.length} overlap=${exactOverlapUpdates} netNew=${netNew}`,
    );
  }

  return {
    schemaVersion: '1.0.0',
    batchId: 'batch1-638',
    source: {
      csvPath: DEFAULT_SOURCE_CSV,
      overlapPath: DEFAULT_OVERLAP_CSV,
      baselineCatalogs: [DEFAULT_INITIAL_CATALOG, DEFAULT_FINISHED_CATALOG],
    },
    summary: {
      totalProcessed: items.length,
      exactOverlapUpdates,
      netNew,
      hardIsolationVariants,
      nonGundamIp: nonGundamIpCount,
      accessoryExpansionPacks,
      baselineSkuCount: baselineSkus.length,
      projectedTotalDbSkus: baselineSkus.length + netNew,
      modelCodeCount,
      modelCodeCoveragePercent: Number(((modelCodeCount / items.length) * 100).toFixed(1)),
      officialPriceCount,
      officialPriceCoveragePercent: Number(((officialPriceCount / items.length) * 100).toFixed(1)),
      releaseDateCount,
      releaseDateCoveragePercent: Number(((releaseDateCount / items.length) * 100).toFixed(1)),
      byCategory,
    },
    items,
  };
}

/** 为每个分类精选 5 条代表性样本（涵盖编号款、非高达、独立配件包、硬隔离变体与精确重叠） */
export function selectRepresentativeSamples(items) {
  const sampleCsvLinesByCategory = {
    MGSD系列: [1999, 2002, 2006, 2009, 2011],
    PG系列拼装模型: [1913, 1918, 1928, 1981, 1997],
    'METAL ROBOT魂': [2609, 2635, 2673, 2709, 2706],
    METAL_BUILD_KEY: [2751, 2778, 2788, 2763, 2881],
    RG系列拼装模型: [1678, 1706, 1788, 1776, 1892],
  };

  const byCsvLine = new Map(items.map((item) => [item.aliases.source.csvLine, item]));
  const result = {};

  for (const cfg of TARGET_CATEGORIES) {
    const key = cfg.name === 'METAL BUILD系列成品玩具' ? 'METAL_BUILD_KEY' : cfg.name;
    const lines = sampleCsvLinesByCategory[key] ?? [];
    result[cfg.name] = lines.map((line) => {
      const found = byCsvLine.get(line);
      if (!found) {
        throw new Error(`抽样行号 L${line} 在分类 ${cfg.name} 中不存在`);
      }
      return found;
    });
  }

  return result;
}

/** 渲染抽样检验 Markdown 报告 */
export function renderSamplesReportMarkdown(catalog) {
  const { summary, items } = catalog;
  const samplesByCat = selectRepresentativeSamples(items);
  const lines = [];

  lines.push('# Batch 1（638 SKUs）标准化商品目录抽样检验报告');
  lines.push('');
  lines.push(`- **目标目录文件**：\`${DEFAULT_OUTPUT_CATALOG}\``);
  lines.push(
    `- **源数据**：\`${DEFAULT_SOURCE_CSV}\`（5 大目标分类，共 **${summary.totalProcessed}** 条）`,
  );
  lines.push(
    `- **汇总口径**：精确重叠合并更新 **${summary.exactOverlapUpdates}** 条 + 净新增独立建档 **${summary.netNew}** 条（含 **${summary.hardIsolationVariants}** 条硬隔离变体、**${summary.nonGundamIp}** 条非高达 IP、**${summary.accessoryExpansionPacks}** 条独立配件/扩展包）；预计落库后总 SKU：**${summary.baselineSkuCount} + ${summary.netNew} = ${summary.projectedTotalDbSkus}**`,
  );
  lines.push(
    `- **机体标号（modelCode）覆盖率**：**${summary.modelCodeCount} / ${summary.totalProcessed}**（**${summary.modelCodeCoveragePercent}%**；无编号角色与纯通用配件均按规则留 \`null\`）`,
  );
  lines.push('');
  lines.push('## 1. 按分类统计总览');
  lines.push('');
  lines.push(
    '| 分类 | 线别属性 | Total | Overlap Merge | Net New | Hard-Isolation | Non-Gundam IP | Accessory Count | Model Code Coverage |',
  );
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const cfg of TARGET_CATEGORIES) {
    const s = summary.byCategory[cfg.name];
    lines.push(
      `| ${cfg.name} | ${s.productLineType} | ${s.total} | ${s.exactOverlapUpdates} | ${s.netNew} | ${s.hardIsolationVariants} | ${s.nonGundamIp} | ${s.accessoryCount} | ${s.modelCodeCount}/${s.total} (${s.modelCodeCoveragePercent}%) |`,
    );
  }
  lines.push(
    `| **合计** | — | **${summary.totalProcessed}** | **${summary.exactOverlapUpdates}** | **${summary.netNew}** | **${summary.hardIsolationVariants}** | **${summary.nonGundamIp}** | **${summary.accessoryExpansionPacks}** | **${summary.modelCodeCount}/${summary.totalProcessed} (${summary.modelCodeCoveragePercent}%)** |`,
  );
  lines.push('');

  lines.push('## 2. 各分类代表性生成记录（每类 5 条，共 25 条）');
  lines.push('');
  lines.push(
    '> 覆盖要点：`#01`–`#43` / `PG12`–`PG16` 展示名序号保留、2 条异常 `00` 行不误加 `#00`、剥离序号的平台搜索词（支持 `mb` / `mr魂` / `rg` / `pg` / `mgsd`）、标准 `modelCode`、非高达 IP、独立扩展包 `EXPANSION_PACK` 标记，以及硬隔离变体与 19 条精确重叠项。',
  );
  lines.push('');

  for (const cfg of TARGET_CATEGORIES) {
    lines.push(`### ${cfg.name}（5 条代表样本）`);
    lines.push('');
    for (const sample of samplesByCat[cfg.name]) {
      const tagParts = [
        `L${sample.aliases.source.csvLine}`,
        sample.mergeAction,
        sample.hardIsolation ? 'HARD_ISOLATION' : null,
        sample.ipGroup === 'NON_GUNDAM' ? `NON_GUNDAM:${sample.nonGundamIp}` : 'GUNDAM',
        sample.isExpansionPack ? 'EXPANSION_PACK' : 'MAIN_UNIT',
      ].filter(Boolean);

      lines.push(`#### ${sample.name}（\`${tagParts.join(' | ')}\`）`);
      lines.push('');
      lines.push('```json');
      lines.push(JSON.stringify(sample, null, 2));
      lines.push('```');
      lines.push('');
    }
  }

  return `${lines.join('\n')}\n`;
}

function main() {
  const rootDir = process.cwd();
  const catalog = buildBatch1Catalog({ rootDir });

  const outputPath = resolve(rootDir, DEFAULT_OUTPUT_CATALOG);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');

  const samplesMd = renderSamplesReportMarkdown(catalog);
  const samplesPath = resolve(rootDir, DEFAULT_SAMPLES_REPORT);
  mkdirSync(dirname(samplesPath), { recursive: true });
  writeFileSync(samplesPath, samplesMd, 'utf8');

  let gdriveCopied = false;
  if (existsSync(GDRIVE_OUTBOX_DIR)) {
    try {
      copyFileSync(samplesPath, resolve(GDRIVE_OUTBOX_DIR, 'batch1_638_catalog_samples.md'));
      gdriveCopied = true;
    } catch (error) {
      console.warn(
        `[build-batch1] 复制抽样报告至云端硬盘 outbox 失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const s = catalog.summary;
  console.log(
    `[build-batch1] 生成成功: total=${s.totalProcessed} overlap=${s.exactOverlapUpdates} netNew=${s.netNew} hardIsolation=${s.hardIsolationVariants} nonGundam=${s.nonGundamIp} packs=${s.accessoryExpansionPacks} modelCode=${s.modelCodeCount}/${s.totalProcessed}(${s.modelCodeCoveragePercent}%) projectedDbTotal=${s.projectedTotalDbSkus}`,
  );
  console.log(`[build-batch1] 目录 JSON: ${outputPath}`);
  console.log(
    `[build-batch1] 抽样报告: ${samplesPath}${gdriveCopied ? ` (已同步至 ${GDRIVE_OUTBOX_DIR})` : ''}`,
  );
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main();
}
