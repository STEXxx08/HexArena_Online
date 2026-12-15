import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ArenaDB } from '../server/db.mjs';
import { CompilerQueue } from '../server/compiler_queue.mjs';

const dataDir = fs.mkdtempSync('bin/season-test-');
const file = path.join(dataDir, 'db.json');
const original = {
  players: [{ id: 'p', tokenHash: 'test', pvpElo: 1891, pveElo: 1728, pveGames: 42, pvpGames: 8 }],
  humanMatches: [{ t: 100, winner: 'A' }],
  bots: [{ id: 'u_test', ownerId: 'p', tier: 'user', name: 'test', status: 'ready',
    binaryPath: 'test', submission: { status: 'ready', srcPath: 'example.cpp', eloDelta: -15 },
    games: 9, elo: 2250, rd: 50, wins: 7, losses: 1, draws: 1 }],
  botMatches: [{ botA: 'u_test', botB: 'baseline' }], dirtyForRefit: true,
};
fs.writeFileSync(file, JSON.stringify(original));
const reset = () => execFileSync(process.execPath, ['server/reset_v34.mjs', '--apply'],
  { env: { ...process.env, HEX_DATA_DIR: dataDir }, stdio: 'inherit' });
reset();
const raw = JSON.parse(fs.readFileSync(file));
assert.deepEqual(raw.players, original.players);
assert.deepEqual(raw.humanMatches, original.humanMatches);
assert.deepEqual(raw.botMatches, []);
assert.equal(raw.bots[0].submission.srcPath, 'example.cpp');
assert.equal(raw.dirtyForRefit, false);
assert.deepEqual(JSON.parse(fs.readFileSync(file + '.before-v34-' + raw.botSeason.startedAt)), original);
const db = new ArenaDB({ dataDir, binDir: 'bin', wasmDir: 'docs/wasm' });
db.init();
assert.equal(db.getBotLeaderboard().length, 0);
assert.equal(db.getBotLeaderboard({includeUnplayed: true}).length, 29);
assert([...db.bots.values()].every(b => b.elo === 1500 && b.rd === 350 && b.games === 0));
const queue = new CompilerQueue({ db, devDir: 'dev', matchSteps: 600,
  engineBin: process.platform === 'win32' ? 'bin/server_engine.exe' : 'bin/server_engine',
  getActiveLoad: () => ({ activePlayers: 0, activeBots: 0 }) });
assert.equal(queue._placementCandidates().length, 28);
await queue._processBackgroundMatch({ kind: 'calibrate', botId: 'team_atlas_0', opponentId: 'eclipse_0', seriesGames: 2 });
assert.equal(db.botMatches.length, 2);
assert.deepEqual(db.getBotLeaderboard().map(b => b.name).sort(), ['Atlas', '月蚀']);
assert(db.saveSync());
const saved = fs.readFileSync(file, 'utf8');
reset();
assert.equal(fs.readFileSync(file, 'utf8'), saved);
console.log('Preserved player data, reset once, replayed 2 rated matches', db.getBotLeaderboard().map(b => [b.name, b.games, b.elo]));
