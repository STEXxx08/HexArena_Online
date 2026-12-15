// server/engine_proc.mjs —— 原生权威引擎 (server_engine) 进程通信与无头快速对局运行器

import { spawn } from 'node:child_process';
import path from 'node:path';
import { SandboxBot } from './sandbox_bot.mjs';

export class EngineProc {
  constructor(engineBinPath) {
    this.binPath = path.resolve(engineBinPath);
    this.proc = spawn(this.binPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.closed = false;
    this._acc = '';
    this._queue = [];
    this._chain = Promise.resolve();

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this._acc += chunk;
      let idx;
      while ((idx = this._acc.indexOf('\n')) !== -1) {
        const line = this._acc.slice(0, idx).replace(/\r$/, '');
        this._acc = this._acc.slice(idx + 1);
        const item = this._queue.shift();
        if (item) {
          clearTimeout(item.timer);
          try {
            item.resolve(JSON.parse(line));
          } catch (err) {
            item.reject(new Error(`引擎返回非法 JSON: ${err.message}`));
          }
        }
      }
    });

    const failAll = (reason) => {
      this.closed = true;
      while (this._queue.length > 0) {
        const item = this._queue.shift();
        clearTimeout(item.timer);
        item.reject(new Error(reason));
      }
    };
    this.proc.on('exit', (code) => failAll(`权威引擎意外退出 (${code})`));
    this.proc.on('error', (err) => failAll(`权威引擎启动失败: ${err.message}`));
    this.proc.stdin.on('error', () => {});
  }

  request(obj, timeoutMs = 5000) {
    const task = this._chain.then(() => {
      if (this.closed || !this.proc.stdin.writable) {
        return Promise.reject(new Error('引擎进程已关闭'));
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const i = this._queue.findIndex((x) => x.resolve === resolve);
          if (i >= 0) this._queue.splice(i, 1);
          reject(new Error(`引擎指令超时 (${obj.cmd})`));
        }, timeoutMs);
        this._queue.push({ resolve, reject, timer });
        this.proc.stdin.write(JSON.stringify(obj) + '\n');
      });
    });
    this._chain = task.catch(() => {});
    return task;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.proc.stdin.write('{"cmd":"quit"}\n'); } catch (_) {}
    try { this.proc.stdin.end(); } catch (_) {}
    setTimeout(() => {
      try { this.proc.kill('SIGKILL'); } catch (_) {}
    }, 100);
  }
}

export function buildNextSeriesHistory(prevResult, roundIdx, sidesChanged = true) {
  if (!prevResult || !Array.isArray(prevResult.finalLoadouts) || prevResult.finalLoadouts.length < 6) {
    return { roundIdx, hasPrev: false, sidesChanged: false, prevScore: [-1, -1], prevLoadouts: [] };
  }
  return {
    roundIdx,
    hasPrev: true,
    sidesChanged: Boolean(sidesChanged),
    prevScore: [prevResult.scoreA ?? 0, prevResult.scoreB ?? 0],
    prevLoadouts: prevResult.finalLoadouts.slice(0, 6),
  };
}

/**
 * 全速无头运行一场 3v3 Bot 对战（完整 BP 协议 + 可选系列赛历史，用于冒烟测试、定级赛、校准与加赛）。
 */
export async function runHeadlessBotMatch({
  engineBin,
  botAPath,
  botPaths = null,
  mapId = 'default',
  botBPath,
  botAName = 'BotA',
  botBName = 'BotB',
  seed = 1,
  steps = 3000,
  seriesHistory = null,
  shouldAbort = null,
}) {
  const engine = new EngineProc(engineBin);
  const bots = new Array(6).fill(null);

  try {
    const names = [botAName, botAName, botAName, botBName, botBName, botBName];
    const createCmd = { cmd: 'create', mapId, seed: String(seed), steps, humanMask: 0, names };
    if (seriesHistory) createCmd.seriesHistory = seriesHistory;
    await engine.request(createCmd);

    for (let s = 0; s < 6; s++) {
      bots[s] = new SandboxBot(botPaths?.[s] ?? (s < 3 ? botAPath : botBPath), { nice: 15, maxTimeouts: 40 });
      const hdr = await engine.request({ cmd: 'init_header', slot: s });
      bots[s].pushInput(hdr.text);
    }

    // BP 阶段 1
    await Promise.all(bots.map(async (b, s) => {
      const ln = await b.readOutputLine(2500, '');
      if (ln) await engine.request({ cmd: 'set_init_loadout', slot: s, line: ln });
    }));
    // BP 阶段 2
    for (let s = 0; s < 6; s++) {
      const dl = await engine.request({ cmd: 'draft_loadouts', slot: s });
      bots[s].pushInput(dl.text);
    }
    await Promise.all(bots.map(async (b, s) => {
      const ln = await b.readOutputLine(1500, '0');
      await engine.request({ cmd: 'set_draft_msg', slot: s, line: ln || '0' });
    }));
    // BP 阶段 3
    for (let s = 0; s < 6; s++) {
      const dm = await engine.request({ cmd: 'draft_msgs', slot: s });
      bots[s].pushInput(dm.text);
    }
    await Promise.all(bots.map(async (b, s) => {
      const ln = await b.readOutputLine(1500, '');
      if (ln) await engine.request({ cmd: 'set_req_loadout', slot: s, line: ln });
    }));

    const draftRes = await engine.request({ cmd: 'finalize_draft' });
    for (let s = 0; s < 6; s++) {
      const fl = await engine.request({ cmd: 'final_loadouts', slot: s });
      bots[s].pushInput(fl.text);
    }

    let lastScoreA = 0;
    let lastScoreB = 0;
    for (let tick = 0; tick < steps; tick++) {
      if (shouldAbort && shouldAbort()) {
        throw new Error('aborted_for_live_load');
      }
      const obsResp = await engine.request({ cmd: 'bot_obs', slots: [0, 1, 2, 3, 4, 5] });
      for (let s = 0; s < 6; s++) {
        bots[s].pushInput(obsResp.obs[String(s)]);
      }
      const botActions = {};
      await Promise.all(bots.map(async (b, s) => {
        botActions[String(s)] = await b.readOutputLine(120, '0 0 0 0 0');
      }));
      const fr = await engine.request({ cmd: 'step', botActions, humanInputs: {} });
      lastScoreA = fr.scoreA;
      lastScoreB = fr.scoreB;
      if (fr.over) break;
    }

    if (botPaths && bots.some(b => b.exited)) throw new Error('A roster bot exited during the match');
    const winner = lastScoreA > lastScoreB ? 'A' : (lastScoreB > lastScoreA ? 'B' : 'draw');
    return {
      scoreA: lastScoreA,
      scoreB: lastScoreB,
      winner,
      finalLoadouts: Array.isArray(draftRes?.finalLoadouts) ? draftRes.finalLoadouts : null,
      timeouts: bots.reduce((acc, b) => acc + (b?.timeouts || 0), 0),
    };
  } finally {
    for (const b of bots) {
      try { b?.close(); } catch (_) {}
    }
    engine.close();
  }
}
