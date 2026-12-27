import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { PlayerStats, profileStats } from '../server/player_stats.mjs';

const root = await mkdtemp('bin/test-stats-');
const db = new PlayerStats(root);
const id = 'p_old';
const game = {
  id: 'first', mode: 'payload', result: 'win', eligible: true,
  halves: [
    { role: 'attack', kills: 6, deaths: 0, assists: 2, rating: 1.5 },
    { role: 'defense', kills: 2, deaths: 2, assists: 0, rating: 0.5 },
  ],
};
const bench = { ...game, id:'bench', halves:game.halves.slice(0, 1) };
assert.deepEqual(await db.read(id, 'pvp'), []);
assert.equal(profileStats([]).groups.all.kda, null);
const writes = [game, bench, bench].map(g => db.append(id, 'pve', g));
const { groups } = profileStats(await db.read(id, 'pve'));
await Promise.all(writes);
assert.equal(groups.payload.games, 2);
assert.equal(groups.attack.games, 2);
assert.equal(groups.defense.games, 1);
assert.equal(groups.attack.kda, 16);
assert.equal(groups.payload.kda, 9);
assert.equal(groups.all.averages.kills, 7);
assert.equal(groups.all.averages.assists, 2);
assert.equal(groups.all.averages.deaths, 1);
assert.equal(groups.all.rating, 1.25);
await Promise.all(Array.from({length:105}, (_,i) => db.append(id, 'pvp', { ...game, id:String(i) })));
const restarted = new PlayerStats(root);
const saved = await restarted.read(id, 'pvp');
assert.equal(saved.length, 100);
assert.equal(saved[0].id, '5');
assert.equal(saved.at(-1).id, '104');
assert.equal((await restarted.read(id, 'pve')).length, 2);
assert.equal(db.pending.size, 0);
const migrated = db.file('p_legacy', 'pve');
await writeFile(migrated, JSON.stringify({ version:1, games:[game, bench] }));
const legacy = await db.readState('p_legacy','pve');
assert.equal(legacy.lifetime.payload.games, 2);
const classic = { ...game, mode:'classic', result:'loss', halves:[{kills:1,deaths:2,assists:0,rating:0.5}] };
await Promise.all(Array.from({length:100}, (_,i) => db.append('p_legacy','pve',{...classic,id:'c'+i})));
await db.append('p_legacy','pve',{...classic,id:'c99'});
const state = await restarted.readState('p_legacy','pve');
const profile = profileStats(state.games, state.lifetime);
assert.equal(profile.lifetime.all.games, 102);
assert.equal(profile.lifetime.all.wins, 2);
assert.equal(profile.lifetime.all.kda, 0.58);
assert.equal(profile.lifetime.payload.games, 2);
assert.equal(profile.lifetime.payload.kda, 9);
assert.equal(profile.lifetime.defense.games, 1);
assert.equal(profile.lifetime.attack.games, 2);
assert.equal(profile.groups.all.games, 100);
assert.equal(profile.groups.all.kda, 0.5);
assert.equal(profile.groups.payload.games, 0);
assert.equal(profile.recent.length, 100);
assert.equal((await restarted.readState(id, 'pvp')).lifetime.all.games, 105);
const file = db.file('p_invalid', 'pve');
await writeFile(file, '{');
await assert.rejects(db.append('p_invalid','pve', game));
assert.equal(await readFile(file, 'utf8'), '{');
await assert.rejects(db.read('../escape', 'pve'));
console.log('Player stats OK');
