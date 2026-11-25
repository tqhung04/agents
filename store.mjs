import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fail } from './codex.mjs';

const directory = resolve(process.env.DATA_DIR || './data');
mkdirSync(directory, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(resolve(directory, 'tomo.sqlite'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
db.exec(
  [
    'CREATE TABLE IF NOT EXISTS threads (id INTEGER PRIMARY KEY, title TEXT NOT NULL, request_id TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL)',
    "CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE, parent_id INTEGER REFERENCES messages(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('incoming','note','sent')), body TEXT NOT NULL, sent_at TEXT, created_at TEXT NOT NULL, request_id TEXT NOT NULL, UNIQUE(thread_id,request_id))",
    'CREATE INDEX IF NOT EXISTS message_thread ON messages(thread_id,id)',
    'CREATE TABLE IF NOT EXISTS analyses (id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE, target_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL, preference TEXT NOT NULL, sources TEXT NOT NULL, revision INTEGER NOT NULL, result TEXT NOT NULL, model TEXT NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, created_at TEXT NOT NULL, UNIQUE(thread_id,fingerprint))',
    'CREATE INDEX IF NOT EXISTS analysis_thread ON analyses(thread_id,revision,id)',
    'CREATE TABLE IF NOT EXISTS analysis_research (analysis_id INTEGER PRIMARY KEY REFERENCES analyses(id) ON DELETE CASCADE, result TEXT NOT NULL)',
  ].join(';\n'),
);
const now = () => new Date().toISOString();
const one = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);

db.exec('BEGIN IMMEDIATE');
try {
  if (!one("SELECT 1 FROM pragma_table_info('threads') WHERE name='status'")) {
    db.exec("ALTER TABLE threads ADD COLUMN status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed'))");
  }
  db.exec('COMMIT');
} catch (err) {
  if (db.isTransaction) db.exec('ROLLBACK');
  throw err;
}

function validatedMessage(data) {
  const body = data.body;
  if (typeof body !== 'string' || body.length === 0) throw fail(400, 'Hãy nhập nội dung tin nhắn.');
  if (typeof data.request_id !== 'string' || !/^[\w-]{8,80}$/.test(data.request_id))
    throw fail(400, 'Thiếu mã yêu cầu hợp lệ.');
  if (
    data.sent_at != null &&
    (typeof data.sent_at !== 'string' ||
      !/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(data.sent_at) ||
      !Number.isFinite(Date.parse(data.sent_at)))
  )
    throw fail(400, 'Thời điểm gửi không hợp lệ.');
  return { body, sentAt: data.sent_at || null };
}
function unpack(row) {
  if (!row) return null;
  const research = one('SELECT result FROM analysis_research WHERE analysis_id=?', row.id);
  return { ...row, result: JSON.parse(row.result), sources: JSON.parse(row.sources), research: research ? JSON.parse(research.result) : null };
}
export function getAnalysis(threadId, analysisId) {
  const analysis = unpack(one('SELECT * FROM analyses WHERE thread_id=? AND id=?', threadId, analysisId));
  if (!analysis) throw fail(404, 'Không tìm thấy lần phân tích trong hội thoại.');
  return analysis;
}
export function saveResearch(analysisId, result) {
  run('INSERT INTO analysis_research(analysis_id,result) VALUES(?,?) ON CONFLICT(analysis_id) DO UPDATE SET result=excluded.result',
    analysisId, JSON.stringify(result));
}
export function getThread(id) {
  const thread = one('SELECT id,title,status,created_at FROM threads WHERE id=?', id);
  if (!thread) throw fail(404, 'Không tìm thấy trao đổi.');
  return thread;
}
export function detail(id) {
  return {
    ...getThread(id),
    messages: all(
      'SELECT id,parent_id,kind,body,sent_at,created_at FROM messages WHERE thread_id=? ORDER BY id',
      id,
    ),
    analysis: unpack(
      one('SELECT * FROM analyses WHERE thread_id=? ORDER BY revision DESC,id DESC LIMIT 1', id),
    ),
  };
}
export function addThread(data) {
  const { body, sentAt } = validatedMessage(data);
  const existing = one('SELECT id FROM threads WHERE request_id=?', data.request_id);
  if (existing) return detail(existing.id);
  const title =
    (typeof data.title === 'string' && data.title.trim()) ||
    body.trim().replace(/\s+/g, ' ') ||
    'Trao đổi';
  db.exec('BEGIN IMMEDIATE');
  try {
    const stamp = now();
    const id = Number(
      run(
        'INSERT INTO threads(title,request_id,created_at) VALUES(?,?,?)',
        [...title].slice(0, 100).join(''),
        data.request_id,
        stamp,
      ).lastInsertRowid,
    );
    run(
      'INSERT INTO messages(thread_id,kind,body,sent_at,created_at,request_id) VALUES(?,?,?,?,?,?)',
      id,
      'incoming',
      body,
      sentAt,
      stamp,
      data.request_id,
    );
    db.exec('COMMIT');
    return detail(id);
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}

export function addMessage(thread, data) {
  const id = thread.id;
  const { body, sentAt } = validatedMessage(data);
  if (!['incoming', 'sent'].includes(data.kind) || !thread.messages.some((m) => m.id === data.parent_id))
    throw fail(400, 'Loại tin hoặc tin liên quan không hợp lệ.');
  run(
    'INSERT INTO messages(thread_id,parent_id,kind,body,sent_at,created_at,request_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT(thread_id,request_id) DO NOTHING',
    id,
    data.parent_id,
    data.kind,
    body,
    sentAt,
    now(),
    data.request_id,
  );
  const saved = one('SELECT id FROM messages WHERE thread_id=? AND request_id=?', id, data.request_id);
  return { ...detail(id), saved_id: saved.id };
}

export function listThreads() {
  return all(
    'SELECT t.id,t.title,t.status,count(m.id) AS count,max(m.created_at) AS updated_at FROM threads t JOIN messages m ON m.thread_id=t.id GROUP BY t.id ORDER BY max(m.id) DESC',
  );
}

export function setThreadStatus(id, status) {
  if (status !== 'open' && status !== 'closed') throw fail(400, 'Trạng thái hội thoại không hợp lệ.');
  const thread = one('UPDATE threads SET status=? WHERE id=? RETURNING id,status', status, id);
  if (!thread) throw fail(404, 'Không tìm thấy trao đổi.');
  return thread;
}

export function cachedAnalysis(threadId, fingerprint) {
  return unpack(
    one('SELECT * FROM analyses WHERE thread_id=? AND fingerprint=?', threadId, fingerprint),
  );
}

export function saveAnalysis(
  thread,
  target,
  records,
  fingerprint,
  { title, result, model, inputTokens, outputTokens },
) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const updated = run('UPDATE threads SET title=? WHERE id=?', title, thread.id);
    if (!updated.changes) throw fail(404, 'Trao đổi đã được xóa.');
    run(
      'INSERT INTO analyses(thread_id,target_id,fingerprint,preference,sources,revision,result,model,input_tokens,output_tokens,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(thread_id,fingerprint) DO UPDATE SET result=excluded.result, model=excluded.model, input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens, created_at=excluded.created_at',
      thread.id,
      target.id,
      fingerprint,
      'auto',
      JSON.stringify(records.map((m) => m.id)),
      thread.messages.at(-1).id,
      JSON.stringify(result),
      model,
      inputTokens,
      outputTokens,
      now(),
    );
    const saved = cachedAnalysis(thread.id, fingerprint);
    db.exec('COMMIT');
    return saved;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}
