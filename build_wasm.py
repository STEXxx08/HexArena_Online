#!/usr/bin/env python3
"""HexArena 3v3 · Emscripten WebAssembly 一键编译脚本（引擎 + 内置陪练 + 批量选手目录 + 自定义命名）。

前置依赖：
    安装 Emscripten SDK (emsdk)，并确保 `em++` 在 PATH 中。

常用用法：
    1. 首次全量编译（引擎 + sparring 陪练）：
       python build_wasm.py --root <原项目路径> --engine-src ./engine_wasm.cpp --out ./docs/wasm

    2. 按文件夹批量编译单人赛选手并增量加入网页下拉列表（跳过引擎与已编陪练）：
       python build_wasm.py --root <原项目路径> --bots-dir <单人赛cpp目录> --skip-engine --skip-sparring --merge-manifest --out ./docs/wasm

    3. 批量编译 + 自定义显示名/ID（通过 JSON 映射文件）：
       python build_wasm.py --root <原项目路径> --bots-dir <单人赛cpp目录> --names ./solo_names.json --skip-engine --skip-sparring --merge-manifest --out ./docs/wasm

    4. 仅编译单个程序并自定义名字（加 --single-file 供玩家上传，加 --register 写入清单）：
       python build_wasm.py --root <原项目路径> --bot ./my_bot.cpp --id my_deepseek --name "我的 DeepSeek" --out ./docs/wasm --register
"""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

SPARRING_ORDER = [
    ("rookie", "rookie (入门陪练)"),
    ("baseline", "baseline (平衡基准)"),
    ("mid_balanced", "mid_balanced (中档平衡)"),
    ("mid_extreme_top", "mid_extreme_top (中档冲锋)"),
    ("strong_balanced", "strong_balanced (强档均衡)"),
    ("strong_melee", "strong_melee (强档双刀冲阵)"),
    ("strong_ranged", "strong_ranged (强档远程炮台)"),
    ("strong_sniper", "strong_sniper (强档狙击压制)"),
]

BOT_PRE_JS = r"""
Module._inQueue = [];
Module._inWaiter = null;
Module._inBuf = new Uint8Array(0);
Module._inPos = 0;
Module._outAcc = "";
Module._outQueue = [];
Module._outWaiter = null;
Module._eof = false;

Module.pushInput = function(text) {
  if (Module._eof) return;
  const bytes = new TextEncoder().encode(text);
  Module._inQueue.push(bytes);
  if (Module._inWaiter) {
    const fn = Module._inWaiter;
    Module._inWaiter = null;
    fn();
  }
};

Module.closeInput = function() {
  Module._eof = true;
  if (Module._inWaiter) {
    const fn = Module._inWaiter;
    Module._inWaiter = null;
    fn();
  }
};

Module.readOutputLine = function() {
  if (Module._outQueue.length > 0) {
    return Promise.resolve(Module._outQueue.shift());
  }
  return new Promise((resolve) => {
    Module._outWaiter = resolve;
  });
};

Module._emitStdoutBytes = function(chunkStr) {
  Module._outAcc += chunkStr;
  let idx;
  while ((idx = Module._outAcc.indexOf('\n')) !== -1) {
    const line = Module._outAcc.slice(0, idx).replace(/\r$/, '');
    Module._outAcc = Module._outAcc.slice(idx + 1);
    if (Module._outWaiter) {
      const fn = Module._outWaiter;
      Module._outWaiter = null;
      fn(line);
    } else {
      Module._outQueue.push(line);
    }
  }
};

Module._awaitNextChunk = function() {
  if (Module._inPos < Module._inBuf.length) return Promise.resolve(true);
  if (Module._inQueue.length > 0) {
    Module._inBuf = Module._inQueue.shift();
    Module._inPos = 0;
    return Promise.resolve(true);
  }
  if (Module._eof) return Promise.resolve(false);
  return new Promise((resolve) => {
    Module._inWaiter = () => {
      if (Module._inQueue.length > 0) {
        Module._inBuf = Module._inQueue.shift();
        Module._inPos = 0;
        resolve(true);
      } else {
        resolve(false);
      }
    };
  });
};
"""

BOT_JS_LIB = r"""
mergeInto(LibraryManager.library, {
  fd_read__async: true,
  fd_read: function(fd, iov, iovcnt, pnum) {
    if (fd !== 0) return 8;
    return Asyncify.handleAsync(async () => {
      const hasData = await Module._awaitNextChunk();
      if (!hasData) {
        HEAPU32[pnum >> 2] = 0;
        return 0;
      }
      let total = 0;
      for (let i = 0; i < iovcnt; i++) {
        const ptr = HEAPU32[(iov + i * 8) >> 2];
        const len = HEAPU32[(iov + i * 8 + 4) >> 2];
        const avail = Module._inBuf.length - Module._inPos;
        if (avail <= 0) break;
        const take = Math.min(len, avail);
        HEAPU8.set(Module._inBuf.subarray(Module._inPos, Module._inPos + take), ptr);
        Module._inPos += take;
        total += take;
        if (Module._inPos >= Module._inBuf.length) break;
      }
      HEAPU32[pnum >> 2] = total;
      return 0;
    });
  },
  fd_write: function(fd, iov, iovcnt, pnum) {
    let total = 0;
    const dec = new TextDecoder();
    let text = "";
    for (let i = 0; i < iovcnt; i++) {
      const ptr = HEAPU32[(iov + i * 8) >> 2];
      const len = HEAPU32[(iov + i * 8 + 4) >> 2];
      if (len > 0) {
        text += dec.decode(HEAPU8.subarray(ptr, ptr + len));
        total += len;
      }
    }
    if (fd === 1 && text.length > 0) {
      Module._emitStdoutBytes(text);
    }
    HEAPU32[pnum >> 2] = total;
    return 0;
  }
});
"""



# 兼容 GCC 专属的 #include <bits/stdc++.h>（Emscripten 使用 Clang + libc++ 默认不含该头文件）
COMPAT_STDCPP_H = """#pragma once
#include <algorithm>
#include <array>
#include <bitset>
#include <cassert>
#include <cctype>
#include <cerrno>
#include <cfloat>
#include <chrono>
#include <climits>
#include <cmath>
#include <complex>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <functional>
#include <iomanip>
#include <iostream>
#include <iterator>
#include <limits>
#include <list>
#include <map>
#include <memory>
#include <numeric>
#include <optional>
#include <queue>
#include <random>
#include <set>
#include <sstream>
#include <stack>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <variant>
#include <vector>
"""

def find_emxx() -> str:
    for name in ("em++", "em++.bat"):
        p = shutil.which(name)
        if p:
            return p
    raise SystemExit("找不到 em++，请先安装并激活 Emscripten SDK (emsdk_env)。")


def run_cmd(cmd: list[str], cwd: Path):
    print("[CMD]", " ".join(cmd))
    subprocess.run(cmd, cwd=str(cwd), check=True)


def sanitize_id(raw: str) -> str:
    """将任意文件名/自定义名转为适合 URL 与 Emscripten 输出的安全 ASCII ID。"""
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", raw).strip("_")
    if cleaned and cleaned.isascii():
        return cleaned
    short_hash = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:8]
    return f"bot_{short_hash}"


def load_names_map(path: str | None) -> dict:
    if not path:
        return {}
    p = Path(path).resolve()
    data = json.loads(p.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise SystemExit(f"命名映射文件必须为 JSON 对象: {p}")
    return data


def resolve_bot_meta(bot_src: Path, names_map: dict, cli_id: str | None = None, cli_name: str | None = None):
    stem = bot_src.stem
    entry = names_map.get(stem) or names_map.get(bot_src.name)
    custom_id = cli_id
    custom_name = cli_name
    if isinstance(entry, str):
        custom_name = custom_name or entry
    elif isinstance(entry, dict):
        custom_id = custom_id or entry.get("id")
        custom_name = custom_name or entry.get("name")
    bot_id = sanitize_id(custom_id or stem)
    bot_name = custom_name or stem
    return bot_id, bot_name


def build_engine(emxx: str, root: Path, engine_src: Path, out_dir: Path):
    out_dir.mkdir(parents=True, exist_ok=True)
    out_js = out_dir / "hexarena_engine.js"
    exported_fns = [
        "_malloc", "_free",
        "_ha_create", "_ha_create_ex", "_ha_destroy", "_ha_set_record_replay",
        "_ha_get_init_header", "_ha_set_init_loadout",
        "_ha_get_draft_loadouts", "_ha_set_draft_msg",
        "_ha_get_draft_msgs", "_ha_set_req_loadout",
        "_ha_finalize_draft", "_ha_get_final_loadouts",
        "_ha_get_start_json", "_ha_get_bot_obs", "_ha_commit_obs_tick",
        "_ha_get_turret_obs_json", "_ha_set_turret_order",
        "_ha_set_bot_action", "_ha_step_tick",
        "_ha_get_stats_json", "_ha_export_replay", "_ha_is_over",
    ]
    cmd = [
        emxx, "-std=c++17", "-O2",
        "-I", str(engine_src.parent / "dev"), "-I", str(root / "dev"),
        str(engine_src),
        "-o", str(out_js),
        "-sMODULARIZE=1",
        "-sEXPORT_ES6=1",
        "-sEXPORT_NAME=createHexArenaEngine",
        "-sALLOW_MEMORY_GROWTH=1",
        "-sSTACK_SIZE=1048576",
        "-sINITIAL_MEMORY=16777216",
        "-sENVIRONMENT=web,worker,node",
        '-sEXPORTED_RUNTIME_METHODS=["UTF8ToString","stringToUTF8","lengthBytesUTF8"]',
        f"-sEXPORTED_FUNCTIONS={json.dumps(exported_fns)}",
    ]
    run_cmd(cmd, root)
    print(f"[OK] 引擎已生成: {out_js} & {out_js.with_suffix('.wasm')}")


def build_bot(
    emxx: str,
    root: Path,
    bot_src: Path,
    out_dir: Path,
    bot_id: str,
    single_file: bool,
    tmp_dir: Path,
    extra_includes: list[Path] | None = None,
    only_new: bool = False,
):
    out_dir.mkdir(parents=True, exist_ok=True)
    out_js = out_dir / f"{bot_id}.js"
    if only_new and out_js.is_file():
        print(f"[SKIP] 已存在，跳过编译: {out_js}")
        return out_js

    pre_js = tmp_dir / "bot_pre.js"
    lib_js = tmp_dir / "bot_lib.js"
    compat_inc = tmp_dir / "compat_inc"
    stdcpp_h = compat_inc / "bits" / "stdc++.h"
    if not pre_js.is_file():
        pre_js.write_text(BOT_PRE_JS, encoding="utf-8")
    if not lib_js.is_file():
        lib_js.write_text(BOT_JS_LIB, encoding="utf-8")
    if not stdcpp_h.is_file():
        stdcpp_h.parent.mkdir(parents=True, exist_ok=True)
        stdcpp_h.write_text(COMPAT_STDCPP_H, encoding="utf-8")

    cmd = [
        emxx, "-std=c++17", "-O2",
        "-I", str(root / "dev"),
        "-I", str(root / "sparring"),
        "-I", str(bot_src.parent),
        "-I", str(compat_inc),
    ]
    for inc in (extra_includes or []):
        cmd.extend(["-I", str(inc)])
    cmd.extend([
        str(bot_src),
        "-o", str(out_js),
        "-sMODULARIZE=1",
        "-sEXPORT_ES6=1",
        "-sEXPORT_NAME=createHexArenaBot",
        "-sASYNCIFY=1",
        "-sASYNCIFY_STACK_SIZE=262144",
        "-sALLOW_MEMORY_GROWTH=1",
        "-sSTACK_SIZE=2097152",
        "-sINITIAL_MEMORY=8388608",
        "-sMAXIMUM_MEMORY=67108864",
        "-sFILESYSTEM=0",
        "-sENVIRONMENT=web,worker,node",
        "-sINVOKE_RUN=1",
        "--pre-js", str(pre_js),
        "--js-library", str(lib_js),
    ])
    if single_file:
        cmd.append("-sSINGLE_FILE=1")
    run_cmd(cmd, root)
    print(f"[OK] Bot 已生成: {out_js}")
    return out_js


def upsert_manifest(manifest_path: Path, new_entries: list[dict], merge: bool):
    existing = []
    if merge and manifest_path.is_file():
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
            if isinstance(old, dict) and isinstance(old.get("bots"), list):
                existing = old["bots"]
        except Exception:
            existing = []

    by_id = {b["id"]: b for b in existing if isinstance(b, dict) and "id" in b}
    order = [b["id"] for b in existing if isinstance(b, dict) and "id" in b]
    for item in new_entries:
        bid = item["id"]
        if bid not in by_id:
            order.append(bid)
        by_id[bid] = item

    merged = [by_id[bid] for bid in order]
    manifest_path.write_text(
        json.dumps({"bots": merged}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"[OK] 清单已更新 ({len(merged)} 个 AI): {manifest_path}")


def main():
    ap = argparse.ArgumentParser(description="HexArena 3v3 WebAssembly 编译工具")
    ap.add_argument("--root", default=".", help="原 HexArena 项目根目录（含 dev/ 与 sparring/）")
    ap.add_argument("--engine-src", default="engine_wasm.cpp", help="engine_wasm.cpp 路径")
    ap.add_argument("--out", default="docs/wasm", help="输出目录（引擎与 bots_manifest.json 所在目录）")
    ap.add_argument("--bot", help="仅编译指定的单个 C++ Bot 源码")
    ap.add_argument("--id", help="配合 --bot：自定义输出文件 ID（ASCII，如 solo_deepseek）")
    ap.add_argument("--name", help="配合 --bot：自定义网页下拉框显示名称")
    ap.add_argument("--register", action="store_true", help="配合 --bot：编译到 <out>/bots/ 并合并写入 bots_manifest.json")
    ap.add_argument("--bots-dir", action="append", default=[], help="按文件夹批量编译 *.cpp（可多次传入，自动加入清单）")
    ap.add_argument("--recursive", action="store_true", help="配合 --bots-dir：递归扫描子目录中的 *.cpp")
    ap.add_argument("--names", help="可选：JSON 命名映射文件，为批量编译的程序指定自定义 ID 与显示名称")
    ap.add_argument("--single-file", action="store_true", help="将 Bot 的 .wasm 内联到单个 .js 中，方便玩家单文件上传")
    ap.add_argument("--skip-engine", action="store_true", help="跳过编译规则引擎")
    ap.add_argument("--skip-sparring", action="store_true", help="跳过编译原项目 sparring/ 陪练")
    ap.add_argument("--merge-manifest", action="store_true", help="保留原有 bots_manifest.json 中的条目并增量合并")
    ap.add_argument("--only-new", action="store_true", help="已存在对应 .js 产物时跳过重复编译")
    args = ap.parse_args()

    emxx = find_emxx()
    root = Path(args.root).resolve()
    out_dir = Path(args.out).resolve()
    bots_out = out_dir / "bots"
    manifest_path = out_dir / "bots_manifest.json"
    names_map = load_names_map(args.names)

    with tempfile.TemporaryDirectory(prefix="hexarena_wasm_") as td:
        tmp_dir = Path(td)

        # 模式 1：单文件编译
        if args.bot:
            bot_src = Path(args.bot).resolve()
            bot_id, bot_name = resolve_bot_meta(bot_src, names_map, args.id, args.name)
            target_dir = bots_out if args.register else out_dir
            build_bot(emxx, root, bot_src, target_dir, bot_id, args.single_file, tmp_dir, only_new=args.only_new)
            if args.register:
                upsert_manifest(
                    manifest_path,
                    [{"id": bot_id, "name": bot_name, "module": f"./wasm/bots/{bot_id}.js"}],
                    merge=True,
                )
            return

        # 模式 2：引擎 + 陪练 + 批量文件夹
        if not args.skip_engine:
            build_engine(emxx, root, Path(args.engine_src).resolve(), out_dir)

        new_entries = []

        if not args.skip_sparring:
            sparring_dir = root / "sparring"
            for bot_id, label in SPARRING_ORDER:
                src = sparring_dir / f"{bot_id}.cpp"
                if src.is_file():
                    build_bot(emxx, root, src, bots_out, bot_id, args.single_file, tmp_dir, only_new=args.only_new)
                    new_entries.append({"id": bot_id, "name": label, "module": f"./wasm/bots/{bot_id}.js"})

        for dir_str in args.bots_dir:
            bdir = Path(dir_str).resolve()
            if not bdir.is_dir():
                raise SystemExit(f"找不到选手源码目录: {bdir}")
            cpp_files = sorted(bdir.rglob("*.cpp") if args.recursive else bdir.glob("*.cpp"))
            print(f"\n[BATCH] 扫描目录 {bdir}，共找到 {len(cpp_files)} 个 .cpp 文件")
            failed = []
            for src in cpp_files:
                bot_id, bot_name = resolve_bot_meta(src, names_map)
                try:
                    build_bot(emxx, root, src, bots_out, bot_id, args.single_file, tmp_dir, only_new=args.only_new)
                    new_entries.append({"id": bot_id, "name": bot_name, "module": f"./wasm/bots/{bot_id}.js"})
                except subprocess.CalledProcessError:
                    print(f"[FAIL] 编译失败，已跳过: {src.name}")
                    failed.append(src.name)
            if failed:
                print(f"[WARN] 目录 {bdir.name} 中有 {len(failed)} 个文件编译失败: {', '.join(failed)}")

        if new_entries or not args.merge_manifest:
            upsert_manifest(manifest_path, new_entries, merge=args.merge_manifest)


if __name__ == "__main__":
    main()
