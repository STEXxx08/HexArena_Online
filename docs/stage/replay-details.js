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
]);

export function slotName(slot) {
  return slot >= 0 && slot < 6 ? `${slot < 3 ? 'A' : 'B'}${slot % 3 + 1}` : String(slot);
}

export function createReplayDetails() {
  return { initLoadouts: [], draftSwap: [-1, -1], draftDetails: [], seriesMeta: null, commands: [],
    damageSources: [], hitStats: [], advancedStats: [] };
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
  basic: ['战损', '输出', '支援', '控制', '道具'],
};
export const RATING_ITEM_ROUND_TRIP_MULTIPLIER = 1.75;
const RATING_ITEM_ROUND_TRIP_SECONDS = 7.6;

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
 * 基于游戏全局每分钟贡献均值（1.00 基准）与配装能力动态权重计算综合 Rating 及各分项增减。
 * 无控制能力的配装不因控制扣分，无治疗/减疗能力的配装不因支援扣分，远程小体型不按承伤加分，不设上限封顶。
 * 支援项纳入治疗（含神秘祝福回复）、重伤减疗、队友护盾承伤、神秘祝福有效不死与帮队友挡死亡宣告；
 * 道具拾取统一按中体型往返耗时折算等效驻点并计入占点/控图项。
 */
export function computePlayerRating(stat, adv, durationTicks, extraItems = 0, loadout = null) {
  if (!stat) return { rating: 1.0, parts: [], hasAdv: false };
  const mins = Math.max(0.25, (durationTicks || 1200) / 1200);
  const soft = (r) => (r <= 2.8 ? r : 2.8 + 1.5 * Math.log1p((r - 2.8) / 1.5));
  const softDeath = (r) => (r <= 2.2 ? r : 2.2 + 0.75 * Math.log1p((r - 2.2) / 0.75));
  const lo = parseLoadoutSpec(loadout);

  const kaRate = (stat.kills + 0.55 * stat.assists) / mins;
  const dRate = stat.deaths / mins;
  const dmgRate = (stat.dmgDealt / 100) / mins;
  const takenRate = (stat.dmgTaken / 100) / mins;
  const healRate = (stat.healDone / 100) / mins;

  let wKa = 0.34, baseKa = 2.15, wD = 0.30, baseD = 1.32;
  let wDmg = 0.32, baseDmg = 300;
  let wSup = 0.18, baseSup = 155;
  let wCc = 0.10, baseCc = 4.0;
  let wObj = 0.32, wTac = 0.11;
  let isMainStaff = false;
  let isRangedSmall = false;

  if (lo) {
    const hasMainStaff = lo.main === 3;
    const hasBless = lo.ult === 3;
    const hasSubStaff = lo.sub === 3;
    const hasSelfHeal = lo.def === 2 || lo.ult === 2;
    const hasAntiHeal = lo.main === 1 || lo.sub === 1;
    const hasStun = lo.main === 3 || lo.ult === 2;
    const hasMainSlow = lo.main === 0;
    const hasLightSlow = lo.sub === 0 || lo.main === 2;
    isMainStaff = hasMainStaff;
    isRangedSmall = lo.body === 2 && lo.main !== 2 && lo.sub !== 2;

    if (hasMainStaff) {
      wSup = 0.34; baseSup = 240;
    } else if (hasBless && hasSubStaff) {
      wSup = 0.28; baseSup = 185;
    } else if (hasBless) {
      wSup = 0.22; baseSup = 135;
    } else if (hasSubStaff && hasAntiHeal) {
      wSup = 0.22; baseSup = 185;
    } else if (hasSubStaff) {
      wSup = 0.18; baseSup = 130;
    } else if (hasAntiHeal) {
      wSup = 0.14; baseSup = hasSelfHeal ? 150 : 105;
    } else if (hasSelfHeal) {
      wSup = 0.08; baseSup = 85;
    } else {
      wSup = 0; baseSup = 150;
    }

    if (hasStun) {
      wCc = 0.16; baseCc = 5.2;
    } else if (hasMainSlow) {
      wCc = 0.11; baseCc = 4.0;
    } else if (hasLightSlow) {
      wCc = 0.05; baseCc = 2.2;
    } else {
      wCc = 0; baseCc = 4.0;
    }

    if (isMainStaff) {
      wDmg = 0.09; baseDmg = 120;
      wKa = 0.26; baseKa = 1.55;
      wObj = 0.25;
    } else {
      wDmg = 0.36; baseDmg = 335;
      wKa = 0.36; baseKa = 2.30;
      wObj = 0.36;
    }
    wTac = isRangedSmall ? 0.09 : (lo.body === 0 ? 0.14 : 0.11);
  }

  let parts;
  if (Array.isArray(adv) && adv.length >= 8) {
    const [
      blocked, weightedSlow, evaded, zoneTicks, suppressDamage, suppressKills, hpItems, spItems, ,
      deathSaved = 0, allyShield = 0, blessDmgSaved = 0, blessSaves = 0,
    ] = adv;
    const blkRate = (blocked / 100) / mins;
    const allyShieldRate = (allyShield / 100) / mins;
    const blessImmRate = (1.2 * (blessDmgSaved / 100) + 75 * blessSaves) / mins;
    const deathInterceptRate = (deathSaved / 100) / mins;
    const ccRate = ((stat.stunT + weightedSlow / 100) / 20) / mins;
    const evdRate = (evaded / 100) / mins;
    const zoneRate = (zoneTicks / 20) / mins;
    const supDRate = (suppressDamage / 100) / mins;
    const supKRate = suppressKills / mins;
    const itRate = (hpItems + spItems) / mins;

    const zoneEquivRate = zoneRate + RATING_ITEM_ROUND_TRIP_SECONDS * RATING_ITEM_ROUND_TRIP_MULTIPLIER * itRate;

    const objR = lo
      ? (isMainStaff
        ? 0.45 * (zoneEquivRate / 28) + 0.35 * (supDRate / 100) + 0.20 * (supKRate / 0.45)
        : 0.22 * (zoneEquivRate / 30) + 0.40 * (supDRate / 235) + 0.38 * (supKRate / 1.15))
      : (0.26 * (zoneEquivRate / 29) + 0.40 * (supDRate / 205) + 0.34 * (supKRate / 0.95));

    // 支援项：治疗（含神秘祝福回复）+ 重伤减疗 + 队友护盾承伤 + 神秘祝福有效不死；
    // 无基础治疗配装时队友盾与挡死宣仅做正向加分，不因 0 次扣分
    const protectSupportRate = 1.6 * allyShieldRate + blessImmRate;
    const baseSupDelta = wSup > 0
      ? wSup * (soft((healRate + 1.8 * blkRate + protectSupportRate) / baseSup) - 1)
      : (protectSupportRate > 0 ? 0.16 * (soft(1 + protectSupportRate / 140) - 1) : 0);
    const interceptDelta = deathInterceptRate > 0
      ? 0.16 * (soft(1 + (1.5 * deathInterceptRate) / 90) - 1)
      : 0;
    const supDelta = baseSupDelta + interceptDelta;

    // 战术/承伤分项：规避伤害权重高于单纯承伤，远程小体型不按承伤加分
    let tacR;
    if (lo && isRangedSmall) {
      tacR = evdRate / 95;
    } else if (lo && lo.body === 0) {
      tacR = 0.62 * (evdRate / 130) + 0.38 * (takenRate / 460);
    } else if (lo) {
      const baseTaken = lo.body === 1 ? 310 : 210;
      tacR = 0.70 * (evdRate / 105) + 0.30 * (takenRate / baseTaken);
    } else {
      tacR = 0.70 * (evdRate / 110) + 0.30 * (takenRate / 310);
    }

    parts = [
      { key: 'kda', label: ratingPartMeta.adv[0], delta: wKa * (soft(kaRate / baseKa) - 1) - wD * (softDeath(dRate / baseD) - 1) },
      { key: 'dmg', label: ratingPartMeta.adv[1], delta: wDmg * (soft(dmgRate / baseDmg) - 1) },
      { key: 'sup', label: ratingPartMeta.adv[2], delta: supDelta },
      { key: 'cc', label: ratingPartMeta.adv[3], delta: wCc > 0 ? wCc * (soft(ccRate / baseCc) - 1) : 0 },
      { key: 'obj', label: ratingPartMeta.adv[4], delta: wObj * (soft(objR) - 1) },
      { key: 'tac', label: ratingPartMeta.adv[5], delta: wTac * (soft(tacR) - 1) },
    ];
  } else {
    const basicSupW = lo && (lo.main === 3 || lo.sub === 3 || lo.ult === 3 || lo.def === 2 || lo.ult === 2) ? wSup * 1.15 : (lo ? 0 : 0.20);
    const basicSupBase = lo ? Math.max(85, baseSup * 0.92) : 135;
    const ccRate = ((stat.stunT + 0.3 * stat.slowT) / 20) / mins;
    const takenW = lo ? (isRangedSmall ? 0 : (lo.body === 0 ? 0.055 : 0.03)) : 0.03;
    const takenBase = lo ? (lo.body === 0 ? 460 : (lo.body === 1 ? 310 : 210)) : 310;
    const takenDelta = takenW > 0 ? takenW * (soft(takenRate / takenBase) - 1) : 0;
    parts = [
      { key: 'kda', label: ratingPartMeta.basic[0], delta: (wKa * 1.25) * (soft(kaRate / baseKa) - 1) - (wD * 1.15) * (softDeath(dRate / baseD) - 1) },
      { key: 'dmg', label: ratingPartMeta.basic[1], delta: (wDmg * 1.25) * (soft(dmgRate / baseDmg) - 1) },
      { key: 'sup', label: ratingPartMeta.basic[2], delta: basicSupW > 0 ? basicSupW * (soft(healRate / basicSupBase) - 1) : 0 },
      { key: 'cc', label: ratingPartMeta.basic[3], delta: wCc > 0 ? (wCc * 1.15) * (soft(ccRate / baseCc) - 1) : 0 },
      { key: 'item', label: ratingPartMeta.basic[4], delta: 0.08 * (soft((extraItems / mins) / 0.60) - 1) + takenDelta },
    ];
  }
  const rating = Math.max(0.10, 1.0 + parts.reduce((sum, part) => sum + part.delta, 0));
  return { rating, parts, hasAdv: Boolean(Array.isArray(adv) && adv.length >= 8) };
}
