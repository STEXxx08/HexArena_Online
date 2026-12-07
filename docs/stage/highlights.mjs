export const HIGHLIGHT_WINDOW = 80; // 4 seconds at 20 ticks/s
const MAX_HIGHLIGHTS = 5;
const PRIORITY = { multikill: 10, comeback: 20, wipe: 30, teamfight: 40, focus_fire: 50 };
const NEAR_DISTANCE = 12000;
const CHASE_DISTANCE = 30000;
const CHASE_TICKS = 3;
const validSlot = (slot) => Number.isInteger(slot) && slot >= 0 && slot < 6;
const teamOf = (slot) => Math.floor(slot / 3);
const enemyOf = (a, b) => validSlot(a) && validSlot(b) && teamOf(a) !== teamOf(b);
const low = (hp, maxHp) => hp * 100 < maxHp * 15;

function clip(type, firstT, lastT, maxT, extra = {}) {
  const endT = Math.min(maxT, lastT + 12);
  const startT = Math.max(0, Math.min(firstT - 35, endT - 65));
  const triggerT = Math.min(maxT, lastT + 28);
  return { type, startT, endT, triggerT, ...extra };
}

export function selectHighlights(candidates) {
  const remaining = candidates.filter((c) => c.endT > c.startT);
  const selected = [];
  const counts = {};
  const priority = (c) => PRIORITY[c.type] + 11 * (counts[c.type] ?? 0);
  while (selected.length < MAX_HIGHLIGHTS && remaining.length) {
    remaining.sort((a, b) => priority(a) - priority(b) ||
      (b.kills ?? 0) - (a.kills ?? 0) || a.triggerT - b.triggerT || a.startT - b.startT);
    const best = remaining.shift();
    selected.push({ ...best, priority: priority(best) / 10, selectionRank: selected.length + 1 });
    counts[best.type] = (counts[best.type] ?? 0) + 1;
    for (let i = remaining.length - 1; i >= 0; i--) {
      const other = remaining[i];
      if (other.startT <= best.endT && best.startT <= other.endT) remaining.splice(i, 1);
    }
  }
  return selected.sort((a, b) => a.triggerT - b.triggerT);
}

function comebackStart(kill, from, states, hits, hasDamageEvents) {
  const { a: killer, b: victim, t: end } = kill;
  const minHpByTick = new Map();
  let tookDamage = false;
  for (const hit of hits) {
    if (hit.t < from || hit.t > end || hit.kind !== 'damage') continue;
    tookDamage = true;
    minHpByTick.set(hit.t, Math.min(hit.d, minHpByTick.get(hit.t) ?? Infinity));
  }
  let pressureStart, chaseTicks = 0;
  for (let t = from; t <= end; t++) {
    const self = states[t]?.units[killer], foe = states[t]?.units[victim];
    const after = states[t + 1]?.units[killer];
    if (!self?.alive || !foe?.alive) {
      chaseTicks = 0;
      continue;
    }
    if (!hasDamageEvents && after && (after.hp < self.hp || after.shield < self.shield)) {
      tookDamage = true;
    }
    const hp = Math.min(self.hp, after?.alive ? after.hp : Infinity, minHpByTick.get(t) ?? Infinity);
    if (!low(hp, self.max_hp)) {
      chaseTicks = 0;
      continue;
    }
    const dx = self.x - foe.x, dy = self.y - foe.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= NEAR_DISTANCE && foe.hp * 100 > foe.max_hp * 60) pressureStart ??= t;

    const prevSelf = states[t - 1]?.units[killer], prevFoe = states[t - 1]?.units[victim];
    const pursued = prevSelf?.alive && prevFoe?.alive && dist <= CHASE_DISTANCE &&
      dx * (self.x - prevSelf.x) + dy * (self.y - prevSelf.y) > 0 &&
      dx * (foe.x - prevFoe.x) + dy * (foe.y - prevFoe.y) > 0;
    chaseTicks = pursued ? chaseTicks + 1 : 0;
    if (chaseTicks >= CHASE_TICKS) pressureStart ??= t - CHASE_TICKS + 1;
  }
  return tookDamage ? pressureStart : undefined;
}

export function detectHighlights(events, states, maxT) {
  const kills = events.filter((e) => e.kind === 'kill' && validSlot(e.b));
  const candidates = [];
  const hasDamageEvents = events.some((e) => e.kind === 'damage');
  const hitsByVictim = Array.from({ length: 6 }, () => []);
  for (const e of events) {
    if (!enemyOf(e.a, e.b)) continue;
    if (e.kind === 'damage' || e.kind === 'control' ||
        (!hasDamageEvents && (e.kind === 'crit' || (e.kind === 'phantom' && e.c === 1)))) {
      hitsByVictim[e.b].push(e);
    }
  }
  const lastDeath = Array(6).fill(-1);
  let windowStart = 0;
  for (let i = 0; i < kills.length; i++) {
    const kill = kills[i];
    const { t, a: killer, b: victim } = kill;
    while (kills[windowStart].t < t - HIGHLIGHT_WINDOW) windowStart++;
    const nearby = kills.slice(windowStart, i + 1);
    if (nearby.length >= 3) {
      candidates.push(clip('teamfight', nearby[0].t, t, maxT, { kills: nearby.length }));
    }
    if (enemyOf(killer, victim)) {
      const streak = nearby.filter((e) => e.a === killer && enemyOf(e.a, e.b));
      if (streak.length >= 2) {
        candidates.push(clip('multikill', streak[0].t, t, maxT, { subjectSlot: killer, kills: streak.length }));
      }
      const from = Math.max(0, t - HIGHLIGHT_WINDOW, lastDeath[killer] + 1, lastDeath[victim] + 1);
      const start = comebackStart(kill, from, states, hitsByVictim[killer], hasDamageEvents);
      if (start !== undefined) {
        candidates.push(clip('comeback', start, t, maxT, { subjectSlot: killer, kills: 1 }));
      }
    }

    const from = Math.max(t - HIGHLIGHT_WINDOW, lastDeath[victim] + 1);
    const contributions = hitsByVictim[victim].filter((e) => e.t >= from && e.t <= t);
    const attackers = new Set(contributions.map((e) => e.a));
    const damage = contributions.reduce((sum, e) => sum +
      (e.kind === 'damage' || e.kind === 'crit' ? e.c : 0), 0);
    const maxHp = states[t]?.units[victim]?.max_hp;
    if (attackers.size === 3 && damage > maxHp) {
      candidates.push(clip('focus_fire', contributions[0].t, t, maxT,
        { subjectSlot: victim, povSlot: victim, kills: 1 }));
    }
    lastDeath[victim] = t;
  }
  for (const wipe of events) {
    if (wipe.kind !== 'wiped') continue;
    const deaths = kills.filter((e) => e.t >= wipe.t - HIGHLIGHT_WINDOW && e.t <= wipe.t && teamOf(e.b) === wipe.a);
    if (new Set(deaths.map((e) => e.b)).size >= 2) {
      candidates.push(clip('wipe', deaths[0].t, wipe.t, maxT, { team: wipe.a, kills: deaths.length }));
    }
  }
  return selectHighlights(candidates);
}
