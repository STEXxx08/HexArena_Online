import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ELO, DEFAULT_RD, DEFAULT_VOL } from './rating.mjs';

// Offline migration only. The activation script runs this with the service stopped.
const s2 = process.argv[2] === '--apply-s2';
if (!s2 && process.argv[2] !== '--apply') throw new Error('Use the offline activation script');
const season = s2 ? 's2-bands' : 'v3.4';
const tag = s2 ? season : 'v34';
const dataDir = path.resolve(process.env.HEX_DATA_DIR || 'data');
const file = path.join(dataDir, 'db.json');
const input = fs.readFileSync(file);
const db = JSON.parse(input);
if (!Array.isArray(db.players) || !Array.isArray(db.bots)) throw new Error('Invalid db.json');
if (db.botSeason?.id === season) {
  console.log('Bot ladder already initialized. No changes.', season);
} else {
  if (db.botSeason && !(s2 && db.botSeason.id === 'v3.4')) throw new Error('Unexpected season. Refusing to overwrite.');
  const seeds = new Map();
  if (s2) {
    const manifest = path.resolve(process.env.HEX_BIN_DIR || 'bin', 'native_manifest.json');
    const { bots } = JSON.parse(fs.readFileSync(manifest));
    for (const { id, initialElo } of bots) {
      if (!id || !Number.isInteger(initialElo) || initialElo <= 0) throw new Error('Missing seed: ' + id);
      seeds.set(id, initialElo);
    }
    if (bots.length !== 96 || seeds.size !== 96) throw new Error('Incomplete S2 release');
  }
  const now = Date.now();
  const backup = file + '.before-' + tag + '-' + now;
  fs.writeFileSync(backup, input, { flag: 'wx', mode: 0o600 });
  for (const b of db.bots) {
    const seed = b.ownerId === 'system' ? seeds.get(b.id) : undefined;
    Object.assign(b, { elo: seed ?? DEFAULT_ELO, rd: seed == null ? DEFAULT_RD : 110, vol: DEFAULT_VOL,
      games: 0, wins: 0, losses: 0, draws: 0, ratingSince: now });
    if (b.submission) delete b.submission.eloDelta;
  }
  let resetPlayerBots = 0;
  if (s2) {
    const statsDir = path.join(dataDir, 'player_stats');
    for (const p of db.players) {
      if (!p.playerBotId) continue;
      Object.assign(p, {
        elo: DEFAULT_ELO, rd: DEFAULT_RD, vol: DEFAULT_VOL, games: 0, wins: 0, losses: 0, draws: 0,
        pvpElo: DEFAULT_ELO, pvpRd: DEFAULT_RD, pvpVol: DEFAULT_VOL, pvpGames: 0, pvpWins: 0, pvpLosses: 0, pvpDraws: 0,
        pveElo: DEFAULT_ELO, pveRd: DEFAULT_RD, pveVol: DEFAULT_VOL, pveGames: 0, pveWins: 0, pveLosses: 0, pveDraws: 0,
        updatedAt: now,
      });
      for (const ladder of ['pvp', 'pve']) {
        fs.rmSync(path.join(statsDir, `${p.id}.${ladder}.json`), { force: true });
      }
      resetPlayerBots++;
    }
  }
  db.botMatches = [];
  db.dirtyForRefit = false;
  db.botSeason = { id: season, startedAt: now };
  db.savedAt = now;
  const tmp = file + '.' + tag + '-' + now;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, file);
  console.log('Initialized Bot ladder', season, 'Preserved players:', db.players.length - resetPlayerBots,
    'Reset playerBots:', resetPlayerBots, 'Backup:', backup);
}
