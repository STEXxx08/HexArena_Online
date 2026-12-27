// player-store.js —— 轻量级玩家身份/Cookie/配置记忆与 IndexedDB 本地 Bot 存储

const PROFILE_KEY = 'hexarena_player_profile_v2';
const PRESETS_KEY = 'hexarena_loadout_presets_v1';
const TOKEN_COOKIE = 'hexarena_token';
const IDB_NAME = 'hexarena_local_bots_v1';
const IDB_STORE = 'bots';

export const MAX_LOADOUT_PRESETS = 4;

let cachedConfig = null;
let configPromise = null;

function isLoopbackHost(hostname) {
  return !hostname || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

export async function loadSiteConfig({ force = false } = {}) {
  if (!force && cachedConfig) return cachedConfig;
  if (!force && configPromise) return configPromise;
  const run = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const tm = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
        try {
          const r = await fetch('./config.json', { cache: 'no-cache', signal: ctrl?.signal });
          if (r.ok) {
            const data = await r.json();
            if (data && typeof data === 'object') {
              cachedConfig = data;
              return cachedConfig;
            }
          }
        } finally {
          if (tm) clearTimeout(tm);
        }
      } catch (_) {}
      if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
    }
    // 失败时绝不把回退值写入 cachedConfig，避免后续刷新一直卡在错误的回退地址
    return { wsUrl: '', apiUrl: '', wsPort: 8787, wsPath: '/ws', _fallback: true };
  })();
  configPromise = run;
  try {
    return await run;
  } finally {
    if (configPromise === run) configPromise = null;
  }
}

export function deriveServerUrls(cfg, overrideWsUrl = '') {
  const loc = typeof window !== 'undefined' ? window.location : { protocol: 'http:', hostname: 'localhost', host: 'localhost' };
  const isHttpsPage = loc.protocol === 'https:';
  const cleanOverride = String(overrideWsUrl || '').trim();
  const buildFromUrl = (rawUrl, isCustom, explicitApiUrl = '') => {
    const raw = /^[a-z]+:\/\//i.test(rawUrl)
      ? rawUrl
      : `${isHttpsPage ? 'https:' : 'ws:'}//${rawUrl}`;
    const u = new URL(raw);
    const forceHttps = isHttpsPage && !isLoopbackHost(u.hostname);
    const isSecure = forceHttps || u.protocol === 'wss:' || u.protocol === 'https:';
    const preferHttpScheme = isSecure && (u.protocol === 'https:' || u.protocol === 'http:');
    const wsProto = isSecure ? (preferHttpScheme ? 'https:' : 'wss:') : 'ws:';
    const altWsProto = isSecure ? (preferHttpScheme ? 'wss:' : 'https:') : 'ws:';
    const httpProto = isSecure ? 'https:' : 'http:';
    const basePath = u.pathname === '/ws' ? '' : u.pathname.replace(/\/$/, '');
    const wsPath = u.pathname && u.pathname !== '/' ? u.pathname : '';
    const apiRaw = explicitApiUrl || `${httpProto}//${u.host}${basePath}`;
    const apiUrl = (forceHttps ? apiRaw.replace(/^http:\/\//i, 'https://') : apiRaw).replace(/\/$/, '');
    return {
      wsUrl: `${wsProto}//${u.host}${wsPath}`,
      fallbackWsUrl: `${altWsProto}//${u.host}${wsPath}`,
      apiUrl,
      isCustom,
    };
  };

  if (cleanOverride) {
    return buildFromUrl(cleanOverride, true);
  }
  if (cfg?.wsUrl) {
    return buildFromUrl(cfg.wsUrl, false, cfg.apiUrl || '');
  }

  const isLocal = isLoopbackHost(loc.hostname) || loc.protocol === 'file:';
  if (isLocal) {
    const port = cfg?.wsPort || 8787;
    return {
      wsUrl: `ws://127.0.0.1:${port}`,
      fallbackWsUrl: `ws://127.0.0.1:${port}`,
      apiUrl: `http://127.0.0.1:${port}`,
      isCustom: false,
    };
  }

  const isHttps = isHttpsPage;
  const wsProto = isHttps ? 'https:' : 'ws:';
  const altWsProto = isHttps ? 'wss:' : 'ws:';
  const httpProto = isHttps ? 'https:' : 'http:';
  const wsPort = cfg?.wsPort;
  if (wsPort && Number(wsPort) > 0) {
    return {
      wsUrl: `${wsProto}//${loc.hostname}:${wsPort}`,
      fallbackWsUrl: `${altWsProto}//${loc.hostname}:${wsPort}`,
      apiUrl: `${httpProto}//${loc.hostname}:${wsPort}`,
      isCustom: false,
    };
  }
  const wsPath = cfg?.wsPath || '/ws';
  return {
    wsUrl: `${wsProto}//${loc.host}${wsPath}`,
    fallbackWsUrl: `${altWsProto}//${loc.host}${wsPath}`,
    apiUrl: `${httpProto}//${loc.host}`,
    isCustom: false,
  };
}

function readCookie(name) {
  try {
    const parts = (document.cookie || '').split(';');
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx > 0 && part.slice(0, idx).trim() === name) {
        return decodeURIComponent(part.slice(idx + 1).trim());
      }
    }
  } catch (_) {}
  return '';
}

function writeCookie(name, value) {
  try {
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  } catch (_) {}
}

export function generateDefaultPlayerName() {
  return `Player${Math.floor(1000 + Math.random() * 9000)}`;
}

function normalizePlayerName(name, fallback = '') {
  const clean = String(name ?? '').replace(/[\s\u0000-\u001f\u007f|]+/gu, ' ').trim().slice(0, 16);
  if (clean) return clean;
  const fb = String(fallback ?? '').replace(/[\s\u0000-\u001f\u007f|]+/gu, ' ').trim().slice(0, 16);
  return fb || generateDefaultPlayerName();
}

let cachedAutoName = '';

export function loadPlayerState() {
  const def = {
    token: readCookie(TOKEN_COOKIE) || '',
    playerId: '',
    name: '',
    nameAuto: false,
    charId: 'auto',
    elo: 1500,
    rd: 350,
    games: 0,
    wins: 0,
    losses: 0,
    pvpElo: 1500,
    pvpRd: 350,
    pvpWins: 0,
    pvpLosses: 0,
    pveElo: 1500,
    pveRd: 350,
    pveWins: 0,
    pveLosses: 0,
    mountedBots: [], // [{ id, name, elo }]
    customServerUrl: '',
    defLoadout: { body: 1, main: 0, sub: 1, move: 0, def: 1, ult: 0 },
    turretBotId: 'default',
  };
  let hasStored = false;
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      hasStored = true;
      const obj = JSON.parse(raw);
      Object.assign(def, obj);
      if (!def.token) {
        const ck = readCookie(TOKEN_COOKIE);
        if (ck) def.token = ck;
      }
    }
  } catch (_) {}
  const cleanedStored = String(def.name ?? '').replace(/[\s\u0000-\u001f\u007f|]+/gu, ' ').trim().slice(0, 16);
  if (cleanedStored) {
    def.name = cleanedStored;
  } else {
    if (!cachedAutoName) cachedAutoName = generateDefaultPlayerName();
    def.name = cachedAutoName;
    def.nameAuto = true;
    if (!hasStored) {
      try { localStorage.setItem(PROFILE_KEY, JSON.stringify(def)); } catch (_) {}
    }
  }
  if (!Array.isArray(def.mountedBots)) def.mountedBots = [];
  return def;
}

export function savePlayerState(patch) {
  const cur = loadPlayerState();
  const next = { ...cur, ...patch };
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'name')) {
    const typed = String(patch.name ?? '').replace(/[\s\u0000-\u001f\u007f|]+/gu, ' ').trim().slice(0, 16);
    next.name = typed || cur.name || generateDefaultPlayerName();
    if (typed && !Object.prototype.hasOwnProperty.call(patch, 'nameAuto')) {
      next.nameAuto = false;
    }
  } else {
    next.name = normalizePlayerName(next.name, cur.name);
  }
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(next));
  } catch (_) {}
  if (next.token) writeCookie(TOKEN_COOKIE, next.token);
  return next;
}

export function normalizeLoadout(lo = {}) {
  const clampInt = (v, min, max, fallback) => {
    const n = Number.parseInt(v, 10);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  };
  return {
    body: clampInt(lo?.body, 0, 2, 1),
    main: clampInt(lo?.main, 0, 3, 2),
    sub: clampInt(lo?.sub, 0, 3, 0),
    move: clampInt(lo?.move, 0, 2, 0),
    def: clampInt(lo?.def, 0, 2, 0),
    ult: clampInt(lo?.ult, 0, 3, 0),
  };
}

function normalizePresetName(name, fallback = '未命名预设') {
  return String(name ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 16) || fallback;
}

export function loadLoadoutPresets() {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x) => x && typeof x === 'object')
      .slice(0, MAX_LOADOUT_PRESETS)
      .map((x, idx) => ({
        id: typeof x.id === 'string' && x.id ? x.id : `preset_${idx + 1}`,
        name: normalizePresetName(x.name, `预设 ${idx + 1}`),
        loadout: normalizeLoadout(x.loadout),
      }));
  } catch (_) {
    return [];
  }
}

export function saveLoadoutPresets(list) {
  const clean = (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x === 'object')
    .slice(0, MAX_LOADOUT_PRESETS)
    .map((x, idx) => ({
      id: typeof x.id === 'string' && x.id ? x.id : `preset_${Date.now()}_${idx}`,
      name: normalizePresetName(x.name, `预设 ${idx + 1}`),
      loadout: normalizeLoadout(x.loadout),
    }));
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(clean));
  } catch (_) {}
  return clean;
}

export function addLoadoutPreset({ name, loadout } = {}) {
  const list = loadLoadoutPresets();
  if (list.length >= MAX_LOADOUT_PRESETS) {
    return { ok: false, error: `最多保存 ${MAX_LOADOUT_PRESETS} 套配装预设，请先删除或覆盖已有预设。`, presets: list };
  }
  const preset = {
    id: `preset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: normalizePresetName(name, `预设 ${list.length + 1}`),
    loadout: normalizeLoadout(loadout),
  };
  const next = saveLoadoutPresets([...list, preset]);
  return { ok: true, preset, presets: next };
}

export function updateLoadoutPreset(id, patch = {}) {
  const list = loadLoadoutPresets();
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, error: '找不到该配装预设', presets: list };
  const cur = list[idx];
  const updated = {
    ...cur,
    name: patch.name !== undefined ? normalizePresetName(patch.name, cur.name) : cur.name,
    loadout: patch.loadout !== undefined ? normalizeLoadout(patch.loadout) : cur.loadout,
  };
  list[idx] = updated;
  const next = saveLoadoutPresets(list);
  return { ok: true, preset: updated, presets: next };
}

export function deleteLoadoutPreset(id) {
  const list = loadLoadoutPresets();
  const next = saveLoadoutPresets(list.filter((p) => p.id !== id));
  return { ok: true, presets: next };
}

export function exportRecoveryCode() {
  const st = loadPlayerState();
  let keybinds = null;
  try {
    keybinds = JSON.parse(localStorage.getItem('hexarena_keybinds_v1') || 'null');
  } catch (_) {}
  const payload = {
    v: 2,
    token: st.token,
    name: st.name,
    charId: st.charId,
    mountedBots: st.mountedBots,
    keybinds,
    loadoutPresets: loadLoadoutPresets(),
  };
  return btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
}

export function importRecoveryCode(code) {
  const jsonStr = decodeURIComponent(escape(atob(String(code || '').trim())));
  const payload = JSON.parse(jsonStr);
  if (!payload || !payload.token) throw new Error('无效的账号口令');
  savePlayerState({
    token: payload.token,
    name: payload.name || generateDefaultPlayerName(),
    nameAuto: !payload.name,
    charId: payload.charId || 'auto',
    mountedBots: Array.isArray(payload.mountedBots) ? payload.mountedBots : [],
  });
  if (payload.keybinds && typeof payload.keybinds === 'object') {
    try {
      localStorage.setItem('hexarena_keybinds_v1', JSON.stringify(payload.keybinds));
    } catch (_) {}
  }
  if (Array.isArray(payload.loadoutPresets)) {
    saveLoadoutPresets(payload.loadoutPresets);
  }
  return loadPlayerState();
}

// ------------------------------------------------------------ IndexedDB 本地 Bot 缓存
function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('浏览器不支持 IndexedDB'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLocalBotJs(id, name, customCode) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put({ id, name, customCode, savedAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const STANDALONE_TURRET_IDB_ID = '__standalone_turret__';

export async function saveLocalStandaloneTurret(name, customCode) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put({
      id: STANDALONE_TURRET_IDB_ID,
      name: String(name || '本地炮台').trim().slice(0, 28) || '本地炮台',
      customCode: String(customCode || ''),
      savedAt: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadLocalStandaloneTurret() {
  try {
    const db = await openIdb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(STANDALONE_TURRET_IDB_ID);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

export async function deleteLocalStandaloneTurret() {
  return deleteLocalBotJs(STANDALONE_TURRET_IDB_ID);
}

export async function loadAllLocalBots() {
  try {
    const db = await openIdb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve(
        Array.isArray(req.result) ? req.result.filter((item) => item?.id !== STANDALONE_TURRET_IDB_ID) : []
      );
      req.onerror = () => resolve([]);
    });
  } catch (_) {
    return [];
  }
}

export async function deleteLocalBotJs(id) {
  try {
    const db = await openIdb();
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (_) {}
}
