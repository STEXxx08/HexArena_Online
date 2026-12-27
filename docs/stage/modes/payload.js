// Payload V3 mode layer plugin:
// - 3D metallic switchback railbed + directional chevrons + start/goal gates
// - Detailed hover-transport payload cart aligned to track tangent + dynamic team-colored push aura
// - Asymmetric 3D one-way high-ground ledges (armored low face + glowing cyan drop-lip & downward chevrons)
// - Multi-part 3D sentry turrets (pads 0, 1) with team coloring, standby hologram, and target tracking
// - Shared 3D mortar emplacement (pad 2) + parabolic shell flight + shrinking warning + multi-layer explosion VFX
import { createMortarEmplacement, updateMortarEmplacement, createMortarFxSystem, createFacilityHpBar, updateFacilityHpBar } from './mortar-fx.js';

export const MODE_ID = 'payload';
export const TEAM_COLS = ['#2563eb', '#e11d48'];
const TEAM_HEX = [0x38bdf8, 0xfb7185];
const TEAM_DARK = [0x1d4ed8, 0xbe123c];

// Per-actor instead of per-pad: simultaneous repair channels remain independent.
// All animation phases come from the replay clock, including reverse seeks.
function repairEffects(THREE, parent, wx, wz) {
  const pool = new Map();
  function build(actor) {
    const group = new THREE.Group();
    group.name = 'repair-' + actor;
    parent.add(group);
    const mat = new THREE.MeshBasicMaterial({color:0x42ffd1, side:THREE.DoubleSide,
      transparent:true, depthWrite:false, depthTest:false});
    const arc = new THREE.Mesh(new THREE.RingGeometry(wx(2320), wx(2880), 100), mat);
    arc.rotation.x = -Math.PI / 2;
    arc.rotation.z = Math.PI / 2;
    arc.renderOrder = 27;
    group.add(arc);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(.038,.038,1,8),mat);
    beam.renderOrder = 26;
    group.add(beam);
    const spark = new THREE.Mesh(new THREE.OctahedronGeometry(.098),mat);
    spark.renderOrder = 28;
    group.add(spark);
    const label = createFacilityHpBar(THREE, 2.14);
    label.sprite.scale.set(2.5,.625,1);
    label.sprite.renderOrder = 35;
    label.sprite.visible = true;
    group.add(label.sprite);
    return {group,arc,beam,spark,label,mat,last:''};
  }
  return (raw, units, map, tau) => {
    for (const fx of pool.values()) fx.group.visible = false;
    const rows = raw?.repairs;
    if (!rows?.length) return;
    const count = [0,0,0];
    for (const {actor,pad,elapsed,total} of rows) {
      const unit = units?.[actor];
      const point = pad === 2 ? map.mortar : map.towers?.[pad];
      if (!point || !unit?.alive) continue;
      if (!pool.has(actor)) pool.set(actor,build(actor));
      const fx = pool.get(actor);
      const {group,arc,beam,spark,label,mat} = fx;
      const row = count[pad]++;
      group.visible = true;
      group.position.set(wx(point[0]),0,wz(point[1]));
      arc.position.y = .11;
      arc.scale.setScalar(1 + row * .28);
      arc.geometry.setDrawRange(0, 6 * Math.min(100, Math.ceil(100 * elapsed / total)));
      mat.opacity = .78 + .17 * Math.sin(tau * .44);
      const start = new THREE.Vector3(wx(unit.x)-group.position.x,.82,wz(unit.y)-group.position.z);
      const end = new THREE.Vector3(0,.46,0);
      beam.position.lerpVectors(start,end,.5);
      beam.scale.y = start.distanceTo(end);
      beam.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),end.clone().sub(start).normalize());
      spark.position.lerpVectors(start,end,(tau % 10)/10);
      label.sprite.position.y = 3.45 + row * .76;
      const task = raw.sites?.[pad]?.hp > 0 ? '重部署' : '重建';
      const text = (actor < 3 ? 'A' : 'B') + (actor % 3 + 1) + ' ' + task + ' ' + Math.floor(100*elapsed/total) + '%';
      if (text === fx.last) continue;
      fx.last = text;
      const ctx = label.ctx;
      ctx.clearRect(0,0,160,40);
      ctx.fillStyle = '#062825f2';
      ctx.beginPath();ctx.roundRect(1,1,158,38,8);ctx.fill();
      ctx.fillStyle = '#9affeb';ctx.font = 'bold 19px "Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';ctx.fillText(text,80,24,150);
      ctx.fillStyle = '#28645e';ctx.fillRect(8,30,144,4);
      ctx.fillStyle = '#42ffd1';ctx.fillRect(8,30,144*Math.min(1,elapsed/total),4);
      label.tex.needsUpdate = true;
    }
  };
}

function createSentryTurret(THREE, x, z, wx) {
  const grp = new THREE.Group();
  grp.position.set(x, 0, z);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(wx(1450), wx(1850), 24),
    new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.72, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.032;
  grp.add(ring);

  const base = new THREE.Mesh(
    new THREE.CylinderGeometry(wx(1100), wx(1400), 0.22, 6),
    new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.5 })
  );
  base.position.y = 0.11;
  base.castShadow = true;
  grp.add(base);

  const pedestal = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.28, 0.32, 10),
    new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.45, metalness: 0.45 })
  );
  pedestal.position.y = 0.34;
  pedestal.castShadow = true;
  grp.add(pedestal);

  // Rotating turret head + twin barrels + optic core
  const headGrp = new THREE.Group();
  headGrp.position.y = 0.56;
  const headMat = new THREE.MeshStandardMaterial({ color: 0xfb7185, emissive: 0xbe123c, emissiveIntensity: 0.35, roughness: 0.32, metalness: 0.45 });
  const housing = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.34, 0.48), headMat);
  housing.castShadow = true;
  const visorMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.30), visorMat);
  visor.position.set(0.25, 0.05, 0);

  const barrelMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.28, metalness: 0.65 });
  const bL = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.62, 10), barrelMat);
  bL.rotation.z = Math.PI / 2;
  bL.position.set(0.45, 0.0, -0.13);
  const bR = bL.clone();
  bR.position.z = 0.13;
  headGrp.add(housing, visor, bL, bR);
  grp.add(headGrp);

  const hpBar = createFacilityHpBar(THREE, 1.38);
  grp.add(hpBar.sprite);

  return { grp, ring, pedestal, headGrp, headMat, visorMat, hpBar };
}

const PROW_CENTER = 0.92, PROW_LENGTH = 0.55;
const CAKE_RADIUS = 1.0, IMPACT_DEPTH = 0.16;

function createPayloadCart(THREE, bodyRad, pushRad) {
  const cartGrp = new THREE.Group();
  const chassisGrp = new THREE.Group();

  // Hover skirt + lower armored hull
  const skirt = new THREE.Mesh(
    new THREE.CylinderGeometry(bodyRad * 1.02, bodyRad * 1.08, 0.22, 24),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.5 })
  );
  skirt.position.y = 0.18;
  skirt.castShadow = true;
  chassisGrp.add(skirt);

  // Thruster underglow ring
  const hoverGlow = new THREE.Mesh(
    new THREE.RingGeometry(bodyRad * 0.72, bodyRad * 1.04, 28),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  hoverGlow.rotation.x = -Math.PI / 2;
  hoverGlow.position.y = 0.05;
  chassisGrp.add(hoverGlow);

  // Main upper deck
  const hullMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0x92400e, emissiveIntensity: 0.28, roughness: 0.32, metalness: 0.5 });
  const hull = new THREE.Mesh(new THREE.CylinderGeometry(bodyRad * 0.86, bodyRad * 0.98, 0.52, 8), hullMat);
  hull.position.y = 0.52;
  hull.castShadow = true;
  chassisGrp.add(hull);

  // Directional nose prow (+X forward)
  const prow = new THREE.Mesh(
    new THREE.ConeGeometry(bodyRad * 0.42, bodyRad * PROW_LENGTH, 4),
    new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.3, metalness: 0.55 })
  );
  prow.rotation.z = -Math.PI / 2;
  prow.position.set(bodyRad * PROW_CENTER, 0.48, 0);
  chassisGrp.add(prow);

  // 4 glowing corner stabilizer pylons
  const pylonMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.65, roughness: 0.25 });
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const py = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.14), pylonMat);
    py.position.set(Math.cos(a) * bodyRad * 0.78, 0.72, Math.sin(a) * bodyRad * 0.78);
    chassisGrp.add(py);
  }

  // Hovering spinning crystal core
  const beaconMat = new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfacc15, emissiveIntensity: 1.1, roughness: 0.18, metalness: 0.3 });
  const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.34, 0), beaconMat);
  beacon.position.y = 1.24;
  beacon.castShadow = true;
  const beaconHalo = new THREE.Mesh(
    new THREE.TorusGeometry(0.46, 0.032, 8, 24),
    new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.85 })
  );
  beaconHalo.position.y = 1.24;
  chassisGrp.add(beacon, beaconHalo);

  cartGrp.add(chassisGrp);

  // Push判定圈 (155 grids)
  const auraFillMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.11, depthWrite: false, side: THREE.DoubleSide });
  const auraFill = new THREE.Mesh(new THREE.CircleGeometry(pushRad, 56), auraFillMat);
  auraFill.rotation.x = -Math.PI / 2;
  auraFill.position.y = 0.022;
  const auraRingMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.82, side: THREE.DoubleSide });
  const aura = new THREE.Mesh(new THREE.RingGeometry(pushRad - 0.18, pushRad, 56), auraRingMat);
  aura.rotation.x = -Math.PI / 2;
  aura.position.y = 0.035;
  cartGrp.add(auraFill, aura);

  return { cartGrp, chassisGrp, hullMat, pylonMat, hoverGlow, beacon, beaconMat, beaconHalo, auraFillMat, auraRingMat };
}

function hash1(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function createGoalCakeSystem(THREE, x, z, endAng) {
  const goalGrp = new THREE.Group();
  goalGrp.position.set(x, 0, z);

  // Golden landing ring under the cake
  const goalRing = new THREE.Mesh(
    new THREE.RingGeometry(1.05, 1.42, 36),
    new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
  );
  goalRing.rotation.x = -Math.PI / 2;
  goalRing.position.y = 0.06; // Clear the rail tops where the bed enters the platter.
  goalGrp.add(goalRing);

  // Dessert golden platter
  const platter = new THREE.Mesh(
    new THREE.CylinderGeometry(1.18, 1.02, 0.14, 28),
    new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0x92400e, emissiveIntensity: 0.35, roughness: 0.25, metalness: 0.72 })
  );
  platter.position.y = 0.09;
  platter.castShadow = true;
  platter.receiveShadow = true;
  goalGrp.add(platter);

  // Intact 3-tier birthday cake group
  const intactCake = new THREE.Group();
  const creamMat = new THREE.MeshStandardMaterial({ color: 0xfff7ed, roughness: 0.45, metalness: 0.04 });
  const pinkMat = new THREE.MeshStandardMaterial({ color: 0xf472b6, emissive: 0xbe185d, emissiveIntensity: 0.18, roughness: 0.38 });
  const spongeMat = new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.55 });
  const chocoMat = new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.35 });
  const berryMat = new THREE.MeshStandardMaterial({ color: 0xe11d48, emissive: 0x9f1239, emissiveIntensity: 0.22, roughness: 0.28 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.5 });

  // Tier 1 (bottom)
  const t1 = new THREE.Mesh(new THREE.CylinderGeometry(0.96, CAKE_RADIUS, 0.56, 26), creamMat);
  t1.position.y = 0.44;
  t1.castShadow = true;
  const t1Trim = new THREE.Mesh(new THREE.TorusGeometry(0.97, 0.085, 8, 28), pinkMat);
  t1Trim.rotation.x = Math.PI / 2;
  t1Trim.position.y = 0.72;
  const t1Base = new THREE.Mesh(new THREE.TorusGeometry(1.00, 0.07, 8, 28), pinkMat);
  t1Base.rotation.x = Math.PI / 2;
  t1Base.position.y = 0.20;
  intactCake.add(t1, t1Trim, t1Base);

  // Tier 2 (middle)
  const t2 = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.72, 0.48, 24), pinkMat);
  t2.position.y = 0.96;
  t2.castShadow = true;
  const t2Top = new THREE.Mesh(new THREE.CylinderGeometry(0.70, 0.70, 0.09, 24), creamMat);
  t2Top.position.y = 1.21;
  intactCake.add(t2, t2Top);

  // Ring of 8 strawberries around tier 1 ledge
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const berry = new THREE.Mesh(new THREE.ConeGeometry(0.10, 0.20, 8), berryMat);
    berry.position.set(Math.cos(a) * 0.82, 0.84, Math.sin(a) * 0.82);
    const leaf = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.02, 0.04, 6), leafMat);
    leaf.position.set(Math.cos(a) * 0.82, 0.74, Math.sin(a) * 0.82);
    intactCake.add(berry, leaf);
  }

  // Tier 3 (top)
  const t3 = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.45, 0.36, 20), spongeMat);
  t3.position.y = 1.42;
  t3.castShadow = true;
  const t3Glaze = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.44, 0.08, 20), chocoMat);
  t3Glaze.position.y = 1.61;
  intactCake.add(t3, t3Glaze);

  // 3 festive candles with animated golden flames
  const flames = [];
  const candleCols = [0x38bdf8, 0xfacc15, 0x4ade80];
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.65, blending: THREE.AdditiveBlending, depthWrite: false });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.35;
    const r = 0.20;
    const candle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.04, 0.04, 0.34, 8),
      new THREE.MeshStandardMaterial({ color: candleCols[i], roughness: 0.35 })
    );
    candle.position.set(Math.cos(a) * r, 1.81, Math.sin(a) * r);
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.16, 8), flameMat);
    flame.position.set(Math.cos(a) * r, 2.05, Math.sin(a) * r);
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), glowMat);
    glow.position.copy(flame.position);
    intactCake.add(candle, flame, glow);
    flames.push({ flame, glow, baseY: 2.05, phase: i * 2.1 });
  }
  goalGrp.add(intactCake);

  // Smashed cream splat puddle left on the platter
  const splatGrp = new THREE.Group();
  const splatMain = new THREE.Mesh(
    new THREE.CylinderGeometry(1.12, 1.36, 0.14, 24),
    creamMat
  );
  splatMain.position.y = 0.20;
  const splatPink = new THREE.Mesh(
    new THREE.CylinderGeometry(0.76, 0.96, 0.18, 18),
    pinkMat
  );
  splatPink.position.set(0.18, 0.24, -0.10);
  splatGrp.add(splatMain, splatPink);
  splatGrp.visible = false;
  goalGrp.add(splatGrp);

  // 32 pre-allocated deterministic cake/icing/berry/candle chunks for slow-mo smash explosion
  const debrisGrp = new THREE.Group();
  debrisGrp.visible = false;
  const debrisPieces = [];
  const pieceMats = [creamMat, pinkMat, spongeMat, berryMat, chocoMat, new THREE.MeshBasicMaterial({ color: 0xfef08a })];
  const fwdX = Math.cos(endAng), fwdZ = Math.sin(endAng);
  for (let i = 0; i < 32; i++) {
    const kind = i % 4;
    let geo;
    if (kind === 0) geo = new THREE.BoxGeometry(0.28, 0.22, 0.26);
    else if (kind === 1) geo = new THREE.SphereGeometry(0.16, 7, 6);
    else if (kind === 2) geo = new THREE.ConeGeometry(0.11, 0.22, 6);
    else geo = new THREE.BoxGeometry(0.14, 0.14, 0.30);
    const mat = pieceMats[i % pieceMats.length].clone();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    debrisGrp.add(mesh);

    const ang = (i / 32) * Math.PI * 2 + (hash1(i * 7) - 0.5) * 0.45;
    const spd = 2.4 + hash1(i * 13) * 4.8;
    const fwdBias = 1.6 + hash1(i * 19) * 3.0;
    debrisPieces.push({
      mesh,
      sx: Math.cos(ang) * (0.15 + hash1(i * 3) * 0.65),
      sy: 0.35 + hash1(i * 5) * 1.35,
      sz: Math.sin(ang) * (0.15 + hash1(i * 11) * 0.65),
      vx: Math.cos(ang) * spd + fwdX * fwdBias,
      vy: 3.4 + hash1(i * 17) * 4.6,
      vz: Math.sin(ang) * spd + fwdZ * fwdBias,
      rx: (hash1(i * 23) - 0.5) * 10,
      ry: (hash1(i * 29) - 0.5) * 10,
      rz: (hash1(i * 31) - 0.5) * 10,
      sc: 0.72 + hash1(i * 37) * 0.65,
    });
  }
  goalGrp.add(debrisGrp);

  // Cream splash rings & frosting puff clouds
  const splashRingA = new THREE.Mesh(
    new THREE.RingGeometry(0.75, 1.0, 36),
    new THREE.MeshBasicMaterial({ color: 0xfff7ed, transparent: true, opacity: 0.0, side: THREE.DoubleSide, depthWrite: false })
  );
  splashRingA.rotation.x = -Math.PI / 2;
  splashRingA.position.y = 0.14;
  splashRingA.visible = false;

  const splashRingB = new THREE.Mesh(
    new THREE.RingGeometry(0.70, 1.0, 36),
    new THREE.MeshBasicMaterial({ color: 0xf472b6, transparent: true, opacity: 0.0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  splashRingB.rotation.x = -Math.PI / 2;
  splashRingB.position.y = 0.18;
  splashRingB.visible = false;
  goalGrp.add(splashRingA, splashRingB);

  const puffs = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const pMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.45, 10, 8),
      new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0xfff7ed : 0xfbcfe8, transparent: true, opacity: 0.0, depthWrite: false })
    );
    pMesh.visible = false;
    goalGrp.add(pMesh);
    puffs.push({ mesh: pMesh, ax: Math.cos(a), az: Math.sin(a), spd: 1.4 + (i % 3) * 0.55 });
  }

  return {
    goalGrp, intactCake, splatGrp, debrisGrp, debrisPieces, flames,
    splashRingA, splashRingB, puffs, x, z, endAng, fwdX, fwdZ
  };
}

function updateGoalCakeSystem(cake, smashAge, tau) {
  if (!cake) return;
  if (smashAge <= 0) {
    cake.intactCake.visible = true;
    cake.splatGrp.visible = false;
    cake.debrisGrp.visible = false;
    cake.splashRingA.visible = false;
    cake.splashRingB.visible = false;
    for (const pf of cake.puffs) pf.mesh.visible = false;
    for (const fl of cake.flames) {
      const flick = 0.88 + 0.22 * Math.sin(tau * 0.45 + fl.phase);
      fl.flame.scale.set(1, flick, 1);
      fl.glow.scale.setScalar(0.9 + 0.18 * Math.sin(tau * 0.38 + fl.phase));
    }
    return;
  }

  // Smashed! Slow-motion ballistic burst (0.46x physics time for dramatic slow-mo scatter)
  cake.intactCake.visible = false;
  cake.splatGrp.visible = true;
  cake.debrisGrp.visible = true;
  const tSim = smashAge * 0.52;
  const g = 9.8;
  const fade = smashAge > 1.7 ? Math.max(0.25, 1 - (smashAge - 1.7) * 0.9) : 1.0;

  for (const d of cake.debrisPieces) {
    let py = d.sy + d.vy * tSim - 0.5 * g * tSim * tSim;
    let px = d.sx + d.vx * tSim;
    let pz = d.sz + d.vz * tSim;
    if (py < 0.10) {
      // Single soft bounce on arena floor
      const under = 0.10 - py;
      py = 0.10 + Math.min(0.45, under * 0.28) * Math.exp(-tSim * 1.4);
      px = d.sx + d.vx * Math.min(tSim, 0.92 + (tSim - 0.92) * 0.35);
      pz = d.sz + d.vz * Math.min(tSim, 0.92 + (tSim - 0.92) * 0.35);
    }
    d.mesh.position.set(px, py, pz);
    d.mesh.rotation.set(d.rx * tSim, d.ry * tSim, d.rz * tSim);
    d.mesh.scale.setScalar(d.sc * fade);
  }

  const ringK = Math.min(1, smashAge / 1.1);
  cake.splashRingA.visible = ringK < 1;
  cake.splashRingA.scale.setScalar(0.8 + ringK * 3.8);
  cake.splashRingA.material.opacity = (1 - ringK) * 0.85;

  const ringK2 = Math.min(1, Math.max(0, (smashAge - 0.10) / 1.25));
  cake.splashRingB.visible = ringK2 > 0 && ringK2 < 1;
  cake.splashRingB.scale.setScalar(0.7 + ringK2 * 4.4);
  cake.splashRingB.material.opacity = (1 - ringK2) * 0.78;

  const puffK = Math.min(1, smashAge / 1.45);
  for (const pf of cake.puffs) {
    pf.mesh.visible = puffK < 1;
    pf.mesh.position.set(
      pf.ax * puffK * pf.spd * 1.5 + cake.fwdX * puffK * 0.8,
      0.55 + puffK * 1.65,
      pf.az * puffK * pf.spd * 1.5 + cake.fwdZ * puffK * 0.8
    );
    pf.mesh.scale.setScalar(0.6 + puffK * 1.6);
    pf.mesh.material.opacity = Math.sin(puffK * Math.PI) * 0.55;
  }
}

export function buildModeLayer(THREE, arenaGrp, map, wx, wz) {
  const p = map.payload;
  if (!p) return null;
  const grp = new THREE.Group();
  grp.name = 'payload-layer';

  // 1. Switchback 3D railbed + ties + glowing center stripe + start/finish gates
  const trackChevrons = [];
  let goalCake = null;
  if (p.track && p.track.length >= 2) {
    // At 1600 the cart origin stops on the final waypoint. Extend only the
    // meshes under the platter, leaving the route and arrow spacing untouched.
    const offset = wx(p.body) * (PROW_CENTER + PROW_LENGTH / 2) + CAKE_RADIUS - IMPACT_DEPTH;
    const railMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.58, metalness: 0.4 });
    const edgeMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.4, metalness: 0.55 });
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.78 });
    let accum = 0;
    for (let i = 1; i < p.track.length; i++) {
      const [ax, ay] = p.track[i - 1], [bx, by] = p.track[i];
      const dx = wx(bx) - wx(ax), dz = wz(by) - wz(ay);
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      const ang = Math.atan2(dz, dx);
      const railLen = len + (i === p.track.length - 1 ? offset : 0);
      const seg = new THREE.Group();
      if (i === p.track.length - 1) seg.name = 'payload-finish-rail';
      seg.position.set(wx(ax) + dx * railLen / (2 * len), 0.022, wz(ay) + dz * railLen / (2 * len));
      seg.rotation.y = -ang;
      const bed = new THREE.Mesh(new THREE.BoxGeometry(railLen + 0.14, 0.044, 0.96), railMat);
      bed.receiveShadow = true;
      const railL = new THREE.Mesh(new THREE.BoxGeometry(railLen + 0.12, 0.068, 0.09), edgeMat);
      railL.position.z = -0.44;
      const railR = railL.clone();
      railR.position.z = 0.44;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(railLen + 0.04, 0.056, 0.14), stripeMat);
      seg.add(bed, railL, railR, stripe);
      grp.add(seg);

      // Periodic glowing directional chevrons pointing uphill along track
      const stepDist = 1.65;
      for (let d = stepDist - (accum % stepDist); d < len; d += stepDist) {
        const f = d / len;
        const chev = new THREE.Mesh(
          new THREE.ConeGeometry(0.18, 0.34, 3),
          new THREE.MeshBasicMaterial({ color: 0xfde047, transparent: true, opacity: 0.55 })
        );
        chev.rotation.z = -Math.PI / 2;
        chev.rotation.y = -ang;
        chev.position.set(wx(ax) + dx * f, 0.065, wz(ay) + dz * f);
        chev.scale.set(1, 0.25, 1);
        grp.add(chev);
        trackChevrons.push({ mesh: chev, phase: trackChevrons.length * 0.45 });
      }
      accum += len;
    }

    // Start Railway Buffer Stop (铁轨止挡护栏，紧贴起点车尾，无多余光圈)
    const stPt = p.track[0];
    const stNext = p.track[1];
    const stAng = Math.atan2(wz(stNext[1]) - wz(stPt[1]), wx(stNext[0]) - wx(stPt[0]));
    const stopGrp = new THREE.Group();
    stopGrp.position.set(wx(stPt[0]), 0, wz(stPt[1]));
    stopGrp.rotation.y = -stAng;

    const steelMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.42, metalness: 0.65 });
    const warnRedMat = new THREE.MeshStandardMaterial({ color: 0xe11d48, emissive: 0x881337, emissiveIntensity: 0.22, roughness: 0.38 });
    const warnWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 });
    const rubberMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.78, metalness: 0.15 });
    const markerMat = new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xf59e0b, emissiveIntensity: 0.9 });

    // Continuous tail railbed & rails connecting seamlessly from track[0] (x=0) into the buffer stop (x=-1.52)
    const tailLen = 1.54;
    const tailBed = new THREE.Mesh(new THREE.BoxGeometry(tailLen, 0.044, 0.96), railMat);
    tailBed.position.set(-tailLen * 0.5, 0.022, 0);
    tailBed.receiveShadow = true;
    const tailRailL = new THREE.Mesh(new THREE.BoxGeometry(tailLen, 0.068, 0.09), edgeMat);
    tailRailL.position.set(-tailLen * 0.5, 0.022, -0.44);
    const tailRailR = tailRailL.clone();
    tailRailR.position.z = 0.44;
    const tailStripe = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.056, 0.14), stripeMat);
    tailStripe.position.set(-0.58, 0.022, 0);
    stopGrp.add(tailBed, tailRailL, tailRailR, tailStripe);

    // Ground rail clamp sleeper behind cart start
    const sleeper = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.08, 1.32), steelMat);
    sleeper.position.set(-1.32, 0.04, 0);
    sleeper.receiveShadow = true;
    stopGrp.add(sleeper);

    // Twin A-frame diagonal steel struts + vertical buffer posts on left & right rails
    for (const sz of [-0.46, 0.46]) {
      const frontLeg = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.62, 0.10), steelMat);
      frontLeg.position.set(-1.12, 0.30, sz);
      frontLeg.rotation.z = -0.18;
      frontLeg.castShadow = true;

      const backBrace = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.72, 0.09), steelMat);
      backBrace.position.set(-1.38, 0.28, sz);
      backBrace.rotation.z = 0.56;
      backBrace.castShadow = true;

      // Cylindrical shock-absorbing rubber buffer facing +X (cart tail)
      const buf = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.16, 12), rubberMat);
      buf.rotation.z = Math.PI / 2;
      buf.position.set(-1.02, 0.44, sz * 0.85);
      stopGrp.add(frontLeg, backBrace, buf);
    }

    // Red-and-white segmented railway buffer crossbar
    for (let s = 0; s < 5; s++) {
      const segW = 1.24 / 5;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.24, segW), s % 2 === 0 ? warnRedMat : warnWhiteMat);
      bar.position.set(-1.14, 0.46, -0.62 + (s + 0.5) * segW);
      bar.castShadow = true;
      stopGrp.add(bar);
    }

    // Small amber end-of-track marker lamps on top corners
    for (const sz of [-0.52, 0.52]) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.09), markerMat);
      lamp.position.set(-1.14, 0.62, sz);
      stopGrp.add(lamp);
    }
    grp.add(stopGrp);

    const endPt = p.track[p.track.length - 1];
    const endPrev = p.track[p.track.length - 2];
    const endAng = Math.atan2(wz(endPt[1]) - wz(endPrev[1]), wx(endPt[0]) - wx(endPrev[0]));
    goalCake = createGoalCakeSystem(THREE, wx(endPt[0]) + Math.cos(endAng) * offset,
      wz(endPt[1]) + Math.sin(endAng) * offset, endAng);
    grp.add(goalCake.goalGrp);
  }

  // 2. Asymmetric 3D One-Way High-Ground Ledges (blocked low face vs glowing cyan downward drop-lip)
  const ledgeArrows = [];
  if (p.ledges) {
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65, metalness: 0.35 });
    const warnMat = new THREE.MeshStandardMaterial({ color: 0xf97316, emissive: 0xc2410c, emissiveIntensity: 0.55, roughness: 0.4 });
    const lipMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.72, roughness: 0.25 });
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.75, side: THREE.DoubleSide });
    for (const [x0, y0, x1, y1, side = -1] of p.ledges) {
      const ax = wx(x0), az = wz(y0), bx = wx(x1), bz = wz(y1);
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      // Engine allowed drop/fire direction: N = side * (-(y1-y0), +(x1-x0)) in world (x, y) -> same sign in (wx, wz)
      const nRawX = -side * (y1 - y0);
      const nRawZ = side * (x1 - x0);
      const nLen = Math.hypot(nRawX, nRawZ) || 1;
      const nx = nRawX / nLen, nz = nRawZ / nLen;

      const ang = Math.atan2(dz, dx);
      const lGrp = new THREE.Group();
      lGrp.position.set((ax + bx) * 0.5, 0, (az + bz) * 0.5);
      lGrp.rotation.y = -ang;

      // Determine which local Z sign corresponds to the allowed downward normal (+N)
      // Local +Z in world space is (sin(ang), cos(ang))? Let's verify:
      // Rotation Y by -ang maps local (1,0,0) -> (cos(ang), 0, sin(ang)) and local (0,0,1) -> (-sin(ang), 0, cos(ang)).
      const dotZ = (-Math.sin(ang)) * nx + Math.cos(ang) * nz;
      const dropSign = dotZ >= 0 ? 1 : -1;

      // Armored retaining cliff base
      const body = new THREE.Mesh(new THREE.BoxGeometry(len, 0.30, 0.26), wallMat);
      body.position.y = 0.15;
      body.castShadow = true;
      body.receiveShadow = true;
      lGrp.add(body);

      // Blocked low-side amber warning bumper (facing dropSign -> people on low side see amber "NO CLIMB" strip)
      const bumper = new THREE.Mesh(new THREE.BoxGeometry(len, 0.11, 0.08), warnMat);
      bumper.position.set(0, 0.14, dropSign * 0.14);
      lGrp.add(bumper);

      // High-side glowing cyan drop-lip (facing -dropSign -> high-ground units see passable cyan edge)
      const lip = new THREE.Mesh(new THREE.BoxGeometry(len + 0.04, 0.09, 0.14), lipMat);
      lip.position.set(0, 0.31, -dropSign * 0.07);
      lGrp.add(lip);

      // Ground drop-zone translucent chevrons pointing in the allowed downward direction
      const nArr = Math.max(2, Math.floor(len / 1.55));
      for (let k = 0; k < nArr; k++) {
        const lx = -len * 0.5 + (k + 0.5) * (len / nArr);
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.28, 3), arrowMat.clone());
        cone.rotation.x = dropSign > 0 ? Math.PI / 2 : -Math.PI / 2;
        cone.position.set(lx, 0.06, dropSign * 0.36);
        cone.scale.set(1, 1, 0.25);
        lGrp.add(cone);
        ledgeArrows.push({ mesh: cone, baseZ: dropSign * 0.32, dropSign, phase: k * 0.7 });
      }
      grp.add(lGrp);
    }
  }

  // 3. Sentry Turrets (Pads 0 & 1) + Shared Mortar Emplacement (Pad 2)
  const sentries = [];
  for (let id = 0; id < Math.min(2, (p.towers || []).length); id++) {
    const xy = p.towers[id];
    const tur = createSentryTurret(THREE, wx(xy[0]), wz(xy[1]), wx);
    grp.add(tur.grp);
    sentries.push({ id, x: xy[0], y: xy[1], tur });
  }

  let mortarEmp = null;
  if (p.mortar) {
    mortarEmp = createMortarEmplacement(THREE, wx(p.mortar[0]), wz(p.mortar[1]), wx);
    grp.add(mortarEmp.grp);
  }

  // 4. Hover Payload Cart
  const cartObj = createPayloadCart(THREE, wx(p.body), wx(p.radius));
  grp.add(cartObj.cartGrp);

  // 5. Shared Mortar Parabolic Shell + Telegraph + Explosion FX System
  const mortarFx = createMortarFxSystem(THREE, grp, wx, wz);

  arenaGrp.add(grp);
  return {
    THREE, grp, map, p, sentries, mortarEmp, cartObj, mortarFx, goalCake,
    updateRepairs: repairEffects(THREE, grp, wx, wz),
    trackChevrons, ledgeArrows, wx, wz, lastCartAng: Math.PI / 2
  };
}

export function updateModeLayer(handle, state, noticesAtTick = [], ctx = {}) {
  if (!handle) return;
  const { p, sentries, mortarEmp, cartObj, mortarFx, goalCake, trackChevrons, ledgeArrows, wx, wz } = handle;
  const tau = ctx.tau ?? (state?.t || 0);
  const ti = ctx.ti ?? Math.floor(tau);
  const frac = Math.max(0, Math.min(1, tau - ti));
  const R = ctx.R;
  const s0 = ctx.rawState || state;
  handle.updateRepairs(s0, state?.units, p, tau);
  const s1 = R?.states?.[ti + 1] || s0;

  // Animate track & ledge directional chevrons
  for (const ch of trackChevrons) {
    ch.mesh.material.opacity = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(tau * 0.22 - ch.phase));
  }
  for (const ar of ledgeArrows) {
    const wave = (tau * 0.08 + ar.phase) % 1;
    ar.mesh.position.z = ar.baseZ + ar.dropSign * wave * 0.36;
    ar.mesh.material.opacity = Math.sin(wave * Math.PI) * 0.78;
  }

  // Update Payload Cart with smooth interpolation & track-tangent heading
  if (s0 && s0.cart) {
    const c0 = s0.cart;
    const c1 = (s1 && s1.cart && s1.cart.half === c0.half) ? s1.cart : c0;
    const cx = wx(c0.x + (c1.x - c0.x) * frac);
    const cz = wz(c0.y + (c1.y - c0.y) * frac);
    const smashAge = ctx.cakeSmashAge ?? ((c0.finished >= 0 || c0.progress >= 1600) ? 1.25 : 0);
    // Subtle cart forward impact lunge right into the cake on smash
    const lunge = smashAge > 0 && goalCake ? Math.sin(Math.min(1, smashAge / 0.55) * Math.PI) * 0.42 : 0;
    cartObj.cartGrp.position.set(cx + (goalCake ? goalCake.fwdX * lunge : 0), 0, cz + (goalCake ? goalCake.fwdZ * lunge : 0));
    updateGoalCakeSystem(goalCake, smashAge, tau);

    // Orient cart hull toward track tangent
    if (p.track && p.track.length >= 2) {
      let bestAng = handle.lastCartAng;
      let bestDist = Infinity;
      for (let i = 1; i < p.track.length; i++) {
        const ax = wx(p.track[i - 1][0]), az = wz(p.track[i - 1][1]);
        const bx = wx(p.track[i][0]), bz = wz(p.track[i][1]);
        const vx = bx - ax, vz = bz - az;
        const l2 = vx * vx + vz * vz;
        if (l2 < 1e-6) continue;
        const f = Math.max(0, Math.min(1, ((cx - ax) * vx + (cz - az) * vz) / l2));
        const d = Math.hypot(cx - (ax + vx * f), cz - (az + vz * f));
        if (d < bestDist) { bestDist = d; bestAng = Math.atan2(vz, vx); }
      }
      handle.lastCartAng = bestAng;
      cartObj.chassisGrp.rotation.y = -bestAng;
    }

    cartObj.chassisGrp.position.y = Math.sin(tau * 0.16) * 0.045;
    cartObj.beacon.rotation.y = tau * 0.08;
    cartObj.beaconHalo.rotation.x = Math.PI / 2 + Math.sin(tau * 0.1) * 0.35;
    cartObj.beaconHalo.rotation.y = tau * 0.12;

    const atkTm = c0.atkTeam ?? 0;
    const atkHex = TEAM_HEX[atkTm] ?? 0x38bdf8;
    const defHex = TEAM_HEX[1 - atkTm] ?? 0xfb7185;
    const diff = (c0.atk || 0) - (c0.def || 0);
    const auraHex = c0.finished >= 0 ? 0xfacc15 : (diff >= 2 ? 0xfde047 : (diff === 1 ? atkHex : (diff < 0 ? defHex : 0x94a3b8)));
    cartObj.auraRingMat.color.setHex(auraHex);
    cartObj.auraFillMat.color.setHex(auraHex);
    cartObj.auraFillMat.opacity = diff >= 2 ? (0.16 + 0.06 * Math.sin(tau * 0.35)) : 0.11;
    cartObj.pylonMat.color.setHex(atkHex);
    cartObj.pylonMat.emissive.setHex(TEAM_DARK[atkTm] ?? 0x1d4ed8);
    cartObj.hoverGlow.material.color.setHex(atkHex);
  }

  // Update Sentry Turrets (0 & 1)
  if (s0 && s0.sites) {
    for (const s of sentries) {
      const info = s0.sites[s.id];
      if (!info) continue;
      const defTm = info.defTeam ?? (s0.cart ? 1 - (s0.cart.atkTeam ?? 0) : 1);
      const alive = info.hp > 0;
      const deployed = alive && info.owner >= 0;
      s.tur.headGrp.visible = alive;
      s.tur.headGrp.scale.setScalar(deployed ? 1.0 : 0.68);
      s.tur.headMat.transparent = !deployed;
      s.tur.headMat.opacity = deployed ? 1.0 : 0.34;
      s.tur.headMat.color.setHex(deployed ? TEAM_HEX[defTm] : 0x94a3b8);
      s.tur.headMat.emissive.setHex(deployed ? TEAM_DARK[defTm] : 0x334155);
      s.tur.ring.material.color.setHex(!alive ? 0xef4444 : (deployed ? TEAM_HEX[defTm] : 0x22c55e));
      s.tur.ring.material.opacity = !alive ? 0.3 : (deployed ? 0.85 : 0.55 + 0.25 * Math.sin(tau * 0.25));
      s.tur.pedestal.scale.y = alive ? 1.0 : 0.35;
      updateFacilityHpBar(s.tur.hpBar, info.hp, 25000);

      // Old replays did not record the physical barrel direction.
      if (deployed && Number.isFinite(info.heading)) {
        const next = s1?.sites?.[s.id];
        const delta = next?.generation === info.generation && Number.isFinite(next?.heading)
          ? ((next.heading - info.heading + 540000) % 360000) - 180000 : 0;
        s.tur.headGrp.rotation.y = -(info.heading + delta * frac) * Math.PI / 180000;
      } else if (deployed && state?.units) {
        let bestAng = tau * 0.03 + s.id * 1.5;
        let bestD2 = 65000 * 65000;
        const atkTm = 1 - defTm;
        for (let uIdx = 0; uIdx < 6; uIdx++) {
          const u = state.units[uIdx];
          const pl = R?.players?.[uIdx];
          if (!u || !u.alive || !pl || pl.team !== atkTm) continue;
          const dx = u.x - s.x, dy = u.y - s.y;
          const dd = dx * dx + dy * dy;
          if (dd < bestD2) { bestD2 = dd; bestAng = Math.atan2(wz(u.y) - wz(s.y), wx(u.x) - wx(s.x)); }
        }
        s.tur.headGrp.rotation.y = -bestAng;
      } else {
        s.tur.headGrp.rotation.y = tau * 0.04;
      }
    }
  }

  // Gather active Payload mortar salvos from parsed R.mortarSalvos (pre-indexed from NOTICE lines)
  const activeSalvos = [];
  let latestFireAge = -1;
  let latestDx = 0, latestDz = 0;
  const flight = p.mortar_spec?.flight || 60;
  const mx = p.mortar ? p.mortar[0] : 0, my = p.mortar ? p.mortar[1] : 0;

  if (R && R.mortarSalvos) {
    for (const sv of R.mortarSalvos) {
      const age = tau - sv.fireTick;
      if (age >= 0 && age <= flight + 75) {
        activeSalvos.push({ ox: mx, oy: my, tx: sv.x, ty: sv.y, radius: sv.radius || 25000, fireTick: sv.fireTick, flight });
        if (age <= 12 && (latestFireAge < 0 || age < latestFireAge)) {
          latestFireAge = age;
          latestDx = wx(sv.x) - wx(mx);
          latestDz = wz(sv.y) - wz(my);
        }
      }
    }
  } else {
    for (const nt of noticesAtTick) {
      if (nt.phase === 1 && nt.radius > 0) {
        activeSalvos.push({ ox: mx, oy: my, tx: nt.x, ty: nt.y, radius: nt.radius, fireTick: nt.tick, flight });
      }
    }
  }

  if (mortarEmp && s0 && s0.sites && s0.sites[2]) {
    const ms = s0.sites[2];
    const curHalf = s0.cart?.half ?? 0;
    const localT = curHalf === 1 && R?.halfTick ? Math.max(0, ti - R.halfTick) : ti;
    updateMortarEmplacement(mortarEmp, {
      hp: ms.hp,
      cdLeft: Math.max(0, ms.ready - localT),
      tau,
      fireAge: latestFireAge,
      targetDx: latestDx,
      targetDz: latestDz
    });
  }

  mortarFx.update(tau, activeSalvos);
}
