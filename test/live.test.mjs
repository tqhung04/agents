import test from 'node:test';
import assert from 'node:assert/strict';
import { createLive } from '../live.mjs';

test('LIVE schedules once every 30s, leases a single worker, invalidates pending writes when OFF', () => {
  let time = 100000;
  const state = createLive(new Set(['R&D']), () => time);
  const id = '00000000-0000-4000-a000-000000000001';
  const tick = extra => state.worker({id,...extra});
  assert.equal(tick().run, '');
  state.toggle(true);
  const first = tick().run;
  assert.ok(first);
  assert.equal(tick().run, first);
  assert.equal(state.worker({id:'00000000-0000-4000-a000-000000000002'}).run, '');
  state.requireRun(first);
  assert.equal(tick({done:first,created:1}).run,'');
  for (let i=0;i<29;i++) { time+=1000; assert.equal(tick().run,''); }
  time+=1000;
  const second=tick().run;
  assert.ok(second && second !== first);
  state.toggle(false);
  assert.throws(()=>state.requireRun(second));
  time+=60000;
  assert.equal(tick().run,'');
  assert.equal(state.status().last.created,1);
  assert.throws(()=>createLive(new Set()).toggle(true));
});

test('lost Chrome or replacement Mac worker needs an explicit reconnect', () => {
  let time = 0;
  const state = createLive(new Set(['R&D']), () => time);
  const first = '00000000-0000-4000-a000-000000000001';
  const second = '00000000-0000-4000-a000-000000000002';
  const tick = (id, extra={}) => state.worker({id,mode:'existing', ...extra});
  tick(first);
  state.toggle(true);
  const token = tick(first).run;
  assert.ok(token);
  assert.equal(tick(first,{browserLost:true}).run,'');
  assert.throws(() => state.requireRun(token));
  assert.equal(state.status().reconnect,true);
  time += 40000;
  assert.equal(tick(first).run,'');
  state.toggle(true);
  const newRun = tick(first).run;
  tick(first,{done:newRun,needsReconnect:true,error:'Chưa cấp quyền'});
  assert.equal(tick(first).run,'');
  state.toggle(true);
  tick(first);
  time += 15000;
  assert.equal(tick(second).run,'');
  assert.equal(state.status().enabled,false);
  state.toggle(true);
  assert.ok(tick(second).run);
});
