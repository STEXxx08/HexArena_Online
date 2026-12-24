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

import { teamOnly, guest, locked, side, teamName, validMap, memberName, lineupName, lineupMember } from './docs/stage/roster.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { CompilerQueue } from './server/compiler_queue.mjs';
import { ArenaDB, isBotEvaluating } from './server/db.mjs';
import { EngineProc, buildNextSeriesHistory } from './server/engine_proc.mjs';
import {
  getPlayerBotLoadout,
  loadPlayerBots,
  normalizeLoadout,
  probePlayerBotLoadouts,
  startPlayerBots,
} from './server/player_bots.mjs';
import { encodeBinaryFrame } from './server/protocol.mjs';
import { DEFAULT_ELO, DEFAULT_RD, DEFAULT_VOL, updateGlicko2 } from './server/rating.mjs';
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
const AUTO_KICK_UNREADY_MS = parseInt(process.env.HEX_AUTO_KICK_MS || '15000', 10);
const SERIES_GAP_MS = parseInt(process.env.HEX_SERIES_GAP_MS || '10000', 10);
const DEBUG_ALLOW_MULTI = process.env.HEX_DEBUG_MULTI === '1' || process.env.HEX_DEBUG === '1';
const BP_VOTE_MS = parseInt(process.env.HEX_BP_VOTE_MS || '10000', 10);
const BP_SWAP_MS = parseInt(process.env.HEX_BP_SWAP_MS || '10000', 10);
const BP_REVEAL_MS = parseInt(process.env.HEX_BP_REVEAL_MS || '1200', 10);
const PLACEMENT_GAMES = parseInt(process.env.HEX_PLACEMENT_GAMES || '6', 10);
const MATCH_STEPS = parseInt(process.env.HEX_MATCH_STEPS || '3000', 10);
const ALLOWED_ORIGIN = process.env.HEX_ALLOWED_ORIGIN || '*';
const ADMIN_TOKEN = (process.env.HEX_ADMIN_TOKEN || '').trim();

const BIN_DIR = path.resolve(process.env.HEX_BIN_DIR || path.join(HERE, 'bin'));
const DATA_DIR = path.resolve(process.env.HEX_DATA_DIR || path.join(HERE, 'data'));
const DEV_DIR = path.resolve(process.env.HEX_DEV_DIR || path.join(HERE, 'dev'));
const WASM_DIR = path.resolve(process.env.HEX_WASM_DIR || path.join(HERE, 'docs', 'wasm'));
const ENGINE_BIN = path.join(BIN_DIR, `server_engine${EXE_SUFFIX}`);
const playerBotsArg = process.argv.slice(2).find((arg) => arg.startsWith('--player-bots='));
const playerBotsFile = playerBotsArg?.slice('--player-bots='.length) ?? process.env.HEX_PLAYER_BOTS_CONFIG;
const playerBotsConfig = playerBotsFile ? loadPlayerBots(playerBotsFile) : null;

if (!fs.existsSync(ENGINE_BIN)) {
  console.error(`[FATAL] 找不到原生权威引擎: ${ENGINE_BIN}，请先运行 python build_native.py`);
  process.exit(1);
}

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
function normalizeMatchSteps(v) {
  return Number(v) === 1800 ? 1800 : MATCH_STEPS;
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
  return [0, 3].map((start, i) => {
    const seats = side(room.seats, start);
    return seats.some(s => s?.type === 'human') ? room.teamNames[i]
      : lineupName(seats.map(s => s?.botId), roster);
  });
}

function normalizeRoomMode(mode, preset = 'coop3v3') {
  if (mode === 'pvp' || mode === 'pve') return mode;
  return preset === 'pvp6' ? 'pvp' : 'pve';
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

function restorePveSideOrder(room) {
  if (!room || room.roomMode !== 'pve') return;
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
      if (seat.playerBot) seat.loadout = getPlayerBotLoadout(seat.playerBot, s);
    }
  }
}

function serializeRoomSummary(r) {
  const mapSeat = (s) => (s ? { name: s.name, type: s.type } : null);
  const teamA = r.seats.slice(0, 3).map(mapSeat).filter(Boolean);
  const teamB = r.seats.slice(3, 6).map(mapSeat).filter(Boolean);
  return {
    id: r.id,
    name: r.name,
    roomMode: r.roomMode || 'pve',
    mapId: r.mapId,
    teamNames: roomTeams(r),
    joinable: r.seats.some((s, i) => !s && !locked(r.seats, i, r.roomMode)),
    seriesMode: r.seriesMode,
    enableBp: r.enableBp,
    steps: r.steps || MATCH_STEPS,
    inGame: r.inGame,
    phase: r.phase || 'lobby',
    queuePos: getQueuePosition(r.id),
    queueLen: matchQueue.length,
    humanCount: countRoomHumans(r),
    botCount: countRoomBots(r),
    teamA,
    teamB,
    series: r.series ? {
      gameIndex: r.series.gameIndex || 1,
      winsX: r.series.winsX || 0,
      winsY: r.series.winsY || 0,
    } : null,
    startedAt: r.matchStartedAt || 0,
  };
}

function serializeRoomDetail(r, viewerSlot = -1) {
  const viewerTeam = viewerSlot >= 0 ? (viewerSlot < 3 ? 0 : 1) : -1;
  return {
    id: r.id,
    name: r.name,
    roomMode: r.roomMode || 'pve',
    mapId: r.mapId,
    teamNames: roomTeams(r),
    joinable: r.seats.some((s, i) => !s && !locked(r.seats, i, r.roomMode)),
    seriesMode: r.seriesMode,
    enableBp: r.enableBp,
    steps: r.steps || MATCH_STEPS,
    hostConnId: r.hostConnId,
    inGame: r.inGame,
    phase: r.phase || 'lobby',
    queuePos: getQueuePosition(r.id),
    queueLen: matchQueue.length,
    botCount: countRoomBots(r),
    maxBotsPerRoom: MAX_BOTS_PER_ROOM,
    series: r.series || null,
    seats: r.seats.map((s, slot) => (s ? {
      type: s.type,
      connId: s.connId || null,
      playerId: s.playerId || null,
      botId: s.botId || null,
      name: s.name,
      elo: s.elo ?? DEFAULT_ELO,
      ready: Boolean(s.ready),
      unreadyKickAt: s.unreadyDeadline || 0,
      charId: s.charId || 'auto',
      teamTag: s.teamTag || 'X',
      loadout: (s.type === 'human' && viewerTeam >= 0 && (slot < 3 ? 0 : 1) === viewerTeam)
        ? normalizeLoadout(
          s.playerBot
            ? (s.loadout && Number.isFinite(Number(s.loadout.body)) ? s.loadout : getPlayerBotLoadout(s.playerBot, slot))
            : s.loadout
        )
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
  if (!roster.some(b => b.id === id && b.team && b.seat === 0)) return null;
  if (side(room.seats, start).some(s => s?.type === 'human')) return null;
  const seats = [0, 1, 2].map(i => makeBotSeat(lineupMember(roster, id, i), start ? 'Y' : 'X'));
  return seats.every(Boolean) ? seats : null;
}

function applyRoomPreset(room, preset, botId = 'baseline', wholeTeam = false) {
  if (preset !== 'pvp6' && room.roomMode !== 'pve') return false;
  if (teamOnly(botId) && !wholeTeam) return false;
  const lineup = wholeTeam ? buildLineup(room, 3, botId) : null;
  if (wholeTeam && (!lineup || preset === 'pvp6' || MAX_BOTS_PER_ROOM < 3)) return false;
  const chosenBotId = db.resolveBotBinary(botId) ? botId : 'baseline';
  if (preset !== 'pvp6' && guest(chosenBotId) && side(room.seats, 3).some(s => s?.type === 'human')) return false;
  // 先清空现有 bot，保留真人
  for (let s = 0; s < 6; s++) {
    if (room.seats[s]?.type === 'bot') room.seats[s] = null;
  }
  if (preset === 'pvp6') return true;

  const targetSlots = preset === 'coop_2v3_1bot' ? [2, 3, 4, 5] : [3, 4, 5];
  let bots = countRoomBots(room);
  for (const s of targetSlots) {
    if (bots >= MAX_BOTS_PER_ROOM) break;
    if (room.seats[s] === null) {
      const id = s < 3 && (wholeTeam || guest(chosenBotId)) ? 'baseline' : lineupMember(roster, chosenBotId, s);
      const seat = lineup && s >= 3 ? lineup[s - 3] : makeBotSeat(id, s < 3 ? 'X' : 'Y');
      if (seat) {
        room.seats[s] = seat;
        bots++;
      }
    }
  }
  return true;
}

function syncAutoKickTimers(room) {
  if (!room) return;
  const fullLobby = !room.inGame && (room.phase || 'lobby') === 'lobby' && room.seats.every((s) => s !== null);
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
    if (r.seats.some((s) => s === null)) continue;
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
            reason: `房间已满员，你在 ${Math.round(AUTO_KICK_UNREADY_MS / 1000)} 秒内未准备，已被自动移出房间。`,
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

async function runBpPhase(room, engine, bots, initLoadouts) {
  const humanSlots = [];
  for (let s = 0; s < 6; s++) {
    if (isRealPlayerSeat(room.seats[s])) humanSlots.push(s);
  }
  if (!room.enableBp || humanSlots.length === 0) {
    // 非 BP 模式或无真人：Bot 正常走完原生 BP 流程，真人保持初始配装
    for (let s = 0; s < 6; s++) {
      if (bots[s]) {
        const dl = await engine.request({ cmd: 'draft_loadouts', slot: s });
        bots[s].pushInput(dl.text);
      }
    }
    await Promise.all(bots.map(async (b, s) => {
      if (!b) return;
      const ln = await b.readOutputLine(1500, '0');
      await engine.request({ cmd: 'set_draft_msg', slot: s, line: ln || '0' });
    }));
    for (let s = 0; s < 6; s++) {
      if (bots[s]) {
        const dm = await engine.request({ cmd: 'draft_msgs', slot: s });
        bots[s].pushInput(dm.text);
      }
    }
    await Promise.all(bots.map(async (b, s) => {
      if (!b) return;
      const ln = await b.readOutputLine(1500, '');
      if (ln) await engine.request({ cmd: 'set_req_loadout', slot: s, line: ln });
    }));
    return await engine.request({ cmd: 'finalize_draft' });
  }

  // --- 开启真人团队 BP：阶段 1 投票（10s）
  room.phase = 'bp_vote';
  broadcastRoom(room);
  broadcastLobby();

  // Bot 先走完 stage2 draft_msg
  for (let s = 0; s < 6; s++) {
    if (bots[s]) {
      const dl = await engine.request({ cmd: 'draft_loadouts', slot: s });
      bots[s].pushInput(dl.text);
    }
  }
  await Promise.all(bots.map(async (b, s) => {
    if (!b) return;
    const ln = await b.readOutputLine(1500, '0');
    await engine.request({ cmd: 'set_draft_msg', slot: s, line: ln || '0' });
  }));
  for (let s = 0; s < 6; s++) {
    if (bots[s]) {
      const dm = await engine.request({ cmd: 'draft_msgs', slot: s });
      bots[s].pushInput(dm.text);
    }
  }

  const votes = new Map(); // slot -> targetSlot (-1 = 不换, or teammate slot)
  let voteDoneResolve = null;
  const voteDonePromise = new Promise((r) => { voteDoneResolve = r; });
  const bpTimers = new Set();

  const clearBpTimers = () => {
    for (const t of bpTimers) clearTimeout(t);
    bpTimers.clear();
  };

  const getAllyPlayerBotSlots = (tm) => {
    const out = [];
    for (let i = tm * 3; i < tm * 3 + 3; i++) {
      if (room.seats[i]?.playerBot) out.push(i);
    }
    return out;
  };

  const getTeamRealPreference = (tm) => {
    const counts = new Map();
    for (let i = tm * 3; i < tm * 3 + 3; i++) {
      if (!isRealPlayerSeat(room.seats[i]) || !votes.has(i)) continue;
      const tg = votes.get(i);
      counts.set(tg, (counts.get(tg) || 0) + 1);
    }
    let best = -1;
    let bestCnt = 0;
    let tied = false;
    for (const [tg, cnt] of counts.entries()) {
      if (cnt > bestCnt) {
        bestCnt = cnt;
        best = tg;
        tied = false;
      } else if (cnt === bestCnt) {
        tied = true;
      }
    }
    return bestCnt > 0 && !tied ? best : -1;
  };

  const allVoteSlotsDone = () => {
    const curHumans = [];
    for (let i = 0; i < 6; i++) if (isRealPlayerSeat(room.seats[i])) curHumans.push(i);
    if (curHumans.length === 0) return true;
    if (!curHumans.every((i) => votes.has(i))) return false;
    for (let tm = 0; tm < 2; tm++) {
      const hasReal = curHumans.some((i) => (i < 3 ? 0 : 1) === tm);
      if (!hasReal) continue;
      for (const bs of getAllyPlayerBotSlots(tm)) {
        if (!votes.has(bs)) return false;
      }
    }
    return true;
  };

  const castVote = (voterSlot, targetSlot) => {
    const tm = voterSlot < 3 ? 0 : 1;
    const validTarget = targetSlot === -1 || (targetSlot >= tm * 3 && targetSlot < tm * 3 + 3);
    if (!validTarget) return;
    votes.set(voterSlot, targetSlot);
    broadcastToRoom(room, {
      type: 'bp_vote_update',
      votes: Object.fromEntries(votes),
    });
    if (allVoteSlotsDone()) voteDoneResolve?.();
  };

  const scheduleTeamBotVotes = (tm, delayMin, delayMax) => {
    const botSlots = getAllyPlayerBotSlots(tm);
    for (const bs of botSlots) {
      const delay = delayMin + Math.floor(Math.random() * Math.max(1, delayMax - delayMin + 1));
      const t = setTimeout(() => {
        bpTimers.delete(t);
        if (room.stopping || room.bpState?.stage !== 'vote') return;
        const pref = getTeamRealPreference(tm);
        castVote(bs, pref);
      }, delay);
      bpTimers.add(t);
    }
  };

  room.bpState = {
    stage: 'vote',
    onVote: (voterSlot, targetSlot) => {
      castVote(voterSlot, targetSlot);
      if (isRealPlayerSeat(room.seats[voterSlot])) {
        const tm = voterSlot < 3 ? 0 : 1;
        scheduleTeamBotVotes(tm, 400, 1100);
      }
    },
    onHumanLeft: () => {
      if (allVoteSlotsDone()) voteDoneResolve?.();
    },
  };

  broadcastToRoom(room, {
    type: 'bp_vote_start',
    timeoutMs: BP_VOTE_MS,
    initLoadouts,
    seats: serializeRoomDetail(room).seats,
    series: room.series || null,
  });

  // 若真人较久未表态，同队玩家 Bot 在倒计时中段自然先投出“不换装”票（真人后续表态会触发跟投）
  for (let tm = 0; tm < 2; tm++) {
    if (humanSlots.some((s) => (s < 3 ? 0 : 1) === tm)) {
      const idleMin = Math.min(3500, Math.max(1000, Math.floor(BP_VOTE_MS * 0.35)));
      const idleMax = Math.min(5500, Math.max(idleMin, Math.floor(BP_VOTE_MS * 0.55)));
      scheduleTeamBotVotes(tm, idleMin, idleMax);
    }
  }

  await Promise.race([voteDonePromise, delayAbortable(BP_VOTE_MS, room)]);
  clearBpTimers();
  if (room.stopping) return null;

  // 统计两队投票结果（真人与同队玩家 Bot 共同计票）
  const teamSwapTarget = [-1, -1];
  for (let tm = 0; tm < 2; tm++) {
    const teamHumans = humanSlots.filter((s) => (s < 3 ? 0 : 1) === tm);
    if (teamHumans.length === 0) continue; // 纯 Bot 队交由 Bot 自己决定
    const voters = [...teamHumans, ...getAllyPlayerBotSlots(tm).filter((bs) => votes.has(bs))];
    const counts = new Map();
    for (const vs of voters) {
      const v = votes.has(vs) ? votes.get(vs) : -1;
      counts.set(v, (counts.get(v) || 0) + 1);
    }
    let bestTarget = -1;
    let bestCnt = 0;
    let tied = false;
    for (const [tg, cnt] of counts.entries()) {
      if (cnt > bestCnt) {
        bestCnt = cnt;
        bestTarget = tg;
        tied = false;
      } else if (cnt === bestCnt) {
        tied = true;
      }
    }
    teamSwapTarget[tm] = tied ? -1 : bestTarget;
  }

  // Bot 提交换装请求（若该队由真人投票且选中了某个特定席位，则只接受被选中席位的换装请求）
  await Promise.all(bots.map(async (b, s) => {
    if (!b) return;
    const ln = await b.readOutputLine(1500, '');
    const tm = s < 3 ? 0 : 1;
    const hasHumans = humanSlots.some((hs) => (hs < 3 ? 0 : 1) === tm);
    if (!hasHumans) {
      if (ln) await engine.request({ cmd: 'set_req_loadout', slot: s, line: ln });
    } else if (teamSwapTarget[tm] === s && ln) {
      await engine.request({ cmd: 'set_req_loadout', slot: s, line: ln });
    }
  }));

  // --- 阶段 2：被选中的真人执行换装（最多 10s）
  const humanSwappers = [];
  for (let tm = 0; tm < 2; tm++) {
    const tg = teamSwapTarget[tm];
    if (tg >= 0 && isRealPlayerSeat(room.seats[tg])) {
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
        const line = `${lo.body ?? 1} ${lo.main ?? 2} ${lo.sub ?? 0} ${lo.move ?? 0} ${lo.def ?? 0} ${lo.ult ?? 0}`;
        await engine.request({ cmd: 'set_req_loadout', slot, line });
        // 同步保存该玩家配装方便下局使用
        if (room.seats[slot]) room.seats[slot].loadout = lo;
        const pending = humanSwappers.filter((hs) => room.seats[hs]?.type === 'human' && !swappedDone.has(hs));
        if (pending.length === 0) swapDoneResolve?.();
      },
      onHumanLeft: () => {
        const pending = humanSwappers.filter((hs) => room.seats[hs]?.type === 'human' && !swappedDone.has(hs));
        if (pending.length === 0) swapDoneResolve?.();
      },
    };

    broadcastToRoom(room, {
      type: 'bp_swap_start',
      timeoutMs: BP_SWAP_MS,
      swapSlots: humanSwappers,
      teamSwapTarget,
      initLoadouts,
    });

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
  broadcastLobby();
  broadcastRoom(room);

  const engine = new EngineProc(ENGINE_BIN);
  room.engine = engine;
  room.bots = new Array(6).fill(null);
  room.humanInputs = Array.from({ length: 6 }, () => ({
    moving: false, moveDir: 0, aimValid: false, aimDir: 0, pending: [],
  }));
  const playerBotCount = room.seats.filter((seat) => seat?.playerBot).length;
  const hadRealPlayers = room.seats.some(isRealPlayerSeat);

  let matchCompletedNormally = false;
  let finalScoreA = 0;
  let finalScoreB = 0;
  let finalLoadouts = null;
  let finalStatLines = [];
  let finalDigest = '';

  try {
    let humanMask = 0;
    const names = [];
    for (let s = 0; s < 6; s++) {
      const seat = room.seats[s];
      names.push(seat ? seat.name.replace(/[\r\n|]/g, '_') : `Empty${s + 1}`);
      if (isRealPlayerSeat(seat)) humanMask |= (1 << s);
    }

    const seed = Math.floor(Math.random() * 1000000) + 1;
    const steps = room.steps || MATCH_STEPS;
    const createCmd = { cmd: 'create', mapId: room.mapId, seed: String(seed), steps, humanMask, names };
    if (room.series?.active && room.series.lastRoundResult) {
      createCmd.seriesHistory = buildNextSeriesHistory(
        room.series.lastRoundResult,
        Math.max(1, (room.series.gameIndex || 1) - 1),
        true,
      );
    }
    await engine.request(createCmd);
    if (room.stopping) return;

    // 启动原生沙箱 Bot
    for (let s = 0; s < 6; s++) {
      const seat = room.seats[s];
      if (seat?.type === 'bot' || seat?.playerBot) {
        const binPath = seat.playerBot?.binaryPath ?? db.resolveBotBinary(seat.botId);
        if (!binPath) throw new Error(`Bot "${seat.name}" 原生程序不可用`);
        const bot = new SandboxBot(binPath, { nice: 5, maxTimeouts: 35 });
        room.bots[s] = bot;
        const hdr = await engine.request({ cmd: 'init_header', slot: s });
        bot.pushInput(hdr.text);
      }
    }

    // 收集初始配装
    for (let s = 0; s < 6; s++) {
      const seat = room.seats[s];
      if (isRealPlayerSeat(seat)) {
        const lo = seat.loadout || {};
        await engine.request({
          cmd: 'set_init_loadout',
          slot: s,
          line: `${lo.body ?? 1} ${lo.main ?? 2} ${lo.sub ?? 0} ${lo.move ?? 0} ${lo.def ?? 0} ${lo.ult ?? 0}`,
        });
      } else if (room.bots[s]) {
        const ln = await room.bots[s].readOutputLine(2500, '');
        if (ln) await engine.request({ cmd: 'set_init_loadout', slot: s, line: ln });
      }
    }

    const initLoResp = await engine.request({ cmd: 'get_init_loadouts' });
    const draftRes = await runBpPhase(room, engine, room.bots, initLoResp.loadouts);
    if (!draftRes || room.stopping) return;
    if (Array.isArray(draftRes.finalLoadouts)) finalLoadouts = draftRes.finalLoadouts;

    for (let s = 0; s < 6; s++) {
      if (room.bots[s]) {
        const fl = await engine.request({ cmd: 'final_loadouts', slot: s });
        room.bots[s].pushInput(fl.text);
      }
    }

    room.phase = 'playing';
    room.matchStartedAt = Date.now();
    logEvent('match_started', {
      round: room.series?.gameIndex ?? 1,
      seriesMode: room.seriesMode,
      humanCount: room.seats.filter(isRealPlayerSeat).length,
      botCount: countRoomBots(room),
      ...(playerBotCount && { playerBotCount }),
    }, room);
    broadcastLobby();
    const baseStart = draftRes.start;
    const charIds = room.seats.map((s) => s?.charId || 'auto');
    for (let s = 0; s < 6; s++) {
      const seat = room.seats[s];
      if (seat?.type === 'human') {
        const conn = players.get(seat.connId);
        if (conn) {
          sendJson(conn.ws, {
            type: 'match_start',
            ...baseStart,
            teamNames: roomTeams(room),
            mapId: room.mapId,
            humanSlot: s,
            steps,
            charIds,
            series: room.series || null,
          });
        }
      }
    }

    const botSlots = [];
    for (let s = 0; s < 6; s++) if (room.bots[s]) botSlots.push(s);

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

      const botActions = {};
      if (botSlots.length > 0) {
        const obsResp = await engine.request({ cmd: 'bot_obs', slots: botSlots });
        for (const s of botSlots) {
          room.bots[s].pushInput(obsResp.obs[String(s)]);
        }
        await Promise.all(botSlots.map(async (s) => {
          botActions[String(s)] = await room.bots[s].readOutputLine(30, '0 0 0 0 0');
        }));
      }

      const humanInputs = {};
      for (let s = 0; s < 6; s++) {
        const seat = room.seats[s];
        if (!isRealPlayerSeat(seat)) continue;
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

      const fr = await engine.request({ cmd: 'step', botActions, humanInputs });
      finalScoreA = fr.scoreA;
      finalScoreB = fr.scoreB;

      if (hadRealPlayers) {
        const bin = encodeBinaryFrame(fr);
        for (const seat of room.seats) {
          if (isRealPlayerSeat(seat)) {
            const conn = players.get(seat.connId);
            if (conn?.ws.readyState === 1) conn.ws.send(bin);
          }
        }
      }

      if (fr.over) {
        matchCompletedNormally = true;
        finalStatLines = fr.statLines || [];
        finalDigest = fr.digest || '';
        break;
      }
    }

    if (!matchCompletedNormally && finalStatLines.length === 0) {
      try {
        const st = await engine.request({ cmd: 'stats' });
        finalStatLines = st.statLines || [];
        finalScoreA = st.scoreA ?? finalScoreA;
        finalScoreB = st.scoreB ?? finalScoreB;
        finalDigest = st.digest || '';
      } catch (_) {}
    }
  } finally {
    if (room.phase === 'playing') {
      logEvent('match_ended', {
        round: room.series?.gameIndex ?? 1,
        completed: matchCompletedNormally,
        scoreA: finalScoreA,
        scoreB: finalScoreB,
      }, room);
    }
    for (const bot of room.bots) {
      try { bot?.close(); } catch (_) {}
    }
    engine.close();
    room.engine = null;
    room.bots = [];
    room.bpState = null;

    // 计算真人联机 ELO 变动（仅正常打完时结算；Bot ELO 全程只读不受影响）
    // 规则：6 名真人 -> 计入真人对战 (PvP) ELO；一方至少1真人对阵3名AI -> 计入人机对战 (PvE) ELO；其余混合局不计 ELO
    const ratingDeltas = {};
    if (matchCompletedNormally) {
      const winnerTeam = finalScoreA > finalScoreB ? 'A' : (finalScoreB > finalScoreA ? 'B' : 'draw');
      const countSide = (startSlot) => {
        let humans = 0, bots = 0;
        for (let i = 0; i < 3; i++) {
          const s = room.seats[startSlot + i];
          if (s?.type === 'human') humans++;
          else if (s?.type === 'bot') bots++;
        }
        return { humans, bots };
      };
      const sideA = countSide(0);
      const sideB = countSide(3);
      const isPurePvP = sideA.humans === 3 && sideB.humans === 3;
      const isPurePvE = (sideA.humans >= 1 && sideA.bots + sideA.humans === 3 && sideB.bots === 3) ||
                        (sideB.humans >= 1 && sideB.bots + sideB.humans === 3 && sideA.bots === 3);
      const eloMode = isPurePvP ? 'pvp' : (isPurePvE ? 'pve' : null);

      const teamAvg = (startSlot, mode) => {
        let sumElo = 0, sumRd = 0;
        for (let i = 0; i < 3; i++) {
          const seat = room.seats[startSlot + i];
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
        return { elo: sumElo / 3, rd: sumRd / 3 };
      };

      if (eloMode) {
        const avgA = teamAvg(0, eloMode);
        const avgB = teamAvg(3, eloMode);
        for (let s = 0; s < 6; s++) {
          const seat = room.seats[s];
          if (seat?.type !== 'human' || !seat.playerId) continue;
          const pl = db.players.get(seat.playerId);
          if (!pl) continue;
          db.ensurePlayerFields(pl);
          const inA = s < 3;
          const opp = inA ? avgB : avgA;
          const score = winnerTeam === 'draw' ? 0.5 : ((inA && winnerTeam === 'A') || (!inA && winnerTeam === 'B') ? 1 : 0);

          if (eloMode === 'pvp') {
            const oldElo = Math.round(pl.pvpElo ?? DEFAULT_ELO);
            const upd = updateGlicko2({ elo: pl.pvpElo, rd: pl.pvpRd, vol: pl.pvpVol }, [{ elo: opp.elo, rd: opp.rd, score }]);
            pl.pvpElo = upd.elo;
            pl.pvpRd = upd.rd;
            pl.pvpVol = upd.vol;
            pl.pvpGames++;
            if (score === 1) pl.pvpWins++; else if (score === 0) pl.pvpLosses++; else pl.pvpDraws++;
            pl.elo = pl.pvpElo;
            pl.rd = pl.pvpRd;
            pl.vol = pl.pvpVol;
            seat.elo = Math.round(pl.pvpElo);
            ratingDeltas[s] = { mode: 'pvp', before: oldElo, after: Math.round(pl.pvpElo), delta: Math.round(pl.pvpElo) - oldElo };
          } else {
            const oldElo = Math.round(pl.pveElo ?? DEFAULT_ELO);
            const upd = updateGlicko2({ elo: pl.pveElo, rd: pl.pveRd, vol: pl.pveVol }, [{ elo: opp.elo, rd: opp.rd, score }]);
            pl.pveElo = upd.elo;
            pl.pveRd = upd.rd;
            pl.pveVol = upd.vol;
            pl.pveGames++;
            if (score === 1) pl.pveWins++; else if (score === 0) pl.pveLosses++; else pl.pveDraws++;
            ratingDeltas[s] = { mode: 'pve', before: oldElo, after: Math.round(pl.pveElo), delta: Math.round(pl.pveElo) - oldElo };
          }
          pl.updatedAt = Date.now();
        }
        refreshRoomHumanElos(room);
      }

      if (hadRealPlayers || eloMode) {
        db.humanMatches.push({
          t: Date.now(),
          mode: eloMode || 'casual',
          scoreA: finalScoreA,
          scoreB: finalScoreB,
          winner: winnerTeam,
          seats: room.seats.map((s) => s ? `${s.type}:${s.name}` : 'empty'),
        });
        db.scheduleSave();
      }

      // 更新 BO3 系列赛胜场与上局记录（供下一局换边传入 SeriesHistory）
      if (room.series?.active) {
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

    const seriesEnded = !matchCompletedNormally || !room.series?.active ||
      room.series.winsX >= 2 || room.series.winsY >= 2 || room.series.gameIndex >= 3;
    const totalHumans = room.seats.filter(isRealPlayerSeat).length;

    for (let s = 0; s < 6; s++) {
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
            normal: matchCompletedNormally,
            scoreA: finalScoreA,
            scoreB: finalScoreB,
            digest: finalDigest,
            statLines: finalStatLines,
            ratingDelta: ratingDeltas[s] || null,
            player: plObj,
            series: room.series ? {
              ...room.series,
              seriesOver: seriesEnded,
              nextGameInMs: seriesEnded ? 0 : SERIES_GAP_MS,
              readyCount: 0,
              totalHumans,
            } : null,
          });
        }
      }
    }

    touchRoom(room);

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
      restorePveSideOrder(room);
      refreshRoomHumanElos(room);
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
  // BO3 连续进行：保持占用负载，换边并在统计界面停留最多 10 秒（全员点击即刻开始）
  const nextSeats = [
    room.seats[3], room.seats[4], room.seats[5],
    room.seats[0], room.seats[1], room.seats[2],
  ];
  room.seats = nextSeats;
  room.teamNames.reverse();
  for (let s = 0; s < 6; s++) {
    if (room.seats[s]?.playerBot) {
      room.seats[s].loadout = getPlayerBotLoadout(room.seats[s].playerBot, s);
    }
  }
  room.series.gameIndex += 1;
  room.inGame = true;
  room.phase = 'series_gap';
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

  if (countRoomBots(room) > MAX_BOTS_PER_ROOM) {
    broadcastToRoom(room, { type: 'error', message: `单房间最多允许 ${MAX_BOTS_PER_ROOM} 个 AI Bot。` });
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
  const origin = ALLOWED_ORIGIN === '*' ? (req.headers.origin || '*') : ALLOWED_ORIGIN;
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
      player.updatedAt = Date.now();
      db.scheduleSave();
      writeJson(req, res, 200, { ok: true, player: db.publicPlayer(player) });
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
      const token = extractToken(req);
      const player = token ? db.findPlayerByToken(token) : null;
      const myBots = player ? db.getOwnedBots(player.id).map((b) => db.publicBot(b)) : [];
      writeJson(req, res, 200, {
        ok: true,
        bots: db.getBotLeaderboard(),
        myBots,
        myPending: myBots.filter((b) => b.status !== 'ready'),
        botLimit: USER_BOT_LIMIT,
        queueDepth: compilerQueue.depth,
      });
      return;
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
      const origin = ALLOWED_ORIGIN === '*' ? (req.headers.origin || '*') : ALLOWED_ORIGIN;
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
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
  if (ALLOWED_ORIGIN !== '*' && req.headers.origin && req.headers.origin !== ALLOWED_ORIGIN) {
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
  ws?.on('pong', () => { conn.alive = true; });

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
    if (msg.type === 'hello') {
      const previousPlayerId = conn.playerId;
      let player = msg.token ? db.findPlayerByToken(msg.token) : null;
      let issuedToken = msg.token || null;
      if (!player) {
        const created = db.createPlayer({ name: msg.profile?.name, charId: msg.profile?.charId });
        player = created.player;
        issuedToken = created.token;
      } else if (msg.profile) {
        if (typeof msg.profile.name === 'string' && msg.profile.name.trim()) {
          player.name = msg.profile.name.trim().slice(0, 16);
        }
        if (typeof msg.profile.charId === 'string') {
          player.charId = msg.profile.charId.slice(0, 40) || 'auto';
        }
        db.scheduleSave();
      }
      conn.playerId = player.id;
      conn.name = player.name;
      conn.charId = player.charId;
      if (conn.playerId !== previousPlayerId) {
        logEvent('player_connected', { connId: cid, playerId: conn.playerId, playerName: conn.name });
      }
      if (!DEBUG_ALLOW_MULTI && conn.playerId) {
        for (const other of Array.from(players.values())) {
          if (other.id !== cid && other.playerId === conn.playerId) {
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
        token: issuedToken,
        player: db.publicPlayer(player),
      });
      return;
    }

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
      const presetInput = msg.preset || (msg.mode === 'pvp6' ? 'pvp6' : 'coop3v3');
      const roomMode = normalizeRoomMode(msg.roomMode, presetInput);
      const preset = roomMode === 'pvp' ? 'pvp6' : (presetInput === 'coop_2v3_1bot' ? 'coop_2v3_1bot' : 'coop3v3');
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
        loadout: playerBot ? getPlayerBotLoadout(playerBot, 0) : normalizeLoadout(prof.loadout),
        ready: true,
        unreadyDeadline: 0,
        teamTag: 'X',
      };

      const room = {
        id: rid,
        name: String(msg.name || `房间 #${rid}`).trim().slice(0, 20) || `房间 #${rid}`,
        roomMode,
        mapId: validMap(msg.mapId) ? msg.mapId : 'default',
        teamNames: [teamName(msg.teamName), ''],
        seriesMode: msg.seriesMode === 'bo3' ? 'bo3' : 'bo1',
        enableBp: msg.enableBp !== false,
        steps: normalizeMatchSteps(msg.steps),
        hostConnId: cid,
        ...(playerBot && { playerBotRoom: true, playerBotPractice: msg.practice === true }),
        inGame: false,
        phase: 'lobby',
        stopping: false,
        seats,
        chatHistory: [],
        series: null,
        seriesTimer: null,
        lastActivityAt: Date.now(),
        lastMatchEndedAt: 0,
        lastMatchHadReal: false,
        idleWarnSentAt: 0,
      };
      if (!applyRoomPreset(room, preset, msg.botId || 'baseline', roomMode === 'pve' && msg.wholeTeam === true)) {
        return sendJson(ws, { type: 'error', message: '请勾选整队参加并选择可用的完整队伍。' });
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
      const emptyIdx = room.seats.findIndex((s, i) => !s && !locked(room.seats, i, room.roomMode));
      if (emptyIdx < 0) {
        sendJson(ws, {
          type: 'error',
          message: room.roomMode === 'pve'
            ? '蓝方真人席位已满，对战 AI 房间的红方仅限 AI。'
            : '没有可加入的席位，房间已满。',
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
        loadout: playerBot ? getPlayerBotLoadout(playerBot, emptyIdx) : normalizeLoadout(prof.loadout),
        ready: false,
        unreadyDeadline: 0,
        teamTag: emptyIdx < 3 ? 'X' : 'Y',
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
      broadcastRoom(room);
      return;
    }

    if (msg.type === 'select_seat' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      const target = Number(msg.slot);
      if (!Number.isInteger(target) || target < 0 || target >= 6) return;
      if (locked(room.seats, target, room.roomMode)) {
        return sendJson(ws, {
          type: 'error',
          message: room.roomMode === 'pve' && target >= 3 ? '对战 AI 房间的红方仅限 AI。' : '日冕、月蚀仅可作为对手。',
        });
      }
      if (room.seats[target] === null) {
        const seat = room.seats[mySlot];
        seat.teamTag = target < 3 ? 'X' : 'Y';
        if (seat.playerBot) seat.loadout = getPlayerBotLoadout(seat.playerBot, target);
        room.seats[target] = seat;
        room.seats[mySlot] = null;
        broadcastLobby();
        touchRoom(room);
        syncAutoKickTimers(room);
        broadcastRoom(room);
      }
    } else if (msg.type === 'set_seat_bot' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      if (room.hostConnId !== cid) return;
      const target = Number(msg.slot);
      if (!Number.isInteger(target) || target < 0 || target >= 6) return;
      if (room.seats[target]?.type === 'human') return;

      if (teamOnly(msg.botId) || (msg.botId && teamOnly(room.seats[target]?.botId))) {
        return sendJson(ws, { type: 'error', message: '团队赛队伍和月蚀只能整队参加。' });
      }
      if (!msg.botId) {
        if (teamOnly(room.seats[target]?.botId)) room.seats.fill(null, target < 3 ? 0 : 3, target < 3 ? 3 : 6);
        else room.seats[target] = null;
      } else {
        const currentBots = countRoomBots(room) - (room.seats[target]?.type === 'bot' ? 1 : 0);
        if (currentBots + 1 > MAX_BOTS_PER_ROOM) {
          sendJson(ws, { type: 'error', message: `单房间最多只能配置 ${MAX_BOTS_PER_ROOM} 个 AI Bot（若需单人打 5 AI 请使用“离线游玩”）。` });
          return;
        }
        if (guest(msg.botId) && (room.roomMode !== 'pve' || target < 3)) {
          return sendJson(ws, { type: 'error', message: '日冕、月蚀仅可在对战 AI 模式的红方使用。' });
        }
        const botSeat = makeBotSeat(String(msg.botId), target < 3 ? 'X' : 'Y');
        if (!botSeat) {
          sendJson(ws, { type: 'error', message: '所选 AI 不可用或尚未完成定级。' });
          return;
        }
        room.seats[target] = botSeat;
      }
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'set_lineup' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      if (room.hostConnId !== cid) return;
      if (room.roomMode !== 'pve') {
        return sendJson(ws, { type: 'error', message: '整队参加仅在对战 AI 模式下可用。' });
      }
      const start = 3;
      const lineup = buildLineup(room, start, msg.botId);
      if (!lineup || side(room.seats, 0).filter(s => s?.type === 'bot').length + 3 > MAX_BOTS_PER_ROOM) {
        return sendJson(ws, { type: 'error', message: '整队需要红方三席均无玩家，且房间 AI 不超过上限。' });
      }
      room.seats.splice(start, 3, ...lineup);
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'apply_preset' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      if (room.hostConnId !== cid) return;
      if (msg.preset !== 'pvp6' && room.roomMode !== 'pve') {
        return sendJson(ws, { type: 'error', message: '请先切换到对战 AI 模式再应用人机预设。' });
      }
      if (!applyRoomPreset(room, msg.preset, msg.botId || 'baseline', msg.wholeTeam === true)) {
        return sendJson(ws, { type: 'error', message: '请勾选整队参加，并确认红方三席均无玩家。' });
      }
      touchRoom(room);
      syncAutoKickTimers(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'set_team_name' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      room.teamNames[Math.floor(mySlot / 3)] = teamName(msg.name);
      touchRoom(room);
      broadcastRoom(room);
      broadcastLobby();
    } else if (msg.type === 'set_room_options' && !room.inGame && room.phase === 'lobby' && !room.series?.active) {
      if (room.hostConnId !== cid) return;
      if ((msg.roomMode === 'pve' || msg.roomMode === 'pvp') && msg.roomMode !== room.roomMode) {
        if (msg.roomMode === 'pve') {
          if (side(room.seats, 3).some(s => s?.type === 'human')) {
            return sendJson(ws, { type: 'error', message: '切换到对战 AI 模式需要红方没有真人玩家。' });
          }
          room.roomMode = 'pve';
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
      if (validMap(msg.mapId)) room.mapId = msg.mapId;
      if (msg.seriesMode === 'bo1' || msg.seriesMode === 'bo3') room.seriesMode = msg.seriesMode;
      if (typeof msg.enableBp === 'boolean') room.enableBp = msg.enableBp;
      if (msg.steps !== undefined) room.steps = normalizeMatchSteps(msg.steps);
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
        if (prof.loadout) seat.loadout = prof.loadout;
      }
      touchRoom(room);
      broadcastRoom(room);
    } else if (msg.type === 'toggle_ready' && !room.inGame && room.phase === 'lobby') {
      if (msg.profile) {
        room.seats[mySlot].charId = msg.profile.charId || room.seats[mySlot].charId;
        room.seats[mySlot].loadout = msg.profile.loadout || room.seats[mySlot].loadout;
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
      if (room.seats.some((s) => s === null)) {
        sendJson(ws, { type: 'error', message: '还有空余席位，请等待玩家加入或由房主添置 AI（最多 4 个 Bot）后再开始！' });
        return;
      }
      if (room.roomMode === 'pve') {
        if (!side(room.seats, 3).every((s) => s?.type === 'bot') || !side(room.seats, 0).some((s) => s?.type === 'human')) {
          sendJson(ws, { type: 'error', message: '对战 AI 模式要求红方三席全部为 AI，且蓝方至少有 1 名真人。' });
          return;
        }
      } else {
        if (!side(room.seats, 0).some((s) => s?.type === 'human') || !side(room.seats, 3).some((s) => s?.type === 'human')) {
          sendJson(ws, { type: 'error', message: '真人对战模式要求蓝红两队各自至少有 1 名真人玩家。' });
          return;
        }
        if (room.seats.some((s) => s?.type === 'bot' && guest(s.botId))) {
          sendJson(ws, { type: 'error', message: '真人对战模式不可使用日冕或月蚀。' });
          return;
        }
      }
      const unready = room.seats.filter((s) => s?.type === 'human' && s.connId !== room.hostConnId && !s.ready);
      if (unready.length > 0) {
        sendJson(ws, { type: 'error', message: `还有 ${unready.length} 名玩家未准备：${unready.map((s) => s.name).join('、')}，请等待全员准备后再开始！` });
        return;
      }
      touchRoom(room);
      for (let s = 0; s < 6; s++) {
        if (room.seats[s]) room.seats[s].teamTag = s < 3 ? 'X' : 'Y';
      }
      room.series = room.seriesMode === 'bo3'
        ? { active: true, bestOf: 3, gameIndex: 1, winsX: 0, winsY: 0 }
        : null;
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
      restorePveSideOrder(room);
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
      room.bpState.onVote(mySlot, Number(msg.targetSlot));
    } else if (msg.type === 'bp_swap' && room.inGame && room.bpState?.stage === 'swap') {
      room.bpState.onSwap(mySlot, msg.loadout || {});
    } else if (msg.type === 'input' && !playerBot && room.inGame && room.phase === 'playing' && room.humanInputs) {
      const d = msg.data || {};
      const hi = room.humanInputs[mySlot];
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
    removePlayerFromRoom(conn, 'disconnect');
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
  }
});
