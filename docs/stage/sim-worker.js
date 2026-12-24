// sim-worker.js —— HexArena 3v3 浏览器端 WebAssembly 仿真调度 Web Worker
//
// 职责：
//   1. 加载 ../wasm/hexarena_engine.js (createHexArenaEngine)
//   2. 按席位实例化预编译陪练 (../wasm/bots/<id>.js) 或玩家上传的单文件自研 Bot (.js)
//   3. 执行 3 阶段 BP 握手、20 TPS 实时循环（全 AI 模式支持倍速/全速）与赛后回放导出
//
// 启动方式（主线程）：
//   new Worker('./stage/sim-worker.js', { type: 'module' })

import { maps, validMap, guest } from './roster.mjs';
import createHexArenaEngine from '../wasm/hexarena_engine.js?v=20261224.2';

let engine = null;
let bots = new Array(6).fill(null); // 每个 AI 席位的 Emscripten Bot 实例
let running = false;
let stopping = false;
let matchActive = false;
let speedMul = 1; // 1 = 20 TPS 实时；0 = 全速（仅全 AI 模式有效）
let humanSlot = -1;
let evCount = 0;
let teamNames = [];
let recordReplay = false;
let replayName = 'wasm-live.txt';
let bpVoteResolver = null;
let bpSwapResolver = null;
let bpAbortFn = null;

// 真人玩家实时输入状态（由主线程 postMessage 更新）
const humanInput = {
  moving: false,
  moveDir: 0,
  aimValid: false,
  aimDir: 0,
  pendingActions: [],
};

// ------------------------------------------------------------ C 字符串读写辅助
function allocStr(mod, str) {
  const s = String(str ?? '');
  const len = mod.lengthBytesUTF8(s) + 1;
  const ptr = mod._malloc(len);
  mod.stringToUTF8(s, ptr, len);
  return ptr;
}

function callStrArg(mod, fn, ...args) {
  const ptrs = [];
  const mapped = args.map((a) => {
    if (typeof a === 'string') {
      const p = allocStr(mod, a);
      ptrs.push(p);
      return p;
    }
    return a;
  });
  try {
    return fn(...mapped);
  } finally {
    for (const p of ptrs) mod._free(p);
  }
}

function retStr(mod, ptr) {
  return ptr ? mod.UTF8ToString(ptr) : '';
}

function withTimeout(promise, ms, fallback = '') {
  let timer = null;
  return Promise.race([
    promise.finally(() => { if (timer) clearTimeout(timer); }),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]);
}

// ------------------------------------------------------------ Bot 模块加载与实例化
const botFactoryCache = new Map(); // moduleUrl -> factory fn

const SITE_ROOT = new URL('../', self.location.href);

async function loadBuiltinBotFactory(moduleUrl) {
  const relFromRoot = String(moduleUrl || 'wasm/bots/baseline.js')
    .replace(/^\.\.\//, '')
    .replace(/^\.\//, '');
  const resolved = new URL(relFromRoot, SITE_ROOT).href;
  if (botFactoryCache.has(resolved)) return botFactoryCache.get(resolved);
  const mod = await import(resolved + '?v=20261224.2');
  const factory = mod.default || mod.createHexArenaBot;
  if (typeof factory !== 'function') {
    throw new Error(`无效的陪练模块: ${moduleUrl}`);
  }
  botFactoryCache.set(resolved, factory);
  return factory;
}

async function loadCustomBotFactory(jsSourceText, label) {
  const blob = new Blob([jsSourceText], { type: 'text/javascript' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    const mod = await import(blobUrl);
    const factory = mod.default || mod.createHexArenaBot;
    if (typeof factory !== 'function') {
      throw new Error(`上传的程序 "${label}" 缺少 createHexArenaBot 导出，请使用 build_wasm.py --single-file 编译`);
    }
    return factory;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function spawnBotInstance(slotCfg) {
  let factory;
  if (slotCfg.customCode) {
    factory = await loadCustomBotFactory(slotCfg.customCode, slotCfg.name || 'custom');
  } else {
    const url = slotCfg.module || `../wasm/bots/${slotCfg.id || 'baseline'}.js`;
    factory = await loadBuiltinBotFactory(url);
  }
  // INVOKE_RUN=1 时，main() 在首次读 stdin 时通过 Asyncify 自动挂起并让 factory() resolve 返回实例
  const modOpts = {
    printErr: (txt) => self.postMessage({ type: 'bot_stderr', text: String(txt) }),
  };
  if (!slotCfg.customCode) {
    modOpts.locateFile = (path, prefix) => (/^(data:|blob:|https?:)/.test(path) ? path : `${prefix}${path}?v=20261224.2`);
  }
  return await factory(modOpts);
}

function cleanupBots() {
  for (let p = 0; p < 6; p++) {
    if (bots[p]) {
      try { bots[p].closeInput?.(); } catch (_) {}
      bots[p] = null;
    }
  }
}

function parseLoadoutsText(txt) {
  const lines = String(txt || '').trim().split(/\r?\n/);
  const out = [];
  for (let i = 0; i < 6; i++) {
    const parts = String(lines[i] || '').trim().split(/\s+/).map((x) => Number(x));
    out.push({
      body: Number.isFinite(parts[0]) ? parts[0] : 1,
      main: Number.isFinite(parts[1]) ? parts[1] : 2,
      sub: Number.isFinite(parts[2]) ? parts[2] : 0,
      move: Number.isFinite(parts[3]) ? parts[3] : 0,
      def: Number.isFinite(parts[4]) ? parts[4] : 0,
      ult: Number.isFinite(parts[5]) ? parts[5] : 0,
    });
  }
  return out;
}

function waitBpResponse(message, setResolver) {
  return new Promise((resolve) => {
    const done = (val) => {
      setResolver(null);
      bpAbortFn = null;
      resolve(val);
    };
    setResolver(done);
    bpAbortFn = () => done(null);
    // 倒计时由主线程收到消息后启动，避免页面繁忙时在对话框出现前就超时。
    self.postMessage(message);
  });
}

// ------------------------------------------------------------ 对局主流程
async function startMatch(cfg) {
  running = false;
  stopping = false;
  bpVoteResolver = null;
  bpSwapResolver = null;
  bpAbortFn = null;
  cleanupBots();

  if (!engine) {
    engine = await createHexArenaEngine({
      locateFile: (path, prefix) => `${prefix}${path}?v=20261224.2`,
    });
  }
  if (matchActive) {
    try { engine._ha_destroy(); } catch (_) {}
    matchActive = false;
  }

  humanSlot = (cfg.humanSlot >= 0 && cfg.humanSlot < 6) ? Number(cfg.humanSlot) : -1;
  speedMul = humanSlot >= 0 ? 1 : (Number(cfg.speedMul) || 1);
  evCount = 0;
  recordReplay = Boolean(cfg.recordReplay);
  humanInput.moving = false;
  humanInput.moveDir = 0;
  humanInput.aimValid = false;
  humanInput.aimDir = 0;
  humanInput.pendingActions.length = 0;

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(4, 14);
  replayName = `live-${stamp}.txt`;

  const slots = Array.isArray(cfg.slots) ? cfg.slots : [];
  teamNames = cfg.teamNames || [];
  if (humanSlot >= 0 && slots.some((s, i) => Math.floor(i / 3) === Math.floor(humanSlot / 3) && guest(s?.id))) {
    throw new Error('日冕、月蚀仅可作为对手。');
  }
  const names = [];
  for (let p = 0; p < 6; p++) {
    if (p === humanSlot) {
      names.push(String(cfg.humanName || 'Player').replace(/[|\r\n]+/g, '_').slice(0, 20) || 'Player');
    } else {
      const s = slots[p] || { id: 'baseline', name: 'baseline' };
      names.push(String(s.name || s.id || `Bot${p + 1}`).replace(/[|\r\n]+/g, '_').slice(0, 24));
    }
  }

  const seedNum = Math.max(1, Number(cfg.seed) || 1);
  const seedLo = seedNum >>> 0;
  const seedHi = Math.floor(seedNum / 4294967296) >>> 0;
  const steps = Math.max(100, Math.min(7200, Number(cfg.steps) || 3000));

  callStrArg(engine, engine._ha_create, seedLo, seedHi, steps, humanSlot, names.join('|'), validMap(cfg.mapId) ? Object.keys(maps).indexOf(cfg.mapId) : 0);
  engine._ha_set_record_replay(recordReplay ? 1 : 0);
  matchActive = true;

  // 1) 并行启动所有 AI 席位的 Wasm 实例
  await Promise.all(
    Array.from({ length: 6 }, async (_, p) => {
      if (p === humanSlot) return;
      const s = slots[p] || { id: 'baseline', module: '../wasm/bots/baseline.js' };
      bots[p] = await spawnBotInstance(s);
      const hdr = retStr(engine, engine._ha_get_init_header(p));
      bots[p].pushInput(hdr);
    })
  );

  // 2) BP 阶段 1：收集初始配装
  if (humanSlot >= 0) {
    const lo = cfg.loadout || {};
    const loStr = `${lo.body ?? 1} ${lo.main ?? 2} ${lo.sub ?? 0} ${lo.move ?? 0} ${lo.def ?? 0} ${lo.ult ?? 0}`;
    callStrArg(engine, engine._ha_set_init_loadout, humanSlot, loStr);
  }
  await Promise.all(
    Array.from({ length: 6 }, async (_, p) => {
      if (p === humanSlot || !bots[p]) return;
      const line = await withTimeout(bots[p].readOutputLine(), 2500, '');
      if (line) callStrArg(engine, engine._ha_set_init_loadout, p, line);
    })
  );

  // 3) BP 阶段 2：下发初始配装并收集换人沟通整数
  for (let p = 0; p < 6; p++) {
    if (p !== humanSlot && bots[p]) {
      bots[p].pushInput(retStr(engine, engine._ha_get_draft_loadouts(p)));
    }
  }
  await Promise.all(
    Array.from({ length: 6 }, async (_, p) => {
      if (p === humanSlot || !bots[p]) return;
      const line = await withTimeout(bots[p].readOutputLine(), 1500, '0');
      callStrArg(engine, engine._ha_set_draft_msg, p, line);
    })
  );

  // 4) 下发队内沟通整数并读取 AI 换装申请，即使关闭 BP 也要完成协议握手。
  for (let p = 0; p < 6; p++) {
    if (p !== humanSlot && bots[p]) {
      bots[p].pushInput(retStr(engine, engine._ha_get_draft_msgs(p)));
    }
  }
  const botReqLines = new Array(6).fill('');
  await Promise.all(
    Array.from({ length: 6 }, async (_, p) => {
      if (p === humanSlot || !bots[p]) return;
      botReqLines[p] = await withTimeout(bots[p].readOutputLine(), 1500, '');
    })
  );

  if (stopping) {
    finishMatch(false, true);
    return;
  }

  if (cfg.enableBp) {
    const initLoadouts = parseLoadoutsText(retStr(engine, engine._ha_get_draft_loadouts(0)));
    const seats = names.map((name, s) => ({ name, type: s === humanSlot ? 'human' : 'bot', slot: s }));
    const rawVote = await waitBpResponse({
      type: 'bp_vote_start',
      timeoutMs: 10000,
      initLoadouts,
      seats,
      humanSlot,
      series: cfg.seriesInfo || null,
    }, (fn) => { bpVoteResolver = fn; });

    if (stopping) {
      finishMatch(false, true);
      return;
    }
    const myTeam = humanSlot < 0 ? -1 : Math.floor(humanSlot / 3);
    const chosenTarget = myTeam >= 0 && Number.isInteger(rawVote) && Math.floor(rawVote / 3) === myTeam
      ? rawVote : -1;

    // 全 AI 队伍自动换装，玩家所在队伍只放行玩家选中的席位。
    for (let p = 0; p < 6; p++) {
      if (p === humanSlot || !botReqLines[p]) continue;
      const pTeam = p < 3 ? 0 : 1;
      if (pTeam !== myTeam || chosenTarget === p) {
        callStrArg(engine, engine._ha_set_req_loadout, p, botReqLines[p]);
      }
    }

    if (humanSlot >= 0 && chosenTarget === humanSlot) {
      const swappedLo = await waitBpResponse({
        type: 'bp_swap_start',
        timeoutMs: 10000,
        swapSlots: [humanSlot],
        initLoadouts,
        humanSlot,
        series: cfg.seriesInfo || null,
      }, (fn) => { bpSwapResolver = fn; });
      if (stopping) {
        finishMatch(false, true);
        return;
      }
      if (swappedLo && typeof swappedLo === 'object') {
        const loStr = `${swappedLo.body ?? 1} ${swappedLo.main ?? 2} ${swappedLo.sub ?? 0} ${swappedLo.move ?? 0} ${swappedLo.def ?? 0} ${swappedLo.ult ?? 0}`;
        callStrArg(engine, engine._ha_set_req_loadout, humanSlot, loStr);
      }
    }
    self.postMessage({ type: 'bp_done', chosenTarget });
  }

  // 5) 裁决最终配装并通知前端开局
  engine._ha_finalize_draft();
  for (let p = 0; p < 6; p++) {
    if (p !== humanSlot && bots[p]) {
      bots[p].pushInput(retStr(engine, engine._ha_get_final_loadouts(p)));
    }
  }

  const startPayload = JSON.parse(retStr(engine, engine._ha_get_start_json()));
  startPayload.teamNames = teamNames;
  startPayload.replayName = recordReplay ? replayName : '';
  self.postMessage({ type: 'started', payload: startPayload });

  running = true;
  runLoop();
}

async function runLoop() {
  let nextTickTime = performance.now();
  let completedNormally = false;

  try {
    while (running && !stopping && engine && !engine._ha_is_over()) {
      const tickMs = (humanSlot < 0 && speedMul <= 0) ? 0 : (50 / Math.max(0.25, speedMul));
      if (tickMs > 0) {
        const now = performance.now();
        const wait = nextTickTime - now;
        if (wait > 2) {
          await new Promise((r) => setTimeout(r, Math.min(wait, 20)));
          continue;
        }
        nextTickTime += tickMs;
        if (performance.now() - nextTickTime > 250) {
          nextTickTime = performance.now() + tickMs;
        }
      }

      // 下发本刻观测并并行等待各 AI 返回行动（单刻上限 35 ms 防止个别 AI 卡死）
      for (let p = 0; p < 6; p++) {
        if (p !== humanSlot && bots[p]) {
          bots[p].pushInput(retStr(engine, engine._ha_get_bot_obs(p)));
        }
      }
      await Promise.all(
        Array.from({ length: 6 }, async (_, p) => {
          if (p === humanSlot || !bots[p]) return;
          const line = await withTimeout(bots[p].readOutputLine(), 35, '0 0 0 0 0');
          callStrArg(engine, engine._ha_set_bot_action, p, line);
        })
      );

      // 读取真人当前输入
      let k = 0, a0 = 0, a1 = 0, a2 = 0;
      if (humanSlot >= 0) {
        if (humanInput.pendingActions.length > 0) {
          [k, a0, a1, a2] = humanInput.pendingActions.shift();
        } else if (humanInput.moving) {
          k = 1;
          a0 = humanInput.moveDir;
          a1 = 1000;
        }
      }

      const rawFrame = retStr(
        engine,
        engine._ha_step_tick(
          k, a0, a1, a2,
          humanInput.moving ? 1 : 0, humanInput.moveDir | 0,
          humanInput.aimValid ? 1 : 0, humanInput.aimDir | 0
        )
      );
      const fr = JSON.parse(rawFrame);
      evCount += (fr.newEvents || []).length;

      self.postMessage({
        type: 'frame',
        payload: {
          active: fr.active,
          over: fr.over,
          t: fr.t,
          humanSlot: fr.humanSlot,
          frames: [{ t: fr.t, stateLine: fr.stateLine, projLines: fr.projLines }],
          stateLine: fr.stateLine,
          projLines: fr.projLines,
          newEvents: fr.newEvents,
          evCount,
        },
      });

      if (fr.over) {
        completedNormally = true;
        break;
      }
      // 全速模式下每 20 刻让出一次事件循环，保证能响应停止按钮
      if (tickMs === 0 && (fr.t % 20 === 0)) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: err?.message || String(err) });
  } finally {
    finishMatch(completedNormally);
  }
}

function finishMatch(normal = false, skipExports = false) {
  if (!engine || !matchActive) return;
  matchActive = false;
  running = false;
  cleanupBots();
  let statLines = [];
  let replayText = '';
  if (!skipExports) {
    try {
      statLines = JSON.parse(retStr(engine, engine._ha_get_stats_json()));
      replayText = recordReplay ? retStr(engine, engine._ha_export_replay()) : '';
      if (replayText) replayText = replayText.replace('MAP_JSON ', () => `TEAM_NAMES ${JSON.stringify(teamNames)}\nMAP_JSON `);
    } catch (_) {}
  }
  try { engine._ha_destroy(); } catch (_) {}
  self.postMessage({
    type: 'stopped',
    payload: { ok: true, normal: Boolean(normal), replayName: replayText ? replayName : '', replayText, statLines },
  });
}

// ------------------------------------------------------------ 主线程消息入口
self.onmessage = (ev) => {
  const msg = ev.data || {};
  if (msg.type === 'start') {
    startMatch(msg.config || {}).catch((err) => {
      self.postMessage({ type: 'error', message: err?.message || String(err) });
    });
  } else if (msg.type === 'bp_vote') {
    if (bpVoteResolver) bpVoteResolver(Number(msg.targetSlot));
  } else if (msg.type === 'bp_swap') {
    if (bpSwapResolver) bpSwapResolver(msg.loadout || null);
  } else if (msg.type === 'input') {
    const d = msg.data || {};
    if ('moving' in d) humanInput.moving = Boolean(d.moving);
    if ('moveDir' in d && d.moveDir != null) humanInput.moveDir = Number(d.moveDir) | 0;
    if ('aimValid' in d) humanInput.aimValid = Boolean(d.aimValid);
    if ('aimDir' in d && d.aimDir != null) humanInput.aimDir = Number(d.aimDir) | 0;
    if (d.action && Number(d.action.kind) > 0 && humanInput.pendingActions.length < 8) {
      humanInput.pendingActions.push([
        Number(d.action.kind) | 0,
        Number(d.action.arg0 || 0) | 0,
        Number(d.action.arg1 || 0) | 0,
        Number(d.action.arg2 || 0) | 0,
      ]);
    }
  } else if (msg.type === 'speed') {
    if (humanSlot < 0) speedMul = Number(msg.speedMul) || 1;
  } else if (msg.type === 'stop') {
    stopping = true;
    bpAbortFn?.();
    if (!running && !bpAbortFn) finishMatch(false, true);
  }
};
