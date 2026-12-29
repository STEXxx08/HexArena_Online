import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { WebSocket } from 'ws';

async function game(id, port, opponent, expectedMs, early = false) {
  const dir = mkdtempSync('bin/bp-live-');
  const config = dir + '/players.json';
  if (id) writeFileSync(config, JSON.stringify({
    tickMs: 80,
    players: [{ id, name: id, program: resolve('bin/player-bots/' + id), joinRoomMs: 0,
      readyDelayMinMs: 0, readyDelayMaxMs: 0, opponents: { type: 'top', percent: 30 } }],
  }));
  const server = spawn(process.execPath, ['online_server.mjs'], {
    env: { ...process.env, HEX_PORT: String(port), HEX_HOST: '127.0.0.1', HEX_DATA_DIR: dir,
      HEX_PLAYER_BOTS_CONFIG: id ? config : '', HEX_BP_VOTE_MS: id ? '10000' : '1500',
      HEX_BP_REVEAL_MS: '0', HEX_MATCH_STEPS: '100' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const sockets = [];
  async function connect(name) {
    const ws = new WebSocket('ws://127.0.0.1:' + port);
    sockets.push(ws);
    const inbox = [];
    ws.on('message', (bytes, binary) => { if (!binary) inbox.push(JSON.parse(bytes)); });
    await once(ws, 'open');
    const send = (type, data = {}) => ws.send(JSON.stringify({ type, ...data }));
    async function wait(type, test = () => true) {
      const start = Date.now();
      while (Date.now() - start < 13000) {
        while (inbox.length) {
          const msg = inbox.shift();
          if (msg.type === 'error') throw Error(msg.message);
          if (msg.type === type && test(msg)) return msg;
        }
        await new Promise(r => setTimeout(r, 10));
      }
      throw Error('timeout ' + id + ' ' + type);
    }
    send('hello', { profile: { name } });
    await wait('profile_sync');
    return { send, wait, vote: targetSlot => send('bp_vote', { targetSlot }) };
  }
  try {
    await once(server.stdout, 'data');
    server.stdout.resume();
    const a = await connect('Alpha');
    a.send('create_room', { preset: id ? 'coop_2v3_1bot' : 'coop3v3', botId: opponent,
      profile: { loadout: { body: 1, main: 0, sub: 3, move: 1, def: 1, ult: 1 } } });
    const { room } = await a.wait('room');
    const guests = [];
    if (!id) for (const name of ['Bravo','Charlie']) {
      const g = await connect(name);
      g.send('join_room', { roomId: room.id });
      await g.wait('room');
      g.send('toggle_ready');
      guests.push(g);
    }
    await a.wait('room', m => m.room.seats[1]?.ready && (id || m.room.seats[2]?.ready));
    a.send('start_match');
    const start = await a.wait('bp_vote_start');
    const t = Date.now();
    if (id) {
      if (early) a.vote(-1);
      const update = await a.wait('bp_vote_update', m => m.votes[1] === 1);
      const delay = Date.now() - t;
      assert.ok(delay >= expectedMs - 150 && delay < expectedMs + 700, String(delay));
      assert.equal(update.lockedTeams[0], early);
      const override = id === 'astra' && !early;
      if (override) {
        a.vote(1);
        await new Promise(r => setTimeout(r, 400));
      }
      const changedAt = Date.now();
      if (!early) a.vote(override ? 0 : -1);
      const locked = early ? update : await a.wait('bp_vote_update', m => m.lockedTeams[0]);
      if (override) {
        assert.ok(Date.now() - changedAt >= 950);
        assert.equal(locked.votes[1], 0);
        assert.deepEqual((await a.wait('bp_swap_start')).swapSlots, [0]);
        a.send('bp_swap', { loadout: start.initLoadouts[0] });
      }
      const done = await a.wait('bp_done');
      assert.equal(done.swappedSlot[0], override ? -1 : 1);
      console.log(id, delay, 'ms', locked.votes, 'swap', done.swappedSlot[0]);
    } else {
      a.vote(0);
      guests[0].vote(1);
      guests[1].vote(-1);
      const split = await a.wait('bp_vote_update', m => Object.keys(m.votes).length === 3);
      assert.equal(split.lockedTeams[0], false);
      guests[1].vote(1);
      const result = await a.wait('bp_swap_start');
      assert.deepEqual(result.swapSlots, [1]);
      assert.ok(Date.now() - t >= 1400);
      console.log('1:1 + pass -> 1:2, winner decided at deadline');
    }
  } finally {
    sockets.forEach(ws => ws.terminate());
    server.kill();
  }
}
await Promise.all([
  game(null, 18940, 'baseline'),
  game('astra', 18941, '6_2-Astra', 5000),
  game('solar', 18942, '6_2-Sol', 8000),
  game('cat', 18943, 'strong_ranged', 8000),
  game('astra', 18944, '6_2-Astra', 0, true),
  game('solar', 18945, '6_2-Sol', 1000, true),
  game('cat', 18946, 'strong_ranged', 1000, true),
]);
