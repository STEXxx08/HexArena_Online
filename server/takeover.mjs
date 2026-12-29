import { SandboxBot } from './sandbox_bot.mjs';

export const GRACE_MS = 5000;

export function isAbandoned({ offlineTicks, playedTicks }) {
  return playedTicks > 0 && offlineTicks * 5 >= playedTicks * 2;
}

// Count completed games only. Old disconnect timestamps are not game records.
export function recordAbandonment(player, id, now) {
  const recent = (player.abandonedGames || []).filter(g => g.time > now - 5 * 3600000);
  if (recent.some(g => g.id === id)) return;
  player.abandonedGames = [...recent, { id, time: now }].slice(-3);
  if (player.abandonedGames.length === 3) player.abandonmentBadgeUntil = now + 72 * 3600000;
}

export function abandonmentFactor(abandoned, outcome, rawDelta) {
  return abandoned && outcome === 'win' && rawDelta > 0 ? 0.5 : 1;
}

// Replay only the protocol handshake. Discard all draft decisions and supply
// the actual final loadouts, then start observations at the current tick.
export async function startBaseline(engine, slot, spec, stillOffline) {
  if (!spec?.binaryPath) throw new Error('baseline unavailable');
  const bot = new SandboxBot(spec.binaryPath, { nice: 5, maxTimeouts: 35, args: spec.args || [] });
  let ready = false;
  try {
    for (const cmd of ['init_header', 'draft_loadouts', 'draft_msgs', 'final_loadouts']) {
      if (!stillOffline()) return null;
      const { text } = await engine.request({ cmd, slot });
      bot.pushInput(text);
      if (cmd !== 'final_loadouts' && !(await bot.readOutputLine(600, ''))) {
        throw new Error('baseline handshake failed at ' + cmd);
      }
    }
    ready = stillOffline();
    return ready ? bot : null;
  } finally {
    if (!ready) bot.close();
  }
}
