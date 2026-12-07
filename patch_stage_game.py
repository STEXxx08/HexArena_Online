#!/usr/bin/env python3
"""HexArena 3v3 · 游玩优先架构接入脚本（将原 stage.js 与 voxel-characters.js 接入 game-ui.js 与 live-transport.js）。

用法：
    1. 将新生成的 index.html 放到 docs/index.html
    2. 将 game-ui.js、live-transport.js、sim-worker.js 放到 docs/stage/
    3. 运行本脚本（若此前跑过旧补丁，建议用 --src-stage 指向原项目干净的 stage.js）：
       python patch_stage_game.py --docs ./docs --src-stage <原项目>/renderer/src/stage/stage.js
"""
import argparse
import shutil
from pathlib import Path


def replace_once(text: str, old: str, new: str, label: str, already_marker: str | None = None) -> str:
    if already_marker and already_marker in text:
        print(f"  [SKIP] {label} (已应用)")
        return text
    if old not in text:
        raise RuntimeError(f"未找到锚点 [{label}]。若 docs/stage/stage.js 曾打过旧补丁，请加 --src-stage 指向原项目干净的 stage.js。")
    if text.count(old) > 1:
        raise RuntimeError(f"锚点 [{label}] 出现多次，已中止。")
    print(f"  [OK]   {label}")
    return text.replace(old, new, 1)


def patch_voxel_characters(path: Path):
    print(f"\n[1/2] 处理 {path}")
    text = path.read_text(encoding="utf-8")
    if "'./assets/characters/" in text:
        print("  [SKIP] 模型相对路径已应用")
        return
    count = text.count("'/characters/")
    if count == 0:
        raise RuntimeError("voxel-characters.js 未找到 '/characters/ 路径")
    path.write_text(text.replace("'/characters/", "'./assets/characters/"), encoding="utf-8")
    print(f"  [OK]   已替换 {count} 处模型路径为 ./assets/characters/")


def patch_stage_js(path: Path):
    print(f"\n[2/2] 处理 {path}")
    text = path.read_text(encoding="utf-8")

    # 1) 引入 game-ui.js 与 live-transport.js
    text = replace_once(
        text,
        "import {\n  BUILTIN_CHARACTER_MAP, buildProceduralCharacter, resolveCharacterSpec,\n} from './voxel-characters.js';",
        "import {\n  BUILTIN_CHARACTER_MAP, buildProceduralCharacter, resolveCharacterSpec,\n} from './voxel-characters.js';\n"
        "import {\n  createLiveTransport, OnlineRoomClient, downloadReplayFile, readLocalBotFile,\n} from './live-transport.js';\n"
        "import {\n  getCharSpecById, getKeybinds, hideMatchEndOverlay, initGameUI,\n  isKeyFor, isMoveKey, isRemappingKey, setScreen, showMatchEndOverlay,\n  toggleInGameRoster, updateHeroActionBar,\n} from './game-ui.js';\n\n"
        "let liveTransport = null;\n"
        "let activeOnlineClient = null;\n"
        "let loadedRemoteBots = [];\n"
        "const uploadedCustomBots = new Map();\n"
        "let lastReplayExport = { name: '', text: '' };\n"
        "async function ensureLiveTransport() {\n"
        "  if (!liveTransport) liveTransport = await createLiveTransport();\n"
        "  return liveTransport;\n"
        "}",
        "stage.js 引入 game-ui.js 与 live-transport.js",
        already_marker="from './game-ui.js'",
    )

    # 2) createVoxelCharacter 支持手动指定 pl.charSpec
    text = replace_once(
        text,
        "  const spec = pickCharSpec(pl.name);",
        "  const spec = pl.charSpec || pickCharSpec(pl.name);",
        "stage.js 支持手动指定体素形象",
        already_marker="const spec = pl.charSpec || pickCharSpec(pl.name);",
    )

    # 3) updateUI 每刻刷新底部英雄技能动作条
    text = replace_once(
        text,
        "  if (uiKey === lastUiKey) return;\n  lastUiKey = uiKey;",
        "  if (uiKey === lastUiKey) return;\n  lastUiKey = uiKey;\n"
        "  if (liveState.active && R) {\n"
        "    const isSpec = liveState.humanSlot < 0;\n"
        "    updateHeroActionBar(isSpec ? null : R.players[liveState.humanSlot], isSpec ? null : st.units[liveState.humanSlot], isSpec);\n"
        "  }",
        "stage.js updateUI 同步驱动底部英雄技能动作条",
        already_marker="updateHeroActionBar(",
    )

    # 4) 载入外部回放文件时切换到 replay 视图
    text = replace_once(
        text,
        "  R = next;\n  $('empty').style.display = 'none';\n  $('seek').max = String(R.n);\n  $('seek').value = '0';",
        "  R = next;\n  $('empty').style.display = 'none';\n  hideMatchEndOverlay();\n  setScreen('replay');\n  $('seek').max = String(R.n);\n  $('seek').value = '0';",
        "stage.js 打开回放时切入 replay 视图",
        already_marker="hideMatchEndOverlay();\n  setScreen('replay');",
    )

    # 5) getMoveFromKeys 支持自定义移动键位
    text = replace_once(
        text,
        """function getMoveFromKeys() {
  let up = 0, rt = 0;
  if (liveState.keys.has('KeyW')) up += 1;
  if (liveState.keys.has('KeyS')) up -= 1;
  if (liveState.keys.has('KeyD')) rt += 1;
  if (liveState.keys.has('KeyA')) rt -= 1;""",
        """function getMoveFromKeys() {
  const kb = getKeybinds();
  let up = 0, rt = 0;
  if (liveState.keys.has(kb.moveUp)) up += 1;
  if (liveState.keys.has(kb.moveDown)) up -= 1;
  if (liveState.keys.has(kb.moveRight)) rt += 1;
  if (liveState.keys.has(kb.moveLeft)) rt -= 1;""",
        "stage.js getMoveFromKeys 接入自定义键位",
        already_marker="const kb = getKeybinds();",
    )

    # 6) flushLiveInputs 接入 liveTransport / activeOnlineClient
    text = replace_once(
        text,
        """      try {
        await fetch('/api/custom/input', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      } catch (_) {}""",
        """      if (liveState.humanSlot >= 0) {
        try {
          if (activeOnlineClient) {
            activeOnlineClient.sendInput(payload);
          } else {
            const tr = await ensureLiveTransport();
            tr.sendInput(payload);
          }
        } catch (_) {}
      }""",
        "stage.js flushLiveInputs 统一转发至在线/本地通道",
        already_marker="activeOnlineClient.sendInput(payload)",
    )

    # 7) getTargetedSkillConfig 接入自定义技能键位
    text = replace_once(
        text,
        """function getTargetedSkillConfig(code, pl) {
  if (!pl) return null;
  if (code === 'KeyR') {
    if (pl.ult === 1) return { mode: 'enemy', kind: 7, maxDist: 80000, color: 0xc026d3, label: '死亡宣告' };
    if (pl.ult === 2) return { mode: 'enemy', kind: 7, maxDist: 60000, color: 0xf43f5e, label: '鬼魅一击' };
    if (pl.ult === 3) return { mode: 'ally', kind: 7, maxDist: 100000, color: 0xfacc15, label: '神秘祝福' };
  } else if (code === 'KeyE' && pl.def === 1) {
    return { mode: 'ally', kind: 6, maxDist: 16000, color: 0x38bdf8, label: '应急护盾' };
  } else if (code === 'KeyQ' && pl.main === 3) {
    return { mode: 'ground', kind: 4, maxDist: 60000, color: 0xa855f7, label: '魔能陷阱' };
  }
  return null;
}""",
        """function getTargetedSkillConfig(code, pl) {
  if (!pl) return null;
  if (isKeyFor('ult', code)) {
    if (pl.ult === 1) return { mode: 'enemy', kind: 7, maxDist: 80000, color: 0xc026d3, label: '死亡宣告' };
    if (pl.ult === 2) return { mode: 'enemy', kind: 7, maxDist: 60000, color: 0xf43f5e, label: '鬼魅一击' };
    if (pl.ult === 3) return { mode: 'ally', kind: 7, maxDist: 60000, color: 0xfacc15, label: '神秘祝福' };
  } else if (isKeyFor('defSkill', code) && pl.def === 1) {
    return { mode: 'ally', kind: 6, maxDist: 16000, color: 0x38bdf8, label: '应急护盾' };
  } else if (isKeyFor('skill', code) && pl.main === 3) {
    return { mode: 'ground', kind: 4, maxDist: 60000, color: 0xa855f7, label: '魔能陷阱' };
  }
  return null;
}""",
        "stage.js getTargetedSkillConfig 接入自定义键位",
        already_marker="if (isKeyFor('ult', code))",
    )

    # 8) openLiveStream & pollLiveState 在 Wasm/Online 模式下不走本地 SSE/轮询
    text = replace_once(
        text,
        """function openLiveStream() {
  if (liveState.es) {
    try { liveState.es.close(); } catch (_) {}
    liveState.es = null;
  }
  liveState.streamOk = false;
  if (typeof EventSource === 'undefined' || !liveState.active) return;""",
        """function openLiveStream() {
  if (activeOnlineClient || (liveTransport && liveTransport.mode === 'wasm')) {
    liveState.streamOk = true;
    return;
  }
  if (liveState.es) {
    try { liveState.es.close(); } catch (_) {}
    liveState.es = null;
  }
  liveState.streamOk = false;
  if (typeof EventSource === 'undefined' || !liveState.active) return;""",
        "stage.js openLiveStream 适配 Wasm 与在线模式",
        already_marker="if (activeOnlineClient || (liveTransport && liveTransport.mode === 'wasm'))",
    )

    text = replace_once(
        text,
        """async function pollLiveState(now) {
  if (!liveState.active || liveState.pollBusy || now - liveState.lastPoll < 40) return;""",
        """async function pollLiveState(now) {
  if (activeOnlineClient || (liveTransport && liveTransport.mode === 'wasm')) return;
  if (!liveState.active || liveState.pollBusy || now - liveState.lastPoll < 40) return;""",
        "stage.js pollLiveState 跳过非 HTTP 模式轮询",
        already_marker="if (activeOnlineClient || (liveTransport && liveTransport.mode === 'wasm')) return;",
    )

    # 9) stopLiveMatch 结束对局时不弹回放条，展示游戏化结算浮层
    text = replace_once(
        text,
        """  if (notifyServer) {
    try {
      const resp = await fetch('/api/custom/stop', { method: 'POST', body: '{}' });
      if (resp.ok) {
        const res = await resp.json();
        if (R && Array.isArray(res.statLines) && res.statLines.length) {
          const parsed = parseStatLines(res.statLines);
          if (parsed) R.stats = parsed;
          const parsedTeam = parseTeamStatLines(res.statLines);
          if (parsedTeam) R.teamStats = parsedTeam;
          for (const ln of res.statLines) readReplayDetail(ln, R);
        }
      }
    } catch (_) {}
  }
  playing = false;
  $('btnPlay').textContent = '▶ 播放';
  await refreshReplayList();
  if (R && !document.body.classList.contains('render-mode')) {
    openStatsModal();
  }""",
        """  if (notifyServer || activeOnlineClient || (liveTransport && liveTransport.mode === 'wasm')) {
    try {
      const res = activeOnlineClient
        ? await activeOnlineClient.stopMatch()
        : await (await ensureLiveTransport()).stopMatch();
      if (res && R && Array.isArray(res.statLines) && res.statLines.length) {
        const parsed = parseStatLines(res.statLines);
        if (parsed) R.stats = parsed;
        const parsedTeam = parseTeamStatLines(res.statLines);
        if (parsedTeam) R.teamStats = parsedTeam;
        for (const ln of res.statLines) readReplayDetail(ln, R);
      }
      if (res && res.replayText) {
        lastReplayExport = { name: res.replayName || liveState.replayName || 'hexarena-live.txt', text: res.replayText };
        if (liveState.saveReplay) downloadReplayFile(lastReplayExport.name, lastReplayExport.text);
      }
    } catch (_) {}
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
    showMatchEndOverlay({
      title,
      subtitle: activeOnlineClient ? '在线对局已结算，可返回大厅或查看本局回放' : '选择再来一局、返回主界面，或进入回放查看器复盘',
      hasReplayText: Boolean(lastReplayExport.text),
    });
    openStatsModal();
  }""",
        "stage.js stopLiveMatch 展示结算浮层且不弹回放栏",
        already_marker="showMatchEndOverlay({",
    )

    # 10) keydown / keyup 全面接入自定义键位与 Tab 战绩面板
    text = replace_once(
        text,
        """window.addEventListener('keydown', (e) => {
  if (document.body.classList.contains('render-mode')) return;
  if (e.target === $('seek') || e.target === $('volume') || e.target === $('btnMute')) return;
  if ($('statsModal').classList.contains('on')) {
    if (e.code === 'Escape') closeStatsModal();
    return;
  }
  if ($('customModal').classList.contains('on')) {
    if (e.code === 'Escape') $('customModal').classList.remove('on');
    return;
  }
  if (liveState.active && R) {
    const isNewKey = !liveState.keys.has(e.code);
    liveState.keys.add(e.code);
    if (isNewKey && (e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD')) {
      syncLiveMovement(true);
    }
    if (e.repeat && (e.code === 'KeyQ' || e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyE' || e.code === 'KeyR')) {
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
    if (e.code === 'KeyQ') {
      e.preventDefault();
      sendLiveInput({ kind: 4, arg0: 0, arg1: 0, arg2: 0 });
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      e.preventDefault();
      sendLiveInput({ kind: 5, arg0: pl.move === 0 ? computeAimMdeg() : 0, arg1: 0, arg2: 0 });
    } else if (e.code === 'KeyE') {
      e.preventDefault();
      if (pl.def === 0) sendLiveInput({ kind: 6, arg0: computeAimMdeg(), arg1: 0, arg2: 0 });
      else sendLiveInput({ kind: 6, arg0: 0, arg1: 0, arg2: 0 });
    } else if (e.code === 'KeyR') {
      e.preventDefault();
      sendLiveInput({ kind: 7, arg0: computeAimMdeg(), arg1: 0, arg2: 0 });
    } else if (e.code === 'Escape') {
      if (targetPreview.active) cancelTargetPreview();
      else if (liveState.pointerLocked || performance.now() - liveState.lastUnlockWall < 350) return;
      else stopLiveMatch(true);
    }
    return;
  }""",
        """window.addEventListener('keydown', (e) => {
  if (document.body.classList.contains('render-mode') || isRemappingKey()) return;
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) return;
  if ($('settingsModal')?.classList.contains('on')) {
    if (e.code === 'Escape') $('settingsModal').classList.remove('on');
    return;
  }
  if ($('onlineModal')?.classList.contains('on')) {
    if (e.code === 'Escape') $('onlineModal').classList.remove('on');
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
    if (isKeyFor('roster', e.code)) {
      e.preventDefault();
      if (!e.repeat) toggleInGameRoster();
      return;
    }
    if (liveState.humanSlot < 0) return;
    const isNewKey = !liveState.keys.has(e.code);
    liveState.keys.add(e.code);
    if (isNewKey && isMoveKey(e.code)) {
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
      sendLiveInput({ kind: 5, arg0: pl.move === 0 ? computeAimMdeg() : 0, arg1: 0, arg2: 0 });
    } else if (isKeyFor('defSkill', e.code)) {
      e.preventDefault();
      if (pl.def === 0) sendLiveInput({ kind: 6, arg0: computeAimMdeg(), arg1: 0, arg2: 0 });
      else sendLiveInput({ kind: 6, arg0: 0, arg1: 0, arg2: 0 });
    } else if (isKeyFor('ult', e.code)) {
      e.preventDefault();
      sendLiveInput({ kind: 7, arg0: computeAimMdeg(), arg1: 0, arg2: 0 });
    } else if (e.code === 'Escape') {
      if (targetPreview.active) cancelTargetPreview();
    }
    return;
  }""",
        "stage.js keydown 接入自定义键位与 Tab 战绩切换",
        already_marker="isKeyFor('roster', e.code)",
    )

    text = replace_once(
        text,
        """window.addEventListener('keyup', (e) => {
  if (!liveState.active) return;
  liveState.keys.delete(e.code);
  if (e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD') {
    syncLiveMovement(true);
  }
  if (targetPreview.active && e.code === targetPreview.code) {
    releaseTargetPreview(e.code);
  }
});""",
        """window.addEventListener('keyup', (e) => {
  if (!liveState.active) return;
  liveState.keys.delete(e.code);
  if (isMoveKey(e.code)) {
    syncLiveMovement(true);
  }
  if (targetPreview.active && e.code === targetPreview.code) {
    releaseTargetPreview(e.code);
  }
});""",
        "stage.js keyup 接入自定义移动键位",
        already_marker="if (isMoveKey(e.code))",
    )

    # 11) syncSeatBotDisable & openCustomModal 接入本地上传程序与 liveTransport
    text = replace_once(
        text,
        """function syncSeatBotDisable() {
  const seat = parseInt($('cmSeat').value, 10) || 0;
  document.querySelectorAll('.cmBot').forEach((sel) => {
    sel.disabled = parseInt(sel.dataset.slot, 10) === seat;
  });
}""",
        """function mergedCustomBotList(baseList) {
  const base = (baseList && baseList.length) ? baseList : FALLBACK_BOTS;
  const custom = Array.from(uploadedCustomBots.values()).map((b) => ({
    id: b.id, name: `[本地] ${b.name}`,
  }));
  return [...custom, ...base];
}
function syncSeatBotDisable() {
  const raw = parseInt($('cmSeat').value, 10);
  const seat = Number.isNaN(raw) ? 0 : raw;
  document.querySelectorAll('.cmBot').forEach((sel) => {
    sel.disabled = seat >= 0 && parseInt(sel.dataset.slot, 10) === seat;
  });
}""",
        "stage.js syncSeatBotDisable 支持全 AI 模式",
        already_marker="function mergedCustomBotList",
    )

    text = replace_once(
        text,
        """async function openCustomModal() {
  populateCustomBots(FALLBACK_BOTS);
  syncSeatBotDisable();
  $('customModal').classList.add('on');
  try {
    const r = await fetch('/api/bots');
    if (r.ok) {
      const info = await r.json();
      if (info && Array.isArray(info.bots) && info.bots.length > 0) {
        populateCustomBots(info.bots);
        syncSeatBotDisable();
      }
    }
  } catch (_) {}
}""",
        """async function openCustomModal() {
  populateCustomBots(mergedCustomBotList(loadedRemoteBots));
  syncSeatBotDisable();
  $('customModal').classList.add('on');
  try {
    const tr = await ensureLiveTransport();
    const bots = await tr.listBots();
    if (Array.isArray(bots) && bots.length > 0) {
      loadedRemoteBots = bots;
      populateCustomBots(mergedCustomBotList(loadedRemoteBots));
      syncSeatBotDisable();
    }
  } catch (_) {}
}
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
}""",
        "stage.js openCustomModal 与本地 Bot 上传",
        already_marker="uploadedCustomBots.set(entry.id",
    )

    # 12) startLiveMatch 抽象为通用 enterLiveSession（同时供离线 Wasm 与在线联机房间调用）
    text = replace_once(
        text,
        """async function startLiveMatch() {
  const humanSlot = parseInt($('cmSeat').value, 10) || 0;
  const bots = Array.from(document.querySelectorAll('.cmBot')).sort((a, b) => a.dataset.slot - b.dataset.slot).map((s) => s.value || 'baseline');
  const body = {
    humanSlot,
    humanName: $('cmName').value || 'Player',
    seed: parseInt($('cmSeed').value, 10) || 1,
    steps: parseInt($('cmSteps').value, 10) || 1800,
    loadout: {
      body: parseInt($('cmBody').value, 10),
      main: parseInt($('cmMain').value, 10),
      sub: parseInt($('cmSub').value, 10),
      move: parseInt($('cmMove').value, 10),
      def: parseInt($('cmDef').value, 10),
      ult: parseInt($('cmUlt').value, 10),
    },
    bots,
  };
  let resp, res;
  try {
    resp = await fetch('/api/custom/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    if (resp.status === 404) {
      alert('当前服务缺少自定义对战接口，请重启 python renderer/view_3d.py 后重试');
      return;
    }
    res = await resp.json();
  } catch (err) {
    alert('无法连接本地服务，请确认已通过 python renderer/view_3d.py 启动：' + err);
    return;
  }
  if (!resp.ok || !res || !res.ok) { alert('启动失败：' + ((res && res.error) || `HTTP ${resp.status}`)); return; }

  $('customModal').classList.remove('on');
  $('empty').style.display = 'none';
  cancelRoundEndAutoNext();
  closeStatsModal();
  seriesSession = null;
  renderSeriesBar();
  endDraftIntro();
  stopReplayClip(false);
  lastUiKey = '';
  lastFeedKey = '';
  const initText = [
    'HEXARENA-REPLAY 1',
    `MAP_JSON ${JSON.stringify(res.map)}`,
    ...res.players,
    res.stateLine
  ].join('\\n');
  R = parseReplayText(initText);
  R.steps = body.steps;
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
  const comfortOn = Boolean($('cmComfort')?.checked);
  setLiveComfortMode(comfortOn);
  liveState.camYaw = liveForwardYaw(res.humanSlot);
  liveState.camPitch = comfortOn ? LIVE_COMFORT_PITCH : LIVE_DEFAULT_PITCH;
  liveState.aimDist = livePitchToAimDist(liveState.camPitch);
  liveState.wasAlive = true;
  liveState.pointerLocked = false;
  liveState.lastUnlockWall = 0;
  liveState.aimReady = true;
  camState.followYaw = liveState.camYaw;
  liveState.lastMoveSent = '';
  liveState.lastAimSent = '';
  liveState.lastAimWall = 0;
  liveState.inputQueue.length = 0;
  liveState.moveDirty = false;
  liveState.replayName = res.replayName || '';
  applyLiveRenderQuality(true);
  openLiveStream();
  $('liveHud').classList.add('on');
  $('camSel').value = 'follow' + res.humanSlot;
  renderAt(0, null, 0.016);
  updateAimFromCameraCenter();
  if (!comfortOn) requestLivePointerLock();
}""",
        """async function enterLiveSession(res, opts = {}) {
  $('customModal').classList.remove('on');
  $('onlineModal')?.classList.remove('on');
  hideMatchEndOverlay();
  setScreen('live');
  cancelRoundEndAutoNext();
  closeStatsModal();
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
    ...res.players,
    res.stateLine,
  ].join('\\n');
  R = parseReplayText(initText);
  R.steps = opts.steps || res.steps || 1800;

  // 注入自选体素形象（离线单人或在线全员）
  if (Array.isArray(opts.charIds)) {
    for (let p = 0; p < 6; p++) {
      const spec = getCharSpecById(opts.charIds[p]);
      if (spec && R.players[p]) R.players[p].charSpec = spec;
    }
  } else if (res.humanSlot >= 0 && R.players[res.humanSlot]) {
    const spec = getCharSpecById($('cmChar')?.value);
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
  liveState.saveReplay = Boolean(opts.saveReplay);
  const comfortOn = Boolean($('cmComfort')?.checked);
  setLiveComfortMode(comfortOn);
  const isSpec = res.humanSlot < 0;
  liveState.camYaw = isSpec ? 0 : liveForwardYaw(res.humanSlot);
  liveState.camPitch = comfortOn ? LIVE_COMFORT_PITCH : LIVE_DEFAULT_PITCH;
  liveState.aimDist = livePitchToAimDist(liveState.camPitch);
  liveState.wasAlive = true;
  liveState.pointerLocked = false;
  liveState.lastUnlockWall = 0;
  liveState.aimReady = !isSpec;
  camState.followYaw = liveState.camYaw;
  liveState.lastMoveSent = '';
  liveState.lastAimSent = '';
  liveState.lastAimWall = 0;
  liveState.inputQueue.length = 0;
  liveState.moveDirty = false;
  liveState.replayName = res.replayName || '';
  applyLiveRenderQuality(true);
  openLiveStream();
  $('camSel').value = isSpec ? 'smart_replay' : ('follow' + res.humanSlot);
  updateHeroActionBar(isSpec ? null : R.players[res.humanSlot], isSpec ? null : R.states[0]?.units[res.humanSlot], isSpec);
  renderAt(0, null, 0.016);
  if (!isSpec) {
    updateAimFromCameraCenter();
    if (!comfortOn) requestLivePointerLock();
  }
}

async function startLiveMatch() {
  activeOnlineClient = null;
  const rawSeat = parseInt($('cmSeat').value, 10);
  const humanSlot = Number.isNaN(rawSeat) ? 0 : rawSeat;
  const selectedIds = Array.from(document.querySelectorAll('.cmBot'))
    .sort((a, b) => a.dataset.slot - b.dataset.slot)
    .map((s) => s.value || 'baseline');
  const slots = selectedIds.map((id) => {
    if (uploadedCustomBots.has(id)) return uploadedCustomBots.get(id);
    const found = loadedRemoteBots.find((b) => b.id === id);
    return { id, name: found?.id || id, module: found?.module };
  });
  const body = {
    humanSlot,
    humanName: $('cmName').value || 'Player',
    seed: parseInt($('cmSeed').value, 10) || 1,
    steps: parseInt($('cmSteps').value, 10) || 1800,
    loadout: {
      body: parseInt($('cmBody').value, 10),
      main: parseInt($('cmMain').value, 10),
      sub: parseInt($('cmSub').value, 10),
      move: parseInt($('cmMove').value, 10),
      def: parseInt($('cmDef').value, 10),
      ult: parseInt($('cmUlt').value, 10),
    },
    slots,
  };
  let res;
  try {
    const tr = await ensureLiveTransport();
    res = await tr.startMatch(body, {
      onFrame: (payload) => ingestLivePayload(payload, performance.now()),
      onStop: (payload) => {
        if (payload?.replayText) {
          lastReplayExport = { name: payload.replayName || 'hexarena-live.txt', text: payload.replayText };
        }
        if (payload?.statLines?.length && R) {
          const parsed = parseStatLines(payload.statLines);
          if (parsed) R.stats = parsed;
          const parsedTeam = parseTeamStatLines(payload.statLines);
          if (parsedTeam) R.teamStats = parsedTeam;
          for (const ln of payload.statLines) readReplayDetail(ln, R);
        }
        if (liveState.active) stopLiveMatch(false);
      },
      onError: (err) => {
        alert('对战运行中断：' + (err?.message || err));
        if (liveState.active) stopLiveMatch(false);
      },
    });
  } catch (err) {
    alert('启动对战失败：' + (err?.message || err));
    return;
  }
  if (!res || !res.ok) { alert('启动失败：' + ((res && res.error) || '未知错误')); return; }
  await enterLiveSession(res, { steps: body.steps, saveReplay: Boolean($('cmSaveReplay')?.checked) });
}

initGameUI({
  setComfortMode: (on) => setLiveComfortMode(on),
  stopLiveMatch: (notify) => stopLiveMatch(notify),
  returnToHome: () => {
    closeStatsModal();
    if (liveState.active) stopLiveMatch(false);
    playing = false;
    resetStageAudio();
    setScreen('home');
    $('empty').style.display = 'flex';
  },
  rematch: () => {
    closeStatsModal();
    if (activeOnlineClient) {
      $('onlineModal')?.classList.add('on');
    } else {
      startLiveMatch();
    }
  },
  enterReplayMode: () => {
    closeStatsModal();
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
    activeOnlineClient = cli;
    cli.attachMatchCallbacks({
      onFrame: (payload) => ingestLivePayload(payload, performance.now()),
      onStop: (payload) => {
        if (payload?.replayText) {
          lastReplayExport = { name: payload.replayName || 'online-live.txt', text: payload.replayText };
        }
        if (payload?.statLines?.length && R) {
          const parsed = parseStatLines(payload.statLines);
          if (parsed) R.stats = parsed;
          const parsedTeam = parseTeamStatLines(payload.statLines);
          if (parsedTeam) R.teamStats = parsedTeam;
          for (const ln of payload.statLines) readReplayDetail(ln, R);
        }
        if (liveState.active) stopLiveMatch(false);
      },
    });
    await enterLiveSession(startInfo, {
      steps: startInfo.steps || 3000,
      charIds: startInfo.charIds,
      saveReplay: false,
    });
  },
});""",
        "stage.js 接入通用 enterLiveSession 与在线大厅回调",
        already_marker="async function enterLiveSession(res,",
    )

    path.write_text(text, encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="HexArena 3v3 游玩优先前端接入脚本")
    ap.add_argument("--docs", default="./docs", help="静态站点 docs 目录路径")
    ap.add_argument("--src-stage", help="可选：从原项目拷贝干净的 stage.js 覆盖 docs/stage/stage.js 后再接入")
    args = ap.parse_args()

    docs = Path(args.docs).resolve()
    stage_js = docs / "stage" / "stage.js"
    if args.src_stage:
        shutil.copy2(Path(args.src_stage).resolve(), stage_js)
        print(f"[COPY] 已从原项目刷新干净的 stage.js -> {stage_js}")

    patch_voxel_characters(docs / "stage" / "voxel-characters.js")
    patch_stage_js(stage_js)
    print("\n全部接入完成！请确保 docs/index.html 与 docs/stage/{game-ui.js, live-transport.js, sim-worker.js} 已就位。")


if __name__ == "__main__":
    main()