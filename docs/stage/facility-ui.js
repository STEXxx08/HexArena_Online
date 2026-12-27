// facility-ui.js —— HexArena S2 设施交互提示、长按部署/重建与 2D 全图战术迫击炮瞄准盘
//
// 支持 Payload (哨兵 0/1 + 迫击炮 2) 与 Crown (迫击炮 2)：
//   - PC 端：默认交互键 F（可改键）；迫击炮默认短按切换（左键发射/再按F或右键取消），备选按住瞄准松开发射
//   - 移动端：居中下方条件显示交互按钮；迫击炮按住弹出全图瞄准且初始自动锁定最近可见敌人，拖动微调、松开发射
//   - 损毁设施重建 / 存活哨兵重部署：长按交互键或移动端按钮持续发送 ACT_REBUILD (10)，自动抑制移动防打断

const TEAM_COLORS = ['#38bdf8', '#fb7185', '#4ade80'];
const MORTAR_RADIUS = 25000;

function pointInsideHex(map, x, y) {
  const r = map?.hex_r || 100000;
  const h = map?.hex_h || 86600;
  if (Math.abs(y) > h) return false;
  if (Math.abs(x) > r) return false;
  return 0.8660254 * Math.abs(x) + 0.5 * Math.abs(y) <= h + 50;
}

function clampToHex(map, x, y) {
  let cx = Math.round(x);
  let cy = Math.round(y);
  if (pointInsideHex(map, cx, cy)) return { x: cx, y: cy };
  let lo = 0, hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) * 0.5;
    if (pointInsideHex(map, cx * mid, cy * mid)) lo = mid;
    else hi = mid;
  }
  return { x: Math.round(cx * lo), y: Math.round(cy * lo) };
}

function pointInGrass(map, x, y) {
  const list = map?.crown?.grass || [];
  for (let i = 0; i < list.length; i++) {
    const [gx, gy, rx, ry] = list[i];
    const dx = (x - gx) / Math.max(1, rx);
    const dy = (y - gy) / Math.max(1, ry);
    if (dx * dx + dy * dy <= 1) return i;
  }
  return -1;
}

export function detectInteractableFacility(R, st, rawSt, humanSlot) {
  if (!R || !R.map || !st || humanSlot < 0 || humanSlot >= 6) return null;
  const mode = R.map.mode || 'classic';
  if (mode !== 'payload' && mode !== 'crown') return null;
  const me = st.units?.[humanSlot];
  const pl = R.players?.[humanSlot];
  if (!me || !pl || pl.disabled || !me.alive) return null;
  const ti = st.t ?? R.n ?? 0;

  const candidates = [];
  if (mode === 'payload') {
    const p = R.map.payload;
    if (!p) return null;
    const sites = rawSt?.sites || {};
    // 0/1: 哨兵机枪（仅守方 team === 1）
    if (pl.team === 1 && Array.isArray(p.towers)) {
      for (let id = 0; id < Math.min(2, p.towers.length); id++) {
        const [tx, ty] = p.towers[id];
        const d2 = (me.x - tx) ** 2 + (me.y - ty) ** 2;
        if (d2 > 6000 * 6000) continue;
        const info = sites[id] || { hp: 25000, ready: 0, owner: -1 };
        const destroyed = info.hp <= 0;
        const deployed = !destroyed && info.owner >= 0;
        let actionType = 'deploy';
        let label = `部署哨兵 ${id + 1}`;
        let shortLabel = '部署炮台';
        if (destroyed) {
          actionType = 'rebuild';
          label = `长按重建哨兵 ${id + 1} (5s)`;
          shortLabel = '长按重建';
        } else if (deployed) {
          actionType = 'redeploy';
          label = `长按重部署哨兵 ${id + 1} (5s)`;
          shortLabel = '长按重部署';
        }
        candidates.push({ pad: id, d2, kind: 'sentry', actionType, label, shortLabel, x: tx, y: ty, hp: info.hp, cdLeft: 0 });
      }
    }
    // 2: 共享迫击炮
    if (Array.isArray(p.mortar)) {
      const [mx, my] = p.mortar;
      const d2 = (me.x - mx) ** 2 + (me.y - my) ** 2;
      if (d2 <= 6000 * 6000) {
        const info = sites[2] || { hp: 25000, ready: 0, owner: -1 };
        const cdLeft = Math.max(0, (info.ready || 0) - ti);
        let actionType = 'mortar_fire';
        let label = '发射迫击炮';
        let shortLabel = '迫击炮';
        if (info.hp <= 0) {
          actionType = 'rebuild';
          label = '长按重建迫击炮 (5s)';
          shortLabel = '长按重建';
        } else if (cdLeft > 0) {
          actionType = 'cooldown';
          label = `迫击炮冷却中 (${(cdLeft / 20).toFixed(1)}s)`;
          shortLabel = `冷却 ${(cdLeft / 20).toFixed(0)}s`;
        }
        candidates.push({ pad: 2, d2, kind: 'mortar', actionType, label, shortLabel, x: mx, y: my, hp: info.hp, cdLeft });
      }
    }
  } else if (mode === 'crown') {
    const c = R.map.crown;
    if (c && Array.isArray(c.mortar)) {
      const [mx, my] = c.mortar;
      const d2 = (me.x - mx) ** 2 + (me.y - my) ** 2;
      if (d2 <= 5500 * 5500) {
        const ms = rawSt?.mortar || { hp: 25000, cdLeft: 0 };
        const cdLeft = Math.max(0, ms.cdLeft || 0);
        let actionType = 'mortar_fire';
        let label = '发射迫击炮';
        let shortLabel = '迫击炮';
        if (ms.hp <= 0) {
          actionType = 'rebuild';
          label = '长按重建迫击炮 (5s)';
          shortLabel = '长按重建';
        } else if (cdLeft > 0) {
          actionType = 'cooldown';
          label = `迫击炮冷却中 (${(cdLeft / 20).toFixed(1)}s)`;
          shortLabel = `冷却 ${(cdLeft / 20).toFixed(0)}s`;
        }
        candidates.push({ pad: 2, d2, kind: 'mortar', actionType, label, shortLabel, x: mx, y: my, hp: ms.hp, cdLeft });
      }
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => a.d2 - b.d2);
  const chosen = candidates[0];
  // 附带当前玩家正在进行的维修读条进度
  const repairs = rawSt?.repairs || [];
  const myRepair = repairs.find((r) => r.actor === humanSlot && r.pad === chosen.pad);
  chosen.repairProgress = myRepair ? Math.min(1, myRepair.elapsed / Math.max(1, myRepair.total)) : 0;
  return chosen;
}

function findNearestVisibleEnemy(R, st, humanSlot) {
  const me = st?.units?.[humanSlot];
  const myPl = R?.players?.[humanSlot];
  if (!me || !myPl) return null;
  const myGrass = R.map?.mode === 'crown' ? pointInGrass(R.map, me.x, me.y) : -1;
  let best = null;
  let bestD2 = Infinity;
  for (let p = 0; p < 6; p++) {
    const pl = R.players?.[p];
    const u = st.units?.[p];
    if (!pl || pl.disabled || pl.team === myPl.team || !u || !u.alive) continue;
    if ((u.flags & 32) !== 0) continue; // 隐匿不可见
    if (R.map?.mode === 'crown') {
      const eg = pointInGrass(R.map, u.x, u.y);
      if (eg >= 0 && eg !== myGrass) continue; // 保守不锁定草丛中敌人
    }
    const d2 = (u.x - me.x) ** 2 + (u.y - me.y) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = { x: u.x, y: u.y };
    }
  }
  return best;
}

export class FacilityInteractionController {
  constructor(hooks) {
    this.hooks = hooks; // { getContext, sendAction, getKeyLabel, getMortarMode, isTouchMode }
    this.overlay = document.getElementById('mortarAimOverlay');
    this.canvas = document.getElementById('mortarMapCanvas');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.titleEl = document.getElementById('mortarAimTitle');
    this.hintEl = document.getElementById('mortarAimHint');
    this.cancelBox = document.getElementById('mortarAimCancel');
    this.promptEl = document.getElementById('facilityPrompt');
    this.promptTxt = document.getElementById('facilityPromptTxt');
    this.promptBar = document.getElementById('facilityPromptFill');
    this.mobBtn = document.getElementById('mInteractBtn');
    this.mobLabel = document.getElementById('mInteractLabel');
    this.mobFill = document.getElementById('mInteractFill');

    this.aiming = false;
    this.aimSource = 'pc'; // 'pc' | 'mobile'
    this.aimX = 0;
    this.aimY = 0;
    this.aimPad = 2;
    this.aimCancelHover = false;
    this.holdingRebuild = false;
    this.rebuildPad = -1;
    this.rebuildStartWall = 0;
    this.lastRebuildSendWall = 0;
    this.currentFacility = null;
    this.mobPointerId = null;
    this.mobStartX = 0;
    this.mobStartY = 0;
    this.mobBaseAimX = 0;
    this.mobBaseAimY = 0;

    this._bindMobileButton();
    this._bindCanvasPointer();
  }

  isBlockingPrimary() {
    return this.aiming;
  }

  isHoldingRebuild() {
    return this.holdingRebuild;
  }

  reset() {
    this.cancelAim();
    this.stopRebuild();
    this.currentFacility = null;
    this.mobPointerId = null;
    if (this.promptEl) this.promptEl.classList.remove('on');
    if (this.mobBtn) this.mobBtn.classList.remove('on', 'holding', 'cooling');
  }

  _mapTransform() {
    const cv = this.canvas;
    if (!cv) return { cx: 200, cy: 175, scale: 0.0018 };
    const w = cv.width, h = cv.height;
    const pad = 26;
    const scale = Math.min((w - pad * 2) / 200000, (h - pad * 2) / 173200);
    return { cx: w * 0.5, cy: h * 0.5, scale };
  }

  _clientToWorld(clientX, clientY) {
    if (!this.canvas) return { x: 0, y: 0 };
    const rect = this.canvas.getBoundingClientRect();
    const px = ((clientX - rect.left) / Math.max(1, rect.width)) * this.canvas.width;
    const py = ((clientY - rect.top) / Math.max(1, rect.height)) * this.canvas.height;
    const { cx, cy, scale } = this._mapTransform();
    const { R } = this.hooks.getContext();
    return clampToHex(R?.map, (px - cx) / scale, (py - cy) / scale);
  }

  openMortarAim(source, initClientPt = null) {
    const { R, st, rawSt, humanSlot } = this.hooks.getContext();
    if (!R || !st || humanSlot < 0) return false;
    this.aiming = true;
    this.aimSource = source;
    this.aimPad = 2;
    this.aimCancelHover = false;

    if (source === 'mobile') {
      const enemy = findNearestVisibleEnemy(R, st, humanSlot);
      if (enemy) {
        this.aimX = enemy.x;
        this.aimY = enemy.y;
      } else if (R.map?.mode === 'payload' && rawSt?.cart) {
        this.aimX = rawSt.cart.x;
        this.aimY = rawSt.cart.y;
      } else if (R.map?.mode === 'crown' && rawSt?.crown) {
        this.aimX = rawSt.crown.x;
        this.aimY = rawSt.crown.y;
      } else {
        this.aimX = 0;
        this.aimY = 0;
      }
    } else if (initClientPt && this.canvas) {
      // PC 未锁指针时将光标直接映射到地图，锁指针时默认指向当前鼠标世界位置或场中
      const rect = this.canvas.getBoundingClientRect();
      if (initClientPt.locked) {
        const pt = clampToHex(R.map, initClientPt.worldX || 0, initClientPt.worldY || 0);
        this.aimX = pt.x;
        this.aimY = pt.y;
      } else if (rect.width > 10 && initClientPt.clientX >= rect.left && initClientPt.clientX <= rect.right &&
                 initClientPt.clientY >= rect.top && initClientPt.clientY <= rect.bottom) {
        const pt = this._clientToWorld(initClientPt.clientX, initClientPt.clientY);
        this.aimX = pt.x;
        this.aimY = pt.y;
      } else {
        const pt = clampToHex(R.map, initClientPt.worldX || 0, initClientPt.worldY || 0);
        this.aimX = pt.x;
        this.aimY = pt.y;
      }
    } else {
      this.aimX = 0;
      this.aimY = 0;
    }

    if (this.overlay) {
      this.overlay.classList.add('on');
      this.overlay.classList.toggle('is-mobile-aim', source === 'mobile');
    }
    const keyLbl = this.hooks.getKeyLabel?.() || 'F';
    const mode = this.hooks.getMortarMode?.() || 'toggle';
    if (this.titleEl) this.titleEl.textContent = '🎯 迫击炮全图战术瞄准';
    if (this.hintEl) {
      this.hintEl.textContent = source === 'mobile'
        ? '拖动微调落点 · 松开发射 · 拖至取消区放弃'
        : (mode === 'hold'
          ? `移动鼠标选择落点 · 松开 [${keyLbl}] 发射 · 右键/Esc 取消`
          : `移动鼠标选择落点 · 左键发射 · 再按 [${keyLbl}] 或右键取消`);
    }
    if (this.cancelBox) {
      this.cancelBox.style.display = source === 'mobile' ? 'flex' : 'none';
      this.cancelBox.classList.remove('active');
    }
    this.renderMortarMap();
    return true;
  }

  cancelAim() {
    this.aiming = false;
    this.aimCancelHover = false;
    if (this.overlay) this.overlay.classList.remove('on', 'is-mobile-aim');
    if (this.cancelBox) this.cancelBox.classList.remove('active');
  }

  fireMortar() {
    if (!this.aiming) return false;
    const { R } = this.hooks.getContext();
    const pt = clampToHex(R?.map, this.aimX, this.aimY);
    this.cancelAim();
    this.hooks.sendAction?.({ kind: 9, arg0: 2, arg1: pt.x, arg2: pt.y });
    return true;
  }

  startRebuild(pad) {
    this.holdingRebuild = true;
    this.rebuildPad = pad;
    this.rebuildStartWall = performance.now();
    this.lastRebuildSendWall = 0;
    this._pulseRebuild(true);
  }

  stopRebuild() {
    this.holdingRebuild = false;
    this.rebuildPad = -1;
    this.mobBtn?.classList.remove('holding');
  }

  _pulseRebuild(force = false) {
    if (!this.holdingRebuild || this.rebuildPad < 0) return;
    const now = performance.now();
    if (!force && now - this.lastRebuildSendWall < 45) return;
    this.lastRebuildSendWall = now;
    this.hooks.sendAction?.({ kind: 10, arg0: this.rebuildPad, arg1: 0, arg2: 0 });
  }

  // PC 交互键按下
  handlePcKeyDown(initClientPt) {
    const mode = this.hooks.getMortarMode?.() || 'toggle';
    if (this.aiming) {
      if (mode === 'toggle') this.cancelAim();
      return true;
    }
    const fac = this.currentFacility;
    if (!fac) return false;
    if (fac.actionType === 'deploy') {
      this.hooks.sendAction?.({ kind: 9, arg0: fac.pad, arg1: 0, arg2: 0 });
      return true;
    }
    if (fac.actionType === 'rebuild' || fac.actionType === 'redeploy') {
      this.startRebuild(fac.pad);
      return true;
    }
    if (fac.actionType === 'mortar_fire') {
      this.openMortarAim('pc', initClientPt);
      return true;
    }
    return false;
  }

  // PC 交互键松开
  handlePcKeyUp() {
    if (this.holdingRebuild) {
      this.stopRebuild();
    }
    if (this.aiming && this.aimSource === 'pc' && (this.hooks.getMortarMode?.() || 'toggle') === 'hold') {
      this.fireMortar();
      return true;
    }
    return false;
  }

  // PC 鼠标移动（支持 Pointer Lock 增量和自由鼠标坐标）
  handlePcMouseMove(e, pointerLocked) {
    if (!this.aiming || this.aimSource !== 'pc') return false;
    const { R } = this.hooks.getContext();
    if (pointerLocked) {
      const { scale } = this._mapTransform();
      const dx = (e.movementX || 0) / Math.max(0.0005, scale) * 1.15;
      const dy = (e.movementY || 0) / Math.max(0.0005, scale) * 1.15;
      const pt = clampToHex(R?.map, this.aimX + dx, this.aimY + dy);
      this.aimX = pt.x;
      this.aimY = pt.y;
    } else {
      const pt = this._clientToWorld(e.clientX, e.clientY);
      this.aimX = pt.x;
      this.aimY = pt.y;
    }
    return true;
  }

  // PC 鼠标点击
  handlePcMouseDown(e) {
    if (!this.aiming || this.aimSource !== 'pc') return false;
    if (e.button === 0) {
      if (!document.pointerLockElement && this.canvas) {
        const pt = this._clientToWorld(e.clientX, e.clientY);
        this.aimX = pt.x;
        this.aimY = pt.y;
      }
      this.fireMortar();
      return true;
    }
    if (e.button === 2) {
      e.preventDefault();
      this.cancelAim();
      return true;
    }
    return false;
  }

  _bindCanvasPointer() {
    if (!this.canvas) return;
    this.canvas.addEventListener('mousemove', (e) => {
      if (!this.aiming || this.aimSource !== 'pc' || document.pointerLockElement) return;
      const pt = this._clientToWorld(e.clientX, e.clientY);
      this.aimX = pt.x;
      this.aimY = pt.y;
    });
    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.aiming || this.aimSource !== 'pc') return;
      e.stopPropagation();
      this.handlePcMouseDown(e);
    });
    this.canvas.addEventListener('contextmenu', (e) => {
      if (this.aiming) {
        e.preventDefault();
        this.cancelAim();
      }
    });
  }

  _bindMobileButton() {
    if (!this.mobBtn) return;
    this.mobBtn.addEventListener('pointerdown', (e) => {
      const fac = this.currentFacility;
      if (!fac || fac.actionType === 'cooldown') return;
      e.preventDefault();
      e.stopPropagation();
      this.mobPointerId = e.pointerId;
      try { this.mobBtn.setPointerCapture(e.pointerId); } catch (_) {}
      this.mobStartX = e.clientX;
      this.mobStartY = e.clientY;

      if (fac.actionType === 'deploy') {
        this.hooks.sendAction?.({ kind: 9, arg0: fac.pad, arg1: 0, arg2: 0 });
      } else if (fac.actionType === 'rebuild' || fac.actionType === 'redeploy') {
        this.mobBtn.classList.add('holding');
        this.startRebuild(fac.pad);
      } else if (fac.actionType === 'mortar_fire') {
        this.openMortarAim('mobile');
        this.mobBaseAimX = this.aimX;
        this.mobBaseAimY = this.aimY;
      }
    });

    this.mobBtn.addEventListener('pointermove', (e) => {
      if (this.mobPointerId !== e.pointerId) return;
      if (!this.aiming || this.aimSource !== 'mobile') return;
      e.preventDefault();
      const { R } = this.hooks.getContext();
      const { scale } = this._mapTransform();
      // 按住拖动灵敏调整落点（从初始锁定最近敌人位置起平滑位移）
      const sensitivity = 1.65;
      const dx = (e.clientX - this.mobStartX) / Math.max(0.0005, scale) * sensitivity;
      const dy = (e.clientY - this.mobStartY) / Math.max(0.0005, scale) * sensitivity;
      const pt = clampToHex(R?.map, this.mobBaseAimX + dx, this.mobBaseAimY + dy);
      this.aimX = pt.x;
      this.aimY = pt.y;

      if (this.cancelBox) {
        const cr = this.cancelBox.getBoundingClientRect();
        this.aimCancelHover = e.clientX >= cr.left - 12 && e.clientX <= cr.right + 12 &&
                              e.clientY >= cr.top - 12 && e.clientY <= cr.bottom + 12;
        this.cancelBox.classList.toggle('active', this.aimCancelHover);
      }
    });

    const endMob = (e, cancelled = false) => {
      if (this.mobPointerId !== e.pointerId) return;
      this.mobPointerId = null;
      if (this.holdingRebuild) this.stopRebuild();
      if (this.aiming && this.aimSource === 'mobile') {
        if (cancelled || this.aimCancelHover) this.cancelAim();
        else this.fireMortar();
      }
    };
    this.mobBtn.addEventListener('pointerup', (e) => endMob(e, false));
    this.mobBtn.addEventListener('pointercancel', (e) => endMob(e, true));
  }

  update(R, st, rawSt, humanSlot, liveActive) {
    if (!liveActive || humanSlot < 0 || !R || !st) {
      if (this.currentFacility || this.aiming || this.holdingRebuild) this.reset();
      return;
    }
    const fac = detectInteractableFacility(R, st, rawSt, humanSlot);
    this.currentFacility = fac;

    // 离开范围或失活时自动退出瞄准/读条
    if (!fac) {
      if (this.holdingRebuild) this.stopRebuild();
      if (this.aiming) this.cancelAim();
    } else if (this.holdingRebuild) {
      if (fac.pad !== this.rebuildPad || (fac.actionType !== 'rebuild' && fac.actionType !== 'redeploy')) {
        this.stopRebuild();
      } else {
        this._pulseRebuild(false);
      }
    } else if (this.aiming && fac.actionType !== 'mortar_fire') {
      this.cancelAim();
    }

    const touch = Boolean(this.hooks.isTouchMode?.());
    const keyLbl = this.hooks.getKeyLabel?.() || 'F';
    const mortarMode = this.hooks.getMortarMode?.() || 'toggle';

    // 更新 PC 提示条
    if (this.promptEl) {
      const showPc = Boolean(fac) && !touch && !this.aiming;
      this.promptEl.classList.toggle('on', showPc);
      if (showPc) {
        let text = fac.label;
        if (fac.actionType === 'deploy') text = `按 [${keyLbl}] ${fac.label}`;
        else if (fac.actionType === 'rebuild' || fac.actionType === 'redeploy') text = `长按 [${keyLbl}] ${fac.label.replace(/^长按/, '')}`;
        else if (fac.actionType === 'mortar_fire') {
          text = mortarMode === 'hold' ? `按住 [${keyLbl}] 瞄准发射迫击炮` : `按 [${keyLbl}] 瞄准发射迫击炮`;
        }
        const pct = fac.repairProgress > 0 ? fac.repairProgress : (this.holdingRebuild ? Math.min(1, (performance.now() - this.rebuildStartWall) / 5000) : 0);
        if (pct > 0) text += ` · ${Math.floor(pct * 100)}%`;
        if (this.promptTxt) this.promptTxt.textContent = text;
        if (this.promptBar) this.promptBar.style.width = `${Math.round(pct * 100)}%`;
      }
    }

    // 更新移动端条件交互按钮（仅在范围内显示）
    if (this.mobBtn) {
      const showMob = Boolean(fac) && touch;
      this.mobBtn.classList.toggle('on', showMob);
      if (showMob) {
        this.mobBtn.classList.toggle('cooling', fac.actionType === 'cooldown');
        const pct = fac.repairProgress > 0 ? fac.repairProgress : (this.holdingRebuild ? Math.min(1, (performance.now() - this.rebuildStartWall) / 5000) : 0);
        if (this.mobLabel) {
          this.mobLabel.textContent = pct > 0
            ? `${Math.floor(pct * 100)}%`
            : (fac.actionType === 'mortar_fire' ? '按住开炮' : fac.shortLabel);
        }
        if (this.mobFill) this.mobFill.style.height = `${Math.round(pct * 100)}%`;
      }
    }

    if (this.aiming) {
      this.renderMortarMap();
    }
  }

  renderMortarMap() {
    if (!this.ctx || !this.canvas) return;
    const { R, st, rawSt, humanSlot } = this.hooks.getContext();
    if (!R || !R.map || !st) return;

    const ctx = this.ctx;
    const w = this.canvas.width, h = this.canvas.height;
    const { cx, cy, scale } = this._mapTransform();
    const sx = (x) => cx + x * scale;
    const sy = (y) => cy + y * scale;
    const sr = (r) => r * scale;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#09111f';
    ctx.fillRect(0, 0, w, h);

    // 1) 六边形场地底图
    const hr = R.map.hex_r || 100000;
    const hh = R.map.hex_h || 86600;
    const hex = [[hr, 0], [hr / 2, hh], [-hr / 2, hh], [-hr, 0], [-hr / 2, -hh], [hr / 2, -hh]];
    ctx.beginPath();
    hex.forEach(([x, y], i) => (i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y))));
    ctx.closePath();
    ctx.fillStyle = '#14261c';
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();

    const mode = R.map.mode || 'classic';

    // 2) Crown 湖泊、桥、草丛、出生门
    if (mode === 'crown' && R.map.crown) {
      const c = R.map.crown;
      if (c.lake?.on) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(sx(c.lake.cx), sy(c.lake.cy), sr(c.lake.outer), 0, Math.PI * 2);
        ctx.arc(sx(c.lake.cx), sy(c.lake.cy), sr(c.lake.inner), 0, Math.PI * 2, true);
        ctx.fillStyle = 'rgba(14, 165, 233, 0.45)';
        ctx.fill();
        // 三桥
        ctx.strokeStyle = '#d6bfa3';
        ctx.lineWidth = Math.max(4, sr(c.lake.bridge_half * 2));
        for (const mdeg of (c.lake.angles || [])) {
          const rad = (mdeg * Math.PI) / 180000;
          ctx.beginPath();
          ctx.moveTo(sx(c.lake.cx + Math.cos(rad) * c.lake.inner), sy(c.lake.cy + Math.sin(rad) * c.lake.inner));
          ctx.lineTo(sx(c.lake.cx + Math.cos(rad) * c.lake.outer), sy(c.lake.cy + Math.sin(rad) * c.lake.outer));
          ctx.stroke();
        }
        ctx.restore();
      }
      for (const [gx, gy, rx, ry] of (c.grass || [])) {
        ctx.beginPath();
        ctx.ellipse(sx(gx), sy(gy), sr(rx), sr(ry), 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(34, 197, 94, 0.32)';
        ctx.fill();
      }
      (c.gates || []).forEach(([gx, gy, gr], idx) => {
        ctx.beginPath();
        ctx.arc(sx(gx), sy(gy), sr(gr), 0, Math.PI * 2);
        ctx.strokeStyle = TEAM_COLORS[idx] || '#fff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      });
    }

    // 3) 水域与木箱墙
    ctx.fillStyle = 'rgba(14, 165, 233, 0.45)';
    for (const [x0, y0, x1, y1] of (R.map.waters || [])) {
      ctx.fillRect(sx(x0), sy(y0), sr(x1 - x0), sr(y1 - y0));
    }
    ctx.fillStyle = '#926c44';
    for (const [x0, y0, x1, y1] of (R.map.walls || [])) {
      ctx.fillRect(sx(x0), sy(y0), sr(x1 - x0), sr(y1 - y0));
    }

    // 4) Payload 轨道、高地、哨兵、小车
    if (mode === 'payload' && R.map.payload) {
      const p = R.map.payload;
      if (p.track?.length >= 2) {
        ctx.beginPath();
        p.track.forEach(([x, y], i) => (i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y))));
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.55)';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2;
      for (const [x0, y0, x1, y1] of (p.ledges || [])) {
        ctx.beginPath();
        ctx.moveTo(sx(x0), sy(y0));
        ctx.lineTo(sx(x1), sy(y1));
        ctx.stroke();
      }
      for (const [tx, ty] of (p.towers || [])) {
        ctx.beginPath();
        ctx.arc(sx(tx), sy(ty), 5, 0, Math.PI * 2);
        ctx.fillStyle = '#f59e0b';
        ctx.fill();
      }
      if (rawSt?.cart) {
        ctx.beginPath();
        ctx.arc(sx(rawSt.cart.x), sy(rawSt.cart.y), sr(p.radius || 15500), 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx(rawSt.cart.x), sy(rawSt.cart.y), 6.5, 0, Math.PI * 2);
        ctx.fillStyle = '#facc15';
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // 5) Crown 皇冠位置
    if (mode === 'crown' && rawSt?.crown) {
      ctx.beginPath();
      ctx.arc(sx(rawSt.crown.x), sy(rawSt.crown.y), 6, 0, Math.PI * 2);
      ctx.fillStyle = '#facc15';
      ctx.fill();
      ctx.strokeStyle = '#78350f';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 6) 单位彩色圆点（隐匿/草丛敌方不绘制）
    const me = st.units?.[humanSlot];
    const myPl = R.players?.[humanSlot];
    const myGrass = mode === 'crown' && me ? pointInGrass(R.map, me.x, me.y) : -1;
    for (let p = 0; p < 6; p++) {
      const pl = R.players?.[p];
      const u = st.units?.[p];
      if (!pl || pl.disabled || !u || !u.alive) continue;
      const isAlly = myPl && pl.team === myPl.team;
      if (!isAlly) {
        if ((u.flags & 32) !== 0) continue;
        if (mode === 'crown') {
          const eg = pointInGrass(R.map, u.x, u.y);
          if (eg >= 0 && eg !== myGrass) continue;
        }
      }
      const ux = sx(u.x), uy = sy(u.y);
      ctx.beginPath();
      ctx.arc(ux, uy, p === humanSlot ? 6 : 5, 0, Math.PI * 2);
      ctx.fillStyle = TEAM_COLORS[pl.team] || '#fff';
      ctx.fill();
      ctx.lineWidth = p === humanSlot ? 2.5 : 1.5;
      ctx.strokeStyle = p === humanSlot ? '#ffffff' : '#0f172a';
      ctx.stroke();
    }

    // 7) 当前瞄准落点 + 250 格爆炸预警圈
    const ax = sx(this.aimX), ay = sy(this.aimY);
    const blastR = sr(MORTAR_RADIUS);
    ctx.beginPath();
    ctx.arc(ax, ay, blastR, 0, Math.PI * 2);
    ctx.fillStyle = this.aimCancelHover ? 'rgba(148, 163, 184, 0.16)' : 'rgba(239, 68, 68, 0.24)';
    ctx.fill();
    ctx.strokeStyle = this.aimCancelHover ? '#94a3b8' : '#f97316';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    // 中心十字准星
    ctx.strokeStyle = this.aimCancelHover ? '#cbd5e1' : '#fef08a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ax - 10, ay); ctx.lineTo(ax + 10, ay);
    ctx.moveTo(ax, ay - 10); ctx.lineTo(ax, ay + 10);
    ctx.stroke();
  }
}
