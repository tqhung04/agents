import { execFile, spawn } from 'node:child_process';
import { stat, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const home = process.env.CODEX_HOME || join(homedir(), '.codex');
export const model = process.env.TOMO_CODEX_MODEL?.trim() || '';
export const reasoningEffort = process.env.TOMO_CODEX_REASONING_EFFORT?.trim() || 'low';
const loginHelp = 'Hãy đăng nhập Codex trong container bằng ChatGPT hoặc API key.';
let verifiedScope = '';
let rejectedScope = '';

export function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

export async function credentials() {
  let scope;
  try {
    // Only inspect file metadata. Codex itself reads and refreshes credentials.
    const file = await stat(join(home, 'auth.json'), { bigint: true });
    scope = [file.dev, file.ino, file.ctimeNs].join('-');
    if (rejectedScope === scope) return { state: 'rejected' };
    await exec('codex', ['login', 'status'], { timeout: 6000, maxBuffer: 8192 });
  } catch (error) {
    if (error.code === 'ENOENT' && !error.path?.endsWith('auth.json')) return { state: 'unavailable' };
    if (error.code === 'ENOENT' || error.code === 1) return { state: 'missing' };
    return { state: 'unavailable' };
  }
  return { state: 'configured', scope };
}

export async function requireCredentials() {
  const auth = await credentials();
  if (auth.state === 'configured') return auth;
  if (auth.state === 'unavailable') throw fail(503, 'Chưa kết nối được với Codex CLI trong container.');
  throw fail(
    401,
    (auth.state === 'rejected' ? 'OpenAI đã từ chối thông tin đăng nhập. ' : '') + loginHelp,
  );
}

export const canUseCache = (scope) => scope === verifiedScope;

function providerError(error) {
  // Classify locally. Upstream messages can contain prompt text or fragments of credentials.
  const detail = JSON.stringify(error ?? {});
  if (/unauthorized|incorrect.api.key|invalid.api.key|invalid_grant|token.expired|\b401\b/i.test(detail))
    return fail(401, 'OpenAI từ chối thông tin đăng nhập. ' + loginHelp);
  if (/rateLimit|usageLimit|quota|\b429\b/i.test(detail))
    return fail(429, 'Tài khoản đã chạm giới hạn sử dụng của OpenAI. Kiểm tra hạn mức rồi thử lại.');
  if (/contextWindowExceeded|context_length_exceeded/i.test(detail))
    return fail(413, 'Các tin đã chọn vượt giới hạn ngữ cảnh của model. Hãy giảm số tin ở “Chọn nguồn”.');
  if (/reasoning[._ -]effort/i.test(detail) && /invalid|unsupported|not supported/i.test(detail))
    return fail(
      422,
      'Model không hỗ trợ mức reasoning đã chọn. Hãy kiểm tra TOMO_CODEX_REASONING_EFFORT trong .env.',
    );
  if (/modelNotFound|model_not_found|unsupported.model|\b403\b/i.test(detail))
    return fail(
      403,
      'Tài khoản chưa có quyền dùng model đã chọn. Kiểm tra quyền truy cập hoặc TOMO_CODEX_MODEL.',
    );
  return fail(
    502,
    'Codex chưa trả về kết quả. Kiểm tra kết nối tới OpenAI và cấu hình model rồi thử lại.',
  );
}

const disabledFeatures = [
  'shell_tool',
  'unified_exec',
  'code_mode',
  'apps',
  'plugins',
  'browser_use',
  'computer_use',
  'image_generation',
  'multi_agent',
  'hooks',
  'goals',
  'tool_search',
  'default_mode_request_user_input',
];
const args = [
  'app-server',
  '--listen',
  'stdio://',
  '-c',
  'skills.bundled.enabled=false',
  '-c',
  'skills.include_instructions=false',
  '-c',
  'project_doc_max_bytes=0',
  '-c',
  'analytics.enabled=false',
  '-c',
  'tools.experimental_request_user_input.enabled=false',
  '-c',
  'feedback.enabled=false',
  ...disabledFeatures.flatMap((feature) => ['--disable', feature]),
];

function runTurn(cwd, instructions, input, schema, searchWeb) {
  return new Promise((resolve, reject) => {
    const sessionArgs = [
      ...args,
      '-c',
      searchWeb ? 'web_search="live"' : 'web_search="disabled"',
      ...(searchWeb ? ['-c', 'tools.web_search.context_size="low"'] : []),
      '-c',
      'sqlite_home=' + JSON.stringify(cwd),
      '-c',
      'log_dir=' + JSON.stringify(cwd),
      '-c',
      'history.persistence="none"',
    ];
    const proc = spawn('codex', sessionArgs, { cwd, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let finished = false,
      threadId,
      turnId,
      lastText = '',
      usedModel;
    let usage = {},
      lastError;
    const webUrls = new Set();
    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      proc.stdin.end();
      if (proc.pid) {
        try {
          process.kill(-proc.pid, 'SIGKILL');
        } catch (e) {
          if (e.code !== 'ESRCH') proc.kill();
        }
      }
      if (error) reject(error);
      else resolve(value);
    };
    const send = (msg) => proc.stdin.write(JSON.stringify(msg) + '\n');
    const timer = setTimeout(() => finish(fail(504, 'Codex phản hồi quá lâu. Hãy thử lại.')), 120000);
    proc.on('error', () => finish(fail(503, 'Không khởi chạy được Codex CLI.')));
    proc.on('close', () => finish(providerError(lastError)));
    proc.stdin.on('error', () => finish(providerError(lastError)));
    const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (finished) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return finish(providerError());
      }
      if (msg.error) return finish(providerError(msg.error));
      // The host provides no tools and never approves server-initiated requests.
      if (msg.method && msg.id != null)
        return finish(fail(502, 'Codex yêu cầu thao tác ngoài phạm vi phân tích.'));
      const { result, params, method } = msg;
      if (msg.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/read', params: { refreshToken: false } });
      } else if (msg.id === 2) {
        if (!['apiKey', 'chatgpt'].includes(result?.account?.type)) return finish(fail(401, loginHelp));
        send({
          id: 3,
          method: 'thread/start',
          params: {
            ephemeral: true,
            environments: [],
            dynamicTools: [],
            selectedCapabilityRoots: [],
            cwd,
            sandbox: 'read-only',
            approvalPolicy: 'never',
            modelProvider: 'openai',
            ...(model ? { model } : {}),
            baseInstructions: instructions,
          },
        });
      } else if (msg.id === 3) {
        threadId = result?.thread?.id;
        usedModel = result?.model;
        if (!threadId || !usedModel) return finish(providerError());
        send({
          id: 4,
          method: 'turn/start',
          params: {
            threadId,
            environments: [],
            effort: reasoningEffort,
            outputSchema: schema,
            input: [{ type: 'text', text: input, text_elements: [] }],
          },
        });
      } else if (msg.id === 4) {
        turnId = result?.turn?.id;
      } else if (threadId && params?.threadId === threadId) {
        if (turnId && params.turnId && params.turnId !== turnId) return;
        if (searchWeb && method === 'item/completed' && params.item?.type === 'webSearch') {
          const { action, results } = params.item;
          if (action?.type === 'openPage' || action?.type === 'findInPage') webUrls.add(action.url);
          const collect = (node) => {
            if (!node || typeof node !== 'object') return;
            if (typeof node.url === 'string') webUrls.add(node.url);
            for (const value of Object.values(node)) collect(value);
          };
          collect(results);
        }
        if (
          method === 'item/completed' &&
          params.item?.type === 'agentMessage' &&
          params.item.phase !== 'commentary'
        )
          lastText = params.item.text;
        if (method === 'thread/tokenUsage/updated') usage = params.tokenUsage?.total || {};
        if (method === 'model/rerouted' && params.toModel) usedModel = params.toModel;
        if (method === 'error') {
          lastError = params.error;
          if (!params.willRetry) return finish(providerError(lastError));
        }
        if (method === 'turn/completed') {
          if (params.turn.status !== 'completed' || !lastText)
            return finish(providerError(params.turn.error || lastError));
          finish(null, {
            content: lastText,
            model: usedModel,
            inputTokens: usage.inputTokens || 0,
            outputTokens: usage.outputTokens || 0,
            webUrls: [...webUrls],
          });
        }
      }
    });
    send({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'tomo', title: 'Tomo', version: '1.0' },
        capabilities: { experimentalApi: true },
      },
    });
  });
}

export async function generate({ instructions, input, schema, scope, searchWeb = false }) {
  const cwd = await mkdtemp(join(tmpdir(), 'tomo-'));
  try {
    const response = await runTurn(cwd, instructions, input, schema, searchWeb);
    verifiedScope = scope;
    return response;
  } catch (err) {
    verifiedScope = '';
    if (err.status === 401) rejectedScope = scope;
    throw err;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
