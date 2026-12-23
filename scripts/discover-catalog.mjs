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

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const adminToken = loadAdminTokenFromEnv();
  const modeLabel = options.apply ? 'APPLY' : 'DRY-RUN';

  console.log(
    `[db:discover] 启动模式=${modeLabel} apiUrl=${options.apiUrl} limit=${options.limit} delay=${options.delay}ms`,
  );

  let targets;
  if (options.keyword) {
    targets = [{ name: options.keyword, keyword: options.keyword.slice(0, MAX_KEYWORD_LENGTH) }];
  } else {
    const products = await fetchAllProducts(options.apiUrl);
    const seenKeywords = new Set();
    targets = [];
    for (const item of products) {
      const keyword = buildSearchKeyword(item);
      const dedupeKey = keyword.toLowerCase();
      if (!keyword || seenKeywords.has(dedupeKey)) {
        continue;
      }
      seenKeywords.add(dedupeKey);
      targets.push({
        name: item?.name ?? '(未命名商品)',
        keyword,
      });
    }
  }

  if (targets.length === 0) {
    console.log('[db:discover] 未找到可检索的商品或关键词');
    return;
  }

  console.log('name | keyword | input | matched | persisted | coversUpdated');

  let totalInput = 0;
  let totalMatched = 0;
  let totalPersisted = 0;
  let totalCoversUpdated = 0;
  let failedCount = 0;

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    try {
      const report = await discoverKeyword(
        options.apiUrl,
        adminToken,
        target.keyword,
        options.limit,
        options.apply,
      );
      const input = Number(report?.totalInput ?? 0);
      const matched = Array.isArray(report?.matched) ? report.matched.length : 0;
      const persisted = Number(report?.persistedCount ?? 0);
      const coversUpdated = Number(report?.coversUpdated ?? 0);

      totalInput += input;
      totalMatched += matched;
      totalPersisted += persisted;
      totalCoversUpdated += coversUpdated;

      console.log(
        `${target.name} | ${target.keyword} | ${input} | ${matched} | ${persisted} | ${coversUpdated}`,
      );
    } catch (error) {
      failedCount += 1;
      const message = error instanceof Error ? error.message : String(error);
      console.error(`${target.name} | ${target.keyword} | ERROR: ${message}`);
    }

    if (options.delay > 0 && i < targets.length - 1) {
      await sleep(options.delay);
    }
  }

  console.log(
    `[db:discover] 总计 (${modeLabel}) targets=${targets.length} failed=${failedCount} input=${totalInput} matched=${totalMatched} persisted=${totalPersisted} coversUpdated=${totalCoversUpdated}`,
  );
  if (!options.apply) {
    console.log('[db:discover] 当前为 dry-run 演练模式，未写入数据库；如需实际落库请追加 --apply');
  }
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
