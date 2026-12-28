import assert from 'node:assert/strict';
import { chooseOpponent, loadPlayerBots, startPlayerBots } from '../server/player_bots.mjs';
import { defaultMapForMode, guest, locked, normalizeMode, teamOnly, unifiedFillSlots } from '../docs/stage/roster.mjs';

// 1) 校验正式 config/player-bots.json
const realCfg = loadPlayerBots('config/player-bots.json');
const byId = new Map(realCfg.players.map((p) => [p.id, p]));
for (const id of ['astra', 'solar', 'cat']) {
  assert.deepEqual(byId.get(id).gameModes, ['classic', 'payload', 'crown'], id);
}
for (const id of ['a-mao', 'a-gou']) {
  assert.deepEqual(byId.get(id).gameModes, ['classic'], id);
}
assert.equal(byId.get('astra').pvpWaitDissolveMs, 90000);
assert.equal(byId.get('astra').pvpRoomChance, 0.3);

// Seven entries give bands of 3 and 5. Only one executable is available per trial,
// so both edges and the no-fallback case can be checked without random sampling.
for (const [id, type, percent] of [
  ['astra', 'top', 30], ['solar', 'top', 70], ['cat', 'top', 70],
  ['a-mao', 'bottom', 30], ['a-gou', 'bottom', 30],
]) {
  const rule = byId.get(id).opponents;
  assert.deepEqual(rule, { type, percent });
  for (const size of [0, 1, 7, 10, 101]) {
    const entries = Array.from({ length: size }, (_, i) => ({ id: 'test-' + i }));
    const count = Math.ceil(size * percent / 100);
    for (let i = 0; i <= size; i++) {
      const db = {
        getBotLeaderboard(opts) {
          assert.deepEqual(opts, { mode: 'payload', includeUnplayed: true });
          return entries;
        },
        resolveBotBinary(key) { return entries[i]?.id === key; },
      };
      const inBand = i < size && (type === 'top' ? i < count : i >= size - count);
      assert.equal(chooseOpponent(db, rule, 'payload'), inBand ? entries[i] : null);
    }
  }
}

// 构造轻量级内存房间模拟环境，快速验证多模式/多地图/PvP不补满+超时解散/攻防二号位礼让
function makeMockEnv({ profiles, realLobbyCount = 0, pvpWaitDissolveMs = 120, pvpRoomChance = 0 }) {
  const rooms = new Map();
  const players = new Map();
  let nextRoomId = 1;
  let nextConnId = 1;
  const createdLogs = [];
  const startCalls = [];

  const db = {
    getBotLeaderboard({ mode }) {
      const m = normalizeMode(mode);
      if (m === 'payload') {
        return [
          { id: 's2p_p4', mode: 'payload' },
          { id: 's2p_strong_balanced', mode: 'payload' },
        ];
      }
      if (m === 'crown') {
        return [
          { id: 's2c_p4', mode: 'crown' },
          { id: 's2c_team1_0', mode: 'crown' },
        ];
      }
      return [
        { id: 'baseline', mode: 'classic' },
        { id: 'corona_0', mode: 'classic' },
        { id: 'team_panfeng_0', mode: 'classic' },
      ];
    },
    resolveBotBinary(id) {
      return `/fake/${id}`;
    },
  };

  for (let i = 0; i < realLobbyCount; i++) {
    const cid = `real_${i + 1}`;
    players.set(cid, { id: cid, playerId: cid, name: `Human${i + 1}`, roomId: null, playerBot: null });
  }

  function connect(profile) {
    const cid = `pb_${nextConnId++}`;
    const conn = {
      id: cid,
      playerId: `p_${profile.id}`,
      name: profile.name,
      charId: 'auto',
      roomId: null,
      playerBot: profile,
      dispatch(msg) {
        if (msg.type === 'create_room') {
          const rid = String(nextRoomId++);
          const gm = normalizeMode(msg.gameMode || 'classic');
          const roomMode = msg.roomMode === 'pvp' ? 'pvp' : 'pve';
          const seats = new Array(6).fill(null);
          seats[0] = { type: 'human', connId: cid, playerId: conn.playerId, playerBot: profile, name: conn.name, ready: true };
          let unifiedFillAi = false;
          if (roomMode === 'pvp' && msg.preset === 'pvp_4v2_fill') {
            assert.equal(teamOnly(msg.botId), false, 'pvp_4v2_fill must not pick teamOnly bot');
            assert.equal(guest(msg.botId), false, 'pvp_4v2_fill must not pick guest bot');
            for (const s of unifiedFillSlots(gm)) seats[s] = { type: 'bot', botId: msg.botId, ready: true };
            unifiedFillAi = true;
          } else if (roomMode === 'pvp' && msg.preset === 'pvp_4v2_crown') {
            assert.equal(guest(msg.botId), false, 'pvp_4v2_crown must not pick guest bot');
            seats[4] = { type: 'bot', botId: msg.botId, ready: true };
            seats[5] = { type: 'bot', botId: msg.botId, ready: true };
          } else if (gm === 'crown') {
            for (const s of [2, 3, 4, 5]) seats[s] = { type: 'bot', botId: msg.botId, ready: true };
          } else {
            const slots = msg.preset === 'coop_2v3_1bot' ? [2, 3, 4, 5] : [3, 4, 5];
            for (const s of slots) seats[s] = { type: 'bot', botId: msg.botId, ready: true };
          }
          const room = {
            id: rid,
            gameMode: gm,
            roomMode,
            mapId: msg.mapId || defaultMapForMode(gm),
            preset: msg.preset,
            unifiedFillAi,
            hostConnId: cid,
            playerBotRoom: true,
            inGame: false,
            phase: 'lobby',
            seats,
            series: null,
            lastActivityAt: Date.now(),
            lastMatchEndedAt: 0,
            lastMatchHadReal: false,
          };
          rooms.set(rid, room);
          conn.roomId = rid;
          createdLogs.push({ ...msg, roomId: rid });
        } else if (msg.type === 'join_room') {
          const room = rooms.get(msg.roomId);
          if (!room) return;
          const gm = normalizeMode(room.gameMode);
          const idx = [0, 1, 2, 3, 4, 5].find((i) => room.seats[i] === null && !locked(room.seats, i, room.roomMode, gm, room.unifiedFillAi));
          if (idx == null) return;
          room.seats[idx] = { type: 'human', connId: cid, playerId: conn.playerId, playerBot: profile, name: conn.name, ready: false };
          conn.roomId = room.id;
          room.lastActivityAt = Date.now();
        } else if (msg.type === 'select_seat') {
          const room = rooms.get(conn.roomId);
          if (!room) return;
          const mySlot = room.seats.findIndex((s) => s?.connId === cid);
          if (mySlot >= 0 && room.seats[msg.slot] === null) {
            room.seats[msg.slot] = room.seats[mySlot];
            room.seats[mySlot] = null;
            room.lastActivityAt = Date.now();
          }
        } else if (msg.type === 'toggle_ready') {
          const room = rooms.get(conn.roomId);
          const seat = room?.seats.find((s) => s?.connId === cid);
          if (seat) seat.ready = !seat.ready;
        } else if (msg.type === 'leave_room') {
          const room = rooms.get(conn.roomId);
          if (room) {
            const idx = room.seats.findIndex((s) => s?.connId === cid);
            if (idx >= 0) room.seats[idx] = null;
            if (!room.seats.some((s) => s?.type === 'human')) rooms.delete(room.id);
          }
          conn.roomId = null;
        } else if (msg.type === 'start_match') {
          startCalls.push(conn.roomId);
          const room = rooms.get(conn.roomId);
          if (room) {
            room.inGame = true;
            room.phase = 'playing';
          }
        }
      },
    };
    players.set(cid, conn);
    return conn;
  }

  const config = {
    players: profiles.map((p) => ({
      id: p.id,
      name: p.name,
      binaryPath: '/fake/pb',
      charId: 'auto',
      reserve: true,
      gameModes: p.gameModes || ['classic'],
      pvpRoomChance,
      opponents: { type: 'random' },
      idleMatchMs: 0,
      createRoomMs: 0,
      joinRoomMs: 0,
      joinBusyRoomMs: 0,
      lastSeatHoldMs: 0,
      pvpWaitDissolveMs,
      readyDelayMinMs: 0,
      readyDelayMaxMs: 0,
      startDelayMinMs: 0,
      startDelayMaxMs: 0,
      leaveAfterMatchMinMs: 0,
      leaveAfterMatchMaxMs: 0,
      slotLoadouts: [],
      modeLoadouts: {},
    })),
    idlePresets: ['coop3v3'],
    busyAt: 6,
    reserveBusyAt: 16,
    tickMs: 15,
  };

  const handle = startPlayerBots(config, {
    db,
    players,
    rooms,
    connect,
    canStartPractice: () => true,
    logEvent: () => {},
  });
  return { handle, rooms, players, createdLogs, startCalls };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 2) 测试：Astra/Solar/Cat 在多轮建房中覆盖 classic/payload/crown 及 classic 3 张不同地图
{
  const seenModes = new Set();
  const seenClassicMaps = new Set();
  const env = makeMockEnv({
    profiles: [
      { id: 'astra', name: 'Astra', gameModes: ['classic', 'payload', 'crown'] },
      { id: 'solar', name: 'Solar', gameModes: ['classic', 'payload', 'crown'] },
      { id: 'cat', name: 'Cat', gameModes: ['classic', 'payload', 'crown'] },
    ],
    realLobbyCount: 0,
  });
  try {
    for (let i = 0; i < 60 && (seenModes.size < 3 || seenClassicMaps.size < 3); i++) {
      await sleep(25);
      for (const rec of env.createdLogs) {
        seenModes.add(rec.gameMode);
        if (rec.gameMode === 'classic') seenClassicMaps.add(rec.mapId);
      }
      // 清空当前房间以触发下一轮建房
      for (const c of env.handle.connections) c.roomId = null;
      env.rooms.clear();
    }
  } finally {
    env.handle.stop();
  }
  assert.deepEqual([...seenModes].sort(), ['classic', 'crown', 'payload']);
  assert.deepEqual([...seenClassicMaps].sort(), ['crosshair', 'default', 'riverside']);
}

// 3) 测试：有真人在大厅时偶尔建 4真人+2AI 皇冠房与 4真人+2三号位补位AI 攻防房；
//    且无真人加入时不补满、不开打，超时后自动解散！
{
  const seenPvpPresets = new Set();
  const env = makeMockEnv({
    profiles: [
      { id: 'astra', name: 'Astra', gameModes: ['classic', 'payload', 'crown'] },
      { id: 'solar', name: 'Solar', gameModes: ['classic', 'payload', 'crown'] },
      { id: 'cat', name: 'Cat', gameModes: ['classic', 'payload', 'crown'] },
      { id: 'cat2', name: 'Cat2', gameModes: ['classic', 'payload', 'crown'] },
    ],
    realLobbyCount: 1,
    pvpRoomChance: 1.0,
    pvpWaitDissolveMs: 140,
  });
  try {
    // 等待建出第一个 PvP 房，并观察 90ms（未超时）：纯 Bot 最多补到 3/4，绝不补满也不开打
    await sleep(90);
    assert.equal(env.rooms.size, 1, 'should have created a PvP room');
    const [firstRoom] = env.rooms.values();
    assert.equal(firstRoom.roomMode, 'pvp');
    assert(['pvp_4v2_crown', 'pvp_4v2_fill'].includes(firstRoom.preset));
    const emptyCount = firstRoom.seats.filter((s, i) => s === null && !locked(firstRoom.seats, i, firstRoom.roomMode, firstRoom.gameMode, firstRoom.unifiedFillAi)).length;
    assert(emptyCount >= 1, `PvP room without real player must keep >=1 open seat, got ${emptyCount}`);
    assert.equal(env.startCalls.length, 0, 'PvP room without real player must never start');

    // 等待超过 pvpWaitDissolveMs，验证第一个 PvP 房自动解散（且从未开打）
    await sleep(160);
    assert.equal(env.rooms.has(firstRoom.id), false, 'first PvP room should have dissolved after timeout');
    assert.equal(env.startCalls.length, 0, 'PvP room must dissolve instead of starting');

    // 再多跑几轮，确认两种 PvP 预设（pvp_4v2_crown 和 pvp_4v2_fill）都会出现
    for (let i = 0; i < 40 && seenPvpPresets.size < 2; i++) {
      for (const rec of env.createdLogs) {
        if (rec.roomMode === 'pvp') seenPvpPresets.add(rec.preset);
      }
      if (seenPvpPresets.size >= 2) break;
      for (const c of env.handle.connections) c.roomId = null;
      env.rooms.clear();
      await sleep(25);
    }
  } finally {
    env.handle.stop();
  }
  assert.deepEqual([...seenPvpPresets].sort(), ['pvp_4v2_crown', 'pvp_4v2_fill']);
}

// 4) 测试：无补位对战人机攻防房（payload + coop3v3）中，第二个进来的玩家 Bot 自动移到 3 号位（slot 2），
//    把攻防双上的 2 号位（slot 1）留给可能进来的真人玩家！
{
  const env = makeMockEnv({
    profiles: [
      { id: 'astra', name: 'Astra', gameModes: ['payload'] },
      { id: 'solar', name: 'Solar', gameModes: ['payload'] },
    ],
    realLobbyCount: 1,
    pvpRoomChance: 0,
  });
  try {
    await sleep(90);
    assert.equal(env.rooms.size, 1);
    const [room] = env.rooms.values();
    assert.equal(room.gameMode, 'payload');
    assert.equal(room.roomMode, 'pve');
    assert(room.seats[0]?.playerBot, 'slot 0 should be host playerBot');
    assert.equal(room.seats[1], null, 'slot 1 (2号位) must be left open for human player');
    assert(room.seats[2]?.playerBot, 'second playerBot must shift to slot 2 (3号位)');
  } finally {
    env.handle.stop();
  }
}

console.log('Player bots scheduling tests passed');
