// HexArena 3v3 Service Worker —— 浏览器本地持久化缓存
// 绕过 GitHub Pages 默认 10 分钟 Cache-Control: max-age=600 限制，实现二次打开零校验秒载。
// 发布新前端版本时，更新 CORE_VERSION 即可自动淘汰旧版核心脚本/Wasm 缓存（不重下 Three.js 与 3D 模型）。
// 仅在更新 three/ 或 assets/ 下的 3D 模型时，才需要更新 ASSET_VERSION。

const CACHE_PREFIX = 'hexarena-';
const CORE_VERSION = '20261216.1';
const ASSET_VERSION = 'v1';

const CORE_CACHE = `${CACHE_PREFIX}core-${CORE_VERSION}`;
const ASSET_CACHE = `${CACHE_PREFIX}assets-${ASSET_VERSION}`;
const VALID_CACHES = new Set([CORE_CACHE, ASSET_CACHE]);

const BASE_URL = new URL('./', self.location.href);
const BASE_PATH = BASE_URL.pathname;

const PRECACHE_URLS = [
  new URL('./', BASE_URL).href,
  new URL('./index.html', BASE_URL).href,
  new URL('./config.json', BASE_URL).href,
  new URL('./wasm/bots_manifest.json', BASE_URL).href,
];

function isCacheableResponse(resp) {
  return Boolean(resp && resp.ok && (resp.type === 'basic' || resp.type === 'cors'));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CORE_CACHE)
      .then((cache) => Promise.all(
        PRECACHE_URLS.map((u) =>
          fetch(new Request(u, { cache: 'no-cache' }))
            .then((resp) => (isCacheableResponse(resp) ? cache.put(u, resp) : null))
            .catch(() => null),
        ),
      ))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith(CACHE_PREFIX) && !VALID_CACHES.has(k))
          .map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

async function cacheFirst(cacheName, cacheKey, request) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(cacheKey);
  if (cached) return cached;
  const resp = await fetch(request);
  if (isCacheableResponse(resp)) {
    cache.put(cacheKey, resp.clone()).catch(() => {});
  }
  return resp;
}

function staleWhileRevalidate(cacheName, cacheKey, fetchUrl, event) {
  return caches.open(cacheName).then(async (cache) => {
    const cached = await cache.match(cacheKey);
    const networkPromise = fetch(new Request(fetchUrl, { cache: 'no-cache' }))
      .then((resp) => {
        if (isCacheableResponse(resp)) {
          cache.put(cacheKey, resp.clone()).catch(() => {});
        }
        return resp;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(networkPromise);
      return cached;
    }
    const fresh = await networkPromise;
    if (fresh) return fresh;
    return fetch(fetchUrl);
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(BASE_PATH)) return;
  if (url.searchParams.get('render') === '1' || url.searchParams.get('nosw') === '1') return;

  const rel = url.pathname.slice(BASE_PATH.length);
  if (rel.startsWith('api/') || rel === 'sw.js') return;

  // 1) 入口 HTML 与动态清单：缓存优先秒开 + 后台静默更新
  if (request.mode === 'navigate' || rel === '' || rel === 'index.html') {
    const indexKey = new URL('./index.html', BASE_URL).href;
    event.respondWith(staleWhileRevalidate(CORE_CACHE, indexKey, indexKey, event));
    return;
  }
  if (rel === 'config.json' || rel === 'wasm/bots_manifest.json') {
    const cleanUrl = `${url.origin}${url.pathname}`;
    event.respondWith(staleWhileRevalidate(CORE_CACHE, cleanUrl, cleanUrl, event));
    return;
  }

  // 2) Three.js 与 3D 角色 GLB 模型：独立长效缓存桶（Cache-First）
  if (rel.startsWith('three/') || rel.startsWith('assets/')) {
    event.respondWith(cacheFirst(ASSET_CACHE, request.url, request));
    return;
  }

  // 3) 前端脚本与离线 Wasm 引擎/Bot：随 CORE_VERSION 管理的本地缓存（Cache-First）
  if (rel.startsWith('stage/') || rel.startsWith('wasm/')) {
    event.respondWith(cacheFirst(CORE_CACHE, request.url, request));
  }
});
