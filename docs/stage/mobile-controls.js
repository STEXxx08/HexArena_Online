// mobile-controls.js —— HexArena 移动端检测、荒野乱斗式轮盘/技能浮框、王者/LOL式指向头像选人与可视化布局自定义
// 与游戏玩法/房间模式完全解耦，仅通过统一回调向 stage.js 输出移动方向、瞄准方向与技能释放指令。

const INPUT_MODE_KEY = 'hexarena_input_mode_v1'; // 'auto' | 'touch' | 'desktop'
const PERF_MODE_KEY = 'hexarena_perf_mode_v1';   // 'auto' | 'low' | 'high'
const MOBILE_CFG_KEY = 'hexarena_mobile_cfg_v1';

export const MOBILE_CAM_PRESETS = Object.freeze({
  near: { label: '近', pitch: 0.64, dist: 15.2, ahead: 2.0 },
  mid:  { label: '中', pitch: 0.74, dist: 18.8, ahead: 1.8 },
  far:  { label: '远', pitch: 0.74, dist: 23.6, ahead: 1.8 },
});

export const DEFAULT_MOBILE_CFG = Object.freeze({
  camPreset: 'mid',      // 'near' | 'mid' | 'far'
  lockCamPitch: true,    // 是否锁定俯仰角（默认锁定）
  lockCamYaw: false,     // 是否锁定镜头水平方向（默认不锁定，可拖动右半屏空白处水平转动）
  layoutPreset: 'fan',   // 'fan' | 'grid' | 'wide' | 'custom'
  joyScale: 1.0,         // 0.75 ~ 1.35
  skillScale: 1.0,       // 0.75 ~ 1.35
  aimPadRadius: 78,      // 56 ~ 115 px（主/副武器与所有方向技能统一框量）
  dragDeadzone: 22,      // 14 ~ 36 px（防误触发死区）
  customPos: null,       // { [key]: { x: 0..1, y: 0..1, scale: 0.7..1.5 } }
});

// 预设技能集群坐标（相对右下角偏移 px，width/height 为基础按钮直径）
const SKILL_LAYOUT_PRESETS = {
  fan: {
    main:  { right: 16,  bottom: 16,  size: 72 },
    sub:   { right: 102, bottom: 18,  size: 56 },
    move:  { right: 170, bottom: 26,  size: 54 },
    skill: { right: 98,  bottom: 88,  size: 56 },
    def:   { right: 24,  bottom: 102, size: 54 },
    ult:   { right: 164, bottom: 98,  size: 62 },
  },
  grid: {
    main:  { right: 16,  bottom: 16,  size: 70 },
    sub:   { right: 98,  bottom: 16,  size: 58 },
    move:  { right: 168, bottom: 16,  size: 56 },
    def:   { right: 16,  bottom: 98,  size: 56 },
    skill: { right: 98,  bottom: 98,  size: 58 },
    ult:   { right: 168, bottom: 96,  size: 62 },
  },
  wide: {
    main:  { right: 18,  bottom: 18,  size: 76 },
    sub:   { right: 112, bottom: 18,  size: 60 },
    move:  { right: 188, bottom: 28,  size: 58 },
    skill: { right: 108, bottom: 98,  size: 60 },
    def:   { right: 26,  bottom: 112, size: 58 },
    ult:   { right: 182, bottom: 108, size: 66 },
  },
};

const MAIN_ICONS = [
  '<circle cx="12" cy="12" r="5" fill="currentColor" opacity="0.25"/><circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  '<circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/>',
  '<path d="M5 19L19 5M14 5h5v5M7 13l4 4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>',
  '<path d="M12 4v16M4 12h16" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
];
const MAIN_NAMES = ['能量弹', '狙击', '利刃', '治疗'];
const MAIN_CDS = [18, 50, 36, 50];

const SKILL_ICONS = [
  '<path d="M13 2L4 14h7l-1 8 9-12h-7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  '<path d="M4 15l8-8 3 3-8 8H4v-3zM12 15l8-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  '<path d="M4 20L20 4M15 4h5v5M4 12c3-5 7-7 12-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  '<polygon points="12,3 21,12 12,21 3,12" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>',
];
const SKILL_NAMES = ['过载', '双重', '强力击', '陷阱'];
const SKILL_CDS = [240, 200, 160, 200];

const MOVE_ICONS = [
  '<path d="M4 12h11M12 7l5 5-5 5M4 7h4M4 17h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  '<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M4 20L20 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  '<path d="M4 17l6-10 4 6 6-8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>',
];
const MOVE_NAMES = ['冲刺', '隐匿', '疾行'];
const MOVE_CDS = [240, 420, 420];

const DEF_ICONS = [
  '<path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" fill="none" stroke="currentColor" stroke-width="2"/>',
  '<path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" fill="currentColor" opacity="0.24" stroke="currentColor" stroke-width="1.8"/><path d="M12 8v8M8 12h8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  '<path d="M12 20V9M12 13c-4 0-6-2.5-6-6 3.5 0 6 2 6 6zM12 11c4 0 6-2.5 6-6-3.5 0-6 2-6 6z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>',
];
const DEF_NAMES = ['偏转', '护盾', '生长'];
const DEF_CDS = [320, 480, 600];

const ULT_ICONS = [
  '<path d="M3 12h18M5 8l14 8M5 16L19 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="3" fill="currentColor"/>',
  '<circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 9l6 6M15 9l-6 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  '<path d="M12 3c-4 0-7 3-7 7v9l3-2 2 2 2-2 2 2 2-2 3 2v-9c0-4-3-7-7-7z" fill="none" stroke="currentColor" stroke-width="1.9"/><circle cx="9.5" cy="10.5" r="1.2" fill="currentColor"/><circle cx="14.5" cy="10.5" r="1.2" fill="currentColor"/>',
  '<path d="M12 3l2.4 5.2L20 9l-4 3.9 1 5.6-5-2.7-5 2.7 1-5.6L4 9l5.6-.8L12 3z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>',
];
const ULT_NAMES = ['激光', '死宣', '鬼魅', '祝福'];

const BODY_RADII = [1500, 1000, 600]; // 大/中/小体型碰撞半径（内部单位）
const HOLD_TARGET_MS = 140;
const HOLD_SNIPER_MS = 230;
const JOY_BASE_RADIUS = 46;

function clampNum(v, lo, hi, fb) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
}

export function detectMobileDevice() {
  if (typeof window === 'undefined') return false;
  const coarseNoHover = window.matchMedia?.('(pointer: coarse) and (hover: none)')?.matches;
  const anyCoarse = window.matchMedia?.('(pointer: coarse)')?.matches;
  const touchPts = navigator.maxTouchPoints || 0;
  const minDim = Math.min(window.innerWidth || 9999, window.innerHeight || 9999);
  const uaMobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|MQQBrowser/i.test(navigator.userAgent || '');
  if (coarseNoHover) return true;
  if (touchPts > 0 && (uaMobile || (anyCoarse && minDim <= 920))) return true;
  return false;
}

export function loadInputModePref() {
  try {
    const v = localStorage.getItem(INPUT_MODE_KEY);
    if (v === 'auto' || v === 'touch' || v === 'desktop') return v;
  } catch (_) {}
  return 'auto';
}

export function saveInputModePref(mode) {
  const v = (mode === 'touch' || mode === 'desktop') ? mode : 'auto';
  try { localStorage.setItem(INPUT_MODE_KEY, v); } catch (_) {}
  return v;
}

export function loadPerfModePref() {
  try {
    const v = localStorage.getItem(PERF_MODE_KEY);
    if (v === 'auto' || v === 'low' || v === 'high') return v;
  } catch (_) {}
  return 'auto';
}

export function savePerfModePref(mode) {
  const v = (mode === 'low' || mode === 'high') ? mode : 'auto';
  try { localStorage.setItem(PERF_MODE_KEY, v); } catch (_) {}
  return v;
}

export function normalizeMobileCfg(raw = {}) {
  const camPreset = Object.hasOwn(MOBILE_CAM_PRESETS, raw?.camPreset) ? raw.camPreset : DEFAULT_MOBILE_CFG.camPreset;
  const lockCamPitch = raw?.lockCamPitch === undefined ? DEFAULT_MOBILE_CFG.lockCamPitch : Boolean(raw.lockCamPitch);
  const lockCamYaw = raw?.lockCamYaw === undefined ? DEFAULT_MOBILE_CFG.lockCamYaw : Boolean(raw.lockCamYaw);
  const layoutPreset = ['fan', 'grid', 'wide', 'custom'].includes(raw?.layoutPreset) ? raw.layoutPreset : DEFAULT_MOBILE_CFG.layoutPreset;
  const customPos = (raw?.customPos && typeof raw.customPos === 'object') ? raw.customPos : null;
  return {
    camPreset,
    lockCamPitch,
    lockCamYaw,
    layoutPreset,
    joyScale: clampNum(raw?.joyScale, 0.75, 1.35, DEFAULT_MOBILE_CFG.joyScale),
    skillScale: clampNum(raw?.skillScale, 0.75, 1.35, DEFAULT_MOBILE_CFG.skillScale),
    aimPadRadius: Math.round(clampNum(raw?.aimPadRadius, 56, 115, DEFAULT_MOBILE_CFG.aimPadRadius)),
    dragDeadzone: Math.round(clampNum(raw?.dragDeadzone, 14, 36, DEFAULT_MOBILE_CFG.dragDeadzone)),
    customPos,
  };
}

export function loadMobileCfg() {
  try {
    const txt = localStorage.getItem(MOBILE_CFG_KEY);
    if (txt) return normalizeMobileCfg(JSON.parse(txt));
  } catch (_) {}
  return { ...DEFAULT_MOBILE_CFG };
}

export function saveMobileCfg(patch) {
  const cur = loadMobileCfg();
  const next = normalizeMobileCfg({ ...cur, ...patch });
  try { localStorage.setItem(MOBILE_CFG_KEY, JSON.stringify(next)); } catch (_) {}
  return next;
}

export function resolveTouchMode(pref = loadInputModePref()) {
  if (pref === 'touch') return true;
  if (pref === 'desktop') return false;
  return detectMobileDevice();
}

export function resolveLowPerfMode(pref = loadPerfModePref()) {
  if (pref === 'low') return true;
  if (pref === 'high') return false;
  return detectMobileDevice();
}

export function requestMobileFullscreen(wantLandscape = false) {
  const docEl = document.documentElement;
  const req = docEl?.requestFullscreen || docEl?.webkitRequestFullscreen;
  if (!document.fullscreenElement && !document.webkitFullscreenElement && typeof req === 'function') {
    try {
      const p = req.call(docEl);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {}
  }
  if (wantLandscape) {
    try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch (_) {}
  }
}

export function toggleMobileFullscreen() {
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    try { exit?.call(document)?.catch?.(() => {}); } catch (_) {}
  } else {
    requestMobileFullscreen(false);
  }
}

export function isFullscreenActive() {
  return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
}

/**
 * 绑定支持多点触控并行的按钮点击（左手按住移动轮盘时，右手点 UI 按钮仍可即时响应）
 */
export function bindMultiTouchTap(el, handler) {
  if (!el || typeof handler !== 'function') return;
  let activePid = -1;
  let lastHandled = 0;
  el.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    activePid = e.pointerId;
  });
  el.addEventListener('pointerup', (e) => {
    e.stopPropagation();
    if (e.pointerId !== activePid) return;
    activePid = -1;
    lastHandled = performance.now();
    e.preventDefault();
    handler(e);
  });
  el.addEventListener('pointercancel', (e) => {
    if (e.pointerId === activePid) activePid = -1;
  });
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (performance.now() - lastHandled < 400) return;
    handler(e);
  });
}

/**
 * 依据当前角色配装，返回 6 个技能按钮的移动端触控交互与**真实规则预览几何**描述符：
 *  - previewShape: 'line' | 'sector' | 'ground' | 'enemy' | 'ally'
 *  - range / width / angleDeg 严格对齐 dev/RULES.md
 */
export function getMobileSkillSpec(slotKey, pl, unit) {
  if (!pl) return null;
  const bodyRad = BODY_RADII[pl.body] ?? 1000;

  const buildWeaponSpec = (key, kind, w, isSub) => {
    const cdMul = isSub ? 2 : 1;
    if (w === 3) {
      return {
        key, kind, gesture: 'ally', previewShape: 'ally',
        maxDist: 40000, color: 0x34d399, name: MAIN_NAMES[w], icon: MAIN_ICONS[w], maxCd: MAIN_CDS[w] * cdMul,
      };
    }
    if (w === 2) {
      // 刀：前方 6000（60格）150° 扇形（从角色外缘起算）
      return {
        key, kind, gesture: 'dir', previewShape: 'sector',
        range: bodyRad + 6000, angleDeg: 150, color: isSub ? 0x7dd3fc : 0x38bdf8,
        name: MAIN_NAMES[w], icon: MAIN_ICONS[w], maxCd: MAIN_CDS[w] * cdMul,
      };
    }
    if (w === 1) {
      // 狙击：蓄力射程 48000 -> 80000，弹道宽 800（半径 400）
      const charging = isSub
        ? unit?.windup_kind === 4
        : (unit?.windup_kind === 3 || unit?.windup_kind === 9);
      let liveRange = 80000;
      if (charging && unit) {
        if (unit.windup_kind === 3 || unit.windup_kind === 4) {
          const k = Math.max(0, Math.min(8, (16 - (unit.windup_t || 0)) - 8));
          liveRange = 48000 + 4000 * k;
        }
      }
      return {
        key, kind, gesture: 'dir', previewShape: 'line',
        range: liveRange, maxRange: 80000, width: 800,
        isSniper: true, sniperCharging: charging,
        color: 0xf87171,
        name: charging ? (unit?.windup_kind === 9 ? '二枪发射' : '击发') : MAIN_NAMES[w],
        icon: MAIN_ICONS[w], maxCd: MAIN_CDS[w] * cdMul,
      };
    }
    // 能量弹：射程 50000，弹道半径 500（总宽 1000）
    return {
      key, kind, gesture: 'dir', previewShape: 'line',
      range: 50000, width: 1000, color: isSub ? 0x7dd3fc : 0x38bdf8,
      name: MAIN_NAMES[w], icon: MAIN_ICONS[w], maxCd: MAIN_CDS[w] * cdMul,
    };
  };

  if (slotKey === 'main') return buildWeaponSpec('main', 2, pl.main ?? 0, false);
  if (slotKey === 'sub') return buildWeaponSpec('sub', 3, pl.sub ?? 0, true);

  if (slotKey === 'skill') {
    const m = pl.main ?? 0;
    if (m === 3) {
      return {
        key: 'skill', kind: 4, gesture: 'ground', previewShape: 'ground',
        maxDist: 60000, blastRadius: 3200, color: 0xa855f7,
        name: SKILL_NAMES[m], icon: SKILL_ICONS[m], maxCd: SKILL_CDS[m],
      };
    }
    return { key: 'skill', kind: 4, gesture: 'instant', color: 0xf59e0b, name: SKILL_NAMES[m], icon: SKILL_ICONS[m], maxCd: SKILL_CDS[m] };
  }
  if (slotKey === 'move') {
    const mv = pl.move ?? 0;
    if (mv === 0) {
      // 冲刺：精确位移 6000（60 格）
      return {
        key: 'move', kind: 5, gesture: 'dir', previewShape: 'line',
        range: 6000, width: 1400, showEndDot: true, color: 0x38bdf8,
        name: MOVE_NAMES[mv], icon: MOVE_ICONS[mv], maxCd: MOVE_CDS[mv],
      };
    }
    return { key: 'move', kind: 5, gesture: 'instant', color: 0x38bdf8, name: MOVE_NAMES[mv], icon: MOVE_ICONS[mv], maxCd: MOVE_CDS[mv] };
  }
  if (slotKey === 'def') {
    const df = pl.def ?? 0;
    if (df === 0) {
      // 偏转力场：正面 150° 防护扇形
      return {
        key: 'def', kind: 6, gesture: 'dir', previewShape: 'sector',
        range: bodyRad + 2600, angleDeg: 150, color: 0x38bdf8,
        name: DEF_NAMES[df], icon: DEF_ICONS[df], maxCd: DEF_CDS[df],
      };
    }
    if (df === 1) {
      return { key: 'def', kind: 6, gesture: 'ally', previewShape: 'ally', maxDist: 16000, color: 0x38bdf8, name: DEF_NAMES[df], icon: DEF_ICONS[df], maxCd: DEF_CDS[df] };
    }
    return { key: 'def', kind: 6, gesture: 'instant', color: 0x4ade80, name: DEF_NAMES[df], icon: DEF_ICONS[df], maxCd: DEF_CDS[df] };
  }
  if (slotKey === 'ult') {
    const ul = pl.ult ?? 0;
    if (ul === 0) {
      const charging = unit?.windup_kind === 6;
      const firing = (unit?.laser_t || 0) > 0;
      // 致命激光：长 140000，总宽 8000（半宽 4000）
      return {
        key: 'ult', kind: charging ? 8 : 7, gesture: 'dir', previewShape: 'line',
        isUlt: true, isLaserCancel: charging, isLaserFiring: firing,
        range: 140000, width: 8000, hideRangeRing: true,
        color: 0xfacc15,
        name: charging ? '取消激光' : (firing ? '发射中' : ULT_NAMES[ul]),
        icon: ULT_ICONS[ul], maxCd: 100,
      };
    }
    if (ul === 1) {
      return { key: 'ult', kind: 7, gesture: 'enemy', previewShape: 'enemy', isUlt: true, maxDist: 80000, color: 0xc026d3, name: ULT_NAMES[ul], icon: ULT_ICONS[ul], maxCd: 100 };
    }
    if (ul === 2) {
      return { key: 'ult', kind: 7, gesture: 'enemy', previewShape: 'enemy', isUlt: true, maxDist: 60000, color: 0xf43f5e, name: ULT_NAMES[ul], icon: ULT_ICONS[ul], maxCd: 100 };
    }
    return { key: 'ult', kind: 7, gesture: 'ally', previewShape: 'ally', isUlt: true, maxDist: 60000, color: 0xfacc15, name: ULT_NAMES[ul], icon: ULT_ICONS[ul], maxCd: 100 };
  }
  return null;
}

/**
 * 判断某技能按钮在当前角色状态下是否被“硬性禁用”
 */
export function getMobileLockoutState(pl, u) {
  if (!pl || !u) {
    return { statusText: '', statusTone: '', laserSteer: false, cancelAction: null, lockedKeys: new Set(['main', 'sub', 'skill', 'move', 'def', 'ult']) };
  }
  const all = new Set(['main', 'sub', 'skill', 'move', 'def', 'ult']);
  const fl = u.flags || 0;
  if (!u.alive) {
    return { statusText: '阵亡等待复活', statusTone: 'warn', laserSteer: false, cancelAction: null, lockedKeys: all };
  }
  if ((fl & 1) !== 0) {
    return { statusText: '⚡ 被眩晕 · 无法操作', statusTone: 'warn', laserSteer: false, cancelAction: null, lockedKeys: all };
  }
  if ((fl & 8) !== 0) {
    return { statusText: '💨 冲刺位移中', statusTone: '', laserSteer: false, cancelAction: null, lockedKeys: all };
  }
  if ((u.laser_t || 0) > 0) {
    return { statusText: '☀ 激光发射中 · 左摇杆微调方向', statusTone: 'gold', laserSteer: true, cancelAction: null, lockedKeys: all };
  }
  if (u.windup_kind === 6) {
    const locked = new Set(['main', 'sub', 'skill', 'move', 'def']);
    return { statusText: '☀ 激光蓄力 · 左摇杆微调 / 点取消撤回', statusTone: 'gold', laserSteer: true, cancelAction: 'laser', lockedKeys: locked };
  }
  if (u.windup_kind === 3 || u.windup_kind === 4) {
    const activeKey = u.windup_kind === 3 ? 'main' : 'sub';
    const locked = new Set([...all].filter((k) => k !== activeKey));
    const inWin = (u.windup_t || 0) <= 8;
    return {
      statusText: inWin ? '🎯 狙击就绪 · 点按立刻发射 / 按住微调' : '🎯 狙击准备中 · 站定瞄准 / 可取消',
      statusTone: inWin ? 'gold' : '',
      laserSteer: false,
      cancelAction: 'sniper',
      lockedKeys: locked,
    };
  }
  if (u.windup_kind === 9) {
    const locked = new Set(['sub', 'skill', 'move', 'def', 'ult']);
    const inWin = (u.windup_t || 0) <= 2;
    return {
      statusText: inWin ? '🎯 双重第二枪 · 点按即发' : '🎯 双重第二枪瞄准中',
      statusTone: 'gold',
      laserSteer: false,
      cancelAction: 'sniper',
      lockedKeys: locked,
    };
  }
  if ((u.windup_t || 0) > 0) {
    const allowKey = u.windup_kind === 1 ? 'main' : (u.windup_kind === 2 ? 'sub' : '');
    const locked = new Set([...all].filter((k) => k !== allowKey));
    const labels = { 1: '利刃前摇', 2: '副刀前摇', 5: '陷阱布置中', 7: '死亡宣告锁定中', 8: '鬼魅闪现准备中' };
    return { statusText: labels[u.windup_kind] || '技能前摇中', statusTone: '', laserSteer: false, cancelAction: null, lockedKeys: locked };
  }
  if ((u.recovery_t || 0) > 0) {
    return { statusText: '技能后摇中', statusTone: '', laserSteer: false, cancelAction: null, lockedKeys: all };
  }
  return { statusText: '', statusTone: '', laserSteer: false, cancelAction: null, lockedKeys: new Set() };
}

export class MobileControlsController {
  constructor(hooks) {
    this.hooks = hooks;
    this.cfg = loadMobileCfg();
    this.root = document.getElementById('mobileHud');
    this.joyZone = document.getElementById('mJoyZone');
    this.joyBase = document.getElementById('mJoyBase');
    this.joyKnob = document.getElementById('mJoyKnob');
    this.joyLabel = document.getElementById('mJoyLabel');
    this.skillCluster = document.getElementById('mSkillCluster');
    this.cancelZone = document.getElementById('mCancelZone');
    this.activeCancelBtn = document.getElementById('mActiveCancelBtn');
    this.aimRing = document.getElementById('mAimPad');
    this.aimKnob = document.getElementById('mAimKnob');
    this.portraitRing = document.getElementById('mPortraitPicker');
    this.orientBanner = document.getElementById('mOrientBanner');
    this.vitalsBar = document.getElementById('mVitalsBar');
    this.statusPill = document.getElementById('mStatusPill');
    this.camCycleBtn = document.getElementById('btnMobCam');

    this.moveState = { active: false, pointerId: -1, originX: 0, originY: 0, dx: 0, dy: 0, moving: false, moveDir: 0 };
    this.camDrag = { active: false, pointerId: -1, lastX: 0, lastY: 0 };
    this.skillDrag = null;
    this.preview = null;
    this.btnMap = new Map();
    this.lastLayoutKey = '';
    this.orientDismissed = false;
    this.enabled = false;
    this.lastPortraitKey = '';
    this.laserSteerMode = false;
    this.currentLockout = getMobileLockoutState(null, null);
    this.pendingSniperEarly = null;
    // 狙击站定防误取消：拖动/起蓄狙击时临时屏蔽左摇杆移动，松手射击结束后自动恢复移动
    this.sniperMoveLockUntil = 0;
    this.sniperWindupActive = false;

    this._bindEvents();
    this.applyConfig(this.cfg);
  }

  getConfig() {
    return this.cfg;
  }

  applyConfig(nextCfg) {
    this.cfg = normalizeMobileCfg(nextCfg || this.cfg);
    // 更新相机切换按钮标签
    if (this.camCycleBtn) {
      const p = MOBILE_CAM_PRESETS[this.cfg.camPreset] || MOBILE_CAM_PRESETS.mid;
      this.camCycleBtn.textContent = `👁 ${p.label}`;
    }
    // 更新瞄准浮框圆盘大小（主副武器与所有方向技能统一框量！）
    if (this.aimRing) {
      const d = this.cfg.aimPadRadius * 2;
      this.aimRing.style.width = `${d}px`;
      this.aimRing.style.height = `${d}px`;
    }
    // 更新移动轮盘缩放与自定义位置
    if (this.joyBase) {
      const customJoy = this.cfg.layoutPreset === 'custom' ? this.cfg.customPos?.joy : null;
      const sc = customJoy?.scale ?? this.cfg.joyScale;
      this.joyBase.style.setProperty('--joy-scale', String(sc));
      if (customJoy && !this.moveState.active && this.joyZone) {
        const zr = this.joyZone.getBoundingClientRect();
        if (zr.width > 0) {
          this.joyBase.style.left = `${customJoy.x * window.innerWidth - zr.left}px`;
          this.joyBase.style.top = `${customJoy.y * window.innerHeight - zr.top}px`;
        }
      } else if (!this.moveState.active) {
        this.joyBase.style.left = '';
        this.joyBase.style.top = '';
      }
    }
    // 更新取消圆框自定义位置
    if (this.cancelZone) {
      const cPos = this.cfg.layoutPreset === 'custom' ? this.cfg.customPos?.cancel : null;
      if (cPos) {
        this.cancelZone.style.left = `${(cPos.x * 100).toFixed(2)}%`;
        this.cancelZone.style.top = `${(cPos.y * 100).toFixed(2)}%`;
        this.cancelZone.style.right = 'auto';
        this.cancelZone.style.transform = `translate(-50%, -50%) scale(${cPos.scale || 1})`;
      } else {
        this.cancelZone.style.left = '';
        this.cancelZone.style.top = '';
        this.cancelZone.style.right = '';
        this.cancelZone.style.transform = '';
      }
    }
    this._applySkillButtonsLayout();
  }

  _applySkillButtonsLayout() {
    if (!this.skillCluster) return;
    const isCustom = this.cfg.layoutPreset === 'custom' && this.cfg.customPos;
    const preset = SKILL_LAYOUT_PRESETS[this.cfg.layoutPreset] || SKILL_LAYOUT_PRESETS.fan;
    const sc = this.cfg.skillScale;
    this.skillCluster.classList.toggle('custom-layout', Boolean(isCustom));
    for (const [k, ui] of this.btnMap.entries()) {
      const el = ui.el;
      const base = preset[k] || SKILL_LAYOUT_PRESETS.fan[k];
      if (isCustom && this.cfg.customPos[k]) {
        const cp = this.cfg.customPos[k];
        const sz = Math.round(base.size * (cp.scale || 1) * sc);
        el.style.position = 'fixed';
        el.style.left = `${(cp.x * 100).toFixed(2)}%`;
        el.style.top = `${(cp.y * 100).toFixed(2)}%`;
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        el.style.width = `${sz}px`;
        el.style.height = `${sz}px`;
        el.style.transform = 'translate(-50%, -50%)';
      } else {
        el.style.position = 'absolute';
        el.style.left = '';
        el.style.top = '';
        el.style.right = `${Math.round(base.right * sc)}px`;
        el.style.bottom = `${Math.round(base.bottom * sc)}px`;
        el.style.width = `${Math.round(base.size * sc)}px`;
        el.style.height = `${Math.round(base.size * sc)}px`;
        el.style.transform = '';
      }
    }
  }

  _bindEvents() {
    if (!this.root) return;
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());

    // 1) 左侧轮盘：常规控制移动；激光准备/发射期无缝接管激光微调转向
    if (this.joyZone) {
      this.joyZone.addEventListener('pointerdown', (e) => {
        if (!this.enabled || !this.hooks.isPlayableLive()) return;
        if (this.moveState.active) return;
        e.preventDefault();
        try { this.joyZone.setPointerCapture(e.pointerId); } catch (_) {}
        const rect = this.joyZone.getBoundingClientRect();
        const pad = 54;
        const ox = Math.max(rect.left + pad, Math.min(rect.right - pad, e.clientX));
        const oy = Math.max(rect.top + pad, Math.min(rect.bottom - pad, e.clientY));
        this.moveState.active = true;
        this.moveState.pointerId = e.pointerId;
        this.moveState.originX = ox;
        this.moveState.originY = oy;
        if (this.joyBase) {
          this.joyBase.style.left = `${ox - rect.left}px`;
          this.joyBase.style.top = `${oy - rect.top}px`;
          this.joyBase.classList.add('active');
        }
        this._updateMoveStick(e.clientX, e.clientY);
      });

      const onMoveStick = (e) => {
        if (!this.moveState.active || e.pointerId !== this.moveState.pointerId) return;
        e.preventDefault();
        this._updateMoveStick(e.clientX, e.clientY);
      };
      const onEndStick = (e) => {
        if (!this.moveState.active || e.pointerId !== this.moveState.pointerId) return;
        e.preventDefault();
        this.resetMoveStick();
      };
      this.joyZone.addEventListener('pointermove', onMoveStick);
      this.joyZone.addEventListener('pointerup', onEndStick);
      this.joyZone.addEventListener('pointercancel', onEndStick);
    }

    // 2) 全局指针移动/抬起处理右侧技能拖动、指向头像滑动与右半屏空白视角转动
    const glCanvas = document.getElementById('gl');
    if (glCanvas) {
      glCanvas.addEventListener('pointerdown', (e) => {
        if (!this.enabled || (this.cfg.lockCamYaw && this.cfg.lockCamPitch) || !this.hooks.isPlayableLive()) return;
        if (this.camDrag.active) return;
        if (e.pointerId === this.moveState.pointerId || e.pointerId === this.skillDrag?.pointerId) return;
        if (e.clientX < window.innerWidth * 0.45) return; // 仅右半屏空白处触发视角转动
        e.preventDefault();
        this.camDrag.active = true;
        this.camDrag.pointerId = e.pointerId;
        this.camDrag.lastX = e.clientX;
        this.camDrag.lastY = e.clientY;
      });
    }

    window.addEventListener('pointermove', (e) => {
      if (this.camDrag.active && e.pointerId === this.camDrag.pointerId) {
        e.preventDefault();
        const dx = e.clientX - this.camDrag.lastX;
        const dy = e.clientY - this.camDrag.lastY;
        this.camDrag.lastX = e.clientX;
        this.camDrag.lastY = e.clientY;
        const dYaw = this.cfg.lockCamYaw ? 0 : dx * 0.0055;
        const dPitch = this.cfg.lockCamPitch ? 0 : dy * 0.0042;
        if (Math.abs(dYaw) > 0.0005 || Math.abs(dPitch) > 0.0005) {
          this.hooks.onRotateCam?.(dYaw, dPitch);
        }
        return;
      }
      if (!this.skillDrag || e.pointerId !== this.skillDrag.pointerId) return;
      e.preventDefault();
      this._updateSkillDrag(e.clientX, e.clientY);
    }, { passive: false });

    const finishSkill = (e, abort = false) => {
      if (this.camDrag.active && e.pointerId === this.camDrag.pointerId) {
        this.camDrag.active = false;
        this.camDrag.pointerId = -1;
        return;
      }
      if (!this.skillDrag || e.pointerId !== this.skillDrag.pointerId) return;
      e.preventDefault();
      this._endSkillDrag(abort);
    };
    window.addEventListener('pointerup', (e) => finishSkill(e, false), { passive: false });
    window.addEventListener('pointercancel', (e) => finishSkill(e, true), { passive: false });

    // 3) 蓄力/准备期圆形取消按钮
    this.activeCancelBtn?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.enabled || !this.hooks.isPlayableLive()) return;
      this.pendingSniperEarly = null;
      this.sniperMoveLockUntil = 0;
      if (this.currentLockout.cancelAction === 'laser') {
        this.hooks.onCastInstant({ kind: 8 });
      } else if (this.currentLockout.cancelAction === 'sniper') {
        this.hooks.onCancelSniper?.();
      }
    });

    // 4) 局内快捷操作按钮（使用多点触控绑定，按住左轮盘移动时也可直接点按！）
    bindMultiTouchTap(this.camCycleBtn, () => {
      const order = ['near', 'mid', 'far'];
      const next = order[(order.indexOf(this.cfg.camPreset) + 1) % order.length];
      this.applyConfig(saveMobileCfg({ camPreset: next }));
      this.hooks.onMobileCfgChanged?.(this.cfg);
    });
    bindMultiTouchTap(document.getElementById('btnMobFull'), () => toggleMobileFullscreen());
    bindMultiTouchTap(document.getElementById('btnMobRoster'), () => this.hooks.onToggleRoster?.());
    bindMultiTouchTap(document.getElementById('btnMobSettings'), () => this.hooks.onOpenSettings?.());
    bindMultiTouchTap(document.getElementById('btnMobStop'), () => this.hooks.onStopMatch?.());

    // 5) 竖屏建议横屏引导条
    bindMultiTouchTap(document.getElementById('btnMobLandscape'), () => {
      requestMobileFullscreen(true);
      this.updateOrientationBanner();
    });
    bindMultiTouchTap(document.getElementById('btnMobOrientDismiss'), () => {
      this.orientDismissed = true;
      this.updateOrientationBanner();
    });

    window.addEventListener('resize', () => {
      this.updateOrientationBanner();
      this.applyConfig(this.cfg);
    });
    window.addEventListener('orientationchange', () => setTimeout(() => {
      this.updateOrientationBanner();
      this.applyConfig(this.cfg);
    }, 120));
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (!this.enabled) this.resetAll();
    else this.applyConfig(this.cfg);
    this.updateOrientationBanner();
  }

  updateOrientationBanner() {
    if (!this.orientBanner) return;
    const isPortrait = window.innerHeight > window.innerWidth * 1.05;
    const show = this.enabled && this.hooks.isPlayableLive() && isPortrait && !this.orientDismissed;
    this.orientBanner.classList.toggle('on', show);
  }

  resetMoveStick() {
    const wasMoving = this.moveState.moving;
    this.moveState.active = false;
    this.moveState.pointerId = -1;
    this.moveState.dx = 0;
    this.moveState.dy = 0;
    this.moveState.moving = false;
    if (this.joyBase) {
      this.joyBase.classList.remove('active');
      this.applyConfig(this.cfg);
    }
    if (this.joyKnob) {
      this.joyKnob.style.transform = 'translate(-50%, -50%)';
    }
    if (wasMoving) this.hooks.onMoveChange?.();
  }

  resetSkillDrag() {
    if (this.skillDrag?.holdTimer) clearTimeout(this.skillDrag.holdTimer);
    if (this.skillDrag?.btnEl) this.skillDrag.btnEl.classList.remove('pressed');
    this.skillDrag = null;
    this.preview = null;
    this.lastPortraitKey = '';
    this.cancelZone?.classList.remove('on', 'hot');
    this.aimRing?.classList.remove('on', 'cancel');
    this.portraitRing?.classList.remove('on');
  }

  resetAll() {
    this.pendingSniperEarly = null;
    this.laserSteerMode = false;
    this.sniperMoveLockUntil = 0;
    this.sniperWindupActive = false;
    this.camDrag.active = false;
    this.camDrag.pointerId = -1;
    this.joyBase?.classList.remove('laser-steer');
    this.activeCancelBtn?.classList.remove('on');
    if (this.statusPill) this.statusPill.classList.remove('on', 'warn', 'gold');
    this.resetMoveStick();
    this.resetSkillDrag();
  }

  _isSniperMovementSuppressed() {
    if (this.skillDrag?.spec?.isSniper && this.skillDrag.sniperStarted) return true;
    if (this.sniperWindupActive) return true;
    if (performance.now() < this.sniperMoveLockUntil) return true;
    return false;
  }

  getMoveInput() {
    if (this.laserSteerMode || this._isSniperMovementSuppressed()) {
      return { moving: false, moveDir: 0 };
    }
    if (this.moveState.moving && !this.cfg.lockCamYaw) {
      const dist = Math.hypot(this.moveState.dx, this.moveState.dy);
      if (dist > 1e-4) {
        this.moveState.moveDir = this.hooks.screenVecToWorldMdeg(this.moveState.dx / dist, this.moveState.dy / dist);
      }
    }
    return { moving: this.moveState.moving, moveDir: this.moveState.moveDir };
  }

  getPreviewState() {
    return this.preview;
  }

  _updateMoveStick(clientX, clientY) {
    const dx = clientX - this.moveState.originX;
    const dy = clientY - this.moveState.originY;
    const dist = Math.hypot(dx, dy);
    const maxR = JOY_BASE_RADIUS * (this.cfg.joyScale || 1);
    const clamped = Math.min(dist, maxR);
    const nx = dist > 1e-4 ? dx / dist : 0;
    const ny = dist > 1e-4 ? dy / dist : 0;
    this.moveState.dx = nx * clamped;
    this.moveState.dy = ny * clamped;
    if (this.joyKnob) {
      this.joyKnob.style.transform = `translate(calc(-50% + ${this.moveState.dx.toFixed(1)}px), calc(-50% + ${this.moveState.dy.toFixed(1)}px))`;
    }
    if (dist < 10) {
      if (this.moveState.moving) {
        this.moveState.moving = false;
        this.hooks.onMoveChange?.();
      }
      return;
    }
    const dir = this.hooks.screenVecToWorldMdeg(nx, ny);
    if (this.laserSteerMode) {
      if (this.moveState.moving) {
        this.moveState.moving = false;
        this.hooks.onMoveChange?.();
      }
      this.hooks.onLiveAimUpdate?.(dir);
      return;
    }
    this.moveState.moving = true;
    this.moveState.moveDir = dir;
    if (!this._isSniperMovementSuppressed()) {
      this.hooks.onMoveChange?.();
    }
  }

  _buildSkillButtons(pl, unit) {
    if (!this.skillCluster || !pl) return;
    const keys = ['main', 'sub', 'skill', 'move', 'def', 'ult'];
    this.skillCluster.innerHTML = '';
    this.btnMap.clear();
    for (const k of keys) {
      const spec = getMobileSkillSpec(k, pl, unit);
      if (!spec) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `m-skill-btn m-pos-${k}${spec.isUlt ? ' ult' : ''}`;
      btn.dataset.slotKey = k;
      btn.innerHTML =
        `<svg viewBox="0 0 24 24">${spec.icon}</svg>` +
        `<span class="m-sname">${spec.name}</span>` +
        `<div class="m-cd-mask"></div>` +
        `<div class="m-cd-num"></div>` +
        `<span class="m-lock-ico">⊘</span>`;
      btn.addEventListener('pointerdown', (e) => this._onSkillPointerDown(e, k, btn));
      this.skillCluster.appendChild(btn);
      this.btnMap.set(k, {
        el: btn,
        nameEl: btn.querySelector('.m-sname'),
        maskEl: btn.querySelector('.m-cd-mask'),
        numEl: btn.querySelector('.m-cd-num'),
      });
    }
    this._applySkillButtonsLayout();
  }

  _startSniperChargeFromDrag(drag) {
    if (drag.sniperStarted) return;
    const ctx = this.hooks.getLiveContext();
    const me = ctx?.me;
    if (!me || !me.alive) return;
    const alreadyCharging = (drag.spec.kind === 2 && (me.windup_kind === 3 || me.windup_kind === 9))
      || (drag.spec.kind === 3 && me.windup_kind === 4);
    const deadzone = this.cfg.dragDeadzone;
    const mdeg = drag.dist >= deadzone
      ? this.hooks.screenVecToWorldMdeg(drag.dx / drag.dist, drag.dy / drag.dist)
      : this.hooks.getAutoAimMdeg(drag.spec);
    drag.sniperStarted = true;
    // 先立住站定锁并立即同步停止移动，确保边跑边拉狙不会触发移动取消！
    this.sniperMoveLockUntil = performance.now() + 260;
    if (this.pendingSniperEarly?.kind === drag.spec.kind) {
      this.pendingSniperEarly = null;
    }
    this.hooks.onMoveChange?.();
    this.hooks.onLiveAimUpdate?.(mdeg);
    if (!alreadyCharging) {
      this.hooks.onCastDirectional(drag.spec, mdeg, { forceEarly: 0 });
    }
  }

  _onSkillPointerDown(e, slotKey, btnEl) {
    if (!this.enabled || !this.hooks.isPlayableLive()) return;
    if (this.skillDrag) return;
    e.preventDefault();
    e.stopPropagation();

    const ctx = this.hooks.getLiveContext();
    if (!ctx?.pl || !ctx?.me) return;
    const lockout = getMobileLockoutState(ctx.pl, ctx.me);
    if (lockout.lockedKeys.has(slotKey)) return;

    const spec = getMobileSkillSpec(slotKey, ctx.pl, ctx.me);
    if (!spec) return;

    if (spec.isLaserCancel) {
      btnEl.classList.add('pressed');
      setTimeout(() => btnEl.classList.remove('pressed'), 120);
      this.hooks.onCastInstant({ ...spec, kind: 8 });
      return;
    }
    if (spec.isLaserFiring) return;

    if (spec.gesture === 'instant') {
      btnEl.classList.add('pressed');
      setTimeout(() => btnEl.classList.remove('pressed'), 120);
      this.hooks.onCastInstant(spec);
      return;
    }

    const r = btnEl.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    btnEl.classList.add('pressed');

    const drag = {
      pointerId: e.pointerId,
      slotKey,
      spec,
      btnEl,
      cx,
      cy,
      dx: 0,
      dy: 0,
      dist: 0,
      downTime: performance.now(),
      holding: false,
      cancelled: false,
      hoverTargetSlot: -1,
      holdTimer: null,
      sniperStarted: Boolean(spec.sniperCharging),
      startedAlreadyCharging: Boolean(spec.sniperCharging),
    };
    this.skillDrag = drag;

    if (spec.isSniper && spec.sniperCharging && this.pendingSniperEarly?.kind === spec.kind) {
      this.pendingSniperEarly = null;
    }

    const holdDelay = (spec.gesture === 'enemy' || spec.gesture === 'ally')
      ? HOLD_TARGET_MS
      : (spec.isSniper ? HOLD_SNIPER_MS : 110);

    drag.holdTimer = setTimeout(() => {
      if (this.skillDrag !== drag) return;
      drag.holding = true;
      this._showDragChrome(drag);
      this._refreshSkillPreview(drag);
    }, holdDelay);
  }

  _showDragChrome(drag) {
    this.cancelZone?.classList.add('on');
    if (drag.spec.gesture === 'dir' || drag.spec.gesture === 'ground') {
      if (this.aimRing) {
        const rad = this.cfg.aimPadRadius;
        this.aimRing.style.width = `${rad * 2}px`;
        this.aimRing.style.height = `${rad * 2}px`;
        this.aimRing.style.left = `${drag.cx}px`;
        this.aimRing.style.top = `${drag.cy}px`;
        this.aimRing.classList.add('on');
      }
      if (this.aimKnob) {
        this.aimKnob.style.transform = 'translate(-50%, -50%)';
      }
    } else if (drag.spec.gesture === 'enemy' || drag.spec.gesture === 'ally') {
      this._renderPortraitWheel(drag);
    }
  }

  _renderPortraitWheel(drag) {
    const host = this.portraitRing;
    if (!host) return;
    const ctx = this.hooks.getLiveContext();
    if (!ctx) return;
    const cands = this.hooks.getTargetCandidates(drag.spec);
    const key = cands.map((c) => `${c.slot}:${c.ok ? 1 : 0}:${c.hpPct}:${drag.hoverTargetSlot === c.slot ? 1 : 0}:${c.portraitUrl ? 1 : 0}`).join('|');

    const baseLeft = Math.max(110, Math.min(window.innerWidth - 90, drag.cx - 42));
    const baseTop = Math.max(106, Math.min(window.innerHeight - 120, drag.cy - 36));
    host.style.left = `${baseLeft}px`;
    host.style.top = `${baseTop}px`;
    host.classList.add('on');

    if (key === this.lastPortraitKey && host.children.length === cands.length) return;
    this.lastPortraitKey = key;

    const offsets = [
      { x: -116, y: -14 },
      { x: -82, y: -86 },
      { x: -10, y: -118 },
    ];
    host.innerHTML = '';
    cands.forEach((c, idx) => {
      const chip = document.createElement('div');
      const pos = offsets[idx] || offsets[0];
      chip.className = `m-port-chip${c.ok ? '' : ' disabled'}${drag.hoverTargetSlot === c.slot && c.ok ? ' locked' : ''}`;
      chip.dataset.slot = String(c.slot);
      chip.style.left = `${pos.x}px`;
      chip.style.top = `${pos.y}px`;
      const imgHtml = c.portraitUrl
        ? `<img src="${c.portraitUrl}" alt="" draggable="false">`
        : `<span class="m-port-fb">${c.tag}</span>`;
      chip.innerHTML =
        `<div class="m-port-ava">${imgHtml}<span class="m-port-hp"><i style="width:${c.hpPct}%"></i></span></div>` +
        `<div class="m-port-lbl">${c.shortName}</div>` +
        `<div class="m-port-dist">${c.ok ? c.distText : c.reason}</div>`;
      host.appendChild(chip);
    });
  }

  _hitTestCancel(clientX, clientY) {
    if (!this.cancelZone || !this.cancelZone.classList.contains('on')) return false;
    const r = this.cancelZone.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    return Math.hypot(clientX - cx, clientY - cy) <= Math.max(r.width, r.height) * 0.5 + 16;
  }

  _hitTestPortraitChip(clientX, clientY) {
    if (!this.portraitRing || !this.portraitRing.classList.contains('on')) return -1;
    let best = -1;
    let bestD = 54;
    for (const chip of this.portraitRing.children) {
      if (chip.classList.contains('disabled')) continue;
      const r = chip.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const d = Math.hypot(clientX - cx, clientY - cy);
      if (d < bestD) {
        bestD = d;
        best = parseInt(chip.dataset.slot || '-1', 10);
      }
    }
    return Number.isNaN(best) ? -1 : best;
  }

  _updateSkillDrag(clientX, clientY) {
    const drag = this.skillDrag;
    if (!drag) return;
    drag.dx = clientX - drag.cx;
    drag.dy = clientY - drag.cy;
    drag.dist = Math.hypot(drag.dx, drag.dy);

    const deadzone = this.cfg.dragDeadzone;
    if (!drag.holding && drag.dist >= deadzone) {
      drag.holding = true;
      if (drag.holdTimer) { clearTimeout(drag.holdTimer); drag.holdTimer = null; }
      this._showDragChrome(drag);
    }
    if (drag.spec.isSniper && !drag.sniperStarted && drag.dist >= deadzone) {
      this._startSniperChargeFromDrag(drag);
    }

    if (!drag.holding) return;

    drag.cancelled = this._hitTestCancel(clientX, clientY);
    this.cancelZone?.classList.toggle('hot', drag.cancelled);

    if (drag.spec.gesture === 'dir' || drag.spec.gesture === 'ground') {
      const padRadius = this.cfg.aimPadRadius;
      const clamped = Math.min(drag.dist, padRadius);
      const nx = drag.dist > 1e-4 ? drag.dx / drag.dist : 0;
      const ny = drag.dist > 1e-4 ? drag.dy / drag.dist : 0;
      if (this.aimKnob) {
        this.aimKnob.style.transform = `translate(calc(-50% + ${(nx * clamped).toFixed(1)}px), calc(-50% + ${(ny * clamped).toFixed(1)}px))`;
      }
      this.aimRing?.classList.toggle('cancel', drag.cancelled);
    } else if (drag.spec.gesture === 'enemy' || drag.spec.gesture === 'ally') {
      drag.hoverTargetSlot = drag.cancelled ? -1 : this._hitTestPortraitChip(clientX, clientY);
      this._renderPortraitWheel(drag);
    }

    this._refreshSkillPreview(drag);
  }

  _refreshSkillPreview(drag) {
    if (!drag || !drag.holding || drag.cancelled) {
      this.preview = null;
      return;
    }
    // 动态刷新 spec（例如狙击蓄力中实时更新当前射程 48000 -> 80000）
    const ctx = this.hooks.getLiveContext();
    const spec = (ctx?.pl && ctx?.me)
      ? (getMobileSkillSpec(drag.slotKey, ctx.pl, ctx.me) || drag.spec)
      : drag.spec;
    const deadzone = this.cfg.dragDeadzone;
    const padRadius = this.cfg.aimPadRadius;

    if (spec.gesture === 'dir') {
      let mdeg;
      if (drag.dist < deadzone) {
        mdeg = this.hooks.getAutoAimMdeg(spec);
      } else {
        mdeg = this.hooks.screenVecToWorldMdeg(drag.dx / drag.dist, drag.dy / drag.dist);
        this.hooks.onLiveAimUpdate?.(mdeg);
      }
      this.preview = {
        mode: spec.previewShape || 'line', // 'line' | 'sector'
        color: spec.color,
        range: spec.range || 50000,
        maxRange: spec.maxRange || 0,
        width: spec.width || 1000,
        angleDeg: spec.angleDeg || 150,
        hideRangeRing: Boolean(spec.hideRangeRing),
        showEndDot: Boolean(spec.showEndDot),
        mdeg,
      };
    } else if (spec.gesture === 'ground') {
      const frac = Math.min(1, drag.dist / padRadius);
      const nx = drag.dist > 1e-4 ? drag.dx / drag.dist : 0;
      const ny = drag.dist > 1e-4 ? drag.dy / drag.dist : -1;
      const mdeg = this.hooks.screenVecToWorldMdeg(nx, ny);
      const distUnits = Math.round(frac * (spec.maxDist || 60000));
      this.preview = {
        mode: 'ground',
        color: spec.color,
        maxDist: spec.maxDist || 60000,
        blastRadius: spec.blastRadius || 3200,
        mdeg,
        distUnits,
      };
    } else if (spec.gesture === 'enemy' || spec.gesture === 'ally') {
      const slot = drag.hoverTargetSlot >= 0 ? drag.hoverTargetSlot : this.hooks.pickNearestValidTarget(spec);
      this.preview = { mode: spec.gesture, color: spec.color, maxDist: spec.maxDist, targetSlot: slot };
    }
  }

  _endSkillDrag(abort) {
    const drag = this.skillDrag;
    if (!drag) return;
    const { spec, holding, cancelled, dist, dx, dy, hoverTargetSlot, sniperStarted, startedAlreadyCharging } = drag;
    const deadzone = this.cfg.dragDeadzone;
    const padRadius = this.cfg.aimPadRadius;
    this.resetSkillDrag();

    if (spec.isSniper) {
      if (abort || cancelled) {
        this.pendingSniperEarly = null;
        this.sniperMoveLockUntil = 0;
        if (sniperStarted) this.hooks.onCancelSniper?.();
        return;
      }
      const ctx = this.hooks.getLiveContext();
      const me = ctx?.me;
      const mdeg = (holding && dist >= deadzone)
        ? this.hooks.screenVecToWorldMdeg(dx / dist, dy / dist)
        : this.hooks.getAutoAimMdeg(spec);

      if (!sniperStarted && !startedAlreadyCharging) {
        if (holding) {
          // 长按不动且未拖出死区：仅关闭预览，不开始蓄力、不发射
          return;
        }
        // 快速轻点起手架枪：开启站定保护，防止左摇杆按着时把刚点的狙击秒取消
        this.pendingSniperEarly = null;
        this.sniperMoveLockUntil = performance.now() + 260;
        this.hooks.onMoveChange?.();
        this.hooks.onCastDirectional(spec, mdeg, { forceEarly: 0 });
        return;
      }

      const inMainWin = spec.kind === 2 && ((me?.windup_kind === 3 && (me.windup_t || 0) <= 8) || (me?.windup_kind === 9 && (me.windup_t || 0) <= 2));
      const inSubWin = spec.kind === 3 && me?.windup_kind === 4 && (me.windup_t || 0) <= 8;
      if (inMainWin || inSubWin) {
        this.pendingSniperEarly = null;
        this.hooks.onCastDirectional(spec, mdeg, { forceEarly: 1 });
      } else {
        this.pendingSniperEarly = { kind: spec.kind, mdeg };
      }
      return;
    }

    if (abort || cancelled) return;

    if (spec.gesture === 'dir') {
      const mdeg = (holding && dist >= deadzone)
        ? this.hooks.screenVecToWorldMdeg(dx / dist, dy / dist)
        : this.hooks.getAutoAimMdeg(spec);
      this.hooks.onCastDirectional(spec, mdeg);
      return;
    }

    if (spec.gesture === 'ground') {
      if (holding && dist >= deadzone) {
        const frac = Math.min(1, dist / padRadius);
        const mdeg = this.hooks.screenVecToWorldMdeg(dx / dist, dy / dist);
        const distUnits = Math.round(frac * (spec.maxDist || 60000));
        this.hooks.onCastGround(spec, mdeg, distUnits);
      } else {
        this.hooks.onCastGroundAuto(spec);
      }
      return;
    }

    if (spec.gesture === 'enemy' || spec.gesture === 'ally') {
      const targetSlot = (holding && hoverTargetSlot >= 0)
        ? hoverTargetSlot
        : this.hooks.pickNearestValidTarget(spec);
      if (targetSlot >= 0) {
        this.hooks.onCastTargeted(spec, targetSlot);
      }
    }
  }

  _tickPendingSniperEarly(pl, u) {
    if (!this.pendingSniperEarly || !pl || !u) return;
    if (!u.alive || ((u.flags || 0) & 1) !== 0) {
      this.pendingSniperEarly = null;
      return;
    }
    const p = this.pendingSniperEarly;
    const isMain = p.kind === 2;
    const expectWk = isMain ? 3 : 4;
    if (u.windup_kind === expectWk && (u.windup_t || 0) <= 8) {
      this.pendingSniperEarly = null;
      const spec = getMobileSkillSpec(isMain ? 'main' : 'sub', pl, u);
      if (spec) this.hooks.onCastDirectional(spec, p.mdeg, { forceEarly: 1 });
      return;
    }
    if (isMain && u.windup_kind === 9 && (u.windup_t || 0) <= 2) {
      this.pendingSniperEarly = null;
      const spec = getMobileSkillSpec('main', pl, u);
      if (spec) this.hooks.onCastDirectional(spec, p.mdeg, { forceEarly: 1 });
      return;
    }
    if (u.windup_kind !== expectWk && !(isMain && u.windup_kind === 9) && u.windup_kind !== 0) {
      this.pendingSniperEarly = null;
    }
  }

  updateHud(pl, u, isSpectateAi) {
    if (!this.root || !this.enabled) return;

    const playable = !isSpectateAi && Boolean(pl && u);
    if (this.joyZone) this.joyZone.style.display = playable ? '' : 'none';
    if (this.skillCluster) this.skillCluster.style.display = playable ? '' : 'none';
    if (this.vitalsBar) this.vitalsBar.style.display = playable ? '' : 'none';
    if (!playable) {
      this.resetAll();
      return;
    }

    const layoutKey = `${pl.main}|${pl.sub}|${pl.move}|${pl.def}|${pl.ult}`;
    if (layoutKey !== this.lastLayoutKey) {
      this.lastLayoutKey = layoutKey;
      this._buildSkillButtons(pl, u);
    }

    this._tickPendingSniperEarly(pl, u);

    const prevSniperActive = this.sniperWindupActive;
    this.sniperWindupActive = Boolean(u.alive && (u.windup_kind === 3 || u.windup_kind === 4 || u.windup_kind === 9));
    // 狙击刚结束且左手轮盘还按着 -> 无缝恢复移动！
    if (prevSniperActive && !this.sniperWindupActive && this.moveState.moving) {
      this.sniperMoveLockUntil = 0;
      this.hooks.onMoveChange?.();
    }

    const lockout = getMobileLockoutState(pl, u);
    this.currentLockout = lockout;
    this.laserSteerMode = lockout.laserSteer;
    if (this.joyBase) this.joyBase.classList.toggle('laser-steer', lockout.laserSteer);
    if (this.joyLabel) this.joyLabel.textContent = lockout.laserSteer ? '微调激光' : '';
    if (this.activeCancelBtn) {
      const showCancel = Boolean(lockout.cancelAction) && !this.skillDrag?.holding;
      this.activeCancelBtn.classList.toggle('on', showCancel);
      if (showCancel) {
        this.activeCancelBtn.innerHTML = lockout.cancelAction === 'laser'
          ? '<span>✕</span><small>取消激光</small>'
          : '<span>✕</span><small>取消蓄力</small>';
      }
    }
    if (this.statusPill) {
      this.statusPill.textContent = lockout.statusText;
      this.statusPill.classList.toggle('on', Boolean(lockout.statusText));
      this.statusPill.classList.toggle('warn', lockout.statusTone === 'warn');
      this.statusPill.classList.toggle('gold', lockout.statusTone === 'gold');
    }

    if (this.skillDrag && lockout.lockedKeys.has(this.skillDrag.slotKey)) {
      this.resetSkillDrag();
    }

    const maxHp = Math.max(1, u.max_hp || 10000);
    const hp = Math.max(0, u.hp || 0);
    const sh = Math.max(0, u.shield || 0);
    const sp = Math.max(0, Math.min(10000, u.sp || 0));
    const hpFill = document.getElementById('mHpFill');
    const shFill = document.getElementById('mShFill');
    const hpTxt = document.getElementById('mHpTxt');
    const spFill = document.getElementById('mSpFill');
    if (hpFill) hpFill.style.width = `${Math.min(100, (hp / maxHp) * 100)}%`;
    if (shFill) shFill.style.width = `${Math.min(100, (sh / maxHp) * 100)}%`;
    if (spFill) spFill.style.width = `${(sp / 10000) * 100}%`;
    if (hpTxt) {
      hpTxt.textContent = u.alive
        ? `${Math.ceil(hp / 100)}/${Math.round(maxHp / 100)}${sh > 0 ? `+${Math.ceil(sh / 100)}` : ''}`
        : `复活 ${(Math.max(0, u.respawn_t || 0) / 20).toFixed(1)}s`;
    }

    const cdMap = {
      main: u.cd_main || 0,
      sub: u.cd_sub || 0,
      skill: u.cd_skill || 0,
      move: u.cd_move || 0,
      def: u.cd_def || 0,
    };
    const fl = u.flags || 0;
    for (const [k, ui] of this.btnMap.entries()) {
      const spec = getMobileSkillSpec(k, pl, u);
      if (!spec) continue;
      const isLockedOut = lockout.lockedKeys.has(k);
      if (ui.nameEl && ui.nameEl.textContent !== spec.name) ui.nameEl.textContent = spec.name;
      ui.el.classList.toggle('locked-out', isLockedOut);
      if (spec.isUlt) {
        const pct = Math.floor(sp / 100);
        const ready = (pct >= 100 || spec.isLaserCancel) && u.alive && !isLockedOut;
        const active = (u.laser_t || 0) > 0 || (u.windup_kind >= 6 && (u.windup_t || 0) > 0);
        ui.el.classList.toggle('ready', ready && !active);
        ui.el.classList.toggle('active', active);
        ui.el.classList.toggle('cooling', !ready && !active);
        ui.maskEl.style.height = (ready || active) ? '0%' : `${100 - pct}%`;
        ui.numEl.textContent = (ready || active) ? '' : `${pct}%`;
      } else {
        const cd = cdMap[k] || 0;
        const sniperEarly = (k === 'main' && pl.main === 1 && (u.windup_kind === 3 || u.windup_kind === 9))
          || (k === 'sub' && pl.sub === 1 && u.windup_kind === 4);
        const ready = (cd <= 0 || sniperEarly) && u.alive && !isLockedOut;
        const active =
          sniperEarly ||
          (k === 'skill' && ((fl & (1 << 12)) || (fl & (1 << 13)) || (fl & (1 << 14)) || (pl.main === 3 && u.windup_kind === 5))) ||
          (k === 'move' && ((pl.move === 0 && (fl & (1 << 3))) || (pl.move === 1 && (fl & (1 << 5))) || (pl.move === 2 && u.alive && (u.cd_move || 0) > 320))) ||
          (k === 'def' && ((fl & (1 << 4)) || (pl.def === 1 && (u.shield || 0) > 0) || (fl & (1 << 9))));
        ui.el.classList.toggle('ready', ready && !active);
        ui.el.classList.toggle('active', active);
        ui.el.classList.toggle('cooling', !ready && !active);
        const ratio = Math.min(1, cd / Math.max(1, spec.maxCd || 1));
        ui.maskEl.style.height = (cd > 0 && !sniperEarly) ? `${Math.round(ratio * 100)}%` : '0%';
        ui.numEl.textContent = (cd > 0 && !sniperEarly) ? (cd / 20).toFixed(1) : '';
      }
    }

    if (this.skillDrag?.holding) {
      if (this.skillDrag.spec.gesture === 'enemy' || this.skillDrag.spec.gesture === 'ally') {
        this._renderPortraitWheel(this.skillDrag);
      }
      this._refreshSkillPreview(this.skillDrag);
    }
  }

  /**
   * 打开可视化移动端按钮拖拽布局编辑器（支持拖拽位置与单独缩放每个控件）
   */
  openLayoutEditor(onSaved) {
    const overlay = document.getElementById('mobileLayoutEditor');
    const stage = document.getElementById('mleStage');
    const scaleInp = document.getElementById('mleItemScale');
    const scaleLbl = document.getElementById('mleSelectedLbl');
    if (!overlay || !stage) return;

    const W = Math.max(320, window.innerWidth);
    const H = Math.max(240, window.innerHeight);
    const preset = SKILL_LAYOUT_PRESETS[this.cfg.layoutPreset] || SKILL_LAYOUT_PRESETS.fan;
    const sc = this.cfg.skillScale;
    const itemsDef = [
      { key: 'joy',    label: '移动轮盘', baseSize: 112, defX: 96 / W, defY: (H - 96) / H, defScale: this.cfg.joyScale },
      { key: 'main',   label: '主武器',   baseSize: preset.main.size,  defX: (W - 14 - preset.main.right * sc - preset.main.size * sc / 2) / W,  defY: (H - 14 - preset.main.bottom * sc - preset.main.size * sc / 2) / H,  defScale: 1 },
      { key: 'sub',    label: '副武器',   baseSize: preset.sub.size,   defX: (W - 14 - preset.sub.right * sc - preset.sub.size * sc / 2) / W,   defY: (H - 14 - preset.sub.bottom * sc - preset.sub.size * sc / 2) / H,   defScale: 1 },
      { key: 'skill',  label: '小技能',   baseSize: preset.skill.size, defX: (W - 14 - preset.skill.right * sc - preset.skill.size * sc / 2) / W, defY: (H - 14 - preset.skill.bottom * sc - preset.skill.size * sc / 2) / H, defScale: 1 },
      { key: 'move',   label: '位移',     baseSize: preset.move.size,  defX: (W - 14 - preset.move.right * sc - preset.move.size * sc / 2) / W,  defY: (H - 14 - preset.move.bottom * sc - preset.move.size * sc / 2) / H,  defScale: 1 },
      { key: 'def',    label: '防御',     baseSize: preset.def.size,   defX: (W - 14 - preset.def.right * sc - preset.def.size * sc / 2) / W,   defY: (H - 14 - preset.def.bottom * sc - preset.def.size * sc / 2) / H,   defScale: 1 },
      { key: 'ult',    label: '大招',     baseSize: preset.ult.size,   defX: (W - 14 - preset.ult.right * sc - preset.ult.size * sc / 2) / W,   defY: (H - 14 - preset.ult.bottom * sc - preset.ult.size * sc / 2) / H,   defScale: 1 },
      { key: 'cancel', label: '取消圆框', baseSize: 66,  defX: (W - 52) / W, defY: 112 / H, defScale: 1 },
    ];

    const draft = {};
    for (const it of itemsDef) {
      const saved = this.cfg.customPos?.[it.key];
      draft[it.key] = {
        x: clampNum(saved?.x, 0.05, 0.95, clampNum(it.defX, 0.06, 0.94, 0.5)),
        y: clampNum(saved?.y, 0.12, 0.94, clampNum(it.defY, 0.14, 0.92, 0.5)),
        scale: clampNum(saved?.scale, 0.7, 1.45, it.defScale),
      };
    }

    let selectedKey = 'main';
    const els = new Map();
    stage.innerHTML = '';

    const syncSelected = () => {
      for (const [k, el] of els.entries()) el.classList.toggle('selected', k === selectedKey);
      const def = itemsDef.find((d) => d.key === selectedKey);
      const st = draft[selectedKey];
      if (scaleLbl && def && st) scaleLbl.textContent = `${def.label} 大小 ${Math.round(st.scale * 100)}%`;
      if (scaleInp && st) scaleInp.value = String(Math.round(st.scale * 100));
    };

    const renderNode = (it) => {
      const el = els.get(it.key);
      const st = draft[it.key];
      if (!el || !st) return;
      const sz = Math.round(it.baseSize * st.scale);
      el.style.left = `${(st.x * 100).toFixed(2)}%`;
      el.style.top = `${(st.y * 100).toFixed(2)}%`;
      el.style.width = `${sz}px`;
      el.style.height = `${sz}px`;
    };

    for (const it of itemsDef) {
      const node = document.createElement('div');
      node.className = `mle-node${it.key === 'cancel' ? ' cancel' : ''}${it.key === 'ult' ? ' ult' : ''}`;
      node.textContent = it.label;
      let dragging = false;
      let pid = -1;
      node.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        selectedKey = it.key;
        syncSelected();
        dragging = true;
        pid = e.pointerId;
        try { node.setPointerCapture(pid); } catch (_) {}
      });
      node.addEventListener('pointermove', (e) => {
        if (!dragging || e.pointerId !== pid) return;
        e.preventDefault();
        draft[it.key].x = clampNum(e.clientX / window.innerWidth, 0.05, 0.95, 0.5);
        draft[it.key].y = clampNum(e.clientY / window.innerHeight, 0.12, 0.94, 0.5);
        renderNode(it);
      });
      const endDrag = (e) => {
        if (e.pointerId !== pid) return;
        dragging = false;
        pid = -1;
      };
      node.addEventListener('pointerup', endDrag);
      node.addEventListener('pointercancel', endDrag);
      stage.appendChild(node);
      els.set(it.key, node);
      renderNode(it);
    }
    syncSelected();

    const onScaleInput = () => {
      const it = itemsDef.find((d) => d.key === selectedKey);
      if (!it) return;
      draft[selectedKey].scale = clampNum(Number(scaleInp.value) / 100, 0.7, 1.45, 1);
      renderNode(it);
      syncSelected();
    };
    scaleInp?.addEventListener('input', onScaleInput);

    const close = () => {
      scaleInp?.removeEventListener('input', onScaleInput);
      overlay.classList.remove('on');
    };

    const btnSave = document.getElementById('btnMleSave');
    const btnReset = document.getElementById('btnMleReset');
    const btnCancel = document.getElementById('btnMleCancel');
    btnSave.onclick = () => {
      const next = saveMobileCfg({ layoutPreset: 'custom', customPos: draft });
      this.applyConfig(next);
      onSaved?.(next);
      close();
    };
    btnReset.onclick = () => {
      const next = saveMobileCfg({ layoutPreset: 'fan', customPos: null, joyScale: 1, skillScale: 1 });
      this.applyConfig(next);
      onSaved?.(next);
      close();
    };
    btnCancel.onclick = close;

    overlay.classList.add('on');
  }
}
