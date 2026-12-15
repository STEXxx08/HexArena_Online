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
  console.log('Room and match OK', start.teamNames, end.scoreA, end.scoreB);
} finally {
  for (const ws of sockets) ws.terminate();
  server.kill();
}
