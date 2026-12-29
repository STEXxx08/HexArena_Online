// server/engine_proc.mjs —— 原生权威引擎 (server_engine) 进程通信与无头快速对局运行器

import { spawn } from 'node:child_process';
import path from 'node:path';
import { defaultMapForMode, modeDefaultSteps, normalizeMode, slotActive, validMap } from '../docs/stage/roster.mjs';
import { SandboxBot } from './sandbox_bot.mjs';
import { createBallot } from './bp.mjs';

export class TurretAIManager {
  constructor(resolveSlotSpec, { nice = 5, maxTimeouts = 35 } = {}) {
    this.resolveSlotSpec = resolveSlotSpec;
    this.nice = nice;
    this.maxTimeouts = maxTimeouts;
    this.slots = [null, null]; // { proc, owner, generation }
  }

  async step(turrets, timeoutMs = 30) {
    const orders = {};
    if (!Array.isArray(turrets)) return orders;
    await Promise.all(turrets.map(async (t) => {
      const id = Number(t?.id);
      if (id !== 0 && id !== 1) return;
      if (!t.active) {
        if (this.slots[id]) {
          try { this.slots[id].proc.close(); } catch (_) {}
          this.slots[id] = null;
        }
        return;
      }
      const cur = this.slots[id];
      if (!cur || cur.owner !== t.owner || cur.generation !== t.generation || cur.proc.exited) {
        if (cur) {
          try { cur.proc.close(); } catch (_) {}
        }
        const spec = this.resolveSlotSpec(t.owner);
        if (!spec || !spec.binaryPath) {
          this.slots[id] = null;
          return;
        }
        const proc = new SandboxBot(spec.binaryPath, { nice: this.nice, maxTimeouts: this.maxTimeouts, args: spec.args || [] });
        if (t.header) proc.pushInput(t.header);
        this.slots[id] = { proc, owner: t.owner, generation: t.generation };
      }
      const active = this.slots[id];
      if (!active || active.proc.exited) return;
      if (t.frame) active.proc.pushInput(t.frame);
      orders[String(id)] = await active.proc.readOutputLine(timeoutMs, '-1');
    }));
    return orders;
  }

  closeAll() {
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i]) {
        try { this.slots[i].proc.close(); } catch (_) {}
        this.slots[i] = null;
      }
    }
  }
}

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
 * 全速无头运行一场 Bot 对战（支持 classic 3v3 / payload 3攻2守含TURRET_AI / crown 2v2v2）。
 */
export async function runHeadlessBotMatch({
  engineBin,
  mode = 'classic',
  botAPath,
  botPaths = null,
  playerBotIds = null,
  botArgs = null,
  mapId = '',
  botBPath,
  botCPath = null,
  botAName = 'BotA',
  botBName = 'BotB',
  botCName = 'BotC',
  seed = 1,
  steps = 0,
  seriesHistory = null,
  shouldAbort = null,
}) {
  const gm = normalizeMode(mode);
  const resolvedMap = validMap(mapId, gm) ? mapId : defaultMapForMode(gm);
  const resolvedSteps = steps > 0 ? steps : modeDefaultSteps(gm);
  const activeSlots = [0, 1, 2, 3, 4, 5].filter((s) => slotActive(gm, s));
  const engine = new EngineProc(engineBin);
  const bots = new Array(6).fill(null);

  const slotBin = (s) => {
    if (botPaths?.[s]) return botPaths[s];
    if (gm === 'crown') return s < 2 ? botAPath : (s < 4 ? botBPath : (botCPath || botBPath));
    return s < 3 ? botAPath : botBPath;
  };
  const slotArgs = (s) => (Array.isArray(botArgs?.[s]) ? botArgs[s] : []);
  const turretMgr = gm === 'payload'
    ? new TurretAIManager((owner) => ({ binaryPath: slotBin(owner), args: slotArgs(owner) }), { nice: 15, maxTimeouts: 40 })
    : null;

  try {
    const names = gm === 'crown'
      ? [botAName, botAName, botBName, botBName, botCName, botCName]
      : [botAName, botAName, botAName, botBName, botBName, botBName];
    const createCmd = { cmd: 'create', mode: gm, mapId: resolvedMap, seed: String(seed), steps: resolvedSteps, humanMask: 0, names };
    if (seriesHistory) createCmd.seriesHistory = seriesHistory;
    await engine.request(createCmd);

    for (const s of activeSlots) {
      bots[s] = new SandboxBot(slotBin(s), { nice: 15, maxTimeouts: 40, args: slotArgs(s) });
      const hdr = await engine.request({ cmd: 'init_header', slot: s });
      bots[s].pushInput(hdr.text);
    }

    // BP 阶段 1
    await Promise.all(activeSlots.map(async (s) => {
      const ln = await bots[s].readOutputLine(2500, '');
      if (ln) await engine.request({ cmd: 'set_init_loadout', slot: s, line: ln });
    }));
    // BP 阶段 2
    for (const s of activeSlots) {
      const dl = await engine.request({ cmd: 'draft_loadouts', slot: s });
      bots[s].pushInput(dl.text);
    }
    await Promise.all(activeSlots.map(async (s) => {
      const ln = await bots[s].readOutputLine(1500, '0');
      await engine.request({ cmd: 'set_draft_msg', slot: s, line: ln || '0' });
    }));
    // BP 阶段 3
    for (const s of activeSlots) {
      const dm = await engine.request({ cmd: 'draft_msgs', slot: s });
      bots[s].pushInput(dm.text);
    }
    const requests = [];
    await Promise.all(activeSlots.map(async s => { requests[s] = await bots[s].readOutputLine(1500, ''); }));
    let ballot;
    if (playerBotIds) {
      const seats = playerBotIds.map(id => id ? { type: 'human', playerBot: { id } } : { type: 'bot' });
      const initial = await engine.request({ cmd: 'get_init_loadouts' });
      ballot = createBallot(gm, seats, initial.loadouts, requests, 0, n => Number(seed) % n);
      ballot.update(0, true);
    }
    for (const s of activeSlots) {
      if (requests[s] && (!ballot || ballot.accepted(s))) {
        await engine.request({ cmd: 'set_req_loadout', slot: s, line: requests[s] });
      }
    }

    const draftRes = await engine.request({ cmd: 'finalize_draft' });
    for (const s of activeSlots) {
      const fl = await engine.request({ cmd: 'final_loadouts', slot: s });
      bots[s].pushInput(fl.text);
    }

    let lastScoreA = 0;
    let lastScoreB = 0;
    let lastScoreC = 0;
    let cartProgress = 0;
    let cartBest = 0;
    let cartFinished = 0;
    let crownHold = [0, 0, 0];
    let statLines = [];
    let finalTicks = 0;

    for (let tick = 0; tick < resolvedSteps; tick++) {
      if (shouldAbort && shouldAbort()) {
        throw new Error('aborted_for_live_load');
      }
      const obsResp = await engine.request({ cmd: 'bot_obs', slots: activeSlots });
      for (const s of activeSlots) {
        bots[s].pushInput(obsResp.obs[String(s)]);
      }
      const botActions = {};
      const [_, turretOrders] = await Promise.all([
        Promise.all(activeSlots.map(async (s) => {
          botActions[String(s)] = await bots[s].readOutputLine(120, '0 0 0 0 0');
        })),
        turretMgr ? turretMgr.step(obsResp.turrets, 120) : Promise.resolve({}),
      ]);
      const stepReq = { cmd: 'step', botActions, humanInputs: {} };
      if (turretMgr) stepReq.turretOrders = turretOrders;
      const fr = await engine.request(stepReq);
      lastScoreA = fr.scoreA ?? 0;
      lastScoreB = fr.scoreB ?? 0;
      lastScoreC = fr.scoreC ?? 0;
      if (fr.cartProgress != null) cartProgress = fr.cartProgress;
      if (fr.cartBest != null) cartBest = fr.cartBest;
      if (fr.cartFinished != null) cartFinished = fr.cartFinished;
      if (Array.isArray(fr.crownHold)) crownHold = fr.crownHold;
      finalTicks = fr.t ?? (tick + 1);
      if (fr.over) {
        statLines = fr.statLines || [];
        break;
      }
    }

    if (botPaths && activeSlots.some((s) => bots[s]?.exited)) throw new Error('A roster bot exited during the match');

    let winner = 'draw';
    let ranks = null;
    if (gm === 'payload') {
      winner = cartFinished > 0 ? 'A' : 'B';
    } else if (gm === 'crown') {
      const scores = [lastScoreA, lastScoreB, lastScoreC];
      const order = [0, 1, 2].sort((a, b) => (scores[b] - scores[a]) || ((crownHold[b] || 0) - (crownHold[a] || 0)));
      ranks = order;
      if (scores[order[0]] > scores[order[1]]) winner = ['A', 'B', 'C'][order[0]];
      else winner = 'draw';
    } else {
      winner = lastScoreA > lastScoreB ? 'A' : (lastScoreB > lastScoreA ? 'B' : 'draw');
    }

    return {
      mode: gm,
      scoreA: lastScoreA,
      scoreB: lastScoreB,
      scoreC: lastScoreC,
      cartProgress,
      cartBest,
      cartFinished,
      crownHold,
      ranks,
      winner,
      swappedSlot: draftRes.swappedSlot,
      finalLoadouts: Array.isArray(draftRes?.finalLoadouts) ? draftRes.finalLoadouts : null,
      statLines,
      ticks: finalTicks,
      timeouts: activeSlots.reduce((acc, s) => acc + (bots[s]?.timeouts || 0), 0),
    };
  } finally {
    turretMgr?.closeAll();
    for (const b of bots) {
      try { b?.close(); } catch (_) {}
    }
    engine.close();
  }
}
