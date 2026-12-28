import {
  defaultMapForMode,
  guest,
  locked,
  mapsForMode,
  normalizeMode,
  roomSlotActive,
  teamOnly,
  validMode,
} from '../docs/stage/roster.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { EngineProc } from './engine_proc.mjs';
import { SandboxBot } from './sandbox_bot.mjs';

const PRESETS = new Map([
  ['coop3v3', 3],
  ['coop_2v3_1bot', 2],
]);

export const DEFAULT_LOADOUT = Object.freeze({
  body: 1,
  main: 2,
  sub: 0,
  move: 0,
  def: 0,
  ult: 0,
});

const DEFAULTS = {
  idleMatchMs: 300000,
  createRoomMs: 30000,
  joinRoomMs: 15000,
  joinBusyRoomMs: 60000,
  lastSeatHoldMs: 45000,
  pvpWaitDissolveMs: 90000,
  readyDelayMinMs: 2500,
  readyDelayMaxMs: 6500,
  startDelayMinMs: 1500,
  startDelayMaxMs: 3500,
  leaveAfterMatchMinMs: 3000,
  leaveAfterMatchMaxMs: 8000,
};

function readUnitFloat(value, fallback, label) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${label} 必须是 0 到 1 之间的数字`);
  }
  return value;
}

function readGameModes(value, label) {
  if (value === undefined) return ['classic'];
  if (!Array.isArray(value) || value.length === 0 || !value.every((m) => validMode(m))) {
    throw new Error(`${label} 必须是非空的合法模式数组 (classic/payload/crown)`);
  }
  return [...new Set(value.map(normalizeMode))];
}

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
    if (rule.percent !== undefined) {
      const percent = readInteger(rule.percent, undefined, 1, `${label}.percent`);
      if (percent > 100 || rule.count !== undefined) {
        throw new Error(`${label}.percent 必须为 1 到 100 的整数，且不能同时指定 count`);
      }
      return { type: rule.type, percent };
    }
    return { type: rule.type, count: readInteger(rule.count, 5, 1, `${label}.count`) };
  }
  if (rule.type === 'ids' && Array.isArray(rule.ids) && rule.ids.length &&
      rule.ids.every((id) => typeof id === 'string' && id.length)) {
    return { type: 'ids', ids: rule.ids };
  }
  throw new Error(`${label} 必须是 random、top、bottom 或带 ids 的 ids 规则`);
}

export function normalizeLoadout(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isFinite(Number(raw.body))) {
    return { ...DEFAULT_LOADOUT };
  }
  return {
    body: Number(raw.body) | 0,
    main: Number(raw.main ?? DEFAULT_LOADOUT.main) | 0,
    sub: Number(raw.sub ?? DEFAULT_LOADOUT.sub) | 0,
    move: Number(raw.move ?? DEFAULT_LOADOUT.move) | 0,
    def: Number(raw.def ?? DEFAULT_LOADOUT.def) | 0,
    ult: Number(raw.ult ?? DEFAULT_LOADOUT.ult) | 0,
  };
}

export function parseLoadoutLine(line) {
  const parts = String(line || '').trim().split(/\s+/);
  if (parts.length < 6) return null;
  const nums = parts.slice(0, 6).map((v) => Number(v));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 16)) return null;
  return {
    body: nums[0],
    main: nums[1],
    sub: nums[2],
    move: nums[3],
    def: nums[4],
    ult: nums[5],
  };
}

export function getPlayerBotLoadout(playerBot, slot = 0, gameMode = 'classic', isDefense = false) {
  const gm = normalizeMode(gameMode);
  const n = Number(slot) || 0;
  if (gm === 'crown') {
    const idx = ((n % 2) + 2) % 2;
    const raw = playerBot?.modeLoadouts?.crown?.[idx] ?? playerBot?.slotLoadouts?.[idx];
    return normalizeLoadout(raw);
  }
  if (gm === 'payload') {
    const arr = playerBot?.modeLoadouts?.payload;
    if (Array.isArray(arr) && arr.length >= 5) {
      const idx = isDefense ? (3 + (((n % 2) + 2) % 2)) : (((n % 3) + 3) % 3);
      return normalizeLoadout(arr[idx]);
    }
  }
  const idx = ((n % 3) + 3) % 3;
  const raw = playerBot?.modeLoadouts?.classic?.[idx] ?? playerBot?.slotLoadouts?.[idx];
  return normalizeLoadout(raw);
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
    if (policy.readyDelayMaxMs < policy.readyDelayMinMs) {
      policy.readyDelayMaxMs = policy.readyDelayMinMs;
    }
    if (policy.startDelayMaxMs < policy.startDelayMinMs) {
      policy.startDelayMaxMs = policy.startDelayMinMs;
    }
    if (policy.leaveAfterMatchMaxMs < policy.leaveAfterMatchMinMs) {
      policy.leaveAfterMatchMaxMs = policy.leaveAfterMatchMinMs;
    }

    return {
      id,
      name: name.trim(),
      binaryPath,
      charId: typeof profile.charId === 'string' ? profile.charId.slice(0, 40) : 'auto',
      reserve: profile.reserve === true,
      gameModes: readGameModes(profile.gameModes, `${label}.gameModes`),
      pvpRoomChance: readUnitFloat(profile.pvpRoomChance ?? config.defaults?.pvpRoomChance, 0.3, `${label}.pvpRoomChance`),
      opponents: readOpponents(profile.opponents, `${label}.opponents`),
      slotLoadouts: [
        { ...DEFAULT_LOADOUT },
        { ...DEFAULT_LOADOUT },
        { ...DEFAULT_LOADOUT },
      ],
      modeLoadouts: {
        classic: [{ ...DEFAULT_LOADOUT }, { ...DEFAULT_LOADOUT }, { ...DEFAULT_LOADOUT }],
        payload: [
          { ...DEFAULT_LOADOUT },
          { ...DEFAULT_LOADOUT },
          { ...DEFAULT_LOADOUT },
          { ...DEFAULT_LOADOUT },
          { ...DEFAULT_LOADOUT },
        ],
        crown: [{ ...DEFAULT_LOADOUT }, { ...DEFAULT_LOADOUT }],
      },
      ...policy,
    };
  });
  return {
    players,
    idlePresets,
    busyAt: readInteger(config.busyAt, 6, 1, 'busyAt'),
    reserveBusyAt: config.reserveBusyAt === undefined
      ? null
      : readInteger(config.reserveBusyAt, 16, 1, 'reserveBusyAt'),
    tickMs: readInteger(config.tickMs, 500, 50, 'tickMs'),
  };
}

/**
 * 启动时探测各玩家 Bot 在经典 (0..2)、推车攻防 (0..2攻/3..4守) 与皇冠 (0..1) 各席位实际输出的初始配装，
 * 以便在大厅等待房中直接向队友展示真实配装。
 */
export async function probePlayerBotLoadouts(config, engineBin, { logEvent } = {}) {
  if (!config?.players?.length || !engineBin) return;
  const probeSpecs = [
    { mode: 'classic', mapId: 'default', steps: 3000, slots: [0, 1, 2] },
    { mode: 'payload', mapId: 'v3', steps: 2400, slots: [0, 1, 2, 3, 4] },
    { mode: 'crown', mapId: 'lake-v3b', steps: 3000, slots: [0, 1] },
  ];
  const modeHeaders = {};
  for (const spec of probeSpecs) {
    const engine = new EngineProc(engineBin);
    try {
      await engine.request({
        cmd: 'create',
        mode: spec.mode,
        mapId: spec.mapId,
        seed: '1',
        steps: spec.steps,
        humanMask: 0,
        names: ['A1', 'A2', 'A3', 'B1', 'B2', 'B3'],
      });
      const headers = [];
      for (const slot of spec.slots) {
        const hdr = await engine.request({ cmd: 'init_header', slot });
        headers.push(hdr.text);
      }
      modeHeaders[spec.mode] = { slots: spec.slots, headers };
    } catch (err) {
      logEvent?.('player_bot_loadout_probe_failed', { mode: spec.mode, error: err?.message || String(err) });
    } finally {
      try { engine.close(); } catch (_) {}
    }
  }

  for (const profile of config.players) {
    profile.modeLoadouts = profile.modeLoadouts || {};
    for (const spec of probeSpecs) {
      const info = modeHeaders[spec.mode];
      if (!info) continue;
      const probed = await Promise.all(info.headers.map(async (headerText) => {
        const bot = new SandboxBot(profile.binaryPath, { nice: 10, maxTimeouts: 5 });
        try {
          bot.pushInput(headerText);
          const line = await bot.readOutputLine(2500, '');
          return parseLoadoutLine(line) || { ...DEFAULT_LOADOUT };
        } catch (_) {
          return { ...DEFAULT_LOADOUT };
        } finally {
          try { bot.close(); } catch (_) {}
        }
      }));
      profile.modeLoadouts[spec.mode] = probed;
    }
    if (Array.isArray(profile.modeLoadouts.classic) && profile.modeLoadouts.classic.length >= 3) {
      profile.slotLoadouts = profile.modeLoadouts.classic;
    }
  }
}

function randomItem(items) {
  if (!items.length) return null;
  return items[Math.floor(Math.random() * items.length)];
}

function randomBetween(minMs, maxMs) {
  const lo = Math.max(0, Number(minMs) || 0);
  const hi = Math.max(lo, Number(maxMs) || lo);
  if (hi <= lo) return lo;
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

function jitterMs(baseMs, spread = 0.25) {
  const base = Math.max(0, Number(baseMs) || 0);
  if (base === 0) return 0;
  const factor = 1 + (Math.random() * 2 - 1) * spread;
  return Math.max(0, Math.round(base * factor));
}

export function chooseOpponent(db, rule, gameMode = 'classic', { allowTeamOnly = true, allowGuest = true } = {}) {
  const ranked = db.getBotLeaderboard({ mode: normalizeMode(gameMode), includeUnplayed: true });
  const filterAllowed = (list) => list.filter(({ id }) =>
    db.resolveBotBinary(id) &&
    (allowTeamOnly || !teamOnly(id)) &&
    (allowGuest || !guest(id))
  );
  // Percentile boundaries refer to the mode leaderboard. Never fall back outside the band.
  if (rule.percent !== undefined) {
    const count = Math.ceil(ranked.length * rule.percent / 100);
    const band = rule.type === 'top' ? ranked.slice(0, count) : ranked.slice(-count);
    return randomItem(filterAllowed(band));
  }
  let candidates = ranked;
  if (rule.type === 'top') candidates = ranked.slice(0, rule.count);
  if (rule.type === 'bottom') candidates = ranked.slice(-rule.count);
  if (rule.type === 'ids') candidates = ranked.filter(({ id }) => rule.ids.includes(id));
  const picked = randomItem(filterAllowed(candidates));
  return picked || randomItem(filterAllowed(ranked));
}

function chooseMapForMode(gameMode) {
  const gm = normalizeMode(gameMode);
  const mapIds = Object.keys(mapsForMode(gm));
  return randomItem(mapIds) || defaultMapForMode(gm);
}

function requiredBotsForIdleRoom(preset, gameMode) {
  if (normalizeMode(gameMode) === 'crown') return 2;
  return PRESETS.get(preset) ?? 3;
}

function activeSlotsForRoom(room) {
  const gm = normalizeMode(room?.gameMode || 'classic');
  return [0, 1, 2, 3, 4, 5].filter((i) => roomSlotActive(gm, i));
}

function isWaiting(room) {
  return Boolean(room && !room.inGame && room.phase === 'lobby' && !room.series?.active);
}

function roomHasRealPlayer(room) {
  return room.seats.some((seat) => seat?.type === 'human' && !seat.playerBot);
}

function countRoomPlayerBots(room) {
  return room.seats.filter((seat) => seat?.playerBot).length;
}

function isRoomWindingDown(room) {
  if (!isWaiting(room) || !(room.lastMatchEndedAt > 0) || roomHasRealPlayer(room)) return false;
  // 非 AI 创建且上一局有真人参与的对局，若真人打完离开后房内还剩至少 2 个玩家 Bot，
  // 则留房继续等补位再开一把；下一把若全由玩家 Bot 开打（lastMatchHadReal=false），打完后再自然散场。
  if (!room.playerBotRoom && room.lastMatchHadReal && countRoomPlayerBots(room) >= 2) {
    return false;
  }
  return true;
}

// 公共房间动作与浏览器共享同一套消息处理器。
export function startPlayerBots(
  config,
  { db, players, rooms, connect, canStartPractice, logEvent, maxActivePlayers = 20 }
) {
  const connections = config.players.map(connect);
  const kickedRooms = new Map(); // connId -> Set<roomId>
  for (const conn of connections) {
    conn.onKickedFromRoom = (roomId) => {
      let set = kickedRooms.get(conn.id);
      if (!set) {
        set = new Set();
        kickedRooms.set(conn.id, set);
      }
      set.add(String(roomId));
    };
  }

  const readyPlans = new Map(); // connId -> { roomId, at }
  const leavePlans = new Map(); // connId -> { roomId, at }
  const startPlans = new Map(); // roomId -> { at, activityAt }
  const joinPlans = new Map();  // roomId -> { at, emptySeats, holdLastSeat, busy } (人多时逐个加入)
  const botJoinPlans = new Map(); // connId -> { roomId, at } (人少时各 Bot 独立随机计时并行加入)
  const pvpWaitSince = new Map(); // roomId -> timestamp (unjoined PvP bot-created room)
  const failedStarts = new WeakMap();

  let idleSince = null;
  let lobbySince = null;

  function availableBots(realCount) {
    const reserve = connections.filter((conn) => conn.playerBot.reserve);
    const optional = connections.filter((conn) => !conn.playerBot.reserve);
    const withdrawOptional = Math.max(0, realCount - config.busyAt);
    const keptOptional = optional.slice(0, Math.max(0, optional.length - withdrawOptional));

    // 当在线真人人数接近对局玩家上限时，连默认保留的补位 Bot (reserve) 也按逆序陆续退场，把名额让给真人
    const reserveThreshold = config.reserveBusyAt ?? Math.max(config.busyAt, maxActivePlayers - reserve.length - 2);
    const withdrawReserve = Math.max(0, realCount - reserveThreshold);
    const keptReserve = reserve.slice(0, Math.max(0, reserve.length - withdrawReserve));

    const withdrawn = [
      ...optional.slice(keptOptional.length),
      ...reserve.slice(keptReserve.length),
    ];
    for (const conn of withdrawn) {
      botJoinPlans.delete(conn.id);
      if (isWaiting(rooms.get(conn.roomId))) {
        readyPlans.delete(conn.id);
        leavePlans.delete(conn.id);
        conn.dispatch({ type: 'leave_room' });
      }
    }
    return [...keptReserve, ...keptOptional];
  }

  function createRoom(host, preset, practice, { gameMode: explicitMode, mapId: explicitMap } = {}) {
    const gameMode = normalizeMode(explicitMode || randomItem(host.playerBot.gameModes) || 'classic');
    const isPvpPreset = preset === 'pvp6' || preset === 'pvp_4v2_fill' || preset === 'pvp_4v2_crown';
    const roomMode = isPvpPreset ? 'pvp' : 'pve';
    const mapId = explicitMap || chooseMapForMode(gameMode);
    const opponent = chooseOpponent(db, host.playerBot.opponents, gameMode, {
      allowTeamOnly: preset !== 'pvp_4v2_fill',
      allowGuest: !isPvpPreset,
    });
    if (!opponent) {
      logEvent('player_bot_no_opponent', { playerId: host.playerId, preset, gameMode, practice });
      return null;
    }
    host.dispatch({
      type: 'create_room',
      gameMode,
      mapId,
      roomMode,
      preset,
      wholeTeam: teamOnly(opponent.id),
      botId: opponent.id,
      practice,
      profile: {
        name: host.name,
        charId: host.charId,
        loadout: getPlayerBotLoadout(host.playerBot, 0, gameMode, false),
        defLoadout: getPlayerBotLoadout(host.playerBot, 0, gameMode, true),
      },
    });
    const room = rooms.get(host.roomId);
    if (room) {
      logEvent('player_bot_room_created', {
        playerId: host.playerId,
        preset,
        gameMode,
        mapId,
        roomMode,
        opponentId: opponent.id,
        practice,
      }, room);
    }
    return room;
  }

  function maybeShiftSecondPayloadBotToSlot2(conn, room) {
    if (!isWaiting(room)) return false;
    if (normalizeMode(room.gameMode) !== 'payload' || room.roomMode !== 'pve') return false;
    // 无补位 AI 的对战人机攻防房（seat 2 为空）：第二个入房的玩家 Bot 自动移到 3 号位（seat 2），
    // 把攻防双半场都能出战的 2 号位（seat 1）留给可能进来的真人玩家。
    if (room.seats[1]?.connId === conn.id && room.hostConnId !== conn.id && room.seats[2] === null) {
      conn.dispatch({ type: 'select_seat', slot: 2 });
      return room.seats[2]?.connId === conn.id;
    }
    return false;
  }

  function joinRoom(conn, room) {
    const gm = normalizeMode(room?.gameMode || 'classic');
    const emptyIdx = activeSlotsForRoom(room).find((i) => room.seats[i] === null && !locked(room.seats, i, room.roomMode, gm, room.unifiedFillAi));
    if (emptyIdx == null) return false;
    conn.dispatch({
      type: 'join_room',
      roomId: room.id,
      profile: {
        name: conn.name,
        charId: conn.charId,
        loadout: getPlayerBotLoadout(conn.playerBot, emptyIdx, gm, false),
        defLoadout: getPlayerBotLoadout(conn.playerBot, emptyIdx, gm, true),
      },
    });
    if (conn.roomId !== room.id) return false;
    maybeShiftSecondPayloadBotToSlot2(conn, room);
    return true;
  }

  function startReadyRoom(room) {
    const host = players.get(room.hostConnId);
    const active = activeSlotsForRoom(room);
    if (!host?.playerBot || active.some((i) => room.seats[i] === null)) return false;
    if (!active.every((i) => room.seats[i]?.ready)) return false;
    if (failedStarts.has(room) && failedStarts.get(room) === room.lastActivityAt) return false;
    host.dispatch({ type: 'start_match' });
    if (isWaiting(room)) {
      failedStarts.set(room, room.lastActivityAt);
      return false;
    }
    failedStarts.delete(room);
    return true;
  }

  function isUnjoinedPvpRoomExpired(room, now) {
    if (!isWaiting(room) || room.roomMode !== 'pvp' || !room.playerBotRoom) return false;
    if (roomHasRealPlayer(room) || room.lastMatchEndedAt > 0) return false;
    const since = pvpWaitSince.get(room.id);
    if (!since) return false;
    const host = players.get(room.hostConnId);
    const timeoutMs = host?.playerBot?.pvpWaitDissolveMs ?? DEFAULTS.pvpWaitDissolveMs;
    return now - since >= timeoutMs;
  }

  function cleanupStaleMaps() {
    for (const roomId of joinPlans.keys()) {
      if (!rooms.has(roomId)) joinPlans.delete(roomId);
    }
    for (const roomId of startPlans.keys()) {
      if (!rooms.has(roomId)) startPlans.delete(roomId);
    }
    for (const roomId of pvpWaitSince.keys()) {
      if (!rooms.has(roomId)) pvpWaitSince.delete(roomId);
    }
    for (const [connId, plan] of botJoinPlans.entries()) {
      const target = rooms.get(plan.roomId);
      const conn = players.get(connId);
      if (!target || !isWaiting(target) || isRoomWindingDown(target) || !conn || conn.roomId === plan.roomId) {
        botJoinPlans.delete(connId);
      }
    }
    for (const set of kickedRooms.values()) {
      for (const roomId of set) {
        if (!rooms.has(roomId)) set.delete(roomId);
      }
    }
  }

  function tick() {
    const now = Date.now();
    cleanupStaleMaps();

    const realPlayers = [...players.values()].filter((conn) => !conn.playerBot);
    const lobbyRealCount = realPlayers.filter((conn) => !conn.roomId).length;
    const realCount = realPlayers.length;

    const available = availableBots(realCount);

    // 0. 维护真人对战房（无真人加入）的等待计时器
    for (const room of rooms.values()) {
      if (isWaiting(room) && room.roomMode === 'pvp' && room.playerBotRoom && !roomHasRealPlayer(room) && !(room.lastMatchEndedAt > 0)) {
        if (!pvpWaitSince.has(room.id)) pvpWaitSince.set(room.id, now);
      } else {
        pvpWaitSince.delete(room.id);
      }
    }

    // 1. 处理已在等待房内的玩家 Bot：赛后/超时散场离开、攻防二号位礼让、拟人延迟准备、房主延迟开局
    for (const conn of connections) {
      const room = conn.roomId ? rooms.get(conn.roomId) : null;
      if (!isWaiting(room)) {
        readyPlans.delete(conn.id);
        leavePlans.delete(conn.id);
        continue;
      }

      if (isRoomWindingDown(room) || isUnjoinedPvpRoomExpired(room, now)) {
        // 刚打完一局且房内已无真人，或真人对战房长时间无人加入：模拟停留几秒后陆续离开，房间自然空掉解散
        readyPlans.delete(conn.id);
        let plan = leavePlans.get(conn.id);
        if (!plan || plan.roomId !== room.id) {
          plan = {
            roomId: room.id,
            at: now + randomBetween(conn.playerBot.leaveAfterMatchMinMs, conn.playerBot.leaveAfterMatchMaxMs),
          };
          leavePlans.set(conn.id, plan);
        }
        if (now >= plan.at) {
          leavePlans.delete(conn.id);
          conn.dispatch({ type: 'leave_room' });
        }
        continue;
      }

      // 房内有真人或是新开等待房：取消任何赛后离房计划
      leavePlans.delete(conn.id);

      // 无补位人机攻防房：若第二个玩家 Bot 在 2 号位且 3 号位空着，移到 3 号位把 2 号位留给真人
      maybeShiftSecondPayloadBotToSlot2(conn, room);

      const seat = room.seats.find((s) => s?.connId === conn.id);
      if (!seat || seat.connId === room.hostConnId || seat.ready) {
        readyPlans.delete(conn.id);
        continue;
      }

      let rPlan = readyPlans.get(conn.id);
      if (!rPlan || rPlan.roomId !== room.id) {
        const delay = randomBetween(conn.playerBot.readyDelayMinMs, conn.playerBot.readyDelayMaxMs);
        let at = now + delay;
        if (seat.unreadyDeadline > 0) {
          at = Math.min(at, Math.max(now, seat.unreadyDeadline - 2000));
        }
        rPlan = { roomId: room.id, at };
        readyPlans.set(conn.id, rPlan);
      } else if (seat.unreadyDeadline > 0 && rPlan.at > seat.unreadyDeadline - 2000) {
        rPlan.at = Math.max(now, seat.unreadyDeadline - 2000);
      }
      if (now >= rPlan.at) {
        readyPlans.delete(conn.id);
        conn.dispatch({ type: 'toggle_ready' });
      }
    }

    // 房主为玩家 Bot 且满员全员准备时，短暂停顿后开局（真人对战房无真人时绝不纯 Bot 开打）
    for (const room of rooms.values()) {
      if (!isWaiting(room) || isRoomWindingDown(room) || isUnjoinedPvpRoomExpired(room, now)) {
        startPlans.delete(room.id);
        continue;
      }
      if (room.roomMode === 'pvp' && !roomHasRealPlayer(room)) {
        startPlans.delete(room.id);
        continue;
      }
      const host = players.get(room.hostConnId);
      const active = activeSlotsForRoom(room);
      const canStart = Boolean(
        host?.playerBot &&
        active.every((i) => room.seats[i] !== null && room.seats[i].ready)
      );
      if (!canStart) {
        startPlans.delete(room.id);
        continue;
      }
      let sPlan = startPlans.get(room.id);
      if (!sPlan || sPlan.activityAt !== room.lastActivityAt) {
        sPlan = {
          activityAt: room.lastActivityAt,
          at: now + randomBetween(host.playerBot.startDelayMinMs, host.playerBot.startDelayMaxMs),
        };
        startPlans.set(room.id, sPlan);
      }
      if (now >= sPlan.at) {
        startPlans.delete(room.id);
        startReadyRoom(room);
      }
    }

    // 2. 对所有正在等人的等待房执行补位：
    //    - 真人较少时（!busy）：允许多个空闲玩家 Bot 各自独立随机计时，在十余秒内并行陆续加入（更贴近真人同时看到房间）；
    //    - 真人较多时（busy）：回退为逐个串行加入，避免玩家 Bot 抢占真人席位。
    const busy = lobbyRealCount >= 2 || realCount >= config.busyAt;
    const activeJoinRoomIds = new Set();
    const availableSet = new Set(available.map((c) => c.id));
    if (busy) {
      botJoinPlans.clear();
    } else {
      for (const connId of botJoinPlans.keys()) {
        if (!availableSet.has(connId)) botJoinPlans.delete(connId);
      }
    }

    for (const room of rooms.values()) {
      if (!isWaiting(room) || isRoomWindingDown(room) || isUnjoinedPvpRoomExpired(room, now)) continue;
      const gm = normalizeMode(room?.gameMode || 'classic');
      const emptySeats = activeSlotsForRoom(room).filter((i) => room.seats[i] === null && !locked(room.seats, i, room.roomMode, gm, room.unifiedFillAi)).length;
      if (emptySeats <= 0) continue;

      const hasReal = roomHasRealPlayer(room);
      // 真人对战房（PvP）在没有真人加入时，绝不让纯玩家 Bot 补位到满（至少保留 1 个空位等待真人）
      if (room.roomMode === 'pvp' && !hasReal && emptySeats <= 1) {
        joinPlans.delete(room.id);
        for (const [cid, p] of botJoinPlans.entries()) {
          if (p.roomId === room.id) botJoinPlans.delete(cid);
        }
        continue;
      }

      activeJoinRoomIds.add(room.id);
      // 仅当有真人在线且房间内暂无真人、且只剩最后 1 个空位时，先多留一段时间给真人加入；
      // 若超过 lastSeatHoldMs 真人仍未进来，或真人已下线，就正常补满最后一位开打。
      const holdLastSeat = !hasReal && emptySeats === 1 && realCount > 0;

      let eligible = available.filter((conn) =>
        !conn.roomId && !kickedRooms.get(conn.id)?.has(room.id)
      );
      if (!eligible.length && hasReal) {
        // 若大厅暂无空闲玩家 Bot，则允许处于纯 Bot 等待房（无真人）的玩家 Bot 转入真人房间补位
        eligible = available.filter((conn) => {
          if (!conn.roomId || conn.roomId === room.id || kickedRooms.get(conn.id)?.has(room.id)) return false;
          const curRoom = rooms.get(conn.roomId);
          return isWaiting(curRoom) && !roomHasRealPlayer(curRoom);
        });
      }

      // 人少时并行独立随机计时补位（最后 1 位需要 holdLastSeat 时仍走串行保留逻辑）
      if (!busy && !holdLastSeat) {
        joinPlans.delete(room.id);
        const maxParallelFill = (room.roomMode === 'pvp' && !hasReal)
          ? Math.max(0, emptySeats - 1)
          : ((!hasReal && realCount > 0) ? Math.max(0, emptySeats - 1) : emptySeats);

        // 先执行已到点的并行加入计划
        let remainingFill = maxParallelFill;
        const plannedConns = [];
        for (const [cid, plan] of botJoinPlans.entries()) {
          if (plan.roomId !== room.id) continue;
          const conn = players.get(cid);
          const stillEligible = conn && eligible.some((e) => e.id === cid);
          if (!stillEligible) {
            botJoinPlans.delete(cid);
            continue;
          }
          if (remainingFill <= 0) {
            botJoinPlans.delete(cid);
            continue;
          }
          if (now >= plan.at) {
            botJoinPlans.delete(cid);
            if (joinRoom(conn, room)) {
              remainingFill--;
            }
          } else {
            plannedConns.push(cid);
            remainingFill--;
          }
        }

        // 为仍缺的席位，给未排期的空闲玩家 Bot 各自生成独立随机加入时间
        if (remainingFill > 0) {
          const unplanned = eligible.filter((c) => !botJoinPlans.has(c.id) && c.roomId !== room.id);
          while (remainingFill > 0 && unplanned.length > 0) {
            const pickIdx = Math.floor(Math.random() * unplanned.length);
            const chosen = unplanned.splice(pickIdx, 1)[0];
            const base = Math.max(0, chosen.playerBot.joinRoomMs);
            const delay = base === 0 ? 0 : randomBetween(Math.round(base * 0.25), Math.round(base * 1.25));
            botJoinPlans.set(chosen.id, { roomId: room.id, at: now + delay });
            remainingFill--;
          }
        }
        continue;
      }

      // 人多时（busy）或仅剩最后 1 个保留位（holdLastSeat）：逐个串行加入
      for (const [cid, p] of botJoinPlans.entries()) {
        if (p.roomId === room.id) botJoinPlans.delete(cid);
      }
      let jPlan = joinPlans.get(room.id);
      if (!eligible.length) {
        joinPlans.delete(room.id);
        continue;
      }

      const sampleBot = eligible[0].playerBot;
      const normalBase = busy ? sampleBot.joinBusyRoomMs : sampleBot.joinRoomMs;
      const targetBase = holdLastSeat ? Math.max(normalBase, sampleBot.lastSeatHoldMs) : normalBase;

      if (!jPlan || jPlan.emptySeats !== emptySeats || jPlan.busy !== busy) {
        jPlan = {
          emptySeats,
          holdLastSeat,
          busy,
          at: now + jitterMs(targetBase),
        };
        joinPlans.set(room.id, jPlan);
      } else if (jPlan.holdLastSeat && !holdLastSeat) {
        // 真人刚刚断连或已有人进入，不再额外死等 lastSeatHoldMs，按正常补位节奏尽快补满
        jPlan.holdLastSeat = false;
        jPlan.at = Math.min(jPlan.at, now + jitterMs(normalBase));
      } else if (!jPlan.holdLastSeat && holdLastSeat) {
        jPlan.holdLastSeat = true;
        jPlan.at = Math.max(jPlan.at, now + jitterMs(targetBase));
      }

      if (now >= jPlan.at) {
        const chosen = randomItem(eligible);
        if (chosen && joinRoom(chosen, room)) {
          joinPlans.delete(room.id);
        }
      }
    }
    for (const roomId of joinPlans.keys()) {
      if (!activeJoinRoomIds.has(roomId)) joinPlans.delete(roomId);
    }

    // 3. 建房逻辑：统一走正常创建等待房 → 由步骤 2 陆续补位 → 准备 → 开打
    const hasOpenWaitingRoom = [...rooms.values()].some((room) =>
      isWaiting(room) && !isRoomWindingDown(room) && !isUnjoinedPvpRoomExpired(room, now)
    );

    if (realCount === 0) {
      lobbySince = null;
      // 只要场上还有任意活跃房间（等待补位或对局中），就等它打完散场后再重新算无人间隔
      if (rooms.size > 0) {
        idleSince = null;
        return;
      }
      idleSince ??= now;
      const free = available.filter((conn) => !conn.roomId);
      const hosts = free.filter((conn) => now - idleSince >= conn.playerBot.idleMatchMs);
      if (!config.idlePresets.length || !hosts.length || !canStartPractice()) return;

      const host = randomItem(hosts);
      const gameMode = randomItem(host.playerBot.gameModes) || 'classic';
      const presets = config.idlePresets.filter((preset) => requiredBotsForIdleRoom(preset, gameMode) <= free.length);
      if (!presets.length) return;
      const preset = gameMode === 'crown' ? 'coop3v3' : randomItem(presets);
      idleSince = now;
      createRoom(host, preset, true, { gameMode });
      return;
    }

    idleSince = null;
    if (lobbyRealCount < 1 || lobbyRealCount > 2) {
      lobbySince = null;
      return;
    }
    if (hasOpenWaitingRoom) {
      lobbySince = null;
      return;
    }
    lobbySince ??= now;
    const hosts = available.filter((conn) => !conn.roomId && now - lobbySince >= conn.playerBot.createRoomMs);
    const host = randomItem(hosts);
    if (!host) return;
    lobbySince = now;

    // 有其他真人在大厅时，支持攻防/皇冠的玩家 Bot 偶尔创建 4真人+2AI 皇冠房 或 4真人+2三号位补位AI 攻防房
    const pvpChoices = [];
    if (host.playerBot.gameModes.includes('crown')) {
      pvpChoices.push({ gameMode: 'crown', preset: 'pvp_4v2_crown' });
    }
    if (host.playerBot.gameModes.includes('payload')) {
      pvpChoices.push({ gameMode: 'payload', preset: 'pvp_4v2_fill' });
    }
    if (pvpChoices.length && Math.random() < host.playerBot.pvpRoomChance) {
      const picked = randomItem(pvpChoices);
      createRoom(host, picked.preset, false, { gameMode: picked.gameMode });
      return;
    }
    createRoom(host, 'coop3v3', false);
  }

  const timer = setInterval(tick, config.tickMs);
  timer.unref();
  logEvent('player_bots_started', { names: connections.map((conn) => conn.name) });
  return {
    stop: () => clearInterval(timer),
    connections,
  };
}
