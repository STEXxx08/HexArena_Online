// sim-worker.js —— HexArena 多模式浏览器 WebAssembly 仿真调度 Web Worker
//
// 支持 Classic 3v3 / Payload V3 (3攻2守, 含 TURRET_AI 独立炮台实例) / Crown Lake V3b (2v2v2)
// 支持参数化共享陪练 WASM (slotCfg.args) 与玩家上传单文件自研 Bot (.js)

import {
  normalizeMode, validMap, defaultMapForMode, defaultBotForMode,
  slotActive, slotTeam, modeDefaultSteps, guest,
} from './roster.mjs?v=20261226.1';
import createHexArenaEngine from '../wasm/hexarena_engine.js?v=20261228.8';

let engine = null;
let bots = new Array(6).fill(null);
let slotConfigs = new Array(6).fill(null);
let humanTurretConfig = null;
let turretBots = [null, null]; // { owner, generation, bot, jsPolicy, faulted }
let running = false;
let stopping = false;
let matchActive = false;
let curMode = 'classic';
let speedMul = 1;
let humanSlot = -1;
let evCount = 0;
let teamNames = [];
let recordReplay = false;
let replayName = 'wasm-live.txt';
let bpVoteResolver = null;
let bpSwapResolver = null;
let bpAbortFn = null;

const humanInput = {
  moving: false,
  moveDir: 0,
  aimValid: false,
  aimDir: 0,
  pendingActions: [],
};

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

const botFactoryCache = new Map();
const SITE_ROOT = new URL('../', self.location.href);

async function loadBuiltinBotFactory(moduleUrl) {
  const relFromRoot = String(moduleUrl || 'wasm/bots/baseline.js')
    .replace(/^\.\.\//, '')
    .replace(/^\.\//, '');
  const resolved = new URL(relFromRoot, SITE_ROOT).href;
  if (botFactoryCache.has(resolved)) return botFactoryCache.get(resolved);
  const mod = await import(resolved + '?v=20261225.1');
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
  const modOpts = {
    printErr: (txt) => self.postMessage({ type: 'bot_stderr', text: String(txt) }),
  };
  if (Array.isArray(slotCfg.args) && slotCfg.args.length > 0) {
    modOpts.arguments = slotCfg.args.slice();
  }
  if (!slotCfg.customCode) {
    modOpts.locateFile = (path, prefix) => (/^(data:|blob:|https?:)/.test(path) ? path : `${prefix}${path}?v=20261225.1`);
  }
  return await factory(modOpts);
}

const PRESET_TOWER_STYLES = {
  s2p_mid_balanced: 2,
  s2p_strong_melee: 5,
  s2p_strong_sniper: 7,
};

function segCircleDist2(ax, ay, bx, by, cx, cy) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 0) return (cx - ax) * (cx - ax) + (cy - ay) * (cy - ay);
  let t = ((cx - ax) * dx + (cy - ay) * dy) / len2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const px = ax + dx * t;
  const py = ay + dy * t;
  return (cx - px) * (cx - px) + (cy - py) * (cy - py);
}

function segIntersectsAabb(ax, ay, bx, by, x0, y0, x1, y1) {
  let tmin = 0;
  let tmax = 1;
  const dx = bx - ax;
  const dy = by - ay;
  if (Math.abs(dx) < 1e-9) {
    if (ax < x0 || ax > x1) return false;
  } else {
    let t1 = (x0 - ax) / dx;
    let t2 = (x1 - ax) / dx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  if (Math.abs(dy) < 1e-9) {
    if (ay < y0 || ay > y1) return false;
  } else {
    let t1 = (y0 - ay) / dy;
    let t2 = (y1 - ay) / dy;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  return tmin <= tmax;
}

function createBuiltinTowerPolicy(style) {
  let ox = 0;
  let oy = 0;
  let walls = [];
  let ledges = [];
  let initialized = false;
  const last = [[0, 0], [0, 0], [0, 0]];
  const vel = [[0, 0], [0, 0], [0, 0]];
  const tracked = [false, false, false];
  let focus = -1;

  const parseHeader = (headerText) => {
    const toks = String(headerText || '').trim().split(/\s+/);
    let idx = 0;
    if (toks[0] === 'HEXARENA_TURRET') idx = 2;
    idx++; // id
    ox = Number(toks[idx++] || 0);
    oy = Number(toks[idx++] || 0);
    const nw = Number(toks[idx++] || 0);
    const nl = Number(toks[idx++] || 0);
    walls = [];
    ledges = [];
    for (let i = 0; i < nw; i++) {
      walls.push([
        Number(toks[idx++] || 0),
        Number(toks[idx++] || 0),
        Number(toks[idx++] || 0),
        Number(toks[idx++] || 0),
      ]);
    }
    for (let i = 0; i < nl; i++) {
      ledges.push([
        Number(toks[idx++] || 0),
        Number(toks[idx++] || 0),
        Number(toks[idx++] || 0),
        Number(toks[idx++] || 0),
        Number(toks[idx++] || 0),
      ]);
    }
    initialized = true;
  };

  const losClear = (qx, qy, cartX, cartY, useCartCover, rad) => {
    for (const w of walls) {
      if (segIntersectsAabb(ox, oy, qx, qy, w[0] - rad, w[1] - rad, w[2] + rad, w[3] + rad)) return false;
    }
    if (useCartCover) {
      const cr = 3700 + rad;
      if (segCircleDist2(ox, oy, qx, qy, cartX, cartY) <= cr * cr) return false;
    }
    for (const lg of ledges) {
      // 台阶高向低单向通视：若射线从低处穿向高处（与台阶法向相反）则阻挡
      const [lx0, ly0, lx1, ly1, sideFlag] = lg;
      const dx = qx - ox;
      const dy = qy - oy;
      if (Math.abs(ly1 - ly0) < 1) {
        const yWall = ly0;
        const crosses = (oy - yWall) * (qy - yWall) < 0;
        if (crosses) {
          const t = (yWall - oy) / dy;
          const ix = ox + dx * t;
          if (ix >= Math.min(lx0, lx1) - rad && ix <= Math.max(lx0, lx1) + rad) {
            if ((sideFlag > 0 && oy < yWall) || (sideFlag < 0 && oy > yWall)) return false;
          }
        }
      }
    }
    return true;
  };

  const normMdeg = (deg) => {
    let m = Math.round(deg * 1000) % 360000;
    if (m < 0) m += 360000;
    return m;
  };

  return {
    init(headerText) {
      if (!initialized) parseHeader(headerText);
    },
    step(frameText) {
      const toks = String(frameText || '').trim().split(/\s+/);
      if (toks.length < 7 + 55) return '-1';
      const burst = Number(toks[3] || 0);
      const cartX = Number(toks[4] || 0);
      const cartY = Number(toks[5] || 0);
      const units = [];
      let idx = 7;
      for (let i = 0; i < 5; i++) {
        units.push({
          visible: Number(toks[idx++] || 0),
          x: Number(toks[idx++] || 0),
          y: Number(toks[idx++] || 0),
          hp: Number(toks[idx++] || 0),
          shield: Number(toks[idx++] || 0),
          body: Number(toks[idx++] || 1),
          main_weapon: Number(toks[idx++] || 0),
          invulnerable: Number(toks[idx++] || 0),
          deflect: Number(toks[idx++] || 0),
          stun: Number(toks[idx++] || 0),
          spawn: Number(toks[idx++] || 0),
        });
      }
      const high = burst === 3;
      const speed = high ? 3000 : 2000;
      const rad = high ? 800 : 500;
      let best = -1;
      let chosen = -1;
      let dir = -1;

      for (let j = 0; j < 3; j++) {
        const u = units[j];
        if (!u.visible) { tracked[j] = false; continue; }
        const px = u.x;
        const py = u.y;
        const dLast = Math.hypot(px - last[j][0], py - last[j][1]);
        if (!tracked[j] || dLast > 1400 || u.stun) {
          vel[j][0] = 0;
          vel[j][1] = 0;
        } else {
          vel[j][0] = Math.trunc((vel[j][0] * 2 + 3 * (px - last[j][0])) / 5);
          vel[j][1] = Math.trunc((vel[j][1] * 2 + 3 * (py - last[j][1])) / 5);
        }
        tracked[j] = true;
        last[j][0] = px;
        last[j][1] = py;
        const d = Math.hypot(px - ox, py - oy);
        if (u.spawn || d > 65000 || u.invulnerable > d / speed || u.deflect > d / speed) continue;

        let tx = px;
        let ty = py;
        for (let n = 0; n < 3; n++) {
          const dt = Math.min(27, Math.trunc((Math.hypot(tx - ox, ty - oy) + speed / 2) / speed));
          const mul = dt > 16 ? 4 : 5;
          tx = px + Math.trunc((vel[j][0] * dt * mul) / 5);
          ty = py + Math.trunc((vel[j][1] * dt * mul) / 5);
        }
        const clear = (qx, qy) => Math.hypot(qx - ox, qy - oy) <= 65000 && losClear(qx, qy, cartX, cartY, !high, rad);
        if (!clear(tx, ty)) {
          if (!clear(px, py) || high) continue;
          tx = px;
          ty = py;
        }
        let ally = 200000;
        for (let k = 3; k <= 4; k++) {
          if (units[k].visible) ally = Math.min(ally, Math.hypot(px - units[k].x, py - units[k].y));
        }
        const vitality = u.hp + u.shield;
        let value = 33000 - Math.trunc(d / 5) - Math.trunc(vitality / 2) + (j === focus ? 1700 : 0);
        if (Math.hypot(px - cartX, py - cartY) <= 15500) value += 6500;
        if (u.stun > d / speed) value += 8500;
        if (high) {
          const ang = Math.atan2(ty - oy, tx - ox);
          const ex = ox + Math.cos(ang) * 65000;
          const ey = oy + Math.sin(ang) * 65000;
          for (let k = 0; k < 3; k++) {
            if (k !== j && units[k].visible && !units[k].invulnerable) {
              const other = units[k];
              const uRad = other.body === 0 ? 600 : (other.body === 2 ? 1500 : 1000);
              const lim = uRad + 700;
              if (segCircleDist2(ox, oy, ex, ey, other.x, other.y) < lim * lim && clear(other.x, other.y)) {
                value += 10500;
              }
            }
          }
        }
        if (vitality <= (high ? 1800 : 900)) value += 16000;
        if (u.main_weapon === 3) value += 3500;
        if (style === 5 && ally < 10500) value += 11000;
        if (style === 6 && ally < 20000) value += 7500;
        if (style === 7 && vitality < 5000) value += 9000;
        if (style === 4 && Math.hypot(tx - cartX, ty - cartY) <= 15500) value += 4500;
        if (high && (u.deflect > 0 || u.invulnerable > 0 || (d > 57000 && Math.hypot(tx - px, ty - py) > 8500))) continue;
        if (value > best) {
          best = value;
          chosen = j;
          dir = normMdeg((Math.atan2(ty - oy, tx - ox) * 180) / Math.PI);
        }
      }
      if (chosen >= 0) focus = chosen;
      return String(dir);
    },
  };
}

function cleanupTurrets() {
  for (let i = 0; i < 2; i++) {
    if (turretBots[i]?.bot) {
      try { turretBots[i].bot.closeInput?.(); } catch (_) {}
    }
    turretBots[i] = null;
  }
}

function cleanupBots() {
  cleanupTurrets();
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
      body: Number.isFinite(parts[0]) && parts[0] >= 0 ? parts[0] : 1,
      main: Number.isFinite(parts[1]) && parts[1] >= 0 ? parts[1] : 2,
      sub: Number.isFinite(parts[2]) && parts[2] >= 0 ? parts[2] : 0,
      move: Number.isFinite(parts[3]) && parts[3] >= 0 ? parts[3] : 0,
      def: Number.isFinite(parts[4]) && parts[4] >= 0 ? parts[4] : 0,
      ult: Number.isFinite(parts[5]) && parts[5] >= 0 ? parts[5] : 0,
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
    self.postMessage(message);
  });
}

async function startMatch(cfg) {
  running = false;
  stopping = false;
  bpVoteResolver = null;
  bpSwapResolver = null;
  bpAbortFn = null;
  cleanupBots();

  if (!engine) {
    engine = await createHexArenaEngine({
      locateFile: (path, prefix) => `${prefix}${path}?v=20261228.8`,
    });
  }
  if (matchActive) {
    try { engine._ha_destroy(); } catch (_) {}
    matchActive = false;
  }

  curMode = normalizeMode(cfg.mode);
  const mapId = validMap(cfg.mapId, curMode) ? cfg.mapId : defaultMapForMode(curMode);
  const rawHuman = Number(cfg.humanSlot);
  humanSlot = (Number.isInteger(rawHuman) && slotActive(curMode, rawHuman)) ? rawHuman : -1;
  speedMul = humanSlot >= 0 ? 1 : (Number(cfg.speedMul) || 1);
  evCount = 0;
  recordReplay = Boolean(cfg.recordReplay);
  humanInput.moving = false;
  humanInput.moveDir = 0;
  humanInput.aimValid = false;
  humanInput.aimDir = 0;
  humanInput.pendingActions.length = 0;

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(4, 14);
  replayName = `live-${curMode}-${stamp}.txt`;

  const slots = Array.isArray(cfg.slots) ? cfg.slots : [];
  teamNames = cfg.teamNames || [];
  if (curMode === 'classic' && humanSlot >= 0 &&
      slots.some((s, i) => slotTeam(curMode, i) === slotTeam(curMode, humanSlot) && guest(s?.id))) {
    throw new Error('日冕、月蚀仅可作为对手。');
  }

  const defBotId = defaultBotForMode(curMode);
  humanTurretConfig = (curMode === 'payload' && (humanSlot === 3 || humanSlot === 4) &&
    cfg.humanTurretBot && cfg.humanTurretBot.kind && cfg.humanTurretBot.kind !== 'default')
    ? cfg.humanTurretBot
    : null;
  const names = [];
  for (let p = 0; p < 6; p++) {
    if (!slotActive(curMode, p)) {
      slotConfigs[p] = null;
      names.push('禁用');
      continue;
    }
    if (p === humanSlot) {
      slotConfigs[p] = null;
      names.push(String(cfg.humanName || 'Player').replace(/[|\r\n]+/g, '_').slice(0, 20) || 'Player');
    } else {
      const s = slots[p] || { id: defBotId, name: defBotId };
      slotConfigs[p] = s;
      names.push(String(s.name || s.id || `Bot${p + 1}`).replace(/[|\r\n]+/g, '_').slice(0, 24));
    }
  }

  const seedNum = Math.max(1, Number(cfg.seed) || 1);
  const seedLo = seedNum >>> 0;
  const seedHi = Math.floor(seedNum / 4294967296) >>> 0;
  const steps = Math.max(100, Math.min(7200, Number(cfg.steps) || modeDefaultSteps(curMode)));

  const ok = callStrArg(engine, engine._ha_create_ex, seedLo, seedHi, steps, humanSlot, names.join('|'), curMode, mapId);
  if (!ok) throw new Error(`引擎初始化失败: mode=${curMode}, map=${mapId}`);
  engine._ha_set_record_replay(recordReplay ? 1 : 0);
  matchActive = true;

  // 1) 并行启动有效 AI 席位的 Wasm 实例
  await Promise.all(
    Array.from({ length: 6 }, async (_, p) => {
      if (!slotActive(curMode, p) || p === humanSlot) return;
      const s = slotConfigs[p] || { id: defBotId, module: `../wasm/bots/${defBotId}.js` };
      bots[p] = await spawnBotInstance(s);
      const hdr = retStr(engine, engine._ha_get_init_header(p));
      bots[p].pushInput(hdr);
    })
  );

  // 2) BP 阶段 1：收集初始配装（Payload 守方可带 TURRET_AI）
  if (humanSlot >= 0) {
    const lo = cfg.loadout || {};
    const loStr = `${lo.body ?? 1} ${lo.main ?? 2} ${lo.sub ?? 0} ${lo.move ?? 0} ${lo.def ?? 0} ${lo.ult ?? 0}${humanTurretConfig ? ' TURRET_AI' : ''}`;
    callStrArg(engine, engine._ha_set_init_loadout, humanSlot, loStr);
  }
  await Promise.all(
    Array.from({ length: 6 }, async (_, p) => {
      if (!slotActive(curMode, p) || p === humanSlot || !bots[p]) return;
      const line = await withTimeout(bots[p].readOutputLine(), 2500, '');
      if (line) callStrArg(engine, engine._ha_set_init_loadout, p, line);
    })
  );

  // 3) BP 阶段 2：下发初始配装并收集换人沟通整数
  for (let p = 0; p < 6; p++) {
    if (slotActive(curMode, p) && p !== humanSlot && bots[p]) {
      bots[p].pushInput(retStr(engine, engine._ha_get_draft_loadouts(p)));
    }
  }
  await Promise.all(
    Array.from({ length: 6 }, async (_, p) => {
      if (!slotActive(curMode, p) || p === humanSlot || !bots[p]) return;
      const line = await withTimeout(bots[p].readOutputLine(), 1500, '0');
      callStrArg(engine, engine._ha_set_draft_msg, p, line);
    })
  );

  // 4) 下发队内沟通整数并读取 AI 换装申请
  for (let p = 0; p < 6; p++) {
    if (slotActive(curMode, p) && p !== humanSlot && bots[p]) {
      bots[p].pushInput(retStr(engine, engine._ha_get_draft_msgs(p)));
    }
  }
  const botReqLines = new Array(6).fill('');
  await Promise.all(
    Array.from({ length: 6 }, async (_, p) => {
      if (!slotActive(curMode, p) || p === humanSlot || !bots[p]) return;
      botReqLines[p] = await withTimeout(bots[p].readOutputLine(), 1500, '');
    })
  );

  if (stopping) {
    finishMatch(false, true);
    return;
  }

  if (cfg.enableBp) {
    const initLoadouts = parseLoadoutsText(retStr(engine, engine._ha_get_draft_loadouts(0)));
    const seats = names.map((name, s) => ({
      name,
      type: !slotActive(curMode, s) ? 'disabled' : (s === humanSlot ? 'human' : 'bot'),
      slot: s,
    }));
    const rawVote = await waitBpResponse({
      type: 'bp_vote_start',
      mode: curMode,
      payloadHalf: cfg.payloadHalf ?? null,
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
    const myTeam = humanSlot < 0 ? -1 : slotTeam(curMode, humanSlot);
    const chosenTarget = myTeam >= 0 && Number.isInteger(rawVote) && slotActive(curMode, rawVote) &&
      slotTeam(curMode, rawVote) === myTeam ? rawVote : -1;

    for (let p = 0; p < 6; p++) {
      if (!slotActive(curMode, p) || p === humanSlot || !botReqLines[p]) continue;
      const pTeam = slotTeam(curMode, p);
      if (pTeam !== myTeam || chosenTarget === p) {
        callStrArg(engine, engine._ha_set_req_loadout, p, botReqLines[p]);
      }
    }

    if (humanSlot >= 0 && chosenTarget === humanSlot) {
      const swappedLo = await waitBpResponse({
        type: 'bp_swap_start',
        mode: curMode,
        payloadHalf: cfg.payloadHalf ?? null,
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
    if (slotActive(curMode, p) && p !== humanSlot && bots[p]) {
      bots[p].pushInput(retStr(engine, engine._ha_get_final_loadouts(p)));
    }
  }

  const startPayload = JSON.parse(retStr(engine, engine._ha_get_start_json()));
  startPayload.teamNames = teamNames;
  startPayload.payloadHalf = cfg.payloadHalf ?? null;
  startPayload.half0Meta = cfg.half0Meta || null;
  startPayload.replayName = recordReplay ? replayName : '';
  self.postMessage({ type: 'started', payload: startPayload });

  running = true;
  runLoop();
}

async function stepTurretAIs() {
  if (curMode !== 'payload') return;
  let list;
  try {
    list = JSON.parse(retStr(engine, engine._ha_get_turret_obs_json()));
  } catch (_) {
    return;
  }
  if (!Array.isArray(list)) return;

  await Promise.all(list.map(async (item) => {
    const id = item.id;
    if (id !== 0 && id !== 1) return;
    const cur = turretBots[id];
    if (!item.active) {
      if (cur?.bot) {
        try { cur.bot.closeInput?.(); } catch (_) {}
      }
      turretBots[id] = null;
      return;
    }
    const needRespawn = !cur || cur.owner !== item.owner || cur.generation !== item.generation;
    if (needRespawn) {
      if (cur?.bot) {
        try { cur.bot.closeInput?.(); } catch (_) {}
      }
      const cfg = item.owner === humanSlot ? humanTurretConfig : slotConfigs[item.owner];
      if (!cfg) {
        turretBots[id] = { owner: item.owner, generation: item.generation, bot: null, jsPolicy: null, faulted: true };
        return;
      }
      const presetStyle = cfg.kind === 'preset' ? PRESET_TOWER_STYLES[cfg.id] : undefined;
      if (presetStyle !== undefined) {
        const jsPolicy = createBuiltinTowerPolicy(presetStyle);
        jsPolicy.init(item.header || '');
        turretBots[id] = { owner: item.owner, generation: item.generation, bot: null, jsPolicy, faulted: false };
      } else {
        try {
          const bot = await spawnBotInstance(cfg);
          turretBots[id] = { owner: item.owner, generation: item.generation, bot, jsPolicy: null, faulted: false };
          bot.pushInput((item.header || '') + (item.frame || ''));
        } catch (_) {
          turretBots[id] = { owner: item.owner, generation: item.generation, bot: null, jsPolicy: null, faulted: true };
          return;
        }
      }
    } else if (cur.faulted || (!cur.bot && !cur.jsPolicy)) {
      return;
    } else if (cur.bot) {
      cur.bot.pushInput(item.frame || '');
    }

    const inst = turretBots[id];
    if (!inst || inst.faulted) return;
    if (inst.jsPolicy) {
      const ans = inst.jsPolicy.step(item.frame || '');
      if (ans) callStrArg(engine, engine._ha_set_turret_order, id, ans);
      return;
    }
    if (!inst.bot) return;
    const ans = await withTimeout(inst.bot.readOutputLine(), 25, '');
    if (!ans) {
      inst.faulted = true;
      try { inst.bot.closeInput?.(); } catch (_) {}
      inst.bot = null;
      return;
    }
    callStrArg(engine, engine._ha_set_turret_order, id, ans);
  }));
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

      for (let p = 0; p < 6; p++) {
        if (slotActive(curMode, p) && p !== humanSlot && bots[p]) {
          bots[p].pushInput(retStr(engine, engine._ha_get_bot_obs(p)));
        }
      }
      engine._ha_commit_obs_tick?.();

      const tasks = Array.from({ length: 6 }, async (_, p) => {
        if (!slotActive(curMode, p) || p === humanSlot || !bots[p]) return;
        const line = await withTimeout(bots[p].readOutputLine(), 35, '0 0 0 0 0');
        callStrArg(engine, engine._ha_set_bot_action, p, line);
      });
      if (curMode === 'payload') tasks.push(stepTurretAIs());
      await Promise.all(tasks);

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
          mode: fr.mode || curMode,
          t: fr.t,
          humanSlot: fr.humanSlot,
          scoreA: fr.scoreA,
          scoreB: fr.scoreB,
          scoreC: fr.scoreC,
          cartProgress: fr.cartProgress,
          cartBest: fr.cartBest,
          cartFinished: fr.cartFinished,
          crownHold: fr.crownHold,
          frames: [{ t: fr.t, stateLine: fr.stateLine, projLines: fr.projLines, extLines: fr.extLines || [] }],
          stateLine: fr.stateLine,
          projLines: fr.projLines,
          extLines: fr.extLines || [],
          newEvents: fr.newEvents,
          evCount,
        },
      });

      if (fr.over) {
        completedNormally = true;
        break;
      }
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
