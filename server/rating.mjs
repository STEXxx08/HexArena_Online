// server/rating.mjs —— Glicko-2 快速定级与低负载 Bradley-Terry 全局拟合

export const DEFAULT_ELO = 1500;
export const DEFAULT_RD = 350;
export const DEFAULT_VOL = 0.06;
const GLICKO_SCALE = 173.7178;
const TAU = 0.5;
const EPS = 1e-6;

function g(phi) {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

function E(mu, muJ, phiJ) {
  return 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));
}

/**
 * Glicko-2 单周期更新。
 * @param {{ elo?: number, rd?: number, vol?: number }} entity
 * @param {Array<{ elo: number, rd: number, score: number }>} results  score: 1=win, 0.5=draw, 0=loss
 * @returns {{ elo: number, rd: number, vol: number }}
 */
export function updateGlicko2(entity, results) {
  const mu = ((entity.elo ?? DEFAULT_ELO) - DEFAULT_ELO) / GLICKO_SCALE;
  const phi = Math.max(30, entity.rd ?? DEFAULT_RD) / GLICKO_SCALE;
  const sigma = entity.vol ?? DEFAULT_VOL;

  if (!results || results.length === 0) {
    const phiNew = Math.min(DEFAULT_RD / GLICKO_SCALE, Math.hypot(phi, sigma));
    return {
      elo: entity.elo ?? DEFAULT_ELO,
      rd: Math.round(phiNew * GLICKO_SCALE * 10) / 10,
      vol: sigma,
    };
  }

  let vInv = 0;
  let deltaSum = 0;
  for (const r of results) {
    const muJ = ((r.elo ?? DEFAULT_ELO) - DEFAULT_ELO) / GLICKO_SCALE;
    const phiJ = Math.max(30, r.rd ?? DEFAULT_RD) / GLICKO_SCALE;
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
    const num = ex * (delta * delta - phi * phi - v - ex);
    const den = 2 * Math.pow(phi * phi + v + ex, 2);
    return num / den - (x - a) / (TAU * TAU);
  };

  let A = a;
  let B;
  if (delta * delta > phi * phi + v) {
    B = Math.log(delta * delta - phi * phi - v);
  } else {
    let k = 1;
    while (f(a - k * TAU) < 0 && k < 50) k++;
    B = a - k * TAU;
  }

  let fA = f(A);
  let fB = f(B);
  let guard = 0;
  while (Math.abs(B - A) > EPS && guard++ < 60) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA = fA / 2;
    }
    B = C;
    fB = fC;
  }
  const sigmaPrime = Math.exp(A / 2);
  const phiStar = Math.hypot(phi, sigmaPrime);
  const phiPrime = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muPrime = mu + phiPrime * phiPrime * deltaSum;

  return {
    elo: Math.round((muPrime * GLICKO_SCALE + DEFAULT_ELO) * 10) / 10,
    rd: Math.round(Math.max(35, Math.min(DEFAULT_RD, phiPrime * GLICKO_SCALE)) * 10) / 10,
    vol: Math.round(sigmaPrime * 100000) / 100000,
  };
}

/**
 * 自适应选择下一场定级/校准对手：优先选择未交手且当前 ELO 最接近、RD 较低（更可靠）的 ready bot。
 */
export function pickNextPlacementOpponent(targetBot, candidates, playedIds = new Set()) {
  const pool = candidates.filter((c) => c.id !== targetBot.id && c.status === 'ready');
  if (pool.length === 0) return null;
  const unplayed = pool.filter((c) => !playedIds.has(c.id));
  const list = unplayed.length > 0 ? unplayed : pool;

  const targetElo = targetBot.elo ?? DEFAULT_ELO;
  let best = list[0];
  let bestCost = Infinity;
  for (const c of list) {
    const diff = Math.abs((c.elo ?? DEFAULT_ELO) - targetElo);
    const rdPenalty = (c.rd ?? DEFAULT_RD) * 0.25;
    const cost = diff + rdPenalty;
    if (cost < bestCost) {
      bestCost = cost;
      best = c;
    }
  }
  return best;
}

/**
 * 低负载全局 Bradley-Terry 最大后验 (MM 迭代) 校准，消除提交顺序漂移。
 * 锚点固定 anchorId (默认 'baseline' -> 1400) 或全体均值 1500。
 */
export function globalBradleyTerryRefit(botsMap, matches, anchorId = 'baseline', anchorElo = 1400) {
  const ids = Array.from(botsMap.keys()).filter((id) => botsMap.get(id).status === 'ready');
  if (ids.length < 2 || !matches || matches.length === 0) return false;

  const idxOf = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const wins = new Float64Array(n);
  const games = new Uint32Array(n);
  const pairGames = new Map(); // "i:j" (i<j) -> count

  for (const m of matches) {
    const ia = idxOf.get(m.botA);
    const ib = idxOf.get(m.botB);
    if (ia === undefined || ib === undefined || ia === ib) continue;
    const playedAt = m.t ?? 0;
    if (playedAt < (botsMap.get(m.botA).ratingSince || 0) || playedAt < (botsMap.get(m.botB).ratingSince || 0)) continue;
    const sa = m.winner === 'A' ? 1 : (m.winner === 'B' ? 0 : 0.5);
    wins[ia] += sa;
    wins[ib] += 1 - sa;
    games[ia]++;
    games[ib]++;
    const key = ia < ib ? `${ia}:${ib}` : `${ib}:${ia}`;
    pairGames.set(key, (pairGames.get(key) || 0) + 1);
  }

  // 从当前 ELO 初始化强度，带弱正则先验防止无败/全败发散
  const PRIOR_GAMES = 1.5;
  const gamma = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const elo = botsMap.get(ids[i]).elo ?? DEFAULT_ELO;
    gamma[i] = Math.pow(10, (elo - DEFAULT_ELO) / 400);
  }

  const pairs = [];
  for (const [k, cnt] of pairGames.entries()) {
    const [a, b] = k.split(':').map(Number);
    pairs.push([a, b, cnt]);
  }
  if (pairs.length === 0) return false;

  const denom = new Float64Array(n);
  for (let iter = 0; iter < 40; iter++) {
    denom.fill(0);
    for (const [a, b, cnt] of pairs) {
      const s = gamma[a] + gamma[b];
      if (s > 0) {
        const d = cnt / s;
        denom[a] += d;
        denom[b] += d;
      }
    }
    let maxDelta = 0;
    for (let i = 0; i < n; i++) {
      // 对虚构 1500 先验对手各半胜半负 (gamma_0 = 1)
      const num = wins[i] + PRIOR_GAMES * 0.5;
      const den = denom[i] + PRIOR_GAMES / (gamma[i] + 1);
      if (den > 0) {
        const next = Math.max(0.01, Math.min(100, num / den));
        maxDelta = Math.max(maxDelta, Math.abs(next - gamma[i]) / gamma[i]);
        gamma[i] = next;
      }
    }
    if (maxDelta < 1e-4) break;
  }

  // 转回 ELO 并平移到锚点
  const rawElos = ids.map((_, i) => DEFAULT_ELO + 400 * Math.log10(gamma[i]));
  const anchorIdx = idxOf.get(anchorId);
  let shift = 0;
  if (anchorIdx !== undefined) {
    shift = anchorElo - rawElos[anchorIdx];
  } else {
    const avg = rawElos.reduce((a, b) => a + b, 0) / rawElos.length;
    shift = DEFAULT_ELO - avg;
  }

  for (let i = 0; i < n; i++) {
    const bot = botsMap.get(ids[i]);
    // 当前版本至少完成 4 局才参加全局拟合，保留快速校验后的 Glicko-2 结果。
    if (games[i] >= 4) {
      bot.elo = Math.round((rawElos[i] + shift) * 10) / 10;
    }
  }
  return true;
}
