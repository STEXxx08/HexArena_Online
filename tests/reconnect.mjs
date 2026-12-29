import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { defaultBotForMode } from '../docs/stage/roster.mjs';
import { decodeBinaryFrame } from '../docs/stage/live-transport.js';
import { WebSocket } from 'ws';
import { recordAbandonment, isAbandoned, abandonmentFactor } from '../server/takeover.mjs';

const hour = 3600000;
const p = {};
for (const n of [2400, 2879, 2880, 7200]) {
  assert.equal(isAbandoned({ offlineTicks: n, playedTicks: 7200 }), n >= 2880);
}
for (const n of [0, 100, 959, 960, 2400]) {
  assert.equal(isAbandoned({ offlineTicks: n, playedTicks: 2400 }), n >= 960);
}
assert.equal(isAbandoned({ offlineTicks: 0, playedTicks: 0 }), false);
for (const t of [0, hour, 5 * hour]) recordAbandonment(p, String(t), t);
recordAbandonment(p, String(hour), 5 * hour);
assert.equal(p.abandonmentBadgeUntil, undefined);
recordAbandonment(p, 'fourth', 5 * hour + 1);
assert.equal(p.abandonmentBadgeUntil, 77 * hour + 1);
assert.equal(abandonmentFactor(true, 'win', 20), 0.5);
assert.equal(abandonmentFactor(true, 'loss', -20), 1);
assert.equal(abandonmentFactor(true, 'draw', 10), 1);
assert.equal(abandonmentFactor(false, 'win', 20), 1);

const mode = process.argv[2] || 'classic';
const series = process.argv.includes('--series');
const port = 18781 + Number(series) + ['classic', 'payload', 'crown'].indexOf(mode) * 10;
const server = spawn(process.execPath, ['online_server.mjs'], {
  env: { ...process.env, HEX_HOST: '127.0.0.1', HEX_PORT: String(port),
    HEX_MATCH_STEPS: series || process.argv.includes('--badge') ? '120' : '320', HEX_SERIES_GAP_MS: '900', HEX_BP_VOTE_MS: '2000', HEX_PLAYER_BOTS_CONFIG: '', HEX_DEBUG_MULTI: '0',
    HEX_DATA_DIR: mkdtempSync('bin/test-reconnect-') },
  windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
});
const sockets = [];
async function connect(name, token) {
  const ws = new WebSocket('ws://127.0.0.1:' + port);
  sockets.push(ws);
  const messages = [];
  ws.on('message', (bytes, binary) => messages.push(binary ? { type: 'frame', bytes } : JSON.parse(bytes)));
  await once(ws, 'open');
  function send(message) { ws.send(JSON.stringify(message)); }
  async function wait(type, accept = () => true) {
    const deadline = Date.now() + 35000;
    while (Date.now() < deadline) {
      while (messages.length) {
        const m = messages.shift();
        if (m.type === type && accept(m)) return m;
        if (m.type === 'error') throw Error(m.message);
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error('timeout ' + name + ' ' + type);
  }
  send({ type: 'hello', token, profile: { name } });
  const profile = await wait('profile_sync');
  return { ws, send, wait, ...profile };
}

try {
  await once(server.stdout, 'data');
  server.stdout.on('data', b => { if (/takeover|failed/.test(b)) console.log(String(b)); });
  const a = await connect('Host');
  const b = await connect('Guest');
  a.send({ type: 'create_room', preset: 'coop_2v3_1bot', gameMode: mode, botId: defaultBotForMode(mode), enableBp: !series && !process.argv.includes('--badge'), seriesMode: series ? 'bo3' : 'bo1' });
  const { room } = await a.wait('room');
  b.send({ type: 'join_room', roomId: room.id });
  await b.wait('room');
  b.send({ type: 'toggle_ready' });
  await a.wait('room', d => d.room.seats[1]?.ready);
  a.send({ type: 'start_match' });
  if (process.argv.includes('--badge')) {
    let guest = b;
    for (let game = 1; game <= 3; game++) {
      await a.wait('match_start');
      guest.ws.terminate();
      for (let tick = 0; tick < 60; tick++) await a.wait('frame');
      guest = await connect('Guest', b.token);
      const result = await guest.wait('match_over');
      assert.equal(isAbandoned(result.attendance), true);
      assert.equal(result.attendance.abandoned, true);
      const post = await guest.wait('room', d => !d.room.inGame);
      assert.equal(post.room.seats[1].deserterUntil > Date.now(), game === 3);
      console.log('game', game, result.attendance, 'badge', post.room.seats[1].deserterUntil);
      if (game < 3) {
        await a.wait('room', d => !d.room.inGame);
        guest.send({ type: 'toggle_ready' });
        await a.wait('room', d => d.room.seats[1]?.ready);
        a.send({ type: 'start_match' });
      }
    }
  } else if (series) {
    await a.wait('match_start');
    const missFirst = process.argv.includes('--miss-first');
    if (missFirst) b.ws.terminate();
    const first = await a.wait('match_over');
    assert.equal(first.ratingDelta, null);
    assert.equal(first.attendance, undefined);
    if (!missFirst) b.ws.terminate();
    await a.wait('match_start', m => m.series.gameIndex === 2);
    const guest = await connect('Guest', b.token);
    const second = await guest.wait('match_start');
    assert.equal(second.series.gameIndex, 2);
    assert.equal(second.humanSlot, mode === 'classic' ? 4 : 3);
    const final = await guest.wait('match_over', m => m.series.seriesOver);
    assert.equal(final.ratingDelta.isSeries, true);
    if (missFirst) assert.ok(final.attendance.offlineTicks >= 115);
    assert.equal(final.attendance.abandoned, missFirst && final.series.gameIndex === 2);
    if (mode !== 'payload') assert.equal(final.attendance.playedTicks, 120 * final.series.gameIndex);
    console.log('series attendance', final.attendance);
    assert.equal(final.ratingDelta.mode, 'pve');
    console.log(mode, 'series recovery OK', final.series.gameIndex);
  } else {
    await a.wait('bp_vote_start');
    a.send({ type: 'bp_vote', targetSlot: 1 });
    b.send({ type: 'bp_vote', targetSlot: 1 });
    await b.wait('bp_swap_start');
    b.ws.terminate();
    await a.wait('match_start');
    a.send({ type: 'leave_match' });
    await a.wait('error');
    await a.wait('control_status', d => d.states[1] === 'ai');
    const positions = new Set();
    for (let i = 0; i < 30; i++) {
      const { bytes } = await a.wait('frame');
      const frame = decodeBinaryFrame(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), 0);
      positions.add(frame.stateLine.split('|')[2].trim().split(' ').slice(0, 2).join(','));
    }
    assert.ok(positions.size > 1, 'baseline must move the disconnected player');
    const back = await connect('Guest', b.token);
    assert.equal(back.resumed, true);
    assert.equal((await back.wait('match_start')).humanSlot, 1);
    await back.wait('frame');
    await a.wait('control_status', d => d.states[1] === '');
    const refresh = await connect('Host', a.token);
    assert.equal(refresh.resumed, true);
    await a.wait('session_replaced');
    assert.equal((await refresh.wait('match_start')).humanSlot, 0);
    back.ws.terminate();
    await refresh.wait('control_status', d => d.states[1] === 'ai');
    if (mode === 'payload') {
      await refresh.wait('match_start', d => d.payloadHalf === 1);
      await refresh.wait('control_status', d => d.states[4] === 'ai');
      const defender = await connect('Guest', b.token);
      assert.equal((await defender.wait('match_start')).humanSlot, 4);
      defender.ws.terminate();
      await refresh.wait('control_status', d => d.states[4] === 'ai');
    }
    const end = await refresh.wait('match_over');
    assert.equal(end.normal, true);
    await refresh.wait('room', d => !d.room.inGame && !d.room.seats[1]);
    const after = await connect('Guest', b.token);
    assert.equal(after.resumed, false);
    const stats = await (await fetch('http://127.0.0.1:' + port + '/api/player-stats?id=' + b.player.id + '&ladder=pve')).json();
    assert.equal(stats.lifetime[mode].games, 1);
    assert.ok(Number.isFinite(stats.recent[0].eloDelta));
    if (mode === 'payload') {
      after.send({ type: 'join_room', roomId: room.id });
      const rejoined = await after.wait('room');
      assert.equal(rejoined.room.seats[1].deserterUntil, 0); // Three drops in one game.
    }
    console.log(mode, 'Reconnect and offline settlement OK', stats.recent[0].rating, stats.recent[0].eloDelta);
  }
} finally {
  for (const ws of sockets) ws.terminate();
  server.kill();
}
