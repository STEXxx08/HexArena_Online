import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { WebSocket } from 'ws';

import {
  PAYLOAD_TURRET_PRESETS,
  locked,
  rotateCrownBo3Seats,
  rotateCrownBo3Slot,
  rotatePayloadBo3Seats,
  rotatePayloadBo3Slot,
  unifiedFillSlots,
} from '../docs/stage/roster.mjs';

// 1. Unit tests for roster.mjs helpers
{
  assert.deepEqual(unifiedFillSlots('classic'), [2, 5]);
  assert.deepEqual(unifiedFillSlots('payload'), [2, 5]);
  assert.deepEqual(unifiedFillSlots('crown'), [1, 3, 5]);

  const empty = new Array(6).fill(null);
  assert.equal(locked(empty, 2, 'pvp', 'payload', false), false);
  assert.equal(locked(empty, 2, 'pvp', 'payload', true), true);
  assert.equal(locked(empty, 5, 'pvp', 'payload', true), true);
  assert.equal(locked(empty, 1, 'pvp', 'payload', true), false);
  assert.equal(locked(empty, 1, 'pvp', 'crown', true), true);
  assert.equal(locked(empty, 3, 'pvp', 'crown', true), true);
  assert.equal(locked(empty, 5, 'pvp', 'crown', true), true);
  assert.equal(locked(empty, 0, 'pvp', 'crown', true), false);

  // Payload BO3 rotation: AB -> BC -> CA + swap first attacker
  const g1 = ['XA', 'XB', 'XC', 'YA', 'YB', 'YC'];
  const g2 = rotatePayloadBo3Seats(g1);
  assert.deepEqual(g2, ['YB', 'YC', 'YA', 'XB', 'XC', 'XA']);
  const g3 = rotatePayloadBo3Seats(g2);
  assert.deepEqual(g3, ['XC', 'XA', 'XB', 'YC', 'YA', 'YB']);
  for (let i = 0; i < 6; i++) {
    assert.equal(g2[rotatePayloadBo3Slot(i)], g1[i]);
    assert.equal(g3[rotatePayloadBo3Slot(rotatePayloadBo3Slot(i))], g1[i]);
  }

  // Crown BO3 rotation: Blue/Red/Green -> Green/Blue/Red -> Red/Green/Blue
  const c1 = ['X0', 'X1', 'Y0', 'Y1', 'Z0', 'Z1'];
  const c2 = rotateCrownBo3Seats(c1);
  assert.deepEqual(c2, ['Z0', 'Z1', 'X0', 'X1', 'Y0', 'Y1']);
  const c3 = rotateCrownBo3Seats(c2);
  assert.deepEqual(c3, ['Y0', 'Y1', 'Z0', 'Z1', 'X0', 'X1']);
  for (let i = 0; i < 6; i++) {
    assert.equal(c2[rotateCrownBo3Slot(i)], c1[i]);
    assert.equal(c3[rotateCrownBo3Slot(rotateCrownBo3Slot(i))], c1[i]);
  }
}

// 2. Integration tests against online_server.mjs
const port = '18765';
const server = spawn(process.execPath, ['online_server.mjs'], {
  env: {
    ...process.env,
    HEX_PORT: port,
    HEX_HOST: '127.0.0.1',
    HEX_DATA_DIR: mkdtempSync('bin/test-features-'),
    HEX_MATCH_STEPS: '60',
    HEX_SERIES_GAP_MS: '600',
    HEX_PLAYER_BOTS_CONFIG: '',
  },
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
});
const sockets = [];
async function connect(name) {
  const ws = new WebSocket('ws://127.0.0.1:' + port);
  sockets.push(ws);
  await once(ws, 'open');
  function ask(msg, type, ok = () => true) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout: ' + type)), 40000);
      function receive(bytes, binary) {
        if (binary) return;
        const d = JSON.parse(bytes);
        if (d.type === 'error' || (d.type === type && ok(d))) {
          clearTimeout(timer);
          ws.off('message', receive);
          if (d.type !== type) reject(new Error(d.message));
          else resolve(d);
        }
      }
      ws.on('message', receive);
      if (msg) ws.send(JSON.stringify(msg));
    });
  }
  await ask({ type: 'hello', profile: { name } }, 'profile_sync');
  return ask;
}

try {
  await once(server.stdout, 'data');
  const p1 = await connect('HostA');
  // Test default PlayerXXXX generation on server when no name provided
  const anonWs = new WebSocket('ws://127.0.0.1:' + port);
  sockets.push(anonWs);
  await once(anonWs, 'open');
  const anonSync = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout: anon profile_sync')), 10000);
    anonWs.on('message', (bytes, binary) => {
      if (binary) return;
      const d = JSON.parse(bytes);
      if (d.type === 'profile_sync') { clearTimeout(timer); resolve(d); }
    });
    anonWs.send(JSON.stringify({ type: 'hello', profile: {} }));
  });
  assert.match(anonSync.player.name, /^Player\d{4}$/);
  // Reconnecting with same token & no name keeps the same name (does not re-roll)
  const anonResync = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout: anon resync')), 10000);
    anonWs.on('message', (bytes, binary) => {
      if (binary) return;
      const d = JSON.parse(bytes);
      if (d.type === 'profile_sync') { clearTimeout(timer); resolve(d); }
    });
    anonWs.send(JSON.stringify({ type: 'hello', token: anonSync.token, profile: {} }));
  });
  assert.equal(anonResync.player.name, anonSync.player.name);

  const p2 = await connect('GuestB');
  const p3 = await connect('GuestC');
  const p4 = await connect('GuestD');
  const p5 = await connect('GuestE');

  // --- Test A: Payload PvP 4 humans + 2 unified fill AI preset ---
  const created = await p1({
    type: 'create_room',
    gameMode: 'payload',
    roomMode: 'pvp',
    preset: 'pvp_4v2_fill',
    botId: 's2p_baseline_stock',
    seriesMode: 'bo3',
    enableBp: false,
  }, 'room');
  let rm = created.room;
  assert.equal(rm.gameMode, 'payload');
  assert.equal(rm.roomMode, 'pvp');
  assert.equal(rm.seriesMode, 'bo3');
  assert.equal(rm.unifiedFillAi, true);
  assert.equal(rm.steps, 60);
  assert.equal(rm.seats[2]?.type, 'bot');
  assert.equal(rm.seats[5]?.type, 'bot');
  assert.equal(rm.seats[2]?.botId, 's2p_baseline_stock');
  assert.equal(rm.seats[5]?.botId, 's2p_baseline_stock');

  // Synced removal on slot 2 clears BOTH slot 2 and slot 5
  const cleared = await p1({ type: 'set_seat_bot', slot: 2, botId: null }, 'room');
  assert.equal(cleared.room.seats[2], null);
  assert.equal(cleared.room.seats[5], null);
  assert.equal(cleared.room.unifiedFillAi, true);

  // Other player cannot sit in locked slot 2 or slot 5 even when empty
  await p2({ type: 'join_room', roomId: rm.id }, 'room');
  await p2({ type: 'select_seat', slot: 2 }, 'error');
  await p2({ type: 'select_seat', slot: 5 }, 'error');

  // Joining skips locked slots 2 & 5 and fills 3, 4; 5th player cannot join because slots 2 & 5 are locked
  await p3({ type: 'join_room', roomId: rm.id }, 'room');
  const j4 = await p4({ type: 'join_room', roomId: rm.id }, 'room');
  assert.deepEqual(j4.room.seats.map((s) => s?.type || null), ['human', 'human', null, 'human', 'human', null]);
  await p5({ type: 'join_room', roomId: rm.id }, 'error');

  // Host sets AI on slot 5 -> BOTH slot 2 and slot 5 get that AI simultaneously
  const synced = await p1({ type: 'set_seat_bot', slot: 5, botId: 's2p_baseline_stock' }, 'room');
  assert.equal(synced.room.seats[2]?.botId, 's2p_baseline_stock');
  assert.equal(synced.room.seats[5]?.botId, 's2p_baseline_stock');

  // Cannot enable unifiedFillAi when a human occupies a fill slot
  await p1({ type: 'set_room_options', unifiedFillAi: false }, 'room', (d) => d.room.unifiedFillAi === false);
  await p1({ type: 'set_seat_bot', slot: 2, botId: null }, 'room');
  await p2({ type: 'select_seat', slot: 2 }, 'room', (d) => d.room.seats[2]?.name === 'GuestB');
  await p1({ type: 'set_room_options', unifiedFillAi: true }, 'error');
  await p2({ type: 'select_seat', slot: 1 }, 'room', (d) => d.room.seats[1]?.name === 'GuestB');
  await p1({ type: 'apply_preset', preset: 'pvp_4v2_fill', botId: 's2p_baseline_stock' }, 'room', (d) => d.room.unifiedFillAi === true);

  // Run Payload BO3 match and verify rotation & restoration!
  await p2({ type: 'toggle_ready' }, 'room', (d) => d.room.seats[1]?.ready);
  await p3({ type: 'toggle_ready' }, 'room', (d) => d.room.seats[3]?.ready);
  await p4({ type: 'toggle_ready' }, 'room', (d) => d.room.seats[4]?.ready);
  const observer = await connect('Observer');
  const liveGame = (d) => d.games.find(([id]) => id === rm.id)?.[1];
  const firstUpdate = observer(null, 'lobby_scores', d => liveGame(d)?.seconds >= 1);
  const halftime = observer(null, 'lobby', d => d.rooms.some(r => r.id === rm.id && r.phase === 'halftime'));
  const secondUpdate = observer(null, 'lobby_scores', d => liveGame(d)?.attack === 1);
  const startG1H0 = await p1({ type: 'start_match' }, 'match_start');
  assert.equal(startG1H0.mode, 'payload');
  assert.equal(startG1H0.payloadHalf, 0);
  assert.equal(startG1H0.series?.gameIndex, 1);

  // Wait for game 1 half 1 and game 1 match_over + series_gap room update
  const startG1H1 = await p1(null, 'match_start', (d) => d.payloadHalf === 1);
  assert.equal(startG1H1.payloadHalf, 1);
  const roomG2P = p1(null, 'room', (d) => d.room.series?.gameIndex === 2);
  const first = liveGame(await firstUpdate);
  assert.equal(first.attack, 0);
  assert.equal(first.best[1], null);
  assert.ok(first.best[0] >= first.progress);
  const gap = (await halftime).rooms.find(r => r.id === rm.id).live;
  assert.equal(gap.attack, null);
  assert.equal(gap.seconds, 5); // server_engine clamps short tests to 100 ticks at 20 Hz.
  const second = liveGame(await secondUpdate);
  assert.equal(second.best[0], gap.best[0]);
  assert.ok(second.seconds >= gap.seconds && second.best[1] >= second.progress);
  const overG1 = await p1(null, 'match_over');
  assert.equal(overG1.mode, 'payload');
  assert.equal(overG1.series?.gameIndex, 1);
  assert.equal(overG1.series?.seriesOver, false);

  // Game 2 enters series_gap with rotated seats (HostA moved from slot 0 -> slot 5, i.e., Red B3!)
  const roomG2 = await roomG2P;
  assert.equal(roomG2.room.seats[5]?.name, 'HostA');
  assert.equal(roomG2.room.seats[3]?.name, 'GuestB');
  assert.equal(roomG2.room.seats[4]?.type, 'bot');
  assert.equal(roomG2.room.seats[0]?.name, 'GuestD');
  assert.equal(roomG2.room.seats[1]?.type, 'bot');
  assert.equal(roomG2.room.seats[2]?.name, 'GuestC');

  // A gap is still part of the match. Finish the series and verify restoration.
  async function finishSeries() {
    await p1({ type: 'abort_series' }, 'error');
    const lobby = p1(null, 'room', d => d.room.phase === 'lobby' && !d.room.series);
    let result;
    do {
      result = await p1(null, 'match_over');
      assert.equal(result.normal, true);
    } while (!result.series.seriesOver);
    assert.equal(result.ratingDelta, null); // Mixed PvP with fill bots remains unranked.
    return { room: (await lobby).room, games: result.series.gameIndex };
  }
  const restored = await finishSeries();
  assert.equal(restored.room.seats[0]?.name, 'HostA');
  assert.equal(restored.room.seats[1]?.name, 'GuestB');
  assert.equal(restored.room.seats[2]?.type, 'bot');
  assert.equal(restored.room.seats[3]?.name, 'GuestC');
  assert.equal(restored.room.seats[4]?.name, 'GuestD');
  assert.equal(restored.room.seats[5]?.type, 'bot');

  // --- Test B: Crown PvP 4 humans vs 2 AI preset + Crown unifiedFillAi + Crown BO3 ---
  await p1({ type: 'set_room_options', gameMode: 'crown', seriesMode: 'bo3' }, 'room', (d) => d.room.gameMode === 'crown');
  // Move p4 out of Green [4, 5] first so 4v2 crown preset succeeds (currently p1=0, p2=1, p3=3, p4=4)
  await p1({ type: 'set_seat_bot', slot: 2, botId: null }, 'room');
  await p4({ type: 'select_seat', slot: 2 }, 'room', (d) => d.room.seats[2]?.name === 'GuestD');
  const crown4v2 = await p1({ type: 'apply_preset', preset: 'pvp_4v2_crown', botId: 's2c_baseline_basic' }, 'room');
  assert.deepEqual(crown4v2.room.seats.map((s) => s?.type || null), ['human', 'human', 'human', 'human', 'bot', 'bot']);
  assert.equal(crown4v2.room.seats[4]?.botId, 's2c_baseline_basic');
  assert.equal(crown4v2.room.seats[5]?.botId, 's2c_baseline_basic');

  // Test Crown unified fill AI (locks 1, 3, 5): first rejected because humans sit in 1 & 3
  await p1({ type: 'set_room_options', unifiedFillAi: true }, 'error');
  await p2({ type: 'leave_room' }, 'room_left');
  await p3({ type: 'leave_room' }, 'room_left');
  await p1({ type: 'apply_preset', preset: 'pvp6' }, 'room');
  // Now p1 at 0, p4 at 2 -> join p5 into 1? No, turn on unifiedFillAi first so slots 1,3,5 lock!
  const crownUni = await p1({ type: 'set_room_options', unifiedFillAi: true }, 'room', (d) => d.room.unifiedFillAi === true);
  assert.equal(crownUni.room.unifiedFillAi, true);
  const p5Join = await p5({ type: 'join_room', roomId: rm.id }, 'room');
  assert.equal(p5Join.room.seats[4]?.name, 'GuestE'); // skipped locked 1 & 3!
  const crownSynced = await p1({ type: 'set_seat_bot', slot: 3, botId: 's2c_baseline_basic' }, 'room');
  assert.equal(crownSynced.room.seats[1]?.botId, 's2c_baseline_basic');
  assert.equal(crownSynced.room.seats[3]?.botId, 's2c_baseline_basic');
  assert.equal(crownSynced.room.seats[5]?.botId, 's2c_baseline_basic');

  // Start Crown BO3 and verify team rotation Blue -> Red -> Green!
  await p4({ type: 'toggle_ready' }, 'room', (d) => d.room.seats[2]?.ready);
  await p5({ type: 'toggle_ready' }, 'room', (d) => d.room.seats[4]?.ready);
  const crownUpdate = observer(null, 'lobby_scores', d => d.games.some(([, g]) => g.scores?.length === 3));
  const cStart1 = await p1({ type: 'start_match' }, 'match_start');
  assert.equal(cStart1.mode, 'crown');
  assert.equal(cStart1.series?.gameIndex, 1);
  const cRoom2P = p1(null, 'room', (d) => d.room.series?.gameIndex === 2);
  assert.equal((await crownUpdate).games[0][1].scores.length, 3);
  const cOver1 = await p1(null, 'match_over');
  assert.equal(cOver1.mode, 'crown');
  assert.equal(cOver1.series?.seriesOver, false);
  const stats = await (await fetch('http://127.0.0.1:' + port + '/api/player-stats?id=' + cOver1.player.id)).json();
  assert.equal(stats.groups.all.games, restored.games + 1);
  assert.equal(stats.lifetime.all.games, restored.games + 1);
  assert.equal(stats.lifetime.defense.games, restored.games - 1);
  assert.equal(stats.groups.payload.games, restored.games);
  assert.equal(stats.groups.attack.games, restored.games);
  assert.equal(stats.groups.defense.games, restored.games - 1);
  assert.equal(stats.groups.crown.games, 1);
  assert.equal(stats.recent[restored.games].eloDelta, null);
  assert.ok(stats.recent[1].seriesId);
  assert.equal(stats.recent[1].seriesId, overG1.series.statsId);
  const cRoom2 = await cRoom2P;
  // Team X (HostA at 0) rotated Blue(0) -> Red(2); Team Y (GuestD at 2) -> Green(4); Team Z (GuestE at 4) -> Blue(0)
  assert.equal(cRoom2.room.seats[2]?.name, 'HostA');
  assert.equal(cRoom2.room.seats[4]?.name, 'GuestD');
  assert.equal(cRoom2.room.seats[0]?.name, 'GuestE');

  const cRestored = await finishSeries();
  assert.equal(cRestored.room.seats[0]?.name, 'HostA');
  assert.equal(cRestored.room.seats[2]?.name, 'GuestD');
  assert.equal(cRestored.room.seats[4]?.name, 'GuestE');

  // --- Test C: Payload Human Turret AI (presets + standalone C++ compile/verify + delete) ---
  assert.equal(PAYLOAD_TURRET_PRESETS.length, 4);
  assert.deepEqual(PAYLOAD_TURRET_PRESETS.map((p) => p.id), ['default', 's2p_mid_balanced', 's2p_strong_melee', 's2p_strong_sniper']);

  const apiBase = `http://127.0.0.1:${port}`;
  // Get auth session token for a fresh player
  const sessResp = await fetch(`${apiBase}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'TurretTester' }),
  });
  const sessData = await sessResp.json();
  assert.equal(sessResp.status, 200);
  assert.ok(sessData.token);
  assert.equal(sessData.player.turretBotId, 'default');

  // Switch room back to payload and test preset turret selection via WS
  await p4({ type: 'leave_room' }, 'room_left');
  await p5({ type: 'leave_room' }, 'room_left');
  await p1({ type: 'set_room_options', gameMode: 'payload', roomMode: 'pve', seriesMode: 'bo1' }, 'room', (d) => d.room.gameMode === 'payload');
  const setPresetTurret = await p1({ type: 'update_profile', profile: { turretBotId: 's2p_strong_sniper' } }, 'room');
  assert.equal(setPresetTurret.room.seats[0]?.turretBotId, 's2p_strong_sniper');

  // Invalid standalone turret (does not handle HEXARENA_TURRET 1) must be rejected (use separate session to avoid 5s cooldown)
  const badSessResp = await fetch(`${apiBase}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'BadTurretUser' }),
  });
  const badSess = await badSessResp.json();
  const badTurretResp = await fetch(`${apiBase}/api/turret/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${badSess.token}` },
    body: JSON.stringify({
      name: 'BadTurret',
      code: '#include <iostream>\nint main(){ return 0; }\n',
    }),
  });
  assert.equal(badTurretResp.status, 400);

  // Valid standalone turret using hexarena.hpp + turret::run
  const goodTurretCode = `#include "hexarena.hpp"
#include <iostream>
#include <string>
int main() {
  std::string hdr;
  if (!std::getline(std::cin, hdr)) return 0;
  if (!hdr.empty() && hdr.back() == '\\r') hdr.pop_back();
  if (hdr != "HEXARENA_TURRET 1") return 0;
  return turret::run([](const turret::Observation& o) -> int {
    for (int i = 0; i < 3; ++i) {
      if (o.units[i].visible) return int(hexarena::norm_mdeg(hexarena::atan2_mdeg(o.units[i].y - o.y, o.units[i].x - o.x)));
    }
    return turret::HOLD;
  });
}
`;
  const goodTurretResp = await fetch(`${apiBase}/api/turret/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessData.token}` },
    body: JSON.stringify({ name: 'MyCustomTurret', code: goodTurretCode }),
  });
  const goodTurretData = await goodTurretResp.json();
  assert.equal(goodTurretResp.status, 200, `standalone turret compile failed: ${JSON.stringify(goodTurretData)}`);
  assert.equal(goodTurretData.ok, true);
  assert.equal(goodTurretData.player.turretBotId, 'standalone');
  assert.equal(goodTurretData.standaloneTurret?.name, 'MyCustomTurret');

  // Verify GET /api/turret/options reflects standalone turret
  const optResp = await fetch(`${apiBase}/api/turret/options`, {
    headers: { Authorization: `Bearer ${sessData.token}` },
  });
  const optData = await optResp.json();
  assert.equal(optData.turretBotId, 'standalone');
  assert.equal(optData.standaloneTurret?.status, 'ready');

  // Verify DELETE /api/turret removes standalone turret and resets turretBotId to default
  const delResp = await fetch(`${apiBase}/api/turret`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${sessData.token}` },
  });
  const delData = await delResp.json();
  assert.equal(delResp.status, 200);
  assert.equal(delData.player.turretBotId, 'default');
  assert.equal(delData.player.standaloneTurret, null);

  console.log('All new lobby/preset/unifiedFillAi/BO3/turretAI tests PASSED!');
} finally {
  for (const ws of sockets) ws.terminate();
  server.kill();
}
