#!/usr/bin/env node
/**
 * HexArena 3v3 · 在线联机大厅、BP、原生权威房间与天梯打榜服务器 (方案 B: 4C4G 固定 3M 带宽)
 *
 * 核心机制：
 *   1. 原生 C++ 权威引擎 (bin/server_engine) + 原生沙箱 Bot (bin/bots/*)，多核并发、内存低、可硬杀死循环。
 *   2. 仅在对局开始时占用「对局真人限额 + 对局 AI 限额」；建房、加入房间、看列表不受活跃限额阻挡。
 *   3. 隐式等待房间上限 (默认 30) + 闲置自动解散（解散前提醒，玩家响应续期）。
 *   4. 房间红蓝左右排布，支持 0~4 个 Bot，支持 BO1 / BO3 系列赛（最多3场）及开局 10s+10s BP 换装。
 *   5. 支持玩家上传 .cpp 打榜（安全检查 + 原生编译 + 冒烟测试 + Glicko-2 快速定级 + 低负载 Bradley-Terry 全局拟合）。
 */

import { computePlayerRating, parseStatBundle } from './docs/stage/replay-details.js';
import {
  PAYLOAD_TURRET_PRESETS, botSupportsMode, defaultBotForMode, defaultMapForMode, evalPayloadTwoHalf, guest, lineupMember,
  lineupName, locked, memberName, modeActiveSeats, modeDefaultSteps, modeMaxBots,
  modeTeamCount, normalizeMode, payloadEngineToRoom, roomSlotActive, rotateCrownBo3Seats,
  rotatePayloadBo3Seats, side, slotActive, slotInTeam, slotTeam, teamName, teamOnly,
  unifiedFillSlots, validMap, validMode,
} from './docs/stage/roster.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { CompilerQueue } from './server/compiler_queue.mjs';
import { ArenaDB, isBotEvaluating } from './server/db.mjs';
import { EngineProc, TurretAIManager, buildNextSeriesHistory } from './server/engine_proc.mjs';
import {
  getPlayerBotLoadout,
  loadPlayerBots,
  normalizeLoadout,
  probePlayerBotLoadouts,
  startPlayerBots,
} from './server/player_bots.mjs';
import { encodeBinaryFrame } from './server/protocol.mjs';
import {
  DEFAULT_ELO, DEFAULT_RD, DEFAULT_VOL, crownPairwiseResults, scaleEloDeltaByRating, updateGlicko2,
} from './server/rating.mjs';
import { GRACE_MS, isAbandoned, recordAbandonment, startBaseline, abandonmentFactor } from './server/takeover.mjs';
import { createBallot } from './server/bp.mjs';
import { SandboxBot } from './server/sandbox_bot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXE_SUFFIX = process.platform === 'win32' ? '.exe' : '';

const PORT = parseInt(process.env.HEX_PORT || '8787', 10);
const MAX_ACTIVE_PLAYERS = parseInt(process.env.HEX_MAX_PLAYERS || '20', 10);
const MAX_ACTIVE_BOTS = parseInt(process.env.HEX_MAX_BOTS || '40', 10);
const MAX_ROOMS = parseInt(process.env.HEX_MAX_ROOMS || '30', 10);
const MAX_BOTS_PER_ROOM = 4;

const IDLE_WARN_MS = parseInt(process.env.HEX_IDLE_WARN_MS || '240000', 10);
const IDLE_GRACE_MS = parseInt(process.env.HEX_IDLE_GRACE_MS || '60000', 10);
const AUTO_KICK_UNREADY_MS = parseInt(process.env.HEX_AUTO_KICK_MS || '30000', 10);
const SERIES_GAP_MS = parseInt(process.env.HEX_SERIES_GAP_MS || '10000', 10);
const DEBUG_ALLOW_MULTI = process.env.HEX_DEBUG_MULTI === '1' || process.env.HEX_DEBUG === '1';
const BP_VOTE_MS = parseInt(process.env.HEX_BP_VOTE_MS || '10000', 10);
const BP_SWAP_MS = parseInt(process.env.HEX_BP_SWAP_MS || '10000', 10);
const BP_REVEAL_MS = parseInt(process.env.HEX_BP_REVEAL_MS || '1200', 10);
const PLACEMENT_GAMES = parseInt(process.env.HEX_PLACEMENT_GAMES || '6', 10);
const HAS_CUSTOM_MATCH_STEPS = Boolean(process.env.HEX_MATCH_STEPS);
const MATCH_STEPS = parseInt(process.env.HEX_MATCH_STEPS || '3000', 10);
function defaultStepsForRoomMode(gm) {
  return HAS_CUSTOM_MATCH_STEPS ? MATCH_STEPS : modeDefaultSteps(gm);
}
const ALLOWED_ORIGIN = (process.env.HEX_ALLOWED_ORIGIN || '*').trim();
const ALLOWED_ORIGIN_LIST = ALLOWED_ORIGIN === '*'
  ? ['*']
  : ALLOWED_ORIGIN.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);

function matchOriginRule(origin, rule) {
  if (rule === '*') return true;
  if (origin === rule) return true;
  const starIdx = rule.indexOf('*.');
  if (starIdx > 0) {
    const prefix = rule.slice(0, starIdx);
    const suffix = rule.slice(starIdx + 1);
    if (origin.startsWith(prefix) && origin.endsWith(suffix) && origin.length > prefix.length + suffix.length) {
      const sub = origin.slice(prefix.length, origin.length - suffix.length);
      return /^[a-z0-9.-]+$/i.test(sub);
    }
  }
  return false;
}

function isOriginAllowed(origin) {
  if (!origin) return true;
  return ALLOWED_ORIGIN_LIST.some((rule) => matchOriginRule(origin, rule));
}

function resolveCorsOrigin(req) {
  const reqOrigin = req.headers.origin;
  if (ALLOWED_ORIGIN_LIST.includes('*')) return reqOrigin || '*';
  if (reqOrigin && isOriginAllowed(reqOrigin)) return reqOrigin;
  return ALLOWED_ORIGIN_LIST[0] || '*';
}
const ADMIN_TOKEN = (process.env.HEX_ADMIN_TOKEN || '').trim();

const BIN_DIR = path.resolve(process.env.HEX_BIN_DIR || path.join(HERE, 'bin'));
const DATA_DIR = path.resolve(process.env.HEX_DATA_DIR || path.join(HERE, 'data'));
const DEV_DIR = path.resolve(process.env.HEX_DEV_DIR || path.join(HERE, 'dev'));
const WASM_DIR = path.resolve(process.env.HEX_WASM_DIR || path.join(HERE, 'docs', 'wasm'));
const ENGINE_BIN = path.join(BIN_DIR, `server_engine${EXE_SUFFIX}`);
const noPlayerBotsFlag = process.argv.slice(2).includes('--no-player-bots');
const playerBotsArg = process.argv.slice(2).find((arg) => arg.startsWith('--player-bots='));
const envPlayerBotsRaw = process.env.HEX_PLAYER_BOTS_CONFIG;
const explicitPlayerBots = playerBotsArg !== undefined || envPlayerBotsRaw !== undefined;
let playerBotsAutoLocal = false;
let playerBotsConfig = null;
if (!noPlayerBotsFlag) {
  if (explicitPlayerBots) {
    const file = playerBotsArg !== undefined
      ? playerBotsArg.slice('--player-bots='.length)
      : envPlayerBotsRaw;
    if (file && file !== '0' && file !== 'false') {
      playerBotsConfig = loadPlayerBots(file);
    }
  } else if (process.env.NODE_ENV !== 'production') {
    const defaultFile = path.join(HERE, 'config', 'player-bots.json');
    if (fs.existsSync(defaultFile)) {
      try {
        playerBotsConfig = loadPlayerBots(defaultFile);
        playerBotsAutoLocal = true;
        if (process.env.HEX_LOCAL_FAST_BOTS !== '0') {
          for (const p of playerBotsConfig.players) {
            p.joinRoomMs = Math.min(p.joinRoomMs, 2500);
            p.joinBusyRoomMs = Math.min(p.joinBusyRoomMs, 5000);
            p.readyDelayMinMs = Math.min(p.readyDelayMinMs, 800);
            p.readyDelayMaxMs = Math.min(p.readyDelayMaxMs, 1800);
          }
        }
      } catch (err) {
        console.warn(`[HexArena Online] 跳过本地自动启动玩家 Bot: ${err.message}`);
      }
    }
  }
}

if (!fs.existsSync(ENGINE_BIN)) {
  console.error(`[FATAL] 找不到原生权威引擎: ${ENGINE_BIN}，请先运行 python build_native.py`);
  process.exit(1);
}

import { PlayerStats, profileStats } from './server/player_stats.mjs';
const playerStats = new PlayerStats(DATA_DIR);
const db = new ArenaDB({ dataDir: DATA_DIR, binDir: BIN_DIR, wasmDir: WASM_DIR });
db.init();

const players = new Map(); // connId -> { id, ws, roomId, playerId, name, charId, alive, lastChatAt }
const rooms = new Map();   // roomId -> Room
const matchQueue = [];     // 严格按先来后到排队的 roomId 列表（队首阻塞，不跳队）
const lobbyChatHistory = [];
let nextConnId = 1;
let nextRoomId = 1;
let nextChatId = 1;

function getQueuePosition(roomId) {
  const idx = matchQueue.indexOf(String(roomId));
  return idx >= 0 ? idx + 1 : 0;
}

function getActiveLoad() {
  let activePlayers = 0;
  let activeBots = 0;
  for (const r of rooms.values()) {
    if (!r.inGame) continue;
    for (const s of r.seats) {
      if (!s) continue;
      if (s.type === 'human') activePlayers++;
      else if (s.type === 'bot') activeBots++;
    }
  }
  return { activePlayers, activeBots };
}

function getQuota() {
  const { activePlayers, activeBots } = getActiveLoad();
  let playingRooms = 0;
  let waitingRooms = 0;
  for (const r of rooms.values()) {
    if (r.inGame || r.phase === 'queued') playingRooms++;
    else waitingRooms++;
  }
  return {
    activePlayers,
    maxActivePlayers: MAX_ACTIVE_PLAYERS,
    activeBots,
    maxActiveBots: MAX_ACTIVE_BOTS,
    roomsCount: rooms.size,
    playingRooms,
    waitingRooms,
    maxRooms: MAX_ROOMS,
    // 玩家在大厅、房间和对局中共用一个连接（含官方玩家 Bot）。
    onlineUsers: countOnlinePlayers(),
    realOnlineUsers: countRealOnlinePlayers(),
    queueDepth: compilerQueue.depth,
    matchQueueLength: matchQueue.length,
  };
}

const compilerQueue = new CompilerQueue({
  db,
  devDir: DEV_DIR,
  engineBin: ENGINE_BIN,
  getActiveLoad,
  placementGames: PLACEMENT_GAMES,
  matchSteps: MATCH_STEPS,
});
compilerQueue.startIdleScheduler(parseInt(process.env.HEX_IDLE_REFIT_MS || '60000', 10));

// ------------------------------------------------------------ 工具函数
function normalizeMatchSteps(v, gameMode = 'classic') {
  const n = Number(v);
  if (n === 1800) return 1800;
  if (n === 2400) return 2400;
  if (n === 3000) return 3000;
  return defaultStepsForRoomMode(normalizeMode(gameMode));
}

function roomGameMode(room) {
  return normalizeMode(room?.gameMode || 'classic');
}

function roomMaxBots(room) {
  return modeMaxBots(roomGameMode(room));
}

function roomActiveSlots(room) {
  const gm = roomGameMode(room);
  return [0, 1, 2, 3, 4, 5].filter((s) => roomSlotActive(gm, s));
}

function engineSlotForConn(room, cid) {
  if (!room || !cid) return -1;
  const list = Array.isArray(room.activeHalfSeats) ? room.activeHalfSeats : room.seats;
  return list.findIndex((s) => s?.connId === cid);
}

function roomTeamTagForSlot(gameMode, slot) {
  const tm = slotTeam(gameMode, slot);
  return tm === 0 ? 'X' : (tm === 1 ? 'Y' : 'Z');
}

function sendJson(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function logEvent(event, fields, room) {
  console.log(JSON.stringify({
    time: new Date().toISOString(),
    event,
    ...(room && { roomId: room.id, roomName: room.name }),
    ...fields,
  }));
}

function countRoomBots(room) {
  return room.seats.filter((s) => s && s.type === 'bot').length;
}

function countRoomHumans(room) {
  return room.seats.filter((s) => s && s.type === 'human').length;
}

function isRealPlayerSeat(seat) {
  return seat?.type === 'human' && !seat.playerBot;
}

function countOnlinePlayers() {
  return players.size;
}

function countRealOnlinePlayers() {
  return [...players.values()].filter((conn) => !conn.playerBot).length;
}

function broadcastToRoom(room, obj) {
  for (const s of room.seats) {
    if (s && s.type === 'human') {
      const conn = players.get(s.connId);
      if (conn) sendJson(conn.ws, obj);
    }
  }
}

const roster = JSON.parse(fs.readFileSync(path.join(HERE, 'docs/wasm/bots_manifest.json'), 'utf8')).bots;

function roomTeams(room) {
  const gm = roomGameMode(room);
  const groups = gm === 'crown' ? [0, 2, 4] : [0, 3];
  return groups.map((start, i) => {
    const seats = side(room.seats, start, gm);
    return seats.some((s) => s?.type === 'human')
      ? (room.teamNames[i] || '')
      : lineupName(seats.map((s) => s?.botId), roster);
  });
}

function normalizeRoomMode(mode, preset = 'coop3v3') {
  if (mode === 'pvp' || mode === 'pve') return mode;
  return (preset === 'pvp6' || preset === 'pvp_4v2_fill' || preset === 'pvp_4v2_crown') ? 'pvp' : 'pve';
}

function playerRoomElo(playerId, roomMode) {
  const pl = playerId ? db.players.get(playerId) : null;
  if (!pl) return DEFAULT_ELO;
  db.ensurePlayerFields(pl);
  return Math.round((roomMode === 'pve' ? pl.pveElo : pl.pvpElo) ?? DEFAULT_ELO);
}

function refreshRoomHumanElos(room) {
  if (!room) return;
  for (const seat of room.seats) {
    if (seat?.type === 'human') {
      seat.elo = playerRoomElo(seat.playerId, room.roomMode);
    }
  }
}

function restorePostSeriesSeats(room) {
  if (!room) return;
  const gm = roomGameMode(room);
  const pre = room.preSeriesState;
  room.preSeriesState = null;
  if (pre && Array.isArray(pre.seats) && pre.seats.length === 6) {
    const aliveConns = new Map();
    for (const s of room.seats) {
      if (s?.type === 'human' && s.connId) aliveConns.set(s.connId, s);
    }
    const restored = new Array(6).fill(null);
    const placedConns = new Set();
    for (let i = 0; i < 6; i++) {
      const orig = pre.seats[i];
      if (!orig) continue;
      if (orig.type === 'human') {
        const cur = aliveConns.get(orig.connId);
        if (cur) {
          cur.teamTag = roomTeamTagForSlot(gm, i);
          if (cur.playerBot) {
            cur.loadout = getPlayerBotLoadout(cur.playerBot, i, gm, false);
            cur.defLoadout = getPlayerBotLoadout(cur.playerBot, i, gm, true);
          }
          restored[i] = cur;
          placedConns.add(orig.connId);
        }
      } else if (orig.type === 'bot') {
        restored[i] = { ...orig, teamTag: roomTeamTagForSlot(gm, i) };
      }
    }
    for (const [cid, seat] of aliveConns.entries()) {
      if (placedConns.has(cid)) continue;
      const empty = restored.findIndex((s) => s === null);
      if (empty >= 0) {
        seat.teamTag = roomTeamTagForSlot(gm, empty);
        restored[empty] = seat;
      }
    }
    room.seats = restored;
    if (Array.isArray(pre.teamNames)) {
      room.teamNames = pre.teamNames.slice();
    }
    return;
  }
  restorePveSideOrder(room);
}

function restorePveSideOrder(room) {
  if (!room || room.roomMode !== 'pve') return;
  const gm = roomGameMode(room);
  if (side(room.seats, 3).some(s => s?.type === 'human') && !side(room.seats, 0).some(s => s?.type === 'human')) {
    room.seats = [
      room.seats[3], room.seats[4], room.seats[5],
      room.seats[0], room.seats[1], room.seats[2],
    ];
    room.teamNames.reverse();
    for (let s = 0; s < 6; s++) {
      const seat = room.seats[s];
      if (!seat) continue;
      seat.teamTag = s < 3 ? 'X' : 'Y';
      if (seat.playerBot) {
        seat.loadout = getPlayerBotLoadout(seat.playerBot, s, gm, false);
        seat.defLoadout = getPlayerBotLoadout(seat.playerBot, s, gm, true);
      }
    }
  }
}

function serializeRoomSummary(r) {
  const gm = roomGameMode(r);
  const mapSeat = (s) => (s ? { name: s.name, type: s.type } : null);
  const teamA = (gm === 'crown' ? r.seats.slice(0, 2) : r.seats.slice(0, 3)).map(mapSeat).filter(Boolean);
  const teamB = (gm === 'crown' ? r.seats.slice(2, 4) : r.seats.slice(3, 6)).map(mapSeat).filter(Boolean);
  const teamC = gm === 'crown' ? r.seats.slice(4, 6).map(mapSeat).filter(Boolean) : [];
  return {
    id: r.id,
    name: r.name,
    gameMode: gm,
    roomMode: r.roomMode || 'pve',
    mapId: r.mapId,
    teamNames: roomTeams(r),
    unifiedFillAi: Boolean(r.unifiedFillAi),
    joinable: roomActiveSlots(r).some((i) => !r.seats[i] && !locked(r.seats, i, r.roomMode, gm, r.unifiedFillAi)),
    seriesMode: r.seriesMode,
    enableBp: r.enableBp,
    steps: r.steps || modeDefaultSteps(gm),
    inGame: r.inGame,
    phase: r.phase || 'lobby',
    queuePos: getQueuePosition(r.id),
    queueLen: matchQueue.length,
    humanCount: countRoomHumans(r),
    botCount: countRoomBots(r),
    maxBotsPerRoom: roomMaxBots(r),
    teamA,
    teamB,
    ...(gm === 'crown' ? { teamC } : {}),
    series: r.series ? {
      gameIndex: r.series.gameIndex || 1,
      winsX: r.series.winsX || 0,
      winsY: r.series.winsY || 0,
      ...(gm === 'crown' ? {
        winsZ: r.series.winsZ || 0,
        totalX: r.series.totalX || 0,
        totalY: r.series.totalY || 0,
        totalZ: r.series.totalZ || 0,
      } : {}),
    } : null,
    startedAt: r.matchStartedAt || 0,
    ...(r.live ? { live: r.live } : {}),
  };
}

function resolveHumanTurretSelection(playerId, requestedId = '') {
  const player = playerId ? db.players.get(playerId) : null;
  const raw = String(requestedId || player?.turretBotId || 'default').trim();
  if (!raw || raw === 'default') return { id: 'default', spec: null };
  const preset = PAYLOAD_TURRET_PRESETS.find((item) => item.id === raw && item.botId);
  if (preset) {
    const spec = db.resolveBotSpec(preset.botId);
    return spec ? { id: preset.id, spec } : { id: 'default', spec: null };
  }
  if (raw === 'standalone') {
    const st = player?.standaloneTurret;
    if (st && st.status === 'ready' && st.binaryPath && fs.existsSync(st.binaryPath)) {
      return { id: 'standalone', spec: { binaryPath: st.binaryPath, args: [] } };
    }
    return { id: 'default', spec: null };
  }
  const bot = db.bots.get(raw);
  if (bot && bot.ownerId === playerId && bot.status === 'ready' && bot.hasTurretAi) {
    const spec = db.resolveBotSpec(bot.id);
    if (spec) return { id: bot.id, spec };
  }
  return { id: 'default', spec: null };
}

function normalizeTurretBotId(playerId, requestedId) {
  return resolveHumanTurretSelection(playerId, requestedId).id;
}

function serializeRoomDetail(r, viewerSlot = -1) {
  const gm = roomGameMode(r);
  const viewerTeam = viewerSlot >= 0 ? slotTeam(gm, viewerSlot) : -1;
  return {
    id: r.id,
    name: r.name,
    gameMode: gm,
    roomMode: r.roomMode || 'pve',
    mapId: r.mapId,
    teamNames: roomTeams(r),
    unifiedFillAi: Boolean(r.unifiedFillAi),
    joinable: roomActiveSlots(r).some((i) => !r.seats[i] && !locked(r.seats, i, r.roomMode, gm, r.unifiedFillAi)),
    seriesMode: r.seriesMode,
    enableBp: r.enableBp,
    steps: r.steps || modeDefaultSteps(gm),
    hostConnId: r.hostConnId,
    inGame: r.inGame,
    phase: r.phase || 'lobby',
    queuePos: getQueuePosition(r.id),
    queueLen: matchQueue.length,
    botCount: countRoomBots(r),
    maxBotsPerRoom: roomMaxBots(r),
    series: r.series || null,
    seats: r.seats.map((s, slot) => (s ? {
      type: s.type,
      connId: s.connId || null,
      playerId: s.playerId || null,
      botId: s.botId || null,
      name: s.name,
      elo: s.elo ?? DEFAULT_ELO,
      ready: Boolean(s.ready),
      offline: !!s.offlineAt,
      aiControlled: !!s.aiControlled,
      deserterUntil: db.players.get(s.playerId)?.abandonmentBadgeUntil || 0,
      unreadyKickAt: s.unreadyDeadline || 0,
      charId: s.charId || 'auto',
      teamTag: s.teamTag || 'X',
      loadout: (s.type === 'human' && viewerTeam >= 0 && slotTeam(gm, slot) === viewerTeam)
        ? normalizeLoadout(
          s.playerBot
            ? (s.loadout && Number.isFinite(Number(s.loadout.body)) ? s.loadout : getPlayerBotLoadout(s.playerBot, slot, gm, false))
            : s.loadout
        )
        : null,
      defLoadout: (gm === 'payload' && s.type === 'human' && viewerTeam >= 0 && slotTeam(gm, slot) === viewerTeam)
        ? normalizeLoadout(
          s.playerBot
            ? (s.defLoadout && Number.isFinite(Number(s.defLoadout.body)) ? s.defLoadout : getPlayerBotLoadout(s.playerBot, slot, gm, true))
            : (s.defLoadout || s.loadout)
        )
        : null,
      turretBotId: (gm === 'payload' && s.type === 'human' && viewerTeam >= 0 && slotTeam(gm, slot) === viewerTeam)
        ? normalizeTurretBotId(s.playerId, s.turretBotId)
        : null,
    } : null)),
  };
}

function broadcastLobby() {
  const payload = {
    type: 'lobby',
    quota: getQuota(),
    rooms: Array.from(rooms.values()).map(serializeRoomSummary),
  };
  for (const p of players.values()) {
    if (!p.roomId) sendJson(p.ws, payload);
  }
}

// One compact update per second for all running games. Full lobby snapshots
// carry the same state so a newly connected viewer need not wait for a tick.
setInterval(() => {
  const games = [];
  for (const r of rooms.values()) {
    if (r.phase === 'playing' && r.live) games.push([r.id, r.live]);
  }
  if (!games.length) return;
  let wire;
  for (const p of players.values()) {
    if (p.roomId || p.playerBot || p.ws?.readyState !== 1 || p.ws.bufferedAmount > 65536) continue;
    wire ??= JSON.stringify({ type: 'lobby_scores', games });
    p.ws.send(wire);
  }
}, 1000).unref();

function broadcastRoomOnlineCount() {
  const payload = { type: 'online_count', onlineUsers: countOnlinePlayers() };
  for (const p of players.values()) {
    if (p.roomId) sendJson(p.ws, payload);
  }
}

function broadcastRoom(r) {
  const quota = getQuota();
  for (let slot = 0; slot < 6; slot++) {
    const s = r.seats[slot];
    if (s && s.type === 'human') {
      const conn = players.get(s.connId);
      if (conn?.ws) {
        sendJson(conn.ws, {
          type: 'room',
          quota,
          room: serializeRoomDetail(r, slot),
        });
      }
    }
  }
}

function touchRoom(r) {
  if (!r) return;
  r.lastActivityAt = Date.now();
  r.idleWarnSentAt = 0;
}

function makeBotSeat(botId, teamTag) {
  const b = db.bots.get(botId);
  if (!b || b.status !== 'ready' || !db.resolveBotBinary(botId)) return null;
  return {
    type: 'bot',
    botId: b.id,
    name: memberName(roster.find(item => item.id === b.id) || b),
    elo: Math.round(db.bots.get(db.rankedId(b.id))?.elo ?? DEFAULT_ELO),
    ready: true,
    charId: 'auto',
    teamTag,
  };
}

function buildLineup(room, start, id) {
  const gm = roomGameMode(room);
  const root = roster.find((b) => b.id === id && b.team && b.seat === 0 && botSupportsMode(b, gm));
  if (!root) return null;
  if (side(room.seats, start, gm).some((s) => s?.type === 'human')) return null;
  const count = gm === 'crown' ? 2 : 3;
  const tag = roomTeamTagForSlot(gm, start);
  const seats = Array.from({ length: count }, (_, i) => makeBotSeat(lineupMember(roster, id, i, gm), tag));
  return seats.every(Boolean) ? seats : null;
}

function applyRoomPreset(room, preset, botId = '', wholeTeam = false) {
  const gm = roomGameMode(room);
  const maxBots = roomMaxBots(room);
  const fallbackId = defaultBotForMode(gm);
  const reqBotId = botId || fallbackId;
  const isPvpPreset = preset === 'pvp6' || preset === 'pvp_4v2_fill' || preset === 'pvp_4v2_crown';
  if (!isPvpPreset && room.roomMode !== 'pve') return { ok: false, error: '请先切换到对战 AI 模式再应用人机预设。' };

  if (preset === 'pvp6') {
    for (let s = 0; s < 6; s++) {
      if (room.seats[s]?.type === 'bot') room.seats[s] = null;
    }
    room.unifiedFillAi = false;
    return { ok: true };
  }

  if (preset === 'pvp_4v2_fill') {
    if (gm === 'crown') return { ok: false, error: '皇冠模式请使用「4真人 vs 2 AI」或开启三队 2 号位统一补位 AI。' };
    if (room.roomMode !== 'pvp') return { ok: false, error: '4真人 + 2补位AI 预设仅在真人对战模式下可用。' };
    const fillSlots = unifiedFillSlots(gm);
    if (fillSlots.some((s) => room.seats[s]?.type === 'human')) {
      return { ok: false, error: '补位席位（A3/B3）已有真人玩家，请先换座后再应用该预设。' };
    }
    if (teamOnly(reqBotId) || guest(reqBotId)) {
      return { ok: false, error: '统一补位 AI 仅支持常规单人 AI，不可使用整队或特邀 AI。' };
    }
    const botObj = db.bots.get(reqBotId);
    const chosenBotId = (botObj && botSupportsMode(botObj, gm) && db.resolveBotBinary(reqBotId)) ? reqBotId : fallbackId;
    for (let s = 0; s < 6; s++) {
      if (room.seats[s]?.type === 'bot') room.seats[s] = null;
    }
    for (const s of fillSlots) {
      const seat = makeBotSeat(chosenBotId, roomTeamTagForSlot(gm, s));
      if (!seat) return { ok: false, error: '所选 AI 不可用或尚未完成定级。' };
      room.seats[s] = seat;
    }
    room.unifiedFillAi = true;
    return { ok: true };
  }

  if (preset === 'pvp_4v2_crown') {
    if (gm !== 'crown') return { ok: false, error: '「两队4真人 vs 2 AI」预设仅在皇冠湖心岛模式下可用。' };
    if (room.roomMode !== 'pvp') return { ok: false, error: '「两队4真人 vs 2 AI」预设仅在真人对战模式下可用。' };
    if (room.seats[4]?.type === 'human' || room.seats[5]?.type === 'human') {
      return { ok: false, error: '绿方席位（C1/C2）已有真人玩家，请先换座后再应用 4真人 vs 2 AI 预设。' };
    }
    if (guest(reqBotId)) return { ok: false, error: '真人对战模式不可使用特邀 AI。' };
    if (teamOnly(reqBotId) && !wholeTeam) return { ok: false, error: '请勾选整队参加并选择可用的完整队伍。' };
    const lineup = wholeTeam ? buildLineup(room, 4, reqBotId) : null;
    if (wholeTeam && !lineup) return { ok: false, error: '请勾选整队参加并选择可用的完整队伍。' };
    const botObj = db.bots.get(reqBotId);
    const chosenBotId = (botObj && botSupportsMode(botObj, gm) && db.resolveBotBinary(reqBotId)) ? reqBotId : fallbackId;
    for (let s = 0; s < 6; s++) {
      if (room.seats[s]?.type === 'bot') room.seats[s] = null;
    }
    for (const s of [4, 5]) {
      const seat = lineup ? lineup[s - 4] : makeBotSeat(chosenBotId, roomTeamTagForSlot(gm, s));
      if (!seat) return { ok: false, error: '所选 AI 不可用或尚未完成定级。' };
      room.seats[s] = seat;
    }
    room.unifiedFillAi = false;
    return { ok: true };
  }

  if (teamOnly(reqBotId) && !wholeTeam) return { ok: false, error: '请勾选整队参加并选择可用的完整队伍。' };
  const oppStart = gm === 'crown' ? 2 : 3;
  const lineup = wholeTeam ? buildLineup(room, oppStart, reqBotId) : null;
  if (wholeTeam && (!lineup || maxBots < lineup.length)) {
    return { ok: false, error: '请勾选整队参加，并确认对手阵营无真人玩家。' };
  }
  const botObj = db.bots.get(reqBotId);
  const chosenBotId = (botObj && botSupportsMode(botObj, gm) && db.resolveBotBinary(reqBotId)) ? reqBotId : fallbackId;
  if (guest(chosenBotId) && side(room.seats, 3, gm).some((s) => s?.type === 'human')) {
    return { ok: false, error: '请确认对手阵营无真人玩家。' };
  }
  // 先清空现有 bot，保留真人
  for (let s = 0; s < 6; s++) {
    if (room.seats[s]?.type === 'bot') room.seats[s] = null;
  }
  room.unifiedFillAi = false;

  let targetSlots;
  if (gm === 'crown') {
    targetSlots = [2, 3, 4, 5];
  } else {
    targetSlots = preset === 'coop_2v3_1bot' ? [2, 3, 4, 5] : [3, 4, 5];
  }

  let bots = countRoomBots(room);
  for (const s of targetSlots) {
    if (bots >= maxBots) break;
    if (room.seats[s] === null) {
      const inOwn = slotTeam(gm, s) === 0;
      const id = inOwn && (wholeTeam || guest(chosenBotId)) ? fallbackId : lineupMember(roster, chosenBotId, s, gm);
      const useLineup = lineup && ((gm === 'crown' && s >= 2 && s < 4) || (gm !== 'crown' && s >= 3));
      const seat = useLineup ? lineup[s - oppStart] : makeBotSeat(id, roomTeamTagForSlot(gm, s));
      if (seat) {
        room.seats[s] = seat;
        bots++;
      }
    }
  }
  return { ok: true };
}

function syncAutoKickTimers(room) {
  if (!room) return;
  const active = roomActiveSlots(room);
  const fullLobby = !room.inGame && (room.phase || 'lobby') === 'lobby' && active.every((i) => room.seats[i] !== null);
  const now = Date.now();
  for (const s of room.seats) {
    if (!s) continue;
    if (fullLobby && s.type === 'human' && s.connId !== room.hostConnId && !s.ready) {
      if (!s.unreadyDeadline || s.unreadyDeadline <= 0) {
        s.unreadyDeadline = now + AUTO_KICK_UNREADY_MS;
      }
    } else {
      s.unreadyDeadline = 0;
    }
  }
}

function touchSeatActivity(room, connId) {
  if (!room || room.inGame || (room.phase || 'lobby') !== 'lobby') return false;
  const seat = room.seats.find((s) => s?.type === 'human' && s.connId === connId);
  if (!seat || seat.connId === room.hostConnId || seat.ready) return false;
  if (seat.unreadyDeadline > 0) {
    seat.unreadyDeadline = Date.now() + AUTO_KICK_UNREADY_MS;
    return true;
  }
  return false;
}

function canFitRoomLoad(room) {
  const humansNeeded = countRoomHumans(room);
  const botsNeeded = countRoomBots(room);
  const load = getActiveLoad();
  return load.activePlayers + humansNeeded <= MAX_ACTIVE_PLAYERS &&
         load.activeBots + botsNeeded <= MAX_ACTIVE_BOTS;
}

function startRoomMatchNow(room) {
  runSingleMatch(room).catch((err) => {
    logEvent('match_failed', { error: err?.message || String(err) }, room);
    room.inGame = false;
    room.phase = 'lobby';
    room.series = null;
    releaseOfflineSeats(room);
    syncAutoKickTimers(room);
    broadcastToRoom(room, { type: 'error', message: `对局异常：${err?.message || err}` });
    broadcastRoom(room);
    broadcastLobby();
    processMatchQueue();
  });
}

function removeFromMatchQueue(roomId, notifyMsg = '') {
  const rid = String(roomId);
  const idx = matchQueue.indexOf(rid);
  if (idx < 0) return false;
  matchQueue.splice(idx, 1);
  const room = rooms.get(rid);
  if (room && !room.inGame && room.phase === 'queued') {
    room.phase = 'lobby';
    syncAutoKickTimers(room);
    if (notifyMsg) broadcastToRoom(room, { type: 'error', message: notifyMsg });
    broadcastRoom(room);
  }
  for (const qid of matchQueue) {
    const qr = rooms.get(qid);
    if (qr) broadcastRoom(qr);
  }
  broadcastLobby();
  processMatchQueue();
  return true;
}

function processMatchQueue() {
  while (matchQueue.length > 0) {
    const headId = matchQueue[0];
    const room = rooms.get(headId);
    if (!room || room.inGame || room.phase !== 'queued') {
      matchQueue.shift();
      continue;
    }
    // 严格先来后到：队首房间所需资源未满足时直接停止调度，后续房间绝不插队
    if (!canFitRoomLoad(room)) break;
    matchQueue.shift();
    startRoomMatchNow(room);
    for (const qid of matchQueue) {
      const qr = rooms.get(qid);
      if (qr) broadcastRoom(qr);
    }
    broadcastLobby();
  }
  const load = getActiveLoad();
  if (load.activePlayers === 0 && load.activeBots === 0) {
    compilerQueue.notifyIdle();
  }
}

function controlStatus(room) {
  return { type: 'control_status', states: (room.activeHalfSeats || room.seats).map(s =>
    s?.aiControlled ? 'ai' : s?.offlineAt ? 'offline' : '') };
}

function clearInput(room, cid) {
  const input = room.humanInputs?.[engineSlotForConn(room, cid)];
  if (input) {
    input.moving = input.aimValid = false;
    input.pending.length = 0;
  }
}

function disconnectPlayer(conn) {
  const room = rooms.get(conn.roomId);
  const seat = room?.seats.find(s => s?.connId === conn.id);
  if (!room?.inGame || !isRealPlayerSeat(seat)) return removePlayerFromRoom(conn, 'disconnect');
  clearInput(room, conn.id);
  conn.roomId = null;
  seat.offlineAt = conn.timeoutSince || Date.now();
  // For a silent timeout include combat ticks since the last confirmed pong.
  if (conn.timeoutSince && conn.confirmedAttendance === seat.attendance) {
    seat.attendance.offlineTicks += seat.attendance.playedTicks - conn.confirmedTicks;
  }
  room.bpState?.onHumanLeft?.();
  broadcastToRoom(room, controlStatus(room));
  broadcastRoom(room);
}

function releaseOfflineSeats(room) {
  for (const seat of room.seats.slice()) {
    if (seat?.offlineAt) removePlayerFromRoom({ id: seat.connId, playerId: seat.playerId, roomId: room.id }, 'match_finished');
    if (seat) seat.aiControlled = false;
  }
}

function resumePlayer(conn) {
  for (const room of rooms.values()) {
    if (!room.inGame) continue;
    const seat = room.seats.find(s => isRealPlayerSeat(s) && s.playerId === conn.playerId &&
      (!DEBUG_ALLOW_MULTI || s.offlineAt));
    if (!seat) continue;
    const oldId = seat.connId;
    const old = players.get(oldId);
    if (old) old.roomId = null;
    clearInput(room, oldId);
    if (room.hostConnId === oldId) room.hostConnId = conn.id;
    if (room.seriesNextReady?.delete(oldId)) room.seriesNextReady.add(conn.id);
    seat.connId = conn.id;
    seat.offlineAt = 0;
    seat.aiControlled = false;
    conn.roomId = room.id;
    conn.lastPong = Date.now();
    return room;
  }
  return null;
}

function syncResumedPlayer(conn, room) {
  broadcastRoom(room);
  const slot = engineSlotForConn(room, conn.id);
  if (room.bpState?.resume) room.bpState.resume(conn.ws);
  if (room.phase === 'playing' && room.startPacket) {
    sendJson(conn.ws, { ...room.startPacket, humanSlot: slot, resumed: true });
    for (const frame of room.recentFrames) conn.ws.send(frame);
  }
  broadcastToRoom(room, controlStatus(room));
  logEvent('match_resumed', { playerId: conn.playerId, slot }, room);
}

function removePlayerFromRoom(conn, reason) {
  if (!conn.roomId) return;
  const r = rooms.get(conn.roomId);
  conn.roomId = null;
  if (!r) return;
  const wasQueued = r.phase === 'queued';
  const wasSeriesGap = r.phase === 'series_gap';
  const slot = r.seats.findIndex((s) => s?.connId === conn.id);
  if (slot >= 0) {
    const seat = r.seats[slot];
    r.seats[slot] = null;
    logEvent('room_left', { connId: conn.id, playerId: conn.playerId, playerName: seat.name, reason }, r);
  }
  if (r.activeHalfSeats) {
    const hsIdx = r.activeHalfSeats.findIndex((s) => s?.connId === conn.id);
    if (hsIdx >= 0) r.activeHalfSeats[hsIdx] = null;
  }
  const remaining = r.seats.filter((s) => s && s.type === 'human');
  const remainingReal = remaining.filter(isRealPlayerSeat);
  if (remaining.length === 0) {
    r.stopping = true;
    if (r.seriesTimer) { clearTimeout(r.seriesTimer); r.seriesTimer = null; }
    if (r.bpAbort) r.bpAbort();
    const qi = matchQueue.indexOf(r.id);
    if (qi >= 0) matchQueue.splice(qi, 1);
    rooms.delete(r.id);
    logEvent('room_closed', { reason: 'empty' }, r);
    processMatchQueue();
  } else {
    if (r.hostConnId === conn.id) {
      const nextHost = remainingReal[0] || remaining[0];
      r.hostConnId = nextHost.connId;
      nextHost.ready = true;
      nextHost.unreadyDeadline = 0;
    }
    if (wasSeriesGap) {
      if (r.seriesTimer) { clearTimeout(r.seriesTimer); r.seriesTimer = null; }
      r.inGame = false;
      r.phase = 'lobby';
      r.series = null;
      r.seriesNextReady = null;
      r.seriesGapDeadline = 0;
      restorePostSeriesSeats(r);
      refreshRoomHumanElos(r);
      for (const s of r.seats) {
        if (s?.type === 'human') {
          s.ready = (s.connId === r.hostConnId);
          s.unreadyDeadline = 0;
        }
      }
      broadcastToRoom(r, { type: 'error', message: '有玩家离开房间，BO3 系列赛已终止。' });
      processMatchQueue();
    }
    if (wasQueued) {
      removeFromMatchQueue(r.id, '有玩家离开房间，已自动取消排队。');
    }
    r.bpState?.onHumanLeft?.();
    syncAutoKickTimers(r);
    touchRoom(r);
    broadcastRoom(r);
  }
  broadcastLobby();
}

// ------------------------------------------------------------ 闲置房间 & 满员未准备超时自动踢出检测
const idleCheckTimer = setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const r of Array.from(rooms.values())) {
    if (r.inGame || r.phase === 'queued' || r.series?.active) continue;
    if (!r.idleWarnSentAt) {
      if (now - r.lastActivityAt >= IDLE_WARN_MS) {
        r.idleWarnSentAt = now;
        broadcastToRoom(r, {
          type: 'room_idle_warning',
          secondsLeft: Math.max(5, Math.ceil(IDLE_GRACE_MS / 1000)),
        });
      }
    } else if (now - r.idleWarnSentAt >= IDLE_GRACE_MS) {
      broadcastToRoom(r, {
        type: 'room_dissolved',
        reason: '房间长时间无操作且未响应续期提示，已自动解散。',
      });
      for (const s of r.seats) {
        if (s && s.type === 'human') {
          const conn = players.get(s.connId);
          if (conn) conn.roomId = null;
        }
      }
      const qi = matchQueue.indexOf(r.id);
      if (qi >= 0) matchQueue.splice(qi, 1);
      rooms.delete(r.id);
      logEvent('room_closed', { reason: 'idle' }, r);
      changed = true;
    }
  }
  if (changed) broadcastLobby();
}, Math.max(500, Math.min(10000, Math.floor(IDLE_WARN_MS / 4))));
idleCheckTimer.unref?.();

const autoKickTimer = setInterval(() => {
  const now = Date.now();
  const lobbySnap = () => ({ type: 'lobby', quota: getQuota(), rooms: Array.from(rooms.values()).map(serializeRoomSummary) });
  for (const r of Array.from(rooms.values())) {
    if (r.inGame || (r.phase || 'lobby') !== 'lobby') continue;
    if (roomActiveSlots(r).some((i) => r.seats[i] === null)) continue;
    let kickedAny = false;
    for (let s = 0; s < 6; s++) {
      const seat = r.seats[s];
      if (!seat || seat.type !== 'human' || seat.connId === r.hostConnId || seat.ready) continue;
      if (seat.unreadyDeadline > 0 && now >= seat.unreadyDeadline) {
        r.seats[s] = null;
        logEvent('room_left', { connId: seat.connId, playerId: seat.playerId, playerName: seat.name, reason: 'unready_timeout' }, r);
        const conn = players.get(seat.connId);
        if (conn) {
          conn.roomId = null;
          sendJson(conn.ws, {
            type: 'room_kicked',
            reason: `房间已满员，你在 ${Math.round(AUTO_KICK_UNREADY_MS / 1000)} 秒内无操作且未准备，已被自动移出房间。`,
          });
          sendJson(conn.ws, lobbySnap());
        }
        kickedAny = true;
      }
    }
    if (kickedAny) {
      syncAutoKickTimers(r);
      touchRoom(r);
      broadcastRoom(r);
      broadcastLobby();
    }
  }
}, 500);
autoKickTimer.unref?.();

// ------------------------------------------------------------ BP 投票与换装阶段
function delayAbortable(ms, room) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    const prevAbort = room.bpAbort;
    room.bpAbort = () => {
      clearTimeout(t);
      prevAbort?.();
      resolve();
    };
  });
}

async function runBpPhase(room, engine, bots, initLoadouts, opts = {}) {
  const gm = roomGameMode(room);
  const halfSeats = opts.halfSeats || room.seats;
  const payloadHalf = opts.payloadHalf ?? null;
  const activeSlots = [0, 1, 2, 3, 4, 5].filter((s) => slotActive(gm, s));
  const nTeams = modeTeamCount(gm);
  const humanSlots = [];
  for (const s of activeSlots) {
    if (isRealPlayerSeat(halfSeats[s])) humanSlots.push(s);
  }
  const interactive = room.enableBp && humanSlots.length > 0;
  if (interactive) {
    room.phase = 'bp_vote';
    broadcastRoom(room);
    broadcastLobby();
  }

  // Bot 先走完 stage2 draft_msg
  for (const s of activeSlots) {
    if (bots[s]) {
      const dl = await engine.request({ cmd: 'draft_loadouts', slot: s });
      bots[s].pushInput(dl.text);
    }
  }
  await Promise.all(activeSlots.map(async (s) => {
    const b = bots[s];
    if (!b) return;
    const ln = await b.readOutputLine(1500, '0');
    await engine.request({ cmd: 'set_draft_msg', slot: s, line: ln || '0' });
  }));
  for (const s of activeSlots) {
    if (bots[s]) {
      const dm = await engine.request({ cmd: 'draft_msgs', slot: s });
      bots[s].pushInput(dm.text);
    }
  }

  // Collect every response now. A player bot only volunteers if it actually
  // proposes a different kit. No proposal is sent to the engine before lock.
  const proposals = [];
  await Promise.all(activeSlots.map(async s => {
    if (bots[s]) proposals[s] = await bots[s].readOutputLine(1500, '');
  }));
  const ballot = createBallot(gm, halfSeats, initLoadouts, proposals, BP_VOTE_MS);
  async function applyProposals() {
    for (const s of activeSlots) {
      if (!proposals[s] || (!room.enableBp && halfSeats[s]?.playerBot)) continue;
      if (!room.enableBp || ballot.accepted(s)) {
        await engine.request({ cmd: 'set_req_loadout', slot: s, line: proposals[s] });
      }
    }
  }
  if (!interactive) {
    ballot.update(BP_VOTE_MS, true);
    await applyProposals();
    return engine.request({ cmd: 'finalize_draft' });
  }

  const bpSeats = halfSeats.map((s) => (s ? {
    type: s.type,
    connId: s.connId || null,
    playerId: s.playerId || null,
    botId: s.botId || null,
    name: s.name,
    elo: s.elo ?? DEFAULT_ELO,
    ready: Boolean(s.ready),
    charId: s.charId || 'auto',
    teamTag: s.teamTag || 'X',
  } : null));

  const voteStart = Date.now();
  const elapsed = () => Date.now() - voteStart;
  const votePacket = {
    type: 'bp_vote_start', mode: gm, payloadHalf, timeoutMs: BP_VOTE_MS,
    initLoadouts, seats: bpSeats, series: room.series || null,
  };
  const currentSeats = () => bpSeats.map((s, i) => s && ({ ...s, connId: halfSeats[i].connId }));
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  let voteTimer;
  const refresh = () => {
    clearTimeout(voteTimer);
    const locked = ballot.update(elapsed());
    broadcastToRoom(room, ballot.packet());
    if (locked) return finish();
    const next = Math.min(...ballot.teams.map(t => t.nextAt));
    if (next < BP_VOTE_MS) voteTimer = setTimeout(refresh, Math.max(0, next - elapsed()));
  };
  room.bpState = {
    stage: 'vote',
    onVote: (s, target) => { if (ballot.vote(s, target, elapsed())) refresh(); },
    onHumanLeft: refresh,
    resume(ws) {
      sendJson(ws, { ...votePacket, seats: currentSeats(), timeoutMs: Math.max(1, BP_VOTE_MS - elapsed()) });
      sendJson(ws, ballot.packet());
    },
  };
  broadcastToRoom(room, votePacket);
  refresh();
  try {
    await Promise.race([done, delayAbortable(Math.max(0, BP_VOTE_MS - elapsed()), room)]);
  } finally {
    clearTimeout(voteTimer);
    room.bpState = null;
  }
  if (room.stopping) return null;
  ballot.update(BP_VOTE_MS, true);
  const teamSwapTarget = ballot.teams.map(t => t.winner);
  await applyProposals();

  // --- 阶段 2：被选中的真人执行换装（最多 10s）
  const humanSwappers = [];
  for (let tm = 0; tm < nTeams; tm++) {
    const tg = teamSwapTarget[tm];
    if (tg >= 0 && isRealPlayerSeat(halfSeats[tg])) {
      humanSwappers.push(tg);
    }
  }

  if (humanSwappers.length > 0 && !room.stopping) {
    room.phase = 'bp_swap';
    const swappedDone = new Set();
    let swapDoneResolve = null;
    const swapDonePromise = new Promise((r) => { swapDoneResolve = r; });

    room.bpState = {
      stage: 'swap',
      onSwap: async (slot, lo) => {
        if (!humanSwappers.includes(slot) || swappedDone.has(slot)) return;
        swappedDone.add(slot);
        const normLo = normalizeLoadout(lo);
        const line = `${normLo.body} ${normLo.main} ${normLo.sub} ${normLo.move} ${normLo.def} ${normLo.ult}`;
        await engine.request({ cmd: 'set_req_loadout', slot, line });
        // 同步保存该玩家配装方便下局使用（推车防守方写入 defLoadout）
        if (halfSeats[slot]) {
          if (gm === 'payload' && slot >= 3) halfSeats[slot].defLoadout = normLo;
          else halfSeats[slot].loadout = normLo;
        }
        const pending = humanSwappers.filter((hs) => halfSeats[hs]?.type === 'human' && !swappedDone.has(hs));
        if (pending.length === 0) swapDoneResolve?.();
      },
      onHumanLeft: () => {
        // No request means the engine retains the initial loadout.
        for (const s of humanSwappers) if (halfSeats[s]?.offlineAt) swappedDone.add(s);
        const pending = humanSwappers.filter((hs) => halfSeats[hs]?.type === 'human' && !swappedDone.has(hs));
        if (pending.length === 0) swapDoneResolve?.();
      },
    };

    const swapPacket = {
      type: 'bp_swap_start',
      mode: gm,
      payloadHalf,
      timeoutMs: BP_SWAP_MS,
      swapSlots: humanSwappers,
      teamSwapTarget,
      initLoadouts,
      seats: currentSeats(),
    };
    const swapEnd = Date.now() + BP_SWAP_MS;
    room.bpState.resume = ws => sendJson(ws, {
      ...swapPacket, seats: currentSeats(), timeoutMs: Math.max(1, swapEnd - Date.now()),
      swapSlots: humanSwappers.filter(s => !swappedDone.has(s)),
    });
    broadcastToRoom(room, swapPacket);
    room.bpState.onHumanLeft();

    await Promise.race([swapDonePromise, delayAbortable(BP_SWAP_MS, room)]);
  }

  room.bpState = null;
  if (room.stopping) return null;

  const finalRes = await engine.request({ cmd: 'finalize_draft' });
  broadcastToRoom(room, {
    type: 'bp_done',
    swappedSlot: finalRes.swappedSlot,
    finalLoadouts: finalRes.finalLoadouts,
  });
  if (BP_REVEAL_MS > 0) {
    await delayAbortable(BP_REVEAL_MS, room);
  }
  return finalRes;
}

// ------------------------------------------------------------ 房间单局 20 TPS 权威推进
async function runSingleMatch(room) {
  if (room.inGame) return;
  room.inGame = true;
  room.stopping = false;
  room.phase = 'starting';
  for (const seat of room.seats) {
    const conn = players.get(seat?.connId);
    if (conn) {
      conn.lastPong = Date.now();
      conn.confirmedAttendance = null;
    }
  }
  room.live = null;
  broadcastLobby();
  broadcastRoom(room);

  const gm = roomGameMode(room);
  const activeRoomSlots = roomActiveSlots(room);
  const engineActiveSlots = [0, 1, 2, 3, 4, 5].filter((s) => slotActive(gm, s));
  const playerBotCount = room.seats.filter((seat) => seat?.playerBot).length;
  const hadRealPlayers = room.seats.some(isRealPlayerSeat);
  const baseSeed = Math.floor(Math.random() * 1000000) + 1;
  const steps = room.steps || modeDefaultSteps(gm);

  let matchCompletedNormally = false;
  let finalScoreA = 0;
  let finalScoreB = 0;
  let finalScoreC = 0;
  let finalCartProgress = 0;
  let finalCartBest = 0;
  let finalCartFinished = 0;
  let finalCrownHold = [0, 0, 0];
  let finalLoadouts = null;
  let finalStatLines = [];
  let finalDigest = '';
  let payloadSummary = null;
  if (!room.series?.active || room.series.gameIndex <= 1) {
    for (const rp of activeRoomSlots) {
      const seat = room.seats[rp];
      if (seat) {
        // The same seat object follows its owner across side changes and reconnects.
        if (isRealPlayerSeat(seat)) seat.attendance = { playedTicks: 0, offlineTicks: 0 };
        seat.seriesMemberId = seat.playerId || `slot_${rp}_${seat.botId || seat.name || 'bot'}`;
        if (!seat.teamTag) seat.teamTag = roomTeamTagForSlot(gm, rp);
      }
    }
  }
  const halfRecords = [];
  let gameTeamNames = [];

  let priorTicks = 0;
  const runOneHalf = async ({ halfIdx = null, halfSeats, halfTeamNames, seed, half0Meta = null }) => {
    room.activeHalfSeats = halfSeats;
    for (const seat of room.seats) if (seat) seat.aiControlled = false;
    const engine = new EngineProc(ENGINE_BIN);
    room.engine = engine;
    room.bots = new Array(6).fill(null);
    room.humanInputs = Array.from({ length: 6 }, () => ({
      moving: false, moveDir: 0, aimValid: false, aimDir: 0, pending: [],
    }));
    const turretMgr = gm === 'payload'
      ? new TurretAIManager((owner) => {
        const seat = halfSeats[owner];
        if (!seat) return null;
        if (seat.playerBot?.binaryPath) return { binaryPath: seat.playerBot.binaryPath, args: [] };
        if (seat.botId) return db.resolveBotSpec(seat.botId);
        if (isRealPlayerSeat(seat)) return resolveHumanTurretSelection(seat.playerId, seat.turretBotId).spec;
        return null;
      }, { nice: 5, maxTimeouts: 35 })
      : null;

    let completed = false;
    let scoreA = 0, scoreB = 0, scoreC = 0;
    let cartProgress = 0, cartBest = 0, cartFinished = 0;
    let crownHold = [0, 0, 0];
    let halfLoadouts = null;
    let statLines = [];
    let digest = '';
    let halfTicks = 0;

    try {
      let humanMask = 0;
      const names = [];
      for (let s = 0; s < 6; s++) {
        const seat = halfSeats[s];
        names.push(seat ? seat.name.replace(/[\r\n|]/g, '_') : `Empty${s + 1}`);
        if (slotActive(gm, s) && isRealPlayerSeat(seat)) humanMask |= (1 << s);
      }

      const createCmd = { cmd: 'create', mode: gm, mapId: room.mapId, seed: String(seed), steps, humanMask, names };
      if (gm === 'classic' && room.series?.active && room.series.lastRoundResult) {
        createCmd.seriesHistory = buildNextSeriesHistory(
          room.series.lastRoundResult,
          Math.max(1, (room.series.gameIndex || 1) - 1),
          true,
        );
      }
      await engine.request(createCmd);
      if (room.stopping) return { completed: false };

      // 启动原生沙箱 Bot
      for (const s of engineActiveSlots) {
        const seat = halfSeats[s];
        if (seat?.type === 'bot' || seat?.playerBot) {
          const spec = seat.playerBot?.binaryPath
            ? { binaryPath: seat.playerBot.binaryPath, args: [] }
            : db.resolveBotSpec(seat.botId);
          if (!spec?.binaryPath) throw new Error(`Bot "${seat.name}" 原生程序不可用`);
          const bot = new SandboxBot(spec.binaryPath, { nice: 5, maxTimeouts: 35, args: spec.args || [] });
          room.bots[s] = bot;
          const hdr = await engine.request({ cmd: 'init_header', slot: s });
          bot.pushInput(hdr.text);
        }
      }

      // 收集初始配装（推车攻防：进攻 0..2 用进攻配装，防守 3..4 用防守配装）
      for (const s of engineActiveSlots) {
        const seat = halfSeats[s];
        if (isRealPlayerSeat(seat)) {
          const lo = (gm === 'payload' && s >= 3)
            ? (seat.defLoadout || seat.loadout || {})
            : (seat.loadout || {});
          const turretSpec = (gm === 'payload' && s >= 3)
            ? resolveHumanTurretSelection(seat.playerId, seat.turretBotId).spec
            : null;
          await engine.request({
            cmd: 'set_init_loadout',
            slot: s,
            line: `${lo.body ?? 1} ${lo.main ?? 2} ${lo.sub ?? 0} ${lo.move ?? 0} ${lo.def ?? 0} ${lo.ult ?? 0}${turretSpec ? ' TURRET_AI' : ''}`,
          });
        } else if (room.bots[s]) {
          const ln = await room.bots[s].readOutputLine(2500, '');
          if (ln) await engine.request({ cmd: 'set_init_loadout', slot: s, line: ln });
        }
      }

      const initLoResp = await engine.request({ cmd: 'get_init_loadouts' });
      const draftRes = await runBpPhase(room, engine, room.bots, initLoResp.loadouts, { halfSeats, payloadHalf: halfIdx });
      if (!draftRes || room.stopping) return { completed: false };
      if (Array.isArray(draftRes.finalLoadouts)) halfLoadouts = draftRes.finalLoadouts;

      for (const s of engineActiveSlots) {
        if (room.bots[s]) {
          const fl = await engine.request({ cmd: 'final_loadouts', slot: s });
          room.bots[s].pushInput(fl.text);
        }
      }

      room.phase = 'playing';
      // Keep the lobby's team order even when the engine swaps attack and defense.
      const live = room.live = gm === 'payload'
        ? { seconds: Math.floor(priorTicks / 20), attack: halfIdx, progress: 0, best: [half0Meta?.best ?? 0, null] }
        : { seconds: 0, scores: gm === 'crown' ? [0, 0, 0] : [0, 0] };
      if (live.best) live.best[halfIdx] = 0;
      if (!room.matchStartedAt) {
        room.matchStartedAt = Date.now();
        logEvent('match_started', {
          mode: gm,
          round: room.series?.gameIndex ?? 1,
          seriesMode: room.seriesMode,
          humanCount: room.seats.filter(isRealPlayerSeat).length,
          botCount: countRoomBots(room),
          ...(playerBotCount && { playerBotCount }),
        }, room);
      }
      broadcastLobby();
      const baseStart = draftRes.start;
      const charIds = halfSeats.map((s) => s?.charId || 'auto');
      room.startPacket = {
        type: 'match_start', ...baseStart, mode: gm, payloadHalf: halfIdx, half0Meta,
        teamNames: halfTeamNames, mapId: room.mapId, steps, charIds, series: room.series || null,
      };
      room.recentFrames = [];
      for (const rs of activeRoomSlots) {
        const seat = room.seats[rs];
        if (seat?.type === 'human') {
          const conn = players.get(seat.connId);
          if (conn) {
            const engSlot = halfSeats.findIndex((hs) => hs?.connId === seat.connId);
            sendJson(conn.ws, { ...room.startPacket, humanSlot: engSlot });
          }
        }
      }

      broadcastToRoom(room, controlStatus(room));
      const pending = new Set();
      const retryAt = new Map();
      function updateTakeover(s) {
        const seat = halfSeats[s];
        if (!isRealPlayerSeat(seat)) return;
        if (!seat.offlineAt || Date.now() - seat.offlineAt < GRACE_MS) {
          room.bots[s]?.close();
          room.bots[s] = null;
          return;
        }
        if (room.bots[s]?.exited) {
          room.bots[s] = null;
          seat.aiControlled = false;
          broadcastToRoom(room, controlStatus(room));
        }
        if (room.bots[s] || pending.has(s) || retryAt.get(s) > Date.now()) return;
        const id = seat.connId;
        const valid = () => room.engine === engine && seat.connId === id && !!seat.offlineAt;
        pending.add(s);
        const spec = db.resolveBotSpec(defaultBotForMode(gm));
        startBaseline(engine, s, spec, valid).then(bot => {
          if (!bot || !valid()) return bot?.close();
          room.bots[s] = bot;
          seat.aiControlled = true;
          broadcastToRoom(room, controlStatus(room));
          broadcastRoom(room);
          logEvent('baseline_takeover', { playerId: seat.playerId, slot: s, mode: gm }, room);
        }).catch(err => {
          if (!valid()) return;
          retryAt.set(s, Date.now() + 3000);
          logEvent('takeover_failed', { slot: s, error: err.message }, room);
        }).finally(() => pending.delete(s));
      }

      // 20 TPS 权威主循环
      let nextT = performance.now();
      while (!room.stopping) {
        const now = performance.now();
        const wait = nextT - now;
        if (wait > 2) {
          await new Promise((res) => setTimeout(res, Math.min(wait, 20)));
          continue;
        }
        nextT += 50;
        if (performance.now() - nextT > 250) nextT = performance.now() + 50;

        for (const s of engineActiveSlots) updateTakeover(s);
        const botSlots = engineActiveSlots.filter(s => room.bots[s]);
        const botActions = {};
        let turretOrders = null;
        if (botSlots.length > 0 || turretMgr) {
          const obsResp = await engine.request({ cmd: 'bot_obs', slots: botSlots });
          for (const s of botSlots) {
            room.bots[s].pushInput(obsResp.obs[String(s)]);
          }
          const [_, tOrders] = await Promise.all([
            Promise.all(botSlots.map(async (s) => {
              botActions[String(s)] = await room.bots[s].readOutputLine(30, '0 0 0 0 0');
            })),
            turretMgr ? turretMgr.step(obsResp.turrets, 30) : Promise.resolve(null),
          ]);
          turretOrders = tOrders;
        }

        const humanInputs = {};
        for (const s of engineActiveSlots) {
          const seat = halfSeats[s];
          if (!isRealPlayerSeat(seat)) continue;
          // Only ticks where this player has an active engine slot count.
          seat.attendance.playedTicks++;
          if (seat.offlineAt) seat.attendance.offlineTicks++;
          if (seat.aiControlled && seat.offlineAt && botActions[s] != null) continue;
          delete botActions[s];
          const hi = room.humanInputs[s];
          let k = 0, a0 = 0, a1 = 0, a2 = 0;
          if (hi.pending.length > 0) {
            [k, a0, a1, a2] = hi.pending.shift();
          } else if (hi.moving) {
            k = 1; a0 = hi.moveDir; a1 = 1000;
          }
          humanInputs[String(s)] = {
            k, a0, a1, a2,
            mvOn: hi.moving ? 1 : 0,
            mvDir: hi.moveDir | 0,
            aimOn: hi.aimValid ? 1 : 0,
            aimDir: hi.aimDir | 0,
          };
        }

        const stepReq = { cmd: 'step', botActions, humanInputs };
        if (turretOrders) stepReq.turretOrders = turretOrders;
        const fr = await engine.request(stepReq);
        scoreA = fr.scoreA ?? 0;
        scoreB = fr.scoreB ?? 0;
        scoreC = fr.scoreC ?? 0;
        if (fr.cartProgress != null) cartProgress = fr.cartProgress;
        if (fr.cartBest != null) cartBest = fr.cartBest;
        if (fr.cartFinished != null) cartFinished = fr.cartFinished;
        if (Array.isArray(fr.crownHold)) crownHold = fr.crownHold;
        if (fr.t != null) halfTicks = fr.t;
        live.seconds = Math.floor((priorTicks + halfTicks) / 20);
        if (gm === 'payload') {
          live.progress = cartProgress;
          live.best[halfIdx] = cartBest;
        } else {
          live.scores[0] = scoreA;
          live.scores[1] = scoreB;
          if (gm === 'crown') live.scores[2] = scoreC;
        }

        if (hadRealPlayers) {
          const bin = encodeBinaryFrame(fr);
          room.recentFrames.push(bin);
          if (room.recentFrames.length > 6) room.recentFrames.shift();
          for (const seat of room.seats) {
            if (isRealPlayerSeat(seat)) {
              const conn = players.get(seat.connId);
              if (conn?.ws.readyState === 1) conn.ws.send(bin);
            }
          }
        }

        if (fr.over) {
          completed = true;
          statLines = fr.statLines || [];
          digest = fr.digest || '';
          break;
        }
      }

      if (!completed && statLines.length === 0) {
        try {
          const st = await engine.request({ cmd: 'stats' });
          statLines = st.statLines || [];
          scoreA = st.scoreA ?? scoreA;
          scoreB = st.scoreB ?? scoreB;
          scoreC = st.scoreC ?? scoreC;
          if (st.cartProgress != null) cartProgress = st.cartProgress;
          if (st.cartBest != null) cartBest = st.cartBest;
          if (st.cartFinished != null) cartFinished = st.cartFinished;
          if (Array.isArray(st.crownHold)) crownHold = st.crownHold;
          digest = st.digest || '';
        } catch (_) {}
      }
      return { completed, scoreA, scoreB, scoreC, cartProgress, cartBest, cartFinished, crownHold, halfLoadouts, statLines, digest, ticks: halfTicks || steps };
    } finally {
      room.startPacket = room.recentFrames = null;
      turretMgr?.closeAll();
      for (const bot of room.bots) {
        try { bot?.close(); } catch (_) {}
      }
      engine.close();
      room.engine = null;
      room.bots = [];
      room.bpState = null;
    }
  };

  try {
    const baseTeamNames = roomTeams(room);
    gameTeamNames = baseTeamNames.slice();
    if (gm === 'payload') {
      const h0Map = payloadEngineToRoom(0);
      const h0Seats = h0Map.map((rp, ep) => (ep < 5 ? room.seats[rp] : null));
      const h0 = await runOneHalf({
        halfIdx: 0,
        halfSeats: h0Seats,
        halfTeamNames: [baseTeamNames[0] || '', baseTeamNames[1] || ''],
        seed: baseSeed,
      });
      finalScoreA = h0.scoreA ?? 0;
      finalScoreB = h0.scoreB ?? 0;
      finalCartProgress = h0.cartProgress ?? 0;
      finalCartBest = h0.cartBest ?? 0;
      finalCartFinished = h0.cartFinished ?? 0;
      finalLoadouts = h0.halfLoadouts || null;
      finalStatLines = h0.statLines || [];
      finalDigest = h0.digest || '';
      if (!h0.completed || room.stopping) return;
      halfRecords.push({
        halfIdx: 0,
        seats: h0Seats,
        statLines: h0.statLines,
        loadouts: h0.halfLoadouts,
        ticks: h0.ticks,
        scoreA: h0.scoreA ?? 0,
        scoreB: h0.scoreB ?? 0,
        scoreC: 0,
        crownHold: [0, 0, 0],
        cartProgress: h0.cartProgress ?? 0,
        cartBest: h0.cartBest ?? h0.cartProgress ?? 0,
        cartFinished: h0.cartFinished ?? -1,
        teamNames: [baseTeamNames[0] || '', baseTeamNames[1] || ''],
      });

      const half0 = {
        best: h0.cartBest ?? h0.cartProgress ?? 0,
        progress: h0.cartProgress ?? 0,
        finished: h0.cartFinished ?? 0,
        defScore: h0.scoreB ?? 0,
      };
      const nextHalfInMs = HAS_CUSTOM_MATCH_STEPS ? 400 : 3500;
      priorTicks = h0.ticks;
      room.phase = 'halftime';
      for (const seat of room.seats) if (seat) seat.aiControlled = false;
      room.live = { seconds: Math.floor(priorTicks / 20), attack: null, best: [half0.best, null] };
      broadcastLobby();
      broadcastToRoom(room, {
        type: 'payload_halftime',
        half0,
        nextHalfInMs,
      });
      await delayAbortable(nextHalfInMs, room);
      if (room.stopping) return;

      const h1Map = payloadEngineToRoom(1);
      const h1Seats = h1Map.map((rp, ep) => (ep < 5 ? room.seats[rp] : null));
      const h1 = await runOneHalf({
        halfIdx: 1,
        halfSeats: h1Seats,
        halfTeamNames: [baseTeamNames[1] || '', baseTeamNames[0] || ''],
        seed: baseSeed + 1,
        half0Meta: half0,
      });
      finalScoreA = h1.scoreA ?? 0;
      finalScoreB = h1.scoreB ?? 0;
      finalCartProgress = h1.cartProgress ?? 0;
      finalCartBest = h1.cartBest ?? 0;
      finalCartFinished = h1.cartFinished ?? 0;
      finalLoadouts = h1.halfLoadouts || finalLoadouts;
      finalStatLines = h1.statLines || finalStatLines;
      finalDigest = h1.digest || finalDigest;
      if (!h1.completed || room.stopping) return;
      halfRecords.push({
        halfIdx: 1,
        seats: h1Seats,
        statLines: h1.statLines,
        loadouts: h1.halfLoadouts,
        ticks: h1.ticks,
        scoreA: h1.scoreA ?? 0,
        scoreB: h1.scoreB ?? 0,
        scoreC: 0,
        crownHold: [0, 0, 0],
        cartProgress: h1.cartProgress ?? 0,
        cartBest: h1.cartBest ?? h1.cartProgress ?? 0,
        cartFinished: h1.cartFinished ?? -1,
        teamNames: [baseTeamNames[1] || '', baseTeamNames[0] || ''],
      });

      const half1 = {
        best: h1.cartBest ?? h1.cartProgress ?? 0,
        progress: h1.cartProgress ?? 0,
        finished: h1.cartFinished ?? 0,
        defScore: h1.scoreB ?? 0,
      };
      payloadSummary = evalPayloadTwoHalf(half0, half1);
      matchCompletedNormally = true;
    } else {
      const res = await runOneHalf({
        halfIdx: null,
        halfSeats: room.seats,
        halfTeamNames: baseTeamNames,
        seed: baseSeed,
      });
      finalScoreA = res.scoreA ?? 0;
      finalScoreB = res.scoreB ?? 0;
      finalScoreC = res.scoreC ?? 0;
      finalCrownHold = res.crownHold || [0, 0, 0];
      finalLoadouts = res.halfLoadouts || null;
      finalStatLines = res.statLines || [];
      finalDigest = res.digest || '';
      matchCompletedNormally = Boolean(res.completed);
      if (matchCompletedNormally) {
        halfRecords.push({
          halfIdx: null,
          seats: room.seats,
          statLines: res.statLines,
          loadouts: res.halfLoadouts,
          ticks: res.ticks,
          scoreA: res.scoreA ?? 0,
          scoreB: res.scoreB ?? 0,
          scoreC: res.scoreC ?? 0,
          crownHold: res.crownHold || [0, 0, 0],
          cartProgress: 0,
          cartBest: 0,
          cartFinished: -1,
          teamNames: baseTeamNames.slice(),
        });
      }
    }
  } finally {
    room.activeHalfSeats = null;
    if (room.phase === 'playing' || room.phase === 'halftime') {
      logEvent('match_ended', {
        mode: gm,
        round: room.series?.gameIndex ?? 1,
        completed: matchCompletedNormally,
        scoreA: finalScoreA,
        scoreB: finalScoreB,
        ...(gm === 'crown' ? { scoreC: finalScoreC } : {}),
        ...(gm === 'payload' ? { cartProgress: finalCartProgress, cartBest: finalCartBest, cartFinished: finalCartFinished, payloadSummary } : {}),
      }, room);
    }
    room.engine = null;
    room.bots = [];
    room.bpState = null;

    const serializeLoadoutArr = (lo) => {
      if (Array.isArray(lo) && lo.length >= 6) return lo.slice(0, 6);
      if (lo && typeof lo === 'object' && Number.isInteger(lo.main)) {
        return [lo.body ?? 1, lo.main ?? 0, lo.sub ?? 0, lo.move ?? 0, lo.def ?? 0, lo.ult ?? 0];
      }
      return [1, 0, 1, 0, 1, 0];
    };
    const serializedHalves = halfRecords.map((rec) => ({
      halfIdx: rec.halfIdx ?? null,
      ticks: rec.ticks || steps,
      scoreA: rec.scoreA ?? 0,
      scoreB: rec.scoreB ?? 0,
      scoreC: rec.scoreC ?? 0,
      crownHold: Array.isArray(rec.crownHold) ? rec.crownHold.slice(0, 3) : [0, 0, 0],
      cartProgress: rec.cartProgress ?? 0,
      cartBest: rec.cartBest ?? 0,
      cartFinished: rec.cartFinished ?? -1,
      teamNames: Array.isArray(rec.teamNames) ? rec.teamNames.slice() : [],
      statLines: Array.isArray(rec.statLines) ? rec.statLines.slice() : [],
      seats: (rec.seats || []).map((seat, ep) => seat ? {
        slot: ep,
        memberId: seat.seriesMemberId || seat.playerId || `slot_${ep}_${seat.botId || seat.name || 'bot'}`,
        playerId: seat.playerId || null,
        name: seat.name || `P${ep + 1}`,
        type: seat.type || 'bot',
        teamTag: seat.teamTag || roomTeamTagForSlot(gm, ep),
        loadout: serializeLoadoutArr(
          Array.isArray(rec.loadouts) && rec.loadouts[ep]
            ? rec.loadouts[ep]
            : (gm === 'payload' && ep >= 3 ? (seat.defLoadout || seat.loadout) : seat.loadout)
        ),
      } : null),
    }));

    // 计算单局玩家 Rating、更新 BO3 局次与累计评分，并在 BO1 结束或 BO3 终局时统一结算真人 ELO
    const gameId = crypto.randomUUID();
    const finishedAt = Date.now();
    const ratingDeltas = {};
    let currentGameSnapshot = null;
    let winnerTeam = 'draw';
    let eloMode = null;
    let teamSlotGroups = gm === 'crown' ? [[0, 1], [2, 3], [4, 5]] : [[0, 1, 2], [3, 4, 5]];
    const seatRatingMap = new Map();
    const performances = new Map();

    if (matchCompletedNormally) {
      const sideStats = teamSlotGroups.map((slots) => {
        let humans = 0, bots = 0;
        for (const idx of slots) {
          const s = room.seats[idx];
          if (s?.type === 'human') humans++;
          else if (s?.type === 'bot') bots++;
        }
        return { slots, size: slots.length, humans, bots };
      });
      const isPurePvP = sideStats.every((st) => st.humans === st.size);
      // BO3 rotates the human side, including all three positions in Crown.
      const isPurePvE = sideStats.filter(st => st.humans > 0).length === 1 &&
        sideStats.every(st => st.humans + st.bots === st.size);
      eloMode = isPurePvP ? 'pvp' : (isPurePvE ? 'pve' : null);

      winnerTeam = gm === 'payload'
        ? (payloadSummary ? (payloadSummary.winner === 0 ? 'A' : (payloadSummary.winner === 1 ? 'B' : 'draw')) : (finalCartFinished > 0 ? 'A' : 'B'))
        : (gm === 'crown'
          ? (() => {
            const sc = [finalScoreA, finalScoreB, finalScoreC];
            const hd = Array.isArray(finalCrownHold) ? finalCrownHold : [0, 0, 0];
            let best = 0;
            for (let i = 1; i < 3; i++) {
              if (sc[i] > sc[best] || (sc[i] === sc[best] && (hd[i] || 0) > (hd[best] || 0))) best = i;
            }
            const tied = [0, 1, 2].some((i) => i !== best && sc[i] === sc[best] && (hd[i] || 0) === (hd[best] || 0));
            return tied ? 'draw' : ['A', 'B', 'C'][best];
          })()
          : (finalScoreA > finalScoreB ? 'A' : (finalScoreB > finalScoreA ? 'B' : 'draw')));

      // 计算每位房间真人席位的本局综合 Rating（推车两半场取该玩家实际出战半场的均值）
      const seatRatingAcc = new Map();
      for (const [index, rec] of halfRecords.entries()) {
        const bundle = parseStatBundle(rec.statLines);
        const teamStats = (rec.statLines || []).filter(line => line.startsWith('TEAM_STAT '))
          .map(line => line.trim().split(/\s+/).slice(1).map(Number));
        const teamTotals = teamSlotGroups.map(slots => {
          const totals = { kills: 0, dmgDealt: 0, dmgTaken: 0, healDone: 0 };
          for (const slot of slots) {
            if (!slotActive(gm, slot)) continue;
            for (const key of Object.keys(totals)) totals[key] += bundle.stats[slot]?.[key] || 0;
          }
          return totals;
        });
        for (let ep = 0; ep < 6; ep++) {
          if (!slotActive(gm, ep)) continue;
          const hs = rec.seats?.[ep];
          if (!hs || hs.type !== 'human' || !hs.playerId) continue;
          const st = bundle.stats[ep];
          if (!st) continue;
          const adv = bundle.advancedStats[ep];
          const ms = bundle.modeStats[ep];
          const lo = Array.isArray(rec.loadouts) && rec.loadouts[ep]
            ? rec.loadouts[ep]
            : (gm === 'payload' && ep >= 3 ? (hs.defLoadout || hs.loadout) : hs.loadout);
          const extraItems = adv ? ((adv[6] || 0) + (adv[7] || 0)) : 0;
          const r = computePlayerRating(st, adv, rec.ticks || steps, extraItems, lo, {
            mode: gm,
            slot: ep,
            modeStat: ms, tacticStat: bundle.tacticStats[ep],
          }).rating;
          {
            const half = serializedHalves[index];
            const parts = performances.get(hs.playerId) || [];
            parts.push({
              half: index, slot: ep, ticks: half.ticks, rating: r, ...st,
              advanced: adv, modeStats: ms, tactics: bundle.tacticStats[ep],
              loadout: half.seats[ep].loadout, teamStats, teamTotals: teamTotals[slotTeam(gm, ep)],
              scores: [half.scoreA, half.scoreB, half.scoreC],
              ...(gm === 'crown' ? { crownHold: half.crownHold } : {}),
              ...(gm === 'payload' ? {
                role: ep < 3 ? 'attack' : 'defense', cartProgress: half.cartProgress,
                cartBest: half.cartBest, cartFinished: half.cartFinished,
                turret: hs.turretBotId || null,
              } : {}),
            });
            performances.set(hs.playerId, parts);
          }
          const cur = seatRatingAcc.get(hs.playerId) || { sum: 0, cnt: 0 };
          cur.sum += r;
          cur.cnt += 1;
          seatRatingAcc.set(hs.playerId, cur);
        }
      }
      for (const [pid, acc] of seatRatingAcc.entries()) {
        if (acc.cnt > 0) seatRatingMap.set(pid, acc.sum / acc.cnt);
      }

      currentGameSnapshot = {
        gameIndex: room.series?.active ? room.series.gameIndex : 1,
        mode: gm,
        scoreA: finalScoreA,
        scoreB: finalScoreB,
        scoreC: finalScoreC,
        crownHold: Array.isArray(finalCrownHold) ? finalCrownHold.slice(0, 3) : [0, 0, 0],
        payloadSummary,
        winnerTeam,
        teamNames: gameTeamNames.slice(),
        roomSeats: room.seats.map((seat, rp) => seat ? {
          slot: rp,
          memberId: seat.seriesMemberId || seat.playerId || `slot_${rp}_${seat.botId || seat.name || 'bot'}`,
          playerId: seat.playerId || null,
          name: seat.name || `P${rp + 1}`,
          type: seat.type || 'bot',
          teamTag: seat.teamTag || roomTeamTagForSlot(gm, rp),
          team: slotTeam(gm, rp),
        } : null),
        halves: serializedHalves,
      };

      // 更新 BO3 系列赛胜场、局次快照与逐局累计 Rating
      if (room.series?.active) {
        if (!Array.isArray(room.series.games)) room.series.games = [];
        room.series.games.push(currentGameSnapshot);
        if (!room.series.playerRatings) room.series.playerRatings = {};
        for (const [pid, r] of seatRatingMap.entries()) {
          if (!Array.isArray(room.series.playerRatings[pid])) room.series.playerRatings[pid] = [];
          room.series.playerRatings[pid].push(r);
        }
        if (gm === 'crown') {
          const teamScores = [finalScoreA, finalScoreB, finalScoreC];
          for (let tm = 0; tm < 3; tm++) {
            const tag = room.seats[tm * 2]?.teamTag || ['X', 'Y', 'Z'][tm];
            if (tag === 'X') room.series.totalX = (room.series.totalX || 0) + teamScores[tm];
            else if (tag === 'Y') room.series.totalY = (room.series.totalY || 0) + teamScores[tm];
            else if (tag === 'Z') room.series.totalZ = (room.series.totalZ || 0) + teamScores[tm];
          }
          if (winnerTeam === 'A' || winnerTeam === 'B' || winnerTeam === 'C') {
            const winTm = winnerTeam === 'A' ? 0 : (winnerTeam === 'B' ? 1 : 2);
            const winTag = room.seats[winTm * 2]?.teamTag || ['X', 'Y', 'Z'][winTm];
            if (winTag === 'X') room.series.winsX = (room.series.winsX || 0) + 1;
            else if (winTag === 'Y') room.series.winsY = (room.series.winsY || 0) + 1;
            else if (winTag === 'Z') room.series.winsZ = (room.series.winsZ || 0) + 1;
          }
        } else {
          room.series.lastRoundResult = {
            scoreA: finalScoreA,
            scoreB: finalScoreB,
            finalLoadouts,
          };
          const teamASideTag = room.seats[0]?.teamTag || 'X';
          if (winnerTeam === 'A') {
            if (teamASideTag === 'X') room.series.winsX++;
            else room.series.winsY++;
          } else if (winnerTeam === 'B') {
            if (teamASideTag === 'X') room.series.winsY++;
            else room.series.winsX++;
          }
        }
      }
    }

    const seriesEnded = !matchCompletedNormally || !room.series?.active ||
      (gm === 'crown'
        ? ((room.series.winsX || 0) >= 2 || (room.series.winsY || 0) >= 2 || (room.series.winsZ || 0) >= 2 || room.series.gameIndex >= 3)
        : (room.series.winsX >= 2 || room.series.winsY >= 2 || room.series.gameIndex >= 3));
    // One decision per BO1 or full series, based on the sum of actual ticks.
    if (matchCompletedNormally && seriesEnded) {
      for (const seat of room.seats) {
        if (!isRealPlayerSeat(seat)) continue;
        seat.attendance.abandoned = isAbandoned(seat.attendance);
        if (!seat.attendance.abandoned) continue;
        const player = db.players.get(seat.playerId);
        if (player) recordAbandonment(player, room.series?.statsId || gameId, finishedAt);
      }
    }
    if (room.series?.active && seriesEnded) {
      if (gm === 'crown') {
        const entries = [
          { tag: 'X', wins: room.series.winsX || 0, total: room.series.totalX || 0 },
          { tag: 'Y', wins: room.series.winsY || 0, total: room.series.totalY || 0 },
          { tag: 'Z', wins: room.series.winsZ || 0, total: room.series.totalZ || 0 },
        ];
        entries.sort((a, b) => (b.wins - a.wins) || (b.total - a.total));
        room.series.winnerTag = (entries[0].wins === entries[1].wins && entries[0].total === entries[1].total)
          ? 'draw'
          : entries[0].tag;
      } else {
        room.series.winnerTag = room.series.winsX > room.series.winsY
          ? 'X'
          : (room.series.winsY > room.series.winsX ? 'Y' : 'draw');
      }
    }

    // ELO 结算：BO1 单局结束立即结算；BO3 仅在系列赛终局时按所有局的综合 Rating 统一结算一次
    if (matchCompletedNormally && eloMode && (!room.series?.active || seriesEnded)) {
      const nTeams = modeTeamCount(gm);
      const isBo3Final = Boolean(room.series?.active && seriesEnded);
      const teamAvg = (slots, mode) => {
        let sumElo = 0, sumRd = 0;
        for (const idx of slots) {
          const seat = room.seats[idx];
          if (seat?.type === 'human' && seat.playerId && db.players.has(seat.playerId)) {
            const pl = db.ensurePlayerFields(db.players.get(seat.playerId));
            sumElo += (mode === 'pve' ? pl.pveElo : pl.pvpElo) ?? DEFAULT_ELO;
            sumRd += (mode === 'pve' ? pl.pveRd : pl.pvpRd) ?? DEFAULT_RD;
          } else if (seat?.type === 'bot' && db.bots.has(seat.botId)) {
            const bt = db.bots.get(db.rankedId(seat.botId));
            sumElo += bt.elo ?? DEFAULT_ELO;
            sumRd += bt.rd ?? DEFAULT_RD;
          } else {
            sumElo += DEFAULT_ELO;
            sumRd += DEFAULT_RD;
          }
        }
        return { elo: sumElo / slots.length, rd: sumRd / slots.length };
      };

      const avgs = teamSlotGroups.map((g) => teamAvg(g, eloMode));
      const teamScores = [finalScoreA, finalScoreB, finalScoreC];
      const tagStanding = (tag) => {
        if (!room.series) return { wins: 0, total: 0 };
        if (tag === 'X') return { wins: room.series.winsX || 0, total: room.series.totalX || 0 };
        if (tag === 'Y') return { wins: room.series.winsY || 0, total: room.series.totalY || 0 };
        return { wins: room.series.winsZ || 0, total: room.series.totalZ || 0 };
      };
      for (const s of activeRoomSlots) {
        const seat = room.seats[s];
        if (seat?.type !== 'human' || !seat.playerId) continue;
        const pl = db.players.get(seat.playerId);
        if (!pl) continue;
        db.ensurePlayerFields(pl);
        const myTm = slotTeam(gm, s);
        let matchResults = [];
        let outcome = 'draw';
        if (gm === 'crown') {
          const standings = Array.from({ length: nTeams }, (_, tm) => {
            if (isBo3Final) {
              const tag = room.seats[tm * 2]?.teamTag || roomTeamTagForSlot(gm, tm * 2);
              const st = tagStanding(tag);
              return { primary: st.wins, secondary: st.total };
            }
            return { primary: teamScores[tm] ?? 0, secondary: finalCrownHold[tm] ?? 0 };
          });
          const crownCalc = crownPairwiseResults(myTm, standings, avgs);
          matchResults = crownCalc.results;
          outcome = crownCalc.outcome;
        } else {
          const opp = avgs[myTm === 0 ? 1 : 0];
          let avgScore = 0.5;
          if (isBo3Final) {
            const myTag = seat.teamTag || roomTeamTagForSlot(gm, s);
            const myWins = myTag === 'X' ? (room.series.winsX || 0) : (room.series.winsY || 0);
            const oppWins = myTag === 'X' ? (room.series.winsY || 0) : (room.series.winsX || 0);
            avgScore = myWins > oppWins ? 1 : (myWins < oppWins ? 0 : 0.5);
          } else {
            avgScore = winnerTeam === 'draw' ? 0.5 : ((myTm === 0 && winnerTeam === 'A') || (myTm === 1 && winnerTeam === 'B') ? 1 : 0);
          }
          outcome = avgScore > 0.5 ? 'win' : (avgScore < 0.5 ? 'loss' : 'draw');
          matchResults = [{ elo: opp.elo, rd: opp.rd, score: avgScore }];
        }

        let matchRating = seatRatingMap.get(seat.playerId) ?? 1.0;
        let gamesCount = 1;
        if (isBo3Final) {
          const arr = room.series?.playerRatings?.[seat.playerId];
          if (Array.isArray(arr) && arr.length > 0) {
            matchRating = arr.reduce((a, b) => a + b, 0) / arr.length;
            gamesCount = arr.length;
          }
        }

        if (eloMode === 'pvp') {
          const oldRawElo = pl.pvpElo ?? DEFAULT_ELO;
          const oldElo = Math.round(oldRawElo);
          const upd = updateGlicko2({ elo: oldRawElo, rd: pl.pvpRd, vol: pl.pvpVol }, matchResults);
          const baseFactor = abandonmentFactor(seat.attendance?.abandoned, outcome, upd.elo - oldRawElo);
          const scaled = scaleEloDeltaByRating((upd.elo - oldRawElo) * baseFactor, matchRating);
          pl.pvpElo = Math.round((oldRawElo + scaled.delta) * 10) / 10;
          pl.pvpRd = upd.rd;
          pl.pvpVol = upd.vol;
          pl.pvpGames++;
          if (outcome === 'win') pl.pvpWins++; else if (outcome === 'loss') pl.pvpLosses++; else pl.pvpDraws++;
          pl.elo = pl.pvpElo;
          pl.rd = pl.pvpRd;
          pl.vol = pl.pvpVol;
          seat.elo = Math.round(pl.pvpElo);
          ratingDeltas[s] = {
            mode: 'pvp',
            before: oldElo,
            after: Math.round(pl.pvpElo),
            delta: Math.round(pl.pvpElo) - oldElo,
            matchRating: Math.round(matchRating * 100) / 100,
            baseFactor,
            multiplier: Math.round(scaled.multiplier * 100) / 100,
            isSeries: isBo3Final,
            gamesCount,
          };
        } else {
          const oldRawElo = pl.pveElo ?? DEFAULT_ELO;
          const oldElo = Math.round(oldRawElo);
          const upd = updateGlicko2({ elo: oldRawElo, rd: pl.pveRd, vol: pl.pveVol }, matchResults);
          const baseFactor = abandonmentFactor(seat.attendance?.abandoned, outcome, upd.elo - oldRawElo);
          const scaled = scaleEloDeltaByRating((upd.elo - oldRawElo) * baseFactor, matchRating);
          pl.pveElo = Math.round((oldRawElo + scaled.delta) * 10) / 10;
          pl.pveRd = upd.rd;
          pl.pveVol = upd.vol;
          pl.pveGames++;
          if (outcome === 'win') pl.pveWins++; else if (outcome === 'loss') pl.pveLosses++; else pl.pveDraws++;
          ratingDeltas[s] = {
            mode: 'pve',
            before: oldElo,
            after: Math.round(pl.pveElo),
            delta: Math.round(pl.pveElo) - oldElo,
            matchRating: Math.round(matchRating * 100) / 100,
            baseFactor,
            multiplier: Math.round(scaled.multiplier * 100) / 100,
            isSeries: isBo3Final,
            gamesCount,
          };
        }
        pl.updatedAt = Date.now();
      }
      refreshRoomHumanElos(room);
    }

    if (matchCompletedNormally && (hadRealPlayers || eloMode)) {
      const id = gameId;
      const time = finishedAt;
      const ladder = eloMode || (room.roomMode === 'pvp' ? 'pvp' : 'pve');
      if (room.series?.active) room.series.statsId ??= id;
      const lineup = room.seats.map(s => !s ? null : s.type === 'bot'
        ? { botId: s.botId } : { playerId: s.playerId, playerBot: !!s.playerBot });
      for (const [pid, halves] of performances) {
        const seat = room.seats.findIndex(s => s?.type === 'human' && s.playerId === pid);
        if (seat < 0 || !db.players.has(pid)) continue;
        const team = slotTeam(gm, seat);
        const result = winnerTeam === 'draw' ? 'draw' : winnerTeam === 'ABC'[team] ? 'win' : 'loss';
        const game = {
          id, time, mode: gm, map: room.mapId, seed: baseSeed, seat, team, lineup,
          seriesId: room.series?.statsId || null, gameIndex: currentGameSnapshot.gameIndex,
          eligible: !!eloMode, elo: ratingDeltas[seat] || null, result, winnerTeam,
          scores: [finalScoreA, finalScoreB, finalScoreC], payloadSummary,
          ratingVersion: 1, rating: seatRatingMap.get(pid), halves,
          attendance: seriesEnded && room.seats[seat].attendance ? { ...room.seats[seat].attendance } : undefined,
          character: room.seats[seat].charId, teamTag: room.seats[seat].teamTag,
          bp: !!room.enableBp, unifiedFill: !!room.unifiedFillAi,
        };
        playerStats.append(pid, ladder, game).catch(err => console.error('[stats]', pid, id, err));
      }
      db.humanMatches.push({
        id, t: time,
        gameMode: gm,
        mode: eloMode || 'casual',
        scoreA: finalScoreA,
        scoreB: finalScoreB,
        ...(gm === 'crown' ? { scoreC: finalScoreC } : {}),
        ...(gm === 'payload' ? { cartProgress: finalCartProgress, cartFinished: finalCartFinished, payloadSummary } : {}),
        winner: winnerTeam,
        seats: room.seats.map((s) => s ? `${s.type}:${s.name}` : 'empty'),
      });
      db.scheduleSave();
    }

    const totalHumans = room.seats.filter(isRealPlayerSeat).length;
    const seriesPublic = room.series ? (() => {
      const { games: _g, playerRatings: _pr, ...meta } = room.series;
      return {
        ...meta,
        seriesOver: seriesEnded,
        nextGameInMs: seriesEnded ? 0 : SERIES_GAP_MS,
        readyCount: 0,
        totalHumans,
      };
    })() : null;
    const seriesGamesPayload = room.series?.games ? room.series.games : null;

    for (const s of activeRoomSlots) {
      const seat = room.seats[s];
      if (seat?.type === 'human') {
        if (seriesEnded) {
          // 整场对战结束后不可直接重开，非房主回到房间并重置为未准备
          seat.ready = (seat.connId === room.hostConnId);
          seat.unreadyDeadline = 0;
        }
        const conn = players.get(seat.connId);
        if (conn) {
          const plObj = seat.playerId ? db.publicPlayer(db.players.get(seat.playerId)) : null;
          sendJson(conn.ws, {
            type: 'match_over',
            mode: gm,
            roomTeam: slotTeam(gm, s),
            myTeamTag: seat.teamTag || roomTeamTagForSlot(gm, s),
            payloadSummary,
            payloadHalves: gm === 'payload' ? serializedHalves : null,
            gameSnapshot: currentGameSnapshot,
            seriesGames: seriesGamesPayload,
            normal: matchCompletedNormally,
            scoreA: finalScoreA,
            scoreB: finalScoreB,
            scoreC: finalScoreC,
            cartProgress: finalCartProgress,
            cartFinished: finalCartFinished > 0,
            crownHold: finalCrownHold,
            digest: finalDigest,
            statLines: finalStatLines,
            ratingDelta: ratingDeltas[s] || null,
            attendance: seriesEnded ? seat.attendance : undefined,
            player: plObj,
            series: seriesPublic,
          });
        }
      }
    }

    touchRoom(room);

    room.live = null;
    if (room.series?.active && !seriesEnded && rooms.has(room.id)) {
      scheduleNextSeriesGame(room);
    } else {
      room.inGame = false;
      room.phase = 'lobby';
      room.matchStartedAt = 0;
      room.lastMatchEndedAt = Date.now();
      room.lastMatchHadReal = hadRealPlayers;
      room.series = null;
      room.seriesNextReady = null;
      room.seriesGapDeadline = 0;
      restorePostSeriesSeats(room);
      refreshRoomHumanElos(room);
      releaseOfflineSeats(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
      processMatchQueue();
    }
  }
}

function startNextSeriesRoundNow(room) {
  if (!room || !rooms.has(room.id) || !room.series?.active) return;
  if (room.seriesTimer) { clearTimeout(room.seriesTimer); room.seriesTimer = null; }
  room.seriesNextReady = null;
  room.seriesGapDeadline = 0;
  room.inGame = false;
  room.phase = 'lobby';
  startRoomMatchNow(room);
}

function scheduleNextSeriesGame(room) {
  // BO3 连续进行：保持占用负载，按模式轮换阵营/席位并在统计界面停留最多 10 秒（全员点击即刻开始）
  const gm = roomGameMode(room);
  if (gm === 'payload') {
    room.seats = rotatePayloadBo3Seats(room.seats);
    room.teamNames.reverse();
  } else if (gm === 'crown') {
    room.seats = rotateCrownBo3Seats(room.seats);
    room.teamNames = [room.teamNames[2] || '', room.teamNames[0] || '', room.teamNames[1] || ''];
  } else {
    room.seats = [
      room.seats[3], room.seats[4], room.seats[5],
      room.seats[0], room.seats[1], room.seats[2],
    ];
    room.teamNames.reverse();
  }
  for (let s = 0; s < 6; s++) {
    if (room.seats[s]?.playerBot) {
      room.seats[s].loadout = getPlayerBotLoadout(room.seats[s].playerBot, s, gm, false);
      room.seats[s].defLoadout = getPlayerBotLoadout(room.seats[s].playerBot, s, gm, true);
    }
  }
  room.series.gameIndex += 1;
  room.inGame = true;
  room.phase = 'series_gap';
  for (const seat of room.seats) if (seat) seat.aiControlled = false;
  room.seriesNextReady = new Set();
  room.seriesGapDeadline = Date.now() + SERIES_GAP_MS;
  broadcastRoom(room);
  broadcastLobby();

  if (room.seriesTimer) clearTimeout(room.seriesTimer);
  room.seriesTimer = setTimeout(() => {
    startNextSeriesRoundNow(room);
  }, SERIES_GAP_MS);
}

function launchRoomMatchWithQuotaCheck(room) {
  if (!rooms.has(room.id) || room.inGame || room.phase === 'queued') return;
  const humansNeeded = countRoomHumans(room);
  const botsNeeded = countRoomBots(room);

  if (countRoomBots(room) > roomMaxBots(room)) {
    broadcastToRoom(room, { type: 'error', message: `单房间最多允许 ${roomMaxBots(room)} 个 AI Bot。` });
    broadcastRoom(room);
    return;
  }
  if (humansNeeded > MAX_ACTIVE_PLAYERS) {
    broadcastToRoom(room, {
      type: 'error',
      message: `本房真人数 (${humansNeeded}) 超过服务器单局总上限 (${MAX_ACTIVE_PLAYERS})，无法开局。`,
    });
    broadcastRoom(room);
    return;
  }
  if (botsNeeded > MAX_ACTIVE_BOTS) {
    broadcastToRoom(room, {
      type: 'error',
      message: `本房 AI 数 (${botsNeeded}) 超过服务器单局 AI 总上限 (${MAX_ACTIVE_BOTS})，无法开局。`,
    });
    broadcastRoom(room);
    return;
  }

  // 若已有队伍在排队，或当前剩余负载不足以容纳本房，则严格按先来后到进入队列等待（不跳过队首）
  if (matchQueue.length > 0 || !canFitRoomLoad(room)) {
    if (!matchQueue.includes(room.id)) matchQueue.push(room.id);
    room.phase = 'queued';
    syncAutoKickTimers(room);
    touchRoom(room);
    broadcastRoom(room);
    broadcastLobby();
    return;
  }

  startRoomMatchNow(room);
}

// ------------------------------------------------------------ HTTP API（认证 / 天梯 / 上传 .cpp / 下载 WASM）
const submitCooldown = new Map(); // key -> lastTs
const USER_BOT_LIMIT = 2;

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function extractToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookies = parseCookies(req);
  return cookies.hexarena_token || '';
}

function readJsonBody(req, maxBytes = 320 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (_) {
        reject(new Error('非法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function isAdminAuthorized(req) {
  if (ADMIN_TOKEN) {
    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const headerTok = String(req.headers['x-admin-token'] || '').trim();
    const candidate = bearer || headerTok;
    if (!candidate) return false;
    const a = Buffer.from(candidate, 'utf8');
    const b = Buffer.from(ADMIN_TOKEN, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  // 未配置 HEX_ADMIN_TOKEN 时，仅允许本机直连（拒绝经 Nginx 反代的外网请求）
  if (req.headers['x-forwarded-for'] || req.headers['x-real-ip']) return false;
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function corsHeaders(req) {
  const origin = resolveCorsOrigin(req);
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function writeJson(req, res, status, obj, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...corsHeaders(req),
    ...extraHeaders,
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req));
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  try {
    if (req.method === 'GET' && (p === '/' || p === '/api/health')) {
      writeJson(req, res, 200, {
        ok: true,
        service: 'hexarena-online',
        nativeEngine: true,
        rulesVersion: '3.4',
        botSeason: db.botSeason?.id || null,
        builtinsReady: roster.filter(b => db.resolveBotBinary(b.id)).length,
        hasEmcc: Boolean(compilerQueue.emxx),
        quota: getQuota(),
      });
      return;
    }

    // --- 玩家轻量身份与持久化 ---
    if (req.method === 'POST' && p === '/api/auth/session') {
      const body = await readJsonBody(req, 16384);
      const token = (body.token || extractToken(req) || '').trim();
      let player = token ? db.findPlayerByToken(token) : null;
      let issuedToken = token;
      if (!player) {
        const created = db.createPlayer({ name: body.name, charId: body.charId });
        player = created.player;
        issuedToken = created.token;
      }
      const cookieHeader = `hexarena_token=${encodeURIComponent(issuedToken)}; Path=/; Max-Age=31536000; SameSite=Lax`;
      writeJson(req, res, 200, {
        ok: true,
        token: issuedToken,
        player: db.publicPlayer(player),
        ownedTurretBots: db.getOwnedTurretBots(player.id),
      }, { 'Set-Cookie': cookieHeader });
      return;
    }

    if (req.method === 'PUT' && p === '/api/auth/profile') {
      const token = extractToken(req);
      const player = db.findPlayerByToken(token);
      if (!player) return writeJson(req, res, 401, { ok: false, error: '未识别玩家身份' });
      const body = await readJsonBody(req, 8192);
      if (typeof body.name === 'string' && body.name.trim()) {
        player.name = body.name.trim().slice(0, 16);
      }
      if (typeof body.charId === 'string') {
        player.charId = body.charId.slice(0, 40) || 'auto';
      }
      if (typeof body.turretBotId === 'string') {
        player.turretBotId = normalizeTurretBotId(player.id, body.turretBotId);
      }
      player.updatedAt = Date.now();
      db.scheduleSave();
      writeJson(req, res, 200, {
        ok: true,
        player: db.publicPlayer(player),
        ownedTurretBots: db.getOwnedTurretBots(player.id),
      });
      return;
    }

    if (req.method === 'GET' && p === '/api/turret/options') {
      const token = extractToken(req);
      const player = token ? db.findPlayerByToken(token) : null;
      writeJson(req, res, 200, {
        ok: true,
        presets: PAYLOAD_TURRET_PRESETS,
        turretBotId: player ? normalizeTurretBotId(player.id, player.turretBotId) : 'default',
        standaloneTurret: player ? db.publicPlayer(player).standaloneTurret : null,
        ownedTurretBots: player ? db.getOwnedTurretBots(player.id) : [],
      });
      return;
    }

    if (req.method === 'POST' && p === '/api/turret/submit') {
      const body = await readJsonBody(req, 320 * 1024);
      const code = String(body.code || '');
      const name = String(body.name || '自定义炮台').trim().slice(0, 24) || '自定义炮台';
      const token = extractToken(req);
      let player = token ? db.findPlayerByToken(token) : null;
      let issuedToken = null;
      if (!player) {
        const created = db.createPlayer({});
        player = created.player;
        issuedToken = created.token;
      }
      const last = submitCooldown.get(`turret_${player.id}`) || 0;
      if (Date.now() - last < 5000) {
        return writeJson(req, res, 429, { ok: false, error: '炮台编译提交过于频繁，请 5 秒后再试。' });
      }
      submitCooldown.set(`turret_${player.id}`, Date.now());
      const prevDir = player.standaloneTurret?.srcPath ? path.dirname(player.standaloneTurret.srcPath) : '';
      const comp = await compilerQueue.compileStandaloneTurret({ playerId: player.id, name, code });
      if (!comp.ok) {
        return writeJson(req, res, 400, comp);
      }
      player.standaloneTurret = comp.turret;
      player.turretBotId = 'standalone';
      player.updatedAt = Date.now();
      db.saveSync();
      if (prevDir && prevDir !== path.dirname(comp.turret.srcPath)) {
        const load = getActiveLoad();
        if (load.activePlayers === 0 && load.activeBots === 0) {
          try { fs.rmSync(prevDir, { recursive: true, force: true }); } catch (_) {}
        }
      }
      for (const room of rooms.values()) {
        if (room.inGame) continue;
        let changed = false;
        for (const seat of room.seats) {
          if (seat?.type === 'human' && seat.playerId === player.id) {
            seat.turretBotId = 'standalone';
            changed = true;
          }
        }
        if (changed) broadcastRoom(room);
      }
      const extraHeaders = issuedToken
        ? { 'Set-Cookie': `hexarena_token=${encodeURIComponent(issuedToken)}; Path=/; Max-Age=31536000; SameSite=Lax` }
        : {};
      writeJson(req, res, 200, {
        ok: true,
        token: issuedToken,
        player: db.publicPlayer(player),
        standaloneTurret: db.publicPlayer(player).standaloneTurret,
        ownedTurretBots: db.getOwnedTurretBots(player.id),
      }, extraHeaders);
      return;
    }

    if (req.method === 'DELETE' && p === '/api/turret') {
      const token = extractToken(req);
      const player = db.findPlayerByToken(token);
      if (!player) return writeJson(req, res, 401, { ok: false, error: '未识别玩家身份' });
      const prevDir = player.standaloneTurret?.srcPath ? path.dirname(player.standaloneTurret.srcPath) : '';
      player.standaloneTurret = null;
      if (player.turretBotId === 'standalone') player.turretBotId = 'default';
      player.updatedAt = Date.now();
      db.saveSync();
      if (prevDir) {
        const load = getActiveLoad();
        if (load.activePlayers === 0 && load.activeBots === 0) {
          try { fs.rmSync(prevDir, { recursive: true, force: true }); } catch (_) {}
        }
      }
      for (const room of rooms.values()) {
        if (room.inGame) continue;
        let changed = false;
        for (const seat of room.seats) {
          if (seat?.type === 'human' && seat.playerId === player.id && seat.turretBotId === 'standalone') {
            seat.turretBotId = 'default';
            changed = true;
          }
        }
        if (changed) broadcastRoom(room);
      }
      writeJson(req, res, 200, {
        ok: true,
        player: db.publicPlayer(player),
        ownedTurretBots: db.getOwnedTurretBots(player.id),
      });
      return;
    }

    if (req.method === 'PUT' && p === '/api/auth/mounted-bots') {
      const token = extractToken(req);
      const player = db.findPlayerByToken(token);
      if (!player) return writeJson(req, res, 401, { ok: false, error: '未识别玩家身份' });
      const body = await readJsonBody(req, 8192);
      const list = Array.isArray(body.mountedBots) ? body.mountedBots : [];
      player.mountedBots = list
        .map((id) => String(id || ''))
        .filter((id) => db.bots.has(id) && db.bots.get(id).status === 'ready')
        .slice(0, 8);
      player.updatedAt = Date.now();
      db.scheduleSave();
      writeJson(req, res, 200, { ok: true, mountedBots: player.mountedBots });
      return;
    }

    // --- 天梯榜 ---
    if (req.method === 'GET' && p === '/api/leaderboard') {
      const lbMode = normalizeMode(url.searchParams.get('mode') || 'classic');
      const token = extractToken(req);
      const player = token ? db.findPlayerByToken(token) : null;
      const myBots = player ? db.getOwnedBots(player.id).map((b) => db.publicBot(b)) : [];
      writeJson(req, res, 200, {
        ok: true,
        mode: lbMode,
        bots: db.getBotLeaderboard({ mode: lbMode }),
        myBots,
        myPending: myBots.filter((b) => b.status !== 'ready'),
        botLimit: USER_BOT_LIMIT,
        queueDepth: compilerQueue.depth,
      });
      return;
    }

    if (req.method === 'GET' && p === '/api/player-stats') {
      const player = db.players.get(url.searchParams.get('id'));
      const ladder = url.searchParams.get('ladder') || 'pvp';
      if (!player) return writeJson(req, res, 404, { ok: false, error: '未找到玩家' });
      if (!['pvp', 'pve'].includes(ladder)) return writeJson(req, res, 400, { ok: false, error: '无效的对战类型' });
      try {
        const { games, lifetime } = await playerStats.readState(player.id, ladder);
        return writeJson(req, res, 200, {
          ok: true, name: player.name, ladder, career: db.publicPlayer(player)[ladder],
          ...profileStats(games, lifetime),
        }, { 'Cache-Control': 'no-store' });
      } catch (err) {
        console.error('[stats] read', player.id, err);
        return writeJson(req, res, 503, { ok: false, error: '暂时无法读取战绩' });
      }
    }

    if (req.method === 'GET' && p === '/api/player-leaderboard') {
      const pvpPlayers = db.getPlayerLeaderboard('pvp');
      const pvePlayers = db.getPlayerLeaderboard('pve');
      writeJson(req, res, 200, {
        ok: true,
        players: pvpPlayers,
        pvpPlayers,
        pvePlayers,
      });
      return;
    }

    // --- 上传 .cpp 编译与快速 ELO 打榜 ---
    if (req.method === 'POST' && p === '/api/bots/submit') {
      const body = await readJsonBody(req, 320 * 1024);
      const name = String(body.name || 'MyBot').trim().replace(/[^\w\u4e00-\u9fa5.\-_ ]/g, '').slice(0, 24).trim() || 'MyBot';
      const code = String(body.code || '');
      const token = extractToken(req);
      let player = token ? db.findPlayerByToken(token) : null;
      let issuedToken = null;
      if (!player) {
        const created = db.createPlayer({});
        player = created.player;
        issuedToken = created.token;
      }

      // 读完请求后同步检查并预留槽位，避免同一账号的并发上传绕过上限。
      const ownedBots = db.getOwnedBots(player.id);
      const sameName = ownedBots.filter((b) => String(b.name ?? '').trim() === name);
      if (sameName.length > 1) {
        return writeJson(req, res, 409, { ok: false, error: '账号内有多个同名程序，请先删除多余的同名程序再更新。' });
      }
      if (!sameName.length && ownedBots.length >= USER_BOT_LIMIT) {
        return writeJson(req, res, 409, { ok: false, error: `已用完 ${USER_BOT_LIMIT} 个打榜程序名额。请用已有名称更新，或先在「我的打榜程序」中删除一个。` });
      }
      if (ownedBots.some(isBotEvaluating)) {
        return writeJson(req, res, 429, { ok: false, error: '你已有程序正在评测中，请等待其完成后再上传。' });
      }
      const last = submitCooldown.get(player.id) || 0;
      if (Date.now() - last < 15000) {
        return writeJson(req, res, 429, { ok: false, error: '提交过于频繁，请 15 秒后再试。' });
      }
      const resEnqueue = compilerQueue.enqueueSubmit({
        botId: sameName[0]?.id ?? `u_${crypto.randomBytes(8).toString('hex')}`,
        name,
        authorName: player.name,
        ownerId: player.id,
        code,
        mode: normalizeMode(body.mode || 'classic'),
      });
      if (!resEnqueue.ok) {
        return writeJson(req, res, 400, resEnqueue);
      }
      submitCooldown.set(player.id, Date.now());
      writeJson(req, res, 202, {
        ok: true,
        bot: resEnqueue.bot,
        token: issuedToken,
      });
      return;
    }

    const statusMatch = /^\/api\/bots\/([A-Za-z0-9_-]+)\/status$/.exec(p);
    if (req.method === 'GET' && statusMatch) {
      const bot = db.bots.get(statusMatch[1]);
      if (!bot) return writeJson(req, res, 404, { ok: false, error: '找不到该程序' });
      const isOwner = db.findPlayerByToken(extractToken(req))?.id === bot.ownerId;
      writeJson(req, res, 200, { ok: true, bot: db.publicBot(bot, { includeSubmission: isOwner || bot.status !== 'ready' }) });
      return;
    }

    const wasmMatch = /^\/api\/bots\/([A-Za-z0-9_-]+)\/wasm$/.exec(p);
    if (req.method === 'GET' && wasmMatch) {
      const botId = wasmMatch[1];
      const bot = db.bots.get(botId);
      if (!bot) return writeJson(req, res, 404, { ok: false, error: '找不到该程序' });
      const filePath = bot.wasmJsPath && fs.existsSync(bot.wasmJsPath)
        ? bot.wasmJsPath
        : path.join(WASM_DIR, 'bots', `${botId}.js`);
      if (!fs.existsSync(filePath)) {
        return writeJson(req, res, 404, { ok: false, error: '该程序暂无可下载的浏览器单文件 WASM 版本' });
      }
      const origin = resolveCorsOrigin(req);
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        'Vary': 'Origin',
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    const delMatch = /^\/api\/bots\/([A-Za-z0-9_-]+)$/.exec(p);
    if (req.method === 'DELETE' && delMatch) {
      const token = extractToken(req);
      const player = db.findPlayerByToken(token);
      if (!player) return writeJson(req, res, 401, { ok: false, error: '未登录' });
      const bot = db.bots.get(delMatch[1]);
      if (!bot) return writeJson(req, res, 404, { ok: false, error: '程序不存在' });
      if (bot.ownerId !== player.id) return writeJson(req, res, 403, { ok: false, error: '只能删除自己上传的程序' });
      compilerQueue.deleteBot(bot.id);
      writeJson(req, res, 200, { ok: true });
      return;
    }

    // --- 运维管理入口：指定选手加赛与队列/优先级状态查看 ---
    if (req.method === 'POST' && p === '/api/admin/extra-match') {
      if (!isAdminAuthorized(req)) {
        return writeJson(req, res, 403, { ok: false, error: '无管理权限（仅允许本机直连或携带有效 HEX_ADMIN_TOKEN）' });
      }
      const body = await readJsonBody(req, 16384);
      const resEnqueue = compilerQueue.enqueueExtraMatch({
        botId: body.botId,
        opponentId: body.opponentId,
        games: body.games,
        rated: body.rated,
        steps: body.steps,
      });
      if (!resEnqueue.ok) {
        return writeJson(req, res, 400, resEnqueue);
      }
      writeJson(req, res, 202, resEnqueue);
      return;
    }

    if (req.method === 'GET' && p === '/api/admin/queue') {
      if (!isAdminAuthorized(req)) {
        return writeJson(req, res, 403, { ok: false, error: '无管理权限（仅允许本机直连或携带有效 HEX_ADMIN_TOKEN）' });
      }
      writeJson(req, res, 200, { ok: true, ...compilerQueue.getQueueStatus() });
      return;
    }

    writeJson(req, res, 404, { ok: false, error: 'Not Found' });
  } catch (err) {
    writeJson(req, res, 400, { ok: false, error: err?.message || '请求错误' });
  }
});

// ------------------------------------------------------------ WebSocket 大厅与房间信令
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

// Use protocol pings so background tabs can respond without a JS timer.
setInterval(() => {
  for (const conn of players.values()) {
    if (conn.ws?.readyState !== 1 || !rooms.get(conn.roomId)?.inGame) continue;
    if (Date.now() - conn.lastPong >= 4000) {
      conn.timeoutSince = conn.lastPong;
      conn.ws.terminate();
    } else {
      conn.ws.ping();
      sendJson(conn.ws, { type: 'heartbeat' });
    }
  }
}, 1000).unref();

const heartbeatTimer = setInterval(() => {
  for (const conn of players.values()) {
    if (!conn.ws) continue;
    if (!conn.alive) {
      try { conn.ws.terminate(); } catch (_) {}
      continue;
    }
    conn.alive = false;
    try { conn.ws.ping(); } catch (_) {}
  }
}, 30000);
heartbeatTimer.unref?.();

wss.on('connection', (ws, req) => {
  if (!isOriginAllowed(req.headers.origin)) {
    ws.close(1008, 'origin not allowed');
    return;
  }
  attachPlayerConnection(ws);
});

function attachPlayerConnection(ws, playerBot) {
  const cid = `c${nextConnId++}`;
  const player = playerBot ? db.getOrCreatePlayerBot(playerBot) : null;
  const conn = {
    id: cid,
    ws,
    roomId: null,
    playerId: player?.id ?? null,
    name: player?.name ?? 'Player',
    charId: player?.charId ?? 'auto',
    playerBot,
    alive: true,
    lastChatAt: 0,
  };
  players.set(cid, conn);
  logEvent('connection_opened', { connId: cid, ...(playerBot && { playerId: player.id, playerBotId: playerBot.id }) });
  ws?.on('pong', () => {
    conn.alive = true;
    conn.lastPong = Date.now();
    const seat = rooms.get(conn.roomId)?.seats.find(s => s?.connId === cid);
    conn.confirmedAttendance = seat?.attendance;
    conn.confirmedTicks = seat?.attendance?.playedTicks || 0;
  });

  sendJson(ws, {
    type: 'welcome',
    connId: cid,
    quota: getQuota(),
    rooms: Array.from(rooms.values()).map(serializeRoomSummary),
    lobbyChat: lobbyChatHistory,
  });
  broadcastLobby();
  broadcastRoomOnlineCount();

  function handleMessage(msg) {
    if (conn.replaced || conn.timeoutSince) return;
    if (rooms.get(conn.roomId)?.inGame && ['leave_match', 'leave_room', 'create_room', 'join_room', 'abort_series'].includes(msg.type)) {
      return sendJson(ws, { type: 'error', message: '比赛进行中，无法离开或切换房间。' });
    }
    if (msg.type === 'hello') {
      if (conn.roomId || (conn.playerId && db.findPlayerByToken(msg.token)?.id !== conn.playerId)) return;
      const previousPlayerId = conn.playerId;
      let player = msg.token ? db.findPlayerByToken(msg.token) : null;
      let issuedToken = msg.token || null;
      if (!player) {
        const created = db.createPlayer({ name: msg.profile?.name, charId: msg.profile?.charId });
        player = created.player;
        issuedToken = created.token;
        if (typeof msg.profile?.turretBotId === 'string') {
          player.turretBotId = normalizeTurretBotId(player.id, msg.profile.turretBotId);
          db.scheduleSave();
        }
      } else if (msg.profile) {
        if (typeof msg.profile.name === 'string' && msg.profile.name.trim()) {
          player.name = msg.profile.name.trim().slice(0, 16);
        }
        if (typeof msg.profile.charId === 'string') {
          player.charId = msg.profile.charId.slice(0, 40) || 'auto';
        }
        if (typeof msg.profile.turretBotId === 'string') {
          player.turretBotId = normalizeTurretBotId(player.id, msg.profile.turretBotId);
        }
        db.scheduleSave();
      }
      conn.playerId = player.id;
      conn.name = player.name;
      conn.charId = player.charId;
      if (conn.playerId !== previousPlayerId) {
        logEvent('player_connected', { connId: cid, playerId: conn.playerId, playerName: conn.name });
      }
      const resumed = !playerBot && resumePlayer(conn);
      if (!DEBUG_ALLOW_MULTI && conn.playerId) {
        for (const other of Array.from(players.values())) {
          if (other.id !== cid && other.playerId === conn.playerId) {
            other.replaced = true;
            removePlayerFromRoom(other, 'session_replaced');
            sendJson(other.ws, {
              type: 'session_replaced',
              reason: '你的账号已在另一个网页窗口进入在线大厅，当前窗口已自动退出在线对战并回到主界面。',
            });
            try { other.ws.close(4001, 'session_replaced'); } catch (_) {}
          }
        }
      }
      sendJson(ws, {
        type: 'profile_sync',
        resumed: !!resumed,
        token: issuedToken,
        player: db.publicPlayer(player),
        ownedTurretBots: db.getOwnedTurretBots(player.id),
      });
      if (resumed) syncResumedPlayer(conn, resumed);
      return;
    }
    if (!conn.playerId && !playerBot) return;

    if (msg.type === 'chat') {
      const now = Date.now();
      if (now - conn.lastChatAt < 400) return;
      const text = String(msg.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
      if (!text) return;
      conn.lastChatAt = now;
      const entry = {
        id: nextChatId++,
        sender: conn.name || 'Player',
        playerId: conn.playerId || null,
        text,
        ts: now,
      };
      const scope = msg.scope === 'room' ? 'room' : 'lobby';
      if (scope === 'room') {
        const room = conn.roomId ? rooms.get(conn.roomId) : null;
        if (!room) return;
        room.chatHistory.push(entry);
        if (room.chatHistory.length > 50) room.chatHistory.shift();
        touchRoom(room);
        broadcastToRoom(room, { type: 'chat', scope: 'room', message: entry });
      } else {
        lobbyChatHistory.push(entry);
        if (lobbyChatHistory.length > 50) lobbyChatHistory.shift();
        const payload = { type: 'chat', scope: 'lobby', message: entry };
        for (const p of players.values()) {
          sendJson(p.ws, payload);
        }
      }
      return;
    }

    if (msg.type === 'list_rooms') {
      sendJson(ws, { type: 'lobby', quota: getQuota(), rooms: Array.from(rooms.values()).map(serializeRoomSummary) });
      return;
    }

    if (msg.type === 'create_room') {
      removePlayerFromRoom(conn, 'create_room');
      if (rooms.size >= MAX_ROOMS) {
        sendJson(ws, { type: 'error', message: `服务器等待房间数已达上限 (${rooms.size}/${MAX_ROOMS})，请稍后或加入现有房间。` });
        return;
      }

      const rid = String(nextRoomId++);
      const prof = msg.profile || {};
      const plObj = conn.playerId ? db.players.get(conn.playerId) : null;
      const pName = String(prof.name || plObj?.name || conn.name || 'Player').trim().slice(0, 16) || 'Player';
      const pChar = prof.charId || plObj?.charId || 'auto';
      const gameMode = normalizeMode(msg.gameMode || 'classic');
      const presetInput = msg.preset || (msg.mode === 'pvp6' ? 'pvp6' : 'coop3v3');
      const roomMode = normalizeRoomMode(msg.roomMode, presetInput);
      const preset = roomMode === 'pvp'
        ? (presetInput === 'pvp_4v2_fill' && gameMode !== 'crown'
          ? 'pvp_4v2_fill'
          : (presetInput === 'pvp_4v2_crown' && gameMode === 'crown' ? 'pvp_4v2_crown' : 'pvp6'))
        : (presetInput === 'coop_2v3_1bot' ? 'coop_2v3_1bot' : 'coop3v3');
      const pElo = playerRoomElo(conn.playerId, roomMode);

      const seats = new Array(6).fill(null);
      seats[0] = {
        type: 'human',
        connId: cid,
        playerId: conn.playerId,
        ...(playerBot && { playerBot }),
        name: pName,
        elo: pElo,
        charId: pChar,
        loadout: playerBot ? getPlayerBotLoadout(playerBot, 0, gameMode, false) : normalizeLoadout(prof.loadout),
        defLoadout: playerBot ? getPlayerBotLoadout(playerBot, 0, gameMode, true) : normalizeLoadout(prof.defLoadout || prof.loadout),
        turretBotId: playerBot ? 'default' : normalizeTurretBotId(conn.playerId, prof.turretBotId || plObj?.turretBotId),
        ready: true,
        unreadyDeadline: 0,
        teamTag: 'X',
      };

      const room = {
        id: rid,
        name: String(msg.name || `房间 #${rid}`).trim().slice(0, 20) || `房间 #${rid}`,
        gameMode,
        roomMode,
        mapId: validMap(msg.mapId, gameMode) ? msg.mapId : defaultMapForMode(gameMode),
        teamNames: gameMode === 'crown' ? [teamName(msg.teamName), '', ''] : [teamName(msg.teamName), ''],
        seriesMode: msg.seriesMode === 'bo3' ? 'bo3' : 'bo1',
        enableBp: msg.enableBp !== false,
        steps: normalizeMatchSteps(msg.steps, gameMode),
        unifiedFillAi: false,
        hostConnId: cid,
        ...(playerBot && { playerBotRoom: true, playerBotPractice: msg.practice === true }),
        inGame: false,
        phase: 'lobby',
        stopping: false,
        seats,
        chatHistory: [],
        series: null,
        preSeriesState: null,
        seriesTimer: null,
        lastActivityAt: Date.now(),
        lastMatchEndedAt: 0,
        lastMatchHadReal: false,
        idleWarnSentAt: 0,
      };
      const allowWhole = (roomMode === 'pve' || (roomMode === 'pvp' && preset === 'pvp_4v2_crown')) && msg.wholeTeam === true;
      const presetRes = applyRoomPreset(room, preset, msg.botId || defaultBotForMode(gameMode), allowWhole);
      if (!presetRes.ok) {
        return sendJson(ws, { type: 'error', message: presetRes.error || '请勾选整队参加并选择可用的完整队伍。' });
      }
      syncAutoKickTimers(room);

      rooms.set(rid, room);
      conn.roomId = rid;
      logEvent('room_created', { connId: cid, playerId: conn.playerId, playerName: pName }, room);
      broadcastRoom(room);
      sendJson(ws, { type: 'chat_history', scope: 'room', messages: room.chatHistory });
      broadcastLobby();
      return;
    }

    if (msg.type === 'join_room') {
      const targetId = String(msg.roomId);
      const room = rooms.get(targetId);
      if (!room) { sendJson(ws, { type: 'error', message: '房间不存在或已解散。' }); return; }
      if (conn.roomId === targetId) { broadcastRoom(room); return; }
      if (room.inGame || room.phase === 'queued' || room.series?.active) {
        sendJson(ws, { type: 'error', message: room.phase === 'queued' ? '该房间正在排队开局中，暂不可加入。' : '该房间正在对战中。' });
        return;
      }
      const gm = roomGameMode(room);
      const emptyIdx = roomActiveSlots(room).find((i) => !room.seats[i] && !locked(room.seats, i, room.roomMode, gm, room.unifiedFillAi));
      if (emptyIdx == null) {
        sendJson(ws, {
          type: 'error',
          message: room.roomMode === 'pve'
            ? '己方真人席位已满，对战 AI 房间的对手席位仅限 AI。'
            : (room.unifiedFillAi ? '真人席位已满（补位席位已锁定为统一补位 AI）。' : '没有可加入的席位，房间已满。'),
        });
        return;
      }

      removePlayerFromRoom(conn, 'switch_room');
      const prof = msg.profile || {};
      const plObj = conn.playerId ? db.players.get(conn.playerId) : null;
      room.seats[emptyIdx] = {
        type: 'human',
        connId: cid,
        playerId: conn.playerId,
        ...(playerBot && { playerBot }),
        name: String(prof.name || plObj?.name || conn.name || 'Player').trim().slice(0, 16) || 'Player',
        elo: playerRoomElo(conn.playerId, room.roomMode),
        charId: prof.charId || plObj?.charId || 'auto',
        loadout: playerBot ? getPlayerBotLoadout(playerBot, emptyIdx, gm, false) : normalizeLoadout(prof.loadout),
        defLoadout: playerBot ? getPlayerBotLoadout(playerBot, emptyIdx, gm, true) : normalizeLoadout(prof.defLoadout || prof.loadout),
        turretBotId: playerBot ? 'default' : normalizeTurretBotId(conn.playerId, prof.turretBotId || plObj?.turretBotId),
        ready: false,
        unreadyDeadline: 0,
        teamTag: roomTeamTagForSlot(gm, emptyIdx),
      };
      conn.roomId = room.id;
      logEvent('room_joined', { connId: cid, playerId: conn.playerId, playerName: room.seats[emptyIdx].name }, room);
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      sendJson(ws, { type: 'chat_history', scope: 'room', messages: room.chatHistory });
      broadcastLobby();
      return;
    }

    if (msg.type === 'leave_room' || msg.type === 'leave_match') {
      removePlayerFromRoom(conn, msg.type);
      sendJson(ws, { type: 'room_left' });
      return;
    }

    if (msg.type === 'update_profile' && typeof msg.profile?.name === 'string') {
      const name = msg.profile.name.trim().slice(0, 16);
      if (name) {
        conn.name = name;
        const player = db.players.get(conn.playerId);
        if (player && player.name !== name) {
          player.name = name;
          player.updatedAt = Date.now();
          db.scheduleSave();
        }
      }
    }

    const room = conn.roomId ? rooms.get(conn.roomId) : null;
    if (!room) return;
    const mySlot = room.seats.findIndex((s) => s?.connId === cid);
    if (mySlot < 0) return;

    if (msg.type === 'room_keepalive') {
      touchRoom(room);
      touchSeatActivity(room, cid);
      broadcastRoom(room);
      return;
    }

    if (msg.type === 'select_seat' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      const gm = roomGameMode(room);
      const target = Number(msg.slot);
      if (!Number.isInteger(target) || !roomSlotActive(gm, target)) {
        return sendJson(ws, { type: 'error', message: '该模式下此席位不可用。' });
      }
      if (locked(room.seats, target, room.roomMode, gm, room.unifiedFillAi)) {
        const isUnifiedLocked = room.unifiedFillAi && unifiedFillSlots(gm).includes(target);
        return sendJson(ws, {
          type: 'error',
          message: isUnifiedLocked
            ? '该席位已锁定为「统一补位 AI」，玩家不可入座。'
            : (room.roomMode === 'pve' && slotTeam(gm, target) > 0 ? '对战 AI 房间的对手席位仅限 AI。' : '日冕、月蚀仅可作为对手。'),
        });
      }
      if (room.seats[target] === null) {
        const seat = room.seats[mySlot];
        seat.teamTag = roomTeamTagForSlot(gm, target);
        if (seat.playerBot) {
          seat.loadout = getPlayerBotLoadout(seat.playerBot, target, gm, false);
          seat.defLoadout = getPlayerBotLoadout(seat.playerBot, target, gm, true);
        }
        room.seats[target] = seat;
        room.seats[mySlot] = null;
        broadcastLobby();
        touchRoom(room);
        syncAutoKickTimers(room);
        touchSeatActivity(room, cid);
        broadcastRoom(room);
      }
    } else if (msg.type === 'set_seat_bot' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      if (room.hostConnId !== cid) return;
      const gm = roomGameMode(room);
      const target = Number(msg.slot);
      if (!Number.isInteger(target) || !roomSlotActive(gm, target)) {
        return sendJson(ws, { type: 'error', message: '该模式下此席位不可用。' });
      }
      if (room.seats[target]?.type === 'human') return;

      const syncSlots = unifiedFillSlots(gm);
      const isUnifiedTarget = Boolean(room.unifiedFillAi) && syncSlots.includes(target);

      if (teamOnly(msg.botId) || (msg.botId && teamOnly(room.seats[target]?.botId))) {
        return sendJson(ws, { type: 'error', message: '团队赛队伍和月蚀只能整队参加。' });
      }
      if (!msg.botId) {
        if (isUnifiedTarget) {
          for (const i of syncSlots) {
            if (room.seats[i]?.type === 'bot') room.seats[i] = null;
          }
        } else if (teamOnly(room.seats[target]?.botId)) {
          const tm = slotTeam(gm, target);
          for (const i of roomActiveSlots(room)) {
            if (slotTeam(gm, i) === tm) room.seats[i] = null;
          }
        } else {
          room.seats[target] = null;
        }
      } else {
        const maxBots = roomMaxBots(room);
        const botObj = db.bots.get(String(msg.botId));
        if (!botObj || !botSupportsMode(botObj, gm)) {
          return sendJson(ws, { type: 'error', message: '所选 AI 不支持当前玩法模式。' });
        }
        if (isUnifiedTarget) {
          if (guest(msg.botId) || teamOnly(msg.botId)) {
            return sendJson(ws, { type: 'error', message: '统一补位 AI 仅支持常规单人 AI，不可使用整队或特邀 AI。' });
          }
          if (syncSlots.some((i) => room.seats[i]?.type === 'human')) {
            return sendJson(ws, { type: 'error', message: '补位席位存在真人玩家，无法同步配置 AI。' });
          }
          const otherBots = roomActiveSlots(room).filter((i) => !syncSlots.includes(i) && room.seats[i]?.type === 'bot').length;
          if (otherBots + syncSlots.length > maxBots) {
            sendJson(ws, { type: 'error', message: `当前模式单房间最多只能配置 ${maxBots} 个 AI Bot（同步补位需占用 ${syncSlots.length} 个 AI 槽位）。` });
            return;
          }
          const newSeats = syncSlots.map((i) => makeBotSeat(String(msg.botId), roomTeamTagForSlot(gm, i)));
          if (newSeats.some((s) => !s)) {
            sendJson(ws, { type: 'error', message: '所选 AI 不可用或尚未完成定级。' });
            return;
          }
          syncSlots.forEach((i, idx) => { room.seats[i] = newSeats[idx]; });
        } else {
          const currentBots = countRoomBots(room) - (room.seats[target]?.type === 'bot' ? 1 : 0);
          if (currentBots + 1 > maxBots) {
            sendJson(ws, { type: 'error', message: `当前模式单房间最多只能配置 ${maxBots} 个 AI Bot（若需更多 AI 请使用“离线游玩”）。` });
            return;
          }
          if (guest(msg.botId) && (gm !== 'classic' || room.roomMode !== 'pve' || target < 3)) {
            return sendJson(ws, { type: 'error', message: '日冕、月蚀仅可在经典对战 AI 模式的红方使用。' });
          }
          const botSeat = makeBotSeat(String(msg.botId), roomTeamTagForSlot(gm, target));
          if (!botSeat) {
            sendJson(ws, { type: 'error', message: '所选 AI 不可用或尚未完成定级。' });
            return;
          }
          room.seats[target] = botSeat;
        }
      }
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'set_lineup' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      if (room.hostConnId !== cid) return;
      const gm = roomGameMode(room);
      if (room.unifiedFillAi) {
        return sendJson(ws, { type: 'error', message: '已开启「统一补位 AI」，请先关闭后再配置整队 AI。' });
      }
      if (room.roomMode !== 'pve') {
        return sendJson(ws, { type: 'error', message: '整队参加仅在对战 AI 模式下可用。' });
      }
      const start = gm === 'crown' ? 2 : 3;
      const lineup = buildLineup(room, start, msg.botId);
      const otherBots = roomActiveSlots(room).filter((i) => slotTeam(gm, i) !== slotTeam(gm, start) && room.seats[i]?.type === 'bot').length;
      if (!lineup || otherBots + lineup.length > roomMaxBots(room)) {
        return sendJson(ws, { type: 'error', message: '整队需要对手阵营无真人玩家，且房间 AI 不超过上限。' });
      }
      room.seats.splice(start, lineup.length, ...lineup);
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'apply_preset' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      if (room.hostConnId !== cid) return;
      const gm = roomGameMode(room);
      const presetRes = applyRoomPreset(room, msg.preset, msg.botId || defaultBotForMode(gm), msg.wholeTeam === true);
      if (!presetRes.ok) {
        return sendJson(ws, { type: 'error', message: presetRes.error || '无法应用该预设。' });
      }
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'set_team_name' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      const gm = roomGameMode(room);
      const myTm = slotTeam(gm, mySlot);
      while (room.teamNames.length <= myTm) room.teamNames.push('');
      room.teamNames[myTm] = teamName(msg.name);
      touchRoom(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'set_room_options' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      if (room.hostConnId !== cid) return;
      if (validMode(msg.gameMode) && msg.gameMode !== roomGameMode(room)) {
        const nextGm = normalizeMode(msg.gameMode);
        room.gameMode = nextGm;
        if (nextGm === 'crown') {
          while (room.teamNames.length < 3) room.teamNames.push('');
        } else {
          room.teamNames = room.teamNames.slice(0, 2);
        }
        room.unifiedFillAi = false;
        room.mapId = validMap(msg.mapId, nextGm) ? msg.mapId : defaultMapForMode(nextGm);
        room.steps = defaultStepsForRoomMode(nextGm);
        // 若切到皇冠且对战 AI 模式下对手席位(2..5)存在真人，自动转为真人对战避免冲突
        if (room.roomMode === 'pve' && nextGm === 'crown' && [2, 3, 4, 5].some((i) => room.seats[i]?.type === 'human')) {
          room.roomMode = 'pvp';
          refreshRoomHumanElos(room);
        }
        // 将不兼容新模式的 Bot 替换为该模式默认陪练，并裁剪超出上限的 Bot
        const defBot = defaultBotForMode(nextGm);
        const maxBots = modeMaxBots(nextGm);
        let keptBots = 0;
        for (let s = 0; s < 6; s++) {
          if (!roomSlotActive(nextGm, s)) {
            room.seats[s] = null;
            continue;
          }
          const seat = room.seats[s];
          if (!seat) continue;
          seat.teamTag = roomTeamTagForSlot(nextGm, s);
          if (seat.playerBot) {
            seat.loadout = getPlayerBotLoadout(seat.playerBot, s, nextGm, false);
            seat.defLoadout = getPlayerBotLoadout(seat.playerBot, s, nextGm, true);
          }
          if (seat.type === 'bot') {
            keptBots++;
            if (keptBots > maxBots) {
              room.seats[s] = null;
              continue;
            }
            const botObj = db.bots.get(seat.botId);
            if (!botObj || !botSupportsMode(botObj, nextGm)) {
              room.seats[s] = makeBotSeat(defBot, seat.teamTag);
            }
          }
        }
      }
      const gm = roomGameMode(room);
      if ((msg.roomMode === 'pve' || msg.roomMode === 'pvp') && msg.roomMode !== room.roomMode) {
        if (msg.roomMode === 'pve') {
          const oppStart = gm === 'crown' ? 2 : 3;
          if (roomActiveSlots(room).some((i) => i >= oppStart && room.seats[i]?.type === 'human')) {
            return sendJson(ws, { type: 'error', message: '切换到对战 AI 模式需要对手阵营没有真人玩家。' });
          }
          room.roomMode = 'pve';
          if (gm === 'crown') room.unifiedFillAi = false;
          refreshRoomHumanElos(room);
        } else {
          room.roomMode = 'pvp';
          for (let s = 0; s < 6; s++) {
            if (room.seats[s]?.type === 'bot' && guest(room.seats[s].botId)) {
              room.seats[s] = null;
            }
          }
          refreshRoomHumanElos(room);
        }
      }
      if (typeof msg.unifiedFillAi === 'boolean' && msg.unifiedFillAi !== Boolean(room.unifiedFillAi)) {
        if (!msg.unifiedFillAi) {
          room.unifiedFillAi = false;
        } else {
          if (gm === 'crown' && room.roomMode === 'pve') {
            return sendJson(ws, { type: 'error', message: '皇冠对战 AI 模式对手已占 4 个 AI 上限，请先切换到真人对战再开启统一补位 AI。' });
          }
          const syncSlots = unifiedFillSlots(gm);
          if (syncSlots.some((s) => room.seats[s]?.type === 'human')) {
            return sendJson(ws, { type: 'error', message: '开启「统一补位 AI」前，请先让对应补位席位上的真人玩家换座。' });
          }
          if (syncSlots.some((s) => room.seats[s]?.type === 'bot' && (teamOnly(room.seats[s].botId) || guest(room.seats[s].botId)))) {
            return sendJson(ws, { type: 'error', message: '补位席位当前为整队或特邀 AI，请先移除后再开启统一补位 AI。' });
          }
          const existingBotId = syncSlots.map((s) => room.seats[s]?.botId).find(Boolean) || '';
          if (existingBotId) {
            const otherBots = roomActiveSlots(room).filter((i) => !syncSlots.includes(i) && room.seats[i]?.type === 'bot').length;
            if (otherBots + syncSlots.length > roomMaxBots(room)) {
              return sendJson(ws, { type: 'error', message: `同步填充后房间 AI 将超过上限 (${roomMaxBots(room)})，请先移除其他 AI。` });
            }
            const synced = syncSlots.map((s) => makeBotSeat(existingBotId, roomTeamTagForSlot(gm, s)));
            if (synced.some((s) => !s)) {
              return sendJson(ws, { type: 'error', message: '现有补位 AI 不可用，请移除后重试。' });
            }
            syncSlots.forEach((s, idx) => { room.seats[s] = synced[idx]; });
          }
          room.unifiedFillAi = true;
        }
      }
      if (validMap(msg.mapId, gm)) room.mapId = msg.mapId;
      if (msg.seriesMode === 'bo1' || msg.seriesMode === 'bo3') room.seriesMode = msg.seriesMode;
      if (typeof msg.enableBp === 'boolean') room.enableBp = msg.enableBp;
      if (msg.steps !== undefined) room.steps = normalizeMatchSteps(msg.steps, gm);
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'update_profile') {
      const prof = msg.profile || {};
      const seat = room.seats[mySlot];
      if (typeof prof.name === 'string' && prof.name.trim()) seat.name = conn.name;
      if (!room.inGame) {
        if (prof.charId) seat.charId = prof.charId;
        if (prof.loadout) seat.loadout = normalizeLoadout(prof.loadout);
        if (prof.defLoadout) seat.defLoadout = normalizeLoadout(prof.defLoadout);
        if (typeof prof.turretBotId === 'string') {
          const normT = normalizeTurretBotId(seat.playerId, prof.turretBotId);
          seat.turretBotId = normT;
          const pl = seat.playerId ? db.players.get(seat.playerId) : null;
          if (pl && pl.turretBotId !== normT) {
            pl.turretBotId = normT;
            pl.updatedAt = Date.now();
            db.scheduleSave();
          }
        }
      }
      touchRoom(room);
      touchSeatActivity(room, cid);
      broadcastRoom(room);
    } else if (msg.type === 'toggle_ready' && !room.inGame && room.phase === 'lobby') {
      if (msg.profile) {
        room.seats[mySlot].charId = msg.profile.charId || room.seats[mySlot].charId;
        if (msg.profile.loadout) room.seats[mySlot].loadout = normalizeLoadout(msg.profile.loadout);
        if (msg.profile.defLoadout) room.seats[mySlot].defLoadout = normalizeLoadout(msg.profile.defLoadout);
        if (typeof msg.profile.turretBotId === 'string') {
          const normT = normalizeTurretBotId(room.seats[mySlot].playerId, msg.profile.turretBotId);
          room.seats[mySlot].turretBotId = normT;
          const pl = room.seats[mySlot].playerId ? db.players.get(room.seats[mySlot].playerId) : null;
          if (pl && pl.turretBotId !== normT) {
            pl.turretBotId = normT;
            pl.updatedAt = Date.now();
            db.scheduleSave();
          }
        }
      }
      room.seats[mySlot].ready = !room.seats[mySlot].ready;
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
    } else if (msg.type === 'kick_player' && !room.inGame && room.phase === 'lobby') {
      if (room.hostConnId !== cid) {
        sendJson(ws, { type: 'error', message: '只有房主可以踢出玩家。' });
        return;
      }
      const target = Number(msg.slot);
      if (!Number.isInteger(target) || target < 0 || target >= 6) return;
      const targetSeat = room.seats[target];
      if (!targetSeat || targetSeat.type !== 'human' || targetSeat.connId === room.hostConnId) return;
      room.seats[target] = null;
      logEvent('room_left', {
        connId: targetSeat.connId,
        playerId: targetSeat.playerId,
        playerName: targetSeat.name,
        reason: 'host_kick',
      }, room);
      const targetConn = players.get(targetSeat.connId);
      if (targetConn) {
        targetConn.roomId = null;
        targetConn.onKickedFromRoom?.(room.id);
        sendJson(targetConn.ws, { type: 'room_kicked', reason: '你已被房主移出房间。' });
        sendJson(targetConn.ws, {
          type: 'lobby',
          quota: getQuota(),
          rooms: Array.from(rooms.values()).map(serializeRoomSummary),
        });
      }
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'cancel_queue' && !room.inGame && room.phase === 'queued') {
      if (room.hostConnId !== cid) {
        sendJson(ws, { type: 'error', message: '只有房主可以取消排队。' });
        return;
      }
      touchRoom(room);
      removeFromMatchQueue(room.id, '房主已取消排队。');
    } else if (msg.type === 'start_match' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      if (room.hostConnId !== cid) {
        sendJson(ws, { type: 'error', message: '只有房主可以开始对战。' });
        return;
      }
      const gm = roomGameMode(room);
      const active = roomActiveSlots(room);
      if (active.some((i) => room.seats[i] === null)) {
        sendJson(ws, { type: 'error', message: `还有空余席位，请等待玩家加入或由房主添置 AI（最多 ${roomMaxBots(room)} 个 Bot）后再开始！` });
        return;
      }
      if (room.roomMode === 'pve') {
        const oppStart = gm === 'crown' ? 2 : 3;
        const ownSeats = active.filter((i) => i < oppStart).map((i) => room.seats[i]);
        const oppSeats = active.filter((i) => i >= oppStart).map((i) => room.seats[i]);
        if (!oppSeats.every((s) => s?.type === 'bot') || !ownSeats.some((s) => s?.type === 'human')) {
          sendJson(ws, { type: 'error', message: '对战 AI 模式要求对手阵营全部为 AI，且己方至少有 1 名真人。' });
          return;
        }
      } else {
        const nTeams = modeTeamCount(gm);
        let teamsWithHuman = 0;
        for (let tm = 0; tm < nTeams; tm++) {
          if (active.some((i) => slotTeam(gm, i) === tm && room.seats[i]?.type === 'human')) teamsWithHuman++;
        }
        if (teamsWithHuman < 2) {
          sendJson(ws, { type: 'error', message: '真人对战模式要求至少有两支阵营各自包含真人玩家。' });
          return;
        }
        if (room.seats.some((s) => s?.type === 'bot' && guest(s.botId))) {
          sendJson(ws, { type: 'error', message: '真人对战模式不可使用日冕或月蚀。' });
          return;
        }
      }
      const unready = active.map((i) => room.seats[i]).filter((s) => s?.type === 'human' && s.connId !== room.hostConnId && !s.ready);
      if (unready.length > 0) {
        sendJson(ws, { type: 'error', message: `还有 ${unready.length} 名玩家未准备：${unready.map((s) => s.name).join('、')}，请等待全员准备后再开始！` });
        return;
      }
      touchRoom(room);
      for (const s of active) {
        if (room.seats[s]) room.seats[s].teamTag = roomTeamTagForSlot(gm, s);
      }
      if (room.seriesMode === 'bo3') {
        room.preSeriesState = {
          seats: room.seats.slice(),
          teamNames: room.teamNames.slice(),
        };
        room.series = gm === 'crown'
          ? { active: true, bestOf: 3, gameIndex: 1, winsX: 0, winsY: 0, winsZ: 0, totalX: 0, totalY: 0, totalZ: 0 }
          : { active: true, bestOf: 3, gameIndex: 1, winsX: 0, winsY: 0 };
      } else {
        room.preSeriesState = null;
        room.series = null;
      }
      launchRoomMatchWithQuotaCheck(room);
    } else if (msg.type === 'start_next_game' && !room.inGame && room.phase === 'lobby' && room.series?.active) {
      if (room.hostConnId !== cid) {
        sendJson(ws, { type: 'error', message: '只有房主可以开始下一局。' });
        return;
      }
      if (room.seats.some((s) => s === null)) {
        sendJson(ws, { type: 'error', message: '还有空余席位，无法开始下一局！' });
        return;
      }
      const unready = room.seats.filter((s) => s?.type === 'human' && s.connId !== room.hostConnId && !s.ready);
      if (unready.length > 0) {
        sendJson(ws, { type: 'error', message: `还有 ${unready.length} 名玩家未准备：${unready.map((s) => s.name).join('、')}，回到房间后需全部重新准备！` });
        return;
      }
      if (room.seriesTimer) { clearTimeout(room.seriesTimer); room.seriesTimer = null; }
      touchRoom(room);
      launchRoomMatchWithQuotaCheck(room);
    } else if (msg.type === 'series_next_ready' && room.phase === 'series_gap' && room.series?.active) {
      room.seriesNextReady ||= new Set();
      room.seriesNextReady.add(cid);
      const humanIds = room.seats.filter(isRealPlayerSeat).map((s) => s.connId);
      const readyCnt = humanIds.filter((id) => room.seriesNextReady.has(id)).length;
      broadcastToRoom(room, {
        type: 'series_next_status',
        readyCount: readyCnt,
        totalHumans: humanIds.length,
        remainingMs: Math.max(0, (room.seriesGapDeadline || 0) - Date.now()),
      });
      if (humanIds.length === 0 || readyCnt >= humanIds.length) {
        startNextSeriesRoundNow(room);
      }
    } else if (msg.type === 'abort_series' && (!room.inGame || room.phase === 'series_gap') && room.series?.active) {
      if (room.hostConnId !== cid) return;
      if (room.seriesTimer) { clearTimeout(room.seriesTimer); room.seriesTimer = null; }
      if (room.phase === 'queued') removeFromMatchQueue(room.id);
      room.inGame = false;
      room.phase = 'lobby';
      room.matchStartedAt = 0;
      room.series = null;
      room.seriesNextReady = null;
      room.seriesGapDeadline = 0;
      restorePostSeriesSeats(room);
      refreshRoomHumanElos(room);
      for (const s of room.seats) {
        if (s?.type === 'human') {
          s.ready = (s.connId === room.hostConnId);
          s.unreadyDeadline = 0;
        }
      }
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
      processMatchQueue();
    } else if (msg.type === 'bp_vote' && room.inGame && room.bpState?.stage === 'vote') {
      const engSlot = engineSlotForConn(room, cid);
      if (engSlot >= 0) room.bpState.onVote(engSlot, msg.targetSlot);
    } else if (msg.type === 'bp_swap' && room.inGame && room.bpState?.stage === 'swap') {
      const engSlot = engineSlotForConn(room, cid);
      if (engSlot >= 0) room.bpState.onSwap(engSlot, msg.loadout || {});
    } else if (msg.type === 'input' && !playerBot && room.inGame && room.phase === 'playing' && room.humanInputs) {
      const engSlot = engineSlotForConn(room, cid);
      if (engSlot < 0) return;
      const d = msg.data || {};
      const hi = room.humanInputs[engSlot];
      if ('moving' in d) hi.moving = Boolean(d.moving);
      if ('moveDir' in d && d.moveDir != null) hi.moveDir = Number(d.moveDir) | 0;
      if ('aimValid' in d) hi.aimValid = Boolean(d.aimValid);
      if ('aimDir' in d && d.aimDir != null) hi.aimDir = Number(d.aimDir) | 0;
      if (d.action && Number(d.action.kind) > 0 && hi.pending.length < 8) {
        hi.pending.push([
          Number(d.action.kind) | 0,
          Number(d.action.arg0 || 0) | 0,
          Number(d.action.arg1 || 0) | 0,
          Number(d.action.arg2 || 0) | 0,
        ]);
      }
    }
  }

  ws?.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString('utf8')); } catch (_) { return; }
    if (msg && typeof msg === 'object') handleMessage(msg);
  });
  ws?.on('close', (code) => {
    logEvent('connection_closed', { connId: cid, playerId: conn.playerId, playerName: conn.name, code });
    disconnectPlayer(conn);
    players.delete(cid);
    broadcastLobby();
    broadcastRoomOnlineCount();
  });
  if (playerBot) conn.dispatch = handleMessage;
  return conn;
}

server.listen(PORT, process.env.HEX_HOST || undefined, async () => {
  console.log(`[HexArena Online] 原生权威服务启动成功 | 端口=${PORT} | 对局真人限额=${MAX_ACTIVE_PLAYERS} | 对局AI限额=${MAX_ACTIVE_BOTS} | 隐式等待房上限=${MAX_ROOMS} | 单账号防多开=${DEBUG_ALLOW_MULTI ? '关闭(调试)' : '开启'}`);
  console.log(`[HexArena Online] 引擎=${ENGINE_BIN} | 编译器=${compilerQueue.gxx || '无'} | em++=${compilerQueue.emxx || '未安装(可选)'}`);
  if (playerBotsConfig) {
    await probePlayerBotLoadouts(playerBotsConfig, ENGINE_BIN, { logEvent });
    startPlayerBots(playerBotsConfig, {
      db, players, rooms, logEvent,
      maxActivePlayers: MAX_ACTIVE_PLAYERS,
      connect: (profile) => attachPlayerConnection(null, profile),
      canStartPractice: () => {
        const load = getActiveLoad();
        return !matchQueue.length &&
               rooms.size < MAX_ROOMS &&
               load.activePlayers + 3 <= MAX_ACTIVE_PLAYERS &&
               load.activeBots + 3 <= MAX_ACTIVE_BOTS;
      },
    });
    const botNames = playerBotsConfig.players.map((p) => p.name).join('、');
    console.log(
      `[HexArena Online] 已同步启动 ${playerBotsConfig.players.length} 个玩家 Bot: ${botNames}` +
      (playerBotsAutoLocal ? '（本地默认启用，快速补位约 2.5s/人；传 --no-player-bots 可关闭）' : '')
    );
  }
});
