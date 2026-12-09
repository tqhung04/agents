import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const mentions = '[data-testid="received-mention_received-mention-list-container"]';
export const mentionsButton = 'button[data-testid="sidebar_sidebar-switch_show-received-mention-list-button"]';
export const isChatworkApp = url => /^https:\/\/(?:www\.)?chatwork\.com\/(?:[?#]|$)/u.test(url);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Runs on the rendered mentions list. Work on a detached copy of each eligible <pre>.
export function inspectList({ selector, rooms, date, account }) {
  const list = document.querySelector(selector + ' > ul');
  if (!list) return null;
  if (Intl.DateTimeFormat().resolvedOptions().timeZone !== 'Asia/Tokyo')
    throw Error('Hãy dùng múi giờ Nhật trong Chrome để đối chiếu ngày của danh sách.');
  const [, month, day] = date.split('-').map(Number);
  const allowed = new Set(rooms);
  const records = [];
  const occurrences = new Map();
  function cardIdentity(row, sentAt) {
    const asId = value => {
      if (Number.isSafeInteger(value)) value = String(value);
      return typeof value === 'string' && /^[1-9]\d{0,29}$/u.test(value) ? value : null;
    };
    const meta = [row, ...row.querySelectorAll('[data-mid], [data-rid], [data-message-id], [data-room-id], a[href]')];
    let roomId = null, messageId = null;
    for (const el of meta) {
      if (el.closest('pre')) continue;
      roomId ||= asId(el.dataset.rid || el.dataset.roomId);
      messageId ||= asId(el.dataset.mid || el.dataset.messageId);
      if (!el.matches('a[href]')) continue;
      const link = el.getAttribute('href').match(/^(?:https:\/\/(?:www\.)?chatwork\.com\/?)?#!rid([1-9]\d{0,29})-([1-9]\d{0,29})$/u);
      if (link) return {room_id:link[1], message_id:link[2]};
    }
    if (!roomId || !messageId) {
      // Chatwork's plain <li> carries no HTML IDs. Its rendered ReceivedMention item has the
      // real pair. Confirm the item's React key and displayed minute before using it.
      const marker = Object.getOwnPropertyNames(row).find(k => k.startsWith('__reactFiber$'));
      let mention;
      let fiber = marker && row[marker];
      for (let depth = 0; fiber && depth < 12 && fiber.type !== 'ul' && fiber.stateNode !== list; depth++, fiber = fiber.return) {
        mention ||= fiber.memoizedProps?.receivedMention;
        if (!mention) continue;
        const mid = asId(mention.id), rid = asId(mention.roomId);
        if (!mid || !rid || mid !== asId(fiber.key)) continue;
        if ((roomId && roomId !== rid) || (messageId && messageId !== mid)) break;
        if (Number.isSafeInteger(mention.createdAt) && Math.floor(mention.createdAt / 60000) === Date.parse(sentAt) / 60000)
          return {room_id:rid, message_id:mid};
      }
    }
    return {room_id:roomId, message_id:messageId};
  }
  let older = false;
  for (const row of list.children) {
    if (row.tagName !== 'LI') continue;
    const stamp = row.lastElementChild?.textContent.trim().normalize('NFKC').match(/^(\d{1,2})月(\d{1,2})日\s+(\d{1,2}):(\d{2})$/u);
    if (!stamp) throw Error('Không nhận diện được ngày gửi trong 自分宛て.');
    if (+stamp[1] !== month || +stamp[2] !== day) { older = true; break; }
    const room = row.querySelector('.roomName')?.textContent.trim();
    if (!allowed.has(room)) continue;
    const pre = row.querySelector('pre')?.cloneNode(true);
    if (!pre) continue;
    const badges = [...pre.querySelectorAll('use')].filter(el =>
      !el.closest('blockquote, [data-testid*="quote"], [data-cwtag^="[qt"]'));
    const icon = el => el.getAttribute('href') || el.getAttribute('xlink:href') || '';
    if (badges.some(el => /chatTimeLineReply(?:Badge)?$/u.test(icon(el)))) continue;
    const all = badges.some(el => icon(el) === '#icon_chatTimeLineToAll');
    const recipients = badges.filter(el => icon(el) === '#icon_chatTimeLineTo').map(el =>
      el.closest('svg')?.parentElement?.parentElement).filter(el => el && el !== pre && el.querySelector('[data-aid]'));
    if (!all && !recipients.some(el => el.querySelector('[data-aid="' + account + '"]'))) continue;

    // Chatwork renders the recipient label in the next text run, ending in さん + newline.
    // Restrict removal to leading TO metadata. A name or an inline mention in the body is ordinary text.
    for (const badge of recipients) {
      const prefix = document.createRange();
      prefix.setStart(pre, 0);
      prefix.setEndBefore(badge);
      if (prefix.toString().trim()) break;
      let next = badge.nextSibling;
      while (next?.nodeType === 3 && !next.textContent.trim() && !/[\r\n]/u.test(next.textContent)) next = next.nextSibling;
      const first = next?.nodeType === 3 ? next : next?.nodeType === 1 && !next.matches('a,svg') ?
        document.createTreeWalker(next, NodeFilter.SHOW_TEXT).nextNode() : null;
      if (first) {
        const label = first.data.match(/^[^\r\n]+?さん[ \t]*(?:\r?\n|$)/u);
        if (label) first.deleteData(0, label[0].length);
      }
      badge.remove();
    }
    for (const img of pre.querySelectorAll('img')) img.replaceWith(img.hasAttribute('data-aid') ? '' : img.alt || '');
    for (const br of pre.querySelectorAll('br')) br.replaceWith('\n');
    const body = pre.textContent.replace(/\r\n?/gu,'\n').trim();
    if (!body) continue;
    const sender = row.querySelector('.userName')?.textContent.trim();
    if (!sender) throw Error('Không đọc được tên người gửi trong 自分宛て.');

    const sentAt = date + 'T' + stamp[3].padStart(2,'0') + ':' + stamp[4] + ':00+09:00';
    const kind = all ? 'TO ALL' : 'TO';
    const same = JSON.stringify([room, sender, kind, sentAt, body]);
    const occurrence = occurrences.get(same) || 0;
    occurrences.set(same, occurrence + 1);
    records.push({...cardIdentity(row, sentAt), room_name:room, sender, kind, sent_at:sentAt, body, occurrence});
  }
  return { records, older, count:list.children.length, height:list.scrollHeight };
}

export async function connectChatwork(chromium) {
  let endpoint = 'chrome';
  if (process.platform === 'darwin') {
    const file = join(homedir(), 'Library/Application Support/Google/Chrome/DevToolsActivePort');
    const contents = await readFile(file, 'utf8').catch(() => '');
    const [port, path = '/devtools/browser'] = contents.trim().split(/\r?\n/u);
    if (!/^\d{1,5}$/u.test(port) || +port < 1 || +port > 65535 || !/^\/devtools\/browser(?:\/[a-zA-Z0-9-]+)?$/u.test(path))
      throw Error('Mở Chrome và bật Allow remote debugging ở chrome://inspect/#remote-debugging.');
    endpoint = 'ws://127.0.0.1:' + port + path;
  }
  const browser = await chromium.connectOverCDP(endpoint, {noDefaults:true, timeout:75000}).catch(() => {
    throw Error('Chưa kết nối được với Chrome. Bấm Kết nối lại rồi chọn Allow/許可 khi Chrome hỏi.');
  });
  let selected, session, tab;
  return {
    close:() => browser.close(),
    connected:() => browser.isConnected(),
    async getTab() {
      if (session && !selected.isClosed()) {
        const info = await session.send('Target.getTargetInfo').catch(() => null);
        if (info && isChatworkApp(info.targetInfo.url)) return tab;
      }
      if (session) await session.detach().catch(() => {});
      session = null;
      for (const context of browser.contexts()) for (const page of context.pages()) {
        // An existing page's Playwright URL can be blank immediately after attach.
        if (page.url() && !isChatworkApp(page.url())) continue;
        const candidate = await context.newCDPSession(page);
        const info = await candidate.send('Target.getTargetInfo').catch(() => null);
        if (info && isChatworkApp(info.targetInfo.url)) {
          selected = page;
          session = candidate;
          tab = browserTab(session, true);
          return tab;
        }
        await candidate.detach().catch(() => {});
      }
      return null;
    },
  };
}

export function browserTab(session, checkOrigin = false) {
  return {
    async read(fn, arg) {
      const call = '(' + fn.toString() + ')(' + JSON.stringify(arg) + ')';
      const guard = '["https://www.chatwork.com","https://chatwork.com"].includes(location.origin)';
      const expression = checkOrigin ? '(' + guard + ' ? ' + call + ' : null)' : call;
      const {result, exceptionDetails} = await session.send('Runtime.evaluate', {expression, returnByValue:true});
      if (exceptionDetails) {
        const message = exceptionDetails.exception?.description?.split('\n')[0];
        throw Error(message?.startsWith('Error: ') ? message.slice(7) : 'Không đọc được giao diện Chatwork.');
      }
      return result.value;
    },
  };
}

export async function readToday(tab, rooms, save, isLive = async () => true) {
  const counts = {created:0, duplicates:0};
  if (!rooms.length || !await isLive()) return counts;
  const date = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Tokyo'}).format(new Date());
  const opened = await tab.read(({selector,button}) => {
    if (document.querySelector(selector)) return true;
    const toggle = document.querySelector(button);
    if (!toggle) return false;
    toggle.click();
    return true;
  }, {selector:mentions,button:mentionsButton});
  if (!opened) throw Error('Không tìm thấy tab 自分宛て.');
  let ready = false;
  for (let i = 0; i < 90 && !ready; i++) {
    if (!await isLive()) return counts;
    ready = await tab.read(sel => !!document.querySelector(sel + ' > ul'), mentions);
    if (!ready) await wait(100);
  }
  if (!ready) throw Error('Danh sách 自分宛て chưa tải.');
  const displayed = await tab.read(sel => ['to','to_all'].every(kind =>
    document.querySelector(sel + ' [data-testid$="checkbox-' + kind + '"] input')?.checked), mentions);
  if (!displayed) throw Error('Bật TO và TO ALL trong 表示設定 của 自分宛て.');
  if (!await isLive()) return counts;
  await tab.read(sel => { document.querySelector(sel + ' > ul').scrollTop = 0; }, mentions);
  const args = {selector:mentions, date, rooms, account:'3445020'};
  const handled = new Set();
  for (let n = 0; n < 200; n++) {
    if (!await isLive()) return counts;
    const batch = await tab.read(inspectList, args);
    if (!batch) throw Error('Danh sách 自分宛て đã đóng.');
    for (const item of batch.records) {
      const key = JSON.stringify(item);
      if (handled.has(key)) continue;
      if (!await isLive()) return counts;
      const result = await save(item);
      counts[result.created ? 'created' : 'duplicates']++;
      handled.add(key);
    }
    if (batch.older || !await isLive()) return counts;
    await tab.read(sel => {const list = document.querySelector(sel + ' > ul'); list.scrollTop = list.scrollHeight;}, mentions);
    let changed = false;
    for (let i = 0; i < 12 && !changed; i++) {
      await wait(250);
      if (!await isLive()) return counts;
      changed = await tab.read(({selector,count,height}) => {
        const list = document.querySelector(selector + ' > ul');
        return list && (list.children.length !== count || list.scrollHeight !== height);
      }, {selector:mentions,count:batch.count,height:batch.height});
    }
    if (!changed) {
      if (await tab.read(sel => !!document.querySelector(sel + ' [aria-busy="true"], ' + sel + ' [role="progressbar"]'), mentions))
        throw Error('Chatwork vẫn đang tải danh sách.');
      return counts;
    }
  }
  throw Error('Danh sách chưa đọc hết.');
}
