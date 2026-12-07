// player-store.js —— 轻量级玩家身份/Cookie/配置记忆与 IndexedDB 本地 Bot 存储

const PROFILE_KEY = 'hexarena_player_profile_v2';
const TOKEN_COOKIE = 'hexarena_token';
const IDB_NAME = 'hexarena_local_bots_v1';
const IDB_STORE = 'bots';

let cachedConfig = null;

export async function loadSiteConfig() {
  if (cachedConfig) return cachedConfig;
  try {
    const r = await fetch('./config.json', { cache: 'no-cache' });
    if (r.ok) {
      cachedConfig = await r.json();
      return cachedConfig;
    }
  } catch (_) {}
  cachedConfig = { wsUrl: '', apiUrl: '', wsPort: 8787, wsPath: '/ws' };
  return cachedConfig;
}

export function deriveServerUrls(cfg, overrideWsUrl = '') {
  const loc = typeof window !== 'undefined' ? window.location : { protocol: 'http:', hostname: 'localhost', host: 'localhost' };
  const isHttpsPage = loc.protocol === 'https:';
  const cleanOverride = String(overrideWsUrl || '').trim();
  if (cleanOverride) {
    const raw = /^[a-z]+:\/\//i.test(cleanOverride)
      ? cleanOverride
      : `${isHttpsPage ? 'wss:' : 'ws:'}//${cleanOverride}`;
    const u = new URL(raw);
    const isSecure = u.protocol === 'wss:' || u.protocol === 'https:';
    const wsProto = isSecure ? 'wss:' : 'ws:';
    const httpProto = isSecure ? 'https:' : 'http:';
    const basePath = u.pathname === '/ws' ? '' : u.pathname.replace(/\/$/, '');
    const wsPath = u.pathname && u.pathname !== '/' ? u.pathname : '';
    return {
      wsUrl: `${wsProto}//${u.host}${wsPath}`,
      apiUrl: `${httpProto}//${u.host}${basePath}`,
      isCustom: true,
    };
  }
  if (cfg?.wsUrl) {
    const u = new URL(cfg.wsUrl);
    const isSecure = u.protocol === 'wss:' || u.protocol === 'https:';
    const wsProto = isSecure ? 'wss:' : 'ws:';
    const httpProto = isSecure ? 'https:' : 'http:';
    const wsPath = u.pathname && u.pathname !== '/' ? u.pathname : '';
    const apiUrl = (cfg.apiUrl || `${httpProto}//${u.host}`).replace(/\/$/, '');
    return { wsUrl: `${wsProto}//${u.host}${wsPath}`, apiUrl, isCustom: false };
  }

  const isLocal = !loc.hostname || loc.hostname === 'localhost' || loc.hostname === '127.0.0.1' || loc.protocol === 'file:';
  if (isLocal) {
    const port = cfg?.wsPort || 8787;
    return {
      wsUrl: `ws://127.0.0.1:${port}`,
      apiUrl: `http://127.0.0.1:${port}`,
      isCustom: false,
    };
  }

  const isHttps = isHttpsPage;
  const wsProto = isHttps ? 'wss:' : 'ws:';
  const httpProto = isHttps ? 'https:' : 'http:';
  const wsPort = cfg?.wsPort;
  if (wsPort && Number(wsPort) > 0) {
    return {
      wsUrl: `${wsProto}//${loc.hostname}:${wsPort}`,
      apiUrl: `${httpProto}//${loc.hostname}:${wsPort}`,
      isCustom: false,
    };
  }
  const wsPath = cfg?.wsPath || '/ws';
  return {
    wsUrl: `${wsProto}//${loc.host}${wsPath}`,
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

function normalizePlayerName(name) {
  return String(name ?? '').replace(/[\s\u0000-\u001f\u007f|]+/gu, ' ').trim().slice(0, 16) || 'Player';
}

export function loadPlayerState() {
  const def = {
    token: readCookie(TOKEN_COOKIE) || '',
    playerId: '',
    name: 'Player',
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
  };
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const obj = JSON.parse(raw);
      Object.assign(def, obj);
      if (!def.token) {
        const ck = readCookie(TOKEN_COOKIE);
        if (ck) def.token = ck;
      }
    }
  } catch (_) {}
  def.name = normalizePlayerName(def.name);
  if (!Array.isArray(def.mountedBots)) def.mountedBots = [];
  return def;
}

export function savePlayerState(patch) {
  const cur = loadPlayerState();
  const next = { ...cur, ...patch };
  next.name = normalizePlayerName(next.name);
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(next));
  } catch (_) {}
  if (next.token) writeCookie(TOKEN_COOKIE, next.token);
  return next;
}

export function exportRecoveryCode() {
  const st = loadPlayerState();
  let keybinds = null;
  try {
    keybinds = JSON.parse(localStorage.getItem('hexarena_keybinds_v1') || 'null');
  } catch (_) {}
  const payload = {
    v: 1,
    token: st.token,
    name: st.name,
    charId: st.charId,
    mountedBots: st.mountedBots,
    keybinds,
  };
  return btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
}

export function importRecoveryCode(code) {
  const jsonStr = decodeURIComponent(escape(atob(String(code || '').trim())));
  const payload = JSON.parse(jsonStr);
  if (!payload || !payload.token) throw new Error('无效的账号口令');
  savePlayerState({
    token: payload.token,
    name: payload.name || 'Player',
    charId: payload.charId || 'auto',
    mountedBots: Array.isArray(payload.mountedBots) ? payload.mountedBots : [],
  });
  if (payload.keybinds && typeof payload.keybinds === 'object') {
    try {
      localStorage.setItem('hexarena_keybinds_v1', JSON.stringify(payload.keybinds));
    } catch (_) {}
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

export async function loadAllLocalBots() {
  try {
    const db = await openIdb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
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
