// server/compiler_queue.mjs —— 串行沙箱编译、冒烟校验、Glicko-2 快速定级与低负载动态校准

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isBotEvaluating } from './db.mjs';
import { runHeadlessBotMatch } from './engine_proc.mjs';
import {
  DEFAULT_ELO,
  DEFAULT_RD,
  DEFAULT_VOL,
  globalBradleyTerryRefit,
  pickNextPlacementOpponent,
  updateGlicko2,
} from './rating.mjs';
import { checkCppSource } from './source_check.mjs';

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

export class CompilerQueue {
  constructor({ db, devDir, engineBin, getActiveLoad, placementGames = 6, matchSteps = 3000 }) {
    this.db = db;
    this.devDir = path.resolve(devDir);
    this.engineBin = path.resolve(engineBin);
    this.getActiveLoad = getActiveLoad;
    this.placementGames = placementGames;
    this.matchSteps = matchSteps;
    this.queue = [];
    this.activeJob = null;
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

  enqueueSubmit({ botId, name, authorName, ownerId, code }) {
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

  deleteBot(botId) {
    const bot = this.db.bots.get(botId);
    this.db.bots.delete(botId);
    if (!this.db.saveSync()) {
      this.db.bots.set(botId, bot);
      throw new Error('无法保存删除操作，请稍后重试。');
    }
    this.queue = this.queue.filter((job) => job.botId !== botId);
    if (this.activeJob?.botId !== botId) this._removeBotFiles(botId);
  }

  _removeBotFiles(botId) {
    try { fs.rmSync(path.join(this.db.dataDir, 'bots', botId), { recursive: true, force: true }); } catch (_) {}
  }

  _kick() {
    if (this.activeJob || this.queue.length === 0) return;
    const job = this.queue.shift();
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
    } else if (job.kind === 'calibrate') {
      await this._processCalibrate(job.botId);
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

  _placementCandidates() {
    return Array.from(this.db.bots.values()).filter((bot) => this.db.resolveBotBinary(bot.id));
  }

  async _checkUpdate(bot, outBin, progress, wasDeleted) {
    const rating = getBotRating(bot);
    const opponent = pickNextPlacementOpponent(bot, this._placementCandidates());
    if (!opponent) return { rating, done: 0 };

    const seed = (Date.now() >>> 0) || 1;
    const checks = [];
    for (let i = 0; i < UPDATE_CHECK_GAMES; i++) {
      progress('placing', 'placing', checks.length);
      const asBlue = i % 2 === 0;
      try {
        const result = await runHeadlessBotMatch({
          engineBin: this.engineBin,
          botAPath: asBlue ? outBin : opponent.binaryPath,
          botBPath: asBlue ? opponent.binaryPath : outBin,
          botAName: asBlue ? bot.name : opponent.name,
          botBName: asBlue ? opponent.name : bot.name,
          seed,
          steps: Math.min(this.matchSteps, UPDATE_CHECK_STEPS),
          shouldAbort: () => wasDeleted() || !this.db.bots.has(opponent.id),
        });
        if (wasDeleted() || !this.db.bots.has(opponent.id) || result.timeouts >= 15) break;
        const score = result.winner === 'draw' ? 0.5 : Number(result.winner === (asBlue ? 'A' : 'B'));
        checks.push({ elo: opponent.elo, rd: opponent.rd, score });
      } catch (_) {
        break;
      }
    }

    if (checks.length === UPDATE_CHECK_GAMES) {
      // 只提高这次校验的灵敏度，保留正式战绩与记载的 RD，短局也不改变陪练的评分。
      const prior = { ...rating, rd: Math.max(rating.rd, UPDATE_CHECK_RD) };
      rating.elo = updateGlicko2(prior, checks).elo;
    }
    return { rating, done: checks.length };
  }

  async _placeNewBot(bot, outBin, total, progress, wasDeleted) {
    progress('testing', 'smoke_test');
    const smoke = await runHeadlessBotMatch({
      engineBin: this.engineBin,
      botAPath: outBin,
      botBPath: this.db.resolveBotBinary('baseline') || outBin,
      botAName: bot.name,
      botBName: 'baseline',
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
    for (let i = 0; i < total; i++) {
      progress('placing', 'placing', matches.length);
      const opp = pickNextPlacementOpponent({ id: bot.id, ...rating }, this._placementCandidates(), played);
      if (!opp) break;
      played.add(opp.id);
      const asBlue = i % 2 === 0;
      const seed = ((Date.now() ^ (i * 2654435761)) >>> 0) || (i + 1);
      const result = await runHeadlessBotMatch({
        engineBin: this.engineBin,
        botAPath: asBlue ? outBin : opp.binaryPath,
        botBPath: asBlue ? opp.binaryPath : outBin,
        botAName: asBlue ? bot.name : opp.name,
        botBName: asBlue ? opp.name : bot.name,
        seed,
        steps: this.matchSteps,
        shouldAbort: wasDeleted,
      });
      if (wasDeleted()) return;
      if (!this.db.bots.has(opp.id)) continue;

      const score = result.winner === 'draw' ? 0.5 : Number(result.winner === (asBlue ? 'A' : 'B'));
      const oppRating = opponentRatings.get(opp) || getBotRating(opp);
      recordBotResult(rating, oppRating, score);
      recordBotResult(oppRating, rating, 1 - score);
      opponentRatings.set(opp, oppRating);
      matches.push({
        t: Date.now(),
        botA: asBlue ? bot.id : opp.id,
        botB: asBlue ? opp.id : bot.id,
        scoreA: result.scoreA,
        scoreB: result.scoreB,
        winner: result.winner,
      });
    }
    return { rating, opponentRatings, matches, done: matches.length };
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

  async _processCalibrate(botId) {
    const load = this.getActiveLoad();
    if (load.activePlayers > 0 || load.activeBots > 0) return;

    const bot = this.db.bots.get(botId);
    if (!bot || bot.status !== 'ready' || !bot.binaryPath) return;

    const opp = pickNextPlacementOpponent(bot, Array.from(this.db.bots.values()));
    if (!opp || !opp.binaryPath) return;

    const asBlue = (bot.games % 2) === 0;
    const seed = ((Date.now() ^ (bot.games * 9973)) >>> 0) || 1;
    try {
      const mRes = await runHeadlessBotMatch({
        engineBin: this.engineBin,
        botAPath: asBlue ? bot.binaryPath : opp.binaryPath,
        botBPath: asBlue ? opp.binaryPath : bot.binaryPath,
        botAName: asBlue ? bot.name : opp.name,
        botBName: asBlue ? opp.name : bot.name,
        seed,
        steps: this.matchSteps,
        shouldAbort: () => {
          const l = this.getActiveLoad();
          return l.activePlayers > 0 || l.activeBots > 0 || !this.db.bots.has(bot.id) || !this.db.bots.has(opp.id);
        },
      });
      if (!this.db.bots.has(bot.id) || !this.db.bots.has(opp.id)) return;
      const botWon = (asBlue && mRes.winner === 'A') || (!asBlue && mRes.winner === 'B');
      const isDraw = mRes.winner === 'draw';
      const score = isDraw ? 0.5 : (botWon ? 1 : 0);

      recordBotResult(bot, opp, score);
      recordBotResult(opp, bot, 1 - score);

      this.db.botMatches.push({
        t: Date.now(),
        botA: asBlue ? bot.id : opp.id,
        botB: asBlue ? opp.id : bot.id,
        scoreA: mRes.scoreA,
        scoreB: mRes.scoreB,
        winner: mRes.winner,
      });
      this.db.dirtyForRefit = true;
      this.db.scheduleSave();
    } catch (_) {
      // 有真人开局主动让路时静默中止
    }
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
    const load = this.getActiveLoad();
    if (load.activePlayers > 0 || load.activeBots > 0 || this.depth > 0) return;
    if (process.platform === 'linux') {
      const load1 = os.loadavg()[0] || 0;
      const freeMb = os.freemem() / (1024 * 1024);
      if (load1 > 1.5 || freeMb < 700) return;
    }

    if (this.db.dirtyForRefit) {
      const changed = globalBradleyTerryRefit(this.db.bots, this.db.botMatches, 'baseline', 1400);
      if (changed) {
        this.db.dirtyForRefit = false;
        this.db.scheduleSave();
      }
    }

    // 挑选一只不确定度较高或局数较少的 ready bot 补赛 1 局
    const needCalib = Array.from(this.db.bots.values())
      .filter((b) => b.status === 'ready' && b.hasNative && ((b.rd ?? DEFAULT_RD) > 85 || (b.games || 0) < 10))
      .sort((a, b) => (b.rd ?? 0) - (a.rd ?? 0));
    if (needCalib.length > 0) {
      this.queue.push({ kind: 'calibrate', botId: needCalib[0].id });
      this._kick();
    }
  }
}
