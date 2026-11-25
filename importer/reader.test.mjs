import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { browserTab, readToday } from './reader.mjs';
import { openProfile } from './profile.mjs';

test('one dedicated Chrome waits for sign-in, serves multiple scans and reuses its private profile after OFF', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tomo-profile-test-'));
  let context, client, launches = 0;
  t.after(async () => { await client?.close(); await rm(directory,{recursive:true, force:true}); });
  const localChrome = {
    async launchPersistentContext(dir, options) {
      launches++;
      assert.equal(dir, directory);
      assert.ok(options.chromiumSandbox && options.ignoreDefaultArgs.includes('--use-mock-keychain'));
      context = await chromium.launchPersistentContext(dir, { ...options, headless:true });
      await context.route('**/*', route => route.fulfill({contentType:'text/html; charset=utf-8', body:
        '<script>if(localStorage.getItem("test-login")) document.write(\'<button data-testid="sidebar_sidebar-switch_show-received-mention-list-button">自分宛て</button>\');</script>'}));
      return context;
    },
  };
  await assert.rejects(openProfile(localChrome, async () => false, directory), /đã dừng/);
  assert.equal(launches, 0);
  client = await openProfile(localChrome, async () => true, directory);
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.equal(client.connected(), true);
  assert.equal(await client.getTab(), null);
  const page = context.pages()[0];
  await page.goto('https://sso.example.test/');
  assert.equal(await client.getTab(), null);
  assert.equal(page.url(), 'https://sso.example.test/');
  await page.goto('https://www.chatwork.com/');
  await page.evaluate(() => localStorage.setItem('test-login','yes'));
  await page.reload();
  const tab = await client.getTab();
  assert.ok(tab);
  assert.equal(await client.getTab(),tab);
  assert.equal(launches,1);
  await client.close();
  client = await openProfile(localChrome, async () => true, directory);
  assert.equal(await context.pages()[0].evaluate(() => localStorage.getItem('test-login')), 'yes');
  await context.pages()[0].getByRole('button',{name:'自分宛て'}).waitFor();
  assert.ok(await client.getTab());
  assert.equal(launches,2);
});

test('reads clipped list DOM and stable TO account, with zero message, link, or unread clicks', async t => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const context = await browser.newContext({timezoneId:'Asia/Tokyo'});
  const page = await context.newPage();
  await page.setContent('<button data-testid="sidebar_sidebar-switch_show-received-mention-list-button">自分宛て</button><aside><label data-testid="checkbox-to"><input type="checkbox" checked></label><label data-testid="checkbox-to_all"><input type="checkbox" checked></label><ul></ul></aside>');
  const body = 'お疲れ様です。\n以下チケットでご質問させていただきましたので、お手すきでご確認をお願いいたします。\nhttps://temona.backlog.jp/view/SUBSC-16668#comment-331870777';
  await page.evaluate(body => {
    window.audit = [];
    document.addEventListener('click',e => window.audit.push(e.target.textContent));
    document.querySelector('button').onclick = () => {document.querySelector('aside').dataset.testid = 'received-mention_received-mention-list-container';};
    const stamp = new Date();
    const label = (stamp.getMonth()+1)+'月'+stamp.getDate()+'日 '+stamp.getHours()+':'+String(stamp.getMinutes()).padStart(2,'0');
    const room = 'ビックカメラ案件(社内チャット)';
    const all = '<svg><use href="#icon_chatTimeLineToAll"/></svg>';
    const to = '<span><div><svg><use href="#icon_chatTimeLineTo"/></svg></div><span><img data-aid="3445020" alt=""></span></span>';
    const reply = '<svg><use href="#icon_chatTimeLineReplyBadge"/></svg>';
    const cases = [
      ['R&D 外部',all+'PRIVATE'], [room,to+'<span id="recipient">表示名 (12/28〜1/5休み)さん\n'+body.slice(0,body.lastIndexOf('\n')+1)+'</span><span>'+body.split('\n').at(-1)+'</span>'],
      ['R&D',all+'山田さん<br>次の行<img alt=":)"><a href="https://www.chatwork.com/#!rid999-777">参考リンク</a>'],
      ['R&D',reply+all+'reply'], ['R&D',to.replace('3445020','456')+'other'],
      ['R&D','<blockquote>'+to+'</blockquote>quote only'], ['R&D',all+'yesterday'],
    ];
    for (const [i,[roomName,html]] of cases.entries()) {
      const row = document.createElement('li');
      row.innerHTML = '<div><div class="roomName"></div><div class="userName">テモナ 杉﨑</div></div><div><pre style="overflow:hidden;max-height:1px"></pre></div><div><div class="stamp"></div></div>';
      row.querySelector('.roomName').textContent = roomName;
      row.querySelector('pre').innerHTML = html;
      row.querySelector('.stamp').textContent = i===6 ? '0月0日 00:00' : label;
      if (i===0) Object.defineProperty(row.querySelector('pre'),'cloneNode',{value:() => {throw Error('Read outside whitelist');}});
      if (i===2) {
        const link=document.createElement('a'); link.href='https://www.chatwork.com/#!rid41-9007199254740993999'; row.firstChild.append(link);
      }
      document.querySelector('ul').append(row);
    }
  },body);
  const tab = browserTab(await context.newCDPSession(page));
  const records = [];
  const rooms = ['R&D','ビックカメラ案件(社内チャット)'];
  const collect = async () => readToday(tab,rooms,item => {records.push(item);return {created:true};});
  assert.deepEqual(await readToday(null,rooms,() => assert.fail(),async () => false), {created:0,duplicates:0});
  assert.deepEqual(await collect(), {created:2,duplicates:0});
  assert.equal(records[0].body,body);
  assert.equal(records[0].kind,'TO');
  assert.equal(records[0].message_id,null);
  assert.equal(records[0].room_id,null);
  assert.equal(records[1].kind,'TO ALL');
  assert.equal(records[1].body,'山田さん\n次の行:)参考リンク');
  assert.equal(records[1].message_id,'9007199254740993999');
  assert.equal(records[1].room_id,'41');
  await page.locator('#recipient').evaluate(el=>{el.firstChild.data=el.firstChild.data.replace(/^.*?さん/u,'フン（1月10日休）さん');});
  await collect();
  assert.deepEqual(records[2],records[0]);
  const mention = {roomId:'42',id:'9007199254740994997',createdAt:Date.parse(records[0].sent_at)+1000};
  await page.locator('#recipient').evaluate((el,mention) => {
    el.closest('li').__reactFiber$fixture = {return:{
      memoizedProps:{receivedMention:mention},return:{key:mention.id,return:{type:'ul'}},
    }};
  },mention);
  await collect();
  assert.equal(records[4].room_id,mention.roomId);
  assert.equal(records[4].message_id,mention.id);
  await page.locator('#recipient').evaluate(el => {el.closest('li').__reactFiber$fixture.return.return.key = '17';});
  await collect();
  assert.equal(records[6].message_id,null);
  await page.locator('#recipient').evaluate(el => {
    const item = el.closest('li').__reactFiber$fixture.return;
    item.return.key = item.memoizedProps.receivedMention.id;
    item.memoizedProps.receivedMention.createdAt -= 60000;
  });
  await collect();
  assert.equal(records[8].message_id,null);
  assert.deepEqual(await page.evaluate(()=>window.audit),['自分宛て']);
});
