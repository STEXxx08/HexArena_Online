import assert from 'node:assert/strict';
import { computePlayerRating, parseStatBundle, createReplayDetails, readReplayDetail } from '../docs/stage/replay-details.js';

const empty = { kills: 0, assists: 0, deaths: 0, dmgDealt: 0, dmgTaken: 0, healDone: 0, stunT: 0, slowT: 0 };
const normal = { ...empty, kills: 2, assists: 1, deaths: 1, dmgDealt: 25000, dmgTaken: 20000 };
const adv = Array(13).fill(0);
const score = (mode, stat, modeStat = Array(6).fill(0), slot = 0) =>
  computePlayerRating(stat, adv, 1200, 0, [0, 2, 0, 1, 1, 0], { mode, slot, modeStat });
const part = (r, key) => r.parts.find(p => p.key === key).delta;

const oldStat = 'STAT 0 15000 20000 0 0 0 2 1 1';
const weighted = parseStatBundle([oldStat + ' 25000']).stats[0];
assert.equal(weighted.dmgDealt, 15000);
assert.equal(weighted.ratingDamage, 25000);
assert.equal(parseStatBundle([oldStat]).stats[0].ratingDamage, undefined);
for (const [mode, slot, base] of [
  ['classic', 0, 310], ['payload', 0, 210], ['payload', 3, 355], ['crown', 0, 325],
]) {
  for (const data of [adv, null]) {
    const output = stat => part(computePlayerRating(stat, data, 1200, 0, null, { mode, slot }), 'dmg');
    assert.equal(output(weighted), output(normal));
    assert.equal(output({ ...weighted, ratingDamage: base * 100 }), 0);
    assert.ok(output(weighted) > output(parseStatBundle([oldStat]).stats[0]));
  }
}

const attack = score('payload', normal);
const siege = score('payload', normal, [0, 0, 5500, 0, 0, 0]);
assert.equal(part(attack, 'dmg'), part(siege, 'dmg'));
assert.ok(part(siege, 'obj') > part(attack, 'obj'));
assert.equal(part(score('crown', normal, null), 'obj'), 0);
assert.ok(part(score('crown', normal, [0, 0, 0, 0, 240, 0]), 'obj') > 0);

for (const [mode, slot] of [['classic', 0], ['payload', 0], ['payload', 3], ['crown', 0]]) {
  const rate = stat => score(mode, stat, undefined, slot).rating;
  assert.ok(rate({ ...empty, dmgTaken: 60000, deaths: 4 }) < 0.5);
  assert.ok(rate({ ...normal, kills: 18, assists: 8, deaths: 0, dmgDealt: 180000, healDone: 35000, stunT: 180 }) > 3);
  // Sweep across the lower transition and through the reference band without rounding.
  for (const base of [empty, normal]) {
    let prev = rate({ ...base, dmgDealt: 0 });
    if (base === empty) assert.ok(prev >= 0.10 && prev < 0.25);
    for (let dmgDealt = 100; dmgDealt <= 150000; dmgDealt += 100) {
      const next = rate({ ...base, dmgDealt });
      assert.ok(next >= prev && next - prev < 0.01, `${mode}/${slot} at ${dmgDealt}: ${prev} -> ${next}`);
      prev = next;
    }
    if (base === normal) assert.ok(prev > 1.1);
  }
}
const line = 'TACTIC_STAT 1 200000 0 950';
const details = createReplayDetails();
readReplayDetail(line, details);
assert.deepEqual(details.tacticStats[1], parseStatBundle([line]).tacticStats[1]);
assert.equal(parseStatBundle([]).tacticStats[0], null);

function tracked(mode, slot, trace, ms = Array(6).fill(0), advanced = adv, player = normal) {
  return computePlayerRating(player, advanced, 1200, 0, [0, 2, 0, 1, 1, 0],
    { mode, slot, modeStat: ms, tacticStat: trace });
}
for (const [mode, slot] of [['classic', 0], ['payload', 0], ['payload', 3]]) {
  const unassisted = tracked(mode, slot, [0, 0, 0]);
  const assisted = tracked(mode, slot, [600000, 0, 0]);
  assert.ok(assisted.rating > unassisted.rating && assisted.rating - unassisted.rating < 0.08);
  // Direct personal effort survives a complete failure to advance the team objective.
  const inside = adv.slice();
  inside[3] = 900;
  const direct = tracked(mode, slot, null, undefined, inside);
  assert.ok(tracked(mode, slot, [0, 0, 0], undefined, inside).rating > direct.rating - 0.08);
}
const near = [0, 0, 0, 0, 400, 0];
const remote = tracked('crown', 0, [0, 400000, 0]);
assert.equal(remote.rating, tracked('crown', 0, [0, 400000, 0], near).rating);
assert.ok(remote.rating > tracked('crown', 0, [0, 220000, 0], near).rating);
assert.ok(tracked('crown', 0, [0, 660000, 0], near, adv, empty).rating < 0.5);
const picks = adv.slice();
picks[7] = 1;
const item = use => tracked('classic', 0, [0, 0, use], undefined, picks);
assert.ok(part(item(1000), 'obj') > part(item(0), 'obj'));
assert.equal(part(item(1000), 'sup'), part(item(0), 'sup'));
console.log('Performance rating checks passed');
