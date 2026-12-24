// HexArena 3v3 · Three.js 明亮草地木箱风 3D 渲染器、双持体素武器动画与平滑多视角转播
// 世界坐标转换：1 米 = 40 格 = 4000 毫格；wx = x / 4000，wz = y / 4000，Y 轴向上。

import { individual, guest, lineupMember, lineupName, memberName, teamName } from './roster.mjs?v=20261224.1';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { DEFAULT_VOLUME, StageAudio } from './audio.js';
import { detectHighlights } from './highlights.mjs';
import {
  RATING_ITEM_ROUND_TRIP_MULTIPLIER, commandLabels, computePlayerRating, contributionScores, createReplayDetails,
  damageLabels, hitLabels, parseSeriesManifest, readReplayDetail, reasonLabels, resultLabels, scoreText,
  seriesRunningScore, seriesSides, slotName,
} from './replay-details.js';
import {
  BUILTIN_CHARACTER_MAP, buildProceduralCharacter, resolveCharacterSpec,
} from './voxel-characters.js';
import {
  createLiveTransport, OnlineRoomClient, downloadReplayFile, readLocalBotFile,
} from './live-transport.js?v=20261224.2';
import {
  closeBpModal, getCharSpecById, getKeybinds, hideMatchEndOverlay, initGameUI,
  isKeyFor, isMoveKey, isRemappingKey, openBpSwap, openBpVote, setScreen,
  showMatchEndOverlay, toggleInGameRoster, updateHeroActionBar,
} from './game-ui.js?v=20261224.5';
import { loadAllLocalBots, loadPlayerState } from './player-store.js?v=20261207.8';
import {
  DEFAULT_MOBILE_CFG, MOBILE_CAM_PRESETS, MobileControlsController, bindMultiTouchTap, detectMobileDevice,
  isFullscreenActive, loadInputModePref, saveInputModePref, loadPerfModePref, savePerfModePref,
  loadMobileCfg, saveMobileCfg, resolveTouchMode, resolveLowPerfMode, requestMobileFullscreen,
  toggleMobileFullscreen,
} from './mobile-controls.js?v=20261224.5';

let liveTransport = null;
let activeOnlineClient = null;
let loadedRemoteBots = [];
const uploadedCustomBots = new Map();
let lastReplayExport = { name: '', text: '' };
loadAllLocalBots().then((items) => {
  for (const it of items) {
    if (it?.id && it?.customCode) uploadedCustomBots.set(it.id, it);
  }
});
function ensureLiveTransport(options) {
  if (!liveTransport || options) {
    const next = createLiveTransport(options);
    if (liveTransport?.mode !== next.mode) {
      liveTransport?.terminate();
      liveTransport = next;
    }
  }
  return liveTransport;
}

const SCALE = 4000.0;
const wx = (x) => x / SCALE;
const wz = (y) => y / SCALE;
const mdegToRad = (m) => (m * Math.PI) / 180000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const $ = (id) => document.getElementById(id);

const BODY_NAMES = ['重装', '均衡', '轻盈'];
const WEP_NAMES = ['能量', '狙击', '利刃', '法杖'];
const ULT_NAMES = ['致命激光', '死亡宣告', '鬼魅一击', '神秘祝福'];
const TEAM_COLS = ['#2563eb', '#e11d48'];
const TEAM_GLOW = ['#38bdf8', '#fb7185'];

// ------------------------------------------------------------ WebGL 与明亮日间后期处理
const IS_RENDER_URL = new URLSearchParams(window.location.search).get('render') === '1';
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: IS_RENDER_URL, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xc5e3f8);
scene.fog = new THREE.Fog(0xd5ecfa, 72, 165);

const camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.2, 260);
camera.position.set(0, 32, 34);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 6;
controls.maxDistance = 95;
controls.enabled = false;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1920, 1080), 0.26, 0.45, 0.90);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const grade = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null }, uVig: { value: 0.08 }, uGrain: { value: IS_RENDER_URL ? 0 : 0.006 }, uSeed: { value: 0 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uVig, uGrain, uSeed; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + uSeed*0.618) * 43758.5453); }
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      vec2 q = vUv - 0.5; q.x *= 1.25;
      float v = smoothstep(0.95, 0.25, length(q));
      c *= mix(1.0 - uVig, 1.0, v);
      c += (h(vUv * 1000.0) - 0.5) * uGrain;
      gl_FragColor = vec4(c, 1.0);
    }`,
});
composer.addPass(grade);

function resize(w = window.innerWidth, h = window.innerHeight) {
  const isRender = document.body.classList.contains('render-mode');
  const rw = w;
  const rh = h;
  renderer.setSize(rw, rh, false);
  composer.setSize(rw, rh);
  camera.aspect = rw / rh;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', () => resize());
resize();

// ------------------------------------------------------------ 明亮日间灯光
scene.add(new THREE.HemisphereLight(0xf0f9ff, 0x5f8f47, 1.08));
scene.add(new THREE.AmbientLight(0xffffff, 0.36));
function makeShadowLight(colHex, inten, pos, castShadow = true) {
  const l = new THREE.DirectionalLight(colHex, inten);
  l.position.set(...pos);
  l.castShadow = castShadow;
  if (castShadow) {
    l.shadow.mapSize.set(1536, 1536);
    const c = l.shadow.camera;
    c.left = -30; c.right = 30; c.top = 28; c.bottom = -28; c.near = 2; c.far = 110;
    l.shadow.bias = -0.0004;
    l.shadow.normalBias = 0.02;
  }
  scene.add(l);
  return l;
}
const mainShadowLight = makeShadowLight(0xfff8e7, 2.1, [-18, 36, 16], true);
const fillShadowLight = makeShadowLight(0xdbeafe, 0.78, [22, 26, -16], false);

function applyLiveRenderQuality(isLive) {
  const lowPerf = !IS_RENDER_URL && Boolean(liveState?.lowPerfMode);
  renderer.shadowMap.enabled = !lowPerf;
  mainShadowLight.castShadow = !lowPerf;
  fillShadowLight.castShadow = false;
  const maxDpr = IS_RENDER_URL ? 2 : (lowPerf ? 1.25 : 1.5);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
  resize();
}

// ------------------------------------------------------------ 工具函数与贴图
function canvasTex(cv, srgb = true) {
  const t = new THREE.CanvasTexture(cv);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
function radialTex(size = 128, stops = [[0, 'rgba(255,255,255,1)'], [1, 'rgba(255,255,255,0)']]) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [k, c] of stops) gr.addColorStop(k, c);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  return canvasTex(cv, false);
}
function hash2d(n) {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
const glowRingTex = radialTex(256, [[0, 'rgba(255,255,255,0)'], [0.64, 'rgba(255,255,255,0)'], [0.72, 'rgba(255,255,255,0.9)'], [1, 'rgba(255,255,255,0)']]);
const sparkTex = radialTex(64, [[0, 'rgba(255,255,255,1)'], [0.45, 'rgba(255,255,255,0.5)'], [1, 'rgba(255,255,255,0)']]);
// 柔和圆点粒子贴图（与星芒粒子一致的卡通风格，配合普通混合使鲜红在亮草地上依然清透）
const softDotTex = radialTex(32, [[0, 'rgba(255,255,255,1)'], [0.46, 'rgba(255,255,255,0.92)'], [1, 'rgba(255,255,255,0)']]);

// ------------------------------------------------------------ 程序化地图材质（草地 + 木箱 + 阳光水池）
const arenaGrp = new THREE.Group();
scene.add(arenaGrp);
let zoneRingMat = null, zoneFillMat = null, zoneScanRing = null;
let waterTex1 = null, waterTex2 = null;
let itemMeshes = [];

function clearGroup(g) {
  const geos = new Set();
  const mats = new Set();
  g.traverse((obj) => {
    if (obj.geometry) geos.add(obj.geometry);
    if (obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach((m) => mats.add(m));
      else mats.add(obj.material);
    }
  });
  for (const geo of geos) geo.dispose?.();
  for (const mat of mats) {
    if (mat.map) mat.map.dispose?.();
    if (mat.roughnessMap) mat.roughnessMap.dispose?.();
    if (mat.bumpMap) mat.bumpMap.dispose?.();
    if (mat.emissiveMap && mat.emissiveMap !== mat.map) mat.emissiveMap.dispose?.();
    mat.dispose?.();
  }
  if (waterTex1) {
    waterTex1._clones?.forEach((t) => t.dispose?.());
    waterTex1.dispose?.();
    waterTex1 = null;
  }
  if (waterTex2) {
    waterTex2._clones?.forEach((t) => t.dispose?.());
    waterTex2.dispose?.();
    waterTex2 = null;
  }
  while (g.children.length) g.remove(g.children[0]);
}

function makeGrassTextures(map, R, H) {
  const S = 2048;
  const cv = document.createElement('canvas'); cv.width = S; cv.height = S;
  const g = cv.getContext('2d');
  const rCv = document.createElement('canvas'); rCv.width = S; rCv.height = S;
  const rg = rCv.getContext('2d');

  const cx = (x) => ((x + R) / (2 * R)) * S;
  const cz = (z) => ((z + H) / (2 * H)) * S;

  // 1. 亮绿草地基底 + 球场风修剪条纹
  g.fillStyle = '#4ea843';
  g.fillRect(0, 0, S, S);
  rg.fillStyle = '#e0e0e0';
  rg.fillRect(0, 0, S, S);

  const stripes = 24;
  const sw = S / stripes;
  for (let i = 0; i < stripes; i++) {
    g.fillStyle = (i & 1) ? 'rgba(255, 255, 220, 0.08)' : 'rgba(20, 75, 25, 0.07)';
    g.fillRect(0, i * sw, S, sw);
  }

  // 2. 草叶细节噪点
  const img = g.getImageData(0, 0, S, S);
  const d = img.data;
  let seed = 13579;
  for (let p = 0; p < d.length; p += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    const r = ((seed >>> 16) & 255) / 255 - 0.5;
    d[p] = clamp(d[p] * (1 + r * 0.14), 0, 255);
    d[p + 1] = clamp(d[p + 1] * (1 + r * 0.17), 0, 255);
    d[p + 2] = clamp(d[p + 2] * (1 + r * 0.12), 0, 255);
  }
  g.putImageData(img, 0, 0);

  // 3. 自然光斑与草地明暗变化
  for (let i = 0; i < 85; i++) {
    const x = hash2d(i * 3 + 1) * S, y = hash2d(i * 3 + 2) * S, rad = (0.04 + hash2d(i * 3 + 3) * 0.09) * S;
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, hash2d(i * 7) < 0.5 ? 'rgba(30, 80, 20, 0.07)' : 'rgba(210, 240, 140, 0.06)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }

  // 4. 中央占领区微踩踏沙土感
  const zx = wx(map.zone.x), zz = wz(map.zone.y), zr = wx(map.zone.r);
  const zPx = cx(zx), zPy = cz(zz), zPr = (zr / (2 * R)) * S;
  const zGr = g.createRadialGradient(zPx, zPy, zPr * 0.2, zPx, zPy, zPr * 1.15);
  zGr.addColorStop(0, 'rgba(170, 165, 110, 0.18)');
  zGr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = zGr;
  g.beginPath(); g.arc(zPx, zPy, zPr * 1.15, 0, Math.PI * 2); g.fill();

  // 5. 洁白场地边界线与中线
  g.save();
  g.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  g.lineWidth = 7;
  const hexPts = [[R, 0], [R / 2, H], [-R / 2, H], [-R, 0], [-R / 2, -H], [R / 2, -H]];
  g.beginPath();
  hexPts.forEach(([x, z], i) => {
    const px = cx(x * 0.968), py = cz(z * 0.968);
    if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
  });
  g.closePath();
  g.stroke();

  g.strokeStyle = 'rgba(255, 255, 255, 0.52)';
  g.lineWidth = 5;
  g.setLineDash([24, 16]);
  g.beginPath(); g.moveTo(0, S * 0.5); g.lineTo(S, S * 0.5); g.stroke();
  g.setLineDash([]);

  g.beginPath(); g.arc(zPx, zPy, zPr, 0, Math.PI * 2); g.stroke();
  g.restore();

  return { map: canvasTex(cv), roughnessMap: canvasTex(rCv, false) };
}

function makeWaterTexture(invertPhase = false) {
  const S = 512;
  const cv = document.createElement('canvas'); cv.width = S; cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = invertPhase ? '#0ea5e9' : '#38bdf8';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 52; i++) {
    const x = hash2d(i * 19 + (invertPhase ? 700 : 3)) * S;
    const y = hash2d(i * 37 + (invertPhase ? 1200 : 5)) * S;
    const rad = 24 + hash2d(i * 53) * 48;
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        const gr = g.createRadialGradient(x + ox, y + oy, rad * 0.2, x + ox, y + oy, rad);
        gr.addColorStop(0, 'rgba(255, 255, 255, 0.0)');
        gr.addColorStop(0.65, invertPhase ? 'rgba(224, 242, 254, 0.38)' : 'rgba(255, 255, 255, 0.45)');
        gr.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
        g.fillStyle = gr;
        g.beginPath(); g.arc(x + ox, y + oy, rad, 0, Math.PI * 2); g.fill();
      }
    }
  }
  const tex = canvasTex(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makeWoodCrateTextures() {
  const S = 512;
  const cv = document.createElement('canvas'); cv.width = S; cv.height = S;
  const g = cv.getContext('2d');
  const bCv = document.createElement('canvas'); bCv.width = S; bCv.height = S;
  const bg = bCv.getContext('2d');

  // 1. 暖橡木木板底色与木纹条
  g.fillStyle = '#c4864b';
  g.fillRect(0, 0, S, S);
  bg.fillStyle = '#888888';
  bg.fillRect(0, 0, S, S);

  const planks = 6;
  const ph = S / planks;
  for (let i = 0; i < planks; i++) {
    const shade = (hash2d(i * 23) - 0.5) * 20;
    g.fillStyle = `rgb(${194 + shade}, ${134 + shade * 0.7}, ${75 + shade * 0.5})`;
    g.fillRect(0, i * ph + 2, S, ph - 4);
    // 木纹丝
    g.strokeStyle = 'rgba(110, 62, 24, 0.22)';
    g.lineWidth = 2;
    for (let k = 0; k < 5; k++) {
      const yy = i * ph + 10 + k * 14 + hash2d(i * 17 + k) * 6;
      g.beginPath(); g.moveTo(0, yy); g.lineTo(S, yy + (hash2d(k * 9) - 0.5) * 8); g.stroke();
    }
    // 板缝凹槽
    g.fillStyle = '#6f3e19';
    g.fillRect(0, i * ph, S, 4);
    bg.fillStyle = '#262626';
    bg.fillRect(0, i * ph, S, 5);
  }

  // 2. 斜向加固木撑条
  const drawBeam = (x0, y0, x1, y1, w) => {
    g.save();
    g.strokeStyle = '#a46934';
    g.lineWidth = w;
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    g.strokeStyle = '#6a3b18';
    g.lineWidth = 4;
    g.strokeRect(4, 4, S - 8, S - 8);
    g.restore();

    bg.save();
    bg.strokeStyle = '#cbcbcb';
    bg.lineWidth = w;
    bg.beginPath(); bg.moveTo(x0, y0); bg.lineTo(x1, y1); bg.stroke();
    bg.restore();
  };
  drawBeam(32, S - 32, S - 32, 32, 54);

  // 3. 四周加厚木框与铁包角铆钉
  g.fillStyle = '#a66c36';
  g.fillRect(0, 0, S, 44); g.fillRect(0, S - 44, S, 44);
  g.fillRect(0, 0, 44, S); g.fillRect(S - 44, 0, 44, S);
  g.strokeStyle = '#5c3415'; g.lineWidth = 5;
  g.strokeRect(44, 44, S - 88, S - 88);
  g.strokeRect(2, 2, S - 4, S - 4);

  bg.fillStyle = '#d4d4d4';
  bg.fillRect(0, 0, S, 44); bg.fillRect(0, S - 44, S, 44);
  bg.fillRect(0, 0, 44, S); bg.fillRect(S - 44, 0, 44, S);

  // 四角铁钉
  g.fillStyle = '#334155';
  bg.fillStyle = '#ffffff';
  for (const px of [22, S - 22]) {
    for (const py of [22, S - 22]) {
      g.beginPath(); g.arc(px, py, 8, 0, Math.PI * 2); g.fill();
      bg.beginPath(); bg.arc(px, py, 8, 0, Math.PI * 2); bg.fill();
    }
  }

  const map = canvasTex(cv);
  const bumpMap = canvasTex(bCv, false);
  return { map, bumpMap };
}

function buildArena(map) {
  clearGroup(arenaGrp);
  itemMeshes = [];

  const R = wx(map.hex_r || 100000);
  const H = wx(map.hex_h || 86600);

  // 明亮浅石板外围广场
  const outer = new THREE.Mesh(new THREE.PlaneGeometry(180, 160), new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.92 }));
  outer.rotation.x = -Math.PI / 2;
  outer.position.y = -0.05;
  outer.receiveShadow = true;
  arenaGrp.add(outer);

  // 六边形亮绿草地
  const hexVerts = [
    [R, 0], [R / 2, H], [-R / 2, H], [-R, 0], [-R / 2, -H], [R / 2, -H]
  ];
  const shape = new THREE.Shape();
  hexVerts.forEach(([x, z], i) => (i ? shape.lineTo(x, z) : shape.moveTo(x, z)));
  shape.closePath();

  const floorTex = makeGrassTextures(map, R, H);
  const floorGeo = new THREE.ShapeGeometry(shape, 1);
  const pos = floorGeo.attributes.position;
  const uv = floorGeo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getY(i);
    pos.setXYZ(i, x, 0, z);
    uv.setXY(i, (x + R) / (2 * R), 1 - (z + H) / (2 * H));
  }
  floorGeo.index && floorGeo.index.array.reverse();
  floorGeo.computeVertexNormals();
  const floorMesh = new THREE.Mesh(floorGeo, new THREE.MeshStandardMaterial({
    map: floorTex.map, roughnessMap: floorTex.roughnessMap, roughness: 0.88, metalness: 0.04
  }));
  floorMesh.receiveShadow = true;
  arenaGrp.add(floorMesh);

  // 清爽浅色体育场围栏 + 6 座角柱
  const railMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.45, metalness: 0.15 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x38bdf8, emissiveIntensity: 0.45 });
  const postMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4, metalness: 0.35 });
  for (let i = 0; i < 6; i++) {
    const [x0, z0] = hexVerts[i];
    const [x1, z1] = hexVerts[(i + 1) % 6];
    const len = Math.hypot(x1 - x0, z1 - z0);
    const ang = Math.atan2(z1 - z0, x1 - x0);
    const grp = new THREE.Group();
    grp.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
    grp.rotation.y = -ang;
    const wall = new THREE.Mesh(new THREE.BoxGeometry(len + 0.3, 0.68, 0.36), railMat);
    wall.position.y = 0.34;
    wall.castShadow = true; wall.receiveShadow = true;
    grp.add(wall);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(len + 0.32, 0.08, 0.40), rimMat);
    strip.position.y = 0.71;
    grp.add(strip);
    arenaGrp.add(grp);

    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 1.35, 12), postMat);
    post.position.set(x0, 0.675, z0);
    post.castShadow = true;
    arenaGrp.add(post);
  }

  // 出生点半圆（A 在 -H 朝地图中心 +Z 伸入，B 在 +H 朝地图中心 -Z 伸入）
  const sr = wx(map.spawn_r || 18000);
  for (const [side, zPos, cHex] of [[0, -H, 0x2563eb], [1, H, 0xe11d48]]) {
    const thetaStart = side === 0 ? Math.PI : 0;
    const semi = new THREE.CircleGeometry(sr, 48, thetaStart, Math.PI);
    const sm = new THREE.Mesh(semi, new THREE.MeshBasicMaterial({ color: cHex, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false }));
    sm.rotation.x = -Math.PI / 2;
    sm.position.set(0, 0.015, zPos);
    arenaGrp.add(sm);
    const ring = new THREE.Mesh(new THREE.RingGeometry(sr - 0.14, sr, 48, 1, thetaStart, Math.PI),
      new THREE.MeshBasicMaterial({ color: cHex, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(0, 0.022, zPos);
    arenaGrp.add(ring);
  }

  // 占领区（正中央）+ 旋转扫描环
  const zx = wx(map.zone.x), zz = wz(map.zone.y), zr = wx(map.zone.r);
  zoneFillMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.14, depthWrite: false });
  const zfill = new THREE.Mesh(new THREE.CircleGeometry(zr, 64), zoneFillMat);
  zfill.rotation.x = -Math.PI / 2;
  zfill.position.set(zx, 0.014, zz);
  arenaGrp.add(zfill);

  zoneRingMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x94a3b8, emissiveIntensity: 0.85 });
  const zring = new THREE.Mesh(new THREE.RingGeometry(zr - 0.18, zr, 64), zoneRingMat);
  zring.rotation.x = -Math.PI / 2;
  zring.position.set(zx, 0.024, zz);
  arenaGrp.add(zring);

  zoneScanRing = new THREE.Group();
  zoneScanRing.position.set(zx, 0.028, zz);
  for (let a = 0; a < 4; a++) {
    const arc = new THREE.Mesh(new THREE.RingGeometry(zr - 0.52, zr - 0.34, 20, 1, a * Math.PI / 2, Math.PI / 4),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, side: THREE.DoubleSide }));
    arc.rotation.x = -Math.PI / 2;
    zoneScanRing.add(arc);
  }
  arenaGrp.add(zoneScanRing);

  // 木箱子风格墙体（按矩形长宽自动切分为紧贴排列的立体木箱，使用 InstancedMesh 合批减少 Draw Call）
  const crateTex = makeWoodCrateTextures();
  const crateMat = new THREE.MeshStandardMaterial({
    map: crateTex.map, bumpMap: crateTex.bumpMap, bumpScale: 0.04, roughness: 0.72, metalness: 0.06
  });
  const crateTransforms = [];
  const ch = 1.45;
  for (const [x0, y0, x1, y1] of map.walls) {
    const w = wx(x1 - x0), d = wz(y1 - y0);
    const nx = Math.max(1, Math.round(w / 1.5));
    const nz = Math.max(1, Math.round(d / 1.5));
    const cw = w / nx, cd = d / nz;
    for (let ix = 0; ix < nx; ix++) {
      for (let iz = 0; iz < nz; iz++) {
        crateTransforms.push([
          wx(x0) + (ix + 0.5) * cw,
          ch * 0.5,
          wz(y0) + (iz + 0.5) * cd,
          cw - 0.03,
          ch,
          cd - 0.03,
        ]);
      }
    }
  }
  if (crateTransforms.length > 0) {
    const crateInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), crateMat, crateTransforms.length);
    crateInst.castShadow = true;
    crateInst.receiveShadow = true;
    const dummy = new THREE.Object3D();
    crateTransforms.forEach(([bx, by, bz, sx, sy, sz], i) => {
      dummy.position.set(bx, by, bz);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      crateInst.setMatrixAt(i, dummy.matrix);
    });
    crateInst.instanceMatrix.needsUpdate = true;
    arenaGrp.add(crateInst);
  }

  // 清澈阳光水池（暖沙石池底 + 木石边框 + 双层亮蓝动态水波）
  waterTex1 = makeWaterTexture(false);
  waterTex2 = makeWaterTexture(true);
  const poolBedMat = new THREE.MeshStandardMaterial({ color: 0x1e6091, roughness: 0.85 });
  const poolRimMat = new THREE.MeshStandardMaterial({ color: 0xd6bfa3, roughness: 0.72, metalness: 0.05 });
  const waterMat1 = new THREE.MeshStandardMaterial({
    map: waterTex1, emissive: 0x38bdf8, emissiveMap: waterTex1, emissiveIntensity: 0.28,
    roughness: 0.14, metalness: 0.1, transparent: true, opacity: 0.82
  });
  const waterMat2 = new THREE.MeshStandardMaterial({
    map: waterTex2, emissive: 0xbae6fd, emissiveMap: waterTex2, emissiveIntensity: 0.25,
    roughness: 0.1, metalness: 0.08, transparent: true, opacity: 0.44, depthWrite: false
  });
  for (const [x0, y0, x1, y1] of map.waters) {
    const w = wx(x1 - x0), d = wz(y1 - y0);
    const cx = wx((x0 + x1) / 2), cz = wz((y0 + y1) / 2);

    const bed = new THREE.Mesh(new THREE.PlaneGeometry(w, d), poolBedMat);
    bed.rotation.x = -Math.PI / 2;
    bed.position.set(cx, 0.008, cz);
    bed.receiveShadow = true;
    arenaGrp.add(bed);

    const t1 = waterTex1.clone(); t1.repeat.set(Math.max(1, w / 2.0), Math.max(1, d / 2.0)); t1.needsUpdate = true;
    const m1 = waterMat1.clone(); m1.map = t1; m1.emissiveMap = t1;
    const layer1 = new THREE.Mesh(new THREE.PlaneGeometry(w, d), m1);
    layer1.rotation.x = -Math.PI / 2;
    layer1.position.set(cx, 0.026, cz);
    arenaGrp.add(layer1);

    const t2 = waterTex2.clone(); t2.repeat.set(Math.max(1, w / 1.7), Math.max(1, d / 1.7)); t2.needsUpdate = true;
    const m2 = waterMat2.clone(); m2.map = t2; m2.emissiveMap = t2;
    const layer2 = new THREE.Mesh(new THREE.PlaneGeometry(w, d), m2);
    layer2.rotation.x = -Math.PI / 2;
    layer2.position.set(cx, 0.036, cz);
    arenaGrp.add(layer2);

    if (!waterTex1._clones) waterTex1._clones = [];
    if (!waterTex2._clones) waterTex2._clones = [];
    waterTex1._clones.push(t1);
    waterTex2._clones.push(t2);

    const rimT = 0.15, rimH = 0.11;
    for (const sz of [-1, 1]) {
      const rb = new THREE.Mesh(new THREE.BoxGeometry(w + rimT * 2, rimH, rimT), poolRimMat);
      rb.position.set(cx, rimH * 0.5, cz + sz * (d * 0.5 + rimT * 0.5));
      rb.receiveShadow = true; rb.castShadow = true;
      arenaGrp.add(rb);
    }
    for (const sx of [-1, 1]) {
      const rb = new THREE.Mesh(new THREE.BoxGeometry(rimT, rimH, d), poolRimMat);
      rb.position.set(cx + sx * (w * 0.5 + rimT * 0.5), rimH * 0.5, cz);
      rb.receiveShadow = true; rb.castShadow = true;
      arenaGrp.add(rb);
    }
  }

  // 道具点（生命 / 充能）
  for (const it of map.items) {
    const ix = wx(it.x), iz = wz(it.y), ir = wx(it.r);
    const colHex = it.kind === 0 ? 0x16a34a : 0x9333ea;
    const baseRing = new THREE.Mesh(new THREE.RingGeometry(ir - 0.09, ir, 36),
      new THREE.MeshBasicMaterial({ color: colHex, transparent: true, opacity: 0.72, side: THREE.DoubleSide }));
    baseRing.rotation.x = -Math.PI / 2;
    baseRing.position.set(ix, 0.02, iz);
    arenaGrp.add(baseRing);

    const gem = new THREE.Mesh(
      it.kind === 0 ? new THREE.OctahedronGeometry(0.38, 0) : new THREE.DodecahedronGeometry(0.36, 0),
      new THREE.MeshStandardMaterial({ color: colHex, emissive: colHex, emissiveIntensity: 0.9, roughness: 0.25, metalness: 0.25 })
    );
    gem.position.set(ix, 0.65, iz);
    gem.castShadow = true;
    arenaGrp.add(gem);
    itemMeshes.push({ kind: it.kind, gem, baseRing });
  }
}

// ------------------------------------------------------------ 体素武器工厂（沿局部 -Y 为枪口/刃尖，法杖向上，支持主技能红光强化）
function buildVoxelWeapon(wType, teamCol) {
  const wg = new THREE.Group();
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.55 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.7 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.3, metalness: 0.65 });
  const glowAuraMat = new THREE.MeshBasicMaterial({
    color: 0xff2222, transparent: true, opacity: 0.44, blending: THREE.AdditiveBlending, depthWrite: false
  });
  const empMats = [];
  const trackEmp = (mat) => {
    empMats.push({
      mat,
      baseCol: mat.color.getHex(),
      baseEmi: mat.emissive.getHex(),
      baseInt: mat.emissiveIntensity
    });
  };

  if (wType === 0) {
    // 能量弹：平行套在手上的哆啦A梦空气炮炮管（沿 -Y 向前下方伸出）
    const bandMat = new THREE.MeshStandardMaterial({ color: teamCol, emissive: teamCol, emissiveIntensity: 0.85, roughness: 0.25 });
    const coreMat = new THREE.MeshStandardMaterial({ color: teamCol, emissive: teamCol, emissiveIntensity: 0.95, roughness: 0.2 });
    trackEmp(bandMat); trackEmp(coreMat);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.088, 0.31, 16), steelMat);
    sleeve.position.set(0, -0.20, 0.0);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.082, 0.065, 16), bandMat);
    band.position.set(0, -0.18, 0.0);
    const muzzleRim = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.086, 0.055, 16), darkMat);
    muzzleRim.position.set(0, -0.355, 0.0);
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.025, 16), coreMat);
    core.position.set(0, -0.378, 0.0);
    const empGlow = new THREE.Mesh(new THREE.CylinderGeometry(0.112, 0.118, 0.37, 16), glowAuraMat);
    empGlow.position.set(0, -0.22, 0.0);
    empGlow.visible = false;
    wg.add(sleeve, band, muzzleRim, core, empGlow);
    return { wg, bladeMat: null, empMats, empGlow };
  }
  if (wType === 1) {
    // 狙击枪：明显枪托 + 长黑钢枪管 + 高立瞄准镜 + 发光枪口环
    const scopeMat = new THREE.MeshStandardMaterial({ color: teamCol, emissive: teamCol, emissiveIntensity: 0.85, roughness: 0.25 });
    trackEmp(scopeMat);
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.18, 0.09), darkMat);
    stock.position.set(0, -0.07, 0.035);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.20, 0.105), steelMat);
    body.position.set(0, -0.21, 0.045);
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.28, 0.052), darkMat);
    barrel.position.set(0, -0.39, 0.045);
    const scopeMount = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.14, 0.058), scopeMat);
    scopeMount.position.set(0, -0.20, 0.115);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.052, 0.078), scopeMat);
    tip.position.set(0, -0.51, 0.045);
    const empGlow = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.56, 0.145), glowAuraMat);
    empGlow.position.set(0, -0.27, 0.055);
    empGlow.visible = false;
    wg.add(stock, body, barrel, scopeMount, tip, empGlow);
    return { wg, bladeMat: null, empMats, empGlow };
  }
  if (wType === 2) {
    // 刀：加厚加长高辨识度战刃（护手 + 宽刃背 + 发光刃锋，强力击亮红光）
    const bladeGrp = new THREE.Group();
    bladeGrp.position.set(0, -0.20, 0.03);
    bladeGrp.rotation.x = -0.18;
    const pommel = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.05, 0.075), goldMat);
    pommel.position.set(0, 0.07, 0);
    const hilt = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.13, 0.062), darkMat);
    hilt.position.set(0, 0.0, 0);
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.045, 0.11), goldMat);
    guard.position.set(0, -0.075, 0.01);
    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9, emissive: 0x38bdf8, emissiveIntensity: 0.45, metalness: 0.72, roughness: 0.18
    });
    trackEmp(bladeMat);
    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.40, 0.055), steelMat);
    spine.position.set(0, -0.275, -0.005);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.064, 0.42, 0.078), bladeMat);
    edge.position.set(0, -0.285, 0.035);
    const empGlow = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.48, 0.14), glowAuraMat);
    empGlow.position.set(0, -0.28, 0.02);
    empGlow.visible = false;
    bladeGrp.add(pommel, hilt, guard, spine, edge, empGlow);
    wg.add(bladeGrp);
    return { wg, bladeMat, empMats, empGlow };
  }
  // 法杖：手臂向前 90° (-Math.PI/2) 时，staffGrp 旋转 +Math.PI/2 让法杖笔直朝上 (+Y)
  const staffGrp = new THREE.Group();
  staffGrp.position.set(0, -0.22, 0.0);
  staffGrp.rotation.x = Math.PI / 2;
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.65 });
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.042, 0.60, 10), woodMat);
  shaft.position.set(0, 0.08, 0);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.050, 0.06, 12), goldMat);
  collar.position.set(0, 0.36, 0);
  const gemMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x4ade80, emissiveIntensity: 1.15, roughness: 0.18 });
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), gemMat);
  gem.position.set(0, 0.47, 0);
  staffGrp.add(shaft, collar, gem);
  wg.add(staffGrp);
  return { wg, bladeMat: gemMat, empMats, empGlow: null, staffGrp };
}

// ------------------------------------------------------------ 角色实体池与体素模型加载
const unitObjs = [];
const projMeshes = [];
const laserMeshes = [];

const gltfLoader = new GLTFLoader();
const glbCache = new Map();

function pickCharSpec(name) {
  return resolveCharacterSpec(name);
}

function charSpecCacheKey(spec) {
  return spec.kind === 'glb' ? spec.url : `procedural:${spec.proceduralId}`;
}

function loadGlb(url) {
  if (glbCache.has(url)) return glbCache.get(url);
  const prom = new Promise((res, rej) => gltfLoader.load(url, res, undefined, rej));
  glbCache.set(url, prom);
  return prom;
}

function buildFallbackVoxel(teamCol, rad) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: teamCol, roughness: 0.5 });
  const torso = new THREE.Mesh(new THREE.BoxGeometry(rad * 1.0, rad * 1.1, rad * 0.7), mat);
  torso.position.y = rad * 0.55; torso.castShadow = true;
  const head = new THREE.Mesh(new THREE.BoxGeometry(rad * 1.1, rad * 1.0, rad * 1.1), mat);
  head.position.y = rad * 1.55; head.castShadow = true;
  g.add(torso); g.add(head);
  return { root: g, parts: {}, mats: [mat], topY: rad * 2.2 };
}

function upgradeTightFaceToChevrons(faceTightMesh, mats) {
  if (!faceTightMesh || !faceTightMesh.isMesh || !faceTightMesh.geometry) return;
  const geo = faceTightMesh.geometry.clone();
  faceTightMesh.geometry = geo;
  const posAttr = geo.attributes.position;
  const colAttr = geo.attributes.color;
  const idxAttr = geo.index;
  if (!posAttr || posAttr.count < 48 || !idxAttr) return;

  for (let i = 0; i < 48; i++) {
    const y = posAttr.getY(i);
    if (y < 0.08 || y > 0.18) return;
  }

  const eyeColor = new THREE.Color(0x1e293b);
  if (colAttr && colAttr.count > 0) eyeColor.fromBufferAttribute(colAttr, 0);

  const oldIdx = idxAttr.array;
  const kept = [];
  for (let i = 0; i < oldIdx.length; i += 3) {
    const a = oldIdx[i], b = oldIdx[i + 1], c = oldIdx[i + 2];
    if (a >= 48 && b >= 48 && c >= 48) kept.push(a, b, c);
  }
  geo.setIndex(kept);

  const cy = 0.138;
  const xIn = 0.057;
  const xOut = 0.152;
  const halfH = 0.054;
  const thick = 0.027;
  const slope = halfH / (xOut - xIn);
  const tv = thick * Math.hypot(1, slope);
  const xNotch = xIn + tv / slope;
  const extrudeOpts = { depth: 0.0147, bevelEnabled: false };

  const eyeMat = new THREE.MeshStandardMaterial({
    color: eyeColor,
    roughness: 0.92,
    metalness: 0.0
  });
  mats.push(eyeMat);

  // 右眼 <（+X 侧，尖端朝向鼻梁 -X）
  const rightShape = new THREE.Shape();
  rightShape.moveTo(xOut, cy + halfH);
  rightShape.lineTo(xIn, cy);
  rightShape.lineTo(xOut, cy - halfH);
  rightShape.lineTo(xOut, cy - halfH + tv);
  rightShape.lineTo(xNotch, cy);
  rightShape.lineTo(xOut, cy + halfH - tv);
  rightShape.closePath();

  // 左眼 >（-X 侧，尖端朝向鼻梁 +X）
  const leftShape = new THREE.Shape();
  leftShape.moveTo(-xOut, cy + halfH);
  leftShape.lineTo(-xOut, cy + halfH - tv);
  leftShape.lineTo(-xNotch, cy);
  leftShape.lineTo(-xOut, cy - halfH + tv);
  leftShape.lineTo(-xOut, cy - halfH);
  leftShape.lineTo(-xIn, cy);
  leftShape.closePath();

  for (const shp of [leftShape, rightShape]) {
    const m = new THREE.Mesh(new THREE.ExtrudeGeometry(shp, extrudeOpts), eyeMat);
    m.position.z = 0.238;
    m.castShadow = false;
    m.receiveShadow = true;
    faceTightMesh.add(m);
  }
}

async function createVoxelCharacter(pl, p, teamCol, rad) {
  const spec = pl.charSpec || pickCharSpec(pl.name);
  pl.charSpec = spec;
  const sc = pl.body === 0 ? 1.85 : (pl.body === 1 ? 1.4 : 1.05);
  if (spec.kind === 'procedural') {
    const built = buildProceduralCharacter(spec.proceduralId);
    if (built) {
      built.root.scale.setScalar(sc);
      built.root.rotation.y = Math.PI / 2;
      return {
        root: built.root,
        parts: built.parts,
        mats: built.mats,
        topY: sc * (built.topY || 0.98) + 0.08,
        spec,
      };
    }
  }
  const url = spec.url;
  try {
    const gltf = await loadGlb(url);
    const model = gltf.scene.clone(true);
    model.scale.setScalar(sc);
    model.rotation.y = Math.PI / 2;

    const parts = {};
    const mats = [];
    const seenMat = new Map();
    model.traverse((node) => {
      if (node.name) parts[node.name] = node;
      if (node.isMesh) {
        node.castShadow = true;
        node.receiveShadow = true;
        if (node.material) {
          if (!seenMat.has(node.material)) {
            const cm = node.material.clone();
            seenMat.set(node.material, cm);
            mats.push(cm);
          }
          node.material = seenMat.get(node.material);
        }
      }
    });
    if (parts.face_tight) {
      parts.face_tight.position.set(0, 0, 0);
      parts.face_tight.visible = false;
      upgradeTightFaceToChevrons(parts.face_tight, mats);
    }
    if (parts.face_happy) { parts.face_happy.position.set(0, 0, 0); parts.face_happy.visible = false; }
    if (parts.face_open) { parts.face_open.position.set(0, 0, 0); parts.face_open.visible = true; }
    return { root: model, parts, mats, topY: sc * 0.96 + 0.08, spec };
  } catch (err) {
    console.warn('加载体素模型失败，使用兜底方块:', url, err);
    return buildFallbackVoxel(teamCol, rad);
  }
}

function makeDashedTex() {
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 16;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, 64, 16);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 36, 16);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(35, 1);
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const portraitCache = new Map();
const _prevClearColor = new THREE.Color();
const PORTRAIT_SIZE = 128;
const PORTRAIT_SRGB_LUT = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  // 温和亮度映射 + sRGB 编码：既保持高光体素立体层次，又消除离屏线性输出发暗的问题
  const x = (i / 255) * 1.08;
  const lin = clamp((x * (1.0 + 0.18 * x)) / (1.0 + 0.26 * x), 0, 1);
  const srgb = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
  PORTRAIT_SRGB_LUT[i] = Math.round(clamp(srgb, 0, 1) * 255);
}
let portraitRT = null, portraitScene = null, portraitCam = null, portraitPixels = null, portraitCanvas = null, portraitCtx = null;

function portraitFallbackSvg(team) {
  const col = team === 0 ? '#38bdf8' : '#fb7185';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="24" r="13" fill="${col}"/><path d="M14 54c0-10 8-17 18-17s18 7 18 17" fill="${col}" opacity="0.85"/></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

async function renderCharPortrait(specInput, body, team) {
  const spec = typeof specInput === 'string' ? pickCharSpec(specInput) : specInput;
  const key = `${charSpecCacheKey(spec)}|${body}|${team}`;
  if (portraitCache.has(key)) return portraitCache.get(key);
  let procBuilt = null;
  try {
    let model = null;
    if (spec.kind === 'procedural') {
      procBuilt = buildProceduralCharacter(spec.proceduralId);
      if (!procBuilt) throw new Error(`unknown procedural char: ${spec.proceduralId}`);
      model = procBuilt.root;
    } else {
      const gltf = await loadGlb(spec.url);
      model = gltf.scene.clone(true);
    }
    if (!portraitRT) {
      portraitRT = new THREE.WebGLRenderTarget(PORTRAIT_SIZE, PORTRAIT_SIZE, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: true });
      portraitScene = new THREE.Scene();
      portraitScene.add(new THREE.AmbientLight(0xffffff, 0.52));
      portraitScene.add(new THREE.HemisphereLight(0xf8fafc, 0x94a3b8, 1.05));
      const keyLight = new THREE.DirectionalLight(0xfffaf0, 1.45);
      keyLight.position.set(1.8, 3.0, 3.2);
      portraitScene.add(keyLight);
      const fillLight = new THREE.DirectionalLight(0xe0f2fe, 0.65);
      fillLight.position.set(-2.4, 1.6, 2.2);
      portraitScene.add(fillLight);
      const rimLight = new THREE.DirectionalLight(0xffffff, 0.42);
      rimLight.position.set(0.0, 2.4, -2.6);
      portraitScene.add(rimLight);
      portraitCam = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
      portraitPixels = new Uint8Array(PORTRAIT_SIZE * PORTRAIT_SIZE * 4);
      portraitCanvas = document.createElement('canvas');
      portraitCanvas.width = PORTRAIT_SIZE; portraitCanvas.height = PORTRAIT_SIZE;
      portraitCtx = portraitCanvas.getContext('2d');
    }
    const sc = body === 0 ? 1.85 : (body === 1 ? 1.4 : 1.05);
    model.scale.setScalar(sc);
    model.rotation.y = 0.34;
    model.traverse((n) => {
      if (n.name === 'face_tight' || n.name === 'face_happy') { n.position.set(0, 0, 0); n.visible = false; }
      if (n.name === 'face_open') { n.position.set(0, 0, 0); n.visible = true; }
    });
    const baseGeo = new THREE.CylinderGeometry(0.55 * sc, 0.60 * sc, 0.06, 24);
    const baseMat = new THREE.MeshStandardMaterial({
      color: team === 0 ? 0x38bdf8 : 0xfb7185,
      emissive: team === 0 ? 0x0ea5e9 : 0xf43f5e,
      emissiveIntensity: 0.25,
      roughness: 0.42,
      metalness: 0.05,
    });
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.position.y = -0.03;
    const holder = new THREE.Group();
    holder.add(baseMesh, model);
    portraitScene.add(holder);

    const h = sc * (procBuilt?.topY || 0.96);
    portraitCam.position.set(0.18 * sc, h * 0.62, 2.05 * sc);
    portraitCam.lookAt(0, h * 0.50, 0);

    const prevTarget = renderer.getRenderTarget();
    renderer.getClearColor(_prevClearColor);
    const prevAlpha = renderer.getClearAlpha();
    const prevShadow = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    renderer.setRenderTarget(portraitRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, true);
    renderer.render(portraitScene, portraitCam);
    renderer.readRenderTargetPixels(portraitRT, 0, 0, PORTRAIT_SIZE, PORTRAIT_SIZE, portraitPixels);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(_prevClearColor, prevAlpha);
    renderer.shadowMap.enabled = prevShadow;

    portraitScene.remove(holder);
    baseGeo.dispose();
    baseMat.dispose();
    if (procBuilt) {
      procBuilt.root.traverse((obj) => { if (obj.geometry) obj.geometry.dispose?.(); });
      for (const m of procBuilt.mats) m.dispose?.();
    }

    const imgData = portraitCtx.createImageData(PORTRAIT_SIZE, PORTRAIT_SIZE);
    const out = imgData.data;
    const rowBytes = PORTRAIT_SIZE * 4;
    for (let y = 0; y < PORTRAIT_SIZE; y++) {
      const srcOff = (PORTRAIT_SIZE - 1 - y) * rowBytes;
      const dstOff = y * rowBytes;
      for (let x = 0; x < rowBytes; x += 4) {
        const a = portraitPixels[srcOff + x + 3];
        if (a > 0) {
          out[dstOff + x] = PORTRAIT_SRGB_LUT[portraitPixels[srcOff + x]];
          out[dstOff + x + 1] = PORTRAIT_SRGB_LUT[portraitPixels[srcOff + x + 1]];
          out[dstOff + x + 2] = PORTRAIT_SRGB_LUT[portraitPixels[srcOff + x + 2]];
          out[dstOff + x + 3] = a;
        }
      }
    }
    portraitCtx.putImageData(imgData, 0, 0);
    const outUrl = portraitCanvas.toDataURL('image/png');
    portraitCache.set(key, outUrl);
    return outUrl;
  } catch (_) {
    const fb = portraitFallbackSvg(team);
    portraitCache.set(key, fb);
    return fb;
  }
}

async function buildUnits(players) {
  for (const u of unitObjs) {
    scene.remove(u.grp);
    scene.remove(u.sp);
  }
  unitObjs.length = 0;

  const builtChars = await Promise.all(players.map((pl, p) => {
    const teamCol = new THREE.Color(TEAM_COLS[pl.team]);
    const rad = pl.body === 0 ? wx(1500) : (pl.body === 1 ? wx(1000) : wx(600));
    return createVoxelCharacter(pl, p, teamCol, rad);
  }));

  if (!document.body.classList.contains('render-mode')) {
    const portraitUrls = await Promise.all(players.map((pl) => renderCharPortrait(pl.charSpec || pickCharSpec(pl.name), pl.body, pl.team)));
    for (let p = 0; p < 6; p++) players[p].portraitUrl = portraitUrls[p];
  }

  for (let p = 0; p < 6; p++) {
    const pl = players[p];
    const teamCol = new THREE.Color(TEAM_COLS[pl.team]);
    const glowCol = new THREE.Color(TEAM_GLOW[pl.team]);
    const rad = pl.body === 0 ? wx(1500) : (pl.body === 1 ? wx(1000) : wx(600));
    const grp = new THREE.Group();

    const pts = [[0, 0], [rad * 0.92, 0], [rad, 0.03], [rad, 0.07], [rad * 0.88, 0.09], [0, 0.09]].map(([x, y]) => new THREE.Vector2(x, y));
    const bodyMat = new THREE.MeshPhysicalMaterial({ color: teamCol, roughness: 0.35, metalness: 0.1, clearcoat: 0.8, transparent: true, opacity: 0.92 });
    const body = new THREE.Mesh(new THREE.LatheGeometry(pts, 48), bodyMat);
    body.receiveShadow = true;
    grp.add(body);

    const ringMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: glowCol, emissiveIntensity: 1.4 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(rad * 0.94, 0.022, 8, 48), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.09;
    grp.add(ring);

    const arrow = new THREE.Mesh(new THREE.ConeGeometry(rad * 0.34, rad * 0.55, 4),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: glowCol, emissiveIntensity: 0.95 }));
    arrow.rotation.z = -Math.PI / 2;
    arrow.position.set(rad + 0.14, 0.08, 0);
    grp.add(arrow);

    const vox = builtChars[p];
    const voxHolder = new THREE.Group();
    voxHolder.position.y = 0.09;
    voxHolder.add(vox.root);
    grp.add(voxHolder);

    // 挂载右手主武器 (armB) 与左手副武器 (armA) —— 武器内部已按手臂枢轴原点偏移
    const mainWep = buildVoxelWeapon(pl.main, teamCol);
    const subWep = buildVoxelWeapon(pl.sub, teamCol);
    subWep.wg.scale.setScalar(0.86);
    if (vox.parts.armB) vox.parts.armB.add(mainWep.wg);
    else { mainWep.wg.position.set(0.25, vox.topY * 0.65, 0.15); voxHolder.add(mainWep.wg); }
    if (vox.parts.armA) vox.parts.armA.add(subWep.wg);
    else { subWep.wg.position.set(-0.25, vox.topY * 0.65, 0.15); voxHolder.add(subWep.wg); }

    // 地面光环
    const glowMat = new THREE.MeshBasicMaterial({ map: glowRingTex, color: glowCol, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.55 });
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(rad * 3.8, rad * 3.8), glowMat);
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = 0.01;
    grp.add(glow);

    // 应急护盾球罩（低透明清爽蓝色）
    const shR = Math.max(rad * 1.45, vox.topY * 0.68);
    const shieldSphere = new THREE.Mesh(new THREE.SphereGeometry(shR, 24, 16),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.22, wireframe: true }));
    shieldSphere.position.y = vox.topY * 0.52;
    shieldSphere.visible = false;
    grp.add(shieldSphere);

    // 放大版偏转力场 150° 正面弧形盾牌（Three.js CylinderGeometry 中 theta=π/2 为 +X 正前方）
    const defGrp = new THREE.Group();
    const defH = vox.topY * 1.18;
    const defR = rad * 2.18;
    const defThetaStart = Math.PI / 12;
    const defThetaLen = (5 * Math.PI) / 6;
    const defShell = new THREE.Mesh(
      new THREE.CylinderGeometry(defR, defR, defH, 28, 1, true, defThetaStart, defThetaLen),
      new THREE.MeshBasicMaterial({ color: 0x06b6d4, transparent: true, opacity: 0.56, side: THREE.DoubleSide, depthWrite: false })
    );
    const rimMat = new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false });
    const rimTop = new THREE.Mesh(new THREE.CylinderGeometry(defR + 0.015, defR + 0.015, 0.05, 28, 1, true, defThetaStart, defThetaLen), rimMat);
    rimTop.position.y = defH * 0.5;
    const rimBot = new THREE.Mesh(new THREE.CylinderGeometry(defR + 0.015, defR + 0.015, 0.05, 28, 1, true, defThetaStart, defThetaLen), rimMat);
    rimBot.position.y = -defH * 0.5;
    defGrp.add(defShell, rimTop, rimBot);
    defGrp.position.y = defH * 0.46;
    defGrp.visible = false;
    grp.add(defGrp);

    // 眩晕头顶旋转金星组（3颗）
    const stunGrp = new THREE.Group();
    stunGrp.position.y = vox.topY + 0.16;
    const starMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    for (let k = 0; k < 3; k++) {
      const ang = (k * 2 * Math.PI) / 3;
      const star = new THREE.Group();
      const p1 = new THREE.Mesh(new THREE.OctahedronGeometry(0.085, 0), starMat);
      p1.scale.set(1.4, 0.45, 0.45);
      const p2 = new THREE.Mesh(new THREE.OctahedronGeometry(0.085, 0), starMat);
      p2.scale.set(0.45, 0.45, 1.4);
      star.add(p1, p2);
      star.position.set(Math.cos(ang) * Math.max(0.28, rad * 0.95), 0, Math.sin(ang) * Math.max(0.28, rad * 0.95));
      stunGrp.add(star);
    }
    stunGrp.visible = false;
    grp.add(stunGrp);

    // 鬼魅一击锁定头顶准星标记
    const phantomLock = new THREE.Group();
    phantomLock.position.y = vox.topY + 0.34;
    const lockRing = new THREE.Mesh(
      new THREE.RingGeometry(0.28, 0.38, 24),
      new THREE.MeshBasicMaterial({ color: 0xc026d3, side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthWrite: false })
    );
    lockRing.rotation.x = -Math.PI / 2;
    const lockSpike = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.12, 0),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e })
    );
    lockSpike.scale.set(0.75, 1.8, 0.75);
    lockSpike.position.y = 0.24;
    phantomLock.add(lockRing, lockSpike);
    phantomLock.visible = false;
    grp.add(phantomLock);

    // 死亡宣告锁定头顶标记：克制深暗红「×」（始终面向镜头，无大幅缩放）
    const deathMark = new THREE.Group();
    deathMark.position.y = vox.topY + 0.48;
    const xBgGeo = new THREE.BoxGeometry(0.44, 0.11, 0.032);
    const xBgMat = new THREE.MeshBasicMaterial({ color: 0x2a0606 });
    const xFgGeo = new THREE.BoxGeometry(0.40, 0.075, 0.05);
    const xFgMat = new THREE.MeshBasicMaterial({ color: 0xb91c1c });
    for (const ang of [Math.PI / 4, -Math.PI / 4]) {
      const bg = new THREE.Mesh(xBgGeo, xBgMat);
      bg.rotation.z = ang;
      bg.position.z = -0.02;
      const fg = new THREE.Mesh(xFgGeo, xFgMat);
      fg.rotation.z = ang;
      deathMark.add(bg, fg);
    }
    deathMark.visible = false;
    grp.add(deathMark);

    // 狙击前摇细激光瞄准预警线
    const aimLine = new THREE.Mesh(new THREE.PlaneGeometry(18, 0.045),
      new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.68, side: THREE.DoubleSide, depthWrite: false }));
    aimLine.rotation.x = -Math.PI / 2;
    aimLine.position.set(rad + 9, 0.42, 0);
    aimLine.visible = false;
    grp.add(aimLine);

    // 致命激光前摇预警虚线（中轴 + 80 格宽边缘双线）
    const warnCol = p < 3 ? 0x38bdf8 : 0xf43f5e;
    const texCenter = makeDashedTex();
    const texEdge = makeDashedTex();
    const laserWarnCenterMat = new THREE.MeshBasicMaterial({
      map: texCenter, color: 0xffffff, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false
    });
    const laserWarnEdgeMat = new THREE.MeshBasicMaterial({
      map: texEdge, color: warnCol, transparent: true, opacity: 0.65, side: THREE.DoubleSide, depthWrite: false
    });
    const laserWarnGrp = new THREE.Group();
    const lwCenter = new THREE.Mesh(new THREE.PlaneGeometry(35, 0.14), laserWarnCenterMat);
    lwCenter.rotation.x = -Math.PI / 2;
    lwCenter.position.set(rad + 17.5, 0.30, 0);
    const lwEdgeL = new THREE.Mesh(new THREE.PlaneGeometry(35, 0.08), laserWarnEdgeMat);
    lwEdgeL.rotation.x = -Math.PI / 2;
    lwEdgeL.position.set(rad + 17.5, 0.28, 1.0);
    const lwEdgeR = new THREE.Mesh(new THREE.PlaneGeometry(35, 0.08), laserWarnEdgeMat);
    lwEdgeR.rotation.x = -Math.PI / 2;
    lwEdgeR.position.set(rad + 17.5, 0.28, -1.0);
    laserWarnGrp.add(lwCenter, lwEdgeL, lwEdgeR);
    laserWarnGrp.visible = false;
    grp.add(laserWarnGrp);

    // 阵亡复活柱
    const deadPillar = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.45, rad * 0.45, 1.6, 16),
      new THREE.MeshBasicMaterial({ color: teamCol, transparent: true, opacity: 0.28, depthWrite: false }));
    deadPillar.position.y = 0.8;
    deadPillar.visible = false;
    grp.add(deadPillar);

    scene.add(grp);

    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 96;
    const spMat = new THREE.SpriteMaterial({ map: canvasTex(cv), depthTest: false, depthWrite: false, transparent: true });
    const sp = new THREE.Sprite(spMat);
    sp.center.set(0.5, 0.0);
    sp.renderOrder = 20;
    scene.add(sp);

    unitObjs.push({
      p, rad, grp, body, bodyMat, ringMat, arrow, glow, glowMat, shieldSphere,
      defArc: defGrp, stunGrp, phantomLock, deathMark, aimLine, laserWarnGrp, laserWarnCenterMat, laserWarnEdgeMat,
      laserWarnTexes: [texCenter, texEdge], deadPillar,
      voxHolder, voxParts: vox.parts, voxMats: vox.mats, voxTopY: vox.topY,
      mainBladeMat: mainWep.bladeMat,
      subBladeMat: subWep.bladeMat,
      mainEmpMats: mainWep.empMats,
      mainEmpGlow: mainWep.empGlow,
      mainStaffGrp: mainWep.staffGrp || null,
      subStaffGrp: subWep.staffGrp || null,
      anim: { armRx: 0, armRy: 0, armLx: 0, armLy: 0, footA: 0, footB: 0, bob: 0, staffRx: Math.PI / 2 },
      sp, cv, ctx: cv.getContext('2d'), spTex: spMat.map, lastDrawKey: '',
      teamCol, glowCol
    });
  }

  for (const m of laserMeshes) scene.remove(m);
  laserMeshes.length = 0;
  for (let p = 0; p < 6; p++) {
    const lgrp = new THREE.Group();
    const outer = new THREE.Mesh(new THREE.PlaneGeometry(35, 2.0),
      new THREE.MeshBasicMaterial({ color: p < 3 ? 0x2563eb : 0xe11d48, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false }));
    outer.rotation.x = -Math.PI / 2;
    outer.position.set(17.5, 0.28, 0);
    const core = new THREE.Mesh(new THREE.PlaneGeometry(35, 0.72),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false }));
    core.rotation.x = -Math.PI / 2;
    core.position.set(17.5, 0.30, 0);
    lgrp.add(outer); lgrp.add(core);
    lgrp.visible = false;
    scene.add(lgrp);
    laserMeshes.push(lgrp);
  }
}

// ------------------------------------------------------------ 技能与状态清晰特效池（基于事件流渲染，低遮挡）
const fxGroup = new THREE.Group();
scene.add(fxGroup);
const fxRingPool = [];
const fxArcPool = [];
const fxBeamPool = [];
const fxTagPool = [];
const fxSparkPool = [];
const fxShadowPool = [];
const fxTrailPool = [];
const fxScratchPool = [];
const fxPillarPool = [];
const fxCritPool = [];

const FX_RING_GEO = new THREE.RingGeometry(0.75, 1.0, 36);
const FX_ARC_GEO = new THREE.RingGeometry(0.18, 1.05, 28, 1, -Math.PI * 0.4167, Math.PI * 0.8333);
const FX_BEAM_GEO = new THREE.PlaneGeometry(1, 0.14);
const FX_SHADOW_GEO = new THREE.SphereGeometry(0.24, 10, 8);
const FX_TRAIL_GEO = new THREE.SphereGeometry(0.20, 10, 8);
const FX_SCRATCH_GEO = new THREE.PlaneGeometry(0.42, 0.055);
const FX_PILLAR_GEO = new THREE.CylinderGeometry(0.45, 0.78, 1.0, 18, 1, true);

function ensureRing(i) {
  while (fxRingPool.length <= i) {
    const m = new THREE.Mesh(FX_RING_GEO,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.visible = false;
    fxGroup.add(m); fxRingPool.push(m);
  }
  return fxRingPool[i];
}
function ensureArc(i) {
  while (fxArcPool.length <= i) {
    const m = new THREE.Mesh(FX_ARC_GEO,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.visible = false;
    fxGroup.add(m); fxArcPool.push(m);
  }
  return fxArcPool[i];
}
function ensureBeam(i) {
  while (fxBeamPool.length <= i) {
    const m = new THREE.Mesh(FX_BEAM_GEO,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.visible = false;
    fxGroup.add(m); fxBeamPool.push(m);
  }
  return fxBeamPool[i];
}
function ensureSpark(i) {
  while (fxSparkPool.length <= i) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: sparkTex, color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false
    }));
    sp.visible = false;
    fxGroup.add(sp); fxSparkPool.push(sp);
  }
  return fxSparkPool[i];
}
function ensureShadow(i) {
  while (fxShadowPool.length <= i) {
    const m = new THREE.Mesh(FX_SHADOW_GEO,
      new THREE.MeshBasicMaterial({ color: 0x09090b, transparent: true, opacity: 0.85, depthWrite: false }));
    m.visible = false;
    fxGroup.add(m); fxShadowPool.push(m);
  }
  return fxShadowPool[i];
}
function ensureTrail(i) {
  while (fxTrailPool.length <= i) {
    const m = new THREE.Mesh(FX_TRAIL_GEO,
      new THREE.MeshBasicMaterial({ color: 0xc026d3, transparent: true, opacity: 0.7, depthWrite: false }));
    m.visible = false;
    fxGroup.add(m); fxTrailPool.push(m);
  }
  return fxTrailPool[i];
}
function ensureScratch(i) {
  while (fxScratchPool.length <= i) {
    const m = new THREE.Mesh(FX_SCRATCH_GEO,
      new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.visible = false;
    fxGroup.add(m); fxScratchPool.push(m);
  }
  return fxScratchPool[i];
}
function ensurePillar(i) {
  while (fxPillarPool.length <= i) {
    const m = new THREE.Mesh(FX_PILLAR_GEO,
      new THREE.MeshBasicMaterial({ color: 0xc084fc, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false }));
    m.visible = false;
    fxGroup.add(m); fxPillarPool.push(m);
  }
  return fxPillarPool[i];
}
function ensureTag(i) {
  while (fxTagPool.length <= i) {
    const cv = document.createElement('canvas'); cv.width = 192; cv.height = 48;
    const tex = canvasTex(cv);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true }));
    sp.renderOrder = 30; sp.visible = false;
    fxGroup.add(sp);
    fxTagPool.push({ sp, cv, ctx: cv.getContext('2d'), tex, lastTxt: '' });
  }
  return fxTagPool[i];
}
function ensureCrit(i) {
  while (fxCritPool.length <= i) {
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
    const tex = canvasTex(cv);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true }));
    sp.renderOrder = 35; sp.visible = false;
    fxGroup.add(sp);
    fxCritPool.push({ sp, cv, ctx: cv.getContext('2d'), tex, lastTxt: '' });
  }
  return fxCritPool[i];
}

const fxDropPool = [];
function ensureDrop(i) {
  while (fxDropPool.length <= i) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: softDotTex, color: 0xef4444, transparent: true, depthWrite: false
    }));
    sp.visible = false;
    fxGroup.add(sp); fxDropPool.push(sp);
  }
  return fxDropPool[i];
}

const SKILL_NAMES = ['过载', '双重射击', '强力击', '魔能陷阱'];
const MOVE_NAMES = ['冲刺', '隐匿', '疾行'];
const DEF_NAMES = ['偏转力场', '应急护盾', '野蛮生长'];
const ULT_TAGS = ['致命激光', '死亡宣告', '鬼魅一击', '神秘祝福'];
const BODY_BASE_SPEEDS = [400, 500, 750];
const TRAP_PALETTE = [
  // 蓝方魔能陷阱：偏蓝紫，清晰区别于红方
  { outer: 0x3b82f6, inner: 0x818cf8, sparkA: 0x38bdf8, sparkB: 0x6366f1, ring: 0x60a5fa, pillar: 0x4f46e5, pillarHit: 0x60a5fa, castLight: 0xbfdbfe },
  // 红方魔能陷阱：偏紫红，清晰区别于蓝方
  { outer: 0xf43f5e, inner: 0xf472b6, sparkA: 0xfb7185, sparkB: 0xd946ef, ring: 0xfb7185, pillar: 0xe11d48, pillarHit: 0xf472b6, castLight: 0xfecdd3 },
];

function renderEffects(tau, st) {
  for (const m of fxRingPool) m.visible = false;
  for (const m of fxArcPool) m.visible = false;
  for (const m of fxBeamPool) m.visible = false;
  for (const t of fxTagPool) t.sp.visible = false;
  for (const sp of fxSparkPool) sp.visible = false;
  for (const m of fxShadowPool) m.visible = false;
  for (const m of fxTrailPool) m.visible = false;
  for (const m of fxScratchPool) m.visible = false;
  for (const m of fxPillarPool) m.visible = false;
  for (const c of fxCritPool) c.sp.visible = false;
  for (const d of fxDropPool) d.visible = false;

  let ri = 0, ai = 0, bi = 0, ti = 0, si = 0, shi = 0, tri = 0, sci = 0, pli = 0, ci = 0, di = 0;

  const pushTag = (x, y, z, text, color, alpha) => {
    const tg = ensureTag(ti++);
    if (tg.lastTxt !== text + color) {
      tg.lastTxt = text + color;
      const g = tg.ctx;
      g.clearRect(0, 0, 192, 48);
      g.fillStyle = 'rgba(15, 23, 42, 0.85)';
      g.beginPath(); g.roundRect(12, 6, 168, 36, 12); g.fill();
      g.strokeStyle = color; g.lineWidth = 2.5; g.stroke();
      g.font = '800 22px "Microsoft YaHei", sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#ffffff';
      g.fillText(text, 96, 24);
      tg.tex.needsUpdate = true;
    }
    tg.sp.visible = true;
    tg.sp.position.set(x, y, z);
    tg.sp.scale.set(1.9, 0.48, 1);
    tg.sp.material.opacity = alpha;
  };

  const pushSpark = (x, y, z, colHex, size, opacity) => {
    const sp = ensureSpark(si++);
    sp.visible = true;
    sp.position.set(x, y, z);
    sp.scale.setScalar(size);
    sp.material.color.setHex(colHex);
    sp.material.opacity = opacity;
  };

  const curTi = clamp(Math.floor(tau), 0, R.n);
  const minEvT = Math.max(0, curTi - 18);
  for (let et = minEvT; et <= curTi; et++) {
    const evList = R.evByT.get(et);
    if (!evList) continue;
    for (const e of evList) {
    const age = tau - e.t;
    if (age < 0 || age > 18) continue;

    if (e.kind === 'windup' && e.b === 5 && age <= 10) {
      // 魔能陷阱 0.5s 收缩符文预警圈 + 上浮粒子（蓝方偏蓝，红方偏红）
      const k = age / 10;
      const pal = TRAP_PALETTE[e.a >= 0 && e.a < 3 ? 0 : 1];
      const tx = wx(e.c), tz = wz(e.d);
      const m = ensureRing(ri++);
      m.visible = true;
      m.position.set(tx, 0.05, tz);
      m.scale.setScalar(0.82 * (1.22 - 0.35 * k));
      m.material.color.setHex(pal.outer);
      m.material.opacity = 0.52 + 0.4 * k;
      const m2 = ensureRing(ri++);
      m2.visible = true;
      m2.position.set(tx, 0.06, tz);
      m2.scale.setScalar(0.35 + 0.45 * k);
      m2.material.color.setHex(pal.inner);
      m2.material.opacity = 0.65;
      for (let q = 0; q < 6; q++) {
        const ang = (q * Math.PI) / 3 + tau * 0.12;
        const rr = 0.72 * (1 - k * 0.45);
        pushSpark(tx + Math.cos(ang) * rr, 0.14 + k * 0.85, tz + Math.sin(ang) * rr,
          q % 2 === 0 ? pal.sparkA : pal.sparkB, 0.28, 0.75 * (1 - k * 0.3));
      }
    } else if (e.kind === 'trap' && age <= 18) {
      // 魔能陷阱触发：阵营色冲击环 + 光柱 + 14 颗向上爆发粒子（命中目标带金色火花）
      const k = age / 18;
      const pal = TRAP_PALETTE[e.a >= 0 && e.a < 3 ? 0 : 1];
      const tx = wx(e.b), tz = wz(e.c);
      const hitAny = e.d > 0;
      const m = ensureRing(ri++);
      m.visible = true;
      m.position.set(tx, 0.08, tz);
      m.scale.setScalar(0.45 + 1.05 * k);
      m.material.color.setHex(hitAny ? 0xfacc15 : pal.ring);
      m.material.opacity = (1 - k) * 0.95;

      const pl = ensurePillar(pli++);
      pl.visible = true;
      pl.position.set(tx, 0.05 + (1.1 + k * 1.4) * 0.5, tz);
      pl.scale.set(0.95 * (1 - 0.3 * k), 1.1 + k * 1.4, 0.95 * (1 - 0.3 * k));
      pl.material.color.setHex(hitAny ? pal.pillarHit : pal.pillar);
      pl.material.opacity = (1 - k) * 0.68;

      for (let q = 0; q < 14; q++) {
        const ang = hash2d(e.t * 31 + q * 7) * Math.PI * 2;
        const rr = (0.15 + hash2d(e.t * 17 + q * 13) * 0.75) * (0.4 + 0.8 * k);
        const py = 0.12 + k * (1.8 + hash2d(e.t * 11 + q * 5) * 1.35);
        const col = (hitAny && q % 3 === 0) ? 0xfef08a : (q % 2 === 0 ? pal.sparkA : pal.sparkB);
        pushSpark(tx + Math.cos(ang) * rr, py, tz + Math.sin(ang) * rr, col, 0.42 * (1 - k * 0.5), (1 - k) * 0.95);
      }
    } else if (e.kind === 'slice' && age <= 8) {
      const u = st.units[e.a];
      if (!u) continue;
      const k = age / 8;
      const rad = mdegToRad(e.b);
      const uRad = unitObjs[e.a]?.rad || 0.25;
      const ox = wx(u.x) + Math.cos(rad) * uRad;
      const oz = wz(u.y) + Math.sin(rad) * uRad;

      const arc = ensureArc(ai++);
      arc.visible = true;
      arc.position.set(ox, 0.52, oz);
      arc.rotation.z = -rad;
      arc.scale.setScalar(1.50 * (0.85 + 0.2 * k));
      arc.material.color.setHex(e.c ? 0xf97316 : 0x38bdf8);
      arc.material.opacity = (1 - k * k) * 0.92;

      const arc2 = ensureArc(ai++);
      arc2.visible = true;
      arc2.position.set(ox, 0.62, oz);
      arc2.rotation.z = -rad + (0.6 - 1.2 * k);
      arc2.scale.setScalar(1.48);
      arc2.material.color.setHex(e.c ? 0xfef08a : 0xffffff);
      arc2.material.opacity = (1 - k) * 0.96;
    } else if (e.kind === 'heal' && age <= 8) {
      const u0 = st.units[e.a], u1 = st.units[e.b];
      if (u0 && u1 && e.a !== e.b) {
        const bm = ensureBeam(bi++);
        bm.visible = true;
        const x0 = wx(u0.x), z0 = wz(u0.y), x1 = wx(u1.x), z1 = wz(u1.y);
        const len = Math.hypot(x1 - x0, z1 - z0);
        bm.position.set((x0 + x1) * 0.5, 0.55, (z0 + z1) * 0.5);
        bm.rotation.z = -Math.atan2(z1 - z0, x1 - x0);
        bm.scale.set(Math.max(0.1, len), 1.3, 1);
        bm.material.color.setHex(0x4ade80);
        bm.material.opacity = (1 - age / 8) * 0.85;
      }
      if (u1) {
        const m = ensureRing(ri++);
        m.visible = true;
        m.position.set(wx(u1.x), 0.1 + age * 0.08, wz(u1.y));
        m.scale.setScalar(0.45);
        m.material.color.setHex(0x22c55e);
        m.material.opacity = (1 - age / 8) * 0.85;
      }
    } else if (e.kind === 'deflect' && age <= 9) {
      // 偏转力场成功反弹：亮白青扩环 + 前方爆裂火花闪光
      const u = st.units[e.a];
      if (u) {
        const k = age / 9;
        const dr = mdegToRad(u.deflect_dir);
        const fx = wx(u.x) + Math.cos(dr) * (unitObjs[e.a]?.rad || 0.3) * 1.8;
        const fz = wz(u.y) + Math.sin(dr) * (unitObjs[e.a]?.rad || 0.3) * 1.8;
        const m = ensureRing(ri++);
        m.visible = true;
        m.position.set(wx(u.x), 0.52, wz(u.y));
        m.scale.setScalar(0.75 + k * 1.05);
        m.material.color.setHex(0xecfeff);
        m.material.opacity = (1 - k) * 0.96;
        for (let q = 0; q < 8; q++) {
          const sa = dr + ((q - 3.5) / 3.5) * 0.95;
          const dist = 0.2 + k * 1.45;
          pushSpark(fx + Math.cos(sa) * dist, 0.65 + Math.sin(q * 1.7) * 0.25, fz + Math.sin(sa) * dist,
            q % 2 === 0 ? 0xffffff : 0x22d3ee, 0.52 * (1 - k * 0.5), (1 - k) * 0.98);
        }
      }
    } else if (e.kind === 'phantom' && e.c === 1 && age <= 18) {
      // 鬼魅一击瞬移黑色残影路径
      const k = age / 18;
      const sBefore = R.states[clamp(e.t, 0, R.n)]?.units[e.a];
      const sAfter = R.states[clamp(e.t + 1, 0, R.n)]?.units[e.a];
      if (sBefore && sAfter) {
        const x0 = wx(sBefore.x), z0 = wz(sBefore.y);
        const x1 = wx(sAfter.x), z1 = wz(sAfter.y);
        const len = Math.hypot(x1 - x0, z1 - z0);
        if (len > 0.1) {
          const bm = ensureBeam(bi++);
          bm.visible = true;
          bm.position.set((x0 + x1) * 0.5, 0.32, (z0 + z1) * 0.5);
          bm.rotation.z = -Math.atan2(z1 - z0, x1 - x0);
          bm.scale.set(len, 2.2 * (1 - k * 0.4), 1);
          bm.material.color.setHex(0x09090b);
          bm.material.opacity = (1 - k) * 0.88;
        }
        for (let q = 0; q < 8; q++) {
          const f = q / 7;
          const sm = ensureShadow(shi++);
          sm.visible = true;
          sm.position.set(lerp(x0, x1, f), 0.38 + Math.sin(f * Math.PI) * 0.35 + k * 0.25, lerp(z0, z1, f));
          sm.scale.setScalar((0.75 + 0.45 * Math.sin(f * Math.PI)) * (1 - k * 0.65));
          sm.material.color.setHex(q % 3 === 0 ? 0x1e1b4b : 0x09090b);
          sm.material.opacity = (1 - k) * 0.86;
        }
      }
    } else if ((e.kind === 'skill' || e.kind === 'move_s' || e.kind === 'def_s' || e.kind === 'ult') && age <= 13) {
      const u = st.units[e.a];
      if (!u) continue;
      const k = age / 13;
      let label = '', col = '#38bdf8';
      if (e.kind === 'skill') { label = SKILL_NAMES[e.b] || '技能'; col = '#f59e0b'; }
      else if (e.kind === 'move_s') { label = MOVE_NAMES[e.b] || '位移'; col = '#06b6d4'; }
      else if (e.kind === 'def_s') { label = DEF_NAMES[e.b] || '防御'; col = '#10b981'; }
      else { label = ULT_TAGS[e.b] || '大招'; col = '#c084fc'; }
      const topY = unitObjs[e.a]?.voxTopY || 1.3;
      pushTag(wx(u.x), topY + 0.95 + k * 0.45, wz(u.y), label, col, 1 - k * k);

      if (e.kind === 'ult' && e.b === 3) {
        const m = ensureRing(ri++);
        m.visible = true;
        m.position.set(wx(u.x), 0.08, wz(u.y));
        m.scale.setScalar(0.6 + k * 3.4);
        m.material.color.setHex(0xfacc15);
        m.material.opacity = (1 - k) * 0.88;
      }
    } else if (e.kind === 'crit' && age <= 18) {
      const u = st.units[e.b];
      if (u) {
        const k = age / 18;
        const txt = `暴击 -${Math.max(1, Math.round(e.c / 100))}`;
        const cg = ensureCrit(ci++);
        if (cg.lastTxt !== txt) {
          cg.lastTxt = txt;
          const g = cg.ctx;
          g.clearRect(0, 0, 256, 64);
          g.font = '900 30px "Microsoft YaHei", sans-serif';
          g.textAlign = 'center'; g.textBaseline = 'middle';
          g.lineWidth = 6;
          g.strokeStyle = 'rgba(15, 10, 15, 0.92)';
          g.strokeText(txt, 128, 32);
          g.fillStyle = '#ff3b30';
          g.fillText(txt, 128, 32);
          cg.tex.needsUpdate = true;
        }
        const topY = unitObjs[e.b]?.voxTopY || 1.3;
        const pop = age < 3 ? 0.85 + 0.45 * (age / 3) : 1.3 - 0.15 * k;
        cg.sp.visible = true;
        cg.sp.position.set(wx(u.x), topY + 0.72 + k * 0.92, wz(u.y));
        cg.sp.scale.set(2.35 * pop, 0.58 * pop, 1);
        cg.sp.material.opacity = clamp((1 - k * k) * 1.15, 0, 1);
      }
    } else if (e.kind === 'kill' && age <= 14) {
      const u = st.units[e.b];
      if (u) {
        const k = age / 14;
        const m = ensureRing(ri++);
        m.visible = true;
        m.position.set(wx(u.x), 0.1, wz(u.y));
        m.scale.setScalar(0.4 + k * 1.4);
        m.material.color.setHex(0xef4444);
        m.material.opacity = (1 - k) * 0.9;
      }
    }
    }
  }

  // 持续状态特效：野蛮生长(绿)、神秘祝福(金)、重伤(向下红粒子)、魔能陷阱举杖(向上紫光)、大招蓄力特效、鬼魅前摇连线、加减速足迹、死亡宣告拖尾
  const fxViewSlot = currentViewSlot();
  for (let p = 0; p < 6; p++) {
    const u = st.units[p];
    if (!u.alive) continue;
    // 主视角下敌方隐匿单位完全不可见：其状态特效也一并隐藏，避免穿帮
    if ((u.flags & 32) !== 0 && fxViewSlot >= 0 && (p < 3) !== (fxViewSlot < 3)) continue;
    const ux = wx(u.x), uz = wz(u.y);
    const uRad = unitObjs[p]?.rad || 0.3;
    const topY = unitObjs[p]?.voxTopY || 1.3;

    // 野蛮生长持续冒出翠绿粒子
    if ((u.flags & 512) !== 0) {
      for (let q = 0; q < 6; q++) {
        const phase = ((tau * 0.075 + q / 6 + p * 0.17) % 1 + 1) % 1;
        const ang = phase * Math.PI * 2.5 + q * 1.05;
        const rr = uRad * (0.95 + 0.35 * Math.sin(phase * Math.PI));
        pushSpark(ux + Math.cos(ang) * rr, 0.15 + phase * (topY + 0.45), uz + Math.sin(ang) * rr,
          q % 2 === 0 ? 0x4ade80 : 0x22c55e, 0.36 * (1 - phase * 0.45), (1 - phase) * 0.9);
      }
    }
    // 神秘祝福持续冒出璀璨金色粒子
    if ((u.flags & 256) !== 0) {
      for (let q = 0; q < 8; q++) {
        const phase = ((tau * 0.09 + q / 8 + p * 0.21) % 1 + 1) % 1;
        const ang = -phase * Math.PI * 3.0 + q * 0.785;
        const rr = uRad * (1.05 + 0.4 * Math.cos(phase * Math.PI));
        pushSpark(ux + Math.cos(ang) * rr, 0.15 + phase * (topY + 0.65), uz + Math.sin(ang) * rr,
          q % 2 === 0 ? 0xfacc15 : 0xfef08a, 0.42 * (1 - phase * 0.4), (1 - phase) * 0.95);
      }
    }
    // 狙击重伤状态（flag bit 16 = 65536）：轻盈半透、缓慢飘落的淡红微粒
    if ((u.flags & 65536) !== 0) {
      for (let q = 0; q < 8; q++) {
        const phase = ((tau * 0.042 + q / 8 + p * 0.23) % 1 + 1) % 1;
        const baseAng = q * 2.399 + p * 1.7 + phase * 0.35;
        const sway = Math.sin(phase * Math.PI * 2.2 + q * 1.9 + p) * 0.15;
        const rr = uRad * (1.22 + 0.32 * hash2d(q * 7 + p * 13)) + phase * (0.26 + 0.16 * hash2d(q * 19 + p * 3));
        const startY = topY * (0.58 + 0.18 * hash2d(q * 11 + p * 7));
        const py = Math.max(0.06, startY * (1 - Math.pow(phase, 1.15) * 0.86) + Math.sin(phase * Math.PI * 2 + q) * 0.035);
        const drop = ensureDrop(di++);
        drop.visible = true;
        drop.position.set(
          ux + Math.cos(baseAng) * rr - Math.sin(baseAng) * sway,
          py,
          uz + Math.sin(baseAng) * rr + Math.cos(baseAng) * sway
        );
        const s = (0.135 + 0.055 * hash2d(q * 13 + p * 5)) * (1 - phase * 0.35);
        drop.scale.set(s, s, 1);
        drop.material.color.setHex(q % 3 === 0 ? 0xfb7185 : (q % 2 === 0 ? 0xfda4af : 0xef4444));
        const fadeIn = phase < 0.18 ? phase / 0.18 : 1;
        const fadeOut = phase > 0.62 ? (1 - phase) / 0.38 : 1;
        drop.material.opacity = 0.56 * fadeIn * fadeOut;
      }
    }
    // 魔能陷阱准备期（windup_kind === 5）：法杖高举朝天，发出阵营色上升粒子流（蓝方偏蓝，红方偏红）
    if (u.windup_kind === 5 && u.windup_t > 0) {
      const k = clamp(1 - u.windup_t / 10, 0, 1);
      const pal = TRAP_PALETTE[p < 3 ? 0 : 1];
      const urad = mdegToRad(u.dir);
      const sx = ux + Math.cos(urad) * (uRad * 0.28);
      const sz = uz + Math.sin(urad) * (uRad * 0.28);
      for (let q = 0; q < 18; q++) {
        const phase = ((tau * 0.22 + q / 18 + p * 0.13) % 1 + 1) % 1;
        const jx = (hash2d(q * 31 + Math.floor(tau) * 3) - 0.5) * 0.055;
        const jz = (hash2d(q * 47 + Math.floor(tau) * 5) - 0.5) * 0.055;
        const py = topY + 0.16 + phase * 2.15;
        const col = q % 4 === 0 ? pal.castLight : (q % 2 === 0 ? pal.inner : pal.outer);
        const szPart = (0.34 - phase * 0.18) * (0.78 + 0.35 * k);
        const op = (1 - phase * 0.85) * (0.68 + 0.30 * k);
        pushSpark(sx + jx, py, sz + jz, col, szPart, op);
      }
    }
    // 致命激光蓄力（windup_kind === 6）：身前一段冒出旋转的蓝色汇聚粒子与亮蓝核心
    if (u.windup_kind === 6 && u.windup_t > 0) {
      const prog = clamp(1 - u.windup_t / 20, 0, 1);
      const lrad = mdegToRad(u.windup_arg0 ?? u.dir);
      const fx = ux + Math.cos(lrad) * (uRad + 0.78);
      const fz = uz + Math.sin(lrad) * (uRad + 0.78);
      const rx = -Math.sin(lrad), rz = Math.cos(lrad);
      pushSpark(fx, 0.52, fz, 0xe0f2fe, 0.55 + 0.45 * prog, 0.78 + 0.2 * Math.sin(tau * 1.4));
      for (let q = 0; q < 10; q++) {
        const ang = tau * 0.42 + (q * Math.PI * 2) / 10;
        const orbitR = lerp(0.88, 0.24, prog) * (0.85 + 0.2 * Math.sin(tau * 0.5 + q));
        const depth = Math.sin(ang * 2 + tau * 0.2) * 0.22;
        const px = fx + Math.cos(lrad) * depth + rx * Math.cos(ang) * orbitR;
        const py = 0.52 + Math.sin(ang) * orbitR;
        const pz = fz + Math.sin(lrad) * depth + rz * Math.cos(ang) * orbitR;
        pushSpark(px, py, pz, q % 3 === 0 ? 0xbae6fd : (q % 2 === 0 ? 0x38bdf8 : 0x0284c7),
          0.34 + 0.14 * prog, 0.85 + 0.12 * Math.sin(tau + q));
      }
    }
    // 死亡宣告蓄力（windup_kind === 7）：暗紫收缩符文环 + 汇聚冥紫粒子 + 目标牵引线
    if (u.windup_kind === 7 && u.windup_t > 0) {
      const prog = clamp(1 - u.windup_t / 20, 0, 1);
      const ring = ensureRing(ri++);
      ring.visible = true;
      ring.position.set(ux, 0.08, uz);
      ring.scale.setScalar(uRad * lerp(2.1, 0.95, prog));
      ring.material.color.setHex(0x9333ea);
      ring.material.opacity = 0.48 + 0.44 * prog;
      for (let q = 0; q < 8; q++) {
        const phase = ((tau * 0.11 + q / 8) % 1 + 1) % 1;
        const ang = phase * Math.PI * 2.5 + q * 0.785;
        const rr = uRad * lerp(1.75, 0.35, phase);
        pushSpark(ux + Math.cos(ang) * rr, 0.25 + (1 - phase) * topY * 0.85, uz + Math.sin(ang) * rr,
          q % 2 === 0 ? 0xd946ef : 0x7e22ce, 0.38 * (0.65 + 0.5 * prog), (1 - phase * 0.65) * 0.92);
      }
      const tg = st.units[u.windup_arg0];
      if (tg && tg.alive && (tg.flags & 32) === 0) {
        const bm = ensureBeam(bi++);
        bm.visible = true;
        const tx = wx(tg.x), tz = wz(tg.y);
        const len = Math.hypot(tx - ux, tz - uz);
        bm.position.set((ux + tx) * 0.5, 0.40, (uz + tz) * 0.5);
        bm.rotation.z = -Math.atan2(tz - uz, tx - ux);
        bm.scale.set(Math.max(0.1, len), 0.55 + 0.35 * prog, 1);
        bm.material.color.setHex(0x9333ea);
        bm.material.opacity = 0.28 + 0.28 * prog;
      }
    }
    // 鬼魅一击蓄力（windup_kind === 8）：暗影旋涡粒子 + 黑紫魅影环 + 目标暗紫连线
    if (u.windup_kind === 8 && u.windup_t > 0) {
      const prog = clamp(1 - u.windup_t / 16, 0, 1);
      const ring = ensureRing(ri++);
      ring.visible = true;
      ring.position.set(ux, 0.08, uz);
      ring.scale.setScalar(uRad * lerp(1.9, 0.85, prog));
      ring.material.color.setHex(0xc026d3);
      ring.material.opacity = 0.52 + 0.4 * prog;
      for (let q = 0; q < 6; q++) {
        const ang = -tau * 0.38 + (q * Math.PI * 2) / 6;
        const rr = uRad * lerp(1.55, 0.55, prog);
        const sm = ensureShadow(shi++);
        sm.visible = true;
        sm.position.set(ux + Math.cos(ang) * rr, 0.35 + Math.sin(tau * 0.35 + q) * 0.22 + prog * 0.35, uz + Math.sin(ang) * rr);
        sm.scale.setScalar(0.55 + 0.3 * (1 - prog));
        sm.material.color.setHex(q % 2 === 0 ? 0x09090b : 0x4c1d95);
        sm.material.opacity = 0.86;
        pushSpark(ux - Math.cos(ang) * rr * 0.8, 0.3 + prog * topY * 0.7, uz - Math.sin(ang) * rr * 0.8,
          q % 2 === 0 ? 0xc026d3 : 0xf43f5e, 0.35 + 0.12 * prog, 0.9);
      }
      const tgIdx = u.windup_arg0;
      const tg = st.units[tgIdx];
      if (tg && tg.alive) {
        const bm = ensureBeam(bi++);
        bm.visible = true;
        const tx = wx(tg.x), tz = wz(tg.y);
        const len = Math.hypot(tx - ux, tz - uz);
        bm.position.set((ux + tx) * 0.5, 0.42, (uz + tz) * 0.5);
        bm.rotation.z = -Math.atan2(tz - uz, tx - ux);
        bm.scale.set(Math.max(0.1, len), 0.7, 1);
        bm.material.color.setHex(0xc026d3);
        bm.material.opacity = 0.55;
      }
    }

    // 减速(黄色)与加速(白色)移动路径地面痕迹（回看最近 14 刻，按实际净移速相对标准移速触发）
    const baseSpeed = BODY_BASE_SPEEDS[R.players[p]?.body] || 500;
    for (let dt = 1; dt <= 14; dt++) {
      const t0 = curTi - dt;
      if (t0 < 0 || t0 + 1 > R.n || !R.states[t0] || !R.states[t0 + 1]) continue;
      const s0 = R.states[t0].units[p], s1 = R.states[t0 + 1].units[p];
      if (!s0.alive || !s1.alive || (s0.flags & 8) !== 0) continue;
      let isSlow = (s0.flags & 32768) !== 0;
      let isHaste = (s0.flags & 2048) !== 0;
      if (!isSlow && !isHaste) continue;
      const stepDist = Math.hypot(s1.x - s0.x, s1.y - s0.y);
      if (isSlow && isHaste) {
        // 兼容旧回放同时标记加减速：按实际单刻位移相对标准速度判定
        isHaste = stepDist > baseSpeed * 1.02;
        isSlow = stepDist < baseSpeed * 0.98;
        if (!isSlow && !isHaste) continue;
      }
      const dx = wx(s1.x - s0.x), dz = wz(s1.y - s0.y);
      const dist = Math.hypot(dx, dz);
      if (dist < 0.015) continue;
      const ang = Math.atan2(dz, dx);
      const fade = (1 - dt / 15) * 0.85;
      if (isSlow) {
        const nx = -Math.sin(ang) * uRad * 0.48, nz = Math.cos(ang) * uRad * 0.48;
        for (const sgn of [-1, 1]) {
          const sc = ensureScratch(sci++);
          sc.visible = true;
          sc.position.set(wx(s0.x) + dx * 0.5 + nx * sgn, 0.045, wz(s0.y) + dz * 0.5 + nz * sgn);
          sc.rotation.z = -ang;
          sc.scale.set(Math.max(0.55, dist * 1.6), 1.0, 1);
          sc.material.color.setHex(0xfacc15);
          sc.material.opacity = fade;
        }
      }
      if (isHaste) {
        const nx = -Math.sin(ang) * uRad * (isSlow ? 0.64 : 0.48);
        const nz = Math.cos(ang) * uRad * (isSlow ? 0.64 : 0.48);
        for (const sgn of [-1, 1]) {
          const sc = ensureScratch(sci++);
          sc.visible = true;
          sc.position.set(wx(s0.x) + dx * 0.5 + nx * sgn, 0.048, wz(s0.y) + dz * 0.5 + nz * sgn);
          sc.rotation.z = -ang;
          sc.scale.set(Math.max(0.75, dist * 2.0), 0.9, 1);
          sc.material.color.setHex(0xffffff);
          sc.material.opacity = fade * 0.9;
        }
      }
    }
  }

  // 弹道拖尾：狙击弹干净短白光带尾迹，死亡宣告跟踪弹紫红拖尾
  const plist = R.projsByT.get(curTi) || [];
  const frac = tau - curTi;
  for (const pr of plist) {
    if (pr.kind !== 3 && pr.kind !== 1 && pr.kind !== 2) continue;
    const px = wx(pr.x + pr.vx * frac), pz = wz(pr.y + pr.vy * frac);
    if (pr.kind === 1 || pr.kind === 2) {
      const vx = wx(pr.vx), vz = wz(pr.vy);
      const stepLen = Math.hypot(vx, vz);
      if (stepLen > 1e-4) {
        const ang = Math.atan2(vz, vx);
        const streakLen = Math.min(1.35, stepLen * 2.2);
        const tailBack = 0.24;
        const bm = ensureBeam(bi++);
        bm.visible = true;
        bm.position.set(
          px - Math.cos(ang) * (tailBack + streakLen * 0.5),
          0.32,
          pz - Math.sin(ang) * (tailBack + streakLen * 0.5)
        );
        bm.rotation.z = -ang;
        bm.scale.set(streakLen, pr.kind === 2 ? 0.58 : 0.50, 1);
        bm.material.color.setHex(pr.kind === 2 ? 0xfef08a : 0xffffff);
        bm.material.opacity = pr.kind === 2 ? 0.72 : 0.58;
        if (pr.kind === 2) {
          for (let q = 0; q < 2; q++) {
            const back = 0.22 + q * 0.34 + ((tau * 0.18 + q * 0.5) % 0.25);
            const jitter = (hash2d(pr.id * 17 + q * 31 + curTi) - 0.5) * 0.18;
            pushSpark(
              px - Math.cos(ang) * back - Math.sin(ang) * jitter,
              0.32 + (hash2d(pr.id * 13 + q * 29 + curTi) - 0.5) * 0.12,
              pz - Math.sin(ang) * back + Math.cos(ang) * jitter,
              q === 0 ? 0xfef08a : 0xfb923c,
              0.24 - q * 0.05,
              0.78 - q * 0.22
            );
          }
        }
      }
      continue;
    }
    for (let k = 1; k <= 5; k++) {
      let tx = px - wx(pr.vx) * k * 0.85, tz = pz - wz(pr.vy) * k * 0.85;
      const prevList = R.projsByT.get(curTi - k);
      if (prevList) {
        const found = prevList.find((q) => q.id === pr.id);
        if (found) { tx = wx(found.x); tz = wz(found.y); }
      }
      const tr = ensureTrail(tri++);
      tr.visible = true;
      tr.position.set(tx, 0.34, tz);
      tr.scale.setScalar(1.45 * (1 - k * 0.15));
      tr.material.color.setHex(k <= 2 ? 0xd946ef : 0x7e22ce);
      tr.material.opacity = (1 - k / 6) * 0.72;
    }
  }

  // 弹道消散：到达最大射程/命中消失时的快速扩散淡出（8 刻内）
  for (let i = projVanish.length - 1; i >= 0; i--) {
    const v = projVanish[i];
    const age = tau - v.t;
    if (age > 8) { projVanish.splice(i, 1); continue; }
    if (age < 0) continue;
    const k = age / 8;
    const col = v.kind === 3 ? 0xc084fc : (v.kind === 2 ? 0xfcd34d : (v.team === 0 ? 0x7dd3fc : 0xfda4af));
    const ring = ensureRing(ri++);
    ring.visible = true;
    ring.position.set(v.x, 0.3, v.z);
    ring.scale.setScalar(0.22 + k * 0.8);
    ring.material.color.setHex(col);
    ring.material.opacity = (1 - k) * 0.45;
    pushSpark(v.x, 0.32 + k * 0.25, v.z, 0xffffff, 0.5 * (1 - k), (1 - k) * 0.7);
    for (let q = 0; q < 3; q++) {
      const ang = q * 2.094 + v.t * 0.7;
      pushSpark(v.x + Math.cos(ang) * k * 0.7, 0.3, v.z + Math.sin(ang) * k * 0.7, col, 0.22 * (1 - k), (1 - k) * 0.8);
    }
  }
}

// ------------------------------------------------------------ 悬浮 HUD 与子弹
function drawUnitHud(uo, pl, st) {
  const key = `${st.alive}|${Math.round(st.hp / 100)}|${Math.round(st.shield / 100)}|${Math.round(st.sp / 100)}|${st.flags}|${Math.ceil(st.respawn_t / 2)}|${st.bounty}`;
  if (uo.lastDrawKey === key) return;
  uo.lastDrawKey = key;
  const g = uo.ctx;
  g.clearRect(0, 0, 256, 96);

  g.font = '800 24px "Microsoft YaHei", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const label = pl.label + (st.bounty > 0 ? ` ★${st.bounty}` : '');
  const highBounty = st.alive && st.bounty >= 15;
  g.fillStyle = highBounty ? 'rgba(30, 24, 8, 0.88)' : 'rgba(15, 23, 42, 0.85)';
  g.fillRect(24, 6, 208, 30);
  if (highBounty) {
    g.strokeStyle = 'rgba(252, 211, 77, 0.55)';
    g.lineWidth = 1.5;
    g.strokeRect(24.75, 6.75, 206.5, 28.5);
  }
  // 赏金 ≥15：淡金名称 + 微弱质感高光
  g.save();
  if (highBounty) {
    g.shadowColor = 'rgba(250, 204, 21, 0.75)';
    g.shadowBlur = 7;
    g.fillStyle = '#fcd34d';
  } else {
    g.fillStyle = st.alive ? '#f8fafc' : '#94a3b8';
  }
  g.fillText(label, 128, 22);
  g.restore();

  if (!st.alive) {
    g.fillStyle = '#fb7185';
    g.font = '700 20px sans-serif';
    g.fillText(`复活 ${(st.respawn_t / 20).toFixed(1)}s`, 128, 56);
    uo.spTex.needsUpdate = true;
    return;
  }

  g.fillStyle = 'rgba(15,23,42,0.85)';
  g.fillRect(28, 42, 200, 16);
  const hpRatio = clamp(st.hp / Math.max(1, st.max_hp), 0, 1);
  g.fillStyle = pl.team === 0 ? '#38bdf8' : '#fb7185';
  g.fillRect(30, 44, 196 * hpRatio, 12);
  if (st.shield > 0) {
    const shRatio = clamp(st.shield / Math.max(1, st.max_hp), 0, 1);
    g.fillStyle = '#e0f2fe';
    g.fillRect(30, 44, 196 * shRatio, 5);
  }
  g.fillStyle = 'rgba(15,23,42,0.85)';
  g.fillRect(28, 62, 200, 10);
  const spRatio = clamp(st.sp / 10000, 0, 1);
  g.fillStyle = spRatio >= 1 ? '#facc15' : '#f59e0b';
  g.fillRect(30, 64, 196 * spRatio, 6);

  const tags = [];
  if (st.flags & 1) tags.push('晕眩');
  if (st.flags & 64) tags.push('无敌');
  if (st.flags & 128) tags.push('霸体');
  if (st.flags & 256) tags.push('不死');
  if (st.flags & 65536) tags.push('重伤');
  if (st.flags & 32) tags.push('隐');
  if (tags.length) {
    g.font = '800 18px sans-serif';
    g.fillStyle = '#fef08a';
    g.fillText(tags.join(' '), 128, 84);
  }
  uo.spTex.needsUpdate = true;
}

const PROJ_MESH_RADIUS = 0.18;
const PROJ_ORB_INNER_GEO = new THREE.SphereGeometry(PROJ_MESH_RADIUS * 0.85, 14, 10);
const PROJ_ORB_BODY_GEO = new THREE.SphereGeometry(PROJ_MESH_RADIUS, 16, 12);
const PROJ_ORB_RIM_GEO = new THREE.SphereGeometry(PROJ_MESH_RADIUS * 1.10, 16, 12);

const SNIPER_TIP_GEO = new THREE.SphereGeometry(0.076, 16, 12);
SNIPER_TIP_GEO.scale(1.65, 1.0, 1.0);
const SNIPER_SHAFT_GEO = new THREE.CapsuleGeometry(0.056, 0.18, 6, 14);
SNIPER_SHAFT_GEO.rotateZ(-Math.PI / 2);
const SNIPER_COLLAR_GEO = new THREE.TorusGeometry(0.070, 0.016, 10, 20);
SNIPER_COLLAR_GEO.rotateY(Math.PI / 2);
const SNIPER_EMP_AURA_GEO = new THREE.CapsuleGeometry(0.088, 0.24, 6, 14);
SNIPER_EMP_AURA_GEO.rotateZ(-Math.PI / 2);
const SNIPER_WAKE_GEO = new THREE.SphereGeometry(0.052, 12, 10);
SNIPER_WAKE_GEO.scale(2.4, 0.85, 0.85);

const OVERLOAD_RING_GEO = new THREE.TorusGeometry(PROJ_MESH_RADIUS * 1.24, 0.017, 8, 28);

// 风格化分层弹体：圆球采用饱满同色高亮内芯；狙击弹采用圆润胶囊弹头与平滑尾辉，强化弹保持同尺寸并通过变色与流光环区分
function buildProjGroup() {
  const g = new THREE.Group();

  const orbGrp = new THREE.Group();
  const orbInner = new THREE.Mesh(PROJ_ORB_INNER_GEO,
    new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const orbBody = new THREE.Mesh(PROJ_ORB_BODY_GEO,
    new THREE.MeshStandardMaterial({
      color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.55,
      roughness: 0.22, metalness: 0.05, transparent: true, opacity: 0.50
    }));
  const orbRim = new THREE.Mesh(PROJ_ORB_RIM_GEO,
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.38, side: THREE.BackSide, depthWrite: false }));
  orbGrp.add(orbInner, orbBody, orbRim);

  const sniperGrp = new THREE.Group();
  const sniperTip = new THREE.Mesh(SNIPER_TIP_GEO,
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x38bdf8, emissiveIntensity: 0.78, roughness: 0.22, metalness: 0.1 }));
  sniperTip.position.x = 0.14;
  const sniperShaft = new THREE.Mesh(SNIPER_SHAFT_GEO,
    new THREE.MeshStandardMaterial({ color: 0x334155, emissive: 0x38bdf8, emissiveIntensity: 0.20, roughness: 0.34, metalness: 0.35 }));
  sniperShaft.position.x = -0.05;
  const sniperCollar = new THREE.Mesh(SNIPER_COLLAR_GEO, new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
  sniperCollar.position.x = 0.04;

  const sniperEmpGrp = new THREE.Group();
  const empAura = new THREE.Mesh(SNIPER_EMP_AURA_GEO,
    new THREE.MeshBasicMaterial({ color: 0xfde047, transparent: true, opacity: 0.30, depthWrite: false }));
  empAura.position.x = 0.03;
  const collarBack = new THREE.Mesh(SNIPER_COLLAR_GEO, new THREE.MeshBasicMaterial({ color: 0xfef08a }));
  collarBack.position.x = -0.11;
  sniperEmpGrp.add(empAura, collarBack);
  sniperEmpGrp.visible = false;

  const sniperWake = new THREE.Mesh(SNIPER_WAKE_GEO,
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.36, depthWrite: false }));
  sniperWake.position.x = -0.24;
  sniperGrp.add(sniperTip, sniperShaft, sniperCollar, sniperEmpGrp, sniperWake);
  sniperGrp.visible = false;

  g.add(orbGrp, sniperGrp);
  g.userData = { orbGrp, orbInner, orbBody, orbRim, sniperGrp, sniperTip, sniperShaft, sniperCollar, sniperEmpGrp, sniperWake };
  scene.add(g);
  return g;
}

// 过载能量球淡黄环绕线：紧贴能量球表面的双环轨道，与弹体同比例缩放
const overloadFxPool = [];
function ensureOverloadFx(i) {
  while (overloadFxPool.length <= i) {
    const grp = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.92, depthWrite: false });
    const rA = new THREE.Mesh(OVERLOAD_RING_GEO, mat);
    const rB = new THREE.Mesh(OVERLOAD_RING_GEO, mat.clone());
    rB.rotation.x = Math.PI / 2;
    grp.add(rA, rB);
    grp.visible = false;
    scene.add(grp);
    overloadFxPool.push(grp);
  }
  return overloadFxPool[i];
}

function getProjMesh(idx, { kind, team, rad }, overloaded = false) {
  while (projMeshes.length <= idx) projMeshes.push(buildProjGroup());
  const m = projMeshes[idx];
  const { orbGrp, orbInner, orbBody, orbRim, sniperGrp, sniperTip, sniperShaft, sniperCollar, sniperEmpGrp, sniperWake } = m.userData;
  m.visible = true;
  const teamCore = team === 0 ? 0x2563eb : 0xe11d48;
  const teamBright = team === 0 ? 0x38bdf8 : 0xfb7185;
  const teamLight = team === 0 ? 0xbae6fd : 0xfecdd3;

  if (kind === 1 || kind === 2) {
    orbGrp.visible = false;
    sniperGrp.visible = true;
    const isEmp = kind === 2;
    sniperEmpGrp.visible = isEmp;
    if (isEmp) {
      sniperTip.material.color.setHex(0xff6b00);
      sniperTip.material.emissive.setHex(0xffb703);
      sniperTip.material.emissiveIntensity = 1.25;
      sniperShaft.material.color.setHex(0x7c2d12);
      sniperShaft.material.emissive.setHex(0xf97316);
      sniperShaft.material.emissiveIntensity = 0.45;
      sniperCollar.material.color.setHex(0xfde047);
      sniperWake.material.color.setHex(0xfef08a);
      sniperWake.material.opacity = 0.52;
    } else {
      const tipCol = team === 0 ? 0x0ea5e9 : 0xe11d48;
      sniperTip.material.color.setHex(tipCol);
      sniperTip.material.emissive.setHex(teamBright);
      sniperTip.material.emissiveIntensity = 0.78;
      sniperShaft.material.color.setHex(0x334155);
      sniperShaft.material.emissive.setHex(teamBright);
      sniperShaft.material.emissiveIntensity = 0.20;
      sniperCollar.material.color.setHex(teamBright);
      sniperWake.material.color.setHex(0xffffff);
      sniperWake.material.opacity = 0.34;
    }
    m.scale.setScalar(1.05);
    return m;
  }

  orbGrp.visible = true;
  sniperGrp.visible = false;
  if (kind === 0 || kind === 4) {
    orbBody.material.color.setHex(teamCore);
    orbBody.material.emissive.setHex(teamBright);
    orbBody.material.emissiveIntensity = overloaded ? 0.72 : 0.55;
    orbInner.material.color.setHex(team === 0 ? 0x7dd3fc : 0xfda4af);
    orbRim.material.color.setHex(overloaded ? 0xfef08a : teamLight);
    orbRim.material.opacity = overloaded ? 0.72 : 0.38;
    const visualScale = rad > 0 ? wx(rad) / PROJ_MESH_RADIUS : 1.0;
    m.scale.setScalar(visualScale);
  } else {
    orbBody.material.color.setHex(0x9333ea);
    orbBody.material.emissive.setHex(0xa855f7);
    orbBody.material.emissiveIntensity = 0.72;
    orbInner.material.color.setHex(0xe879f9);
    orbRim.material.color.setHex(0xd8b4fe);
    orbRim.material.opacity = 0.45;
    m.scale.setScalar(1.65);
  }
  return m;
}

// 弹道生命周期追踪：首见采样过载状态，消失时生成快速消散动画（避免生硬凭空消失）
const projMeta = new Map();
const projVanish = [];
let lastProjTi = -1;
const lastDeathTarget = [-1, -1, -1, -1, -1, -1];

// ------------------------------------------------------------ 回放数据解析
let R = null;

function parseStatLines(lines) {
  const stats = [];
  for (const raw of lines || []) {
    if (!raw || !raw.startsWith('STAT ')) continue;
    const v = raw.split(/\s+/).slice(1).map(Number);
    const idx = v[0];
    if (idx >= 0 && idx < 6) {
      stats[idx] = {
        dmgDealt: v[1] || 0,
        dmgTaken: v[2] || 0,
        healDone: v[3] || 0,
        stunT: v[4] || 0,
        slowT: v[5] || 0,
        kills: v[6] || 0,
        deaths: v[7] || 0,
        assists: v[8] || 0,
      };
    }
  }
  return Array.from({ length: 6 }, (_, p) => stats[p]).every(Boolean) ? stats : null;
}

function parseTeamStatLines(lines) {
  const ts = [];
  for (const raw of lines || []) {
    if (!raw || !raw.startsWith('TEAM_STAT ')) continue;
    const v = raw.split(/\s+/).slice(1).map(Number);
    const tm = v[0];
    if (tm === 0 || tm === 1) {
      ts[tm] = { killScore: v[1] || 0, zoneScore: v[2] || 0, hpItems: v[3] || 0, spItems: v[4] || 0 };
    }
  }
  return ts[0] && ts[1] ? ts : null;
}

function boardNames(players, tm) {
  const names = players.slice(tm * 3, tm * 3 + 3).map(p => p.name.replace(/\.exe$/i, ''));
  if (players.teamNames) return { team: players.teamNames[tm] || (tm ? 'B 队' : 'A 队'), members: names };
  if (names.every(n => n === names[0])) {
    return { team: names[0], members: names.map((n, i) => `${n}-P${i + 1}`) };
  }
  const prefix = names[0].split('_')[0];
  const team = prefix && names.every(n => n.startsWith(prefix + '_')) ? prefix : '';
  return {
    team: team || (tm ? 'B 队' : 'A 队'),
    members: names.map(n => (team ? n.slice(team.length + 1) : n).replace(/^(GPT|Gemini|Claude)-/i, '')),
  };
}

function parseReplayText(text) {
  const lines = text.split(/\r?\n/);
  let steps = 3600, seed = '1', map = null;
  const players = [];
  const states = [];
  const projsByT = new Map();
  const events = [];
  const killEvents = [];
  const evByT = new Map();
  const statLines = [];
  const teamStatLines = [];
  const details = createReplayDetails();

  for (const raw of lines) {
    if (!raw) continue;
    if (raw.startsWith('STEPS ')) steps = parseInt(raw.slice(6), 10) || 3600;
    else if (raw.startsWith('SEED ')) seed = raw.slice(5).trim();
    else if (raw.startsWith('MAP_JSON ')) map = JSON.parse(raw.slice(9));
    else if (raw.startsWith('TEAM_NAMES ')) {
      const names = JSON.parse(raw.slice(11));
      if (Array.isArray(names)) players.teamNames = names.map(teamName);
    }
    else if (raw.startsWith('PLAYER ')) {
      const p = raw.split(/\s+/);
      const idx = parseInt(p[1], 10);
      const team = p[2] === 'A' ? 0 : 1;
      const name = p.slice(10).join(' ') || `${p[2]}${p[3]}`;
      players[idx] = {
        idx, team, seat: parseInt(p[3], 10),
        body: parseInt(p[4], 10), main: parseInt(p[5], 10), sub: parseInt(p[6], 10),
        move: parseInt(p[7], 10), def: parseInt(p[8], 10), ult: parseInt(p[9], 10),
        name, label: `${p[2]}${p[3]} ${name.slice(0, 7)}`
      };
    } else if (raw.startsWith('S ')) {
      const parts = raw.split(' | ');
      const hdr = parts[0].split(/\s+/).slice(1).map(Number);
      const t = hdr[0];
      const units = [];
      for (let i = 1; i <= 6; i++) {
        const v = parts[i].trim().split(/\s+/).map(Number);
        units.push({
          x: v[0], y: v[1], dir: v[2], hp: v[3], max_hp: v[4], shield: v[5], sp: v[6],
          alive: v[7], respawn_t: v[8], flags: v[9], laser_t: v[10], laser_dir: v[11],
          bounty: v[12], deflect_dir: v[13] ?? v[2],
          windup_kind: v[14] ?? 0, windup_t: v[15] ?? 0, recovery_t: v[16] ?? 0,
          cd_main: v[17] ?? 0, cd_sub: v[18] ?? 0, cd_skill: v[19] ?? 0,
          cd_move: v[20] ?? 0, cd_def: v[21] ?? 0, windup_arg0: v[22] ?? 0,
          kills: v[23] ?? 0, deaths: v[24] ?? 0, assists: v[25] ?? 0
        });
      }
      states[t] = {
        t, scoreA: hdr[1], scoreB: hdr[2], zoneOwner: hdr[3], zoneProg: hdr[4],
        hpOn: hdr[5], hpTmr: hdr[6], spOn: hdr[7], spTmr: hdr[8], units
      };
    } else if (raw.startsWith('P ')) {
      const v = raw.split(/\s+/).slice(1).map(Number);
      const t = v[0];
      if (!projsByT.has(t)) projsByT.set(t, []);
      projsByT.get(t).push({ id: v[1], owner: v[2], team: v[3], kind: v[4], x: v[5], y: v[6], vx: v[7], vy: v[8], rad: v[9] });
    } else if (raw.startsWith('EV ')) {
      const p = raw.split(/\s+/);
      const ev = { t: parseInt(p[1], 10), kind: p[2], a: Number(p[3]), b: Number(p[4]), c: Number(p[5]), d: Number(p[6]) };
      events.push(ev);
      if (ev.kind === 'kill') killEvents.push(ev);
      if (!evByT.has(ev.t)) evByT.set(ev.t, []);
      evByT.get(ev.t).push(ev);
    } else if (raw.startsWith('STAT ')) {
      statLines.push(raw);
    } else if (raw.startsWith('TEAM_STAT ')) {
      teamStatLines.push(raw);
    } else {
      readReplayDetail(raw, details);
    }
  }
  const n = states.length - 1;
  const highlights = detectHighlights(events, states, n);
  const stats = parseStatLines(statLines);
  const teamStats = parseTeamStatLines(teamStatLines);
  details.commands.sort((a, b) => a.submit - b.submit || a.execute - b.execute || a.slot - b.slot);
  return { steps, seed, map, players, states, n, projsByT, events, killEvents, evByT, highlights, stats, teamStats, ...details };
}

function distToSeg2D(px, pz, x0, z0, x1, z1) {
  const dx = x1 - x0, dz = z1 - z0;
  const len2 = dx * dx + dz * dz;
  if (len2 <= 1e-9) return Math.hypot(px - x0, pz - z0);
  const f = clamp(((px - x0) * dx + (pz - z0) * dz) / len2, 0, 1);
  return Math.hypot(px - (x0 + dx * f), pz - (z0 + dz * f));
}

function traceKillProjectile(d, startT) {
  if (!R || !R.projsByT) return null;
  const killerTeam = d.killer >= 0 && d.killer < 6 ? (d.killer < 3 ? 0 : 1) : -1;
  let bestPr = null, bestTick = -1, bestDist = 4.5;
  for (const dt of [-1, 0, -2, 1]) {
    const tt = d.t + dt;
    const plist = R.projsByT.get(tt);
    if (!plist) continue;
    for (const pr of plist) {
      if (d.killer >= 0 && pr.owner !== d.killer && pr.team !== killerTeam) continue;
      const x0 = wx(pr.x), z0 = wz(pr.y);
      const x1 = wx(pr.x + pr.vx), z1 = wz(pr.y + pr.vy);
      const xm = wx(pr.x - pr.vx), zm = wz(pr.y - pr.vy);
      const dist = Math.min(distToSeg2D(d.x, d.z, x0, z0, x1, z1), distToSeg2D(d.x, d.z, xm, zm, x0, z0));
      const scoreDist = dist - (pr.owner === d.killer ? 0.45 : 0);
      if (dist <= 4.5 && scoreDist < bestDist) {
        bestDist = scoreDist;
        bestPr = pr;
        bestTick = tt;
      }
    }
    if (bestPr) break;
  }
  if (!bestPr) return null;

  const track = [];
  const minT = Math.max(0, Math.min(startT - 15, bestTick - 60));
  for (let tt = bestTick; tt >= minT; tt--) {
    const plist = R.projsByT.get(tt);
    const found = plist ? plist.find((p) => p.id === bestPr.id) : null;
    if (!found) break;
    track.push({ t: tt, x: wx(found.x), z: wz(found.y) });
  }
  track.reverse();
  if (!track.length) return null;
  const last = track[track.length - 1];
  if (d.t > last.t) track.push({ t: d.t, x: d.x, z: d.z });
  else { last.x = d.x; last.z = d.z; }
  return track;
}

function sampleProjTrack(track, tau) {
  if (!track || !track.length) return null;
  if (tau <= track[0].t) return track[0];
  const last = track[track.length - 1];
  if (tau >= last.t) return last;
  for (let i = 0; i < track.length - 1; i++) {
    const a = track[i], b = track[i + 1];
    if (tau >= a.t && tau <= b.t) {
      const f = (tau - a.t) / Math.max(1e-6, b.t - a.t);
      return { x: lerp(a.x, b.x, f), z: lerp(a.z, b.z, f) };
    }
  }
  return last;
}

function analyzeReplayClip(startT, endT) {
  if (!R || !R.states.length) {
    return { startT, endT, heroSlot: -1, deaths: [], maxDeathSpread: 0, deathSweep: false, hasBulletTrack: false };
  }
  const deaths = [];
  const scores = [0, 0, 0, 0, 0, 0];
  for (const ev of R.events) {
    if (ev.t >= startT - 6 && ev.t <= endT + 4 && ev.kind === 'kill') {
      const stAt = R.states[clamp(ev.t, 0, R.n)];
      const vu = stAt?.units[ev.b];
      if (vu) {
        deaths.push({ t: ev.t, killer: ev.a, victim: ev.b, x: wx(vu.x), z: wz(vu.y), projTrack: null, projStartT: -1 });
      }
    }
    if (ev.t < startT - 10 || ev.t > endT + 4 || ev.a < 0 || ev.a >= 6) continue;
    if (ev.kind === 'kill') scores[ev.a] += 4.0;
    else if (ev.kind === 'ult') scores[ev.a] += 2.8;
    else if (ev.kind === 'crit') scores[ev.a] += 1.6;
    else if (ev.kind === 'deflect') scores[ev.a] += 1.2;
    else if (ev.kind === 'trap') scores[ev.a] += 1.0;
    else if (ev.kind === 'slice' || ev.kind === 'shot') scores[ev.a] += 0.25;
  }
  deaths.sort((a, b) => a.t - b.t);
  let hasBulletTrack = false;
  for (const d of deaths) {
    const tr = traceKillProjectile(d, startT);
    if (tr && tr.length >= 2) {
      d.projTrack = tr;
      d.projStartT = tr[0].t;
      hasBulletTrack = true;
    }
  }

  let heroSlot = -1;
  let maxScore = 0;
  for (let p = 0; p < 6; p++) {
    if (scores[p] > maxScore) { maxScore = scores[p]; heroSlot = p; }
  }
  if (heroSlot < 0 && deaths.length > 0 && deaths[0].killer >= 0 && deaths[0].killer < 6) {
    heroSlot = deaths[0].killer;
  }

  let maxDeathSpread = 0;
  for (let i = 0; i < deaths.length; i++) {
    for (let j = i + 1; j < deaths.length; j++) {
      const d = Math.hypot(deaths[i].x - deaths[j].x, deaths[i].z - deaths[j].z);
      if (d > maxDeathSpread) maxDeathSpread = d;
    }
  }
  const deathSweep = deaths.length >= 2 && maxDeathSpread >= 5.5;
  return { startT, endT, heroSlot, deaths, maxDeathSpread, deathSweep, hasBulletTrack };
}

// ------------------------------------------------------------ 防抽动平滑相机状态机、滚轮缩放与智能导播镜头
const camState = {
  inited: false,
  inReplay: false,
  lastMode: '',
  lastTau: 0,
  pos: new THREE.Vector3(0, 32, 34),
  target: new THREE.Vector3(0, 0, 0),
  weights: [1, 1, 1, 1, 1, 1],
  zoom: 1.0,
  zoomTarget: 1.0,
  followPull: 0,
  followDeadT: 0,
  followYaw: 0,
  smartAngIdx: 0,
  smartLastSwitchTau: -999,
  smartDist: 28,
  smartHeat: 0
};

canvas.addEventListener('wheel', (e) => {
  if (!R || document.body.classList.contains('render-mode')) return;
  const mode = $('camSel').value;
  if (mode === 'free') return; // 自由视角由 OrbitControls 自己处理滚轮
  e.preventDefault();
  camState.zoomTarget = clamp(camState.zoomTarget * Math.exp(e.deltaY * 0.0011), 0.35, 1.9);
}, { passive: false });

canvas.addEventListener('dblclick', () => {
  if ($('camSel').value !== 'free') camState.zoomTarget = 1.0;
});

function computeSmartDirector(st, tau) {
  // 收集当前交火热点（战斗距离、近期大招/击杀/交火事件、前摇）
  const unitHeat = [0.25, 0.25, 0.25, 0.25, 0.25, 0.25];
  let totalHeat = 0;

  for (let i = 0; i < 3; i++) {
    if (!st.units[i].alive) { unitHeat[i] = 0; continue; }
    for (let j = 3; j < 6; j++) {
      if (!st.units[j].alive) continue;
      const d = Math.hypot(wx(st.units[i].x - st.units[j].x), wz(st.units[i].y - st.units[j].y));
      if (d < 10) {
        const h = (10 - d) * 0.45;
        unitHeat[i] += h;
        unitHeat[j] += h;
        totalHeat += h;
      }
    }
  }
  for (let p = 0; p < 6; p++) {
    if (!st.units[p].alive) { unitHeat[p] = 0; continue; }
    if (st.units[p].laser_t > 0 || st.units[p].windup_t > 0) {
      unitHeat[p] += 2.6;
      totalHeat += 2.6;
    }
  }

  const ti = Math.floor(tau);
  let bigBurst = false;
  for (let dt = 0; dt <= 24; dt++) {
    const evs = R.evByT.get(ti - dt);
    if (!evs) continue;
    const w = 1 - dt / 25;
    for (const ev of evs) {
      let val = 0;
      let actor = ev.a;
      if (ev.kind === 'kill') { val = 6.5 * w; actor = ev.b; bigBurst = true; }
      else if (ev.kind === 'ult') { val = 5.5 * w; bigBurst = true; }
      else if (ev.kind === 'shot' || ev.kind === 'slice' || ev.kind === 'deflect' || ev.kind === 'trap') { val = 2.0 * w; }
      else if (ev.kind === 'heal') { val = 1.1 * w; }
      if (actor >= 0 && actor < 6) {
        unitHeat[actor] += val;
        totalHeat += val;
      }
    }
  }

  let sx = 0, sz = 0, sw = 0;
  for (let p = 0; p < 6; p++) {
    const w = unitHeat[p] * (0.2 + 0.8 * camState.weights[p]);
    if (w > 0.01) {
      sx += wx(st.units[p].x) * w;
      sz += wz(st.units[p].y) * w;
      sw += w;
    }
  }
  let cx = sw > 0.05 ? sx / sw : 0;
  let cz = sw > 0.05 ? sz / sw : 0;

  // 计算焦点周围散布度（判断应该推近特写还是拉远全景）
  let varSum = 0, maxR = 2.5;
  for (let p = 0; p < 6; p++) {
    const w = unitHeat[p] * camState.weights[p];
    if (w > 0.15) {
      const d = Math.hypot(wx(st.units[p].x) - cx, wz(st.units[p].y) - cz);
      varSum += d * w;
      if (d > maxR && w > 0.8) maxR = d;
    }
  }
  const spread = sw > 0.05 ? clamp(varSum / sw + maxR * 0.35, 3.0, 18.0) : 12.0;

  // 平滑热度，决定特写缩放与视角切换
  camState.smartHeat = lerp(camState.smartHeat, totalHeat, 0.08);
  const wantDist = camState.smartHeat > 2.2
    ? clamp(15.5 + spread * 1.45, 16.5, 36.0)
    : clamp(26.0 + spread * 1.15, 28.0, 44.0);
  camState.smartDist = lerp(camState.smartDist, wantDist, 0.06);

  // 每隔一段交战节奏平滑换一次机位角度，避免来回频繁切换
  const sinceSwitch = Math.abs(tau - camState.smartLastSwitchTau);
  if (sinceSwitch >= 110 || (bigBurst && sinceSwitch >= 65)) {
    camState.smartLastSwitchTau = tau;
    // 判断对战轴向：若主要上下交火，侧视角/斜视角观感更好；若左右拉扯，主/斜视角更好
    let dxSpan = 0, dzSpan = 0;
    for (let p = 0; p < 6; p++) {
      if (!st.units[p].alive) continue;
      dxSpan += Math.abs(wx(st.units[p].x) - cx);
      dzSpan += Math.abs(wz(st.units[p].y) - cz);
    }
    const candidates = dzSpan > dxSpan * 1.15 ? [1, 2, 3, 4, 0] : [0, 1, 2, 3, 4];
    const nextIdx = candidates[(candidates.indexOf(camState.smartAngIdx) + 1) % candidates.length];
    camState.smartAngIdx = nextIdx;
  }

  const ANGLES = [
    [0.0, 0.92, 0.68],    // 南偏仰主转播
    [0.72, 0.72, 0.68],   // 东南斜角
    [-0.72, 0.72, 0.68],  // 西南斜角
    [0.94, 0.34, 0.64],   // 东侧略斜转播
    [-0.94, 0.34, 0.64],  // 西侧略斜转播
  ];
  const a = ANGLES[camState.smartAngIdx % ANGLES.length];
  return {
    tx: cx * 0.72,
    ty: 0.4,
    tz: cz * 0.72,
    px: cx * 0.65 + a[0] * camState.smartDist,
    py: camState.smartDist * a[2] + 3.5,
    pz: cz * 0.65 + a[1] * camState.smartDist
  };
}

const LIVE_MIN_PITCH = 0.32;     // 低仰角开阔视野，同时相机高于己方模型与铭牌不遮挡前方瞄准视线
const LIVE_MAX_PITCH = 0.91;     // 俯视控制极限，仍保留足够前方视野并可脚边施法
const LIVE_DEFAULT_PITCH = 0.52; // ~30°
const LIVE_COMFORT_PITCH = 0.52; // ~30°，防晕 3D 模式锁定俯仰角，平稳无上下晃动
const LIVE_MOBILE_PITCH = 0.98;  // ~56°，移动端荒野乱斗式固定俯视角
const COMFORT_EDGE_ZONE = 0.12;        // 左右屏幕各 12% 接近边缘区域触发转向
const COMFORT_BOTTOM_EXCLUDE = 0.86;   // 屏幕底部 14%（含 HUD 与头像栏）不触发转向
const COMFORT_SNAP_ANGLE = Math.PI / 6; // 防晕模式：每次步进转动 30°
const COMFORT_SNAP_DWELL = 1.0;        // 首次在边缘停留 1 秒触发转向
function getComfortNextInterval(turnCount) {
  return turnCount <= 0 ? 1.0 : Math.max(0.5, 1.0 - (0.5 / 3) * Math.min(3, turnCount));
}

function livePitchToAimDist(pitch) {
  const t = clamp((pitch - LIVE_MIN_PITCH) / (LIVE_MAX_PITCH - LIVE_MIN_PITCH), 0, 1);
  const u = 1 - t;
  return 0.6 + 16.9 * Math.pow(u, 1.45);
}

function livePitchToLookAhead(pitch) {
  const t = clamp((pitch - LIVE_MIN_PITCH) / (LIVE_MAX_PITCH - LIVE_MIN_PITCH), 0, 1);
  return lerp(5.2, 1.4, t);
}

function liveForwardYaw(slot) {
  return slot < 3 ? Math.PI / 2 : -Math.PI / 2;
}

function liveDefaultPitch() {
  if (liveState.touchMode) {
    const preset = MOBILE_CAM_PRESETS[mobileCtrl?.getConfig()?.camPreset] || MOBILE_CAM_PRESETS.mid;
    return preset.pitch;
  }
  return liveState.comfortMode ? LIVE_COMFORT_PITCH : LIVE_DEFAULT_PITCH;
}

function shortestAngleDiff(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function spectatorFollowZoom(st, idx, zone) {
  const u = st.units[idx];
  let nearestDist = Infinity;
  for (let p = 0; p < st.units.length; p++) {
    const other = st.units[p];
    if (p === idx || !other.alive) continue;
    nearestDist = Math.min(nearestDist, Math.hypot(other.x - u.x, other.y - u.y));
  }
  const zoneEdgeDist = Math.hypot(u.x - zone.x, u.y - zone.y) - zone.r;
  const awayFromPlayers = THREE.MathUtils.smoothstep(nearestDist, zone.r, 2 * zone.r);
  const awayFromZone = THREE.MathUtils.smoothstep(zoneEdgeDist, 0.25 * zone.r, 1.5 * zone.r);
  return lerp(1.0, 0.75, awayFromPlayers * awayFromZone);
}

// 正常观战 / 高光受害者 POV 共用机位：固定从本方半场斜上方俯瞰，只跟随位置、不随角色朝向旋转。
// pull∈[0,1]：被观战者阵亡时平滑拉远，焦点移向存活选手重心让观众看到其余战斗，复活后拉回。
function computeFollowView(st, idx, pull, yaw = null, pitch = null, comfort = false, touchTopDown = false) {
  const u = st.units[idx];
  const ux = wx(u.x), uz = wz(u.y);
  const zSign = idx < 3 ? -1 : 1;
  let tx = ux, ty = 0.6, tz = uz - zSign * 2.0;
  // 俯角略压低（~33°），更好展示角色前方视野与战场纵深
  let ox = 0, oy = 11.0, oz = zSign * 17.0;
  if (touchTopDown) {
    // 移动端俯视角（近/中/远三档）：按 lockCamYaw / lockCamPitch 决定是否跟随当前旋转角
    const mCfg = mobileCtrl?.getConfig();
    const fYaw = (!mCfg?.lockCamYaw && yaw != null) ? yaw : liveForwardYaw(idx);
    const camCfg = MOBILE_CAM_PRESETS[mCfg?.camPreset] || MOBILE_CAM_PRESETS.mid;
    const pAng = (!mCfg?.lockCamPitch && pitch != null) ? clamp(pitch, LIVE_MIN_PITCH, 1.18) : camCfg.pitch;
    const aspectBoost = clamp(1.45 / Math.max(0.55, camera.aspect || 1.77), 1.0, 1.75);
    const dist = camCfg.dist * aspectBoost;
    const horiz = Math.cos(pAng) * dist;
    const ahead = camCfg.ahead;
    ty = 0.55;
    oy = Math.sin(pAng) * dist;
    ox = -Math.cos(fYaw) * horiz;
    oz = -Math.sin(fYaw) * horiz;
    tx = ux + Math.cos(fYaw) * ahead;
    tz = uz + Math.sin(fYaw) * ahead;
  } else if (yaw != null) {
    // 手操模式：机位受鼠标 yaw/pitch 控制；防晕 3D 模式锁定俯仰角并保持角色居中、视野稳定
    const dist = 20.0;
    const pAng = comfort ? LIVE_COMFORT_PITCH : clamp(pitch ?? LIVE_DEFAULT_PITCH, LIVE_MIN_PITCH, LIVE_MAX_PITCH);
    const pt = clamp((pAng - LIVE_MIN_PITCH) / (LIVE_MAX_PITCH - LIVE_MIN_PITCH), 0, 1);
    const horiz = Math.cos(pAng) * dist;
    const ahead = comfort ? 2.0 : livePitchToLookAhead(pAng);
    ty = comfort ? 0.72 : lerp(0.88, 0.6, pt);
    oy = Math.sin(pAng) * dist;
    ox = -Math.cos(yaw) * horiz;
    oz = -Math.sin(yaw) * horiz;
    tx = ux + Math.cos(yaw) * ahead;
    tz = uz + Math.sin(yaw) * ahead;
  }
  if (pull > 0.001) {
    let fx = 0, fz = 0, wSum = 0;
    for (let p = 0; p < 6; p++) {
      const w = camState.weights[p];
      if (w > 0.001) {
        fx += wx(st.units[p].x) * w;
        fz += wz(st.units[p].y) * w;
        wSum += w;
      }
    }
    if (wSum > 0.05) {
      const k = pull * 0.85;
      tx = lerp(tx, fx / wSum, k);
      tz = lerp(tz, fz / wSum, k);
    }
  }
  // 镜头距离与缩放倍率成反比，阵亡时沿用全景机位的距离。
  const followDistScale = yaw == null ? 1 / spectatorFollowZoom(st, idx, R.map.zone) : 1.0;
  const scale = lerp(followDistScale, 2.0, pull);
  ox *= scale; oy *= scale; oz *= scale;
  return { tx, ty, tz, px: tx + ox, py: ty + oy, pz: tz + oz };
}

function computeReplayCamera(st, tau, meta) {
  if (meta.povSlot != null) {
    // 受害者视角与正常观战同机位：固定半场角度，不再随受害者朝向旋转；阵亡时同样拉远
    return computeFollowView(st, meta.povSlot, camState.followPull);
  }
  const span = Math.max(1, meta.endT - meta.startT);
  const clipFrac = clamp((tau - meta.startT) / span, 0, 1);

  // 有击杀时：以受击被杀敌人始终入镜为核心；有致命子弹则从首发弹道开始追踪，连杀时沿受害者链顺滑推进（不强绑主角）
  if (meta.deaths.length >= 1) {
    const deaths = meta.deaths;
    const d0 = deaths[0];
    const dLast = deaths[deaths.length - 1];
    let fx = d0.x, fz = d0.z;
    let rad = 12.6;

    // 1. 首个击杀前：优先追踪致命子弹，否则提前切向第一名受害者确保击杀瞬间入镜
    if (tau < d0.t) {
      const vu0 = st.units[d0.victim];
      const vx0 = (vu0 && vu0.alive) ? wx(vu0.x) : d0.x;
      const vz0 = (vu0 && vu0.alive) ? wz(vu0.y) : d0.z;
      const ku0 = d0.killer >= 0 && d0.killer < 6 ? st.units[d0.killer] : null;
      const kx0 = (ku0 && ku0.alive) ? wx(ku0.x) : vx0;
      const kz0 = (ku0 && ku0.alive) ? wz(ku0.y) : vz0;

      if (d0.projTrack && d0.projTrack.length >= 2) {
        const pt = sampleProjTrack(d0.projTrack, clamp(tau + 1.5, d0.projStartT, d0.t));
        const pStart = d0.projTrack[0];
        if (tau < d0.projStartT) {
          const s = clamp((tau - (d0.projStartT - 10)) / 10, 0, 1);
          const u = s * s * (3 - 2 * s);
          fx = lerp(kx0, pStart.x, u);
          fz = lerp(kz0, pStart.z, u);
        } else {
          const s = clamp((tau - d0.projStartT) / 3.0, 0, 1);
          fx = lerp(lerp(kx0, pStart.x, 0.65), pt.x, s);
          fz = lerp(lerp(kz0, pStart.z, 0.65), pt.z, s);
        }
        const remRatio = clamp((d0.t - tau) / Math.max(1, d0.t - d0.projStartT), 0, 1);
        rad = lerp(12.2, 13.8, remRatio);
      } else {
        const s = clamp((tau - (d0.t - 13)) / 11, 0, 1);
        const u = s * s * (3 - 2 * s);
        const startX = ku0 ? lerp(kx0, vx0, 0.4) : vx0;
        const startZ = ku0 ? lerp(kz0, vz0, 0.4) : vz0;
        fx = lerp(startX, vx0, u);
        fz = lerp(startZ, vz0, u);
        const sep = Math.hypot(kx0 - vx0, kz0 - vz0);
        if (sep < 12) rad = clamp(12.2 + (1 - u) * sep * 0.25, 12.2, 14.5);
      }
    } else if (deaths.length >= 2 && tau <= dLast.t) {
      // 2. 连续击杀阶段：沿被击杀者链顺滑过渡（若有第二发致命弹道则跟弹道切入），保障每名死者都在镜头内
      for (let i = 0; i < deaths.length - 1; i++) {
        const a = deaths[i], b = deaths[i + 1];
        if (tau >= a.t && tau <= b.t) {
          const gap = Math.max(1, b.t - a.t);
          const holdEnd = a.t + Math.min(4.0, gap * 0.22);
          const arriveT = Math.max(holdEnd + 0.5, b.t - 1.2);
          let targetX = b.x, targetZ = b.z;
          const bu = st.units[b.victim];
          if (bu && bu.alive && tau < b.t - 0.5) {
            targetX = wx(bu.x);
            targetZ = wz(bu.y);
          }
          if (b.projTrack && b.projTrack.length >= 2 && tau >= b.projStartT && gap > 5) {
            const pt = sampleProjTrack(b.projTrack, clamp(tau + 1.5, b.projStartT, b.t));
            const s = clamp((tau - Math.max(holdEnd, b.projStartT)) / Math.max(1, arriveT - Math.max(holdEnd, b.projStartT)), 0, 1);
            const u = s * s * (3 - 2 * s);
            fx = lerp(a.x, pt.x, u);
            fz = lerp(a.z, pt.z, u);
          } else {
            const s = clamp((tau - holdEnd) / Math.max(1, arriveT - holdEnd), 0, 1);
            const u = s * s * (3 - 2 * s);
            fx = lerp(a.x, targetX, u);
            fz = lerp(a.z, targetZ, u);
          }
          const spanDist = Math.hypot(b.x - a.x, b.z - a.z);
          if (gap <= 6) rad = clamp(12.2 + spanDist * 0.72, 12.2, 21.0);
          break;
        }
      }
    } else {
      fx = dLast.x;
      fz = dLast.z;
    }

    // 若同一时刻（±4 刻内）有多名敌人阵亡，居中拉宽以同时框住所有死者
    const nearGroup = deaths.filter((d) => Math.abs(d.t - tau) <= 4.0);
    if (nearGroup.length >= 2) {
      let gx = 0, gz = 0, gSpread = 0;
      for (const d of nearGroup) { gx += d.x; gz += d.z; }
      gx /= nearGroup.length; gz /= nearGroup.length;
      for (let i = 0; i < nearGroup.length; i++) {
        for (let j = i + 1; j < nearGroup.length; j++) {
          gSpread = Math.max(gSpread, Math.hypot(nearGroup[i].x - nearGroup[j].x, nearGroup[i].z - nearGroup[j].z));
        }
      }
      fx = lerp(fx, gx, 0.7);
      fz = lerp(fz, gz, 0.7);
      rad = Math.max(rad, clamp(12.2 + gSpread * 0.85, 12.2, 22.0));
    }

    let vx = dLast.x - d0.x, vz = dLast.z - d0.z;
    if (Math.hypot(vx, vz) < 0.5 && d0.projTrack && d0.projTrack.length >= 2) {
      const p0 = d0.projTrack[0], p1 = d0.projTrack[d0.projTrack.length - 1];
      vx = p1.x - p0.x; vz = p1.z - p0.z;
    }
    const vlen = Math.hypot(vx, vz);
    let nx = 0, nz = 1;
    if (vlen > 0.5) {
      nx = -vz / vlen;
      nz = vx / vlen;
      if (nz < 0) { nx = -nx; nz = -nz; }
    }
    const rot = (clipFrac - 0.5) * 0.38;
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const ox = nx * cs - nz * sn;
    const oz = nx * sn + nz * cs;
    const py = lerp(7.6, 11.4, clamp((rad - 12.2) / 10.0, 0, 1));
    return {
      tx: fx, ty: 0.85, tz: fz,
      px: fx + ox * rad, py, pz: fz + oz * rad
    };
  }

  // 分支 2：无击杀的高光（如大招团战），拉近高光焦点与智能导播视角
  if (meta.heroSlot >= 0 && meta.heroSlot < 6) {
    const hero = st.units[meta.heroSlot];
    const hx = wx(hero.x), hz = wz(hero.y);
    const baseAng = Math.PI * 0.5 + (meta.heroSlot % 2 === 0 ? 0.35 : -0.35) + (clipFrac - 0.5) * 0.42;
    return {
      tx: hx, ty: 0.9, tz: hz,
      px: hx + Math.cos(baseAng) * 12.4, py: 9.2, pz: hz + Math.sin(baseAng) * 12.4
    };
  }

  const s = computeSmartDirector(st, tau);
  return {
    tx: s.tx, ty: s.ty, tz: s.tz,
    px: lerp(s.tx, s.px, 0.72),
    py: Math.max(8.5, lerp(s.ty, s.py, 0.72)),
    pz: lerp(s.tz, s.pz, 0.72)
  };
}

// 当前单角色主视角的席位：高光受害者 POV > 跟随视角 > 手操席位；非单角色视角返回 -1
function currentViewSlot() {
  const meta = replayClip.active ? replayClip.meta : (offlineReplay.active ? offlineReplay.meta : null);
  if (meta && meta.povSlot != null) return meta.povSlot;
  const mode = $('camSel').value;
  if (mode.startsWith('follow')) return parseInt(mode.slice(6), 10);
  if (liveState.active) return liveState.humanSlot;
  return -1;
}

const _desiredPos = new THREE.Vector3();
const _desiredTarget = new THREE.Vector3();

function updateCamera(st, tau, dtReal, camOverride) {
  if (camOverride) {
    camera.position.set(camOverride.px, camOverride.py, camOverride.pz);
    camera.lookAt(camOverride.tx, camOverride.ty || 0, camOverride.tz);
    return;
  }
  const mode = $('camSel').value;
  const wasFree = camState.lastMode === 'free';
  controls.enabled = mode === 'free';
  if (mode === 'free') {
    if (!wasFree && camState.inited) {
      controls.target.copy(camState.target);
    }
    controls.update();
    camState.pos.copy(camera.position);
    camState.target.copy(controls.target);
    camState.lastMode = mode;
    camState.lastTau = tau;
    camState.inReplay = false;
    return;
  }

  // 从自由视角切回固定/跟随视角时，直接从当前镜头位置滑飞过去，不瞬间闪现
  if (wasFree) {
    camState.pos.copy(camera.position);
    camState.target.copy(controls.target);
  }

  const activeReplayMeta = replayClip.active ? replayClip.meta : (offlineReplay.active ? offlineReplay.meta : null);
  const enteringReplay = !!activeReplayMeta && !camState.inReplay;
  let timelineJump = !camState.inited || (Math.abs(tau - camState.lastTau) > 15 && !activeReplayMeta && !camState.inReplay);
  const modeChanged = camState.lastMode !== mode;
  camState.lastMode = mode;
  camState.lastTau = tau;

  // 平滑更新各角色存活权重，消除复活/阵亡瞬间的重心跳变抽动
  const wAlpha = timelineJump ? 1.0 : 1 - Math.exp(-1.8 * dtReal);
  for (let p = 0; p < 6; p++) {
    const want = st.units[p].alive ? 1 : 0;
    camState.weights[p] = lerp(camState.weights[p], want, wAlpha);
  }

  let focusX = 0, focusZ = 0, wSum = 0;
  for (let p = 0; p < 6; p++) {
    const w = camState.weights[p];
    if (w > 0.001) {
      focusX += wx(st.units[p].x) * w;
      focusZ += wz(st.units[p].y) * w;
      wSum += w;
    }
  }
  if (wSum > 0.05) { focusX /= wSum; focusZ /= wSum; }

  // 主视角阵亡拉远：跟随观战或高光受害者 POV 时，主角死亡平滑拉远看全场，复活再平滑拉回
  let followIdx = -1;
  if (activeReplayMeta) {
    if (activeReplayMeta.povSlot != null) followIdx = activeReplayMeta.povSlot;
  } else if (mode.startsWith('follow')) {
    followIdx = parseInt(mode.slice(6), 10);
  }
  const followDead = followIdx >= 0 && followIdx < 6 && !st.units[followIdx].alive;
  const pullSnap = timelineJump || modeChanged || enteringReplay;
  // 阵亡后先停留 0.5s 再开始拉远，避免死亡瞬间镜头立刻甩开
  if (pullSnap) camState.followDeadT = followDead ? 0.5 : 0;
  else camState.followDeadT = followDead ? Math.min(0.5, camState.followDeadT + dtReal) : 0;
  const pullWant = followDead && camState.followDeadT >= 0.5 ? 1 : 0;
  camState.followPull = pullSnap ? pullWant : lerp(camState.followPull, pullWant, 1 - Math.exp(-2.4 * dtReal));

  // 手操模式：镜头朝向由鼠标 liveState.camYaw / camPitch 控制，不再跟随角色移动朝向旋转；
  // 阵亡至复活期间平滑回正到向前视角，复活瞬间精确回正，避免重生后背向战场
  if (liveState.active) {
    const me = st.units[liveState.humanSlot];
    if (me) {
      const fwdYaw = liveForwardYaw(liveState.humanSlot);
      const fwdPitch = liveDefaultPitch();
      if (!me.alive) {
        const recenterAlpha = pullSnap ? 1 : 1 - Math.exp(-3.6 * dtReal);
        liveState.camYaw += shortestAngleDiff(liveState.camYaw, fwdYaw) * recenterAlpha;
        liveState.camPitch = lerp(liveState.camPitch, fwdPitch, recenterAlpha);
        liveState.aimDist = livePitchToAimDist(liveState.camPitch);
      } else if (!liveState.wasAlive) {
        liveState.camYaw = fwdYaw;
        liveState.camPitch = fwdPitch;
        liveState.aimDist = livePitchToAimDist(fwdPitch);
        updateAimFromCameraCenter();
      }
      liveState.wasAlive = !!me.alive;
    }
  }
  const liveFollow = liveState.active && !activeReplayMeta && mode.startsWith('follow') &&
    parseInt(mode.slice(6), 10) === liveState.humanSlot;
  if (liveFollow) {
    if (liveState.touchMode) {
      const mCfg = mobileCtrl?.getConfig();
      if (mCfg?.lockCamYaw) liveState.camYaw = liveForwardYaw(liveState.humanSlot);
      if (mCfg?.lockCamPitch) liveState.camPitch = liveDefaultPitch();
    }
    camState.followYaw = liveState.camYaw;
  }

  const desiredPos = _desiredPos;
  const desiredTarget = _desiredTarget;

  if (activeReplayMeta) {
    const rc = computeReplayCamera(st, tau, activeReplayMeta);
    desiredTarget.set(rc.tx, rc.ty, rc.tz);
    desiredPos.set(rc.px, rc.py, rc.pz);
    if (enteringReplay && camState.inited && camState.pos.distanceTo(desiredTarget) > 16) {
      camState.pos.lerp(desiredPos, 0.35);
      camState.target.lerp(desiredTarget, 0.55);
      timelineJump = false;
    }
  } else if (mode === 'smart' || mode === 'smart_replay') {
    const s = computeSmartDirector(st, tau);
    desiredTarget.set(s.tx, s.ty, s.tz);
    desiredPos.set(s.px, s.py, s.pz);
  } else if (mode === 'broadcast') {
    desiredTarget.set(focusX * 0.42, 0.2, focusZ * 0.42);
    desiredPos.set(focusX * 0.32, 31, 33 + focusZ * 0.25);
  } else if (mode === 'full_side_west') {
    desiredTarget.set(-3, 0, 0);
    desiredPos.set(-52, 49, 0);
  } else if (mode === 'full_side_east') {
    desiredTarget.set(3, 0, 0);
    desiredPos.set(52, 49, 0);
  } else if (mode === 'side_east') {
    desiredTarget.set(focusX * 0.35, 0.2, focusZ * 0.42);
    desiredPos.set(34 + focusX * 0.2, 26, focusZ * 0.35);
  } else if (mode === 'side_west') {
    desiredTarget.set(focusX * 0.35, 0.2, focusZ * 0.42);
    desiredPos.set(-34 + focusX * 0.2, 26, focusZ * 0.35);
  } else if (mode === 'diag_se') {
    desiredTarget.set(focusX * 0.4, 0.2, focusZ * 0.4);
    desiredPos.set(25 + focusX * 0.25, 25, 25 + focusZ * 0.25);
  } else if (mode === 'diag_sw') {
    desiredTarget.set(focusX * 0.4, 0.2, focusZ * 0.4);
    desiredPos.set(-25 + focusX * 0.25, 25, 25 + focusZ * 0.25);
  } else if (mode === 'top') {
    desiredTarget.set(0, 0, 0);
    desiredPos.set(0, 56, 0.01);
  } else if (mode.startsWith('follow')) {
    const idx = parseInt(mode.slice(6), 10);
    const isHumanLive = liveFollow && idx === liveState.humanSlot;
    const yaw = isHumanLive ? liveState.camYaw : null;
    const pitch = isHumanLive ? liveState.camPitch : null;
    const fv = computeFollowView(st, idx, camState.followPull, yaw, pitch, isHumanLive && liveState.comfortMode, isHumanLive && liveState.touchMode);
    desiredTarget.set(fv.tx, fv.ty, fv.tz);
    desiredPos.set(fv.px, fv.py, fv.pz);
  }

  // 所有固定/转播/智能/跟随视角统一支持平滑滚轮缩放
  camState.zoom = lerp(camState.zoom, camState.zoomTarget, timelineJump ? 1.0 : 1 - Math.exp(-9.0 * dtReal));
  if (Math.abs(camState.zoom - 1.0) > 0.0005) {
    desiredPos.sub(desiredTarget).multiplyScalar(camState.zoom).add(desiredTarget);
  }

  // 切换视角模式时不瞬移，平滑飞越过去（仅在时间轴大跳或首次加载时立即对齐）
  const flyRate = activeReplayMeta ? 7.5 : (liveFollow && !followDead ? (liveState.comfortMode ? 7.0 : 22.0) : (modeChanged ? 4.4 : 3.8));
  const cAlpha = (timelineJump || liveState.snapCamOnce) ? 1.0 : 1 - Math.exp(-flyRate * dtReal);
  liveState.snapCamOnce = false;
  camState.pos.lerp(desiredPos, cAlpha);
  camState.target.lerp(desiredTarget, cAlpha);
  camState.inited = true;
  camState.inReplay = !!activeReplayMeta;

  camera.position.copy(camState.pos);
  camera.lookAt(camState.target);
}

// ------------------------------------------------------------ UI 同步与渲染循环
const WEP_ICONS = ['⚡', '⌖', '⚔', '✚'];
const WEP_MAIN_CDS = [18, 50, 36, 50];
const WEP_SUB_CDS = [36, 100, 72, 100];
const SKILL_SLOT_TAGS = ['🔥过载', '✕2双重', '💥强力', '◎陷阱'];
const SKILL_SLOT_CDS = [240, 200, 160, 200];
const MOVE_SLOT_TAGS = ['💨冲刺', '👁隐匿', '»疾行'];
const MOVE_SLOT_CDS = [240, 420, 420];
const DEF_SLOT_TAGS = ['🛡偏转', '⛨护盾', '✿生长'];
const DEF_SLOT_CDS = [320, 480, 600];

const cards = [[], []];
function buildRosterUI() {
  for (const tm of [0, 1]) {
    $(tm ? 'nameB' : 'nameA').textContent = (tm ? '红方 ' : '蓝方 ') + boardNames(R.players, tm).team;
    const root = $(tm === 0 ? 'rosterA' : 'rosterB');
    root.innerHTML = '';
    cards[tm] = [];
    for (let k = 0; k < 3; k++) {
      const p = tm * 3 + k;
      const pl = R.players[p];
      const div = document.createElement('div');
      div.className = 'ucard';
      div.innerHTML = `
        <div class="row1">
          <span class="nm"><span style="color:${TEAM_GLOW[tm]}">${tm === 0 ? 'A' : 'B'}${k + 1}</span> ${escHtml(pl.name)}</span>
          <span class="kda">0/0/0</span>
          <span class="tag">${BODY_NAMES[pl.body]}·${WEP_NAMES[pl.main]}</span>
        </div>
        <div class="bars">
          <div class="bwrap"><div class="hp" style="width:100%"></div><div class="sh" style="width:0%"></div></div>
          <div class="bwrap"><div class="sp" style="width:0%"></div></div>
        </div>
        <div class="meta"><span class="hpTxt">100/100</span><span class="spTxt">SP 0 · ${ULT_NAMES[pl.ult]}</span></div>
        <div class="cdbar">
          <div class="cdslot ready"><div class="cdmask"></div><div class="cdico">${WEP_ICONS[pl.main]}主</div><div class="cdval">就绪</div></div>
          <div class="cdslot ready"><div class="cdmask"></div><div class="cdico">${WEP_ICONS[pl.sub]}副</div><div class="cdval">就绪</div></div>
          <div class="cdslot ready"><div class="cdmask"></div><div class="cdico">${SKILL_SLOT_TAGS[pl.main]}</div><div class="cdval">就绪</div></div>
          <div class="cdslot ready"><div class="cdmask"></div><div class="cdico">${MOVE_SLOT_TAGS[pl.move]}</div><div class="cdval">就绪</div></div>
          <div class="cdslot ready"><div class="cdmask"></div><div class="cdico">${DEF_SLOT_TAGS[pl.def]}</div><div class="cdval">就绪</div></div>
        </div>
      `;
      div.addEventListener('click', () => { if (!liveState.active) $('camSel').value = 'follow' + p; });
      root.appendChild(div);
      const cdEls = Array.from(div.querySelectorAll('.cdslot')).map((el) => ({
        el, mask: el.querySelector('.cdmask'), val: el.querySelector('.cdval')
      }));
      cards[tm].push({
        div, hp: div.querySelector('.hp'), sh: div.querySelector('.sh'), sp: div.querySelector('.sp'),
        hpTxt: div.querySelector('.hpTxt'), spTxt: div.querySelector('.spTxt'), kda: div.querySelector('.kda'), cdEls
      });
    }
  }
}

let lastUiKey = '';
let lastFeedKey = '';
function updateUI(st, tau) {
  const ti = Math.floor(tau);
  const uiKey = `${ti}|${R.n}|${$('camSel').value}|${liveState.active}|${R.events.length}`;
  if (uiKey === lastUiKey) return;
  lastUiKey = uiKey;
  if (liveState.active && R) {
    const isSpec = liveState.humanSlot < 0;
    updateHeroActionBar(isSpec ? null : R.players[liveState.humanSlot], isSpec ? null : st.units[liveState.humanSlot], isSpec);
    mobileCtrl?.updateHud(isSpec ? null : R.players[liveState.humanSlot], isSpec ? null : st.units[liveState.humanSlot], isSpec);
  }

  $('scoreA').textContent = st.scoreA;
  $('scoreB').textContent = st.scoreB;
  let kScoreA = 0, kScoreB = 0;
  for (const ev of (R.killEvents || R.events)) {
    if (ev.t > ti) { if (R.killEvents) break; continue; }
    if (ev.kind !== 'kill') continue;
    const tm = ev.a >= 0 ? (ev.a < 3 ? 0 : 1) : (ev.b < 3 ? 1 : 0);
    if (tm === 0) kScoreA += ev.d || 0;
    else kScoreB += ev.d || 0;
  }
  $('zoneScoreA').textContent = Math.max(0, st.scoreA - kScoreA);
  $('zoneScoreB').textContent = Math.max(0, st.scoreB - kScoreB);
  $('killScoreA').textContent = kScoreA;
  $('killScoreB').textContent = kScoreB;
  let ka = 0, kb = 0;
  for (let p = 0; p < 3; p++) ka += st.units[p].kills || 0;
  for (let p = 3; p < 6; p++) kb += st.units[p].kills || 0;
  $('killsA').textContent = ka;
  $('killsB').textContent = kb;
  $('clkTick').textContent = ti;
  $('clkMax').textContent = R.n;
  $('clkBar').style.width = `${(100 * ti / Math.max(1, R.n)).toFixed(2)}%`;
  $('steplbl').textContent = `${ti} / ${R.n}`;
  if (document.activeElement !== $('seek')) $('seek').value = String(ti);

  if (st.zoneOwner === 0) {
    $('zoneDot').style.background = TEAM_GLOW[0];
    $('zoneTxt').textContent = '蓝方占领中';
    zoneRingMat.emissive.set(TEAM_GLOW[0]);
    zoneFillMat.color.set(TEAM_GLOW[0]);
  } else if (st.zoneOwner === 1) {
    $('zoneDot').style.background = TEAM_GLOW[1];
    $('zoneTxt').textContent = '红方占领中';
    zoneRingMat.emissive.set(TEAM_GLOW[1]);
    zoneFillMat.color.set(TEAM_GLOW[1]);
  } else {
    $('zoneDot').style.background = '#94a3b8';
    $('zoneTxt').textContent = '占点中立';
    zoneRingMat.emissive.set('#94a3b8');
    zoneFillMat.color.set('#ffffff');
  }

  for (let p = 0; p < 6; p++) {
    const u = st.units[p];
    const pl = R.players[p];
    const c = cards[p < 3 ? 0 : 1][p % 3];
    c.div.classList.toggle('dead', !u.alive);
    c.div.classList.toggle('focus', $('camSel').value === 'follow' + p || (liveState.active && liveState.humanSlot === p));
    const hpPct = u.alive ? clamp((u.hp / Math.max(1, u.max_hp)) * 100, 0, 100) : 0;
    const shPct = u.alive ? clamp((u.shield / Math.max(1, u.max_hp)) * 100, 0, 100) : 0;
    const spPct = clamp(u.sp / 100, 0, 100);
    c.hp.style.width = `${hpPct}%`;
    c.sh.style.width = `${shPct}%`;
    c.sp.style.width = `${spPct}%`;
    c.hpTxt.textContent = u.alive ? `${Math.round(u.hp / 100)}/${Math.round(u.max_hp / 100)}` : `复活 ${(u.respawn_t / 20).toFixed(1)}s`;
    c.spTxt.textContent = `SP ${Math.floor(u.sp / 100)} · ${ULT_NAMES[pl.ult]}`;
    if (c.kda) c.kda.textContent = `${u.kills || 0}/${u.deaths || 0}/${u.assists || 0}`;

    const slotMeta = [
      { cd: u.cd_main || 0, max: WEP_MAIN_CDS[pl.main], act: [1, 3, 9].includes(u.windup_kind) },
      { cd: u.cd_sub || 0, max: WEP_SUB_CDS[pl.sub], act: u.windup_kind === 2 || u.windup_kind === 4 },
      {
        cd: u.cd_skill || 0,
        max: SKILL_SLOT_CDS[pl.main],
        act: (pl.main === 0 && (u.flags & 4096) !== 0) ||
             (pl.main === 1 && (u.flags & 8192) !== 0) ||
             (pl.main === 2 && (u.flags & 16384) !== 0) ||
             (pl.main === 3 && u.windup_kind === 5)
      },
      {
        cd: u.cd_move || 0,
        max: MOVE_SLOT_CDS[pl.move],
        act: (pl.move === 0 && (u.flags & 8) !== 0) ||
             (pl.move === 1 && (u.flags & 32) !== 0) ||
             (pl.move === 2 && u.alive && (u.cd_move || 0) > 320)
      },
      {
        cd: u.cd_def || 0,
        max: DEF_SLOT_CDS[pl.def],
        act: (pl.def === 0 && (u.flags & 16) !== 0) ||
             (pl.def === 1 && u.shield > 0) ||
             (pl.def === 2 && (u.flags & 512) !== 0)
      },
    ];
    for (let s = 0; s < 5; s++) {
      const m = slotMeta[s], sl = c.cdEls[s];
      const ready = m.cd <= 0;
      sl.el.classList.toggle('ready', ready && !m.act);
      sl.el.classList.toggle('active', !!m.act);
      sl.mask.style.height = ready ? '0%' : `${clamp((m.cd / Math.max(1, m.max)) * 100, 0, 100)}%`;
      sl.val.textContent = m.act ? '生效中' : (ready ? '就绪' : `${(m.cd / 20).toFixed(1)}s`);
    }
  }

  const recentAll = [];
  const minFeedT = Math.max(0, ti - 80);
  for (let et = minFeedT; et <= ti; et++) {
    const evList = R.evByT.get(et);
    if (!evList) continue;
    for (const e of evList) {
      if (e.kind === 'kill' || e.kind === 'item' || e.kind === 'ult' || e.kind === 'wiped') {
        recentAll.push(e);
      }
    }
  }
  const recent = recentAll.slice(-5);
  const feedKey = recent.map((e) => `${e.t}:${e.kind}:${e.a}:${e.b}:${e.d}`).join('|');
  if (feedKey !== lastFeedKey) {
    lastFeedKey = feedKey;
    const feed = $('feed');
    feed.innerHTML = '';
    for (const e of recent) {
      const div = document.createElement('div');
      let cls = '', txt = '';
      if (e.kind === 'kill') {
        cls = 'kill';
        const kn = e.a >= 0 ? R.players[e.a].label : '系统';
        txt = `[${e.t}] ${kn} 击杀 ${R.players[e.b].label} (+${e.d}分)`;
      } else if (e.kind === 'wiped') {
        cls = 'kill';
        txt = `[${e.t}] ${e.a === 0 ? '蓝方' : '红方'} 团灭！全队 +15 SP`;
      } else if (e.kind === 'item') {
        cls = 'item';
        txt = `[${e.t}] ${R.players[e.a].label} 拾取 ${e.b === 0 ? '生命道具' : '充能道具'}`;
      } else if (e.kind === 'ult') {
        cls = 'ult';
        txt = `[${e.t}] ${R.players[e.a].label} 释放大招【${ULT_NAMES[e.b]}】`;
      }
      div.className = 'fitem ' + cls;
      div.textContent = txt;
      feed.appendChild(div);
    }
  }
}

function getNearestState(idx) {
  if (R.states[idx]) return R.states[idx];
  for (let k = idx - 1; k >= 0; k--) if (R.states[k]) return R.states[k];
  for (let k = idx + 1; k <= R.n; k++) if (R.states[k]) return R.states[k];
  return R.states[0];
}

const _interpUnits = Array.from({ length: 6 }, () => ({
  x: 0, y: 0, dir: 0, hp: 0, max_hp: 1, shield: 0, sp: 0, alive: 0, respawn_t: 0,
  flags: 0, laser_t: 0, laser_dir: 0, bounty: 0, deflect_dir: 0,
  windup_kind: 0, windup_t: 0, recovery_t: 0,
  cd_main: 0, cd_sub: 0, cd_skill: 0, cd_move: 0, cd_def: 0, windup_arg0: 0,
  kills: 0, deaths: 0, assists: 0
}));
const _interpState = { t: 0, scoreA: 0, scoreB: 0, zoneOwner: -1, zoneProg: 0, hpOn: 0, spOn: 0, units: _interpUnits };

function interpState(tau) {
  const i = clamp(Math.floor(tau), 0, Math.max(0, R.n - 1));
  const j = Math.min(R.n, i + 1);
  const f = clamp(tau - i, 0, 1);
  const s0 = getNearestState(i);
  const s1 = R.states[j] || s0;
  for (let p = 0; p < 6; p++) {
    const a = s0.units[p], b = s1.units[p], out = _interpUnits[p];
    const sameLife = a.alive && b.alive;
    let dDiff = b.dir - a.dir;
    if (dDiff > 180000) dDiff -= 360000;
    if (dDiff < -180000) dDiff += 360000;
    out.x = sameLife ? lerp(a.x, b.x, f) : b.x;
    out.y = sameLife ? lerp(a.y, b.y, f) : b.y;
    out.dir = sameLife ? a.dir + dDiff * f : b.dir;
    out.hp = lerp(a.hp, b.hp, f);
    out.max_hp = a.max_hp;
    out.shield = lerp(a.shield, b.shield, f);
    out.sp = lerp(a.sp, b.sp, f);
    out.alive = b.alive;
    out.respawn_t = b.respawn_t;
    out.flags = a.flags;
    out.laser_t = a.laser_t;
    out.laser_dir = a.laser_dir;
    out.bounty = a.bounty;
    out.deflect_dir = a.deflect_dir;
    out.windup_kind = a.windup_kind;
    out.windup_t = a.windup_t;
    out.recovery_t = a.recovery_t;
    out.cd_main = a.cd_main ?? 0;
    out.cd_sub = a.cd_sub ?? 0;
    out.cd_skill = a.cd_skill ?? 0;
    out.cd_move = a.cd_move ?? 0;
    out.cd_def = a.cd_def ?? 0;
    out.windup_arg0 = a.windup_arg0 ?? 0;
    out.kills = a.kills ?? 0;
    out.deaths = a.deaths ?? 0;
    out.assists = a.assists ?? 0;
  }
  _interpState.t = tau;
  _interpState.scoreA = s0.scoreA;
  _interpState.scoreB = s0.scoreB;
  _interpState.zoneOwner = s0.zoneOwner;
  _interpState.zoneProg = s0.zoneProg;
  _interpState.hpOn = s0.hpOn;
  _interpState.spOn = s0.spOn;
  return _interpState;
}

const _sliceAge = [-1, -1, -1, -1, -1, -1];
const _lockedByPhantom = [false, false, false, false, false, false];
const _lockedByDeath = [false, false, false, false, false, false];
const _nextProjMap = new Map();
const _seenProjs = new Set();

function renderAt(tau, camOverride = null, dtReal = 0.016, audioRate = 0) {
  if (!R || unitObjs.length < 6) return;
  const st = interpState(tau);
  const ti = clamp(Math.floor(tau), 0, R.n);
  const frac = tau - ti;

  if (waterTex1 && waterTex1._clones) {
    for (const t of waterTex1._clones) { t.offset.x = (tau * 0.008) % 1; t.offset.y = (tau * 0.005) % 1; }
  }
  if (waterTex2 && waterTex2._clones) {
    for (const t of waterTex2._clones) { t.offset.x = (-tau * 0.006) % 1; t.offset.y = (tau * 0.007) % 1; }
  }
  if (zoneScanRing) zoneScanRing.rotation.y = tau * 0.025;

  for (const im of itemMeshes) {
    const on = im.kind === 0 ? st.hpOn : st.spOn;
    im.gem.visible = !!on;
    im.gem.rotation.y = tau * 0.12;
    im.gem.position.y = 0.65 + Math.sin(tau * 0.15) * 0.12;
    im.baseRing.material.opacity = on ? 0.78 : 0.2;
  }

  const sPrevIdx = (ti >= R.n && R.n > 0) ? R.n - 1 : ti;
  const sNextIdx = Math.min(R.n, sPrevIdx + 1);
  const sPrev = getNearestState(sPrevIdx), sNext = R.states[sNextIdx] || sPrev;
  const animLerp = 1 - Math.exp(-16 * dtReal);
  const slashLerp = 1 - Math.exp(-26 * dtReal);

  // 查询最近 7 刻内的挥刀事件用于显著挥砍动画
  const sliceAge = _sliceAge;
  sliceAge.fill(-1);
  for (let dt = 0; dt <= 7; dt++) {
    const evs = R.evByT.get(ti - dt);
    if (!evs) continue;
    for (const ev of evs) {
      if (ev.kind === 'slice' && ev.a >= 0 && ev.a < 6 && sliceAge[ev.a] < 0) {
        sliceAge[ev.a] = tau - ev.t;
      }
    }
  }

  // 武器默认静态持握角度（沿局部 -Y 为枪口/刃尖，法杖内部旋转后垂直朝上）
  // 能量空气炮 -45°，狙击枪/刀 -15°，法杖手臂保持 -90°（手平举、杖朝上）
  const IDLE_ARM_ANGLE = [-Math.PI / 4, -Math.PI / 12, -Math.PI / 12, -Math.PI / 2];
  const WALK_ARM_SWING = [true, false, true, false]; // 持狙击枪与法杖的手走路时不摆动

  const lockedByPhantom = _lockedByPhantom;
  const lockedByDeath = _lockedByDeath;
  lockedByPhantom.fill(false);
  lockedByDeath.fill(false);
  for (let p = 0; p < 6; p++) {
    const cu = st.units[p];
    if (cu.alive && cu.windup_kind === 8 && cu.windup_t > 0 && cu.windup_arg0 >= 0 && cu.windup_arg0 < 6) {
      lockedByPhantom[cu.windup_arg0] = true;
    }
    if (cu.alive && cu.windup_kind === 7 && cu.windup_t > 0 && cu.windup_arg0 >= 0 && cu.windup_arg0 < 6) {
      lockedByDeath[cu.windup_arg0] = true;
      lastDeathTarget[p] = cu.windup_arg0;
    }
  }
  // 死亡宣告跟踪弹飞行期间，被锁定者头顶标记常驻
  for (const pr of (R.projsByT.get(clamp(Math.floor(tau), 0, R.n)) || [])) {
    if (pr.kind === 3 && pr.owner >= 0 && pr.owner < 6 && lastDeathTarget[pr.owner] >= 0) {
      lockedByDeath[lastDeathTarget[pr.owner]] = true;
    }
  }

  const viewSlot = currentViewSlot();
  for (let p = 0; p < 6; p++) {
    const u = st.units[p], uo = unitObjs[p];
    const pl = R.players[p];
    const x = wx(u.x), z = wz(u.y);
    uo.grp.position.set(x, 0, z);
    uo.grp.rotation.y = -mdegToRad(u.dir);

    const isStun = (u.flags & 1) !== 0;
    const isStealth = (u.flags & 32) !== 0;
    // 单角色主视角：完全隐藏敌方隐匿单位（模型/血条/名称/标记），友方隐匿保持半透明
    const hideStealth = isStealth && !!u.alive && viewSlot >= 0 && (p < 3) !== (viewSlot < 3);
    uo.grp.visible = !hideStealth;
    uo.sp.visible = !hideStealth && !demoHideUnitHud;
    const isInvuln = (u.flags & 64) !== 0;
    const isUnstop = (u.flags & 128) !== 0;
    const isBless = (u.flags & 256) !== 0;
    const isGrowth = (u.flags & 512) !== 0;
    const isOverload = (u.flags & 4096) !== 0;
    const isDouble = (u.flags & 8192) !== 0;
    const isEmpowerBlade = (u.flags & 16384) !== 0;
    const isEmpMain = (pl.main === 0 && isOverload) || (pl.main === 1 && isDouble) || (pl.main === 2 && isEmpowerBlade);

    uo.body.visible = !!u.alive;
    uo.voxHolder.visible = !!u.alive;
    uo.arrow.visible = !!u.alive && !isStealth;
    uo.deadPillar.visible = !u.alive;
    uo.bodyMat.opacity = isStealth ? 0.15 : 0.92;
    for (const m of uo.voxMats) {
      m.transparent = isStealth;
      m.opacity = isStealth ? 0.16 : 1.0;
    }

    // 除法杖外的主武器小技能强化状态统一冒红光
    if (uo.mainEmpMats) {
      const pulse = 1.45 + 0.45 * Math.sin(tau * 0.55);
      for (const em of uo.mainEmpMats) {
        if (isEmpMain) {
          em.mat.color.setHex(0xff3b1f);
          em.mat.emissive.setHex(0xff1a1a);
          em.mat.emissiveIntensity = pulse;
        } else {
          em.mat.color.setHex(em.baseCol);
          em.mat.emissive.setHex(em.baseEmi);
          em.mat.emissiveIntensity = em.baseInt;
        }
      }
    }
    if (uo.mainEmpGlow) {
      uo.mainEmpGlow.visible = !!u.alive && isEmpMain;
      if (uo.mainEmpGlow.visible) {
        uo.mainEmpGlow.material.opacity = 0.34 + 0.16 * Math.sin(tau * 0.55);
      }
    }

    // 眩晕旋转金星 & 鬼魅一击头顶锁定标识
    uo.stunGrp.visible = !!u.alive && isStun;
    if (uo.stunGrp.visible) uo.stunGrp.rotation.y = tau * 0.38;
    uo.phantomLock.visible = !!u.alive && lockedByPhantom[p];
    if (uo.phantomLock.visible) {
      uo.phantomLock.rotation.y = -tau * 0.25;
      uo.phantomLock.position.y = uo.voxTopY + 0.34 + Math.sin(tau * 0.4) * 0.08;
    }
    uo.deathMark.visible = !!u.alive && lockedByDeath[p];
    if (uo.deathMark.visible) {
      uo.deathMark.position.y = uo.voxTopY + 0.48 + Math.sin(tau * 0.25 + p) * 0.025;
      uo.deathMark.scale.setScalar(1);
    }

    // 瞄准激光预警线（狙击前摇与二枪准备 3 / 4 / 9）
    uo.aimLine.visible = !!u.alive && [3, 4, 9].includes(u.windup_kind);

    // 致命激光前摇预警虚线（windup_kind === 6）
    const isLaserWindup = !!u.alive && u.windup_kind === 6 && u.windup_t > 0;
    uo.laserWarnGrp.visible = isLaserWindup;
    if (isLaserWindup) {
      uo.laserWarnGrp.rotation.y = -mdegToRad((u.windup_arg0 ?? u.dir) - u.dir);
      for (const tx of uo.laserWarnTexes) tx.offset.x = -(tau * 0.28) % 1;
      const prog = clamp(1 - u.windup_t / 20, 0, 1);
      const pulse = 0.88 + 0.12 * Math.sin(tau * 1.4);
      uo.laserWarnCenterMat.opacity = (0.62 + 0.33 * prog) * pulse;
      uo.laserWarnEdgeMat.opacity = (0.42 + 0.38 * prog) * pulse;
    }

    // 流畅平滑动画目标计算（移动 + 持械姿 + 前摇 + 大幅度挥刀 + 后摇）
    if (u.alive) {
      const moveDist = Math.hypot(sNext.units[p].x - sPrev.units[p].x, sNext.units[p].y - sPrev.units[p].y);
      const isMoving = moveDist > 25 && (u.flags & 1) === 0;
      const ph = tau * 0.78 + p * 1.1;
      const legSwing = isMoving ? Math.sin(ph) * 0.68 : 0;
      const armSwing = isMoving ? Math.sin(ph) * 0.85 : 0; // 加大手臂走路摆幅

      let tArmRx = IDLE_ARM_ANGLE[pl.main] + (WALK_ARM_SWING[pl.main] ? -armSwing : 0), tArmRy = 0;
      let tArmLx = IDLE_ARM_ANGLE[pl.sub] + (WALK_ARM_SWING[pl.sub] ? armSwing : 0), tArmLy = 0;
      const tFootA = legSwing, tFootB = -legSwing;
      const tBob = isMoving ? Math.abs(Math.sin(ph)) * 0.065 : 0;

      const wk = u.windup_kind;
      const sAge = sliceAge[p];
      let curLerp = animLerp;

      if (wk === 1) {
        tArmRx = -2.65; tArmRy = -0.35; curLerp = slashLerp;    // 刀主蓄力高举过顶
      } else if (wk === 2) {
        tArmLx = -2.65; tArmLy = 0.35; curLerp = slashLerp;     // 刀副蓄力高举
      } else if (wk === 3 || wk === 9) {
        tArmRx = -Math.PI / 2;                                  // 狙击主平举瞄准
      } else if (wk === 4) {
        tArmLx = -Math.PI / 2;                                  // 狙击副平举瞄准
      } else if (wk === 5) {                                      // 魔能陷阱前摇：高举法杖垂直朝天
        if (pl.main === 3) { tArmRx = -2.45; tArmRy = 0.0; }
        else tArmRx = -1.75;
        if (pl.sub !== 3) tArmLx = -1.35;
      } else if (wk === 7 || wk === 8) {                          // 死宣/鬼魅施法蓄力
        if (pl.main !== 3) tArmRx = -1.75;
        if (pl.sub !== 3) tArmLx = -1.35;
      } else if (wk === 6 || u.laser_t > 0) {                   // 激光蓄力或喷射
        tArmRx = -Math.PI / 2; tArmLx = -Math.PI / 2;
      } else if (sAge >= 0 && sAge <= 7) {                      // 刚挥刀 -> 猛烈劈砍横扫动画
        curLerp = slashLerp;
        const k = clamp(sAge / 3.2, 0, 1);
        const sweepX = lerp(-2.45, 0.55, k);
        const sweepY = lerp(-0.55, 0.72, k);
        if (pl.main === 2 || pl.sub !== 2) {
          tArmRx = sweepX; tArmRy = sweepY;
        } else {
          tArmLx = sweepX; tArmLy = -sweepY;
        }
      } else if (u.recovery_t > 0) {                            // 后摇回落动作（法杖始终保持90度）
        if (pl.main === 2) { tArmRx = 0.35; tArmRy = 0.45; }
        else if (pl.main !== 3) tArmRx = -0.75;
        if (pl.sub === 2 && pl.main !== 2) { tArmLx = 0.35; tArmLy = -0.45; }
        else if (pl.sub !== 3) tArmLx = -0.55;
      }

      const an = uo.anim;
      an.armRx = lerp(an.armRx, tArmRx, curLerp);
      an.armRy = lerp(an.armRy, tArmRy, curLerp);
      an.armLx = lerp(an.armLx, tArmLx, curLerp);
      an.armLy = lerp(an.armLy, tArmLy, curLerp);
      an.footA = lerp(an.footA, tFootA, animLerp);
      an.footB = lerp(an.footB, tFootB, animLerp);
      an.bob = lerp(an.bob, tBob, animLerp);
      an.staffRx = lerp(an.staffRx, (wk === 5 && pl.main === 3) ? -an.armRx : Math.PI / 2, curLerp);

      uo.voxHolder.position.y = 0.09 + an.bob;
      const pt = uo.voxParts;
      if (pt.armB) { pt.armB.rotation.x = an.armRx; pt.armB.rotation.y = an.armRy; }
      if (pt.armA) { pt.armA.rotation.x = an.armLx; pt.armA.rotation.y = an.armLy; }
      if (uo.mainStaffGrp) uo.mainStaffGrp.rotation.x = (wk === 5 && pl.main === 3) ? -an.armRx : an.staffRx;
      if (pt.footA) pt.footA.rotation.x = an.footA;
      if (pt.footB) pt.footB.rotation.x = an.footB;

      const tight = (u.flags & 1) !== 0 || u.windup_t > 0;
      const happy = !tight && (u.laser_t > 0 || isInvuln || (u.flags & 1024) !== 0);
      if (pt.face_open) pt.face_open.visible = !tight && !happy;
      if (pt.face_tight) pt.face_tight.visible = tight;
      if (pt.face_happy) pt.face_happy.visible = happy;
    }

    if (isStealth) {
      uo.glowMat.color.copy(uo.glowCol); uo.glowMat.opacity = 0.14;
    } else if (isInvuln || isBless) {
      uo.glowMat.color.setHex(0xfacc15); uo.glowMat.opacity = 0.95;
    } else if (isGrowth) {
      uo.glowMat.color.setHex(0x22c55e); uo.glowMat.opacity = 0.88;
    } else if (isUnstop) {
      uo.glowMat.color.setHex(0xa855f7); uo.glowMat.opacity = 0.85;
    } else if (isOverload || isDouble || isEmpowerBlade) {
      uo.glowMat.color.setHex(0xef4444); uo.glowMat.opacity = 0.82;
    } else {
      uo.glowMat.color.copy(uo.glowCol);
      uo.glowMat.opacity = u.alive ? 0.55 : 0.18;
    }

    uo.shieldSphere.visible = !!u.alive && u.shield > 0;
    uo.defArc.visible = !!u.alive && (u.flags & 16) !== 0;
    if (uo.defArc.visible) uo.defArc.rotation.y = -mdegToRad(u.deflect_dir - u.dir);

    const lm = laserMeshes[p];
    if (u.alive && u.laser_t > 0) {
      lm.visible = !hideStealth;
      const rad = mdegToRad(u.laser_dir);
      lm.position.set(x + Math.cos(rad) * uo.rad, 0, z + Math.sin(rad) * uo.rad);
      lm.rotation.y = -rad;
    } else {
      lm.visible = false;
    }

    drawUnitHud(uo, R.players[p], u);
    uo.sp.position.set(x, u.alive ? uo.voxTopY + 0.35 : 1.85, z);
    uo.sp.scale.set(2.3, 0.86, 1);
  }

  const plist = R.projsByT.get(ti) || [];
  const nextPlist = R.projsByT.get(ti + 1);
  _nextProjMap.clear();
  const hasNextProj = !!(nextPlist && nextPlist.length > 0 && frac > 0);
  if (hasNextProj) {
    for (const np of nextPlist) _nextProjMap.set(np.id, np);
  }
  if (lastProjTi >= 0 && (ti < lastProjTi || ti - lastProjTi > 3)) { projMeta.clear(); projVanish.length = 0; }
  lastProjTi = ti;
  _seenProjs.clear();
  let pidx = 0, ovIdx = 0;
  for (const pr of plist) {
    const np = hasNextProj ? _nextProjMap.get(pr.id) : null;
    const px = np ? wx(lerp(pr.x, np.x, frac)) : wx(pr.x + pr.vx * frac);
    const pz = np ? wz(lerp(pr.y, np.y, frac)) : wz(pr.y + pr.vy * frac);
    let meta = projMeta.get(pr.id);
    if (!meta) {
      meta = {
        x: px, z: pz, kind: pr.kind, team: pr.team,
        overload: pr.kind === 0 && pr.owner >= 0 && pr.owner < 6 && (st.units[pr.owner].flags & 4096) !== 0
      };
      projMeta.set(pr.id, meta);
    }
    if (pr.kind === 4) meta.overload = true;
    meta.x = px; meta.z = pz;
    _seenProjs.add(pr.id);
    const m = getProjMesh(pidx++, pr, meta.overload);
    m.position.set(px, 0.32, pz);
    const vx = np ? (np.x - pr.x) : pr.vx;
    const vy = np ? (np.y - pr.y) : pr.vy;
    if (vx !== 0 || vy !== 0) m.rotation.y = -Math.atan2(vy, vx);
    if (meta.overload && (pr.kind === 0 || pr.kind === 4)) {
      const fx = ensureOverloadFx(ovIdx++);
      fx.visible = true;
      fx.position.set(px, 0.32, pz);
      fx.scale.setScalar(m.scale.x);
      fx.rotation.set(tau * 0.35, tau * 0.22, tau * 0.15);
    }
  }
  for (let i = ovIdx; i < overloadFxPool.length; i++) overloadFxPool[i].visible = false;
  for (const [id, meta] of projMeta) {
    if (!_seenProjs.has(id)) {
      if (projVanish.length < 48) projVanish.push({ t: ti, x: meta.x, z: meta.z, kind: meta.kind, team: meta.team });
      projMeta.delete(id);
    }
  }
  for (let i = pidx; i < projMeshes.length; i++) projMeshes[i].visible = false;

  renderEffects(tau, st);
  updateCamera(st, tau, dtReal, camOverride);
  for (let p = 0; p < 6; p++) {
    if (unitObjs[p].deathMark.visible) unitObjs[p].deathMark.lookAt(camera.position);
  }
  if (liveState.active && liveState.pointerLocked) updateAimFromCameraCenter();
  updateTargetPreview(st, tau);
  updateActionRange(st);
  if (audioRate > 0) advanceStageAudio(ti, audioRate);
  updateUI(st, tau);
  if (liveState.active || liveState.lowPerfMode) {
    renderer.render(scene, camera);
  } else {
    grade.uniforms.uSeed.value = ti % 997;
    composer.render();
  }
}

// ------------------------------------------------------------ 交互、0.5× 精彩回放与自定义实时对战
let playing = false;
let curTau = 0;
let lastWall = performance.now();
let fpsCap = parseInt($('fpsSel')?.value, 10) || 0;
let lastRenderWall = 0;
let seriesSession = null;
let replayLoading = false;
let liveStarting = false;
let draftIntro = null;

const stageAudio = new StageAudio();
const audioRight = new THREE.Vector3();
const SUSTAINED_WINDUPS = { 5: 'trapHum', 6: 'laserChargeHum', 7: 'deathHum', 8: 'phantomHum' };
const SHOT_CUES = ['energy', 'sniper', 'sniperDouble', 'deathFire'];
let audioTick = 0;
let audioSeekPointer = null;

function unlockStageAudio(event) {
  if (event.isTrusted && !IS_RENDER_URL && !document.body.classList.contains('render-mode')) stageAudio.unlock();
}

function resetStageAudio(tau = replayClip.active ? replayClip.clipTau : curTau) {
  audioTick = Math.floor(tau);
  stageAudio.flush();
}

function audioPoint(point, slot = null, team = R.players[slot]?.team) {
  return { x: wx(point.x), z: wz(point.y), slot, team };
}

// An EV at tick t describes the transition from S t to S t+1.
function playFrameAudio(tick, listener) {
  const before = R.states[tick - 1];
  const after = R.states[tick];
  const events = R.evByT.get(tick - 1) || [];
  if ((!before || !after) && !events.length) return;
  const units = (after || before || getNearestState(tick)).units;
  const atUnit = (slot) => units[slot] && audioPoint(units[slot], slot);
  const play = (name, source) => {
    if (name && source) stageAudio.play(name, listener, source);
  };
  const shot = (kind, slot, primary) => {
    const overloaded = kind === 0 && primary && (units[slot]?.flags & 4096) !== 0;
    return overloaded || kind === 4 ? 'overload' : SHOT_CUES[kind];
  };
  const zone = (team) => play('zone', audioPoint(R.map.zone, null, team));
  const loggedShots = new Set();
  const loggedImpacts = new Set();
  const loggedStuns = new Set();
  const damagedSlots = new Set();
  const blessCasters = new Set();
  for (const e of events) {
    if (e.kind === 'ult' && e.b === 3) blessCasters.add(e.a);
  }
  let scored = false;
  for (const { kind, a, b, c, d } of events) {
    switch (kind) {
      case 'shot':
        play(shot(b, a, d === 1), atUnit(a));
        loggedShots.add(a * 4 + b);
        break;
      case 'windup':
        if (b === 5) play('trapCharge', audioPoint({ x: c, y: d }, a));
        else if (b === 7 || b === 8) play(b === 7 ? 'deathLock' : 'phantomCharge', atUnit(c) || atUnit(a));
        else play({ 3: 'sniperCharge', 4: 'sniperCharge', 6: 'laserCharge' }[b], atUnit(a));
        break;
      case 'ult':
        if (b === 1) loggedShots.add(a * 4 + 3);
        play(['laser', 'deathFire', 'phantom', 'bless'][b], b === 0 ? atUnit(a) : atUnit(c) || atUnit(a));
        break;
      case 'slice': play(c ? 'bladeHeavy' : 'blade', atUnit(a)); break;
      case 'heal':
        if (!blessCasters.has(a)) play('heal', atUnit(b) || atUnit(a));
        break;
      case 'skill': play(['overloadReady', 'doubleReady', 'bladeReady'][b], atUnit(a)); break;
      case 'move_s': play(['dash', 'stealth', 'haste'][b], atUnit(a)); break;
      case 'def_s': play(['field', 'shield', 'growth'][b], b === 1 ? atUnit(c) || atUnit(a) : atUnit(a)); break;
      case 'trap': play(d > 0 ? 'trapHit' : 'trap', audioPoint({ x: b, y: c }, a)); break;
      case 'phantom':
        // Successful casts also emit an ult event.
        if (!c) play('phantomMiss', atUnit(a));
        break;
      case 'deflect':
        loggedImpacts.add(a);
        play('deflect', atUnit(a));
        break;
      case 'crit':
        loggedImpacts.add(b);
        play('crit', atUnit(b));
        break;
      case 'damage':
        if (c > 0) damagedSlots.add(b);
        break;
      case 'control':
        if (c === 0) {
          loggedStuns.add(b);
          play('stun', atUnit(b));
        }
        break;
      case 'kill': {
        const victim = units[b];
        if (victim) play('kill', audioPoint(victim, a >= 0 ? a : b));
        break;
      }
      case 'wiped': play('wiped', audioPoint(R.map.zone, null, 1 - a)); break;
      case 'item': play(b === 0 ? 'itemHp' : 'itemSp', atUnit(a)); break;
      case 'score':
        scored = true;
        zone(a);
        break;
    }
  }

  if (!before || !after) return;
  if (!scored && after.zoneOwner >= 0 && after.zoneOwner !== before.zoneOwner) zone(after.zoneOwner);
  for (let slot = 0; slot < after.units.length; slot++) {
    const a = before.units[slot], b = after.units[slot];
    if (!a.alive) continue;
    if (a.laser_t > 0 && b.laser_t === 0) play('laserEnd', atUnit(slot));
    if (b.alive && b.shield > a.shield) play('shieldUp', atUnit(slot));
    if (b.alive && !loggedStuns.has(slot) && (b.flags & 1) && !(a.flags & 1)) play('stun', atUnit(slot));
    if (!loggedImpacts.has(slot) && (damagedSlots.has(slot) || b.hp < a.hp || (b.shield < a.shield && b.shield > 0))) {
      play('hit', atUnit(slot));
    }
  }

  const prev = R.projsByT.get(tick - 1) || [];
  const next = R.projsByT.get(tick) || [];
  for (const pr of next) {
    if (!loggedShots.has(pr.owner * 4 + pr.kind) && !prev.some((p) => p.id === pr.id)) {
      play(shot(pr.kind, pr.owner, true), atUnit(pr.owner) || audioPoint(pr, pr.owner, pr.team));
    }
  }
  for (const pr of prev) {
    if (next.some((p) => p.id === pr.id)) continue;
    const point = audioWallContact(pr);
    if (point) play('wall', audioPoint(point, pr.owner, pr.team));
  }
}

// Wall impacts have no EV tag. Check the next segment of a disappearing projectile
// against the arena boundary and the wall rectangles expanded by projectile radius.
function audioWallContact({ x, y, vx, vy, rad = 0, kind }) {
  if (kind === 3) return null; // The homing projectile steers around walls.
  const map = R.map;
  const hexRadius = map.hex_r || 100000, hexHeight = map.hex_h || 86600;
  let fraction = Infinity;
  const diagonalLimit = 0.866 * hexRadius - rad;
  const verticalLimit = hexHeight - rad;
  for (const [nx, ny, limit] of [
    [0, 1, verticalLimit], [0, -1, verticalLimit],
    [0.866, 0.5, diagonalLimit], [-0.866, 0.5, diagonalLimit],
    [0.866, -0.5, diagonalLimit], [-0.866, -0.5, diagonalLimit],
  ]) {
    const start = nx * x + ny * y;
    const delta = nx * vx + ny * vy;
    if (delta > 0 && start + delta > limit) fraction = Math.min(fraction, Math.max(0, (limit - start) / delta));
  }
  for (const [x0, y0, x1, y1] of map.walls) {
    let enter = 0, exit = 1;
    for (const [origin, delta, min, max] of [[x, vx, x0 - rad, x1 + rad], [y, vy, y0 - rad, y1 + rad]]) {
      if (delta === 0) {
        if (origin < min || origin > max) exit = -1;
      } else {
        const a = (min - origin) / delta, b = (max - origin) / delta;
        enter = Math.max(enter, Math.min(a, b));
        exit = Math.min(exit, Math.max(a, b));
      }
    }
    if (enter <= exit) fraction = Math.min(fraction, enter);
  }
  return fraction <= 1 ? { x: x + vx * fraction, y: y + vy * fraction } : null;
}

function advanceStageAudio(tick, rate) {
  if (audioSeekPointer != null || document.hidden || !stageAudio.ready) {
    audioTick = tick;
    return;
  }
  const current = getNearestState(tick);
  const mode = $('camSel').value;
  const slot = liveState.active ? liveState.humanSlot :
    !replayClip.active && mode.startsWith('follow') ? Number(mode.slice(6)) : null;
  const focus = current.units[slot];
  audioRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
  const rightLength = Math.hypot(audioRight.x, audioRight.z) || 1;
  const listener = {
    x: focus ? wx(focus.x) : camState.target.x,
    z: focus ? wz(focus.y) : camState.target.z,
    slot, team: R.players[slot]?.team,
    rightX: audioRight.x / rightLength, rightZ: audioRight.z / rightLength,
  };

  // After a dropped render or a live catch-up, keep only the newest eight ticks.
  if (tick < audioTick || tick - audioTick > 8) stageAudio.flush();
  for (let t = Math.max(audioTick + 1, tick - 7); t <= tick; t++) playFrameAudio(t, listener);
  audioTick = tick;

  const wanted = new Map();
  if (rate < 4) {
    for (const [p, unit] of current.units.entries()) {
      if (!unit.alive) continue;
      const name = unit.laser_t > 0 ? 'laserHum' : unit.windup_t > 0 && SUSTAINED_WINDUPS[unit.windup_kind];
      if (name) {
        let source = audioPoint(unit, p);
        if (unit.windup_kind === 5) {
          for (let et = tick; et >= Math.max(0, tick - 12); et--) {
            const ev = (R.evByT.get(et) || []).find((e) => e.kind === 'windup' && e.a === p && e.b === 5);
            if (ev) {
              source = audioPoint({ x: ev.c, y: ev.d }, p);
              break;
            }
          }
        } else if (unit.windup_kind === 7 || unit.windup_kind === 8) {
          const target = unit.windup_arg0;
          if (current.units[target]) source = audioPoint(current.units[target], target);
        }
        wanted.set(p, { name, source });
      }
    }
  }
  stageAudio.updateLoops(wanted, listener);
}

$('fpsSel')?.addEventListener('change', () => {
  fpsCap = parseInt($('fpsSel').value, 10) || 0;
  lastRenderWall = 0;
});

const replayClip = {
  active: false,
  startTau: 0,
  endTau: 0,
  returnTau: 0,
  clipTau: 0,
  triggered: new Set(),
  savedZoom: 1.0,
  meta: null
};
const offlineReplay = { active: false, key: '', meta: null };

const liveState = {
  active: false,
  over: false,
  humanSlot: 0,
  evCount: 0,
  pollBusy: false,
  lastPoll: 0,
  es: null,
  streamOk: false,
  serverTick: 0,
  lastTickWall: 0,
  keys: new Set(),
  mouseX: -1,
  mouseY: -1,
  aimX: 0,
  aimY: 0,
  camYaw: 0,
  camPitch: LIVE_DEFAULT_PITCH,
  aimDist: livePitchToAimDist(LIVE_DEFAULT_PITCH),
  wasAlive: true,
  pointerLocked: false,
  touchMode: false,
  lowPerfMode: false,
  inputModePref: loadInputModePref(),
  perfModePref: loadPerfModePref(),
  touchAimMdeg: 0,
  comfortMode: false,
  comfortTurnTimer: 0,
  comfortTurnDir: 0,
  comfortTurnCount: 0,
  snapCamOnce: false,
  targetHudEnabled: true,
  pcSniperMode: 'hold',
  pcSniperHold: null,
  pcPendingSniperEarly: null,
  lastUnlockWall: 0,
  aimReady: false,
  lastMoveSent: '',
  lastMoveWall: 0,
  lastAimSent: '',
  lastAimWall: 0,
  inputQueue: [],
  inputBusy: false,
  moveDirty: false,
  recordReplay: false,
};

// 鼠标地面瞄准圈（仅实机对战时显示：深色对比底环 + 亮金外圈 + 亮白准点）
const aimReticle = new THREE.Group();
const aimShadow = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.44, 28),
  new THREE.MeshBasicMaterial({ color: 0x0f172a, side: THREE.DoubleSide, transparent: true, opacity: 0.48, depthWrite: false }));
aimShadow.rotation.x = -Math.PI / 2;
const aimOuter = new THREE.Mesh(new THREE.RingGeometry(0.26, 0.39, 28),
  new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide, transparent: true, opacity: 0.96, depthWrite: false }));
aimOuter.rotation.x = -Math.PI / 2;
aimOuter.position.y = 0.004;
const aimDot = new THREE.Mesh(new THREE.CircleGeometry(0.10, 16),
  new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.96, depthWrite: false }));
aimDot.rotation.x = -Math.PI / 2;
aimDot.position.y = 0.008;
aimReticle.add(aimShadow, aimOuter, aimDot);
aimReticle.position.y = 0.06;
aimReticle.visible = false;
scene.add(aimReticle);

// 长按指向性技能预览（射程边框 + 地板微染色 + 目标锁定圈 + 引导线）
const previewGrp = new THREE.Group();
const previewRangeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide, transparent: true, opacity: 0.7, depthWrite: false });
const previewRangeRing = new THREE.Mesh(new THREE.RingGeometry(0.982, 1.0, 96), previewRangeMat);
previewRangeRing.rotation.x = -Math.PI / 2;
previewRangeRing.position.y = 0.05;
const previewFloorMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide, transparent: true, opacity: 0.07, depthWrite: false });
const previewFloor = new THREE.Mesh(new THREE.CircleGeometry(1, 72), previewFloorMat);
previewFloor.rotation.x = -Math.PI / 2;
previewFloor.position.y = 0.035;
const previewTargetMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false });
const previewTargetRing = new THREE.Mesh(new THREE.RingGeometry(0.76, 1.0, 36), previewTargetMat);
previewTargetRing.rotation.x = -Math.PI / 2;
previewTargetRing.position.y = 0.07;
const previewBeamMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide, transparent: true, opacity: 0.55, depthWrite: false });
const previewBeam = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.11), previewBeamMat);
previewBeam.rotation.x = -Math.PI / 2;
previewBeam.position.y = 0.06;
// 150° 扇形预览（用于刀的真实 60 格 150° 挥砍范围与偏转力场 150° 防护扇形）
const SECTOR_150_RAD = (150 * Math.PI) / 180;
const previewSectorMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.24, depthWrite: false });
const previewSector = new THREE.Mesh(new THREE.CircleGeometry(1, 36, -SECTOR_150_RAD / 2, SECTOR_150_RAD), previewSectorMat);
previewSector.rotation.x = -Math.PI / 2;
previewSector.position.y = 0.055;
previewSector.visible = false;
const previewSectorArcMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc, side: THREE.DoubleSide, transparent: true, opacity: 0.86, depthWrite: false });
const previewSectorArc = new THREE.Mesh(new THREE.RingGeometry(0.94, 1.0, 36, 1, -SECTOR_150_RAD / 2, SECTOR_150_RAD), previewSectorArcMat);
previewSectorArc.rotation.x = -Math.PI / 2;
previewSectorArc.position.y = 0.065;
previewSectorArc.visible = false;
previewGrp.add(previewFloor, previewRangeRing, previewTargetRing, previewBeam, previewSector, previewSectorArc);
previewGrp.visible = false;
scene.add(previewGrp);

// 单角色主视角行动射程反馈：蓄力/指向技能时绘制最大射程边框 + 范围内地板微染色
const actionRangeGrp = new THREE.Group();
const actionRangeFloorMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0, depthWrite: false });
const actionRangeFloor = new THREE.Mesh(new THREE.CircleGeometry(1, 80), actionRangeFloorMat);
actionRangeFloor.rotation.x = -Math.PI / 2;
actionRangeFloor.position.y = 0.032;
const actionRangeRingMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0, depthWrite: false });
const actionRangeRing = new THREE.Mesh(new THREE.RingGeometry(0.988, 1.0, 96), actionRangeRingMat);
actionRangeRing.rotation.x = -Math.PI / 2;
actionRangeRing.position.y = 0.05;
actionRangeGrp.add(actionRangeFloor, actionRangeRing);
actionRangeGrp.visible = false;
scene.add(actionRangeGrp);
const actionRangeState = { fade: 0, x: 0, z: 0, r: 1, col: 0xffffff };

function updateActionRange(st) {
  const vs = currentViewSlot();
  let range = 0, col = 0xffffff, cx = 0, cz = 0;
  if (vs >= 0 && vs < 6) {
    const u = st.units[vs];
    if (u && u.alive && u.windup_t > 0) {
      const wk = u.windup_kind;
      cx = wx(u.x); cz = wz(u.y);
      if (wk === 3 || wk === 4) {
        // 狙击蓄力：射程随蓄力线性增长（48000 + 4000k 毫格）
        const k = clamp((16 - u.windup_t) - 8, 0, 8);
        range = wx(48000 + 4000 * k);
        col = 0xf87171;
      } else if (wk === 7) {
        const ult = R.players[vs]?.ult;
        range = wx(ult === 1 ? 80000 : 60000);
        col = ult === 1 ? 0xc026d3 : 0xf43f5e;
      } else if (wk === 8) {
        range = wx(60000);
        col = 0xf43f5e;
      }
    }
  }
  const stt = actionRangeState;
  if (range > 0) { stt.x = cx; stt.z = cz; stt.r = range; stt.col = col; }
  stt.fade = lerp(stt.fade, range > 0 ? 1 : 0, 0.22);
  if (stt.fade < 0.02) { actionRangeGrp.visible = false; return; }
  actionRangeGrp.visible = true;
  actionRangeGrp.position.set(stt.x, 0, stt.z);
  actionRangeGrp.scale.setScalar(stt.r);
  actionRangeFloorMat.color.setHex(stt.col);
  actionRangeRingMat.color.setHex(stt.col);
  actionRangeFloorMat.opacity = 0.075 * stt.fade;
  actionRangeRingMat.opacity = 0.6 * stt.fade;
}

const HOLD_THRESHOLD_MS = 160;
const targetPreview = {
  active: false,
  showing: false,
  code: '',
  cfg: null,
  downWall: 0,
  timer: null,
  lastHintKey: '',
  keySlot: -1,
  keySlotMouseX: -1,
  keySlotMouseY: -1,
  lockedSlot: -1,
  lockedPt: null,
  lastPickerKey: '',
};

const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const rayHit = new THREE.Vector3();

function formatReplayBadge(meta) {
  if (meta && meta.deaths && meta.deaths.length >= 2) return '↺ 精彩回放 · 0.5× · 连杀追踪';
  if (meta && meta.hasBulletTrack) return '↺ 精彩回放 · 0.5× · 弹道追踪';
  if (meta && meta.deaths && meta.deaths.length === 1) return '↺ 精彩回放 · 0.5× · 击杀特写';
  if (meta && meta.heroSlot >= 0 && R && R.players[meta.heroSlot]) {
    return `↺ 精彩回放 · 0.5× · 高光 ${R.players[meta.heroSlot].label}`;
  }
  return '↺ 精彩回放 · 0.5×';
}

function startReplayClip(startTau, endTau, returnTau, povSlot = null) {
  replayClip.active = true;
  replayClip.startTau = clamp(startTau, 0, R.n);
  replayClip.endTau = clamp(endTau, 0, R.n);
  replayClip.returnTau = clamp(returnTau, 0, R.n);
  replayClip.clipTau = replayClip.startTau;
  resetStageAudio(replayClip.clipTau);
  replayClip.savedZoom = camState.zoomTarget;
  camState.zoomTarget = 1.0;
  replayClip.meta = { ...analyzeReplayClip(replayClip.startTau, replayClip.endTau), povSlot };
  $('replayBadge').textContent = formatReplayBadge(replayClip.meta);
  $('replayBadge').classList.add('on');
}

function stopReplayClip(restore = true) {
  if (!replayClip.active) return;
  replayClip.active = false;
  replayClip.meta = null;
  if (restore) curTau = replayClip.returnTau;
  resetStageAudio(curTau);
  camState.zoomTarget = replayClip.savedZoom;
  $('replayBadge').textContent = '↺ 精彩回放 · 0.5×';
  $('replayBadge').classList.remove('on');
}

function parseSingleState(raw) {
  const parts = raw.split(' | ');
  const hdr = parts[0].split(/\s+/).slice(1).map(Number);
  const t = hdr[0];
  const units = [];
  for (let i = 1; i <= 6; i++) {
    const v = parts[i].trim().split(/\s+/).map(Number);
    units.push({
      x: v[0], y: v[1], dir: v[2], hp: v[3], max_hp: v[4], shield: v[5], sp: v[6],
      alive: v[7], respawn_t: v[8], flags: v[9], laser_t: v[10], laser_dir: v[11],
      bounty: v[12], deflect_dir: v[13] ?? v[2],
      windup_kind: v[14] ?? 0, windup_t: v[15] ?? 0, recovery_t: v[16] ?? 0,
      cd_main: v[17] ?? 0, cd_sub: v[18] ?? 0, cd_skill: v[19] ?? 0,
      cd_move: v[20] ?? 0, cd_def: v[21] ?? 0, windup_arg0: v[22] ?? 0,
      kills: v[23] ?? 0, deaths: v[24] ?? 0, assists: v[25] ?? 0
    });
  }
  return {
    t, scoreA: hdr[1], scoreB: hdr[2], zoneOwner: hdr[3], zoneProg: hdr[4],
    hpOn: hdr[5], hpTmr: hdr[6], spOn: hdr[7], spTmr: hdr[8], units
  };
}

async function loadReplayText(text, autoPlay = true, round = null) {
  const next = parseReplayText(text);
  if (!next.map || next.n < 0 || !next.states[0] || Array.from({ length: 6 }, (_, p) => next.players[p]).some((p) => !p)) {
    throw new Error('回放缺少地图、阵容或初始帧');
  }
  if (round && (next.seed !== String(round.seed) || (next.seriesMeta && next.seriesMeta.roundIdx !== round.round_idx))) {
    throw new Error(`${round.replay_file} 的种子或局号与系列赛清单不一致`);
  }
  cancelRoundEndAutoNext();
  closeStatsModal();
  endDraftIntro();
  stopReplayClip(false);
  replayClip.triggered.clear();
  applyLiveRenderQuality(false);
  lastUiKey = '';
  lastFeedKey = '';
  R = next;
  $('empty').style.display = 'none';
  hideMatchEndOverlay();
  setScreen('replay');
  $('seek').max = String(R.n);
  $('seek').value = '0';
  camState.inited = false;
  camState.zoom = 1.0;
  camState.zoomTarget = 1.0;
  camState.followPull = 0;
  camState.followDeadT = 0;
  camState.smartLastSwitchTau = -999;
  camState.smartHeat = 0;
  projMeta.clear();
  projVanish.length = 0;
  lastProjTi = -1;
  lastDeathTarget.fill(-1);
  actionRangeState.fade = 0;
  buildArena(R.map);
  await buildUnits(R.players);
  buildRosterUI();
  curTau = 0;
  resetStageAudio(0);
  playing = autoPlay;
  $('btnPlay').textContent = playing ? '⏸ 暂停' : '▶ 播放';
  renderAt(0, null, 0.016);
  if (autoPlay) startDraftIntro(round);
}

function playerLoadout(player) {
  return [player.body, player.main, player.sub, player.move, player.def, player.ult];
}

function loadoutText(loadout) {
  const [body, main, sub, move, def, ult] = loadout;
  return [BODY_NAMES[body], WEP_NAMES[main], WEP_NAMES[sub], MOVE_NAMES[move], DEF_NAMES[def], ULT_NAMES[ult]].join(' / ');
}

function rulingText(ruling) {
  return { none: '无申请', single: '单人申请', random_roll: '随机裁决' }[ruling] ?? ruling ?? '裁决未记录';
}

const DRAFT_CHIP_ICONS = { wep: ['⚡', '⌖', '⚔', '✚'], mov: ['💨', '👁', '»'], def: ['🛡', '⛨', '✿'], ult: ['💥', '☠', '🗡', '✦'] };

function draftChipSpecs(loadout) {
  const [, main, sub, move, def, ult] = loadout;
  return [
    { cls: 'wep', idx: 1, txt: `${DRAFT_CHIP_ICONS.wep[main]}主:${WEP_NAMES[main]}` },
    { cls: 'wep', idx: 2, txt: `${DRAFT_CHIP_ICONS.wep[sub]}副:${WEP_NAMES[sub]}` },
    { cls: 'mov', idx: 3, txt: `${DRAFT_CHIP_ICONS.mov[move]}${MOVE_NAMES[move]}` },
    { cls: 'def', idx: 4, txt: `${DRAFT_CHIP_ICONS.def[def]}${DEF_NAMES[def]}` },
    { cls: 'ult', idx: 5, txt: `${DRAFT_CHIP_ICONS.ult[ult]}${ULT_NAMES[ult]}` },
  ];
}

function draftChipList(loadout, diffFrom = null, diffMode = '') {
  return draftChipSpecs(loadout).map((sp) => {
    const diffCls = diffFrom && diffFrom[sp.idx] !== loadout[sp.idx] ? ` ${diffMode}` : '';
    return `<span class="draft-chip ${sp.cls}${diffCls}">${escHtml(sp.txt)}</span>`;
  }).join('');
}

function draftChangedChipList(nextLoadout, prevLoadout) {
  const chips = [];
  if (nextLoadout[0] !== prevLoadout[0]) {
    chips.push(`<span class="draft-chip body chip-diff-new">体型:${escHtml(BODY_NAMES[nextLoadout[0]])}</span>`);
  }
  for (const sp of draftChipSpecs(nextLoadout)) {
    if (nextLoadout[sp.idx] !== prevLoadout[sp.idx]) {
      chips.push(`<span class="draft-chip ${sp.cls} chip-diff-new">${escHtml(sp.txt)}</span>`);
    }
  }
  if (!chips.length) return draftChipList(nextLoadout, prevLoadout, 'chip-diff-new');
  return `<span class="draft-arrow" aria-hidden="true">↳</span>${chips.join('')}`;
}

function startDraftIntro(round) {
  const base = R.initLoadouts.length ? R.initLoadouts : round?.init_loadouts;
  if (!base || Array.from({ length: 6 }, (_, p) => base[p]).some((loadout) => !loadout)) return;
  const drafts = [0, 1].map((team) => ({
    slot: R.draftDetails[team]?.swappedSlot ?? round?.draft[team].swapped_slot ?? R.draftSwap[team],
    ruling: R.draftDetails[team]?.adjudication ?? round?.draft[team].adjudication,
    candidates: R.draftDetails[team]?.candidates ?? round?.draft[team].candidates ?? [],
  }));
  const hasSwap = drafts.some((d) => d.slot >= 0);
  draftIntro = { elapsed: 0, phase: 'init', reveal: false, base, drafts, hasSwap, totalDur: hasSwap ? 4.0 : 2.0 };
  for (const d of drafts) {
    if (d.slot >= 0 && d.slot < 6 && base[d.slot][0] !== R.players[d.slot].body) {
      const pl = R.players[d.slot];
      renderCharPortrait(pl.charSpec || pickCharSpec(pl.name), base[d.slot][0], pl.team).then((url) => {
        pl.initPortraitUrl = url;
        if (draftIntro && draftIntro.phase === 'init') renderDraftIntro();
      });
    }
  }
  renderDraftIntro();
  $('draftIntro').hidden = false;
}

function renderDraftIntro() {
  const { phase, reveal, base, drafts } = draftIntro;
  const speed = Math.max(0.5, Number($('draftSpeed')?.value || 1));
  const introEl = $('draftIntro');
  introEl.classList.toggle('draft-swapping', phase === 'swap');
  introEl.style.setProperty('--swap-dur', `${(2.0 / speed).toFixed(2)}s`);
  $('draftTitle').textContent = phase === 'final' ? '开局 · 最终阵容' : (reveal ? '开局 · 换人裁决' : '开局 · 初始阵容');
  $('draftRoster').innerHTML = [0, 3, 1, 4, 2, 5].map((p) => {
    const pl = R.players[p];
    const draft = drafts[p < 3 ? 0 : 1];
    const changed = reveal && p === draft.slot;
    const fin = playerLoadout(pl);
    const bodyChanged = changed && fin[0] !== base[p][0];
    const candidates = draft.candidates.map(slotName).join('、');
    const showBody = changed ? fin[0] : base[p][0];
    const avatarUrl = (changed ? pl.portraitUrl : (pl.initPortraitUrl || pl.portraitUrl)) || portraitFallbackSvg(pl.team);
    const beforeHtml = `<div class="draft-before draft-chips">${draftChipList(base[p], changed ? fin : null, 'chip-diff-old')}</div>`;
    const afterHtml = changed
      ? `<div class="draft-after"><div class="draft-chips">${draftChangedChipList(fin, base[p])}</div></div>`
      : '';
    const rulingHtml = changed
      ? `<span class="draft-ruling">${escHtml(rulingText(draft.ruling))}${candidates ? ` · 申请 ${candidates}` : ''}</span>`
      : '';
    const badge = changed ? '<span class="bdg bdg-gold draft-badge">换人</span>' : '';
    return `<div class="draft-seat ${p < 3 ? 'tmA' : 'tmB'}${changed ? ' changed' : ''}">
      <div class="draft-avatar"><img src="${avatarUrl}" alt="${escHtml(pl.name)}"><span class="draft-body-tag${bodyChanged ? ' body-changed' : ''}">${BODY_NAMES[showBody]}</span></div>
      <div class="draft-info">
        <div class="draft-name"><b>${slotName(p)} · ${escHtml(pl.name)}</b>${rulingHtml}${badge}</div>
        ${beforeHtml}
        <div class="draft-row2">${afterHtml}</div>
      </div>
    </div>`;
  }).join('');
  const fill = $('draftProgressFill');
  if (fill) fill.style.width = `${clamp((100 * draftIntro.elapsed) / draftIntro.totalDur, 0, 100).toFixed(1)}%`;
}

function endDraftIntro() {
  draftIntro = null;
  const el = $('draftIntro');
  el.classList.remove('draft-swapping');
  el.hidden = true;
}

$('draftSkip').addEventListener('click', (event) => {
  unlockStageAudio(event);
  endDraftIntro();
  playing = true;
  $('btnPlay').textContent = '⏸ 暂停';
});

const camFwdVec = new THREE.Vector3();
function getMoveFromKeys() {
  if (liveState.touchMode && mobileCtrl) {
    const tm = mobileCtrl.getMoveInput();
    if (tm.moving) return tm;
  }
  const kb = getKeybinds();
  let up = 0, rt = 0;
  if (liveState.keys.has(kb.moveUp)) up += 1;
  if (liveState.keys.has(kb.moveDown)) up -= 1;
  if (liveState.keys.has(kb.moveRight)) rt += 1;
  if (liveState.keys.has(kb.moveLeft)) rt -= 1;
  if (up === 0 && rt === 0) return { moving: false, moveDir: 0 };
  let fx, fz;
  const mode = $('camSel').value;
  if (liveState.active && mode === `follow${liveState.humanSlot}`) {
    fx = Math.cos(liveState.camYaw);
    fz = Math.sin(liveState.camYaw);
  } else {
    camera.getWorldDirection(camFwdVec);
    fx = camFwdVec.x; fz = camFwdVec.z;
    const flen = Math.hypot(fx, fz);
    if (flen < 1e-4) { fx = 0; fz = -1; }
    else { fx /= flen; fz /= flen; }
  }
  // 水平右向量 = forward × (0, 1, 0) = (-fz, 0, fx)
  const rx = -fz, rz = fx;
  const mx = fx * up + rx * rt;
  const my = fz * up + rz * rt;
  let deg = (Math.atan2(my, mx) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  return { moving: true, moveDir: Math.round(deg * 1000) };
}

async function flushLiveInputs() {
  if (liveState.inputBusy || !liveState.active) return;
  liveState.inputBusy = true;
  try {
    while (liveState.active && (liveState.inputQueue.length > 0 || liveState.moveDirty)) {
      const action = liveState.inputQueue.length > 0 ? liveState.inputQueue.shift() : null;
      liveState.moveDirty = false;
      const mv = getMoveFromKeys();
      liveState.lastMoveSent = `${mv.moving}|${mv.moveDir}`;
      liveState.lastMoveWall = performance.now();
      const aimValid = liveState.touchMode || liveState.pointerLocked || liveState.aimReady || liveState.mouseX >= 0;
      const aimDir = computeAimMdeg();
      if (aimValid) {
        liveState.lastAimSent = String(aimDir);
        liveState.lastAimWall = liveState.lastMoveWall;
      }
      const payload = { moving: mv.moving, moveDir: mv.moveDir, aimValid, aimDir };
      if (action) payload.action = action;
      if (liveState.humanSlot >= 0) {
        try {
          if (activeOnlineClient) {
            activeOnlineClient.sendInput(payload);
          } else {
            const tr = await ensureLiveTransport();
            tr.sendInput(payload);
          }
        } catch (_) {}
      }
    }
  } finally {
    liveState.inputBusy = false;
  }
}

function syncLiveMovement(force = false) {
  if (!liveState.active) return;
  const mv = getMoveFromKeys();
  const mvKey = `${mv.moving}|${mv.moveDir}`;
  const now = performance.now();
  if (force || mvKey !== liveState.lastMoveSent || (mv.moving && now - liveState.lastMoveWall > 120)) {
    liveState.moveDirty = true;
    flushLiveInputs();
  }
}

function syncLiveAim(force = false) {
  if (!liveState.active || (!liveState.touchMode && !liveState.pointerLocked && liveState.mouseX < 0) || !R || !R.states.length) return;
  const dir = computeAimMdeg();
  const st = R.states[R.n];
  const me = st?.units[liveState.humanSlot];
  const steering = !!(me && me.alive && (me.laser_t > 0 || me.windup_t > 0 || (me.flags & 8192) !== 0));
  const now = performance.now();
  const hasPrev = liveState.lastAimSent !== '';
  let diff = 180000;
  if (hasPrev) {
    diff = Math.abs(dir - parseInt(liveState.lastAimSent, 10));
    if (diff > 180000) diff = 360000 - diff;
  }
  if (force || !hasPrev || (steering && (diff >= 250 || now - liveState.lastAimWall > 40)) ||
      (!steering && diff >= 500 && now - liveState.lastAimWall > 45)) {
    liveState.lastAimSent = String(dir);
    liveState.lastAimWall = now;
    liveState.moveDirty = true;
    flushLiveInputs();
  }
}

function isActionObviouslyOnCooldown(action) {
  if (!R || !R.states.length || !action || action.kind < 2) return false;
  const st = R.states[R.n];
  const me = st?.units[liveState.humanSlot];
  const pl = R.players[liveState.humanSlot];
  if (!me || !pl || !me.alive) return true;
  if (me.stun_t > 2 || (me.flags & 8) !== 0) return true;
  if (action.kind === 8 && me.windup_kind === 6) return false;
  if (action.kind === 7 && me.laser_t > 0) return false;
  if (action.kind === 2 && (me.windup_kind === 1 || me.windup_kind === 3 || (pl.main === 1 && (me.flags & 8192) !== 0))) return false;
  if (action.kind === 3 && (me.windup_kind === 2 || me.windup_kind === 4)) return false;
  if (me.windup_t > 2 || me.recovery_t > 2 || me.laser_t > 2) return true;
  if (action.kind === 2) return me.cd_main > 2;
  if (action.kind === 3) return me.cd_sub > 2;
  if (action.kind === 4) return me.cd_skill > 2;
  if (action.kind === 5) return me.cd_move > 2;
  if (action.kind === 6) return me.cd_def > 2;
  if (action.kind === 7) return me.sp < 10000;
  return false;
}

function sendLiveInput(action = null) {
  if (!liveState.active) return;
  if (action) {
    if (getMoveFromKeys().moving && isActionObviouslyOnCooldown(action)) {
      liveState.moveDirty = true;
    } else if (liveState.inputQueue.length < 8) {
      liveState.inputQueue.push(action);
    }
  } else {
    liveState.moveDirty = true;
  }
  flushLiveInputs();
}

function computeAimMdeg() {
  if (liveState.touchMode) {
    return ((liveState.touchAimMdeg % 360000) + 360000) % 360000;
  }
  if (liveState.pointerLocked) {
    let deg = ((liveState.camYaw * 180) / Math.PI) % 360;
    if (deg < 0) deg += 360;
    return Math.round(deg * 1000) % 360000;
  }
  if (!R || !R.states.length) return 0;
  const st = R.states[R.n];
  const me = st.units[liveState.humanSlot];
  if (!me) return 0;
  let deg = (Math.atan2(liveState.aimY - me.y, liveState.aimX - me.x) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  return Math.round(deg * 1000) % 360000;
}

function pickAllyNearestAim(maxDist) {
  const st = R.states[R.n];
  const me = st.units[liveState.humanSlot];
  const myTeam = liveState.humanSlot < 3 ? 0 : 1;
  let best = liveState.humanSlot, bestD2 = Infinity;
  for (let p = myTeam * 3; p < myTeam * 3 + 3; p++) {
    const u = st.units[p];
    if (!u || !u.alive) continue;
    const dxu = u.x - me.x, dyu = u.y - me.y;
    if (dxu * dxu + dyu * dyu > maxDist * maxDist) continue;
    const d2a = (u.x - liveState.aimX) ** 2 + (u.y - liveState.aimY) ** 2;
    if (d2a < bestD2) { bestD2 = d2a; best = p; }
  }
  return best;
}

function pickEnemyNearestAim(maxDist) {
  const st = R.states[R.n];
  const me = st.units[liveState.humanSlot];
  const oppTeam = liveState.humanSlot < 3 ? 1 : 0;
  let best = -1, bestD2 = Infinity;
  for (let p = oppTeam * 3; p < oppTeam * 3 + 3; p++) {
    const u = st.units[p];
    if (!u || !u.alive || (u.flags & 32) !== 0) continue;
    const dxu = u.x - me.x, dyu = u.y - me.y;
    if (dxu * dxu + dyu * dyu > maxDist * maxDist) continue;
    const d2a = (u.x - liveState.aimX) ** 2 + (u.y - liveState.aimY) ** 2;
    if (d2a < bestD2) { bestD2 = d2a; best = p; }
  }
  return best >= 0 ? best : (oppTeam * 3);
}

function pickEnemyNearestAimStrict(maxDist) {
  const st = R.states[R.n];
  const me = st.units[liveState.humanSlot];
  const oppTeam = liveState.humanSlot < 3 ? 1 : 0;
  let best = -1, bestD2 = Infinity;
  for (let p = oppTeam * 3; p < oppTeam * 3 + 3; p++) {
    const u = st.units[p];
    if (!u || !u.alive || (u.flags & 32) !== 0) continue;
    const dxu = u.x - me.x, dyu = u.y - me.y;
    if (dxu * dxu + dyu * dyu > maxDist * maxDist) continue;
    const d2a = (u.x - liveState.aimX) ** 2 + (u.y - liveState.aimY) ** 2;
    if (d2a < bestD2) { bestD2 = d2a; best = p; }
  }
  return best;
}

function getTargetedSkillConfig(code, pl) {
  if (!pl) return null;
  if (isKeyFor('ult', code)) {
    if (pl.ult === 1) return { mode: 'enemy', kind: 7, maxDist: 80000, color: 0xc026d3, label: '死亡宣告' };
    if (pl.ult === 2) return { mode: 'enemy', kind: 7, maxDist: 60000, color: 0xf43f5e, label: '鬼魅一击' };
    if (pl.ult === 3) return { mode: 'ally', kind: 7, maxDist: 60000, color: 0xfacc15, label: '神秘祝福' };
  } else if (isKeyFor('defSkill', code) && pl.def === 1) {
    return { mode: 'ally', kind: 6, maxDist: 16000, color: 0x38bdf8, label: '应急护盾' };
  } else if (isKeyFor('skill', code) && pl.main === 3) {
    const trapCol = TRAP_PALETTE[liveState.humanSlot >= 0 && liveState.humanSlot < 3 ? 0 : 1].outer;
    return { mode: 'ground', kind: 4, maxDist: 60000, color: trapCol, label: '魔能陷阱' };
  }
  return null;
}

function clampAimGround(maxDist) {
  const st = R.states[R.n];
  const me = st.units[liveState.humanSlot];
  let dx = liveState.aimX - me.x;
  let dy = liveState.aimY - me.y;
  const d = Math.hypot(dx, dy);
  if (d > maxDist && d > 0) {
    dx = Math.round((dx * maxDist) / d);
    dy = Math.round((dy * maxDist) / d);
  }
  return { x: me.x + dx, y: me.y + dy };
}

function getUnitTargetStatus(st, cfg, slot) {
  const me = st?.units?.[liveState.humanSlot];
  const u = st?.units?.[slot];
  if (!me || !u) return { ok: false, reason: '无效', distM: 0 };
  if (!u.alive) return { ok: false, reason: '已阵亡', distM: 0 };
  if (cfg.mode === 'enemy' && (u.flags & 32) !== 0) return { ok: false, reason: '隐匿中', distM: 0 };
  const distM = Math.hypot(u.x - me.x, u.y - me.y) / SCALE;
  if ((u.x - me.x) ** 2 + (u.y - me.y) ** 2 > cfg.maxDist * cfg.maxDist) {
    return { ok: false, reason: `${distM.toFixed(1)}m 超距`, distM };
  }
  return { ok: true, reason: `${distM.toFixed(1)}m`, distM };
}

function getTargetCandidateSlots(cfg) {
  const myTeam = liveState.humanSlot < 3 ? 0 : 1;
  const start = (cfg.mode === 'enemy' ? (1 - myTeam) : myTeam) * 3;
  return [start, start + 1, start + 2];
}

function cancelTargetPreview() {
  if (targetPreview.timer) {
    clearTimeout(targetPreview.timer);
    targetPreview.timer = null;
  }
  targetPreview.active = false;
  targetPreview.showing = false;
  targetPreview.code = '';
  targetPreview.cfg = null;
  targetPreview.lastHintKey = '';
  targetPreview.keySlot = -1;
  targetPreview.keySlotMouseX = -1;
  targetPreview.keySlotMouseY = -1;
  targetPreview.lockedSlot = -1;
  targetPreview.lockedPt = null;
  targetPreview.lastPickerKey = '';
  previewGrp.visible = false;
  const el = $('previewHint');
  if (el) {
    el.classList.remove('on', 'warn');
    el.textContent = '';
  }
  const bar = $('targetPickerBar');
  if (bar) {
    bar.classList.remove('on');
  }
}

function beginTargetPreview(code, cfg) {
  cancelTargetPreview();
  targetPreview.active = true;
  targetPreview.showing = false;
  targetPreview.code = code;
  targetPreview.cfg = cfg;
  targetPreview.keySlot = -1;
  targetPreview.keySlotMouseX = -1;
  targetPreview.keySlotMouseY = -1;
  targetPreview.lockedSlot = -1;
  targetPreview.lockedPt = null;
  targetPreview.downWall = performance.now();
  targetPreview.timer = setTimeout(() => {
    targetPreview.timer = null;
    if (targetPreview.active && targetPreview.code === code) {
      targetPreview.showing = true;
    }
  }, HOLD_THRESHOLD_MS);
}

function hitTestTargetPickerSlot() {
  const bar = $('targetPickerBar');
  if (!bar || !bar.classList.contains('on') || liveState.pointerLocked) return -1;
  if (liveState.mouseX < 0 || liveState.mouseY < 0) return -1;
  for (const card of bar.children) {
    const r = card.getBoundingClientRect();
    if (liveState.mouseX >= r.left && liveState.mouseX <= r.right && liveState.mouseY >= r.top && liveState.mouseY <= r.bottom) {
      const slot = parseInt(card.dataset.slot || '-1', 10);
      return Number.isNaN(slot) ? -1 : slot;
    }
  }
  return -1;
}

function renderTargetPickerBar(st, cfg, activeSlot) {
  const bar = $('targetPickerBar');
  if (!bar) return;
  if (!liveState.targetHudEnabled || (cfg.mode !== 'enemy' && cfg.mode !== 'ally')) {
    bar.classList.remove('on');
    return;
  }
  const cands = getTargetCandidateSlots(cfg);
  const statuses = cands.map((s) => getUnitTargetStatus(st, cfg, s));
  const key = cands.map((s, idx) => {
    const u = st.units[s];
    const hpPct = u ? Math.round((Math.max(0, u.hp) / Math.max(1, u.max_hp)) * 100) : 0;
    return `${s}:${statuses[idx].ok ? 1 : 0}:${statuses[idx].reason}:${hpPct}:${activeSlot === s ? 1 : 0}`;
  }).join('|');
  if (key === targetPreview.lastPickerKey && bar.classList.contains('on')) return;
  targetPreview.lastPickerKey = key;

  bar.classList.add('on');
  if (bar.children.length !== cands.length) {
    bar.innerHTML = '';
    for (let i = 0; i < cands.length; i++) {
      const card = document.createElement('div');
      const hd = document.createElement('div');
      hd.className = 'tp-head';
      const nm = document.createElement('span');
      const hpEl = document.createElement('span');
      hd.append(nm, hpEl);
      const sub = document.createElement('div');
      sub.className = 'tp-sub';
      card.append(hd, sub);
      card.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const s = parseInt(card.dataset.slot || '-1', 10);
        if (!Number.isNaN(s) && s >= 0 && !card.classList.contains('disabled')) {
          targetPreview.keySlot = s;
          targetPreview.keySlotMouseX = liveState.mouseX;
          targetPreview.keySlotMouseY = liveState.mouseY;
        }
      });
      bar.appendChild(card);
    }
  }
  cands.forEach((slot, idx) => {
    const u = st.units[slot];
    const pl = R.players[slot];
    const stInfo = statuses[idx];
    const card = bar.children[idx];
    card.dataset.slot = String(slot);
    card.className = `tp-card${stInfo.ok ? '' : ' disabled'}${activeSlot === slot && stInfo.ok ? ' locked' : ''}`;
    const hpPct = u && u.alive ? Math.round((Math.max(0, u.hp) / Math.max(1, u.max_hp)) * 100) : 0;
    const hd = card.firstChild;
    const nm = hd.children[0];
    const hpEl = hd.children[1];
    const sub = card.children[1];
    const tag = `${slot < 3 ? 'A' : 'B'}${(slot % 3) + 1}`;
    nm.textContent = `[${idx + 1}] ${tag} ${(pl?.name || '').slice(0, 7)}`;
    hpEl.textContent = u?.alive ? `${hpPct}%` : '阵亡';
    sub.textContent = stInfo.ok ? `可释放 · ${stInfo.reason}` : `不可用 (${stInfo.reason})`;
  });
}

function updateTargetPreview(st, tau) {
  if (liveState.active && liveState.touchMode && mobileCtrl) {
    $('targetPickerBar')?.classList.remove('on');
    const mp = mobileCtrl.getPreviewState();
    const me = st?.units?.[liveState.humanSlot];
    if (!mp || !me || !me.alive) {
      previewGrp.visible = false;
      previewSector.visible = false;
      previewSectorArc.visible = false;
      return;
    }
    const mx = wx(me.x), mz = wz(me.y);
    previewGrp.visible = true;
    previewSector.visible = false;
    previewSectorArc.visible = false;

    if (mp.mode === 'sector') {
      // 真实扇形（刀：60 格 150°；偏转力场：150° 正面护盾）
      const rad = mdegToRad(mp.mdeg || 0);
      const rWorld = wx(mp.range || 7000);
      previewRangeRing.visible = false;
      previewFloor.visible = false;
      previewBeam.visible = false;
      previewTargetRing.visible = false;
      previewSector.visible = true;
      previewSector.position.set(mx, 0.055, mz);
      previewSector.scale.setScalar(rWorld);
      previewSector.rotation.z = -rad;
      previewSectorMat.color.setHex(mp.color || 0x38bdf8);
      previewSectorArc.visible = true;
      previewSectorArc.position.set(mx, 0.065, mz);
      previewSectorArc.scale.setScalar(rWorld);
      previewSectorArc.rotation.z = -rad;
      previewSectorArcMat.color.setHex(mp.color || 0x7dd3fc);
      return;
    }

    const ringDist = wx(mp.maxDist || mp.maxRange || mp.range || 50000);
    const showRing = !mp.hideRangeRing;
    previewRangeRing.visible = showRing;
    previewFloor.visible = showRing;
    if (showRing) {
      previewRangeRing.position.set(mx, 0.05, mz);
      previewRangeRing.scale.setScalar(ringDist);
      previewRangeMat.color.setHex(mp.color || 0x38bdf8);
      previewFloor.position.set(mx, 0.035, mz);
      previewFloor.scale.setScalar(ringDist);
      previewFloorMat.color.setHex(mp.color || 0x38bdf8);
    }

    if (mp.mode === 'line' || mp.mode === 'dir') {
      const rad = mdegToRad(mp.mdeg || 0);
      const len = Math.max(0.35, wx(mp.range || 50000));
      const widthScale = Math.max(1.0, wx(mp.width || 1000) / 0.11);
      const tx = mx + Math.cos(rad) * len;
      const tz = mz + Math.sin(rad) * len;
      previewBeam.visible = true;
      previewBeam.position.set((mx + tx) * 0.5, 0.06, (mz + tz) * 0.5);
      previewBeam.rotation.z = -rad;
      previewBeam.scale.set(len, widthScale, 1);
      previewBeamMat.color.setHex(mp.color || 0x38bdf8);
      previewTargetRing.visible = !mp.hideRangeRing;
      if (previewTargetRing.visible) {
        previewTargetRing.position.set(tx, 0.07, tz);
        previewTargetRing.scale.setScalar(mp.showEndDot ? 0.42 : Math.max(0.28, wx(mp.width || 800) * 0.6));
        previewTargetMat.color.setHex(mp.color || 0x38bdf8);
      }
    } else if (mp.mode === 'ground') {
      const rad = mdegToRad(mp.mdeg || 0);
      const len = wx(mp.distUnits || 0);
      const tx = mx + Math.cos(rad) * len;
      const tz = mz + Math.sin(rad) * len;
      previewTargetRing.visible = true;
      previewTargetRing.position.set(tx, 0.07, tz);
      previewTargetRing.scale.setScalar(wx(mp.blastRadius || 3200) * (1.0 + 0.06 * Math.sin(tau * 0.6)));
      previewTargetMat.color.setHex(mp.color || 0xa855f7);
      previewBeam.visible = len > 0.08;
      if (previewBeam.visible) {
        previewBeam.position.set((mx + tx) * 0.5, 0.06, (mz + tz) * 0.5);
        previewBeam.rotation.z = -rad;
        previewBeam.scale.set(len, 1, 1);
        previewBeamMat.color.setHex(mp.color || 0xa855f7);
      }
    } else if ((mp.mode === 'enemy' || mp.mode === 'ally') && mp.targetSlot >= 0 && st.units[mp.targetSlot]?.alive) {
      const tg = st.units[mp.targetSlot];
      const tx = wx(tg.x), tz = wz(tg.y);
      const rad = Math.max((unitObjs[mp.targetSlot]?.rad || 0.3) * 1.55, 0.55);
      previewTargetRing.visible = true;
      previewTargetRing.position.set(tx, 0.07, tz);
      previewTargetRing.scale.setScalar(rad * (1.0 + 0.07 * Math.sin(tau * 0.6)));
      previewTargetMat.color.setHex(mp.color || 0xfacc15);
      const len = Math.hypot(tx - mx, tz - mz);
      previewBeam.visible = len > 0.08;
      if (previewBeam.visible) {
        previewBeam.position.set((mx + tx) * 0.5, 0.06, (mz + tz) * 0.5);
        previewBeam.rotation.z = -Math.atan2(tz - mz, tx - mx);
        previewBeam.scale.set(len, 1.15, 1);
        previewBeamMat.color.setHex(mp.color || 0xfacc15);
      }
    } else {
      previewTargetRing.visible = false;
      previewBeam.visible = false;
    }
    return;
  }
  previewRangeRing.visible = true;
  previewFloor.visible = true;
  previewSector.visible = false;
  previewSectorArc.visible = false;
  if (!liveState.active || !targetPreview.active || !targetPreview.showing || !targetPreview.cfg) {
    previewGrp.visible = false;
    $('targetPickerBar')?.classList.remove('on');
    return;
  }
  const cfg = targetPreview.cfg;
  const me = st.units[liveState.humanSlot];
  if (!me || !me.alive) {
    previewGrp.visible = false;
    $('targetPickerBar')?.classList.remove('on');
    return;
  }
  previewGrp.visible = true;
  const mx = wx(me.x), mz = wz(me.y);
  previewRangeRing.position.set(mx, 0.05, mz);
  previewRangeRing.scale.setScalar(wx(cfg.maxDist));
  previewRangeMat.color.setHex(cfg.color);
  previewFloor.position.set(mx, 0.035, mz);
  previewFloor.scale.setScalar(wx(cfg.maxDist));
  previewFloorMat.color.setHex(cfg.color);

  const hoverPick = hitTestTargetPickerSlot();
  const candPick = hoverPick >= 0 ? hoverPick : targetPreview.keySlot;
  let hudValid = -1;
  if (candPick >= 0 && getUnitTargetStatus(st, cfg, candPick).ok) {
    hudValid = candPick;
  }

  let tx = 0, tz = 0, hasTarget = false, warn = false, hintTxt = '';
  targetPreview.lockedSlot = -1;
  targetPreview.lockedPt = null;
  if (cfg.mode === 'enemy') {
    const slot = hudValid >= 0 ? hudValid : pickEnemyNearestAimStrict(cfg.maxDist);
    targetPreview.lockedSlot = slot;
    renderTargetPickerBar(st, cfg, slot);
    if (slot >= 0) {
      const tg = st.units[slot];
      tx = wx(tg.x); tz = wz(tg.y);
      const rad = Math.max((unitObjs[slot]?.rad || 0.3) * 1.55, 0.55);
      previewTargetRing.scale.setScalar(rad * (1.0 + 0.07 * Math.sin(tau * 0.6)));
      hasTarget = true;
      hintTxt = `【${cfg.label}】锁定 ${R.players[slot]?.label || ''} · 松开释放 · 右键取消`;
    } else {
      warn = true;
      hintTxt = `【${cfg.label}】射程内无有效目标 · 松开/右键取消`;
    }
  } else if (cfg.mode === 'ally') {
    const slot = hudValid >= 0 ? hudValid : pickAllyNearestAim(cfg.maxDist);
    targetPreview.lockedSlot = slot;
    renderTargetPickerBar(st, cfg, slot);
    const tg = st.units[slot];
    tx = wx(tg.x); tz = wz(tg.y);
    const rad = Math.max((unitObjs[slot]?.rad || 0.3) * 1.55, 0.55);
    previewTargetRing.scale.setScalar(rad * (1.0 + 0.07 * Math.sin(tau * 0.6)));
    hasTarget = true;
    hintTxt = `【${cfg.label}】锁定 ${R.players[slot]?.label || ''} · 松开释放 · 右键取消`;
  } else {
    $('targetPickerBar')?.classList.remove('on');
    const pt = clampAimGround(cfg.maxDist);
    targetPreview.lockedPt = pt;
    tx = wx(pt.x); tz = wz(pt.y);
    previewTargetRing.scale.setScalar(wx(3200) * (1.0 + 0.06 * Math.sin(tau * 0.6)));
    hasTarget = true;
    hintTxt = `【${cfg.label}】落点预览 · 松开释放 · 右键取消`;
  }

  previewTargetRing.visible = hasTarget;
  previewBeam.visible = hasTarget;
  if (hasTarget) {
    previewTargetRing.position.set(tx, 0.07, tz);
    previewTargetMat.color.setHex(cfg.color);
    const len = Math.hypot(tx - mx, tz - mz);
    if (len > 0.08) {
      previewBeam.position.set((mx + tx) * 0.5, 0.06, (mz + tz) * 0.5);
      previewBeam.rotation.z = -Math.atan2(tz - mz, tx - mx);
      previewBeam.scale.set(len, 1, 1);
      previewBeamMat.color.setHex(cfg.color);
    } else {
      previewBeam.visible = false;
    }
  }

  const hintKey = `${warn}|${hintTxt}`;
  if (targetPreview.lastHintKey !== hintKey) {
    targetPreview.lastHintKey = hintKey;
    const el = $('previewHint');
    if (el) {
      el.textContent = hintTxt;
      el.classList.add('on');
      el.classList.toggle('warn', warn);
    }
  }
}

function releaseTargetPreview(code) {
  if (!targetPreview.active || targetPreview.code !== code) return;
  const cfg = targetPreview.cfg;
  const hoverPick = hitTestTargetPickerSlot();
  const keyPick = targetPreview.keySlot;
  const lockedSlot = targetPreview.lockedSlot;
  const lockedPt = targetPreview.lockedPt;
  const isShort = !targetPreview.showing && (performance.now() - targetPreview.downWall) < HOLD_THRESHOLD_MS;
  cancelTargetPreview();
  if (!cfg || !liveState.active || !R) return;

  if (isShort) {
    if (cfg.mode === 'enemy') sendLiveInput({ kind: cfg.kind, arg0: pickEnemyNearestAim(cfg.maxDist), arg1: 0, arg2: 0 });
    else if (cfg.mode === 'ally') sendLiveInput({ kind: cfg.kind, arg0: pickAllyNearestAim(cfg.maxDist), arg1: 0, arg2: 0 });
    else sendLiveInput({ kind: cfg.kind, arg0: liveState.aimX, arg1: liveState.aimY, arg2: 0 });
    return;
  }

  const st = R.states[R.n];
  const isUnitCastable = (slot) => {
    if (slot < 0 || !st?.units?.[slot]) return false;
    const u = st.units[slot];
    if (!u.alive) return false;
    if (cfg.mode === 'enemy' && (u.flags & 32) !== 0) return false;
    return true;
  };
  if (cfg.mode === 'enemy') {
    let slot = -1;
    if (hoverPick >= 0 && getUnitTargetStatus(st, cfg, hoverPick).ok) slot = hoverPick;
    else if (keyPick >= 0 && getUnitTargetStatus(st, cfg, keyPick).ok) slot = keyPick;
    else if (lockedSlot >= 0 && isUnitCastable(lockedSlot)) slot = lockedSlot;
    else slot = pickEnemyNearestAimStrict(cfg.maxDist);
    if (slot >= 0) sendLiveInput({ kind: cfg.kind, arg0: slot, arg1: 0, arg2: 0 });
  } else if (cfg.mode === 'ally') {
    let slot = -1;
    if (hoverPick >= 0 && getUnitTargetStatus(st, cfg, hoverPick).ok) slot = hoverPick;
    else if (keyPick >= 0 && getUnitTargetStatus(st, cfg, keyPick).ok) slot = keyPick;
    else if (lockedSlot >= 0 && isUnitCastable(lockedSlot)) slot = lockedSlot;
    else slot = pickAllyNearestAim(cfg.maxDist);
    if (slot >= 0) sendLiveInput({ kind: cfg.kind, arg0: slot, arg1: 0, arg2: 0 });
  } else {
    const pt = lockedPt || clampAimGround(cfg.maxDist);
    sendLiveInput({ kind: cfg.kind, arg0: pt.x, arg1: pt.y, arg2: 0 });
  }
}

function parseProjLines(lines) {
  const plist = [];
  for (const pln of lines || []) {
    const v = pln.split(/\s+/).slice(1).map(Number);
    plist.push({ id: v[1], owner: v[2], team: v[3], kind: v[4], x: v[5], y: v[6], vx: v[7], vy: v[8], rad: v[9] });
  }
  return plist;
}

function ingestLivePayload(d, now) {
  if (!d || !R) return;
  let advanced = false;
  if (Array.isArray(d.frames) && d.frames.length > 0) {
    for (const fr of d.frames) {
      if (!fr || !fr.stateLine) continue;
      const st = parseSingleState(fr.stateLine);
      if (st.t > R.n || !R.states[st.t]) {
        R.states[st.t] = st;
        if (st.t > R.n) R.n = st.t;
        advanced = true;
      }
      R.projsByT.set(st.t, parseProjLines(fr.projLines));
    }
  } else if (d.stateLine) {
    const st = parseSingleState(d.stateLine);
    if (st.t > R.n || !R.states[st.t]) {
      R.states[st.t] = st;
      if (st.t > R.n) R.n = st.t;
      advanced = true;
    }
    R.projsByT.set(st.t, parseProjLines(d.projLines));
  }
  if (advanced) {
    $('seek').max = String(R.n);
    liveState.serverTick = Math.max(liveState.serverTick, R.n);
    liveState.lastTickWall = now;
  } else if (typeof d.t === 'number' && d.t > liveState.serverTick) {
    liveState.serverTick = d.t;
    liveState.lastTickWall = now;
  }
  for (const eln of d.newEvents || []) {
    const p = eln.split(/\s+/);
    const ev = { t: parseInt(p[1], 10), kind: p[2], a: Number(p[3]), b: Number(p[4]), c: Number(p[5]), d: Number(p[6]) };
    R.events.push(ev);
    if (ev.kind === 'kill') (R.killEvents ||= []).push(ev);
    if (!R.evByT.has(ev.t)) R.evByT.set(ev.t, []);
    R.evByT.get(ev.t).push(ev);
    if (!liveState.touchMode && ev.kind === 'phantom' && ev.c === 1 && ev.a === liveState.humanSlot && liveState.humanSlot >= 0) {
      const stPh = R.states[ev.t] || R.states[R.n];
      const mePh = stPh?.units?.[liveState.humanSlot];
      if (mePh) {
        liveState.camYaw = mdegToRad(mePh.dir);
        camState.followYaw = liveState.camYaw;
        liveState.snapCamOnce = true;
        updateAimFromCameraCenter();
        syncLiveAim(true);
      }
    }
  }
  liveState.evCount = d.evCount ?? liveState.evCount;
  if (Array.isArray(d.statLines) && d.statLines.length) {
    const parsed = parseStatLines(d.statLines);
    if (parsed) R.stats = parsed;
    const parsedTeam = parseTeamStatLines(d.statLines);
    if (parsedTeam) R.teamStats = parsedTeam;
    for (const ln of d.statLines) readReplayDetail(ln, R);
  }
  if (d.over || !d.active) {
    if (liveTransport?.mode !== 'wasm' && !activeOnlineClient) stopLiveMatch(false);
  } else if (advanced) {
    // Use confirmed server ticks for live warnings. The picture deliberately
    // follows behind the server and can miss a short charge at low frame rates.
    advanceStageAudio(R.n, 1);
    if (liveState.active && !liveState.touchMode) tickPcPendingSniperEarly(R.states[R.n]);
  }
}

function openLiveStream() {
  if (activeOnlineClient || (liveTransport && liveTransport.mode === 'wasm')) {
    liveState.streamOk = true;
    return;
  }
  if (liveState.es) {
    try { liveState.es.close(); } catch (_) {}
    liveState.es = null;
  }
  liveState.streamOk = false;
  if (typeof EventSource === 'undefined' || !liveState.active) return;
  const es = new EventSource(`/api/custom/stream?sinceT=${R ? R.n : 0}&sinceEv=${liveState.evCount}`);
  liveState.es = es;
  es.onopen = () => {
    liveState.streamOk = true;
  };
  es.onmessage = (ev) => {
    liveState.streamOk = true;
    try {
      ingestLivePayload(JSON.parse(ev.data), performance.now());
    } catch (_) {}
  };
  es.onerror = () => {
    liveState.streamOk = false;
    if (!liveState.active && liveState.es === es) {
      es.close();
      liveState.es = null;
    }
  };
}

async function pollLiveState(now) {
  if (activeOnlineClient || (liveTransport && liveTransport.mode === 'wasm')) return;
  if (!liveState.active || liveState.pollBusy || now - liveState.lastPoll < 40) return;
  liveState.pollBusy = true;
  liveState.lastPoll = now;
  try {
    const resp = await fetch(`/api/custom/state?sinceT=${R ? R.n : 0}&sinceEv=${liveState.evCount}`);
    if (resp.ok) {
      const d = await resp.json();
      ingestLivePayload(d, performance.now());
    }
  } catch (_) {
  } finally {
    liveState.pollBusy = false;
  }
}

let localSeries = null;
function cancelLocalSeries() {
  if (localSeries?.timer) {
    clearTimeout(localSeries.timer);
    localSeries.timer = null;
  }
  localSeries = null;
}

async function stopLiveMatch(notifyServer = true, opts = {}) {
  if (!liveState.active) return;
  liveState.active = false;
  resetStageAudio();
  liveState.streamOk = false;
  if (liveState.es) {
    try { liveState.es.close(); } catch (_) {}
    liveState.es = null;
  }
  liveState.keys.clear();
  liveState.inputQueue.length = 0;
  liveState.moveDirty = false;
  liveState.pointerLocked = false;
  liveState.aimReady = false;
  liveState.pcSniperHold = null;
  liveState.pcPendingSniperEarly = null;
  document.body.classList.remove('hide-live-topbar');
  if (document.pointerLockElement === canvas) {
    try { document.exitPointerLock?.(); } catch (_) {}
  }
  cancelTargetPreview();
  mobileCtrl?.resetAll();
  mobileCtrl?.updateOrientationBanner();
  aimReticle.visible = false;
  $('liveHud').classList.remove('on');
  applyLiveRenderQuality(false);
  lastUiKey = '';
  if (activeOnlineClient) {
    if (notifyServer) {
      try { await activeOnlineClient.leaveMatch(); } catch (_) {}
    }
  } else {
    let result = opts.result;
    if (!result && (notifyServer || liveTransport?.mode === 'wasm')) {
      try { result = await liveTransport.stopMatch(); } catch (_) {}
    }
    if (R && result?.statLines?.length) {
      const parsed = parseStatLines(result.statLines);
      if (parsed) R.stats = parsed;
      const parsedTeam = parseTeamStatLines(result.statLines);
      if (parsedTeam) R.teamStats = parsedTeam;
      for (const ln of result.statLines) readReplayDetail(ln, R);
    }
    lastReplayExport = liveState.recordReplay && result?.replayText
      ? { name: result.replayName || 'hexarena-live.txt', text: result.replayText }
      : { name: '', text: '' };
  }
  playing = false;
  $('btnPlay').textContent = '▶ 播放';
  if (R && !document.body.classList.contains('render-mode')) {
    const st = R.states[R.n] || R.states[0];
    const sA = st?.scoreA ?? 0, sB = st?.scoreB ?? 0;
    const hs = liveState.humanSlot;
    let title = `对局结束 · 蓝 ${sA} : ${sB} 红`;
    if (hs >= 0) {
      const myWin = (hs < 3 && sA > sB) || (hs >= 3 && sB > sA);
      const draw = sA === sB;
      title = draw ? `势均力敌 · 平局 (${sA} : ${sB})` : (myWin ? `🏆 胜利！(${sA} : ${sB})` : `战败 (${sA} : ${sB})`);
    }

    if (!activeOnlineClient && localSeries?.active) {
      const completedNormally = !notifyServer && opts.normal !== false;
      if (!completedNormally) {
        cancelLocalSeries();
        showMatchEndOverlay({
          title,
          subtitle: '已手动提前结束本轮系列赛',
          hasReplayText: Boolean(lastReplayExport.text),
          hideRematch: false,
          rematchLabel: '🔁 再来一轮 BO3',
        });
        openStatsModal();
        return;
      }

      const playedGame = localSeries.gameIndex;
      const teamAIsX = (playedGame % 2) === 1;
      if (sA > sB) {
        if (teamAIsX) localSeries.winsX += 1;
        else localSeries.winsY += 1;
      } else if (sB > sA) {
        if (teamAIsX) localSeries.winsY += 1;
        else localSeries.winsX += 1;
      }

      const seriesOver = localSeries.winsX >= 2 || localSeries.winsY >= 2 || playedGame >= 3;
      if (!seriesOver) {
        localSeries.teamNames.reverse();
        localSeries.currentSlots = [...localSeries.currentSlots.slice(3, 6), ...localSeries.currentSlots.slice(0, 3)];
        localSeries.currentHumanSlot = localSeries.currentHumanSlot >= 0
          ? (localSeries.currentHumanSlot < 3 ? localSeries.currentHumanSlot + 3 : localSeries.currentHumanSlot - 3)
          : -1;
        localSeries.gameIndex += 1;
        if (localSeries.timer) clearTimeout(localSeries.timer);
        localSeries.timer = setTimeout(() => launchNextLocalSeriesGame(), 10000);
        showMatchEndOverlay({
          title: `${title} · BO3 第 ${playedGame}/3 局`,
          subtitle: `系列赛比分 ${localSeries.winsX} : ${localSeries.winsY} · 统计界面最多停留 10 秒后自动换边开第 ${localSeries.gameIndex}/3 局（点击立刻开始）`,
          hasReplayText: Boolean(lastReplayExport.text),
          hideRematch: false,
          bo3Intermission: {
            nextGameInMs: 10000,
            readyCount: 0,
            totalHumans: 1,
            onReadyNext: () => launchNextLocalSeriesGame(),
          },
        });
        openStatsModal();
        return;
      }

      const finalScore = `${localSeries.winsX} : ${localSeries.winsY}`;
      let seriesTitle = `BO3 系列赛结束 · 比分 ${finalScore}`;
      if (localSeries.humanTeamTag) {
        const myWins = localSeries.humanTeamTag === 'X' ? localSeries.winsX : localSeries.winsY;
        const oppWins = localSeries.humanTeamTag === 'X' ? localSeries.winsY : localSeries.winsX;
        seriesTitle = myWins > oppWins
          ? `🏆 BO3 系列赛夺冠！(${finalScore})`
          : (myWins < oppWins ? `BO3 系列赛落败 (${finalScore})` : `BO3 系列赛战平 (${finalScore})`);
      }
      cancelLocalSeries();
      showMatchEndOverlay({
        title: seriesTitle,
        subtitle: `末局 ${sA} : ${sB} · ${lastReplayExport.text ? '可点击保存回放或再来一轮 BO3' : '选择返回主界面、查看战绩或再来一轮'}`,
        hasReplayText: Boolean(lastReplayExport.text),
        hideRematch: false,
        rematchLabel: '🔁 再来一轮 BO3',
      });
      openStatsModal();
      return;
    }

    showMatchEndOverlay({
      title,
      subtitle: activeOnlineClient ? '正在汇总本局战绩与 ELO 变化...' : '可查看下方战绩，或选择下一步操作',
      hasReplayText: Boolean(lastReplayExport.text),
      showReturnRoom: false,
      hideRematch: Boolean(activeOnlineClient),
      rematchLabel: '🔁 再来一局',
    });
    openStatsModal();
  }
}

const LIVE_INTERP_BUFFER = 1.15;
const LIVE_COMFORT_STORAGE_KEY = 'hexarena_live_comfort';
const LIVE_TARGET_HUD_STORAGE_KEY = 'hexarena_target_hud';
const LIVE_PC_SNIPER_MODE_KEY = 'hexarena_pc_sniper_mode_v1';
const aimNdc = new THREE.Vector2();

function setPcSniperMode(mode, persist = true) {
  const m = mode === 'toggle' ? 'toggle' : 'hold';
  liveState.pcSniperMode = m;
  liveState.pcSniperHold = null;
  liveState.pcPendingSniperEarly = null;
  const sel = $('setPcSniperMode');
  if (sel) sel.value = m;
  if (persist) {
    try { localStorage.setItem(LIVE_PC_SNIPER_MODE_KEY, m); } catch (_) {}
  }
  return m;
}
try {
  const savedSniperMode = localStorage.getItem(LIVE_PC_SNIPER_MODE_KEY);
  setPcSniperMode(savedSniperMode === 'toggle' ? 'toggle' : 'hold', false);
} catch (_) {
  setPcSniperMode('hold', false);
}

function isPcSniperShootable(me, kind) {
  if (!me || !me.alive) return false;
  if (kind === 2) {
    return (me.windup_kind === 3 && me.windup_t <= 8) || (me.windup_kind === 9 && me.windup_t <= 2);
  }
  if (kind === 3) {
    return me.windup_kind === 4 && me.windup_t <= 8;
  }
  return false;
}

function isPcSniperWindup(me, kind) {
  if (!me || !me.alive) return false;
  if (kind === 2) return me.windup_kind === 3 || me.windup_kind === 9;
  if (kind === 3) return me.windup_kind === 4;
  return false;
}

function tickPcPendingSniperEarly(st) {
  const pending = liveState.pcPendingSniperEarly;
  if (!pending || !st || liveState.humanSlot < 0) return;
  const me = st.units?.[liveState.humanSlot];
  if (!me || !me.alive || (me.flags & 1) !== 0) {
    liveState.pcPendingSniperEarly = null;
    return;
  }
  if (isPcSniperWindup(me, pending.kind)) {
    pending.sawWindup = true;
    if (isPcSniperShootable(me, pending.kind)) {
      sendLiveInput({ kind: pending.kind, arg0: computeAimMdeg(), arg1: 1, arg2: 0 });
      liveState.pcPendingSniperEarly = null;
    }
  } else if (pending.sawWindup || (R && R.n - pending.setTick >= 4)) {
    liveState.pcPendingSniperEarly = null;
  }
}

function setLiveTargetHudEnabled(enabled, persist = true) {
  const on = Boolean(enabled);
  liveState.targetHudEnabled = on;
  const setChk = $('setTargetHudChk');
  if (setChk) setChk.checked = on;
  if (persist) {
    try { localStorage.setItem(LIVE_TARGET_HUD_STORAGE_KEY, on ? '1' : '0'); } catch (_) {}
  }
  if (!on) $('targetPickerBar')?.classList.remove('on');
}
try {
  const savedHud = localStorage.getItem(LIVE_TARGET_HUD_STORAGE_KEY);
  setLiveTargetHudEnabled(savedHud !== '0', false);
} catch (_) {
  setLiveTargetHudEnabled(true, false);
}

function setLiveComfortMode(enabled, persist = true) {
  const on = Boolean(enabled);
  liveState.comfortMode = on;
  const setChk = $('setComfortChk');
  if (setChk) setChk.checked = on;
  const hudChk = $('chkLiveComfort');
  if (hudChk) hudChk.checked = on;
  if (persist) {
    try { localStorage.setItem(LIVE_COMFORT_STORAGE_KEY, on ? '1' : '0'); } catch (_) {}
  }
  const aimHint = $('liveHudAimHint');
  const lockHint = $('liveHudLockHint');
  if (aimHint) {
    aimHint.innerHTML = on
      ? '<kbd>鼠标</kbd> 自由指向瞄准（左右边缘停留 1s 步进 30° 并加速至 0.5s）'
      : '<kbd>鼠标</kbd> 转向/控制瞄准圈距离';
  }
  if (lockHint) {
    lockHint.innerHTML = on
      ? '<kbd>防晕3D</kbd> 俯仰已锁定'
      : '<kbd>点击画面</kbd> 锁定视角(<kbd>Esc</kbd>解锁)';
  }
  if (on) {
    liveState.camPitch = LIVE_COMFORT_PITCH;
    if (document.pointerLockElement === canvas) {
      try { document.exitPointerLock?.(); } catch (_) {}
    }
  } else if (liveState.active) {
    liveState.camPitch = clamp(liveState.camPitch, LIVE_MIN_PITCH, LIVE_MAX_PITCH);
  }
}

try {
  setLiveComfortMode(localStorage.getItem(LIVE_COMFORT_STORAGE_KEY) === '1', false);
} catch (_) {
  setLiveComfortMode(false, false);
}
$('chkLiveComfort')?.addEventListener('change', (e) => {
  setLiveComfortMode(e.target.checked);
  if (!liveState.comfortMode && liveState.active) {
    updateAimFromCameraCenter();
    syncLiveAim(true);
  }
});

function updateLiveComfortCamera(dt) {
  const resetTurn = () => {
    liveState.comfortTurnTimer = 0;
    liveState.comfortTurnDir = 0;
    liveState.comfortTurnCount = 0;
  };
  if (!liveState.active || liveState.touchMode || !liveState.comfortMode || !R || !R.states.length) {
    resetTurn();
    return;
  }
  liveState.camPitch = LIVE_COMFORT_PITCH;
  if (liveState.mouseX < 0 || liveState.mouseY < 0) {
    resetTurn();
    return;
  }
  const st = R.states[R.n];
  const me = st?.units[liveState.humanSlot];
  if (!me || !me.alive) {
    resetTurn();
    return;
  }
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    resetTurn();
    return;
  }
  const nx = (liveState.mouseX - rect.left) / rect.width;
  const ny = (liveState.mouseY - rect.top) / rect.height;
  // 排除底部头像/技能 HUD 区域，并仅在左右屏幕接近边缘触发转向
  if (ny > COMFORT_BOTTOM_EXCLUDE || (nx >= COMFORT_EDGE_ZONE && nx <= 1 - COMFORT_EDGE_ZONE)) {
    resetTurn();
    return;
  }
  const dir = nx < COMFORT_EDGE_ZONE ? -1 : 1;
  if (liveState.comfortTurnDir !== dir) {
    liveState.comfortTurnDir = dir;
    liveState.comfortTurnTimer = 0;
    liveState.comfortTurnCount = 0;
  }
  liveState.comfortTurnTimer += dt;
  const need = liveState.comfortTurnCount === 0 ? COMFORT_SNAP_DWELL : getComfortNextInterval(liveState.comfortTurnCount);
  if (liveState.comfortTurnTimer >= need) {
    liveState.comfortTurnTimer = 0;
    liveState.comfortTurnCount += 1;
    liveState.camYaw += dir * COMFORT_SNAP_ANGLE;
    camState.followYaw = liveState.camYaw;
    liveState.snapCamOnce = true;
  }
}

function requestLivePointerLock() {
  if (!liveState.active || liveState.touchMode || liveState.comfortMode || document.pointerLockElement === canvas) return;
  try {
    const res = canvas.requestPointerLock?.();
    if (res && typeof res.catch === 'function') res.catch(() => {});
  } catch (_) {}
}

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
  if (liveState.pointerLocked && !locked) {
    liveState.lastUnlockWall = performance.now();
  }
  liveState.pointerLocked = locked;
  if (locked && liveState.active) {
    updateAimFromCameraCenter();
    syncLiveAim(true);
  }
});

function updateAimFromCameraCenter() {
  if (!R || !R.states.length) return;
  const st = R.states[R.n];
  const me = st?.units[liveState.humanSlot];
  if (!me) return;
  const dist = livePitchToAimDist(liveState.camPitch);
  liveState.aimDist = dist;
  const rx = wx(me.x) + Math.cos(liveState.camYaw) * dist;
  const rz = wz(me.y) + Math.sin(liveState.camYaw) * dist;
  liveState.aimX = Math.round(rx * SCALE);
  liveState.aimY = Math.round(rz * SCALE);
  aimReticle.visible = true;
  aimReticle.position.set(rx, 0.06, rz);
  liveState.aimReady = true;
}

function updateAimFromClientXY(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  aimNdc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(aimNdc, camera);
  if (raycaster.ray.intersectPlane(groundPlane, rayHit)) {
    liveState.aimX = Math.round(rayHit.x * SCALE);
    liveState.aimY = Math.round(rayHit.z * SCALE);
    liveState.aimReady = true;
    aimReticle.visible = true;
    aimReticle.position.set(rayHit.x, 0.06, rayHit.z);
  }
}

const HOME_ARENA_MAP = {
  hex_r: 100000,
  hex_h: 86600,
  spawn_r: 18000,
  zone: { x: 0, y: 0, r: 18000 },
  items: [
    { kind: 0, x: -54000, y: 0, r: 2500 },
    { kind: 1, x: 54000, y: 0, r: 2500 },
  ],
  walls: [
    [4000, -52000, 24000, -46000],
    [4000, 46000, 24000, 52000],
    [12000, -26000, 28000, -20000],
    [12000, 20000, 28000, 26000],
    [-26000, -9000, -20000, 9000],
    [-64000, -28000, -56000, -14000],
    [-64000, 14000, -56000, 28000],
  ],
  waters: [
    [-28000, -36500, -2000, -32000],
    [-28000, 32000, -2000, 36500],
    [42000, -14000, 46500, 14000],
  ],
};
let homeBgActive = false;

function setHomeSceneClean(on) {
  if (on === homeBgActive) return;
  homeBgActive = on;
  for (const obj of scene.children) {
    if (obj === arenaGrp || obj.isLight) continue;
    if (on) {
      obj.userData._preHomeVis = obj.visible;
      obj.visible = false;
    } else if ('_preHomeVis' in obj.userData) {
      obj.visible = obj.userData._preHomeVis;
      delete obj.userData._preHomeVis;
    }
  }
}

function renderHomeArenaBackground(now) {
  if (arenaGrp.children.length === 0) buildArena(HOME_ARENA_MAP);
  setHomeSceneClean(true);
  const tau = now * 0.02;
  if (waterTex1 && waterTex1._clones) {
    for (const t of waterTex1._clones) { t.offset.x = (tau * 0.008) % 1; t.offset.y = (tau * 0.005) % 1; }
  }
  if (waterTex2 && waterTex2._clones) {
    for (const t of waterTex2._clones) { t.offset.x = (-tau * 0.006) % 1; t.offset.y = (tau * 0.007) % 1; }
  }
  if (zoneScanRing) zoneScanRing.rotation.y = tau * 0.025;
  for (const im of itemMeshes) {
    im.gem.visible = true;
    im.gem.rotation.y = tau * 0.12;
    im.gem.position.y = 0.65 + Math.sin(tau * 0.15) * 0.12;
    im.baseRing.material.opacity = 0.78;
  }
  const ang = now * 0.00012;
  camera.position.set(Math.cos(ang) * 35, 24.5, Math.sin(ang) * 35);
  camera.lookAt(0, 0.2, 0);
  renderer.render(scene, camera);
}

if (!IS_RENDER_URL) buildArena(HOME_ARENA_MAP);

function tickLoop(now) {
  requestAnimationFrame(tickLoop);
  if (document.body.classList.contains('render-mode')) return;
  if (fpsCap > 0) {
    const interval = 1000 / fpsCap;
    if (lastRenderWall > 0 && now - lastRenderWall < interval - 2.0) return;
  }
  lastRenderWall = now;
  const dt = Math.min(0.1, (now - lastWall) / 1000);
  lastWall = now;
  if (replayLoading) return;
  if (liveState.active) {
    setHomeSceneClean(false);
    syncLiveMovement(false);
    if (!liveState.streamOk) pollLiveState(now);
    if (R && liveState.serverTick > 0) {
      const elapsedTicks = clamp((now - liveState.lastTickWall) / 50, 0, 1.25);
      const estServerTau = liveState.serverTick + elapsedTicks;
      const idealTau = clamp(estServerTau - LIVE_INTERP_BUFFER, 0, R.n);
      const err = idealTau - curTau;
      if (Math.abs(err) > 3.5) {
        curTau = idealTau;
      } else {
        const rate = clamp(1.0 + err * 0.5, 0.85, 1.25);
        curTau = clamp(curTau + dt * 20 * rate, 0, R.n);
      }
    }
    if (R) {
      updateLiveComfortCamera(dt);
      renderAt(curTau, null, dt);
      if (!liveState.touchMode && !liveState.pointerLocked && liveState.mouseX >= 0 && hitTestTargetPickerSlot() < 0) {
        updateAimFromClientXY(liveState.mouseX, liveState.mouseY);
      }
      if (!liveState.touchMode && (liveState.pointerLocked || liveState.mouseX >= 0)) syncLiveAim(false);
    }
    return;
  }
  if (document.body.dataset.screen === 'home') {
    renderHomeArenaBackground(now);
    return;
  }
  setHomeSceneClean(false);
  if (R) {
    if (draftIntro) {
      if (playing) {
        draftIntro.elapsed += dt * Number($('draftSpeed').value);
        if (draftIntro.hasSwap) {
          if (draftIntro.phase === 'init' && draftIntro.elapsed >= 1.0) {
            draftIntro.phase = 'swap';
            draftIntro.reveal = true;
            renderDraftIntro();
          } else if (draftIntro.phase === 'swap' && draftIntro.elapsed >= 3.0) {
            draftIntro.phase = 'final';
            $('draftIntro').classList.remove('draft-swapping');
            $('draftTitle').textContent = '开局 · 最终阵容';
          }
          if (draftIntro.elapsed >= 4.0) endDraftIntro();
        } else if (draftIntro.elapsed >= 2.0) {
          endDraftIntro();
        }
      }
      if (draftIntro) {
        const fill = $('draftProgressFill');
        if (fill) fill.style.width = `${clamp((100 * draftIntro.elapsed) / draftIntro.totalDur, 0, 100).toFixed(1)}%`;
        renderAt(0, null, dt);
        return;
      }
    }
    if (replayClip.active) {
      if (playing) {
        replayClip.clipTau += dt * 20 * 0.5;
        if (replayClip.clipTau >= replayClip.endTau) {
          stopReplayClip(true);
        }
      }
      if (replayClip.active) {
        renderAt(replayClip.clipTau, null, dt, playing ? 0.5 : 0);
        return;
      }
    }
    const spd = playing ? parseFloat($('speedSel').value) || 1 : 0;
    if (playing) {
      const prevTau = curTau;
      curTau += dt * 20 * spd;
      if ($('camSel').value === 'smart_replay' && R.highlights) {
        for (const hl of R.highlights) {
          if (!replayClip.triggered.has(hl.triggerT) && prevTau < hl.triggerT && curTau >= hl.triggerT) {
            replayClip.triggered.add(hl.triggerT);
            startReplayClip(hl.startT, hl.endT, curTau, hl.povSlot);
            renderAt(replayClip.clipTau, null, dt);
            return;
          }
        }
      }
      if (curTau >= R.n) {
        curTau = R.n;
        playing = false;
        $('btnPlay').textContent = '▶ 播放';
        renderAt(curTau, null, dt, spd);
        stageAudio.stopLoops();
        handleRoundPlaybackFinished();
        return;
      }
    }
    renderAt(curTau, null, dt, spd);
  }
}
requestAnimationFrame(tickLoop);

$('btnPlay').addEventListener('click', (event) => {
  unlockStageAudio(event);
  if (!R || liveState.active || replayLoading) return;
  cancelRoundEndAutoNext();
  if (curTau >= R.n) {
    closeStatsModal();
    curTau = 0;
    replayClip.triggered.clear();
  }
  playing = !playing;
  resetStageAudio();
  $('btnPlay').textContent = playing ? '⏸ 暂停' : '▶ 播放';
});
$('btnPrev').addEventListener('click', () => {
  if (!R || liveState.active || replayLoading) return;
  cancelRoundEndAutoNext();
  endDraftIntro();
  stopReplayClip(false);
  playing = false; $('btnPlay').textContent = '▶ 播放';
  curTau = Math.max(0, Math.floor(curTau) - 1);
  resetStageAudio();
  renderAt(curTau, null, 0.05);
});
$('btnNext').addEventListener('click', () => {
  if (!R || liveState.active || replayLoading) return;
  cancelRoundEndAutoNext();
  endDraftIntro();
  stopReplayClip(false);
  playing = false; $('btnPlay').textContent = '▶ 播放';
  curTau = Math.min(R.n, Math.floor(curTau) + 1);
  resetStageAudio();
  renderAt(curTau, null, 0.05);
});
$('btnReplayClip').addEventListener('click', (event) => {
  unlockStageAudio(event);
  if (!R || liveState.active || replayLoading) return;
  cancelRoundEndAutoNext();
  endDraftIntro();
  if (replayClip.active) {
    stopReplayClip(true);
    renderAt(curTau, null, 0.05);
  } else {
    const endT = Math.max(10, Math.floor(curTau));
    startReplayClip(Math.max(0, endT - 100), endT, curTau);
    playing = true;
    $('btnPlay').textContent = '⏸ 暂停';
    renderAt(replayClip.clipTau, null, 0.016);
  }
});
$('seek').addEventListener('input', (e) => {
  if (!R || liveState.active || replayLoading) return;
  const wasRoundEnd = roundEndState.active;
  cancelRoundEndAutoNext();
  endDraftIntro();
  stopReplayClip(false);
  curTau = parseFloat(e.target.value) || 0;
  if (wasRoundEnd && curTau < R.n) closeStatsModal();
  resetStageAudio();
  renderAt(curTau, null, 0.05);
});

$('seek').addEventListener('pointerdown', (event) => {
  if (!R || liveState.active || replayLoading) return;
  cancelRoundEndAutoNext();
  audioSeekPointer = event.pointerId;
  resetStageAudio();
});
function endAudioSeek(event) {
  if (event.pointerId === audioSeekPointer) audioSeekPointer = null;
}
window.addEventListener('pointerup', endAudioSeek);
window.addEventListener('pointercancel', endAudioSeek);
$('seek').addEventListener('lostpointercapture', endAudioSeek);
$('speedSel').addEventListener('change', () => {
  if (!liveState.active) resetStageAudio();
});
document.addEventListener('visibilitychange', () => resetStageAudio());
canvas.addEventListener('pointerup', unlockStageAudio);
$('btnMute').addEventListener('click', (event) => {
  unlockStageAudio(event);
  stageAudio.setMuted(!stageAudio.muted);
  $('btnMute').setAttribute('aria-pressed', String(stageAudio.muted));
  $('btnMute').textContent = stageAudio.muted ? '🔇' : '🔊';
});
$('volume').value = String(DEFAULT_VOLUME * 100);
$('volume').addEventListener('input', (event) => {
  stageAudio.setVolume(event.target.valueAsNumber / 100);
});

document.addEventListener('mousemove', (e) => {
  if (!liveState.active || liveState.touchMode) return;
  if (liveState.pointerLocked) {
    const me = R?.states[R.n]?.units[liveState.humanSlot];
    if (me && !me.alive) return;
    if (Math.hypot(e.movementX || 0, e.movementY || 0) > 18) targetPreview.keySlot = -1;
    liveState.camYaw += (e.movementX || 0) * 0.0028;
    if (!liveState.comfortMode) {
      liveState.camPitch = clamp(liveState.camPitch + (e.movementY || 0) * 0.0016, LIVE_MIN_PITCH, LIVE_MAX_PITCH);
    } else {
      liveState.camPitch = LIVE_COMFORT_PITCH;
    }
    camState.followYaw = liveState.camYaw;
    updateAimFromCameraCenter();
    syncLiveAim(false);
    if (Array.from(liveState.keys).some(isMoveKey)) {
      syncLiveMovement(false);
    }
    return;
  }
  if (document.querySelector('.modal-backdrop.on')) return;
  liveState.mouseX = e.clientX;
  liveState.mouseY = e.clientY;
  if (e.target && e.target.closest && e.target.closest('#targetPickerBar')) return;
  if (targetPreview.keySlot >= 0 &&
      (targetPreview.keySlotMouseX < 0 || Math.hypot(e.clientX - targetPreview.keySlotMouseX, e.clientY - targetPreview.keySlotMouseY) > 24)) {
    targetPreview.keySlot = -1;
  }
  updateAimFromClientXY(e.clientX, e.clientY);
  syncLiveAim(false);
});

canvas.addEventListener('contextmenu', (e) => {
  if (liveState.active) e.preventDefault();
});

canvas.addEventListener('mousedown', (e) => {
  if (!liveState.active || liveState.touchMode || !R) return;
  if (!liveState.pointerLocked) requestLivePointerLock();
  const pl = R.players[liveState.humanSlot];
  const me = R.states[R.n]?.units[liveState.humanSlot];
  if (e.button === 0) {
    if (targetPreview.active && targetPreview.showing) {
      releaseTargetPreview(targetPreview.code);
      return;
    }
    if (pl.main === 3) {
      const tg = pickAllyNearestAim(40000);
      sendLiveInput({ kind: 2, arg0: tg, arg1: 0, arg2: 0 });
    } else if (pl.main === 1 && liveState.pcSniperMode === 'hold') {
      if (liveState.pcPendingSniperEarly?.kind === 2) liveState.pcPendingSniperEarly = null;
      liveState.pcSniperHold = { button: 0, kind: 2, setTick: R.n };
      if (!isPcSniperWindup(me, 2)) {
        sendLiveInput({ kind: 2, arg0: computeAimMdeg(), arg1: 0, arg2: 0 });
      }
    } else {
      const early = (pl.main === 1 && me && (me.windup_kind === 3 || me.windup_kind === 9 || (me.flags & 8192) !== 0)) ? 1 : 0;
      sendLiveInput({ kind: 2, arg0: computeAimMdeg(), arg1: early, arg2: 0 });
    }
  } else if (e.button === 2) {
    e.preventDefault();
    if (targetPreview.active && targetPreview.showing) {
      cancelTargetPreview();
      return;
    }
    if (pl.sub === 3) {
      const tg = pickAllyNearestAim(40000);
      sendLiveInput({ kind: 3, arg0: tg, arg1: 0, arg2: 0 });
    } else if (pl.sub === 1 && liveState.pcSniperMode === 'hold') {
      if (liveState.pcPendingSniperEarly?.kind === 3) liveState.pcPendingSniperEarly = null;
      liveState.pcSniperHold = { button: 2, kind: 3, setTick: R.n };
      if (!isPcSniperWindup(me, 3)) {
        sendLiveInput({ kind: 3, arg0: computeAimMdeg(), arg1: 0, arg2: 0 });
      }
    } else {
      const early = (pl.sub === 1 && me && me.windup_kind === 4) ? 1 : 0;
      sendLiveInput({ kind: 3, arg0: computeAimMdeg(), arg1: early, arg2: 0 });
    }
  }
});

window.addEventListener('mouseup', (e) => {
  if (!liveState.active || liveState.touchMode || !R) return;
  const hold = liveState.pcSniperHold;
  if (!hold || e.button !== hold.button) return;
  liveState.pcSniperHold = null;
  if (liveState.pcSniperMode !== 'hold') return;
  const me = R.states[R.n]?.units[liveState.humanSlot];
  if (!me || !me.alive) return;
  if (isPcSniperShootable(me, hold.kind)) {
    sendLiveInput({ kind: hold.kind, arg0: computeAimMdeg(), arg1: 1, arg2: 0 });
  } else {
    liveState.pcPendingSniperEarly = {
      kind: hold.kind,
      setTick: R.n,
      sawWindup: isPcSniperWindup(me, hold.kind),
    };
  }
});

window.addEventListener('keydown', (e) => {
  if (document.body.classList.contains('render-mode') || isRemappingKey()) return;
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) return;
  if ($('alertModal')?.classList.contains('on')) {
    if (e.code === 'Escape') $('alertModal').classList.remove('on');
    return;
  }
  if ($('tutorialModal')?.classList.contains('on')) {
    if (e.code === 'Escape') $('tutorialModal').classList.remove('on');
    return;
  }
  if ($('bpModal')?.classList.contains('on')) return;
  if ($('leaderboardModal')?.classList.contains('on')) {
    if (e.code === 'Escape') $('leaderboardModal').classList.remove('on');
    return;
  }
  if ($('localBenchModal')?.classList.contains('on')) {
    if (e.code === 'Escape') $('localBenchModal').classList.remove('on');
    return;
  }
  if ($('settingsModal')?.classList.contains('on')) {
    if (e.code === 'Escape') $('settingsModal').classList.remove('on');
    return;
  }
  if ($('onlineModal')?.classList.contains('on')) {
    if (e.code === 'Escape') {
      $('onlineModal').classList.remove('on');
      if (!liveState.active && document.body.dataset.screen !== 'replay') {
        closeStatsModal({ keepScreen: true });
        playing = false;
        resetStageAudio();
        setScreen('home');
        $('empty').style.display = 'flex';
      }
    }
    return;
  }
  if ($('statsModal').classList.contains('on')) {
    if (e.code === 'Escape') closeStatsModal();
    return;
  }
  if ($('customModal').classList.contains('on')) {
    if (e.code === 'Escape') $('customModal').classList.remove('on');
    return;
  }
  if (liveState.active && R) {
    if (targetPreview.active && targetPreview.showing && liveState.targetHudEnabled &&
        (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3')) {
      const idx = Number(e.code.slice(5)) - 1;
      const cfg = targetPreview.cfg;
      if (cfg && (cfg.mode === 'enemy' || cfg.mode === 'ally')) {
        const cands = getTargetCandidateSlots(cfg);
        const slot = cands[idx];
        const st = R.states[R.n];
        if (slot != null && getUnitTargetStatus(st, cfg, slot).ok) {
          targetPreview.keySlot = slot;
          targetPreview.keySlotMouseX = liveState.mouseX;
          targetPreview.keySlotMouseY = liveState.mouseY;
        }
      }
      e.preventDefault();
      return;
    }
    if (isKeyFor('roster', e.code)) {
      e.preventDefault();
      if (!e.repeat) toggleInGameRoster();
      return;
    }
    if (liveState.humanSlot < 0) return;
    const isNewKey = !liveState.keys.has(e.code);
    liveState.keys.add(e.code);
    if (isNewKey && isMoveKey(e.code)) {
      liveState.pcSniperHold = null;
      liveState.pcPendingSniperEarly = null;
      syncLiveMovement(true);
    }
    if (e.repeat && (isKeyFor('skill', e.code) || isKeyFor('moveSkill', e.code) || isKeyFor('defSkill', e.code) || isKeyFor('ult', e.code))) {
      e.preventDefault();
      return;
    }
    const pl = R.players[liveState.humanSlot];
    const tCfg = getTargetedSkillConfig(e.code, pl);
    if (tCfg) {
      e.preventDefault();
      beginTargetPreview(e.code, tCfg);
      return;
    }
    if (isKeyFor('skill', e.code)) {
      e.preventDefault();
      sendLiveInput({ kind: 4, arg0: 0, arg1: 0, arg2: 0 });
    } else if (isKeyFor('moveSkill', e.code)) {
      e.preventDefault();
      const mvDash = getMoveFromKeys();
      sendLiveInput({ kind: 5, arg0: pl.move === 0 ? (mvDash.moving ? mvDash.moveDir : computeAimMdeg()) : 0, arg1: 0, arg2: 0 });
    } else if (isKeyFor('defSkill', e.code)) {
      e.preventDefault();
      if (pl.def === 0) sendLiveInput({ kind: 6, arg0: computeAimMdeg(), arg1: 0, arg2: 0 });
      else sendLiveInput({ kind: 6, arg0: 0, arg1: 0, arg2: 0 });
    } else if (isKeyFor('ult', e.code)) {
      e.preventDefault();
      const cancelLaser = R.states[R.n]?.units[liveState.humanSlot]?.windup_kind === 6;
      sendLiveInput({ kind: cancelLaser ? 8 : 7, arg0: cancelLaser ? 0 : computeAimMdeg(), arg1: 0, arg2: 0 });
    } else if (e.code === 'Escape') {
      if (targetPreview.active) cancelTargetPreview();
    }
    return;
  }
  if (!R) return;
  if (e.code === 'Space') { e.preventDefault(); unlockStageAudio(e); $('btnPlay').click(); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); $('btnPrev').click(); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); $('btnNext').click(); }
  else if (e.code === 'KeyB') { e.preventDefault(); unlockStageAudio(e); $('btnReplayClip').click(); }
  else if (e.code === 'KeyR') { camState.zoomTarget = 1.0; }
});

window.addEventListener('keyup', (e) => {
  if (!liveState.active) return;
  liveState.keys.delete(e.code);
  if (isMoveKey(e.code)) {
    syncLiveMovement(true);
  }
  if (targetPreview.active && e.code === targetPreview.code) {
    releaseTargetPreview(e.code);
  }
});

window.addEventListener('blur', () => {
  audioSeekPointer = null;
  if (!liveState.active) return;
  liveState.keys.clear();
  liveState.pcSniperHold = null;
  liveState.pcPendingSniperEarly = null;
  cancelTargetPreview();
  syncLiveMovement(true);
});

function replayUrl(name) {
  return '/replays/' + name.split('/').map(encodeURIComponent).join('/');
}

async function refreshReplayList() {
  try {
    const resp = await fetch('/api/replays');
    if (!resp.ok) return null;
    const info = await resp.json();
    const sel = $('replaySel');
    const prevVal = sel.value;
    sel.innerHTML = '<option value="">-- 选择回放 --</option>';
    for (const item of info.replays || []) {
      const opt = document.createElement('option');
      opt.value = replayUrl(item.name);
      opt.textContent = item.name;
      sel.appendChild(opt);
    }
    if (prevVal) sel.value = prevVal;
    return info;
  } catch (_) { return null; }
}

const FALLBACK_BOTS = [
  { id: 'rookie', name: 'rookie (入门陪练)' },
  { id: 'baseline', name: 'baseline (平衡基准)' },
  { id: 'mid_balanced', name: 'mid_balanced (中档平衡)' },
  { id: 'mid_extreme_top', name: 'mid_extreme_top (中档冲锋)' },
  { id: 'strong_balanced', name: 'strong_balanced (强档均衡)' },
  { id: 'strong_melee', name: 'strong_melee (强档双刀冲阵)' },
  { id: 'strong_ranged', name: 'strong_ranged (强档远程炮台)' },
  { id: 'strong_sniper', name: 'strong_sniper (强档狙击压制)' },
];

let lastSmartCam = 'smart_replay';
$('camSel').addEventListener('change', () => {
  const v = $('camSel').value;
  if (v === 'smart' || v === 'smart_replay') lastSmartCam = v;
});

function handleTopbarTap() {
  if (!R || document.body.classList.contains('render-mode')) return;
  if (liveState.active) {
    document.body.classList.toggle('hide-live-topbar');
    return;
  }
  const cur = $('camSel').value;
  if (cur === 'smart_replay' || cur === 'smart') {
    $('camSel').value = 'broadcast';
  } else {
    $('camSel').value = lastSmartCam;
  }
  camState.zoomTarget = 1.0;
  if (!playing) renderAt(replayClip.active ? replayClip.clipTau : curTau, null, 0.05);
}
bindMultiTouchTap($('topbar'), handleTopbarTap);
bindMultiTouchTap($('killbar'), handleTopbarTap);
bindMultiTouchTap($('topbarRestore'), () => {
  if (liveState.active) document.body.classList.remove('hide-live-topbar');
});

function populateCustomBots(bots) {
  const list = (bots && bots.length) ? bots : FALLBACK_BOTS;
  const defSlots = ['baseline', 'baseline', 'baseline', 'baseline', 'baseline', 'baseline'];
  document.querySelectorAll('.cmBot').forEach((sel) => {
    const sl = parseInt(sel.dataset.slot, 10);
    const prev = sel.dataset.previous || sel.value;
    sel.innerHTML = '';
    for (const b of list) {
      if (!individual(b, sl)) continue;
      const op = document.createElement('option');
      op.value = b.id; op.textContent = guest(b.id) ? '日冕（仅对手）' : b.name || b.id;
      sel.appendChild(op);
    }
    const pref = (prev && list.some((b) => b.id === prev)) ? prev : (defSlots[sl] || list[0].id);
    if (list.some((b) => b.id === pref)) sel.value = pref;
    else if (list.some((b) => b.id === 'baseline')) sel.value = 'baseline';
  });
}

function mergedCustomBotList(baseList) {
  const base = (baseList && baseList.length) ? baseList : FALLBACK_BOTS;
  const custom = Array.from(uploadedCustomBots.values()).map((b) => ({
    id: b.id, name: `[本地] ${b.name}`,
  }));
  return [...custom, ...base];
}
const localBotSelects = Array.from(document.querySelectorAll('.cmBot'));
function syncSeatBotDisable() {
  const seat = Number($('cmSeat').value);
  $('cmTeamName').disabled = seat < 0;
  for (const [index, key] of ['A', 'B'].entries()) {
    const start = index * 3;
    const own = seat >= start && seat < start + 3;
    const group = localBotSelects.slice(start, start + 3);
    const whole = $('cmReplaceTeam' + key).checked;
    const lineup = $('cmLineup' + key);
    const chosen = whole && !own ? lineup.value : '';
    lineup.disabled = !whole || own;
    lineup.replaceChildren(new Option(own ? '真人所在队仅可同步 AI' : '自选席位', ''));
    if (!lineup.disabled) {
      for (const bot of loadedRemoteBots.filter(b => b.team && b.seat === 0)) {
        lineup.add(new Option((guest(bot.id) ? '特邀 · ' : '团队赛 · ') + bot.team, bot.id));
      }
    }
    lineup.value = chosen;
    for (const [i, sel] of group.entries()) {
      sel.querySelector('[data-filled]')?.remove();
      if (sel.dataset.previous) {
        sel.value = sel.dataset.previous;
        delete sel.dataset.previous;
      }
      if (!sel.value || (own && guest(sel.value))) sel.value = 'baseline';
      for (const opt of sel.options) if (guest(opt.value)) opt.disabled = own;
      if (lineup.value) {
        sel.dataset.previous = sel.value;
        const id = lineupMember(loadedRemoteBots, lineup.value, i);
        const bot = loadedRemoteBots.find(b => b.id === id);
        const opt = new Option(bot.name, id, false, true);
        opt.dataset.filled = '1';
        sel.add(opt);
      }
      sel.disabled = seat === start + i || !!lineup.value;
    }
    const blocked = !!lineup.value || group.some(sel => guest(sel.value));
    for (let i = start; i < start + 3; i++) $('cmSeat').options[i].disabled = blocked;
  }
}

populateCustomBots(FALLBACK_BOTS);
syncSeatBotDisable();
for (const id of ['cmSeat', 'cmLineupA', 'cmLineupB', 'cmReplaceTeamA', 'cmReplaceTeamB']) {
  $(id).addEventListener('change', syncSeatBotDisable);
}
for (const select of localBotSelects) {
  select.addEventListener('change', () => {
    const team = Math.floor(Number(select.dataset.slot) / 3);
    if ($(team === 0 ? 'cmReplaceTeamA' : 'cmReplaceTeamB').checked) {
      for (const teammate of localBotSelects.slice(team * 3, team * 3 + 3)) {
        teammate.value = lineupMember(loadedRemoteBots, select.value, Number(teammate.dataset.slot));
      }
    }
    syncSeatBotDisable();
  });
}

async function refreshCustomBots() {
  const previous = liveTransport;
  const tr = ensureLiveTransport({ enableBp: $('cmEnableBp').checked });
  if (tr !== previous) loadedRemoteBots = [];
  populateCustomBots(mergedCustomBotList(loadedRemoteBots));
  syncSeatBotDisable();
  try {
    const bots = await tr.listBots();
    if (tr === liveTransport && Array.isArray(bots) && bots.length > 0) {
      loadedRemoteBots = bots;
      populateCustomBots(mergedCustomBotList(loadedRemoteBots));
      syncSeatBotDisable();
    }
  } catch (_) {}
}

function openCustomModal() {
  cancelLocalSeries();
  $('customModal').classList.add('on');
  refreshCustomBots();
}
$('cmEnableBp').addEventListener('change', refreshCustomBots);
if ($('btnUploadBot') && $('botFileInput')) {
  $('btnUploadBot').addEventListener('click', () => $('botFileInput').click());
  $('botFileInput').addEventListener('change', async (ev) => {
    const files = Array.from(ev.target.files || []);
    if (!files.length) return;
    let firstId = '';
    for (const f of files) {
      try {
        const entry = await readLocalBotFile(f);
        uploadedCustomBots.set(entry.id, entry);
        if (!firstId) firstId = entry.id;
      } catch (err) { alert('读取本地程序失败：' + (err?.message || err)); }
    }
    ev.target.value = '';
    populateCustomBots(mergedCustomBotList(loadedRemoteBots));
    if (firstId) {
      const seatRaw = parseInt($('cmSeat').value, 10);
      const seat = Number.isNaN(seatRaw) ? 0 : seatRaw;
      document.querySelectorAll('.cmBot').forEach((sel) => {
        const sl = parseInt(sel.dataset.slot, 10);
        if (sl < 3 && sl !== seat) sel.value = firstId;
      });
      const hint = $('customBotHint');
      if (hint) hint.textContent = `已加载 ${uploadedCustomBots.size} 个本地自研程序，已预填至蓝方空余席位。`;
    }
    syncSeatBotDisable();
  });
}

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function resolveMatchStats() {
  if (!R) return null;
  if (R.stats && R.stats.length === 6) {
    return { rows: R.stats, estimated: false };
  }
  // 兼容旧版未写 STAT 行的回放：结合事件流与状态变化估算
  const lastSt = R.states[R.n] || R.states[0];
  const rows = Array.from({ length: 6 }, (_, p) => {
    const u = lastSt?.units[p];
    return {
      dmgDealt: 0, dmgTaken: 0, healDone: 0, stunT: 0, slowT: 0,
      kills: u?.kills || 0, deaths: u?.deaths || 0, assists: u?.assists || 0
    };
  });
  for (const ev of R.events) {
    if (ev.kind === 'heal' && ev.a >= 0 && ev.a < 6) rows[ev.a].healDone += Math.max(0, ev.c || 0);
    else if (ev.kind === 'crit' && ev.a >= 0 && ev.a < 6) rows[ev.a].dmgDealt += Math.max(0, ev.c || 0);
    else if (ev.kind === 'trap' && ev.d > 0 && ev.a >= 0 && ev.a < 6) rows[ev.a].stunT += 40 * ev.d;
    else if (ev.kind === 'phantom' && ev.c === 1 && ev.a >= 0 && ev.a < 6) rows[ev.a].stunT += 40;
  }
  for (let t = 0; t < R.n; t++) {
    const s0 = R.states[t], s1 = R.states[t + 1];
    if (!s0 || !s1) continue;
    for (let p = 0; p < 6; p++) {
      const u0 = s0.units[p], u1 = s1.units[p];
      if (u0.alive && u1.alive) {
        const lost = Math.max(0, (u0.hp + u0.shield) - (u1.hp + u1.shield));
        if (lost > 0) rows[p].dmgTaken += lost;
      } else if (u0.alive && !u1.alive) {
        rows[p].dmgTaken += Math.max(0, u0.hp + u0.shield);
      }
      if ((u1.flags & 1) && !(u0.flags & 1)) rows[p].stunT += 0;
    }
  }
  return { rows, estimated: true };
}

const ROUND_END_HOLD_MS = 4000;
const roundEndState = {
  active: false,
  autoNext: false,
  paused: false,
  nextIndex: -1,
  remainingMs: 0,
  deadlineWall: 0,
  timer: null,
  raf: null,
  token: 0,
};

function clearRoundEndTimers() {
  if (roundEndState.timer) {
    clearTimeout(roundEndState.timer);
    roundEndState.timer = null;
  }
  if (roundEndState.raf) {
    cancelAnimationFrame(roundEndState.raf);
    roundEndState.raf = null;
  }
  roundEndState.token += 1;
}

function hideRoundEndBar() {
  const bar = $('roundEndBar');
  if (!bar) return;
  bar.hidden = true;
  bar.classList.remove('win-a', 'win-b', 'draw', 'paused');
}

function cancelRoundEndAutoNext() {
  clearRoundEndTimers();
  roundEndState.active = false;
  roundEndState.autoNext = false;
  roundEndState.paused = false;
  roundEndState.nextIndex = -1;
  roundEndState.remainingMs = 0;
  roundEndState.deadlineWall = 0;
  hideRoundEndBar();
}

function updateRoundEndBarUI(renderOverride = null) {
  const bar = $('roundEndBar');
  if (!bar || !R) return;
  const isRenderMode = document.body.classList.contains('render-mode');
  if (!roundEndState.active && !renderOverride) {
    hideRoundEndBar();
    return;
  }

  const lastSt = R.states[R.n] || R.states[0];
  const scoreA = lastSt ? lastSt.scoreA : 0;
  const scoreB = lastSt ? lastSt.scoreB : 0;
  bar.classList.remove('win-a', 'win-b', 'draw', 'paused');
  const badgeEl = $('roundEndBadge');
  if (scoreA > scoreB) {
    bar.classList.add('win-a');
    if (badgeEl) badgeEl.textContent = `蓝方 ${boardNames(R.players, 0).team}获胜 · ${scoreA} : ${scoreB}`;
  } else if (scoreB > scoreA) {
    bar.classList.add('win-b');
    if (badgeEl) badgeEl.textContent = `红方 ${boardNames(R.players, 1).team}获胜 · ${scoreA} : ${scoreB}`;
  } else {
    bar.classList.add('draw');
    if (badgeEl) badgeEl.textContent = `本局平局 · ${scoreA} : ${scoreB}`;
  }

  const txtEl = $('roundEndText');
  const btnNext = $('btnRoundEndNext');
  const btnPause = $('btnRoundEndPause');
  const btnReplay = $('btnRoundEndReplay');
  const progEl = $('roundEndProgress');
  const fillEl = $('roundEndProgressFill');

  if (renderOverride) {
    const totalSec = Math.max(0.1, Number(renderOverride.total ?? 4));
    const hasCountdown = typeof renderOverride.remaining === 'number' && Number.isFinite(renderOverride.remaining);
    const curRound = Number.isInteger(renderOverride.roundIdx)
      ? renderOverride.roundIdx + 1
      : (R.seriesMeta ? R.seriesMeta.roundIdx + 1 : 0);
    const totalRounds = Number.isInteger(renderOverride.nGames)
      ? renderOverride.nGames
      : (R.seriesMeta ? R.seriesMeta.nGames : 0);
    const nextRound = Number.isInteger(renderOverride.nextRound)
      ? renderOverride.nextRound
      : (curRound && totalRounds && curRound < totalRounds ? curRound + 1 : 0);
    if (hasCountdown && nextRound > 0) {
      const rem = clamp(renderOverride.remaining, 0, totalSec);
      if (txtEl) txtEl.textContent = `第 ${curRound} / ${totalRounds} 局结束 · ${rem.toFixed(1)}s 后自动进入第 ${nextRound} 局`;
      if (progEl) progEl.hidden = false;
      if (fillEl) fillEl.style.width = `${clamp((100 * rem) / totalSec, 0, 100).toFixed(1)}%`;
    } else if (curRound && totalRounds) {
      const isLast = curRound >= totalRounds;
      if (txtEl) txtEl.textContent = isLast ? `系列赛第 ${curRound} / ${totalRounds} 局（终局）战绩结算` : `系列赛第 ${curRound} / ${totalRounds} 局战绩结算`;
      if (progEl) progEl.hidden = true;
    } else {
      if (txtEl) txtEl.textContent = '本局战绩结算';
      if (progEl) progEl.hidden = true;
    }
    if (btnNext) btnNext.hidden = true;
    if (btnPause) btnPause.hidden = true;
    if (btnReplay) btnReplay.hidden = true;
    bar.hidden = false;
    return;
  }

  const inSeries = Boolean(seriesSession);
  const curIdx = inSeries ? seriesSession.index : -1;
  const totalRounds = inSeries ? seriesSession.manifest.rounds.length : 1;
  const hasNext = inSeries && roundEndState.nextIndex >= 0 && roundEndState.nextIndex < totalRounds;
  const isLastRound = inSeries && !hasNext;

  if (roundEndState.autoNext && hasNext) {
    const nextNum = roundEndState.nextIndex + 1;
    const remMs = roundEndState.paused
      ? Math.max(0, roundEndState.remainingMs)
      : Math.max(0, roundEndState.deadlineWall - performance.now());
    const pct = clamp((100 * remMs) / ROUND_END_HOLD_MS, 0, 100);
    if (roundEndState.paused) {
      bar.classList.add('paused');
      if (txtEl) txtEl.textContent = `第 ${curIdx + 1} / ${totalRounds} 局结束 · 已暂停自动切换（第 ${nextNum} 局待命）`;
    } else {
      if (txtEl) txtEl.textContent = `第 ${curIdx + 1} / ${totalRounds} 局结束 · ${(remMs / 1000).toFixed(1)}s 后自动进入第 ${nextNum} 局`;
    }
    if (progEl) progEl.hidden = false;
    if (fillEl) fillEl.style.width = `${pct.toFixed(1)}%`;
    if (btnNext) {
      btnNext.hidden = isRenderMode;
      btnNext.textContent = `⏭ 立即下一局 (第 ${nextNum} 局)`;
    }
    if (btnPause) {
      btnPause.hidden = isRenderMode;
      btnPause.textContent = roundEndState.paused ? '▶ 继续自动切换' : '⏸ 暂停自动切换';
    }
    if (btnReplay) btnReplay.hidden = true;
  } else if (isLastRound) {
    if (txtEl) txtEl.textContent = `系列赛第 ${curIdx + 1} / ${totalRounds} 局（最后一局）已结束 · 面板保持显示`;
    if (progEl) progEl.hidden = true;
    if (btnNext) btnNext.hidden = true;
    if (btnPause) btnPause.hidden = true;
    if (btnReplay) btnReplay.hidden = isRenderMode;
  } else if (inSeries && hasNext) {
    const nextNum = roundEndState.nextIndex + 1;
    if (txtEl) txtEl.textContent = `第 ${curIdx + 1} / ${totalRounds} 局结束 · 连播已关闭，可自由复盘或手动进入下一局`;
    if (progEl) progEl.hidden = true;
    if (btnNext) {
      btnNext.hidden = isRenderMode;
      btnNext.textContent = `⏭ 立即下一局 (第 ${nextNum} 局)`;
    }
    if (btnPause) btnPause.hidden = true;
    if (btnReplay) btnReplay.hidden = isRenderMode;
  } else {
    if (txtEl) txtEl.textContent = '本局回放已结束 · 可查看高级统计、指令追踪或重播';
    if (progEl) progEl.hidden = true;
    if (btnNext) btnNext.hidden = true;
    if (btnPause) btnPause.hidden = true;
    if (btnReplay) btnReplay.hidden = isRenderMode;
  }

  bar.hidden = false;
}

function startRoundEndCountdown(ms = ROUND_END_HOLD_MS) {
  clearRoundEndTimers();
  const myToken = roundEndState.token;
  roundEndState.paused = false;
  roundEndState.remainingMs = clamp(ms, 0, ROUND_END_HOLD_MS);
  roundEndState.deadlineWall = performance.now() + roundEndState.remainingMs;
  updateRoundEndBarUI();

  roundEndState.timer = setTimeout(() => {
    if (myToken !== roundEndState.token || !roundEndState.active || !roundEndState.autoNext || roundEndState.paused) return;
    const targetIdx = roundEndState.nextIndex;
    const canAdvance = Boolean(seriesSession && $('seriesAutoplay')?.checked &&
      targetIdx >= 0 && targetIdx < seriesSession.manifest.rounds.length);
    cancelRoundEndAutoNext();
    if (!canAdvance) return;
    closeStatsModal();
    openSeriesRound(targetIdx);
  }, roundEndState.remainingMs);

  const stepCountdown = () => {
    if (myToken !== roundEndState.token || !roundEndState.active || !roundEndState.autoNext || roundEndState.paused) {
      roundEndState.raf = null;
      return;
    }
    roundEndState.remainingMs = Math.max(0, roundEndState.deadlineWall - performance.now());
    updateRoundEndBarUI();
    if (roundEndState.remainingMs > 0) {
      roundEndState.raf = requestAnimationFrame(stepCountdown);
    } else {
      roundEndState.raf = null;
    }
  };
  roundEndState.raf = requestAnimationFrame(stepCountdown);
}

function pauseRoundEndAutoNext() {
  if (!roundEndState.active || !roundEndState.autoNext || roundEndState.paused) return;
  roundEndState.remainingMs = Math.max(0, roundEndState.deadlineWall - performance.now());
  clearRoundEndTimers();
  roundEndState.paused = true;
  updateRoundEndBarUI();
}

function handleRoundPlaybackFinished() {
  if (!R || liveState.active || replayLoading) return;
  cancelRoundEndAutoNext();
  const inSeries = Boolean(seriesSession);
  const hasNext = inSeries && (seriesSession.index + 1 < seriesSession.manifest.rounds.length);
  const autoPlayOn = Boolean($('seriesAutoplay')?.checked);

  roundEndState.active = true;
  roundEndState.nextIndex = hasNext ? seriesSession.index + 1 : -1;
  roundEndState.autoNext = hasNext && autoPlayOn;
  roundEndState.paused = false;
  roundEndState.remainingMs = roundEndState.autoNext ? ROUND_END_HOLD_MS : 0;

  openStatsModal('basic', { fromRoundEnd: true });
  if (roundEndState.autoNext) {
    startRoundEndCountdown(ROUND_END_HOLD_MS);
  } else {
    updateRoundEndBarUI();
  }
}

function closeStatsModal(opts = {}) {
  cancelRoundEndAutoNext();
  if (!opts.keepScreen) cancelLocalSeries();
  $('statsModal')?.classList.remove('on');
  if (!opts.keepScreen && !liveState.active && document.body.dataset.screen === 'live') {
    hideMatchEndOverlay();
    playing = false;
    resetStageAudio();
    setScreen('home');
    $('empty').style.display = 'flex';
  }
}

function openStatsModal(view = 'basic', opts = {}) {
  if (!R || replayLoading) return;
  const isRenderMode = document.body.classList.contains('render-mode');
  if (isRenderMode && !opts.fromRoundEnd) return;
  if (!opts.fromRoundEnd) {
    if (roundEndState.active && view !== 'basic') {
      pauseRoundEndAutoNext();
    } else if (!roundEndState.active) {
      hideRoundEndBar();
    }
  }
  if (view !== 'basic' && !liveState.active && !isRenderMode) {
    playing = false;
    resetStageAudio();
    $('btnPlay').textContent = '▶ 播放';
  }
  for (const button of $('statsTabs').querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  const last = R.states[R.n] || R.states[0];
  $('statsSub').textContent = `比分 ${last.scoreA} : ${last.scoreB} · 共 ${R.n} 刻`;
  if (view === 'advanced') renderAdvancedStats();
  else if (view === 'commands') renderCommands();
  else if (view === 'series') renderSeriesOverview();
  else renderBasicStats();
  if (opts.renderOverride) {
    updateRoundEndBarUI(opts.renderOverride);
  } else if (roundEndState.active) {
    updateRoundEndBarUI();
  }
  $('statsModal').classList.add('on');
}

function renderBasicStats() {
  if (!R) return;
  const resolved = resolveMatchStats();
  if (!resolved) return;
  const { rows, estimated } = resolved;
  const lastSt = R.states[R.n] || R.states[0];
  const scoreA = lastSt ? lastSt.scoreA : 0;
  const scoreB = lastSt ? lastSt.scoreB : 0;
  $('statsSub').textContent = `比分 ${scoreA} : ${scoreB} · 共 ${R.n} 刻 (${(R.n / 20).toFixed(1)}s)${estimated ? ' · 旧回放部分数据为估算值' : ''}`;

  const itemPicks = Array.from({ length: 6 }, () => ({ hp: 0, sp: 0 }));
  const killScores = [0, 0];
  for (const ev of R.events) {
    if (ev.kind === 'item' && ev.a >= 0 && ev.a < 6) {
      if (ev.b === 0) itemPicks[ev.a].hp++;
      else itemPicks[ev.a].sp++;
    } else if (ev.kind === 'kill') {
      const tm = ev.a >= 0 ? (ev.a < 3 ? 0 : 1) : (ev.b < 3 ? 1 : 0);
      killScores[tm] += ev.d || 0;
    }
  }
  const teamScores = [scoreA, scoreB];

  const maxDmg = Math.max(100, ...rows.map((r) => r.dmgDealt));
  const maxTaken = Math.max(100, ...rows.map((r) => r.dmgTaken));
  const maxHeal = Math.max(100, ...rows.map((r) => r.healDone));
  const maxCc = Math.max(20, ...rows.map((r) => r.stunT + r.slowT));

  const ratings = rows.map((r, p) => computePlayerRating(
    r,
    R.advancedStats?.[p] || null,
    R.n,
    itemPicks[p].hp + itemPicks[p].sp,
    R.players?.[p] || null,
  ));

  let mvpSlot = 0, mvpScore = -1e9;
  for (let p = 0; p < 6; p++) {
    const sc = ratings[p].rating;
    if (sc > mvpScore) { mvpScore = sc; mvpSlot = p; }
  }

  let html = '';
  for (const tm of [0, 1]) {
    const tRows = [0, 1, 2].map((k) => ({ p: tm * 3 + k, r: rows[tm * 3 + k], pl: R.players[tm * 3 + k], it: itemPicks[tm * 3 + k], rt: ratings[tm * 3 + k] }));
    const sumDmg = tRows.reduce((s, x) => s + x.r.dmgDealt, 0);
    const sumTaken = tRows.reduce((s, x) => s + x.r.dmgTaken, 0);
    const sumHeal = tRows.reduce((s, x) => s + x.r.healDone, 0);
    const sumCc = tRows.reduce((s, x) => s + x.r.stunT + x.r.slowT, 0);
    const sumK = tRows.reduce((s, x) => s + x.r.kills, 0);
    const sumD = tRows.reduce((s, x) => s + x.r.deaths, 0);
    const sumA = tRows.reduce((s, x) => s + x.r.assists, 0);
    const ts = R.teamStats && R.teamStats[tm] ? R.teamStats[tm] : {
      killScore: killScores[tm],
      zoneScore: Math.max(0, teamScores[tm] - killScores[tm]),
      hpItems: tRows.reduce((s, x) => s + x.it.hp, 0),
      spItems: tRows.reduce((s, x) => s + x.it.sp, 0),
    };
    const board = boardNames(R.players, tm);
    const tName = `${tm ? '红方' : '蓝方'} ${escHtml(board.team)} (${teamScores[tm]} 分：击杀 ${ts.killScore} / 占点 ${ts.zoneScore})`;
    const barCol = tm === 0 ? '#38bdf8' : '#fb7185';
    html += `<div class="st-team"><div class="st-team-hdr ${tm === 0 ? 'A' : 'B'}"><span>${tName}</span><span class="st-team-sum">KDA ${sumK}/${sumD}/${sumA} · 道具 血${ts.hpItems}/蓝${ts.spItems} · 伤害 ${Math.round(sumDmg / 100)} · 承伤 ${Math.round(sumTaken / 100)} · 治疗 ${Math.round(sumHeal / 100)} · 控制 ${(sumCc / 20).toFixed(1)}s</span></div>`;
    html += `<table class="st-tbl"><thead><tr><th>角色</th><th>Rating</th><th>配装</th><th>K / D / A</th><th>道具 (血/蓝)</th><th>造成伤害</th><th>承受伤害</th><th>治疗量</th><th>控制时长 (晕/缓)</th></tr></thead><tbody>`;
    for (const { p, r, pl, it, rt } of tRows) {
      const ccTot = r.stunT + r.slowT;
      const mvpHtml = p === mvpSlot ? '<span class="st-mvp">MVP</span>' : '';
      const loTxt = `${BODY_NAMES[pl.body]}·${WEP_NAMES[pl.main]}/${WEP_NAMES[pl.sub]}`;
      html += `<tr>
        <td><b>${escHtml(board.members[p % 3])}</b>${mvpHtml}</td>
        <td><span class="st-rating ${ratingTierClass(rt.rating)}" title="${escHtml(ratingTooltip(rt))}">${rt.rating.toFixed(2)}</span></td>
        <td style="color:#94a3b8">${escHtml(loTxt)}</td>
        <td class="st-kda">${r.kills} / ${r.deaths} / ${r.assists}</td>
        <td class="st-kda">血 ${it.hp} / 蓝 ${it.sp}</td>
        <td><div class="st-barwrap"><span>${Math.round(r.dmgDealt / 100)}</span><div class="st-bar"><i style="width:${(100 * r.dmgDealt / maxDmg).toFixed(1)}%;background:${barCol}"></i></div></div></td>
        <td><div class="st-barwrap"><span>${Math.round(r.dmgTaken / 100)}</span><div class="st-bar"><i style="width:${(100 * r.dmgTaken / maxTaken).toFixed(1)}%;background:#f59e0b"></i></div></div></td>
        <td><div class="st-barwrap"><span>${Math.round(r.healDone / 100)}</span><div class="st-bar"><i style="width:${(100 * r.healDone / maxHeal).toFixed(1)}%;background:#22c55e"></i></div></div></td>
        <td><div class="st-barwrap"><span>${(ccTot / 20).toFixed(1)}s <span class="st-cc-sub">(${(r.stunT / 20).toFixed(1)}/${(r.slowT / 20).toFixed(1)})</span></span><div class="st-bar"><i style="width:${(100 * ccTot / maxCc).toFixed(1)}%;background:#c084fc"></i></div></div></td>
      </tr>`;
    }
    html += `</tbody></table></div>`;
  }
  $('statsBody').innerHTML = html;
}

function rowsTable(headers, rows, cls = '') {
  return `<div class="replay-table-wrap"><table class="st-tbl ${cls}"><thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function ratingTierClass(r) {
  if (r >= 1.40) return 'rt-elite';
  if (r >= 1.10) return 'rt-good';
  if (r >= 0.85) return 'rt-mid';
  return 'rt-low';
}

function ratingTooltip(res) {
  if (!res || !res.parts.length) return 'Rating 基准 1.00';
  return `基准 1.00 · ` + res.parts.map((pt) => `${pt.label} ${pt.delta >= 0 ? '+' : ''}${pt.delta.toFixed(2)}`).join(' / ');
}

function ratingCell(res) {
  const { rating, parts } = res;
  const diff = rating - 1.0;
  const pct = clamp(Math.abs(diff) / 1.20, 0, 1) * 50;
  const fillStyle = diff >= 0
    ? `left:50%;width:${pct.toFixed(1)}%;background:${rating >= 1.40 ? '#facc15' : '#4ade80'}`
    : `right:50%;width:${pct.toFixed(1)}%;background:#fb7185`;
  const chips = parts.map((pt) => {
    const cls = pt.delta > 0.004 ? 'rt-pos' : (pt.delta < -0.004 ? 'rt-neg' : 'rt-zero');
    const sign = pt.delta >= 0 ? '+' : '';
    return `<span class="rt-chip ${cls}">${pt.label[0]} ${sign}${pt.delta.toFixed(2)}</span>`;
  }).join('');
  return `<span class="st-rating ${ratingTierClass(rating)}">${rating.toFixed(2)}</span><div class="rt-meter"><i style="${fillStyle}"></i></div><div class="rt-deltas">${chips}</div>`;
}

const DMG_SRC_COLS = ['#38bdf8', '#fb7185', '#f59e0b', '#a855f7', '#0ea5e9', '#ef4444', '#94a3b8'];

function renderAdvancedStats() {
  const seatCell = (p) => `<span class="seat-cell"><span class="seat-pill ${p < 3 ? 'tmA' : 'tmB'}">${slotName(p)}</span><b>${escHtml(R.players[p].name)}</b></span>`;
  const advList = [], hitList = [], dmgList = [];
  for (let p = 0; p < R.players.length; p++) {
    const stat = R.stats?.[p], adv = R.advancedStats[p], hit = R.hitStats[p], sources = R.damageSources[p];
    if (adv) advList.push({ p, stat, adv });
    if (hit) hitList.push({ p, hit });
    if (sources) dmgList.push({ p, stat, sources });
  }

  let html = '';
  if (advList.length) {
    const maxCols = [0, 1, 2, 3, 4, 5].map(() => 0);
    for (const { stat, adv } of advList) {
      maxCols[0] = Math.max(maxCols[0], adv[0]);
      maxCols[1] = Math.max(maxCols[1], stat ? stat.stunT : 0);
      maxCols[2] = Math.max(maxCols[2], adv[1]);
      maxCols[3] = Math.max(maxCols[3], adv[2]);
      maxCols[4] = Math.max(maxCols[4], adv[3]);
      maxCols[5] = Math.max(maxCols[5], adv[4]);
    }
    const fmtNum = (val, text, maxV) => {
      if (!val) return `<span class="num-zero">${text}</span>`;
      if (maxV > 0 && val === maxV) return `<span class="num-hi">${text}</span>`;
      return text;
    };
    const statsRows = advList.map(({ p, stat, adv }) => {
      const [
        blocked, slow, evaded, hold, suppress, kills, hpItems, spItems, ,
        deathSaved = 0, allyShield = 0, blessDmgSaved = 0, blessSaves = 0,
      ] = adv;
      const res = stat && computePlayerRating(stat, adv, R.n, hpItems + spItems, R.players?.[p] || null);
      const protParts = [];
      if (deathSaved > 0) protParts.push(`挡死宣 ${(deathSaved / 100).toFixed(0)}`);
      if (allyShield > 0) protParts.push(`友盾 ${(allyShield / 100).toFixed(0)}`);
      if (blessSaves > 0 || blessDmgSaved > 0) {
        protParts.push(`不死 ${blessSaves}次/${(blessDmgSaved / 100).toFixed(0)}`);
      }
      const protCell = protParts.length ? protParts.join(' · ') : '<span class="num-zero">—</span>';
      return [
        seatCell(p),
        fmtNum(blocked, (blocked / 100).toFixed(2), maxCols[0]),
        stat ? fmtNum(stat.stunT, (stat.stunT / 20).toFixed(2), maxCols[1]) : '—',
        `${fmtNum(slow, (slow / 2000).toFixed(2), maxCols[2])} <small class="num-zero" title="刻 × 百分数">(${slow})</small>`,
        fmtNum(evaded, (evaded / 100).toFixed(2), maxCols[3]),
        fmtNum(hold, (hold / 20).toFixed(2), maxCols[4]),
        `${fmtNum(suppress, (suppress / 100).toFixed(2), maxCols[5])} <span class="num-zero">/</span> ${kills ? `<b>${kills}</b>` : '<span class="num-zero">0</span>'}`,
        `<span class="item-pair"><span class="hp">${hpItems}</span><span class="num-zero">/</span><span class="sp">${spItems}</span></span>`,
        protCell,
        res ? ratingCell(res) : '<span class="bdg bdg-mute">缺少 STAT</span>',
      ];
    });
    html += `<div class="adv-section"><div class="adv-sec-hdr"><h4>综合评分（Rating）</h4><span class="adv-sec-sub">全局每分钟均值 = 1.00 · 按配装能力动态赋权</span></div>
      <div class="replay-note" style="margin:10px 12px">Rating 以全局每分钟贡献均值为 <b>1.00</b> 基准、不设上限封顶，并按配装能力动态分配权重（无控制或无治疗/减疗能力不扣分，远程小体型不按承伤加分）。分项依次为战损（击杀/助攻/阵亡）、输出、支援（治疗含祝福回复 + 1.8×重伤减疗 + 1.6×队友盾承伤 + 祝福有效不死 + 帮队友挡死宣）、控制（眩晕 + 加权减速）、占点（驻点 + 道具统一按中体型往返耗时的 ${RATING_ITEM_ROUND_TRIP_MULTIPLIER}× 折算驻点 + 压制伤害/击杀）、战术（规避潜伤 &gt; 承伤）。</div>
      ${rowsTable(['席位', '重伤减疗 HP', '眩晕 秒', '加权减速 秒（原值）', '规避潜伤 HP', '驻点 秒',
        '压制 HP / 击杀', '道具 HP / SP', '保护 / 救生', '综合评分 (Rating) / 分项增减'], statsRows, 'adv-tbl')}</div>`;
  }

  if (hitList.length) {
    const maxHit0 = Math.max(1, ...hitList.map((x) => x.hit[0] || 0));
    const hitRows = hitList.map(({ p, hit }) => [
      seatCell(p),
      ...hit.map((v, idx) => {
        if (!v) return '<span class="num-zero">0</span>';
        if (idx === 0) {
          return `<div class="hit-cell"><span class="hit-ok">${v}</span><div class="hit-bar"><i style="width:${Math.round((100 * v) / maxHit0)}%;background:#22c55e"></i></div></div>`;
        }
        if (idx === 1) return `<span class="hit-def">${v}</span>`;
        if (idx === 5) return `<span class="hit-evd">${v}</span>`;
        return `<span>${v}</span>`;
      }),
    ]);
    html += `<div class="adv-section"><div class="adv-sec-hdr"><h4>命中与规避</h4><span class="adv-sec-sub">弹道/技能命中、偏转、碰撞与前摇规避统计</span></div>
      ${rowsTable(['席位', ...hitLabels], hitRows, 'hit-tbl')}</div>`;
  }

  if (dmgList.length) {
    const damageRows = dmgList.map(({ p, stat, sources }) => {
      const sum = sources.reduce((total, value) => total + value, 0);
      const check = !stat ? '<span class="bdg bdg-mute">缺少 STAT</span>'
        : sum === stat.dmgDealt ? '<span class="bdg bdg-ok">通过</span>'
        : '<strong class="replay-warning bdg bdg-warn">警告：总和不一致</strong>';
      return [
        seatCell(p),
        ...sources.map((value, idx) => {
          if (!value) return '<span class="num-zero">0.00</span>';
          const pct = sum ? (100 * value) / sum : 0;
          return `<div class="dmg-cell"><span class="dmg-val">${(value / 100).toFixed(2)}</span><span class="dmg-pct">${pct.toFixed(1)}%</span><div class="dmg-bar"><i style="width:${pct.toFixed(1)}%;background:${DMG_SRC_COLS[idx] || '#38bdf8'}"></i></div></div>`;
        }),
        `<span style="font-variant-numeric:tabular-nums">${sum} / ${stat?.dmgDealt ?? '—'}</span><br>${check}`,
      ];
    });
    html += `<div class="adv-section"><div class="adv-sec-hdr"><h4>分源实伤（HP 与占比）</h4><span class="adv-sec-sub">各伤害来源实伤拆分与 STAT 校验</span></div>
      ${rowsTable(['席位', ...damageLabels, 'DMG_SRC / STAT 原值'], damageRows, 'dmg-tbl')}</div>`;
  }

  $('statsBody').innerHTML = html || '<p class="replay-muted">本局没有高级统计、命中或分源伤害记录。</p>';
  for (const tbody of $('statsBody').querySelectorAll('.adv-section tbody')) {
    const tr = tbody.children[3];
    if (tr) tr.classList.add('team-sep');
  }
}

function displayLoadout(loadout) {
  return `<span class="lo">${escHtml(loadoutText(loadout))}</span><span class="lo-raw">${loadout.join(' / ')}</span>`;
}

function renderSeriesOverview() {
  if (!seriesSession) return;
  const { manifest } = seriesSession;
  const teams = manifest.teams.map((team, i) =>
    `<span class="chip" style="color:${i === 0 ? '#93c5fd' : '#fda4af'}">初始 ${'AB'[i]} · ${escHtml(team.members.join(' / '))}</span>`);
  let html = `<div class="replay-note" style="border-left-color:rgba(250,204,21,0.6);background:rgba(250,204,21,0.05);border-color:rgba(250,204,21,0.2)">
    <b style="color:#fde68a;font-size:13px">系列赛 ${escHtml(manifest.series_id)} · 初始 A/B 累计总分 ${scoreText(manifest.score)}</b>
    <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">${teams.join('')}</div>
    <div style="margin-top:6px">配装顺序为体型 / 主武器 / 副武器 / 位移 / 防御 / 大招。上局比分已转为当局 A/B 视角。</div></div>`;
  for (const rd of manifest.rounds) {
    const [a, b] = seriesSides(rd);
    const rows = rd.init_loadouts.map((loadout, p) => {
      const draft = rd.draft[p < 3 ? 0 : 1];
      const applied = draft.swapped_slot === p;
      const sideCol = (p < 3 ? a : b) === 'A' ? '#93c5fd' : '#fda4af';
      return [
        `<b>${slotName(p)}</b>`,
        `<span style="color:${sideCol};font-weight:700">${p < 3 ? a : b}${p % 3 + 1}</span>`,
        displayLoadout(loadout),
        draft.candidates.includes(p) ? displayLoadout(rd.req_loadouts[p]) : '<span class="replay-muted">—</span>',
        applied ? `<div class="lo-changed">${displayLoadout(rd.final_loadouts[p])}</div>` : displayLoadout(rd.final_loadouts[p]),
        `${applied ? '<span class="bdg bdg-gold">生效</span> ' : ''}<span class="replay-muted">${escHtml(rulingText(draft.adjudication))}</span>`,
      ];
    });
    html += `<section class="replay-round"><h4><span class="round-no">${rd.round_idx + 1}</span> 第 ${rd.round_idx + 1} 局
      <span class="chip">种子 ${escHtml(rd.seed)}</span>
      <span class="bdg ${rd.sides_swapped ? 'bdg-warn' : 'bdg-mute'}">${rd.sides_swapped ? '换边' : '原边'}</span>
      <span class="replay-muted" style="font-weight:600">当局 A → 初始 ${a} · 当局 B → 初始 ${b}</span></h4>
      <div class="score-line">上局 <b>${scoreText(rd.prev_score)}</b><span>→</span>本局 <b>${scoreText(rd.score)}</b></div>${
        rowsTable(['当局席位', '初始席位', '初始配装', '申请配装', '最终配装', '裁决'], rows)}</section>`;
  }
  $('statsBody').innerHTML = html;
}

function commandText(command) {
  const { slot, kind, arg1, arg2 } = command;
  const player = R.players[slot];
  const name = commandLabels[kind] ?? `指令 ${kind}`;
  const angle = `朝向 ${(arg1 / 1000).toFixed(1)}°`;
  const target = `目标 ${slotName(arg1)}`;
  if (kind === 2 || kind === 3) {
    const weapon = kind === 2 ? player.main : player.sub;
    return `${name}·${WEP_NAMES[weapon]} ${weapon === 3 ? target : angle}`;
  }
  if (kind === 4) return `${name}·${SKILL_NAMES[player.main]}${player.main === 3 ? ` 落点 (${arg1}, ${arg2})` : ''}`;
  if (kind === 5) return `${name}·${MOVE_NAMES[player.move]}${player.move === 0 ? ` ${angle}` : ''}`;
  if (kind === 6) return `${name}·${DEF_NAMES[player.def]}${player.def === 0 ? ` ${angle}` : player.def === 1 ? ` 请求${target}` : ''}`;
  if (kind === 7) return `${name}·${ULT_NAMES[player.ult]} ${player.ult === 0 ? angle : target}`;
  return name;
}

function renderCommands() {
  const body = $('statsBody');
  if (!R.commands.length) {
    body.innerHTML = '<p class="replay-muted">本局没有指令追踪记录。</p>';
    return;
  }
  const canSeek = document.body.dataset.screen === 'replay' || Boolean(lastReplayExport.text);
  const options = (labels) => labels.map((label, i) => `<option value="${i}">${label}</option>`).join('');
  body.innerHTML = `<form class="replay-actions trace-filters">
    <label>席位 <select id="traceSlot"><option value="">全部</option>${options(R.players.map((_, p) => slotName(p)))}</select></label>
    <label>按刻 <select id="traceField"><option value="execute">执行</option><option value="submit">提交</option></select></label>
    <label>起刻 <input id="traceFrom" type="number" min="-1"></label>
    <label>止刻 <input id="traceTo" type="number" min="-1"></label>
    <label>指令 <select id="traceKind"><option value="">全部</option>${options(commandLabels)}</select></label>
    <label>结果 <select id="traceResult"><option value="">全部</option>${options(resultLabels)}</select></label>
    <label>原因 <input id="traceReason" type="search" placeholder="如 cancel_by_move"></label>
  </form><p class="replay-muted">执行刻为指令出队刻。${canSeek ? '选择提交刻或执行刻可跳转回放。' : ''}</p>
    <div id="traceRows"></div><div class="replay-actions trace-paging">
      <button class="btn" id="tracePrev">上一页</button><output id="traceCount"></output><button class="btn" id="traceNext">下一页</button>
    </div>`;
  const pageSize = 40;
  let page = 0;
  let matches = [];
  const renderPage = () => {
    const count = Math.max(1, Math.ceil(matches.length / pageSize));
    $('tracePrev').disabled = page === 0;
    $('traceNext').disabled = page + 1 >= count;
    $('traceCount').textContent = `${matches.length} 条 · 第 ${page + 1} / ${count} 页`;
    const jump = (tick) => {
      if (tick < 0) return '—';
      return canSeek ? `<button class="trace-tick" data-tick="${tick}">${tick}</button>` : String(tick);
    };
    const resultBdg = ['bdg-ok', 'bdg-warn', 'bdg-mute', 'bdg-bad'];
    const rows = matches.slice(page * pageSize, (page + 1) * pageSize).map((c) => [
      jump(c.submit), jump(c.execute), `<b>${slotName(c.slot)}</b>`, escHtml(commandText(c)),
      `<span class="replay-muted">${c.arg1}, ${c.arg2}</span>`,
      `<span class="bdg ${resultBdg[c.result] || 'bdg-mute'}">${resultLabels[c.result] ?? c.result}</span>`,
      `${reasonLabels.has(c.reason) ? `<span style="color:#cbd5e1">${reasonLabels.get(c.reason)}</span><br>` : ''}<code>${escHtml(c.reason)}</code>`,
    ]);
    $('traceRows').innerHTML = rows.length ?
      rowsTable(['提交刻', '执行刻', '席位', '指令与目标', '原始参数', '结果', '原因'], rows, 'trace-tbl') :
      '<p class="replay-muted">没有匹配的指令记录。</p>';
  };
  const filter = () => {
    const slot = $('traceSlot').value, kind = $('traceKind').value, result = $('traceResult').value;
    const field = $('traceField').value;
    const from = $('traceFrom').value, to = $('traceTo').value;
    const reason = $('traceReason').value.trim().toLowerCase();
    page = 0;
    matches = R.commands.filter((c) =>
      (slot === '' || c.slot === Number(slot)) && (kind === '' || c.kind === Number(kind)) &&
      (result === '' || c.result === Number(result)) && (from === '' || c[field] >= Number(from)) &&
      (to === '' || c[field] <= Number(to)) && c.reason.toLowerCase().includes(reason));
    renderPage();
  };
  const filters = body.querySelector('form');
  filters.addEventListener('submit', (e) => e.preventDefault());
  filters.addEventListener('input', filter);
  $('tracePrev').addEventListener('click', () => { page--; renderPage(); });
  $('traceNext').addEventListener('click', () => { page++; renderPage(); });
  $('traceRows').addEventListener('click', (e) => {
    const button = e.target.closest('[data-tick]');
    if (!button || replayLoading || liveState.active) return;
    closeStatsModal();
    endDraftIntro();
    stopReplayClip(false);
    curTau = clamp(Number(button.dataset.tick), 0, R.n);
    resetStageAudio();
    renderAt(curTau, null, 0.05);
  });
  filter();
}

$('btnStats').addEventListener('click', () => openStatsModal());
$('seriesOverview').addEventListener('click', () => openStatsModal('series'));
$('statsTabs').addEventListener('click', (e) => {
  const button = e.target.closest('[data-view]');
  if (button) openStatsModal(button.dataset.view);
});
$('btnStatsClose').addEventListener('click', closeStatsModal);
$('statsModal').addEventListener('click', (e) => {
  if (e.target === $('statsModal')) closeStatsModal();
});
$('btnRoundEndNext')?.addEventListener('click', (event) => {
  unlockStageAudio(event);
  if (!seriesSession || replayLoading) return;
  const target = roundEndState.nextIndex >= 0 ? roundEndState.nextIndex : seriesSession.index + 1;
  cancelRoundEndAutoNext();
  closeStatsModal();
  if (target >= 0 && target < seriesSession.manifest.rounds.length) {
    openSeriesRound(target);
  }
});
$('btnRoundEndPause')?.addEventListener('click', () => {
  if (!roundEndState.active || !roundEndState.autoNext) return;
  if (!roundEndState.paused) {
    pauseRoundEndAutoNext();
  } else if (seriesSession && $('seriesAutoplay')?.checked) {
    startRoundEndCountdown(Math.max(400, roundEndState.remainingMs || ROUND_END_HOLD_MS));
  }
});
$('btnRoundEndReplay')?.addEventListener('click', (event) => {
  unlockStageAudio(event);
  if (!R || liveState.active || replayLoading) return;
  cancelRoundEndAutoNext();
  closeStatsModal();
  endDraftIntro();
  stopReplayClip(false);
  curTau = 0;
  replayClip.triggered.clear();
  resetStageAudio(0);
  playing = true;
  $('btnPlay').textContent = '⏸ 暂停';
  renderAt(0, null, 0.016);
});
$('seriesAutoplay')?.addEventListener('change', (e) => {
  if (!roundEndState.active) return;
  if (!e.target.checked) {
    clearRoundEndTimers();
    roundEndState.autoNext = false;
    roundEndState.paused = false;
    updateRoundEndBarUI();
  } else if (seriesSession && roundEndState.nextIndex >= 0 && roundEndState.nextIndex < seriesSession.manifest.rounds.length) {
    roundEndState.autoNext = true;
    startRoundEndCountdown(ROUND_END_HOLD_MS);
  }
});

$('btnCustom').addEventListener('click', openCustomModal);
$('btnEmptyCustom').addEventListener('click', openCustomModal);
$('cmCancel').addEventListener('click', () => $('customModal').classList.remove('on'));
$('btnStopLive').addEventListener('click', () => stopLiveMatch(true));

async function enterLiveSession(res, opts = {}) {
  $('customModal').classList.remove('on');
  $('onlineModal')?.classList.remove('on');
  hideMatchEndOverlay();
  cancelRoundEndAutoNext();
  closeStatsModal({ keepScreen: true });
  setScreen('live');
  seriesSession = null;
  renderSeriesBar();
  endDraftIntro();
  stopReplayClip(false);
  lastUiKey = '';
  lastFeedKey = '';
  lastReplayExport = { name: '', text: '' };

  const initText = [
    'HEXARENA-REPLAY 1',
    `MAP_JSON ${JSON.stringify(res.map)}`,
    `TEAM_NAMES ${JSON.stringify(res.teamNames || [])}`,
    ...res.players,
    res.stateLine,
  ].join('\n');
  R = parseReplayText(initText);
  R.steps = opts.steps || res.steps || 3000;

  // 注入自选体素形象（离线单人或在线全员）
  if (Array.isArray(opts.charIds)) {
    for (let p = 0; p < 6; p++) {
      const spec = getCharSpecById(opts.charIds[p]);
      if (spec && R.players[p]) R.players[p].charSpec = spec;
    }
  } else if (res.humanSlot >= 0 && R.players[res.humanSlot]) {
    const spec = getCharSpecById(opts.humanCharId || $('cmChar')?.value);
    if (spec) R.players[res.humanSlot].charSpec = spec;
  }

  camState.inited = false;
  camState.zoom = 1.0;
  camState.zoomTarget = 1.0;
  buildArena(R.map);
  await buildUnits(R.players);
  buildRosterUI();
  curTau = 0;
  resetStageAudio(0);
  playing = false;
  liveState.active = true;
  liveState.over = false;
  liveState.humanSlot = res.humanSlot;
  liveState.evCount = 0;
  liveState.serverTick = 0;
  liveState.lastTickWall = performance.now();
  liveState.keys.clear();
  liveState.mouseX = -1;
  liveState.mouseY = -1;
  liveState.recordReplay = Boolean(opts.recordReplay);
  setHomeSceneClean(false);
  const comfortOn = Boolean(liveState.comfortMode);
  setLiveComfortMode(comfortOn);
  const isSpec = res.humanSlot < 0;
  liveState.camYaw = isSpec ? 0 : liveForwardYaw(res.humanSlot);
  liveState.camPitch = liveState.touchMode ? liveDefaultPitch() : (comfortOn ? LIVE_COMFORT_PITCH : LIVE_DEFAULT_PITCH);
  liveState.touchAimMdeg = isSpec ? 0 : Math.round((((liveState.camYaw * 180) / Math.PI) % 360 + 360) % 360 * 1000);
  liveState.aimDist = livePitchToAimDist(liveState.camPitch);
  liveState.wasAlive = true;
  liveState.pointerLocked = false;
  liveState.lastUnlockWall = 0;
  liveState.aimReady = !isSpec;
  camState.followYaw = liveState.camYaw;
  liveState.lastMoveSent = '';
  liveState.lastAimSent = '';
  liveState.lastAimWall = 0;
  liveState.pcSniperHold = null;
  liveState.pcPendingSniperEarly = null;
  document.body.classList.remove('hide-live-topbar');
  liveState.inputQueue.length = 0;
  liveState.moveDirty = false;
  applyLiveRenderQuality(true);
  openLiveStream();
  $('camSel').value = isSpec ? 'smart_replay' : ('follow' + res.humanSlot);
  updateHeroActionBar(isSpec ? null : R.players[res.humanSlot], isSpec ? null : R.states[0]?.units[res.humanSlot], isSpec);
  mobileCtrl?.resetAll();
  mobileCtrl?.updateHud(isSpec ? null : R.players[res.humanSlot], isSpec ? null : R.states[0]?.units[res.humanSlot], isSpec);
  mobileCtrl?.updateOrientationBanner();
  renderAt(0, null, 0.016);
  if (!isSpec && !liveState.touchMode) {
    updateAimFromCameraCenter();
    if (!comfortOn) requestLivePointerLock();
  } else {
    aimReticle.visible = false;
  }
}

async function launchNextLocalSeriesGame() {
  if (!localSeries?.active || localSeries.launching || liveStarting) return;
  if (localSeries.timer) {
    clearTimeout(localSeries.timer);
    localSeries.timer = null;
  }
  localSeries.launching = true;
  hideMatchEndOverlay();
  closeStatsModal({ keepScreen: true });
  try {
    await startLiveMatch(localSeries);
  } finally {
    if (localSeries) localSeries.launching = false;
  }
}

async function startLiveMatch(existingSeries = null) {
  activeOnlineClient = null;
  $('customModal').classList.remove('on');

  let body;
  if (existingSeries) {
    body = {
      mapId: existingSeries.mapId, teamNames: existingSeries.teamNames.slice(),
      humanSlot: existingSeries.currentHumanSlot,
      humanName: existingSeries.humanName,
      seed: existingSeries.baseSeed + (existingSeries.gameIndex - 1),
      steps: existingSeries.steps,
      loadout: { ...existingSeries.loadout },
      slots: existingSeries.currentSlots.slice(),
      enableBp: existingSeries.enableBp,
      recordReplay: existingSeries.recordReplay,
      seriesInfo: {
        gameIndex: existingSeries.gameIndex,
        bestOf: 3,
        winsX: existingSeries.winsX,
        winsY: existingSeries.winsY,
      },
    };
  } else {
    cancelLocalSeries();
    const rawSeat = parseInt($('cmSeat').value, 10);
    const humanSlot = Number.isNaN(rawSeat) ? 0 : rawSeat;
    const selectedIds = Array.from(document.querySelectorAll('.cmBot'))
      .sort((a, b) => a.dataset.slot - b.dataset.slot)
      .map((s) => s.value || 'baseline');
    const mapId = $('cmMap').value;
    const teamNames = [0, 3].map(start => {
      const ids = selectedIds.slice(start, start + 3);
      if (humanSlot >= start && humanSlot < start + 3) return teamName($('cmTeamName').value);
      return lineupName(ids, loadedRemoteBots);
    });
    const slots = selectedIds.map((id) => {
      if (uploadedCustomBots.has(id)) return uploadedCustomBots.get(id);
      const found = loadedRemoteBots.find((b) => b.id === id);
      return { id, name: found ? memberName(found) : id, module: found?.module };
    });
    const loadout = {
      body: parseInt($('cmBody').value, 10),
      main: parseInt($('cmMain').value, 10),
      sub: parseInt($('cmSub').value, 10),
      move: parseInt($('cmMove').value, 10),
      def: parseInt($('cmDef').value, 10),
      ult: parseInt($('cmUlt').value, 10),
    };
    const steps = parseInt($('cmSteps').value, 10) || 3000;
    const seed = parseInt($('cmSeed').value, 10) || 1;
    const humanName = loadPlayerState().name;
    const enableBp = Boolean($('cmEnableBp')?.checked);
    const recordReplay = Boolean($('cmSaveReplay')?.checked);
    const seriesMode = $('cmSeriesMode')?.value || 'bo1';

    if (seriesMode === 'bo3') {
      localSeries = {
        active: true,
        bestOf: 3,
        gameIndex: 1,
        winsX: 0,
        winsY: 0,
        mapId, teamNames: teamNames.slice(),
        currentHumanSlot: humanSlot,
        humanTeamTag: humanSlot >= 0 ? (humanSlot < 3 ? 'X' : 'Y') : null,
        currentSlots: slots.slice(),
        humanName,
        charId: $('cmChar')?.value || 'auto',
        baseSeed: seed,
        steps,
        loadout: { ...loadout },
        enableBp,
        recordReplay,
        timer: null,
        launching: false,
      };
    }

    body = {
      mapId, teamNames,
      humanSlot,
      humanName,
      seed,
      steps,
      loadout,
      slots,
      enableBp,
      recordReplay,
      seriesInfo: localSeries ? { gameIndex: 1, bestOf: 3, winsX: 0, winsY: 0 } : null,
    };
  }

  let res;
  try {
    const tr = ensureLiveTransport({ enableBp: body.enableBp });
    res = await tr.startMatch(body, {
      onBpVoteStart: (msg) => {
        openBpVote(msg, {
          mySlot: msg.humanSlot,
          isLocal: true,
          onVote: (slot) => tr.sendBpVote(slot),
        });
      },
      onBpSwapStart: (msg) => {
        openBpSwap(msg, {
          mySlot: msg.humanSlot,
          onSwap: (lo) => {
            if (localSeries) localSeries.loadout = { ...lo };
            tr.sendBpSwap(lo);
          },
        });
      },
      onBpDone: () => closeBpModal(),
      onFrame: (payload) => ingestLivePayload(payload, performance.now()),
      onStop: (payload) => {
        closeBpModal();
        if (liveState.active) stopLiveMatch(false, { normal: payload?.normal !== false, result: payload });
      },
      onError: (err) => {
        closeBpModal();
        cancelLocalSeries();
        alert('对战运行中断：' + (err?.message || err));
        if (liveState.active) stopLiveMatch(false, { normal: false });
      },
    });
  } catch (err) {
    closeBpModal();
    cancelLocalSeries();
    alert('启动对战失败：' + (err?.message || err));
    return;
  }
  closeBpModal();
  if (!res || !res.ok) {
    cancelLocalSeries();
    alert('启动失败：' + ((res && res.error) || '未知错误'));
    return;
  }
  res.teamNames = body.teamNames;
  await enterLiveSession(res, {
    steps: body.steps,
    humanCharId: existingSeries?.charId || $('cmChar')?.value,
    recordReplay: body.recordReplay,
  });
}

function pickMobileNearestEnemy(maxDist = Infinity) {
  const st = R?.states?.[R.n];
  const me = st?.units?.[liveState.humanSlot];
  if (!me) return -1;
  const oppTeam = liveState.humanSlot < 3 ? 1 : 0;
  let best = -1, bestD2 = Infinity;
  const maxD2 = Number.isFinite(maxDist) ? maxDist * maxDist : Infinity;
  for (let p = oppTeam * 3; p < oppTeam * 3 + 3; p++) {
    const u = st.units[p];
    if (!u || !u.alive || (u.flags & 32) !== 0) continue;
    const d2 = (u.x - me.x) ** 2 + (u.y - me.y) ** 2;
    if (d2 <= maxD2 && d2 < bestD2) { bestD2 = d2; best = p; }
  }
  return best;
}

function pickMobileNearestAlly(maxDist) {
  const st = R?.states?.[R.n];
  const me = st?.units?.[liveState.humanSlot];
  if (!me) return liveState.humanSlot;
  const myTeam = liveState.humanSlot < 3 ? 0 : 1;
  const maxD2 = maxDist * maxDist;
  let bestInjured = -1, bestInjD2 = Infinity;
  let bestAny = liveState.humanSlot, bestAnyD2 = Infinity;
  for (let p = myTeam * 3; p < myTeam * 3 + 3; p++) {
    const u = st.units[p];
    if (!u || !u.alive) continue;
    const d2 = (u.x - me.x) ** 2 + (u.y - me.y) ** 2;
    if (d2 > maxD2) continue;
    if (p !== liveState.humanSlot && u.hp < u.max_hp && d2 < bestInjD2) {
      bestInjD2 = d2; bestInjured = p;
    }
    if (p !== liveState.humanSlot && d2 < bestAnyD2) {
      bestAnyD2 = d2; bestAny = p;
    }
  }
  if (bestInjured >= 0) return bestInjured;
  if (me.hp < me.max_hp) return liveState.humanSlot;
  return bestAny;
}

function mobileScreenVecToWorldMdeg(sx, sy) {
  const lockYaw = Boolean(mobileCtrl?.getConfig()?.lockCamYaw);
  const yaw = liveState.active && liveState.humanSlot >= 0
    ? (lockYaw ? liveForwardYaw(liveState.humanSlot) : liveState.camYaw)
    : liveState.camYaw;
  const fx = Math.cos(yaw), fz = Math.sin(yaw);
  const rx = -fz, rz = fx;
  const up = -sy, rt = sx;
  const mx = fx * up + rx * rt;
  const my = fz * up + rz * rt;
  let deg = (Math.atan2(my, mx) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  return Math.round(deg * 1000) % 360000;
}

const mobileCtrl = new MobileControlsController({
  isPlayableLive: () => Boolean(liveState.active && liveState.humanSlot >= 0 && R),
  getLiveContext: () => {
    if (!liveState.active || !R || liveState.humanSlot < 0) return null;
    const st = R.states[R.n];
    return { st, pl: R.players[liveState.humanSlot], me: st?.units?.[liveState.humanSlot] };
  },
  screenVecToWorldMdeg: mobileScreenVecToWorldMdeg,
  onMoveChange: () => syncLiveMovement(true),
  onLiveAimUpdate: (mdeg) => {
    liveState.touchAimMdeg = mdeg;
    liveState.aimReady = true;
    syncLiveAim(false);
  },
  getAutoAimMdeg: (spec) => {
    const st = R?.states?.[R.n];
    const me = st?.units?.[liveState.humanSlot];
    if (!me) return liveState.touchAimMdeg || 0;
    if (spec?.key === 'move') {
      const mv = mobileCtrl.getMoveInput();
      if (mv.moving) return mv.moveDir;
    }
    const enemySlot = pickMobileNearestEnemy((spec?.range || 60000) * 1.45);
    if (enemySlot >= 0) {
      const tg = st.units[enemySlot];
      let deg = (Math.atan2(tg.y - me.y, tg.x - me.x) * 180) / Math.PI;
      if (deg < 0) deg += 360;
      return Math.round(deg * 1000) % 360000;
    }
    const mv = mobileCtrl.getMoveInput();
    if (mv.moving) return mv.moveDir;
    return ((me.dir % 360000) + 360000) % 360000;
  },
  pickNearestValidTarget: (spec) => {
    if (spec.gesture === 'enemy') return pickMobileNearestEnemy(spec.maxDist);
    return pickMobileNearestAlly(spec.maxDist);
  },
  getTargetCandidates: (spec) => {
    const st = R?.states?.[R.n];
    if (!st || liveState.humanSlot < 0) return [];
    const cfg = { mode: spec.gesture, maxDist: spec.maxDist };
    return getTargetCandidateSlots(cfg).map((slot) => {
      const u = st.units[slot];
      const pl = R.players[slot];
      const info = getUnitTargetStatus(st, cfg, slot);
      const hpPct = u && u.alive ? Math.round((Math.max(0, u.hp) / Math.max(1, u.max_hp)) * 100) : 0;
      return {
        slot,
        ok: info.ok,
        reason: info.reason,
        distText: info.reason,
        hpPct,
        tag: `${slot < 3 ? 'A' : 'B'}${(slot % 3) + 1}`,
        shortName: (pl?.name || '').slice(0, 6) || `P${slot + 1}`,
        portraitUrl: pl?.portraitUrl || '',
      };
    });
  },
  onCastInstant: (spec) => {
    sendLiveInput({ kind: spec.kind, arg0: 0, arg1: 0, arg2: 0 });
  },
  onCastDirectional: (spec, mdeg, opts = {}) => {
    liveState.touchAimMdeg = mdeg;
    liveState.aimReady = true;
    const pl = R?.players?.[liveState.humanSlot];
    const me = R?.states?.[R.n]?.units?.[liveState.humanSlot];
    let early = 0;
    if (opts.forceEarly !== undefined) {
      early = opts.forceEarly ? 1 : 0;
    } else {
      if (spec.kind === 2 && pl?.main === 1 && me && (me.windup_kind === 3 || me.windup_kind === 9 || (me.flags & 8192) !== 0)) early = 1;
      if (spec.kind === 3 && pl?.sub === 1 && me && me.windup_kind === 4) early = 1;
    }
    sendLiveInput({ kind: spec.kind, arg0: mdeg, arg1: early, arg2: 0 });
  },
  onCancelSniper: () => {
    const me = R?.states?.[R.n]?.units?.[liveState.humanSlot];
    if (!me) return;
    // 提交常规移动指令（非狙击非空行动）即可触发规则内的主动取消狙击并返还冷却
    sendLiveInput({ kind: 1, arg0: ((me.dir || 0) % 360000 + 360000) % 360000, arg1: 1000, arg2: 0 });
  },
  onCastGround: (spec, mdeg, distUnits) => {
    const me = R?.states?.[R.n]?.units?.[liveState.humanSlot];
    if (!me) return;
    const rad = mdegToRad(mdeg);
    const x = me.x + Math.round(Math.cos(rad) * distUnits);
    const y = me.y + Math.round(Math.sin(rad) * distUnits);
    liveState.touchAimMdeg = mdeg;
    sendLiveInput({ kind: spec.kind, arg0: x, arg1: y, arg2: 0 });
  },
  onCastGroundAuto: (spec) => {
    const st = R?.states?.[R.n];
    const me = st?.units?.[liveState.humanSlot];
    if (!me) return;
    const enemySlot = pickMobileNearestEnemy(spec.maxDist);
    if (enemySlot >= 0) {
      const tg = st.units[enemySlot];
      sendLiveInput({ kind: spec.kind, arg0: tg.x, arg1: tg.y, arg2: 0 });
      return;
    }
    const rad = mdegToRad(liveState.touchAimMdeg || me.dir || 0);
    const dist = Math.min(20000, spec.maxDist);
    sendLiveInput({ kind: spec.kind, arg0: me.x + Math.round(Math.cos(rad) * dist), arg1: me.y + Math.round(Math.sin(rad) * dist), arg2: 0 });
  },
  onCastTargeted: (spec, targetSlot) => {
    sendLiveInput({ kind: spec.kind, arg0: targetSlot, arg1: 0, arg2: 0 });
  },
  onToggleRoster: () => toggleInGameRoster(),
  onOpenSettings: () => $('btnInGameSettings')?.click(),
  onStopMatch: () => {
    if (liveState.active) stopLiveMatch(true);
  },
  onRotateCam: (dYaw, dPitch) => {
    if (!liveState.active || !liveState.touchMode) return;
    if (dYaw) {
      liveState.camYaw += dYaw;
      camState.followYaw = liveState.camYaw;
      if (mobileCtrl.getMoveInput().moving) syncLiveMovement(false);
    }
    if (dPitch) {
      liveState.camPitch = clamp(liveState.camPitch + dPitch, LIVE_MIN_PITCH, 1.18);
    }
  },
  onMobileCfgChanged: () => {
    if (liveState.active && liveState.touchMode) {
      liveState.camPitch = liveDefaultPitch();
      if (mobileCtrl?.getConfig()?.lockCamYaw && liveState.humanSlot >= 0) {
        liveState.camYaw = liveForwardYaw(liveState.humanSlot);
      }
    }
  },
});

function applyDeviceAndPerfModes() {
  const isTouch = resolveTouchMode(liveState.inputModePref);
  const isLowPerf = resolveLowPerfMode(liveState.perfModePref);
  const isMobileUi = detectMobileDevice() || isTouch || Math.min(window.innerWidth, window.innerHeight) <= 720;
  liveState.touchMode = isTouch;
  liveState.lowPerfMode = isLowPerf;
  document.body.classList.toggle('is-mobile', isMobileUi);
  document.body.classList.toggle('touch-controls', isTouch);
  mobileCtrl.setEnabled(isTouch);
  if (isTouch) {
    if (document.pointerLockElement === canvas) {
      try { document.exitPointerLock?.(); } catch (_) {}
    }
    aimReticle.visible = false;
    if (liveState.active && liveState.humanSlot >= 0) {
      const mCfg = mobileCtrl?.getConfig();
      if (mCfg?.lockCamYaw) liveState.camYaw = liveForwardYaw(liveState.humanSlot);
      if (mCfg?.lockCamPitch) liveState.camPitch = liveDefaultPitch();
      const st = R?.states?.[R.n];
      mobileCtrl.updateHud(R?.players?.[liveState.humanSlot], st?.units?.[liveState.humanSlot], false);
    }
  }
  applyLiveRenderQuality(liveState.active);
}
applyDeviceAndPerfModes();
$('mobileHud')?.addEventListener('pointerdown', unlockStageAudio, { passive: true });
window.addEventListener('resize', () => applyDeviceAndPerfModes());

initGameUI({
  setComfortMode: (on) => setLiveComfortMode(on),
  getComfortMode: () => Boolean(liveState.comfortMode),
  setTargetHudEnabled: (on) => setLiveTargetHudEnabled(on),
  getTargetHudEnabled: () => Boolean(liveState.targetHudEnabled),
  getPcSniperMode: () => liveState.pcSniperMode,
  setPcSniperMode: (mode) => setPcSniperMode(mode),
  toggleFullscreen: () => toggleMobileFullscreen(),
  isFullscreenActive: () => isFullscreenActive(),
  getInputModePref: () => liveState.inputModePref,
  setInputModePref: (mode) => {
    liveState.inputModePref = saveInputModePref(mode);
    applyDeviceAndPerfModes();
  },
  getPerfModePref: () => liveState.perfModePref,
  setPerfModePref: (mode) => {
    liveState.perfModePref = savePerfModePref(mode);
    applyDeviceAndPerfModes();
  },
  getMobileCfg: () => mobileCtrl.getConfig(),
  setMobileCfg: (patch) => {
    const next = saveMobileCfg(patch);
    mobileCtrl.applyConfig(next);
    if (liveState.active && liveState.touchMode) {
      if (patch && ('camPreset' in patch || next.lockCamPitch)) liveState.camPitch = liveDefaultPitch();
      if (next.lockCamYaw && liveState.humanSlot >= 0) {
        liveState.camYaw = liveForwardYaw(liveState.humanSlot);
      }
    }
    return next;
  },
  resetMobileCfg: () => {
    const next = saveMobileCfg({ ...DEFAULT_MOBILE_CFG });
    mobileCtrl.applyConfig(next);
    if (liveState.active && liveState.touchMode) {
      liveState.camPitch = liveDefaultPitch();
      if (liveState.humanSlot >= 0) liveState.camYaw = liveForwardYaw(liveState.humanSlot);
    }
    return next;
  },
  openMobileLayoutEditor: (onSaved) => {
    $('settingsModal')?.classList.remove('on');
    mobileCtrl.openLayoutEditor((next) => {
      if (liveState.active && liveState.touchMode) liveState.camPitch = liveDefaultPitch();
      onSaved?.(next);
    });
  },
  requestMobileFullscreen: () => {
    if (liveState.touchMode) requestMobileFullscreen(false);
  },
  isLivePlaying: () => Boolean(liveState.active),
  stopLiveMatch: (notify) => stopLiveMatch(notify),
  onRegisterLocalBot: (entry) => {
    if (entry?.id) uploadedCustomBots.set(entry.id, entry);
  },
  returnToHome: () => {
    cancelLocalSeries();
    closeBpModal();
    closeStatsModal({ keepScreen: true });
    hideMatchEndOverlay();
    if (liveState.active) stopLiveMatch(false, { normal: false });
    playing = false;
    resetStageAudio();
    setScreen('home');
    $('empty').style.display = 'flex';
  },
  rematch: () => {
    closeStatsModal({ keepScreen: true });
    if (activeOnlineClient) {
      $('onlineModal')?.classList.add('on');
    } else {
      startLiveMatch();
    }
  },
  enterReplayMode: () => {
    if (!lastReplayExport.text) return;
    cancelLocalSeries();
    closeStatsModal({ keepScreen: true });
    setScreen('replay');
    curTau = 0;
    renderAt(0, null, 0.016);
  },
  downloadLastReplay: () => {
    if (lastReplayExport.text) downloadReplayFile(lastReplayExport.name, lastReplayExport.text);
  },
  connectOnlineLobby: async (url, handlers) => {
    const cli = new OnlineRoomClient(url, handlers);
    await cli.connect();
    return cli;
  },
  onOnlineMatchStarted: async (cli, startInfo) => {
    cancelLocalSeries();
    activeOnlineClient = cli;
    cli.attachMatchCallbacks({
      onFrame: (payload) => ingestLivePayload(payload, performance.now()),
    });
    await enterLiveSession(startInfo, {
      steps: startInfo.steps || 3000,
      charIds: startInfo.charIds,
    });
  },
  onSessionReplaced: () => {
    cancelLocalSeries();
    activeOnlineClient = null;
    if (liveState.active) {
      liveState.active = false;
      resetStageAudio();
      liveState.streamOk = false;
      liveState.keys.clear();
      liveState.inputQueue.length = 0;
      liveState.moveDirty = false;
      liveState.pointerLocked = false;
      liveState.aimReady = false;
      if (document.pointerLockElement === canvas) {
        try { document.exitPointerLock?.(); } catch (_) {}
      }
      cancelTargetPreview();
      aimReticle.visible = false;
      $('liveHud')?.classList.remove('on');
      applyLiveRenderQuality(false);
    }
    closeStatsModal({ keepScreen: true });
    hideMatchEndOverlay();
    playing = false;
    setScreen('home');
  },
  onOnlineMatchOver: (payload) => {
    if (payload?.replayText) {
      lastReplayExport = { name: payload.replayName || 'online-live.txt', text: payload.replayText };
    } else {
      lastReplayExport = { name: '', text: '' };
    }
    if (payload?.statLines?.length && R) {
      const parsed = parseStatLines(payload.statLines);
      if (parsed) R.stats = parsed;
      const parsedTeam = parseTeamStatLines(payload.statLines);
      if (parsedTeam) R.teamStats = parsedTeam;
      for (const ln of payload.statLines) readReplayDetail(ln, R);
    }
    if (liveState.active) stopLiveMatch(false);
    if (R && !document.body.classList.contains('render-mode')) {
      const sA = payload?.scoreA ?? 0, sB = payload?.scoreB ?? 0;
      const hs = liveState.humanSlot;
      let title = `对局结束 · 蓝 ${sA} : ${sB} 红`;
      if (hs >= 0) {
        const myWin = (hs < 3 && sA > sB) || (hs >= 3 && sB > sA);
        const draw = sA === sB;
        title = draw ? `势均力敌 · 平局 (${sA} : ${sB})` : (myWin ? `🏆 胜利！(${sA} : ${sB})` : `战败 (${sA} : ${sB})`);
      }
      const isBo3Gap = Boolean(payload?.series && !payload.series.seriesOver);
      const parts = [];
      if (payload?.ratingDelta) {
        const d = payload.ratingDelta;
        parts.push(`${d.mode === 'pve' ? '人机' : '真人'} ELO ${d.after} (${d.delta >= 0 ? '+' : ''}${d.delta})`);
      }
      if (isBo3Gap) {
        parts.push(`BO3 比分 ${payload.series.winsX}:${payload.series.winsY} · 统计界面最多停留 ${Math.ceil((payload.series.nextGameInMs || 10000) / 1000)} 秒后换边开下一局（全员点击立刻开始）`);
      } else {
        parts.push(lastReplayExport.text
          ? '本局已结束，可返回房间继续、下载回放或离开房间返回主界面'
          : '本局已结束，可返回房间继续、查看战绩或离开房间返回主界面');
      }
      showMatchEndOverlay({
        title,
        subtitle: parts.join(' · '),
        hasReplayText: Boolean(lastReplayExport.text),
        showReturnRoom: !isBo3Gap && Boolean(activeOnlineClient),
        hideRematch: !isBo3Gap,
        bo3Intermission: isBo3Gap ? {
          nextGameInMs: payload.series.nextGameInMs || 10000,
          readyCount: payload.series.readyCount || 0,
          totalHumans: payload.series.totalHumans || 1,
          onReadyNext: () => activeOnlineClient?.sendSeriesNextReady(),
        } : null,
      });
      if (isBo3Gap || $('statsModal')?.classList.contains('on')) openStatsModal();
    }
  },
});

$('cmStart').addEventListener('click', async (event) => {
  if (replayLoading || liveStarting) return;
  unlockStageAudio(event);
  if (liveState.touchMode) requestMobileFullscreen(false);
  liveStarting = true;
  $('cmStart').disabled = true;
  try {
    await startLiveMatch();
  } finally {
    liveStarting = false;
    $('cmStart').disabled = false;
  }
});

const seriesBarState = { collapsed: false, pos: null };

function clampSeriesPos(el, left, top) {
  const maxL = Math.max(8, window.innerWidth - (el.offsetWidth || 240) - 8);
  const maxT = Math.max(8, window.innerHeight - (el.offsetHeight || 64) - 8);
  return { left: clamp(left, 8, maxL), top: clamp(top, 8, maxT) };
}

function applySeriesPos(el) {
  if (!seriesBarState.pos) {
    el.style.left = '';
    el.style.top = '';
    el.style.transform = '';
    return;
  }
  const p = clampSeriesPos(el, seriesBarState.pos.left, seriesBarState.pos.top);
  seriesBarState.pos = p;
  el.style.left = `${p.left}px`;
  el.style.top = `${p.top}px`;
  el.style.transform = 'none';
}

function renderSeriesBar() {
  const bar = $('seriesBar');
  const showBtn = $('seriesShow');
  $('statsTabs').querySelector('[data-view="series"]').hidden = !seriesSession;
  if (!seriesSession) {
    bar.hidden = true;
    showBtn.hidden = true;
    seriesBarState.collapsed = false;
    return;
  }
  const { manifest, index } = seriesSession;
  const round = manifest.rounds[index];
  const [a, b] = seriesSides(round);
  $('seriesScore').textContent = `系列赛 · 初始 A/B 累计 ${scoreText(seriesRunningScore(manifest.rounds, index))}（截至第 ${index + 1} 局） · 总分 ${scoreText(manifest.score)}`;
  $('seriesSides').textContent = `第 ${index + 1} / ${manifest.n_games} 局 · ${round.sides_swapped ? '换边' : '原边'} · 当局 A → 初始 ${a} · 当局 B → 初始 ${b}`;
  $('seriesSides').title = manifest.teams.map((team, i) => `初始 ${'AB'[i]} ${team.members.join(' / ')}`).join(' · ');
  const selector = $('seriesRound');
  selector.replaceChildren(...manifest.rounds.map((rd) => new Option(`第 ${rd.round_idx + 1} 局 · 种子 ${rd.seed}`, rd.round_idx)));
  selector.value = String(index);
  selector.disabled = replayLoading;
  $('seriesPrev').disabled = replayLoading || index === 0;
  $('seriesNext').disabled = replayLoading || index + 1 >= manifest.rounds.length;
  showBtn.textContent = `🏆 系列赛 (${index + 1}/${manifest.n_games})`;
  bar.hidden = seriesBarState.collapsed;
  showBtn.hidden = !seriesBarState.collapsed;
  applySeriesPos(seriesBarState.collapsed ? showBtn : bar);
}

$('seriesHide')?.addEventListener('click', () => {
  seriesBarState.collapsed = true;
  renderSeriesBar();
});
$('seriesShow')?.addEventListener('click', () => {
  seriesBarState.collapsed = false;
  renderSeriesBar();
});
(() => {
  const bar = $('seriesBar');
  let drag = null;
  bar?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, select, input, label, option')) return;
    const rect = bar.getBoundingClientRect();
    drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    bar.classList.add('dragging');
    bar.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  bar?.addEventListener('pointermove', (e) => {
    if (!drag) return;
    seriesBarState.pos = clampSeriesPos(bar, e.clientX - drag.dx, e.clientY - drag.dy);
    applySeriesPos(bar);
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    bar.classList.remove('dragging');
  };
  bar?.addEventListener('pointerup', endDrag);
  bar?.addEventListener('pointercancel', endDrag);
  window.addEventListener('resize', () => {
    if (seriesSession && seriesBarState.pos) applySeriesPos(seriesBarState.collapsed ? $('seriesShow') : bar);
  });
})();

let noticeTimer;
async function withReplayLoad(load) {
  if (replayLoading || liveState.active || liveStarting) return;
  replayLoading = true;
  audioSeekPointer = null;
  resetStageAudio();
  $('cmStart').disabled = true;
  $('replaySel').disabled = true;
  $('seek').disabled = true;
  $('replayNotice').hidden = true;
  clearTimeout(noticeTimer);
  renderSeriesBar();
  try {
    await load();
  } catch (err) {
    $('replayNotice').textContent = `回放加载失败 · ${err.message}`;
    $('replayNotice').hidden = false;
    noticeTimer = setTimeout(() => { $('replayNotice').hidden = true; }, 8000);
  } finally {
    replayLoading = false;
    $('cmStart').disabled = false;
    $('replaySel').disabled = false;
    $('seek').disabled = false;
    renderSeriesBar();
  }
}

async function fetchReplay(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${decodeURIComponent(new URL(url, location.href).pathname)} · HTTP ${response.status}`);
  return response.text();
}

function installReplay(text, readRound) {
  if (!text.trimStart().startsWith('{')) {
    return loadReplayText(text).then(() => { seriesSession = null; });
  }
  const manifest = parseSeriesManifest(text);
  const round = manifest.rounds[0];
  return readRound(round.replay_file).then(async (replay) => {
    await loadReplayText(replay, true, round);
    seriesBarState.collapsed = false;
    seriesSession = { manifest, readRound, index: 0 };
  });
}

function openSeriesRound(index) {
  cancelRoundEndAutoNext();
  if (!seriesSession || index === seriesSession.index || !seriesSession.manifest.rounds[index]) return;
  withReplayLoad(async () => {
    const round = seriesSession.manifest.rounds[index];
    await loadReplayText(await seriesSession.readRound(round.replay_file), true, round);
    seriesSession.index = index;
  });
}

function openReplayUrl(url) {
  return withReplayLoad(async () => {
    const base = new URL(url, location.href);
    await installReplay(await fetchReplay(base), (name) => fetchReplay(new URL(name, base)));
  });
}

function openFiles(list) {
  const files = Array.from(list);
  if (!files.length) return;
  withReplayLoad(async () => {
    const manifests = files.filter((file) => /\.json$/i.test(file.name));
    if (manifests.length > 1) throw new Error('请每次选择一份系列赛清单及其小局回放');
    const readRound = (name) => {
      const file = files.find((item) => item.name === name);
      if (!file) throw new Error(`缺少 ${name}，请选择或拖入清单与同目录的全部小局回放`);
      return file.text();
    };
    const source = manifests[0] ?? files[0];
    const text = await source.text();
    if (manifests.length) {
      const manifest = parseSeriesManifest(text);
      const missing = manifest.rounds.find((round) => !files.some((file) => file.name === round.replay_file));
      if (missing) throw new Error(`缺少 ${missing.replay_file}，请选择或拖入清单与同目录的全部小局回放`);
    }
    await installReplay(text, readRound);
    $('replaySel').value = '';
  });
}
$('btnOpen').addEventListener('click', () => $('fileInput').click());
$('btnEmptyOpen').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (e) => {
  openFiles(e.target.files);
  e.target.value = '';
});
$('seriesRound').addEventListener('change', (e) => openSeriesRound(Number(e.target.value)));
$('seriesPrev').addEventListener('click', () => openSeriesRound(seriesSession.index - 1));
$('seriesNext').addEventListener('click', () => openSeriesRound(seriesSession.index + 1));
window.addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('on'); });
window.addEventListener('dragleave', () => $('drop').classList.remove('on'));
window.addEventListener('drop', (e) => {
  e.preventDefault(); $('drop').classList.remove('on');
  openFiles(e.dataTransfer.files);
});

async function initServerMode() {
  const qs = new URLSearchParams(window.location.search);
  if (qs.get('render') === '1') {
    document.body.classList.add('render-mode');
    resize(window.innerWidth || 1920, window.innerHeight || 1080);
    return;
  }
  const src = qs.get('src');
  const info = await refreshReplayList();
  const sel = $('replaySel');
  sel.addEventListener('change', () => {
    if (!sel.value || liveState.active) return;
    openReplayUrl(sel.value);
  });
  if (info && info.replays && info.replays.length > 0) {
    const b = $('btnEmptyLatest');
    b.style.display = 'inline-block';
    b.onclick = async () => {
      const url = replayUrl(info.replays[0].name);
      sel.value = url;
      await openReplayUrl(url);
    };
  }
  if (src) {
    sel.value = new URL(src, location.href).pathname;
    await openReplayUrl(src);
  }
}
initServerMode();

let demoHideUnitHud = false;
let delayGhostState = null;

function clearDelayGhosts() {
  if (!delayGhostState) return;
  try { scene.remove(delayGhostState.root); } catch {}
  delayGhostState = null;
}

function ensureDelayGhosts(slot) {
  if (delayGhostState && delayGhostState.slot === slot && delayGhostState.replayRef === R) {
    return delayGhostState;
  }
  clearDelayGhosts();
  if (!R || !unitObjs[slot]) return null;
  const uo = unitObjs[slot];
  const root = new THREE.Group();
  const colors = [0x38bdf8, 0x7dd3fc, 0xfacc15];
  const opacities = [0.38, 0.50, 0.68];
  const ghosts = [];
  for (let i = 0; i < 3; i++) {
    const g = new THREE.Group();
    const clone = uo.voxHolder.clone(true);
    const holoMat = new THREE.MeshBasicMaterial({
      color: colors[i],
      transparent: true,
      opacity: opacities[i],
      depthWrite: false,
    });
    clone.traverse((obj) => {
      if (obj.isMesh) {
        obj.material = holoMat;
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });
    g.add(clone);
    const ringR = Math.max(0.18, uo.rad * (i === 2 ? 1.18 : 0.96));
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(ringR - 0.055, ringR, 36),
      new THREE.MeshBasicMaterial({
        color: colors[i],
        transparent: true,
        opacity: i === 2 ? 0.95 : 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06 + i * 0.008;
    g.add(ring);
    if (i === 2) {
      const fill = new THREE.Mesh(
        new THREE.CircleGeometry(ringR - 0.055, 36),
        new THREE.MeshBasicMaterial({
          color: 0xfacc15,
          transparent: true,
          opacity: 0.22,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      fill.rotation.x = -Math.PI / 2;
      fill.position.y = 0.055;
      g.add(fill);
    }
    root.add(g);
    ghosts.push(g);
  }
  const trailPts = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const trailGeo = new THREE.BufferGeometry().setFromPoints(trailPts);
  const trailMat = new THREE.LineBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.92 });
  const trailLine = new THREE.Line(trailGeo, trailMat);
  root.add(trailLine);

  const curRingR = Math.max(0.20, uo.rad * 1.16);
  const curRing = new THREE.Mesh(
    new THREE.RingGeometry(curRingR - 0.05, curRingR, 36),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false })
  );
  curRing.rotation.x = -Math.PI / 2;
  curRing.position.y = 0.07;
  root.add(curRing);

  scene.add(root);
  delayGhostState = { slot, replayRef: R, root, ghosts, trailGeo, curRing };
  return delayGhostState;
}

function updateDelayGhosts(slot, tauVal, stepScale = 1.0) {
  if (slot == null || slot < 0 || !R) {
    if (delayGhostState) delayGhostState.root.visible = false;
    return;
  }
  const ds = ensureDelayGhosts(slot);
  if (!ds) return;
  const st0 = interpState(tauVal);
  const u0 = st0?.units?.[slot];
  if (!u0 || !u0.alive) {
    ds.root.visible = false;
    return;
  }
  ds.root.visible = true;
  const x0 = wx(u0.x), z0 = wz(u0.y);
  ds.curRing.position.set(x0, 0.07, z0);
  const posAttr = ds.trailGeo.attributes.position;
  posAttr.setXYZ(0, x0, 0.14, z0);
  for (let i = 0; i < 3; i++) {
    const tk = clamp(tauVal + (i + 1) * stepScale, 0, R.n);
    const stk = interpState(tk);
    const uk = stk?.units?.[slot];
    const g = ds.ghosts[i];
    if (!uk || !uk.alive) {
      g.visible = false;
      posAttr.setXYZ(i + 1, x0, 0.14, z0);
    } else {
      const gx = wx(uk.x), gz = wz(uk.y);
      g.visible = true;
      g.position.set(gx, 0, gz);
      g.rotation.y = -mdegToRad(uk.dir);
      posAttr.setXYZ(i + 1, gx, 0.14, gz);
    }
  }
  posAttr.needsUpdate = true;
}

window.setup = async (data) => {
  clearDelayGhosts();
  demoHideUnitHud = false;
  document.body.classList.add('render-mode');
  resize(window.innerWidth || 1920, window.innerHeight || 1080);
  await loadReplayText(data.replayText, false);
  return R.highlights;
};

window.prepareOfflineDraft = async () => {
  if (!R || !R.initLoadouts || R.initLoadouts.length < 6) {
    return { hasDraft: false, hasSwap: false, defaultDur: 0 };
  }
  const base = R.initLoadouts;
  if (Array.from({ length: 6 }, (_, i) => base[i]).some((lo) => !lo)) {
    return { hasDraft: false, hasSwap: false, defaultDur: 0 };
  }
  const drafts = [0, 1].map((team) => ({
    slot: R.draftDetails?.[team]?.swappedSlot ?? R.draftSwap?.[team] ?? -1,
    ruling: R.draftDetails?.[team]?.adjudication,
    candidates: R.draftDetails?.[team]?.candidates ?? [],
  }));
  const hasSwap = drafts.some((d) => d.slot >= 0);
  // 离线渲染模式下 loadReplayText 会跳过头像预渲染，这里为 6 位选手补齐 3D 体素立绘
  for (let p = 0; p < 6; p++) {
    const pl = R.players[p];
    if (pl && !pl.portraitUrl) {
      try {
        pl.portraitUrl = await renderCharPortrait(pl.charSpec || pickCharSpec(pl.name), pl.body, pl.team);
      } catch {}
    }
  }
  for (const d of drafts) {
    if (d.slot >= 0 && d.slot < 6 && base[d.slot][0] !== R.players[d.slot].body) {
      const pl = R.players[d.slot];
      try {
        pl.initPortraitUrl = await renderCharPortrait(pl.charSpec || pickCharSpec(pl.name), base[d.slot][0], pl.team);
      } catch {}
    }
  }
  return { hasDraft: true, hasSwap, defaultDur: hasSwap ? 4.0 : 2.0 };
};

window.renderOfflineAudio = async ({ frames, fps = 60, sps = 20, sampleRate = 44100 } = {}) => {
  if (!R || !frames || !frames.length) return '';
  const durationSec = frames.length / fps;
  stageAudio.beginOffline(durationSec, sampleRate);
  let lastTick = -999;
  let lastReplay = false;
  const rate = sps / 20;
  for (let i = 0; i < frames.length; i++) {
    const fr = frames[i];
    if (fr.showStats || fr.draft) {
      if (lastTick !== -999) {
        stageAudio.offlineTime = i / fps;
        stageAudio.stopLoops();
        lastTick = -999;
      }
      continue;
    }
    const tick = clamp(Math.floor(fr.t), 0, R.n);
    const isRep = Boolean(fr.replay);
    stageAudio.offlineTime = i / fps;
    if (isRep !== lastReplay || tick < lastTick || tick - lastTick > 8) {
      stageAudio.flush();
      lastTick = tick - 1;
      lastReplay = isRep;
    }
    if (tick > lastTick) {
      const current = getNearestState(tick);
      const mode = $('camSel')?.value || 'smart';
      const slot = isRep && fr.povSlot != null ? fr.povSlot :
        (!isRep && mode.startsWith('follow') ? Number(mode.slice(6)) : null);
      const focus = slot != null ? current.units[slot] : null;
      const listener = {
        x: focus ? wx(focus.x) : 0,
        z: focus ? wz(focus.y) : 0,
        slot,
        team: slot != null ? R.players[slot]?.team : undefined,
        rightX: 1,
        rightZ: 0,
      };
      for (let t = Math.max(lastTick + 1, tick - 7); t <= tick; t++) {
        playFrameAudio(t, listener);
      }
      const wanted = new Map();
      if (rate < 4) {
        for (const [p, unit] of current.units.entries()) {
          if (!unit.alive) continue;
          const name = unit.laser_t > 0 ? 'laserHum' : unit.windup_t > 0 && SUSTAINED_WINDUPS[unit.windup_kind];
          if (name) {
            let source = audioPoint(unit, p);
            if (unit.windup_kind === 7 || unit.windup_kind === 8) {
              const target = unit.windup_arg0;
              if (current.units[target]) source = audioPoint(current.units[target], target);
            }
            wanted.set(p, { name, source });
          }
        }
      }
      stageAudio.updateLoops(wanted, listener);
      lastTick = tick;
    }
  }
  return await stageAudio.finishOfflineWav();
};

window.renderFrame = (f) => {
  if (f.draft && R && R.initLoadouts && R.initLoadouts.length >= 6) {
    const base = R.initLoadouts;
    const drafts = [0, 1].map((team) => ({
      slot: R.draftDetails?.[team]?.swappedSlot ?? R.draftSwap?.[team] ?? -1,
      ruling: R.draftDetails?.[team]?.adjudication,
      candidates: R.draftDetails?.[team]?.candidates ?? [],
    }));
    const hasSwap = drafts.some((d) => d.slot >= 0);
    const totalDur = Math.max(0.5, Number(f.draft.totalDur || (hasSwap ? 4.0 : 2.0)));
    const elapsed = clamp(Number(f.draft.elapsed || 0), 0, totalDur);
    const frac = elapsed / totalDur;
    let phase = 'init';
    let reveal = false;
    if (hasSwap) {
      if (frac >= 0.75) {
        phase = 'final';
        reveal = true;
      } else if (frac >= 0.25) {
        phase = 'swap';
        reveal = true;
      }
    }
    const needRerender = !draftIntro || draftIntro.phase !== phase || draftIntro.reveal !== reveal;
    draftIntro = { elapsed, phase, reveal, base, drafts, hasSwap, totalDur };
    if (needRerender) {
      renderDraftIntro();
    } else {
      const fill = $('draftProgressFill');
      if (fill) fill.style.width = `${clamp((100 * elapsed) / totalDur, 0, 100).toFixed(1)}%`;
    }
    $('draftIntro').hidden = false;
  } else if (draftIntro || ($('draftIntro') && !$('draftIntro').hidden)) {
    endDraftIntro();
  }
  if (f.replay) {
    const cs = f.clipStart ?? Math.max(0, f.t - 60);
    const ce = f.clipEnd ?? Math.min(R.n, f.t + 20);
    const key = `${cs}_${ce}_${f.povSlot}`;
    if (offlineReplay.key !== key || !offlineReplay.meta) {
      offlineReplay.key = key;
      offlineReplay.meta = { ...analyzeReplayClip(cs, ce), povSlot: f.povSlot };
    }
    offlineReplay.active = true;
    $('replayBadge').textContent = formatReplayBadge(offlineReplay.meta);
    $('replayBadge').classList.add('on');
  } else {
    offlineReplay.active = false;
    $('replayBadge').textContent = '↺ 精彩回放 · 0.5×';
    $('replayBadge').classList.remove('on');
  }
  camState.zoomTarget = 1.0;
  demoHideUnitHud = Boolean(f.hideUnitHud);
  if (f.delayGhosts && f.delayGhosts.slot != null) {
    updateDelayGhosts(f.delayGhosts.slot, f.t, f.delayGhosts.stepScale || 1.0);
  } else if (delayGhostState) {
    delayGhostState.root.visible = false;
  }
  renderAt(f.t, f.cam || null, f.dtReal || (1 / 60));
  const showEndStats = f.showStats !== false && (
    Boolean(f.endStats) || f.showStats === true || (!f.replay && R && f.t >= R.n)
  );
  if (showEndStats) {
    openStatsModal('basic', { fromRoundEnd: true, renderOverride: f.endStats || {} });
  } else if ($('statsModal')?.classList.contains('on')) {
    closeStatsModal();
  }
  return true;
};
window.__hexStageDebug = {
  resolveCharacterSpec,
  BUILTIN_CHARACTER_MAP,
  getState: () => ({
    playing,
    curTau,
    maxTau: R?.n ?? -1,
    statsOpen: $('statsModal')?.classList.contains('on') || false,
    roundEndBarVisible: !$('roundEndBar')?.hidden,
    roundEnd: {
      active: roundEndState.active,
      autoNext: roundEndState.autoNext,
      paused: roundEndState.paused,
      nextIndex: roundEndState.nextIndex,
      remainingMs: roundEndState.remainingMs,
      hasTimer: Boolean(roundEndState.timer),
      hasRaf: Boolean(roundEndState.raf),
    },
    seriesIndex: seriesSession?.index ?? -1,
    players: (R?.players || []).map((pl) => ({
      idx: pl.idx,
      name: pl.name,
      charId: pl.charSpec?.id || null,
      charKind: pl.charSpec?.kind || null,
      charTarget: pl.charSpec?.url || pl.charSpec?.proceduralId || null,
    })),
  }),
};
window.__hexDemo = {
  project: (x, y, z) => {
    const v = new THREE.Vector3(x, y, z);
    v.project(camera);
    const w = window.innerWidth || 1280;
    const h = window.innerHeight || 720;
    return {
      x: (v.x * 0.5 + 0.5) * w,
      y: (-v.y * 0.5 + 0.5) * h,
      visible: v.z >= -1 && v.z <= 1,
    };
  },
  getUnit: (slot, tauVal) => {
    if (!R || !unitObjs[slot]) return null;
    const st = interpState(clamp(tauVal, 0, R.n));
    const u = st?.units?.[slot];
    const pl = R.players?.[slot];
    if (!u || !pl) return null;
    return {
      x: wx(u.x), z: wz(u.y), dir: u.dir, alive: Boolean(u.alive),
      hp: u.hp, max_hp: u.max_hp, shield: u.shield, sp: u.sp,
      flags: u.flags, windup_kind: u.windup_kind, windup_t: u.windup_t,
      recovery_t: u.recovery_t, rad: unitObjs[slot].rad, topY: unitObjs[slot].voxTopY,
      body: pl.body, name: pl.name, team: pl.team,
    };
  },
};
window.stageReady = true;
