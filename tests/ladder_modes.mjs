import assert from 'node:assert/strict';
import { crownPairwiseResults, updateGlicko2, globalBradleyTerryRefit } from '../server/rating.mjs';
import { CompilerQueue } from '../server/compiler_queue.mjs';

// 1) 验证三方皇冠 ELO 零和守恒 & 单局幅度与 1v1 一致
{
  const base = { elo: 1500, rd: 110, vol: 0.06 };
  const refWin = updateGlicko2(base, [{ elo: 1500, rd: 110, score: 1 }]);
  const refLoss = updateGlicko2(base, [{ elo: 1500, rd: 110, score: 0 }]);
  const delta1v1 = refWin.elo - 1500;
  assert(delta1v1 > 10, '1v1 win delta should be positive');
  assert.equal(Math.round((refLoss.elo - 1500 + delta1v1) * 10), 0);

  const ratings = [base, base, base];

  // 1a) 400 - 300 - 200：第 1 名 = +1Δ，第 2 名 = -1/3Δ，第 3 名 = -2/3Δ；2/3 名都算 loss，总和严格零和
  const st123 = [{ primary: 400, secondary: 100 }, { primary: 300, secondary: 60 }, { primary: 200, secondary: 20 }];
  const c123 = [0, 1, 2].map((i) => crownPairwiseResults(i, st123, ratings));
  const u123 = c123.map((c) => updateGlicko2(base, c.results));
  assert.equal(c123[0].outcome, 'win');
  assert.equal(c123[1].outcome, 'loss');
  assert.equal(c123[2].outcome, 'loss');
  assert.equal(u123[0].elo, refWin.elo, '1st place should match 1v1 win delta');
  assert(Math.abs((u123[1].elo - 1500) + delta1v1 / 3) < 0.3, '2nd place (gap 100) should lose ~1/3 delta');
  assert(Math.abs((u123[2].elo - 1500) + (delta1v1 * 2) / 3) < 0.3, '3rd place (gap 200) should lose ~2/3 delta');
  assert.equal(u123[0].rd, refWin.rd, 'RD contraction should match a single 1v1 game');
  assert(u123[1].elo > u123[2].elo, '2nd place ELO must be better than 3rd place');
  assert(Math.abs((u123[0].elo + u123[1].elo + u123[2].elo) - 4500) < 0.3, '400-300-200 ELO sum must be zero-sum');

  // 1b) 两人同冠（并列第 1）：两个平局一个失败，各约 +0.5Δ，第 3 名 -1Δ，总和守恒
  const stTieTop = [{ primary: 400, secondary: 100 }, { primary: 400, secondary: 100 }, { primary: 200, secondary: 20 }];
  const cTop = [0, 1, 2].map((i) => crownPairwiseResults(i, stTieTop, ratings));
  const uTop = cTop.map((c) => updateGlicko2(base, c.results));
  assert.equal(cTop[0].outcome, 'draw');
  assert.equal(cTop[1].outcome, 'draw');
  assert.equal(cTop[2].outcome, 'loss');
  assert.equal(uTop[0].elo, uTop[1].elo);
  assert(Math.abs((uTop[0].elo - 1500) - delta1v1 * 0.5) < 0.3, 'co-champions should get ~0.5x delta');
  assert.equal(uTop[2].elo, refLoss.elo);
  assert(Math.abs((uTop[0].elo + uTop[1].elo + uTop[2].elo) - 4500) < 0.3, 'co-champion ELO sum must be zero-sum');

  // 1c) 两人并列垫底：第 1 名 +1Δ，后两名各约 -0.5Δ
  const stTieBot = [{ primary: 30, secondary: 100 }, { primary: 10, secondary: 20 }, { primary: 10, secondary: 20 }];
  const cBot = [0, 1, 2].map((i) => crownPairwiseResults(i, stTieBot, ratings));
  const uBot = cBot.map((c) => updateGlicko2(base, c.results));
  assert.equal(uBot[0].elo, refWin.elo);
  assert.equal(uBot[1].elo, uBot[2].elo);
  assert(Math.abs((uBot[1].elo - 1500) + delta1v1 * 0.5) < 0.3);
  assert(Math.abs((uBot[0].elo + uBot[1].elo + uBot[2].elo) - 4500) < 0.3);

  // 1d) 三方全平
  const stAllTie = [{ primary: 20, secondary: 50 }, { primary: 20, secondary: 50 }, { primary: 20, secondary: 50 }];
  const cAll = [0, 1, 2].map((i) => crownPairwiseResults(i, stAllTie, ratings));
  assert(cAll.every((c) => c.outcome === 'draw'));
  assert(cAll.every((c) => updateGlicko2(base, c.results).elo === 1500));
}

// 2) 验证推车攻防：上下半场合算 1 局，每次校准打 2 整局并换边（共 4 半场）
{
  const bots = new Map([
    ['s2p_a', { id: 's2p_a', name: 'PA', mode: 'payload', modes: ['payload'], status: 'ready', elo: 1500, rd: 110, vol: 0.06, games: 0, wins: 0, losses: 0, draws: 0, binaryPath: '/bin/pa' }],
    ['s2p_b', { id: 's2p_b', name: 'PB', mode: 'payload', modes: ['payload'], status: 'ready', elo: 1500, rd: 110, vol: 0.06, games: 0, wins: 0, losses: 0, draws: 0, binaryPath: '/bin/pb' }],
  ]);
  const db = {
    bots,
    botMatches: [],
    dirtyForRefit: false,
    rankedId: (id) => id,
    rankedPaths: (_id, bin, sz) => Array.from({ length: sz }, () => bin),
    resolveBotBinary: (id) => bots.get(id)?.binaryPath || null,
    scheduleSave() {},
  };
  const calls = [];
  const queue = new CompilerQueue({
    db,
    devDir: 'dev',
    engineBin: 'bin/server_engine',
    getActiveLoad: () => ({ activePlayers: 0, activeBots: 0 }),
    matchRunner: async (req) => {
      calls.push({ atk: req.botAName, def: req.botBName, paths: req.botPaths });
      // PA 进攻推进 900，PB 进攻推进 600（均未到终点 1600）-> PA 两整局都胜
      const best = req.botAName === 'PA' ? 900 : 600;
      return { mode: 'payload', cartBest: best, cartProgress: best, cartFinished: -1, scoreA: best, scoreB: 10, timeouts: 0 };
    },
  });
  await queue._processBackgroundMatch({ kind: 'calibrate', botId: 's2p_a', opponentId: 's2p_b', seriesGames: 2 });
  assert.equal(calls.length, 4, '2 full payload games should run 4 halves');
  // 第 1 整局：PA 先攻后守；第 2 整局：PB 先攻后守（换边）
  assert.deepEqual(calls.map((c) => `${c.atk}->${c.def}`), ['PA->PB', 'PB->PA', 'PB->PA', 'PA->PB']);
  assert.equal(bots.get('s2p_a').games, 2);
  assert.equal(bots.get('s2p_a').wins, 2);
  assert.equal(bots.get('s2p_b').games, 2);
  assert.equal(bots.get('s2p_b').losses, 2);
  assert.equal(db.botMatches.length, 2);
}

// 3) 验证皇冠：选 3 支真实队伍、轮换 3 局席位、三队同步结算守恒 ELO 与 0.5 权重对局记录
{
  const mkCrown = (id, name) => ({
    id, name, mode: 'crown', modes: ['crown'], status: 'ready',
    elo: 1500, rd: 110, vol: 0.06, games: 0, wins: 0, losses: 0, draws: 0,
    binaryPath: `/bin/${id}`,
  });
  const bots = new Map([
    ['s2c_a', mkCrown('s2c_a', 'CA')],
    ['s2c_b', mkCrown('s2c_b', 'CB')],
    ['s2c_c', mkCrown('s2c_c', 'CC')],
  ]);
  const db = {
    bots,
    botMatches: [],
    dirtyForRefit: false,
    rankedId: (id) => id,
    rankedPaths: (_id, bin, sz) => Array.from({ length: sz }, () => bin),
    resolveBotBinary: (id) => bots.get(id)?.binaryPath || null,
    scheduleSave() {},
  };
  const rotations = [];
  const queue = new CompilerQueue({
    db,
    devDir: 'dev',
    engineBin: 'bin/server_engine',
    getActiveLoad: () => ({ activePlayers: 0, activeBots: 0 }),
    matchRunner: async (req) => {
      const seatOrder = [req.botPaths[0], req.botPaths[2], req.botPaths[4]].map((p) => p.replace('/bin/', ''));
      rotations.push(seatOrder);
      // 每局固定 s2c_a 30分（第1）、s2c_b 20分（第2）、s2c_c 10分（第3）
      const scoreOf = (id) => (id === 's2c_a' ? 30 : (id === 's2c_b' ? 20 : 10));
      return {
        mode: 'crown',
        scoreA: scoreOf(seatOrder[0]),
        scoreB: scoreOf(seatOrder[1]),
        scoreC: scoreOf(seatOrder[2]),
        crownHold: [scoreOf(seatOrder[0]) * 5, scoreOf(seatOrder[1]) * 5, scoreOf(seatOrder[2]) * 5],
        winner: ['A', 'B', 'C'][seatOrder.indexOf('s2c_a')],
        timeouts: 0,
      };
    },
  });
  await queue._processBackgroundMatch({ kind: 'calibrate', botId: 's2c_a', opponentId: 's2c_b', thirdOpponentId: 's2c_c', seriesGames: 3 });
  assert.deepEqual(rotations, [
    ['s2c_a', 's2c_b', 's2c_c'],
    ['s2c_b', 's2c_c', 's2c_a'],
    ['s2c_c', 's2c_a', 's2c_b'],
  ]);
  assert.equal(bots.get('s2c_a').games, 3);
  assert.equal(bots.get('s2c_b').games, 3);
  assert.equal(bots.get('s2c_c').games, 3);
  assert.equal(bots.get('s2c_a').wins, 3);
  assert.equal(bots.get('s2c_b').losses, 3);
  assert.equal(bots.get('s2c_c').losses, 3);
  assert(bots.get('s2c_a').elo > bots.get('s2c_b').elo && bots.get('s2c_b').elo > bots.get('s2c_c').elo);
  assert(Math.abs((bots.get('s2c_a').elo + bots.get('s2c_b').elo + bots.get('s2c_c').elo) - 4500) < 1.0);
  assert.equal(db.botMatches.length, 9, '3 crown games x 3 pairwise records');
  assert(db.botMatches.every((m) => m.weight === 0.5));
}

console.log('Ladder modes (payload two-half, crown 3-team rotation & zero-sum ELO) tests passed');
