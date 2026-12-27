// server/rating.mjs —— Glicko-2 快速定级与低负载 Bradley-Terry 全局拟合

export const DEFAULT_ELO = 1500;
export const DEFAULT_RD = 350;
export const DEFAULT_VOL = 0.06;
export const CALIBRATION_TARGET_RD = 75;
export const CALIBRATION_MIN_GAMES = 10;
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
 * Glicko-2 单周期更新（支持单条对局权重 weight，默认 1；用于三方皇冠每条两两对比 0.5 权重以保持单局总信息量=1）。
 * @param {{ elo?: number, rd?: number, vol?: number }} entity
 * @param {Array<{ elo: number, rd: number, score: number, weight?: number }>} results  score: 1=win, 0.5=draw, 0=loss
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
    const w = Number.isFinite(r.weight) && r.weight > 0 ? r.weight : 1;
    const muJ = ((r.elo ?? DEFAULT_ELO) - DEFAULT_ELO) / GLICKO_SCALE;
    const phiJ = Math.max(30, r.rd ?? DEFAULT_RD) / GLICKO_SCALE;
    const gPhi = g(phiJ);
    const eVal = E(mu, muJ, phiJ);
    vInv += w * gPhi * gPhi * eVal * (1 - eVal);
    deltaSum += w * gPhi * (r.score - eVal);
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
 * 计算三方皇冠（2v2v2）单局的守恒 Glicko-2 结果（按与第一名的分差比例分配原始加减分，单局总权重 = 1.0）：
 * - 唯一第一（如 400-300-200）：第 1 名 share = +1，第 2/3 名按距第一名的分差比 share = -d2/(d2+d3), -d3/(d2+d3)
 *   （例：400-300-200 -> +1, -1/3, -2/3 -> 同分段约 +30 / -10 / -20）；
 *   若得分全同则回退按 secondary（持冠时长/BO3总分）算分差。
 * - 两人并列第一（如 400-400-200 且次指标也相同）：并列第一各 share = +0.5（战绩记 draw），第 3 名 share = -1（记 loss）
 * - 三方全平：share = 0 / 0 / 0（全员 draw）
 * - 将 share 映射为 Glicko-2 目标得分 score = 0.5 + 0.5 * share，对手取另两队平均 ELO/RD，
 *   自然保留 ELO 差倍率与后续局内 Rating 倍率，且原始分数严格零和守恒。
 * @param {number} myIdx  0 | 1 | 2
 * @param {Array<{ primary: number, secondary?: number }>} standings
 * @param {Array<{ elo: number, rd: number }>} teamRatings
 */
export function crownPairwiseResults(myIdx, standings, teamRatings) {
  const cmp = (a, b) => {
    const pa = a?.primary ?? 0;
    const pb = b?.primary ?? 0;
    if (pa !== pb) return pa > pb ? 1 : -1;
    const sa = a?.secondary ?? 0;
    const sb = b?.secondary ?? 0;
    if (sa !== sb) return sa > sb ? 1 : -1;
    return 0;
  };
  const n = Math.min(standings.length, teamRatings.length);
  if (n <= 1) return { results: [], outcome: 'draw', avgScore: 0.5, share: 0 };

  // 找出所有并列第一的队伍索引
  let topIndices = [0];
  for (let i = 1; i < n; i++) {
    const c = cmp(standings[i], standings[topIndices[0]]);
    if (c > 0) topIndices = [i];
    else if (c === 0) topIndices.push(i);
  }

  const shares = new Array(n).fill(0);
  let outcome = 'loss';
  if (topIndices.length === n) {
    // 三方全平
    outcome = 'draw';
  } else if (topIndices.length > 1) {
    // 两人并列第一、一人落后：两个平局、一个失败；并列第一平分 +1，落后者 -1
    const winShare = 1 / topIndices.length;
    const losers = [];
    for (let i = 0; i < n; i++) {
      if (topIndices.includes(i)) shares[i] = winShare;
      else losers.push(i);
    }
    const loseShare = -1 / losers.length;
    for (const i of losers) shares[i] = loseShare;
    outcome = topIndices.includes(myIdx) ? 'draw' : 'loss';
  } else {
    // 唯一第一：第一名 +1，其余按与第一名的分差比例分摊 -1
    const winIdx = topIndices[0];
    shares[winIdx] = 1;
    const losers = [];
    for (let i = 0; i < n; i++) if (i !== winIdx) losers.push(i);
    const pTop = standings[winIdx]?.primary ?? 0;
    const sTop = standings[winIdx]?.secondary ?? 0;
    let gaps = losers.map((i) => Math.max(0, pTop - (standings[i]?.primary ?? 0)));
    let gapSum = gaps.reduce((a, b) => a + b, 0);
    if (gapSum <= 0) {
      gaps = losers.map((i) => Math.max(0, sTop - (standings[i]?.secondary ?? 0)));
      gapSum = gaps.reduce((a, b) => a + b, 0);
    }
    for (let k = 0; k < losers.length; k++) {
      shares[losers[k]] = gapSum > 0 ? -(gaps[k] / gapSum) : -(1 / losers.length);
    }
    outcome = myIdx === winIdx ? 'win' : 'loss';
  }

  // 对手实力取另两队平均 ELO 与 RD
  let sumElo = 0;
  let sumRd = 0;
  let oppCnt = 0;
  for (let j = 0; j < n; j++) {
    if (j === myIdx) continue;
    sumElo += teamRatings[j]?.elo ?? DEFAULT_ELO;
    sumRd += teamRatings[j]?.rd ?? DEFAULT_RD;
    oppCnt++;
  }
  const score = Math.max(0, Math.min(1, 0.5 + 0.5 * shares[myIdx]));
  const results = [{
    elo: oppCnt > 0 ? sumElo / oppCnt : DEFAULT_ELO,
    rd: oppCnt > 0 ? sumRd / oppCnt : DEFAULT_RD,
    score,
    weight: 1,
  }];
  return { results, outcome, avgScore: score, share: shares[myIdx] };
}

/**
 * 基于单局综合 Rating 计算 ELO 加减分浮动倍率：
 * - 胜利方（加分）：
 *   [0.8, 1.3] -> 1.0×
 *   (1.3, 2.3] -> 线性升至 2.0×（>=2.3 封顶 2.0×）
 *   [0.3, 0.8) -> 线性降至 0.5×（<=0.3 封底 0.5×）
 * - 失败方（扣分）：
 *   [0.5, 1.2] -> 1.0×
 *   [0.1, 0.5) -> 线性升至 1.8×（<=0.1 封顶 1.8×）
 *   (1.2, 2.2] -> 线性降至 0.0×（>=2.2 封底 0.0×，不扣分）
 */
export function eloRatingMultiplier(matchRating, isGain) {
  const r = Number.isFinite(matchRating) ? matchRating : 1.0;
  if (isGain) {
    if (r <= 0.3) return 0.5;
    if (r < 0.8) return 0.5 + ((r - 0.3) / 0.5) * 0.5;
    if (r <= 1.3) return 1.0;
    if (r < 2.3) return 1.0 + ((r - 1.3) / 1.0) * 1.0;
    return 2.0;
  }
  if (r <= 0.1) return 1.8;
  if (r < 0.5) return 1.8 - ((r - 0.1) / 0.4) * 0.8;
  if (r <= 1.2) return 1.0;
  if (r < 2.2) return 1.0 - ((r - 1.2) / 1.0) * 1.0;
  return 0.0;
}

/**
 * 按局内 Rating 缩放原始 Glicko-2 ELO 变化量。
 */
export function scaleEloDeltaByRating(rawDelta, matchRating) {
  if (!Number.isFinite(rawDelta) || rawDelta === 0) {
    return { delta: 0, multiplier: 1.0 };
  }
  const mult = eloRatingMultiplier(matchRating, rawDelta > 0);
  const delta = Math.round(rawDelta * mult * 10) / 10;
  return {
    delta: delta === 0 ? 0 : delta,
    multiplier: Math.round(mult * 1000) / 1000,
  };
}

/**
 * 提取目标选手在当前版本（ratingSince 之后）的按时间排序交手记录与对手频次。
 */
export function extractBotHistory(targetBot, candidates, matches = [], playedIds = new Set()) {
  const eloById = new Map(candidates.map((c) => [c.id, c.elo ?? DEFAULT_ELO]));
  const since = targetBot.ratingSince || 0;
  const playedCounts = new Map();
  for (const id of playedIds) {
    playedCounts.set(id, (playedCounts.get(id) || 0) + 1);
  }

  const relevant = [];
  let lastMatchAt = 0;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (!m) continue;
    const isA = m.botA === targetBot.id;
    const isB = m.botB === targetBot.id;
    if (!isA && !isB) continue;
    const playedAt = m.t ?? 0;
    if (playedAt > lastMatchAt) lastMatchAt = playedAt;
    if (playedAt < since) continue;
    const oppId = isA ? m.botB : m.botA;
    if (!oppId || oppId === targetBot.id) continue;
    const score = m.winner === 'draw' ? 0.5 : Number(m.winner === (isA ? 'A' : 'B'));
    relevant.push({
      idx: i,
      t: playedAt,
      oppId,
      oppElo: eloById.get(oppId) ?? DEFAULT_ELO,
      score,
    });
  }
  relevant.sort((a, b) => (a.t - b.t) || (a.idx - b.idx));
  for (const r of relevant) {
    playedCounts.set(r.oppId, (playedCounts.get(r.oppId) || 0) + 1);
  }
  return { history: relevant, playedCounts, lastMatchAt };
}

/**
 * 针对局数不足 CALIBRATION_MIN_GAMES（默认 10 局）的选手，使用二分/方向探测计算下一场目标 ELO 与方向：
 * - 首局先打高一截（+160）
 * - 赢了继续往高处探，输了往低处探；连胜/连败尚未发生方向反转时适度扩大步长
 * - 一旦发生胜负方向转换，步长折半并在已知胜负边界间折中收敛，快速锁定真实 ELO
 */
export function computeProbeTarget(targetBot, history = []) {
  const targetElo = targetBot.elo ?? DEFAULT_ELO;
  if (!history.length) {
    return { mode: 'probe', dir: 1, desiredElo: targetElo + 160, step: 160, flips: 0 };
  }

  let lowerBound = -Infinity; // 赢过的最高对手 ELO
  let upperBound = Infinity;  // 输过的最低对手 ELO
  let prevDir = 0;            // +1=赢, -1=输
  let flips = 0;
  let step = 160;

  for (const r of history) {
    if (r.score === 1) {
      lowerBound = Math.max(lowerBound, r.oppElo);
      if (prevDir === -1) {
        flips++;
        step = Math.max(40, Math.round(step * 0.55));
      } else if (prevDir === 1 && flips === 0) {
        step = Math.min(240, step + 30);
      }
      prevDir = 1;
    } else if (r.score === 0) {
      upperBound = Math.min(upperBound, r.oppElo);
      if (prevDir === 1) {
        flips++;
        step = Math.max(40, Math.round(step * 0.55));
      } else if (prevDir === -1 && flips === 0) {
        step = Math.min(240, step + 30);
      }
      prevDir = -1;
    } else {
      step = Math.max(35, Math.round(step * 0.6));
    }
  }

  const last = history[history.length - 1];
  if (last.score === 0.5) {
    return { mode: 'probe', dir: 0, desiredElo: targetElo, step, flips };
  }

  if (last.score === 1) {
    let desiredElo;
    if (flips > 0 && Number.isFinite(upperBound) && upperBound > targetElo) {
      const anchorLow = Math.max(targetElo, lowerBound);
      const mid = (anchorLow + upperBound) / 2;
      desiredElo = Math.max(targetElo + Math.round(step * 0.5), Math.min(upperBound - 15, mid));
    } else {
      desiredElo = Math.max(targetElo, last.oppElo) + step;
    }
    return { mode: 'probe', dir: 1, desiredElo, step, flips };
  }

  let desiredElo;
  if (flips > 0 && Number.isFinite(lowerBound) && lowerBound < targetElo) {
    const anchorHigh = Math.min(targetElo, upperBound);
    const mid = (lowerBound + anchorHigh) / 2;
    desiredElo = Math.min(targetElo - Math.round(step * 0.5), Math.max(lowerBound + 15, mid));
  } else {
    desiredElo = Math.min(targetElo, last.oppElo) - step;
  }
  return { mode: 'probe', dir: -1, desiredElo, step, flips };
}

/**
 * 自适应选择下一场定级/校准/加赛对手：
 * - 局数 < 10 且非 forceClose：采用二分搜索式方向探测（先打高一截，赢打高、输打低、胜负反转即折半收缩）
 * - 局数 >= 10 或 forceClose：优先选择 ELO 相近、RD 较低（可靠锚点）的对手
 * - 两种模式均避免连续重复打同一对手，并鼓励与不同对手交手以提升全局拟合连通性
 */
export function pickNextPlacementOpponent(targetBot, candidates, playedIds = new Set(), opts = {}) {
  const pool = candidates.filter((c) => c.id !== targetBot.id && c.status === 'ready');
  if (pool.length === 0) return null;

  const matches = Array.isArray(opts.matches) ? opts.matches : [];
  const minGames = opts.probeGamesThreshold ?? CALIBRATION_MIN_GAMES;
  const { history, playedCounts } = extractBotHistory(targetBot, candidates, matches, playedIds);
  const gamesCount = Math.max(targetBot.games || 0, history.length);
  const targetElo = targetBot.elo ?? DEFAULT_ELO;

  const useProbe = !opts.forceClose && gamesCount < minGames;
  const plan = useProbe
    ? computeProbeTarget(targetBot, history)
    : { mode: 'steady', dir: 0, desiredElo: targetElo, step: 0, flips: 0 };

  const lastOppId = history.length >= 1 ? history[history.length - 1].oppId : null;
  const prevOppId = history.length >= 2 ? history[history.length - 2].oppId : null;

  const hasDesiredSide = plan.dir !== 0 && pool.some((c) => (
    plan.dir > 0 ? (c.elo ?? DEFAULT_ELO) > targetElo : (c.elo ?? DEFAULT_ELO) < targetElo
  ));

  let best = pool[0];
  let bestCost = Infinity;
  for (const c of pool) {
    const cElo = c.elo ?? DEFAULT_ELO;
    const diff = Math.abs(cElo - plan.desiredElo);
    const rdPenalty = (c.rd ?? DEFAULT_RD) * 0.25;
    const repeatCount = playedCounts.get(c.id) || 0;
    const repeatPenalty = repeatCount * (useProbe ? 140 : 95);
    const recentPenalty = c.id === lastOppId ? 260 : (c.id === prevOppId ? 110 : 0);
    let dirPenalty = 0;
    if (hasDesiredSide) {
      const onRightSide = plan.dir > 0 ? cElo > targetElo : cElo < targetElo;
      if (!onRightSide) dirPenalty = 120;
    }
    const cost = diff + rdPenalty + repeatPenalty + recentPenalty + dirPenalty;
    if (cost < bestCost) {
      bestCost = cost;
      best = c;
    }
  }
  return best;
}

/**
 * 计算空闲校准队列优先级（分值越高越先安排补赛）：
 * - 玩家上传程序优先级最高，其次内置 solo 选手，再次官方陪练锚点
 * - 仍处于定级态（provisional）、局数少于 10、RD 高于 75 的选手获得额外权重
 * - 结合距离上次对局时长做防饥饿加权，避免单只选手长期独占空闲窗口
 */
export function computeCalibrationPriority(bot, lastMatchAt = 0, now = Date.now()) {
  const rd = bot.rd ?? DEFAULT_RD;
  const games = bot.games || 0;
  let score = 0;
  if (bot.tier === 'user') score += 120;
  else if (bot.tier === 'solo') score += 15;

  if (rd > 130 || games < 4) score += 55;
  if (games < CALIBRATION_MIN_GAMES) score += (CALIBRATION_MIN_GAMES - games) * 16;
  if (rd > CALIBRATION_TARGET_RD) score += (rd - CALIBRATION_TARGET_RD) * 1.4;

  const refTs = lastMatchAt || bot.updatedAt || bot.createdAt || now;
  const idleMinutes = Math.max(0, (now - refTs) / 60000);
  score += Math.min(40, idleMinutes * 0.5);
  return Math.round(score * 10) / 10;
}

/**
 * 极值排名主动出赛过滤：
 * 榜单最高 3 名与最低 3 名若最近已与当前排名「前后各 2 名」邻居均交手过（且为双方当前版本），
 * 则不再被空闲调度主动选中出赛（仍可被其他选手匹配挑战，一旦出现新邻居或邻居更新即自动恢复）。
 */
export function shouldSkipProactiveCalibration(bot, rankedReadyBots, matches = [], opts = {}) {
  const edgeRankCount = opts.edgeRankCount ?? 3;
  const neighborWindow = opts.neighborWindow ?? 2;
  const recentMatchesLimit = opts.recentMatchesLimit ?? 20;

  const n = rankedReadyBots.length;
  if (n < edgeRankCount * 2) return false;
  const rankIdx = rankedReadyBots.findIndex((b) => b.id === bot.id);
  if (rankIdx < 0) return false;

  const isTop = rankIdx < edgeRankCount;
  const isBottom = rankIdx >= n - edgeRankCount;
  if (!isTop && !isBottom) return false;

  const neighbors = [];
  const lo = Math.max(0, rankIdx - neighborWindow);
  const hi = Math.min(n - 1, rankIdx + neighborWindow);
  for (let i = lo; i <= hi; i++) {
    if (i !== rankIdx) neighbors.push(rankedReadyBots[i]);
  }
  if (neighbors.length === 0) return false;

  // 收集该选手最近 recentMatchesLimit 场对局（按时间倒序）
  const recent = [];
  for (let i = matches.length - 1; i >= 0 && recent.length < recentMatchesLimit; i--) {
    const m = matches[i];
    if (!m) continue;
    if (m.botA === bot.id || m.botB === bot.id) {
      recent.push(m);
    }
  }
  if (recent.length < neighbors.length) return false;

  for (const nb of neighbors) {
    const minT = Math.max(bot.ratingSince || 0, nb.ratingSince || 0);
    const playedRecently = recent.some((m) => (
      ((m.botA === bot.id && m.botB === nb.id) || (m.botB === bot.id && m.botA === nb.id))
      && (m.t ?? 0) >= minT
    ));
    if (!playedRecently) return false;
  }
  return true;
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
  const games = new Float64Array(n);
  const pairGames = new Map(); // "i:j" (i<j) -> weighted count

  for (const m of matches) {
    const ia = idxOf.get(m.botA);
    const ib = idxOf.get(m.botB);
    if (ia === undefined || ib === undefined || ia === ib) continue;
    const playedAt = m.t ?? 0;
    if (playedAt < (botsMap.get(m.botA).ratingSince || 0) || playedAt < (botsMap.get(m.botB).ratingSince || 0)) continue;
    const w = Number.isFinite(m.weight) && m.weight > 0 ? m.weight : 1;
    const sa = m.winner === 'A' ? 1 : (m.winner === 'B' ? 0 : 0.5);
    wins[ia] += w * sa;
    wins[ib] += w * (1 - sa);
    games[ia] += w;
    games[ib] += w;
    const key = ia < ib ? `${ia}:${ib}` : `${ib}:${ia}`;
    pairGames.set(key, (pairGames.get(key) || 0) + w);
  }

  // 只有当已有足够多选手完成对局且锚点自身已入图（>=4 局）时才运行全局拟合，
  // 避免赛季初期大量未赛/少赛选手与未赛锚点导致全胜强队被强行拉低。
  const anchorIdx = idxOf.get(anchorId);
  const eligibleCount = games.reduce((acc, g) => acc + (g >= 4 ? 1 : 0), 0);
  if (eligibleCount < 8 || (anchorIdx !== undefined && games[anchorIdx] < 4)) {
    return false;
  }

  // 从当前 ELO 初始化强度，带各自先验的弱正则防止全胜/全败发散，避免把高初始分强队拉向 1500
  const PRIOR_GAMES = 1.5;
  const gamma = new Float64Array(n);
  const gammaPrior = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const bot = botsMap.get(ids[i]);
    const elo = bot.elo ?? DEFAULT_ELO;
    const priorElo = (Number.isInteger(bot.initialElo) && bot.initialElo > 0) ? bot.initialElo : DEFAULT_ELO;
    gamma[i] = Math.pow(10, (elo - DEFAULT_ELO) / 400);
    gammaPrior[i] = Math.pow(10, (priorElo - DEFAULT_ELO) / 400);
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
      // 对与自身先验同分的虚构对手各半胜半负 (gamma_0 = gammaPrior[i])
      const num = wins[i] + PRIOR_GAMES * 0.5;
      const den = denom[i] + PRIOR_GAMES / (gamma[i] + gammaPrior[i]);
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
