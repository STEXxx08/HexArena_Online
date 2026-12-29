// node tests/bp_compare.mjs <old player-bots dir> <new player-bots dir> [seed offset]
import { runHeadlessBotMatch } from '../server/engine_proc.mjs';
import { join } from 'node:path';
import { evalPayloadTwoHalf } from '../docs/stage/roster.mjs';
const [oldDir, newDir, offset = '0'] = process.argv.slice(2);
if (!oldDir || !newDir) throw Error('Pass both binary directories');
const suffix = process.platform === 'win32' ? '.exe' : '';
const roster = [
  ['astra', 'solar', 'cat'], ['solar', 'cat', 'astra'], ['cat', 'astra', 'solar'],
  ['agou', 'astra', 'amiao'], ['amiao', 'agou', 'solar'], ['cat', 'amiao', 'agou'],
];
const payload = process.argv.includes('--payload');
const opponents = process.argv.includes('--mixed')
  ? ['mid_balanced', 'mid_extreme_top', 'strong_balanced', '6_1-Terra', 'GLM-5_3', 'Opus-5_5']
  : ['strong_melee', 'strong_sniper', 'strong_ranged', '6_2-Astra', '6_2-Sol', 'Neon'];
const jobs = [];
for (const [i, team] of roster.entries()) {
  for (const [j, opp] of opponents.entries()) {
    const seed = 71001 + Number(offset) + i * 100 + j;
    const mapId = ['default', 'riverside', 'crosshair'][(i + j) % 3];
    if (!payload) for (const side of [0, 1]) jobs.push({ team, opp, side, seed, mapId });
  }
}
if (payload) {
  for (const [i, opp] of ['s2p_p1','s2p_p4','s2p_strong_ranged','s2p_p2'].entries()) {
    for (let j = 0; j < 4; j++) jobs.push({ team: roster[0], opp, seed: Number(offset) + 80000 + i*100+j });
  }
}
async function pair(dir, team, opp, seed) {
  const own = team.map(id => join(dir, id + suffix));
  const other = Array(3).fill('bin/bots/' + opp + suffix);
  const halves = [];
  for (const half of [0, 1]) {
    const r = await runHeadlessBotMatch({
      engineBin: 'bin/server_engine' + suffix, mode: 'payload', steps: 2400, seed: seed + half * 10000,
      botPaths: half ? [...other, ...own] : [...own, ...other],
      playerBotIds: half ? [null,null,null,...team] : [...team,null,null,null],
    });
    if (r.timeouts) throw Error('Bot timeout ' + seed);
    halves.push({ best: r.cartBest, finished: r.cartFinished, defScore: r.scoreB, swap: r.swappedSlot[half] });
  }
  return { halves, ...evalPayloadTwoHalf(...halves) };
}
async function worker() {
  while (jobs.length) {
    const job = jobs.shift();
    const { team, opp, side, seed, mapId } = job;
    const combine = (a, b) => side ? [...b, ...a] : [...a, ...b];
    for (const [key, dir] of [['before', oldDir], ['after', newDir]]) {
      if (payload) {
        job[key] = await pair(dir, team, opp, seed);
        continue;
      }
      const result = await runHeadlessBotMatch({
        engineBin: 'bin/server_engine' + suffix, steps: 2400, seed, mapId,
        botPaths: combine(team.map(id => join(dir, id + suffix)), Array(3).fill('bin/bots/' + opp + suffix)),
        playerBotIds: combine(team, [null, null, null]),
      });
      if (result.timeouts || result.ticks !== 2400) throw Error(JSON.stringify([job, result.timeouts, result.ticks]));
      const slot = result.swappedSlot[side];
      job[key] = { margin: (result.scoreA - result.scoreB) * (side ? -1 : 1),
        swap: slot < 0 ? null : team[slot % 3], kit: result.finalLoadouts[slot] };
    }
    console.log(JSON.stringify(job));
  }
}
await Promise.all(Array.from({length: 3}, worker));
