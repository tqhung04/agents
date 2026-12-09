import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const host = 'my-mac.example.ts.net';
const user = 'owner@example.test';
const forwarded = { Host: host, 'X-Forwarded-Host': host, 'X-Forwarded-Proto': 'https', 'Tailscale-User-Login': user };

async function start(t, hostname, login) {
  const dir = await mkdtemp(join(tmpdir(), 'tomo-serve-'));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, PORT:'0', BIND:'127.0.0.1', DATA_DIR:dir, CODEX_HOME:dir,
      TOMO_TAILSCALE_HOST:hostname, TOMO_TAILSCALE_USER:login },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child,'exit');
      child.kill();
      await stopped;
    }
    await rm(dir, {recursive:true, force:true});
  });
  const [line] = await Promise.race([once(child.stdout,'data'), once(child,'exit').then(() => { throw Error('Server terminated'); })]);
  const port = Number(String(line).trim().split(' ').at(-1));
  return (path, headers, data) => new Promise((resolve, reject) => {
    const req = request({hostname:'127.0.0.1', port, path, method:data ? 'POST' : 'GET',
      headers:{'Content-Type':'application/json',...headers}}, res => {
      res.resume();
      res.once('end', () => resolve(res.statusCode));
    });
    req.once('error', reject);
    req.end(data && JSON.stringify(data));
  });
}

test('Safari can read and send same-origin requests through private Tailscale Serve', async t => {
  const call = await start(t, host, user);
  for (const path of ['/', '/app.js', '/api/threads']) assert.equal(await call(path, forwarded), 200, path);
  const safari = {...forwarded, Origin:'https://' + host, 'Sec-Fetch-Site':'same-origin'};
  assert.equal(await call('/api/chatwork/live', safari, {enabled:false}), 200);
  assert.equal(await call('/api/chatwork/live', {...safari, Host:host + ':443', 'X-Forwarded-Host':host + ':443'}, {enabled:false}), 200);
  assert.equal(await call('/api/chatwork/live', {...safari, Origin:'http://' + host}, {enabled:false}), 403);
  assert.equal(await call('/api/chatwork/live', {...safari, 'Sec-Fetch-Site':'cross-site'}, {enabled:false}), 403);
  for (const headers of [
    {Host:host},
    {...forwarded, 'Tailscale-User-Login':'other@example.test'},
    {...forwarded, 'Tailscale-Funnel-Request':'?1'},
    {...forwarded, Host:'unlisted.example.ts.net'},
    {...forwarded, 'X-Forwarded-Proto':'http'},
    {...forwarded, Host:'localhost'},
  ]) assert.equal(await call('/api/threads', headers), 403);
  assert.equal(await call('/api/chatwork/worker', safari, {}), 403);
  assert.equal(await call('/api/import/chatwork', safari, {}), 403);
  assert.equal(await call('/api/import/chatwork/settings', forwarded), 403);
  assert.equal(await call('/api/chatwork/live', {Host:'localhost', Origin:'http://localhost'}, {enabled:false}), 200);
});

test('remote access is off by default', async t => {
  const call = await start(t, '', '');
  assert.equal(await call('/api/threads', forwarded), 403);
  assert.equal(await call('/health', {Host:'127.0.0.1'}), 200);
});
