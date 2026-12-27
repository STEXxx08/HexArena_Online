// Shared 3D Mortar emplacement model + parabolic shell flight + telegraph countdown + multi-layer explosion VFX.
// Used by both Payload V3 and Crown Lake V3b mode plugins.

function hash1(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

export function createFacilityHpBar(THREE, yOffset = 1.55) {
  const cv = document.createElement('canvas');
  cv.width = 160;
  cv.height = 40;
  const ctx = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(0, yOffset, 0);
  sprite.scale.set(1.65, 0.41, 1);
  sprite.renderOrder = 30;
  sprite.visible = false;
  return { sprite, cv, ctx, tex, lastDisp: -999 };
}

export function updateFacilityHpBar(bar, hp, maxHp = 25000) {
  if (!bar) return;
  const clamped = Math.max(0, Math.min(maxHp, hp));
  if (clamped >= maxHp) {
    bar.sprite.visible = false;
    return;
  }
  bar.sprite.visible = true;
  const disp = Math.round(clamped / 100);
  if (disp === bar.lastDisp) return;
  bar.lastDisp = disp;

  const { ctx, cv, tex } = bar;
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(10, 15, 28, 0.84)';
  ctx.strokeStyle = disp === 0 ? 'rgba(239, 68, 68, 0.85)' : 'rgba(255, 255, 255, 0.32)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(4, 4, W - 8, H - 8, 8);
  ctx.fill();
  ctx.stroke();

  const bx = 10, by = 22, bw = W - 20, bh = 10;
  ctx.fillStyle = 'rgba(30, 41, 59, 0.95)';
  ctx.fillRect(bx, by, bw, bh);
  const ratio = clamped / Math.max(1, maxHp);
  if (ratio > 0) {
    ctx.fillStyle = ratio > 0.55 ? '#4ade80' : (ratio > 0.25 ? '#facc15' : '#ef4444');
    ctx.fillRect(bx, by, Math.max(2, bw * ratio), bh);
  }

  ctx.font = 'bold 13px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = disp === 0 ? '#fca5a5' : '#f8fafc';
  ctx.fillText(disp === 0 ? '已损毁 (可修复)' : `${disp} / ${Math.round(maxHp / 100)}`, W / 2, 13);
  tex.needsUpdate = true;
}

export function createMortarEmplacement(THREE, x, z, wx) {
  const grp = new THREE.Group();
  grp.position.set(x, 0, z);

  // Outer octagonal interaction ring + armored base
  const padRing = new THREE.Mesh(
    new THREE.RingGeometry(wx(1450), wx(1850), 8),
    new THREE.MeshBasicMaterial({ color: 0xeab308, transparent: true, opacity: 0.78, side: THREE.DoubleSide })
  );
  padRing.rotation.x = -Math.PI / 2;
  padRing.position.y = 0.035;
  grp.add(padRing);

  const basePlinth = new THREE.Mesh(
    new THREE.CylinderGeometry(wx(1150), wx(1420), 0.24, 8),
    new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.55, metalness: 0.45 })
  );
  basePlinth.position.y = 0.12;
  basePlinth.castShadow = true;
  basePlinth.receiveShadow = true;
  grp.add(basePlinth);

  const accentRing = new THREE.Mesh(
    new THREE.TorusGeometry(wx(1050), 0.055, 8, 16),
    new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xb45309, emissiveIntensity: 0.45, roughness: 0.35, metalness: 0.4 })
  );
  accentRing.rotation.x = Math.PI / 2;
  accentRing.position.y = 0.24;
  grp.add(accentRing);

  // Turret swivel + elevated artillery barrel
  const turretGrp = new THREE.Group();
  turretGrp.position.y = 0.28;
  const cradle = new THREE.Mesh(
    new THREE.BoxGeometry(0.46, 0.28, 0.52),
    new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.45, metalness: 0.5 })
  );
  cradle.position.y = 0.14;
  cradle.castShadow = true;

  const barrelPivot = new THREE.Group();
  barrelPivot.position.set(0, 0.22, 0);
  barrelPivot.rotation.z = -0.95; // ~55 deg high-angle mortar pitch

  const barrelMat = new THREE.MeshStandardMaterial({ color: 0xd97706, emissive: 0x78350f, emissiveIntensity: 0.28, roughness: 0.32, metalness: 0.55 });
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.19, 0.92, 12), barrelMat);
  barrel.position.y = 0.46;
  barrel.castShadow = true;
  const muzzleRim = new THREE.Mesh(
    new THREE.TorusGeometry(0.15, 0.032, 8, 16),
    new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xf59e0b, emissiveIntensity: 0.7, roughness: 0.25 })
  );
  muzzleRim.rotation.x = Math.PI / 2;
  muzzleRim.position.y = 0.90;
  const muzzleFlash = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  muzzleFlash.position.y = 1.02;
  barrelPivot.add(barrel, muzzleRim, muzzleFlash);
  turretGrp.add(cradle, barrelPivot);
  grp.add(turretGrp);

  // Ready / cooldown status arc around pad
  const cdArc = new THREE.Mesh(
    new THREE.RingGeometry(wx(1950), wx(2180), 28),
    new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.72, side: THREE.DoubleSide })
  );
  cdArc.rotation.x = -Math.PI / 2;
  cdArc.position.y = 0.04;
  grp.add(cdArc);

  const hpBar = createFacilityHpBar(THREE, 1.65);
  grp.add(hpBar.sprite);

  return { grp, padRing, basePlinth, accentRing, turretGrp, barrelPivot, barrelMat, muzzleFlash, cdArc, hpBar };
}

export function updateMortarEmplacement(emp, { hp = 25000, cdLeft = 0, tau = 0, fireAge = -1, targetDx = 0, targetDz = 0 }) {
  if (!emp) return;
  const alive = hp > 0;
  const ready = alive && cdLeft <= 0;
  updateFacilityHpBar(emp.hpBar, hp, 25000);

  emp.turretGrp.scale.setScalar(alive ? 1.0 : 0.42);
  emp.turretGrp.position.y = alive ? 0.28 : 0.08;
  emp.barrelMat.transparent = !alive;
  emp.barrelMat.opacity = alive ? 1.0 : 0.35;
  emp.barrelMat.color.setHex(alive ? (ready ? 0xf59e0b : 0x94a3b8) : 0x475569);
  emp.barrelMat.emissive.setHex(alive ? (ready ? 0xb45309 : 0x1e293b) : 0x7f1d1d);

  emp.cdArc.material.color.setHex(!alive ? 0xef4444 : (ready ? 0x4ade80 : 0x64748b));
  emp.cdArc.material.opacity = !alive ? (0.35 + 0.25 * Math.sin(tau * 0.4)) : (ready ? 0.78 : 0.32);

  if (targetDx !== 0 || targetDz !== 0) {
    emp.turretGrp.rotation.y = -Math.atan2(targetDz, targetDx);
  }

  if (fireAge >= 0 && fireAge <= 10) {
    const k = fireAge / 10;
    emp.barrelPivot.position.y = 0.22 - 0.14 * Math.sin((1 - k) * Math.PI);
    emp.muzzleFlash.visible = fireAge <= 6;
    const fk = Math.min(1, fireAge / 6);
    emp.muzzleFlash.scale.setScalar(0.8 + fk * 1.4);
    emp.muzzleFlash.material.opacity = (1 - fk) * 0.92;
  } else {
    emp.barrelPivot.position.y = 0.22;
    emp.muzzleFlash.visible = false;
  }
}

export function createMortarFxSystem(THREE, parentGrp, wx, wz) {
  const root = new THREE.Group();
  root.name = 'mortar-fx-system';
  parentGrp.add(root);

  const shellPool = [];
  const warnPool = [];
  const blastPool = [];

  const ensureShell = (idx) => {
    while (shellPool.length <= idx) {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.15, 0.34, 6, 12),
        new THREE.MeshStandardMaterial({ color: 0xf97316, emissive: 0xfef08a, emissiveIntensity: 1.4, roughness: 0.2 })
      );
      body.rotation.x = Math.PI / 2;
      const glow = new THREE.Mesh(
        new THREE.SphereGeometry(0.32, 12, 10),
        new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      const trail = [];
      for (let i = 0; i < 6; i++) {
        const sp = new THREE.Mesh(
          new THREE.SphereGeometry(0.11 * (1 - i * 0.12), 8, 6),
          new THREE.MeshBasicMaterial({ color: i < 2 ? 0xfef08a : 0xf97316, transparent: true, opacity: 0.72 * (1 - i * 0.14), blending: THREE.AdditiveBlending, depthWrite: false })
        );
        root.add(sp);
        trail.push(sp);
      }
      grp.add(body, glow);
      grp.visible = false;
      root.add(grp);
      shellPool.push({ grp, trail });
    }
    return shellPool[idx];
  };

  const ensureWarn = (idx) => {
    while (warnPool.length <= idx) {
      const grp = new THREE.Group();
      const fill = new THREE.Mesh(
        new THREE.CircleGeometry(1, 56),
        new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide })
      );
      fill.rotation.x = -Math.PI / 2;
      const outer = new THREE.Mesh(
        new THREE.RingGeometry(0.955, 1.0, 56),
        new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.92, side: THREE.DoubleSide })
      );
      outer.rotation.x = -Math.PI / 2;
      outer.position.y = 0.01;
      const inner = new THREE.Mesh(
        new THREE.RingGeometry(0.92, 1.0, 48),
        new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.88, side: THREE.DoubleSide })
      );
      inner.rotation.x = -Math.PI / 2;
      inner.position.y = 0.018;
      const crossH = new THREE.Mesh(
        new THREE.PlaneGeometry(0.32, 0.03),
        new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
      );
      crossH.rotation.x = -Math.PI / 2;
      crossH.position.y = 0.022;
      const crossV = crossH.clone();
      crossV.rotation.z = Math.PI / 2;
      grp.add(fill, outer, inner, crossH, crossV);
      grp.visible = false;
      root.add(grp);
      warnPool.push({ grp, fill, outer, inner, crossH, crossV });
    }
    return warnPool[idx];
  };

  const ensureBlast = (idx) => {
    while (blastPool.length <= idx) {
      const grp = new THREE.Group();
      const core = new THREE.Mesh(
        new THREE.SphereGeometry(1, 20, 14),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      const fireball = new THREE.Mesh(
        new THREE.SphereGeometry(1, 20, 14),
        new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      const outerFire = new THREE.Mesh(
        new THREE.SphereGeometry(1, 18, 12),
        new THREE.MeshBasicMaterial({ color: 0xdc2626, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      const shock = new THREE.Mesh(
        new THREE.RingGeometry(0.84, 1.0, 56),
        new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.92, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false })
      );
      shock.rotation.x = -Math.PI / 2;
      shock.position.y = 0.14;
      const shock2 = new THREE.Mesh(
        new THREE.RingGeometry(0.75, 1.0, 48),
        new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false })
      );
      shock2.rotation.x = -Math.PI / 2;
      shock2.position.y = 0.08;
      const scorch = new THREE.Mesh(
        new THREE.CircleGeometry(1, 40),
        new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide })
      );
      scorch.rotation.x = -Math.PI / 2;
      scorch.position.y = 0.025;

      const smokes = [];
      for (let s = 0; s < 6; s++) {
        const sm = new THREE.Mesh(
          new THREE.DodecahedronGeometry(0.55, 1),
          new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.95, transparent: true, opacity: 0.55, depthWrite: false })
        );
        grp.add(sm);
        smokes.push(sm);
      }

      const embers = [];
      for (let e = 0; e < 18; e++) {
        const em = new THREE.Mesh(
          new THREE.BoxGeometry(0.14, 0.14, 0.36),
          new THREE.MeshBasicMaterial({ color: e % 2 === 0 ? 0xfef08a : 0xf97316, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false })
        );
        grp.add(em);
        embers.push(em);
      }

      grp.add(core, fireball, outerFire, shock, shock2, scorch);
      grp.visible = false;
      root.add(grp);
      blastPool.push({ grp, core, fireball, outerFire, shock, shock2, scorch, smokes, embers });
    }
    return blastPool[idx];
  };

  function update(tau, salvos) {
    for (const s of shellPool) {
      s.grp.visible = false;
      for (const t of s.trail) t.visible = false;
    }
    for (const w of warnPool) w.grp.visible = false;
    for (const b of blastPool) b.grp.visible = false;

    let si = 0, wi = 0, bi = 0;
    const peakH = 10.5;

    for (const sv of salvos) {
      const flight = sv.flight || 60;
      const ox = wx(sv.ox), oz = wz(sv.oy);
      const tx = wx(sv.tx), tz = wz(sv.ty);
      const rad = wx(sv.radius || 25000);
      const age = tau - sv.fireTick;
      const impactAge = tau - (sv.fireTick + flight);

      // 1. In-flight parabolic shell & shrinking ground telegraph
      if (age >= 0 && age <= flight) {
        const p = Math.max(0, Math.min(1, age / flight));
        const warn = ensureWarn(wi++);
        warn.grp.visible = true;
        warn.grp.position.set(tx, 0.055, tz);
        warn.grp.scale.set(rad, 1, rad);
        const pulse = 0.82 + 0.18 * Math.sin(tau * (0.45 + p * 0.9));
        warn.fill.material.color.setHex(p > 0.75 ? 0xef4444 : 0xf97316);
        warn.fill.material.opacity = (0.12 + 0.20 * p) * pulse;
        warn.outer.material.color.setHex(p > 0.78 ? 0xf87171 : 0xfacc15);
        warn.outer.material.opacity = 0.75 + 0.25 * pulse;
        const innerScale = Math.max(0.06, 1 - p);
        warn.inner.scale.set(innerScale, innerScale, 1);
        warn.inner.material.opacity = 0.55 + 0.4 * p;
        warn.crossH.rotation.z = tau * 0.05;
        warn.crossV.rotation.z = tau * 0.05 + Math.PI / 2;

        const sh = ensureShell(si++);
        sh.grp.visible = true;
        const posAt = (u) => {
          const uu = Math.max(0, Math.min(1, u));
          return [ox + (tx - ox) * uu, 0.95 + peakH * 4 * uu * (1 - uu), oz + (tz - oz) * uu];
        };
        const [sx, sy, sz] = posAt(p);
        const [nx, ny, nz] = posAt(Math.min(1, p + 0.02));
        sh.grp.position.set(sx, sy, sz);
        sh.grp.lookAt(nx, ny, nz);
        for (let k = 0; k < sh.trail.length; k++) {
          const tp = p - (k + 1) * 0.022;
          if (tp <= 0) { sh.trail[k].visible = false; continue; }
          const [rx, ry, rz] = posAt(tp);
          sh.trail[k].visible = true;
          sh.trail[k].position.set(rx, ry, rz);
        }
      }

      // 2. Impact explosion VFX (30 ticks active fireball + 70 ticks fading scorch decal)
      if (impactAge >= 0 && impactAge <= 70) {
        const bl = ensureBlast(bi++);
        bl.grp.visible = true;
        bl.grp.position.set(tx, 0, tz);

        const kFire = Math.min(1, impactAge / 22);
        const kSmoke = Math.min(1, impactAge / 34);
        const kScorch = Math.min(1, impactAge / 70);

        // White-hot flash core
        if (impactAge <= 8) {
          const kc = impactAge / 8;
          bl.core.visible = true;
          bl.core.position.y = 0.6 + kc * 1.1;
          bl.core.scale.setScalar(0.6 + kc * rad * 0.58);
          bl.core.material.opacity = (1 - kc) * 0.95;
        } else {
          bl.core.visible = false;
        }

        // Expanding orange & crimson fireballs
        if (impactAge <= 22) {
          bl.fireball.visible = true;
          bl.fireball.position.y = 0.5 + kFire * 1.8;
          bl.fireball.scale.set(
            rad * (0.18 + 0.62 * Math.sqrt(kFire)),
            rad * (0.16 + 0.48 * Math.sqrt(kFire)),
            rad * (0.18 + 0.62 * Math.sqrt(kFire))
          );
          bl.fireball.material.opacity = (1 - kFire) * (1 - kFire * 0.4) * 0.82;

          bl.outerFire.visible = true;
          bl.outerFire.position.y = 0.4 + kFire * 1.4;
          bl.outerFire.scale.setScalar(rad * (0.24 + 0.72 * Math.sqrt(kFire)));
          bl.outerFire.material.opacity = (1 - kFire) * 0.52;

          // Ground shockwave rings reaching full blast radius (250 grids)
          bl.shock.visible = true;
          bl.shock.scale.setScalar(Math.max(0.1, rad * (0.14 + 0.92 * Math.pow(kFire, 0.58))));
          bl.shock.material.opacity = (1 - kFire) * 0.95;

          bl.shock2.visible = true;
          bl.shock2.scale.setScalar(Math.max(0.1, rad * (0.08 + 0.76 * Math.pow(kFire, 0.72))));
          bl.shock2.material.opacity = (1 - kFire) * 0.72;
        } else {
          bl.fireball.visible = false;
          bl.outerFire.visible = false;
          bl.shock.visible = false;
          bl.shock2.visible = false;
        }

        // Rising smoke puffs
        if (impactAge <= 34) {
          for (let s = 0; s < bl.smokes.length; s++) {
            const sm = bl.smokes[s];
            sm.visible = true;
            const ang = (s / bl.smokes.length) * Math.PI * 2 + hash1(sv.fireTick + s) * 0.8;
            const dist = rad * (0.12 + 0.36 * kSmoke) * (0.7 + 0.5 * hash1(sv.fireTick * 3 + s));
            sm.position.set(
              Math.cos(ang) * dist,
              0.45 + kSmoke * (2.6 + 1.6 * hash1(sv.fireTick * 7 + s)),
              Math.sin(ang) * dist
            );
            sm.scale.setScalar(0.55 + kSmoke * 1.9);
            sm.rotation.set(kSmoke * 1.4 + s, kSmoke * 1.1, s);
            sm.material.opacity = Math.sin(kSmoke * Math.PI) * 0.46;
          }
        } else {
          for (const sm of bl.smokes) sm.visible = false;
        }

        // Ballistic flying embers
        if (impactAge <= 26) {
          const ke = impactAge / 26;
          for (let e = 0; e < bl.embers.length; e++) {
            const em = bl.embers[e];
            em.visible = true;
            const ang = hash1(sv.fireTick * 13 + e * 5) * Math.PI * 2;
            const spd = rad * (0.45 + 0.82 * hash1(sv.fireTick * 19 + e * 7));
            const hPeak = 1.6 + 3.4 * hash1(sv.fireTick * 23 + e * 11);
            const r = spd * ke;
            const py = Math.max(0.08, 0.35 + hPeak * 4 * ke * (1 - ke));
            em.position.set(Math.cos(ang) * r, py, Math.sin(ang) * r);
            em.rotation.set(ke * 6 + e, -ang, ke * 4);
            em.scale.setScalar(Math.max(0.1, 1 - ke * 0.75));
            em.material.opacity = (1 - ke) * 0.95;
          }
        } else {
          for (const em of bl.embers) em.visible = false;
        }

        // Ground scorch crater mark
        bl.scorch.visible = true;
        bl.scorch.scale.setScalar(rad * Math.min(0.82, 0.25 + kFire * 0.65));
        bl.scorch.material.opacity = (1 - kScorch) * 0.48;
      }
    }
  }

  return { root, update };
}
