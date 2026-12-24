export const maps = { default: 'Default', riverside: 'Riverside', crosshair: 'Crosshair' };
export const validMap = id => typeof id === 'string' && Object.hasOwn(maps, id);
export const teamOnly = id => /^(team_[a-z]+|eclipse)_[012]$/.test(id);
export const individual = (bot, slot) => !teamOnly(bot.id) && (!guest(bot.id) || bot.id === 'corona_' + (slot % 3));
export const guest = id => /^(corona|eclipse)_[012]$/.test(id);
export const side = (seats, index) => seats.slice(index < 3 ? 0 : 3, index < 3 ? 3 : 6);
export const locked = (seats, index, roomMode = 'pvp') => (roomMode === 'pve' && index >= 3) || side(seats, index).some(s => guest(s?.botId));
export const teamName = value => String(value || '').replace(/[\x00-\x1f|]/g, '').trim().slice(0, 12);
export function memberName(bot) {
  if (bot.team) return bot.name.slice(bot.team.length + 1);
  return bot.tier === 'sparring' ? bot.id : (bot.name || bot.id);
}

export function lineupName(ids, bots) {
  const members = ids.map(id => bots.find(b => b.id === id));
  const team = members[0]?.team;
  return team && members.every((b, i) => b?.team === team && b.seat === i) ? team : '';
}

export function lineupMember(bots, id, index) {
  const team = bots.find(b => b.id === id)?.team;
  return team ? bots.find(b => b.team === team && b.seat === index % 3)?.id : id;
}
