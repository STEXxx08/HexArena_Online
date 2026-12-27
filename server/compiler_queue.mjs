// server/compiler_queue.mjs —— 串行沙箱编译、冒烟校验、Glicko-2 快速定级与低负载动态校准

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  botSupportsMode, defaultBotForMode, defaultMapForMode, evalPayloadTwoHalf, modeDefaultSteps, normalizeMode,
} from '../docs/stage/roster.mjs';
import { isBotEvaluating, sourceHasTurretHint } from './db.mjs';
import { buildNextSeriesHistory, runHeadlessBotMatch } from './engine_proc.mjs';
import { SandboxBot } from './sandbox_bot.mjs';
import {
  CALIBRATION_MIN_GAMES,
  CALIBRATION_TARGET_RD,
  DEFAULT_ELO,
  DEFAULT_RD,
  DEFAULT_VOL,
  computeCalibrationPriority,
  crownPairwiseResults,
  globalBradleyTerryRefit,
  pickNextPlacementOpponent,
  shouldSkipProactiveCalibration,
  updateGlicko2,
} from './rating.mjs';
import { checkCppSource } from './source_check.mjs';

const TURRET_PROBE_PAYLOAD = [
  'HEXARENA_TURRET 1',
  '0 0 0 0 0',
  '10 18000 0 0 12000 0 200',
  '1 12000 0 6000 0 1 0 0 0 0 0',
  '0 0 0 0 0 1 0 0 0 0 0',
  '0 0 0 0 0 1 0 0 0 0 0',
  '0 0 0 0 0 1 0 0 0 0 0',
  '0 0 0 0 0 1 0 0 0 0 0',
  '',
].join('\n');

export async function probeTurretBinary(binaryPath, timeoutMs = 1500) {
  if (!binaryPath || !fs.existsSync(binaryPath)) return { ok: false, error: '可执行文件不存在' };
  const bot = new SandboxBot(binaryPath, { nice: 5, maxTimeouts: 2 });
  try {
    bot.pushInput(TURRET_PROBE_PAYLOAD);
    const line = await bot.readOutputLine(timeoutMs, '');
    const trimmed = String(line || '').trim();
    if (!/^-?\d+$/.test(trimmed)) {
      return { ok: false, error: trimmed ? `炮台协议输出格式无效：${trimmed.slice(0, 40)}` : '程序未响应 HEXARENA_TURRET 1 炮台协议' };
    }
    const val = Number.parseInt(trimmed, 10);
    if (val !== -1 && (val < 0 || val >= 360000)) {
      return { ok: false, error: `炮台输出角度越界：${val}（需为 -1 或 0..359999）` };
    }
    return { ok: true, angle: val };
  } catch (err) {
    return { ok: false, error: err?.message || '炮台协议冒烟检测异常' };
  } finally {
    bot.close();
  }
}

const UPDATE_CHECK_GAMES = 2;
const UPDATE_CHECK_STEPS = 600;
const UPDATE_CHECK_RD = 185;

const COMPAT_STDCPP_H = `#pragma once
#include <algorithm>
#include <array>
#include <bitset>
#include <cassert>
#include <cctype>
#include <cerrno>
#include <cfloat>
#include <chrono>
#include <climits>
#include <cmath>
#include <complex>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <functional>
#include <iomanip>
#include <iostream>
#include <iterator>
#include <limits>
#include <list>
#include <map>
#include <memory>
#include <numeric>
#include <optional>
#include <queue>
#include <random>
#include <set>
#include <sstream>
#include <stack>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <variant>
#include <vector>
`;

const BOT_PRE_JS = `
Module._inQueue = [];
Module._inWaiter = null;
Module._inBuf = new Uint8Array(0);
Module._inPos = 0;
Module._outAcc = "";
Module._outQueue = [];
Module._outWaiter = null;
Module._eof = false;
Module.pushInput = function(text) {
  if (Module._eof) return;
  Module._inQueue.push(new TextEncoder().encode(text));
  if (Module._inWaiter) { const fn = Module._inWaiter; Module._inWaiter = null; fn(); }
};
Module.closeInput = function() {
  Module._eof = true;
  if (Module._inWaiter) { const fn = Module._inWaiter; Module._inWaiter = null; fn(); }
};
Module.readOutputLine = function() {
  if (Module._outQueue.length > 0) return Promise.resolve(Module._outQueue.shift());
  return new Promise((resolve) => { Module._outWaiter = resolve; });
};
Module._emitStdoutBytes = function(chunkStr) {
  Module._outAcc += chunkStr;
  let idx;
  while ((idx = Module._outAcc.indexOf('\\n')) !== -1) {
    const line = Module._outAcc.slice(0, idx).replace(/\\r$/, '');
    Module._outAcc = Module._outAcc.slice(idx + 1);
    if (Module._outWaiter) { const fn = Module._outWaiter; Module._outWaiter = null; fn(line); }
    else Module._outQueue.push(line);
  }
};
Module._awaitNextChunk = function() {
  if (Module._inPos < Module._inBuf.length) return Promise.resolve(true);
  if (Module._inQueue.length > 0) { Module._inBuf = Module._inQueue.shift(); Module._inPos = 0; return Promise.resolve(true); }
  if (Module._eof) return Promise.resolve(false);
  return new Promise((resolve) => {
    Module._inWaiter = () => {
      if (Module._inQueue.length > 0) { Module._inBuf = Module._inQueue.shift(); Module._inPos = 0; resolve(true); }
      else resolve(false);
    };
  });
};
`;

const BOT_JS_LIB = `
mergeInto(LibraryManager.library, {
  fd_read__async: true,
  fd_read: function(fd, iov, iovcnt, pnum) {
    if (fd !== 0) return 8;
    return Asyncify.handleAsync(async () => {
      const hasData = await Module._awaitNextChunk();
      if (!hasData) { HEAPU32[pnum >> 2] = 0; return 0; }
      let total = 0;
      for (let i = 0; i < iovcnt; i++) {
        const ptr = HEAPU32[(iov + i * 8) >> 2];
        const len = HEAPU32[(iov + i * 8 + 4) >> 2];
        const avail = Module._inBuf.length - Module._inPos;
        if (avail <= 0) break;
        const take = Math.min(len, avail);
        HEAPU8.set(Module._inBuf.subarray(Module._inPos, Module._inPos + take), ptr);
        Module._inPos += take;
        total += take;
        if (Module._inPos >= Module._inBuf.length) break;
      }
      HEAPU32[pnum >> 2] = total;
      return 0;
    });
  },
  fd_write: function(fd, iov, iovcnt, pnum) {
    let total = 0;
    const dec = new TextDecoder();
    let text = "";
    for (let i = 0; i < iovcnt; i++) {
      const ptr = HEAPU32[(iov + i * 8) >> 2];
      const len = HEAPU32[(iov + i * 8 + 4) >> 2];
      if (len > 0) { text += dec.decode(HEAPU8.subarray(ptr, ptr + len)); total += len; }
    }
    if (fd === 1 && text.length > 0) Module._emitStdoutBytes(text);
    HEAPU32[pnum >> 2] = total;
    return 0;
  }
});
`;

function findExe(candidates) {
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
    const w = spawnSync(process.platform === 'win32' ? 'where' : 'which', [c], { encoding: 'utf8' });
    if (w.status === 0 && w.stdout.trim()) {
      return w.stdout.trim().split(/\r?\n/)[0];
    }
  }
  return null;
}

function runSubprocess(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    let killed = false;
    child.stdout.on('data', (d) => { if (out.length < 16384) out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { if (err.length < 16384) err += d.toString('utf8'); });
    const tm = setTimeout(() => {
      killed = true;
      try { child.kill('SIGKILL'); } catch (_) {}
    }, opts.timeoutMs || 60000);
    child.on('exit', (code) => {
      clearTimeout(tm);
      resolve({ code, stdout: out, stderr: err, timedOut: killed });
    });
    child.on('error', (e) => {
      clearTimeout(tm);
      resolve({ code: -1, stdout: out, stderr: e.message, timedOut: false });
    });
  });
}

function getBotRating({ elo = DEFAULT_ELO, rd = DEFAULT_RD, vol = DEFAULT_VOL,
  games = 0, wins = 0, losses = 0, draws = 0 } = {}) {
  return { elo, rd, vol, games, wins, losses, draws };
}

function recordBotResult(rating, opponent, score) {
  Object.assign(rating, updateGlicko2(rating, [{ elo: opponent.elo, rd: opponent.rd, score }]));
  rating.games++;
  if (score === 1) rating.wins++;
  else if (score === 0) rating.losses++;
  else rating.draws++;
}

function crownStandingsFromResult(result) {
  const hold = Array.isArray(result?.crownHold) ? result.crownHold : [0, 0, 0];
  return [
    { primary: result?.scoreA ?? 0, secondary: hold[0] ?? 0 },
    { primary: result?.scoreB ?? 0, secondary: hold[1] ?? 0 },
    { primary: result?.scoreC ?? 0, secondary: hold[2] ?? 0 },
  ];
}

function recordCrownTriadResults(ratings, standings) {
  const snap = ratings.map((r) => ({ elo: r.elo ?? DEFAULT_ELO, rd: r.rd ?? DEFAULT_RD }));
  const calcs = ratings.map((_, idx) => crownPairwiseResults(idx, standings, snap));
  for (let i = 0; i < ratings.length; i++) {
    Object.assign(ratings[i], updateGlicko2(ratings[i], calcs[i].results));
    ratings[i].games++;
    if (calcs[i].outcome === 'win') ratings[i].wins++;
    else if (calcs[i].outcome === 'loss') ratings[i].losses++;
    else ratings[i].draws++;
  }
  return calcs;
}

function buildCrownPairwiseMatchRecords(teamIds, standings, t) {
  const cmp = (a, b) => (a.primary !== b.primary ? (a.primary > b.primary ? 1 : -1) : (a.secondary !== b.secondary ? (a.secondary > b.secondary ? 1 : -1) : 0));
  const out = [];
  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j < 3; j++) {
      if (!teamIds[i] || !teamIds[j] || teamIds[i] === teamIds[j]) continue;
      const c = cmp(standings[i], standings[j]);
      out.push({
        t,
        mode: 'crown',
        botA: teamIds[i],
        botB: teamIds[j],
        scoreA: standings[i].primary,
        scoreB: standings[j].primary,
        winner: c > 0 ? 'A' : (c < 0 ? 'B' : 'draw'),
        weight: 0.5,
      });
    }
  }
  return out;
}

export class CompilerQueue {
  constructor({ db, devDir, engineBin, getActiveLoad, placementGames = 6, matchSteps = 3000, matchRunner = runHeadlessBotMatch }) {
    this.db = db;
    this.devDir = path.resolve(devDir);
    this.engineBin = path.resolve(engineBin);
    this.getActiveLoad = getActiveLoad;
    this.placementGames = placementGames;
    this.matchSteps = matchSteps;
    this.matchRunner = matchRunner;
    this.queue = [];
    this.activeJob = null;
    this.recentExtraMatches = [];
    this._nextExtraSeq = 1;
    this.gxx = findExe([
      process.env.CXX || 'g++',
      'g++',
      'clang++',
      'C:\\msys64\\ucrt64\\bin\\g++.exe',
      'C:\\msys64\\mingw64\\bin\\g++.exe',
    ]);
    this.emxx = findExe([process.env.EMXX || 'em++', 'em++', 'em++.bat']);
    this._idleTimer = null;
    for (const bot of db.bots.values()) {
      if (bot.tier !== 'user' || !isBotEvaluating(bot)) continue;
      const submission = bot.submission;
      if (submission?.srcPath && this.gxx && fs.existsSync(submission.srcPath)) {
        submission.status = 'queued';
        const total = submission.kind === 'update' ? UPDATE_CHECK_GAMES : this.placementGames;
        submission.progress = { stage: 'queued', done: 0, total };
        this.queue.push({ kind: 'submit', botId: bot.id });
      } else {
        const error = '服务器重启前评测未完成，请重新提交源码。';
        if (submission) Object.assign(submission, { status: 'failed', error });
        if (bot.status !== 'ready') Object.assign(bot, { status: 'failed', error });
      }
      db.scheduleSave();
    }
    this._kick();
  }

  get depth() {
    return this.queue.length + (this.activeJob ? 1 : 0);
  }

  async compileStandaloneTurret({ playerId, name = '自定义炮台', code }) {
    const probs = checkCppSource(code);
    if (probs.length > 0) {
      return { ok: false, error: probs.join('；') };
    }
    if (!this.gxx) {
      return { ok: false, error: '服务器未配置 C++ 编译器' };
    }
    const cleanName = String(name || '自定义炮台').trim().replace(/[^\w\u4e00-\u9fa5.\-_ ]/g, '').slice(0, 24).trim() || '自定义炮台';
    const root = path.join(this.db.dataDir, 'turrets', playerId);
    fs.mkdirSync(root, { recursive: true });
    const revisionDir = fs.mkdtempSync(path.join(root, 'rev-'));
    const srcPath = path.join(revisionDir, 'turret.cpp');
    const outBin = path.join(revisionDir, process.platform === 'win32' ? 'turret.exe' : 'turret');
    try {
      fs.writeFileSync(srcPath, code, 'utf8');
      const args = ['-std=c++17', '-O2', '-I', this.devDir];
      if (process.platform === 'win32') args.push('-static', '-Wl,--stack,67108864');
      args.push(srcPath, '-o', outBin);
      let cmd = this.gxx;
      let finalArgs = args;
      if (process.platform === 'linux') {
        cmd = 'nice';
        finalArgs = ['-n', '19', this.gxx, ...args];
      }
      const env = { ...process.env };
      env.PATH = path.dirname(this.gxx) + path.delimiter + (env.PATH || '');
      const compRes = await runSubprocess(cmd, finalArgs, { cwd: revisionDir, env, timeoutMs: 45000 });
      if (compRes.timedOut || compRes.code !== 0 || !fs.existsSync(outBin)) {
        try { fs.rmSync(revisionDir, { recursive: true, force: true }); } catch (_) {}
        return {
          ok: false,
          error: compRes.timedOut
            ? '炮台程序编译超时 (45s)'
            : `炮台程序编译失败：\n${(compRes.stderr || compRes.stdout).slice(-1200)}`,
        };
      }
      const probe = await probeTurretBinary(outBin, 2000);
      if (!probe.ok) {
        try { fs.rmSync(revisionDir, { recursive: true, force: true }); } catch (_) {}
        return {
          ok: false,
          error: `${probe.error}。请确认程序在读取首行 "HEXARENA_TURRET 1" 后调用 turret::run(...) 或按炮台协议输出 -1 / 0..359999。`,
        };
      }
      return {
        ok: true,
        turret: {
          name: cleanName,
          status: 'ready',
          error: '',
          binaryPath: outBin,
          srcPath,
          updatedAt: Date.now(),
        },
      };
    } catch (err) {
      try { fs.rmSync(revisionDir, { recursive: true, force: true }); } catch (_) {}
      return { ok: false, error: err?.message || '炮台编译失败' };
    }
  }

  enqueueSubmit({ botId, name, authorName, ownerId, code, mode = 'classic' }) {
    const gm = normalizeMode(mode);
    const probs = checkCppSource(code);
    if (probs.length > 0) {
      return { ok: false, error: probs.join('；') };
    }
    if (!this.gxx) {
      return { ok: false, error: '服务器未配置 C++ 编译器' };
    }

    const root = path.join(this.db.dataDir, 'bots', botId);
    fs.mkdirSync(root, { recursive: true });
    const revisionDir = fs.mkdtempSync(path.join(root, 'revision-'));
    const srcPath = path.join(revisionDir, 'bot.cpp');
    try {
      fs.writeFileSync(srcPath, code, 'utf8');
    } catch (err) {
      fs.rmSync(revisionDir, { recursive: true, force: true });
      throw err;
    }

    const existing = this.db.bots.get(botId);
    const kind = existing?.status === 'ready' ? 'update' : 'new';
    const total = kind === 'update' ? UPDATE_CHECK_GAMES : this.placementGames;
    const bot = existing || {
      id: botId,
      name,
      authorName: authorName || '匿名玩家',
      ownerId,
      tier: 'user',
      mode: gm,
      modes: [gm],
      status: 'queued',
      error: '',
      ...getBotRating(),
      hasNative: false,
      hasWasm: false,
      binaryPath: '',
      wasmJsPath: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const previousSubmission = existing?.submission;
    bot.submission = {
      kind, srcPath, authorName, status: 'queued',
      progress: { stage: 'queued', done: 0, total },
    };
    this.db.bots.set(botId, bot);
    if (!this.db.saveSync()) {
      if (existing) existing.submission = previousSubmission;
      else this.db.bots.delete(botId);
      try { fs.rmSync(revisionDir, { recursive: true, force: true }); } catch (_) {}
      return { ok: false, error: '无法保存程序提交，请稍后重试。' };
    }

    this.queue.push({ kind: 'submit', botId });
    this._kick();
    return { ok: true, bot: this.db.publicBot(bot) };
  }

  enqueueExtraMatch({ botId, opponentId = '', games = 2, rated = true, steps = this.matchSteps } = {}) {
    const cleanBotId = this.db.rankedId(String(botId || '').trim());
    const cleanOppId = this.db.rankedId(String(opponentId || '').trim());
    if (!cleanBotId) return { ok: false, error: '缺少选手 ID (botId)' };

    const bot = this.db.bots.get(cleanBotId);
    if (!bot || bot.status !== 'ready' || !this.db.resolveBotBinary(cleanBotId)) {
      return { ok: false, error: `选手 ${cleanBotId} 不存在或未就绪（缺少可执行文件）` };
    }

    let fixedOpp = null;
    if (cleanOppId) {
      if (cleanOppId === cleanBotId) {
        return { ok: false, error: '选手 ID 与对手 ID 不能相同' };
      }
      fixedOpp = this.db.bots.get(cleanOppId);
      if (!fixedOpp || fixedOpp.status !== 'ready' || !this.db.resolveBotBinary(cleanOppId)) {
        return { ok: false, error: `对手 ${cleanOppId} 不存在或未就绪（缺少可执行文件）` };
      }
    } else {
      const others = this._placementCandidates(this._botMode(bot)).filter((b) => b.id !== cleanBotId);
      if (others.length === 0) {
        return { ok: false, error: '没有可用的就绪对手参与自动匹配' };
      }
    }

    const totalGames = Math.max(1, Math.min(20, Math.floor(Number(games) || 2)));
    const matchSteps = Math.max(200, Math.min(7200, Math.floor(Number(steps) || this.matchSteps)));
    const isRated = rated !== false;
    const now = Date.now();
    const createdJobs = [];

    if (fixedOpp) {
      // 固定双方时整组作为连续换边系列赛执行（如 2 局 = 2 局换边系列赛，自动传递 SeriesHistory）
      const job = {
        id: `ex_${now}_${this._nextExtraSeq++}`,
        kind: 'extra',
        botId: cleanBotId,
        opponentId: fixedOpp.id,
        rated: isRated,
        steps: matchSteps,
        seriesGames: totalGames,
        roundIdx: 0,
        prevResult: null,
        yields: 0,
        createdAt: now,
      };
      this._insertExtraJob(job, false);
      createdJobs.push(this._serializeJob(job));
    } else {
      // 自动匹配时按 2 局换边系列赛拆分，每组重新按最新 ELO/二分探测选对手
      let remain = totalGames;
      while (remain > 0) {
        const chunk = Math.min(2, remain);
        remain -= chunk;
        const job = {
          id: `ex_${now}_${this._nextExtraSeq++}`,
          kind: 'extra',
          botId: cleanBotId,
          opponentId: null,
          rated: isRated,
          steps: matchSteps,
          seriesGames: chunk,
          roundIdx: 0,
          prevResult: null,
          yields: 0,
          createdAt: now,
        };
        this._insertExtraJob(job, false);
        createdJobs.push(this._serializeJob(job));
      }
    }

    const idleNow = this._isIdleForBackgroundMatch();
    this._kick();
    return {
      ok: true,
      jobs: createdJobs,
      mode: fixedOpp ? 'fixed' : 'auto',
      rated: isRated,
      totalGames,
      queueDepth: this.depth,
      willWaitForIdle: !idleNow,
    };
  }

  _insertExtraJob(job, front = false) {
    // 排在玩家提交(submit)之后，但在自动空闲校准(calibrate)之前
    let insertAt = this.queue.length;
    if (front) {
      const idx = this.queue.findIndex((j) => j.kind !== 'submit');
      insertAt = idx === -1 ? this.queue.length : idx;
    } else {
      const idx = this.queue.findIndex((j) => j.kind === 'calibrate');
      insertAt = idx === -1 ? this.queue.length : idx;
    }
    this.queue.splice(insertAt, 0, job);
  }

  _serializeJob(job) {
    if (!job) return null;
    return {
      id: job.id || null,
      kind: job.kind,
      botId: job.botId,
      opponentId: job.opponentId || null,
      rated: job.kind === 'extra' ? job.rated !== false : true,
      steps: job.steps || this.matchSteps,
      roundIdx: job.roundIdx ?? 0,
      seriesGames: job.seriesGames ?? (job.kind === 'calibrate' ? 2 : 1),
      yields: job.yields || 0,
      createdAt: job.createdAt || null,
    };
  }

  deleteBot(botId) {
    const bot = this.db.bots.get(botId);
    this.db.bots.delete(botId);
    if (!this.db.saveSync()) {
      this.db.bots.set(botId, bot);
      throw new Error('无法保存删除操作，请稍后重试。');
    }
    this.queue = this.queue.filter((job) => job.botId !== botId && job.opponentId !== botId);
    if (this.activeJob?.botId !== botId) this._removeBotFiles(botId);
  }

  _removeBotFiles(botId) {
    try { fs.rmSync(path.join(this.db.dataDir, 'bots', botId), { recursive: true, force: true }); } catch (_) {}
  }

  _isIdleForBackgroundMatch() {
    const load = this.getActiveLoad();
    if (load.activePlayers > 0 || load.activeBots > 0) return false;
    if (process.platform === 'linux') {
      const load1 = os.loadavg()[0] || 0;
      const freeMb = os.freemem() / (1024 * 1024);
      if (load1 > 1.5 || freeMb < 700) return false;
    }
    return true;
  }

  notifyIdle() {
    this._kick();
  }

  _findNextRunnableJobIndex() {
    const submitIdx = this.queue.findIndex((j) => j.kind === 'submit');
    if (submitIdx !== -1) return submitIdx;
    if (!this._isIdleForBackgroundMatch()) return -1;
    return this.queue.length > 0 ? 0 : -1;
  }

  _kick() {
    if (this.activeJob || this.queue.length === 0) return;
    const idx = this._findNextRunnableJobIndex();
    if (idx === -1) return;
    const [job] = this.queue.splice(idx, 1);
    this.activeJob = job;
    Promise.resolve()
      .then(() => this._processJob(job))
      .catch((err) => console.error('[Queue] 任务异常:', err))
      .finally(() => {
        if (!this.db.bots.has(job.botId)) this._removeBotFiles(job.botId);
        this.activeJob = null;
        this._kick();
      });
  }

  async _processJob(job) {
    if (job.kind === 'submit') {
      await this._processSubmit(job.botId);
    } else if (job.kind === 'calibrate' || job.kind === 'extra') {
      await this._processBackgroundMatch(job);
    }
  }

  async _processSubmit(botId) {
    const bot = this.db.bots.get(botId);
    if (!bot) return;

    const submission = bot.submission;
    const { srcPath } = submission;
    const total = submission.progress.total;
    const botDir = path.dirname(srcPath);
    const outBin = path.join(botDir, process.platform === 'win32' ? 'bot.exe' : 'bot');
    const wasDeleted = () => !this.db.bots.has(botId);
    const progress = (status, stage, done = 0) => {
      submission.status = status;
      submission.progress = { stage, done, total };
      this.db.scheduleSave();
    };

    try {
      // 1) 原生编译
      progress('compiling', 'compiling_native');

      const args = ['-std=c++17', '-O2', '-I', this.devDir];
      if (process.platform === 'win32') args.push('-static', '-Wl,--stack,67108864');
      args.push(srcPath, '-o', outBin);

      let cmd = this.gxx;
      let finalArgs = args;
      if (process.platform === 'linux') {
        cmd = 'nice';
        finalArgs = ['-n', '19', this.gxx, ...args];
      }
      const env = { ...process.env };
      env.PATH = path.dirname(this.gxx) + path.delimiter + (env.PATH || '');
      const compRes = await runSubprocess(cmd, finalArgs, { cwd: botDir, env, timeoutMs: 60000 });
      if (wasDeleted()) return;
      if (compRes.timedOut || compRes.code !== 0 || !fs.existsSync(outBin)) {
        throw new Error(
          compRes.timedOut
            ? '编译超时 (60s)'
            : `编译失败:\n${(compRes.stderr || compRes.stdout).slice(-1200)}`
        );
      }

      let hasTurretAi = false;
      try {
        const srcText = fs.readFileSync(srcPath, 'utf8');
        if (sourceHasTurretHint(srcText)) {
          const probe = await probeTurretBinary(outBin, 1500);
          hasTurretAi = probe.ok;
        }
      } catch (_) {}

      const updating = submission.kind === 'update';
      const evaluation = updating
        ? await this._checkUpdate(bot, outBin, progress, wasDeleted)
        : await this._placeNewBot(bot, outBin, total, progress, wasDeleted);
      if (wasDeleted()) return;

      const previousDir = bot.srcPath ? path.dirname(bot.srcPath) : '';
      if (updating) {
        submission.eloDelta = Math.round(evaluation.rating.elo) - Math.round(bot.elo ?? DEFAULT_ELO);
        bot.ratingSince = Date.now();
      } else {
        for (const [opp, result] of evaluation.opponentRatings) {
          if (this.db.bots.has(opp.id)) Object.assign(opp, result);
        }
        this.db.botMatches.push(...evaluation.matches);
        if (evaluation.matches.length) this.db.dirtyForRefit = true;
      }
      Object.assign(bot, evaluation.rating, {
        authorName: submission.authorName || bot.authorName,
        status: 'ready', error: '',
        hasNative: true, binaryPath: outBin, srcPath,
        hasWasm: false, wasmJsPath: '',
        hasTurretAi,
        updatedAt: Date.now(),
      });
      delete submission.srcPath;
      progress('ready', 'ready', evaluation.done);
      bot.progress = submission.progress;

      // 在线房间可能仍在启动旧版进程，空闲时才清理上一版的独立目录。
      const saved = this.db.saveSync();
      const load = this.getActiveLoad();
      if (saved && path.dirname(previousDir) === path.dirname(botDir) && path.basename(previousDir).startsWith('revision-') &&
          load.activePlayers === 0 && load.activeBots === 0) {
        try { fs.rmSync(previousDir, { recursive: true, force: true }); } catch (_) {}
      }

      // 4) 若服务器安装了 em++，后台补编浏览器单文件 .js（供玩家下载本地游玩）
      if (this.emxx) {
        await this._compileWasmOptional(bot, botDir, srcPath);
      }
    } catch (err) {
      if (wasDeleted()) return;
      if (submission.status === 'ready') throw err;
      submission.error = err?.message || String(err);
      if (bot.status !== 'ready') {
        bot.status = 'failed';
        bot.error = submission.error;
      }
      bot.updatedAt = Date.now();
      delete submission.srcPath;
      progress('failed', 'failed', submission.progress.done);
      if (this.db.saveSync()) {
        try { fs.rmSync(botDir, { recursive: true, force: true }); } catch (_) {}
      }
    }
  }

  _botMode(bot) {
    return normalizeMode(bot?.mode || bot?.modes?.[0] || 'classic');
  }

  _placementCandidates(mode = 'classic') {
    const gm = normalizeMode(mode);
    return Array.from(this.db.bots.values()).filter((bot) =>
      this.db.rankedId(bot.id) === bot.id &&
      botSupportsMode(bot, gm) &&
      this.db.resolveBotBinary(bot.id));
  }

  _pickCrownTriadOpponents(bot, candidates, playedIds, modeMatches, explicitOppId = null, explicitThirdId = null) {
    let opp1 = explicitOppId ? (this.db.bots.get(explicitOppId) || null) : null;
    if (!opp1 || opp1.id === bot.id) {
      const ref1 = pickNextPlacementOpponent(bot, candidates, playedIds, { matches: modeMatches });
      opp1 = ref1 ? (this.db.bots.get(ref1.id) || null) : null;
    }
    let opp2 = explicitThirdId ? (this.db.bots.get(explicitThirdId) || null) : null;
    if (!opp2 || opp2.id === bot.id || (opp1 && opp2.id === opp1.id)) {
      const cands2 = candidates.filter((c) => c.id !== bot.id && (!opp1 || c.id !== opp1.id));
      const played2 = new Set(playedIds);
      if (opp1) played2.add(opp1.id);
      const ref2 = pickNextPlacementOpponent(bot, cands2, played2, { matches: modeMatches });
      opp2 = ref2 ? (this.db.bots.get(ref2.id) || null) : null;
      if (!opp2 && cands2.length > 0) {
        opp2 = this.db.bots.get(cands2[0].id) || null;
      }
    }
    return [opp1, opp2];
  }

  _crownRotOrder(teamBots, teamBins, roundIdx) {
    const rot = ((roundIdx % 3) + 3) % 3;
    const order = [rot, (rot + 1) % 3, (rot + 2) % 3];
    return {
      order,
      bots: order.map((idx) => teamBots[idx]),
      bins: order.map((idx) => teamBins[idx]),
      botIndexInSeat: order.indexOf(0),
    };
  }

  _crownTriadPaths(seatBots, seatBins) {
    return seatBots.flatMap((b, i) => this.db.rankedPaths(b.id, seatBins[i], 2));
  }

  async _runPayloadFullGame({ botA, binA, botB, binB, mapId, seed, steps, seriesHistory, shouldAbort }) {
    // 上半场：A 攻（3 席）vs B 守（2 席 + 炮台）
    const h0 = await this.matchRunner({
      engineBin: this.engineBin,
      mode: 'payload',
      mapId,
      botPaths: [binA, binA, binA, binB, binB],
      botAPath: binA,
      botBPath: binB,
      botAName: botA.name,
      botBName: botB.name,
      seed,
      steps,
      seriesHistory,
      shouldAbort,
    });
    if (shouldAbort?.()) throw new Error('aborted_for_live_load');
    // 下半场：换边，B 攻（3 席）vs A 守（2 席 + 炮台）
    const h1 = await this.matchRunner({
      engineBin: this.engineBin,
      mode: 'payload',
      mapId,
      botPaths: [binB, binB, binB, binA, binA],
      botAPath: binB,
      botBPath: binA,
      botAName: botB.name,
      botBName: botA.name,
      seed,
      steps,
      seriesHistory: null,
      shouldAbort,
    });
    const ev = evalPayloadTwoHalf(
      { best: h0.cartBest ?? h0.cartProgress ?? 0, finished: h0.cartFinished ?? -1, defScore: h0.scoreB ?? 0 },
      { best: h1.cartBest ?? h1.cartProgress ?? 0, finished: h1.cartFinished ?? -1, defScore: h1.scoreB ?? 0 },
    );
    return {
      mode: 'payload',
      winner: ev.winner === 0 ? 'A' : (ev.winner === 1 ? 'B' : 'draw'),
      scoreA: ev.bestA,
      scoreB: ev.bestB,
      half0: h0,
      half1: h1,
      timeouts: (h0.timeouts || 0) + (h1.timeouts || 0),
      finalLoadouts: h1.finalLoadouts || h0.finalLoadouts || null,
    };
  }

  _matchPaths(bot, binary, opponent, otherBinary, asBlue, mode = 'classic') {
    const gm = normalizeMode(mode);
    if (gm === 'payload') {
      const a = asBlue ? [binary, binary, binary] : [otherBinary, otherBinary, otherBinary];
      const b = asBlue ? [otherBinary, otherBinary] : [binary, binary];
      return [...a, ...b];
    }
    if (!this.db.lineups?.has(bot.id) && !this.db.lineups?.has(opponent.id)) return undefined;
    const a = this.db.rankedPaths(bot.id, binary, 3);
    const b = this.db.rankedPaths(opponent.id, otherBinary, 3);
    return asBlue ? a.concat(b) : b.concat(a);
  }

  _scoreFromMatchResult(result, _mode, asBlue) {
    return result.winner === 'draw' ? 0.5 : Number(result.winner === (asBlue ? 'A' : 'B'));
  }

  async _checkUpdate(bot, outBin, progress, wasDeleted) {
    const mode = this._botMode(bot);
    const mapId = defaultMapForMode(mode);
    const rating = getBotRating(bot);
    const modeMatches = this.db.botMatches.filter((m) => normalizeMode(m.mode || 'classic') === mode);
    const candidates = this._placementCandidates(mode);
    const opponent = pickNextPlacementOpponent(bot, candidates, new Set(), {
      matches: modeMatches,
      forceClose: true,
    });
    if (!opponent) return { rating, done: 0 };

    let third = null;
    if (mode === 'crown') {
      const [, opp2] = this._pickCrownTriadOpponents(bot, candidates, new Set(), modeMatches, opponent.id);
      third = opp2;
      if (!third) return { rating, done: 0 };
    }

    const totalChecks = mode === 'crown' ? 3 : UPDATE_CHECK_GAMES;
    const seed = (Date.now() >>> 0) || 1;
    const checks = [];
    let doneGames = 0;
    let prevResult = null;
    for (let i = 0; i < totalChecks; i++) {
      progress('placing', 'placing', doneGames);
      const asBlue = i % 2 === 0;
      const seriesHistory = i > 0 ? buildNextSeriesHistory(prevResult, i, true) : null;
      const rSeed = ((seed ^ (i * 2654435761)) >>> 0) || (i + 1);
      const stepLimit = Math.min(this.matchSteps, UPDATE_CHECK_STEPS);
      try {
        if (mode === 'crown') {
          const thirdBin = this.db.resolveBotBinary(third.id);
          if (!thirdBin) break;
          const rot = this._crownRotOrder([bot, opponent, third], [outBin, opponent.binaryPath, thirdBin], i);
          const result = await this.matchRunner({
            engineBin: this.engineBin,
            mode,
            mapId,
            botPaths: this._crownTriadPaths(rot.bots, rot.bins),
            botAPath: rot.bins[0],
            botBPath: rot.bins[1],
            botAName: rot.bots[0].name,
            botBName: rot.bots[1].name,
            seed: rSeed,
            steps: stepLimit,
            seriesHistory,
            shouldAbort: () => wasDeleted() || !this.db.bots.has(opponent.id) || !this.db.bots.has(third.id),
          });
          if (wasDeleted() || !this.db.bots.has(opponent.id) || !this.db.bots.has(third.id) || result.timeouts >= 15) break;
          prevResult = result;
          const standings = crownStandingsFromResult(result);
          const seatRatings = rot.bots.map((b) => ({ elo: b.elo ?? DEFAULT_ELO, rd: b.rd ?? DEFAULT_RD }));
          const calc = crownPairwiseResults(rot.botIndexInSeat, standings, seatRatings);
          checks.push(...calc.results);
          doneGames++;
        } else if (mode === 'payload') {
          const result = await this._runPayloadFullGame({
            botA: asBlue ? bot : opponent,
            binA: asBlue ? outBin : opponent.binaryPath,
            botB: asBlue ? opponent : bot,
            binB: asBlue ? opponent.binaryPath : outBin,
            mapId,
            seed: rSeed,
            steps: Math.min(stepLimit, 2400),
            seriesHistory,
            shouldAbort: () => wasDeleted() || !this.db.bots.has(opponent.id),
          });
          if (wasDeleted() || !this.db.bots.has(opponent.id) || result.timeouts >= 15) break;
          prevResult = result;
          const score = this._scoreFromMatchResult(result, mode, asBlue);
          checks.push({ elo: opponent.elo, rd: opponent.rd, score });
          doneGames++;
        } else {
          const result = await this.matchRunner({
            engineBin: this.engineBin,
            mode,
            mapId,
            botPaths: this._matchPaths(bot, outBin, opponent, opponent.binaryPath, asBlue, mode),
            botAPath: asBlue ? outBin : opponent.binaryPath,
            botBPath: asBlue ? opponent.binaryPath : outBin,
            botAName: asBlue ? bot.name : opponent.name,
            botBName: asBlue ? opponent.name : bot.name,
            seed: rSeed,
            steps: stepLimit,
            seriesHistory,
            shouldAbort: () => wasDeleted() || !this.db.bots.has(opponent.id),
          });
          if (wasDeleted() || !this.db.bots.has(opponent.id) || result.timeouts >= 15) break;
          prevResult = result;
          const score = this._scoreFromMatchResult(result, mode, asBlue);
          checks.push({ elo: opponent.elo, rd: opponent.rd, score });
          doneGames++;
        }
      } catch (_) {
        break;
      }
    }

    if (doneGames === totalChecks && checks.length > 0) {
      // 只提高这次校验的灵敏度，保留正式战绩与记载的 RD，短局也不改变陪练的评分。
      const prior = { ...rating, rd: Math.max(rating.rd, UPDATE_CHECK_RD) };
      rating.elo = updateGlicko2(prior, checks).elo;
    }
    return { rating, done: doneGames };
  }

  async _placeNewBot(bot, outBin, total, progress, wasDeleted) {
    const mode = this._botMode(bot);
    const mapId = defaultMapForMode(mode);
    const anchorId = defaultBotForMode(mode);
    const defaultSteps = mode === 'payload' ? Math.min(this.matchSteps, 2400) : this.matchSteps;
    progress('testing', 'smoke_test');
    const smoke = await this.matchRunner({
      engineBin: this.engineBin,
      mode,
      mapId,
      botAPath: outBin,
      botBPath: this.db.resolveBotBinary(anchorId) || outBin,
      botAName: bot.name,
      botBName: anchorId,
      seed: 7,
      steps: 200,
      shouldAbort: wasDeleted,
    });
    if (wasDeleted()) return;
    if (smoke.timeouts >= 15) throw new Error(`冒烟测试超时次数过多 (${smoke.timeouts})`);

    const rating = getBotRating(bot);
    const opponentRatings = new Map();
    const matches = [];
    const played = new Set();
    let doneCount = 0;
    const modeHist = this.db.botMatches.filter((m) => normalizeMode(m.mode || 'classic') === mode);
    while (doneCount < total) {
      const groupSize = mode === 'crown' ? 3 : 2;
      const seriesLen = Math.min(groupSize, total - doneCount);
      const candidates = this._placementCandidates(mode).map((c) => {
        const sim = opponentRatings.get(c);
        return sim ? { ...c, ...sim } : c;
      });
      if (mode === 'crown') {
        const [opp1, opp2] = this._pickCrownTriadOpponents(
          { id: bot.id, ratingSince: bot.ratingSince || 0, ...rating },
          candidates,
          played,
          [...modeHist, ...matches],
        );
        if (!opp1 || !opp2) break;
        const bin1 = this.db.resolveBotBinary(opp1.id);
        const bin2 = this.db.resolveBotBinary(opp2.id);
        if (!bin1 || !bin2) break;
        played.add(opp1.id);
        played.add(opp2.id);

        let prevResult = null;
        const baseSeed = ((Date.now() ^ (doneCount * 2654435761)) >>> 0) || (doneCount + 1);
        for (let r = 0; r < seriesLen; r++) {
          progress('placing', 'placing', doneCount);
          const rot = this._crownRotOrder([bot, opp1, opp2], [outBin, bin1, bin2], r);
          const seriesHistory = r > 0 ? buildNextSeriesHistory(prevResult, r, true) : null;
          const seed = ((baseSeed ^ (r * 9973)) >>> 0) || (r + 1);
          const result = await this.matchRunner({
            engineBin: this.engineBin,
            mode,
            mapId,
            botPaths: this._crownTriadPaths(rot.bots, rot.bins),
            botAPath: rot.bins[0],
            botBPath: rot.bins[1],
            botAName: rot.bots[0].name,
            botBName: rot.bots[1].name,
            seed,
            steps: defaultSteps,
            seriesHistory,
            shouldAbort: wasDeleted,
          });
          if (wasDeleted()) return;
          if (!this.db.bots.has(opp1.id) || !this.db.bots.has(opp2.id)) break;
          prevResult = result;

          const r1 = opponentRatings.get(opp1) || getBotRating(opp1);
          const r2 = opponentRatings.get(opp2) || getBotRating(opp2);
          const baseRatings = [rating, r1, r2];
          const seatRatings = rot.order.map((idx) => baseRatings[idx]);
          const standings = crownStandingsFromResult(result);
          recordCrownTriadResults(seatRatings, standings);
          opponentRatings.set(opp1, r1);
          opponentRatings.set(opp2, r2);
          matches.push(...buildCrownPairwiseMatchRecords(rot.bots.map((b) => b.id), standings, Date.now()));
          doneCount++;
        }
        continue;
      }

      const oppRef = pickNextPlacementOpponent(
        { id: bot.id, ratingSince: bot.ratingSince || 0, ...rating },
        candidates,
        played,
        { matches: [...modeHist, ...matches] },
      );
      const opp = oppRef ? this.db.bots.get(oppRef.id) : null;
      if (!opp) break;
      played.add(opp.id);

      let prevResult = null;
      const baseSeed = ((Date.now() ^ (doneCount * 2654435761)) >>> 0) || (doneCount + 1);
      for (let r = 0; r < seriesLen; r++) {
        progress('placing', 'placing', doneCount);
        const asBlue = r % 2 === 0;
        const seriesHistory = r > 0 ? buildNextSeriesHistory(prevResult, r, true) : null;
        const seed = ((baseSeed ^ (r * 9973)) >>> 0) || (r + 1);
        const result = mode === 'payload'
          ? await this._runPayloadFullGame({
              botA: asBlue ? bot : opp,
              binA: asBlue ? outBin : opp.binaryPath,
              botB: asBlue ? opp : bot,
              binB: asBlue ? opp.binaryPath : outBin,
              mapId,
              seed,
              steps: defaultSteps,
              seriesHistory,
              shouldAbort: wasDeleted,
            })
          : await this.matchRunner({
              engineBin: this.engineBin,
              mode,
              mapId,
              botPaths: this._matchPaths(bot, outBin, opp, opp.binaryPath, asBlue, mode),
              botAPath: asBlue ? outBin : opp.binaryPath,
              botBPath: asBlue ? opp.binaryPath : outBin,
              botAName: asBlue ? bot.name : opp.name,
              botBName: asBlue ? opp.name : bot.name,
              seed,
              steps: defaultSteps,
              seriesHistory,
              shouldAbort: wasDeleted,
            });
        if (wasDeleted()) return;
        if (!this.db.bots.has(opp.id)) break;
        prevResult = result;

        const score = this._scoreFromMatchResult(result, mode, asBlue);
        const oppRating = opponentRatings.get(opp) || getBotRating(opp);
        recordBotResult(rating, oppRating, score);
        recordBotResult(oppRating, rating, 1 - score);
        opponentRatings.set(opp, oppRating);
        matches.push({
          t: Date.now(),
          mode,
          botA: asBlue ? bot.id : opp.id,
          botB: asBlue ? opp.id : bot.id,
          scoreA: result.scoreA,
          scoreB: result.scoreB,
          winner: score === 0.5 ? 'draw' : (asBlue ? (score === 1 ? 'A' : 'B') : (score === 1 ? 'B' : 'A')),
        });
        doneCount++;
      }
    }
    return { rating, opponentRatings, matches, done: doneCount };
  }

  async _compileWasmOptional(bot, botDir, srcPath) {
    try {
      const preJs = path.join(botDir, '_pre.js');
      const libJs = path.join(botDir, '_lib.js');
      const compatInc = path.join(botDir, '_compat');
      const stdcpp = path.join(compatInc, 'bits', 'stdc++.h');
      const outWasmJs = path.join(botDir, 'bot.wasm.js');

      fs.mkdirSync(path.dirname(stdcpp), { recursive: true });
      fs.writeFileSync(preJs, BOT_PRE_JS, 'utf8');
      fs.writeFileSync(libJs, BOT_JS_LIB, 'utf8');
      fs.writeFileSync(stdcpp, COMPAT_STDCPP_H, 'utf8');

      const args = [
        '-std=c++17', '-O2',
        '-I', this.devDir,
        '-I', compatInc,
        srcPath,
        '-o', outWasmJs,
        '-sMODULARIZE=1', '-sEXPORT_ES6=1', '-sEXPORT_NAME=createHexArenaBot',
        '-sASYNCIFY=1', '-sASYNCIFY_STACK_SIZE=262144',
        '-sALLOW_MEMORY_GROWTH=1', '-sSTACK_SIZE=2097152',
        '-sINITIAL_MEMORY=8388608', '-sMAXIMUM_MEMORY=67108864',
        '-sFILESYSTEM=0', '-sENVIRONMENT=web,worker,node', '-sINVOKE_RUN=1',
        '-sSINGLE_FILE=1',
        '--pre-js', preJs,
        '--js-library', libJs,
      ];
      let cmd = this.emxx;
      let finalArgs = args;
      if (process.platform === 'linux') {
        cmd = 'nice';
        finalArgs = ['-n', '19', this.emxx, ...args];
      }
      const res = await runSubprocess(cmd, finalArgs, { cwd: botDir, timeoutMs: 90000 });
      if (res.code === 0 && this.db.bots.has(bot.id) && fs.existsSync(outWasmJs)) {
        bot.hasWasm = true;
        bot.wasmJsPath = outWasmJs;
        this.db.scheduleSave();
      }
    } catch (_) {}
  }

  _recordExtraSummary(entry) {
    this.recentExtraMatches.unshift(entry);
    if (this.recentExtraMatches.length > 50) {
      this.recentExtraMatches.length = 50;
    }
  }

  async _processBackgroundMatch(job) {
    const isExtra = job.kind === 'extra';
    if (!this._isIdleForBackgroundMatch()) {
      if (isExtra) this._insertExtraJob(job, true);
      return;
    }

    const bot = this.db.bots.get(job.botId);
    const botBin = bot ? this.db.resolveBotBinary(bot.id) : null;
    if (!bot || !botBin) {
      if (isExtra) {
        this._recordExtraSummary({
          ...this._serializeJob(job),
          status: 'skipped',
          error: '选手不存在或缺少可执行文件',
          finishedAt: Date.now(),
        });
      }
      return;
    }

    const mode = this._botMode(bot);
    const mapId = defaultMapForMode(mode);
    const modeMatches = this.db.botMatches.filter((m) => normalizeMode(m.mode || 'classic') === mode);
    const candidates = this._placementCandidates(mode);

    let opp = null;
    let opp2 = null;
    if (mode === 'crown') {
      [opp, opp2] = this._pickCrownTriadOpponents(bot, candidates, new Set(), modeMatches, job.opponentId || null, job.thirdOpponentId || null);
    } else if (job.opponentId) {
      opp = this.db.bots.get(job.opponentId) || null;
    } else {
      opp = pickNextPlacementOpponent(bot, candidates, new Set(), {
        matches: modeMatches,
      });
    }
    const oppBin = opp ? this.db.resolveBotBinary(opp.id) : null;
    const opp2Bin = opp2 ? this.db.resolveBotBinary(opp2.id) : null;
    if (!opp || !oppBin || opp.id === bot.id || (mode === 'crown' && (!opp2 || !opp2Bin || opp2.id === bot.id || opp2.id === opp.id))) {
      if (isExtra) {
        this._recordExtraSummary({
          ...this._serializeJob(job),
          status: 'skipped',
          error: '找不到可用的对手可执行文件',
          finishedAt: Date.now(),
        });
      }
      return;
    }

    // 锁定本组系列赛对手，避免让路恢复后中途换人
    const resolvedOppId = opp.id;
    const resolvedOpp2Id = opp2 ? opp2.id : null;
    const defaultSeries = job.kind === 'calibrate' ? (mode === 'crown' ? 3 : 2) : 1;
    const totalRounds = Math.max(1, job.seriesGames ?? defaultSeries);
    const startRound = Math.max(0, job.roundIdx || 0);
    const rated = job.rated !== false;
    const steps = job.steps || (mode === 'payload' ? Math.min(this.matchSteps, 2400) : this.matchSteps);
    let prevResult = job.prevResult || null;
    const baseSeed = job.baseSeed || (((Date.now() ^ (((bot.games || 0) + 1) * 9973)) >>> 0) || 1);
    const botEloBefore = Math.round(bot.elo ?? DEFAULT_ELO);
    const oppEloBefore = Math.round(opp.elo ?? DEFAULT_ELO);
    const roundSummaries = Array.isArray(job.roundSummaries) ? [...job.roundSummaries] : [];

    for (let r = startRound; r < totalRounds; r++) {
      if (!this._isIdleForBackgroundMatch()) {
        if (isExtra && (job.yields || 0) < 10) {
          this._insertExtraJob({
            ...job,
            opponentId: resolvedOppId,
            ...(resolvedOpp2Id ? { thirdOpponentId: resolvedOpp2Id } : {}),
            roundIdx: r,
            prevResult,
            baseSeed,
            roundSummaries,
            yields: (job.yields || 0) + 1,
          }, true);
        }
        return;
      }

      const asBlue = (r % 2) === 0;
      const seed = ((baseSeed ^ (r * 2654435761)) >>> 0) || (r + 1);
      const seriesHistory = r > 0 ? buildNextSeriesHistory(prevResult, r, true) : null;

      try {
        if (mode === 'crown') {
          const rot = this._crownRotOrder([bot, opp, opp2], [botBin, oppBin, opp2Bin], r);
          const mRes = await this.matchRunner({
            engineBin: this.engineBin,
            mode,
            mapId,
            botPaths: this._crownTriadPaths(rot.bots, rot.bins),
            botAPath: rot.bins[0],
            botBPath: rot.bins[1],
            botAName: rot.bots[0].name,
            botBName: rot.bots[1].name,
            seed,
            steps,
            seriesHistory,
            shouldAbort: () => {
              const l = this.getActiveLoad();
              return l.activePlayers > 0 || l.activeBots > 0 || !this.db.bots.has(bot.id) || !this.db.bots.has(opp.id) || !this.db.bots.has(opp2.id);
            },
          });
          if (!this.db.bots.has(bot.id) || !this.db.bots.has(opp.id) || !this.db.bots.has(opp2.id)) return;
          prevResult = mRes;
          const standings = crownStandingsFromResult(mRes);
          let botOutcome = 'draw';
          if (rated) {
            const calcs = recordCrownTriadResults(rot.bots, standings);
            botOutcome = calcs[rot.botIndexInSeat].outcome;
            this.db.botMatches.push(...buildCrownPairwiseMatchRecords(rot.bots.map((b) => b.id), standings, Date.now()));
            this.db.dirtyForRefit = true;
            this.db.scheduleSave();
          } else {
            const seatSnap = rot.bots.map((b) => ({ elo: b.elo ?? DEFAULT_ELO, rd: b.rd ?? DEFAULT_RD }));
            botOutcome = crownPairwiseResults(rot.botIndexInSeat, standings, seatSnap).outcome;
          }
          roundSummaries.push({
            roundIdx: r,
            rotation: rot.order,
            seed,
            scoreA: mRes.scoreA,
            scoreB: mRes.scoreB,
            scoreC: mRes.scoreC,
            winner: mRes.winner,
            botOutcome,
          });
          continue;
        }

        const mRes = mode === 'payload'
          ? await this._runPayloadFullGame({
              botA: asBlue ? bot : opp,
              binA: asBlue ? botBin : oppBin,
              botB: asBlue ? opp : bot,
              binB: asBlue ? oppBin : botBin,
              mapId,
              seed,
              steps,
              seriesHistory,
              shouldAbort: () => {
                const l = this.getActiveLoad();
                return l.activePlayers > 0 || l.activeBots > 0 || !this.db.bots.has(bot.id) || !this.db.bots.has(opp.id);
              },
            })
          : await this.matchRunner({
              engineBin: this.engineBin,
              mode,
              mapId,
              botPaths: this._matchPaths(bot, botBin, opp, oppBin, asBlue, mode),
              botAPath: asBlue ? botBin : oppBin,
              botBPath: asBlue ? oppBin : botBin,
              botAName: asBlue ? bot.name : opp.name,
              botBName: asBlue ? opp.name : bot.name,
              seed,
              steps,
              seriesHistory,
              shouldAbort: () => {
                const l = this.getActiveLoad();
                return l.activePlayers > 0 || l.activeBots > 0 || !this.db.bots.has(bot.id) || !this.db.bots.has(opp.id);
              },
            });
        if (!this.db.bots.has(bot.id) || !this.db.bots.has(opp.id)) return;

        prevResult = mRes;
        const score = this._scoreFromMatchResult(mRes, mode, asBlue);
        const isDraw = score === 0.5;
        const botWon = score === 1;

        if (rated) {
          recordBotResult(bot, opp, score);
          recordBotResult(opp, bot, 1 - score);

          this.db.botMatches.push({
            t: Date.now(),
            mode,
            botA: asBlue ? bot.id : opp.id,
            botB: asBlue ? opp.id : bot.id,
            scoreA: mRes.scoreA,
            scoreB: mRes.scoreB,
            winner: isDraw ? 'draw' : (asBlue ? (botWon ? 'A' : 'B') : (botWon ? 'B' : 'A')),
          });
          this.db.dirtyForRefit = true;
          this.db.scheduleSave();
        }

        roundSummaries.push({
          roundIdx: r,
          asBlue,
          seed,
          scoreA: mRes.scoreA,
          scoreB: mRes.scoreB,
          winner: mRes.winner,
          botOutcome: isDraw ? 'draw' : (botWon ? 'win' : 'loss'),
        });
      } catch (err) {
        const yielded = err?.message === 'aborted_for_live_load';
        if (isExtra && yielded && this.db.bots.has(bot.id) && this.db.bots.has(opp.id) && (job.yields || 0) < 10) {
          const nextYields = (job.yields || 0) + 1;
          this._insertExtraJob({
            ...job,
            opponentId: resolvedOppId,
            ...(resolvedOpp2Id ? { thirdOpponentId: resolvedOpp2Id } : {}),
            roundIdx: r,
            prevResult,
            baseSeed,
            roundSummaries,
            yields: nextYields,
          }, true);
          console.log(`[Queue] 加赛让路给真人对局，已保留进度 (第 ${r + 1}/${totalRounds} 局) 重新排回队首等待空闲恢复 (${job.id}: ${bot.id} vs ${opp.id}, 第 ${nextYields} 次让路)`);
        } else if (isExtra) {
          this._recordExtraSummary({
            ...this._serializeJob(job),
            resolvedOpponentId: resolvedOppId,
            status: yielded ? 'aborted' : 'failed',
            rounds: roundSummaries,
            error: err?.message || String(err),
            finishedAt: Date.now(),
          });
        }
        return;
      }
    }

    if (isExtra) {
      this._recordExtraSummary({
        ...this._serializeJob(job),
        resolvedOpponentId: resolvedOppId,
        status: 'done',
        rounds: roundSummaries,
        botEloBefore,
        botEloAfter: Math.round(bot.elo ?? DEFAULT_ELO),
        oppEloBefore,
        oppEloAfter: Math.round(opp.elo ?? DEFAULT_ELO),
        finishedAt: Date.now(),
      });
    }
  }

  _lastMatchAtByBot() {
    const map = new Map();
    for (const m of this.db.botMatches) {
      const t = m?.t || 0;
      if (!t) continue;
      if (m.botA && t > (map.get(m.botA) || 0)) map.set(m.botA, t);
      if (m.botB && t > (map.get(m.botB) || 0)) map.set(m.botB, t);
    }
    return map;
  }

  _rankedCalibrationCandidates(now = Date.now(), { includeSkipped = false } = {}) {
    const lastMatchMap = this._lastMatchAtByBot();
    const eligible = [];
    const skipped = [];
    for (const mode of ['classic', 'payload', 'crown']) {
      const modeMatches = this.db.botMatches.filter((m) => normalizeMode(m.mode || 'classic') === mode);
      const readyByElo = this._placementCandidates(mode)
        .sort((a, b) => (b.elo ?? DEFAULT_ELO) - (a.elo ?? DEFAULT_ELO));
      for (const bot of readyByElo) {
        if (!((bot.rd ?? DEFAULT_RD) > CALIBRATION_TARGET_RD || (bot.games || 0) < CALIBRATION_MIN_GAMES)) {
          continue;
        }
        const priority = computeCalibrationPriority(bot, lastMatchMap.get(bot.id) || 0, now);
        if (shouldSkipProactiveCalibration(bot, readyByElo, modeMatches)) {
          skipped.push({ bot, priority, reason: 'extreme_rank_neighbors_played' });
        } else {
          eligible.push({ bot, priority });
        }
      }
    }
    eligible.sort((a, b) => (b.priority - a.priority) || ((b.bot.rd ?? 0) - (a.bot.rd ?? 0)));
    skipped.sort((a, b) => (b.priority - a.priority) || ((b.bot.rd ?? 0) - (a.bot.rd ?? 0)));
    return includeSkipped ? { eligible, skipped } : eligible;
  }

  getQueueStatus() {
    const load = this.getActiveLoad();
    const { eligible, skipped } = this._rankedCalibrationCandidates(Date.now(), { includeSkipped: true });
    const fmt = ({ bot, priority }) => ({
      id: bot.id,
      name: bot.name,
      tier: bot.tier,
      elo: Math.round(bot.elo ?? DEFAULT_ELO),
      rd: Math.round(bot.rd ?? DEFAULT_RD),
      games: bot.games || 0,
      priority,
    });
    return {
      idle: this._isIdleForBackgroundMatch(),
      load,
      depth: this.depth,
      targetRd: CALIBRATION_TARGET_RD,
      minGames: CALIBRATION_MIN_GAMES,
      activeJob: this._serializeJob(this.activeJob),
      queued: this.queue.map((j) => this._serializeJob(j)),
      recentExtraMatches: this.recentExtraMatches.slice(0, 20),
      calibrationTop: eligible.slice(0, 10).map(fmt),
      skippedExtremeBots: skipped.map(fmt),
    };
  }

  startIdleScheduler(intervalMs = 60000) {
    if (this._idleTimer) return;
    this._idleTimer = setInterval(() => this.runIdleTick(), intervalMs);
    this._idleTimer.unref?.();
  }

  stopIdleScheduler() {
    if (this._idleTimer) {
      clearInterval(this._idleTimer);
      this._idleTimer = null;
    }
  }

  runIdleTick() {
    if (!this._isIdleForBackgroundMatch()) return;

    // 若队列里已有等待空闲的加赛或提交任务，优先唤醒执行
    if (this.activeJob) return;
    if (this.queue.length > 0) {
      this._kick();
      if (this.activeJob) return;
    }

    if (this.db.dirtyForRefit) {
      let anyChanged = false;
      for (const mode of ['classic', 'payload', 'crown']) {
        const modeBots = new Map();
        for (const [id, b] of this.db.bots.entries()) {
          if (botSupportsMode(b, mode)) modeBots.set(id, b);
        }
        const modeMatches = this.db.botMatches.filter((m) => normalizeMode(m.mode || 'classic') === mode);
        if (globalBradleyTerryRefit(modeBots, modeMatches, defaultBotForMode(mode), 1400)) {
          anyChanged = true;
        }
      }
      if (anyChanged) {
        this.db.dirtyForRefit = false;
        this.db.scheduleSave();
      }
    }

    // 按优先级挑选一只 RD > 75 或局数 < 10 的 ready bot 进行校准（皇冠 3 队轮换 3 局，经典/攻防换边 2 局）
    const needCalib = this._rankedCalibrationCandidates();
    if (needCalib.length > 0) {
      const target = needCalib[0].bot;
      const targetMode = this._botMode(target);
      this.queue.push({
        kind: 'calibrate',
        botId: target.id,
        seriesGames: targetMode === 'crown' ? 3 : 2,
        roundIdx: 0,
        createdAt: Date.now(),
      });
      this._kick();
    }
  }
}
