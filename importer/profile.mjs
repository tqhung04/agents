import { chmod, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { browserTab, isChatworkApp, mentionsButton } from './reader.mjs';

const dataRoot = process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') :
  process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
const profileDirectory = join(dataRoot, 'Tomo Agent', 'Chatwork');

export async function openProfile(chromium, isLive, directory = profileDirectory) {
  if (!await isLive()) throw Error('Lượt LIVE đã dừng.');
  await mkdir(directory, {recursive:true, mode:0o700});
  await chmod(directory, 0o700);
  const context = await chromium.launchPersistentContext(directory, {
    channel:'chrome', headless:false, chromiumSandbox:true, acceptDownloads:false,
    timezoneId:'Asia/Tokyo', locale:'ja-JP',
    // Use Chrome's native OS credential store for the reusable login.
    ignoreDefaultArgs:['--use-mock-keychain', '--password-store=basic'],
  }).catch(err => {
    const locked = /ProcessSingleton|profile is already in use|SingletonLock/i.test(err.message);
    throw Object.assign(Error(locked ? 'Hồ sơ Chrome của Tomo đang được sử dụng. Đóng cửa sổ Tomo cũ rồi bật LIVE lại.' :
      'Không mở được Chrome của Tomo. Kiểm tra Google Chrome trên máy rồi bật LIVE lại.'), {needsAttention:true});
  });
  try {
    if (!await isLive()) throw Error('Lượt LIVE đã dừng.');
    const first = context.pages()[0] || await context.newPage();
    await first.goto('https://www.chatwork.com/', {waitUntil:'commit', timeout:30000});
    let page, session, tab;
    return {
      close:() => context.close(),
      connected:() => context.browser()?.isConnected() === true,
      async getTab() {
        // SSO may return in a new tab. Leave all sign-in pages under the user's control.
        for (const candidate of context.pages()) {
          if (!isChatworkApp(candidate.url()) || !await candidate.locator(mentionsButton).isVisible()) continue;
          if (candidate !== page) {
            if (session) await session.detach().catch(() => {});
            session = await context.newCDPSession(candidate);
            tab = browserTab(session, true);
            page = candidate;
          }
          return tab;
        }
        return null;
      },
    };
  } catch (err) {
    await context.close().catch(() => {});
    // Navigation errors can carry private SSO redirect URLs.
    throw Error('Không mở được trang Chatwork trong cửa sổ của Tomo.');
  }
}
