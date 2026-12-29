import assert from 'node:assert/strict';
import { createBallot, proposesChange } from '../server/bp.mjs';

const base = { body: 1, main: 0, sub: 3, move: 1, def: 1, ult: 1 };
const change = '1 0 3 1 0 1';
const human = () => ({ type: 'human' });
const bot = id => ({ type: 'human', playerBot: { id } });
const seats = () => Array.from({ length: 6 }, human);
function ballot(list = seats(), mode = 'classic', pick = 0, proposals = Array(6).fill(change)) {
  return createBallot(mode, list, Array(6).fill(base), proposals, 10000, n => pick % n);
}
function cast(b, targets, time = 100) {
  targets.forEach((v, i) => assert.ok(b.vote(i, v, time)));
  b.update(time);
}
assert.equal(proposesChange(base, '1 0 3 1 1 1'), false);
assert.equal(proposesChange(base, '1 0 3 1 9 1'), false);
for (const [targets, expected] of [[[0,-1,-1],0], [[-1,-1,-1],-1], [[2,2,2],2]]) {
  const b = ballot();
  cast(b, targets);
  assert.deepEqual(b.packet().lockedTeams, [true, false]);
  assert.equal(b.teams[0].winner, expected);
  assert.equal(b.vote(0, 1, 200), false);
}
for (const pick of [0, 1, 2]) {
  const b = ballot(seats(), 'classic', pick);
  cast(b, [0, 1, -1]);
  assert.equal(b.teams[0].locked, false);
  assert.ok(b.vote(2, 1, 300));
  b.update(300);
  assert.equal(b.teams[0].locked, false);
  b.update(10000, true);
  assert.equal(b.teams[0].winner, 1);
  for (const targets of [[0,1,-1], [0,1,2]]) {
    const t = ballot(seats(), 'classic', pick);
    cast(t, targets);
    t.update(10000, true);
    assert.equal(t.teams[0].winner, pick % (targets[2] < 0 ? 2 : 3));
  }
}
const a = ballot([human(), bot('astra'), bot('cat')]);
assert.equal(a.vote(0, 4, 1), false);
assert.equal(a.vote(0, 1.2, 1), false);
a.update(4999);
assert.deepEqual(a.packet().votes, {});
a.update(5000);
assert.equal(a.packet().votes[1], 1);
a.update(8000);
assert.notEqual(a.packet().votes[2], 2);
cast(a, [0], 9000);
a.update(10000, true);
assert.deepEqual(a.packet().votes, {0:0,1:0,2:0});
assert.equal(a.accepted(1), false);
for (const [id, mode] of [['solar','classic'],['cat','classic'],['cat','payload']]) {
  const b = ballot([human(), human(), bot(id)], mode);
  cast(b, [-1,-1]);
  b.update(1099);
  assert.equal(b.teams[0].locked, false);
  b.update(1100);
  assert.equal(b.teams[0].winner, 2);
}
for (const wants of [true,false]) {
  const seats = [human(),bot('astra'),bot('solar')];
  const b = ballot(seats, 'classic', 0, ['', wants ? change : '', change]);
  cast(b, [-1], 700);
  assert.deepEqual(b.packet().votes, {0:-1,1:wants ? 1 : -1});
  b.update(1699);
  assert.equal(b.teams[0].locked, false);
  b.update(1700);
  assert.equal(b.teams[0].winner, wants ? 1 : 2);
  assert.equal(b.packet().votes[2], wants ? -1 : 2);
}
const skip = ballot([human(),bot('astra'),bot('cat')], 'classic', 0, []);
skip.update(4999);
assert.deepEqual(skip.packet().votes, {});
skip.update(5000);
assert.deepEqual(skip.packet().votes, {1:-1});
cast(skip, [-1], 7800);
skip.update(8000);
assert.equal(skip.teams[0].locked, true);
assert.equal(skip.teams[0].winner, -1);
const override = ballot([human(),bot('astra'),bot('solar')]);
cast(override, [-1], 500);
cast(override, [0], 800);
assert.equal(override.teams[0].locked, false);
cast(override, [2], 1500);
override.update(2499);
assert.deepEqual(override.packet().votes, {0:2});
cast(override, [0], 2500);
override.update(3500);
assert.deepEqual(override.packet().votes, {0:0,1:0,2:0});
assert.equal(override.teams[0].locked, true);
const t = ballot([human(), human(), bot('solar')]);
cast(t, [1]);
t.update(1100);
assert.equal(t.packet().votes[2], 1);
cast(t, [0], 1200);
t.update(2200);
assert.equal(t.packet().votes[2], 0);
cast(t, [0,1], 2300);
assert.equal(t.packet().votes[2], -1);
assert.equal(t.teams[0].locked, false);
cast(t, [-1,1], 2400);
t.update(3400);
assert.equal(t.teams[0].winner, 1);
const all = ballot([bot('solar'), bot('cat'), bot('astra')]);
all.update(10000, true);
assert.deepEqual([0,1,2].filter(s => all.accepted(s)), [2]);
const crown = ballot([human(),bot('cat')], 'crown');
cast(crown, [-1]);
assert.equal(crown.teams[0].winner, -1);
console.log('BP votes, timing, ties, overrides and team locking OK');
