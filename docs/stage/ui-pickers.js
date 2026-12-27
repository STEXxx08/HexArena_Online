// ui-pickers.js —— 暗色胶囊选框、席位色块网格、PC 锚定下拉弹层与移动端游戏卡片选单
// 直接与底层原生 <select> 双向同步，不破坏任何现有业务逻辑与事件监听。

const PILL_SELECT_IDS = new Set([
  // 离线游玩配置
  'cmGameMode', 'cmMap', 'cmSteps', 'cmSeriesMode',
  'cmBody', 'cmMain', 'cmSub', 'cmMove', 'cmDef', 'cmUlt',
  'cmDefBody', 'cmDefMain', 'cmDefSub', 'cmDefMove', 'cmDefDef', 'cmDefUlt',
  // 在线建房 & 房间配装
  'olCreateGameMode', 'olRoomMode', 'olRoomMap', 'olRoomPreset', 'olRoomSeries', 'olRoomSteps',
  'olBody', 'olMain', 'olSub', 'olMove', 'olDef', 'olUlt',
  'olDefBody', 'olDefMain', 'olDefSub', 'olDefMove', 'olDefDef', 'olDefUlt',
  // BP 换装
  'bpBody', 'bpMain', 'bpSub', 'bpMove', 'bpDef', 'bpUlt',
  // 游戏设置短选项
  'setFpsSel', 'setPcSniperMode', 'setPcMortarMode', 'setMobCamPreset', 'setMobLayoutPreset',
]);

const SEAT_GRID_SELECT_IDS = new Set(['cmSeat']);

// 在这些弹窗内的其余原生 <select> 统一升级为：PC 端锚定下拉弹层 / 移动端紧凑 2 列游戏卡片抽屉
const MODAL_SCOPES = [
  '#customModal',
  '#onlineModal',
  '#settingsModal',
  '#bpModal',
  '#leaderboardModal',
  '#benchModal',
];

const SHORT_LABELS = {
  classic: '经典 3v3',
  payload: '推车攻防',
  crown: '皇冠 2v2v2',
  pve: '对战 AI',
  pvp: '真人对战',
  bo1: 'BO1 单局',
  bo3: 'BO3 换边',
};

function isMobileViewport() {
  return window.innerWidth <= 760 || window.innerHeight <= 480;
}

function formatPillLabel(sel, opt) {
  const id = sel.id || '';
  const val = opt.value;
  const raw = (opt.textContent || '').trim();

  if (id === 'cmGameMode' || id === 'olCreateGameMode' || id === 'olRoomMode') {
    if (SHORT_LABELS[val]) return SHORT_LABELS[val];
  }
  if (id === 'olRoomPreset') {
    if (val === 'coop3v3') return '3真人 vs 3AI';
    if (val === 'coop_2v3_1bot') return '2人+1AI vs 3AI';
  }
  if (id === 'cmSeriesMode' || id === 'olRoomSeries') {
    if (val === 'bo1') return 'BO1 单局';
    if (val === 'bo3') return 'BO3 系列赛';
  }
  if (id === 'cmSteps' || id === 'olRoomSteps') {
    const m = raw.match(/^(\d+)\s*刻/);
    if (m) return raw.includes('默认') ? `${m[1]}刻·默认` : `${m[1]}刻`;
  }
  if (id === 'cmMap' || id === 'olRoomMap') {
    const parts = raw.split('·');
    if (parts.length >= 2) return parts[parts.length - 1].trim();
  }
  if (id.endsWith('Body')) {
    if (val === '0') return '重装 150';
    if (val === '1') return '均衡 100';
    if (val === '2') return '轻盈 60';
  }
  if (id === 'setFpsSel') {
    return val === '0' ? '屏幕刷新率' : `${val} FPS`;
  }
  if (id === 'setPcSniperMode') {
    return val === 'toggle' ? '短按瞄准 · 再点早射' : '按住瞄准 · 松开发射';
  }
  if (id === 'setPcMortarMode') {
    return val === 'toggle' ? '短按瞄准 · 左键发射' : '按住瞄准 · 松开发射';
  }
  if (id === 'setMobCamPreset') {
    if (val === 'near') return '近';
    if (val === 'mid') return '中 (推荐)';
    if (val === 'far') return '远';
  }
  if (id === 'setMobLayoutPreset') {
    if (val === 'fan') return '经典扇形';
    if (val === 'grid') return '紧凑双排';
    if (val === 'wide') return '大间距';
    if (val === 'custom') return '自定义';
  }
  return raw;
}

function parseSeatMeta(opt) {
  const val = opt.value;
  const raw = (opt.textContent || '').trim();
  if (val === '-1') return { team: 'spec', main: '观战', sub: '全 AI 对抗' };
  const team = raw.includes('蓝方') ? 'a' : (raw.includes('红方') ? 'b' : (raw.includes('绿方') ? 'c' : 'spec'));
  const codeMatch = raw.match(/\b([ABC]\d)\b/);
  const subMatch = raw.match(/\(([^)]+)\)/);
  const code = codeMatch ? codeMatch[1] : raw.slice(0, 4);
  const sub = subMatch ? subMatch[1].replace(/\d+号位/, '').trim() : '';
  return { team, main: code, sub };
}

function splitOptionCardText(raw) {
  const clean = (raw || '').trim();
  // 拆出括号/中点里的补充说明作为小副标，卡片更像手游选人卡
  const m = clean.match(/^(.+?)\s*[（(]([^）)]+)[）)]\s*$/);
  if (m) return { title: m[1].trim(), sub: m[2].trim() };
  const sep = clean.indexOf(' · ');
  if (sep > 0 && sep < clean.length - 3) {
    return { title: clean.slice(0, sep).trim(), sub: clean.slice(sep + 3).trim() };
  }
  return { title: clean, sub: '' };
}

const EXPLICIT_TITLES = {
  olInRoomSeries: '赛制',
  olInRoomSteps: '对局时长',
  olPresetBot: 'AI 对手',
  olRoomBotId: 'AI 对手',
  cmTurretSelect: '炮台瞄准程序',
  olTurretSelect: '炮台瞄准程序',
  setTurretSelect: '默认炮台瞄准程序',
};

function getFieldTitle(sel) {
  if (sel.id && EXPLICIT_TITLES[sel.id]) return EXPLICIT_TITLES[sel.id];
  const lbl = sel.closest('label');
  if (lbl) {
    const clone = lbl.cloneNode(true);
    clone.querySelectorAll('select, button, input, .hx-pills, .hx-seat-grid, .hx-select-btn').forEach((n) => n.remove());
    const t = clone.textContent.replace(/\s+/g, ' ').trim();
    if (t) return t;
  }
  if (sel.classList.contains('cmBot')) {
    const span = sel.closest('label')?.querySelector('.cmBotLbl');
    if (span) return span.textContent.trim();
  }
  if (sel.closest('.seat-actions')) return '选择席位 AI';
  return '请选择';
}

const enhancedMap = new WeakMap();
const allEnhanced = new Set();

let overlayEl = null;
let panelEl = null;
let titleEl = null;
let searchWrapEl = null;
let searchInputEl = null;
let listEl = null;
let activeSel = null;
let activeTrigger = null;
let syncRaf = 0;

function scheduleSyncAll() {
  if (syncRaf) return;
  syncRaf = requestAnimationFrame(() => {
    syncRaf = 0;
    syncAllUiPickers();
  });
}

function installSelectValueHook() {
  if (HTMLSelectElement.prototype.__hxHooked) return;
  HTMLSelectElement.prototype.__hxHooked = true;
  const valDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  if (valDesc && valDesc.set && valDesc.get) {
    Object.defineProperty(HTMLSelectElement.prototype, 'value', {
      configurable: true,
      enumerable: valDesc.enumerable,
      get() { return valDesc.get.call(this); },
      set(v) {
        valDesc.set.call(this, v);
        if (enhancedMap.has(this)) scheduleSyncAll();
      },
    });
  }
  const idxDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
  if (idxDesc && idxDesc.set && idxDesc.get) {
    Object.defineProperty(HTMLSelectElement.prototype, 'selectedIndex', {
      configurable: true,
      enumerable: idxDesc.enumerable,
      get() { return idxDesc.get.call(this); },
      set(v) {
        idxDesc.set.call(this, v);
        if (enhancedMap.has(this)) scheduleSyncAll();
      },
    });
  }
}

function ensurePickerDom() {
  if (overlayEl) return;
  overlayEl = document.createElement('div');
  overlayEl.id = 'hxPickerOverlay';
  overlayEl.className = 'hx-picker-overlay';
  overlayEl.innerHTML = `
    <div class="hx-picker-panel" role="listbox" aria-labelledby="hxPickerTitle">
      <div class="hx-picker-head">
        <span id="hxPickerTitle" class="hx-picker-title">请选择</span>
        <button type="button" class="hx-picker-close" id="hxPickerClose" aria-label="关闭">✕</button>
      </div>
      <div class="hx-picker-search" id="hxPickerSearchWrap" hidden>
        <input type="text" id="hxPickerSearch" placeholder="筛选名称..." autocomplete="off">
      </div>
      <div class="hx-picker-list" id="hxPickerList"></div>
    </div>
  `;
  document.body.appendChild(overlayEl);
  panelEl = overlayEl.querySelector('.hx-picker-panel');
  titleEl = overlayEl.querySelector('#hxPickerTitle');
  searchWrapEl = overlayEl.querySelector('#hxPickerSearchWrap');
  searchInputEl = overlayEl.querySelector('#hxPickerSearch');
  listEl = overlayEl.querySelector('#hxPickerList');

  overlayEl.addEventListener('pointerdown', (e) => {
    if (e.target === overlayEl) closePicker();
  });
  overlayEl.querySelector('#hxPickerClose')?.addEventListener('click', closePicker);
  searchInputEl?.addEventListener('input', () => {
    if (activeSel) renderPickerOptions(activeSel, searchInputEl.value);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlayEl.classList.contains('on')) {
      e.stopPropagation();
      closePicker();
    }
  }, true);
  window.addEventListener('resize', () => {
    if (overlayEl.classList.contains('on')) closePicker();
  });
  // 弹窗内部滚动时顺手收起 PC 锚定下拉，避免浮层脱离按钮位置
  document.addEventListener('scroll', (e) => {
    if (!overlayEl.classList.contains('on')) return;
    if (overlayEl.classList.contains('mode-desktop') && e.target !== listEl && !panelEl.contains(e.target)) {
      closePicker();
    }
  }, true);
}

function closePicker() {
  if (!overlayEl) return;
  overlayEl.classList.remove('on', 'mode-desktop', 'mode-mobile');
  if (activeTrigger) activeTrigger.classList.remove('is-open');
  activeSel = null;
  activeTrigger = null;
  if (panelEl) {
    panelEl.style.left = '';
    panelEl.style.top = '';
    panelEl.style.width = '';
    panelEl.style.maxHeight = '';
  }
}

function renderPickerOptions(sel, query = '') {
  const q = query.trim().toLowerCase();
  const curVal = sel.value;
  const mobile = isMobileViewport();
  listEl.innerHTML = '';
  let activeItem = null;
  let shownCount = 0;

  const makeOptBtn = (opt) => {
    const raw = (opt.textContent || '').trim();
    if (q && !raw.toLowerCase().includes(q)) return null;
    shownCount++;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = mobile ? 'hx-card-opt' : 'hx-pop-opt';
    if (opt.value === curVal) {
      btn.classList.add('active');
      activeItem = btn;
    }
    if (opt.disabled) btn.disabled = true;

    if (mobile) {
      const { title, sub } = splitOptionCardText(raw);
      const tEl = document.createElement('span');
      tEl.className = 'hx-card-title';
      tEl.textContent = title;
      btn.appendChild(tEl);
      if (sub) {
        const sEl = document.createElement('span');
        sEl.className = 'hx-card-sub';
        sEl.textContent = sub;
        btn.appendChild(sEl);
      }
    } else {
      const tEl = document.createElement('span');
      tEl.className = 'hx-opt-txt';
      tEl.textContent = raw;
      const cEl = document.createElement('span');
      cEl.className = 'hx-opt-chk';
      cEl.textContent = opt.value === curVal ? '✓' : '';
      btn.appendChild(tEl);
      btn.appendChild(cEl);
    }

    btn.addEventListener('click', () => {
      if (opt.disabled) return;
      if (sel.value !== opt.value) {
        sel.value = opt.value;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      syncAllUiPickers();
      closePicker();
    });
    return btn;
  };

  let curGrid = null;
  const ensureGrid = () => {
    if (!mobile) return listEl;
    if (!curGrid) {
      curGrid = document.createElement('div');
      curGrid.className = 'hx-card-grid';
      listEl.appendChild(curGrid);
    }
    return curGrid;
  };

  for (const child of Array.from(sel.children)) {
    if (child.tagName === 'OPTGROUP') {
      const opts = Array.from(child.children).filter((o) => o.tagName === 'OPTION' && !o.hidden);
      const btns = opts.map(makeOptBtn).filter(Boolean);
      if (!btns.length) continue;
      curGrid = null;
      const grp = document.createElement('div');
      grp.className = 'hx-picker-grp';
      grp.textContent = child.label || '';
      listEl.appendChild(grp);
      const box = ensureGrid();
      btns.forEach((b) => box.appendChild(b));
    } else if (child.tagName === 'OPTION' && !child.hidden) {
      const b = makeOptBtn(child);
      if (b) ensureGrid().appendChild(b);
    }
  }

  if (shownCount === 0) {
    const empty = document.createElement('div');
    empty.className = 'hx-picker-empty';
    empty.textContent = '无匹配项';
    listEl.appendChild(empty);
  }
  return activeItem;
}

function positionDesktopPopover(trigger, totalOpts = 0) {
  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 8;
  const gap = 4;

  const width = Math.min(Math.max(rect.width, 220), Math.min(460, vw - margin * 2));
  let left = rect.left;
  if (left + width > vw - margin) left = Math.max(margin, rect.right - width);
  if (left < margin) left = margin;

  const spaceBelow = vh - rect.bottom - margin - gap;
  const spaceAbove = rect.top - margin - gap;
  const searchH = totalOpts >= 12 ? 42 : 0;
  const desiredH = Math.min(310, searchH + Math.max(1, totalOpts) * 35 + 12);
  // 若下方最多只能放下 3~4 个选项（< 220px 或远小于所需高度）且上方空间更大，则直接向上展开
  const minComfortBelow = Math.min(desiredH, 230);
  const preferBelow = spaceBelow >= minComfortBelow || spaceBelow >= spaceAbove;
  const availH = Math.max(120, Math.min(310, preferBelow ? spaceBelow : spaceAbove));

  panelEl.style.width = `${Math.round(width)}px`;
  panelEl.style.left = `${Math.round(left)}px`;
  panelEl.style.maxHeight = `${Math.round(availH)}px`;

  if (preferBelow) {
    panelEl.style.top = `${Math.round(rect.bottom + gap)}px`;
    panelEl.style.bottom = 'auto';
  } else {
    panelEl.style.top = 'auto';
    panelEl.style.bottom = `${Math.round(vh - rect.top + gap)}px`;
  }
}

function openPickerForSelect(sel, trigger) {
  if (!sel || sel.disabled) return;
  ensurePickerDom();

  // PC 端再次点击同一按钮直接收起
  if (overlayEl.classList.contains('on') && activeSel === sel) {
    closePicker();
    return;
  }
  if (activeTrigger) activeTrigger.classList.remove('is-open');

  activeSel = sel;
  activeTrigger = trigger;
  trigger?.classList.add('is-open');

  const mobile = isMobileViewport();
  const totalOpts = Array.from(sel.options).filter((o) => !o.hidden).length;

  titleEl.textContent = getFieldTitle(sel);
  searchInputEl.value = '';
  searchWrapEl.hidden = totalOpts < 12;

  overlayEl.classList.remove('mode-desktop', 'mode-mobile');
  overlayEl.classList.add(mobile ? 'mode-mobile' : 'mode-desktop');

  const activeItem = renderPickerOptions(sel, '');
  overlayEl.classList.add('on');

  if (!mobile && trigger) {
    positionDesktopPopover(trigger, totalOpts);
  } else {
    panelEl.style.left = '';
    panelEl.style.top = '';
    panelEl.style.bottom = '';
    panelEl.style.width = '';
    panelEl.style.maxHeight = '';
  }

  if (activeItem) {
    requestAnimationFrame(() => activeItem.scrollIntoView({ block: 'nearest' }));
  }
}

function syncSelectWidget(sel) {
  const entry = enhancedMap.get(sel);
  if (!entry) return;
  const curVal = sel.value;
  const isDisabled = sel.disabled;

  if (entry.kind === 'pills') {
    const wrap = entry.el;
    wrap.classList.toggle('is-disabled', isDisabled);
    const opts = Array.from(sel.options).filter((o) => !o.hidden);
    const sig = opts.map((o) => `${o.value}\u0001${o.textContent}\u0001${o.disabled ? 1 : 0}`).join('\u0002');
    if (entry.sig !== sig) {
      entry.sig = sig;
      wrap.innerHTML = '';
      wrap.dataset.count = String(opts.length);
      for (const opt of opts) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'hx-pill';
        b.dataset.value = opt.value;
        b.textContent = formatPillLabel(sel, opt);
        b.title = (opt.textContent || '').trim();
        b.disabled = Boolean(isDisabled || opt.disabled);
        b.addEventListener('click', () => {
          if (sel.disabled || opt.disabled) return;
          if (sel.value !== opt.value) {
            sel.value = opt.value;
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          syncAllUiPickers();
        });
        wrap.appendChild(b);
      }
    }
    for (const b of wrap.children) {
      const opt = opts.find((o) => o.value === b.dataset.value);
      const active = b.dataset.value === curVal;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
      b.disabled = Boolean(isDisabled || opt?.disabled);
    }
  } else if (entry.kind === 'seatgrid') {
    const wrap = entry.el;
    wrap.classList.toggle('is-disabled', isDisabled);
    const opts = Array.from(sel.options).filter((o) => !o.hidden);
    const sig = opts.map((o) => `${o.value}\u0001${o.textContent}\u0001${o.disabled ? 1 : 0}`).join('\u0002');
    if (entry.sig !== sig) {
      entry.sig = sig;
      wrap.innerHTML = '';
      for (const opt of opts) {
        const meta = parseSeatMeta(opt);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `hx-seat-chip team-${meta.team}`;
        b.dataset.value = opt.value;
        b.title = (opt.textContent || '').trim();
        b.disabled = Boolean(isDisabled || opt.disabled);
        b.textContent = meta.main;
        b.addEventListener('click', () => {
          if (sel.disabled || opt.disabled) return;
          if (sel.value !== opt.value) {
            sel.value = opt.value;
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          syncAllUiPickers();
        });
        wrap.appendChild(b);
      }
    }
    for (const b of wrap.children) {
      const opt = opts.find((o) => o.value === b.dataset.value);
      const active = b.dataset.value === curVal;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
      b.disabled = Boolean(isDisabled || opt?.disabled);
    }
  } else {
    const btn = entry.el;
    btn.disabled = isDisabled;
    const selOpt = sel.selectedOptions?.[0] || Array.from(sel.options).find((o) => o.value === curVal);
    const txt = (selOpt?.textContent || '请选择').trim();
    const span = btn.querySelector('.hx-sel-txt');
    if (span) span.textContent = txt;
    btn.title = txt;
  }
}

function enhanceSelect(sel) {
  if (!sel || sel.tagName !== 'SELECT' || enhancedMap.has(sel)) return;
  if (sel.dataset.noEnhance === '1') return;

  const isSeat = SEAT_GRID_SELECT_IDS.has(sel.id);
  const usePills = !isSeat && PILL_SELECT_IDS.has(sel.id);
  sel.classList.add('hx-native-hidden');
  sel.tabIndex = -1;

  let widgetEl;
  let kind;
  if (isSeat) {
    kind = 'seatgrid';
    widgetEl = document.createElement('div');
    widgetEl.className = 'hx-seat-grid';
    sel.insertAdjacentElement('afterend', widgetEl);
  } else if (usePills) {
    kind = 'pills';
    widgetEl = document.createElement('div');
    widgetEl.className = 'hx-pills';
    if (sel.id === 'cmGameMode' || sel.id === 'olCreateGameMode') widgetEl.classList.add('hx-pills-mode');
    sel.insertAdjacentElement('afterend', widgetEl);
  } else {
    kind = 'popover';
    widgetEl = document.createElement('button');
    widgetEl.type = 'button';
    widgetEl.className = 'hx-select-btn';
    if (sel.closest('.seat-actions') || sel.closest('#olHostControls')) {
      widgetEl.classList.add('compact');
    }
    widgetEl.innerHTML = '<span class="hx-sel-txt"></span><span class="hx-sel-arr" aria-hidden="true">▾</span>';
    widgetEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPickerForSelect(sel, widgetEl);
    });
    sel.insertAdjacentElement('afterend', widgetEl);
  }

  enhancedMap.set(sel, { kind, el: widgetEl, sig: '' });
  allEnhanced.add(sel);

  sel.addEventListener('change', () => scheduleSyncAll());

  const mo = new MutationObserver(() => scheduleSyncAll());
  mo.observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden'] });

  syncSelectWidget(sel);
}

function scanSelectsInScope(root) {
  if (!root) return;
  root.querySelectorAll('select').forEach((sel) => enhanceSelect(sel));
}

function updateDrawerSummaries() {
  const byId = (id) => document.getElementById(id);

  const sumRules = byId('hxSumCmRules');
  if (sumRules) {
    const seatOpt = byId('cmSeat')?.selectedOptions?.[0]?.textContent?.trim() || 'A1';
    const shortSeat = seatOpt.includes('不参战') ? '观战' : seatOpt.replace(/\s*\(.*?\)/g, '').replace(/^(蓝方|红方|绿方)\s*/, '');
    const steps = byId('cmSteps')?.value || '3000';
    const ser = byId('cmSeriesMode')?.value === 'bo3' ? 'BO3' : 'BO1';
    const bp = byId('cmEnableBp')?.checked ? 'BP开' : '无BP';
    sumRules.textContent = `${shortSeat} · ${steps}刻 · ${ser} · ${bp}`;
  }

  const sumBots = byId('hxSumCmBots');
  if (sumBots) {
    const repA = byId('cmReplaceTeamA')?.checked;
    const repB = byId('cmReplaceTeamB')?.checked;
    const repC = byId('cmReplaceTeamC')?.checked;
    const mode = byId('cmGameMode')?.value || 'classic';
    const parts = [];
    if (repA) parts.push(`蓝:${(byId('cmLineupA')?.selectedOptions?.[0]?.textContent || '整队').split(' ')[0]}`);
    if (repB) parts.push(`红:${(byId('cmLineupB')?.selectedOptions?.[0]?.textContent || '整队').split(' ')[0]}`);
    if (mode === 'crown' && repC) parts.push(`绿:${(byId('cmLineupC')?.selectedOptions?.[0]?.textContent || '整队').split(' ')[0]}`);
    if (parts.length) {
      sumBots.textContent = parts.join(' · ');
    } else {
      const botRaw = byId('cmBotGrid')?.querySelector('.cmBot[data-slot="3"]')?.selectedOptions?.[0]?.textContent?.trim() || '默认AI';
      const botClean = botRaw.replace(/\s*\(.*?\)/g, '').trim();
      sumBots.textContent = `单席 · 对手 ${botClean.slice(0, 12)}`;
    }
  }

  const sumOlLoadout = byId('hxSumOlLoadout');
  if (sumOlLoadout) {
    const body = (byId('olBody')?.selectedOptions?.[0]?.textContent || '均衡').split(' ')[0];
    const main = byId('olMain')?.selectedOptions?.[0]?.textContent || '刀';
    const sub = byId('olSub')?.selectedOptions?.[0]?.textContent || '能量弹';
    const ult = byId('olUlt')?.selectedOptions?.[0]?.textContent || '致命激光';
    sumOlLoadout.textContent = `${body} · ${main}/${sub} · ${ult}`;
  }

  const sumOlCreate = byId('hxSumOlCreate');
  if (sumOlCreate) {
    const gm = SHORT_LABELS[byId('olCreateGameMode')?.value || 'classic'] || '经典 3v3';
    const rm = SHORT_LABELS[byId('olRoomMode')?.value || 'pve'] || '对战 AI';
    const st = byId('olRoomSteps')?.value || '3000';
    sumOlCreate.textContent = `${gm} · ${rm} · ${st}刻`;
  }
}

function initMobileDrawers() {
  document.querySelectorAll('.hx-drawer').forEach((drawer) => {
    const hd = drawer.querySelector('.hx-drawer-hd');
    if (!hd || hd.dataset.hxBound) return;
    hd.dataset.hxBound = '1';
    hd.addEventListener('click', () => {
      const opening = !drawer.classList.contains('is-open');
      drawer.classList.toggle('is-open', opening);
      hd.setAttribute('aria-expanded', String(opening));
      if (opening) {
        requestAnimationFrame(() => {
          window.dispatchEvent(new Event('resize'));
          drawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      }
    });
  });

  for (const id of ['cmEnableBp', 'cmSaveReplay', 'cmReplaceTeamA', 'cmReplaceTeamB', 'cmReplaceTeamC']) {
    document.getElementById(id)?.addEventListener('change', scheduleSyncAll);
  }
}

export function syncAllUiPickers() {
  for (const sel of Array.from(allEnhanced)) {
    if (!sel.isConnected) {
      allEnhanced.delete(sel);
      continue;
    }
    syncSelectWidget(sel);
  }
  updateDrawerSummaries();
}

export function initUiPickers() {
  installSelectValueHook();
  initMobileDrawers();

  for (const selector of MODAL_SCOPES) {
    const root = document.querySelector(selector);
    if (!root) continue;
    scanSelectsInScope(root);

    const mo = new MutationObserver((mutations) => {
      let needsSync = false;
      for (const m of mutations) {
        if (m.type === 'childList') {
          for (const node of m.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.tagName === 'SELECT') {
              enhanceSelect(node);
              needsSync = true;
            } else if (node.querySelectorAll) {
              const found = node.querySelectorAll('select');
              if (found.length) {
                found.forEach((s) => enhanceSelect(s));
                needsSync = true;
              }
            }
          }
        } else if (m.type === 'attributes' && m.attributeName === 'class') {
          if (root.classList.contains('on')) needsSync = true;
          else if (activeSel && root.contains(activeSel)) closePicker();
        }
      }
      if (needsSync) scheduleSyncAll();
    });
    mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest?.('.preset-pill, .btn')) scheduleSyncAll();
  });

  updateDrawerSummaries();
}
