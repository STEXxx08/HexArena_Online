import { randomInt } from 'node:crypto';
import { modeTeamCount, slotActive, slotTeam } from '../docs/stage/roster.mjs';

const fields = ['body', 'main', 'sub', 'move', 'def', 'ult'];
const maxima = [2, 3, 3, 2, 2, 3];

// A native proposal is private until the vote closes. Returning the seeded
// kit is a pass, even when the player has explicitly nominated this bot.
export function proposesChange(initial, line) {
  if (!initial || !line) return false;
  const parts = line.trim().split(/\s+/);
  return parts.length === 6 &&
    parts.every((v, i) => /^\d+$/.test(v) && Number(v) <= maxima[i]) &&
    fields.some((field, i) => initial[field] !== Number(parts[i]));
}

function leaders(targets) {
  const counts = new Map();
  for (const s of targets) if (s >= 0) counts.set(s, (counts.get(s) || 0) + 1);
  const max = Math.max(...counts.values());
  return [...counts.keys()].filter(s => counts.get(s) === max);
}

export function createBallot(mode, seats, initial, proposals, duration, draw = randomInt) {
  const votes = new Map();
  const teams = Array.from({ length: modeTeamCount(mode) }, (_, team) => {
    const slots = seats.flatMap((seat, s) =>
      seat && slotActive(mode, s) && slotTeam(mode, s) === team ? [s] : []);
    const humans = slots.filter(s => seats[s].type === 'human' && !seats[s].playerBot);
    const bots = slots.filter(s => seats[s].playerBot);
    const candidates = bots.filter(s => proposesChange(initial[s], proposals[s]))
      .filter(s => mode === 'classic' ? ['astra', 'solar', 'cat'].includes(seats[s].playerBot.id)
        : mode === 'payload' && seats[s].playerBot.id === 'cat');
    const first = candidates.find(s => seats[s].playerBot.id === 'astra');
    // Resolve equal-time candidates once, so refreshing a ballot cannot reroll it.
    const nominee = first ?? (candidates.length ? candidates[draw(candidates.length)] : -1);
    return { slots, humans, bots, nominee, passedAt: null, followAt: 0, nextAt: Infinity, locked: false, winner: -1 };
  });

  function update(elapsed, final = false) {
    for (const t of teams) {
      if (t.locked) continue;
      const choices = t.humans.map(s => votes.get(s)).filter(s => s >= 0);
      const top = leaders(choices);
      const responded = t.humans.every(s => votes.has(s) || seats[s].offlineAt);
      const unanimousPass = responded && !choices.length;
      t.passedAt = unanimousPass ? (t.passedAt ?? elapsed) : null;
      t.nextAt = Infinity;
      const target = choices.length ? (top.length === 1 ? top[0] : -1) : t.nominee;
      for (const s of t.bots) {
        if (choices.length) {
          if (!final && target >= 0 && elapsed < t.followAt) {
            votes.delete(s);
            t.nextAt = t.followAt;
          } else votes.set(s, target);
          continue;
        }
        const id = seats[s].playerBot.id;
        const late = id === 'solar' || id === 'cat';
        const normal = id === 'astra' ? 5000 : late ? 8000 : 0;
        const at = Math.min(duration, normal, unanimousPass ? t.passedAt + (late ? 1000 : 0) : Infinity);
        if (final || elapsed >= at) votes.set(s, s === target ? s : -1);
        else {
          votes.delete(s);
          t.nextAt = Math.min(t.nextAt, at);
        }
      }
      // Even a 2:1 split stays editable. A bot never breaks a human tie.
      if (final || (responded && new Set(choices).size <= 1 && t.nextAt === Infinity)) {
        t.locked = true;
        t.winner = top.length > 1 ? top[draw(top.length)] : target;
      }
    }
    return teams.every(t => t.locked);
  }

  function vote(s, target, elapsed) {
    const t = teams[slotTeam(mode, s)];
    if (!t || t.locked || elapsed >= duration || !t.humans.includes(s) ||
        (target !== -1 && !t.slots.includes(target))) return false;
    // Allow a human to correct a click before automated votes can lock the team.
    if (votes.get(s) !== target) t.followAt = Math.min(duration, elapsed + 1000);
    votes.set(s, target);
    return true;
  }

  function packet() {
    return { type: 'bp_vote_update', votes: Object.fromEntries(votes),
      lockedTeams: teams.map(t => t.locked) };
  }

  function accepted(s) {
    const t = teams[slotTeam(mode, s)];
    // Standalone native teams still use the engine's draft arbitration.
    if (!t.humans.length && (!t.bots.length || (t.winner < 0 && !seats[s].playerBot))) return true;
    return t.winner === s;
  }
  return { teams, vote, update, packet, accepted };
}
