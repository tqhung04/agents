import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { connectChatwork, readToday } from './reader.mjs';
import { openProfile } from './profile.mjs';

async function main() {
  let envText = '';
  try { envText = await readFile(new URL('../.env', import.meta.url), 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  const config = parseEnv(envText);
  const port = Number(process.env.TOMO_PORT || config.TOMO_PORT || 8765);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('TOMO_PORT không hợp lệ.');
  const base = 'http://127.0.0.1:' + port;
  const mode = process.env.CHATWORK_BROWSER_MODE || config.CHATWORK_BROWSER_MODE || 'existing';
  if (!['profile','existing'].includes(mode)) throw Error('CHATWORK_BROWSER_MODE phải là profile hoặc existing.');
  const connect = mode === 'profile' ? openProfile : connectChatwork;
  const id = randomUUID();
  let client, task, stopping = false;
  const stop = () => { stopping = true; };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  async function post(path, body) {
    const response = await fetch(base + path, {method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
      headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Không kết nối được tới Tomo.');
    return data;
  }
  const poll = (extra = {}) => post('/api/chatwork/worker', {id, mode, ...extra});
  async function disconnect() {
    const current = client;
    client = null;
    if (current) await current.close().catch(() => {});
  }
  async function scan({run, rooms}) {
    let result;
    const isLive = async () => !stopping && (await poll()).run === run;
    try {
      if (!await isLive()) return;
      if (!client) {
        try { client = await connect(chromium, isLive); }
        catch (err) { if (mode === 'existing') err.needsReconnect = true; throw err; }
      }
      if (!await isLive()) return;
      const tab = await client.getTab();
      if (!tab) {
        result = {error:mode === 'existing' ? 'Đang chờ tab Chatwork đã đăng nhập trong Chrome đang kết nối.' :
          'Đang chờ Chatwork. Hãy đăng nhập trong cửa sổ Chrome của Tomo và để LIVE bật.'};
        return;
      }
      result = await readToday(tab, rooms, item => post('/api/import/chatwork', {...item, live_run:run}), isLive);
    } catch (err) {
      result = {error:/Protocol error|closed|detached/i.test(err.message) ? 'Tab Chatwork đã thay đổi.' : err.message,
        needsAttention:err.needsAttention === true, needsReconnect:err.needsReconnect === true};
    } finally {
      await poll({done:run, ...result}).catch(() => {});
    }
  }
  try {
    while (!stopping) {
      try {
        // isConnected() is a local flag. While OFF, no commands are issued to the attached browser.
        const lost = !!client && !client.connected();
        const state = await poll(lost && mode === 'existing' ? {browserLost:true} : {});
        if (lost || (!task && mode === 'profile' && !state.enabled)) await disconnect();
        if (!task && state.enabled && state.run) task = scan(state).finally(() => {task = null;});
      } catch {
        if (!task && mode === 'profile') await disconnect();
      }
      await sleep(1500);
    }
  } finally {
    await task;
    await disconnect();
  }
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });
