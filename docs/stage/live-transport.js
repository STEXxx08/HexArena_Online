// live-transport.js —— HexArena 三模式通信适配层（本地 Wasm / 在线 WebSocket 二进制联机 / 本地 Python）

const WATCHDOG_TIMEOUT_MS = 4000;

const EV_NAMES = [
  'kill', 'wiped', 'item', 'ult', 'trap', 'slice', 'heal', 'phantom',
  'deflect', 'score', 'skill', 'move_s', 'def_s', 'shot', 'windup',
  'crit', 'damage', 'control',
  'crown_pick', 'crown_drop',
  'mfire', 'mwarn', 'mburst', 'mhit', 'mdown', 'mbuild',
];

export function downloadReplayFile(replayName, replayText) {
  if (!replayText) return;
  const blob = new Blob([replayText], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = replayName || 'hexarena-live.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function readLocalBotFile(file) {
  const text = await file.text();
  const baseName = file.name.replace(/\.[^.]+$/, '').replace(/\s+/g, '_').slice(0, 20) || 'MyBot';
  return { id: `custom:${baseName}`, name: baseName, customCode: text };
}

/**
 * 解码服务端广播的紧凑二进制帧 (Magic 0x48)，还原为 stage.js 兼容的 stateLine / projLines / newEvents
 */
export function decodeBinaryFrame(buf, humanSlot, evCountBase = 0) {
  const dv = new DataView(buf);
  if (dv.byteLength < 22 || dv.getUint8(0) !== 0x48) return null;
  const flagsByte = dv.getUint8(1);
  const over = (flagsByte & 1) !== 0;
  const hasExt = (flagsByte & 2) !== 0;
  const t = dv.getUint32(2, true);
  const scoreA = dv.getInt16(6, true);
  const scoreB = dv.getInt16(8, true);
  const zoneOwner = dv.getInt8(10);
  const zoneProg = dv.getUint16(11, true);
  const hpOn = dv.getUint8(13);
  const hpTmr = dv.getUint16(14, true);
  const spOn = dv.getUint8(16);
  const spTmr = dv.getUint16(17, true);
  const nProjs = dv.getUint8(19);
  const nEvs = dv.getUint8(20);

  let off = 22;
  let stateLine = `S ${t} ${scoreA} ${scoreB} ${zoneOwner} ${zoneProg} ${hpOn} ${hpTmr} ${spOn} ${spTmr}`;
  for (let p = 0; p < 6; p++) {
    const x = dv.getInt32(off, true); off += 4;
    const y = dv.getInt32(off, true); off += 4;
    const dir = dv.getInt32(off, true); off += 4;
    const hp = dv.getUint16(off, true); off += 2;
    const maxHp = dv.getUint16(off, true); off += 2;
    const shield = dv.getUint16(off, true); off += 2;
    const sp = dv.getUint16(off, true); off += 2;
    const flags = dv.getUint32(off, true); off += 4;
    const laserDir = dv.getInt32(off, true); off += 4;
    const deflectDir = dv.getInt32(off, true); off += 4;
    const windupArg0 = dv.getInt32(off, true); off += 4;
    const alive = dv.getUint8(off++);
    const respawnT = dv.getUint8(off++);
    const laserT = dv.getUint8(off++);
    const bounty = dv.getUint8(off++);
    const windupKind = dv.getUint8(off++);
    const windupT = dv.getUint8(off++);
    const recoveryT = dv.getUint8(off++);
    const kills = dv.getUint8(off++);
    const deaths = dv.getUint8(off++);
    const assists = dv.getUint8(off++);
    const cdMain = dv.getUint16(off, true); off += 2;
    const cdSub = dv.getUint16(off, true); off += 2;
    const cdSkill = dv.getUint16(off, true); off += 2;
    const cdMove = dv.getUint16(off, true); off += 2;
    const cdDef = dv.getUint16(off, true); off += 2;
    stateLine += ` | ${x} ${y} ${dir} ${hp} ${maxHp} ${shield} ${sp} ${alive} ${respawnT} ${flags} ${laserT} ${laserDir} ${bounty} ${deflectDir} ${windupKind} ${windupT} ${recoveryT} ${cdMain} ${cdSub} ${cdSkill} ${cdMove} ${cdDef} ${windupArg0} ${kills} ${deaths} ${assists}`;
  }

  const projLines = [];
  for (let i = 0; i < nProjs; i++) {
    const id = dv.getUint16(off, true); off += 2;
    const owner = dv.getUint8(off++);
    const team = dv.getUint8(off++);
    const kind = dv.getUint8(off++);
    off += 1;
    const x = dv.getInt32(off, true); off += 4;
    const y = dv.getInt32(off, true); off += 4;
    const vx = dv.getInt32(off, true); off += 4;
    const vy = dv.getInt32(off, true); off += 4;
    const rad = dv.getInt32(off, true); off += 4;
    projLines.push(`P ${t} ${id} ${owner} ${team} ${kind} ${x} ${y} ${vx} ${vy} ${rad}`);
  }

  const newEvents = [];
  for (let i = 0; i < nEvs; i++) {
    const kindId = dv.getUint8(off++);
    off += 3;
    const a = dv.getInt32(off, true); off += 4;
    const b = dv.getInt32(off, true); off += 4;
    const c = dv.getInt32(off, true); off += 4;
    const d = dv.getInt32(off, true); off += 4;
    const nm = EV_NAMES[kindId] || 'skill';
    newEvents.push(`EV ${t} ${nm} ${a} ${b} ${c} ${d}`);
  }

  let extLines = [];
  if (hasExt && off + 4 <= dv.byteLength) {
    const extLen = dv.getUint32(off, true);
    off += 4;
    if (extLen > 0 && off + extLen <= dv.byteLength) {
      const txt = new TextDecoder().decode(new Uint8Array(buf, dv.byteOffset + off, extLen));
      extLines = txt.split('\n').filter(Boolean);
    }
  }

  return {
    active: !over,
    over,
    t,
    humanSlot,
    frames: [{ t, stateLine, projLines, extLines }],
    stateLine,
    projLines,
    extLines,
    newEvents,
    evCount: evCountBase + newEvents.length,
    statLines: [],
    replayName: 'online-live.txt',
  };
}

// ------------------------------------------------------------ 1) 在线联机大厅与房间客户端
export class OnlineRoomClient {
  constructor(wsUrl, handlers = {}) {
    this.mode = 'online';
    this.wsUrl = wsUrl;
    this.handlers = handlers;
    this.ws = null;
    this.humanSlot = -1;
    this.evCount = 0;
    this.matchCallbacks = {};
    this.recordReplay = false;
    this.lastReplayText = '';
    this.lastReplayName = 'online-live.txt';
    this._replayHeader = [];
    this._replayBody = [];
  }

  setRecordReplay(on) {
    this.recordReplay = Boolean(on);
  }

  connect(timeoutMs = 6500) {
    return new Promise((resolve, reject) => {
      let ws;
      try {
        ws = new WebSocket(this.wsUrl);
      } catch (err) {
        // 旧版 Safari 等不支持 https:// 作为 WebSocket 协议时自动回退到 wss://
        if (/^https:\/\//i.test(this.wsUrl)) {
          this.wsUrl = this.wsUrl.replace(/^https:\/\//i, 'wss://');
          ws = new WebSocket(this.wsUrl);
        } else {
          reject(err);
          return;
        }
      }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      let opened = false;
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        if (tm) clearTimeout(tm);
        fn(arg);
      };
      const tm = timeoutMs > 0 ? setTimeout(() => {
        if (!opened) {
          try { ws.close(); } catch (_) {}
          done(reject, new Error('连接联机服务器超时'));
        }
      }, timeoutMs) : null;

      ws.onopen = () => {
        if (settled) return ws.close();
        this.lastReceived = Date.now();
        opened = true;
        done(resolve, this);
      };
      ws.onerror = () => {
        if (!opened) done(reject, new Error('无法连接到联机服务器，请检查地址与网络配置'));
        // Established connections recover through onclose.
      };
      ws.onclose = ev => {
        if (!opened) done(reject, new Error('连接在握手阶段已断开'));
        else if (this.ws === ws) this.handlers.onClose?.(ev.code);
      };
      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        this.lastReceived = Date.now();
        if (ev.data instanceof ArrayBuffer) {
          const payload = decodeBinaryFrame(ev.data, this.humanSlot, this.evCount);
          if (payload) {
            this.evCount = payload.evCount;
            if (this._replayHeader.length > 0) {
              // 仅在开启回放录制时于客户端本地缓存帧数据
              for (const pl of payload.projLines) this._replayBody.push(pl);
              this._replayBody.push(payload.stateLine);
              for (const ex of (payload.extLines || [])) this._replayBody.push(ex);
              for (const el of payload.newEvents) this._replayBody.push(el);
            }
            this.matchCallbacks.onFrame?.(payload);
          }
          return;
        }
        let msg;
        try { msg = JSON.parse(ev.data); } catch (_) { return; }
        if (msg.type === 'welcome') this.handlers.onWelcome?.(msg);
        else if (msg.type === 'profile_sync') this.handlers.onProfileSync?.(msg);
        else if (msg.type === 'lobby') this.handlers.onLobby?.(msg);
        else if (msg.type === 'lobby_scores') this.handlers.onLobbyScores?.(msg.games);
        else if (msg.type === 'online_count') this.handlers.onOnlineCount?.(msg.onlineUsers);
        else if (msg.type === 'control_status') this.handlers.onControlStatus?.(msg.states);
        else if (msg.type === 'room') this.handlers.onRoom?.(msg);
        else if (msg.type === 'room_left') this.handlers.onRoomLeft?.();
        else if (msg.type === 'room_idle_warning') this.handlers.onIdleWarning?.(msg);
        else if (msg.type === 'room_dissolved') this.handlers.onRoomDissolved?.(msg);
        else if (msg.type === 'room_kicked') this.handlers.onRoomKicked?.(msg);
        else if (msg.type === 'session_replaced') this.handlers.onSessionReplaced?.(msg);
        else if (msg.type === 'bp_vote_start') this.handlers.onBpVoteStart?.(msg);
        else if (msg.type === 'bp_vote_update') this.handlers.onBpVoteUpdate?.(msg);
        else if (msg.type === 'bp_swap_start') this.handlers.onBpSwapStart?.(msg);
        else if (msg.type === 'bp_done') this.handlers.onBpDone?.(msg);
        else if (msg.type === 'payload_halftime') this.handlers.onPayloadHalftime?.(msg);
        else if (msg.type === 'series_next_countdown') this.handlers.onSeriesCountdown?.(msg);
        else if (msg.type === 'series_next_status') this.handlers.onSeriesNextStatus?.(msg);
        else if (msg.type === 'chat') this.handlers.onChat?.(msg);
        else if (msg.type === 'chat_history') this.handlers.onChatHistory?.(msg);
        else if (msg.type === 'error') this.handlers.onError?.(msg.message || '服务器错误');
        else if (msg.type === 'match_start') {
          this.humanSlot = msg.humanSlot;
          this.evCount = 0;
          this.lastReplayText = '';
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(4, 14);
          this.lastReplayName = `online-${stamp}.txt`;
          const gameMode = msg.mode || msg.map?.mode || 'classic';
          this._replayHeader = this.recordReplay && !msg.resumed ? [
            gameMode === 'classic' ? 'HEXARENA-REPLAY 1' : `HEXARENA-REPLAY 2 ${gameMode}`,
            `CFG ${msg.cfgLine || '50 180 120 30 300 4000 100 10 30 60 15 100 10000 300 150 200 1600 1000'}`,
            `SEED ${msg.seed || 1}`,
            `STEPS ${msg.steps || 3000}`,
            `MAP_JSON ${JSON.stringify(msg.map || {})}`,
            `DRAFT_SWAP ${(msg.swappedSlot?.[0] ?? -1)} ${(msg.swappedSlot?.[1] ?? -1)}${gameMode === 'crown' ? ` ${(msg.swappedSlot?.[2] ?? -1)}` : ''}`,
            `TEAM_NAMES ${JSON.stringify(msg.teamNames || [])}`,
            ...(msg.players || []),
            'LIMITS 50.00 1000.00',
            msg.stateLine || '',
            ...(msg.extLines || []),
          ] : [];
          this._replayBody = [];
          this.handlers.onMatchStart?.(msg);
        } else if (msg.type === 'match_over') {
          const statLines = msg.statLines || [];
          if (this._replayHeader.length > 0) {
            const isCrown = this._replayHeader[0]?.includes('crown');
            const endLine = isCrown
              ? `END ${msg.scoreA ?? 0} ${msg.scoreB ?? 0} ${msg.scoreC ?? 0} ${msg.digest || '0'}`
              : `END ${msg.scoreA ?? 0} ${msg.scoreB ?? 0} ${msg.digest || '0'}`;
            const lines = [
              ...this._replayHeader,
              ...this._replayBody,
              ...statLines,
              endLine,
            ];
            this.lastReplayText = lines.join('\n') + '\n';
          } else {
            this.lastReplayText = '';
          }
          this._replayHeader = [];
          this._replayBody = [];
          const out = {
            ok: true,
            over: true,
            active: false,
            normal: msg.normal !== false,
            mode: msg.mode || 'classic',
            scoreA: msg.scoreA ?? 0,
            scoreB: msg.scoreB ?? 0,
            scoreC: msg.scoreC ?? 0,
            cartProgress: msg.cartProgress ?? 0,
            cartFinished: Boolean(msg.cartFinished),
            payloadSummary: msg.payloadSummary || null,
            payloadHalves: msg.payloadHalves || null,
            gameSnapshot: msg.gameSnapshot || null,
            seriesGames: msg.seriesGames || null,
            roomTeam: msg.roomTeam ?? null,
            myTeamTag: msg.myTeamTag || null,
            crownHold: msg.crownHold || null,
            ranks: msg.ranks || null,
            statLines,
            replayText: this.lastReplayText,
            replayName: this.lastReplayName,
            ratingDelta: msg.ratingDelta || null,
            player: msg.player || null,
            series: msg.series || null,
          };
          this.handlers.onMatchOver?.(out);
          this.matchCallbacks.onMatchOver?.(out);
        }
      };
    });
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  sendHello(token, profile) { this._send({ type: 'hello', token, profile }); }
  requestLobby() { this._send({ type: 'list_rooms' }); }
  createRoom(cfg) { this._send({ type: 'create_room', ...cfg }); }
  joinRoom(roomId, profile) { this._send({ type: 'join_room', roomId, profile }); }
  leaveRoom() { this._send({ type: 'leave_room' }); }
  selectSeat(slot) { this._send({ type: 'select_seat', slot }); }
  setTeamName(name) { this._send({ type: 'set_team_name', name }); }
  setSeatBot(slot, botId) { this._send({ type: 'set_seat_bot', slot, botId }); }
  setLineup(botId) { this._send({ type: 'set_lineup', botId }); }
  applyPreset(preset, botId, wholeTeam = false) { this._send({ type: 'apply_preset', preset, botId, wholeTeam }); }
  setRoomOptions(opts) { this._send({ type: 'set_room_options', ...opts }); }
  sendKeepalive() { this._send({ type: 'room_keepalive' }); }
  updateProfile(profile) { this._send({ type: 'update_profile', profile }); }
  toggleReady(profile) { this._send({ type: 'toggle_ready', profile }); }
  kickPlayer(slot) { this._send({ type: 'kick_player', slot }); }
  cancelQueue() { this._send({ type: 'cancel_queue' }); }
  startRoomMatch() { this._send({ type: 'start_match' }); }
  startNextSeriesGame() { this._send({ type: 'start_next_game' }); }
  sendSeriesNextReady() { this._send({ type: 'series_next_ready' }); }
  abortSeries() { this._send({ type: 'abort_series' }); }
  sendBpVote(targetSlot) { this._send({ type: 'bp_vote', targetSlot }); }
  sendBpSwap(loadout) { this._send({ type: 'bp_swap', loadout }); }
  sendChat(scope, text) { this._send({ type: 'chat', scope, text }); }

  attachMatchCallbacks(cbs) {
    this.matchCallbacks = cbs || {};
  }

  sendInput(data) {
    this._send({ type: 'input', data });
  }

  leaveMatch() {
    this._send({ type: 'leave_match' });
    return Promise.resolve({
      ok: true,
      replayName: this.lastReplayName,
      replayText: this.lastReplayText,
      statLines: [],
    });
  }

  stopMatch() {
    return Promise.resolve({
      ok: true,
      replayName: this.lastReplayName,
      replayText: this.lastReplayText,
      statLines: [],
    });
  }

  close() {
    try { this.ws?.close(); } catch (_) {}
    this.ws = null;
  }
}

// ------------------------------------------------------------ 2) 本地浏览器 Wasm Worker 适配器
class WasmWorkerTransport {
  constructor(manifestUrl = './wasm/bots_manifest.json', workerUrl = './stage/sim-worker.js?v=20261228.8') {
    this.mode = 'wasm';
    this.manifestUrl = manifestUrl;
    this.workerUrl = workerUrl;
    this.worker = null;
    this.watchdog = null;
    this.lastReplayText = '';
    this.lastReplayName = '';
    this._stopResolver = null;
    this._callbacks = {};
  }

  async listBots() {
    const resp = await fetch(this.manifestUrl, { cache: 'no-cache' });
    if (!resp.ok) throw new Error(`加载陪练清单失败 (${resp.status})`);
    const data = await resp.json();
    return Array.isArray(data.bots) ? data.bots : [];
  }

  _setWatchdog(callback, timeoutMs) {
    this._clearWatchdog();
    this.watchdog = setTimeout(callback, timeoutMs);
  }

  _resetWatchdog(timeoutMs = WATCHDOG_TIMEOUT_MS) {
    this._setWatchdog(() => {
      this.terminate();
      this._callbacks.onError?.(new Error(`仿真 Worker 超过 ${timeoutMs / 1000} 秒无响应（可能是上传的 AI 存在死循环），已强制终止。`));
    }, timeoutMs);
  }

  _clearWatchdog() {
    if (this.watchdog) {
      clearTimeout(this.watchdog);
      this.watchdog = null;
    }
  }

  startMatch(cfg, callbacks = {}) {
    this.terminate();
    this.lastReplayText = '';
    this.lastReplayName = '';

    return new Promise((resolve, reject) => {
      const w = new Worker(this.workerUrl, { type: 'module' });
      this.worker = w;
      let started = false;
      let bpCompleted = !cfg.enableBp;
      this._callbacks = {
        ...callbacks,
        onError: (err) => {
          if (started) callbacks.onError?.(err);
          else reject(err);
        },
      };
      w.onmessage = (ev) => {
        const msg = ev.data || {};
        if (msg.type === 'bp_vote_start') {
          this._setWatchdog(() => this.sendBpVote(-1), msg.timeoutMs || 10000);
          this._callbacks.onBpVoteStart?.(msg);
        } else if (msg.type === 'bp_swap_start') {
          this._setWatchdog(() => this.sendBpSwap(null), msg.timeoutMs || 10000);
          this._callbacks.onBpSwapStart?.(msg);
        } else if (msg.type === 'bp_done') {
          bpCompleted = true;
          this._resetWatchdog();
          this._callbacks.onBpDone?.(msg);
        } else if (msg.type === 'started') {
          if (!bpCompleted) {
            this.terminate();
            reject(new Error('本地仿真未完成开局 BP。请检查网页和本地仿真资源是否来自同一版本。'));
            return;
          }
          started = true;
          this.lastReplayName = msg.payload?.replayName || 'wasm-live.txt';
          this._resetWatchdog();
          resolve(msg.payload);
        } else if (msg.type === 'frame') {
          this._resetWatchdog();
          this._callbacks.onFrame?.(msg.payload);
        } else if (msg.type === 'stopped') {
          this._clearWatchdog();
          this.lastReplayText = msg.payload?.replayText || '';
          this.lastReplayName = msg.payload?.replayName || this.lastReplayName;
          this._callbacks.onStop?.(msg.payload);
          if (!started) {
            reject(new Error('已取消开局'));
          }
          if (this._stopResolver) {
            const fn = this._stopResolver;
            this._stopResolver = null;
            fn(msg.payload);
          }
        } else if (msg.type === 'error') {
          this._clearWatchdog();
          this._callbacks.onError(new Error(msg.message || 'Wasm 仿真出错'));
        }
      };

      w.onerror = (e) => {
        this._clearWatchdog();
        this._callbacks.onError(new Error(e?.message || 'sim-worker.js 运行异常'));
      };

      w.postMessage({ type: 'start', config: cfg });
      // 开局需加载 Wasm，并依次等待 Bot 输出初始配装、沟通整数和换装申请。
      this._resetWatchdog(12000);
    });
  }

  sendBpVote(targetSlot) {
    if (this.worker) {
      this._resetWatchdog();
      this.worker.postMessage({ type: 'bp_vote', targetSlot });
    }
  }

  sendBpSwap(loadout) {
    if (this.worker) {
      this._resetWatchdog();
      this.worker.postMessage({ type: 'bp_swap', loadout });
    }
  }

  sendInput(data) {
    if (this.worker) this.worker.postMessage({ type: 'input', data });
  }

  setSimSpeed(speedMul) {
    if (this.worker) this.worker.postMessage({ type: 'speed', speedMul });
  }

  stopMatch() {
    if (!this.worker) {
      return Promise.resolve({
        ok: true,
        replayName: this.lastReplayName,
        replayText: this.lastReplayText,
        statLines: [],
      });
    }
    return new Promise((resolve) => {
      this._stopResolver = resolve;
      this.worker.postMessage({ type: 'stop' });
      setTimeout(() => {
        if (this._stopResolver) {
          const fn = this._stopResolver;
          this._stopResolver = null;
          this.terminate();
          fn({ ok: true, replayName: this.lastReplayName, replayText: this.lastReplayText, statLines: [] });
        }
      }, 2000);
    });
  }

  terminate() {
    this._clearWatchdog();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

// ------------------------------------------------------------ 3) 本地 Python view_3d.py 兼容适配器（仅 ?mode=http 时启用）
class LocalHttpTransport {
  constructor() {
    this.mode = 'http';
    this.es = null;
  }

  async listBots() {
    const resp = await fetch('/api/bots');
    const data = await resp.json();
    return Array.isArray(data.bots) ? data.bots : [];
  }

  async startMatch(cfg, callbacks = {}) {
    const resp = await fetch('/api/custom/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        humanSlot: cfg.humanSlot,
        humanName: cfg.humanName,
        loadout: cfg.loadout,
        seed: cfg.seed,
        steps: cfg.steps,
        enableBp: cfg.enableBp,
        recordReplay: cfg.recordReplay,
        mapId: cfg.mapId,
        teamNames: cfg.teamNames,
        bots: (cfg.slots || []).map((s) => s?.id || 'baseline'),
      }),
    });
    const data = await resp.json();
    if (!data.ok) throw new Error(data.error || '启动本地对局失败');
    if (this.es) this.es.close();
    const es = new EventSource('/api/custom/stream?sinceT=0&sinceEv=0');
    this.es = es;
    es.onmessage = (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        callbacks.onFrame?.(payload);
        if (payload.over || !payload.active) {
          es.close();
          callbacks.onStop?.(payload);
        }
      } catch (_) {}
    };
    es.onerror = () => es.close();
    return data;
  }

  sendInput(data) {
    fetch('/api/custom/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }).catch(() => {});
  }

  setSimSpeed() {}

  async stopMatch() {
    if (this.es) { this.es.close(); this.es = null; }
    const resp = await fetch('/api/custom/stop', { method: 'POST', body: '{}' });
    return resp.json();
  }

  terminate() {
    if (this.es) { this.es.close(); this.es = null; }
  }
}

export function createLiveTransport(opts = {}) {
  const qs = new URLSearchParams(window.location.search);
  if (qs.get('mode') === 'http' && !opts.enableBp) {
    return new LocalHttpTransport();
  }
  return new WasmWorkerTransport(opts.manifestUrl, opts.workerUrl);
}
