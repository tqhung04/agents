import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, readFile, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

test('conversation context, evidence checks, language selection, cache and persistence', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tomo-test-'));
  await symlink(fileURLToPath(new URL('./fixtures/codex', import.meta.url)), join(dir, 'codex'));
  const fault = (value) => writeFile(join(dir, 'fault'), value);
  const calls = async () =>
    (await readFile(join(dir, 'calls'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  const authFile = join(dir, 'auth.json');
  await fault('');
  let child, base;
  async function start(model = '', effort = '') {
    child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
      env: {
        ...process.env,
        PORT: '0',
        BIND: '127.0.0.1',
        DATA_DIR: dir,
        PATH: dir + ':' + process.env.PATH,
        CODEX_HOME: dir,
        TOMO_CODEX_MODEL: model,
        TOMO_CODEX_REASONING_EFFORT: effort,
        CHATWORK_ROOM_WHITELIST: ' R&D, ビックカメラ案件(社内チャット) ,',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const [data] = await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => {
        throw Error('Server failed to start');
      }),
    ]);
    base = 'http://127.0.0.1:' + String(data).trim().split(' ').at(-1);
  }
  async function stop() {
    if (child && child.exitCode === null) {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
    child = null;
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  await start();
  const post = async (path, body, extra = {}) => {
    const r = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };
  const first = { title: 'Test', body: '今日中に確認できますか。', request_id: 'test-root-1' };
  assert.equal((await (await fetch(base + '/api/status')).json()).state, 'missing');
  assert.equal((await post('/api/threads', first)).status, 401);
  await t.test('Chatwork import works without AI, keeps exact source identity and never reopens duplicates', async () => {
    const item = { room_id: '1024', room_name: 'R&D', message_id: '9007199254740993999', sender: '送信者', body: '一行目\n二行目', kind: 'TO ALL', sent_at: new Date().toISOString() };
    const send = (value) => post('/api/import/chatwork', value);
    assert.equal((await send(item)).status, 409);
    await post('/api/chatwork/live', { enabled:true });
    item.live_run = (await post('/api/chatwork/worker', { id:'00000000-0000-4000-a000-000000000001' })).data.run;
    assert.deepEqual((await (await fetch(base + '/api/import/chatwork/settings')).json()).rooms, ['R&D', 'ビックカメラ案件(社内チャット)']);
    assert.equal((await send({ ...item, room_name: 'R&D 外部' })).status, 403);
    assert.equal((await post('/api/import/chatwork', item, { Origin: 'https://example.invalid' })).status, 403);
    assert.equal((await send({ ...item, kind: 'RE' })).status, 400);
    assert.equal((await send({ ...item, sent_at: new Date(Date.now() - 86400000).toISOString() })).status, 400);
    const results = await Promise.all([send(item), send(item)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 201]);
    const path = '/api/threads/' + results[0].data.thread_id;
    const thread = await (await fetch(base + path)).json();
    assert.deepEqual(thread.chatwork, { room_id: item.room_id, message_id: item.message_id, room_name: item.room_name, sender: item.sender, kind: item.kind });
    assert.equal(thread.messages[0].body, item.body);
    assert.equal(thread.messages[0].sent_at, item.sent_at);
    assert.equal(thread.analysis, null);
    assert.equal((await post(path + '/status', { status: 'closed' })).status, 200);
    assert.equal((await send({ ...item, body: 'Đã sửa' })).data.created, false);
    assert.equal((await (await fetch(base + path)).json()).status, 'closed');
    const other = await send({ ...item, message_id: '9007199254740993998', kind: 'TO' });
    assert.equal(other.status, 201);
    assert.notEqual(other.data.thread_id, thread.id);
    const card = {...item,room_id:null,message_id:null,body:'Tin từ HTML'};
    const anonymous = await send(card);
    assert.equal(anonymous.status,201);
    assert.equal((await send(card)).data.thread_id,anonymous.data.thread_id);
    assert.equal((await send({...card,occurrence:1})).status,201);
    const sourcePath = '/api/threads/' + anonymous.data.thread_id;
    assert.equal((await (await fetch(base+sourcePath)).json()).chatwork.message_id,null);
    await post(sourcePath+'/status',{status:'closed'});
    const withLink = {...card,room_id:'42',message_id:'9007199254740994555'};
    assert.equal((await send(withLink)).data.thread_id,anonymous.data.thread_id);
    const upgraded = await (await fetch(base+sourcePath)).json();
    assert.equal(upgraded.chatwork.message_id,withLink.message_id);
    assert.equal(upgraded.status,'closed');
    assert.equal((await send({...withLink,message_id:'9007199254740994556'})).status,201);
    assert.equal((await send({...withLink,room_id:null,body:'Edited'})).data.thread_id,anonymous.data.thread_id);
    assert.equal((await send({...card,message_id:'fake-id'})).status,400);
    await assert.rejects(readFile(join(dir, 'calls')), { code: 'ENOENT' });
    await post('/api/chatwork/live', { enabled:false });
    assert.equal((await send(item)).status, 409);
  });
  await writeFile(authFile, 'test fixture');
  const { data: a } = await post('/api/threads', first);
  assert.equal(a.status, 'open');
  assert.equal(a.messages.length, 1);
  assert.equal((await post('/api/threads', first)).data.id, a.id);
  const { data: b } = await post('/api/threads', {
    body: 'Bạn kiểm tra giúp mình nhé.',
    request_id: 'test-root-2',
  });
  const path = '/api/threads/' + a.id,
    aid = a.messages[0].id,
    bid = b.messages[0].id;
  const params = { target_id: aid, source_ids: [aid], language: 'auto' };
  const firstRun = await post(path + '/analyze', params);
  assert.equal(firstRun.status, 200);
  assert.equal(firstRun.data.title, 'Yêu cầu kiểm tra');
  const history = await (await fetch(base + '/api/threads')).json();
  assert.equal(history.find((t) => t.id === a.id).title, firstRun.data.title);
  assert.equal(firstRun.data.analysis.result.language, 'ja');
  assert.equal(firstRun.data.analysis.result.reply.text, '確認して、改めてご連絡します。');
  assert.equal((await post(path + '/analyze', params)).data.cached, true);
  const initialCalls = await calls();
  assert.equal(initialCalls.length, 1);
  assert.equal(initialCalls[0].model, null);
  assert.equal(initialCalls[0].effort, 'low');
  const skill = await readFile(
    new URL('../skill/analyze-chatwork-message/SKILL.md', import.meta.url), 'utf8',
  );
  const skillBody = skill.split(/^---\r?$/mu).slice(2).join('---').trim();
  assert.ok(skillBody);
  assert.equal(initialCalls[0].instructions, skillBody);
  assert.equal((await post(path + '/analyze', { ...params, source_ids: [aid, bid] })).status, 400);
  assert.equal((await post(path + '/analyze', { ...params, target_id: bid })).status, 400);
  const add = {
    body: '　今日中に確認して連絡しました。\n\t',
    kind: 'sent',
    parent_id: aid,
    request_id: 'test-sent-1',
  };
  assert.equal((await post(path + '/messages', { ...add, parent_id: bid })).status, 400);
  assert.equal((await post(path + '/messages', add, { Origin: 'https://example.invalid' })).status, 403);
  const { data: updated } = await post(path + '/messages', add);
  assert.equal(updated.messages[1].body, add.body);
  assert.equal((await post(path + '/messages', add)).data.messages.length, 2);
  const sent = updated.messages[1].id;
  const next = await post(path + '/analyze', { ...params, source_ids: [aid, sent] });
  assert.equal(next.data.title, 'Kết quả kiểm tra');
  const previousSources = await post(path + '/analyze', params);
  assert.equal(previousSources.data.cached, true);
  assert.equal(previousSources.data.title, next.data.title);
  assert.equal(next.data.analysis.result.reply.status, 'already_answered');
  assert.equal(next.data.analysis.result.reply.text, '');
  assert.deepEqual(
    (await calls()).at(-1).input.records.map((m) => m.kind),
    ['incoming', 'sent'],
  );
  assert.equal((await calls()).at(-1).input.records[1].body, add.body);
  const viPath = '/api/threads/' + b.id + '/analyze',
    vi = { target_id: bid, source_ids: [bid], language: 'auto' };
  for (const problem of ['source', 'analysis-language', 'draft-language']) {
    await fault(problem);
    assert.equal((await post(viPath, vi)).status, 422, problem);
  }
  assert.equal((await (await fetch(base + '/api/threads/' + b.id)).json()).title, b.title);
  await fault('invented-code');
  const groundedVi = (await post(viPath, vi)).data.analysis.result;
  assert.equal(groundedVi.language, 'vi');
  assert.equal(groundedVi.reply.text, 'Để mình kiểm tra lại thông tin rồi báo bạn nhé.');
  const known = (
    await post('/api/threads', {
      body: 'Mã phiếu là 123456. Bạn xác nhận giúp mình nhé.',
      request_id: 'test-known-code',
    })
  ).data;
  const knownId = known.messages[0].id;
  const knownResult = await post('/api/threads/' + known.id + '/analyze', {
    target_id: knownId,
    source_ids: [knownId],
    language: 'auto',
  });
  assert.equal(knownResult.data.analysis.result.reply.text, 'Mã phiếu của bạn là 123456.');
  await fault('');
  const statusThread = (
    await post('/api/threads', { body: 'テストは完了しましたか？', request_id: 'test-bare-question' })
  ).data;
  const statusId = statusThread.messages[0].id;
  await fault('reversed-request');
  const status = await post('/api/threads/' + statusThread.id + '/analyze', {
    target_id: statusId,
    source_ids: [statusId],
    language: 'auto',
  });
  assert.equal(status.data.analysis.result.reply.text, '確認して、改めてご連絡します。');
  await fault('');
  await stop();
  await start();
  const saved = await (await fetch(base + path)).json();
  assert.equal(saved.title, next.data.title);
  assert.equal(saved.messages.length, 2);
  assert.equal(saved.analysis.result.reply.status, 'already_answered');
  // The first inference after restart revalidates the account before allowing cached reads.
  assert.equal((await post(path + '/analyze', params)).data.cached, false);
  assert.equal(
    (await post(path + '/analyze', { ...params, source_ids: [aid, sent] })).data.cached,
    true,
  );
  assert.equal((await post(path + '/messages', { ...add, kind: 'note' })).status, 400);
  await rm(authFile);
  assert.equal((await post(path + '/analyze', params)).status, 401);
  assert.equal((await (await fetch(base + path)).json()).messages.length, 2);
  await writeFile(authFile, 'different invalid fixture credential');
  await fault('rejected');
  const rejected = await post(path + '/analyze', params);
  assert.equal(rejected.status, 401);
  assert.ok(!rejected.data.error.includes('confidential details'));
  assert.equal((await (await fetch(base + '/api/status')).json()).state, 'rejected');
  await writeFile(authFile, 'replacement fixture credential');
  await fault('');
  const englishThread = (
    await post('/api/threads', { body: 'Can you check the file?', request_id: 'test-english-1' })
  ).data;
  const englishId = englishThread.messages[0].id;
  const english = await post('/api/threads/' + englishThread.id + '/analyze', {
    target_id: englishId,
    source_ids: [englishId],
    language: 'ja',
  });
  assert.equal(english.data.analysis.result.language, 'en');
  assert.match(english.data.analysis.result.reply.text, /I will check/);

  await t.test('FYI accepts Vietnamese multiplier notation only when the complete value is cited', async () => {
    const body = 'Có vẻ dùng miễn phí đến 31/12 (bình thường sẽ tốn 1,5x).';
    const {data:thread} = await post('/api/threads', {body, request_id:'cited-fyi-price'});
    const target = thread.messages[0].id;
    const route = '/api/threads/' + thread.id + '/analyze';
    const analyze = async (claim, quote = body) => {
      const evidence = [{id:target, quote}];
      await fault(JSON.stringify({
        tieu_de_vi:'Chi phí chế độ nhanh', intent:'fyi',
        tom_tat_vi:[{tieng_viet:claim, evidence}], goc_nhin_vi:[],
        viec_can_lam_vi:[], can_lam_ro_vi:[], reply:{language:'vi',status:'not_needed',draft:'',evidence},
      }));
      return post(route, {target_id:target, source_ids:[target]});
    };
    // Exercise rejections before the valid result is cached for this input.
    for (const claim of ['Chi phí là 5x.', 'Chi phí là 1,6 lần.', 'Chi phí là 1,5%.',
      'Miễn phí đến ngày 31 tháng 12 năm 2026.']) assert.equal((await analyze(claim)).status,422,claim);
    assert.equal((await analyze('Chi phí thường là 1,5 lần.', 'miễn phí đến 31/12')).status,422);
    const ok = await analyze('Có vẻ miễn phí đến ngày 31 tháng 12. Chi phí bình thường là 1,5 lần (1.5x).');
    assert.equal(ok.status,200,ok.data.error);
    assert.equal(ok.data.analysis.result.summary[0].evidence[0].quote,body);
    await fault('');
  });

  await t.test('original messages and a ticket reference printed inside a URL', async () => {
    const url = 'https://tracker.example.test/view/OPS-1042#comment-90217';
    const original = '　お疲れ様です。\r\n\r\n\t以下チケットをご確認ください。\r\n' + url + '  \n';
    const created = await post('/api/threads', { body: original, request_id: 'verbatim-ticket' });
    assert.equal(created.status, 201);
    const thread = created.data;
    assert.equal(thread.messages[0].body, original);
    const route = '/api/threads/' + thread.id;
    const target = thread.messages[0].id;
    const related = '\t' + '補足文。'.repeat(1200) + '\r\nCafe\u0301  ';
    const added = await post(route + '/messages', {
      body: related,
      kind: 'incoming',
      parent_id: target,
      request_id: 'verbatim-related',
    });
    assert.equal(added.status, 201);
    assert.equal(added.data.messages[1].body, related);
    const source = [{ id: target, quote: url }];
    const output = {
      tieu_de_vi: 'Kiểm tra ticket OPS-1042',
      intent: 'link_review',
      tom_tat_vi: [{ tieng_viet: 'Người gửi nhờ bạn kiểm tra ticket OPS-1042.', evidence: source }],
      viec_can_lam_vi: [
        { tieng_viet: 'Mở bình luận 90217 trong [ticket](' + url + ').', evidence: source },
      ],
      can_lam_ro_vi: [],
      reply: {
        language: 'ja',
        status: 'suggested',
        draft: '承知しました。確認します。',
        evidence: source,
      },
    };
    const query = { target_id: target, source_ids: [target, added.data.saved_id] };
    // A mistyped ticket or comment number, and a quote attributed to the wrong message, still fail.
    for (const [id, comment, evidence] of [
      ['OPS-104', '90217', source],
      ['OPS-1042', '9021', source],
      ['OPS-1042', '90217', [{ id: added.data.saved_id, quote: url }]],
    ]) {
      await fault(
        JSON.stringify({
          ...output,
          tom_tat_vi: [
            { tieng_viet: 'Kiểm tra ticket ' + id + ' ở bình luận ' + comment + '.', evidence },
          ],
        }),
      );
      assert.equal((await post(route + '/analyze', query)).status, 422);
    }
    await fault(JSON.stringify(output));
    const before = (await calls()).length;
    const analysis = await post(route + '/analyze', query);
    assert.equal(analysis.status, 200, analysis.data.error);
    assert.equal(analysis.data.title, 'Kiểm tra ticket OPS-1042');
    assert.deepEqual(analysis.data.analysis.result.summary[0].evidence, source);
    const logged = await calls();
    assert.equal(logged.length, before + 1);
    assert.deepEqual(
      logged.at(-1).input.records.map((m) => m.body),
      [original, related],
    );
    assert.ok(logged.at(-1).input.records.every((m) => !Object.hasOwn(m, 'excerpts')));
    await fault('');
  });

  await t.test('plain multiline discussions reach Codex verbatim and retain optional suggestions', async () => {
    const topic = 'tính toán 利益 dự kiến cho các dự án khó vl.';
    const body = topic + '\n:(\ntoàn bịa';
    const created = await post('/api/threads', { body, request_id: 'plain-discussion' });
    assert.equal(created.status, 201);
    const target = created.data.messages[0].id;
    const evidence = [{ id: target, quote: topic }];
    const suggestion = 'Có thể đối chiếu chi phí thực tế của dự án tương tự.';
    const draft = 'Hay mình thử lấy một dự án cũ làm mốc cho dễ ước tính?';
    await fault(JSON.stringify({
      tieu_de_vi: ' Ước tính\n lợi nhuận dự án ',
      intent: 'discussion',
      tom_tat_vi: [{ tieng_viet: 'Người gửi thấy khó ước tính lợi nhuận dự án.', evidence }],
      goc_nhin_vi: [{ tieng_viet: 'Cần biết giả định nào làm thay đổi dự báo lợi nhuận.', evidence }],
      viec_can_lam_vi: [{ tieng_viet: suggestion, evidence }],
      can_lam_ro_vi: [],
      reply: { language: 'vi', status: 'suggested', draft, evidence },
    }));
    const route = '/api/threads/' + created.data.id;
    const analyzed = await post(route + '/analyze', { target_id: target, source_ids: [target] });
    assert.equal(analyzed.status, 200, analyzed.data.error);
    const record = (await calls()).at(-1).input.records[0];
    assert.equal(analyzed.data.title, 'Ước tính lợi nhuận dự án');
    assert.deepEqual(record, { id: target, kind: 'incoming', parent_id: null, sent_at: null, body });
    const saved = (await (await fetch(base + route)).json()).analysis.result;
    assert.ok(!Object.hasOwn(saved, 'chatwork'));
    assert.equal(saved.language, 'vi');
    assert.equal(saved.intent, 'discussion');
    assert.equal(saved.reply.text, draft);
    assert.deepEqual(saved.steps, [{ text: suggestion, evidence }]);
    assert.equal(saved.insights[0].text, 'Cần biết giả định nào làm thay đổi dự báo lợi nhuận.');
    assert.ok(!Object.hasOwn(saved, 'researchTopic'));
    await fault('');
  });

  await t.test('FYI keeps practical options without a reply and has no web research action', async () => {
    const body = 'Có vẻ xử lý CSV trên máy sẽ nhanh hơn. Nội bộ ABC-8976.';
    const created = (await post('/api/threads', { body, request_id: 'fyi-research' })).data;
    const target = created.messages[0].id;
    const route = '/api/threads/' + created.id;
    const evidence = [{ id: target, quote: 'Có vẻ xử lý CSV trên máy sẽ nhanh hơn.' }];
    const topic = 'đọc tệp CSV trên máy';
    const insight = 'Tốc độ vẫn là giả thuyết cần thử với dữ liệu đại diện.';
    await fault(JSON.stringify({
      tieu_de_vi: 'Xử lý CSV trên máy', intent: 'fyi',
      tom_tat_vi: [{ tieng_viet: 'Người gửi gợi ý xử lý tệp trên máy.', evidence }],
      goc_nhin_vi: [{ tieng_viet: insight, evidence }],
      viec_can_lam_vi: [{ tieng_viet: 'Chạy cùng một tệp rồi so thời gian và số dòng.', evidence }],
      can_lam_ro_vi: [], reply: { language: 'vi', status: 'not_needed', draft: '', evidence },
    }));
    const run = await post(route + '/analyze', { target_id: target, source_ids: [target] });
    assert.equal(run.status, 200);
    const analysis = run.data.analysis;
    assert.equal(analysis.result.insights[0].text, insight);
    assert.equal(analysis.result.reply.status, 'not_needed');
    assert.equal(analysis.result.steps.length, 1);
    assert.ok(!Object.hasOwn(analysis,'research'));
    const count = (await calls()).length;
    assert.equal((await post(route + '/research', {analysis_id:analysis.id, topic})).status, 404);
    assert.equal((await calls()).length, count);
    await fault('');
  });

  for (const [model, effort] of [
    ['model-a', 'low'],
    ['model-a', 'high'],
    ['model-b', 'high'],
  ]) {
    await stop();
    await start(model, effort);
    // Authenticate this session on a different input before testing the persistent cache.
    assert.equal((await post(viPath, vi)).status, 200);
    const run = await post(path + '/analyze', params);
    assert.equal(run.data.cached, false);
    assert.equal(run.data.analysis.model, model);
    const lastCall = (await calls()).at(-1);
    assert.equal(lastCall.model, model);
    assert.equal(lastCall.effort, effort);
    assert.equal((await post(path + '/analyze', params)).data.cached, true);
  }

  await t.test('existing history migrates to open and closing or reopening survives restart', async () => {
    // Recreate the previous schema with the real threads, messages and analyses from this fixture.
    await stop();
    const legacy = new DatabaseSync(join(dir, 'tomo.sqlite'));
    let oldCard;
    try {
      legacy.exec('ALTER TABLE threads DROP COLUMN status');
      const cols = 'room_id,message_id,thread_id,room_name,sender,kind';
      legacy.exec(`CREATE TABLE legacy_sources (room_id TEXT NOT NULL,message_id TEXT NOT NULL,thread_id INTEGER UNIQUE REFERENCES threads(id),
        room_name TEXT NOT NULL,sender TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(room_id,message_id));
        INSERT INTO legacy_sources(${cols}) SELECT ${cols} FROM chatwork_sources WHERE message_id IS NOT NULL AND room_id IS NOT NULL;
        DROP TABLE chatwork_sources; ALTER TABLE legacy_sources RENAME TO chatwork_sources;`);
      oldCard = legacy.prepare(`SELECT c.*,m.sent_at FROM chatwork_sources c JOIN messages m ON c.thread_id=m.thread_id
        WHERE c.kind='TO' AND m.parent_id IS NULL LIMIT 1`).get();
      legacy.prepare('UPDATE messages SET body=? WHERE thread_id=? AND parent_id IS NULL').run('Tên cũ (休み)さん\n本文',oldCard.thread_id);
    } finally {
      legacy.close();
    }
    await start();
    await post('/api/chatwork/live',{enabled:true});
    const {data:lease} = await post('/api/chatwork/worker',{id:'00000000-0000-4000-a000-000000000001'});
    const migrated = await post('/api/import/chatwork',{...oldCard,room_id:null,message_id:null,body:'本文',live_run:lease.run});
    assert.deepEqual(migrated.data,{created:false,thread_id:oldCard.thread_id});
    await post('/api/chatwork/live',{enabled:false});
    const readThread = async () => (await fetch(base + path)).json();
    const history = async () => (await fetch(base + '/api/threads')).json();
    const original = await readThread();
    assert.equal(original.status, 'open');
    assert.equal(original.messages.length, 2);
    assert.ok(original.analysis);
    assert.ok((await history()).every((thread) => thread.status === 'open'));
    const endpoint = path + '/status';
    assert.equal((await post(endpoint, { status: 'closed' }, { Origin: 'https://example.invalid' })).status, 403);
    assert.equal((await post(endpoint, { status: 'pending' })).status, 400);
    assert.equal((await post('/api/threads/999999/status', { status: 'closed' })).status, 404);
    assert.equal((await readThread()).status, 'open');
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await post(endpoint, { status: 'closed' }), { status: 200, data: { id: a.id, status: 'closed' } });
    }
    await stop();
    await start();
    assert.deepEqual(await readThread(), { ...original, status: 'closed' });
    const rows = await history();
    assert.deepEqual(rows.filter((thread) => thread.status === 'closed').map((thread) => thread.id), [a.id]);
    assert.equal((await post(endpoint, { status: 'open' })).status, 200);
    assert.deepEqual(await readThread(), original);
    assert.ok((await history()).every((thread) => thread.status === 'open'));
  });
});
