// Crown Lake V3b mode layer plugin:
// - Annular lake with animated shimmer rings + stone shoreline rims + 3 detailed stone bridges with lanterns
// - 3D stylized swaying grass blade clusters for stealth zones
// - 3 team-colored translucent circular spawn barrier forcefields (Blue / Red / Green)
// - Detailed 5-spire golden Royal Crown + ground light beacon + holder crown-buff aura + pickup/drop burst VFX
// - Shared 3D mortar emplacement + parabolic shell flight + shrinking warning + multi-layer explosion VFX
import { createMortarEmplacement, updateMortarEmplacement, createMortarFxSystem } from './mortar-fx.js';

export const MODE_ID = 'crown';
export const TEAM_COLS = ['#2563eb', '#e11d48', '#16a34a'];
const TEAM_HEX = [0x38bdf8, 0xfb7185, 0x4ade80];

function hash2(a, b) {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function createRoyalCrownMesh(THREE) {
  const grp = new THREE.Group();
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xfacc15, emissive: 0xd97706, emissiveIntensity: 0.72, roughness: 0.22, metalness: 0.72
  });
  const gemMat = new THREE.MeshStandardMaterial({
    color: 0xf43f5e, emissive: 0xe11d48, emissiveIntensity: 0.9, roughness: 0.15, metalness: 0.2
  });
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.32, 0.18, 16, 1, true), goldMat);
  band.material.side = THREE.DoubleSide;
  const baseRing = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.055, 8, 20), goldMat);
  baseRing.rotation.x = Math.PI / 2;
  baseRing.position.y = -0.07;
  grp.add(band, baseRing);

  const spireCount = 5;
  for (let i = 0; i < spireCount; i++) {
    const a = (i / spireCount) * Math.PI * 2;
    const spire = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.34, 4), goldMat);
    spire.position.set(Math.cos(a) * 0.33, 0.20, Math.sin(a) * 0.33);
    spire.rotation.y = -a;
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.065, 0), gemMat);
    gem.position.set(Math.cos(a) * 0.33, 0.38, Math.sin(a) * 0.33);
    grp.add(spire, gem);
  }
  return grp;
}

function createGrassClumpGeometry(THREE) {
  // 5 curved tapered grass blades fanning outward from root, with rich root->tip vertex colors
  const positions = [];
  const normals = [];
  const colors = [];
  const indices = [];
  const segs = 4;
  const blades = [
    { az: 0.0, lean: 0.28, h: 1.00, w: 0.17, ox: 0.0, oz: 0.0 },
    { az: 1.25, lean: 0.34, h: 0.92, w: 0.16, ox: 0.06, oz: 0.04 },
    { az: 2.52, lean: 0.30, h: 1.06, w: 0.18, ox: -0.05, oz: 0.06 },
    { az: 3.78, lean: 0.36, h: 0.88, w: 0.15, ox: -0.06, oz: -0.05 },
    { az: 5.04, lean: 0.32, h: 0.96, w: 0.16, ox: 0.05, oz: -0.06 },
  ];
  const rootCol = new THREE.Color(0x14532d);
  const midCol = new THREE.Color(0x16a34a);
  const tipCol = new THREE.Color(0x86efac);
  const tmpCol = new THREE.Color();

  for (const b of blades) {
    const ca = Math.cos(b.az), sa = Math.sin(b.az);
    const px = -sa, pz = ca; // blade width axis perpendicular to lean direction
    const baseVert = positions.length / 3;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const y = b.h * t;
      const bend = b.lean * t * t;
      const hw = b.w * 0.5 * (1 - t * 0.92);
      const cx = b.ox + ca * bend;
      const cz = b.oz + sa * bend;
      if (t < 0.5) tmpCol.copy(rootCol).lerp(midCol, t * 2);
      else tmpCol.copy(midCol).lerp(tipCol, (t - 0.5) * 2);

      // Left and right edges of blade segment
      positions.push(cx - px * hw, y, cz - pz * hw);
      positions.push(cx + px * hw, y, cz + pz * hw);
      const nx = ca * 0.35, ny = 0.85, nz = sa * 0.35;
      normals.push(nx, ny, nz, nx, ny, nz);
      colors.push(tmpCol.r, tmpCol.g, tmpCol.b, tmpCol.r, tmpCol.g, tmpCol.b);
    }
    for (let s = 0; s < segs; s++) {
      const r0 = baseVert + s * 2;
      const r1 = r0 + 2;
      indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function pointInLake(lake, x, y) {
  if (!lake || !lake.on) return false;
  const dx = x - lake.cx, dy = y - lake.cy;
  const d = Math.hypot(dx, dy);
  if (d <= lake.inner + 400 || d >= lake.outer - 400) return false;
  for (const mdeg of (lake.angles || [])) {
    const rad = (mdeg / 1000) * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    if (dx * c + dy * s >= 0 && Math.abs(-dx * s + dy * c) <= lake.bridge_half) return false;
  }
  return true;
}

function pointInWalls(walls, x, y, pad = 400) {
  for (const [x0, y0, x1, y1] of (walls || [])) {
    if (x >= x0 - pad && x <= x1 + pad && y >= y0 - pad && y <= y1 + pad) return true;
  }
  return false;
}

export function buildModeLayer(THREE, arenaGrp, map, wx, wz) {
  const c = map.crown;
  if (!c) return null;
  const grp = new THREE.Group();
  grp.name = 'crown-layer';

  // 1. Annular lake ring + animated ripple rings + 3 stone bridges with lanterns
  const lakeRipples = [];
  if (c.lake && c.lake.on) {
    const { cx, cy, inner, outer, bridge_half, angles } = c.lake;
    const lcx = wx(cx), lcz = wz(cy);
    const lakeMesh = new THREE.Mesh(
      new THREE.RingGeometry(wx(inner), wx(outer), 88),
      new THREE.MeshStandardMaterial({
        color: 0x0284c7, emissive: 0x0369a1, emissiveIntensity: 0.38,
        roughness: 0.18, metalness: 0.25, transparent: true, opacity: 0.72, side: THREE.DoubleSide
      })
    );
    lakeMesh.rotation.x = -Math.PI / 2;
    lakeMesh.position.set(lcx, 0.014, lcz);
    grp.add(lakeMesh);

    // Subtle concentric water shimmer rings
    for (let r = 0; r < 3; r++) {
      const f = 0.25 + r * 0.25;
      const rr = wx(inner + (outer - inner) * f);
      const rip = new THREE.Mesh(
        new THREE.RingGeometry(rr - 0.05, rr + 0.05, 72),
        new THREE.MeshBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false })
      );
      rip.rotation.x = -Math.PI / 2;
      rip.position.set(lcx, 0.022, lcz);
      grp.add(rip);
      lakeRipples.push({ mesh: rip, phase: r * 2.1 });
    }

    // Raised stone embankment rims
    for (const rimR of [inner, outer]) {
      const rim = new THREE.Mesh(
        new THREE.RingGeometry(wx(rimR) - 0.12, wx(rimR) + 0.12, 88),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.75, metalness: 0.12, side: THREE.DoubleSide })
      );
      rim.rotation.x = -Math.PI / 2;
      rim.position.set(lcx, 0.024, lcz);
      grp.add(rim);
    }

    // 3 stone bridges (wz = +y / 4000, so +sin on Z and rotation.y = -rad!)
    const len = wx(outer - inner + 950);
    const wid = wx(bridge_half * 2);
    const deckMat = new THREE.MeshStandardMaterial({ color: 0xd6d3d1, roughness: 0.78, metalness: 0.08 });
    const railMat = new THREE.MeshStandardMaterial({ color: 0x78716c, roughness: 0.72 });
    const lanternMat = new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xf59e0b, emissiveIntensity: 1.0 });
    for (const mdeg of angles) {
      const rad = (mdeg / 1000) * Math.PI / 180;
      const midR = wx((inner + outer) / 2);
      const bGrp = new THREE.Group();
      bGrp.position.set(lcx + Math.cos(rad) * midR, 0.055, lcz + Math.sin(rad) * midR);
      bGrp.rotation.y = -rad;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(len, 0.13, wid), deckMat);
      deck.receiveShadow = true;
      bGrp.add(deck);
      for (const sz of [-1, 1]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.24, 0.18), railMat);
        rail.position.set(0, 0.12, sz * (wid * 0.5 - 0.09));
        rail.castShadow = true;
        bGrp.add(rail);
        for (const sx of [-len * 0.46, len * 0.46]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.42, 0.24), railMat);
          post.position.set(sx, 0.21, sz * (wid * 0.5 - 0.09));
          const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), lanternMat);
          lamp.position.set(sx, 0.48, sz * (wid * 0.5 - 0.09));
          bGrp.add(post, lamp);
        }
      }
      grp.add(bGrp);
    }
  }

  // 2. Dense Human-Height Animated 3D Tall Grass Patches (single InstancedMesh draw call!)
  const grassInstances = [];
  let grassInstMesh = null;
  if (c.grass && c.grass.length) {
    c.grass.forEach(([gx, gy, rx, ry], gi) => {
      const cx = wx(gx), cz = wz(gy), wrx = wx(rx), wry = wx(ry);
      // Soft dark-moss floor patch beneath tall grass
      const gMesh = new THREE.Mesh(
        new THREE.CircleGeometry(1, 40),
        new THREE.MeshBasicMaterial({ color: 0x0f3d21, transparent: true, opacity: 0.62, side: THREE.DoubleSide, depthWrite: false })
      );
      gMesh.rotation.x = -Math.PI / 2;
      gMesh.scale.set(wrx, wry, 1);
      gMesh.position.set(cx, 0.024, cz);
      grp.add(gMesh);

      const gBorder = new THREE.Mesh(
        new THREE.RingGeometry(0.955, 1.0, 40),
        new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.62, side: THREE.DoubleSide, depthWrite: false })
      );
      gBorder.rotation.x = -Math.PI / 2;
      gBorder.scale.set(wrx, wry, 1);
      gBorder.position.set(cx, 0.030, cz);
      grp.add(gBorder);

      // Generate ~110 lush multi-blade human-height clumps per patch (filtered against lake & walls)
      const count = 115;
      for (let k = 0; k < count; k++) {
        // Golden-angle Vogel spiral distribution for even, natural coverage with organic jitter
        const t = (k + 0.5) / count;
        const rr = Math.sqrt(t) * (0.90 + 0.06 * hash2(gi * 41 + k, 1.7));
        const ang = k * 2.39996323 + hash2(gi * 29 + k, 3.1) * 0.55;
        const mgX = gx + Math.cos(ang) * rx * rr;
        const mgY = gy + Math.sin(ang) * ry * rr;
        if (pointInLake(c.lake, mgX, mgY) || pointInWalls(map.walls, mgX, mgY, 450)) continue;
        // Full human-height (1.18..1.50) in interior, gently shorter (0.85..1.12) near rim
        const edgeFade = 1 - Math.max(0, (rr - 0.72) / 0.28) * 0.28;
        const hScale = (1.18 + hash2(gi * 71 + k, 4.1) * 0.34) * edgeFade;
        const wScale = 0.88 + hash2(gi * 83 + k, 5.3) * 0.36;
        grassInstances.push({
          x: wx(mgX),
          z: wz(mgY),
          rotY: hash2(k * 17, gi * 11) * Math.PI * 2,
          hScale,
          wScale,
          phase: (wx(mgX) * 0.35 + wz(mgY) * 0.25) + hash2(k * 13, gi * 7) * 1.4,
        });
      }
    });

    if (grassInstances.length > 0) {
      const clumpGeo = createGrassClumpGeometry(THREE);
      const clumpMat = new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.72, metalness: 0.04, side: THREE.DoubleSide
      });
      grassInstMesh = new THREE.InstancedMesh(clumpGeo, clumpMat, grassInstances.length);
      grassInstMesh.castShadow = false;
      grassInstMesh.receiveShadow = true;
      const dummy = new THREE.Object3D();
      grassInstances.forEach((g, idx) => {
        dummy.position.set(g.x, 0.015, g.z);
        dummy.rotation.set(0, g.rotY, 0);
        dummy.scale.set(g.wScale, g.hScale, g.wScale);
        dummy.updateMatrix();
        grassInstMesh.setMatrixAt(idx, dummy.matrix);
      });
      grassInstMesh.instanceMatrix.needsUpdate = true;
      grp.add(grassInstMesh);
    }
  }

  // 3. 3 Inward-Facing 180-deg Semicircle Spawn Barrier Forcefields (Blue A / Red B / Green C)
  const gateWalls = [];
  if (c.gates) {
    c.gates.forEach(([gx, gy, gr], i) => {
      const col = new THREE.Color(TEAM_COLS[i % 3]);
      const r = wx(gr);
      const cx = wx(gx), cz = wz(gy);
      // Inward normal pointing from edge gate center toward map center (0, 0)
      const normLen = Math.hypot(cx, cz) || 1;
      const nx = -cx / normLen, nz = -cz / normLen;
      // Circle/Ring rotated by rx=-PI/2 maps local angle theta -> world (cos theta, -sin theta)
      const semiStart = Math.atan2(-nz, nx) - Math.PI / 2;
      // Cylinder maps angle phi -> world (sin phi, cos phi)
      const cylStart = Math.atan2(nx, nz) - Math.PI / 2;

      const fill = new THREE.Mesh(
        new THREE.CircleGeometry(r, 48, semiStart, Math.PI),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide })
      );
      fill.rotation.x = -Math.PI / 2;
      fill.position.set(cx, 0.018, cz);

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(r - 0.16, r, 48, 1, semiStart, Math.PI),
        new THREE.MeshBasicMaterial({ color: TEAM_HEX[i % 3], transparent: true, opacity: 0.92, side: THREE.DoubleSide })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(cx, 0.035, cz);

      // Low translucent curved barrier curtain strictly inside the hex boundary
      const wall = new THREE.Mesh(
        new THREE.CylinderGeometry(r, r, 0.55, 48, 1, true, cylStart, Math.PI),
        new THREE.MeshBasicMaterial({ color: TEAM_HEX[i % 3], transparent: true, opacity: 0.15, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })
      );
      wall.position.set(cx, 0.28, cz);
      grp.add(fill, ring, wall);
      gateWalls.push(wall);
    });
  }

  // 4. Shared Mortar Emplacement
  let mortarEmp = null;
  if (c.mortar) {
    mortarEmp = createMortarEmplacement(THREE, wx(c.mortar[0]), wz(c.mortar[1]), wx);
    grp.add(mortarEmp.grp);
  }

  // 5. Royal Crown + Vertical Ground Light Beam + Holder Crown-Buff Aura + Pickup/Drop Burst Ring
  const crownMesh = createRoyalCrownMesh(THREE);
  crownMesh.position.set(0, 1.0, 0);
  grp.add(crownMesh);

  const crownBeam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.42, 6.2, 16, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })
  );
  crownBeam.position.set(0, 3.1, 0);
  grp.add(crownBeam);

  const holderAura = new THREE.Mesh(
    new THREE.RingGeometry(0.65, 0.95, 32),
    new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.85, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  holderAura.rotation.x = -Math.PI / 2;
  holderAura.visible = false;
  grp.add(holderAura);

  const crownBurstRing = new THREE.Mesh(
    new THREE.RingGeometry(0.75, 1.0, 36),
    new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  crownBurstRing.rotation.x = -Math.PI / 2;
  crownBurstRing.visible = false;
  grp.add(crownBurstRing);

  // 5b. Center Speed Boost Item (spawns at 45s / 900t at (0,0), respawns 30s / 600t)
  let boostFx = null;
  if (c.boost && c.boost.enabled) {
    const bx = wx(c.boost.x || 0), bz = wz(c.boost.y || 0);
    const br = wx(c.boost.r || 2500);
    const bGrp = new THREE.Group();
    bGrp.position.set(bx, 0, bz);

    const padBase = new THREE.Mesh(
      new THREE.RingGeometry(br * 0.78, br * 0.96, 36),
      new THREE.MeshBasicMaterial({ color: 0x06b6d4, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false })
    );
    padBase.rotation.x = -Math.PI / 2;
    padBase.position.y = 0.028;
    bGrp.add(padBase);

    const chargeMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.88, side: THREE.DoubleSide, depthWrite: false });
    const chargeRing = new THREE.Mesh(new THREE.RingGeometry(br * 0.96, br * 1.14, 36, 1, 0, 0.01), chargeMat);
    chargeRing.rotation.x = -Math.PI / 2;
    chargeRing.position.y = 0.034;
    bGrp.add(chargeRing);

    const orbGrp = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.34, 0),
      new THREE.MeshStandardMaterial({
        color: 0x22d3ee, emissive: 0x06b6d4, emissiveIntensity: 1.1, roughness: 0.16, metalness: 0.35
      })
    );
    const ringA = new THREE.Mesh(
      new THREE.TorusGeometry(0.50, 0.045, 8, 24),
      new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xf59e0b, emissiveIntensity: 0.95, roughness: 0.2 })
    );
    ringA.rotation.x = Math.PI * 0.36;
    const ringB = new THREE.Mesh(
      new THREE.TorusGeometry(0.42, 0.035, 8, 24),
      new THREE.MeshStandardMaterial({ color: 0x67e8f9, emissive: 0x0ea5e9, emissiveIntensity: 0.95, roughness: 0.2 })
    );
    ringB.rotation.x = -Math.PI * 0.36;
    ringB.rotation.y = Math.PI * 0.5;
    orbGrp.add(core, ringA, ringB);
    orbGrp.position.y = 0.72;
    orbGrp.visible = false;
    bGrp.add(orbGrp);

    const boostBurst = new THREE.Mesh(
      new THREE.RingGeometry(0.65, 1.0, 36),
      new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    boostBurst.rotation.x = -Math.PI / 2;
    boostBurst.position.y = 0.11;
    boostBurst.visible = false;
    bGrp.add(boostBurst);

    grp.add(bGrp);
    boostFx = { bGrp, padBase, chargeRing, orbGrp, ringA, ringB, boostBurst, br, lastArcStep: -1, first: c.boost.first || 900, respawn: c.boost.respawn || 600 };
  }

  // 6. Shared Mortar FX System
  const mortarFx = createMortarFxSystem(THREE, grp, wx, wz);

  arenaGrp.add(grp);
  return {
    THREE, grp, c, crownMesh, crownBeam, holderAura, crownBurstRing, boostFx,
    mortarEmp, mortarFx, lakeRipples, grassInstances, grassInstMesh,
    grassDummy: new THREE.Object3D(), gateWalls, wx, wz
  };
}

export function updateModeLayer(handle, state, _noticesAtTick = [], ctx = {}) {
  if (!handle) return;
  const { THREE, c, crownMesh, crownBeam, holderAura, crownBurstRing, boostFx, mortarEmp, mortarFx, lakeRipples, grassInstances, grassInstMesh, grassDummy, gateWalls, wx, wz } = handle;
  const tau = ctx.tau ?? (state?.t || 0);
  const ti = ctx.ti ?? Math.floor(tau);
  const frac = Math.max(0, Math.min(1, tau - ti));
  const R = ctx.R;
  const s0 = ctx.rawState || state;
  const s1 = R?.states?.[ti + 1] || s0;

  // Gentle animations for lake ripples, lush tall grass wind waves + hero parting, and spawn forcefields
  for (const r of lakeRipples) {
    r.mesh.material.opacity = 0.14 + 0.18 * (0.5 + 0.5 * Math.sin(tau * 0.12 + r.phase));
  }
  if (grassInstMesh && grassInstances && grassInstances.length) {
    const aliveUnits = [];
    const hiddenSlots = ctx.hiddenSlots || null;
    if (state?.units) {
      for (let p = 0; p < 6; p++) {
        if (hiddenSlots && hiddenSlots[p]) continue;
        const u = state.units[p];
        if (u && u.alive) aliveUnits.push([wx(u.x), wz(u.y)]);
      }
    }
    const windT = tau * 0.11;
    for (let i = 0; i < grassInstances.length; i++) {
      const g = grassInstances[i];
      let swayX = Math.sin(windT + g.phase) * 0.14 + Math.sin(windT * 1.9 + g.phase * 1.7) * 0.04;
      let swayZ = Math.cos(windT * 0.85 + g.phase) * 0.10;
      for (let u = 0; u < aliveUnits.length; u++) {
        const dx = g.x - aliveUnits[u][0];
        const dz = g.z - aliveUnits[u][1];
        const d2 = dx * dx + dz * dz;
        if (d2 < 0.95 * 0.95 && d2 > 1e-4) {
          const d = Math.sqrt(d2);
          const push = (1 - d / 0.95) * 0.58;
          swayZ += (dz / d) * push;
          swayX -= (dx / d) * push;
        }
      }
      grassDummy.position.set(g.x, 0.015, g.z);
      grassDummy.rotation.set(swayZ, g.rotY, swayX);
      grassDummy.scale.set(g.wScale, g.hScale, g.wScale);
      grassDummy.updateMatrix();
      grassInstMesh.setMatrixAt(i, grassDummy.matrix);
    }
    grassInstMesh.instanceMatrix.needsUpdate = true;
  }
  gateWalls.forEach((w, idx) => {
    w.material.opacity = 0.11 + 0.05 * Math.sin(tau * 0.15 + idx * 2.1);
  });

  // Update Crown position (smoothly above holder's head or floating with beam when dropped)
  if (s0 && s0.crown) {
    const cr0 = s0.crown;
    const holder = cr0.holder;
    let cx = wx(cr0.x), cz = wz(cr0.y);
    if (holder >= 0 && holder < 6 && state?.units?.[holder]?.alive) {
      const hu = state.units[holder];
      cx = wx(hu.x);
      cz = wz(hu.y);
      crownMesh.position.set(cx, 2.05 + Math.sin(tau * 0.2) * 0.08, cz);
      crownMesh.scale.setScalar(0.88);
      crownBeam.visible = false;
      holderAura.visible = true;
      holderAura.position.set(cx, 0.05, cz);
      holderAura.rotation.z = tau * 0.08;
      const sc = 0.95 + 0.1 * Math.sin(tau * 0.25);
      holderAura.scale.setScalar(sc);
    } else {
      if (s1?.crown && s1.crown.holder < 0) {
        cx = wx(cr0.x + (s1.crown.x - cr0.x) * frac);
        cz = wz(cr0.y + (s1.crown.y - cr0.y) * frac);
      }
      crownMesh.position.set(cx, 0.95 + Math.sin(tau * 0.18) * 0.14, cz);
      crownMesh.scale.setScalar(1.15);
      crownBeam.visible = true;
      crownBeam.position.set(cx, 3.1, cz);
      crownBeam.material.opacity = 0.18 + 0.1 * Math.sin(tau * 0.22);
      holderAura.visible = false;
    }
    crownMesh.rotation.y = tau * 0.07;
  }

  // Crown pick / drop burst ring animation
  crownBurstRing.visible = false;
  if (R?.evByT) {
    for (let et = Math.max(0, ti - 14); et <= ti; et++) {
      const evs = R.evByT.get(et);
      if (!evs) continue;
      for (const e of evs) {
        if (e.kind !== 'crown_pick' && e.kind !== 'crown_drop') continue;
        const age = tau - e.t;
        if (age < 0 || age > 14) continue;
        const k = age / 14;
        const stAt = R.states[et]?.crown || s0?.crown;
        if (!stAt) continue;
        crownBurstRing.visible = true;
        crownBurstRing.position.set(wx(stAt.x), 0.09, wz(stAt.y));
        crownBurstRing.scale.setScalar(0.5 + k * 2.8);
        crownBurstRing.material.color.setHex(e.kind === 'crown_pick' ? 0xfacc15 : 0xfb7185);
        crownBurstRing.material.opacity = (1 - k) * 0.9;
      }
    }
  }

  // Center Speed Boost Item visual state & pickup shockwave
  if (boostFx && s0 && s0.boost) {
    const b = s0.boost;
    const active = !!b.on;
    boostFx.orbGrp.visible = active;
    if (active) {
      boostFx.orbGrp.position.y = 0.72 + Math.sin(tau * 0.22) * 0.12;
      boostFx.orbGrp.rotation.y = tau * 0.14;
      boostFx.ringA.rotation.z = tau * 0.22;
      boostFx.ringB.rotation.z = -tau * 0.18;
      boostFx.padBase.material.opacity = 0.52 + 0.2 * Math.sin(tau * 0.24);
      boostFx.padBase.material.color.setHex(0x22d3ee);
      boostFx.chargeRing.visible = false;
    } else {
      boostFx.padBase.material.opacity = 0.24;
      boostFx.padBase.material.color.setHex(0x0284c7);
      const denom = ti < boostFx.first ? boostFx.first : boostFx.respawn;
      const prog = Math.max(0.01, Math.min(1, 1 - (b.timer || 0) / Math.max(1, denom)));
      const arcStep = Math.round(prog * 36);
      if (arcStep !== boostFx.lastArcStep) {
        boostFx.lastArcStep = arcStep;
        boostFx.chargeRing.geometry.dispose();
        boostFx.chargeRing.geometry = new THREE.RingGeometry(boostFx.br * 0.96, boostFx.br * 1.14, 36, 1, 0, Math.PI * 2 * (arcStep / 36));
      }
      boostFx.chargeRing.visible = true;
    }
    boostFx.boostBurst.visible = false;
    if (R?.evByT) {
      for (let et = Math.max(0, ti - 14); et <= ti; et++) {
        const evs = R.evByT.get(et);
        if (!evs) continue;
        for (const e of evs) {
          if (e.kind !== 'item' || e.b !== 2) continue;
          const age = tau - e.t;
          if (age < 0 || age > 14) continue;
          const k = age / 14;
          boostFx.boostBurst.visible = true;
          boostFx.boostBurst.scale.setScalar(0.6 + k * 3.4);
          boostFx.boostBurst.material.opacity = (1 - k) * 0.95;
        }
      }
    }
  }

  // Shared Mortar emplacement & parabolic shell + explosion VFX
  const activeSalvos = [];
  let latestFireAge = -1, latestDx = 0, latestDz = 0;
  const flight = c.mortar_spec?.flight || 60;
  const mx = c.mortar ? c.mortar[0] : 0, my = c.mortar ? c.mortar[1] : 0;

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
  }

  if (mortarEmp && s0 && s0.mortar) {
    updateMortarEmplacement(mortarEmp, {
      hp: s0.mortar.hp,
      cdLeft: s0.mortar.cdLeft,
      tau,
      fireAge: latestFireAge,
      targetDx: latestDx,
      targetDz: latestDz
    });
  }

  mortarFx.update(tau, activeSalvos);
}
