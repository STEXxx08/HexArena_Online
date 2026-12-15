import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runHeadlessBotMatch } from '../server/engine_proc.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8')).bots;
const bin = process.env.HEX_BIN_DIR || 'bin';
const native = read(bin + '/native_manifest.json');
const web = read('docs/wasm/bots_manifest.json');
assert.equal(native.length, 44);
assert.deepEqual(native.map(({ binary, ...bot }) => bot), web);
for (const { id } of web) {
  assert(WebAssembly.validate(readFileSync('docs/wasm/bots/' + id + '.wasm')), id);
}
const engineBin = process.platform === 'win32' ? bin + '/server_engine.exe' : bin + '/server_engine';
for (const [index, start] of [0, 6, 12, 18, 20, 26, 32, 38].entries()) {
  const mapId = ['default', 'riverside', 'crosshair'][index % 3];
  const botPaths = native.slice(start, start + 6).map(b => bin + '/bots/' + b.binary);
  const result = await runHeadlessBotMatch({ engineBin, botPaths, mapId, steps: 600, seed: 42 });
  console.log(start, mapId, result.scoreA, result.scoreB, 'timeouts', result.timeouts);
  assert.equal(result.timeouts, 0);
}
