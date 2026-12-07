#!/usr/bin/env python3
"""HexArena 3v3 · 本地原生快速评测工具（零服务器负载 / 无需 emsdk）

用法：
    python local_bench.py my_bot.cpp
    python local_bench.py my_bot.cpp --games 6 --steps 3000
    python local_bench.py my_bot.cpp --server https://api.yourdomain.com
"""
import argparse
import json
import math
import os
import platform
import shutil
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

IS_WIN = platform.system().lower().startswith("win")
EXE_SUFFIX = ".exe" if IS_WIN else ""

DEFAULT_ANCHORS = [
    {"id": "rookie", "name": "rookie", "elo": 1200.0, "rd": 110.0},
    {"id": "baseline", "name": "baseline", "elo": 1400.0, "rd": 110.0},
    {"id": "mid_balanced", "name": "mid_balanced", "elo": 1500.0, "rd": 110.0},
    {"id": "mid_extreme_top", "name": "mid_extreme_top", "elo": 1540.0, "rd": 110.0},
    {"id": "strong_balanced", "name": "strong_balanced", "elo": 1650.0, "rd": 110.0},
    {"id": "strong_sniper", "name": "strong_sniper", "elo": 1680.0, "rd": 110.0},
    {"id": "Deepseek", "name": "Deepseek", "elo": 1730.0, "rd": 120.0},
    {"id": "6_2-Sol", "name": "6.2-Sol", "elo": 1790.0, "rd": 120.0},
    {"id": "Neon", "name": "Neon", "elo": 1850.0, "rd": 120.0},
]

GLICKO_SCALE = 173.7178
TAU = 0.5


def glicko_g(phi: float) -> float:
    return 1.0 / math.sqrt(1.0 + 3.0 * phi * phi / (math.pi * math.pi))


def glicko_e(mu: float, mu_j: float, phi_j: float) -> float:
    return 1.0 / (1.0 + math.exp(-glicko_g(phi_j) * (mu - mu_j)))


def update_glicko2(elo: float, rd: float, vol: float, opp_elo: float, opp_rd: float, score: float):
    mu = (elo - 1500.0) / GLICKO_SCALE
    phi = max(30.0, rd) / GLICKO_SCALE
    mu_j = (opp_elo - 1500.0) / GLICKO_SCALE
    phi_j = max(30.0, opp_rd) / GLICKO_SCALE
    gp = glicko_g(phi_j)
    ev = glicko_e(mu, mu_j, phi_j)
    v = 1.0 / max(1e-9, gp * gp * ev * (1.0 - ev))
    delta = v * gp * (score - ev)

    a = math.log(vol * vol)

    def f(x: float) -> float:
        ex = math.exp(x)
        return (ex * (delta * delta - phi * phi - v - ex)) / (2.0 * (phi * phi + v + ex) ** 2) - (x - a) / (TAU * TAU)

    A = a
    if delta * delta > phi * phi + v:
        B = math.log(delta * delta - phi * phi - v)
    else:
        k = 1
        while f(a - k * TAU) < 0 and k < 50:
            k += 1
        B = a - k * TAU

    fA, fB = f(A), f(B)
    for _ in range(60):
        if abs(B - A) <= 1e-6:
            break
        C = A + (A - B) * fA / (fB - fA)
        fC = f(C)
        if fC * fB <= 0:
            A, fA = B, fB
        else:
            fA /= 2.0
        B, fB = C, fC

    sigma_p = math.exp(A / 2.0)
    phi_star = math.hypot(phi, sigma_p)
    phi_p = 1.0 / math.sqrt(1.0 / (phi_star * phi_star) + 1.0 / v)
    mu_p = mu + phi_p * phi_p * gp * (score - ev)
    return (
        round(mu_p * GLICKO_SCALE + 1500.0, 1),
        round(max(35.0, min(350.0, phi_p * GLICKO_SCALE)), 1),
        sigma_p,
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
    raise SystemExit("找不到 g++ 或 clang++，无法本地编译。")


def run_native_match(engine_bin: Path, bot_a: Path, bot_b: Path, seed: int, steps: int):
    eng = subprocess.Popen(
        [str(engine_bin)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        bufsize=1,
    )

    def req(obj):
        eng.stdin.write(json.dumps(obj) + "\n")
        eng.stdin.flush()
        line = eng.stdout.readline()
        if not line:
            raise RuntimeError("权威引擎意外退出")
        return json.loads(line)

    bots = []
    try:
        req({"cmd": "create", "seed": str(seed), "steps": steps, "humanMask": 0, "names": ["A1", "A2", "A3", "B1", "B2", "B3"]})
        for s in range(6):
            p = subprocess.Popen(
                [str(bot_a if s < 3 else bot_b)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                encoding="utf-8",
                bufsize=1,
            )
            bots.append(p)
            hdr = req({"cmd": "init_header", "slot": s})["text"]
            p.stdin.write(hdr)
            p.stdin.flush()

        for s in range(6):
            ln = bots[s].stdout.readline().strip()
            if ln:
                req({"cmd": "set_init_loadout", "slot": s, "line": ln})
        for s in range(6):
            bots[s].stdin.write(req({"cmd": "draft_loadouts", "slot": s})["text"])
            bots[s].stdin.flush()
        for s in range(6):
            ln = bots[s].stdout.readline().strip() or "0"
            req({"cmd": "set_draft_msg", "slot": s, "line": ln})
        for s in range(6):
            bots[s].stdin.write(req({"cmd": "draft_msgs", "slot": s})["text"])
            bots[s].stdin.flush()
        for s in range(6):
            ln = bots[s].stdout.readline().strip()
            if ln:
                req({"cmd": "set_req_loadout", "slot": s, "line": ln})
        req({"cmd": "finalize_draft"})
        for s in range(6):
            bots[s].stdin.write(req({"cmd": "final_loadouts", "slot": s})["text"])
            bots[s].stdin.flush()

        score_a = 0
        score_b = 0
        for _ in range(steps):
            obs = req({"cmd": "bot_obs", "slots": [0, 1, 2, 3, 4, 5]})["obs"]
            acts = {}
            for s in range(6):
                bots[s].stdin.write(obs[str(s)])
                bots[s].stdin.flush()
                acts[str(s)] = bots[s].stdout.readline().strip() or "0 0 0 0 0"
            fr = req({"cmd": "step", "botActions": acts, "humanInputs": {}})
            score_a = fr["scoreA"]
            score_b = fr["scoreB"]
            if fr["over"]:
                break
        return score_a, score_b
    finally:
        for p in bots:
            try:
                p.kill()
            except Exception:
                pass
        try:
            eng.stdin.write('{"cmd":"quit"}\n')
            eng.stdin.flush()
            eng.wait(timeout=1)
        except Exception:
            try:
                eng.kill()
            except Exception:
                pass


def fetch_remote_anchors(server_url: str, local_bots_dir: Path):
    try:
        with urllib.request.urlopen(server_url.rstrip("/") + "/api/leaderboard", timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        out = []
        for b in data.get("bots", []):
            if (local_bots_dir / f"{b['id']}{EXE_SUFFIX}").is_file():
                out.append({"id": b["id"], "name": b["name"], "elo": float(b["elo"]), "rd": float(b.get("rd", 110))})
        if out:
            return out
    except Exception as exc:
        print(f"[WARN] 拉取线上锚点失败（改用内置锚点）：{exc}")
    return None


def main():
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description="HexArena 本地快速原生 ELO 评测")
    ap.add_argument("src", help="待评测的 C++ 程序路径 (.cpp)")
    ap.add_argument("--games", type=int, default=6, help="定级局数（默认 6）")
    ap.add_argument("--steps", type=int, default=3000, help="单局刻数（默认 3000）")
    ap.add_argument("--server", help="可选：从线上服务器同步实时锚点 ELO（如 http://127.0.0.1:8787）")
    args = ap.parse_args()

    src = Path(args.src).resolve()
    if not src.is_file():
        raise SystemExit(f"找不到源文件: {src}")

    bin_dir = here / "bin"
    engine_bin = bin_dir / f"server_engine{EXE_SUFFIX}"
    bots_dir = bin_dir / "bots"
    if not engine_bin.is_file():
        raise SystemExit(f"找不到 {engine_bin}，请先运行 python build_native.py --root <原项目>")

    anchors = DEFAULT_ANCHORS
    if args.server:
        remote = fetch_remote_anchors(args.server, bots_dir)
        if remote:
            anchors = remote
    anchors = [a for a in anchors if (bots_dir / f"{a['id']}{EXE_SUFFIX}").is_file()]
    if not anchors:
        raise SystemExit(f"{bots_dir} 中没有可用的内置陪练二进制，请先运行 build_native.py")

    cxx = find_compiler()
    with tempfile.TemporaryDirectory(prefix="hex_bench_") as td:
        out_bin = Path(td) / f"user_bot{EXE_SUFFIX}"
        cmd = [cxx, "-std=c++17", "-O2", "-I", str(here / "dev")]
        if IS_WIN:
            cmd.extend(["-static", "-Wl,--stack,67108864"])
        cmd.extend([str(src), "-o", str(out_bin)])
        print(f"[BUILD] 编译 {src.name} ...")
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode != 0:
            raise SystemExit(f"编译失败:\n{r.stderr or r.stdout}")

        elo, rd, vol = 1500.0, 350.0, 0.06
        played = set()
        t0 = time.perf_counter()
        print(f"[BENCH] 开始本地 {args.games} 局快速定位（steps={args.steps}）...")

        for g in range(args.games):
            pool = [a for a in anchors if a["id"] not in played] or anchors
            opp = min(pool, key=lambda a: abs(a["elo"] - elo))
            played.add(opp["id"])
            opp_bin = bots_dir / f"{opp['id']}{EXE_SUFFIX}"

            as_blue = (g % 2 == 0)
            seed = ((int(time.time() * 1000) ^ (g * 9973)) & 0x7FFFFFFF) or (g + 1)
            sa, sb = run_native_match(
                engine_bin,
                out_bin if as_blue else opp_bin,
                opp_bin if as_blue else out_bin,
                seed,
                args.steps,
            )
            u_s = sa if as_blue else sb
            o_s = sb if as_blue else sa
            score = 1.0 if u_s > o_s else (0.0 if u_s < o_s else 0.5)
            elo, rd, vol = update_glicko2(elo, rd, vol, opp["elo"], opp["rd"], score)
            res_lbl = "胜" if score == 1.0 else ("负" if score == 0.0 else "平")
            side_lbl = "蓝" if as_blue else "红"
            print(f"  第 {g+1}/{args.games} 局 [{side_lbl}] vs {opp['name']}({opp['elo']:.0f}) -> {u_s}:{o_s} ({res_lbl}) | 估值 ELO {elo:.0f} (±{rd:.0f})")

        dt = time.perf_counter() - t0
        print(f"\n[RESULT] {src.name} 本地定位估值: ELO {elo:.0f} (±{rd:.0f})，耗时 {dt:.1f}s")


if __name__ == "__main__":
    main()
