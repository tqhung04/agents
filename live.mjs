import { randomUUID } from 'node:crypto';
import { fail } from './codex.mjs';

export function createLive(rooms, clock = Date.now) {
  let enabled = false, owner = '', heartbeat = -Infinity, run = '', due = 0, last = null, reconnect = false;
  const connected = () => clock() - heartbeat < 12000;
  const status = () => ({ enabled, connected:connected(), scanning:!!run && connected(), reconnect, last });
  function requireReconnect(error) {
    enabled = false;
    reconnect = true;
    run = '';
    last = {time:new Date(clock()).toISOString(), created:0, duplicates:0, error};
  }
  function toggle(value) {
    if (typeof value !== 'boolean') throw fail(400, 'Trạng thái LIVE không hợp lệ.');
    if (value && !rooms.size) throw fail(400, 'Hãy đặt CHATWORK_ROOM_WHITELIST trước khi bật LIVE.');
    if (value !== enabled) {
      enabled = value;
      run = '';
      due = 0;
      if (value) { last = null; reconnect = false; }
    }
    return status();
  }
  function worker(data) {
    if (!/^[a-f0-9-]{36}$/.test(data.id || '')) throw fail(400, 'Mã tiến trình không hợp lệ.');
    if (owner !== data.id && connected()) return {enabled:false, run:''};
    if (data.mode === 'existing' && ((owner && owner !== data.id && enabled) || data.browserLost === true))
      requireReconnect('Kết nối Chrome đã ngắt. Bấm Kết nối lại khi bạn sẵn sàng.');
    if (owner !== data.id || !connected()) run = '';
    owner = data.id;
    heartbeat = clock();
    if (data.done && data.done === run) {
      last = { time:new Date(clock()).toISOString(), created:Number(data.created) || 0, duplicates:Number(data.duplicates) || 0,
        error: typeof data.error === 'string' ? data.error.slice(0, 250) : '' };
      run = '';
      if (data.needsReconnect === true) requireReconnect(last.error);
      else if (data.needsAttention === true) enabled = false;
    }
    if (enabled && !run && !data.done && clock() >= due) {
      run = randomUUID();
      due = clock() + 30000;
    }
    return { enabled, run, rooms:enabled ? [...rooms] : [] };
  }
  function requireRun(token) {
    if (!enabled || !run || token !== run || !connected()) throw fail(409, 'Lượt LIVE đã dừng.');
  }
  return { status, toggle, worker, requireRun };
}
