export const GAME_MODES = {
  classic: { id: 'classic', label: '经典占点 (3v3)', shortLabel: '经典 3v3', seats: 6, teams: 2, teamSize: 3, maxBots: 4, defaultSteps: 3000, defaultMap: 'default' },
  payload: { id: 'payload', label: '推车攻防 (攻防互换 · 3攻2守)', shortLabel: '推车攻防', seats: 6, teams: 2, teamSize: 3, maxBots: 4, defaultSteps: 2400, defaultMap: 'v3' },
  crown: { id: 'crown', label: '皇冠湖心岛 (2v2v2)', shortLabel: '皇冠混战', seats: 6, teams: 3, teamSize: 2, maxBots: 4, defaultSteps: 3000, defaultMap: 'lake-v3b' },
};

export const MODE_MAPS = {
  classic: { default: 'Default', riverside: 'Riverside', crosshair: 'Crosshair' },
  payload: { v3: '折返工厂 (V3)' },
  crown: { 'lake-v3b': '湖心岛 (V3b)' },
};

export const maps = MODE_MAPS.classic;

export const validMode = (mode) => typeof mode === 'string' && Object.hasOwn(GAME_MODES, mode);
export const normalizeMode = (mode) => (validMode(mode) ? mode : 'classic');
export const mapsForMode = (mode) => MODE_MAPS[normalizeMode(mode)] || MODE_MAPS.classic;
export const defaultMapForMode = (mode) => GAME_MODES[normalizeMode(mode)].defaultMap;
export const validMap = (id, mode = 'classic') => typeof id === 'string' && Object.hasOwn(mapsForMode(mode), id);
export const modeMaxBots = (mode) => GAME_MODES[normalizeMode(mode)].maxBots;
export const modeActiveSeats = (mode) => GAME_MODES[normalizeMode(mode)].seats;
export const modeTeamCount = (mode) => GAME_MODES[normalizeMode(mode)].teams;
export const modeDefaultSteps = (mode) => GAME_MODES[normalizeMode(mode)].defaultSteps;
// 单半场引擎有效席位（Payload 单半场 0..2 进攻、3..4 防守，5 禁用）
export const slotActive = (mode, slot) => slot >= 0 && slot < 6 && !(normalizeMode(mode) === 'payload' && slot === 5);
// 房间 / 离线整局配置有效席位（推车两半场换边共 6 席，A3/B3 防守轮休）
export const roomSlotActive = (_mode, slot) => slot >= 0 && slot < 6;
export const payloadBenchRoomSlot = (halfIdx) => (halfIdx === 1 ? 2 : 5);
export const payloadEngineToRoom = (halfIdx) => (halfIdx === 1 ? [3, 4, 5, 0, 1, 2] : [0, 1, 2, 3, 4, 5]);
export const payloadRoomToEngine = (halfIdx, roomSlot) => {
  if (roomSlot < 0 || roomSlot >= 6) return -1;
  const map = payloadEngineToRoom(halfIdx);
  for (let ep = 0; ep < 5; ep++) {
    if (map[ep] === roomSlot) return ep;
  }
  return -1;
};
export function evalPayloadTwoHalf(h0, h1) {
  const bestA = Math.max(0, Number(h0?.best ?? h0?.progress ?? 0));
  const finA = (h0?.finished != null && Number(h0.finished) >= 0) ? Number(h0.finished) : -1;
  const scoreB = Math.max(0, Number(h0?.defScore ?? h0?.scoreB ?? 0));
  const bestB = Math.max(0, Number(h1?.best ?? h1?.progress ?? 0));
  const finB = (h1?.finished != null && Number(h1.finished) >= 0) ? Number(h1.finished) : -1;
  const scoreA = Math.max(0, Number(h1?.defScore ?? h1?.scoreB ?? 0));
  let winner = -1;
  if (bestA !== bestB) winner = bestA > bestB ? 0 : 1;
  else if (bestA >= 1600) winner = finA !== finB ? (finA < finB ? 0 : 1) : -1;
  else if (scoreA !== scoreB) winner = scoreA > scoreB ? 0 : 1;
  return { winner, bestA, finA, scoreA, bestB, finB, scoreB };
}
export const slotTeam = (mode, slot) => (normalizeMode(mode) === 'crown' ? Math.floor(slot / 2) : (slot < 3 ? 0 : 1));
export const slotInTeam = (mode, slot) => (normalizeMode(mode) === 'crown' ? (slot % 2) : (slot % 3));
export const defaultBotForMode = (mode) => {
  const m = normalizeMode(mode);
  if (m === 'payload') return 's2p_baseline_stock';
  if (m === 'crown') return 's2c_baseline_basic';
  return 'baseline';
};

export function botSupportsMode(bot, mode = 'classic') {
  const m = normalizeMode(mode);
  if (!bot) return false;
  if (Array.isArray(bot.modes) && bot.modes.length > 0) return bot.modes.includes(m);
  if (typeof bot.id === 'string') {
    if (bot.id.startsWith('s2p_')) return m === 'payload';
    if (bot.id.startsWith('s2c_')) return m === 'crown';
  }
  return m === 'classic';
}

export const teamOnly = (id) => /^(team_[a-z]+|eclipse)_[012]$/.test(id) || /^s2c_team\d+_[01]$/.test(id);
export const individual = (bot, slot) => !teamOnly(bot.id) && (!guest(bot.id) || bot.id === 'corona_' + (slot % 3));
export const guest = (id) => /^(corona|eclipse)_[012]$/.test(id);

export const side = (seats, index, mode = 'classic') => {
  const m = normalizeMode(mode);
  if (m === 'crown') {
    const t = Math.floor(index / 2);
    return seats.slice(t * 2, t * 2 + 2);
  }
  return seats.slice(index < 3 ? 0 : 3, index < 3 ? 3 : 6);
};

export const unifiedFillSlots = (mode = 'classic') => (normalizeMode(mode) === 'crown' ? [1, 3, 5] : [2, 5]);
export const PAYLOAD_TURRET_PRESETS = Object.freeze([
  {
    id: 'default',
    botId: '',
    tier: 'baseline',
    label: '引擎默认 / Baseline（基础锁近）',
    shortLabel: '默认 / Baseline',
    desc: '引擎默认逻辑（baseline_stock 同款）：锁定射程 65m 内最近的可见进攻方，直线指向当前坐标并附 ±4.5° 散布，无速度预判与掩体绕避。',
  },
  {
    id: 's2p_mid_balanced',
    botId: 's2p_mid_balanced',
    tier: 'mid',
    label: '中档均衡 · mid_balanced（预判控圈）',
    shortLabel: '中档均衡',
    desc: '测速预判弹道并检测墙体/台阶/推车遮挡；优先压制推车圈、被控、可斩杀与持杖目标，第 4 发高能贯穿弹寻找穿双人射界并避开反制/无敌。',
  },
  {
    id: 's2p_strong_melee',
    botId: 's2p_strong_melee',
    tier: 'strong',
    label: '强档近卫 · strong_melee（近身拆火）',
    shortLabel: '强档近卫',
    desc: '继承预判/通视/贯穿寻线，并对靠近己方守军 10.5m 内的突进进攻方给予最高加权（+11000），专攻贴脸保排与近身集火拆火。',
  },
  {
    id: 's2p_strong_sniper',
    botId: 's2p_strong_sniper',
    tier: 'strong',
    label: '强档狙杀 · strong_sniper（残血收割）',
    shortLabel: '强档狙杀',
    desc: '继承预判/通视/贯穿寻线，并对血量+护盾低于 5000 的残血目标给予高额加权（+9000），优先跨距离点杀补刀、压缩敌方人数。',
  },
]);
export const isPayloadTurretPresetId = (id) => PAYLOAD_TURRET_PRESETS.some((p) => p.id === id);
export const PAYLOAD_BO3_PERM = Object.freeze([4, 5, 3, 1, 2, 0]);
export const CROWN_BO3_PERM = Object.freeze([4, 5, 0, 1, 2, 3]);
export const rotatePayloadBo3Seats = (seats) => PAYLOAD_BO3_PERM.map((idx) => seats[idx] ?? null);
export const rotatePayloadBo3Slot = (slot) => (slot >= 0 && slot < 6 ? PAYLOAD_BO3_PERM.indexOf(slot) : slot);
export const rotateCrownBo3Seats = (seats) => CROWN_BO3_PERM.map((idx) => seats[idx] ?? null);
export const rotateCrownBo3Slot = (slot) => (slot >= 0 && slot < 6 ? CROWN_BO3_PERM.indexOf(slot) : slot);

export const locked = (seats, index, roomMode = 'pvp', gameMode = 'classic', unifiedFillAi = false) => {
  if (!roomSlotActive(gameMode, index)) return true;
  if (unifiedFillAi && unifiedFillSlots(gameMode).includes(index)) return true;
  if (normalizeMode(gameMode) === 'classic' && roomMode === 'pve' && index >= 3) return true;
  if (normalizeMode(gameMode) === 'payload' && roomMode === 'pve' && index >= 3) return true;
  if (normalizeMode(gameMode) === 'crown' && roomMode === 'pve' && index >= 2) return true;
  return side(seats, index, gameMode).some((s) => guest(s?.botId));
};

export const teamName = (value) => String(value || '').replace(/[\x00-\x1f|]/g, '').trim().slice(0, 12);

export function memberName(bot) {
  if (bot.team) return bot.name.slice(bot.team.length + 1);
  return bot.tier === 'sparring' ? bot.id : (bot.name || bot.id);
}

export function lineupName(ids, bots) {
  const members = ids.map((id) => bots.find((b) => b.id === id));
  const team = members[0]?.team;
  return team && members.every((b, i) => b?.team === team && b.seat === i) ? team : '';
}

export function lineupMember(bots, id, index, mode = 'classic') {
  const team = bots.find((b) => b.id === id)?.team;
  const seatIdx = normalizeMode(mode) === 'crown' ? (index % 2) : (index % 3);
  return team ? bots.find((b) => b.team === team && b.seat === seatIdx)?.id : id;
}
