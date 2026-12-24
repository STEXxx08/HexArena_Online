// bench-worker.js —— 浏览器端零服务器负载本地快速 Glicko-2 评测 Worker

import createHexArenaEngine from '../wasm/hexarena_engine.js?v=20261224.2';

const DEFAULT_ELO = 1500;
const DEFAULT_RD = 350;
const DEFAULT_VOL = 0.06;
const GLICKO_SCALE = 173.7178;
const TAU = 0.5;

const DEFAULT_ANCHORS = [
  { id: 'rookie', name: 'rookie', elo: 1200, rd: 110, module: './wasm/bots/rookie.js' },
  { id: 'baseline', name: 'baseline', elo: 1400, rd: 110, module: './wasm/bots/baseline.js' },
  { id: 'mid_balanced', name: 'mid_balanced', elo: 1500, rd: 110, module: './wasm/bots/mid_balanced.js' },
  { id: 'mid_extreme_top', name: 'mid_extreme_top', elo: 1540, rd: 110, module: './wasm/bots/mid_extreme_top.js' },
  { id: 'strong_balanced', name: 'strong_balanced', elo: 1650, rd: 110, module: './wasm/bots/strong_balanced.js' },
  { id: 'strong_sniper', name: 'strong_sniper', elo: 1680, rd: 110, module: './wasm/bots/strong_sniper.js' },
  { id: 'Deepseek', name: 'Deepseek', elo: 1730, rd: 120, module: './wasm/bots/Deepseek.js' },
  { id: '6_2-Sol', name: '6.2-Sol', elo: 1790, rd: 120, module: './wasm/bots/6_2-Sol.js' },
  { id: 'Neon', name: 'Neon', elo: 1850, rd: 120, module: './wasm/bots/Neon.js' },
];

function g(phi) { return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI)); }
function E(mu, muJ, phiJ) { return 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ))); }

function updateGlicko2(entity, results) {
  const mu = ((entity.elo ?? DEFAULT_ELO) - DEFAULT_ELO) / GLICKO_SCALE;
  const phi = Math.max(30, entity.rd ?? DEFAULT_RD) / GLICKO_SCALE;
  const sigma = entity.vol ?? DEFAULT_VOL;
  let vInv = 0, deltaSum = 0;
  for (const r of results) {
    const muJ = (r.elo - DEFAULT_ELO) / GLICKO_SCALE;
    const phiJ = Math.max(30, r.rd) / GLICKO_SCALE;
    const gPhi = g(phiJ);
    const eVal = E(mu, muJ, phiJ);
    vInv += gPhi * gPhi * eVal * (1 - eVal);
    deltaSum += gPhi * (r.score - eVal);
  }
  const v = 1 / Math.max(1e-9, vInv);
  const delta = v * deltaSum;
  const a = Math.log(sigma * sigma);
  const f = (x) => {
    const ex = Math.exp(x);
    return (ex * (delta * delta - phi * phi - v - ex)) / (2 * Math.pow(phi * phi + v + ex, 2)) - (x - a) / (TAU * TAU);
  };
  let A = a, B = delta * delta > phi * phi + v ? Math.log(delta * delta - phi * phi - v) : a - TAU;
  let k = 1;
  while (B === a - TAU && f(a - k * TAU) < 0 && k < 50) { k++; B = a - k * TAU; }
  let fA = f(A), fB = f(B), guard = 0;
  while (Math.abs(B - A) > 1e-6 && guard++ < 60) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) { A = B; fA = fB; } else { fA /= 2; }
    B = C; fB = fC;
  }
  const sigmaP = Math.exp(A / 2);
  const phiS = Math.hypot(phi, sigmaP);
  const phiP = 1 / Math.sqrt(1 / (phiS * phiS) + 1 / v);
  const muP = mu + phiP * phiP * deltaSum;
  return {
    elo: Math.round((muP * GLICKO_SCALE + DEFAULT_ELO) * 10) / 10,
    rd: Math.round(Math.max(35, Math.min(DEFAULT_RD, phiP * GLICKO_SCALE)) * 10) / 10,
    vol: sigmaP,
  };
}

let engine = null;
let aborted = false;
const SITE_ROOT = new URL('../', self.location.href);
const factoryCache = new Map();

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
    if (typeof a === 'string') { const p = allocStr(mod, a); ptrs.push(p); return p; }
    return a;
  });
  try { return fn(...mapped); } finally { for (const p of ptrs) mod._free(p); }
}
const retStr = (mod, ptr) => (ptr ? mod.UTF8ToString(ptr) : '');
function withTimeout(promise, ms, fallback = '') {
  let tm = null;
  return Promise.race([
    promise.finally(() => { if (tm) clearTimeout(tm); }),
    new Promise((r) => { tm = setTimeout(() => r(fallback), ms); }),
  ]);
}

async function loadFactory(botCfg) {
  if (botCfg.customCode) {
    const blobUrl = URL.createObjectURL(new Blob([botCfg.customCode], { type: 'text/javascript' }));
    try {
      const mod = await import(blobUrl);
      const fn = mod.default || mod.createHexArenaBot;
      if (typeof fn !== 'function') throw new Error('无效的单文件 .js Bot');
      return fn;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }
  const rel = String(botCfg.module || `wasm/bots/${botCfg.id}.js`).replace(/^\.\.\//, '').replace(/^\.\//, '');
  const url = new URL(rel, SITE_ROOT).href;
  if (factoryCache.has(url)) return factoryCache.get(url);
  const mod = await import(url + '?v=20261224.2');
  const fn = mod.default || mod.createHexArenaBot;
  factoryCache.set(url, fn);
  return fn;
}

async function runOneMatch(userFactory, oppFactory, asBlue, seed, steps) {
  if (!engine) engine = await createHexArenaEngine({ locateFile: (p, dir) => dir + p + '?v=20261224.2' });
  callStrArg(engine, engine._ha_create, seed >>> 0, 0, steps, -1, 'U1|U2|U3|O1|O2|O3', 0);

  const bots = await Promise.all(
    Array.from({ length: 6 }, async (_, p) => {
      const isUser = asBlue ? p < 3 : p >= 3;
      const fn = isUser ? userFactory : oppFactory;
      const inst = await fn(isUser
        ? { printErr: () => {} }
        : { locateFile: (p, dir) => (/^(data:|blob:|https?:)/.test(p) ? p : `${dir}${p}?v=20261224.2`), printErr: () => {} });
      inst.pushInput(retStr(engine, engine._ha_get_init_header(p)));
      return inst;
    })
  );

  try {
    await Promise.all(bots.map(async (b, p) => {
      const ln = await withTimeout(b.readOutputLine(), 2500, '');
      if (ln) callStrArg(engine, engine._ha_set_init_loadout, p, ln);
    }));
    for (let p = 0; p < 6; p++) bots[p].pushInput(retStr(engine, engine._ha_get_draft_loadouts(p)));
    await Promise.all(bots.map(async (b, p) => {
      const ln = await withTimeout(b.readOutputLine(), 1500, '0');
      callStrArg(engine, engine._ha_set_draft_msg, p, ln);
    }));
    for (let p = 0; p < 6; p++) bots[p].pushInput(retStr(engine, engine._ha_get_draft_msgs(p)));
    await Promise.all(bots.map(async (b, p) => {
      const ln = await withTimeout(b.readOutputLine(), 1500, '');
      if (ln) callStrArg(engine, engine._ha_set_req_loadout, p, ln);
    }));
    engine._ha_finalize_draft();
    for (let p = 0; p < 6; p++) bots[p].pushInput(retStr(engine, engine._ha_get_final_loadouts(p)));

    let scoreA = 0, scoreB = 0;
    for (let t = 0; t < steps; t++) {
      if (aborted || engine._ha_is_over()) break;
      for (let p = 0; p < 6; p++) bots[p].pushInput(retStr(engine, engine._ha_get_bot_obs(p)));
      await Promise.all(bots.map(async (b, p) => {
        const ln = await withTimeout(b.readOutputLine(), 50, '0 0 0 0 0');
        callStrArg(engine, engine._ha_set_bot_action, p, ln);
      }));
      const fr = JSON.parse(retStr(engine, engine._ha_step_tick(0, 0, 0, 0, 0, 0, 0, 0)));
      const seg0 = (fr.stateLine || '').split('|')[0].trim().split(/\s+/);
      scoreA = parseInt(seg0[2], 10) || 0;
      scoreB = parseInt(seg0[3], 10) || 0;
      if (fr.over) break;
      if (t % 30 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    return { scoreA, scoreB };
  } finally {
    for (const b of bots) { try { b.closeInput?.(); } catch (_) {} }
    engine._ha_destroy();
  }
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  if (msg.type === 'abort') {
    aborted = true;
    return;
  }
  if (msg.type !== 'start') return;
  aborted = false;
  try {
    const userCode = msg.customCode;
    const steps = Math.max(200, Math.min(3000, Number(msg.steps) || 3000));
    const totalGames = Math.max(1, Math.min(8, Number(msg.games) || 6));
    const anchors = Array.isArray(msg.anchors) && msg.anchors.length ? msg.anchors : DEFAULT_ANCHORS;

    const userFactory = await loadFactory({ customCode: userCode });
    let state = { elo: DEFAULT_ELO, rd: DEFAULT_RD, vol: DEFAULT_VOL };
    const played = new Set();
    const results = [];

    for (let g = 0; g < totalGames; g++) {
      if (aborted) throw new Error('已取消本地评测');
      const unplayed = anchors.filter((a) => !played.has(a.id));
      const pool = unplayed.length ? unplayed : anchors;
      let opp = pool[0], bestDiff = Infinity;
      for (const a of pool) {
        const d = Math.abs((a.elo ?? 1500) - state.elo);
        if (d < bestDiff) { bestDiff = d; opp = a; }
      }
      played.add(opp.id);

      const oppFactory = await loadFactory(opp);
      const asBlue = g % 2 === 0;
      const seed = (Date.now() ^ (g * 9973)) >>> 0 || (g + 1);
      const { scoreA, scoreB } = await runOneMatch(userFactory, oppFactory, asBlue, seed, steps);
      const userScore = asBlue ? scoreA : scoreB;
      const oppScore = asBlue ? scoreB : scoreA;
      const matchScore = userScore > oppScore ? 1 : (userScore < oppScore ? 0 : 0.5);

      state = updateGlicko2(state, [{ elo: opp.elo ?? 1500, rd: opp.rd ?? 110, score: matchScore }]);
      const rec = {
        game: g + 1,
        total: totalGames,
        side: asBlue ? '蓝' : '红',
        oppId: opp.id,
        oppName: opp.name,
        oppElo: Math.round(opp.elo ?? 1500),
        userScore,
        oppScore,
        outcome: matchScore === 1 ? '胜' : (matchScore === 0 ? '负' : '平'),
        elo: Math.round(state.elo),
        rd: Math.round(state.rd),
      };
      results.push(rec);
      self.postMessage({ type: 'progress', payload: rec });
    }

    self.postMessage({
      type: 'done',
      payload: { elo: Math.round(state.elo), rd: Math.round(state.rd), results },
    });
  } catch (err) {
    self.postMessage({ type: 'error', message: err?.message || String(err) });
  }
};
