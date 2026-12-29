// game-ui.js —— HexArena 3v3 游玩优先 UI 控制器（屏幕状态机 / 技能栏 / 在线大厅 / BP / 排行榜 / 本地评测）

import {
  MAX_LOADOUT_PRESETS,
  addLoadoutPreset,
  deleteLoadoutPreset,
  deleteLocalStandaloneTurret,
  deriveServerUrls,
  exportRecoveryCode,
  importRecoveryCode,
  loadLoadoutPresets,
  loadLocalStandaloneTurret,
  loadPlayerState,
  loadSiteConfig,
  normalizeLoadout,
  saveLocalBotJs,
  saveLocalStandaloneTurret,
  savePlayerState,
  updateLoadoutPreset,
} from './player-store.js?v=20261226.3';
import {
  GAME_MODES, MODE_MAPS, PAYLOAD_TURRET_PRESETS, botSupportsMode, defaultBotForMode, defaultMapForMode,
  guest, individual, locked, maps, mapsForMode, modeActiveSeats, modeDefaultSteps,
  modeMaxBots, modeTeamCount, normalizeMode, side, slotActive, slotInTeam, slotTeam,
  teamOnly, unifiedFillSlots, validMap,
} from './roster.mjs?v=20261226.1';
import { TUTORIAL_DEMO_GROUPS, TUTORIAL_DEMOS } from './preview-3d.js?v=20261226.4';
import { BUILTIN_CHARACTER_MAP } from './voxel-characters.js';

let sharedPreview3D = null;
let sharedBpPreviewTeam = 0;
let syncTurretUiAll = null;

const $ = (id) => document.getElementById(id);

/**
 * Bilibili Toy 玩家输入内容安全检测封装：
 * - 非 Toy 环境（window.toy.checkInputSafety 不存在）直接放行；
 * - Toy 环境下严格处理 passed / rejected / unavailable / 307044 限流，unavailable 不视为通过。
 */
export async function checkToyInputSafety(text, scene = 'general') {
  const trimmed = String(text || '').trim();
  if (!trimmed) return { passed: true, status: 'ok' };
  const toySdk = typeof window !== 'undefined' ? window.toy : null;
  if (!toySdk || typeof toySdk.checkInputSafety !== 'function') {
    return { passed: true, status: 'ok' };
  }
  try {
    if (typeof toySdk.isSupport === 'function') {
      const supported = await toySdk.isSupport('checkInputSafety');
      if (!supported) return { passed: true, status: 'ok' };
    }
    const safeScene = String(scene || 'general').replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64) || 'general';
    const res = await toySdk.checkInputSafety({ text: trimmed, scene: safeScene });
    if (res?.passed) return { passed: true, status: 'ok' };
    if (res?.status === 'rejected') {
      return { passed: false, status: 'rejected', message: '输入内容未通过安全检测，请更换后再试。' };
    }
    return { passed: false, status: 'unavailable', message: '内容安全检测暂不可用，请稍后再试。' };
  } catch (err) {
    if (err?.code === 307044) {
      return { passed: false, status: 'rate_limited', message: '请求过于频繁，请稍后再试。' };
    }
    if (err?.type === 'not_logged_in') {
      return { passed: false, status: 'not_logged_in', message: '请先登录 B站账号后再提交自定义文本。' };
    }
    return { passed: false, status: 'unavailable', message: '内容安全检测失败，请稍后再试。' };
  }
}

const KEYBINDS_KEY = 'hexarena_keybinds_v1';
const CHAR_KEY = 'hexarena_live_char';

let builtinRoomBots = [
  { id: 'baseline', name: 'baseline (平衡基准)' },
  { id: 'rookie', name: 'rookie (入门陪练)' },
  { id: 'mid_balanced', name: 'mid_balanced (中档平衡)' },
  { id: 'mid_extreme_top', name: 'mid_extreme_top (中档冲锋)' },
  { id: 'strong_balanced', name: 'strong_balanced (强档均衡)' },
  { id: 'strong_melee', name: 'strong_melee (强档双刀)' },
  { id: 'strong_ranged', name: 'strong_ranged (强档远程)' },
  { id: 'strong_sniper', name: 'strong_sniper (强档狙击)' },
  { id: '6_1-Terra', name: '6.1-Terra' },
  { id: '6_2-Astra', name: '6.2-Astra' },
  { id: '6_2-Sol', name: '6.2-Sol' },
  { id: 'Carbon', name: 'Carbon' },
  { id: 'Deepseek', name: 'Deepseek' },
  { id: 'GLM-5_3', name: 'GLM-5.3' },
  { id: 'Hydrogen', name: 'Hydrogen' },
  { id: 'Neon', name: 'Neon' },
  { id: 'Opus-5_5', name: 'Opus-5.5' },
  { id: 'Qwen-4-Max', name: 'Qwen-4-Max' },
  { id: 'Step-5', name: 'Step-5' },
  { id: 'bot_0e00b819', name: '豆包' },
];
let _builtinBotsPromise = null;
async function loadBuiltinRoomBots() {
  if (_builtinBotsPromise) return _builtinBotsPromise;
  _builtinBotsPromise = fetch('./wasm/bots_manifest.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && Array.isArray(data.bots) && data.bots.length > 0) {
        builtinRoomBots = data.bots;
      }
      return builtinRoomBots;
    })
    .catch(() => builtinRoomBots);
  return _builtinBotsPromise;
}

export const DEFAULT_KEYBINDS = Object.freeze({
  moveUp: 'KeyW',
  moveDown: 'KeyS',
  moveLeft: 'KeyA',
  moveRight: 'KeyD',
  skill: 'KeyQ',
  moveSkill: 'ShiftLeft',
  defSkill: 'KeyE',
  ult: 'KeyR',
  interact: 'KeyF',
  roster: 'Tab',
});

const KEYBIND_LABELS = [
  ['moveUp', '向前移动'],
  ['moveDown', '向后移动'],
  ['moveLeft', '向左移动'],
  ['moveRight', '向右移动'],
  ['skill', '武器小技能'],
  ['moveSkill', '位移技能'],
  ['defSkill', '防御技能'],
  ['ult', '大招'],
  ['interact', '设施交互 (部署/重部署/迫击炮)'],
  ['roster', '开关双方战绩面板'],
];

const BODY_NAMES = ['重装(150血)', '均衡(100血)', '轻盈(60血)'];
const WEP_NAMES = ['能量弹', '狙击枪', '利刃', '法杖'];
const MOVE_NAMES = ['冲刺', '隐匿', '疾行'];
const DEF_NAMES = ['偏转力场', '应急护盾', '野蛮生长'];
const ULT_NAMES = ['致命激光', '死亡宣告', '鬼魅一击', '神秘祝福'];

// ------------------------------------------------------------ 技能图标与元数据
const MAIN_WEP_META = [
  { name: '能量弹', cd: 18, icon: '<circle cx="12" cy="12" r="5" fill="currentColor" opacity="0.25"/><circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' },
  { name: '狙击枪', cd: 50, icon: '<circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/>' },
  { name: '利刃', cd: 36, icon: '<path d="M5 19L19 5M14 5h5v5M7 13l4 4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>' },
  { name: '法杖', cd: 50, icon: '<path d="M12 4v16M4 12h16" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>' },
];

const WEP_SKILL_META = [
  { name: '过载连射', cd: 240, icon: '<path d="M13 2L4 14h7l-1 8 9-12h-7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' },
  { name: '双重射击', cd: 200, icon: '<path d="M4 15l8-8 3 3-8 8H4v-3zM12 15l8-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' },
  { name: '强力斩击', cd: 160, icon: '<path d="M4 20L20 4M15 4h5v5M4 12c3-5 7-7 12-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' },
  { name: '魔能陷阱', cd: 200, icon: '<polygon points="12,3 21,12 12,21 3,12" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>' },
];

const MOVE_META = [
  { name: '冲刺', cd: 240, icon: '<path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' },
  { name: '隐匿', cd: 420, icon: '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' },
  { name: '疾行', cd: 420, icon: '<path d="M4 16l6-6 3 3 7-7M15 6h5v5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>' },
];

const DEF_META = [
  { name: '偏转力场', cd: 320, icon: '<path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7l8-4z" fill="none" stroke="currentColor" stroke-width="2"/>' },
  { name: '应急护盾', cd: 480, icon: '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="4 2"/><path d="M12 8v8M8 12h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' },
  { name: '野蛮生长', cd: 600, icon: '<path d="M12 20V8M12 14c-4 0-6-2.5-6-6 3.5 0 6 2 6 6zm0-2c4 0 6-2.5 6-6-3.5 0-6 2-6 6z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' },
];

const ULT_META = [
  { name: '致命激光', icon: '<path d="M3 12h18M6 8l4 4-4 4M14 8l4 4-4 4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' },
  { name: '死亡宣告', icon: '<circle cx="12" cy="11" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 17v3h6v-3M10 10h.01M14 10h.01" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' },
  { name: '鬼魅一击', icon: '<path d="M12 3l3 6 6 1-4.5 4.5 1 6.5L12 18l-5.5 3 1-6.5L3 10l6-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>' },
  { name: '神秘祝福', icon: '<path d="M12 2l2.4 7.2H22l-6.2 4.5 2.4 7.3L12 16.5 5.8 21l2.4-7.3L2 9.2h7.6z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>' },
];

export function formatKeyCode(code) {
  if (!code) return '?';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'Shift';
  if (code === 'ControlLeft' || code === 'ControlRight') return 'Ctrl';
  if (code === 'AltLeft' || code === 'AltRight') return 'Alt';
  if (code === 'Space') return 'Space';
  return code;
}

// ------------------------------------------------------------ 体素形象选项
export const LIVE_CHAR_OPTIONS = (() => {
  const seen = new Set();
  const out = [];
  for (const item of BUILTIN_CHARACTER_MAP) {
    if (item.kind !== 'glb' || seen.has(item.target)) continue;
    seen.add(item.target);
    out.push({ id: item.id, label: item.label, kind: 'glb', url: item.target });
  }
  return out;
})();

export function getCharSpecById(id) {
  if (!id || id === 'auto') return null;
  return LIVE_CHAR_OPTIONS.find((x) => x.id === id) || null;
}

// ------------------------------------------------------------ 键位状态管理
let keybinds = { ...DEFAULT_KEYBINDS };
let listeningAction = null;

function loadKeybinds() {
  try {
    const raw = localStorage.getItem(KEYBINDS_KEY);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        for (const k of Object.keys(DEFAULT_KEYBINDS)) {
          if (typeof obj[k] === 'string' && obj[k]) keybinds[k] = obj[k];
        }
      }
    }
  } catch (_) {}
}

function saveKeybinds() {
  try { localStorage.setItem(KEYBINDS_KEY, JSON.stringify(keybinds)); } catch (_) {}
}

export function getKeybinds() {
  return keybinds;
}

export function isKeyFor(action, code) {
  const bind = keybinds[action];
  if (!bind) return false;
  if (bind === 'ShiftLeft' || bind === 'ShiftRight') {
    return code === 'ShiftLeft' || code === 'ShiftRight';
  }
  return code === bind;
}

export function isMoveKey(code) {
  return isKeyFor('moveUp', code) || isKeyFor('moveDown', code) ||
    isKeyFor('moveLeft', code) || isKeyFor('moveRight', code);
}

export function isRemappingKey() {
  return listeningAction !== null;
}

// ------------------------------------------------------------ 屏幕状态机 (home | live | replay)
export function setScreen(mode) {
  document.body.dataset.screen = mode;
  document.body.classList.toggle('live-mode', mode === 'live');
  if (mode !== 'live') {
    document.body.classList.remove('show-roster');
    document.body.classList.remove('hide-live-topbar');
  }
  const emptyEl = $('empty');
  if (emptyEl) emptyEl.style.display = mode === 'home' ? 'flex' : '';
}

export function toggleInGameRoster(force) {
  if (document.body.dataset.screen !== 'live') return;
  if (typeof force === 'boolean') document.body.classList.toggle('show-roster', force);
  else document.body.classList.toggle('show-roster');
}

// ------------------------------------------------------------ 底部英雄技能动作条渲染
let lastActionBarLayoutKey = '';
let actionBarSlots = [];

function buildActionBarForLoadout(pl) {
  const host = $('abSkills');
  if (!host || !pl) return;
  const mainM = MAIN_WEP_META[pl.main] || MAIN_WEP_META[0];
  const subM = MAIN_WEP_META[pl.sub] || MAIN_WEP_META[0];
  const skM = WEP_SKILL_META[pl.main] || WEP_SKILL_META[0];
  const mvM = MOVE_META[pl.move] || MOVE_META[0];
  const dfM = DEF_META[pl.def] || DEF_META[0];
  const ulM = ULT_META[pl.ult] || ULT_META[0];

  const defs = [
    { id: 'main', key: '左键', meta: mainM, maxCd: mainM.cd, isUlt: false },
    { id: 'sub', key: '右键', meta: subM, maxCd: subM.cd * 2, isUlt: false },
    { id: 'skill', key: formatKeyCode(keybinds.skill), meta: skM, maxCd: skM.cd, isUlt: false },
    { id: 'move', key: formatKeyCode(keybinds.moveSkill), meta: mvM, maxCd: mvM.cd, isUlt: false },
    { id: 'def', key: formatKeyCode(keybinds.defSkill), meta: dfM, maxCd: dfM.cd, isUlt: false },
    { id: 'ult', key: formatKeyCode(keybinds.ult), meta: ulM, maxCd: 100, isUlt: true },
  ];

  host.innerHTML = '';
  actionBarSlots = defs.map((d) => {
    const el = document.createElement('div');
    el.className = `ab-slot${d.isUlt ? ' ult' : ''}`;
    el.innerHTML =
      `<span class="ab-key">${d.key}</span>` +
      `<svg viewBox="0 0 24 24">${d.meta.icon}</svg>` +
      `<span class="ab-sname">${d.meta.name}</span>` +
      `<div class="ab-cd-mask"></div>` +
      `<div class="ab-cd-num"></div>`;
    host.appendChild(el);
    return {
      ...d,
      el,
      maskEl: el.querySelector('.ab-cd-mask'),
      numEl: el.querySelector('.ab-cd-num'),
    };
  });

  if ($('abTabKeyHint')) $('abTabKeyHint').textContent = formatKeyCode(keybinds.roster);
  if ($('btnInGameRoster')) $('btnInGameRoster').textContent = `战绩 (${formatKeyCode(keybinds.roster)})`;
}

export function updateHeroActionBar(pl, u, isSpectateAi) {
  const vitals = $('abVitals');
  const skills = $('abSkills');
  const statusRow = $('abStatusRow');
  if (!vitals || !skills) return;

  if (isSpectateAi || !pl || !u) {
    vitals.style.display = 'none';
    skills.style.display = 'none';
    if (statusRow) statusRow.innerHTML = '<span class="ab-buff">全 AI 观战模式 · 按 Tab 查看双方详细阵容</span>';
    return;
  }

  vitals.style.display = '';
  skills.style.display = '';

  const layoutKey = `${pl.main}|${pl.sub}|${pl.move}|${pl.def}|${pl.ult}|${keybinds.skill}|${keybinds.moveSkill}|${keybinds.defSkill}|${keybinds.ult}|${keybinds.roster}`;
  if (layoutKey !== lastActionBarLayoutKey) {
    lastActionBarLayoutKey = layoutKey;
    buildActionBarForLoadout(pl);
  }

  $('abHeroName').textContent = pl.name || 'Player';
  $('abHeroKda').textContent = `${u.kills || 0} / ${u.deaths || 0} / ${u.assists || 0}`;

  const maxHp = Math.max(1, u.max_hp || 10000);
  const hp = Math.max(0, u.hp || 0);
  const sh = Math.max(0, u.shield || 0);
  const sp = Math.max(0, Math.min(10000, u.sp || 0));

  $('abHpFill').style.width = `${Math.min(100, (hp / maxHp) * 100)}%`;
  $('abShFill').style.width = `${Math.min(100, (sh / maxHp) * 100)}%`;
  $('abHpTxt').textContent = u.alive
    ? `${Math.ceil(hp / 100)} / ${Math.round(maxHp / 100)}${sh > 0 ? ` (+${Math.ceil(sh / 100)})` : ''}`
    : `阵亡 · ${(Math.max(0, u.respawn_t || 0) / 20).toFixed(1)}s 复活`;
  $('abSpFill').style.width = `${(sp / 10000) * 100}%`;

  const cdMap = {
    main: u.cd_main || 0,
    sub: u.cd_sub || 0,
    skill: u.cd_skill || 0,
    move: u.cd_move || 0,
    def: u.cd_def || 0,
  };
  const fl = u.flags || 0;

  for (const s of actionBarSlots) {
    if (s.isUlt) {
      const pct = Math.floor(sp / 100);
      const ready = pct >= 100 && u.alive;
      const active = (u.laser_t || 0) > 0 || (u.windup_kind >= 6 && (u.windup_t || 0) > 0);
      s.el.className = `ab-slot ult ${active ? 'active' : (ready ? 'ready' : 'cooling')}`;
      s.maskEl.style.height = ready ? '0%' : `${100 - pct}%`;
      s.numEl.textContent = ready ? '' : `${pct}%`;
    } else {
      const cd = cdMap[s.id] || 0;
      const ready = cd <= 0 && u.alive;
      const active =
        (s.id === 'skill' && ((fl & (1 << 12)) || (fl & (1 << 13)) || (fl & (1 << 14)) || (pl.main === 3 && u.windup_kind === 5))) ||
        (s.id === 'move' && (
          (pl.move === 0 && (fl & (1 << 3))) ||
          (pl.move === 1 && (fl & (1 << 5))) ||
          (pl.move === 2 && u.alive && (u.cd_move || 0) > 320)
        )) ||
        (s.id === 'def' && ((fl & (1 << 4)) || (pl.def === 1 && (u.shield || 0) > 0) || (fl & (1 << 9))));
      s.el.className = `ab-slot ${active ? 'active' : (ready ? 'ready' : 'cooling')}`;
      const ratio = Math.min(1, cd / Math.max(1, s.maxCd));
      s.maskEl.style.height = cd > 0 ? `${Math.round(ratio * 100)}%` : '0%';
      s.numEl.textContent = cd > 0 ? (cd / 20).toFixed(1) : '';
    }
  }

  if (statusRow) {
    const pills = [];
    if (!u.alive) pills.push(`<span class="ab-buff warn">阵亡复活中 ${(u.respawn_t / 20).toFixed(1)}s</span>`);
    if (fl & (1 << 0)) pills.push('<span class="ab-buff warn">眩晕</span>');
    if (fl & (1 << 11)) pills.push('<span class="ab-buff">加速</span>');
    if (fl & (1 << 15)) pills.push('<span class="ab-buff warn">减速</span>');
    if (fl & (1 << 16)) pills.push('<span class="ab-buff warn">重伤 -40%治疗</span>');
    if (fl & (1 << 4)) pills.push('<span class="ab-buff gold">偏转力场</span>');
    if (fl & (1 << 5)) pills.push('<span class="ab-buff">隐匿</span>');
    if (fl & (1 << 6)) pills.push('<span class="ab-buff gold">无敌祝福</span>');
    if (fl & (1 << 7)) pills.push('<span class="ab-buff gold">不可阻挡</span>');
    if (fl & (1 << 12)) pills.push('<span class="ab-buff gold">过载连射</span>');
    if (fl & (1 << 13)) pills.push('<span class="ab-buff gold">双重射击就绪</span>');
    if (fl & (1 << 14)) pills.push('<span class="ab-buff gold">强力刀气</span>');
    statusRow.innerHTML = pills.join('');
  }
}

// ------------------------------------------------------------ 设置、键位与身份同步
function renderKeybindList() {
  const host = $('keybindList');
  if (!host) return;
  host.innerHTML = '';
  for (const [act, label] of KEYBIND_LABELS) {
    const row = document.createElement('div');
    row.className = 'kb-row';
    const sp = document.createElement('span');
    sp.textContent = label;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `kb-btn${listeningAction === act ? ' listening' : ''}`;
    btn.textContent = listeningAction === act ? '请按键...' : formatKeyCode(keybinds[act]);
    const conflicts = KEYBIND_LABELS.filter(([other]) => other !== act && isKeyFor(other, keybinds[act]));
    if (conflicts.length) {
      row.classList.add('conflict');
      btn.title = '键位冲突，与' + conflicts.map(([, name]) => '「' + name + '」').join('、') + '重复';
      btn.setAttribute('aria-invalid', 'true');
      btn.setAttribute('aria-label', label + ' ' + btn.textContent + '，' + btn.title);
    }
    btn.addEventListener('click', () => {
      listeningAction = (listeningAction === act) ? null : act;
      renderKeybindList();
    });
    row.append(sp, btn);
    host.appendChild(row);
  }
}

function savePlayerDataFromServer(pl, extra = {}) {
  if (!pl) return;
  const cur = loadPlayerState();
  const pvp = pl.pvp || {};
  const pve = pl.pve || {};
  savePlayerState({
    ...extra,
    ...(cur.nameAuto && pl.name ? { name: pl.name, nameAuto: false } : {}),
    playerId: pl.id,
    charId: pl.charId,
    elo: pvp.elo ?? pl.elo ?? 1500,
    rd: pvp.rd ?? pl.rd ?? 350,
    games: pvp.games ?? pl.games ?? 0,
    wins: pvp.wins ?? pl.wins ?? 0,
    losses: pvp.losses ?? pl.losses ?? 0,
    pvpElo: pvp.elo ?? pl.elo ?? 1500,
    pvpRd: pvp.rd ?? pl.rd ?? 350,
    pvpWins: pvp.wins ?? pl.wins ?? 0,
    pvpLosses: pvp.losses ?? pl.losses ?? 0,
    pveElo: pve.elo ?? 1500,
    pveRd: pve.rd ?? 350,
    pveWins: pve.wins ?? 0,
    pveLosses: pve.losses ?? 0,
  });
}

function syncPlayerBadge() {
  const p = loadPlayerState();
  const pvpElo = Math.round(p.pvpElo ?? p.elo ?? 1500);
  const pveElo = Math.round(p.pveElo ?? 1500);
  const badge = $('homePlayerBadge');
  if (badge) {
    badge.textContent = `玩家：${p.name || 'Player'} · 真人 ELO ${pvpElo} · 人机 ELO ${pveElo} · 战绩 ›`;
  }
  const olBadge = $('olMyEloBadge');
  if (olBadge) olBadge.textContent = `${p.name} · 真人 ELO ${pvpElo} · 人机 ${pveElo}`;
}

function populateCharSelects() {
  const saved = loadPlayerState().charId || (() => { try { return localStorage.getItem(CHAR_KEY) || 'auto'; } catch (_) { return 'auto'; } })();
  for (const selId of ['cmChar', 'olChar']) {
    const sel = $(selId);
    if (!sel) continue;
    sel.innerHTML = '<option value="auto">按昵称自动匹配</option>';
    for (const item of LIVE_CHAR_OPTIONS) {
      const op = document.createElement('option');
      op.value = item.id;
      op.textContent = item.label;
      sel.appendChild(op);
    }
    sel.value = LIVE_CHAR_OPTIONS.some((x) => x.id === saved) ? saved : 'auto';
    sel.addEventListener('change', () => {
      try { localStorage.setItem(CHAR_KEY, sel.value); } catch (_) {}
      savePlayerState({ charId: sel.value });
    });
  }
}

// ------------------------------------------------------------ 结算界面控制
let bo3GapState = null;
let openOnlineRoomPanel = null;
let leaveCurrentOnlineRoom = null;

function renderBo3ButtonState() {
  const btn = $('btnEndRematch');
  if (!btn || !bo3GapState) return;
  const sec = Math.max(0, Math.ceil((bo3GapState.deadline - Date.now()) / 1000));
  const rc = bo3GapState.readyCount ?? 0;
  const tot = bo3GapState.totalHumans ?? 1;
  btn.style.display = '';
  btn.disabled = Boolean(bo3GapState.sent);
  btn.textContent = bo3GapState.sent
    ? `✔ 已确认 (${sec}s · ${rc}/${tot})`
    : `⏭ 开始下一局 (${sec}s · ${rc}/${tot})`;
}

export function updateBo3IntermissionStatus(status) {
  if (!bo3GapState || !status) return;
  if (typeof status.readyCount === 'number') bo3GapState.readyCount = status.readyCount;
  if (typeof status.totalHumans === 'number') bo3GapState.totalHumans = status.totalHumans;
  if (typeof status.remainingMs === 'number') bo3GapState.deadline = Date.now() + status.remainingMs;
  renderBo3ButtonState();
}

export function showMatchEndOverlay(info) {
  const hero = $('matchEndHero');
  if (!hero) return;
  hero.style.display = 'flex';
  if (bo3GapState?.timer) clearInterval(bo3GapState.timer);
  bo3GapState = null;

  $('matchEndTitle').textContent = info.title || '对局结束';
  $('matchEndSub').textContent = info.subtitle || '可查看下方详细战绩数据';
  if ($('btnEndReturnRoom')) {
    $('btnEndReturnRoom').style.display = info.showReturnRoom ? '' : 'none';
  }
  if ($('btnEndWatchReplay')) {
    $('btnEndWatchReplay').style.display = info.hasReplayText ? '' : 'none';
  }
  if ($('btnEndDownloadReplay')) {
    $('btnEndDownloadReplay').style.display = info.hasReplayText ? '' : 'none';
  }
  const remBtn = $('btnEndRematch');
  if (remBtn) {
    if (info.bo3Intermission) {
      bo3GapState = {
        deadline: Date.now() + (info.bo3Intermission.nextGameInMs || 10000),
        readyCount: info.bo3Intermission.readyCount || 0,
        totalHumans: info.bo3Intermission.totalHumans || 1,
        sent: false,
        onReadyNext: info.bo3Intermission.onReadyNext,
        timer: null,
      };
      renderBo3ButtonState();
      bo3GapState.timer = setInterval(renderBo3ButtonState, 250);
    } else if (info.hideRematch) {
      remBtn.style.display = 'none';
      remBtn.disabled = false;
    } else {
      remBtn.style.display = '';
      remBtn.disabled = false;
      remBtn.textContent = info.rematchLabel || '🔁 再来一局';
    }
  }
}

export function hideMatchEndOverlay() {
  if (bo3GapState?.timer) clearInterval(bo3GapState.timer);
  bo3GapState = null;
  const hero = $('matchEndHero');
  if (hero) hero.style.display = 'none';
}

// ------------------------------------------------------------ 共用 BP 投票与换装弹窗控制
let sharedBpTimer = null;
let sharedBpHandlers = { onVote: null, onSwap: null };

export function closeBpModal() {
  if (sharedBpTimer) {
    clearInterval(sharedBpTimer);
    sharedBpTimer = null;
  }
  sharedBpHandlers = { onVote: null, onSwap: null };
  if (sharedPreview3D?.isMountedIn?.($('bpLoadoutPreviewHost'))) {
    sharedPreview3D.unmount();
  }
  $('bpModal')?.classList.remove('on');
}

function updateBpLoadoutPreview(triggerFx = null) {
  const host = $('bpLoadoutPreviewHost');
  if (!host || !sharedPreview3D || $('bpSwapView')?.style.display === 'none') return;
  const st = loadPlayerState();
  sharedPreview3D.mountLoadout(host, {
    name: st.name || 'Player',
    charId: $('olChar')?.value || $('cmChar')?.value || st.charId || 'auto',
    team: sharedBpPreviewTeam,
    body: parseInt($('bpBody')?.value || '1', 10),
    main: parseInt($('bpMain')?.value || '2', 10),
    sub: parseInt($('bpSub')?.value || '0', 10),
    move: parseInt($('bpMove')?.value || '0', 10),
    def: parseInt($('bpDef')?.value || '0', 10),
    ult: parseInt($('bpUlt')?.value || '0', 10),
  }, triggerFx ? { triggerFx } : {});
}

function startBpCountdown(timeoutMs) {
  if (sharedBpTimer) clearInterval(sharedBpTimer);
  const dur = Math.max(1000, Number(timeoutMs) || 10000);
  const startAt = performance.now();
  const tick = () => {
    const leftMs = Math.max(0, dur - (performance.now() - startAt));
    if ($('bpCountdown')) $('bpCountdown').textContent = `${Math.ceil(leftMs / 1000)}s`;
    if ($('bpBarFill')) $('bpBarFill').style.width = `${Math.max(0, Math.min(100, (leftMs / dur) * 100))}%`;
    if (leftMs <= 0 && sharedBpTimer) {
      clearInterval(sharedBpTimer);
      sharedBpTimer = null;
    }
  };
  tick();
  sharedBpTimer = setInterval(tick, 100);
}

function formatLoadoutShort(lo) {
  if (!lo) return '';
  return `${BODY_NAMES[lo.body] || ''} · ${WEP_NAMES[lo.main] || ''}/${WEP_NAMES[lo.sub] || ''} · ${MOVE_NAMES[lo.move] || ''}/${DEF_NAMES[lo.def] || ''}/${ULT_NAMES[lo.ult] || ''}`;
}

export function updateBpVoteCounts(votes, lockedTeams) {
  const { mySlot, myTeam, local } = sharedBpHandlers;
  if (!local && myTeam >= 0 && lockedTeams) {
    const locked = !!lockedTeams[myTeam];
    sharedBpHandlers.locked = locked;
    const pick = votes?.[mySlot];
    for (const card of document.querySelectorAll('#bpVoteView .bp-card:not(.readonly)')) {
      card.classList.toggle('selected', Number(card.dataset.slot) === pick);
      card.classList.toggle('bp-locked', locked);
    }
    $('btnBpKeep').disabled = locked;
    $('btnBpKeep').classList.toggle('bp-pass', pick === -1);
    $('bpHintText').textContent = locked ? '己方投票已锁定，等待其他队伍完成。'
      : (pick === -1 ? '你已弃票，仍可改投队友或自己。' : '锁定前可改票。') +
        '弃票不计入票数，倒计时结束后最高票平局随机选一人。';
  }
  const counts = new Map();
  for (const tg of Object.values(votes || {})) {
    counts.set(Number(tg), (counts.get(Number(tg)) || 0) + 1);
  }
  for (let s = 0; s < 6; s++) {
    const el = $(`bpVoteCnt_${s}`);
    if (el) el.textContent = `${counts.get(s) || 0} 票`;
  }
}

export function openBpVote(msg, { mySlot = -1, onVote = null, isLocal = false } = {}) {
  const bpModal = $('bpModal');
  if (!bpModal) return;
  sharedBpHandlers = { onVote, onSwap: null, mySlot, local: isLocal, locked: false };
  bpModal.classList.add('on');
  $('bpVoteView').style.display = '';
  $('bpSwapView').style.display = 'none';

  const isSpectator = mySlot < 0;
  const halfTag = msg.payloadHalf === 0
    ? ' · 上半场（蓝攻红守）'
    : (msg.payloadHalf === 1 ? ' · 下半场（红攻蓝守）' : '');
  const seriesPrefix = msg.series
    ? ` (BO${msg.series.bestOf || 3} 第 ${msg.series.gameIndex}/${msg.series.bestOf || 3} 局)`
    : '';
  if (isSpectator) {
    $('bpTitle').textContent = `⚔ 开局 BP${halfTag}${seriesPrefix} · ${msg.payloadHalf != null ? '本半场轮休观战' : 'AI 自动换装'}`;
    $('bpHintText').textContent = msg.payloadHalf != null
      ? '你所在的 3 号席位在防守半场轮休观战，待双方完成本半场 BP 后自动开始。'
      : '查看双方初始配装。倒计时结束或点击「开始对战」后，双方 AI 将自动换装并开战。';
  } else {
    $('bpTitle').textContent = isLocal
      ? `⚔ 开局 BP${halfTag}${seriesPrefix} · 第1阶段：选择换装席位`
      : `⚔ 开局 BP${halfTag}${seriesPrefix} · 第1阶段：投票选出换装席位`;
    $('bpHintText').textContent = isLocal
      ? '查看双方初始配装，点击己方席位选择换装位（选自己进入 10 秒换装；选 AI 队友由 AI 换装；或点下方“不换装”）。'
      : '点击自己或队友投票，弃票不计票。锁定前可改票，最高票平局时到点随机选择。';
  }
  if ($('btnBpKeep')) {
    const hideKeep = isSpectator && !isLocal && msg.payloadHalf != null;
    $('btnBpKeep').style.display = hideKeep ? 'none' : '';
    $('btnBpKeep').disabled = false;
    $('btnBpKeep').classList.remove('bp-pass');
    $('btnBpKeep').textContent = isSpectator ? '▶ 开始对战' : isLocal ? '✋ 本局不换装' : '✋ 弃票（不指定换装）';
  }
  startBpCountdown(msg.timeoutMs || 10000);

  const mode = normalizeMode(msg.mode || 'classic');
  const myTeam = mySlot >= 0 ? slotTeam(mode, mySlot) : -1;
  sharedBpHandlers.myTeam = myTeam;
  const isCrown = mode === 'crown';
  const isPayload = mode === 'payload';
  $('bpTeamGrid')?.classList.toggle('three-teams', isCrown);
  if ($('bpTeamCWrap')) $('bpTeamCWrap').style.display = isCrown ? '' : 'none';
  if ($('bpTeamAHdr')) $('bpTeamAHdr').textContent = isPayload ? (msg.payloadHalf === 1 ? '攻方（红方 B 队）' : '攻方（蓝方 A 队）') : '蓝方 A 队';
  if ($('bpTeamBHdr')) $('bpTeamBHdr').textContent = isPayload ? (msg.payloadHalf === 1 ? '守方（蓝方 A 队）' : '守方（红方 B 队）') : '红方 B 队';
  if ($('bpTeamCHdr')) $('bpTeamCHdr').textContent = '绿方 C 队';

  const renderSide = (hostEl, slotList, teamIdx) => {
    if (!hostEl) return;
    hostEl.innerHTML = '';
    const prefixes = isPayload ? ['攻A', '守B', '绿C'] : ['蓝A', '红B', '绿C'];
    for (const s of slotList) {
      const seat = msg.seats?.[s];
      const lo = msg.initLoadouts?.[s];
      const isAlly = myTeam === teamIdx;
      const card = document.createElement('div');
      card.className = `bp-card${isAlly ? '' : ' readonly'}`;
      card.dataset.slot = String(s);

      const top = document.createElement('div');
      top.style.display = 'flex';
      top.style.justifyContent = 'space-between';
      const nm = document.createElement('strong');
      const meTag = s === mySlot ? ' (你)' : '';
      nm.textContent = `${prefixes[teamIdx]}${slotInTeam(mode, s) + 1} · ${seat?.name || 'AI'}${meTag}`;
      const vSpan = document.createElement('span');
      vSpan.className = `bdg ${isAlly ? 'bdg-gold' : 'bdg-info'}`;
      vSpan.id = `bpVoteCnt_${s}`;
      vSpan.textContent = isSpectator ? 'AI' : isLocal ? (isAlly ? '点选换装' : '敌方') : '0 票';
      top.append(nm, vSpan);

      const sub = document.createElement('div');
      sub.style.fontSize = '11.5px';
      sub.style.color = '#94a3b8';
      sub.style.marginTop = '4px';
      sub.textContent = formatLoadoutShort(lo);

      card.append(top, sub);
      if (isAlly) {
        card.addEventListener('click', () => {
          if (sharedBpHandlers.locked) return;
          hostEl.querySelectorAll('.bp-card').forEach((c) => c.classList.remove('selected'));
          card.classList.add('selected');
          sharedBpHandlers.onVote?.(s);
        });
      }
      hostEl.appendChild(card);
    }
  };
  if (isCrown) {
    renderSide($('bpTeamA'), [0, 1], 0);
    renderSide($('bpTeamB'), [2, 3], 1);
    renderSide($('bpTeamC'), [4, 5], 2);
  } else if (isPayload) {
    renderSide($('bpTeamA'), [0, 1, 2], 0);
    renderSide($('bpTeamB'), [3, 4], 1);
  } else {
    renderSide($('bpTeamA'), [0, 1, 2], 0);
    renderSide($('bpTeamB'), [3, 4, 5], 1);
  }
}

export function openBpSwap(msg, { mySlot = -1, onSwap = null } = {}) {
  const bpModal = $('bpModal');
  if (!bpModal) return;
  sharedBpHandlers = { onVote: null, onSwap };
  bpModal.classList.add('on');
  startBpCountdown(msg.timeoutMs || 10000);
  const isMe = (msg.swapSlots || []).includes(mySlot);

  const halfTag = msg.payloadHalf === 0
    ? ' · 上半场（蓝攻红守）'
    : (msg.payloadHalf === 1 ? ' · 下半场（红攻蓝守）' : '');
  if (isMe) {
    $('bpTitle').textContent = `🛠 开局 BP${halfTag} · 第2阶段：调整你的最终配装`;
    $('bpHintText').textContent = '你已被选为本局己方换装位，请在倒计时结束前确认最终配装：';
    $('bpVoteView').style.display = 'none';
    $('bpSwapView').style.display = '';
    const lo = msg.initLoadouts?.[mySlot] || {};
    $('bpBody').value = String(lo.body ?? 1);
    $('bpMain').value = String(lo.main ?? 2);
    $('bpSub').value = String(lo.sub ?? 0);
    $('bpMove').value = String(lo.move ?? 0);
    $('bpDef').value = String(lo.def ?? 0);
    $('bpUlt').value = String(lo.ult ?? 0);
    sharedBpPreviewTeam = slotTeam(msg.mode || 'classic', mySlot);
    refreshAllPresetBars();
    requestAnimationFrame(() => updateBpLoadoutPreview());
  } else {
    $('bpTitle').textContent = '🛠 开局 BP · 第2阶段：等待选中玩家换装';
    $('bpVoteView').style.display = 'none';
    $('bpSwapView').style.display = 'none';
    $('bpHintText').textContent = '对方或己方换装位正在调整配装（最多 10 秒），马上开战...';
  }
}

// ------------------------------------------------------------ 通用服务器地址与认证助手
async function getResolvedUrls({ forceConfig = false } = {}) {
  let cfg = await loadSiteConfig({ force: forceConfig });
  if (!forceConfig && cfg?._fallback) {
    cfg = await loadSiteConfig({ force: true });
  }
  const st = loadPlayerState();
  return deriveServerUrls(cfg, st.customServerUrl || '');
}

async function apiRequest(apiUrl, route, opts = {}) {
  const st = loadPlayerState();
  const headers = { ...(opts.headers || {}) };
  if (st.token && opts.withAuth !== false) headers['Authorization'] = `Bearer ${st.token}`;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const timeoutMs = opts.timeoutMs ?? 8000;
  const ctrl = typeof AbortController !== 'undefined' && timeoutMs > 0 ? new AbortController() : null;
  const tm = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(`${apiUrl}${route}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body,
      credentials: opts.credentials ?? 'include',
      signal: ctrl?.signal,
    });
    return { resp, data: await resp.json().catch(() => ({})) };
  } finally {
    if (tm) clearTimeout(tm);
  }
}

async function ensureServerSession(apiUrl) {
  const st = loadPlayerState();
  const { resp, data } = await apiRequest(apiUrl, '/api/auth/session', {
    method: 'POST',
    json: { token: st.token, name: st.name, charId: st.charId },
  });
  if (resp.ok && data.ok) {
    savePlayerDataFromServer(data.player, { token: data.token || st.token });
    syncPlayerBadge();
  }
  return loadPlayerState();
}

// ------------------------------------------------------------ 个人配装预设（最多 4 套：设置管理 + 房间/BP/离线快捷栏）
const LOADOUT_OPTION_META = [
  { key: 'body', label: '体型', options: ['重装', '均衡', '轻盈'] },
  { key: 'main', label: '主武器', options: ['能量弹', '狙击枪', '刀', '法杖'] },
  { key: 'sub', label: '副武器', options: ['能量弹', '狙击枪', '刀', '法杖'] },
  { key: 'move', label: '位移', options: ['冲刺', '隐匿', '疾行'] },
  { key: 'def', label: '防御', options: ['偏转力场', '应急护盾', '野蛮生长'] },
  { key: 'ult', label: '大招', options: ['致命激光', '死亡宣告', '鬼魅一击', '神秘祝福'] },
];

const presetBarRefreshes = [];
function refreshAllPresetBars() {
  for (const fn of presetBarRefreshes) {
    try { fn(); } catch (_) {}
  }
}

function sameLoadout(a, b) {
  const na = normalizeLoadout(a);
  const nb = normalizeLoadout(b);
  return na.body === nb.body && na.main === nb.main && na.sub === nb.sub
    && na.move === nb.move && na.def === nb.def && na.ult === nb.ult;
}

function readLoadoutFromSelects(selectIds) {
  return normalizeLoadout({
    body: $(selectIds.body)?.value,
    main: $(selectIds.main)?.value,
    sub: $(selectIds.sub)?.value,
    move: $(selectIds.move)?.value,
    def: $(selectIds.def)?.value,
    ult: $(selectIds.ult)?.value,
  });
}

function applyLoadoutToSelects(selectIds, loadout) {
  const lo = normalizeLoadout(loadout);
  for (const key of ['body', 'main', 'sub', 'move', 'def', 'ult']) {
    const el = $(selectIds[key]);
    if (el) el.value = String(lo[key]);
  }
}

function buildLoadoutSelectGrid(initialLoadout) {
  const lo = normalizeLoadout(initialLoadout);
  const grid = document.createElement('div');
  grid.className = 'cgrid3';
  const selects = {};
  for (const meta of LOADOUT_OPTION_META) {
    const lbl = document.createElement('label');
    lbl.className = 'cfield';
    lbl.textContent = meta.label;
    const sel = document.createElement('select');
    meta.options.forEach((optTxt, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = optTxt;
      if (lo[meta.key] === idx) opt.selected = true;
      sel.appendChild(opt);
    });
    lbl.appendChild(sel);
    grid.appendChild(lbl);
    selects[meta.key] = sel;
  }
  const read = () => normalizeLoadout({
    body: selects.body.value,
    main: selects.main.value,
    sub: selects.sub.value,
    move: selects.move.value,
    def: selects.def.value,
    ult: selects.ult.value,
  });
  return { grid, read };
}

function mountPresetBar({ containerId, selectIds, onApplied = null }) {
  const host = $(containerId);
  if (!host) return () => {};
  let saveOpen = false;
  let flashMsg = '';
  let flashErr = false;
  let flashTimer = null;

  const setFlash = (text, isErr = false) => {
    flashMsg = text;
    flashErr = isErr;
    if (flashTimer) clearTimeout(flashTimer);
    if (text) {
      flashTimer = setTimeout(() => {
        flashMsg = '';
        render();
      }, 2400);
    }
    render();
  };

  const render = () => {
    const presets = loadLoadoutPresets();
    const curLo = readLoadoutFromSelects(selectIds);
    host.innerHTML = '';

    const top = document.createElement('div');
    top.className = 'preset-bar-top';

    const pills = document.createElement('div');
    pills.className = 'preset-pills';
    const lbl = document.createElement('span');
    lbl.className = 'preset-bar-lbl';
    lbl.textContent = '配装预设：';
    pills.appendChild(lbl);

    if (!presets.length) {
      const empty = document.createElement('span');
      empty.style.fontSize = '11px';
      empty.style.color = '#64748b';
      empty.textContent = '暂无（可点右侧保存，或在设置中管理）';
      pills.appendChild(empty);
    } else {
      for (const p of presets) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `preset-pill${sameLoadout(curLo, p.loadout) ? ' active' : ''}`;
        btn.textContent = p.name;
        btn.title = `点击应用：${formatLoadoutShort(p.loadout)}`;
        btn.addEventListener('click', () => {
          applyLoadoutToSelects(selectIds, p.loadout);
          onApplied?.(p.loadout, p);
          setFlash(`已应用预设「${p.name}」`);
        });
        pills.appendChild(btn);
      }
    }

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn';
    saveBtn.style.padding = '3px 9px';
    saveBtn.style.fontSize = '11.5px';
    saveBtn.textContent = saveOpen ? '收起' : '💾 存为预设';
    saveBtn.addEventListener('click', () => {
      saveOpen = !saveOpen;
      render();
    });

    top.append(pills, saveBtn);
    host.appendChild(top);

    if (saveOpen) {
      const pop = document.createElement('div');
      pop.className = 'preset-save-pop';
      const atMax = presets.length >= MAX_LOADOUT_PRESETS;

      const modeSel = document.createElement('select');
      if (!atMax) {
        const optNew = document.createElement('option');
        optNew.value = '__new__';
        optNew.textContent = `新建预设 (${presets.length}/${MAX_LOADOUT_PRESETS})`;
        modeSel.appendChild(optNew);
      }
      for (const p of presets) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `覆盖「${p.name}」`;
        modeSel.appendChild(opt);
      }

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.maxLength = 16;
      nameInput.style.flex = '1';
      nameInput.style.minWidth = '120px';
      const syncNamePlaceholder = () => {
        if (modeSel.value === '__new__') {
          nameInput.placeholder = `预设名称（如：预设 ${presets.length + 1}）`;
          if (!nameInput.value.trim()) nameInput.value = `预设 ${presets.length + 1}`;
        } else {
          const target = presets.find((x) => x.id === modeSel.value);
          nameInput.placeholder = '留空保留原名，或输入新名称';
          nameInput.value = target ? target.name : '';
        }
      };
      syncNamePlaceholder();
      modeSel.addEventListener('change', syncNamePlaceholder);

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'btn primary';
      confirmBtn.textContent = '确认保存';
      const doSave = () => {
        const lo = readLoadoutFromSelects(selectIds);
        const nm = nameInput.value.trim();
        let res;
        if (modeSel.value === '__new__') {
          res = addLoadoutPreset({ name: nm || `预设 ${presets.length + 1}`, loadout: lo });
        } else {
          res = updateLoadoutPreset(modeSel.value, { name: nm || undefined, loadout: lo });
        }
        if (!res.ok) {
          setFlash(res.error || '保存失败', true);
          return;
        }
        saveOpen = false;
        refreshAllPresetBars();
        setFlash(`✅ 已保存预设「${res.preset.name}」`);
      };
      confirmBtn.addEventListener('click', doSave);
      nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); doSave(); }
        else if (e.key === 'Escape') { saveOpen = false; render(); }
      });

      pop.append(modeSel, nameInput, confirmBtn);
      host.appendChild(pop);
    }

    if (flashMsg) {
      const msg = document.createElement('div');
      msg.className = `preset-msg${flashErr ? ' err' : ''}`;
      msg.textContent = flashMsg;
      host.appendChild(msg);
    }
  };

  for (const key of ['body', 'main', 'sub', 'move', 'def', 'ult']) {
    $(selectIds[key])?.addEventListener('change', render);
  }
  presetBarRefreshes.push(render);
  render();
  return render;
}

// ------------------------------------------------------------ 在线大厅、左右阵营房间与 BP UI
function initOnlineLobbyUI(hooks) {
  const modal = $('onlineModal');
  if (!modal) return;

  let client = null;
  let currentRoom = null;
  let myConnId = null;
  let idleTimer = null;
  let kickCountdownTimer = null;
  const badgeTimers = [];
  const seatBotDrafts = new Array(6).fill('');
  let onlineOwnedTurretBots = [];
  let onlineStandaloneTurret = null;
  let settingsLocalTurret = null;
  let onlineTurretFetchAt = 0;
  let olPreviewSide = 'atk'; // 'atk' | 'def'

  loadLocalStandaloneTurret().then((it) => {
    settingsLocalTurret = it && it.customCode ? it : null;
    populateSettingsTurretSelect();
  }).catch(() => {});

  function getOnlineTurretDesc(val) {
    const preset = PAYLOAD_TURRET_PRESETS.find((p) => p.id === val);
    if (preset) return preset.desc;
    if (val === 'standalone') {
      const parts = [];
      if (onlineStandaloneTurret?.status === 'ready') {
        parts.push(`联机独立炮台「${onlineStandaloneTurret.name}」（.cpp 已通过沙箱编译与协议校验）`);
      }
      if (settingsLocalTurret?.customCode) {
        parts.push(`离线独立炮台「${settingsLocalTurret.name}」（.js 本地缓存）`);
      }
      if (parts.length > 0) return `已挂载：${parts.join('；')}。推车防守部署炮台时自动启用。`;
    }
    const owned = onlineOwnedTurretBots.find((b) => b.id === val);
    if (owned) {
      return `自动识别自你的打榜程序「${owned.name}」（ELO ${owned.elo || 1500}，包含 HEXARENA_TURRET 炮台瞄准函数），推车防守部署炮台时直接调用该程序。`;
    }
    return PAYLOAD_TURRET_PRESETS[0].desc;
  }

  function populateSettingsTurretSelect(preferredVal = '') {
    const sel = $('setTurretSelect');
    if (!sel) return;
    const curVal = preferredVal || sel.value || loadPlayerState().turretBotId || 'default';
    sel.replaceChildren();
    for (const p of PAYLOAD_TURRET_PRESETS) {
      sel.add(new Option(`预设 · ${p.label}`, p.id));
    }
    for (const b of onlineOwnedTurretBots) {
      sel.add(new Option(`🤖 我的打榜程序 · ${b.name} (已识别炮台函数)`, b.id));
    }
    if (onlineStandaloneTurret?.status === 'ready' || settingsLocalTurret?.customCode) {
      const tags = [];
      if (onlineStandaloneTurret?.status === 'ready') tags.push(`联机:${onlineStandaloneTurret.name}`);
      if (settingsLocalTurret?.customCode) tags.push(`离线:${settingsLocalTurret.name}`);
      sel.add(new Option(`🔧 独立炮台程序（${tags.join(' / ')}）`, 'standalone'));
    }
    sel.value = [...sel.options].some((o) => o.value === curVal) ? curVal : 'default';
    if ($('setTurretDesc')) $('setTurretDesc').textContent = getOnlineTurretDesc(sel.value);
    if ($('btnSetDeleteTurretCpp')) {
      $('btnSetDeleteTurretCpp').style.display = onlineStandaloneTurret?.status === 'ready' ? '' : 'none';
    }
    if ($('btnSetDeleteTurretJs')) {
      $('btnSetDeleteTurretJs').style.display = settingsLocalTurret?.customCode ? '' : 'none';
    }
  }

  function populateOnlineTurretSelect(preferredVal = '') {
    const sel = $('olTurretSelect');
    const curVal = preferredVal || sel?.value || loadPlayerState().turretBotId || 'default';
    if (sel) {
      sel.replaceChildren();
      for (const p of PAYLOAD_TURRET_PRESETS) {
        sel.add(new Option(`预设 · ${p.label}`, p.id));
      }
      if (onlineOwnedTurretBots.length > 0) {
        for (const b of onlineOwnedTurretBots) {
          sel.add(new Option(`🤖 我的打榜程序 · ${b.name} (已识别炮台函数)`, b.id));
        }
      }
      if (onlineStandaloneTurret && onlineStandaloneTurret.status === 'ready') {
        sel.add(new Option(`🔧 独立炮台程序 · ${onlineStandaloneTurret.name}`, 'standalone'));
      }
      if ([...sel.options].some((o) => o.value === curVal)) {
        sel.value = curVal;
      } else {
        sel.value = 'default';
      }
      if ($('olTurretDesc')) $('olTurretDesc').textContent = getOnlineTurretDesc(sel.value);
      if ($('btnOlDeleteTurret')) {
        $('btnOlDeleteTurret').style.display = (onlineStandaloneTurret && onlineStandaloneTurret.status === 'ready') ? '' : 'none';
      }
    }
    populateSettingsTurretSelect(curVal);
  }

  async function refreshOnlineTurretOptions(force = false) {
    if (!force && Date.now() - onlineTurretFetchAt < 6000) return;
    onlineTurretFetchAt = Date.now();
    try {
      const urls = await getResolvedUrls();
      const { resp, data } = await apiRequest(urls.apiUrl, '/api/turret/options', { timeoutMs: 5000 });
      if (resp.ok && data?.ok) {
        onlineOwnedTurretBots = Array.isArray(data.ownedTurretBots) ? data.ownedTurretBots : [];
        onlineStandaloneTurret = data.standaloneTurret || null;
        if (data.turretBotId) savePlayerState({ turretBotId: data.turretBotId });
        populateOnlineTurretSelect(data.turretBotId || loadPlayerState().turretBotId || 'default');
      }
    } catch (_) {}
  }

  syncTurretUiAll = ({ refreshRemote = false, localTurret = undefined } = {}) => {
    if (localTurret !== undefined) {
      settingsLocalTurret = localTurret;
      populateOnlineTurretSelect(loadPlayerState().turretBotId || 'default');
    } else {
      loadLocalStandaloneTurret().then((it) => {
        settingsLocalTurret = it && it.customCode ? it : null;
        populateOnlineTurretSelect(loadPlayerState().turretBotId || 'default');
      }).catch(() => populateOnlineTurretSelect(loadPlayerState().turretBotId || 'default'));
    }
    if (refreshRemote) refreshOnlineTurretOptions(true);
  };

  function updateOnlineLoadoutPreview(triggerFx = null) {
    const host = $('olLoadoutPreviewHost');
    if (!host || !sharedPreview3D || !currentRoom || !modal.classList.contains('on')) return;
    const gm = normalizeMode(currentRoom.gameMode || 'classic');
    const isPayload = gm === 'payload';
    const sideMode = isPayload ? olPreviewSide : 'atk';
    const myIdx = currentRoom.seats.findIndex((s) => s?.connId === myConnId);
    const myTeam = myIdx >= 0 ? slotTeam(gm, myIdx) : 0;
    const isDef = sideMode === 'def';
    const pfx = isDef ? 'olDef' : 'ol';
    const st = loadPlayerState();
    sharedPreview3D.mountLoadout(host, {
      name: st.name || 'Player',
      charId: $('olChar')?.value || st.charId || 'auto',
      team: myTeam,
      body: parseInt($(`${pfx}Body`)?.value || '1', 10),
      main: parseInt($(`${pfx}Main`)?.value || '2', 10),
      sub: parseInt($(`${pfx}Sub`)?.value || '0', 10),
      move: parseInt($(`${pfx}Move`)?.value || '0', 10),
      def: parseInt($(`${pfx}Def`)?.value || '0', 10),
      ult: parseInt($(`${pfx}Ult`)?.value || '0', 10),
    }, triggerFx ? { triggerFx } : {});
  }

  function showPopupAlert(text, title = '⚠ 提示') {
    const am = $('alertModal');
    if (!am) return;
    if ($('alertModalTitle')) $('alertModalTitle').textContent = title;
    if ($('alertModalMsg')) $('alertModalMsg').textContent = text || '操作失败';
    am.classList.add('on');
  }
  $('btnAlertOk')?.addEventListener('click', () => $('alertModal')?.classList.remove('on'));

  function getRoomBotChoices() {
    const st = loadPlayerState();
    const map = new Map();
    for (const b of builtinRoomBots) map.set(b.id, b);
    for (const m of st.mountedBots || []) {
      if (m && m.id && !map.has(m.id)) {
        map.set(m.id, { id: m.id, name: `⭐ ${m.name} (${m.elo || 1500})` });
      }
    }
    return Array.from(map.values());
  }

  function appendChatLine(listEl, entry) {
    if (!listEl || !entry) return;
    const item = document.createElement('div');
    item.className = 'chat-item';
    const tm = new Date(entry.ts || Date.now()).toTimeString().slice(0, 5);
    const small = document.createElement('small');
    small.textContent = tm;
    const who = document.createElement('b');
    who.textContent = entry.sender || 'Player';
    const body = document.createElement('span');
    body.textContent = entry.text || '';
    item.append(small, who, body);
    listEl.appendChild(item);
    while (listEl.children.length > 50) listEl.firstChild.remove();
    listEl.scrollTop = listEl.scrollHeight;
  }

  function renderChatHistory(listEl, messages) {
    if (!listEl) return;
    listEl.innerHTML = '';
    for (const m of messages || []) appendChatLine(listEl, m);
  }

  function showChatChannel(scope) {
    const roomSelected = scope === 'room';
    $('olRoomChatPanel').hidden = !roomSelected;
    $('olLobbyChatPanel').hidden = roomSelected;
    $('btnOlChatRoom').setAttribute('aria-pressed', String(roomSelected));
    $('btnOlChatLobby').setAttribute('aria-pressed', String(!roomSelected));
    const list = $(roomSelected ? 'olRoomChatList' : 'olLobbyChatList');
    list.scrollTop = list.scrollHeight;
  }

  function syncStepsOptionLabels(sel, mode, compact = false) {
    if (!sel) return;
    const gm = normalizeMode(mode);
    const defSteps = modeDefaultSteps(gm);
    const labels = compact
      ? {
        3000: defSteps === 3000 ? '3000 刻 (默认)' : '3000 刻',
        2400: defSteps === 2400 ? '2400 刻 (默认)' : '2400 刻',
        1800: '1800 刻 (快速)',
      }
      : {
        3000: defSteps === 3000 ? '3000 刻 (默认 · 150s)' : '3000 刻 (150s)',
        2400: defSteps === 2400 ? '2400 刻 (默认 · 120s)' : '2400 刻 (120s)',
        1800: '1800 刻 (快速 · 90s)',
      };
    for (const opt of sel.options) {
      const v = Number(opt.value);
      if (labels[v]) opt.textContent = labels[v];
    }
  }

  function syncSeriesOptionLabel(sel, mode, compact = false) {
    if (!sel) return;
    const gm = normalizeMode(mode);
    const bo3Opt = sel.querySelector('option[value="bo3"]');
    if (!bo3Opt) return;
    bo3Opt.disabled = false;
    if (gm === 'payload') {
      bo3Opt.textContent = compact ? '系列赛 (BO3 · 换先攻&守方轮换)' : '系列赛 (BO3 · 换先攻 & 守方AB/BC/CA轮换)';
    } else if (gm === 'crown') {
      bo3Opt.textContent = compact ? '系列赛 (BO3 · 三队轮换)' : '系列赛 (BO3 · 蓝/红/绿三队轮换)';
    } else {
      bo3Opt.textContent = compact ? '系列赛 (BO3 · 换边)' : '系列赛 (BO3 · 最多3局换边)';
    }
  }

  function populateRoomBotSelectors() {
    const list = getRoomBotChoices();
    const createRoomMode = $('olRoomMode')?.value === 'pvp' ? 'pvp' : 'pve';
    const curRoomMode = (currentRoom?.roomMode || 'pve') === 'pvp' ? 'pvp' : 'pve';
    const selSpecs = [
      { sel: $('olRoomBotId'), chk: $('olRoomWhole'), mode: normalizeMode($('olCreateGameMode')?.value || 'classic'), roomMode: createRoomMode },
      { sel: $('olPresetBot'), chk: $('olPresetWhole'), mode: normalizeMode(currentRoom?.gameMode || 'classic'), roomMode: curRoomMode },
    ];
    for (const { sel, chk, mode, roomMode } of selSpecs) {
      if (!sel || !chk) continue;
      const whole = chk.checked;
      const allowGuest = roomMode === 'pve' && mode === 'classic';
      const prev = sel.value;
      const fallback = defaultBotForMode(mode);
      sel.replaceChildren();
      if (whole) sel.add(new Option('选择整队…', ''));
      for (const b of list) {
        if (!botSupportsMode(b, mode)) continue;
        if (guest(b.id) && !allowGuest) continue;
        if (whole ? (!b.team || b.seat !== 0) : !individual(b, 0)) continue;
        const op = document.createElement('option');
        op.value = b.id;
        op.textContent = b.team ? `${guest(b.id) ? '特邀' : '团队赛'} · ${b.team}` : b.name;
        sel.appendChild(op);
      }
      if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
      else if (whole) sel.value = '';
      else if ([...sel.options].some((o) => o.value === fallback)) sel.value = fallback;
      else if (sel.options.length > 0) sel.value = sel.options[0].value;
    }
  }

  function setMsg(text, isErr = false) {
    const el = $('olStatusMsg');
    if (!el) return;
    el.textContent = text;
    el.style.color = isErr ? '#fca5a5' : '#94a3b8';
  }

  function renderOnlineCount(count) {
    const el = $('olQuotaOnline');
    if (el) el.querySelector('b').textContent = `${count} 人`;
  }

  function renderQuota(q) {
    if (!q) return;
    const pEl = $('olQuotaPlayers');
    const bEl = $('olQuotaBots');
    const rEl = $('olQuotaRooms');
    if (pEl) {
      pEl.querySelector('b').textContent = `${q.activePlayers} / ${q.maxActivePlayers}`;
      pEl.classList.toggle('warn', q.activePlayers >= q.maxActivePlayers);
    }
    if (bEl) {
      bEl.querySelector('b').textContent = `${q.activeBots} / ${q.maxActiveBots}`;
      bEl.classList.toggle('warn', q.activeBots >= q.maxActiveBots);
    }
    renderOnlineCount(q.onlineUsers);
    if (rEl) {
      const playing = q.playingRooms ?? 0;
      const waiting = q.waitingRooms ?? Math.max(0, (q.roomsCount || 0) - playing);
      const detail = playing > 0 ? `（战 ${playing} / 等 ${waiting}）` : '';
      const qTxt = q.matchQueueLength > 0 ? ` · 排队 ${q.matchQueueLength}` : '';
      rEl.querySelector('b').textContent = `${q.roomsCount} / ${q.maxRooms}${detail}${qTxt}`;
    }
  }

  function renderTeamPreview(r) {
    const teamA = Array.isArray(r.teamA) ? r.teamA : [];
    const teamB = Array.isArray(r.teamB) ? r.teamB : [];
    const teamC = Array.isArray(r.teamC) ? r.teamC : [];
    const gm = normalizeMode(r.gameMode || 'classic');
    if (!teamA.length && !teamB.length && !teamC.length) return null;
    const row = document.createElement('div');
    row.className = 'rm-teams';
    const buildSide = (label, members, cls) => {
      const span = document.createElement('span');
      const lbl = document.createElement('span');
      lbl.className = cls;
      lbl.textContent = `${label} `;
      span.appendChild(lbl);
      if (!members.length) {
        const empty = document.createElement('span');
        empty.className = 'rm-bot-tag';
        empty.textContent = '空';
        span.appendChild(empty);
        return span;
      }
      members.forEach((m, idx) => {
        if (idx > 0) span.appendChild(document.createTextNode(' / '));
        const nm = document.createElement('span');
        if (m.type === 'bot') nm.className = 'rm-bot-tag';
        nm.textContent = m.type === 'bot' ? `[AI]${m.name}` : m.name;
        span.appendChild(nm);
      });
      return span;
    };
    const mkVs = () => {
      const vs = document.createElement('span');
      vs.className = 'rm-tm-vs';
      vs.textContent = 'VS';
      return vs;
    };
    const defA = gm === 'payload' && !r.live ? '攻方' : '蓝方';
    const defB = gm === 'payload' && !r.live ? '守方' : '红方';
    row.append(buildSide(r.teamNames?.[0] || defA, teamA, 'rm-tm-a'), mkVs(), buildSide(r.teamNames?.[1] || defB, teamB, 'rm-tm-b'));
    if (gm === 'crown') {
      row.append(mkVs(), buildSide(r.teamNames?.[2] || '绿方', teamC, 'rm-tm-c'));
    }
    return row;
  }

  function playingPhaseBadge(r) {
    const ph = r.phase || '';
    if (ph === 'queued') return { cls: 'bdg-gold', text: `⏳ 排队 #${r.queuePos || '?'}` };
    if (ph === 'bp_vote' || ph === 'bp_swap' || ph === 'bp') return { cls: 'bdg-info', text: '🎯 BP 选装中' };
    if (ph === 'series_gap') return { cls: 'bdg-gold', text: '⏱ BO3 局间休整' };
    if (ph === 'halftime') return { cls: 'bdg-gold', text: '攻守互换' };
    if (ph === 'starting') return { cls: 'bdg-info', text: '🚀 启动中' };
    return { cls: 'bdg-warn', text: '⚔ 对战中' };
  }

  const liveCards = new Map();

  function buildLiveScore(room) {
    const panel = document.createElement('div');
    panel.className = 'rm-score';
    const clock = document.createElement('span');
    clock.className = 'rm-clock';
    const line = document.createElement('div');
    line.className = 'rm-points';
    panel.append(clock, line);
    const payload = room.gameMode === 'payload';
    const values = (room.gameMode === 'crown' ? ['a', 'b', 'c'] : ['a', 'b'])
      .map((team, i) => {
        const value = document.createElement('span');
        value.className = 'rm-tm-' + team;
        if (i) line.append(payload ? ' / ' : ' : ');
        line.append(value);
        return value;
      });
    if (payload) {
      panel.classList.add('rm-payload');
      line.prepend('最高 ');
    }
    const pad = n => String(n).padStart(2, '0');
    const percent = n => n == null ? '—' : (n / 16).toFixed(1) + '%';
    const update = live => {
      const t = live.seconds;
      clock.textContent = pad(Math.floor(t / 60)) + ':' + pad(t % 60);
      if (payload && live.attack != null) {
        const atk = document.createElement('span');
        atk.className = live.attack ? 'rm-tm-b' : 'rm-tm-a';
        atk.textContent = live.attack ? '红方进攻' : '蓝方进攻';
        clock.append(' · ', atk, ' · 推进 ' + percent(live.progress));
      }
      values.forEach((el, i) => {
        el.textContent = payload ? (i ? '红 ' : '蓝 ') + percent(live.best[i]) : live.scores[i];
      });
    };
    update(room.live);
    liveCards.set(room.id, update);
    return panel;
  }

  function renderRooms(rooms) {
    liveCards.clear();
    const joinList = $('olRoomList');
    const playList = $('olPlayingRoomList');
    const joinCntEl = $('olJoinableCount');
    const playCntEl = $('olPlayingCount');
    if (!joinList) return;

    const all = Array.isArray(rooms) ? rooms : [];
    const joinable = all.filter((r) => !r.inGame && r.phase !== 'queued');
    const playing = all.filter((r) => r.inGame || r.phase === 'queued');

    if (joinCntEl) joinCntEl.textContent = `${joinable.length} 房`;
    if (playCntEl) playCntEl.textContent = `${playing.length} 房`;

    if (!joinable.length) {
      const hint = playing.length > 0
        ? `当前暂无等待中的房间，可点击上方「+ 创建房间」开一局（下方有 ${playing.length} 个房间正在游玩中）`
        : '暂无可加入房间，点击上方「+ 创建房间」开一局吧！';
      joinList.innerHTML = `<div class="room-empty">${hint}</div>`;
    } else {
      joinList.innerHTML = '';
      for (const r of joinable) {
        const gm = normalizeMode(r.gameMode || 'classic');
        const maxSeats = modeActiveSeats(gm);
        const maxBots = r.maxBotsPerRoom || modeMaxBots(gm);
        const card = document.createElement('div');
        card.className = 'room-card';

        const left = document.createElement('div');
        const titleRow = document.createElement('div');
        titleRow.className = 'rm-title-row';
        const title = document.createElement('strong');
        title.textContent = r.name;
        const gmBdg = document.createElement('span');
        gmBdg.className = 'bdg bdg-ok';
        gmBdg.textContent = GAME_MODES[gm]?.shortLabel || '经典 3v3';
        const modeBdg = document.createElement('span');
        modeBdg.className = `bdg ${r.roomMode === 'pvp' ? 'bdg-gold' : 'bdg-info'}`;
        modeBdg.textContent = r.roomMode === 'pvp' ? '真人对战' : '对战 AI';
        const badge = document.createElement('span');
        const isFull = r.joinable === false || (r.humanCount + r.botCount) >= maxSeats;
        badge.className = `bdg ${isFull ? 'bdg-mute' : 'bdg-ok'}`;
        badge.textContent = isFull ? '已满员' : '等待加入';
        titleRow.append(title, gmBdg, modeBdg, badge);

        const meta = document.createElement('div');
        meta.className = 'rm-meta';
        const sTxt = r.seriesMode === 'bo3' ? 'BO3系列赛' : 'BO1单局';
        const bpTxt = r.enableBp ? 'BP开启' : '无BP';
        const mapLabel = mapsForMode(gm)[r.mapId] || defaultMapForMode(gm);
        meta.textContent = `${mapLabel} · ${sTxt} · ${bpTxt} · 真人 ${r.humanCount} · AI ${r.botCount}/${maxBots}`;
        left.append(titleRow, meta);
        const teamsRow = renderTeamPreview(r);
        if (teamsRow) left.append(teamsRow);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn primary';
        btn.textContent = isFull ? '已满' : '加入';
        btn.disabled = isFull;
        btn.addEventListener('click', () => client?.joinRoom(r.id, getMyOnlineProfile()));
        card.append(left, btn);
        joinList.appendChild(card);
      }
    }

    if (!playList) return;
    if (!playing.length) {
      playList.innerHTML = '<div class="room-empty">暂无正在游玩中的房间</div>';
      return;
    }
    playList.innerHTML = '';
    for (const r of playing) {
      const gm = normalizeMode(r.gameMode || 'classic');
      const maxBots = r.maxBotsPerRoom || modeMaxBots(gm);
      const card = document.createElement('div');
      card.className = 'room-card live';

      const left = document.createElement('div');
      const titleRow = document.createElement('div');
      titleRow.className = 'rm-title-row';
      const dot = document.createElement('span');
      dot.className = 'live-dot';
      const title = document.createElement('strong');
      title.textContent = r.name;
      const gmBdg = document.createElement('span');
      gmBdg.className = 'bdg bdg-ok';
      gmBdg.textContent = GAME_MODES[gm]?.shortLabel || '经典 3v3';
      const modeBdg = document.createElement('span');
      modeBdg.className = `bdg ${r.roomMode === 'pvp' ? 'bdg-gold' : 'bdg-info'}`;
      modeBdg.textContent = r.roomMode === 'pvp' ? '真人对战' : '对战 AI';
      const ph = playingPhaseBadge(r);
      const badge = document.createElement('span');
      badge.className = `bdg ${ph.cls}`;
      badge.textContent = ph.text;
      titleRow.append(dot, title, gmBdg, modeBdg, badge);
      if (r.seriesMode === 'bo3' && r.series) {
        const serBdg = document.createElement('span');
        serBdg.className = 'bdg bdg-mute';
        const gIdx = Math.max(1, r.series.gameIndex || 1);
        const w1 = r.series.winsX ?? r.series.winsA ?? 0;
        const w2 = r.series.winsY ?? r.series.winsB ?? 0;
        const w3 = r.series.winsZ ?? 0;
        serBdg.textContent = gm === 'crown' ? `第 ${gIdx}/3 局 · ${w1}:${w2}:${w3}` : `第 ${gIdx}/3 局 · ${w1}:${w2}`;
        titleRow.append(serBdg);
      }

      const meta = document.createElement('div');
      meta.className = 'rm-meta';
      const sTxt = r.seriesMode === 'bo3' ? 'BO3系列赛' : 'BO1单局';
      const bpTxt = r.enableBp ? 'BP开启' : '无BP';
      const mapLabel = mapsForMode(gm)[r.mapId] || defaultMapForMode(gm);
      meta.textContent = `${mapLabel} · ${sTxt} · ${bpTxt} · 真人 ${r.humanCount} · AI ${r.botCount}/${maxBots}`;
      left.append(titleRow, meta);
      const teamsRow = renderTeamPreview(r);
      if (teamsRow) left.append(teamsRow);

      card.append(left);
      if (r.live) {
        card.append(buildLiveScore(r));
      } else {
        const statusBtn = document.createElement('button');
        statusBtn.type = 'button';
        statusBtn.className = 'btn';
        statusBtn.textContent = r.phase === 'queued' ? '排队中' : '游玩中';
        statusBtn.disabled = true;
        card.append(statusBtn);
      }
      playList.appendChild(card);
    }
  }

  function getMyOnlineProfile() {
    const charId = $('olChar')?.value || 'auto';
    const defLoadout = normalizeLoadout({
      body: parseInt($('olDefBody')?.value || '1', 10),
      main: parseInt($('olDefMain')?.value || '0', 10),
      sub: parseInt($('olDefSub')?.value || '1', 10),
      move: parseInt($('olDefMove')?.value || '0', 10),
      def: parseInt($('olDefDef')?.value || '1', 10),
      ult: parseInt($('olDefUlt')?.value || '0', 10),
    });
    const turretBotId = $('olTurretSelect')?.value || loadPlayerState().turretBotId || 'default';
    const { name } = savePlayerState({ charId, defLoadout, turretBotId });
    return {
      name,
      charId,
      loadout: {
        body: parseInt($('olBody')?.value || '1', 10),
        main: parseInt($('olMain')?.value || '2', 10),
        sub: parseInt($('olSub')?.value || '0', 10),
        move: parseInt($('olMove')?.value || '0', 10),
        def: parseInt($('olDef')?.value || '0', 10),
        ult: parseInt($('olUlt')?.value || '0', 10),
      },
      defLoadout,
      turretBotId,
    };
  }

  function renderTeamColumn(container, room, slotList, teamIdx, isHost) {
    if (!container) return;
    container.innerHTML = '';
    const gm = normalizeMode(room.gameMode || 'classic');
    const botChoices = getRoomBotChoices().filter((bc) => botSupportsMode(bc, gm));
    const inLobby = !room.inGame && (room.phase || 'lobby') === 'lobby';
    const teamCls = teamIdx === 0 ? 'teamA' : (teamIdx === 1 ? 'teamB' : 'teamC');
    const prefixes = ['蓝 A', '红 B', '绿 C'];
    const syncSlots = unifiedFillSlots(gm);
    const maxBots = room.maxBotsPerRoom || modeMaxBots(gm);
    for (const s of slotList) {
      const seat = room.seats[s];
      const isUnifiedSlot = Boolean(room.unifiedFillAi) && syncSlots.includes(s);
      const box = document.createElement('div');
      const isMine = seat && seat.connId === myConnId;
      box.className = `seat-box ${teamCls}${isMine ? ' mine' : ''}${isUnifiedSlot ? ' unified-fill' : ''}`;
      const benchSuffix = (gm === 'payload' && (s === 2 || s === 5)) ? ' (守休)' : '';
      const label = `${prefixes[teamIdx]}${slotInTeam(gm, s) + 1}${benchSuffix}`;

      const infoSpan = document.createElement('span');
      const bLbl = document.createElement('b');
      bLbl.textContent = label;
      infoSpan.appendChild(bLbl);

      const actDiv = document.createElement('div');
      actDiv.className = 'seat-actions';

      if (seat?.type === 'bot') {
        infoSpan.append(` · [AI] ${seat.name} (${seat.elo || 1500})`);
        const bdg = document.createElement('span');
        bdg.className = `bdg ${isUnifiedSlot ? 'bdg-gold' : 'bdg-info'}`;
        bdg.textContent = isUnifiedSlot ? '🔒 统一补位' : 'AI';
        actDiv.appendChild(bdg);
        if (isHost && inLobby && !room.series?.active) {
          const rmBtn = document.createElement('button');
          rmBtn.type = 'button';
          rmBtn.className = 'btn';
          rmBtn.style.padding = '2px 7px';
          rmBtn.style.fontSize = '11px';
          rmBtn.textContent = isUnifiedSlot ? '同步移除' : (teamOnly(seat.botId) ? '移除整队' : '移除');
          rmBtn.addEventListener('click', () => client?.setSeatBot(s, null));
          actDiv.appendChild(rmBtn);
        }
      } else if (seat?.type === 'human') {
        const hostTag = seat.connId === room.hostConnId ? ' (房主)' : '';
        const eloTag = room.roomMode === 'pve' ? '人机' : '真人';
        infoSpan.append(` · ${seat.name} [${eloTag} ${seat.elo || 1500}]${hostTag}`);
        if (seat.aiControlled || seat.offline) infoSpan.append(seat.aiControlled ? ' [AI 接管]' : ' [掉线]');
        if (seat.deserterUntil > Date.now()) {
          const badge = document.createElement('span');
          badge.className = 'deserter-badge';
          badge.textContent = '逃兵';
          badge.title = '5 小时内至少 3 场比赛掉线占比达到 40%（BO3 整场合计），标记至 ' + new Date(seat.deserterUntil).toLocaleString();
          infoSpan.append(' ', badge);
          badgeTimers.push(setTimeout(() => badge.remove(), seat.deserterUntil - Date.now()));
        }
        if (seat.loadout) {
          const loDiv = document.createElement('div');
          loDiv.className = 'seat-loadout';
          if (gm === 'payload') {
            const tId = seat.turretBotId || 'default';
            const tPreset = PAYLOAD_TURRET_PRESETS.find((p) => p.id === tId);
            const tTag = tId === 'default'
              ? ''
              : ` | 炮台: ${tPreset ? tPreset.shortLabel : (tId === 'standalone' ? '独立程序' : '自研程序')}`;
            loDiv.textContent = `攻: ${formatLoadoutShort(seat.loadout)} | 守: ${formatLoadoutShort(seat.defLoadout || seat.loadout)}${tTag}`;
          } else {
            loDiv.textContent = `配装: ${formatLoadoutShort(seat.loadout)}`;
          }
          infoSpan.appendChild(loDiv);
        }
        const rd = document.createElement('span');
        rd.className = `bdg ${seat.ready ? 'bdg-ok' : 'bdg-mute'}`;
        rd.textContent = seat.ready ? '已准备' : '未准备';
        actDiv.appendChild(rd);
        if (seat.unreadyKickAt > 0 && inLobby && seat.connId !== room.hostConnId && !seat.ready) {
          const kb = document.createElement('span');
          kb.className = 'bdg bdg-kick';
          kb.dataset.kickAt = String(seat.unreadyKickAt);
          const left = Math.max(0, Math.ceil((seat.unreadyKickAt - Date.now()) / 1000));
          kb.textContent = `${left}s踢`;
          actDiv.appendChild(kb);
        }
        if (isHost && inLobby && seat.connId !== room.hostConnId) {
          const kickBtn = document.createElement('button');
          kickBtn.type = 'button';
          kickBtn.className = 'btn danger';
          kickBtn.style.padding = '2px 7px';
          kickBtn.style.fontSize = '11px';
          kickBtn.textContent = '踢出';
          kickBtn.addEventListener('click', () => client?.kickPlayer(s));
          actDiv.appendChild(kickBtn);
        }
      } else {
        infoSpan.append(isUnifiedSlot ? ' · 🔒 统一补位空位' : ' · 空位');
        if (inLobby && !room.series?.active) {
          const takeBtn = document.createElement('button');
          takeBtn.type = 'button';
          takeBtn.className = 'btn';
          takeBtn.style.padding = '2px 8px';
          takeBtn.style.fontSize = '11px';
          takeBtn.disabled = locked(room.seats, s, room.roomMode, gm, Boolean(room.unifiedFillAi));
          takeBtn.textContent = takeBtn.disabled ? (isUnifiedSlot ? '补位AI锁定' : '仅限 AI') : '坐下';
          takeBtn.addEventListener('click', () => client?.selectSeat(s));
          actDiv.appendChild(takeBtn);

          const otherBots = isUnifiedSlot
            ? room.seats.filter((st, idx) => !syncSlots.includes(idx) && st?.type === 'bot').length
            : room.botCount;
          const canAddBot = isUnifiedSlot ? (otherBots + syncSlots.length <= maxBots) : (room.botCount < maxBots);
          if (isHost && canAddBot) {
            const botSel = document.createElement('select');
            const allowGuest = !isUnifiedSlot && gm === 'classic' && room.roomMode === 'pve' && s >= 3;
            for (const bc of botChoices) {
              if (!individual(bc, s)) continue;
              if (guest(bc.id) && !allowGuest) continue;
              const op = document.createElement('option');
              op.value = bc.id;
              op.textContent = guest(bc.id) ? '日冕（仅对手）' : bc.name;
              botSel.appendChild(op);
            }
            if (seatBotDrafts[s] && [...botSel.options].some((o) => o.value === seatBotDrafts[s])) {
              botSel.value = seatBotDrafts[s];
            } else {
              seatBotDrafts[s] = botSel.value;
            }
            botSel.addEventListener('change', () => {
              seatBotDrafts[s] = botSel.value;
            });
            const addBtn = document.createElement('button');
            addBtn.type = 'button';
            addBtn.className = 'btn gold';
            addBtn.style.padding = '2px 7px';
            addBtn.style.fontSize = '11px';
            addBtn.textContent = isUnifiedSlot ? '+同步AI' : '+AI';
            addBtn.addEventListener('click', () => client?.setSeatBot(s, botSel.value));
            actDiv.append(botSel, addBtn);
          }
        }
      }

      box.append(infoSpan, actDiv);
      container.appendChild(box);
    }
  }

  function renderRoom(room) {
    for (const timer of badgeTimers.splice(0)) clearTimeout(timer);
    const roomChanged = currentRoom?.id !== room?.id;
    currentRoom = room;
    document.body.classList.toggle('online-match', !!room?.inGame);
    $('olLobbyView').style.display = room ? 'none' : '';
    $('olRoomView').style.display = room ? '' : 'none';
    if (roomChanged) {
      seatBotDrafts.fill('');
      $('olRoomChatList').replaceChildren();
      $('olRoomChatInput').value = '';
      $(room ? 'olRoomChatMount' : 'olLobbyChatMount').append($('olChatBox'));
      $('olChatChannels').hidden = !room;
      $('olLobbyChatHeading').hidden = Boolean(room);
      showChatChannel(room ? 'room' : 'lobby');
    }
    if (kickCountdownTimer) { clearInterval(kickCountdownTimer); kickCountdownTimer = null; }
    if (!room) {
      if ($('olIdleWarnBar')) $('olIdleWarnBar').style.display = 'none';
      if ($('olQueueBanner')) $('olQueueBanner').style.display = 'none';
      if ($('olSeriesBanner')) $('olSeriesBanner').style.display = 'none';
      if (sharedPreview3D?.isMountedIn?.($('olLoadoutPreviewHost'))) sharedPreview3D.unmount();
      return;
    }

    $('olIdleWarnBar').style.display = 'none';
    if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }

    const isHost = room.hostConnId === myConnId;
    const isQueued = room.phase === 'queued';
    const inLobby = !room.inGame && (room.phase || 'lobby') === 'lobby';
    const isPve = (room.roomMode || 'pve') === 'pve';
    const gm = normalizeMode(room.gameMode || 'classic');
    const isCrown = gm === 'crown';
    const isPayload = gm === 'payload';
    const maxBots = room.maxBotsPerRoom || modeMaxBots(gm);
    $('olCurRoomName').textContent = room.name;
    $('olSideA').textContent = '蓝方 · ' + (room.teamNames?.[0] || 'A 队') + (isPayload ? '（先攻后守）' : '');
    $('olSideB').textContent = '红方 · ' + (room.teamNames?.[1] || 'B 队') + (isPayload ? '（先守后攻）' : '');
    if ($('olSideC')) $('olSideC').textContent = '绿方 · ' + (room.teamNames?.[2] || 'C 队');
    if ($('olSideASub')) $('olSideASub').textContent = isPve ? '真人阵营 · 人机 ELO' : (isPayload ? '攻3人/守2人(A3轮休)' : '蓝方 · 真人 ELO');
    if ($('olSideBSub')) $('olSideBSub').textContent = isPve ? 'AI 对手阵营' : (isPayload ? '守2人(B3轮休)/攻3人' : '红方 · 真人 ELO');
    if ($('olSideCSub')) $('olSideCSub').textContent = isPve ? 'AI 对手阵营' : '绿方 · 真人 ELO';
    $('olRoomTeams')?.classList.toggle('three-teams', isCrown);
    if ($('olTeamCColWrap')) $('olTeamCColWrap').style.display = isCrown ? '' : 'none';
    if ($('olLoadoutTitle')) $('olLoadoutTitle').textContent = isPayload ? '⚔ 进攻初始配装与体素形象（推车进攻半场使用）' : '你的联机配装与体素形象';
    if ($('olDefLoadoutSection')) $('olDefLoadoutSection').style.display = isPayload ? '' : 'none';
    if ($('olPreviewSideTabs')) $('olPreviewSideTabs').style.display = isPayload ? 'inline-flex' : 'none';
    if (!isPayload) olPreviewSide = 'atk';
    if ($('olPrevAtkBtn')) $('olPrevAtkBtn').setAttribute('aria-pressed', String(olPreviewSide === 'atk'));
    if ($('olPrevDefBtn')) $('olPrevDefBtn').setAttribute('aria-pressed', String(olPreviewSide === 'def'));
    if (isPayload) {
      populateOnlineTurretSelect();
      refreshOnlineTurretOptions(roomChanged);
    }
    requestAnimationFrame(() => updateOnlineLoadoutPreview());

    const mySeatIdx = room.seats.findIndex((s) => s?.connId === myConnId);
    const mySide = mySeatIdx >= 0 ? slotTeam(gm, mySeatIdx) : -1;
    $('olRename').hidden = !inLobby || room.series?.active || mySide < 0;
    $('olRename').style.display = $('olRename').hidden ? 'none' : 'flex';
    const nameBox = $('olInRoomTeamName');
    if (roomChanged || nameBox.dataset.side !== String(mySide) || document.activeElement !== nameBox) {
      nameBox.value = room.teamNames?.[mySide] || '';
      nameBox.dataset.side = mySide;
    }
    const inRoomMapSel = $('olInRoomMap');
    if (inRoomMapSel) {
      const mEntries = Object.entries(mapsForMode(gm));
      if (inRoomMapSel.dataset.mode !== gm) {
        inRoomMapSel.replaceChildren();
        for (const [id, label] of mEntries) inRoomMapSel.add(new Option(label, id));
        inRoomMapSel.dataset.mode = gm;
      }
      inRoomMapSel.value = validMap(room.mapId, gm) ? room.mapId : defaultMapForMode(gm);
    }
    const mapLabel = mapsForMode(gm)[room.mapId] || defaultMapForMode(gm);
    $('olCurRoomMeta').textContent = `${GAME_MODES[gm]?.shortLabel || '经典 3v3'} · ${isPve ? '对战 AI' : '真人对战'} · ${mapLabel} · ${room.seriesMode === 'bo3' ? 'BO3 系列赛' : 'BO1 单局'} · ${room.steps || modeDefaultSteps(gm)}刻 · ${room.enableBp ? 'BP开启' : '无BP'}`;
    $('olBotCountBadge').textContent = `Bot: ${room.botCount} / ${maxBots}`;

    if ($('olQueueBanner')) {
      if (isQueued) {
        $('olQueueBanner').style.display = 'flex';
        $('olQueueText').textContent = `⏳ 服务器负载暂满，排队第 ${room.queuePos || 1} / ${room.queueLen || 1} 位（严格按顺序开局，不跳过前队）`;
        if ($('btnOlCancelQueue')) $('btnOlCancelQueue').style.display = isHost ? '' : 'none';
      } else {
        $('olQueueBanner').style.display = 'none';
      }
    }

    if ($('olHostControls')) {
      $('olHostControls').style.display = isHost && inLobby && !room.series?.active ? 'flex' : 'none';
      if ($('olInRoomGameMode')) $('olInRoomGameMode').value = gm;
      if ($('olInRoomMode')) $('olInRoomMode').value = isPve ? 'pve' : 'pvp';
      const hasTeams = gm !== 'payload';
      const showWhole = (isPve && hasTeams) || (!isPve && isCrown);
      if ($('olPresetWholeWrap')) $('olPresetWholeWrap').style.display = showWhole ? '' : 'none';
      if (!showWhole && $('olPresetWhole')) $('olPresetWhole').checked = false;
      if ($('olPresetBotWrap')) $('olPresetBotWrap').style.display = '';
      if ($('olPresetBotLbl')) $('olPresetBotLbl').textContent = isPve ? 'AI 对手' : '预设 AI';
      if ($('btnOlPreset2v3')) $('btnOlPreset2v3').style.display = isPve && !isCrown ? '' : 'none';
      if ($('btnOlPreset3v3')) $('btnOlPreset3v3').style.display = isPve ? '' : 'none';
      if ($('btnOlPresetPvpFill')) {
        $('btnOlPresetPvpFill').style.display = !isPve && !isCrown ? '' : 'none';
        $('btnOlPresetPvpFill').textContent = isPayload ? '预设: 4真人+2进攻补位AI' : '预设: 4真人+2补位AI';
      }
      if ($('btnOlPresetCrown4v2')) $('btnOlPresetCrown4v2').style.display = !isPve && isCrown ? '' : 'none';
      if ($('btnOlPresetPvp6')) $('btnOlPresetPvp6').style.display = isPve ? 'none' : '';
      if ($('olInRoomSeries')) {
        syncSeriesOptionLabel($('olInRoomSeries'), gm, true);
        $('olInRoomSeries').value = room.seriesMode === 'bo3' ? 'bo3' : 'bo1';
      }
      if ($('olInRoomSteps')) {
        syncStepsOptionLabels($('olInRoomSteps'), gm, true);
        $('olInRoomSteps').value = String(room.steps || modeDefaultSteps(gm));
      }
      if ($('olInRoomBp')) $('olInRoomBp').checked = Boolean(room.enableBp);
      populateRoomBotSelectors();
    }

    const unifiedOn = Boolean(room.unifiedFillAi);
    const canToggleUnified = isHost && inLobby && !room.series?.active;
    if ($('olUnifiedFillWrap') && $('olUnifiedFillChk')) {
      $('olUnifiedFillWrap').style.display = isCrown ? 'none' : 'flex';
      $('olUnifiedFillWrap').classList.toggle('active', unifiedOn);
      $('olUnifiedFillWrap').classList.toggle('readonly', !canToggleUnified);
      $('olUnifiedFillChk').checked = unifiedOn;
      $('olUnifiedFillChk').disabled = !canToggleUnified;
    }
    if ($('olCrownUnifiedBar') && $('olCrownUnifiedChk')) {
      $('olCrownUnifiedBar').style.display = isCrown ? '' : 'none';
      const crownUnifiedDisabled = !canToggleUnified || isPve;
      $('olCrownUnifiedChk').checked = unifiedOn;
      $('olCrownUnifiedChk').disabled = crownUnifiedDisabled;
      if ($('olCrownUnifiedTxt')) {
        $('olCrownUnifiedTxt').textContent = isPve
          ? '🔒 统一补位 AI（锁定三队 2 号位 A2/B2/C2 为同一 AI，需先切至「真人对战」开启）'
          : '🔒 统一补位 AI（锁定蓝 A2 / 红 B2 / 绿 C2 为同一 AI，任意一队选定/移除即三队同步，玩家不可坐入）';
      }
    }

    if (room.series?.active) {
      $('olSeriesBanner').style.display = 'flex';
      const scoreStr = isCrown
        ? `${room.series.winsX || 0}:${room.series.winsY || 0}:${room.series.winsZ || 0}`
        : `${room.series.winsX || 0} : ${room.series.winsY || 0}`;
      const rotHint = isCrown
        ? '三队已轮换点位'
        : (isPayload ? '已互换先攻并轮换守方席位' : '已自动换边');
      $('olSeriesText').textContent = isQueued
        ? `BO3 系列赛第 ${room.series.gameIndex}/3 局排队中 (${scoreStr})`
        : `BO3 系列赛第 ${room.series.gameIndex}/3 局 · 胜场 ${scoreStr}（${rotHint}，${room.inGame ? '比赛自动继续' : '请全员重新准备'}）`;
      $('btnOlNextGame').style.display = isHost && inLobby ? '' : 'none';
      $('btnOlNextGame').textContent = `🚀 开始第 ${room.series.gameIndex}/3 局`;
      $('btnOlAbortSeries').style.display = isHost && !room.inGame ? '' : 'none';
    } else {
      $('olSeriesBanner').style.display = 'none';
    }

    if (isCrown) {
      renderTeamColumn($('olTeamACol'), room, [0, 1], 0, isHost);
      renderTeamColumn($('olTeamBCol'), room, [2, 3], 1, isHost);
      renderTeamColumn($('olTeamCCol'), room, [4, 5], 2, isHost);
    } else {
      renderTeamColumn($('olTeamACol'), room, [0, 1, 2], 0, isHost);
      renderTeamColumn($('olTeamBCol'), room, [3, 4, 5], 1, isHost);
    }

    const startBtn = $('btnOlStart');
    if (startBtn) {
      startBtn.style.display = isHost && !room.series?.active ? '' : 'none';
      startBtn.disabled = !inLobby;
      startBtn.textContent = isQueued ? '⏳ 排队开局中...' : '🚀 房主开始对战';
    }
    const readyBtn = $('btnOlReady');
    if (readyBtn) {
      readyBtn.style.display = isHost ? 'none' : '';
      readyBtn.disabled = !inLobby;
      const mySeat = room.seats.find((s) => s && s.connId === myConnId);
      const isReady = Boolean(mySeat?.ready);
      readyBtn.className = `btn ${isReady ? 'ready-cancel' : 'ready-go'}`;
      readyBtn.textContent = isReady ? '取消准备' : '✔ 准备';
    }

    if (inLobby && room.seats.some((s) => s && s.unreadyKickAt > 0 && s.connId !== room.hostConnId && !s.ready)) {
      kickCountdownTimer = setInterval(() => {
        const now = Date.now();
        document.querySelectorAll('#olRoomView [data-kick-at]').forEach((el) => {
          const ts = Number(el.dataset.kickAt || 0);
          const left = Math.max(0, Math.ceil((ts - now) / 1000));
          el.textContent = `${left}s踢`;
        });
      }, 500);
    }
  }

  // ------------------------------------------------------------ 连接服务器逻辑
  let sessionReplaced = false;
  let connectSeq = 0;
  let recovering = false;
  let retryTimer = null;
  let retries = 0;
  let matchUrl = '';
  const recovery = $('netRecovery');
  function retryMatch() {
    if (sessionReplaced || retryTimer) return;
    if (!recovering) {
      closeBpModal();
      hooks.onOnlineInterrupted?.();
    }
    recovering = true;
    recovery.hidden = false;
    recovery.textContent = '连接中断，正在重连 · 第 ' + (++retries) + ' 次';
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connectToServer(matchUrl);
    }, Math.min(5000, (retries - 1) * 1000));
  }
  setInterval(() => {
    if (!client || (!currentRoom?.inGame && !recovering) || sessionReplaced) return;
    if (Date.now() - client.lastReceived > 4500) {
      client.close();
      client = null;
      retryMatch();
    }
  }, 500);

  async function warmApiConnection(apiUrl) {
    if (!apiUrl) return;
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tm = ctrl ? setTimeout(() => ctrl.abort(), 3000) : null;
      try {
        await fetch(`${apiUrl}/api/health`, { cache: 'no-store', signal: ctrl?.signal });
      } finally {
        if (tm) clearTimeout(tm);
      }
    } catch (_) {}
  }

  async function connectToServer(overrideUrl = '') {
    const seq = ++connectSeq;
    if (client) {
      client.close();
      client = null;
    }
    if (!recovering) renderRoom(null);
    sessionReplaced = false;
    populateRoomBotSelectors();
    const cfg = recovering ? {} : await loadSiteConfig();
    if (seq !== connectSeq) return;
    const urls = overrideUrl ? deriveServerUrls(cfg, overrideUrl) : await getResolvedUrls();
    if (seq !== connectSeq) return;
    if ($('olServerUrl')) $('olServerUrl').value = urls.wsUrl;

    const lobbyHandlers = {
      onWelcome: (d) => {
        if (seq !== connectSeq) return;
        myConnId = d.connId;
        $('btnOlRefresh').disabled = false;
        $('btnOlCreate').disabled = false;
        client.setRecordReplay(Boolean($('olRecordReplay')?.checked));
        const st = loadPlayerState();
        const helloProfile = { charId: $('olChar')?.value || st.charId, turretBotId: st.turretBotId || 'default' };
        if (!(st.token && st.nameAuto)) helloProfile.name = st.name;
        client.sendHello(st.token, helloProfile);
        setMsg('已连接到联机大厅。');
        renderQuota(d.quota);
        renderRooms(d.rooms);
        renderChatHistory($('olLobbyChatList'), d.lobbyChat || []);
      },
      onProfileSync: (d) => {
        if (seq !== connectSeq) return;
        const wasRecovering = recovering;
        recovering = false;
        retries = 0;
        recovery.hidden = true;
        if (wasRecovering && !d.resumed) {
          hooks.onSessionReplaced?.();
          renderRoom(null);
          modal.classList.add('on');
          setMsg('原对局已结束或不再可用，已返回大厅。');
        } else if (d.resumed) {
          modal.classList.add('on');
          setMsg('已重新连接，正在同步比赛。');
        }
        if (Array.isArray(d.ownedTurretBots)) onlineOwnedTurretBots = d.ownedTurretBots;
        if (d.player) {
          onlineStandaloneTurret = d.player.standaloneTurret || null;
          if (d.player.turretBotId) savePlayerState({ turretBotId: d.player.turretBotId });
          savePlayerDataFromServer(d.player, { token: d.token || loadPlayerState().token });
          syncPlayerBadge();
          populateOnlineTurretSelect(d.player.turretBotId || loadPlayerState().turretBotId || 'default');
        }
      },
      onLobby: (d) => {
        renderQuota(d.quota);
        renderRooms(d.rooms);
      },
      onLobbyScores: games => {
        if (seq !== connectSeq) return;
        for (const [id, live] of games) liveCards.get(id)?.(live);
      },
      onOnlineCount: renderOnlineCount,
      onChat: (d) => {
        if (d.scope === 'room') appendChatLine($('olRoomChatList'), d.message);
        else appendChatLine($('olLobbyChatList'), d.message);
      },
      onChatHistory: (d) => {
        if (d.scope === 'room') renderChatHistory($('olRoomChatList'), d.messages || []);
        else renderChatHistory($('olLobbyChatList'), d.messages || []);
      },
      onRoom: (d) => {
        renderQuota(d.quota);
        renderRoom(d.room);
        if (pendingCreateExpect && d.room) {
          const exp = pendingCreateExpect;
          pendingCreateExpect = null;
          if (!serverSupportsNewRoomFeatures(d.room) && (exp.needsNewServer)) {
            warnOldServer(exp.label);
          }
        }
      },
      onRoomLeft: () => renderRoom(null),
      onIdleWarning: (d) => {
        let sec = d.secondsLeft || 60;
        $('olIdleWarnBar').style.display = 'flex';
        $('olIdleWarnText').textContent = `房间长时间未操作，将在 ${sec} 秒后自动解散！`;
        if (idleTimer) clearInterval(idleTimer);
        idleTimer = setInterval(() => {
          sec = Math.max(0, sec - 1);
          $('olIdleWarnText').textContent = `房间长时间未操作，将在 ${sec} 秒后自动解散！`;
        }, 1000);
      },
      onRoomDissolved: (d) => {
        renderRoom(null);
        const msg = d.reason || '房间已解散';
        setMsg(msg, true);
        showPopupAlert(msg, '⚠ 房间已解散');
      },
      onRoomKicked: (d) => {
        renderRoom(null);
        const msg = d.reason || '你已被移出房间';
        setMsg(msg, true);
        showPopupAlert(msg, '⚠ 移出房间提醒');
      },
      onSessionReplaced: (d) => {
        if (seq !== connectSeq || sessionReplaced) return;
        sessionReplaced = true;
        clearTimeout(retryTimer);
        retryTimer = null;
        recovering = false;
        recovery.hidden = true;
        closeBpModal();
        modal.classList.remove('on');
        renderRoom(null);
        client = null;
        hooks.onSessionReplaced?.(d);
        showPopupAlert(d?.reason || '你的账号已在另一个网页窗口进入在线大厅，当前窗口已退回主界面。', '⚠ 重复登录提醒');
      },
      onBpVoteStart: (msg) => {
        const mySlot = (msg.seats || []).findIndex((s) => s?.connId === myConnId);
        openBpVote(msg, { mySlot, onVote: (s) => client?.sendBpVote(s), isLocal: false });
      },
      onBpVoteUpdate: (msg) => updateBpVoteCounts(msg.votes, msg.lockedTeams),
      onBpSwapStart: (msg) => {
        const seatList = Array.isArray(msg.seats) && msg.seats.length ? msg.seats : (currentRoom?.seats || []);
        const mySlot = seatList.findIndex((s) => s?.connId === myConnId);
        openBpSwap(msg, { mySlot, onSwap: (lo) => client?.sendBpSwap(lo) });
      },
      onBpDone: () => closeBpModal(),
      onPayloadHalftime: (msg) => {
        hooks.onOnlinePayloadHalftime?.(msg);
      },
      onSeriesCountdown: (msg) => {
        if ($('olSeriesBanner')) {
          $('olSeriesBanner').style.display = 'flex';
          $('olSeriesText').textContent = `BO3 换边准备 · 第 ${msg.series?.gameIndex}/3 局将在 ${msg.countdownSec} 秒后开始 (${msg.series?.winsX}:${msg.series?.winsY})`;
        }
      },
      onSeriesNextStatus: (msg) => {
        updateBo3IntermissionStatus(msg);
      },
      onControlStatus: states => hooks.onControlStatus?.(states),
      onMatchStart: (startInfo) => {
        closeBpModal();
        hideMatchEndOverlay();
        if (sharedPreview3D?.isMountedIn?.($('olLoadoutPreviewHost'))) sharedPreview3D.unmount();
        modal.classList.remove('on');
        hooks.onOnlineMatchStarted(client, startInfo);
      },
      onMatchOver: (res) => {
        if (res.player) {
          savePlayerDataFromServer(res.player);
          syncPlayerBadge();
        }
        hooks.onOnlineMatchOver?.(res);
      },
      onError: (msg) => {
        if (currentRoom) {
          if ($('olInRoomMode')) $('olInRoomMode').value = currentRoom.roomMode || 'pve';
          if ($('olUnifiedFillChk')) $('olUnifiedFillChk').checked = Boolean(currentRoom.unifiedFillAi);
          if ($('olCrownUnifiedChk')) $('olCrownUnifiedChk').checked = Boolean(currentRoom.unifiedFillAi);
        }
        setMsg(msg, true);
        showPopupAlert(msg, '⚠ 操作失败');
      },
      onClose: code => {
        if (seq !== connectSeq || sessionReplaced) return;
        if (code === 4001) return lobbyHandlers.onSessionReplaced();
        if (currentRoom?.inGame || recovering) return retryMatch();
        closeBpModal();
        $('btnOlRefresh').disabled = true;
        $('btnOlCreate').disabled = true;
        renderRoom(null);
        if (!sessionReplaced) setMsg('与服务器断开连接。', true);
      },
    };

    const candidates = [urls.wsUrl];
    if (urls.fallbackWsUrl && urls.fallbackWsUrl !== urls.wsUrl) {
      candidates.push(urls.fallbackWsUrl);
    }
    const attempts = recovering ? [matchUrl] : [candidates[0], candidates[1] || candidates[0], candidates[0]];
    let lastErr = null;
    for (let i = 0; i < attempts.length; i++) {
      if (seq !== connectSeq) return;
      const targetWs = attempts[i];
      setMsg(i === 0 ? `正在连接服务器 ${targetWs} ...` : `正在重连服务器 (${i}/${attempts.length - 1}) ${targetWs} ...`);
      if (i > 0) await warmApiConnection(urls.apiUrl);
      if (seq !== connectSeq) return;
      try {
        const connected = await hooks.connectOnlineLobby(targetWs, lobbyHandlers);
        if (seq !== connectSeq) {
          connected?.close?.();
          return;
        }
        matchUrl = targetWs;
        client = connected;
        return;
      } catch (err) {
        lastErr = err;
        if (i + 1 < attempts.length) {
          await new Promise((r) => setTimeout(r, i === 0 ? 350 : 900));
        }
      }
    }
    if (seq === connectSeq) {
      if (recovering) return retryMatch();
      setMsg('连接失败：' + (lastErr?.message || lastErr) + '（如暂未启动联机服，可先玩离线模式）', true);
    }
  }

  $('olRecordReplay')?.addEventListener('change', () => {
    client?.setRecordReplay(Boolean($('olRecordReplay')?.checked));
  });

  function openOnlineRoomView() {
    modal.classList.add('on');
    syncPlayerBadge();
    loadBuiltinRoomBots().then(() => populateRoomBotSelectors()).catch(() => {});
    if (!client || !client.ws || client.ws.readyState > 1) {
      connectToServer();
    } else if (currentRoom) {
      renderRoom(currentRoom);
    } else {
      client.requestLobby();
    }
  }
  openOnlineRoomPanel = openOnlineRoomView;
  leaveCurrentOnlineRoom = () => {
    if (client && currentRoom) {
      client.leaveRoom();
      renderRoom(null);
    }
  };

  $('btnEmptyOnline')?.addEventListener('click', openOnlineRoomView);

  function closeOnlineModal() {
    if (currentRoom?.inGame || recovering) return;
    if (sharedPreview3D?.isMountedIn?.($('olLoadoutPreviewHost'))) sharedPreview3D.unmount();
    if (client && currentRoom && !currentRoom.inGame) {
      client.leaveRoom();
      renderRoom(null);
    }
    modal.classList.remove('on');
    if (!hooks.isLivePlaying?.() && document.body.dataset.screen !== 'replay') {
      hooks.returnToHome();
    }
  }
  $('btnOnlineClose')?.addEventListener('click', closeOnlineModal);

  function bindChatSender(inputId, btnId, scope) {
    let sending = false;
    const send = async () => {
      if (sending) return;
      const inp = $(inputId);
      if (!inp) return;
      const txt = inp.value.trim();
      if (!txt) return;
      sending = true;
      try {
        const safe = await checkToyInputSafety(txt, scope === 'room' ? 'chat_room' : 'chat_lobby');
        if (!safe.passed) {
          showPopupAlert(safe.message || '输入内容未通过安全检测，请更换后再试。');
          return;
        }
        client?.sendChat(scope, txt);
        inp.value = '';
      } finally {
        sending = false;
      }
    };
    $(btnId)?.addEventListener('click', send);
    $(inputId)?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        send();
      }
    });
  }
  bindChatSender('olLobbyChatInput', 'btnOlLobbyChatSend', 'lobby');
  bindChatSender('olRoomChatInput', 'btnOlRoomChatSend', 'room');
  $('btnOlChatRoom')?.addEventListener('click', () => showChatChannel('room'));
  $('btnOlChatLobby')?.addEventListener('click', () => showChatChannel('lobby'));
  $('btnToggleCustomUrl')?.addEventListener('click', () => {
    const row = $('olCustomUrlRow');
    row.style.display = row.style.display === 'none' ? 'flex' : 'none';
  });
  $('btnOlConnect')?.addEventListener('click', () => {
    const url = ($('olServerUrl')?.value || '').trim();
    savePlayerState({ customServerUrl: url });
    connectToServer(url);
  });
  $('btnOlResetUrl')?.addEventListener('click', () => {
    savePlayerState({ customServerUrl: '' });
    if ($('olServerUrl')) $('olServerUrl').value = '';
    connectToServer('');
  });

  $('btnOlRefresh')?.addEventListener('click', () => client?.requestLobby());
  for (const id of ['olRoomWhole', 'olPresetWhole']) {
    $(id).addEventListener('change', populateRoomBotSelectors);
  }
  function syncCreateRoomModeUI(resetMapAndSteps = false) {
    const gm = normalizeMode($('olCreateGameMode')?.value || 'classic');
    const pvp = $('olRoomMode')?.value === 'pvp';
    const mapSel = $('olRoomMap');
    if (mapSel) {
      const prev = mapSel.value;
      mapSel.replaceChildren();
      for (const [id, label] of Object.entries(mapsForMode(gm))) {
        mapSel.add(new Option(label, id));
      }
      mapSel.value = (!resetMapAndSteps && validMap(prev, gm)) ? prev : defaultMapForMode(gm);
    }
    if ($('olRoomSteps')) {
      syncStepsOptionLabels($('olRoomSteps'), gm, false);
      if (resetMapAndSteps) $('olRoomSteps').value = String(modeDefaultSteps(gm));
    }
    syncSeriesOptionLabel($('olRoomSeries'), gm, false);
    const presetSel = $('olRoomPreset');
    if (presetSel) {
      const prevPreset = presetSel.value;
      presetSel.replaceChildren();
      if (pvp) {
        if (gm === 'payload') {
          presetSel.add(new Option('全真人 (3v3 攻防互换)', 'pvp6'));
          presetSel.add(new Option('4真人 + 2进攻补位AI (锁定3号位)', 'pvp_4v2_fill'));
        } else if (gm === 'crown') {
          presetSel.add(new Option('全真人 (2v2v2 混战)', 'pvp6'));
          presetSel.add(new Option('两队4真人 vs 2 AI (绿队2AI)', 'pvp_4v2_crown'));
        } else {
          presetSel.add(new Option('全真人 (3v3)', 'pvp6'));
          presetSel.add(new Option('4真人 + 2补位AI (锁定3号位)', 'pvp_4v2_fill'));
        }
      } else if (gm === 'payload') {
        presetSel.add(new Option('3人联机 vs 3 AI（攻防互换 · 3 Bot）', 'coop3v3'));
        presetSel.add(new Option('2人+1AI vs 3 AI（攻防互换 · 4 Bot）', 'coop_2v3_1bot'));
      } else if (gm === 'crown') {
        presetSel.add(new Option('2人蓝队 vs 4 AI (4 Bot上限)', 'coop3v3'));
      } else {
        presetSel.add(new Option('3人联机 vs 3 AI (3 Bot)', 'coop3v3'));
        presetSel.add(new Option('2人+1AI vs 3 AI (4 Bot上限)', 'coop_2v3_1bot'));
      }
      if ([...presetSel.options].some((o) => o.value === prevPreset)) presetSel.value = prevPreset;
      presetSel.disabled = false;
    }
    syncCreateRoomBotControls();
  }
  function syncCreateRoomBotControls() {
    const gm = normalizeMode($('olCreateGameMode')?.value || 'classic');
    const pvp = $('olRoomMode')?.value === 'pvp';
    const curPreset = $('olRoomPreset')?.value || (pvp ? 'pvp6' : 'coop3v3');
    const needsBot = !pvp || curPreset === 'pvp_4v2_fill' || curPreset === 'pvp_4v2_crown';
    const allowWhole = (!pvp && gm !== 'payload') || (pvp && curPreset === 'pvp_4v2_crown');
    $('olRoomWhole').disabled = !allowWhole;
    $('olRoomBotId').disabled = !needsBot;
    if (!allowWhole) $('olRoomWhole').checked = false;
    populateRoomBotSelectors();
  }
  $('olCreateGameMode')?.addEventListener('change', () => syncCreateRoomModeUI(true));
  $('olRoomMode')?.addEventListener('change', () => syncCreateRoomModeUI(false));
  $('olRoomPreset')?.addEventListener('change', syncCreateRoomBotControls);
  syncCreateRoomModeUI(true);
  $('olPresetBot').addEventListener('change', () => {
    if ($('olPresetWhole').checked && $('olPresetBot').value && currentRoom?.roomMode === 'pve') {
      client?.setLineup($('olPresetBot').value);
    }
  });
  $('btnOlCreate')?.addEventListener('click', async () => {
    const gameMode = normalizeMode($('olCreateGameMode')?.value || 'classic');
    const roomMode = $('olRoomMode')?.value === 'pvp' ? 'pvp' : 'pve';
    const preset = $('olRoomPreset')?.value || (roomMode === 'pvp' ? 'pvp6' : 'coop3v3');
    const useWhole = Boolean($('olRoomWhole').checked) && !$('olRoomWhole').disabled;
    if (useWhole && !$('olRoomBotId').value) return showPopupAlert('请先选择整队。');
    const roomTitleVal = ($('olRoomTitle')?.value || '欢乐竞技房').trim().slice(0, 20);
    const roomTeamVal = ($('olRoomTeamName')?.value || '').trim();
    const combinedText = [roomTitleVal, roomTeamVal].filter(Boolean).join('\n');
    const safe = await checkToyInputSafety(combinedText, 'room_create');
    if (!safe.passed) return showPopupAlert(safe.message || '房间名或队名未通过安全检测，请修改后再试。');
    $('olPresetWhole').checked = useWhole;
    populateRoomBotSelectors();
    if (!$('olRoomBotId').disabled) $('olPresetBot').value = $('olRoomBotId').value;
    const chosenSeries = $('olRoomSeries')?.value === 'bo3' ? 'bo3' : 'bo1';
    pendingCreateExpect = {
      needsNewServer: (chosenSeries === 'bo3' && gameMode !== 'classic') || preset === 'pvp_4v2_fill' || preset === 'pvp_4v2_crown',
      label: chosenSeries === 'bo3' && gameMode !== 'classic' ? '推车/皇冠 BO3 系列赛' : '新阵容预设与统一补位 AI',
    };
    client?.createRoom({
      gameMode,
      roomMode,
      teamName: roomTeamVal,
      mapId: $('olRoomMap').value,
      name: roomTitleVal,
      preset,
      wholeTeam: useWhole,
      botId: $('olRoomBotId')?.value || defaultBotForMode(gameMode),
      seriesMode: chosenSeries,
      steps: parseInt($('olRoomSteps')?.value, 10) || modeDefaultSteps(gameMode),
      enableBp: Boolean($('olRoomBp')?.checked),
      profile: getMyOnlineProfile(),
    });
  });
  $('btnOlLeave')?.addEventListener('click', () => {
    if (currentRoom?.inGame || recovering) return;
    client?.leaveRoom();
    renderRoom(null);
  });
  $('btnOlKeepalive')?.addEventListener('click', () => client?.sendKeepalive());
  // 未准备时只要玩家仍在房间/配装/赛后战绩页有交互操作，每 4 秒节流续期一次防挂机倒计时
  let lastActivityKeepaliveAt = 0;
  const notifyRoomActivity = () => {
    if (!client || !currentRoom || currentRoom.inGame || (currentRoom.phase && currentRoom.phase !== 'lobby')) return;
    const mySeat = (currentRoom.seats || []).find((s) => s?.type === 'human' && s.isMe);
    if (!mySeat || mySeat.ready || currentRoom.isHost) return;
    const now = Date.now();
    if (now - lastActivityKeepaliveAt < 4000) return;
    lastActivityKeepaliveAt = now;
    client.sendKeepalive();
  };
  for (const evName of ['pointerdown', 'change', 'keydown', 'input']) {
    document.addEventListener(evName, notifyRoomActivity, { passive: true, capture: true });
  }
  $('btnOlCancelQueue')?.addEventListener('click', () => client?.cancelQueue());
  $('btnOlNextGame')?.addEventListener('click', () => client?.startNextSeriesGame());
  $('btnOlAbortSeries')?.addEventListener('click', () => client?.abortSeries());
  $('btnOlReady')?.addEventListener('click', () => {
    hooks.requestMobileFullscreen?.();
    client?.toggleReady(getMyOnlineProfile());
  });
  $('btnOlStart')?.addEventListener('click', () => {
    hooks.requestMobileFullscreen?.();
    client?.startRoomMatch();
  });

  // ---------------- 教程 3D 交互演武场 + 详略切换
  let tutActiveGroup = TUTORIAL_DEMO_GROUPS[0].id;
  let tutActiveDemoId = TUTORIAL_DEMOS[0].id;
  let tutSlowMo = false;
  let tutDepthCur = 'brief';

  function renderTut3dCallouts(overlay) {
    if ($('tut3dProgFill')) {
      $('tut3dProgFill').style.width = `${Math.max(0, Math.min(100, (overlay?.progress || 0) * 100)).toFixed(1)}%`;
    }
    const layer = $('tut3dCallouts');
    if (!layer) return;
    const bars = Array.isArray(overlay?.bars) ? overlay.bars : [];
    const list = Array.isArray(overlay?.callouts) ? overlay.callouts : [];
    layer.replaceChildren();
    for (const b of bars) {
      const wrap = document.createElement('div');
      wrap.className = 'tut3d-hpbar';
      wrap.style.left = `${b.x.toFixed(1)}px`;
      wrap.style.top = `${b.y.toFixed(1)}px`;
      const lbl = document.createElement('div');
      lbl.className = 'tut3d-hpbar-lbl';
      const shTxt = b.shield > 0 ? `+${Math.round(b.shield)}` : '';
      lbl.textContent = `${Math.max(0, Math.round(b.hp))}${shTxt}`;
      const track = document.createElement('div');
      track.className = 'tut3d-hpbar-track';
      const maxCap = Math.max(1, b.maxHp || 100);
      const total = Math.max(maxCap, (b.hp || 0) + (b.shield || 0));
      const hpFill = document.createElement('div');
      hpFill.className = `tut3d-hpbar-hp t${b.team ?? 0}`;
      hpFill.style.width = `${Math.max(0, Math.min(100, ((b.hp || 0) / total) * 100)).toFixed(1)}%`;
      track.appendChild(hpFill);
      if (b.shield > 0) {
        const shFill = document.createElement('div');
        shFill.className = 'tut3d-hpbar-sh';
        shFill.style.width = `${Math.max(0, Math.min(100, (b.shield / total) * 100)).toFixed(1)}%`;
        track.appendChild(shFill);
      }
      wrap.append(lbl, track);
      layer.appendChild(wrap);
    }
    for (const c of list) {
      const tag = document.createElement('span');
      tag.className = `tut3d-callout ${c.cls || 'info'}`;
      tag.style.left = `${c.x.toFixed(1)}px`;
      tag.style.top = `${c.y.toFixed(1)}px`;
      tag.textContent = c.text;
      layer.appendChild(tag);
    }
  }

  function selectTutorialDemo(demoId, { mountNow = true } = {}) {
    const meta = TUTORIAL_DEMOS.find((d) => d.id === demoId) || TUTORIAL_DEMOS[0];
    if (!meta) return;
    tutActiveDemoId = meta.id;
    tutActiveGroup = meta.group;
    renderTut3dGroupsAndList();
    if ($('tut3dBadge')) {
      $('tut3dBadge').className = `bdg ${meta.badgeCls || 'bdg-info'}`;
      $('tut3dBadge').textContent = meta.badge || '演示';
    }
    if ($('tut3dTitle')) $('tut3dTitle').textContent = meta.title;
    if ($('tut3dKeys')) $('tut3dKeys').textContent = meta.keys || '';
    if ($('tut3dSummary')) $('tut3dSummary').textContent = meta.summary || '';
    if (mountNow && sharedPreview3D && $('tut3dStageHost') && $('tutorialModal')?.classList.contains('on') && tutDepthCur === 'brief') {
      sharedPreview3D.setTutorialSpeed(tutSlowMo ? 0.5 : 1.0);
      sharedPreview3D.mountTutorial($('tut3dStageHost'), meta.id, { onOverlay: renderTut3dCallouts });
    }
  }

  function renderTut3dGroupsAndList() {
    const gHost = $('tut3dGroupTabs');
    if (gHost) {
      gHost.replaceChildren();
      for (const g of TUTORIAL_DEMO_GROUPS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn';
        b.textContent = g.label;
        b.setAttribute('aria-pressed', String(g.id === tutActiveGroup));
        b.addEventListener('click', () => {
          tutActiveGroup = g.id;
          const first = TUTORIAL_DEMOS.find((d) => d.group === g.id);
          if (first) selectTutorialDemo(first.id, { mountNow: true });
          else renderTut3dGroupsAndList();
        });
        gHost.appendChild(b);
      }
    }
    const listHost = $('tut3dDemoList');
    if (listHost) {
      listHost.replaceChildren();
      const items = TUTORIAL_DEMOS.filter((d) => d.group === tutActiveGroup);
      for (const d of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `tut3d-item${d.id === tutActiveDemoId ? ' active' : ''}`;
        const top = document.createElement('div');
        top.className = 'tut3d-item-top';
        const nm = document.createElement('span');
        nm.textContent = d.title;
        const bdg = document.createElement('span');
        bdg.className = `bdg ${d.badgeCls || 'bdg-info'}`;
        bdg.style.fontSize = '10px';
        bdg.textContent = d.badge;
        top.append(nm, bdg);
        const sub = document.createElement('div');
        sub.className = 'tut3d-item-sub';
        sub.textContent = d.sub;
        btn.append(top, sub);
        btn.addEventListener('click', () => selectTutorialDemo(d.id, { mountNow: true }));
        listHost.appendChild(btn);
      }
    }
  }

  $('btnTut3dReplay')?.addEventListener('click', () => sharedPreview3D?.replayTutorialDemo());
  $('btnTut3dSpeed')?.addEventListener('click', () => {
    tutSlowMo = !tutSlowMo;
    if ($('btnTut3dSpeed')) $('btnTut3dSpeed').textContent = tutSlowMo ? '⏱ 0.5× 慢放' : '⏱ 1.0×';
    sharedPreview3D?.setTutorialSpeed(tutSlowMo ? 0.5 : 1.0);
  });

  const closeTutorialModal = () => {
    if (sharedPreview3D?.isMountedIn?.($('tut3dStageHost'))) sharedPreview3D.unmount();
    $('tutorialModal')?.classList.remove('on');
  };

  const setTutorialDepth = (depth = 'brief') => {
    const isDetail = depth === 'detail';
    tutDepthCur = isDetail ? 'detail' : 'brief';
    const toggle = $('tutDepthToggle');
    if (toggle) {
      for (const btn of toggle.querySelectorAll('[data-tut-depth]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.tutDepth === tutDepthCur));
      }
    }
    if ($('tutBriefView')) $('tutBriefView').hidden = isDetail;
    if ($('tutDetailView')) $('tutDetailView').hidden = !isDetail;
    if ($('tutTabs')) $('tutTabs').hidden = !isDetail;
    if (isDetail) {
      if (sharedPreview3D?.isMountedIn?.($('tut3dStageHost'))) sharedPreview3D.unmount();
    } else if ($('tutorialModal')?.classList.contains('on')) {
      requestAnimationFrame(() => selectTutorialDemo(tutActiveDemoId, { mountNow: true }));
    }
    const panel = $('tutorialModal')?.querySelector('.panel');
    if (panel) panel.scrollTop = 0;
  };
  const setTutorialTab = (tab = 'all') => {
    const tabs = $('tutTabs');
    if (tabs) {
      for (const btn of tabs.querySelectorAll('[data-tut-tab]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.tutTab === tab));
      }
    }
    const detail = $('tutDetailView');
    if (detail) {
      for (const sec of detail.querySelectorAll('[data-tut-sec]')) {
        sec.hidden = tab !== 'all' && sec.dataset.tutSec !== tab;
      }
    }
    const panel = $('tutorialModal')?.querySelector('.panel');
    if (panel) panel.scrollTop = 0;
  };
  $('btnEmptyTutorial')?.addEventListener('click', () => {
    setTutorialTab('all');
    $('tutorialModal')?.classList.add('on');
    setTutorialDepth('brief');
    requestAnimationFrame(() => selectTutorialDemo(tutActiveDemoId, { mountNow: true }));
  });
  $('btnTutorialClose')?.addEventListener('click', closeTutorialModal);
  $('btnTutorialDone')?.addEventListener('click', closeTutorialModal);
  $('tutorialModal')?.addEventListener('click', (e) => {
    if (e.target === $('tutorialModal')) closeTutorialModal();
  });
  $('tutDepthToggle')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tut-depth]');
    if (btn) setTutorialDepth(btn.dataset.tutDepth);
  });
  $('tutTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tut-tab]');
    if (btn) setTutorialTab(btn.dataset.tutTab);
  });

  $('olRenameBtn').addEventListener('click', async () => {
    const val = $('olInRoomTeamName').value;
    const safe = await checkToyInputSafety(val, 'team_name');
    if (!safe.passed) return showPopupAlert(safe.message || '队名未通过安全检测，请更换后再试。');
    client?.setTeamName(val);
  });
  $('olInRoomGameMode')?.addEventListener('change', () => {
    const nextGameMode = normalizeMode($('olInRoomGameMode').value);
    client?.setRoomOptions({ gameMode: nextGameMode });
  });
  $('olInRoomMode')?.addEventListener('change', () => {
    const nextMode = $('olInRoomMode').value;
    const gm = normalizeMode(currentRoom?.gameMode || 'classic');
    const oppStart = gm === 'crown' ? 2 : 3;
    if (nextMode === 'pve' && currentRoom && currentRoom.seats.slice(oppStart).some((s) => s?.type === 'human')) {
      $('olInRoomMode').value = currentRoom.roomMode || 'pvp';
      showPopupAlert('切换到对战 AI 模式需要对手阵营没有真人玩家。', '⚠ 无法切换模式');
      return;
    }
    client?.setRoomOptions({ roomMode: nextMode });
  });
  $('olInRoomMap').addEventListener('change', () => client?.setRoomOptions({ mapId: $('olInRoomMap').value }));
  let pendingCreateExpect = null;
  function warnOldServer(featureLabel) {
    showPopupAlert(
      `当前连接的联机服务端版本较旧，尚未支持「${featureLabel}」。\n` +
      '• 若正在本地测试：请先重启本地服务端（npm start），并点右上角「⚙ 自定义服务器」连到 ws://127.0.0.1:8787。\n' +
      '• 若连接线上服：需将最新的 online_server.mjs 与 docs/stage/roster.mjs 部署并重启线上服务。',
      '⚠ 联机服务端未更新'
    );
  }
  function serverSupportsNewRoomFeatures(room) {
    return Boolean(room && Object.prototype.hasOwnProperty.call(room, 'unifiedFillAi'));
  }

  $('olInRoomSeries')?.addEventListener('change', () => {
    const nextSeries = $('olInRoomSeries').value;
    const gm = normalizeMode(currentRoom?.gameMode || 'classic');
    if (nextSeries === 'bo3' && gm !== 'classic' && currentRoom && !serverSupportsNewRoomFeatures(currentRoom)) {
      $('olInRoomSeries').value = currentRoom.seriesMode || 'bo1';
      warnOldServer('推车/皇冠 BO3 系列赛');
      return;
    }
    client?.setRoomOptions({ seriesMode: nextSeries });
  });
  $('olInRoomSteps')?.addEventListener('change', () => {
    client?.setRoomOptions({ steps: parseInt($('olInRoomSteps').value, 10) || 3000 });
  });
  $('olInRoomBp')?.addEventListener('change', () => {
    client?.setRoomOptions({ enableBp: Boolean($('olInRoomBp').checked) });
  });
  function applySelectedPreset(preset) {
    if ((preset === 'pvp_4v2_fill' || preset === 'pvp_4v2_crown') && currentRoom && !serverSupportsNewRoomFeatures(currentRoom)) {
      warnOldServer('新阵容预设');
      return;
    }
    const isWhole = preset === 'pvp_4v2_fill' ? false : Boolean($('olPresetWhole').checked);
    const id = $('olPresetBot').value || defaultBotForMode(currentRoom?.gameMode || 'classic');
    if (isWhole && !$('olPresetBot').value) return showPopupAlert('请先选择整队。');
    client?.applyPreset(preset, id, isWhole);
  }
  $('btnOlPreset2v3')?.addEventListener('click', () => applySelectedPreset('coop_2v3_1bot'));
  $('btnOlPreset3v3')?.addEventListener('click', () => applySelectedPreset('coop3v3'));
  $('btnOlPresetPvpFill')?.addEventListener('click', () => applySelectedPreset('pvp_4v2_fill'));
  $('btnOlPresetCrown4v2')?.addEventListener('click', () => applySelectedPreset('pvp_4v2_crown'));
  $('btnOlPresetPvp6')?.addEventListener('click', () => client?.applyPreset('pvp6'));
  for (const id of ['olUnifiedFillChk', 'olCrownUnifiedChk']) {
    $(id)?.addEventListener('change', (e) => {
      if (currentRoom && !serverSupportsNewRoomFeatures(currentRoom)) {
        e.target.checked = Boolean(currentRoom.unifiedFillAi);
        warnOldServer('统一补位 AI');
        return;
      }
      client?.setRoomOptions({ unifiedFillAi: Boolean(e.target.checked) });
    });
  }

  const savedDefLo = normalizeLoadout(loadPlayerState().defLoadout);
  for (const [k, id] of [['body', 'olDefBody'], ['main', 'olDefMain'], ['sub', 'olDefSub'], ['move', 'olDefMove'], ['def', 'olDefDef'], ['ult', 'olDefUlt']]) {
    if ($(id)) $(id).value = String(savedDefLo[k]);
  }
  populateOnlineTurretSelect(loadPlayerState().turretBotId || 'default');

  const olFieldFxMap = {
    olMain: 'main', olSub: 'sub', olMove: 'move', olDef: 'def', olUlt: 'ult',
    olDefMain: 'main', olDefSub: 'sub', olDefMove: 'move', olDefDef: 'def', olDefUlt: 'ult',
  };
  for (const id of ['olChar', 'olBody', 'olMain', 'olSub', 'olMove', 'olDef', 'olUlt', 'olDefBody', 'olDefMain', 'olDefSub', 'olDefMove', 'olDefDef', 'olDefUlt']) {
    $(id)?.addEventListener('change', () => {
      const isDefField = id.startsWith('olDef') && id !== 'olDef';
      if (isDefField && normalizeMode(currentRoom?.gameMode || 'classic') === 'payload') {
        olPreviewSide = 'def';
        if ($('olPrevAtkBtn')) $('olPrevAtkBtn').setAttribute('aria-pressed', 'false');
        if ($('olPrevDefBtn')) $('olPrevDefBtn').setAttribute('aria-pressed', 'true');
      } else if (!isDefField && id !== 'olChar' && normalizeMode(currentRoom?.gameMode || 'classic') === 'payload') {
        olPreviewSide = 'atk';
        if ($('olPrevAtkBtn')) $('olPrevAtkBtn').setAttribute('aria-pressed', 'true');
        if ($('olPrevDefBtn')) $('olPrevDefBtn').setAttribute('aria-pressed', 'false');
      }
      const fxKind = olFieldFxMap[id];
      const fxVal = fxKind ? parseInt($(id).value, 10) : 0;
      updateOnlineLoadoutPreview(fxKind ? { kind: fxKind, val: fxVal } : null);
      if (currentRoom) client?.updateProfile(getMyOnlineProfile());
    });
  }
  $('olPrevAtkBtn')?.addEventListener('click', () => {
    olPreviewSide = 'atk';
    $('olPrevAtkBtn').setAttribute('aria-pressed', 'true');
    $('olPrevDefBtn')?.setAttribute('aria-pressed', 'false');
    updateOnlineLoadoutPreview();
  });
  $('olPrevDefBtn')?.addEventListener('click', () => {
    olPreviewSide = 'def';
    $('olPrevAtkBtn')?.setAttribute('aria-pressed', 'false');
    $('olPrevDefBtn').setAttribute('aria-pressed', 'true');
    updateOnlineLoadoutPreview();
  });

  async function uploadOnlineStandaloneTurretFile(file, statusEl) {
    const setTurretSt = (txt, cls = '') => {
      if (!statusEl) return;
      statusEl.textContent = txt;
      statusEl.className = `turret-status${cls ? ' ' + cls : ''}`;
    };
    try {
      const code = await file.text();
      const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 24) || '自定义炮台';
      setTurretSt(`正在安全检查、编译并校验独立炮台程序「${baseName}」...`);
      const urls = await getResolvedUrls();
      const { resp, data } = await apiRequest(urls.apiUrl, '/api/turret/submit', {
        method: 'POST',
        json: { name: baseName, code },
        timeoutMs: 50000,
      });
      if (!resp.ok || !data?.ok) {
        setTurretSt(`上传失败：${data?.error || `HTTP ${resp.status}`}`, 'err');
        return;
      }
      if (data.token) savePlayerState({ token: data.token });
      if (Array.isArray(data.ownedTurretBots)) onlineOwnedTurretBots = data.ownedTurretBots;
      onlineStandaloneTurret = data.standaloneTurret || data.player?.standaloneTurret || null;
      savePlayerState({ turretBotId: 'standalone' });
      populateOnlineTurretSelect('standalone');
      hooks.onTurretSelectionChanged?.('standalone');
      setTurretSt(`✅ 独立炮台「${onlineStandaloneTurret?.name || baseName}」已通过协议校验并自动启用！`, 'ok');
      if (currentRoom) client?.updateProfile(getMyOnlineProfile());
    } catch (err) {
      setTurretSt(`上传异常：${err?.message || err}`, 'err');
    }
  }

  async function deleteOnlineStandaloneTurret(statusEl) {
    try {
      const urls = await getResolvedUrls();
      const { resp, data } = await apiRequest(urls.apiUrl, '/api/turret', { method: 'DELETE', timeoutMs: 8000 });
      if (!resp.ok || !data?.ok) {
        if (statusEl) { statusEl.textContent = `移除失败：${data?.error || resp.status}`; statusEl.className = 'turret-status err'; }
        return;
      }
      onlineStandaloneTurret = null;
      savePlayerState({ turretBotId: 'default' });
      populateOnlineTurretSelect('default');
      hooks.onTurretSelectionChanged?.('default');
      if (statusEl) { statusEl.textContent = '已移除联机独立炮台程序并切回默认。'; statusEl.className = 'turret-status'; }
      if (currentRoom) client?.updateProfile(getMyOnlineProfile());
    } catch (err) {
      if (statusEl) { statusEl.textContent = `移除异常：${err?.message || err}`; statusEl.className = 'turret-status err'; }
    }
  }

  $('olTurretSelect')?.addEventListener('change', () => {
    const val = $('olTurretSelect').value || 'default';
    if ($('olTurretDesc')) $('olTurretDesc').textContent = getOnlineTurretDesc(val);
    savePlayerState({ turretBotId: val });
    populateSettingsTurretSelect(val);
    hooks.onTurretSelectionChanged?.(val);
    if (currentRoom) client?.updateProfile(getMyOnlineProfile());
  });
  $('btnOlUploadTurret')?.addEventListener('click', () => $('olTurretFileInput')?.click());
  $('olTurretFileInput')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (file) await uploadOnlineStandaloneTurretFile(file, $('olTurretStatus'));
  });
  $('btnOlDeleteTurret')?.addEventListener('click', () => deleteOnlineStandaloneTurret($('olTurretStatus')));

  $('setTurretSelect')?.addEventListener('change', () => {
    const val = $('setTurretSelect').value || 'default';
    if ($('setTurretDesc')) $('setTurretDesc').textContent = getOnlineTurretDesc(val);
    savePlayerState({ turretBotId: val });
    populateOnlineTurretSelect(val);
    hooks.onTurretSelectionChanged?.(val);
    if (currentRoom) client?.updateProfile(getMyOnlineProfile());
  });
  $('btnSetUploadTurretCpp')?.addEventListener('click', () => $('setTurretCppInput')?.click());
  $('setTurretCppInput')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (file) await uploadOnlineStandaloneTurretFile(file, $('setTurretStatus'));
  });
  $('btnSetDeleteTurretCpp')?.addEventListener('click', () => deleteOnlineStandaloneTurret($('setTurretStatus')));
  $('btnSetUploadTurretJs')?.addEventListener('click', () => $('setTurretJsInput')?.click());
  $('setTurretJsInput')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const statusEl = $('setTurretStatus');
    try {
      const code = await file.text();
      const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 24) || '本地炮台';
      if (!/export\s+default|createHexArenaBot/.test(code)) {
        if (statusEl) {
          statusEl.textContent = '无效的浏览器模块：请上传由 build_wasm.py --single-file 编译出的单文件 .js 程序。';
          statusEl.className = 'turret-status err';
        }
        return;
      }
      await saveLocalStandaloneTurret(baseName, code);
      settingsLocalTurret = { id: '__standalone_turret__', name: baseName, customCode: code, savedAt: Date.now() };
      savePlayerState({ turretBotId: 'standalone' });
      populateSettingsTurretSelect('standalone');
      hooks.onLocalTurretChanged?.(settingsLocalTurret, 'standalone');
      if (statusEl) {
        statusEl.textContent = `✅ 离线独立炮台「${baseName}」已保存并选中！`;
        statusEl.className = 'turret-status ok';
      }
    } catch (err) {
      if (statusEl) { statusEl.textContent = `加载失败：${err?.message || err}`; statusEl.className = 'turret-status err'; }
    }
  });
  $('btnSetDeleteTurretJs')?.addEventListener('click', async () => {
    await deleteLocalStandaloneTurret();
    settingsLocalTurret = null;
    if (loadPlayerState().turretBotId === 'standalone' && !onlineStandaloneTurret) {
      savePlayerState({ turretBotId: 'default' });
    }
    populateSettingsTurretSelect(loadPlayerState().turretBotId || 'default');
    hooks.onLocalTurretChanged?.(null, loadPlayerState().turretBotId || 'default');
    if ($('setTurretStatus')) {
      $('setTurretStatus').textContent = '已移除离线独立炮台。';
      $('setTurretStatus').className = 'turret-status';
    }
  });

  mountPresetBar({
    containerId: 'olPresetBar',
    selectIds: { body: 'olBody', main: 'olMain', sub: 'olSub', move: 'olMove', def: 'olDef', ult: 'olUlt' },
    onApplied: () => {
      olPreviewSide = 'atk';
      updateOnlineLoadoutPreview();
      if (currentRoom) client?.updateProfile(getMyOnlineProfile());
    },
  });
  mountPresetBar({
    containerId: 'olDefPresetBar',
    selectIds: { body: 'olDefBody', main: 'olDefMain', sub: 'olDefSub', move: 'olDefMove', def: 'olDefDef', ult: 'olDefUlt' },
    onApplied: () => {
      olPreviewSide = 'def';
      if ($('olPrevAtkBtn')) $('olPrevAtkBtn').setAttribute('aria-pressed', 'false');
      if ($('olPrevDefBtn')) $('olPrevDefBtn').setAttribute('aria-pressed', 'true');
      updateOnlineLoadoutPreview();
      if (currentRoom) client?.updateProfile(getMyOnlineProfile());
    },
  });
  return (name) => client?.updateProfile({ name });
}

// ------------------------------------------------------------ 排行榜 & 上传 .cpp 打榜弹窗
const profileModes = { all: '全部', classic: '经典占点', payload: '推车攻防', attack: '↳ 进攻', defense: '↳ 防守', crown: '皇冠混战' };
let profileRequest = 0;

function renderProfile(data) {
  const { groups, career, recent } = data;
  const total = groups.all;
  const rate = row => row.games ? (100 * row.wins / row.games).toFixed(1) + '%' : '—';
  const kdaLine = row => [row.kills, row.deaths, row.assists].join(' / ');
  $('profileName').textContent = data.name + ' · 个人战绩';
  $('profileStatus').textContent = '';
  const lifetime = data.lifetime;
  const life = lifetime?.all;
  $('profileElo').textContent = career.elo;
  $('profileRd').textContent = '±' + career.rd;
  $('profileRanked').textContent = '天梯 ' + career.games + ' 场';
  $('profileRate').textContent = '胜率 ' + rate(career);
  $('profileCount').textContent = life?.games ? '累计 ' + life.games + ' 小局'
    : lifetime ? '暂无生涯明细' : '服务器尚未提供生涯明细';
  const bar = $('profileSplit');
  bar.replaceChildren();
  for (const [key, value, label, color] of [
    ['profileWins', career.wins, '胜', '#34d399'],
    ['profileLosses', career.losses, '负', '#fb7185'],
    ['profileDraws', career.draws, '平', '#64748b'],
  ]) {
    $(key).textContent = value + ' ' + label;
    const part = document.createElement('span');
    part.style.flex = String(value);
    part.style.backgroundColor = color;
    bar.append(part);
  }
  const casual = total.games - total.eligibleGames;
  const limit = data.limit || 100;
  $('profileWindow').textContent = '近 ' + limit + ' 局' +
    (total.games < limit ? ' · 已记录 ' + total.games + ' 局' : '') +
    (casual ? '（含 ' + casual + ' 局非计分）' : '');
  $('profileGameCount').textContent = recent.length ? '最近 ' + recent.length + ' 局' : '';
  function renderMetrics(target, row) {
    target.replaceChildren();
    for (const [label, value] of [
      ['平均 Rating', row?.rating?.toFixed(2)], ['KDA', row?.kda?.toFixed(2)],
      ['场均 K / D / A', row?.games ? kdaLine(row.averages) : null], ['小局胜率', row && rate(row)],
    ]) {
      const cell = document.createElement('div');
      cell.className = 'profile-sub';
      const number = document.createElement('strong');
      number.textContent = value ?? '—';
      cell.append(label, number);
      target.append(cell);
    }
  }
  renderMetrics($('profileLifetime'), life);
  renderMetrics($('profileMetrics'), total);
  const addRow = (body, values) => {
    const tr = body.insertRow();
    for (const value of values) tr.insertCell().textContent = value;
    return tr;
  };
  const body = $('profileGroups');
  body.replaceChildren();
  for (const [key, label] of Object.entries(profileModes)) {
    if (key === 'all' || !lifetime) continue;
    const row = lifetime[key];
    const role = key === 'attack' || key === 'defense';
    const tr = addRow(body, [label, row.games, role ? '—' : rate(row), row.rating?.toFixed(2) ?? '—',
      row.kda?.toFixed(2) ?? '—', row.games ? kdaLine(row.averages) : '—']);
    if (role) tr.classList.add('profile-role');
    else if (row.games) tr.cells[3].classList.add('profile-rating');
  }
  $('profileNote').open = false;
  $('profileEmpty').hidden = !!recent.length;
  $('profileRecent').hidden = !recent.length;
  const games = $('profileGames');
  games.replaceChildren();
  for (const g of recent) {
    const delta = g.eloDelta;
    const time = new Date(g.time).toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
    const tr = addRow(games, [time, profileModes[g.mode] + (g.seriesId ? ' G' + g.gameIndex : ''),
      { win:'胜', loss:'负', draw:'平' }[g.result], g.rating.toFixed(2), kdaLine(g),
      delta == null ? '—' : (delta > 0 ? '+' : '') + delta]);
    const result = document.createElement('span');
    result.className = 'bdg ' + ({ win:'bdg-ok', loss:'bdg-bad', draw:'bdg-mute' }[g.result] || 'bdg-mute');
    result.textContent = tr.cells[2].textContent;
    tr.cells[2].replaceChildren(result);
    tr.cells[3].classList.add('profile-rating');
    if (delta) tr.cells[5].classList.add(delta > 0 ? 'profile-win' : 'profile-loss');
  }
  $('profileBody').hidden = false;
  $('profileRecent').scrollTop = 0;
}

async function showProfile(id, ladder = 'pvp') {
  const dialog = $('playerProfile');
  if (!dialog) return;
  const request = ++profileRequest;
  $('profileBody').hidden = true;
  dialog.scrollTop = 0;
  $('profileName').textContent = '个人战绩';
  $('profileStatus').textContent = '正在读取战绩…';
  if (!dialog.open) dialog.showModal();
  for (const [key, tab] of [['pvp', $('profilePvp')], ['pve', $('profilePve')]]) {
    tab.setAttribute('aria-pressed', String(key === ladder));
    tab.onclick = () => showProfile(id, key);
  }
  try {
    const { apiUrl } = await getResolvedUrls();
    if (!id) {
      const state = loadPlayerState();
      if (!state.token) throw Error('首次参加联机对局后即可查看个人战绩。');
      id = (await ensureServerSession(apiUrl)).playerId;
    }
    if (!id) throw Error('请先登录联机账号。');
    const { resp, data } = await apiRequest(apiUrl, '/api/player-stats?id=' + encodeURIComponent(id) + '&ladder=' + ladder, { withAuth:false });
    if (request !== profileRequest) return;
    if (!resp.ok || !data.ok) throw Error(data.error || '服务器暂未提供个人战绩。');
    renderProfile(data);
  } catch (err) {
    if (request === profileRequest) $('profileStatus').textContent = '无法读取战绩 · ' + err.message;
  }
}

function initLeaderboardUI(hooks) {
  const modal = $('leaderboardModal');
  if (!modal) return;

  let playerLbMode = 'pvp';
  let botLbMode = 'classic';

  $('lbBotModeTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-lb-mode]');
    if (!btn) return;
    botLbMode = normalizeMode(btn.dataset.lbMode);
    for (const b of $('lbBotModeTabs').querySelectorAll('[data-lb-mode]')) {
      b.setAttribute('aria-pressed', String(b.dataset.lbMode === botLbMode));
    }
    refreshLeaderboard();
  });

  function switchTab(tab) {
    const map = { bots: 'lbBotsView', players: 'lbPlayersView', submit: 'lbSubmitView' };
    const btns = { bots: 'tabLbBots', players: 'tabLbPlayers', submit: 'tabLbSubmit' };
    for (const k of Object.keys(map)) {
      $(map[k]).style.display = k === tab ? '' : 'none';
      $(btns[k]).setAttribute('aria-pressed', k === tab ? 'true' : 'false');
    }
  }

  $('tabLbBots')?.addEventListener('click', () => switchTab('bots'));
  $('tabLbPlayers')?.addEventListener('click', () => switchTab('players'));
  $('tabLbSubmit')?.addEventListener('click', () => switchTab('submit'));

  let cachedPlayerLb = { pvpPlayers: [], pvePlayers: [] };
  function renderPlayerLbTable() {
    const isPve = playerLbMode === 'pve';
    $('btnLbPvpPlayers')?.setAttribute('aria-pressed', isPve ? 'false' : 'true');
    $('btnLbPvePlayers')?.setAttribute('aria-pressed', isPve ? 'true' : 'false');
    if ($('lbPlayerEloCol')) $('lbPlayerEloCol').textContent = isPve ? '人机 ELO (±RD)' : '真人 ELO (±RD)';
    const list = isPve ? (cachedPlayerLb.pvePlayers || []) : (cachedPlayerLb.pvpPlayers || []);
    const pBody = $('lbPlayerTableBody');
    pBody.innerHTML = '';
    if (!list.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.style.textAlign = 'center';
      td.style.color = '#64748b';
      td.textContent = isPve ? '暂无人机挑战榜记录（玩家组队打3名AI后上榜）' : '暂无真人对战榜记录（6名真人同场对战后上榜）';
      tr.appendChild(td);
      pBody.appendChild(tr);
      return;
    }
    for (const p of list) {
      const stat = isPve ? (p.pve || {}) : (p.pvp || p);
      const tr = document.createElement('tr');
      const td1 = document.createElement('td'); td1.textContent = String(p.rank);
      const td2 = document.createElement('td');
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'profile-link';
      link.textContent = p.name;
      link.onclick = () => showProfile(p.id, playerLbMode);
      td2.append(link);
      const td3 = document.createElement('td'); td3.className = 'num'; td3.textContent = `${stat.elo ?? 1500} (±${stat.rd ?? 350})`;
      const td4 = document.createElement('td'); td4.className = 'num'; td4.textContent = `${stat.wins ?? 0}/${stat.losses ?? 0}/${stat.draws ?? 0}`;
      tr.append(td1, td2, td3, td4);
      pBody.appendChild(tr);
    }
  }
  $('btnLbPvpPlayers')?.addEventListener('click', () => { playerLbMode = 'pvp'; renderPlayerLbTable(); });
  $('btnLbPvePlayers')?.addEventListener('click', () => { playerLbMode = 'pve'; renderPlayerLbTable(); });

  function submissionStatus(bot) {
    const { kind, status, progress } = bot.submission || bot;
    const updating = kind === 'update';
    const checkIncomplete = updating && progress?.done < progress?.total;
    const stages = {
      queued: '排队等待编译',
      compiling: '正在编译',
      testing: '正在运行 200 刻冒烟测试',
      placing: `${updating ? '正在快速校验 ELO' : '正在快速定级'} (${progress?.done ?? 0}/${progress?.total ?? 6} 局)`,
      ready: checkIncomplete ? '更新成功，校验未完成，保留原 ELO' : (updating ? '更新成功' : '已上榜'),
      failed: bot.status === 'ready' ? '更新失败，原版本仍可用' : '评测失败',
    };
    return stages[status] || status;
  }

  async function deleteRankedBot(apiUrl, botId) {
    try {
      const { resp, data } = await apiRequest(apiUrl, `/api/bots/${botId}`, { method: 'DELETE' });
      if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      const mountedBots = loadPlayerState().mountedBots.filter((bot) => bot.id !== botId);
      savePlayerState({ mountedBots });
      await refreshLeaderboard();
    } catch (err) {
      $('lbGlobalMsg').textContent = '删除失败：' + (err?.message || err);
    }
  }

  function renderOwnedBots(apiUrl, bots, limit) {
    $('lbMyBotSlots').textContent = `我的打榜程序 · ${bots.length}/${limit}`;
    const list = $('lbMyBotList');
    list.replaceChildren();
    for (const bot of bots) {
      const row = document.createElement('div');
      row.className = 'room-card';
      const details = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = bot.name;
      if (bot.hasTurretAi) {
        const tb = document.createElement('span');
        tb.className = 'bdg bdg-info';
        tb.style.marginLeft = '6px';
        tb.style.fontSize = '10px';
        tb.textContent = '🔫 含炮台函数';
        name.appendChild(tb);
      }
      const status = document.createElement('div');
      status.className = 'replay-muted';
      status.textContent = bot.status === 'ready' ? `ELO ${bot.elo} (±${bot.rd}) · ${submissionStatus(bot)}` : submissionStatus(bot);
      status.title = bot.submission?.error || bot.error || '';
      details.append(name, status);

      const actions = document.createElement('div');
      actions.className = 'replay-actions';
      const update = document.createElement('button');
      update.className = 'btn';
      update.type = 'button';
      update.textContent = '使用此名称';
      update.addEventListener('click', () => {
        $('lbBotName').value = bot.name.trim();
        $('lbCppFile').focus();
      });
      const remove = document.createElement('button');
      remove.className = 'btn danger';
      remove.type = 'button';
      remove.textContent = '删除';
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        await deleteRankedBot(apiUrl, bot.id);
        remove.disabled = false;
      });
      actions.append(update, remove);
      row.append(details, actions);
      list.appendChild(row);
    }
  }

  let lbReqSeq = 0;
  async function refreshLeaderboard({ silent = false } = {}) {
    const seq = ++lbReqSeq;
    const msgEl = $('lbGlobalMsg');
    if (!silent && msgEl) msgEl.textContent = '正在加载排行榜...';

    const maxAttempts = 3;
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (seq !== lbReqSeq) return;
      try {
        const { apiUrl } = await getResolvedUrls({ forceConfig: attempt > 0 });
        if (attempt > 0 && msgEl) {
          msgEl.textContent = `正在重连排行榜 (${attempt}/${maxAttempts - 1})...`;
        }
        // 不再阻塞等待 POST /api/auth/session（避免冷连接多轮 CORS 预检卡顿或失败拖垮榜单），
        // 直接并行拉取公开榜单，再后台异步补齐玩家会话。
        const [bRes, pRes] = await Promise.all([
          apiRequest(apiUrl, `/api/leaderboard?mode=${encodeURIComponent(botLbMode)}`, { timeoutMs: 7000 }),
          apiRequest(apiUrl, '/api/player-leaderboard', { timeoutMs: 7000 }),
        ]);
        if (seq !== lbReqSeq) return;
        if (!bRes.resp.ok || !bRes.data?.ok) {
          throw new Error(bRes.data?.error || `HTTP ${bRes.resp.status}`);
        }
        if (!pRes.resp.ok || !pRes.data?.ok) {
          throw new Error(pRes.data?.error || `HTTP ${pRes.resp.status}`);
        }

        const bData = bRes.data;
        const pData = pRes.data;
        const st = loadPlayerState();
        const mountedSet = new Set((st.mountedBots || []).map((x) => x.id));
        if (msgEl) {
          msgEl.textContent = !bData.bots?.length ? 'Bot 天梯正在重新定级，完成首场计分赛后上榜。' : `共 ${bData.bots?.length || 0} 个上榜程序 · 当前评测队列：${bData.queueDepth || 0}`;
        }
        const myBots = bData.myBots ?? [...(bData.bots || []).filter((b) => b.ownerId === st.playerId), ...(bData.myPending || [])];
        renderOwnedBots(apiUrl, myBots, bData.botLimit ?? 2);

        const bBody = $('lbBotTableBody');
        bBody.innerHTML = '';
        for (const b of bData.bots || []) {
          const tr = document.createElement('tr');
          const tdRank = document.createElement('td');
          tdRank.textContent = String(b.rank);
          const tdName = document.createElement('td');
          tdName.textContent = b.name + (b.isProvisional ? ' [定级中]' : '');
          const tdAuth = document.createElement('td');
          tdAuth.textContent = b.authorName || '—';
          const tdElo = document.createElement('td');
          tdElo.className = 'num';
          tdElo.textContent = `${b.elo} (±${b.rd})`;
          const tdRec = document.createElement('td');
          tdRec.className = 'num';
          tdRec.textContent = `${b.wins}/${b.losses}/${b.draws}`;
          const tdAct = document.createElement('td');
          tdAct.style.display = 'flex';
          tdAct.style.gap = '6px';

          // 默认内置 Bot 已直接全部搭载，隐藏排行榜上的搭载/载入按钮；仅对玩家上传程序显示
          const isBuiltin = b.tier !== 'user' || b.ownerId === 'system';
          if (isBuiltin) {
            const bdg = document.createElement('span');
            bdg.className = 'bdg bdg-mute';
            bdg.textContent = '默认内置';
            tdAct.appendChild(bdg);
          } else {
            // 搭载到联机
            const mountBtn = document.createElement('button');
            mountBtn.type = 'button';
            mountBtn.className = `btn ${mountedSet.has(b.id) ? 'gold' : ''}`;
            mountBtn.style.padding = '3px 8px';
            mountBtn.style.fontSize = '11.5px';
            mountBtn.textContent = mountedSet.has(b.id) ? '★ 已搭载' : '☆ 搭载联机';
            mountBtn.addEventListener('click', async () => {
              const cur = loadPlayerState().mountedBots || [];
              const exists = cur.some((x) => x.id === b.id);
              const next = exists
                ? cur.filter((x) => x.id !== b.id)
                : [...cur.slice(0, 7), { id: b.id, name: b.name, elo: b.elo }];
              savePlayerState({ mountedBots: next });
              await ensureServerSession(apiUrl).catch(() => {});
              await apiRequest(apiUrl, '/api/auth/mounted-bots', {
                method: 'PUT',
                json: { mountedBots: next.map((x) => x.id) },
              }).catch(() => {});
              refreshLeaderboard({ silent: true });
            });
            tdAct.appendChild(mountBtn);

            if (b.hasWasm) {
              const dlBtn = document.createElement('button');
              dlBtn.type = 'button';
              dlBtn.className = 'btn';
              dlBtn.style.padding = '3px 8px';
              dlBtn.style.fontSize = '11.5px';
              dlBtn.textContent = '📥 载入本地';
              dlBtn.addEventListener('click', async () => {
                try {
                  const resp = await fetch(`${apiUrl}/api/bots/${b.id}/wasm`);
                  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                  const codeText = await resp.text();
                  const customId = `lb:${b.id}`;
                  await saveLocalBotJs(customId, b.name, codeText);
                  hooks.onRegisterLocalBot?.({ id: customId, name: b.name, customCode: codeText });
                  msgEl.textContent = `已将「${b.name}」缓存到本地离线游玩列表！`;
                } catch (err) {
                  msgEl.textContent = `载入失败：${err?.message || err}`;
                }
              });
              tdAct.appendChild(dlBtn);
            }
          }

          if (b.ownerId && b.ownerId === st.playerId) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'btn danger';
            delBtn.style.padding = '3px 8px';
            delBtn.style.fontSize = '11.5px';
            delBtn.textContent = '删除';
            delBtn.addEventListener('click', async () => {
              delBtn.disabled = true;
              await deleteRankedBot(apiUrl, b.id);
              delBtn.disabled = false;
            });
            tdAct.appendChild(delBtn);
          }

          tr.append(tdRank, tdName, tdAuth, tdElo, tdRec, tdAct);
          bBody.appendChild(tr);
        }

        cachedPlayerLb = {
          pvpPlayers: pData.pvpPlayers || pData.players || [],
          pvePlayers: pData.pvePlayers || [],
        };
        renderPlayerLbTable();

        // 后台异步补齐玩家会话，不阻塞首屏排行榜显示
        if (!st.token || !st.playerId) {
          ensureServerSession(apiUrl)
            .then((stAfter) => {
              if (seq === lbReqSeq && stAfter.playerId && stAfter.playerId !== st.playerId) {
                refreshLeaderboard({ silent: true });
              }
            })
            .catch(() => {});
        }
        return;
      } catch (err) {
        lastErr = err;
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, attempt === 0 ? 450 : 1100));
        }
      }
    }
    if (seq === lbReqSeq && msgEl) {
      const errTxt = lastErr?.name === 'AbortError' ? '请求超时，请稍后重试' : (lastErr?.message || lastErr);
      msgEl.textContent = `无法获取排行榜：${errTxt}`;
    }
  }

  $('btnEmptyLeaderboard')?.addEventListener('click', () => {
    modal.classList.add('on');
    refreshLeaderboard();
  });
  $('btnLbClose')?.addEventListener('click', () => {
    modal.classList.remove('on');
  });
  $('btnLbRefresh')?.addEventListener('click', refreshLeaderboard);

  function showSubmission(bot) {
    const status = submissionStatus(bot);
    const state = bot.submission?.status ?? bot.status;
    const delta = bot.submission?.eloDelta;
    const change = delta ? ` (${delta > 0 ? '+' : ''}${delta})` : '';
    $('lbSubmitStatus').textContent = state === 'ready' ? `✅ ${status} · ELO ${bot.elo}${change} (±${bot.rd})` : status;
    $('lbSubmitLog').textContent = bot.submission?.error || bot.error || '';
    return state;
  }

  async function pollSubmission(apiUrl, botId) {
    try {
      const { resp, data } = await apiRequest(apiUrl, `/api/bots/${botId}/status`);
      if (resp.status === 404) {
        $('lbSubmitStatus').textContent = '程序已删除。';
        $('btnLbSubmitCpp').disabled = false;
        return;
      }
      if (data.bot) {
        const state = showSubmission(data.bot);
        if (state === 'ready' || state === 'failed') {
          $('btnLbSubmitCpp').disabled = false;
          refreshLeaderboard();
          return;
        }
      }
    } catch (_) {}
    setTimeout(() => pollSubmission(apiUrl, botId), 1500);
  }

  $('btnLbSubmitCpp')?.addEventListener('click', async () => {
    const file = $('lbCppFile')?.files?.[0];
    if (!file) { $('lbSubmitStatus').textContent = '请先选择一个 .cpp 文件'; return; }
    const name = ($('lbBotName')?.value || file.name.replace(/\.[^.]+$/, '')).trim().slice(0, 24);
    const safeName = await checkToyInputSafety(name, 'bot_name');
    if (!safeName.passed) {
      $('lbSubmitStatus').textContent = safeName.message || 'Bot 名称未通过安全检测，请修改后再试。';
      return;
    }
    $('btnLbSubmitCpp').disabled = true;
    $('lbSubmitStatus').textContent = '正在上传并排队编译...';
    $('lbSubmitLog').textContent = '';

    try {
      const code = await file.text();
      const { apiUrl } = await getResolvedUrls();
      await ensureServerSession(apiUrl);
      const botMode = normalizeMode($('lbBotMode')?.value || 'classic');
      const { resp, data } = await apiRequest(apiUrl, '/api/bots/submit', {
        method: 'POST',
        json: { name, code, mode: botMode },
      });
      if (!resp.ok || !data.ok) {
        $('lbSubmitStatus').textContent = '提交失败：' + (data.error || `HTTP ${resp.status}`);
        $('btnLbSubmitCpp').disabled = false;
        return;
      }
      if (data.token) savePlayerState({ token: data.token });
      showSubmission(data.bot);
      refreshLeaderboard();
      setTimeout(() => pollSubmission(apiUrl, data.bot.id), 1500);
    } catch (err) {
      $('lbSubmitStatus').textContent = '请求失败：' + (err?.message || err);
      $('btnLbSubmitCpp').disabled = false;
    }
  });
}

// ------------------------------------------------------------ 零服务器负载本地评测弹窗
function initLocalBenchUI() {
  const modal = $('localBenchModal');
  if (!modal) return;
  let worker = null;
  let customCode = '';

  $('btnEmptyBench')?.addEventListener('click', () => modal.classList.add('on'));
  $('btnBenchClose')?.addEventListener('click', () => {
    if (worker) { worker.terminate(); worker = null; }
    modal.classList.remove('on');
  });

  $('btnBenchSelectFile')?.addEventListener('click', () => $('benchFileInput').click());
  $('benchFileInput')?.addEventListener('change', async (ev) => {
    const f = ev.target.files?.[0];
    if (!f) return;
    customCode = await f.text();
    $('benchFileLabel').textContent = f.name;
    $('btnBenchStart').disabled = false;
    $('benchStatus').textContent = '就绪，点击“开始本地评测”';
  });

  $('btnBenchAbort')?.addEventListener('click', () => {
    if (worker) { worker.terminate(); worker = null; }
    $('btnBenchStart').disabled = false;
    $('btnBenchAbort').disabled = true;
    $('benchStatus').textContent = '已中止评测';
  });

  $('btnBenchStart')?.addEventListener('click', () => {
    if (!customCode) return;
    if (worker) worker.terminate();
    worker = new Worker('./stage/bench-worker.js?v=20261215.4', { type: 'module' });
    $('benchResultList').innerHTML = '';
    $('btnBenchStart').disabled = true;
    $('btnBenchAbort').disabled = false;
    $('benchStatus').textContent = '正在本地浏览器全速跑分中...';

    worker.onmessage = (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'progress') {
        const p = msg.payload;
        const row = document.createElement('div');
        row.className = 'room-card';
        row.style.padding = '7px 11px';
        row.textContent = `第 ${p.game}/${p.total} 局 [${p.side}方] vs ${p.oppName}(${p.oppElo}) → ${p.userScore}:${p.oppScore} (${p.outcome}) | 估值 ELO ${p.elo} (±${p.rd})`;
        $('benchResultList').appendChild(row);
        $('benchStatus').textContent = `进度 ${p.game}/${p.total} · 当前估值 ELO ${p.elo}`;
      } else if (msg.type === 'done') {
        $('btnBenchStart').disabled = false;
        $('btnBenchAbort').disabled = true;
        $('benchStatus').textContent = `✅ 本地评测完成！预估定位 ELO ${msg.payload.elo} (±${msg.payload.rd})`;
        worker.terminate();
        worker = null;
      } else if (msg.type === 'error') {
        $('btnBenchStart').disabled = false;
        $('btnBenchAbort').disabled = true;
        $('benchStatus').textContent = `评测出错：${msg.message}`;
        worker.terminate();
        worker = null;
      }
    };

    worker.postMessage({
      type: 'start',
      customCode,
      steps: parseInt($('benchSteps').value, 10) || 3000,
      games: parseInt($('benchGames').value, 10) || 6,
    });
  });
}

// ------------------------------------------------------------ 设置内配装预设管理（增 / 删 / 改 / 重命名，最多 4 套）
function initSettingsPresetsUI() {
  const listEl = $('setPresetList');
  const creatorEl = $('setPresetCreator');
  const countEl = $('setPresetCount');
  const addBtn = $('btnAddPreset');
  const msgEl = $('setPresetMsg');
  if (!listEl || !creatorEl || !addBtn) return () => {};

  let editingId = null;
  let renamingId = null;
  let creatorOpen = false;

  const setMsg = (txt, isErr = false) => {
    if (!msgEl) return;
    msgEl.className = `preset-msg${isErr ? ' err' : ''}`;
    msgEl.textContent = txt || '';
  };

  const renderCreator = (presets) => {
    if (!creatorOpen) {
      creatorEl.style.display = 'none';
      creatorEl.innerHTML = '';
      return;
    }
    creatorEl.style.display = '';
    creatorEl.innerHTML = '';
    const titleRow = document.createElement('div');
    titleRow.className = 'preset-inline-row';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 16;
    nameInput.placeholder = `预设名称（如：预设 ${presets.length + 1}）`;
    nameInput.value = `预设 ${presets.length + 1}`;
    titleRow.appendChild(nameInput);

    const { grid, read } = buildLoadoutSelectGrid();
    const foot = document.createElement('div');
    foot.className = 'preset-actions';
    foot.style.justifyContent = 'flex-end';
    foot.style.marginTop = '8px';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => { creatorOpen = false; render(); });
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn primary';
    saveBtn.textContent = '保存预设';
    saveBtn.addEventListener('click', () => {
      const res = addLoadoutPreset({ name: nameInput.value, loadout: read() });
      if (!res.ok) { setMsg(res.error || '添加失败', true); return; }
      creatorOpen = false;
      setMsg(`✅ 已新增预设「${res.preset.name}」`);
      refreshAllPresetBars();
    });
    foot.append(cancelBtn, saveBtn);
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '8px';
    wrap.append(titleRow, grid, foot);
    creatorEl.appendChild(wrap);
  };

  const render = () => {
    const presets = loadLoadoutPresets();
    if (countEl) countEl.textContent = `${presets.length} / ${MAX_LOADOUT_PRESETS}`;
    addBtn.disabled = presets.length >= MAX_LOADOUT_PRESETS;
    if (presets.length >= MAX_LOADOUT_PRESETS) creatorOpen = false;
    renderCreator(presets);

    listEl.innerHTML = '';
    if (!presets.length) {
      listEl.innerHTML = '<div class="room-empty">还没有配装预设，点右上角「+ 新增预设」，或在房间准备 / BP 换装中保存当前配装。</div>';
      return;
    }

    for (const p of presets) {
      const card = document.createElement('div');
      card.className = 'preset-card';

      const head = document.createElement('div');
      head.className = 'preset-head';

      if (renamingId === p.id) {
        const row = document.createElement('div');
        row.className = 'preset-inline-row';
        row.style.flex = '1';
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.maxLength = 16;
        inp.value = p.name;
        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'btn primary';
        okBtn.style.padding = '3px 9px';
        okBtn.style.fontSize = '11.5px';
        okBtn.textContent = '保存';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn';
        cancelBtn.style.padding = '3px 9px';
        cancelBtn.style.fontSize = '11.5px';
        cancelBtn.textContent = '取消';
        const commitRename = () => {
          const res = updateLoadoutPreset(p.id, { name: inp.value });
          renamingId = null;
          if (res.ok) setMsg(`✅ 已重命名为「${res.preset.name}」`);
          refreshAllPresetBars();
        };
        okBtn.addEventListener('click', commitRename);
        cancelBtn.addEventListener('click', () => { renamingId = null; render(); });
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
          else if (e.key === 'Escape') { renamingId = null; render(); }
        });
        row.append(inp, okBtn, cancelBtn);
        head.appendChild(row);
        setTimeout(() => inp.focus(), 0);
      } else {
        const nm = document.createElement('span');
        nm.className = 'preset-name';
        nm.textContent = p.name;

        const acts = document.createElement('div');
        acts.className = 'preset-actions';

        const renBtn = document.createElement('button');
        renBtn.type = 'button';
        renBtn.className = 'btn';
        renBtn.textContent = '重命名';
        renBtn.addEventListener('click', () => {
          renamingId = p.id;
          editingId = null;
          render();
        });

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn';
        editBtn.textContent = editingId === p.id ? '收起' : '修改配装';
        editBtn.addEventListener('click', () => {
          editingId = editingId === p.id ? null : p.id;
          renamingId = null;
          render();
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn danger';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', () => {
          if (editingId === p.id) editingId = null;
          if (renamingId === p.id) renamingId = null;
          deleteLoadoutPreset(p.id);
          setMsg(`已删除预设「${p.name}」`);
          refreshAllPresetBars();
        });

        acts.append(renBtn, editBtn, delBtn);
        head.append(nm, acts);
      }

      const sum = document.createElement('div');
      sum.className = 'preset-summary';
      sum.textContent = formatLoadoutShort(p.loadout);
      card.append(head, sum);

      if (editingId === p.id) {
        const editor = document.createElement('div');
        editor.className = 'preset-editor';
        const { grid, read } = buildLoadoutSelectGrid(p.loadout);
        const foot = document.createElement('div');
        foot.className = 'preset-actions';
        foot.style.justifyContent = 'flex-end';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn';
        cancelBtn.textContent = '取消';
        cancelBtn.addEventListener('click', () => { editingId = null; render(); });
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'btn primary';
        saveBtn.textContent = '保存修改';
        saveBtn.addEventListener('click', () => {
          const res = updateLoadoutPreset(p.id, { loadout: read() });
          editingId = null;
          if (res.ok) setMsg(`✅ 已更新预设「${res.preset.name}」的配装`);
          refreshAllPresetBars();
        });
        foot.append(cancelBtn, saveBtn);
        editor.append(grid, foot);
        card.appendChild(editor);
      }

      listEl.appendChild(card);
    }
  };

  addBtn.addEventListener('click', () => {
    if (loadLoadoutPresets().length >= MAX_LOADOUT_PRESETS) {
      setMsg(`最多保存 ${MAX_LOADOUT_PRESETS} 套配装预设`, true);
      return;
    }
    creatorOpen = !creatorOpen;
    editingId = null;
    renamingId = null;
    setMsg('');
    render();
  });

  presetBarRefreshes.push(render);
  render();
  return render;
}

// ------------------------------------------------------------ 总初始化入口
export function initGameUI(hooks) {
  for (const badge of ['homePlayerBadge', 'olMyEloBadge']) {
    $(badge)?.addEventListener('click', () => showProfile(loadPlayerState().playerId));
  }
  sharedPreview3D = hooks.preview3D || null;
  loadKeybinds();
  populateCharSelects();
  renderKeybindList();
  syncPlayerBadge();
  // 预热 config.json 并轻触 /api/health 预建立 DNS/TLS 连接，避免首次点联机/排行榜冷启动失败
  getResolvedUrls()
    .then(({ apiUrl }) => {
      if (apiUrl) fetch(`${apiUrl}/api/health`, { cache: 'no-store' }).catch(() => {});
    })
    .catch(() => {});

  window.addEventListener('keydown', (e) => {
    if (!listeningAction) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code !== 'Escape') {
      keybinds[listeningAction] = e.code;
      saveKeybinds();
      lastActionBarLayoutKey = '';
    }
    listeningAction = null;
    renderKeybindList();
  }, true);

  function syncFullscreenButtons() {
    const active = Boolean(hooks.isFullscreenActive?.());
    if ($('btnEmptyFull')) $('btnEmptyFull').textContent = active ? '🗗 退出全屏' : '⛶ 全屏模式';
    if ($('btnSetFull')) $('btnSetFull').textContent = active ? '🗗 退出全屏' : '⛶ 进入全屏';
  }
  document.addEventListener('fullscreenchange', syncFullscreenButtons);
  document.addEventListener('webkitfullscreenchange', syncFullscreenButtons);
  syncFullscreenButtons();

  function syncMobileSettingsUI() {
    const cfg = hooks.getMobileCfg?.();
    if (!cfg) return;
    if ($('setMobCamPreset')) $('setMobCamPreset').value = cfg.camPreset || 'mid';
    if ($('setMobLockPitch')) $('setMobLockPitch').checked = Boolean(cfg.lockCamPitch);
    if ($('setMobLockYaw')) $('setMobLockYaw').checked = Boolean(cfg.lockCamYaw);
    if ($('setMobLayoutPreset')) $('setMobLayoutPreset').value = cfg.layoutPreset || 'fan';
    const joyPct = Math.round((cfg.joyScale || 1) * 100);
    if ($('setMobJoyScale')) $('setMobJoyScale').value = String(joyPct);
    if ($('setMobJoyScaleVal')) $('setMobJoyScaleVal').textContent = `${joyPct}%`;
    const skPct = Math.round((cfg.skillScale || 1) * 100);
    if ($('setMobSkillScale')) $('setMobSkillScale').value = String(skPct);
    if ($('setMobSkillScaleVal')) $('setMobSkillScaleVal').textContent = `${skPct}%`;
    if ($('setMobAimPad')) $('setMobAimPad').value = String(cfg.aimPadRadius || 78);
    if ($('setMobAimPadVal')) $('setMobAimPadVal').textContent = `${cfg.aimPadRadius || 78}px`;
    if ($('setMobDeadzone')) $('setMobDeadzone').value = String(cfg.dragDeadzone || 22);
    if ($('setMobDeadzoneVal')) $('setMobDeadzoneVal').textContent = `${cfg.dragDeadzone || 22}px`;
  }

  function syncSettingsControls() {
    if ($('setFpsSel') && $('fpsSel')) $('setFpsSel').value = $('fpsSel').value;
    if ($('setVolume') && $('volume')) $('setVolume').value = $('volume').value;
    if ($('setMuteBtn') && $('btnMute')) $('setMuteBtn').textContent = $('btnMute').textContent;
    if ($('setComfortChk')) $('setComfortChk').checked = Boolean(hooks.getComfortMode?.());
    if ($('setTargetHudChk')) $('setTargetHudChk').checked = Boolean(hooks.getTargetHudEnabled?.() ?? true);
    if ($('setPcSniperMode')) $('setPcSniperMode').value = hooks.getPcSniperMode?.() || 'toggle';
    if ($('setPcMortarMode')) $('setPcMortarMode').value = hooks.getPcMortarMode?.() || 'toggle';
    if ($('setInputMode')) $('setInputMode').value = hooks.getInputModePref?.() || 'auto';
    if ($('setPerfMode')) $('setPerfMode').value = hooks.getPerfModePref?.() || 'auto';
    syncFullscreenButtons();
    syncMobileSettingsUI();
  }

  function openSettings() {
    syncSettingsControls();
    $('setPlayerName').value = loadPlayerState().name;
    renderKeybindList();
    refreshAllPresetBars();
    syncTurretUiAll?.({ refreshRemote: true });
    $('settingsModal')?.classList.add('on');
  }
  function closeSettings() {
    listeningAction = null;
    $('settingsModal')?.classList.remove('on');
  }

  $('btnEmptySettings')?.addEventListener('click', openSettings);
  $('cmOpenSettings')?.addEventListener('click', openSettings);
  $('btnInGameSettings')?.addEventListener('click', openSettings);
  $('btnOnlineSettings')?.addEventListener('click', openSettings);
  $('btnSettingsClose')?.addEventListener('click', closeSettings);
  $('btnSettingsDone')?.addEventListener('click', closeSettings);
  $('cmCloseTop')?.addEventListener('click', () => $('customModal')?.classList.remove('on'));

  const updateOnlineName = initOnlineLobbyUI(hooks);
  $('setPlayerName')?.addEventListener('change', async (e) => {
    const prevName = loadPlayerState().name;
    const nextRaw = e.target.value;
    const safe = await checkToyInputSafety(nextRaw, 'nickname');
    if (!safe.passed) {
      e.target.value = prevName;
      showPopupAlert(safe.message || '这个昵称不能用，换一个试试。');
      return;
    }
    const { name } = savePlayerState({ name: nextRaw });
    e.target.value = name;
    syncPlayerBadge();
    updateOnlineName?.(name);
  });

  $('btnResetKeybinds')?.addEventListener('click', () => {
    keybinds = { ...DEFAULT_KEYBINDS };
    saveKeybinds();
    listeningAction = null;
    lastActionBarLayoutKey = '';
    renderKeybindList();
  });

  $('btnCopyRecovery')?.addEventListener('click', async () => {
    try {
      const code = exportRecoveryCode();
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(code);
      $('recoveryCodeInput').value = code;
      $('recoveryMsg').textContent = '✅ 已生成并复制账号口令！妥善保存可用于跨设备恢复 ELO 与 Bot 归属。';
    } catch (_) {
      $('recoveryMsg').textContent = '已填入下方输入框，请手动全选复制。';
    }
  });

  $('btnImportRecovery')?.addEventListener('click', () => {
    try {
      const profile = importRecoveryCode($('recoveryCodeInput').value);
      $('setPlayerName').value = profile.name;
      loadKeybinds();
      populateCharSelects();
      renderKeybindList();
      refreshAllPresetBars();
      syncPlayerBadge();
      $('recoveryMsg').textContent = '✅ 账号口令已恢复！下次进入联机大厅或排行榜自动同步数据。';
    } catch (err) {
      $('recoveryMsg').textContent = '❌ 恢复失败：' + (err?.message || err);
    }
  });

  $('setFpsSel')?.addEventListener('change', () => {
    if ($('fpsSel')) {
      $('fpsSel').value = $('setFpsSel').value;
      $('fpsSel').dispatchEvent(new Event('change'));
    }
  });
  $('setMuteBtn')?.addEventListener('click', () => {
    $('btnMute')?.click();
    syncSettingsControls();
  });
  $('setVolume')?.addEventListener('input', () => {
    if ($('volume')) {
      $('volume').value = $('setVolume').value;
      $('volume').dispatchEvent(new Event('input'));
    }
  });
  $('setComfortChk')?.addEventListener('change', () => {
    hooks.setComfortMode($('setComfortChk').checked);
  });
  $('setTargetHudChk')?.addEventListener('change', () => {
    hooks.setTargetHudEnabled?.($('setTargetHudChk').checked);
  });
  $('setInputMode')?.addEventListener('change', () => {
    hooks.setInputModePref?.($('setInputMode').value);
    syncMobileSettingsUI();
  });
  $('setPerfMode')?.addEventListener('change', () => {
    hooks.setPerfModePref?.($('setPerfMode').value);
  });
  $('btnEmptyFull')?.addEventListener('click', () => {
    hooks.toggleFullscreen?.();
    setTimeout(syncFullscreenButtons, 80);
  });
  $('btnSetFull')?.addEventListener('click', () => {
    hooks.toggleFullscreen?.();
    setTimeout(syncFullscreenButtons, 80);
  });
  $('setPcSniperMode')?.addEventListener('change', () => {
    hooks.setPcSniperMode?.($('setPcSniperMode').value);
  });
  $('setPcMortarMode')?.addEventListener('change', () => {
    hooks.setPcMortarMode?.($('setPcMortarMode').value);
  });
  $('setMobLockPitch')?.addEventListener('change', () => {
    hooks.setMobileCfg?.({ lockCamPitch: $('setMobLockPitch').checked });
    syncMobileSettingsUI();
  });
  $('setMobLockYaw')?.addEventListener('change', () => {
    hooks.setMobileCfg?.({ lockCamYaw: $('setMobLockYaw').checked });
    syncMobileSettingsUI();
  });
  $('setMobCamPreset')?.addEventListener('change', () => {
    hooks.setMobileCfg?.({ camPreset: $('setMobCamPreset').value });
    syncMobileSettingsUI();
  });
  $('setMobLayoutPreset')?.addEventListener('change', () => {
    const v = $('setMobLayoutPreset').value;
    hooks.setMobileCfg?.(v === 'custom' ? { layoutPreset: 'custom' } : { layoutPreset: v });
    syncMobileSettingsUI();
  });
  $('setMobJoyScale')?.addEventListener('input', () => {
    hooks.setMobileCfg?.({ joyScale: Number($('setMobJoyScale').value) / 100 });
    syncMobileSettingsUI();
  });
  $('setMobSkillScale')?.addEventListener('input', () => {
    hooks.setMobileCfg?.({ skillScale: Number($('setMobSkillScale').value) / 100 });
    syncMobileSettingsUI();
  });
  $('setMobAimPad')?.addEventListener('input', () => {
    hooks.setMobileCfg?.({ aimPadRadius: Number($('setMobAimPad').value) });
    syncMobileSettingsUI();
  });
  $('setMobDeadzone')?.addEventListener('input', () => {
    hooks.setMobileCfg?.({ dragDeadzone: Number($('setMobDeadzone').value) });
    syncMobileSettingsUI();
  });
  $('btnMobEditLayout')?.addEventListener('click', () => {
    hooks.openMobileLayoutEditor?.(() => syncMobileSettingsUI());
  });
  $('btnMobResetCfg')?.addEventListener('click', () => {
    hooks.resetMobileCfg?.();
    syncMobileSettingsUI();
  });

  $('btnInGameRoster')?.addEventListener('click', () => toggleInGameRoster());
  $('btnInGameStop')?.addEventListener('click', () => {
    if (hooks.isLivePlaying?.()) hooks.stopLiveMatch(true);
    else hooks.returnToHome();
  });
  $('btnReplayBackHome')?.addEventListener('click', () => hooks.returnToHome());

  $('btnEndReturnRoom')?.addEventListener('click', () => {
    hideMatchEndOverlay();
    hooks.returnToHome();
    openOnlineRoomPanel?.();
  });
  $('btnEndHome')?.addEventListener('click', () => {
    hideMatchEndOverlay();
    leaveCurrentOnlineRoom?.();
    hooks.returnToHome();
  });
  $('btnEndRematch')?.addEventListener('click', () => {
    if (bo3GapState) {
      if (bo3GapState.sent) return;
      bo3GapState.sent = true;
      renderBo3ButtonState();
      bo3GapState.onReadyNext?.();
      return;
    }
    hideMatchEndOverlay();
    hooks.rematch();
  });
  $('btnEndWatchReplay')?.addEventListener('click', () => {
    hideMatchEndOverlay();
    hooks.enterReplayMode();
  });
  $('btnEndDownloadReplay')?.addEventListener('click', () => hooks.downloadLastReplay());

  $('btnBpKeep')?.addEventListener('click', () => {
    document.querySelectorAll('#bpVoteView .bp-card').forEach((c) => c.classList.remove('selected'));
    sharedBpHandlers.onVote?.(-1);
    if (sharedBpHandlers.local && $('bpHintText')) $('bpHintText').textContent = '正在确认最终阵容…';
  });
  $('btnBpConfirmSwap')?.addEventListener('click', () => {
    sharedBpHandlers.onSwap?.({
      body: parseInt($('bpBody').value, 10),
      main: parseInt($('bpMain').value, 10),
      sub: parseInt($('bpSub').value, 10),
      move: parseInt($('bpMove').value, 10),
      def: parseInt($('bpDef').value, 10),
      ult: parseInt($('bpUlt').value, 10),
    });
    if ($('bpHintText')) $('bpHintText').textContent = '已提交换装配装，等待开战...';
  });

  const bpFieldFxMap = { bpMain: 'main', bpSub: 'sub', bpMove: 'move', bpDef: 'def', bpUlt: 'ult' };
  for (const id of ['bpBody', 'bpMain', 'bpSub', 'bpMove', 'bpDef', 'bpUlt']) {
    $(id)?.addEventListener('change', () => {
      const fxKind = bpFieldFxMap[id];
      updateBpLoadoutPreview(fxKind ? { kind: fxKind, val: parseInt($(id).value, 10) } : null);
    });
  }

  initSettingsPresetsUI();
  mountPresetBar({
    containerId: 'bpPresetBar',
    selectIds: { body: 'bpBody', main: 'bpMain', sub: 'bpSub', move: 'bpMove', def: 'bpDef', ult: 'bpUlt' },
    onApplied: () => updateBpLoadoutPreview(),
  });
  const savedDefCm = normalizeLoadout(loadPlayerState().defLoadout);
  for (const [k, id] of [['body', 'cmDefBody'], ['main', 'cmDefMain'], ['sub', 'cmDefSub'], ['move', 'cmDefMove'], ['def', 'cmDefDef'], ['ult', 'cmDefUlt']]) {
    if ($(id)) $(id).value = String(savedDefCm[k]);
  }
  mountPresetBar({
    containerId: 'cmPresetBar',
    selectIds: { body: 'cmBody', main: 'cmMain', sub: 'cmSub', move: 'cmMove', def: 'cmDef', ult: 'cmUlt' },
    onApplied: () => hooks.onCmLoadoutChanged?.('atk'),
  });
  mountPresetBar({
    containerId: 'cmDefPresetBar',
    selectIds: { body: 'cmDefBody', main: 'cmDefMain', sub: 'cmDefSub', move: 'cmDefMove', def: 'cmDefDef', ult: 'cmDefUlt' },
    onApplied: () => hooks.onCmLoadoutChanged?.('def'),
  });

  initLeaderboardUI(hooks);
  initLocalBenchUI();
}
