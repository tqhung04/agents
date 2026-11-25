import http from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, makeInput } from './agent.mjs';
import { publicTopic, researchConfig, researchTools } from './research.mjs';
import { createLive } from './live.mjs';
import { credentials, requireCredentials, canUseCache, fail } from './codex.mjs';
import { listThreads, getThread, detail, addThread, addMessage, setThreadStatus, cachedAnalysis, saveAnalysis, getAnalysis, saveResearch, importChatwork, chatworkRooms } from './store.mjs';

const allowedHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const staticFiles = new Map([
  ['/', 'index.html'],
  ['/app.js', 'app.js'],
  ['/style.css', 'style.css'],
]);
const mime = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
};
const inflight = new Map();
const chatworkLive = createLive(chatworkRooms);
const publicRoot = fileURLToPath(new URL('./public/', import.meta.url));

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
async function requestData(req, maxBytes = 64000) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw fail(415, 'Ứng dụng yêu cầu nội dung JSON.');
  const origin = req.headers.origin;
  if (
    (origin && origin !== 'http://' + req.headers.host) ||
    req.headers['sec-fetch-site'] === 'cross-site'
  )
    throw fail(403, 'Nguồn yêu cầu không hợp lệ.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw fail(413, 'Nội dung yêu cầu quá dài.');
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw fail(400, 'JSON không hợp lệ.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail(400, 'Dữ liệu không hợp lệ.');
  return data;
}
async function analyzeThread(thread, data) {
  const target = thread.messages.find((m) => m.id === data.target_id && m.kind === 'incoming');
  if (!target) throw fail(400, 'Hãy chọn một tin nhận được để phân tích.');
  const { scope } = await requireCredentials();
  const ids = data.source_ids;
  if (!Array.isArray(ids) || !ids.includes(target.id) || new Set(ids).size !== ids.length)
    throw fail(400, 'Danh sách nguồn phải có tin đang phân tích.');
  const selected = new Set(ids);
  const records = thread.messages.filter((m) => selected.has(m.id));
  if (records.length !== ids.length) throw fail(400, 'Nguồn phải thuộc cùng trao đổi.');
  const input = makeInput(records, target.id);
  const cached = canUseCache(scope) && cachedAnalysis(thread.id, input.key);
  if (cached) return { analysis: cached, title: getThread(thread.id).title, cached: true };
  return runOnce(scope + ':' + input.key, async () => {
    const completion = await analyze(input, scope);
    const analysis = saveAnalysis(thread, target, records, input.key, completion);
    return { analysis, title: completion.title, cached: false };
  });
}
async function researchThread(threadId, data) {
  const topic = publicTopic(data.topic);
  if (!topic) throw fail(400, 'Nhập chủ đề công khai dài 3–180 ký tự, bỏ liên kết, email và mã ticket.');
  if (!Number.isSafeInteger(data.analysis_id)) throw fail(400, 'Hãy chọn một lần phân tích.');
  const analysis = getAnalysis(threadId, data.analysis_id);
  if (!['discussion', 'fyi'].includes(analysis.result.intent)) throw fail(400, 'Tra cứu dành cho tin chia sẻ và thảo luận.');
  const { scope } = await requireCredentials();
  const previous = analysis.research;
  if (canUseCache(scope) && previous?.options.length && previous.config === researchConfig && previous.topic === topic &&
      Date.now() - Date.parse(previous.checkedAt) < 86400000) return { research: previous, cached: true };
  return runOnce(JSON.stringify([scope, analysis.id, topic]), async () => {
    const research = await researchTools(topic, scope);
    saveResearch(analysis.id, research);
    return { research, cached: false };
  });
}
async function runOnce(requestKey, task) {
  if (inflight.has(requestKey)) return inflight.get(requestKey);
  if (inflight.size) throw fail(429, 'AI đang xử lý yêu cầu khác. Vui lòng thử lại khi hoàn tất.');
  const work = task();
  inflight.set(requestKey, work);
  try {
    return await work;
  } finally {
    inflight.delete(requestKey);
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    if (!allowedHost.test(req.headers.host || ''))
      throw fail(403, 'Chỉ truy cập bằng địa chỉ localhost.');
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET') {
      if (path === '/favicon.ico') return res.writeHead(204).end();
      if (staticFiles.has(path)) {
        const file = staticFiles.get(path);
        let body;
        try {
          body = readFileSync(resolve(publicRoot, file));
        } catch (err) {
          if (err.code === 'ENOENT') throw fail(404, 'Không tìm thấy tệp giao diện.');
          throw err;
        }
        res.writeHead(200, { 'Content-Type': mime[file.split('.').at(-1)] });
        return res.end(body);
      }
      if (path === '/health') return json(res, 200, { ok: true });
      if (path === '/api/status') return json(res, 200, { state: (await credentials()).state });
      if (path === '/api/threads') return json(res, 200, listThreads());
      if (path === '/api/import/chatwork/settings') return json(res, 200, { rooms: [...chatworkRooms] });
      if (path === '/api/chatwork/live') return json(res, 200, chatworkLive.status());
    }
    if (req.method === 'POST' && path === '/api/chatwork/live') return json(res, 200, chatworkLive.toggle((await requestData(req)).enabled));
    if (req.method === 'POST' && path === '/api/chatwork/worker') return json(res, 200, chatworkLive.worker(await requestData(req)));
    if (req.method === 'POST' && path === '/api/import/chatwork') {
      const data = await requestData(req, 512000);
      chatworkLive.requireRun(data.live_run);
      const saved = importChatwork(data);
      return json(res, saved.created ? 201 : 200, saved);
    }
    if (req.method === 'POST' && path === '/api/threads') {
      const data = await requestData(req);
      await requireCredentials();
      return json(res, 201, addThread(data));
    }
    const match = path.match(/^\/api\/threads\/(\d+)(?:\/(messages|analyze|status|research))?$/);
    if (!match) throw fail(404, 'Không tìm thấy.');
    const id = Number(match[1]);
    if (req.method === 'GET' && !match[2]) return json(res, 200, detail(id));
    if (req.method !== 'POST') throw fail(405, 'Phương thức không phù hợp.');
    const data = await requestData(req);
    if (match[2] === 'status') return json(res, 200, setThreadStatus(id, data.status));
    if (match[2] === 'research') return json(res, 200, await researchThread(id, data));
    const thread = detail(id);
    if (match[2] === 'analyze') return json(res, 200, await analyzeThread(thread, data));
    if (match[2] !== 'messages') throw fail(404, 'Không tìm thấy.');
    await requireCredentials();
    return json(res, 201, addMessage(thread, data));
  } catch (err) {
    json(res, err.status || 500, {
      error: err.status ? err.message : 'Ứng dụng gặp lỗi khi xử lý. Hãy thử lại.',
    });
  }
});
const port = Number(process.env.PORT || 8765);
server.listen(port, process.env.BIND || '127.0.0.1', () =>
  console.log('Tomo đang chạy trên cổng ' + server.address().port),
);
