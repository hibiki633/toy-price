import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_API_URL = 'http://127.0.0.1:3000/api/v1';
const DEFAULT_LIMIT = 10;
const DEFAULT_DELAY_MS = 400;
const DEFAULT_TIMEOUT_MS = 30_000;
// 后端 SearchProductsDto 限制 pageSize 最大为 50（MAX_PAGE_SIZE）
const PRODUCTS_PAGE_SIZE = 50;
const MAX_PRODUCTS_PAGES = 200;
const MAX_KEYWORD_LENGTH = 100;
const SCALE_TOKEN_REGEX = /(?<!\d)1\s*[/／]\s*(?:144|100|60|72|48|12)(?!\d)/g;
const BOX_SET_KEYWORD_REGEX = /(?:端盒|整盒|整端)/;

/**
 * 清洗商品名用于电商平台检索（须与后端 SnapshotsService 的 buildDiscoverKeyword 保持同步）
 * - 优先使用中文商品名：移除中/英文括号及其中说明，移除 1/144、1/100、1/60 等比例词，压缩空白
 * - 若原始名称含端盒/整盒/整端语义且清洗后丢失，则末尾追加「端盒」
 * - 仅当清洗后为空时回退 modelCode
 */
function stripPairedParentheses(text) {
  let result = text;
  let prev;
  do {
    prev = result;
    result = result.replace(/（[^（）]*）/g, ' ').replace(/\([^()]*\)/g, ' ');
  } while (result !== prev);
  return result;
}

export function buildSearchKeyword(item) {
  const rawName = typeof item?.name === 'string' ? item.name.trim() : '';
  const isBoxSet = BOX_SET_KEYWORD_REGEX.test(rawName);
  const cleanedName = rawName
    ? stripPairedParentheses(rawName).replace(SCALE_TOKEN_REGEX, ' ').replace(/\s+/g, ' ').trim()
    : '';
  const keywordFromName =
    cleanedName && isBoxSet && !BOX_SET_KEYWORD_REGEX.test(cleanedName)
      ? `${cleanedName} 端盒`
      : cleanedName;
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
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`参数 ${label} 必须为 ${min} 到 ${max} 之间的整数，收到: ${raw}`);
  }
  return parsed;
}

function parseArgs(argv) {
  const options = {
    apply: false,
    limit: DEFAULT_LIMIT,
    delay: DEFAULT_DELAY_MS,
    apiUrl: DEFAULT_API_URL,
    keyword: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--apply') {
      options.apply = true;
    } else if (token === '--limit' && argv[i + 1]) {
      options.limit = parseBoundedInt(argv[++i], 1, 50, '--limit');
    } else if (token.startsWith('--limit=')) {
      options.limit = parseBoundedInt(token.slice('--limit='.length), 1, 50, '--limit');
    } else if (token === '--delay' && argv[i + 1]) {
      options.delay = parseBoundedInt(argv[++i], 0, 60_000, '--delay');
    } else if (token.startsWith('--delay=')) {
      options.delay = parseBoundedInt(token.slice('--delay='.length), 0, 60_000, '--delay');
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
  return options;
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

async function fetchAllProducts(apiUrl) {
  const allItems = [];
  const seenIds = new Set();
  let page = 1;

  while (page <= MAX_PRODUCTS_PAGES) {
    const url = `${apiUrl}/products?page=${page}&pageSize=${PRODUCTS_PAGE_SIZE}`;
    const data = await fetchJson(url, { method: 'GET' });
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

async function discoverKeyword(apiUrl, adminToken, keyword, limit, apply) {
  const headers = {
    'content-type': 'application/json',
    ...(adminToken ? { 'x-admin-token': adminToken } : {}),
  };
  return fetchJson(`${apiUrl}/matching/discover`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      keyword,
      limitPerPlatform: limit,
      dryRun: !apply,
    }),
  });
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
 * 基于单次拉取的标准商品快照构建去重后的检索目标列表：
 * - 同一检索关键词仅对应唯一 1 个有效 productId 时，标记 targetProductId
 * - 同一检索关键词碰撞多个商品（含缺 id 商品）或缺少有效 id 时，targetProductId 置 null 以防误归属
 */
export function buildCatalogTargets(products) {
  if (!Array.isArray(products) || products.length === 0) {
    return [];
  }

  const groups = new Map();
  for (const item of products) {
    const keyword = buildSearchKeyword(item);
    const dedupeKey = normalizeLookupText(keyword);
    if (!keyword || !dedupeKey) {
      continue;
    }

    let group = groups.get(dedupeKey);
    if (!group) {
      group = {
        firstName:
          typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : '(未命名商品)',
        keyword,
        distinctIds: new Set(),
        missingIdCount: 0,
      };
      groups.set(dedupeKey, group);
    }

    const id = normalizeProductId(item?.id);
    if (id) {
      group.distinctIds.add(id);
    } else {
      group.missingIdCount += 1;
    }
  }

  const targets = [];
  for (const group of groups.values()) {
    const totalDistinctProducts = group.distinctIds.size + group.missingIdCount;
    if (totalDistinctProducts === 1 && group.distinctIds.size === 1) {
      targets.push({
        name: group.firstName,
        keyword: group.keyword,
        targetProductId: [...group.distinctIds][0],
        targetStatus: 'unique',
      });
    } else if (totalDistinctProducts > 1) {
      targets.push({
        name: `${group.firstName} (同关键词${totalDistinctProducts}款商品)`,
        keyword: group.keyword,
        targetProductId: null,
        targetStatus: 'ambiguous_keyword',
      });
    } else {
      targets.push({
        name: group.firstName,
        keyword: group.keyword,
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

export function formatDiscoverRow(target, breakdown) {
  const targetCol = breakdown.targetResolved ? String(breakdown.targetMatched) : 'unknown';
  const crossCol = breakdown.targetResolved ? String(breakdown.crossMatched) : 'unknown';
  return `${target.name} | ${target.keyword} | ${breakdown.input} | ${breakdown.matched} | ${targetCol} | ${crossCol} | ${breakdown.persisted} | ${breakdown.coversUpdated}`;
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
  const sleepFn = deps.sleep ?? sleep;
  const log = deps.log ?? console.log;
  const warn = deps.warn ?? console.warn;
  const logError = deps.error ?? console.error;
  const adminToken = deps.adminToken ?? loadAdminTokenFromEnv();
  const modeLabel = options.apply ? 'APPLY' : 'DRY-RUN';

  log(
    `[db:discover] 启动模式=${modeLabel} apiUrl=${options.apiUrl} limit=${options.limit} delay=${options.delay}ms`,
  );

  let targets;
  if (options.keyword) {
    const keyword = options.keyword.slice(0, MAX_KEYWORD_LENGTH).trim();
    if (!keyword) {
      log('[db:discover] 未找到可检索的商品或关键词');
      return { targets: [], totals: null };
    }

    let resolved;
    try {
      const products = await fetchProducts(options.apiUrl);
      resolved = resolveTargetProduct(keyword, products);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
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
  } else {
    const products = await fetchProducts(options.apiUrl);
    targets = buildCatalogTargets(products);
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
  };

  for (const target of targets) {
    if (normalizeProductId(target.targetProductId)) {
      totals.resolvedTargets += 1;
    } else {
      totals.unresolvedTargets += 1;
    }
  }

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    try {
      const report = await discoverFn(
        options.apiUrl,
        adminToken,
        target.keyword,
        options.limit,
        options.apply,
      );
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

      log(formatDiscoverRow(target, breakdown));
    } catch (error) {
      totals.failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      logError(`${target.name} | ${target.keyword} | ERROR: ${message}`);
    }

    if (options.delay > 0 && i < targets.length - 1) {
      await sleepFn(options.delay);
    }
  }

  log(formatDiscoverSummary(totals, modeLabel));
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
    console.error(
      '[db:discover] 执行失败:',
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  });
}
