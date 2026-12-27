"""Package private tournament inputs locally and build the public v3.4 roster."""
import argparse
import json
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import build_native as native
import build_wasm as wasm

HERE = Path(__file__).resolve().parent
WEB = HERE / "docs/wasm"

# S1 finals and the separate v3.11 guest benchmark inform broad starting bands.
# Team names cover every seat, including the baseline playing for 龙.
S1_BANDS = {
    1900: ("日冕", "月蚀"),
    1800: ("6.2-Astra", "Hydrogen", "6.2-Sol", "Neon", "6.1-Terra", "磐锋", "Aegis"),
    1700: ("strong_balanced", "strong_melee", "strong_ranged", "strong_sniper"),
    1500: ("Carbon", "Opus-5.5", "Step-5", "GLM-5.3", "河隼", "Atlas", "Nova",
           "mid_balanced", "mid_extreme_top"),
    1400: ("baseline",),
    1200: ("Deepseek", "Qwen-4-Max", "豆包", "龙", "rookie"),
}


def seed_classic(bots):
    seeds = {name: elo for elo, names in S1_BANDS.items() for name in names}
    for bot in bots:
        key = bot["id"] if bot["tier"] == "sparring" else bot.get("team", bot["name"])
        bot.update(modes=["classic"], initialElo=seeds[key])


def package(root, dest):
    challenge = root / "Astra-Challenge"
    tournament = root / "host/team_run"
    dest.mkdir(parents=True, exist_ok=True)
    bots = []

    def add(src, bid, name, tier, team=None):
        shutil.copyfile(src, dest / (bid + ".cpp"))
        item = dict(id=bid, name=name, tier=tier, module=f"./wasm/bots/{bid}.js")
        if team:
            item.update(team=team, seat=sum(b.get("team") == team for b in bots))
        bots.append(item)

    shutil.copyfile(root / "sparring/tactics.hpp", dest / "tactics.hpp")
    for bid, label in native.SPARRING_ORDER:
        add(root / f"sparring/{bid}.cpp", bid, label, "sparring")
    for name in native.SOLO_DEFAULT_NAMES:
        add(challenge / f"new-solo/adapted/{name}.cpp", native.sanitize_id(name), name, "solo")

    players = ["", "6.1-Terra", "Deepseek", "Hydrogen", "GLM-5.3", "Qwen-4-Max",
               "Neon", "6.2-Sol", "Step-5", "豆包"]
    teams = json.loads((tournament / "teams_locked.json").read_text(encoding="utf8"))["teams"]
    keys = {"磐锋":"panfeng", "Aegis":"aegis", "河隼":"hesun", "Atlas":"atlas", "Nova":"nova", "龙":"dragon"}
    for team, key in keys.items():
        record = next(t for t in teams if t["name"] == team)
        for i, pid in enumerate(record["members"]):
            if pid == "baseline":
                src, name = root / "sparring/baseline.cpp", pid
            else:
                src = tournament / "snapshots/second_half" / pid / record["programs"][pid]
                name = players[int(pid)]
            add(src, f"team_{key}_{i}", f"{team}·{name}", "team", team)
    for key, team, members, files in [
        ("corona", "日冕", "曜灼芒", ["corona"] * 3),
        ("eclipse", "月蚀", "望弦晦", ["eclipse_wang","eclipse_xian","eclipse_hui"]),
    ]:
        for i, (name, file) in enumerate(zip(members, files)):
            add(challenge / f"6.3-v3/{file}_v311.cpp", f"{key}_{i}", f"{team}·{name}", "guest", team)
    seed_classic(bots)
    (dest / "roster.json").write_text(json.dumps(bots, ensure_ascii=False, indent=2), encoding="utf8")
    # Never include unrelated files left in a working directory in the private archive.
    from zipfile import ZipFile, ZIP_DEFLATED
    with ZipFile(str(dest) + ".zip", "w", ZIP_DEFLATED) as archive:
        for file in ["roster.json", "tactics.hpp", *(b["id"] + ".cpp" for b in bots)]:
            archive.write(dest / file, file)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--package", type=Path, help="Original tournament root (private)")
    ap.add_argument("--sources", type=Path, default=HERE / "bin/v34-private")
    ap.add_argument("--target", choices=["native","wasm","both"], default="native")
    ap.add_argument("--jobs", type=int, default=1)
    ap.add_argument("--manifest-only", action="store_true", help="Refresh existing S1 ratings without recompiling")
    ap.add_argument("--out", type=Path, default=HERE / "bin")
    args = ap.parse_args()
    src = args.sources.resolve()
    if args.package:
        package(args.package.resolve(), src)
    bots = json.loads((src / "roster.json").read_text(encoding="utf8"))
    if len(bots) != 44 or len({b["id"] for b in bots}) != 44:
        raise ValueError("Incomplete v3.4 roster")
    seed_classic(bots)
    if args.target == "native" and not args.manifest_only:
        published = json.loads((WEB / "bots_manifest.json").read_text(encoding="utf8"))["bots"]
        if bots != [b for b in published if b.get("modes", ["classic"]) == ["classic"]]:
            raise ValueError("Private roster does not match the published Wasm roster")
    for target in ("wasm","native"):
        if args.target not in (target,"both"):
            continue
        web = target == "wasm"
        out = WEB if web else args.out.resolve()
        manifest = out / ("bots_manifest.json" if web else "native_manifest.json")
        if args.manifest_only:
            current = json.loads(manifest.read_text(encoding="utf8"))["bots"]
            by_id = {b["id"]: b for b in current}
            for b in bots:
                by_id[b["id"]].update(initialElo=b["initialElo"], modes=b["modes"])
            wasm.upsert_manifest(manifest, current, False)
            continue
        compiler = wasm.find_emxx() if web else native.find_compiler()

        def build(bot):
            bid = bot["id"]
            cpp = src / (bid + ".cpp")
            if web:
                with tempfile.TemporaryDirectory() as tmp:
                    wasm.build_bot(compiler, HERE, cpp, out / "bots", bid, False, Path(tmp))
            else:
                bot["binary"] = bid + native.EXE_SUFFIX
                native.compile_cpp(compiler, cpp, out / "bots" / bot["binary"], [HERE / "dev"])

        with ThreadPoolExecutor(args.jobs) as pool:
            list(pool.map(build, bots))
        if web:
            wasm.build_engine(compiler, HERE, HERE / "engine_wasm.cpp", out)
        else:
            native.compile_cpp(compiler, HERE / "server_engine.cpp", out / ("server_engine" + native.EXE_SUFFIX), [HERE / "dev"])
        wasm.upsert_manifest(manifest, bots, True)


if __name__ == "__main__":
    main()
