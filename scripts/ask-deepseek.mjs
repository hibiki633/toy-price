import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * 从项目根目录 .env 加载环境变量（不覆盖已有 process.env）
 */
function loadDotEnv(envPath = resolve(process.cwd(), '.env')) {
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function parseArgs(argv) {
  const args = {
    prompt: '',
    system: '你是 toy-price 项目的架构评审与边界条件审查专家，请使用简洁的简体中文输出结构化建议。',
    model: '',
    out: '',
    files: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--prompt' && argv[i + 1]) {
      args.prompt = argv[++i];
    } else if (token === '--system' && argv[i + 1]) {
      args.system = argv[++i];
    } else if (token === '--model' && argv[i + 1]) {
      args.model = argv[++i];
    } else if (token === '--out' && argv[i + 1]) {
      args.out = argv[++i];
    } else if (token === '--file' && argv[i + 1]) {
      args.files.push(argv[++i]);
    } else if (!token.startsWith('--') && !args.prompt) {
      args.prompt = token;
    }
  }

  return args;
}

async function main() {
  loadDotEnv();
  const args = parseArgs(process.argv.slice(2));
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  const baseUrl = (process.env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com').replace(
    /\/+$/,
    '',
  );
  const model = args.model || process.env.DEEPSEEK_MODEL?.trim() || 'deepseek-chat';

  if (!apiKey) {
    console.error('缺少 DEEPSEEK_API_KEY，请先在项目根目录 .env 中填入 DEEPSEEK_API_KEY=sk-...');
    process.exit(1);
  }

  if (!args.prompt.trim()) {
    console.error(
      '用法: node scripts/ask-deepseek.mjs --prompt "你的问题" [--file path] [--model deepseek-chat|deepseek-reasoner] [--out path]',
    );
    process.exit(1);
  }

  let userContent = args.prompt.trim();
  for (const filePath of args.files) {
    const absPath = resolve(process.cwd(), filePath);
    if (!existsSync(absPath)) {
      console.error(`找不到上下文文件: ${filePath}`);
      process.exit(1);
    }
    const text = readFileSync(absPath, 'utf8');
    userContent += `\n\n---\n文件: ${filePath}\n\`\`\`\n${text}\n\`\`\``;
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: args.system },
        { role: 'user', content: userContent },
      ],
      stream: false,
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    console.error(`DeepSeek API 请求失败: HTTP ${response.status} ${errorText}`);
    process.exit(1);
  }

  const data = await response.json();
  const reply = data?.choices?.[0]?.message?.content;
  if (typeof reply !== 'string' || !reply.trim()) {
    console.error('DeepSeek 返回内容为空');
    process.exit(1);
  }

  if (args.out) {
    const outPath = resolve(process.cwd(), args.out);
    writeFileSync(outPath, `${reply.trim()}\n`, 'utf8');
    console.log(`已将 DeepSeek 回复写入: ${args.out}`);
    return;
  }

  console.log(reply.trim());
}

main().catch((error) => {
  console.error(`调用 DeepSeek 异常: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
