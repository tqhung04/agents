import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, cp, mkdtemp, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('loading the home page assets keeps the API available, including when a file is missing', async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), 'tomo-static-'));
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await copyFile(join(root, 'server.mjs'), join(dir, 'server.mjs'));
  await cp(join(root, 'public'), join(dir, 'public'), { recursive: true });
  for (const file of ['agent.mjs', 'codex.mjs', 'research.mjs', 'store.mjs', 'live.mjs']) {
    await symlink(join(root, file), join(dir, file));
  }
  child = spawn(process.execPath, [join(dir, 'server.mjs')], {
    env: { ...process.env, PORT: '0', BIND: '127.0.0.1', DATA_DIR: dir, CODEX_HOME: dir },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [line] = await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(() => { throw new Error('Server exited before it was ready'); }),
  ]);
  const base = 'http://127.0.0.1:' + String(line).trim().split(' ').at(-1);
  const page = await fetch(base);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.doesNotMatch(html, /<link\b[^>]*\brel="(?:shortcut )?icon"/iu);
  const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/gu)].map((match) => match[1]);
  assert.ok(assets.includes('/app.js'));
  for (const asset of assets) {
    const response = await fetch(base + asset);
    assert.equal(response.status, 200, asset);
    assert.ok((await response.arrayBuffer()).byteLength, asset);
  }
  const favicon = await fetch(base + '/favicon.ico');
  assert.equal(favicon.status, 204);
  assert.equal((await favicon.arrayBuffer()).byteLength, 0);

  // Simulate an incomplete deployment only in this private copy of public/.
  await unlink(join(dir, 'public', 'style.css'));
  const missing = await fetch(base + '/style.css');
  assert.equal(missing.status, 404);
  assert.ok((await missing.json()).error);
  assert.deepEqual(await (await fetch(base + '/api/threads')).json(), []);
});
