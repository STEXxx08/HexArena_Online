// Column order follows dev/arena.cpp and DamageSource in dev/hexarena.hpp.
export const damageLabels = ['能量弹', '狙击', '利刃', '陷阱', '致命激光', '死亡宣告', '其他'];
export const hitLabels = ['武器/死宣命中', '弹道被偏转', '弹道撞墙', '弹道超程', '技能落空', '前摇规避（防守方）'];
export const commandLabels = ['空操作', '移动', '主武器', '副武器', '武器技能', '位移技能', '防御技能', '大招'];
export const resultLabels = ['执行成功', '取消', '落空', '拒绝'];
export const reasonLabels = new Map([
  ['cancel_by_move', '移动取消前摇'], ['cancel_by_stun', '眩晕取消前摇'], ['cancel_by_action', '其他动作取消'],
  ['cancel_by_death', '死亡取消'], ['heal_target_full', '治疗目标已满血'], ['heal_target_dead', '治疗目标已阵亡'],
  ['heal_out_of_range', '治疗目标超出射程'], ['out_of_range', '超出射程'], ['wall_hit', '弹道撞墙'],
  ['deflected', '弹道被偏转'], ['whiff_no_hit', '未命中'],
]);
const statFormats = new Map([
  ['DMG_SRC', ['damageSources', 7, 7]],
  ['HIT_STAT', ['hitStats', 6, 6]],
  ['ADV_STAT', ['advancedStats', 9, 13]],
  ['MODE_STAT', ['modeStats', 6, 6]],
  ['TACTIC_STAT', ['tacticStats', 3, 3]],
]);

export function slotName(slot, mode = 'classic') {
  if (slot < 0 || slot >= 6) return String(slot);
  if (mode === 'crown') return `${['A', 'B', 'C'][Math.floor(slot / 2)]}${(slot % 2) + 1}`;
  return `${slot < 3 ? 'A' : 'B'}${(slot % 3) + 1}`;
}

export function createReplayDetails() {
  return { initLoadouts: [], draftSwap: [-1, -1], draftDetails: [], seriesMeta: null, commands: [],
    damageSources: [], hitStats: [], advancedStats: [], modeStats: [], tacticStats: [] };
}

export function readReplayDetail(raw, details) {
  const tag = raw.slice(0, raw.indexOf(' '));
  if (tag === 'INIT_PLAYER') {
    const fields = raw.split(/\s+/);
    details.initLoadouts[Number(fields[1])] = fields.slice(4, 10).map(Number);
  } else if (tag === 'DRAFT_SWAP') {
    details.draftSwap = raw.split(/\s+/).slice(1).map(Number);
  } else if (tag === 'DRAFT_DETAIL') {
    const [, team, slot, adjudication, candidates, requests] = raw.match(/^DRAFT_DETAIL (\d+) (-?\d+) (\S+) (\S+) (.+)$/);
    details.draftDetails[Number(team)] = {
      swappedSlot: Number(slot), adjudication, candidates: candidates === '-' ? [] : candidates.split(',').map(Number),
      requests: JSON.parse(requests),
    };
  } else if (tag === 'SERIES_META') {
    const [seriesId, roundIdx, nGames, swapSides, prevA, prevB] = raw.split(/\s+/).slice(1).map(Number);
    details.seriesMeta = { seriesId, roundIdx, nGames, swapSides: Boolean(swapSides), prevScore: [prevA, prevB] };
  } else if (tag === 'C') {
    const fields = raw.split(/\s+/);
    const [submit, execute, slot, kind, arg1, arg2, result] = fields.slice(1, 8).map(Number);
    details.commands.push({ submit, execute, slot, kind, arg1, arg2, result, reason: fields.slice(8).join(' ') });
  } else if (statFormats.has(tag)) {
    const [key, minCount, fullCount] = statFormats.get(tag);
    const [slot, ...values] = raw.split(/\s+/).slice(1).map(Number);
    if (slot >= 0 && slot < 6 && values.length >= minCount && values.length <= fullCount) {
      while (values.length < fullCount) values.push(0);
      details[key][slot] = values;
    }
  }
}

export function parseSeriesManifest(text) {
  const manifest = JSON.parse(text.replace(/^\uFEFF/, ''), (key, value, context) =>
    key === 'seed' && typeof value === 'number' ? (context?.source ?? String(value)) : value);
  const loadouts = (rows) => Array.isArray(rows) && rows.length === 6 &&
    rows.every((row) => Array.isArray(row) && row.length === 6 && row.every(Number.isInteger));
  const score = (row) => Array.isArray(row) && row.length === 2 && row.every(Number.isInteger);
  if (!manifest || !Array.isArray(manifest.rounds) || !manifest.rounds.length ||
      manifest.rounds.length !== manifest.n_games || !score(manifest.score) ||
      !Array.isArray(manifest.teams) || manifest.teams.length !== 2 ||
      !manifest.teams.every((team) => Array.isArray(team?.members))) {
    throw new Error('系列赛清单缺少局次、队伍或累计比分');
  }
  if (!manifest.rounds.every((r, index) =>
    r?.round_idx === index && typeof r.replay_file === 'string' && /^g\d+\.txt$/i.test(r.replay_file) &&
    typeof r.sides_swapped === 'boolean' && score(r.prev_score) && score(r.score) &&
    loadouts(r.init_loadouts) && loadouts(r.req_loadouts) && loadouts(r.final_loadouts) &&
    Array.isArray(r.draft) && r.draft.length === 2 && r.draft.every((d) => Array.isArray(d?.candidates)))) {
    throw new Error('系列赛清单的局次、回放文件或配装数据无效');
  }
  return manifest;
}

export function seriesSides(round) {
  return round.sides_swapped ? ['B', 'A'] : ['A', 'B'];
}

export function scoreText(score) {
  return Math.min(...score) < 0 ? '—' : score.join(' : ');
}

export function seriesRunningScore(rounds, index) {
  const cumulative = [0, 0];
  for (const round of rounds.slice(0, index + 1)) {
    cumulative[0] += round.score[round.sides_swapped ? 1 : 0];
    cumulative[1] += round.score[round.sides_swapped ? 0 : 1];
  }
  return cumulative;
}

export function contributionScores(stat, values) {
  const [
    blocked, weightedSlow, evaded, zoneTicks, suppressDamage, suppressKills, hpItems, spItems, ,
    deathSaved = 0, allyShield = 0, blessDmgSaved = 0, blessSaves = 0,
  ] = values;
  const fraction = (value, target) => Math.min(1, Math.max(0, value / target));
  return [
    25 * fraction(stat.dmgDealt / 100, 500),
    15 * fraction((stat.healDone + blocked + allyShield + deathSaved + blessDmgSaved + blessSaves * 7500) / 100, 300),
    15 * fraction((stat.stunT + weightedSlow / 100) / 20, 10),
    10 * fraction(evaded / 100, 250),
    25 * (0.5 * fraction(zoneTicks / 20, 20) + 0.3 * fraction(suppressDamage / 100, 250) + 0.2 * fraction(suppressKills, 2)),
    10 * fraction(hpItems + spItems, 5),
  ];
}

export const ratingPartMeta = {
  adv: ['战损', '输出', '支援', '控制', '占点', '战术'],
  advPayloadAtk: ['战损', '输出', '支援', '控制', '推车', '战术'],
  advPayloadDef: ['战损', '输出', '支援', '控制', '守车', '战术'],
  advCrown: ['战损', '输出', '支援', '控制', '皇冠', '战术'],
  basic: ['战损', '输出', '支援', '控制', '道具'],
};
export const RATING_ITEM_ROUND_TRIP_MULTIPLIER = 1.75;
const RATING_ITEM_ROUND_TRIP_SECONDS = 7.6;

/**
 * 解析服务端/引擎输出的 statLines（STAT / ADV_STAT / MODE_STAT / TACTIC_STAT），供前后端共享计算 Rating。
 */
export function parseStatBundle(statLines) {
  const stats = new Array(6).fill(null);
  const advancedStats = new Array(6).fill(null);
  const modeStats = new Array(6).fill(null);
  const tacticStats = new Array(6).fill(null);
  if (!Array.isArray(statLines)) return { stats, advancedStats, modeStats, tacticStats };
  for (const raw of statLines) {
    if (typeof raw !== 'string') continue;
    const p = raw.trim().split(/\s+/);
    const slot = Number(p[1]);
    if (!Number.isInteger(slot) || slot < 0 || slot >= 6) continue;
    if (p[0] === 'STAT' && p.length >= 10) {
      stats[slot] = {
        dmgDealt: Number(p[2]) || 0,
        // Optional trailing STAT field in centi-HP. Older replays only have raw damage.
        ...(Number.isSafeInteger(Number(p[10])) && Number(p[10]) >= 0 ? { ratingDamage: Number(p[10]) } : {}),
        dmgTaken: Number(p[3]) || 0,
        healDone: Number(p[4]) || 0,
        stunT: Number(p[5]) || 0,
        slowT: Number(p[6]) || 0,
        kills: Number(p[7]) || 0,
        deaths: Number(p[8]) || 0,
        assists: Number(p[9]) || 0,
      };
    } else if (p[0] === 'ADV_STAT' && p.length >= 11) {
      const vals = p.slice(2).map((v) => Number(v) || 0);
      while (vals.length < 13) vals.push(0);
      advancedStats[slot] = vals.slice(0, 13);
    } else if (p[0] === 'TACTIC_STAT' && p.length === 5) {
      tacticStats[slot] = p.slice(2).map(Number);
    } else if (p[0] === 'MODE_STAT' && p.length >= 8) {
      modeStats[slot] = p.slice(2, 8).map((v) => Number(v) || 0);
    }
  }
  return { stats, advancedStats, modeStats, tacticStats };
}

/**
 * 当离线 Wasm 或历史回放缺少 MODE_STAT 行时，从逐帧状态与事件流推导等效的 modeStats[0..5]，
 * 保证离线、联机与旧回放在推车攻防和皇冠模式均有一致的模式专属 Rating。
 */
export function deriveModeStatsFromReplay(R) {
  const out = Array.from({ length: 6 }, () => [0, 0, 0, 0, 0, 0]);
  if (!R) return out;
  const mode = R.mode || R.map?.mode || 'classic';
  if (mode === 'classic') return out;
  const states = Array.isArray(R.states) ? R.states : [];
  const events = Array.isArray(R.events) ? R.events : [];

  if (mode === 'crown') {
    const holderByTick = new Map();
    for (let t = 0; t < states.length; t++) {
      const st = states[t];
      const h = st?.crown?.holder;
      if (h != null && h >= 0 && h < 6) {
        holderByTick.set(t, h);
        out[h][0] += 1; // mode_hold_t
        const hu = st.units?.[h];
        const hTeam = Math.floor(h / 2);
        if (hu && hu.alive) {
          for (let q = hTeam * 2; q < hTeam * 2 + 2; q++) {
            if (q === h) continue;
            const qu = st.units?.[q];
            if (!qu || !qu.alive) continue;
            const dx = (qu.x || 0) - (hu.x || 0);
            const dy = (qu.y || 0) - (hu.y || 0);
            if (dx * dx + dy * dy <= 24000 * 24000) out[q][4] += 1; // mode_escort_t
          }
        }
      }
    }
    for (const ev of events) {
      if (!ev) continue;
      if (ev.kind === 'crown_pick' && ev.a >= 0 && ev.a < 6 && (ev.c || 0) > 0) {
        out[ev.a][1] += 1; // mode_pickups (scoring)
      } else if (ev.kind === 'damage' && ev.a >= 0 && ev.a < 6 && ev.b >= 0 && ev.b < 6) {
        const h = holderByTick.get(ev.t) ?? holderByTick.get(ev.t - 1);
        if (h === ev.b && Math.floor(ev.a / 2) !== Math.floor(ev.b / 2)) {
          out[ev.a][2] += Number(ev.c) || 0; // mode_target_dmg
        }
      } else if (ev.kind === 'kill' && ev.a >= 0 && ev.a < 6 && ev.b >= 0 && ev.b < 6) {
        const h = holderByTick.get(ev.t) ?? holderByTick.get(ev.t - 1);
        if (h === ev.b && Math.floor(ev.a / 2) !== Math.floor(ev.b / 2)) {
          out[ev.a][3] += 1; // mode_target_kills
        }
      } else if (ev.kind === 'item' && ev.a >= 0 && ev.a < 6 && ev.b === 2) {
        out[ev.a][5] += 1; // boost pickup
      } else if (ev.kind === 'mfire' && ev.a >= 0 && ev.a < 6) {
        out[ev.a][5] += 1; // lake mortar shot
      }
    }
    return out;
  }

  if (mode === 'payload') {
    const cartR = R.map?.payload?.radius || 15500;
    const r2 = cartR * cartR;
    const halfTick = R.halfTick > 0 ? R.halfTick : 0;
    const isAtkAt = (p, t) => (halfTick > 0 && t >= halfTick) ? (p >= 3 && p < 6) : (p >= 0 && p < 3);
    const isDefAt = (p, t) => (halfTick > 0 && t >= halfTick) ? (p >= 0 && p < 2) : (p >= 3 && p < 5);
    let slowUntil = -1;
    let slowOwner = -1;
    const burstsByT = new Map();
    for (const ev of events) {
      if (!ev) continue;
      if (ev.kind === 'mfire' && ev.a >= 0 && ev.a < 6) {
        out[ev.a][1] += 1;
      } else if (ev.kind === 'mhit' && ev.a >= 0 && ev.a < 6 && ev.b >= 0 && ev.b < 6) {
        if ((ev.a < 3) !== (ev.b < 3)) out[ev.a][4] += Number(ev.c) || 0;
      } else if (ev.kind === 'mburst' && ev.a >= 0 && ev.a < 6 && isDefAt(ev.a, ev.t)) {
        if (!burstsByT.has(ev.t)) burstsByT.set(ev.t, []);
        burstsByT.get(ev.t).push(ev);
      }
    }
    const half0Len = halfTick > 0 ? halfTick : Math.max(1, R.steps || states.length || 2400);
    const half1Len = halfTick > 0 ? Math.max(1, states.length - halfTick) : half0Len;
    for (let t = 0; t < states.length; t++) {
      if (halfTick > 0 && t === halfTick) {
        slowUntil = -1;
        slowOwner = -1;
      }
      const st = states[t];
      const cart = st?.cart;
      if (!cart || !st.units) continue;
      const bursts = burstsByT.get(t);
      if (bursts) {
        for (const ev of bursts) {
          const dx = (cart.x || 0) - (ev.b || 0);
          const dy = (cart.y || 0) - (ev.c || 0);
          const dist = Math.hypot(dx, dy);
          if (dist <= 25000) {
            const dur = Math.max(16, Math.round(80 - (64 * dist) / 25000));
            if (t + dur > slowUntil) {
              slowUntil = t + dur;
              slowOwner = ev.a;
            }
          }
        }
      }
      let ca = 0, cd = 0;
      const inside = [];
      for (let p = 0; p < 6; p++) {
        const atk = isAtkAt(p, t);
        const def = isDefAt(p, t);
        if (!atk && !def) continue;
        const u = st.units[p];
        if (!u || !u.alive) continue;
        const dx = (u.x || 0) - (cart.x || 0);
        const dy = (u.y || 0) - (cart.y || 0);
        if (dx * dx + dy * dy <= r2) {
          inside.push({ p, atk });
          if (atk) ca++;
          else cd++;
        }
      }
      const diff = ca - cd;
      if (diff > 0 && t < slowUntil && slowOwner >= 0 && isDefAt(slowOwner, t)) {
        const localT = (halfTick > 0 && t >= halfTick) ? (t - halfTick) : t;
        const localSteps = (halfTick > 0 && t >= halfTick) ? half1Len : half0Len;
        const progPct = Math.max(0, Math.min(100, Math.floor(((cart.progress || 0) * 100) / 1600)));
        const timePct = Math.max(0, Math.min(100, Math.floor((localT * 100) / localSteps)));
        const stagePct = Math.floor((70 * progPct + 30 * timePct) / 100);
        out[slowOwner][5] += 15 + Math.floor((205 * stagePct * stagePct) / 10000);
      }
      for (const { p, atk } of inside) {
        if ((atk && diff > 0) || (!atk && (ca > 0 || diff < 0))) {
          out[p][0] += 1; // active push / contest ticks
        }
      }
    }
    return out;
  }
  return out;
}

function parseLoadoutSpec(loadout) {
  if (!loadout) return null;
  if (Array.isArray(loadout) && loadout.length >= 6) {
    return { body: loadout[0], main: loadout[1], sub: loadout[2], move: loadout[3], def: loadout[4], ult: loadout[5] };
  }
  if (typeof loadout === 'object' && Number.isInteger(loadout.main)) {
    return {
      body: loadout.body ?? 1,
      main: loadout.main,
      sub: loadout.sub ?? 0,
      move: loadout.move ?? 0,
      def: loadout.def ?? 0,
      ult: loadout.ult ?? 0,
    };
  }
  return null;
}

/**
 * 基于玩法模式（classic / payload 攻防 / crown 皇冠）、配装定位与分工角色，
 * 采用「核心基本功双向（高加低扣） + 战术/目标/抗压/控制/道具单向仅加分（≥0） + 单项过高与脱战刷分衰减」
 * 计算以 1.00 为参考的综合 Rating 及各分项增减。
 *
 * 设计要点：
 * - 双向项（高加低扣）：KA（助攻按定位加权）、阵亡控制（前排高单命承伤/辅助高保护最高减免 18% 阵亡扣分）、
 *   有效输出（主杖纯辅助改为单向仅加分）、纯辅助主职责支援（主杖 / 副杖+祝福）。
 * - 单向仅加分项（≥0，不因分工不同倒扣分）：
 *   保护救场（友盾/祝福免死/挡死宣）、前排抗压（单命承伤+总承伤，脆皮远程小体型不计）、规避潜伤、控制、
 *   道具拾取（带脱战参团度衰减，防纯刷道具）、以及三模式各自专属目标（推车/拆塔/迫击炮、守车/炮台、皇冠持冠/护驾/抢冠/猎冠、经典占点/压制）。
 * - 单项占比过高衰减：若某单一正向分项远高于其余正向分项之和，超额部分平滑对数衰减，防止纯刷单项。
 */
export function computePlayerRating(stat, adv, durationTicks, extraItems = 0, loadout = null, opts = null) {
  if (!stat) return { rating: 1.0, parts: [], hasAdv: false };
  const mode = (opts?.mode === 'payload' || opts?.mode === 'crown') ? opts.mode : 'classic';
  const slot = Number.isInteger(opts?.slot) ? opts.slot : -1;
  const payloadRole = mode === 'payload'
    ? (opts?.payloadRole || (slot >= 3 ? 'def' : 'atk'))
    : '';
  const isPayloadBoth = payloadRole === 'both';
  const isPayloadDef = payloadRole === 'def';
  const isPayloadAtk = payloadRole === 'atk';
  const ms = Array.isArray(opts?.modeStat) && opts.modeStat.length >= 6 ? opts.modeStat : null;

  const mins = Math.max(0.25, (durationTicks || 1200) / 1200);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const soft = (r) => (r <= 3.2 ? r : 3.2 + 2.2 * Math.log1p((r - 3.2) / 2.2));
  const softBonus = (r) => (r <= 0 ? 0 : (r <= 2.4 ? r : 2.4 + 1.5 * Math.log1p((r - 2.4) / 1.5)));
  const softDeath = (r) => (r <= 2.2 ? r : 2.2 + 0.75 * Math.log1p((r - 2.2) / 0.75));
  const lo = parseLoadoutSpec(loadout);

  const isMainStaff = Boolean(lo && lo.main === 3);
  const hasBless = Boolean(lo && lo.ult === 3);
  const hasSubStaff = Boolean(lo && lo.sub === 3);
  const hasSelfHeal = Boolean(lo && (lo.def === 2 || lo.ult === 2));
  const hasAntiHeal = Boolean(lo && (lo.main === 1 || lo.sub === 1));
  const isHeavy = Boolean(lo && lo.body === 0);
  const isRangedSmall = Boolean(lo && lo.body === 2 && lo.main !== 2 && lo.sub !== 2);
  const isDedicatedSup = Boolean(isMainStaff || (hasSubStaff && hasBless));
  const isHybridSup = Boolean(lo && !isMainStaff && (hasSubStaff || hasBless));
  const isMeleeFront = Boolean(lo && !isMainStaff && (
    lo.body === 0 || lo.main === 2 || (lo.body === 1 && (lo.def === 0 || lo.def === 1 || lo.def === 2))
  ));

  // 助攻折算系数：辅助与前排开团/扛伤定位享有更高助攻权重
  const assistW = isMainStaff ? 0.78 : (isHybridSup ? 0.70 : (isMeleeFront ? 0.68 : 0.58));
  const kaRate = (stat.kills + assistW * stat.assists) / mins;
  const dRate = stat.deaths / mins;
  const dmgRate = ((stat.ratingDamage ?? stat.dmgDealt) / 100) / mins;
  const takenRate = (stat.dmgTaken / 100) / mins;
  const takenPerDeath = (stat.dmgTaken / 100) / Math.max(1, stat.deaths);
  const healRate = (stat.healDone / 100) / mins;

  // 三模式实测校准基线与起点（目标/抗压/控制/规避/道具均为单向 >=0 加分，长期均值目标 0.99～1.05，不强制单局均值）
  let baseStart = 0.47;
  let baseKa = 2.45, baseD = 1.35, baseDmg = 310, baseSup = 195, baseCc = 4.0;
  let baseEvd = 125, baseTaken = 295, baseTpd = 230;
  if (isPayloadAtk) {
    baseStart = 0.39;
    baseKa = 2.10; baseD = 1.50; baseDmg = 210; baseSup = 105; baseCc = 2.3;
    baseEvd = 105; baseTaken = 255; baseTpd = 190;
  } else if (isPayloadDef) {
    baseStart = 0.37;
    baseKa = 3.00; baseD = 1.55; baseDmg = 355; baseSup = 75; baseCc = 4.0;
    baseEvd = 100; baseTaken = 245; baseTpd = 180;
  } else if (isPayloadBoth) {
    baseStart = 0.38;
    baseKa = 2.28; baseD = 1.52; baseDmg = 230; baseSup = 90; baseCc = 3.15;
    baseEvd = 63; baseTaken = 200; baseTpd = 140;
  } else if (mode === 'crown') {
    baseStart = 0.39;
    baseKa = 3.00; baseD = 2.45; baseDmg = 325; baseSup = 95; baseCc = 2.9;
    baseEvd = 105; baseTaken = 290; baseTpd = 175;
  }

  let wKa = 0.28, wD = 0.26, wDmg = 0.26;
  let wObj = mode === 'classic' ? 0.22 : 0.24;
  let wTac = 0.12;
  if (mode === 'payload') {
    wKa = 0.25;
    wD = 0.24;
    wDmg = isPayloadAtk ? 0.22 : (isPayloadDef ? 0.26 : 0.24);
  } else if (mode === 'crown') {
    wKa = 0.26;
    wD = 0.24;
    wDmg = 0.24;
  }

  const supScale = mode === 'classic' ? 1.05 : (isPayloadDef ? 0.62 : 0.78);
  let wSupBidirectional = 0;
  let wSupBonus = 0.11;
  if (lo) {
    if (isMainStaff) {
      wSupBidirectional = 0.26; baseSup = Math.round(205 * supScale);
      wDmg = 0.09; baseDmg *= 0.55; // 主杖输出改为单向加分
      wKa = Math.max(0.18, wKa - 0.06); baseKa *= 0.88;
      wTac = isRangedSmall ? 0.09 : 0.13;
      baseStart += 0.03; // 主杖支援走双向、输出走单向，两者起点偏移大致抵消，仅补微小差额
    } else if (isDedicatedSup) {
      wSupBidirectional = 0.20; baseSup = Math.round(180 * supScale);
      wDmg *= 0.78; baseDmg *= 0.82;
      baseKa *= 0.90;
      wTac = isHeavy ? 0.19 : (isRangedSmall ? 0.10 : 0.14);
      baseStart += 0.07;
    } else if (isHybridSup) {
      wSupBonus = 0.14; baseSup = Math.round(135 * supScale);
      wDmg *= 0.85; baseDmg *= 0.88;
      baseKa *= 0.92;
      wTac = isHeavy ? 0.19 : (isMeleeFront ? 0.15 : 0.11);
    } else if (isHeavy) {
      wSupBonus = hasAntiHeal ? 0.10 : 0.09; baseSup = Math.round(125 * supScale);
      wDmg *= 0.80; baseDmg *= 0.82;
      baseD *= 1.15;
      wTac = 0.26;
    } else if (isMeleeFront) {
      wSupBonus = hasAntiHeal ? 0.10 : 0.08; baseSup = Math.round(125 * supScale);
      wDmg *= 0.90; baseDmg *= 0.90;
      baseD *= 1.08;
      wTac = 0.19;
    } else if (isRangedSmall) {
      wSupBonus = hasAntiHeal ? 0.10 : 0.08; baseSup = Math.round(115 * supScale);
      wDmg *= 1.05; baseDmg *= 1.05;
      wTac = 0.09;
    } else {
      wSupBonus = hasAntiHeal || hasSelfHeal ? 0.10 : 0.08; baseSup = Math.round(125 * supScale);
      wTac = 0.11;
    }
  }

  // 拆塔只计入目标。猎冠和迫击炮伤害已计入普通输出，降低其目标权重。
  if (mode === 'crown' && ms) {
    const holdSec = (ms[0] / 20) / mins;
    if (holdSec > 5) {
      baseDmg = baseDmg / (1 + 0.008 * Math.min(28, holdSec - 5));
    }
  }

  const bodyTakenMul = lo ? (lo.body === 0 ? 1.22 : (lo.body === 1 ? 1.0 : 0.76)) : 1.0;
  const effBaseTaken = baseTaken * bodyTakenMul;
  const effBaseTpd = baseTpd * bodyTakenMul;
  const bodyEvdMul = lo ? (lo.body === 0 ? 1.10 : (lo.body === 1 ? 1.0 : 0.90)) : 1.0;
  const effBaseEvd = baseEvd * bodyEvdMul;

  const kaRatio = kaRate / Math.max(0.2, baseKa);
  const dmgRatio = dmgRate / Math.max(20, baseDmg);
  const hasAdv = Boolean(Array.isArray(adv) && adv.length >= 8);
  let parts;

  if (hasAdv) {
    const [
      blocked, weightedSlow, evaded, zoneTicks, suppressDamage, suppressKills, hpItems, spItems, ,
      deathSaved = 0, allyShield = 0, blessDmgSaved = 0, blessSaves = 0,
    ] = adv;
    const blkRate = (blocked / 100) / mins;
    const allyShieldRate = (allyShield / 100) / mins;
    const blessImmRate = (1.35 * (blessDmgSaved / 100) + 85 * blessSaves) / mins;
    const deathInterceptRate = (deathSaved / 100) / mins;
    const ccRate = ((stat.stunT + weightedSlow / 100) / 20) / mins;
    const evdRate = (evaded / 100) / mins;
    const zoneRate = (zoneTicks / 20) / mins;
    const supDRate = (suppressDamage / 100) / mins;
    const supKRate = suppressKills / mins;
    // 旧回放没有逐刻协作统计，按原公式解释，不用全局战绩猜测局部行动。
    const trace = opts?.tacticStat;
    const tracked = Array.isArray(trace) && trace.length === 3
      && trace.every(v => Number.isFinite(v) && v >= 0);
    const coopSec = tracked ? Math.min(60, trace[0] / 20000 / mins) : 0;
    const escortSec = tracked ? Math.min(60, trace[1] / 20000 / mins) : (ms ? ms[4] / 20 / mins : 0);
    const picks = hpItems + spItems;
    // 基本价值含抢占资源与往返成本。队友回血已归拾取者支援项，不再计入利用率。
    const itemUse = tracked && picks ? 0.80 + 0.30 * clamp01(trace[2] / (1000 * picks)) : 1;
    const itRate = picks * itemUse / mins;

    // 1) 支援项：纯辅助主职责走双向，其余配装与保护救场全部单向仅加分 (>=0)
    const protectSupportRate = 1.7 * allyShieldRate + blessImmRate;
    const totalSupRate = healRate + 1.8 * blkRate + protectSupportRate;
    const supRatio = baseSup > 0 ? totalSupRate / baseSup : 0;
    const baseSupDelta = wSupBidirectional > 0
      ? wSupBidirectional * (soft(supRatio) - 1)
      : wSupBonus * softBonus(supRatio);
    const interceptDelta = deathInterceptRate > 0
      ? 0.14 * softBonus((1.5 * deathInterceptRate) / 85)
      : 0;
    const supDelta = baseSupDelta + interceptDelta;

    // 2) 战术/前排抗压项（单向仅加分 >=0）：规避潜伤 + 前排承伤与单命韧性（脆皮远程小体型不按承伤加分）
    const evdRatio = evdRate / Math.max(10, effBaseEvd);
    const takenRatio = takenRate / Math.max(30, effBaseTaken);
    const tpdRatio = takenPerDeath / Math.max(30, effBaseTpd);
    let tacScore;
    if (isRangedSmall) {
      tacScore = evdRatio;
    } else if (isHeavy) {
      tacScore = 0.36 * evdRatio + 0.36 * takenRatio + 0.28 * tpdRatio;
    } else if (isMeleeFront) {
      tacScore = 0.42 * evdRatio + 0.32 * takenRatio + 0.26 * tpdRatio;
    } else if (isMainStaff) {
      tacScore = 0.50 * evdRatio + 0.26 * takenRatio + 0.24 * tpdRatio;
    } else {
      tacScore = 0.56 * evdRatio + 0.24 * takenRatio + 0.20 * tpdRatio;
    }

    // 3) 控制项（单向仅加分 >=0）：不因未堆控制倒扣分
    const ccDelta = 0.07 * softBonus(ccRate / Math.max(1.0, baseCc));

    // 4) 参团存在感与脱战刷道具衰减：
    //    - 仅当玩家在输出/参团/支援/抗压/模式目标全部偏低时才判定为挂机混子，避免误伤正常高台狙/辅助/骚扰位
    const siteCombatRatio = ((isPayloadAtk || isPayloadBoth) && ms) ? ((ms[2] / 100) / mins) / 55 : 0;
    const defFacPresence = ((isPayloadDef || isPayloadBoth) && ms)
      ? Math.max((ms[1] / mins) / 1.0, ((ms[4] / 100) / mins) / 45, ((ms[5] / 100) / 20 / mins) / 2.2)
      : 0;
    const objPresenceRatio = mode === 'crown'
      ? (ms ? Math.max(((ms[0] / 20) / mins) / 10, escortSec / 8, ((ms[2] / 100) / mins) / 20, (ms[3] / mins) / 0.7) : 0)
      : (mode === 'payload'
        ? Math.max(zoneRate / (isPayloadDef ? 18 : (isPayloadBoth ? 23 : 28)), supDRate / (isPayloadDef ? 205 : (isPayloadBoth ? 155 : 105)), siteCombatRatio, defFacPresence)
        : Math.max(zoneRate / 28, supDRate / 190));
    // 单纯承伤或规避最多提供一半的活跃度门槛。
    const productive = Math.max(kaRatio, dmgRatio, supRatio * 0.92, ccRate / baseCc, objPresenceRatio);
    const participation = clamp01(productive / 0.95);
    const tacDelta = wTac * softBonus(tacScore) * (0.30 + 0.70 * participation);
    const combatEngageRaw = Math.max(productive, Math.min(0.30, (isRangedSmall ? evdRatio : takenRatio) * 0.35));
    const itemEngageMul = 0.20 + 0.80 * clamp01(combatEngageRaw / 0.55);

    // 只替换部分原有占点/推守时间，不设胜负系数，不从队友处划分分数。
    // 以每分钟个人参与的成功秒数估值，平滑限制偏移，保留逆风局个人贡献。
    const objectiveTime = (individual, reference) => {
      if (!tracked) return softBonus(individual);
      const direct = softBonus(individual);
      const shared = softBonus(coopSec / reference);
      return direct + 0.60 * Math.tanh(0.45 * (shared - direct));
    };
    // 压制击杀和伤害已进入战损和输出，目标项只保留区域奖励。
    // 5) 三模式独立客观目标项（全部单向仅加分 >=0，不设外层二次压缩，保证碾压局上限舒展）
    let objDelta = 0;
    let objLabel = ratingPartMeta.adv[4];
    if (mode === 'payload') {
      const mHoldSec = ms ? (ms[0] / 20) / mins : zoneRate;
      const mFacOps = ms ? ms[1] / mins : 0;
      const mSiteDmg = ms ? (ms[2] / 100) / mins : 0;
      const mMortarKills = ms ? ms[3] / mins : 0;
      const mMortarDmg = ms ? (ms[4] / 100) / mins : 0;
      const mSiteKills = ms ? ms[5] / mins : 0;
      if (isPayloadAtk) {
        objLabel = ratingPartMeta.advPayloadAtk[4];
        // 攻方支持 2人推车 + 1人外围骚扰（抢SP/拆塔/迫击炮/拦截）：每条分工路径均独立正向计分
        const pushScore = (0.60 * mHoldSec + 0.40 * zoneRate) / 28;
        const suppressScore = 0.60 * (supDRate / 105) + 0.40 * (supKRate / 0.90);
        const flankFacScore = (mSiteDmg / 55) + 0.85 * mSiteKills + 0.95 * mFacOps + 0.20 * (mMortarDmg / 45);
        const itemScore = itemEngageMul * (0.45 * (hpItems / mins) + 0.85 * (spItems / mins));
        const rawObj = 0.42 * objectiveTime(pushScore, 16)
          + 0.24 * softBonus(suppressScore)
          + 0.38 * softBonus(flankFacScore)
          + 0.22 * softBonus(itemUse * itemScore);
        objDelta = wObj * rawObj;
      } else if (isPayloadBoth) {
        objLabel = '攻防';
        const pushContestScore = (0.62 * mHoldSec + 0.38 * zoneRate) / 23;
        const suppressScore = 0.60 * (supDRate / 155) + 0.40 * (supKRate / 1.20);
        const weightedCartSlowSec = ms ? ((ms[5] / 100) / 20) / mins : 0;
        const facScore = (mSiteDmg / 65) + 0.65 * (mFacOps / 1.0) + 0.20 * (mMortarDmg / 42) + 0.18 * mMortarKills + 0.65 * (weightedCartSlowSec / 2.2);
        const itemScore = itemEngageMul * (0.42 * (hpItems / mins) + 0.75 * (spItems / mins));
        const rawObj = 0.39 * objectiveTime(pushContestScore, 14)
          + 0.26 * softBonus(suppressScore)
          + 0.39 * softBonus(facScore)
          + 0.19 * softBonus(itemUse * itemScore);
        objDelta = wObj * rawObj;
      } else {
        objLabel = ratingPartMeta.advPayloadDef[4];
        // 守方支持 1人贴车卡位 + 1人高台架枪/运营哨兵与迫击炮；迫击炮有效推车减速按推车进度(70%)+时间(30%)加权（开局低权、终点冲刺高权）
        const contestScore = (0.65 * mHoldSec + 0.35 * zoneRate) / 18;
        const suppressScore = 0.60 * (supDRate / 205) + 0.40 * (supKRate / 1.50);
        const weightedCartSlowSec = ms ? ((ms[5] / 100) / 20) / mins : 0;
        const facScore = 0.60 * (mFacOps / 1.0) + 0.20 * (mMortarDmg / 40) + 0.18 * mMortarKills + 0.70 * (weightedCartSlowSec / 2.2);
        const itemScore = itemEngageMul * (0.40 * (hpItems / mins) + 0.65 * (spItems / mins));
        const rawObj = 0.36 * objectiveTime(contestScore, 10)
          + 0.29 * softBonus(suppressScore)
          + 0.40 * softBonus(facScore)
          + 0.16 * softBonus(itemUse * itemScore);
        objDelta = wObj * rawObj;
      }
    } else if (mode === 'crown') {
      objLabel = ratingPartMeta.advCrown[4];
      if (ms) {
        const holdSec = (ms[0] / 20) / mins;
        const pickRate = ms[1] / mins;
        const carrierDmgRate = (ms[2] / 100) / mins;
        const carrierKillRate = ms[3] / mins;
        const boostMortarRate = ms[5] / mins;
        // 持冠风筝 / 贴身护驾 / 抢冠 / 猎冠 / 湖心资源 全部单向正向，互不倒扣
        // 新引擎已在每刻合并远近掩护，原始 240 格 时间仅用于旧回放和数据展示。
        const controlScore = (holdSec + (tracked ? 1.05 : 0.95) * escortSec) / 13.5;
        const pickScore = pickRate / 0.68;
        const huntScore = 0.42 * (carrierDmgRate / 18) + 0.58 * (carrierKillRate / 0.68);
        const resourceScore = itemEngageMul * ((boostMortarRate / 0.28) + 0.45 * itRate);
        const rawObj = (tracked ? 0.50 : 0.46) * softBonus(controlScore)
          + 0.24 * softBonus(pickScore)
          + 0.16 * softBonus(huntScore)
          + 0.20 * softBonus(resourceScore);
        objDelta = wObj * rawObj;
      } else {
        // 缺少模式统计时不再用普通伤害和击杀推算猎冠贡献。
        objDelta = wObj * 0.20 * softBonus(itemEngageMul * 0.45 * itRate);
      }
    } else {
      const zoneScore = zoneRate / 28;
      const suppressScore = 0.55 * (supDRate / 190) + 0.45 * (supKRate / 0.95);
      const itemScore = itemEngageMul * (RATING_ITEM_ROUND_TRIP_SECONDS * RATING_ITEM_ROUND_TRIP_MULTIPLIER * itRate) / 22;
      const rawObj = (isMainStaff || isHeavy)
        ? 0.52 * objectiveTime(zoneScore, 20) + 0.29 * softBonus(suppressScore) + 0.20 * softBonus(itemScore)
        : 0.40 * objectiveTime(zoneScore, 20) + 0.35 * softBonus(suppressScore) + 0.22 * softBonus(itemScore);
      objDelta = wObj * rawObj;
    }

    // 6) 核心战损与输出（双向）：
    //    - 阵亡超基线时，前排扛伤与辅助保护最高减免 18% 阵亡扣分
    //    - 阵亡低于基线（如 0 死）带来的正向存活加分需乘以参团存在感门控，防止在家挂机白嫖 0 死加分
    //    - 若全维度存在感均极低（combatEngageRaw < 0.60），施加平滑低活跃扣分，把“半场挂机+结尾蹭伤”拉回真实水平
    const frontlineCredit = isRangedSmall ? 0 : Math.max(0, Math.min(1.4, 0.55 * tpdRatio + 0.45 * takenRatio) - 0.88);
    const supportCredit = Math.max(0, supRatio - 0.90) + (deathInterceptRate / 130);
    const deathMitigation = participation * Math.min(0.18, 0.12 * frontlineCredit + 0.09 * supportCredit);
    const rawDeathExcess = softDeath(dRate / baseD) - 1;
    const survivalGate = clamp01((combatEngageRaw - 0.18) / 0.60);
    const survivalPressure = 0.55 + 0.45 * clamp01(Math.max(takenRatio, evdRatio, kaRatio * 0.75) / 0.85);
    const deathDelta = rawDeathExcess > 0
      ? -wD * (1 - deathMitigation) * rawDeathExcess
      : -0.62 * wD * rawDeathExcess * survivalGate * survivalPressure;
    const lowActivityPenalty = combatEngageRaw < 0.60
      ? -0.36 * ((0.60 - combatEngageRaw) / 0.60)
      : 0;
    const kdaDelta = wKa * (soft(kaRatio) - 1) + deathDelta + lowActivityPenalty;
    const dmgDelta = isMainStaff
      ? wDmg * softBonus(dmgRatio) // 主杖纯辅助输出仅正向加分
      : wDmg * (soft(dmgRatio) - 1);

    parts = [
      { key: 'kda', label: ratingPartMeta.adv[0], delta: kdaDelta },
      { key: 'dmg', label: ratingPartMeta.adv[1], delta: dmgDelta },
      { key: 'sup', label: ratingPartMeta.adv[2], delta: supDelta },
      { key: 'cc', label: ratingPartMeta.adv[3], delta: ccDelta },
      { key: 'obj', label: objLabel, delta: objDelta },
      { key: 'tac', label: ratingPartMeta.adv[5], delta: tacDelta },
    ];

    // 7) 有条件的单项占比过高衰减：
    //    仅当「去掉该单项后的其余维度整体表现偏低（otherRating < 0.92）」时才对超额单项平滑衰减；
    //    综合表现本就优秀的碾压/Carry 局不限制单项爆发上限！
    const totalDelta = parts.reduce((sum, pt) => sum + pt.delta, 0);
    const totalPos = parts.reduce((sum, pt) => sum + (pt.delta > 0 ? pt.delta : 0), 0);
    // 与下方衰减起点一致，避免跨过旧门槛时分数突然下降。
    if (totalPos > 0.26) {
      for (const pt of parts) {
        if (pt.delta <= 0) continue;
        const otherRating = baseStart + (totalDelta - pt.delta);
        if (otherRating >= 0.92) continue;
        const decayWeight = clamp01((0.92 - otherRating) / 0.45);
        const otherPos = totalPos - pt.delta;
        const softCap = 0.26 + 0.72 * otherPos;
        if (pt.delta > softCap) {
          const damped = softCap + 0.20 * Math.log1p((pt.delta - softCap) / 0.20);
          pt.delta = pt.delta * (1 - decayWeight) + damped * decayWeight;
        }
      }
    }

    // 固定斜率围绕 1.00 展开，分项与起点同步变换，不按单局排名或均分拉齐。
    const spread = mode === 'crown' ? 1.20 : (mode === 'payload' ? 1.13 : 1);
    baseStart = 1 + (baseStart - 1) * spread;
    for (const part of parts) part.delta *= spread;
  } else {
    const basicSupBase = Math.max(55, baseSup * 0.90);
    const ccRate = ((stat.stunT + 0.3 * stat.slowT) / 20) / mins;
    const takenW = isRangedSmall ? 0 : (isHeavy ? 0.14 : (isMeleeFront ? 0.10 : 0.05));
    const takenDelta = takenW > 0 ? takenW * softBonus(0.55 * (takenRate / effBaseTaken) + 0.45 * (takenPerDeath / effBaseTpd)) : 0;
    const basicEngage = 0.20 + 0.80 * clamp01(Math.max(kaRatio, dmgRatio, healRate / basicSupBase) / 0.55);
    baseStart = 0.84;
    parts = [
      { key: 'kda', label: ratingPartMeta.basic[0], delta: (wKa * 1.15) * (soft(kaRatio) - 1) - (wD * 1.05) * (softDeath(dRate / baseD) - 1) },
      { key: 'dmg', label: ratingPartMeta.basic[1], delta: isMainStaff ? 0.10 * softBonus(dmgRatio) : (wDmg * 1.15) * (soft(dmgRatio) - 1) },
      { key: 'sup', label: ratingPartMeta.basic[2], delta: wSupBidirectional > 0 ? wSupBidirectional * (soft(healRate / basicSupBase) - 1) : 0.14 * softBonus(healRate / basicSupBase) },
      { key: 'cc', label: ratingPartMeta.basic[3], delta: 0.09 * softBonus(ccRate / Math.max(1.0, baseCc)) },
      { key: 'item', label: ratingPartMeta.basic[4], delta: 0.10 * basicEngage * softBonus((extraItems / mins) / 0.65) + takenDelta },
    ];
  }
  const raw = baseStart + parts.reduce((sum, part) => sum + part.delta, 0);
  // 在 0.25 处平滑接入下限，避免极低分全部截断成 0.10。
  const rating = raw < 0.25 ? 0.10 + 0.15 * Math.exp((raw - 0.25) / 0.15) : raw;
  return { rating, baseStart, parts, hasAdv };
}
