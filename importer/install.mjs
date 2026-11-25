import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

if (process.platform !== 'darwin') throw Error('Trên hệ điều hành khác, chạy npm run live.');
const label = 'local.tomo-agent.chatwork-reader';
const domain = 'gui/' + process.getuid();
const directory = join(homedir(), 'Library/LaunchAgents');
const file = join(directory, label + '.plist');
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const script = fileURLToPath(new URL('import.mjs', import.meta.url));
mkdirSync(directory, {recursive:true});
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${escape(process.execPath)}</string><string>${escape(script)}</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer></dict></plist>
`;
const sameFile = existsSync(file) && readFileSync(file,'utf8') === plist;
let loaded = true;
try { execFileSync('launchctl',['print',domain + '/' + label],{stdio:'pipe'}); } catch { loaded=false; }
if (sameFile && loaded) {
  execFileSync('launchctl', ['kickstart','-k',domain + '/' + label]);
  console.log('Trình đọc đã khởi động lại.');
  process.exit(0);
}
writeFileSync(file, plist, {mode:0o600});
if (loaded) execFileSync('launchctl', ['bootout', domain + '/' + label], {stdio:'pipe'});
for (let attempt = 0; ; attempt++) {
  try { execFileSync('launchctl', ['bootstrap', domain, file], {stdio:'pipe'}); break; }
  catch (err) {
    if (err.status !== 5 || attempt >= 20) throw err;
    await wait(750);
  }
}
console.log('Trình đọc đã sẵn sàng. Bật hoặc tắt LIVE trong Tomo.');
