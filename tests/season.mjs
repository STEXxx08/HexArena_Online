import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ArenaDB } from '../server/db.mjs';
import { CompilerQueue } from '../server/compiler_queue.mjs';

const binDir = process.env.HEX_BIN_DIR || 'bin';
const dataDir = fs.mkdtempSync('bin/season-test-');
const file = path.join(dataDir, 'db.json');
const original = {
  players: [
    { id: 'p', tokenHash: 'test', pvpElo: 1891, pveElo: 1728, pveGames: 42, pvpGames: 8 },
    { id: 'pb_astra', playerBotId: 'astra', name: 'Astra', tokenHash: null,
      elo: 1820, rd: 65, games: 20, wins: 14, losses: 5, draws: 1,
      pvpElo: 1820, pvpRd: 65, pvpGames: 20, pvpWins: 14, pvpLosses: 5, pvpDraws: 1,
      pveElo: 1760, pveRd: 72, pveGames: 15, pveWins: 11, pveLosses: 4, pveDraws: 0 },
  ],
  humanMatches: [{ t: 100, winner: 'A' }],
  bots: [{ id: 'u_test', ownerId: 'p', tier: 'user', name: 'test', status: 'ready',
    binaryPath: 'test', submission: { status: 'ready', srcPath: 'example.cpp', eloDelta: -15 },
    games: 9, elo: 2250, rd: 50, wins: 7, losses: 1, draws: 1 }],
  botMatches: [{ botA: 'u_test', botB: 'baseline' }], dirtyForRefit: true,
};
fs.writeFileSync(file, JSON.stringify(original));
const statsDir = path.join(dataDir, 'player_stats');
fs.mkdirSync(statsDir, { recursive: true });
fs.writeFileSync(path.join(statsDir, 'p.pvp.json'), '{"version":2,"games":[]}');
fs.writeFileSync(path.join(statsDir, 'pb_astra.pvp.json'), '{"version":2,"games":[]}');
fs.writeFileSync(path.join(statsDir, 'pb_astra.pve.json'), '{"version":2,"games":[]}');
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
const db = new ArenaDB({ dataDir, binDir, wasmDir: 'docs/wasm' });
db.init();
assert.equal(db.getBotLeaderboard().length, 0);
assert.equal(db.getBotLeaderboard({includeUnplayed: true}).length, 29);
const bots = [...db.bots.values()];
assert(bots.every(b => b.games === 0));
assert.equal(db.bots.get('u_test').elo, 1500);
assert.equal(db.bots.get('u_test').rd, 350);
assert.equal(bots.filter(b => b.ownerId === 'system' && b.rd === 110).length, 96);
for (const prefix of ['', 's2p_', 's2c_']) {
  const pool = bots.filter(b => b.tier === 'sparring' && (prefix ? b.id.startsWith(prefix) : !b.id.startsWith('s2')));
  assert.deepEqual(pool.map(b => b.elo).sort(), [1200, 1400, 1500, 1500, 1700, 1700, 1700, 1700]);
}
for (const [id, elo] of Object.entries({'6_2-Astra': 1800, Carbon: 1500, Deepseek: 1200,
  team_panfeng_0: 1800, team_atlas_1: 1500, team_dragon_2: 1200, corona_0: 1900, eclipse_2: 1900})) {
  assert.equal(db.bots.get(id).elo, elo, id);
}
const s2 = bots.filter(b => /^s2[pc]_/.test(b.id));
assert.equal(s2.length, 52);
assert(s2.every(b => b.rd === 110 && b.elo >= 1200 && b.elo <= 1800));
for (const [mode, counts] of [['payload', [5, 2, 5]], ['crown', [7, 5, 6]]]) {
  const ranked = s2.filter(b => b.mode === mode && b.tier !== 'sparring' && db.rankedId(b.id) === b.id);
  assert.deepEqual([1800, 1500, 1200].map(elo => ranked.filter(b => b.elo === elo).length), counts);
}
assert.equal(db.rankedId('s2c_team1_1'), 's2c_team1_0');
assert.deepEqual(['s2p_p4', 's2p_p12', 's2c_p4', 's2c_p12', 's2c_team1_0', 's2c_team1_1']
  .map(id => db.bots.get(id).elo), [1800, 1200, 1800, 1200, 1800, 1800]);
Object.assign(db.bots.get('s2p_p4'), { games: 1, elo: 1921, rd: 102 });
Object.assign(db.bots.get('s2p_p12'), { elo: 1500, rd: 350 });
db.syncBuiltinBots();
assert.equal(db.bots.get('s2p_p4').elo, 1921);
assert.equal(db.bots.get('s2p_p4').rd, 102);
assert.equal(db.bots.get('s2p_p12').elo, 1200);
const queue = new CompilerQueue({ db, devDir: 'dev', matchSteps: 600,
  engineBin: process.platform === 'win32' ? binDir + '/server_engine.exe' : binDir + '/server_engine',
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

const resetS2 = () => execFileSync(process.execPath, ['server/reset_v34.mjs', '--apply-s2'],
  { env: { ...process.env, HEX_DATA_DIR: dataDir }, stdio: 'inherit' });
resetS2();
const migrated = JSON.parse(fs.readFileSync(file));
assert.equal(migrated.botSeason.id, 's2-bands');
assert.equal(fs.readFileSync(file + '.before-s2-bands-' + migrated.botSeason.startedAt, 'utf8'), saved);
const previous = JSON.parse(saved);
assert.deepEqual(migrated.players.find(p => p.id === 'p'), previous.players.find(p => p.id === 'p'));
const resetPb = migrated.players.find(p => p.id === 'pb_astra');
assert.equal(resetPb.playerBotId, 'astra');
assert.equal(resetPb.name, 'Astra');
assert.equal(resetPb.pvpElo, 1500);
assert.equal(resetPb.pvpRd, 350);
assert.equal(resetPb.pvpGames, 0);
assert.equal(resetPb.pveElo, 1500);
assert.equal(resetPb.pveRd, 350);
assert.equal(resetPb.pveGames, 0);
assert.equal(fs.existsSync(path.join(statsDir, 'p.pvp.json')), true);
assert.equal(fs.existsSync(path.join(statsDir, 'pb_astra.pvp.json')), false);
assert.equal(fs.existsSync(path.join(statsDir, 'pb_astra.pve.json')), false);
assert.deepEqual(migrated.humanMatches, previous.humanMatches);
assert.deepEqual(migrated.botMatches, []);
assert.equal(migrated.dirtyForRefit, false);
assert(migrated.bots.every(b => !b.games && !b.wins && !b.losses && !b.draws && b.ratingSince === migrated.botSeason.startedAt));
assert.deepEqual(migrated.bots.find(b => b.id === 'u_test').submission, previous.bots.find(b => b.id === 'u_test').submission);
const fresh = new ArenaDB({ dataDir, binDir, wasmDir: 'docs/wasm' });
fresh.init();
for (const b of migrated.bots) {
  const current = fresh.bots.get(b.id);
  assert.deepEqual([current.elo, current.rd], [b.elo, b.rd]);
}
assert.equal(fresh.bots.get('team_atlas_0').elo, 1500);
assert.equal(fresh.bots.get('eclipse_0').elo, 1900);
assert.equal(fresh.bots.get('s2p_p4').elo, 1800);
assert.equal(fresh.bots.get('u_test').ownerId, 'p');
assert.equal(fresh.bots.get('u_test').rd, 350);
assert.equal(fresh.getBotLeaderboard().length, 0);
Object.assign(fresh.bots.get('eclipse_0'), { games: 1, elo: 1912 });
assert(fresh.saveSync());
const afterGame = fs.readFileSync(file, 'utf8');
resetS2();
assert.equal(fs.readFileSync(file, 'utf8'), afterGame);
