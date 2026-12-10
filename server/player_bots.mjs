import fs from 'node:fs';
import path from 'node:path';

const PRESETS = new Map([
  ['coop3v3', 3],
  ['coop_2v3_1bot', 2],
]);

const DEFAULTS = {
  idleMatchMs: 300000,
  createRoomMs: 30000,
  joinRoomMs: 15000,
  joinBusyRoomMs: 60000,
};

function readInteger(value, fallback, min, label) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${label} 必须是大于等于 ${min} 的整数`);
  }
  return value;
}

function readOpponents(value, label) {
  const rule = value ?? { type: 'random' };
  if (rule.type === 'random') return { type: 'random' };
  if (rule.type === 'top' || rule.type === 'bottom') {
    return { type: rule.type, count: readInteger(rule.count, 5, 1, `${label}.count`) };
  }
  if (rule.type === 'ids' && Array.isArray(rule.ids) && rule.ids.length &&
      rule.ids.every((id) => typeof id === 'string' && id.length)) {
    return { type: 'ids', ids: rule.ids };
  }
  throw new Error(`${label} 必须是 random、top、bottom 或带 ids 的 ids 规则`);
}

export function loadPlayerBots(configFile) {
  const file = path.resolve(configFile);
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(config?.players) || config.players.length === 0) {
    throw new Error('players 必须至少包含一个玩家 Bot');
  }
  const idlePresets = config.idlePresets ?? [...PRESETS.keys()];
  if (!Array.isArray(idlePresets) || !idlePresets.every((preset) => PRESETS.has(preset))) {
    throw new Error('idlePresets 只支持 coop3v3 和 coop_2v3_1bot');
  }
  const seen = new Set();
  const players = config.players.map((profile, index) => {
    const label = `players[${index}]`;
    if (!profile || typeof profile !== 'object') throw new Error(`${label} 必须是配置对象`);
    const { id, name, program } = profile;
    if (typeof id !== 'string' || !/^[a-z0-9_-]+$/.test(id) || seen.has(id)) {
      throw new Error(`${label}.id 必须唯一，且只能包含小写英文字母、数字、_ 和 -`);
    }
    seen.add(id);
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 16) {
      throw new Error(`${label}.name 必须为 1 到 16 个字符`);
    }
    if (typeof program !== 'string' || !program.trim()) {
      throw new Error(`${label}.program 必须指定原生选手程序路径`);
    }
    const suffix = process.platform === 'win32' && !path.extname(program) ? '.exe' : '';
    const binaryPath = path.resolve(path.dirname(file), program + suffix);
    try {
      if (!fs.statSync(binaryPath).isFile()) throw new Error('路径不是文件');
      fs.accessSync(binaryPath, process.platform === 'win32' ? fs.constants.R_OK : fs.constants.X_OK);
    } catch (err) {
      throw new Error(`${name} 的原生选手程序不可运行: ${binaryPath} (${err.message})`);
    }

    const policy = {};
    for (const [key, fallback] of Object.entries(DEFAULTS)) {
      policy[key] = readInteger(profile[key] ?? config.defaults?.[key], fallback, 0, `${label}.${key}`);
    }
    return {
      id, name: name.trim(), binaryPath,
      charId: typeof profile.charId === 'string' ? profile.charId.slice(0, 40) : 'auto',
      reserve: profile.reserve === true,
      opponents: readOpponents(profile.opponents, `${label}.opponents`),
      ...policy,
    };
  });
  return {
    players, idlePresets,
    busyAt: readInteger(config.busyAt, 6, 1, 'busyAt'),
    tickMs: readInteger(config.tickMs, 500, 50, 'tickMs'),
  };
}

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function chooseOpponent(db, rule) {
  const ranked = db.getBotLeaderboard();
  let candidates = ranked;
  if (rule.type === 'top') candidates = ranked.slice(0, rule.count);
  if (rule.type === 'bottom') candidates = ranked.slice(-rule.count);
  if (rule.type === 'ids') candidates = ranked.filter(({ id }) => rule.ids.includes(id));
  return randomItem(candidates.filter(({ id }) => db.resolveBotBinary(id)));
}

function isWaiting(room) {
  return room && !room.inGame && room.phase === 'lobby' && !room.series?.active;
}

function roomHasRealPlayer(room) {
  return room.seats.some((seat) => seat?.type === 'human' && !seat.playerBot);
}

function canJoinRoom(room) {
  const emptySeats = room.seats.filter((seat) => !seat).length;
  return emptySeats > 0 && (roomHasRealPlayer(room) || (room.playerBotRoom && emptySeats > 1));
}

// 公共房间动作与浏览器共享同一套消息处理器。
export function startPlayerBots(config, { db, players, rooms, connect, canStartPractice, logEvent }) {
  const connections = config.players.map(connect);
  const vacancySince = new Map();
  const failedStarts = new WeakMap();
  let idleSince = null;
  let lobbySince = null;

  function availableBots(realCount) {
    const reserve = connections.filter((conn) => conn.playerBot.reserve);
    const optional = connections.filter((conn) => !conn.playerBot.reserve);
    const withdraw = Math.max(0, realCount - config.busyAt);
    const kept = optional.slice(0, Math.max(0, optional.length - withdraw));
    for (const conn of optional.slice(kept.length)) {
      if (isWaiting(rooms.get(conn.roomId))) conn.dispatch({ type: 'leave_room' });
    }
    return [...reserve, ...kept];
  }

  function createRoom(host, preset, practice) {
    const opponent = chooseOpponent(db, host.playerBot.opponents);
    if (!opponent) {
      logEvent('player_bot_no_opponent', { playerId: host.playerId, preset, practice });
      return null;
    }
    host.dispatch({ type: 'create_room', preset, botId: opponent.id, practice });
    const room = rooms.get(host.roomId);
    if (room) {
      logEvent('player_bot_room_created', { playerId: host.playerId, preset, opponentId: opponent.id, practice }, room);
    }
    return room;
  }

  function joinRoom(conn, room) {
    conn.dispatch({ type: 'join_room', roomId: room.id });
    return conn.roomId === room.id;
  }

  function startReadyRoom(room) {
    const host = players.get(room.hostConnId);
    if (!host?.playerBot || !room.seats.every((seat) => seat?.ready)) return;
    if (failedStarts.has(room) && failedStarts.get(room) === room.lastActivityAt) return;
    host.dispatch({ type: 'start_match' });
    if (isWaiting(room)) failedStarts.set(room, room.lastActivityAt);
    else failedStarts.delete(room);
  }

  function closeBotRoom(room) {
    for (const conn of connections) {
      if (conn.roomId === room.id) conn.dispatch({ type: 'leave_room' });
    }
  }

  function tick() {
    const now = Date.now();
    const realPlayers = [...players.values()].filter((conn) => !conn.playerBot);
    const lobbyCount = realPlayers.filter((conn) => !conn.roomId).length;
    const realCount = realPlayers.length;

    for (const room of rooms.values()) {
      if (isWaiting(room) && room.playerBotRoom && (!realCount || room.playerBotPractice)) {
        closeBotRoom(room);
      }
    }

    const available = availableBots(realCount);
    if (!realCount) {
      lobbySince = null;
      vacancySince.clear();
      idleSince ??= now;
      const free = available.filter((conn) => !conn.roomId);
      const presets = config.idlePresets.filter((preset) => PRESETS.get(preset) <= free.length);
      const hosts = free.filter((conn) => now - idleSince >= conn.playerBot.idleMatchMs);
      if (!presets.length || !hosts.length || !canStartPractice() ||
          [...rooms.values()].some((room) => room.playerBotPractice)) return;
      const preset = randomItem(presets);
      const host = randomItem(hosts);
      const room = createRoom(host, preset, true);
      // 对手缺失时等下一次周期，避免反复建房。
      idleSince = now;
      if (!room) return;
      const teammates = free.filter((conn) => conn !== host).slice(0, PRESETS.get(preset) - 1);
      for (const conn of teammates) joinRoom(conn, room);
      startReadyRoom(room);
      if (isWaiting(room)) closeBotRoom(room);
      return;
    }

    idleSince = null;
    const candidates = [...rooms.values()].filter((room) => isWaiting(room) && canJoinRoom(room));
    const openIds = new Set(candidates.map((room) => room.id));
    for (const id of vacancySince.keys()) {
      if (!openIds.has(id)) vacancySince.delete(id);
    }

    const busy = lobbyCount >= 2 || realCount >= config.busyAt;
    for (const room of candidates) {
      const since = vacancySince.get(room.id) ?? now;
      vacancySince.set(room.id, since);
      const eligible = available.filter((conn) => !conn.roomId && now - since >=
        (busy ? conn.playerBot.joinBusyRoomMs : conn.playerBot.joinRoomMs));
      const conn = randomItem(eligible);
      if (conn && joinRoom(conn, room)) vacancySince.set(room.id, now);
    }

    for (const room of rooms.values()) {
      if (isWaiting(room) && roomHasRealPlayer(room)) startReadyRoom(room);
    }

    if (lobbyCount < 1 || lobbyCount > 2) {
      lobbySince = null;
      return;
    }
    lobbySince ??= now;
    if ([...rooms.values()].some((room) => isWaiting(room) && players.get(room.hostConnId)?.playerBot)) return;
    const hosts = available.filter((conn) => !conn.roomId && now - lobbySince >= conn.playerBot.createRoomMs);
    const host = randomItem(hosts);
    if (!host) return;
    lobbySince = now;
    createRoom(host, 'coop3v3', false);
  }

  const timer = setInterval(tick, config.tickMs);
  timer.unref();
  logEvent('player_bots_started', { names: connections.map((conn) => conn.name) });
}

