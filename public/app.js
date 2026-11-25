'use strict';
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const paths = {
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  inbox: '<path d="m3 14 3-9h12l3 9v5H3z"/><path d="M3 14h5l2 3h4l2-3h5"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  msg: '<path d="M4 5h16v12H9l-5 4z"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V3H3v13h5"/>',
  spark: '<path d="m11 3 2.1 6.1L19 11l-5.9 2.1L11 19l-2.1-5.9L3 11l5.9-1.9zM19 2v4m-2-2h4"/>',
};
const icon = (name) => '<svg class="i" aria-hidden="true" viewBox="0 0 24 24">' + paths[name] + '</svg>';
document.querySelectorAll('[data-icon]').forEach((el) => (el.innerHTML = icon(el.dataset.icon)));
const state = {
  threads: [],
  thread: null,
  focus: 0,
  auth: 'checking',
  sources: new Set(),
  analysis: null,
  busy: new Set(),
  savingStatus: new Set(),
  researching: new Set(),
  version: 0,
  notice: '',
};
const appTitle = document.title;
const typeLabels = { incoming: 'Tin nhận được', note: 'Thông tin bổ sung', sent: 'Tôi đã trả lời' };
const fmtDate = (v) =>
  new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(v));
const uuid = () => crypto.randomUUID();
const ids = () => state.thread?.messages.map((m) => m.id) || [];
function notify(message) {
  $('#toast').textContent = message;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => ($('#toast').textContent = ''), 3200);
}
async function api(path, data) {
  const opts =
    data === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
  let response;
  try {
    response = await fetch(path, opts);
  } catch {
    throw Error('Mất kết nối với ứng dụng. Vui lòng thử lại.');
  }
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) void checkModel();
    throw Error(result.error || 'Yêu cầu chưa thành công.');
  }
  return result;
}
function threadLinks(threads, emptyText) {
  return (
    threads
      .map(
        (t) =>
          '<button class="nav-item ' +
          (state.thread?.id === t.id ? 'active' : '') +
          '" data-open="' +
          t.id +
          '">' +
          icon('msg') +
          '<span><strong>' +
          esc(t.title) +
          '</strong><small>' +
          (t.sender ? esc(t.sender) + ' · ' : '') +
          t.count +
          ' tin · ' +
          esc(fmtDate(t.updated_at)) +
          '</small></span></button>',
      )
      .join('') ||
    '<span class="nav-note">' + emptyText + '</span>'
  );
}
function drawNav() {
  const needle = $('#search').value.toLocaleLowerCase('vi').trim();
  const matches = state.threads.filter((t) => t.title.toLocaleLowerCase('vi').includes(needle));
  const open = matches.filter((t) => t.status === 'open');
  const closed = matches.filter((t) => t.status === 'closed');
  $('#threads').innerHTML = threadLinks(open, needle ? 'Không có kết quả.' : 'Chưa có hội thoại đang mở.');
  $('#closed-count').textContent = '(' + closed.length + ')';
  $('#closed-threads').innerHTML = $('#closed-group').open
    ? threadLinks(closed, needle ? 'Không có kết quả.' : 'Chưa có hội thoại đã đóng.')
    : '';
}
async function refreshNav() {
  state.threads = await api('/api/threads');
  drawNav();
}
function navigate(id) {
  const hash = id ? '#t/' + id : '#new';
  if (location.hash !== hash) location.hash = hash;
  else loadLocation();
}
async function loadLocation() {
  const version = ++state.version;
  document.body.classList.remove('menu-open');
  $('#dialog').close();
  const match = location.hash.match(/^#t\/(\d+)$/);
  if (!match) {
    state.thread = null;
    state.analysis = null;
    state.notice = '';
    $('#closed-group').open = false;
    drawNav();
    drawNew();
    return;
  }
  try {
    const t = await api('/api/threads/' + match[1]);
    if (version !== state.version) return;
    state.thread = t;
    const latestIncoming = t.messages.filter((m) => m.kind === 'incoming').at(-1).id;
    const previous = t.analysis && latestIncoming <= t.analysis.revision ? t.analysis : null;
    state.focus = previous?.target_id ?? latestIncoming;
    state.sources = new Set(
      previous ? [...previous.sources, ...ids().filter((id) => id > previous.revision)] : ids(),
    );
    for (const message of t.messages) {
      if (message.kind === 'note') state.sources.delete(message.id);
    }
    state.analysis = t.analysis;
    state.notice = '';
    drawNav();
    drawThread();
  } catch (e) {
    if (version === state.version) {
      notify(e.message);
      navigate(0);
    }
  }
}
function panelTitle(name, text) {
  return (
    '<div class="card-head"><span class="icon-tile">' + icon(name) + '</span><h2>' + text + '</h2></div>'
  );
}
function drawNew() {
  document.title = appTitle;
  $('#crumb').textContent = 'Trao đổi mới';
  $('#main').innerHTML =
    '<form id="create" class="card pad compose"><h1 class="compose-title"><label for="initial-body">Tin nhắn nhận được</label></h1>' +
    '<textarea id="initial-body" required placeholder="Dán nội dung tin nhắn…"></textarea>' +
    '<div class="inline-error" role="alert"></div><div class="actions"><button class="primary" type="submit" data-needs-auth>' +
    icon('spark') +
    ' Phân tích</button></div></form>';
  updateAuthControls();
}
function sourceButtons(items) {
  return (
    '<span class="refs">' +
    items
      .map(
        (r, i) =>
          '<button class="ref" data-source="' +
          r.id +
          '" data-quote="' +
          esc(r.quote) +
          '" title="Xem căn cứ ' +
          r.id +
          '" aria-label="Xem trích dẫn từ tin ' +
          r.id +
          ', nguồn ' +
          (i + 1) +
          '">#' +
          r.id +
          '</button>',
      )
      .join('') +
    '</span>'
  );
}
function resultPart(title, items, ordered = false) {
  if (!items.length) return '';
  const tag = ordered ? 'ol' : 'ul';
  return (
    '<section class="result-section"><h3>' +
    title +
    '</h3><' +
    tag +
    '>' +
    items.map((x) => '<li>' + esc(x.text) + sourceButtons(x.evidence) + '</li>').join('') +
    '</' +
    tag +
    '></section>'
  );
}
const intentLabels = {
  link_review: 'Nhờ kiểm tra liên kết', discussion: 'Trao đổi', fyi: 'Chia sẻ thông tin',
  request: 'Câu hỏi hoặc yêu cầu', unclear: 'Chưa rõ mục đích',
};
function tokenUsageText({ input_tokens: input, output_tokens: output }) {
  // A successful analysis with two zero counters means Codex supplied no usage.
  if (![input, output].every(n => Number.isSafeInteger(n) && n >= 0) || input + output === 0) {
    return 'Chưa có số liệu token.';
  }
  const format = new Intl.NumberFormat('vi-VN').format;
  return `Tổng ${format(input + output)} token · ${format(input)} đầu vào · ${format(output)} đầu ra`;
}
function researchView(analysis) {
  const research = analysis.research;
  const busy = state.researching.has(analysis.id);
  const options = research?.options || [];
  const links = options.map((item) => {
    const url = URL.parse(item.source_url);
    if (url?.protocol !== 'https:') return '';
    return '<li><strong>' + esc(item.name) + '</strong><p>' + esc(item.fit) + '</p><p>' +
      esc(item.trial) + '</p>' + (item.limit ? '<p>' + esc(item.limit) + '</p>' : '') +
      '<a href="' + esc(url.href) + '" target="_blank" rel="noopener noreferrer">' +
      esc(item.source_title) + ' · ' + esc(url.hostname) + '</a></li>';
  }).join('');
  const report = research ? '<h3>Công cụ và phương pháp đã tra cứu</h3><p class="hint">' +
    esc(research.topic) + ' · ' + esc(fmtDate(research.checkedAt)) + '</p>' +
    (links ? '<ul>' + links + '</ul>' : '<p>Chưa có nguồn web đủ căn cứ cho chủ đề này.</p>') +
    '<p class="meta">' + esc(tokenUsageText(research)) + ' · ' + esc(research.model) + '</p>' : '';
  return '<section class="result-section research">' + report +
    '<details' + (busy ? ' open' : '') + '><summary>Tra cứu công cụ hiện tại</summary>' +
    '<form id="research-form"><label class="field" for="research-topic">Chủ đề công khai gửi cho công cụ tìm kiếm</label>' +
    '<input class="control" id="research-topic" required maxlength="180" placeholder="Nhập từ khóa công khai" value="' +
    esc(research?.topic || analysis.result.researchTopic || '') +
    '"><p class="hint">Bạn có thể sửa từ khóa trước khi tra cứu.</p><div class="inline-error" role="alert"></div>' +
    '<div class="actions"><button class="secondary" type="submit" data-needs-auth' + (busy ? ' disabled' : '') + '>' +
    (busy ? 'Đang tra cứu…' : 'Tra cứu') + '</button></div></form></details></section>';
}
function resultView() {
  const a = state.analysis;
  if (
    !a ||
    a.target_id !== state.focus ||
    a.sources.length !== state.sources.size ||
    a.sources.some((id) => !state.sources.has(id))
  )
    return (
      '<p class="empty-result">' +
      (state.busy.has(state.thread.id)
        ? ''
        : 'Chọn Phân tích để xem tóm tắt, nháp trả lời và việc cần làm.') +
      '</p>'
    );
  const r = a.result,
    draft = r.reply;
  const explore = r.intent === 'discussion' || r.intent === 'fyi';
  const intentLabel = intentLabels[r.intent];
  return (
    (intentLabel ? '<p class="hint">' + esc(intentLabel) + '</p>' : '') +
    resultPart('Tóm tắt tiếng Việt', r.summary) +
    (explore ? resultPart('Điểm đáng chú ý', r.insights || []) + resultPart('Hướng có thể thử', r.steps) : '') +
    '<section class="result-section"><h3>' +
    (explore && draft.status === 'suggested' ? 'Nháp trả lời (tùy chọn)' : 'Nháp trả lời') + ' · ' +
    esc(new Intl.DisplayNames(['vi'], { type: 'language' }).of(r.language)) +
    '</h3>' +
    (draft.status === 'suggested'
      ? '<div class="draft" lang="' +
        r.language +
        '">' +
        esc(draft.text) +
        '</div><button class="quiet" id="copy">' +
        icon('copy') +
        ' Sao chép</button>'
      : '<p>' +
        (draft.status === 'already_answered'
          ? 'Bạn đã trả lời yêu cầu này.'
          : 'Tin này không cần phản hồi.') +
        '</p>') +
    sourceButtons(draft.evidence) +
    '</section>' +
    (explore ? '' : r.steps.length ? resultPart('Việc cần làm', r.steps, true) :
      '<section class="result-section"><h3>Việc cần làm</h3><p class="hint">Chưa có bước tiếp theo được đề xuất.</p></section>') +
    resultPart('Cần làm rõ', r.clarify) +
    '<div class="meta spacer"><div>' +
    tokenUsageText(a) +
    '</div>' +
    esc(a.model) +
    ' · ' +
    a.sources.length +
    ' nguồn · ' +
    esc(fmtDate(a.created_at)) +
    '</div>' + (explore ? researchView(a) : '')
  );
}
function messageLabel(m) {
  return '#' + m.id + ' · ' + m.body.replace(/\s+/g, ' ').slice(0, 45);
}
function drawThread() {
  const t = state.thread;
  if (!t) return;
  document.title = t.title + ' · Tomo';
  $('#crumb').textContent = 'Chi tiết trao đổi';
  const busy = state.busy.has(t.id);
  const timeline = t.messages
    .map(
      (m) =>
        '<article class="message ' +
        m.kind +
        '" id="msg-' +
        m.id +
        '"><div class="msg-head"><span class="id-chip">#' +
        m.id +
        '</span>' +
        typeLabels[m.kind] +
        ' <time title="' +
        (m.sent_at ? 'Thời điểm gửi gốc' : 'Thời điểm nhập vào Tomo') +
        '">' +
        (m.sent_at ? 'Gửi ' : 'Nhập ') +
        esc(fmtDate(m.sent_at || m.created_at)) +
        '</time></div><div class="body">' +
        esc(m.body) +
        '</div>' +
        (m.parent_id ? '<small class="meta">Liên quan đến #' + m.parent_id + '</small>' : '') +
        '</article>',
    )
    .join('');
  const targets = t.messages
    .filter((m) => m.kind === 'incoming')
    .map(
      (m) =>
        '<option value="' +
        m.id +
        '" ' +
        (m.id === state.focus ? 'selected' : '') +
        '>' +
        esc(messageLabel(m)) +
        '</option>',
    )
    .join('');
  const checks = t.messages
    .map(
      (m) =>
        '<label><input type="checkbox" data-context="' +
        m.id +
        '" ' +
        (state.sources.has(m.id) ? 'checked' : '') +
        ' ' +
        (m.id === state.focus ? 'disabled' : '') +
        '> ' +
        esc(messageLabel(m)) +
        '</label>',
    )
    .join('');
  $('#main').innerHTML =
    '<div class="intro"><div><h1 class="page-title">' +
    esc(t.title) +
    '</h1><p class="subtitle"><span id="thread-status"></span> · ' +
    t.messages.length +
    ' tin nhắn · Tạo ngày ' +
    esc(new Date(t.created_at).toLocaleDateString('vi-VN')) +
    '</p>' + (t.chatwork ? '<p class="subtitle">' + esc(t.chatwork.kind) + ' · ' + esc(t.chatwork.sender) + ' · ' + esc(t.chatwork.room_name) +
      (t.chatwork.room_id && t.chatwork.message_id ? ' · <a target="_blank" rel="noopener noreferrer" href="https://www.chatwork.com/#!rid' +
      encodeURIComponent(t.chatwork.room_id) + '-' + encodeURIComponent(t.chatwork.message_id) + '">Mở tin gốc trên Chatwork</a>' : '') + '</p>' : '') +
    '</div><button type="button" id="change-status" class="secondary"></button></div>' +
    '<div class="layout work-layout"><section class="card pad"><div class="split">' +
    panelTitle('msg', 'Dòng trao đổi') +
    '</div><div class="timeline">' +
    timeline +
    '</div><button id="add-message" class="secondary wide" data-needs-auth>＋ Thêm tin liên quan</button></section>' +
    '<section class="card pad">' +
    panelTitle('spark', 'Phân tích AI') +
    '<div class="config"><label class="field">Tin cần trả lời<select class="control" id="focus">' +
    targets +
    '</select></label><details class="options" id="sources"><summary>Chọn nguồn (' +
    state.sources.size +
    '/' +
    t.messages.length +
    ')</summary><div class="checks">' +
    checks +
    '</div></details></div>' +
    '<div class="actions"><button id="analyze" class="primary" data-needs-auth ' +
    (busy ? 'disabled' : '') +
    '>' +
    icon('spark') +
    ' Phân tích</button></div><div id="feedback" aria-live="polite">' +
    (busy ? '<div class="busy-note">Đang phân tích bằng Codex…</div>' : '') +
    (state.notice ? '<p class="notice">' + esc(state.notice) + '</p>' : '') +
    '</div><div id="result">' +
    resultView() +
    '</div></section></div>';
  drawThreadStatus();
  updateAuthControls();
}
function drawThreadStatus() {
  const t = state.thread;
  const closed = t.status === 'closed';
  $('#thread-status').textContent = closed ? 'Đã đóng' : 'Đang mở';
  const button = $('#change-status');
  button.textContent = closed ? 'Mở lại hội thoại' : 'Đóng hội thoại';
  button.disabled = state.savingStatus.has(t.id);
}
async function changeThreadStatus() {
  const t = state.thread;
  if (!t || state.savingStatus.has(t.id)) return;
  state.savingStatus.add(t.id);
  drawThreadStatus();
  try {
    const status = t.status === 'open' ? 'closed' : 'open';
    const saved = await api('/api/threads/' + t.id + '/status', { status });
    const entry = state.threads.find((item) => item.id === t.id);
    if (entry) entry.status = saved.status;
    if (state.thread?.id === t.id) {
      state.thread.status = saved.status;
      notify(saved.status === 'closed' ? 'Đã đóng hội thoại.' : 'Đã mở lại hội thoại.');
    }
    drawNav();
  } catch (err) {
    notify(err.message);
  } finally {
    state.savingStatus.delete(t.id);
    if (state.thread?.id === t.id) drawThreadStatus();
  }
}
function openAdd() {
  const t = state.thread,
    opts = t.messages
      .map((m) => '<option value="' + m.id + '">' + esc(messageLabel(m)) + '</option>')
      .join('');
  $('#dialog-content').innerHTML =
    '<form id="add-form"><div class="split"><h2>Thêm tin liên quan</h2><button type="button" class="icon-btn" data-close aria-label="Đóng">✕</button></div><label for="kind" class="field">Loại tin</label><select class="control" id="kind"><option value="incoming">Tin nhận được</option><option value="sent">Tôi đã trả lời</option></select><label class="field" for="parent">Liên quan đến</label><select class="control" id="parent">' +
    opts +
    '</select><label class="field" for="new-body">Nội dung</label><textarea required id="new-body" placeholder="Dán nội dung thực tế…"></textarea>' +
    '<div class="inline-error" role="alert"></div><div class="actions"><button type="button" class="secondary" data-close>Hủy</button><button class="primary">Lưu tin</button></div></form>';
  $('#parent').value = String(state.focus);
  $('#dialog').showModal();
}
function evidenceDialog(id, quote) {
  const m = state.thread.messages.find((x) => x.id === id);
  if (!m) return;
  $('#dialog-content').innerHTML =
    '<div class="split"><h2>Căn cứ từ tin #' +
    id +
    '</h2><button class="icon-btn" data-close aria-label="Đóng">✕</button></div><p class="hint">' +
    typeLabels[m.kind] +
    '</p><blockquote class="source-quote">' +
    esc(quote) +
    '</blockquote><div class="field">Toàn bộ tin nhắn</div><div class="body">' +
    esc(m.body) +
    '</div>';
  $('#dialog').showModal();
}
async function doAnalysis() {
  const t = state.thread;
  if (!t || state.busy.has(t.id)) return;
  const target = state.focus,
    sources = [...state.sources];
  state.busy.add(t.id);
  state.notice = '';
  drawThread();
  try {
    const res = await api('/api/threads/' + t.id + '/analyze', {
      target_id: target,
      source_ids: sources,
    });
    const entry = state.threads.find((thread) => thread.id === t.id);
    if (entry) entry.title = res.title;
    if (state.thread?.id === t.id) state.thread.title = res.title;
    drawNav();
    if (state.thread?.id === t.id && state.focus === target) {
      state.analysis = res.analysis;
      state.notice = res.cached ? 'Dùng lại kết quả đã lưu · 0 token mới.' : '';
    }
  } catch (e) {
    if (state.thread?.id === t.id) state.notice = e.message;
  } finally {
    state.busy.delete(t.id);
    if (state.thread?.id === t.id) drawThread();
  }
}
function formBusy(form, on) {
  form.dataset.sending = String(on);
  form.querySelectorAll('button[type=submit],button.primary').forEach((b) => (b.disabled = on));
  updateAuthControls();
}
async function submitResearch(form) {
  const analysis = state.analysis;
  if (!analysis || state.researching.has(analysis.id)) return;
  const input = $('#research-topic', form);
  const topic = input.value;
  const previousResearch = analysis.research;
  const button = $('button', form);
  state.researching.add(analysis.id);
  input.readOnly = true;
  button.disabled = true;
  button.textContent = 'Đang tra cứu…';
  $('.inline-error', form).textContent = '';
  try {
    const res = await api('/api/threads/' + state.thread.id + '/research', { analysis_id: analysis.id, topic });
    if (state.analysis?.id === analysis.id) {
      state.analysis.research = res.research;
      if (res.cached) notify('Dùng lại kết quả tra cứu trong 24 giờ · 0 token mới.');
    }
  } catch (err) {
    if (form.isConnected) $('.inline-error', form).textContent = err.message;
    else notify(err.message);
  } finally {
    state.researching.delete(analysis.id);
    if (state.analysis?.id === analysis.id) {
      if (state.analysis.research !== previousResearch) $('#result').innerHTML = resultView();
      const currentButton = $('#research-form button');
      if (currentButton) {
        currentButton.textContent = 'Tra cứu';
        $('#research-topic').readOnly = false;
      }
      updateAuthControls();
    }
  }
}
document.addEventListener('submit', async (e) => {
  if (e.target.id === 'research-form') {
    e.preventDefault();
    return submitResearch(e.target);
  }
  if (!['create', 'add-form'].includes(e.target.id)) return;
  e.preventDefault();
  const form = e.target,
    isNew = form.id === 'create';
  const owner = state.thread?.id,
    version = state.version;
  const data = isNew
    ? { body: $('#initial-body').value }
    : {
        kind: $('#kind').value,
        parent_id: Number($('#parent').value),
        body: $('#new-body').value,
      };
  const payload = JSON.stringify(data);
  if (form.dataset.payload !== payload) {
    form.dataset.key = uuid();
    form.dataset.payload = payload;
  }
  formBusy(form, true);
  try {
    const t = await api(isNew ? '/api/threads' : '/api/threads/' + owner + '/messages', {
      ...data,
      request_id: form.dataset.key,
    });
    await refreshNav();
    if (version !== state.version) return;
    if (isNew) {
      history.pushState(null, '', '#t/' + t.id);
      await loadLocation();
      if (state.thread?.id === t.id) await doAnalysis();
    } else {
      const previousIds = new Set(ids());
      state.thread = t;
      for (const id of ids()) if (!previousIds.has(id)) state.sources.add(id);
      if (data.kind === 'incoming') state.focus = t.saved_id;
      state.sources.add(state.focus);
      state.notice = '';
      $('#dialog').close();
      drawThread();
    }
  } catch (err) {
    $('.inline-error', form).textContent = err.message;
  } finally {
    formBusy(form, false);
  }
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.id === 'focus') {
    state.focus = Number(el.value);
    state.sources.add(state.focus);
    state.notice = '';
    drawThread();
  }
  if (el.dataset.context) {
    const id = Number(el.dataset.context);
    if (el.checked) state.sources.add(id);
    else state.sources.delete(id);
    $('#sources summary').textContent = 'Chọn nguồn (' + state.sources.size + '/' + ids().length + ')';
    $('#result').innerHTML = resultView();
    updateAuthControls();
  }
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) {
    if (e.target.id === 'scrim') document.body.classList.remove('menu-open');
    return;
  }
  if (b.hasAttribute('data-close')) return $('#dialog').close();
  if (b.dataset.open) return navigate(b.dataset.open);
  if (b.dataset.source) return evidenceDialog(Number(b.dataset.source), b.dataset.quote);
  if (b.id === 'model-status') return showLogin();
  if (b.id === 'menu') document.body.classList.toggle('menu-open');
  if (b.id === 'new-thread') navigate(0);
  if (b.id === 'change-status') await changeThreadStatus();
  if (b.id === 'add-message') openAdd();
  if (b.id === 'analyze') await doAnalysis();
  if (b.id === 'copy') {
    try {
      await navigator.clipboard.writeText(state.analysis.result.reply.text);
      notify('Đã sao chép bản nháp.');
    } catch {
      notify('Hãy chọn và sao chép nội dung bản nháp.');
    }
  }
});
$('#search').addEventListener('input', drawNav);
$('#closed-group').addEventListener('toggle', drawNav);
window.addEventListener('hashchange', loadLocation);
const authLabels = {
  checking: 'Đang kiểm tra Codex',
  configured: 'Codex đã cấu hình',
  missing: 'Đăng nhập Codex',
  rejected: 'Đăng nhập lại Codex',
  unavailable: 'Codex chưa kết nối',
};
function updateAuthControls() {
  document.querySelectorAll('[data-needs-auth]').forEach((button) => {
    button.disabled =
      state.auth !== 'configured' ||
      button.form?.dataset.sending === 'true' ||
      (button.form?.id === 'research-form' && state.researching.has(state.analysis?.id)) ||
      (button.id === 'analyze' && state.busy.has(state.thread?.id));
    button.title = state.auth === 'configured' ? '' : 'Chọn nút đăng nhập Codex ở góc trên.';
  });
}
function showLogin() {
  $('#dialog-content').innerHTML =
    '<div class="split"><h2>Kết nối Codex</h2><button type="button" class="icon-btn" data-close aria-label="Đóng">✕</button></div>' +
    '<p>Trong Terminal, mở thư mục <code>/Users/hung/tools/tomo-agent</code> và chạy một trong hai lệnh.</p>' +
    '<h3>Tài khoản ChatGPT</h3><pre>docker compose exec app codex login --device-auth</pre>' +
    '<p>Mở liên kết và nhập mã mà Codex hiển thị.</p>' +
    '<h3>OpenAI API key</h3><pre>docker compose exec app tomo-login-key</pre>' +
    '<p>Dán key ở Terminal rồi nhấn Enter. Khi phân tích, nội dung các tin đã chọn sẽ được gửi đến OpenAI.</p>' +
    '<div class="actions"><button class="secondary" data-close>Đóng</button></div>';
  $('#dialog').showModal();
}
let statusTimer,
  statusRequest = 0;
async function checkModel() {
  const request = ++statusRequest;
  clearTimeout(statusTimer);
  let status = 'unavailable';
  try {
    status = (await api('/api/status')).state;
  } catch {}
  if (request !== statusRequest) return;
  state.auth = status;
  const el = $('#model-status');
  el.classList.toggle('ready', status === 'configured');
  el.textContent = authLabels[status] || authLabels.unavailable;
  updateAuthControls();
  statusTimer = setTimeout(checkModel, status === 'configured' ? 60000 : 10000);
}
window.addEventListener('focus', checkModel);
let liveVersion = 0, lastScan = '', changingLive = false;
async function syncLive(toggle = false) {
  if (changingLive) return;
  const current = ++liveVersion;
  const button = $('#live-toggle');
  if (toggle) { changingLive = true; button.disabled = true; }
  try {
    const next = await api('/api/chatwork/live', toggle ? { enabled:button.getAttribute('aria-pressed') !== 'true' } : undefined);
    if (current !== liveVersion) return;
    button.setAttribute('aria-pressed', String(next.enabled));
    button.textContent = next.reconnect ? 'Kết nối lại' : next.enabled ? 'LIVE · ON' : 'LIVE · OFF';
    button.setAttribute('aria-label', next.reconnect ? 'Kết nối lại với Chrome' : 'Đồng bộ Chatwork LIVE');
    button.title = next.reconnect ? 'Cấp quyền kết nối lại với Chrome' : next.enabled ? 'Tắt đồng bộ Chatwork' : 'Đọc tin Chatwork mỗi 30 giây';
    const info = $('#live-info');
    const text = next.last?.error || (next.enabled && (!next.connected ? 'Đang chờ trình đọc Chatwork trên Mac.' :
      next.scanning ? 'Đang đọc Chatwork…' : next.last ? 'Lần đồng bộ ' + fmtDate(next.last.time) + ' · ' + next.last.created + ' hội thoại mới.' : 'Đang chờ lượt đồng bộ.'));
    info.textContent = text || '';
    info.hidden = !text;
    if (next.last && lastScan !== next.last.time) {
      lastScan = next.last.time;
      await refreshNav();
    }
  } catch (e) {
    if (toggle) notify(e.message);
  } finally {
    if (toggle) changingLive = false;
    if (current === liveVersion) button.disabled = false;
  }
}
$('#live-toggle').addEventListener('click', () => syncLive(true));
syncLive();
setInterval(() => { if (!document.hidden) syncLive(); }, 2500);
window.addEventListener('focus', () => refreshNav().catch((e) => notify(e.message)));
refreshNav().catch((e) => notify(e.message));
loadLocation();
checkModel();
