import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { WebSocket } from 'ws';

const port = '18764';
const server = spawn(process.execPath, ['online_server.mjs'], {
  env: { ...process.env, HEX_PORT: port, HEX_HOST: '127.0.0.1', HEX_DATA_DIR: mkdtempSync('bin/test-v34-'),
    HEX_MATCH_STEPS: '100', HEX_PLAYER_BOTS_CONFIG: '' },
  windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
});
const sockets = [];
async function connect(name) {
  const ws = new WebSocket('ws://127.0.0.1:' + port);
  sockets.push(ws);
  await once(ws, 'open');
  function ask(msg, type, ok = () => true) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout: ' + type)), 15000);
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
  const host = await connect('Alpha');
  const second = await connect('Beta');
  const third = await connect('Gamma');
  let { room } = await host({ type: 'create_room', mapId: 'riverside', teamName: '星海',
    preset: 'coop_2v3_1bot', botId: 'corona_0', enableBp: false }, 'room');
  const roomId = room.id;
  assert.deepEqual(room.teamNames, ['星海', '日冕']);
  assert.deepEqual(room.seats.slice(2).map(s => s.botId), ['baseline','corona_0','corona_1','corona_2']);
  assert.equal((await second({ type: 'list_rooms' }, 'lobby')).rooms[0].mapId, 'riverside');
  await host({ type: 'set_seat_bot', slot: 1, botId: 'eclipse_1' }, 'error');
  await host({ type: 'set_seat_bot', slot: 3 }, 'room');
  await host({ type: 'select_seat', slot: 3 }, 'error');
  await second({ type: 'join_room', roomId }, 'room');
  await third({ type: 'join_room', roomId }, 'error');
  await host({ type: 'set_seat_bot', slot: 3, botId: 'team_atlas_1' }, 'error');
  await host({ type: 'apply_preset', preset: 'coop_2v3_1bot', botId: 'eclipse_0' }, 'error');
  const atlas = await host({ type: 'set_lineup', botId: 'team_atlas_0' }, 'room', d => d.room.teamNames[1] === 'Atlas');
  assert.deepEqual(atlas.room.seats.slice(3).map(s => s.botId), ['team_atlas_0','team_atlas_1','team_atlas_2']);
  await host({ type: 'set_seat_bot', slot: 4, botId: 'baseline' }, 'error');
  await host({ type: 'set_seat_bot', slot: 4 }, 'room', d => d.room.seats.slice(3).every(s => !s));
  await host({ type: 'apply_preset', preset: 'coop_2v3_1bot', botId: 'eclipse_0', wholeTeam: true }, 'room',
    d => d.room.teamNames[1] === '月蚀');
  await host({ type: 'set_room_options', mapId: 'crosshair' }, 'room', d => d.room.mapId === 'crosshair');
  await second({ type: 'set_team_name', name: '青云' }, 'room', d => d.room.teamNames[0] === '青云');
  await second({ type: 'toggle_ready' }, 'room', d => d.room.seats[1].ready);
  const start = await host({ type: 'start_match' }, 'match_start');
  assert.equal(start.map.walls.length, 13);
  assert.deepEqual(start.teamNames, ['青云', '月蚀']);
  assert.match(start.players[0], /Alpha$/);
  assert.match(start.players[3], /望$/);
  const end = await host(null, 'match_over');
  assert.equal(end.normal, true);
  assert.equal(end.ratingDelta?.mode, 'pve');
  const query = async ladder => (await fetch('http://127.0.0.1:' + port + '/api/player-stats?id=' + end.player.id + '&ladder=' + ladder)).json();
  const profile = await query('pve');
  assert.equal(profile.groups.classic.games, 1);
  assert.equal(profile.lifetime.classic.games, 1);
  assert.equal(profile.recent[0].eloDelta, end.ratingDelta.delta);
  assert.equal(profile.recent[0].rating, end.ratingDelta.matchRating);
  assert.equal((await query('pvp')).groups.all.games, 0);
  assert.equal((await query('invalid')).ok, false);
  const postPveElo = end.ratingDelta.after;
  const postPvpElo = Math.round(end.player.pvp.elo);

  // 对战 AI -> 真人对战：直接可切，踢出月蚀，切换显示 ELO 为真人 ELO
  const switchedPvp = await host({ type: 'set_room_options', roomMode: 'pvp' }, 'room', d => d.room.roomMode === 'pvp');
  assert.deepEqual(switchedPvp.room.seats.slice(3), [null, null, null]);
  assert.equal(switchedPvp.room.seats[0].elo, postPvpElo);
  await host({ type: 'set_seat_bot', slot: 3, botId: 'corona_0' }, 'error');
  await host({ type: 'set_lineup', botId: 'eclipse_0' }, 'error');

  // 真人对战：红方允许坐真人，且红方有真人时不可切回对战 AI
  await second({ type: 'select_seat', slot: 3 }, 'room', d => d.room.seats[3]?.name === 'Beta');
  await host({ type: 'set_room_options', roomMode: 'pve' }, 'error');

  // 真人对战：两队各至少 1 真人才能开局；若全真人在蓝方、红方全 AI 不可开局
  await second({ type: 'select_seat', slot: 1 }, 'room', d => d.room.seats[1]?.name === 'Beta');
  await host({ type: 'set_seat_bot', slot: 3, botId: 'baseline' }, 'room');
  await host({ type: 'set_seat_bot', slot: 4, botId: 'baseline' }, 'room');
  await host({ type: 'set_seat_bot', slot: 5, botId: 'baseline' }, 'room');
  await second({ type: 'toggle_ready' }, 'room', d => d.room.seats[1]?.ready);
  await host({ type: 'start_match' }, 'error');

  // 红方无真人时可切回对战 AI，且显示 ELO 切回人机 ELO
  const switchedPve = await host({ type: 'set_room_options', roomMode: 'pve' }, 'room', d => d.room.roomMode === 'pve');
  assert.equal(switchedPve.room.seats[0].elo, postPveElo);

  // 直接创建真人对战房：蓝红各 1 真人 + 4 AI 可正常开局
  const pvpCreated = await third({ type: 'create_room', roomMode: 'pvp', enableBp: false }, 'room', d => d.room.roomMode === 'pvp');
  assert.equal(pvpCreated.room.botCount, 0);
  await second({ type: 'join_room', roomId: pvpCreated.room.id }, 'room');
  await second({ type: 'select_seat', slot: 3 }, 'room', d => d.room.seats[3]?.name === 'Beta');
  await third({ type: 'set_seat_bot', slot: 1, botId: 'baseline' }, 'room');
  await third({ type: 'set_seat_bot', slot: 2, botId: 'baseline' }, 'room');
  await third({ type: 'set_seat_bot', slot: 4, botId: 'baseline' }, 'room');
  await third({ type: 'set_seat_bot', slot: 5, botId: 'baseline' }, 'room');
  await second({ type: 'toggle_ready' }, 'room', d => d.room.seats[3]?.ready);
  await third({ type: 'start_match' }, 'match_start');
  await third(null, 'match_over');

  console.log('Room and match OK', start.teamNames, end.scoreA, end.scoreB, 'pveElo:', postPveElo, 'pvpElo:', postPvpElo);
} finally {
  for (const ws of sockets) ws.terminate();
  server.kill();
}
