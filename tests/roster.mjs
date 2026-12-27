import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runHeadlessBotMatch } from '../server/engine_proc.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8')).bots;
const bin = process.env.HEX_BIN_DIR || 'bin';
const native = read(bin + '/native_manifest.json');
const web = read('docs/wasm/bots_manifest.json');
assert.equal(native.length, 96);
assert.equal(web.length, 96);
const normWeb = web.map(({ module: _m, args: _a, ...bot }) => bot);
const normNative = native.map(({ binary: _b, module: _m, args: _a, ...bot }) => bot);
assert.deepEqual(normNative, normWeb);
const validatedWasm = new Set();
for (const bot of web) {
  const relJs = (bot.module || ('./wasm/bots/' + bot.id + '.js')).replace(/^\.\//, '');
  const wasmPath = 'docs/' + relJs.replace(/\.js$/, '.wasm');
  if (validatedWasm.has(wasmPath)) continue;
  assert(WebAssembly.validate(readFileSync(wasmPath)), wasmPath);
  validatedWasm.add(wasmPath);
}
const engineBin = process.platform === 'win32' ? bin + '/server_engine.exe' : bin + '/server_engine';
const hasMode = (b, m) => Array.isArray(b.modes) ? b.modes.includes(m) : (b.mode || 'classic') === m;
const classicBots = native.filter(b => hasMode(b, 'classic'));
assert.equal(classicBots.length, 44);
for (const [index, start] of [0, 6, 12, 18, 20, 26, 32, 38].entries()) {
  const mapId = ['default', 'riverside', 'crosshair'][index % 3];
  const slice = classicBots.slice(start, start + 6);
  const botPaths = slice.map(b => bin + '/bots/' + b.binary);
  const botArgs = slice.map(b => b.args || []);
  const result = await runHeadlessBotMatch({ engineBin, mode: 'classic', botPaths, botArgs, mapId, steps: 300, seed: 42 });
  console.log('classic', start, mapId, result.scoreA, result.scoreB, 'timeouts', result.timeouts);
  assert.equal(result.timeouts, 0);
}
const payloadBots = native.filter(b => hasMode(b, 'payload'));
assert.equal(payloadBots.length, 20);
{
  const picks = ['s2p_p4', 's2p_p4', 's2p_p4', 's2p_p12', 's2p_p12']
    .map(id => payloadBots.find(b => b.id === id));
  const botPaths = [...picks.map(b => bin + '/bots/' + b.binary), ''];
  const botArgs = [...picks.map(b => b.args || []), []];
  const resP = await runHeadlessBotMatch({ engineBin, mode: 'payload', botPaths, botArgs, mapId: 'v3', steps: 300, seed: 42 });
  console.log('payload v3', 'cartBest', resP.cartBest, 'scoreB', resP.scoreB, 'timeouts', resP.timeouts);
  assert.equal(resP.timeouts, 0);
}
const crownBots = native.filter(b => hasMode(b, 'crown'));
assert.equal(crownBots.length, 32);
{
  const picks = ['s2c_team1_0', 's2c_team1_1', 's2c_p4', 's2c_p4', 's2c_p12', 's2c_p12']
    .map(id => crownBots.find(b => b.id === id));
  const botPaths = picks.map(b => bin + '/bots/' + b.binary);
  const botArgs = picks.map(b => b.args || []);
  const resC = await runHeadlessBotMatch({ engineBin, mode: 'crown', botPaths, botArgs, mapId: 'lake-v3b', steps: 300, seed: 42 });
  console.log('crown lake-v3b', resC.scoreA, resC.scoreB, resC.scoreC, 'hold', resC.crownHold, 'timeouts', resC.timeouts);
  assert.equal(resC.timeouts, 0);
}
