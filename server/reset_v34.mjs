import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ELO, DEFAULT_RD, DEFAULT_VOL } from './rating.mjs';

// Offline migration only. The activation script runs this with the service stopped.
if (process.argv[2] !== '--apply') throw new Error('Use deploy_v34.sh activate --reset-bot-elo');
const file = path.resolve(process.env.HEX_DATA_DIR || 'data', 'db.json');
const input = fs.readFileSync(file);
const db = JSON.parse(input);
if (!Array.isArray(db.players) || !Array.isArray(db.bots)) throw new Error('Invalid db.json');
if (db.botSeason?.id === 'v3.4') {
  console.log('Bot ladder v3.4 already initialized. No changes.');
} else {
  if (db.botSeason) throw new Error('Unexpected season. Refusing to overwrite.');
  const now = Date.now();
  const backup = file + '.before-v34-' + now;
  fs.writeFileSync(backup, input, { flag: 'wx', mode: 0o600 });
  for (const b of db.bots) {
    Object.assign(b, { elo: DEFAULT_ELO, rd: DEFAULT_RD, vol: DEFAULT_VOL,
      games: 0, wins: 0, losses: 0, draws: 0, ratingSince: now });
    if (b.submission) delete b.submission.eloDelta;
  }
  db.botMatches = [];
  db.dirtyForRefit = false;
  db.botSeason = { id: 'v3.4', startedAt: now };
  db.savedAt = now;
  const tmp = file + '.v34-' + now;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, file);
  console.log('Initialized Bot ladder v3.4. Preserved players:', db.players.length, 'Backup:', backup);
}
