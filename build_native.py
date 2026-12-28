#!/usr/bin/env python3
"""HexArena 3v3 · 原生引擎、陪练和官方玩家 Bot 安装工具。

用法：
    python build_native.py --root <原项目路径>
    python build_native.py --root <原项目路径> --engine-only
    python build_native.py --root <原项目路径> --sparring-only
    python build_native.py --player-bots-zip <五款在线补位Bot.zip>
"""
import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

IS_WIN = platform.system().lower().startswith("win")
EXE_SUFFIX = ".exe" if IS_WIN else ""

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

SOLO_DEFAULT_NAMES = {
    "6.1-Terra": "6.1-Terra",
    "6.2-Astra": "6.2-Astra",
    "6.2-Sol": "6.2-Sol",
    "Carbon": "Carbon",
    "Deepseek": "Deepseek",
    "GLM-5.3": "GLM-5.3",
    "Hydrogen": "Hydrogen",
    "Neon": "Neon",
    "Opus-5.5": "Opus-5.5",
    "Qwen-4-Max": "Qwen-4-Max",
    "Step-5": "Step-5",
    "豆包": "豆包",
}

PLAYER_BOT_NAMES = ("astra", "solar", "cat", "amiao", "agou")
PLAYER_BOT_SOURCES = (
    "player_bots.cpp", "hexarena.hpp", "astra_core.inc", "cat_core.inc", "human_move.inc",
)


def find_compiler() -> str:
    cxx = os.environ.get("CXX")
    if cxx and (shutil.which(cxx) or Path(cxx).is_file()):
        return shutil.which(cxx) or cxx
    for name in ("g++", "clang++"):
        p = shutil.which(name)
        if p:
            return p
    if IS_WIN:
        for guess in (
            Path("C:/msys64/ucrt64/bin/g++.exe"),
            Path("C:/msys64/mingw64/bin/g++.exe"),
            Path("C:/w64devkit/bin/g++.exe"),
        ):
            if guess.is_file():
                return str(guess)
    raise SystemExit("找不到 C++ 编译器（g++ 或 clang++），请先安装并加入 PATH。")


def sanitize_id(raw: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", raw).strip("_")
    if cleaned and cleaned.isascii():
        return cleaned
    short_hash = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:8]
    return f"bot_{short_hash}"


def compiler_env(cxx: str) -> dict[str, str]:
    env = dict(os.environ)
    env["PATH"] = str(Path(cxx).resolve().parent) + os.pathsep + env.get("PATH", "")
    return env


def compile_cpp(cxx: str, src: Path, out: Path, include_dirs: list[Path]):
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = [cxx, "-std=c++17", "-O2"]
    for inc in include_dirs:
        cmd.extend(["-I", str(inc)])
    if IS_WIN:
        cmd.extend(["-static", "-Wl,--stack,67108864"])
    cmd.extend([str(src), "-o", str(out)])

    print(f"[BUILD] {src.name} -> {out.name}")
    r = subprocess.run(cmd, env=compiler_env(cxx), capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        raise RuntimeError(f"编译失败 {src}:\n{r.stderr or r.stdout}")


def install_player_bots(archive: Path, out_dir: Path):
    use_prebuilt = sys.platform == "linux" and platform.machine().lower() in ("x86_64", "amd64")
    if not IS_WIN and sys.platform != "linux":
        raise ValueError("此安装入口支持 Linux 和 Windows")

    with zipfile.ZipFile(archive) as bundle:
        manifest = json.loads(bundle.read("release-hashes.json"))
        s2 = manifest.get("format") == "s2-player-sources-v1"
        if s2:
            use_prebuilt = False
            sources = ("player_bots.cpp", "astra_core.inc", "cat_core.inc", "human_move.inc",
                       "s2_modes.inc", "individual.inc")
        else:
            sources = PLAYER_BOT_SOURCES
        members = ([f"bin/{name}" for name in PLAYER_BOT_NAMES] if use_prebuilt else
                   [f"src/{name}" for name in sources])
        hashes = {**manifest["unchanged_files"], **manifest["source_and_program_sha256"]}
        contents = {}
        for member in members:
            data = bundle.read(member)
            if hashlib.sha256(data).hexdigest() != hashes.get(member):
                raise ValueError(f"压缩包 SHA-256 校验失败: {member}")
            contents[member] = data

    install_dir = out_dir / "player-bots"
    install_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".build-", dir=install_dir) as temp:
        staging = Path(temp).resolve()
        if staging.parent != install_dir.resolve():
            raise RuntimeError(f"临时构建目录不在安装目录内: {staging}")

        for member, data in contents.items():
            (staging / Path(member).name).write_bytes(data)
        if not use_prebuilt:
            cxx = find_compiler()
            env = compiler_env(cxx)
            includes = ["-I", str(Path(__file__).resolve().parent / "dev")] if s2 else []
            core = staging / "core.o"
            subprocess.run(
                [cxx, "-std=c++20", "-O2", "-DNDEBUG", *includes, "-c", str(staging / "player_bots.cpp"), "-o", str(core)],
                env=env, check=True,
            )
            entry = staging / "entry.cpp"
            flags = ["-s"] if s2 and not IS_WIN else ["-static", "-s"]
            if IS_WIN:
                flags.append("-Wl,--stack,67108864")
            # 与压缩包中的 build.sh 一致，每个程序用编译期编号固定角色。
            for profile, name in enumerate(PLAYER_BOT_NAMES):
                entry.write_text(
                    f'extern const int online_profile={profile};\nextern const char online_preset[]="";\n'
                    'extern const bool online_trace=false;\n',
                    encoding="utf-8",
                )
                subprocess.run(
                    [cxx, *flags, str(core), str(entry), "-o", str(staging / f"{name}{EXE_SUFFIX}")],
                    env=env, check=True,
                )

        for name in PLAYER_BOT_NAMES:
            filename = f"{name}{EXE_SUFFIX}"
            program = staging / filename
            if not IS_WIN:
                program.chmod(0o755)
            program.replace(install_dir / filename)
    print(f"[OK] 已安装 {', '.join(PLAYER_BOT_NAMES)} -> {install_dir}")


def main():
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description="HexArena 原生服务器引擎与陪练编译工具")
    ap.add_argument("--root", default=str(here), help="原项目根目录（含 dev/、sparring/、bots_solo/）")
    ap.add_argument("--out", default=str(here / "bin"), help="输出目录（默认 ./bin）")
    ap.add_argument("--engine-only", action="store_true", help="仅编译 server_engine")
    ap.add_argument("--sparring-only", action="store_true", help="跳过 bots_solo 仅编引擎+sparring")
    ap.add_argument("--only-new", action="store_true", help="目标二进制已存在时跳过")
    ap.add_argument("--player-bots-zip", type=Path, help="从交付 ZIP 安装官方玩家 Bot")
    args = ap.parse_args()

    out_dir = Path(args.out).resolve()
    if args.player_bots_zip:
        try:
            install_player_bots(args.player_bots_zip, out_dir)
        except (OSError, KeyError, ValueError, zipfile.BadZipFile, subprocess.CalledProcessError) as exc:
            ap.exit(1, f"[ERROR] 玩家 Bot 安装失败: {exc}\n")
        return

    cxx = find_compiler()
    print(f"[CXX] {cxx}")
    root = Path(args.root).resolve()
    bots_dir = out_dir / "bots"
    dev_dir = here / "dev"
    if not (dev_dir / "hexarena.hpp").is_file():
        dev_dir = root / "dev"

    engine_bin = out_dir / f"server_engine{EXE_SUFFIX}"
    if not (args.only_new and engine_bin.is_file()):
        compile_cpp(cxx, here / "server_engine.cpp", engine_bin, [dev_dir])
    else:
        print(f"[SKIP] {engine_bin}")

    if args.engine_only:
        return

    manifest = []
    sparring_dir = root / "sparring"
    for bot_id, label in SPARRING_ORDER:
        src = sparring_dir / f"{bot_id}.cpp"
        if not src.is_file():
            continue
        out_bin = bots_dir / f"{bot_id}{EXE_SUFFIX}"
        if not (args.only_new and out_bin.is_file()):
            compile_cpp(cxx, src, out_bin, [dev_dir, sparring_dir])
        manifest.append({"id": bot_id, "name": label, "tier": "sparring", "binary": out_bin.name})

    if not args.sparring_only:
        solo_dir = root / "bots_solo"
        if solo_dir.is_dir():
            for src in sorted(solo_dir.glob("*.cpp")):
                stem = src.stem
                bot_id = sanitize_id(stem)
                name = SOLO_DEFAULT_NAMES.get(stem, stem)
                out_bin = bots_dir / f"{bot_id}{EXE_SUFFIX}"
                if not (args.only_new and out_bin.is_file()):
                    compile_cpp(cxx, src, out_bin, [dev_dir, solo_dir])
                manifest.append({"id": bot_id, "name": name, "tier": "solo", "binary": out_bin.name})

    manifest_path = out_dir / "native_manifest.json"
    manifest_path.write_text(json.dumps({"bots": manifest}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[OK] 完成！引擎={engine_bin}，共编译/收录 {len(manifest)} 个原生 Bot -> {manifest_path}")


if __name__ == "__main__":
    main()
