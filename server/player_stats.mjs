import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

const LIMIT = 100;
const basic = ['kills', 'deaths', 'assists', 'dmgDealt', 'dmgTaken', 'healDone', 'stunT', 'slowT', 'ticks'];
const round = n => Math.round(n * 100) / 100;

// One sample per game, even when both payload halves were played.
function sample(game, role) {
  const halves = role ? game.halves.filter(h => h.role === role) : game.halves;
  if (!halves.length) return null;
  const values = {};
  for (const key of basic) values[key] = halves.reduce((n, h) => n + (h[key] || 0), 0);
  return { ...values, rating: halves.reduce((n, h) => n + h.rating, 0) / halves.length,
    result: game.result, eligible: game.eligible };
}

const keys = ['all', 'classic', 'payload', 'crown', 'attack', 'defense'];
const fields = ['games', 'wins', 'draws', 'eligibleGames', 'rating', ...basic];

function accumulate(totals, game) {
  const row = sample(game);
  function add(key, value) {
    const t = totals[key];
    if (!value || !t) return;
    t.games++;
    t.wins += Number(value.result === 'win');
    t.draws += Number(value.result === 'draw');
    t.eligibleGames += Number(!!value.eligible);
    t.rating += value.rating;
    for (const k of basic) t[k] += value[k];
  }
  add('all', row);
  if (['classic', 'payload', 'crown'].includes(game.mode)) add(game.mode, row);
  if (game.mode === 'payload') {
    add('attack', sample(game, 'attack'));
    add('defense', sample(game, 'defense'));
  }
  return totals;
}

function tally(games) {
  const totals = Object.fromEntries(keys.map(k => [k, Object.fromEntries(fields.map(f => [f, 0]))]));
  return games.reduce(accumulate, totals);
}

function summaries(totals) {
  return Object.fromEntries(keys.map(key => {
    const t = totals[key];
    const { games, wins, draws, eligibleGames } = t;
    const avg = k => games ? round(t[k] / games) : null;
    return [key, {
      games, wins, draws, losses: games - wins - draws, eligibleGames,
      rating: avg('rating'),
      kda: games ? round((t.kills + t.assists) / Math.max(1, t.deaths)) : null,
      averages: Object.fromEntries(basic.map(k => [k, avg(k)])),
    }];
  }));
}

export function profileStats(history, lifetime) {
  const recent = history.map(g => ({ ...sample(g), mode: g.mode, time: g.time,
    map: g.map, eloDelta: g.elo?.delta ?? null, gameIndex: g.gameIndex, seriesId: g.seriesId }));
  const groups = summaries(tally(history)); // Keep the original recent groups for older clients.
  return { limit: LIMIT, groups, lifetime: lifetime ? summaries(lifetime) : groups,
    recent: recent.reverse().map(r => ({ ...r, rating: round(r.rating) })) };
}

// Serialize updates for the same account/ladder only. No scan on login or leaderboard requests.
export class PlayerStats {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'player_stats');
    this.pending = new Map();
  }

  file(id, ladder) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || !['pvp', 'pve'].includes(ladder)) throw Error('Invalid stats key');
    return path.join(this.dir, id + '.' + ladder + '.json');
  }

  async load(file) {
    let raw;
    try { raw = await readFile(file, 'utf8'); }
    catch (e) { if (e.code === 'ENOENT') return { games: [], lifetime: tally([]) }; throw e; }
    const data = JSON.parse(raw);
    if (![1, 2].includes(data.version) || !Array.isArray(data.games) ||
        !data.games.every(g => Array.isArray(g.halves) && g.halves.length)) throw Error('Unsupported stats file');
    if (data.version === 1) return { games: data.games, lifetime: tally(data.games) };
    if (!keys.every(k => fields.every(f => Number.isFinite(data.lifetime?.[k]?.[f]))) ||
        data.lifetime.all.games < data.games.length) throw Error('Invalid lifetime stats');
    return data;
  }

  async read(id, ladder) {
    return (await this.readState(id, ladder)).games;
  }

  async readState(id, ladder) {
    const file = this.file(id, ladder);
    const pending = this.pending.get(file);
    if (pending) return pending;
    return this.load(file);
  }

  async append(id, ladder, game) {
    const file = this.file(id, ladder);
    const previous = this.pending.get(file);
    const job = (async () => {
      const state = previous ? await previous.catch(() => this.load(file)) : await this.load(file);
      const { games, lifetime } = state;
      if (games.some(g => g.id === game.id)) return state;
      const next = { version: 2, games: [...games.slice(1 - LIMIT), game],
        lifetime: accumulate(structuredClone(lifetime), game) };
      if (!games.length) await mkdir(this.dir, { recursive: true });
      await writeFile(file + '.tmp', JSON.stringify(next));
      await rename(file + '.tmp', file);
      return next;
    })();
    this.pending.set(file, job);
    try { return (await job).games; }
    finally { if (this.pending.get(file) === job) this.pending.delete(file); }
  }
}
