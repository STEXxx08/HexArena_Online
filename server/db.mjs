// server/db.mjs —— 轻量级原子持久化（玩家身份 / 联机 ELO / 天梯 Bot / 历史战绩）

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { botSupportsMode, normalizeMode } from '../docs/stage/roster.mjs';
import { DEFAULT_ELO, DEFAULT_RD, DEFAULT_VOL } from './rating.mjs';

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

export function isBotEvaluating(bot) {
  return ['queued', 'compiling', 'testing', 'placing'].includes(bot.submission?.status ?? bot.status);
}

export function sourceHasTurretHint(code) {
  const s = String(code || '');
  return s.includes('HEXARENA_TURRET') || /\bturret\s*::\s*run\b/.test(s);
}

export class ArenaDB {
  constructor({ dataDir, binDir, wasmDir }) {
    this.dataDir = path.resolve(dataDir);
    this.binDir = path.resolve(binDir);
    this.wasmDir = path.resolve(wasmDir);
    this.dbPath = path.join(this.dataDir, 'db.json');
    this.players = new Map();
    this.tokenIndex = new Map(); // tokenHash -> playerId
    this.bots = new Map();
    this.botSeason = null;
    this.botMatches = [];
    this.humanMatches = [];
    this.dirtyForRefit = false;
    this._writeTimer = null;
    this._writing = false;
    this._needsRewrite = false;
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(path.join(this.dataDir, 'bots'), { recursive: true });

    if (fs.existsSync(this.dbPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
        for (const p of raw.players || []) {
          this.ensurePlayerFields(p);
          this.players.set(p.id, p);
          if (p.tokenHash) this.tokenIndex.set(p.tokenHash, p.id);
        }
        for (const b of raw.bots || []) {
          if (b.tier === 'user' && b.hasTurretAi === undefined && b.srcPath && fs.existsSync(b.srcPath)) {
            try {
              b.hasTurretAi = sourceHasTurretHint(fs.readFileSync(b.srcPath, 'utf8'));
            } catch (_) {
              b.hasTurretAi = false;
            }
          }
          this.bots.set(b.id, b);
        }
        this.botSeason = raw.botSeason || null;
        this.botMatches = Array.isArray(raw.botMatches) ? raw.botMatches : [];
        this.humanMatches = Array.isArray(raw.humanMatches) ? raw.humanMatches : [];
        this.dirtyForRefit = Boolean(raw.dirtyForRefit);
      } catch (err) {
        console.error('[DB] 读取 db.json 失败，将备份并重建:', err.message);
        try {
          fs.copyFileSync(this.dbPath, `${this.dbPath}.bak.${Date.now()}`);
        } catch (_) {}
      }
    }

    this.syncBuiltinBots();
    this.saveSync();
  }

  syncBuiltinBots() {
    const exeSuffix = process.platform === 'win32' ? '.exe' : '';
    const nativeManifestPath = path.join(this.binDir, 'native_manifest.json');
    const wasmManifestPath = path.join(this.wasmDir, 'bots_manifest.json');

    let nativeBots = [];
    if (fs.existsSync(nativeManifestPath)) {
      try {
        nativeBots = JSON.parse(fs.readFileSync(nativeManifestPath, 'utf8')).bots || [];
      } catch (_) {}
    }

    let wasmBots = [];
    if (fs.existsSync(wasmManifestPath)) {
      try {
        wasmBots = JSON.parse(fs.readFileSync(wasmManifestPath, 'utf8')).bots || [];
      } catch (_) {}
    }

    const wasmById = new Map(wasmBots.map((b) => [b.id, b]));
    const mergedList = nativeBots.length > 0 ? nativeBots : wasmBots;

    this.lineups = new Map();
    for (const item of mergedList) {
      const wasmMeta = wasmById.get(item.id);
      const modes = Array.isArray(item.modes) && item.modes.length > 0
        ? item.modes.map(normalizeMode)
        : (Array.isArray(wasmMeta?.modes) && wasmMeta.modes.length > 0
          ? wasmMeta.modes.map(normalizeMode)
          : [item.id.startsWith('s2p_') ? 'payload' : (item.id.startsWith('s2c_') ? 'crown' : 'classic')]);
      const primaryMode = modes[0];

      if (item.team) {
        const ids = mergedList
          .filter((b) => b.team === item.team && ((Array.isArray(b.modes) ? b.modes[0] : null) || (b.id.startsWith('s2c_') ? 'crown' : 'classic')) === primaryMode)
          .sort((a, b) => a.seat - b.seat)
          .map((b) => b.id);
        this.lineups.set(item.id, { name: item.team, ids, mode: primaryMode });
      }
      const id = item.id;
      const binFile = path.join(this.binDir, 'bots', item.binary || `${id}${exeSuffix}`);
      const hasNative = fs.existsSync(binFile);
      const wasmMod = wasmMeta?.module || `${id}.js`;
      const wasmJsFile = path.join(this.wasmDir, 'bots', wasmMod);
      const hasWasm = wasmById.has(id) || fs.existsSync(wasmJsFile);
      const tier = item.tier || wasmMeta?.tier || 'solo';
      // Only the built-in manifest can provide a starting rating.
      const initialElo = item.initialElo ?? wasmMeta?.initialElo;
      const hasSeed = Number.isInteger(initialElo) && initialElo > 0;
      const seedElo = hasSeed ? initialElo : (this.botSeason ? DEFAULT_ELO :
        (tier === 'solo' || tier === 'team' ? 1700 : DEFAULT_ELO));
      const seedRd = this.botSeason && !hasSeed ? DEFAULT_RD : 110;

      const existing = this.bots.get(id);
      if (existing) {
        if (hasSeed) existing.initialElo = initialElo;
        if (hasSeed && existing.ownerId === 'system' && existing.games === 0) {
          existing.elo = seedElo;
          existing.rd = seedRd;
        }
        existing.name = item.name || existing.name || id;
        existing.tier = tier;
        existing.mode = primaryMode;
        existing.modes = modes;
        if (item.team) existing.team = item.team;
        if (Number.isInteger(item.seat)) existing.seat = item.seat;
        if (Array.isArray(item.args)) existing.args = item.args;
        existing.hasNative = hasNative;
        existing.hasWasm = hasWasm;
        existing.binaryPath = hasNative ? binFile : existing.binaryPath;
        existing.wasmJsPath = hasWasm ? wasmJsFile : existing.wasmJsPath;
        if (hasNative && existing.status !== 'ready') existing.status = 'ready';
      } else {
        this.bots.set(id, {
          id,
          name: item.name || id,
          authorName: tier === 'sparring' ? '官方陪练' : '内置选手',
          ownerId: 'system',
          tier,
          mode: primaryMode,
          modes,
          ...(item.team ? { team: item.team, seat: item.seat } : {}),
          ...(Array.isArray(item.args) ? { args: item.args } : {}),
          status: hasNative ? 'ready' : 'unavailable',
          error: hasNative ? '' : '缺少原生可执行文件',
          progress: { stage: 'ready', done: 6, total: 6 },
          elo: seedElo,
          ...(hasSeed ? { initialElo } : {}),
          rd: seedRd,
          vol: DEFAULT_VOL,
          games: 0,
          wins: 0,
          losses: 0,
          draws: 0,
          hasNative,
          hasWasm,
          binaryPath: hasNative ? binFile : '',
          wasmJsPath: hasWasm ? wasmJsFile : '',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
      }
    }
  }

  scheduleSave() {
    if (this._writeTimer) return;
    this._writeTimer = setTimeout(() => {
      this._writeTimer = null;
      this.saveSync();
    }, 300);
  }

  saveSync() {
    if (this._writing) {
      this._needsRewrite = true;
      return false;
    }
    this._writing = true;
    try {
      const payload = {
        version: 2,
        savedAt: Date.now(),
        botSeason: this.botSeason,
        dirtyForRefit: this.dirtyForRefit,
        players: Array.from(this.players.values()),
        bots: Array.from(this.bots.values()),
        botMatches: this.botMatches.slice(-20000),
        humanMatches: this.humanMatches.slice(-2000),
      };
      const tmp = `${this.dbPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.dbPath);
      return true;
    } catch (err) {
      console.error('[DB] 保存失败:', err.message);
      return false;
    } finally {
      this._writing = false;
      if (this._needsRewrite) {
        this._needsRewrite = false;
        this.scheduleSave();
      }
    }
  }

  ensurePlayerFields(p) {
    if (p.pvpElo == null) p.pvpElo = p.elo ?? DEFAULT_ELO;
    if (p.pvpRd == null) p.pvpRd = p.rd ?? DEFAULT_RD;
    if (p.pvpVol == null) p.pvpVol = p.vol ?? DEFAULT_VOL;
    if (p.pvpGames == null) p.pvpGames = p.games || 0;
    if (p.pvpWins == null) p.pvpWins = p.wins || 0;
    if (p.pvpLosses == null) p.pvpLosses = p.losses || 0;
    if (p.pvpDraws == null) p.pvpDraws = p.draws || 0;

    if (p.pveElo == null) p.pveElo = DEFAULT_ELO;
    if (p.pveRd == null) p.pveRd = DEFAULT_RD;
    if (p.pveVol == null) p.pveVol = DEFAULT_VOL;
    if (p.pveGames == null) p.pveGames = 0;
    if (p.pveWins == null) p.pveWins = 0;
    if (p.pveLosses == null) p.pveLosses = 0;
    if (p.pveDraws == null) p.pveDraws = 0;
    if (typeof p.turretBotId !== 'string') p.turretBotId = 'default';
    if (p.standaloneTurret && typeof p.standaloneTurret !== 'object') p.standaloneTurret = null;
    return p;
  }

  // ------------------------------------------------------------ 玩家身份与 ELO（真人PvP / 人机PvE分离）
  createPlayer({ name = '', charId = 'auto', playerBotId } = {}) {
    const rawToken = playerBotId ? null : crypto.randomBytes(16).toString('hex');
    const tokenHash = rawToken ? hashToken(rawToken) : null;
    const id = `p_${crypto.randomBytes(4).toString('hex')}`;
    const trimmed = String(name || '').trim().slice(0, 16);
    const cleanName = trimmed || `Player${crypto.randomInt(1000, 10000)}`;
    const player = this.ensurePlayerFields({
      id,
      tokenHash,
      ...(playerBotId && { playerBotId }),
      name: cleanName,
      charId: String(charId || 'auto').slice(0, 40),
      elo: DEFAULT_ELO,
      rd: DEFAULT_RD,
      vol: DEFAULT_VOL,
      games: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      mountedBots: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    this.players.set(id, player);
    if (tokenHash) this.tokenIndex.set(tokenHash, id);
    this.scheduleSave();
    return { player, token: rawToken };
  }

  getOrCreatePlayerBot({ id, name, charId }) {
    const player = Array.from(this.players.values()).find((p) => p.playerBotId === id);
    if (!player) return this.createPlayer({ name, charId, playerBotId: id }).player;
    if (player.name !== name || player.charId !== charId) {
      Object.assign(player, { name, charId, updatedAt: Date.now() });
      this.scheduleSave();
    }
    return player;
  }

  findPlayerByToken(token) {
    if (!token) return null;
    const pid = this.tokenIndex.get(hashToken(token));
    return pid ? (this.players.get(pid) || null) : null;
  }

  publicPlayer(p) {
    if (!p) return null;
    this.ensurePlayerFields(p);
    return {
      id: p.id,
      name: p.name,
      charId: p.charId || 'auto',
      elo: Math.round(p.pvpElo ?? DEFAULT_ELO),
      rd: Math.round(p.pvpRd ?? DEFAULT_RD),
      games: p.pvpGames || 0,
      wins: p.pvpWins || 0,
      losses: p.pvpLosses || 0,
      draws: p.pvpDraws || 0,
      pvp: {
        elo: Math.round(p.pvpElo ?? DEFAULT_ELO),
        rd: Math.round(p.pvpRd ?? DEFAULT_RD),
        games: p.pvpGames || 0,
        wins: p.pvpWins || 0,
        losses: p.pvpLosses || 0,
        draws: p.pvpDraws || 0,
      },
      pve: {
        elo: Math.round(p.pveElo ?? DEFAULT_ELO),
        rd: Math.round(p.pveRd ?? DEFAULT_RD),
        games: p.pveGames || 0,
        wins: p.pveWins || 0,
        losses: p.pveLosses || 0,
        draws: p.pveDraws || 0,
      },
      mountedBots: Array.isArray(p.mountedBots) ? p.mountedBots : [],
      turretBotId: p.turretBotId || 'default',
      standaloneTurret: p.standaloneTurret ? {
        name: p.standaloneTurret.name || '自定义炮台',
        status: p.standaloneTurret.status || 'ready',
        error: p.standaloneTurret.error || '',
        hasNative: Boolean(p.standaloneTurret.binaryPath && fs.existsSync(p.standaloneTurret.binaryPath)),
        updatedAt: p.standaloneTurret.updatedAt || 0,
      } : null,
    };
  }

  getOwnedTurretBots(ownerId) {
    return this.getOwnedBots(ownerId)
      .filter((b) => b.status === 'ready' && Boolean(b.hasTurretAi) && Boolean(this.resolveBotBinary(b.id)))
      .map((b) => ({
        id: b.id,
        name: b.name,
        mode: b.mode || 'classic',
        modes: Array.isArray(b.modes) ? b.modes : [b.mode || 'classic'],
        elo: Math.round(b.elo ?? DEFAULT_ELO),
        hasTurretAi: true,
        updatedAt: b.updatedAt || 0,
      }));
  }

  // ------------------------------------------------------------ Bot 查询与排行榜
  getOwnedBots(ownerId) {
    return Array.from(this.bots.values()).filter((b) => b.tier === 'user' && b.ownerId === ownerId);
  }

  resolveBotBinary(botId) {
    const b = this.bots.get(botId);
    if (!b || b.status !== 'ready' || !b.binaryPath) return null;
    if (!fs.existsSync(b.binaryPath)) return null;
    return b.binaryPath;
  }

  resolveBotSpec(botId) {
    const binaryPath = this.resolveBotBinary(botId);
    if (!binaryPath) return null;
    const b = this.bots.get(botId);
    return { binaryPath, args: Array.isArray(b?.args) ? b.args : [] };
  }

  publicBot(b, { includeSubmission = true } = {}) {
    const submission = b.submission;
    const modes = Array.isArray(b.modes) && b.modes.length > 0 ? b.modes : [normalizeMode(b.mode || 'classic')];
    return {
      id: b.id,
      name: b.name,
      authorName: b.authorName || '匿名玩家',
      ownerId: b.ownerId,
      tier: b.tier,
      mode: modes[0],
      modes,
      status: b.status === 'ready' ? 'ready' : submission?.status ?? b.status,
      submission: includeSubmission && submission ? {
        kind: submission.kind,
        status: submission.status,
        progress: submission.progress,
        error: submission.error || '',
        eloDelta: submission.eloDelta ?? null,
      } : null,
      error: (b.status !== 'ready' ? submission?.error : null) || b.error || '',
      progress: (b.status !== 'ready' ? submission?.progress : null) || b.progress || null,
      elo: Math.round(b.elo ?? DEFAULT_ELO),
      rd: Math.round(b.rd ?? DEFAULT_RD),
      games: b.games || 0,
      wins: b.wins || 0,
      losses: b.losses || 0,
      draws: b.draws || 0,
      hasWasm: Boolean(b.hasWasm),
      hasTurretAi: Boolean(b.hasTurretAi),
      isProvisional: (b.rd ?? DEFAULT_RD) > 130 || (b.games || 0) < 4,
      createdAt: b.createdAt || 0,
      updatedAt: b.updatedAt || 0,
    };
  }

  rankedId(id) {
    return this.lineups?.get(id)?.ids[0] ?? id;
  }

  rankedPaths(id, binary, teamSize = 3) {
    const lineup = this.lineups?.get(id);
    if (!lineup) return Array.from({ length: teamSize }, () => binary);
    const paths = lineup.ids.map((member) => this.resolveBotBinary(member));
    if (paths.length !== lineup.ids.length || paths.some((p) => !p)) throw new Error('阵容不完整：' + lineup.name);
    return paths;
  }

  getBotLeaderboard({ mode = 'classic', includeUnplayed = false } = {}) {
    const gm = normalizeMode(mode);
    return Array.from(this.bots.values())
      .filter((b) => b.status === 'ready' && this.rankedId(b.id) === b.id &&
        botSupportsMode(b, gm) &&
        (includeUnplayed || !this.botSeason || b.games > 0))
      .sort((a, b) => (b.elo ?? 0) - (a.elo ?? 0))
      .map((b, idx) => ({
        rank: idx + 1,
        ...this.publicBot(b, { includeSubmission: false }),
        name: this.lineups?.get(b.id)?.name || b.name,
      }));
  }

  getPlayerLeaderboard(mode = 'pvp') {
    const isPve = mode === 'pve';
    return Array.from(this.players.values())
      .map((p) => this.ensurePlayerFields(p))
      .filter((p) => (isPve ? p.pveGames : p.pvpGames) > 0)
      .sort((a, b) => (isPve ? (b.pveElo - a.pveElo) : (b.pvpElo - a.pvpElo)))
      .slice(0, 100)
      .map((p, idx) => ({ rank: idx + 1, ...this.publicPlayer(p) }));
  }
}
