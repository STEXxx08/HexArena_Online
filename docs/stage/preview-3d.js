// preview-3d.js —— 共享轻量 3D 渲染器：实时配装小人预览 + 21 项高还原交互式 3D 技能与玩法演武场
// 单例 WebGLRenderer 懒加载，弹窗关闭自动暂停 rAF（局内零开销），复用主引擎真实体素角色、武器、木箱与弹道建模。

export const TUTORIAL_DEMO_GROUPS = [
  { id: 'weapon', label: '武器与小技能' },
  { id: 'utility', label: '位移与防御' },
  { id: 'ult', label: '四大招' },
  { id: 'mode', label: '三大玩法模式' },
];

export const TUTORIAL_DEMOS = [
  // ---------------- 武器与小技能 ----------------
  {
    id: 'wep_energy', group: 'weapon', badge: '主/副武器', badgeCls: 'bdg-info',
    title: '能量弹 · 普攻', sub: '10 伤 · 50/50 穿盾 · 命中减速 20%',
    keys: '左键 / 右键',
    summary: '远程中速消耗弹道，射程 500 格、CD 0.9s（副手 1.8s）。目标有护盾时护盾与本体各承伤 50%，并附带 1.2s 20% 减速，命中本体可打断野蛮生长高速回血。',
    duration: 3.6,
  },
  {
    id: 'skill_overload', group: 'weapon', badge: '能量弹 [Q]', badgeCls: 'bdg-info',
    title: '过载武器', sub: '4s 内伤害 14 · CD 0.6s · 减速 30%',
    keys: 'Q · CD 12s',
    summary: '开启后 4 秒内主手能量弹强化为过载能量弹（弹体附淡黄双环）：伤害提升至 14、冷却缩至 0.6s、后摇缩至 1 刻、命中减速提升至 30%。',
    duration: 3.8,
  },
  {
    id: 'wep_sniper', group: 'weapon', badge: '主/副武器', badgeCls: 'bdg-bad',
    title: '狙击枪 · 蓄力与重伤', sub: '21→35 伤 · 480→800 格 · 40% 减疗重伤',
    keys: '左键 / 右键',
    summary: '16 刻蓄力（第 8~15 刻可提前早射并线性返还至多 20% CD），命中造成高额爆发并附加 1.6~4.0s 的 40% 减疗重伤，克制奶阵与回血体系。',
    duration: 4.0,
  },
  {
    id: 'skill_double', group: 'weapon', badge: '狙击枪 [Q]', badgeCls: 'bdg-bad',
    title: '双重射击', sub: '首枪后 6 刻二枪窗口 · 穿透且不可偏转',
    keys: 'Q · CD 10s',
    summary: '4 秒内下次主狙击发后开启 6 刻二枪窗口；二枪强化为橙金穿透弹，可穿透多名敌人及偏转力场（无法被反弹），每穿透一个目标或偏转盾伤害衰减至 60%。',
    duration: 4.2,
  },
  {
    id: 'wep_blade', group: 'weapon', badge: '主/副武器', badgeCls: 'bdg-warn',
    title: '利刃 · 移动挥刀与背刺', sub: '35 伤 · 150° 扇形 · 绕背 1.5× 暴击',
    keys: '左键 / 右键',
    summary: '唯一可在 4 刻前摇期间半速移动（×0.5）的武器，对前方 60 格 150° 扇形造成 35 点近战伤害；绕到无盾目标背后 120° 挥砍触发 1.5× 背刺伤害（52.5 伤）！',
    duration: 3.8,
  },
  {
    id: 'skill_empower', group: 'weapon', badge: '利刃 [Q]', badgeCls: 'bdg-warn',
    title: '强力击', sub: '+25% 移速 · 35+20 吸血 · 1 刻晕 + 清弹',
    keys: 'Q · CD 8s',
    summary: '开启即获 +25% 移速，3 秒内下次主刀附带 20 点吸血伤害、1 刻眩晕、2s 30% 减速，并直接斩碎扇形内所有敌方普通与穿透子弹（不含死亡宣告）。',
    duration: 4.0,
  },
  {
    id: 'wep_staff', group: 'weapon', badge: '主/副武器', badgeCls: 'bdg-ok',
    title: '法杖 · 友军即时治疗', sub: '8 + 8% 最大血量 · 射程 400 格',
    keys: '左键 / 右键',
    summary: '锁定自己或 400 格内友方瞬间回复 8 + 8% 目标最大血量（重装/均衡/轻盈分别回 20 / 16 / 12.8 血），受重伤减疗影响。',
    duration: 3.6,
  },
  {
    id: 'skill_trap', group: 'weapon', badge: '法杖 [Q]', badgeCls: 'bdg-ok',
    title: '魔能陷阱', sub: '高举法杖施法 · 0.5s 预警 · 晕敌 2s · 友军净化回血加速',
    keys: 'Q · CD 10s',
    summary: '高举法杖蓄力并在 600 格内指定位置铺设公开预警圈，0.5 秒后引爆：眩晕 32 格内敌人 2 秒，同时为圈内友军解除重伤、回复 10 + 5% 血量并赋予 2s +30% 移速！',
    duration: 4.2,
  },

  // ---------------- 位移与防御 ----------------
  {
    id: 'move_dash', group: 'utility', badge: '位移 [Shift]', badgeCls: 'bdg-info',
    title: '冲刺 · 跨水突进', sub: '60 格瞬移 · 跨水体 · 清减速 + 加速返 CD',
    keys: 'Shift · CD 12s',
    summary: '开启瞬间清除减速，3 刻向指定方向冲刺 60 格并可直接跨越水池，冲刺期及结束后 0.5s 免减速；当前拥有正向加速时按比例返还至多 50% CD。',
    duration: 3.6,
  },
  {
    id: 'move_stealth', group: 'utility', badge: '位移 [Shift]', badgeCls: 'bdg-info',
    title: '隐匿 · 脱锁绕背背刺', sub: '4s 隐身脱锁死宣 · 绕敌背后 1.5× 暴击',
    keys: 'Shift · CD 21s',
    summary: '开启瞬间清减速并隐身 4 秒（敌方完全不可见），可让追踪中的死亡宣告当场失锁，并借隐身绕至敌人背后打出 1.5× 背刺暴击；攻击/施法或受控即显形。',
    duration: 5.2,
  },
  {
    id: 'move_haste', group: 'utility', badge: '位移 [Shift]', badgeCls: 'bdg-info',
    title: '疾行', sub: '5s +50% 移速 · 清减速 · 长效拉扯',
    keys: 'Shift · CD 21s',
    summary: '开启瞬间清除减速并在 5 秒内获得 +50% 状态移速，适合绕后、追击、躲弹道或带走皇冠。',
    duration: 3.8,
  },
  {
    id: 'def_deflect', group: 'utility', badge: '防御 [E]', badgeCls: 'bdg-ok',
    title: '偏转力场', sub: '0.7s 正面 150° 减伤 80% · 反弹弹道 · 挡伤返 4s CD',
    keys: 'E · CD 16s',
    summary: '展开正面 150° 护盾（移速 ×0.5），格挡 80% 伤害并将常规子弹原路反弹（反弹能量弹速 +20%，自身不吃重伤），成功挡伤结束返还 4s CD。不可反弹双重二枪，对死宣/鬼魅眩晕无效。',
    duration: 4.0,
  },
  {
    id: 'def_shield', group: 'utility', badge: '防御 [E]', badgeCls: 'bdg-ok',
    title: '应急护盾', sub: '0.6s 延迟 · 35 点临时盾 4s · 免疫背刺',
    keys: 'E · CD 24s',
    summary: '为自己或 160 格内队友挂载信标，0.6 秒后展开 35 点护盾持续 4 秒（超距自动给自己）；护盾存在期间完全免疫 1.5× 背刺加成！',
    duration: 4.0,
  },
  {
    id: 'def_growth', group: 'utility', badge: '防御 [E]', badgeCls: 'bdg-ok',
    title: '野蛮生长', sub: '5s 持续回血 · 脱战 16/s · 交战 10/s',
    keys: 'E · CD 30s',
    summary: '5 秒平滑回血：若前 3 秒内未受本体扣血且未主动使用攻击技能，保持高速 16 血/秒（共 80 血）；交战中降为 10 血/秒（共 50 血）。',
    duration: 4.0,
  },

  // ---------------- 四大招 ----------------
  {
    id: 'ult_laser', group: 'ult', badge: '大招 [R]', badgeCls: 'bdg-gold',
    title: '致命激光', sub: '穿墙 1400 格(35m) · 友军加速叠盾 · 能量弹穿束升级',
    keys: 'R · 100 SP',
    summary: '1s 公开三线虚线预警后发射 3s 超长穿墙激光（宽 80 格、射程 1400 格，每刻 10 伤并清普弹）。光束内友军获 +20% 移速与持续护盾，己方普通能量弹穿束升级为淡黄环绕的过载弹！',
    duration: 4.8,
  },
  {
    id: 'ult_death', group: 'ult', badge: '大招 [R]', badgeCls: 'bdg-gold',
    title: '死亡宣告', sub: '两段演示：绕墙 130 伤斩杀 / 队友替挡仅受 40 伤',
    keys: 'R · 100 SP',
    summary: '1s 前摇锁定 800 格内敌方（头顶浮现深红 ×）发射绕墙追踪弹（无视偏转）：直接命中目标造成 130 伤（击杀返 50 SP）；若被其他敌方替挡则替挡者仅受 40 伤，仅隐匿可脱锁。',
    duration: 6.4,
  },
  {
    id: 'ult_phantom', group: 'ult', badge: '大招 [R]', badgeCls: 'bdg-gold',
    title: '鬼魅一击', sub: '闪现敌后晕 2s · 4s +50% 移速与 50% 吸血',
    keys: 'R · 100 SP',
    summary: '0.8s 锁敌前摇后闪现至敌方背后并眩晕 2 秒（无视偏转力场），随后获至多 4s +50% 移速与 50% 吸血，增益期间击杀提升至 20 SP。',
    duration: 4.4,
  },
  {
    id: 'ult_bless', group: 'ult', badge: '大招 [R]', badgeCls: 'bdg-gold',
    title: '神秘祝福', sub: '全队回 30% 血 · 指定友军 5s 免死与不可阻挡',
    keys: 'R · 100 SP',
    summary: '瞬发为全队存活友军回复 30% 最大血量，同时为 600 格内指定友军净化眩晕/减速，赋予 5 秒不可阻挡与锁血免死（HP ≥ 1）。',
    duration: 4.0,
  },

  // ---------------- 三大玩法模式 ----------------
  {
    id: 'mode_classic', group: 'mode', badge: '经典占点 3v3', badgeCls: 'bdg-info',
    title: '占领区 + 赏金 + 双道具', sub: '默认 3000 刻 · 净多人数加分 · 抢河道道具',
    keys: 'BO1 / BO3 换边',
    summary: '双方 3v3 争夺中央占领区（净多 1/2/3 人每 1.5s/1.0s/0.8s 加 1 分），连杀与久占叠赏金（上限 +15），两侧定时刷新生命与充能道具。',
    duration: 4.6,
  },
  {
    id: 'mode_payload', group: 'mode', badge: '推车攻防 3攻2守', badgeCls: 'bdg-gold',
    title: '移动掩体推车 + 炮台 & 迫击炮', sub: '真实比例 · 迫击炮 250 格(6.25m) 超大范围轰炸',
    keys: 'BO3 换先攻 & AB/BC/CA 轮换',
    summary: '推车半径 0.93m（推车圈 3.88m）可阻挡弹道；守方可按 F 部署 2 座高能炮台，公共迫击炮拥有 250 格（6.25m 半径）超大预警轰炸区，敌我无差别伤害并减速推车。',
    duration: 5.2,
  },
  {
    id: 'mode_crown', group: 'mode', badge: '皇冠湖心岛 2v2v2', badgeCls: 'bdg-ok',
    title: '三方夺冠 + 草丛潜行 + 迫击炮', sub: '默认 3000 刻 · 夺冠 +25 · 持冠减伤减 CD',
    keys: 'BO3 蓝/红/绿三队轮换',
    summary: '蓝/红/绿三队 2v2v2 混战：夺冠 +25 分、持冠每秒 +1 分并获 20% 减伤与冷却缩减；4 片草丛脱战 2s 隐形（持冠不可隐身），湖心岛西侧设中立迫击炮。',
    duration: 4.8,
  },
];

const BODY_SCALES = [1.85, 1.4, 1.05];
// Match stage.js IDLE_ARM_ANGLE: 0=能量弹, 1=狙击枪, 2=刀, 3=法杖
const IDLE_ARM_ANGLE = [-0.95, -1.05, -0.45, -Math.PI / 2];
const LOADOUT_DEFAULT_YAW = -Math.PI / 6; // 固定左倾 30° 朝前展示，正面与双武器最清晰

function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
function smoothstep(a, b, x) {
  const t = clamp01((x - a) / Math.max(1e-5, b - a));
  return t * t * (3 - 2 * t);
}
function lerp(a, b, t) { return a + (b - a) * t; }

export function createPreview3DManager(deps) {
  const {
    THREE,
    createVoxelCharacter,
    buildVoxelWeapon,
    pickCharSpec,
    getCharSpecById,
    TEAM_COLS,
    TEAM_GLOW,
    makeWoodCrateTextures,
  } = deps;

  let renderer = null;
  let canvas = null;
  let currentHost = null;
  let currentMode = null; // 'loadout' | 'tutorial' | null
  let rafId = 0;
  let lastWall = 0;
  let resizeObs = null;

  // Orbit drag state (no auto-spin in loadout preview!)
  let orbitYaw = LOADOUT_DEFAULT_YAW;
  let targetOrbitYaw = LOADOUT_DEFAULT_YAW;
  let dragging = false;
  let dragLastX = 0;

  // Shared Scene + Lights + Camera
  let scene = null;
  let camera = null;
  let rootGrp = null;
  let cachedCrateMat = null;
  let cachedGrassTex = null;
  let cachedDashTex = null;

  // Loadout preview state
  let loadoutState = null;
  let loadoutReqSeq = 0;
  let loadoutFx = null; // { kind, val, t, dur, objs, startPos, fwd }

  // Tutorial preview state
  let tutState = null;
  let tutReqSeq = 0;
  let tutSpeed = 1.0;

  function makeBrightGrassTexture() {
    if (cachedGrassTex) return cachedGrassTex;
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 512;
    const g = cv.getContext('2d');
    // Match HexArena's bright sunlit mowed grass stripes
    for (let i = 0; i < 8; i++) {
      g.fillStyle = i % 2 === 0 ? '#65b84c' : '#5cae44';
      g.fillRect(0, i * 64, 512, 64);
    }
    // Subtle grass grain
    for (let i = 0; i < 1600; i++) {
      const x = (Math.sin(i * 12.9898) * 43758.5453) % 1;
      const y = (Math.sin(i * 78.233) * 43758.5453) % 1;
      g.fillStyle = i % 2 === 0 ? 'rgba(134, 239, 172, 0.14)' : 'rgba(21, 128, 61, 0.12)';
      g.fillRect(Math.abs(x) * 512, Math.abs(y) * 512, 4, 4);
    }
    // Subtle tactical grid line
    g.strokeStyle = 'rgba(255, 255, 255, 0.11)';
    g.lineWidth = 2;
    for (let k = 64; k < 512; k += 64) {
      g.beginPath(); g.moveTo(k, 0); g.lineTo(k, 512); g.stroke();
      g.beginPath(); g.moveTo(0, k); g.lineTo(512, k); g.stroke();
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
    cachedGrassTex = tex;
    return tex;
  }

  function makeDashedTex() {
    if (cachedDashTex) return cachedDashTex;
    const cv = document.createElement('canvas');
    cv.width = 128;
    cv.height = 16;
    const g = cv.getContext('2d');
    g.clearRect(0, 0, 128, 16);
    g.fillStyle = '#ffffff';
    g.fillRect(0, 2, 72, 12);
    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.repeat.set(14, 1);
    cachedDashTex = tex;
    return tex;
  }

  function getCrateMaterial() {
    if (cachedCrateMat) return cachedCrateMat;
    if (typeof makeWoodCrateTextures === 'function') {
      const tex = makeWoodCrateTextures();
      cachedCrateMat = new THREE.MeshStandardMaterial({
        map: tex.map,
        bumpMap: tex.bumpMap,
        bumpScale: 0.04,
        roughness: 0.72,
        metalness: 0.06,
      });
    } else {
      cachedCrateMat = new THREE.MeshStandardMaterial({ color: 0xb4793c, roughness: 0.76, metalness: 0.05 });
    }
    return cachedCrateMat;
  }

  function buildCrateWall(w, d, h = 1.45) {
    const grp = new THREE.Group();
    const mat = getCrateMaterial();
    const nx = Math.max(1, Math.round(w / 1.35));
    const nz = Math.max(1, Math.round(d / 1.35));
    const cw = w / nx;
    const cd = d / nz;
    for (let ix = 0; ix < nx; ix++) {
      for (let iz = 0; iz < nz; iz++) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(cw - 0.04, h, cd - 0.04), mat);
        box.position.set(-w / 2 + (ix + 0.5) * cw, h * 0.5, -d / 2 + (iz + 0.5) * cd);
        grp.add(box);
      }
    }
    return grp;
  }

  // Match stage.js real projectile models (orb / overload / sniper / pierce / death / sentry high)
  function buildGameProjMesh(kind = 'energy', team = 0) {
    const g = new THREE.Group();
    const teamCore = team === 0 ? 0x2563eb : (team === 1 ? 0xe11d48 : 0x16a34a);
    const teamBright = team === 0 ? 0x38bdf8 : (team === 1 ? 0xfb7185 : 0x4ade80);
    const teamLight = team === 0 ? 0xbae6fd : (team === 1 ? 0xfecdd3 : 0xbbf7d0);

    if (kind === 'sniper' || kind === 'pierce') {
      const isEmp = kind === 'pierce';
      const tipGeo = new THREE.SphereGeometry(0.076, 14, 10);
      tipGeo.scale(1.65, 1.0, 1.0);
      const shaftGeo = new THREE.CapsuleGeometry(0.056, 0.18, 6, 12);
      shaftGeo.rotateZ(-Math.PI / 2);
      const collarGeo = new THREE.TorusGeometry(0.070, 0.016, 8, 18);
      collarGeo.rotateY(Math.PI / 2);
      const wakeGeo = new THREE.SphereGeometry(0.052, 10, 8);
      wakeGeo.scale(2.4, 0.85, 0.85);

      const tip = new THREE.Mesh(tipGeo, new THREE.MeshStandardMaterial({
        color: isEmp ? 0xff6b00 : (team === 0 ? 0x0ea5e9 : 0xe11d48),
        emissive: isEmp ? 0xffb703 : teamBright,
        emissiveIntensity: isEmp ? 1.25 : 0.78,
        roughness: 0.22,
      }));
      tip.position.x = 0.14;
      const shaft = new THREE.Mesh(shaftGeo, new THREE.MeshStandardMaterial({
        color: isEmp ? 0x7c2d12 : 0x334155,
        emissive: isEmp ? 0xf97316 : teamBright,
        emissiveIntensity: isEmp ? 0.45 : 0.2,
        roughness: 0.34,
        metalness: 0.35,
      }));
      shaft.position.x = -0.05;
      const collar = new THREE.Mesh(collarGeo, new THREE.MeshBasicMaterial({ color: isEmp ? 0xfde047 : teamBright }));
      collar.position.x = 0.04;
      const wake = new THREE.Mesh(wakeGeo, new THREE.MeshBasicMaterial({
        color: isEmp ? 0xfef08a : 0xffffff,
        transparent: true,
        opacity: isEmp ? 0.56 : 0.36,
        depthWrite: false,
      }));
      wake.position.x = -0.24;
      g.add(tip, shaft, collar, wake);

      if (isEmp) {
        const empAuraGeo = new THREE.CapsuleGeometry(0.092, 0.24, 6, 12);
        empAuraGeo.rotateZ(-Math.PI / 2);
        const empAura = new THREE.Mesh(empAuraGeo, new THREE.MeshBasicMaterial({
          color: 0xfde047, transparent: true, opacity: 0.34, depthWrite: false,
        }));
        empAura.position.x = 0.03;
        const collarBack = new THREE.Mesh(collarGeo, new THREE.MeshBasicMaterial({ color: 0xfef08a }));
        collarBack.position.x = -0.11;
        g.add(empAura, collarBack);
      }
      g.scale.setScalar(1.25);
      return g;
    }

    const r = kind === 'sentry_high' ? 0.24 : (kind === 'death' ? 0.22 : 0.16);
    const isDeath = kind === 'death';
    const isOver = kind === 'overload';
    const isHigh = kind === 'sentry_high';
    const innerCol = isDeath ? 0xf0abfc : (isHigh ? 0xff9eaa : (team === 0 ? 0x7dd3fc : (team === 1 ? 0xfda4af : 0x86efac)));
    const bodyCol = isDeath ? 0x9333ea : (isHigh ? 0xd00525 : teamCore);
    const emiCol = isDeath ? 0xa855f7 : (isHigh ? 0xff0224 : teamBright);
    const rimCol = isDeath ? 0xe879f9 : (isOver ? 0xfef08a : (isHigh ? 0xff405b : teamLight));

    const inner = new THREE.Mesh(new THREE.SphereGeometry(r * 0.85, 14, 10), new THREE.MeshBasicMaterial({ color: innerCol }));
    const body = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), new THREE.MeshStandardMaterial({
      color: bodyCol, emissive: emiCol, emissiveIntensity: isHigh ? 1.4 : (isOver ? 0.8 : 0.58),
      roughness: 0.22, transparent: true, opacity: 0.55,
    }));
    const rim = new THREE.Mesh(new THREE.SphereGeometry(r * 1.14, 16, 12), new THREE.MeshBasicMaterial({
      color: rimCol, transparent: true, opacity: isOver ? 0.78 : 0.45, side: THREE.BackSide, depthWrite: false,
    }));
    g.add(inner, body, rim);

    const overGrp = new THREE.Group();
    const ringGeo = new THREE.TorusGeometry(r * 1.32, 0.018, 8, 24);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.94, depthWrite: false });
    const rA = new THREE.Mesh(ringGeo, ringMat);
    const rB = new THREE.Mesh(ringGeo, ringMat);
    rB.rotation.x = Math.PI / 2;
    overGrp.add(rA, rB);
    overGrp.visible = isOver;
    g.add(overGrp);
    g.userData.overGrp = overGrp;

    if (isHigh) {
      const wakeGeo = new THREE.ConeGeometry(0.18, 1.4, 16, 1, true);
      wakeGeo.rotateZ(Math.PI / 2);
      wakeGeo.translate(-0.7, 0, 0);
      const wake = new THREE.Mesh(wakeGeo, new THREE.MeshBasicMaterial({
        color: 0xff3b5c, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false,
      }));
      g.add(wake);
    }
    return g;
  }

  function buildStunStars(topY) {
    const grp = new THREE.Group();
    grp.position.y = topY + 0.18;
    const starMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    for (let k = 0; k < 3; k++) {
      const ang = (k * 2 * Math.PI) / 3;
      const star = new THREE.Group();
      const p1 = new THREE.Mesh(new THREE.OctahedronGeometry(0.085, 0), starMat);
      p1.scale.set(1.4, 0.45, 0.45);
      const p2 = new THREE.Mesh(new THREE.OctahedronGeometry(0.085, 0), starMat);
      p2.scale.set(0.45, 0.45, 1.4);
      star.add(p1, p2);
      star.position.set(Math.cos(ang) * 0.36, 0, Math.sin(ang) * 0.36);
      grp.add(star);
    }
    grp.visible = false;
    return grp;
  }

  function buildDeathMarkX(topY) {
    const grp = new THREE.Group();
    grp.position.y = topY + 0.44;
    const xBgGeo = new THREE.BoxGeometry(0.46, 0.11, 0.032);
    const xBgMat = new THREE.MeshBasicMaterial({ color: 0x2a0606 });
    const xFgGeo = new THREE.BoxGeometry(0.42, 0.075, 0.05);
    const xFgMat = new THREE.MeshBasicMaterial({ color: 0xdc2626 });
    for (const ang of [Math.PI / 4, -Math.PI / 4]) {
      const bg = new THREE.Mesh(xBgGeo, xBgMat);
      bg.rotation.z = ang;
      bg.position.z = -0.02;
      const fg = new THREE.Mesh(xFgGeo, xFgMat);
      fg.rotation.z = ang;
      grp.add(bg, fg);
    }
    grp.visible = false;
    return grp;
  }

  function buildPhantomLock(topY) {
    const grp = new THREE.Group();
    grp.position.y = topY + 0.34;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.28, 0.38, 24),
      new THREE.MeshBasicMaterial({ color: 0xc026d3, side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    const spike = new THREE.Mesh(new THREE.OctahedronGeometry(0.12, 0), new THREE.MeshBasicMaterial({ color: 0xf43f5e }));
    spike.scale.set(0.75, 1.8, 0.75);
    spike.position.y = 0.24;
    grp.add(ring, spike);
    grp.visible = false;
    return grp;
  }

  function ensureRenderer() {
    if (renderer) return true;
    try {
      canvas = document.createElement('canvas');
      canvas.className = 'preview3d-canvas';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      canvas.style.touchAction = 'none';
      canvas.style.cursor = 'grab';
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.06;

      scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 0.62));
      scene.add(new THREE.HemisphereLight(0xf8fafc, 0x475569, 1.05));
      const key = new THREE.DirectionalLight(0xfffbeb, 1.2);
      key.position.set(6, 12, 7);
      scene.add(key);
      const fill = new THREE.DirectionalLight(0xbae6fd, 0.45);
      fill.position.set(-6, 5, -4);
      scene.add(fill);
      const rim = new THREE.DirectionalLight(0xfde68a, 0.28);
      rim.position.set(0, 4, -7);
      scene.add(rim);

      camera = new THREE.PerspectiveCamera(36, 1.35, 0.1, 140);
      rootGrp = new THREE.Group();
      scene.add(rootGrp);

      // Drag to orbit (manual only; stays where user drags)
      canvas.addEventListener('pointerdown', (e) => {
        dragging = true;
        dragLastX = e.clientX;
        canvas.style.cursor = 'grabbing';
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - dragLastX;
        dragLastX = e.clientX;
        targetOrbitYaw += dx * 0.012;
      });
      const endDrag = () => {
        dragging = false;
        if (canvas) canvas.style.cursor = 'grab';
      };
      canvas.addEventListener('pointerup', endDrag);
      canvas.addEventListener('pointercancel', endDrag);

      if (typeof ResizeObserver !== 'undefined') {
        resizeObs = new ResizeObserver(() => syncCanvasSize());
      }
      return true;
    } catch (err) {
      console.warn('3D 预览初始化失败:', err);
      return false;
    }
  }

  function syncCanvasSize() {
    if (!renderer || !currentHost) return;
    const w = Math.max(120, Math.round(currentHost.clientWidth || 220));
    const h = Math.max(120, Math.round(currentHost.clientHeight || 200));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function clearRoot() {
    if (!rootGrp) return;
    while (rootGrp.children.length > 0) {
      rootGrp.remove(rootGrp.children[0]);
    }
  }

  function attachToHost(hostEl) {
    if (!ensureRenderer() || !hostEl) return false;
    if (currentHost && currentHost !== hostEl && resizeObs) {
      try { resizeObs.unobserve(currentHost); } catch (_) {}
    }
    currentHost = hostEl;
    if (canvas.parentElement !== hostEl) {
      hostEl.prepend(canvas);
    }
    if (resizeObs) resizeObs.observe(hostEl);
    syncCanvasSize();
    startLoop();
    return true;
  }

  function startLoop() {
    if (rafId) return;
    lastWall = performance.now();
    const tick = (now) => {
      if (!currentHost || !currentMode) {
        rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastWall) / 1000));
      lastWall = now;
      if (currentMode === 'loadout') tickLoadout(now, dt);
      else if (currentMode === 'tutorial') tickTutorial(now, dt);
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function unmount() {
    currentMode = null;
    loadoutState = null;
    loadoutFx = null;
    tutState = null;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (resizeObs && currentHost) {
      try { resizeObs.unobserve(currentHost); } catch (_) {}
    }
    if (canvas?.parentElement) {
      try { canvas.remove(); } catch (_) {}
    }
    currentHost = null;
  }

  async function makeMiniActor({ name = 'Player', charId = 'auto', body = 1, main = 2, sub = 0, team = 0 }) {
    const teamCol = new THREE.Color(TEAM_COLS[team] ?? TEAM_COLS[0]);
    const glowCol = new THREE.Color(TEAM_GLOW[team] ?? TEAM_GLOW[0]);
    const charSpec = (charId && charId !== 'auto' ? getCharSpecById?.(charId) : null) || pickCharSpec(name || 'Player');
    const pl = { name, body, main, sub, team, charSpec };
    const rad = body === 0 ? 0.375 : (body === 2 ? 0.15 : 0.25);
    const vox = await createVoxelCharacter(pl, 0, teamCol, rad);

    const grp = new THREE.Group();
    const holder = new THREE.Group();
    holder.position.y = 0.085;
    holder.add(vox.root);
    grp.add(holder);

    // Base team ring
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(rad * 1.15, rad * 1.5, 28),
      new THREE.MeshBasicMaterial({ color: glowCol, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    grp.add(ring);

    const mainWep = buildVoxelWeapon(main, teamCol);
    const subWep = buildVoxelWeapon(sub, teamCol);
    if (vox.parts?.armB) {
      vox.parts.armB.add(mainWep.wg);
    } else {
      mainWep.wg.position.set(0.32, vox.topY * 0.55, 0.22);
      holder.add(mainWep.wg);
    }
    if (vox.parts?.armA) {
      vox.parts.armA.add(subWep.wg);
    } else {
      subWep.wg.position.set(0.32, vox.topY * 0.55, -0.22);
      holder.add(subWep.wg);
    }

    // 应急护盾球罩：与主引擎 stage.js 一致的蓝线框能量球 (wireframe: true)
    const shR = Math.max(rad * 1.45, vox.topY * 0.68);
    const shieldDome = new THREE.Mesh(
      new THREE.SphereGeometry(shR, 24, 16),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.28, wireframe: true })
    );
    shieldDome.position.y = vox.topY * 0.52;
    shieldDome.visible = false;
    grp.add(shieldDome);

    // 偏转力场：与主引擎 stage.js 一致的 150° 半透明青色盾墙 + 亮青上下描边
    const defArc = new THREE.Group();
    const defH = vox.topY * 1.18;
    const defR = Math.max(rad * 2.18, vox.topY * 0.44);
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
    defArc.add(defShell, rimTop, rimBot);
    defArc.position.y = defH * 0.46;
    defArc.visible = false;
    grp.add(defArc);

    const stunStars = buildStunStars(vox.topY);
    const deathMark = buildDeathMarkX(vox.topY);
    const phantomLock = buildPhantomLock(vox.topY);
    grp.add(stunStars, deathMark, phantomLock);

    return {
      grp,
      holder,
      vox,
      parts: vox.parts || {},
      mats: vox.mats || [],
      topY: vox.topY || 1.35,
      rad,
      main,
      sub,
      mainWep,
      subWep,
      mainStaffGrp: mainWep.staffGrp || null,
      subStaffGrp: subWep.staffGrp || null,
      ring,
      shieldDome,
      defArc,
      stunStars,
      deathMark,
      phantomLock,
      teamCol,
      glowCol,
    };
  }

  function setActorArmPose(actor, rX, lX, rZ = 0, lZ = 0, rY = 0, lY = 0, staffCast = false) {
    const p = actor.parts;
    if (p.armB) {
      p.armB.rotation.x = rX;
      p.armB.rotation.y = rY;
      p.armB.rotation.z = rZ;
    }
    if (p.armA) {
      p.armA.rotation.x = lX;
      p.armA.rotation.y = lY;
      p.armA.rotation.z = lZ;
    }
    if (actor.mainStaffGrp) {
      // Match stage.js: normal arm=-PI/2 -> staffRx=+PI/2 (upright); trap cast -> -armRx (raised vertically skyward)
      actor.mainStaffGrp.rotation.x = staffCast ? -rX : Math.PI / 2;
    }
    if (actor.subStaffGrp) {
      actor.subStaffGrp.rotation.x = Math.PI / 2;
    }
  }

  function getWeaponMuzzleWorld(actor, isMain = true, wType = null) {
    actor.grp.updateMatrixWorld(true);
    const type = wType ?? (isMain ? actor.main : actor.sub);
    const wep = isMain ? actor.mainWep : actor.subWep;
    if (type === 3 && wep?.staffGrp) {
      const tip = new THREE.Vector3(0, 0.34, 0);
      return wep.staffGrp.localToWorld(tip);
    }
    if (wep?.wg) {
      const localTip = type === 1
        ? new THREE.Vector3(0, -0.53, 0.045)
        : (type === 2 ? new THREE.Vector3(0, -0.42, 0) : new THREE.Vector3(0, -0.39, 0));
      return wep.wg.localToWorld(localTip);
    }
    return actor.grp.position.clone().add(new THREE.Vector3(0, actor.topY * 0.56, 0));
  }

  function setActorOpacity(actor, op) {
    for (const m of actor.mats) {
      m.transparent = op < 0.99;
      m.opacity = op;
    }
  }

  // ============================================================
  // 1) LIVE 3D LOADOUT PREVIEW (Fixed 30° angle + real muzzle forward FX)
  // ============================================================
  function clearLoadoutFx() {
    if (!loadoutFx) return;
    for (const o of loadoutFx.objs) rootGrp.remove(o);
    loadoutFx = null;
    if (loadoutState?.actor) {
      loadoutState.actor.shieldDome.visible = false;
      loadoutState.actor.defArc.visible = false;
      loadoutState.actor.grp.position.set(0, 0, 0);
      setActorOpacity(loadoutState.actor, 1);
      if (loadoutState.actor.mainWep?.empGlow) loadoutState.actor.mainWep.empGlow.visible = false;
    }
  }

  function triggerLoadoutFx(kind, val) {
    if (!loadoutState?.actor) return;
    clearLoadoutFx();
    const { actor, cfg } = loadoutState;
    const objs = [];
    const addObj = (o) => { rootGrp.add(o); objs.push(o); return o; };

    // Character faces +Z in loadout preview (actor.grp.rotation.y = -Math.PI/2)
    const fwd = new THREE.Vector3(0, 0, 1);
    const isMain = kind !== 'sub';
    const wType = kind === 'main' ? cfg.main : (kind === 'sub' ? cfg.sub : cfg.main);
    // 预览中按体型等比缩放技能与弹道视觉尺寸（重装 1.32x / 均衡 1.0x / 轻盈 0.75x）
    const bodyScale = (BODY_SCALES[cfg.body] ?? 1.4) / 1.4;
    const chestPos = new THREE.Vector3(0, actor.topY * 0.56, Math.max(0.32, actor.rad * 1.35));

    // Pre-pose arm to firing posture so muzzle height matches real firing posture!
    if (kind === 'main' || kind === 'sub') {
      const aimX = wType === 3 ? -2.2 : -Math.PI / 2;
      if (isMain) setActorArmPose(actor, aimX, IDLE_ARM_ANGLE[cfg.sub] ?? -0.55, 0, 0, 0, 0, wType === 3);
      else setActorArmPose(actor, IDLE_ARM_ANGLE[cfg.main] ?? -0.95, aimX, 0, 0, 0, 0, false);
    } else if (kind === 'ult' && val === 0) {
      setActorArmPose(actor, -Math.PI / 2, -Math.PI / 2);
    }

    const muzzlePos = getWeaponMuzzleWorld(actor, isMain, wType);
    const startOrigin = kind === 'ult' ? chestPos : muzzlePos;

    if (kind === 'def') {
      if (val === 0) {
        actor.defArc.visible = true;
      } else if (val === 1) {
        actor.shieldDome.visible = true;
      } else {
        for (let i = 0; i < 3; i++) {
          const r = addObj(new THREE.Mesh(
            new THREE.RingGeometry((0.42 + i * 0.08) * bodyScale, (0.5 + i * 0.08) * bodyScale, 28),
            new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.72, side: THREE.DoubleSide })
          ));
          r.rotation.x = -Math.PI / 2;
          r.position.y = (0.2 + i * 0.35) * bodyScale;
          r.userData.ringIdx = i;
        }
      }
    } else if (kind === 'move') {
      if (val === 0) {
        const trail = addObj(new THREE.Mesh(
          new THREE.RingGeometry(0.32 * bodyScale, 0.62 * bodyScale, 24),
          new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.78, side: THREE.DoubleSide })
        ));
        trail.rotation.x = -Math.PI / 2;
        trail.position.y = 0.1;
        trail.userData.dashRing = true;
      } else if (val === 1) {
        setActorOpacity(actor, 0.32);
      } else {
        for (let i = 0; i < 2; i++) {
          const r = addObj(new THREE.Mesh(
            new THREE.TorusGeometry(0.58 * bodyScale, 0.022 * bodyScale, 8, 32),
            new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.85 })
          ));
          r.rotation.x = Math.PI / 2;
          r.position.y = (0.25 + i * 0.48) * bodyScale;
          r.userData.hasteIdx = i;
        }
      }
    } else if (kind === 'ult') {
      if (val === 0) {
        // 大招激光始终从胸口高度发射（不受法杖高度影响）
        const beamGrp = addObj(new THREE.Group());
        const beamY = chestPos.y;
        const beamLen = 4.2 * bodyScale;
        const outer = new THREE.Mesh(
          new THREE.PlaneGeometry(beamLen, 0.72 * bodyScale),
          new THREE.MeshBasicMaterial({ color: cfg.team === 1 ? 0xe11d48 : 0x2563eb, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })
        );
        outer.rotation.x = -Math.PI / 2;
        outer.rotation.z = -Math.PI / 2;
        outer.position.set(0, beamY, chestPos.z + beamLen * 0.5);
        const core = new THREE.Mesh(
          new THREE.PlaneGeometry(beamLen, 0.26 * bodyScale),
          new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false })
        );
        core.rotation.x = -Math.PI / 2;
        core.rotation.z = -Math.PI / 2;
        core.position.set(0, beamY + 0.02, chestPos.z + beamLen * 0.5);
        beamGrp.add(outer, core);
        beamGrp.userData.laserBeam = true;
      } else if (val === 1) {
        // 死亡宣告始终从胸口高度发射
        const orb = addObj(buildGameProjMesh('death', cfg.team));
        orb.scale.setScalar(bodyScale);
        orb.position.copy(chestPos);
        orb.userData.deathOrb = true;
      } else if (val === 2) {
        const ring = addObj(new THREE.Mesh(
          new THREE.TorusGeometry(0.68 * bodyScale, 0.035 * bodyScale, 8, 32),
          new THREE.MeshBasicMaterial({ color: 0xc084fc, transparent: true, opacity: 0.85 })
        ));
        ring.rotation.x = Math.PI / 2;
        ring.position.y = 0.14;
        ring.userData.phantomRing = true;
      } else {
        const pillar = addObj(new THREE.Mesh(
          new THREE.CylinderGeometry(0.68 * bodyScale, 0.78 * bodyScale, actor.topY * 1.65, 24, 1, true),
          new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.38, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
        ));
        pillar.position.y = actor.topY * 0.85;
        pillar.userData.blessPillar = true;
      }
    } else if (kind === 'main' || kind === 'sub') {
      if (actor.mainWep?.empGlow && kind === 'main') actor.mainWep.empGlow.visible = true;
      if (wType === 2) {
        // 挥刀扇形与体型匹配缩放
        const arc = addObj(new THREE.Mesh(
          new THREE.RingGeometry(0.32 * bodyScale, 1.12 * bodyScale, 24, 1, -Math.PI * 0.42, Math.PI * 0.84),
          new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false })
        ));
        arc.rotation.x = -Math.PI / 2;
        arc.rotation.z = -Math.PI / 2;
        arc.position.set(0, Math.max(0.4 * bodyScale, muzzlePos.y), 0.15 * bodyScale);
        arc.userData.slashArc = true;
      } else if (wType === 3) {
        const healRing = addObj(new THREE.Mesh(
          new THREE.RingGeometry(0.42 * bodyScale, 0.84 * bodyScale, 28),
          new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false })
        ));
        healRing.rotation.x = -Math.PI / 2;
        healRing.position.y = 0.14;
        healRing.userData.healRing = true;
        const staffOrb = addObj(new THREE.Mesh(
          new THREE.SphereGeometry(0.15 * bodyScale, 14, 10),
          new THREE.MeshBasicMaterial({ color: 0x86efac, transparent: true, opacity: 0.85, depthWrite: false })
        ));
        staffOrb.position.copy(muzzlePos);
        staffOrb.userData.staffGlow = true;
      } else {
        // 能量弹/狙击枪从枪口发射，且在预览中按体型等比缩放
        if (wType === 1) {
          const aim = addObj(new THREE.Mesh(
            new THREE.PlaneGeometry(2.6 * bodyScale, 0.028 * bodyScale),
            new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false })
          ));
          aim.rotation.x = -Math.PI / 2;
          aim.rotation.z = -Math.PI / 2;
          aim.position.set(muzzlePos.x, muzzlePos.y, muzzlePos.z + 1.3 * bodyScale);
          aim.userData.previewAim = true;
        }
        const shot = addObj(buildGameProjMesh(wType === 1 ? 'sniper' : 'energy', cfg.team));
        shot.scale.multiplyScalar(bodyScale);
        shot.rotation.y = -Math.PI / 2;
        shot.position.copy(muzzlePos);
        shot.userData.previewShot = true;
        shot.userData.wType = wType;
      }
    }

    loadoutFx = { kind, val, wType, isMain, bodyScale, startPos: startOrigin.clone(), fwd, t: 0, dur: 1.5, objs };
  }

  async function mountLoadout(hostEl, config, opts = {}) {
    if (!attachToHost(hostEl)) return;
    const seq = ++loadoutReqSeq;
    const cfg = {
      name: config?.name || 'Player',
      charId: config?.charId || 'auto',
      body: Number(config?.body ?? 1),
      main: Number(config?.main ?? 2),
      sub: Number(config?.sub ?? 0),
      move: Number(config?.move ?? 0),
      def: Number(config?.def ?? 0),
      ult: Number(config?.ult ?? 0),
      team: Number(config?.team ?? 0),
    };
    const key = `${cfg.name}|${cfg.charId}|${cfg.body}|${cfg.main}|${cfg.sub}|${cfg.team}`;
    const sameModel = currentMode === 'loadout' && loadoutState && loadoutState.key === key;
    const switchingMode = currentMode !== 'loadout';
    currentMode = 'loadout';
    scene.background = null;

    if (sameModel) {
      loadoutState.cfg = cfg;
      if (opts.triggerFx) triggerLoadoutFx(opts.triggerFx.kind, opts.triggerFx.val);
      return;
    }

    clearLoadoutFx();
    clearRoot();

    // Hexagonal glowing pedestal
    const pedGrp = new THREE.Group();
    const tCol = new THREE.Color(TEAM_COLS[cfg.team] ?? TEAM_COLS[0]);
    const gCol = new THREE.Color(TEAM_GLOW[cfg.team] ?? TEAM_GLOW[0]);
    const pedBase = new THREE.Mesh(
      new THREE.CylinderGeometry(1.08, 1.24, 0.18, 6),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.45, metalness: 0.4 })
    );
    pedBase.position.y = -0.09;
    const pedRim = new THREE.Mesh(
      new THREE.TorusGeometry(1.08, 0.032, 8, 6),
      new THREE.MeshStandardMaterial({ color: tCol, emissive: gCol, emissiveIntensity: 1.35 })
    );
    pedRim.rotation.x = Math.PI / 2;
    pedRim.rotation.z = Math.PI / 6;
    pedRim.position.y = 0.01;
    const pedGlow = new THREE.Mesh(
      new THREE.CircleGeometry(1.02, 6),
      new THREE.MeshBasicMaterial({ color: tCol, transparent: true, opacity: 0.16, side: THREE.DoubleSide })
    );
    pedGlow.rotation.x = -Math.PI / 2;
    pedGlow.position.y = 0.005;
    pedGrp.add(pedBase, pedRim, pedGlow);
    rootGrp.add(pedGrp);

    const actor = await makeMiniActor(cfg);
    if (seq !== loadoutReqSeq || currentMode !== 'loadout') return;
    // Rotate actor so engine front (+X) faces straight forward (+Z)
    actor.grp.rotation.y = -Math.PI / 2;
    rootGrp.add(actor.grp);

    loadoutState = { key, cfg, actor, pedRim, elapsed: 0 };
    if (switchingMode || opts.resetOrbit) {
      orbitYaw = LOADOUT_DEFAULT_YAW;
      targetOrbitYaw = LOADOUT_DEFAULT_YAW;
    }
    if (opts.triggerFx) triggerLoadoutFx(opts.triggerFx.kind, opts.triggerFx.val);
  }

  function tickLoadout(_now, dt) {
    if (!loadoutState?.actor) return;
    loadoutState.elapsed += dt;
    const t = loadoutState.elapsed;
    const { actor, cfg } = loadoutState;

    // Stationary hero angle (no auto-spin); smooth drag only
    orbitYaw = lerp(orbitYaw, targetOrbitYaw, Math.min(1, dt * 12));

    actor.holder.position.y = 0.085 + Math.sin(t * 2.5) * 0.02;
    let rArmX = IDLE_ARM_ANGLE[cfg.main] ?? -0.95;
    let lArmX = IDLE_ARM_ANGLE[cfg.sub] ?? -0.55;
    let rArmY = 0;
    let lArmY = 0;
    const rArmZ = 0.06 + Math.sin(t * 2.1) * 0.03;
    const lArmZ = -0.06 - Math.sin(t * 2.1) * 0.03;
    let staffCast = false;

    if (loadoutFx) {
      loadoutFx.t += dt;
      const p = clamp01(loadoutFx.t / loadoutFx.dur);
      if (loadoutFx.kind === 'main' || loadoutFx.kind === 'sub') {
        const isMain = loadoutFx.isMain;
        const wType = loadoutFx.wType;
        if (wType === 2) {
          const sweepX = p < 0.25 ? lerp(-0.5, -2.5, p / 0.25) : lerp(-2.5, 0.55, clamp01((p - 0.25) / 0.35));
          const sweepY = p < 0.25 ? -0.45 : lerp(-0.45, 0.72, clamp01((p - 0.25) / 0.35));
          if (isMain) { rArmX = sweepX; rArmY = sweepY; }
          else { lArmX = sweepX; lArmY = -sweepY; }
        } else if (wType === 3) {
          staffCast = isMain;
          if (isMain) rArmX = -2.25;
          else lArmX = -1.8;
        } else {
          const recoil = p > 0.3 ? Math.sin(clamp01((p - 0.3) / 0.25) * Math.PI) * 0.22 : 0;
          if (isMain) rArmX = -Math.PI / 2 - recoil;
          else lArmX = -Math.PI / 2 - recoil;
        }
        for (const o of loadoutFx.objs) {
          if (o.userData.slashArc) {
            o.visible = p >= 0.22 && p <= 0.78;
            const sp = clamp01((p - 0.22) / 0.56);
            o.rotation.z = -Math.PI / 2 + lerp(0.5, -0.7, sp);
            o.material.opacity = (1 - sp) * 0.78;
          } else if (o.userData.healRing) {
            const s = 0.7 + p * 0.95;
            o.scale.setScalar(s);
            o.position.y = 0.14 + p * 0.9;
            o.material.opacity = (1 - p) * 0.85;
          } else if (o.userData.staffGlow) {
            o.scale.setScalar(0.8 + Math.sin(p * Math.PI) * 0.9);
            o.material.opacity = Math.sin(p * Math.PI) * 0.85;
          } else if (o.userData.previewAim) {
            o.visible = p < 0.28;
          } else if (o.userData.previewShot) {
            const delay = o.userData.wType === 1 ? 0.26 : 0.04;
            const fp = clamp01((p - delay) / Math.max(0.1, 0.72 - delay));
            o.visible = p >= delay && p <= 0.88;
            o.position.copy(loadoutFx.startPos).addScaledVector(loadoutFx.fwd, fp * 2.8);
          }
        }
      } else if (loadoutFx.kind === 'move') {
        if (loadoutFx.val === 0) {
          // Burst straight forward along +Z!
          actor.grp.position.z = Math.sin(p * Math.PI) * 0.48;
          for (const o of loadoutFx.objs) {
            if (o.userData.dashRing) {
              o.scale.setScalar(0.75 + p * 1.15);
              o.material.opacity = (1 - p) * 0.85;
            }
          }
        } else if (loadoutFx.val === 1) {
          setActorOpacity(actor, p < 0.75 ? 0.28 : lerp(0.28, 1, (p - 0.75) / 0.25));
        } else {
          for (const o of loadoutFx.objs) {
            o.rotation.z = t * 5;
            o.position.y = 0.2 + ((p * 2 + (o.userData.hasteIdx || 0) * 0.5) % 1) * actor.topY;
            o.material.opacity = (1 - p) * 0.85;
          }
        }
      } else if (loadoutFx.kind === 'def') {
        if (loadoutFx.val === 2) {
          for (const o of loadoutFx.objs) {
            o.position.y = 0.15 + ((t * 0.9 + (o.userData.ringIdx || 0) * 0.33) % 1) * (actor.topY + 0.2);
            o.material.opacity = (1 - p) * 0.85;
          }
        }
      } else if (loadoutFx.kind === 'ult') {
        if (loadoutFx.val === 0) { rArmX = -Math.PI / 2; lArmX = -Math.PI / 2; }
        for (const o of loadoutFx.objs) {
          if (o.userData.laserBeam) {
            const pulse = 0.82 + Math.sin(t * 26) * 0.18;
            o.scale.set(pulse, 1, 1);
          } else if (o.userData.deathOrb) {
            o.position.copy(loadoutFx.startPos).addScaledVector(loadoutFx.fwd, p * 2.5);
            o.position.x += Math.sin(p * Math.PI * 2) * 0.35;
          } else if (o.userData.phantomRing) {
            o.scale.setScalar(0.75 + Math.sin(p * Math.PI) * 0.55);
            actor.grp.position.z = Math.sin(p * Math.PI * 2) * 0.32;
          } else if (o.userData.blessPillar) {
            o.material.opacity = Math.sin(p * Math.PI) * 0.5;
          }
        }
      }
      if (loadoutFx.t >= loadoutFx.dur) {
        clearLoadoutFx();
      }
    }
    setActorArmPose(actor, rArmX, lArmX, rArmZ, lArmZ, rArmY, lArmY, staffCast);

    const sc = BODY_SCALES[cfg.body] ?? 1.4;
    const dist = 2.7 + sc * 0.82;
    const camY = 0.82 + sc * 0.62;
    const lookY = sc * 0.52;
    camera.position.set(Math.sin(orbitYaw) * dist, camY, Math.cos(orbitYaw) * dist);
    camera.lookAt(0, lookY, 0);
  }

  // ============================================================
  // 2) AUTHENTIC HEXARENA MAP + 21 INTERACTIVE 3D TUTORIAL SCENES
  // ============================================================
  function projectToHost(pos3) {
    if (!currentHost || !camera) return null;
    const v = pos3.clone().project(camera);
    if (v.z > 1 || v.z < -1) return null;
    const w = currentHost.clientWidth || 320;
    const h = currentHost.clientHeight || 220;
    return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
  }

  function makeBox(w, h, d, color, opts = {}) {
    return new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshStandardMaterial({
        color,
        roughness: opts.roughness ?? 0.55,
        metalness: opts.metalness ?? 0.12,
        transparent: Boolean(opts.transparent),
        opacity: opts.opacity ?? 1,
        emissive: opts.emissive ?? 0x000000,
        emissiveIntensity: opts.emissiveIntensity ?? 0,
      })
    );
  }

  function makeFlatRing(r0, r1, color, opacity = 0.78) {
    const m = new THREE.Mesh(
      new THREE.RingGeometry(r0, r1, 48),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false })
    );
    m.rotation.x = -Math.PI / 2;
    return m;
  }

  function createGrassClumpMesh() {
    const grp = new THREE.Group();
    const blades = [
      { az: 0.0, h: 1.05, ox: 0.0, oz: 0.0 },
      { az: 1.1, h: 0.92, ox: 0.18, oz: 0.1 },
      { az: 2.3, h: 1.12, ox: -0.16, oz: 0.15 },
      { az: 3.5, h: 0.88, ox: -0.18, oz: -0.16 },
      { az: 4.8, h: 0.98, ox: 0.15, oz: -0.18 },
      { az: 5.7, h: 0.86, ox: 0.0, oz: 0.24 },
    ];
    const matDark = new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.8 });
    const matBright = new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.75 });
    for (let i = 0; i < blades.length; i++) {
      const b = blades[i];
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.18, b.h, 5), i % 2 === 0 ? matBright : matDark);
      cone.position.set(b.ox, b.h * 0.45, b.oz);
      cone.rotation.z = Math.cos(b.az) * 0.25;
      cone.rotation.x = Math.sin(b.az) * 0.25;
      grp.add(cone);
    }
    return grp;
  }

  function createDetailedCartMesh(bodyRad = 0.925, pushRad = 3.88) {
    const grp = new THREE.Group();
    const skirt = new THREE.Mesh(
      new THREE.CylinderGeometry(bodyRad * 1.02, bodyRad * 1.08, 0.22, 24),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.5 })
    );
    skirt.position.y = 0.18;
    const hoverGlow = makeFlatRing(bodyRad * 0.72, bodyRad * 1.04, 0x38bdf8, 0.58);
    hoverGlow.position.y = 0.05;
    const deck = new THREE.Mesh(
      new THREE.CylinderGeometry(bodyRad * 0.84, bodyRad * 0.96, 0.26, 24),
      new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.35, metalness: 0.4 })
    );
    deck.position.y = 0.42;
    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.32, 0),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, emissive: 0xf59e0b, emissiveIntensity: 0.9, roughness: 0.2, metalness: 0.5 })
    );
    core.position.y = 0.82;
    const pushRing = makeFlatRing(pushRad - 0.12, pushRad, 0x38bdf8, 0.65);
    pushRing.position.y = 0.04;
    const pushFill = new THREE.Mesh(
      new THREE.CircleGeometry(pushRad - 0.12, 48),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.11, side: THREE.DoubleSide, depthWrite: false })
    );
    pushFill.rotation.x = -Math.PI / 2;
    pushFill.position.y = 0.03;
    grp.add(skirt, hoverGlow, deck, core, pushRing, pushFill);
    grp.userData.core = core;
    return grp;
  }

  function createDetailedTurretMesh() {
    const grp = new THREE.Group();
    const ring = makeFlatRing(0.42, 0.54, 0x22c55e, 0.75);
    ring.position.y = 0.035;
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.42, 0.22, 6),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.5 })
    );
    base.position.y = 0.11;
    const ped = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.25, 0.3, 10),
      new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.45, metalness: 0.45 })
    );
    ped.position.y = 0.32;
    const head = new THREE.Group();
    head.position.y = 0.54;
    const housing = makeBox(0.52, 0.3, 0.44, 0xfb7185, { emissive: 0xbe123c, emissiveIntensity: 0.32, metalness: 0.45 });
    const visor = makeBox(0.11, 0.11, 0.26, 0xfef08a, { emissive: 0xfacc15, emissiveIntensity: 0.8 });
    visor.position.set(0.24, 0.04, 0);
    const bMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.28, metalness: 0.65 });
    const bL = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.58, 10), bMat);
    bL.rotation.z = Math.PI / 2;
    bL.position.set(0.42, 0, -0.12);
    const bR = bL.clone();
    bR.position.z = 0.12;
    head.add(housing, visor, bL, bR);
    grp.add(ring, base, ped, head);
    grp.userData.head = head;
    return grp;
  }

  function createDetailedCrownMesh() {
    const grp = new THREE.Group();
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, emissive: 0xd97706, emissiveIntensity: 0.72, roughness: 0.22, metalness: 0.72 });
    const gemMat = new THREE.MeshStandardMaterial({ color: 0xf43f5e, emissive: 0xe11d48, emissiveIntensity: 0.9, roughness: 0.15 });
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.28, 0.16, 16, 1, true), goldMat);
    band.material.side = THREE.DoubleSide;
    const baseRing = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.05, 8, 20), goldMat);
    baseRing.rotation.x = Math.PI / 2;
    baseRing.position.y = -0.06;
    grp.add(band, baseRing);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const spire = new THREE.Mesh(new THREE.ConeGeometry(0.095, 0.3, 4), goldMat);
      spire.position.set(Math.cos(a) * 0.29, 0.18, Math.sin(a) * 0.29);
      const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.058, 0), gemMat);
      gem.position.set(Math.cos(a) * 0.29, 0.34, Math.sin(a) * 0.29);
      grp.add(spire, gem);
    }
    return grp;
  }

  // Authentic sunlit HexArena map slice (fast procedural geometry, matches stage.js!)
  function buildAuthenticArenaFloor(modeVariant = 'classic', radius = 9.5) {
    const grp = new THREE.Group();

    // Bright outer stone plaza matching stage.js (0xcbd5e1)
    const outer = new THREE.Mesh(
      new THREE.PlaneGeometry(60, 60),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.92 })
    );
    outer.rotation.x = -Math.PI / 2;
    outer.position.y = -0.06;
    grp.add(outer);

    // Hexagonal sunlit arena deck
    const hexVerts = [];
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      hexVerts.push([Math.cos(a) * radius, Math.sin(a) * radius]);
    }
    const shape = new THREE.Shape();
    hexVerts.forEach(([x, z], i) => (i ? shape.lineTo(x, z) : shape.moveTo(x, z)));
    shape.closePath();
    const floorGeo = new THREE.ShapeGeometry(shape, 1);
    const pos = floorGeo.attributes.position;
    const uv = floorGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getY(i);
      pos.setXYZ(i, x, 0, z);
      uv.setXY(i, (x + radius) / (2 * radius), (z + radius) / (2 * radius));
    }
    floorGeo.index?.array.reverse();
    floorGeo.computeVertexNormals();

    const floorMat = modeVariant === 'payload'
      ? new THREE.MeshStandardMaterial({ color: 0x7c8a99, roughness: 0.82, metalness: 0.12 })
      : new THREE.MeshStandardMaterial({ map: makeBrightGrassTexture(), roughness: 0.88, metalness: 0.04 });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    grp.add(floorMesh);

    // Clean light stadium wall + cyan rim + 6 corner posts matching stage.js
    const railMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.45, metalness: 0.15 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x38bdf8, emissiveIntensity: 0.45 });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4, metalness: 0.35 });
    for (let i = 0; i < 6; i++) {
      const [x0, z0] = hexVerts[i];
      const [x1, z1] = hexVerts[(i + 1) % 6];
      const len = Math.hypot(x1 - x0, z1 - z0);
      const ang = Math.atan2(z1 - z0, x1 - x0);
      const seg = new THREE.Group();
      seg.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
      seg.rotation.y = -ang;
      const wall = new THREE.Mesh(new THREE.BoxGeometry(len + 0.2, 0.52, 0.28), railMat);
      wall.position.y = 0.26;
      const strip = new THREE.Mesh(new THREE.BoxGeometry(len + 0.22, 0.06, 0.32), rimMat);
      strip.position.y = 0.55;
      seg.add(wall, strip);
      grp.add(seg);

      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.95, 10), postMat);
      post.position.set(x0, 0.475, z0);
      grp.add(post);
    }

    return grp;
  }

  function addProp(list, obj) {
    rootGrp.add(obj);
    list.push(obj);
    return obj;
  }

  async function mountTutorial(hostEl, demoId, opts = {}) {
    if (!attachToHost(hostEl)) return;
    const seq = ++tutReqSeq;
    currentMode = 'tutorial';
    scene.background = new THREE.Color(0xdbeafe); // Bright sunlit sky matching stage.js!
    const meta = TUTORIAL_DEMOS.find((d) => d.id === demoId) || TUTORIAL_DEMOS[0];
    clearRoot();
    orbitYaw = 0.0;
    targetOrbitYaw = 0.0;

    const modeVariant = meta.id === 'mode_payload' ? 'payload' : (meta.id === 'mode_crown' ? 'crown' : 'classic');
    const arenaRadius = meta.id === 'mode_payload' ? 14.5 : (meta.id === 'ult_laser' ? 13.5 : (meta.id === 'mode_crown' ? 11.5 : 9.6));
    rootGrp.add(buildAuthenticArenaFloor(modeVariant, arenaRadius));

    // Decide hero/ally/enemy loadouts per demo
    let heroCfg = { name: 'Neon', body: 1, main: 0, sub: 2, team: 0 };
    let allyCfg = null;
    let enemyCfg = { name: 'Terra', body: 1, main: 0, sub: 0, team: 1 };
    let enemy2Cfg = null;

    if (meta.id === 'wep_sniper' || meta.id === 'skill_double') {
      heroCfg = { name: 'Neon', body: 1, main: 1, sub: 0, team: 0 };
      if (meta.id === 'skill_double') enemy2Cfg = { name: 'Step5', body: 1, main: 0, sub: 0, team: 1 };
    } else if (meta.id === 'wep_blade' || meta.id === 'skill_empower' || meta.id === 'move_stealth') {
      heroCfg = { name: 'Neon', body: 2, main: 2, sub: 0, team: 0 };
    } else if (meta.id === 'wep_staff' || meta.id === 'skill_trap') {
      heroCfg = { name: 'Neon', body: 1, main: 3, sub: 0, team: 0 };
      allyCfg = { name: 'Sol', body: 0, main: 2, sub: 0, team: 0 };
    } else if (meta.id === 'def_shield' || meta.id === 'ult_laser' || meta.id === 'ult_bless') {
      heroCfg = { name: 'Neon', body: 1, main: 0, sub: 3, team: 0 };
      allyCfg = { name: 'Sol', body: 1, main: 0, sub: 0, team: 0 };
      if (meta.id === 'def_shield') enemyCfg = { name: 'Terra', body: 2, main: 2, sub: 0, team: 1 };
    } else if (meta.id === 'ult_death') {
      heroCfg = { name: 'Neon', body: 1, main: 0, sub: 2, team: 0 };
      enemyCfg = { name: 'Terra', body: 1, main: 0, sub: 0, team: 1 };
      enemy2Cfg = { name: 'Step5', body: 0, main: 2, sub: 0, team: 1 };
    } else if (meta.id === 'mode_crown') {
      heroCfg = { name: 'Neon', body: 1, main: 2, sub: 0, team: 0 };
      enemyCfg = { name: 'Terra', body: 1, main: 0, sub: 0, team: 1 };
      enemy2Cfg = { name: 'Step5', body: 2, main: 1, sub: 0, team: 2 };
    } else if (meta.id === 'mode_payload' || meta.id === 'mode_classic') {
      heroCfg = { name: 'Neon', body: 0, main: 2, sub: 0, team: 0 };
      allyCfg = { name: 'Sol', body: 1, main: 0, sub: 3, team: 0 };
      enemyCfg = { name: 'Terra', body: 1, main: 1, sub: 0, team: 1 };
    }

    const actors = await Promise.all([
      makeMiniActor(heroCfg),
      allyCfg ? makeMiniActor(allyCfg) : null,
      enemyCfg ? makeMiniActor(enemyCfg) : null,
      enemy2Cfg ? makeMiniActor(enemy2Cfg) : null,
    ]);
    if (seq !== tutReqSeq || currentMode !== 'tutorial') return;

    const [hero, ally, enemy, enemy2] = actors;
    if (hero) rootGrp.add(hero.grp);
    if (ally) rootGrp.add(ally.grp);
    if (enemy) rootGrp.add(enemy.grp);
    if (enemy2) rootGrp.add(enemy2.grp);

    // Decorative authentic background wood crates for non-mode combat demos (framing like a real map!)
    const extras = [];
    if (!meta.id.startsWith('mode_') && meta.id !== 'move_dash' && meta.id !== 'ult_laser' && meta.id !== 'ult_death') {
      const c1 = addProp(extras, buildCrateWall(2.4, 1.2, 1.35));
      c1.position.set(-4.6, 0, -3.8);
      const c2 = addProp(extras, buildCrateWall(2.4, 1.2, 1.35));
      c2.position.set(4.6, 0, -3.8);
    }

    const props = {};
    if (meta.id === 'wep_energy' || meta.id === 'skill_overload') {
      props.bolts = [];
      const projKind = meta.id === 'skill_overload' ? 'overload' : 'energy';
      for (let i = 0; i < 3; i++) {
        props.bolts.push(addProp(extras, buildGameProjMesh(projKind, 0)));
      }
      props.slowRing = addProp(extras, makeFlatRing(0.45, 0.72, 0x38bdf8, 0.75));
      props.overloadAura = addProp(extras, makeFlatRing(0.5, 0.72, 0xfacc15, 0.85));
    } else if (meta.id === 'wep_sniper' || meta.id === 'skill_double') {
      props.aimLine = addProp(extras, new THREE.Mesh(
        new THREE.PlaneGeometry(7.2, 0.045),
        new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false })
      ));
      props.aimLine.rotation.x = -Math.PI / 2;
      props.shot1 = addProp(extras, buildGameProjMesh('sniper', 0));
      props.shot2 = addProp(extras, buildGameProjMesh('pierce', 0));
      props.grievRing = addProp(extras, makeFlatRing(0.45, 0.72, 0xf43f5e, 0.82));
    } else if (meta.id === 'wep_blade' || meta.id === 'skill_empower') {
      props.arc = addProp(extras, new THREE.Mesh(
        new THREE.RingGeometry(0.25, 1.55, 28, 1, -Math.PI * 0.42, Math.PI * 0.84),
        new THREE.MeshBasicMaterial({ color: meta.id === 'skill_empower' ? 0xfacc15 : 0x38bdf8, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false })
      ));
      props.arc.rotation.x = -Math.PI / 2;
      props.enemyBolts = [
        addProp(extras, buildGameProjMesh('energy', 1)),
        addProp(extras, buildGameProjMesh('energy', 1)),
      ];
    } else if (meta.id === 'wep_staff' || meta.id === 'skill_trap') {
      props.healBeam = addProp(extras, new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.06, 1, 10),
        new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.85 })
      ));
      props.healBeam.rotation.z = Math.PI / 2;
      props.trapWarn = addProp(extras, makeFlatRing(0.1, 1.25, 0xfacc15, 0.36));
      props.trapBorder = addProp(extras, makeFlatRing(1.18, 1.32, 0xfacc15, 0.92));
      props.trapBurst = addProp(extras, makeFlatRing(0.15, 1.45, 0x4ade80, 0.75));
      props.staffFlare = addProp(extras, new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 14, 10),
        new THREE.MeshBasicMaterial({ color: 0x86efac, transparent: true, opacity: 0.9, depthWrite: false })
      ));
    } else if (meta.id === 'move_dash') {
      // Sunlit crystal water river with sandy bed & stone edge
      const poolBed = addProp(extras, makeBox(2.4, 0.04, 7.2, 0xd6b588, { roughness: 0.9 }));
      poolBed.position.set(0, 0.015, 0);
      props.water = addProp(extras, makeBox(2.2, 0.06, 7.0, 0x0ea5e9, { transparent: true, opacity: 0.72, emissive: 0x0284c7, emissiveIntensity: 0.35 }));
      props.water.position.set(0, 0.04, 0);
      props.dashGhost = addProp(extras, makeFlatRing(0.32, 0.65, 0x38bdf8, 0.85));
    } else if (meta.id === 'move_stealth') {
      props.deathOrb = addProp(extras, buildGameProjMesh('death', 1));
      props.slashArc = addProp(extras, new THREE.Mesh(
        new THREE.RingGeometry(0.25, 1.45, 24, 1, -Math.PI * 0.42, Math.PI * 0.84),
        new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false })
      ));
      props.slashArc.rotation.x = -Math.PI / 2;
    } else if (meta.id === 'move_haste') {
      props.hasteRings = [
        addProp(extras, makeFlatRing(0.42, 0.68, 0xfacc15, 0.82)),
        addProp(extras, makeFlatRing(0.42, 0.68, 0x38bdf8, 0.7)),
      ];
    } else if (meta.id === 'def_deflect') {
      props.bolt = addProp(extras, buildGameProjMesh('energy', 1));
      props.reflectedBolt = addProp(extras, buildGameProjMesh('energy', 0));
      props.spark = addProp(extras, makeFlatRing(0.2, 0.78, 0x22d3ee, 0.88));
    } else if (meta.id === 'def_shield') {
      props.beacon = addProp(extras, new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 12, 10),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 1.2 })
      ));
      props.slashArc = addProp(extras, new THREE.Mesh(
        new THREE.RingGeometry(0.3, 1.35, 22, 1, -Math.PI * 0.4, Math.PI * 0.8),
        new THREE.MeshBasicMaterial({ color: 0xfb7185, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false })
      ));
      props.slashArc.rotation.x = -Math.PI / 2;
    } else if (meta.id === 'def_growth') {
      props.rings = [
        addProp(extras, makeFlatRing(0.42, 0.65, 0x4ade80, 0.82)),
        addProp(extras, makeFlatRing(0.55, 0.78, 0x86efac, 0.75)),
      ];
    } else if (meta.id === 'ult_laser') {
      // Real wooden crate wall pierced by the 24m full-arena laser!
      props.wall = addProp(extras, buildCrateWall(1.3, 4.4, 1.6));
      props.wall.position.set(0.2, 0, 0);
      // Exact 3-line dashed laser telegraph (center + 2.0m wide edges)
      const dashTex = makeDashedTex();
      props.warnGrp = addProp(extras, new THREE.Group());
      const lwCenter = new THREE.Mesh(
        new THREE.PlaneGeometry(20, 0.16),
        new THREE.MeshBasicMaterial({ map: dashTex, color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false })
      );
      lwCenter.rotation.x = -Math.PI / 2;
      const lwEdgeL = new THREE.Mesh(
        new THREE.PlaneGeometry(20, 0.09),
        new THREE.MeshBasicMaterial({ map: dashTex, color: 0x38bdf8, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false })
      );
      lwEdgeL.rotation.x = -Math.PI / 2;
      lwEdgeL.position.z = 1.0;
      const lwEdgeR = lwEdgeL.clone();
      lwEdgeR.position.z = -1.0;
      props.warnGrp.add(lwCenter, lwEdgeL, lwEdgeR);
      props.dashTex = dashTex;

      // Real dual-layer wide beam (outer 2.0m blue + core 0.72m pure white, full arena span!)
      props.beamGrp = addProp(extras, new THREE.Group());
      const outer = new THREE.Mesh(
        new THREE.PlaneGeometry(20, 2.0),
        new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.52, side: THREE.DoubleSide, depthWrite: false })
      );
      outer.rotation.x = -Math.PI / 2;
      const core = new THREE.Mesh(
        new THREE.PlaneGeometry(20, 0.72),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false })
      );
      core.rotation.x = -Math.PI / 2;
      core.position.y = 0.03;
      props.beamGrp.add(outer, core);

      props.allyBoltNormal = addProp(extras, buildGameProjMesh('energy', 0));
      props.allyBoltOver = addProp(extras, buildGameProjMesh('overload', 0));
      props.allyHasteRing = addProp(extras, makeFlatRing(0.45, 0.72, 0xfacc15, 0.86));
    } else if (meta.id === 'ult_death') {
      props.wall = addProp(extras, buildCrateWall(1.4, 4.2, 1.6));
      props.wall.position.set(0, 0, 0);
      props.orb = addProp(extras, buildGameProjMesh('death', 0));
      props.blockBurst = addProp(extras, makeFlatRing(0.25, 0.95, 0xe879f9, 0.88));
    } else if (meta.id === 'ult_phantom') {
      props.blinkRing = addProp(extras, makeFlatRing(0.35, 0.75, 0xc084fc, 0.85));
      props.slashArc = addProp(extras, new THREE.Mesh(
        new THREE.RingGeometry(0.3, 1.45, 22, 1, -Math.PI * 0.4, Math.PI * 0.8),
        new THREE.MeshBasicMaterial({ color: 0xe879f9, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false })
      ));
      props.slashArc.rotation.x = -Math.PI / 2;
    } else if (meta.id === 'ult_bless') {
      props.pillar1 = addProp(extras, new THREE.Mesh(
        new THREE.CylinderGeometry(0.62, 0.75, 2.6, 20, 1, true),
        new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false })
      ));
      props.pillar2 = addProp(extras, new THREE.Mesh(
        new THREE.CylinderGeometry(0.75, 0.9, 2.9, 20, 1, true),
        new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.48, side: THREE.DoubleSide, depthWrite: false })
      ));
      props.enemyShot = addProp(extras, buildGameProjMesh('sniper', 1));
    } else if (meta.id === 'mode_classic') {
      props.zone = addProp(extras, makeFlatRing(2.3, 2.52, 0x38bdf8, 0.9));
      props.zone.position.y = 0.03;
      const zFill = addProp(extras, new THREE.Mesh(
        new THREE.CircleGeometry(2.3, 48),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.16, depthWrite: false })
      ));
      zFill.rotation.x = -Math.PI / 2;
      zFill.position.y = 0.02;
      props.scanGrp = addProp(extras, new THREE.Group());
      props.scanGrp.position.y = 0.035;
      for (let a = 0; a < 4; a++) {
        const arc = new THREE.Mesh(
          new THREE.RingGeometry(1.9, 2.12, 18, 1, (a * Math.PI) / 2, Math.PI / 4),
          new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.65, side: THREE.DoubleSide, depthWrite: false })
        );
        arc.rotation.x = -Math.PI / 2;
        props.scanGrp.add(arc);
      }
      const crateL = addProp(extras, buildCrateWall(2.6, 1.3, 1.45));
      crateL.position.set(-4.2, 0, -2.5);
      const crateR = addProp(extras, buildCrateWall(2.6, 1.3, 1.45));
      crateR.position.set(4.2, 0, 2.5);
      props.hpGem = addProp(extras, new THREE.Mesh(
        new THREE.OctahedronGeometry(0.32, 0),
        new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x16a34a, emissiveIntensity: 0.9 })
      ));
      props.hpGem.position.set(-4.8, 0.55, 0.5);
      props.spGem = addProp(extras, new THREE.Mesh(
        new THREE.OctahedronGeometry(0.32, 0),
        new THREE.MeshStandardMaterial({ color: 0xfacc15, emissive: 0xd97706, emissiveIntensity: 0.9 })
      ));
      props.spGem.position.set(4.8, 0.55, -0.5);
    } else if (meta.id === 'mode_payload') {
      // Real Payload V3 proportions! Cart radius 0.925m, push ring 3.88m, Mortar blast radius 6.25m (250 grid)!
      const trackBed = addProp(extras, makeBox(18.0, 0.04, 1.5, 0x334155, { roughness: 0.75 }));
      trackBed.position.set(0, 0.02, 0.6);
      const railA = addProp(extras, makeBox(18.0, 0.05, 0.14, 0x94a3b8, { metalness: 0.6 }));
      railA.position.set(0, 0.045, 0.15);
      const railB = railA.clone();
      railB.position.z = 1.05;
      addProp(extras, railB);

      props.cart = addProp(extras, createDetailedCartMesh(0.925, 3.88));
      props.turret = addProp(extras, createDetailedTurretMesh());
      props.turret.position.set(5.4, 0, -4.2);
      props.turretBolt = addProp(extras, buildGameProjMesh('sentry_high', 1));

      // True-to-game 6.25m radius Mortar blast telegraph + shrinking inner ring + parabolic shell + explosion!
      const MORTAR_R = 6.25;
      props.mortarOuter = addProp(extras, makeFlatRing(MORTAR_R - 0.18, MORTAR_R, 0xef4444, 0.92));
      props.mortarFill = addProp(extras, new THREE.Mesh(
        new THREE.CircleGeometry(MORTAR_R - 0.18, 64),
        new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.15, side: THREE.DoubleSide, depthWrite: false })
      ));
      props.mortarFill.rotation.x = -Math.PI / 2;
      props.mortarShrink = addProp(extras, makeFlatRing(0.88, 1.0, 0xfacc15, 0.9));
      props.mortarShell = addProp(extras, new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 12, 10),
        new THREE.MeshStandardMaterial({ color: 0xf97316, emissive: 0xfacc15, emissiveIntensity: 1.4 })
      ));
      props.mortarBurst = addProp(extras, new THREE.Mesh(
        new THREE.CircleGeometry(MORTAR_R, 64),
        new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false })
      ));
      props.mortarBurst.rotation.x = -Math.PI / 2;
    } else if (meta.id === 'mode_crown') {
      // Real Crown Lake V3b: center island r<=2.8m, annular lake 2.8m..5.2m, outer grass shore r>5.2m, 3 stone bridges!
      const lake = addProp(extras, makeFlatRing(2.8, 5.2, 0x0284c7, 0.78));
      lake.position.y = 0.024;
      props.lakeRipple = addProp(extras, makeFlatRing(3.85, 4.08, 0x7dd3fc, 0.55));
      props.lakeRipple.position.y = 0.032;
      for (const rimR of [2.8, 5.2]) {
        const rim = addProp(extras, makeFlatRing(rimR - 0.1, rimR + 0.1, 0x94a3b8, 0.9));
        rim.position.y = 0.028;
      }
      const deckMat = new THREE.MeshStandardMaterial({ color: 0xd6d3d1, roughness: 0.78 });
      const railMat = new THREE.MeshStandardMaterial({ color: 0x78716c, roughness: 0.72 });
      const lampMat = new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xf59e0b, emissiveIntensity: 1.0 });
      for (const deg of [90, 210, 330]) {
        const rad = (deg * Math.PI) / 180;
        const bGrp = new THREE.Group();
        bGrp.position.set(Math.cos(rad) * 4.0, 0.055, Math.sin(rad) * 4.0);
        bGrp.rotation.y = -rad;
        const deck = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.12, 1.5), deckMat);
        bGrp.add(deck);
        for (const sz of [-0.68, 0.68]) {
          const rail = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.2, 0.14), railMat);
          rail.position.set(0, 0.1, sz);
          const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), lampMat);
          lamp.position.set(0, 0.34, sz);
          bGrp.add(rail, lamp);
        }
        addProp(extras, bGrp);
      }
      // Solid-land 3D grass stealth bush on outer shore (angle 170°, r = 6.3m — completely on land, NOT in lake!)
      const bushAng = (170 * Math.PI) / 180;
      const bx = Math.cos(bushAng) * 6.3;
      const bz = Math.sin(bushAng) * 6.3;
      const moss = addProp(extras, new THREE.Mesh(
        new THREE.CircleGeometry(1.35, 32),
        new THREE.MeshBasicMaterial({ color: 0x0f3d21, transparent: true, opacity: 0.65, side: THREE.DoubleSide, depthWrite: false })
      ));
      moss.rotation.x = -Math.PI / 2;
      moss.position.set(bx, 0.026, bz);
      const mossRing = addProp(extras, makeFlatRing(1.26, 1.36, 0x4ade80, 0.72));
      mossRing.position.set(bx, 0.032, bz);
      props.bushCenter = new THREE.Vector3(bx, 0, bz);
      for (const [ox, oz, sc] of [[0, 0, 1.25], [0.55, 0.35, 1.05], [-0.55, 0.3, 1.1], [0.45, -0.5, 1.0], [-0.45, -0.45, 1.05]]) {
        const cl = addProp(extras, createGrassClumpMesh());
        cl.position.set(bx + ox, 0.02, bz + oz);
        cl.scale.setScalar(sc);
      }
      props.crown = addProp(extras, createDetailedCrownMesh());
      props.crownAura = addProp(extras, makeFlatRing(0.45, 0.72, 0xfacc15, 0.88));
    }

    tutState = {
      meta,
      hero,
      ally,
      enemy,
      enemy2,
      props,
      elapsed: 0,
      onOverlay: opts.onOverlay || null,
    };
  }

  function replayTutorialDemo() {
    if (tutState) tutState.elapsed = 0;
  }

  function setTutorialSpeed(spd) {
    tutSpeed = Number(spd) > 0 ? Number(spd) : 1.0;
  }

  function tickTutorial(_now, dt) {
    if (!tutState) return;
    const { meta, hero, ally, enemy, enemy2, props } = tutState;
    tutState.elapsed = (tutState.elapsed + dt * tutSpeed) % meta.duration;
    const t = tutState.elapsed;
    const p = t / meta.duration;

    orbitYaw = lerp(orbitYaw, targetOrbitYaw, Math.min(1, dt * 10));
    const isPayloadMode = meta.id === 'mode_payload';
    const isLaser = meta.id === 'ult_laser';
    const camDist = isPayloadMode ? 19.2 : (isLaser ? 13.8 : (meta.id === 'mode_crown' ? 12.6 : 10.2));
    const camY = isPayloadMode ? 13.5 : (isLaser ? 8.8 : (meta.id === 'mode_crown' ? 8.4 : 6.6));
    camera.position.set(Math.sin(orbitYaw) * camDist, camY, Math.cos(orbitYaw) * camDist);
    camera.lookAt(0, 0.5, 0);

    // Reset per-frame actor overlays & leg pose
    const actorHp = new Map();
    const defaultMaxHp = (a) => (a.rad > 0.3 ? 150 : (a.rad < 0.2 ? 60 : 100));
    for (const a of [hero, ally, enemy, enemy2]) {
      if (!a) continue;
      a.grp.visible = true;
      a.shieldDome.visible = false;
      a.defArc.visible = false;
      a.stunStars.visible = false;
      a.deathMark.visible = false;
      a.phantomLock.visible = false;
      setActorOpacity(a, 1);
      if (a.mainWep?.empGlow) a.mainWep.empGlow.visible = false;
      if (a.parts?.footA) a.parts.footA.rotation.x = 0;
      if (a.parts?.footB) a.parts.footB.rotation.x = 0;
      setActorArmPose(a, IDLE_ARM_ANGLE[a.main] ?? -0.95, IDLE_ARM_ANGLE[a.sub] ?? -0.55);
      const mh = defaultMaxHp(a);
      actorHp.set(a, { hp: mh, maxHp: mh, shield: 0, team: a.teamCol.getHex() === 0xe11d48 ? 1 : (a.teamCol.getHex() === 0x16a34a ? 2 : 0) });
    }
    const setHp = (a, hp, shield = 0, maxHp = null) => {
      if (!a || !actorHp.has(a)) return;
      const st = actorHp.get(a);
      if (maxHp != null) st.maxHp = maxHp;
      st.hp = Math.max(0, Math.min(st.maxHp, hp));
      st.shield = Math.max(0, shield);
      if (st.hp <= 0) a.grp.visible = false;
    };
    const setWalkLegs = (a, phase, speed = 1) => {
      if (!a?.parts) return;
      const sw = Math.sin(phase * 8 * speed) * 0.58 * Math.min(1, speed);
      if (a.parts.footA) a.parts.footA.rotation.x = sw;
      if (a.parts.footB) a.parts.footB.rotation.x = -sw;
    };

    const callouts = [];
    const addTag = (worldPos, text, cls = 'info') => {
      const pt = projectToHost(worldPos);
      if (pt) callouts.push({ x: pt.x, y: pt.y, text, cls });
    };
    const faceTo = (actor, tx, tz) => {
      if (!actor) return;
      actor.grp.rotation.y = -Math.atan2(tz - actor.grp.position.z, tx - actor.grp.position.x);
    };

    if (meta.id === 'wep_energy' || meta.id === 'skill_overload') {
      const isOver = meta.id === 'skill_overload';
      hero.grp.position.set(-3.2, 0, 0);
      // 敌方沿赛道步行移动，被命中后明显变慢（20% / 30% 减速）且护盾与本体 50/50 同步掉血！
      const stepHit1 = 0.28;
      const stepHit2 = isOver ? 0.50 : 0.62;
      const stepHit3 = isOver ? 0.72 : 0.90;
      const slowMul = isOver ? 0.45 : 0.62; // 略微放大视觉对比让减速一眼看清
      const ez = p < stepHit1
        ? lerp(-2.2, -0.5, p / stepHit1)
        : lerp(-0.5, -0.5 + (1 - stepHit1) * 4.2 * slowMul, (p - stepHit1) / (1 - stepHit1));
      enemy.grp.position.set(2.8, 0, ez);
      faceTo(hero, 2.8, ez);
      faceTo(enemy, 2.8, ez + 2);
      setWalkLegs(enemy, t, p < stepHit1 ? 1.15 : slowMul);
      // 稳定平举瞄准，仅发弹瞬间有轻微后坐力（不连续上下晃手）
      const fireTimes = isOver ? [0.06, 0.28, 0.50] : [0.06, 0.40, 0.70];
      let kick = 0;
      for (const ft of fireTimes) {
        if (p >= ft && p < ft + 0.08) kick = Math.sin(((p - ft) / 0.08) * Math.PI) * 0.14;
      }
      setActorArmPose(hero, -Math.PI / 2 - kick, -0.45);
      const hits = (p >= stepHit1 ? 1 : 0) + (p >= stepHit2 ? 1 : 0) + (p >= stepHit3 ? 1 : 0);
      const perDmg = isOver ? 14 : 10;
      const curSh = Math.max(0, 30 - hits * (perDmg / 2));
      const curHp = 100 - hits * (perDmg / 2);
      setHp(enemy, curHp, curSh, 100);
      enemy.shieldDome.visible = curSh > 0;
      props.overloadAura.visible = isOver;
      props.overloadAura.position.set(-3.2, 0.04, 0);
      props.overloadAura.rotation.z = t * 3;
      if (isOver && hero.mainWep?.empGlow) hero.mainWep.empGlow.visible = true;

      const muzzle = getWeaponMuzzleWorld(hero, true, 0);
      props.bolts.forEach((b, i) => {
        const ft = fireTimes[i];
        const bp = (p - ft) / 0.22;
        const active = bp >= 0 && bp <= 1;
        b.visible = active;
        if (active) {
          b.position.set(lerp(muzzle.x, 2.6, bp), muzzle.y, lerp(muzzle.z, ez, bp));
          if (b.userData.overGrp) {
            b.userData.overGrp.rotation.y = t * 6;
            b.userData.overGrp.rotation.x = t * 4;
          }
        }
      });
      props.slowRing.visible = hits > 0;
      props.slowRing.position.set(2.8, 0.04, ez);
      if (isOver) addTag(new THREE.Vector3(-3.2, 2.15, 0), '过载武器 · 14伤 / CD 0.6s', 'gold');
      if (hits > 0) addTag(new THREE.Vector3(2.8, 2.35, ez), isOver ? '护盾/血 50/50 掉血 · 移速 -30%' : '护盾/血 50/50 掉血 · 移速 -20%', 'warn');
      else addTag(new THREE.Vector3(2.8, 2.35, ez), '正常移速前进中...', 'info');
    } else if (meta.id === 'wep_sniper' || meta.id === 'skill_double') {
      const isDouble = meta.id === 'skill_double';
      hero.grp.position.set(-3.6, 0, 0);
      enemy.grp.position.set(1.2, 0, 0);
      faceTo(hero, 1.2, 0);
      faceTo(enemy, -3.6, 0);
      setActorArmPose(hero, -Math.PI / 2, -0.45);
      if (isDouble && enemy2) {
        enemy2.grp.position.set(3.5, 0, 0);
        faceTo(enemy2, -3.6, 0);
        enemy.defArc.visible = true;
        if (hero.mainWep?.empGlow) hero.mainWep.empGlow.visible = true;
      }
      const muzzle = getWeaponMuzzleWorld(hero, true, 1);
      const charging = p < 0.42;
      const fire1 = p >= 0.42 && p < 0.60;
      const fire2 = isDouble && p >= 0.64 && p < 0.88;
      props.aimLine.visible = charging || (isDouble && p >= 0.56 && p < 0.65);
      props.aimLine.position.set(muzzle.x + 3.6, muzzle.y, muzzle.z);
      props.aimLine.scale.y = charging ? lerp(2.0, 0.55, p / 0.42) : 0.75;
      props.shot1.visible = fire1;
      if (fire1) {
        props.shot1.position.set(lerp(muzzle.x, 1.2, (p - 0.42) / 0.18), muzzle.y, muzzle.z);
        props.shot1.rotation.y = 0;
      }
      props.shot2.visible = fire2;
      if (fire2) {
        props.shot2.position.set(lerp(muzzle.x, 3.8, (p - 0.64) / 0.24), muzzle.y, muzzle.z);
        props.shot2.rotation.y = 0;
      }
      if (!isDouble) {
        setHp(enemy, p >= 0.58 ? 65 : 100, 0, 100);
      } else {
        // 首枪被偏转盾挡下80%仅伤7，二枪橙金穿透无视反弹穿盾造伤21，再穿后排衰减60%造伤13
        const e1Hp = p >= 0.74 ? 72 : (p >= 0.58 ? 93 : 100);
        const e2Hp = p >= 0.84 ? 87 : 100;
        setHp(enemy, e1Hp, 0, 100);
        setHp(enemy2, e2Hp, 0, 100);
      }
      props.grievRing.visible = p >= 0.58;
      props.grievRing.position.set(1.2, 0.05, 0);
      if (charging) addTag(new THREE.Vector3(-3.6, 2.15, 0), '蓄力瞄准 (第8~15刻可早射)', 'info');
      if (p >= 0.58) addTag(new THREE.Vector3(1.2, 2.35, 0), isDouble ? '二枪橙金穿透偏转盾!' : '35 伤 + 40% 重伤减疗', 'bad');
      if (isDouble && p >= 0.82) addTag(new THREE.Vector3(3.5, 2.25, 0), '穿后排衰减 ×60%', 'gold');
    } else if (meta.id === 'wep_blade' || meta.id === 'skill_empower') {
      const isEmp = meta.id === 'skill_empower';
      enemy.grp.position.set(1.6, 0, 0);
      if (!isEmp) {
        enemy.grp.rotation.y = 0; // 敌方背对 -X，英雄直线贴背挥刀（不走奇怪S形）
        const approach = smoothstep(0.05, 0.50, p);
        const hx = lerp(-2.6, 0.45, approach);
        hero.grp.position.set(hx, 0, 0);
        faceTo(hero, 1.6, 0);
        if (approach < 0.98) setWalkLegs(hero, t, p >= 0.28 ? 0.55 : 1.0);
        const winding = p >= 0.28 && p < 0.48;
        const slashing = p >= 0.48 && p <= 0.74;
        if (winding) setActorArmPose(hero, -2.65, -0.45, 0, 0, -0.35);
        else if (slashing) {
          const sp = (p - 0.48) / 0.26;
          setActorArmPose(hero, lerp(-2.45, 0.55, sp), -0.45, 0, 0, lerp(-0.55, 0.72, sp));
        }
        setHp(enemy, p >= 0.56 ? 48 : 100, 0, 100);
        props.arc.visible = slashing;
        props.arc.position.set(hero.grp.position.x + 0.12, 0.65, 0);
        props.arc.rotation.z = -((p - 0.48) / 0.26) * 0.55;
        props.enemyBolts.forEach((b) => { b.visible = false; });
        if (winding) addTag(new THREE.Vector3(hx, 2.0, 0), '前摇半速走位 (移速×0.5)', 'info');
        if (p >= 0.56) addTag(new THREE.Vector3(1.6, 2.35, 0), '1.5× 背刺暴击! (-52.5 HP)', 'gold');
      } else {
        if (hero.mainWep?.empGlow) hero.mainWep.empGlow.visible = true;
        faceTo(enemy, -2.5, 0);
        setActorArmPose(enemy, -Math.PI / 2, -0.45);
        const approach = smoothstep(0.06, 0.50, p);
        const hx = lerp(-2.8, 0.42, approach);
        hero.grp.position.set(hx, 0, 0);
        faceTo(hero, 1.6, 0);
        if (approach < 0.98) setWalkLegs(hero, t, 1.3);
        const slashing = p >= 0.48 && p <= 0.76;
        if (p >= 0.3 && p < 0.48) setActorArmPose(hero, -2.65, -0.45, 0, 0, -0.35);
        else if (slashing) {
          const sp = (p - 0.48) / 0.28;
          setActorArmPose(hero, lerp(-2.45, 0.55, sp), -0.45, 0, 0, lerp(-0.55, 0.72, sp));
        }
        setHp(hero, p >= 0.56 ? 55 : 35, 0, 60);
        setHp(enemy, p >= 0.56 ? 45 : 100, 0, 100);
        const eMuzzle = getWeaponMuzzleWorld(enemy, true, 0);
        props.enemyBolts.forEach((b, i) => {
          const bp = clamp01((p - i * 0.14) / 0.50);
          b.visible = p >= i * 0.14 && p < 0.54;
          b.position.set(lerp(eMuzzle.x, hx + 0.75, bp), eMuzzle.y, (i - 0.5) * 0.3);
        });
        props.arc.visible = slashing;
        props.arc.position.set(hx + 0.15, 0.65, 0);
        enemy.stunStars.visible = p >= 0.56;
        enemy.stunStars.rotation.y = t * 5;
        if (p < 0.48) addTag(new THREE.Vector3(hx, 2.05, 0), '强力击 +25% 移速突进', 'gold');
        if (p >= 0.56) addTag(new THREE.Vector3(1.6, 2.35, 0), '斩碎弹道 + 眩晕 + 吸血 +20!', 'gold');
      }
    } else if (meta.id === 'wep_staff' || meta.id === 'skill_trap') {
      const isTrap = meta.id === 'skill_trap';
      hero.grp.position.set(-2.8, 0, 0.3);
      ally.grp.position.set(0.6, 0, -0.35);
      enemy.grp.position.set(1.85, 0, 0.55);
      faceTo(hero, 1.0, 0);
      faceTo(ally, 1.85, 0.55);
      faceTo(enemy, 0.6, -0.35);
      if (!isTrap) {
        const castPhase = p >= 0.22 && p <= 0.85;
        setActorArmPose(hero, castPhase ? -1.85 : -Math.PI / 2, -0.45, 0, 0, 0, 0, castPhase);
        setHp(ally, p >= 0.36 ? 110 : 90, 0, 150);
        const staffTip = getWeaponMuzzleWorld(hero, true, 3);
        const allyMid = new THREE.Vector3(ally.grp.position.x, ally.topY * 0.55, ally.grp.position.z);
        props.healBeam.visible = castPhase;
        props.healBeam.position.lerpVectors(staffTip, allyMid, 0.5);
        props.healBeam.scale.set(1, staffTip.distanceTo(allyMid), 1);
        props.healBeam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), allyMid.clone().sub(staffTip).normalize());
        props.staffFlare.visible = castPhase;
        props.staffFlare.position.copy(staffTip);
        props.staffFlare.scale.setScalar(0.8 + Math.sin(t * 14) * 0.35);
        props.trapWarn.visible = false;
        props.trapBorder.visible = false;
        props.trapBurst.visible = p >= 0.32 && p <= 0.85;
        props.trapBurst.position.set(ally.grp.position.x, 0.05, ally.grp.position.z);
        props.trapBurst.scale.setScalar(0.65 + (p - 0.32) * 0.55);
        if (p >= 0.28) addTag(new THREE.Vector3(0.6, 2.55, -0.35), '即时治疗 +20 HP (8+8%最大血)', 'ok');
      } else {
        const winding = p < 0.35;
        const warn = p >= 0.22 && p < 0.58;
        const boom = p >= 0.58;
        const armAng = winding ? lerp(-Math.PI / 2, -2.45, smoothstep(0.02, 0.25, p)) : lerp(-2.45, -Math.PI / 2, smoothstep(0.35, 0.55, p));
        setActorArmPose(hero, armAng, -1.25, 0, 0, 0, 0, p < 0.45);
        setHp(ally, boom ? 108 : 90, 0, 150);
        const staffTip = getWeaponMuzzleWorld(hero, true, 3);
        props.staffFlare.visible = p < 0.45;
        props.staffFlare.position.copy(staffTip);
        props.staffFlare.scale.setScalar(0.9 + Math.sin(t * 18) * 0.45);
        props.healBeam.visible = false;
        props.trapWarn.visible = warn;
        props.trapBorder.visible = warn;
        props.trapWarn.position.set(1.2, 0.04, 0.1);
        props.trapBorder.position.set(1.2, 0.05, 0.1);
        props.trapBurst.visible = boom && p < 0.92;
        props.trapBurst.position.set(1.2, 0.06, 0.1);
        props.trapBurst.scale.setScalar(0.55 + Math.max(0, p - 0.58) * 2.2);
        enemy.stunStars.visible = boom;
        enemy.stunStars.rotation.y = t * 5;
        if (winding) addTag(new THREE.Vector3(-2.8, 2.45, 0.3), '高举法杖施法蓄力', 'ok');
        if (warn) addTag(new THREE.Vector3(1.2, 1.5, 0.1), '0.5s 公开预警圈', 'gold');
        if (boom) {
          addTag(new THREE.Vector3(0.6, 2.55, -0.35), '友军解重伤 + 回血 + 加速30%', 'ok');
          addTag(new THREE.Vector3(1.85, 2.35, 0.55), '敌方眩晕 2 秒!', 'bad');
        }
      }
    } else if (meta.id === 'move_dash') {
      const hx = lerp(-3.0, 2.8, smoothstep(0.28, 0.52, p));
      hero.grp.position.set(hx, 0, 0);
      enemy.grp.position.set(4.0, 0, 0.6);
      faceTo(hero, 4.0, 0);
      faceTo(enemy, hx, 0);
      props.dashGhost.visible = p >= 0.25 && p <= 0.72;
      props.dashGhost.position.set(lerp(-2.5, 2.0, clamp01((p - 0.25) / 0.35)), 0.08, 0);
      addTag(new THREE.Vector3(0, 1.25, 1.8), '阳光水池（不可步行，可冲刺跨越）', 'info');
      if (p >= 0.3 && p <= 0.75) addTag(new THREE.Vector3(hx, 2.2, 0), '冲刺 60 格 · 清减速 + 跨水!', 'gold');
    } else if (meta.id === 'move_stealth') {
      // 两段连贯演示：1) 隐匿脱锁死亡宣告 -> 2) 保持隐身绕至敌人背后 -> 3) 显形背刺暴击！
      enemy.grp.position.set(2.2, 0, 0);
      enemy.grp.rotation.y = Math.PI; // 敌方朝 -X 面向前方，背后是 +X 侧
      const stealthStart = 0.28;
      const uncloakAt = 0.76;
      const inStealth = p >= stealthStart && p < uncloakAt;
      const attacking = p >= uncloakAt;
      if (p < stealthStart) {
        hero.grp.position.set(-2.4, 0, 0);
        faceTo(hero, 2.2, 0);
      } else if (inStealth) {
        // 隐身沿着弧线绕到敌方背后 (+X 侧)
        const fp = smoothstep(stealthStart, uncloakAt, p);
        const hx = lerp(-2.4, 3.35, fp);
        const hz = Math.sin(fp * Math.PI) * 2.1;
        hero.grp.position.set(hx, 0, hz);
        faceTo(hero, 2.2, 0);
        setWalkLegs(hero, t, 1.15);
      } else {
        hero.grp.position.set(3.35, 0, 0);
        faceTo(hero, 2.2, 0);
        const sp = clamp01((p - uncloakAt) / 0.16);
        setActorArmPose(hero, lerp(-2.45, 0.55, sp), -0.45, 0, 0, lerp(-0.55, 0.72, sp));
      }
      if (inStealth) setActorOpacity(hero, 0.26);
      hero.deathMark.visible = p < stealthStart;
      // 敌方从胸口发出的死亡宣告球，在隐匿瞬间失锁消散
      props.deathOrb.visible = p < stealthStart + 0.08;
      const orbP = clamp01(p / 0.36);
      props.deathOrb.position.set(lerp(1.8, -0.8, orbP), enemy.topY * 0.56, 0);
      props.slashArc.visible = attacking && p <= 0.94;
      props.slashArc.position.set(2.85, 0.65, 0);
      props.slashArc.rotation.z = Math.PI;
      setHp(enemy, p >= uncloakAt + 0.06 ? 48 : 100, 0, 100);
      if (p < stealthStart) addTag(new THREE.Vector3(-2.4, 2.35, 0), '被死亡宣告锁定!', 'bad');
      else if (inStealth) addTag(new THREE.Vector3(hero.grp.position.x, 2.1, hero.grp.position.z), '隐匿脱锁 · 隐身绕后接近中...', 'ok');
      else addTag(new THREE.Vector3(2.2, 2.35, 0), '破隐 1.5× 背刺暴击! (-52.5 HP)', 'gold');
    } else if (meta.id === 'move_haste') {
      const ang = p * Math.PI * 2;
      const hx = Math.cos(ang) * 2.8;
      const hz = Math.sin(ang) * 1.9;
      hero.grp.position.set(hx, 0, hz);
      enemy.grp.position.set(0, 0, 0);
      faceTo(hero, Math.cos(ang + 0.3) * 2.8, Math.sin(ang + 0.3) * 1.9);
      faceTo(enemy, hx, hz);
      setWalkLegs(hero, t, 1.5);
      props.hasteRings.forEach((r, i) => {
        r.position.set(hx, 0.1 + i * 0.42, hz);
        r.scale.setScalar(0.85 + Math.sin(t * 9 + i) * 0.18);
      });
      addTag(new THREE.Vector3(hx, 2.25, hz), '疾行 5s · 清减速 +50% 移速拉扯', 'gold');
    } else if (meta.id === 'def_deflect') {
      hero.grp.position.set(-2.0, 0, 0);
      enemy.grp.position.set(2.8, 0, 0);
      faceTo(hero, 2.8, 0);
      faceTo(enemy, -2.0, 0);
      setActorArmPose(enemy, -Math.PI / 2, -0.45);
      const eMuzzle = getWeaponMuzzleWorld(enemy, true, 0);
      const shieldOn = p >= 0.25 && p <= 0.88;
      hero.defArc.visible = shieldOn;
      const hitAt = 0.5;
      props.bolt.visible = p < hitAt;
      props.bolt.position.set(lerp(eMuzzle.x, -1.1, p / hitAt), eMuzzle.y, 0);
      props.reflectedBolt.visible = p >= hitAt && p < 0.92;
      props.reflectedBolt.position.set(lerp(-1.1, 2.8, (p - hitAt) / 0.42), eMuzzle.y, 0);
      props.spark.visible = p >= hitAt - 0.04 && p <= hitAt + 0.14;
      props.spark.position.set(-1.1, eMuzzle.y, 0);
      setHp(hero, p >= hitAt ? 98 : 100, 0, 100);
      setHp(enemy, p >= 0.88 ? 90 : 100, 0, 100);
      if (shieldOn) addTag(new THREE.Vector3(-2.0, 2.3, 0), '偏转力场 · 正面150°减伤80%', 'ok');
      if (p >= hitAt) addTag(new THREE.Vector3(0.9, 1.95, 0), '反弹弹道(+20%速) · 返4s CD!', 'gold');
    } else if (meta.id === 'def_shield') {
      hero.grp.position.set(-2.9, 0, 0.4);
      ally.grp.position.set(0.3, 0, 0);
      enemy.grp.position.set(1.65, 0, 0);
      faceTo(hero, 0.3, 0);
      ally.grp.rotation.y = Math.PI;
      faceTo(enemy, 0.3, 0);
      const shielded = p >= 0.34;
      const slashing = p >= 0.52 && p <= 0.78;
      props.beacon.visible = !shielded;
      const hMuzzle = getWeaponMuzzleWorld(hero, true, 0);
      props.beacon.position.set(lerp(hMuzzle.x, 0.3, p / 0.34), lerp(hMuzzle.y, 1.1, p / 0.34), lerp(hMuzzle.z, 0, p / 0.34));
      const hitDone = p >= 0.62;
      setHp(ally, 100, shielded ? (hitDone ? 0 : 35) : 0, 100);
      ally.shieldDome.visible = shielded && !hitDone;
      props.slashArc.visible = slashing;
      props.slashArc.position.set(1.3, 0.72, 0);
      props.slashArc.rotation.z = Math.PI;
      if (!shielded) addTag(new THREE.Vector3(0.3, 2.25, 0), '0.6s 护盾延迟挂载...', 'info');
      else addTag(new THREE.Vector3(0.3, 2.4, 0), hitDone ? '护盾吃满 35 伤 · 本体 0 伤且免疫背刺!' : '35 临时盾（蓝线框）· 免疫 1.5× 背刺!', 'ok');
    } else if (meta.id === 'def_growth') {
      hero.grp.position.set(-1.2, 0, 0);
      enemy.grp.position.set(3.8, 0, 1.2);
      faceTo(hero, 3.8, 1.2);
      faceTo(enemy, -1.2, 0);
      setHp(hero, 20 + p * 80, 0, 100);
      props.rings.forEach((r, i) => {
        const y = 0.1 + ((p * 2.2 + i * 0.5) % 1) * 1.5;
        r.position.set(-1.2, y, 0);
        r.scale.setScalar(0.8 + (y / 1.5) * 0.35);
      });
      addTag(new THREE.Vector3(-1.2, 2.35, 0), '脱战高速回血 16/s (总 80 HP)', 'ok');
      addTag(new THREE.Vector3(3.8, 2.15, 1.2), '交战受击降为 10/s (总 50 HP)', 'warn');
    } else if (meta.id === 'ult_laser') {
      // 同屏演示：1) 胸口发射穿墙三线预警+宽激光 2) 友军踩束获+20%加速与叠盾 3) 友军能量弹穿束升级过载弹！
      hero.grp.position.set(-6.0, 0, 0);
      enemy.grp.position.set(4.8, 0, 0);
      faceTo(hero, 4.8, 0);
      faceTo(enemy, -6.0, 0);
      setActorArmPose(hero, -Math.PI / 2, -Math.PI / 2);

      const beamY = hero.topY * 0.56; // 始终从胸口高度发射！
      const warn = p < 0.30;
      const fire = p >= 0.30;

      // 友军从光束下方走进光束内，吃满盾+加速后再向敌方射出穿束能量弹
      const az = fire ? lerp(2.2, 0.25, smoothstep(0.30, 0.52, p)) : 2.2;
      const ax = fire ? lerp(-3.0, -1.6, smoothstep(0.42, 0.92, p)) : -3.0;
      ally.grp.position.set(ax, 0, az);
      faceTo(ally, 4.8, 0);
      setActorArmPose(ally, -Math.PI / 2, -0.45);
      if (fire) setWalkLegs(ally, t, 1.35);

      const allyInBeam = fire && Math.abs(az) < 1.1;
      const allySh = allyInBeam ? Math.min(25, Math.round((p - 0.38) * 70)) : 0;
      setHp(ally, 100, Math.max(0, allySh), 100);
      ally.shieldDome.visible = allySh > 0;
      props.allyHasteRing.visible = allyInBeam;
      props.allyHasteRing.position.set(ax, 0.05, az);

      // 敌方被激光持续灼烧至阵亡
      const eHp = fire ? Math.max(0, 100 - (p - 0.30) * 190) : 100;
      setHp(enemy, eHp, 0, 100);

      props.dashTex.offset.x = -(t * 1.8) % 1;
      props.warnGrp.visible = warn;
      props.warnGrp.position.set(hero.grp.position.x + 10.3, beamY, 0);
      props.beamGrp.visible = fire;
      props.beamGrp.position.set(hero.grp.position.x + 10.3, beamY, 0);

      const aMuzzle = getWeaponMuzzleWorld(ally, true, 0);
      const boltP = fire ? clamp01((p - 0.44) / 0.48) : 0;
      const crossed = boltP >= 0.22;
      const bx = lerp(aMuzzle.x, 4.8, boltP);
      const bz = lerp(aMuzzle.z, 0, boltP);
      props.allyBoltNormal.visible = fire && boltP > 0 && !crossed;
      props.allyBoltOver.visible = fire && crossed && boltP < 0.98;
      props.allyBoltNormal.position.set(bx, beamY, bz);
      props.allyBoltOver.position.set(bx, beamY, bz);
      if (props.allyBoltOver.userData.overGrp) {
        props.allyBoltOver.userData.overGrp.rotation.y = t * 7;
        props.allyBoltOver.userData.overGrp.rotation.x = t * 5;
      }

      if (warn) addTag(new THREE.Vector3(0.2, 2.5, 0), '1s 三线虚线预警 (穿墙 1400 格)', 'gold');
      if (fire) {
        if (allyInBeam) addTag(new THREE.Vector3(ax, 2.45, az), '友军入束：+20% 移速 + 叠盾!', 'ok');
        if (eHp > 0) addTag(new THREE.Vector3(4.8, 2.4, 0), '穿墙贯穿 · 10伤/刻!', 'bad');
        else addTag(new THREE.Vector3(4.8, 1.6, 0), '击杀目标!', 'bad');
        if (crossed && boltP < 0.95) addTag(new THREE.Vector3(bx, 1.9, bz), '能量弹穿束 → 过载弹!', 'gold');
      }
    } else if (meta.id === 'ult_death') {
      // 两段演示：上半段 (0..0.48) 直接命中 130 伤斩杀消失；下半段 (0.50..1.0) 队友替挡仅受 40 伤保下目标！
      hero.grp.position.set(-3.8, 0, 0);
      enemy.grp.position.set(3.6, 0, 0);
      faceTo(hero, 3.6, 0);
      faceTo(enemy, -3.8, 0);
      setActorArmPose(hero, -1.75, -1.35);
      const chestY = hero.topY * 0.56; // 始终从胸口发射！

      if (p < 0.48) {
        // 第一段：直接命中目标斩杀（enemy2 隐藏）
        if (enemy2) enemy2.grp.visible = false;
        const sp = p / 0.48;
        const hit = sp >= 0.78;
        enemy.deathMark.visible = !hit;
        setHp(enemy, hit ? 0 : 100, 0, 100);
        const op = smoothstep(0.12, 0.78, sp);
        props.orb.visible = sp >= 0.1 && !hit;
        const ox = lerp(-3.4, 3.5, op);
        const oz = Math.sin(op * Math.PI) * 3.0;
        props.orb.position.set(ox, chestY, oz);
        props.blockBurst.visible = hit && sp < 0.96;
        props.blockBurst.position.set(3.6, 0.55, 0);
        if (!hit) {
          addTag(new THREE.Vector3(ox, 1.9, oz), '① 绕墙追踪目标 (130伤)', 'gold');
          addTag(new THREE.Vector3(3.6, 2.65, 0), '死亡宣告锁定目标', 'bad');
        } else {
          addTag(new THREE.Vector3(3.6, 1.7, 0), '直接命中斩杀 · 返还 50 SP!', 'bad');
        }
      } else {
        // 第二段：队友 enemy2 主动走入路径替挡，仅受 40 伤保住目标！
        const sp = (p - 0.48) / 0.52;
        const blocked = sp >= 0.74;
        enemy.deathMark.visible = !blocked;
        setHp(enemy, 100, 0, 100);
        if (enemy2) {
          const e2z = lerp(-0.8, 1.65, smoothstep(0.15, 0.58, sp));
          enemy2.grp.position.set(2.25, 0, e2z);
          faceTo(enemy2, -3.8, 0);
          if (sp < 0.58) setWalkLegs(enemy2, t, 1.1);
          setHp(enemy2, blocked ? 110 : 150, 0, 150);
        }
        const op = smoothstep(0.10, 0.74, sp);
        props.orb.visible = sp >= 0.08 && !blocked;
        const ox = lerp(-3.4, 2.25, op);
        const oz = lerp(0, 1.65, op) + Math.sin(op * Math.PI) * 2.1;
        props.orb.position.set(ox, chestY, oz);
        props.blockBurst.visible = blocked && sp < 0.94;
        props.blockBurst.position.set(2.25, 0.55, 1.65);
        if (!blocked) {
          addTag(new THREE.Vector3(2.25, 2.5, 1.2), '② 重装队友前插替挡!', 'info');
        } else {
          addTag(new THREE.Vector3(2.25, 2.65, 1.65), '队友替挡成功：仅受 40 伤!', 'ok');
          addTag(new THREE.Vector3(3.6, 2.35, 0), '目标毫发无伤!', 'gold');
        }
      }
    } else if (meta.id === 'ult_phantom') {
      enemy.grp.position.set(1.8, 0, 0);
      enemy.grp.rotation.y = Math.PI;
      const blinked = p >= 0.42;
      hero.grp.position.set(blinked ? 3.1 : -2.6, 0, 0);
      faceTo(hero, 1.8, 0);
      enemy.phantomLock.visible = !blinked;
      enemy.phantomLock.rotation.y = t * 4;
      props.blinkRing.visible = p >= 0.36 && p <= 0.72;
      props.blinkRing.position.set(blinked ? 3.1 : -2.6, 0.08, 0);
      props.slashArc.visible = p >= 0.46 && p <= 0.78;
      props.slashArc.position.set(2.55, 0.72, 0);
      props.slashArc.rotation.z = Math.PI;
      enemy.stunStars.visible = p >= 0.48;
      enemy.stunStars.rotation.y = t * 5;
      setHp(hero, p >= 0.54 ? 95 : 70, 0, 100);
      setHp(enemy, p >= 0.54 ? 48 : 100, 0, 100);
      if (!blinked) addTag(new THREE.Vector3(1.8, 2.55, 0), '0.8s 锁敌前摇 (无视偏转)', 'info');
      else addTag(new THREE.Vector3(1.8, 2.45, 0), '闪现背后眩晕 2s + 50% 吸血!', 'gold');
    } else if (meta.id === 'ult_bless') {
      hero.grp.position.set(-2.6, 0, 0.6);
      ally.grp.position.set(0.6, 0, 0);
      enemy.grp.position.set(3.2, 0, 0);
      faceTo(hero, 0.6, 0);
      faceTo(ally, 3.2, 0);
      faceTo(enemy, 0.6, 0);
      setActorArmPose(enemy, -Math.PI / 2, -0.45);
      const eMuzzle = getWeaponMuzzleWorld(enemy, true, 1);
      const blessed = p >= 0.16;
      const hitShot = p >= 0.68;
      setHp(hero, blessed ? 80 : 50, 0, 100);
      setHp(ally, hitShot ? 1 : (blessed ? 40 : 10), 0, 100);
      props.pillar1.visible = blessed;
      props.pillar1.position.set(-2.6, 1.3, 0.6);
      props.pillar2.visible = blessed;
      props.pillar2.position.set(0.6, 1.45, 0);
      props.enemyShot.visible = p >= 0.34 && p <= 0.70;
      if (props.enemyShot.visible) {
        props.enemyShot.position.set(lerp(eMuzzle.x, 0.75, (p - 0.34) / 0.36), eMuzzle.y, 0);
        props.enemyShot.rotation.y = Math.PI;
      }
      if (blessed) {
        addTag(new THREE.Vector3(-2.6, 2.4, 0.6), '全队瞬回 30% HP', 'ok');
        addTag(new THREE.Vector3(0.6, 2.7, 0), hitShot ? '锁血免死触发 (HP=1 存活!)' : '5s 不可阻挡 + 锁血免死', 'gold');
      }
    } else if (meta.id === 'mode_classic') {
      hero.grp.position.set(-0.7, 0, 0.3);
      ally.grp.position.set(0.6, 0, -0.4);
      enemy.grp.position.set(3.4, 0, 0.8);
      faceTo(hero, 3.4, 0.8);
      faceTo(ally, 3.4, 0.8);
      faceTo(enemy, 0, 0);
      props.scanGrp.rotation.y = t * 1.1;
      props.hpGem.rotation.y = t * 2.2;
      props.spGem.rotation.y = -t * 2.2;
      props.hpGem.position.y = 0.55 + Math.sin(t * 3) * 0.12;
      props.spGem.position.y = 0.55 + Math.cos(t * 3) * 0.12;
      addTag(new THREE.Vector3(0, 2.3, 0), '蓝方净多 2 人 · 持续占点加分', 'info');
      addTag(new THREE.Vector3(-4.8, 1.35, 0.5), '生命道具 (30s)', 'ok');
      addTag(new THREE.Vector3(4.8, 1.35, -0.5), '充能道具 (15s)', 'gold');
    } else if (meta.id === 'mode_payload') {
      // 迫击炮落点【固定在轨道前方预判点 (1.4, 0.6)】，绝不跟随推车移动！轰炸后圈内角色阵亡消失且推车减速！
      const boomAt = 0.72;
      const cx = p < boomAt
        ? lerp(-5.2, 1.2, p / boomAt)
        : lerp(1.2, 2.0, (p - boomAt) / (1 - boomAt)); // 命中后明显减速
      props.cart.position.set(cx, 0, 0.6);
      if (props.cart.userData.core) props.cart.userData.core.rotation.y = t * 2.5;
      hero.grp.position.set(cx - 1.55, 0, 1.25);
      ally.grp.position.set(cx - 0.5, 0, -0.7);
      enemy.grp.position.set(6.2, 0, 2.5);
      faceTo(hero, 6.2, 2.5);
      faceTo(ally, 5.4, -4.2);
      faceTo(enemy, cx, 0.6);
      setWalkLegs(hero, t, p < boomAt ? 1.0 : 0.4);
      setWalkLegs(ally, t, 1.0);
      // 轰炸瞬间圈内满伤：脆皮护车队友直接阵亡消失，重装主坦残血存活！
      setHp(hero, p >= boomAt ? 55 : 150, 0, 150);
      setHp(ally, p >= boomAt ? 0 : 90, 0, 100);

      if (props.turret.userData.head) {
        props.turret.userData.head.rotation.y = -Math.atan2(0.6 - (-4.2), cx - 5.4);
      }
      const bp = (p * 2.2) % 1;
      props.turretBolt.visible = true;
      props.turretBolt.position.set(lerp(5.2, cx, bp), 0.55, lerp(-4.0, 0.6, bp));
      props.turretBolt.rotation.y = -Math.atan2(0.6 - (-4.0), cx - 5.2);

      // 固定预判落点 (1.4, 0.6)，真实 6.25m (250 格) 半径
      const mx = 1.4;
      const mz = 0.6;
      const mWarn = p >= 0.16 && p < boomAt;
      const mBurst = p >= boomAt && p < 0.94;
      props.mortarOuter.visible = mWarn || mBurst;
      props.mortarFill.visible = mWarn;
      props.mortarShrink.visible = mWarn;
      props.mortarShell.visible = p >= 0.36 && p < boomAt;
      props.mortarBurst.visible = mBurst;

      props.mortarOuter.position.set(mx, 0.05, mz);
      props.mortarFill.position.set(mx, 0.04, mz);
      if (mWarn) {
        const wp = (p - 0.16) / (boomAt - 0.16);
        props.mortarShrink.position.set(mx, 0.06, mz);
        props.mortarShrink.scale.setScalar(lerp(6.25, 0.25, wp));
      }
      if (props.mortarShell.visible) {
        const sp = (p - 0.36) / (boomAt - 0.36);
        props.mortarShell.position.set(lerp(mx - 7, mx, sp), Math.sin(sp * Math.PI) * 9.5 + 0.3, lerp(mz - 5, mz, sp));
      }
      if (mBurst) {
        const ep = (p - boomAt) / 0.22;
        props.mortarBurst.position.set(mx, 0.07, mz);
        props.mortarBurst.material.opacity = (1 - ep) * 0.55;
      }

      addTag(new THREE.Vector3(cx, 1.9, 0.6), p >= boomAt ? '推车吃炮减速!' : '推车掩体 (推车圈 3.88m)', 'gold');
      addTag(new THREE.Vector3(5.4, 1.65, -4.2), '守方炮台 (可挂载自定义AI)', 'bad');
      if (mWarn) addTag(new THREE.Vector3(mx, 2.2, mz - 3.6), '固定落点预判轰炸 · 250格(6.25m)圈!', 'warn');
      if (mBurst) addTag(new THREE.Vector3(mx, 2.2, mz), '轰炸命中 · 圈内目标阵亡!', 'bad');
    } else if (meta.id === 'mode_crown') {
      // 所有人严格走石桥与陆地，绝不涉水！
      const angBlue = (210 * Math.PI) / 180;
      const angRed = (330 * Math.PI) / 180;
      const rBlue = lerp(6.3, 0.2, smoothstep(0.04, 0.45, p));
      const rRed = lerp(6.4, 2.1, smoothstep(0.08, 0.72, p));
      const hx = Math.cos(angBlue) * rBlue;
      const hz = Math.sin(angBlue) * rBlue;
      const ex = Math.cos(angRed) * rRed;
      const ez = Math.sin(angRed) * rRed;
      hero.grp.position.set(hx, 0, hz);
      enemy.grp.position.set(ex, 0, ez);
      faceTo(hero, 0, 0);
      faceTo(enemy, 0, 0);
      if (p < 0.45) setWalkLegs(hero, t, 1.1);
      if (p < 0.72) setWalkLegs(enemy, t, 1.0);

      // 绿方在陆地草丛中进草隐身，后出草埋伏
      const bc = props.bushCenter;
      const inBush = p < 0.68;
      const g2x = inBush ? bc.x : lerp(bc.x, Math.cos(angBlue) * 5.8, smoothstep(0.68, 0.92, p));
      const g2z = inBush ? bc.z : lerp(bc.z, Math.sin(angBlue) * 5.8, smoothstep(0.68, 0.92, p));
      enemy2.grp.position.set(g2x, 0, g2z);
      faceTo(enemy2, Math.cos(angBlue) * 5.6, Math.sin(angBlue) * 5.6);
      if (inBush && p >= 0.22) setActorOpacity(enemy2, 0.28);
      if (!inBush) setWalkLegs(enemy2, t, 1.15);

      const picked = p >= 0.42;
      props.lakeRipple.scale.setScalar(1 + Math.sin(t * 2) * 0.04);
      props.crown.position.set(
        picked ? hx : 0,
        picked ? hero.topY + 0.45 : 0.48 + Math.sin(t * 3.5) * 0.12,
        picked ? hz : 0
      );
      props.crown.rotation.y = t * 2.2;
      props.crownAura.visible = picked;
      props.crownAura.position.set(hx, 0.06, hz);
      addTag(new THREE.Vector3(g2x, 2.05, g2z), inBush ? '岸边3D草丛潜行 (脱战2s隐形)' : '出草伏击桥头!', 'ok');
      if (picked) addTag(new THREE.Vector3(hx, 2.6, hz), '沿石桥登岛夺冠 +25 · 减伤减CD', 'gold');
      else addTag(new THREE.Vector3(0, 1.7, 0), '湖心岛皇冠 (+25分)', 'gold');
    }

    // 投影所有存活可见角色的血条/护盾条
    const bars = [];
    for (const [a, st] of actorHp.entries()) {
      if (!a.grp.visible || st.hp <= 0) continue;
      const pt = projectToHost(new THREE.Vector3(a.grp.position.x, a.topY + 0.34, a.grp.position.z));
      if (pt) bars.push({ x: pt.x, y: pt.y, hp: st.hp, maxHp: st.maxHp, shield: st.shield, team: st.team });
    }

    tutState.onOverlay?.({ progress: p, phaseText: meta.sub, callouts, bars });
  }

  return {
    mountLoadout,
    triggerLoadoutFx,
    mountTutorial,
    replayTutorialDemo,
    setTutorialSpeed,
    unmount,
    isMountedIn: (el) => Boolean(el && currentHost === el),
  };
}
