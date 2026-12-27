#!/usr/bin/env python3
"""Build S2 sparring (shared parameterized WASM + native) and 12 second_half contestants."""
import argparse
import hashlib
import json
import re
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import build_native as native
import build_wasm as wasm

HERE = Path(__file__).resolve().parent
S2_SRC = HERE / "bin" / "s2-sources"
GEN_DIR = S2_SRC / "generated"
WASM_OUT = HERE / "docs" / "wasm"
NATIVE_OUT = HERE / "bin"

CROWN_SPARRING = [
    ("s2c_rookie_follow", "rookie_follow (入门陪练)", 0, "rookie_follow.cpp"),
    ("s2c_baseline_basic", "baseline_basic (平衡基准)", 1, "baseline_basic.cpp"),
    ("s2c_mid_mixed", "mid_mixed (中档混编)", 2, "mid_mixed.cpp"),
    ("s2c_mid_melee", "mid_melee (中档近战)", 3, "mid_melee.cpp"),
    ("s2c_strong_melee", "strong_melee (强档近战)", 4, "strong_melee.cpp"),
    ("s2c_strong_sniper", "strong_sniper (强档狙击)", 5, "strong_sniper.cpp"),
    ("s2c_strong_energy", "strong_energy (强档能量)", 6, "strong_energy.cpp"),
    ("s2c_strong_control", "strong_control (强档控制)", 7, "strong_control.cpp"),
]

# (id, label, profile_idx_or_None, src_name, overrides)
PAYLOAD_SPARRING = [
    ("s2p_rookie_follow", "rookie_follow (入门跟车)", 0, "rookie_follow.cpp", dict(style=0, roster=0, defstyle=0, defroster=0, opening=1, assault=0, pierce=0, mid=0, bal=0)),
    ("s2p_baseline_stock", "baseline_stock (平衡基准)", None, "baseline_stock.cpp", None),
    ("s2p_mid_balanced", "mid_balanced (中档均衡)", 1, "mid_balanced.cpp", dict(style=2, roster=1, defstyle=2, defroster=1, opening=2, assault=0, pierce=0, mid=1, bal=0)),
    ("s2p_mid_energy", "mid_energy (中档双能)", 2, "mid_energy.cpp", dict(style=3, roster=3, defstyle=3, defroster=3, opening=7, assault=4, pierce=0, mid=0, bal=0)),
    ("s2p_strong_balanced", "strong_balanced (强档均衡)", 3, "strong_balanced.cpp", dict(style=4, roster=28, defstyle=4, defroster=28, opening=4, assault=6, pierce=0, mid=0, bal=1)),
    ("s2p_strong_melee", "strong_melee (强档三刀)", 4, "strong_melee.cpp", dict(style=5, roster=29, defstyle=5, defroster=29, opening=4, assault=4, pierce=0, mid=0, bal=0)),
    ("s2p_strong_ranged", "strong_ranged (强档远程)", 5, "strong_ranged.cpp", dict(style=6, roster=30, defstyle=6, defroster=30, opening=9, assault=3, pierce=0, mid=0, bal=0)),
    ("s2p_strong_sniper", "strong_sniper (强档狙击)", 6, "strong_sniper.cpp", dict(style=7, roster=31, defstyle=7, defroster=31, opening=3, assault=4, pierce=1, mid=0, bal=0)),
]


# Manual S2 starting bands. Solo top five, next two and remaining five
# have the same membership in both events. Team Crown is rated separately.
SOLO_INITIAL_ELO = {
    1800: ("1", "2", "3", "4", "5"),
    1500: ("6", "8"),
    1200: ("7", "9", "10", "11", "12"),
}
TEAM_INITIAL_ELO = {
    1800: ("Team1", "Team2"),
    1500: ("Team3", "Team4", "Team5"),
    1200: ("Team6",),
}
SPARRING_INITIAL_ELO = {
    "s2p_rookie_follow": 1200,
    "s2p_baseline_stock": 1400,
    "s2p_mid_balanced": 1500,
    "s2p_mid_energy": 1500,
    "s2p_strong_balanced": 1700,
    "s2p_strong_melee": 1700,
    "s2p_strong_ranged": 1700,
    "s2p_strong_sniper": 1700,
    "s2c_rookie_follow": 1200,
    "s2c_baseline_basic": 1400,
    "s2c_mid_mixed": 1500,
    "s2c_mid_melee": 1500,
    "s2c_strong_control": 1700,
    "s2c_strong_melee": 1700,
    "s2c_strong_energy": 1700,
    "s2c_strong_sniper": 1700,
}


def generate_shared_sparring():
    GEN_DIR.mkdir(parents=True, exist_ok=True)

    # 1) Parameterized Crown sparring (profiles 0..7)
    crown_base = (S2_SRC / "sparring" / "crown" / "baseline_basic.cpp").read_text("utf-8")
    crown_base = re.sub(r"^#define CROWN_PROFILE\s+\d+", "static int g_crown_profile = 1;\n#define CROWN_PROFILE g_crown_profile", crown_base, count=1, flags=re.M)
    crown_base = crown_base.replace("if constexpr(CROWN_PROFILE", "if (CROWN_PROFILE")
    crown_base = crown_base.replace("if constexpr (CROWN_PROFILE", "if (CROWN_PROFILE")
    crown_main_old = "int main(){"
    crown_main_new = """int main(int argc, char** argv){
 for(int i=1;i<argc;++i){
  std::string a=argv[i];
  if(a.rfind("--profile=",0)==0) g_crown_profile=std::atoi(a.c_str()+10);
 }"""
    if crown_main_old not in crown_base:
        raise RuntimeError("Cannot find int main(){ in crown sparring")
    crown_base = crown_base.replace(crown_main_old, crown_main_new, 1)
    crown_out = GEN_DIR / "s2_sparring_crown.cpp"
    crown_out.write_text(crown_base, encoding="utf-8")

    # 2) Parameterized Payload sparring (profiles 0..6, excluding baseline_stock)
    pay_base = (S2_SRC / "sparring" / "payload" / "mid_balanced.cpp").read_text("utf-8")
    header_inject = """static int g_pay_style = 2;
static int g_pay_roster = 1;
static int g_pay_defstyle = 2;
static int g_pay_defroster = 1;
static int g_pay_opening = 2;
static int g_pay_assault = 0;
static int g_pay_pierce = 0;
static int g_pay_mid = 1;
static int g_pay_bal = 0;
"""
    replacements = [
        ("#define PAYLOAD_STYLE 2", header_inject + "#define PAYLOAD_STYLE g_pay_style"),
        ("#define PAYLOAD_ROSTER 1", "#define PAYLOAD_ROSTER g_pay_roster"),
        ("#define PAYLOAD_DEF_STYLE 2", "#define PAYLOAD_DEF_STYLE g_pay_defstyle"),
        ("#define PAYLOAD_DEF_ROSTER 1", "#define PAYLOAD_DEF_ROSTER g_pay_defroster"),
        ("#define PAYLOAD_OPENING_PLAN 2", "#define PAYLOAD_OPENING_PLAN g_pay_opening"),
        ("#define PAYLOAD_ASSAULT_PLAN 0", "#define PAYLOAD_ASSAULT_PLAN g_pay_assault"),
        ("#define PAYLOAD_PIERCE_POLISH 0", "#define PAYLOAD_PIERCE_POLISH g_pay_pierce"),
        ("#define PAYLOAD_MID_TUNE 1", "#define PAYLOAD_MID_TUNE g_pay_mid"),
        ("#define PAYLOAD_BALANCED_BP 0", "#define PAYLOAD_BALANCED_BP g_pay_bal"),
    ]
    for old, new in replacements:
        if old not in pay_base:
            raise RuntimeError(f"Cannot find {old} in payload sparring")
        pay_base = pay_base.replace(old, new, 1)

    profile_switch = """
 int _prof = 1;
 for(int _i=1;_i<argc;++_i){
  std::string _a=argv[_i];
  if(_a.rfind("--profile=",0)==0) _prof=std::atoi(_a.c_str()+10);
 }
 static const int _P[7][9]={
  {0,0,0,0,1,0,0,0,0},
  {2,1,2,1,2,0,0,1,0},
  {3,3,3,3,7,4,0,0,0},
  {4,28,4,28,4,6,0,0,1},
  {5,29,5,29,4,4,0,0,0},
  {6,30,6,30,9,3,0,0,0},
  {7,31,7,31,3,4,1,0,0},
 };
 if(_prof>=0&&_prof<7){
  g_pay_style=_P[_prof][0]; g_pay_roster=_P[_prof][1]; g_pay_defstyle=_P[_prof][2];
  g_pay_defroster=_P[_prof][3]; g_pay_opening=_P[_prof][4]; g_pay_assault=_P[_prof][5];
  g_pay_pierce=_P[_prof][6]; g_pay_mid=_P[_prof][7]; g_pay_bal=_P[_prof][8];
 }
 Reader r;"""
    if " Reader r;" not in pay_base:
        raise RuntimeError("Cannot find Reader r; in payload sparring")
    pay_base = pay_base.replace(" Reader r;", profile_switch, 1)
    pay_out = GEN_DIR / "s2_sparring_payload.cpp"
    pay_out.write_text(pay_base, encoding="utf-8")

    return crown_out, pay_out


def collect_s2_entries():
    crown_shared, pay_shared = generate_shared_sparring()
    roster = json.loads((S2_SRC / "model_roster.json").read_text("utf-8-sig"))
    teams_locked = json.loads((S2_SRC / "teams_locked.json").read_text("utf-8-sig"))

    # Display name polish
    short_names = {
        "8": "Deepseek v4.1",
    }
    def pname(pid):
        return short_names.get(pid, roster[pid])

    entries = []
    wasm_targets = {}   # module_id -> cpp_path
    native_targets = {} # bin_id -> cpp_path

    # Shared sparring modules
    wasm_targets["s2_sparring_crown"] = crown_shared
    wasm_targets["s2_sparring_payload"] = pay_shared
    wasm_targets["s2p_baseline_stock"] = S2_SRC / "sparring" / "payload" / "baseline_stock.cpp"

    for bid, label, prof, fname in CROWN_SPARRING:
        cpp = S2_SRC / "sparring" / "crown" / fname
        native_targets[bid] = cpp
        entries.append({
            "id": bid,
            "name": label,
            "tier": "sparring",
            "modes": ["crown"],
            "module": "./wasm/bots/s2_sparring_crown.js",
            "args": [f"--profile={prof}"],
            "binary": bid + native.EXE_SUFFIX,
        })

    for bid, label, prof, fname, _ in PAYLOAD_SPARRING:
        cpp = S2_SRC / "sparring" / "payload" / fname
        native_targets[bid] = cpp
        item = {
            "id": bid,
            "name": label,
            "tier": "sparring",
            "modes": ["payload"],
            "module": "./wasm/bots/s2p_baseline_stock.js" if prof is None else "./wasm/bots/s2_sparring_payload.js",
            "binary": bid + native.EXE_SUFFIX,
        }
        if prof is not None:
            item["args"] = [f"--profile={prof}"]
        entries.append(item)

    # Deduplicate contestant WASM & native binaries by source SHA-256
    hash_to_mod = {}
    hash_to_bin = {}
    submitted_pids = []

    for pid in sorted(roster, key=int):
        tj_path = S2_SRC / "second_half" / pid / "submission" / "teams.json"
        if not tj_path.is_file():
            continue
        submitted_pids.append(pid)
        tj = json.loads(tj_path.read_text("utf-8-sig"))

        def register_src(cpp_path: Path, preferred_id: str):
            digest = hashlib.sha256(cpp_path.read_bytes()).hexdigest()
            if digest not in hash_to_mod:
                hash_to_mod[digest] = preferred_id
                wasm_targets[preferred_id] = cpp_path
            if digest not in hash_to_bin:
                hash_to_bin[digest] = preferred_id
                native_targets[preferred_id] = cpp_path
            return hash_to_mod[digest], hash_to_bin[digest]

        # Payload solo
        p_cpp = S2_SRC / "second_half" / pid / tj["payload"]["program"]
        if p_cpp.is_file():
            bid = f"s2p_p{pid}"
            mod_id, bin_id = register_src(p_cpp, bid)
            entries.append({
                "id": bid,
                "name": pname(pid),
                "tier": "solo",
                "modes": ["payload"],
                "module": f"./wasm/bots/{mod_id}.js",
                "binary": bin_id + native.EXE_SUFFIX,
            })

        # Crown solo
        c_cpp = S2_SRC / "second_half" / pid / tj["crown"]["program"]
        if c_cpp.is_file():
            bid = f"s2c_p{pid}"
            mod_id, bin_id = register_src(c_cpp, bid)
            entries.append({
                "id": bid,
                "name": pname(pid),
                "tier": "solo",
                "modes": ["crown"],
                "module": f"./wasm/bots/{mod_id}.js",
                "binary": bin_id + native.EXE_SUFFIX,
            })

    # Crown teams (only teams where both members submitted second_half)
    submitted_set = set(submitted_pids)
    for tinfo in teams_locked.get("teams", []):
        members = tinfo.get("members", [])
        if len(members) != 2 or not all(m in submitted_set for m in members):
            continue
        tname = tinfo["name"]
        tkey = tname.lower()
        for seat, pid in enumerate(members):
            tj = json.loads((S2_SRC / "second_half" / pid / "submission" / "teams.json").read_text("utf-8-sig"))
            tc_cpp = S2_SRC / "second_half" / pid / tj["team_crown"]["program"]
            if not tc_cpp.is_file():
                continue
            bid = f"s2c_{tkey}_{seat}"
            digest = hashlib.sha256(tc_cpp.read_bytes()).hexdigest()
            if digest not in hash_to_mod:
                hash_to_mod[digest] = bid
                wasm_targets[bid] = tc_cpp
            if digest not in hash_to_bin:
                hash_to_bin[digest] = bid
                native_targets[bid] = tc_cpp
            entries.append({
                "id": bid,
                "name": f"{tname}·{pname(pid)}",
                "tier": "team",
                "modes": ["crown"],
                "team": tname,
                "seat": seat,
                "module": f"./wasm/bots/{hash_to_mod[digest]}.js",
                "binary": hash_to_bin[digest] + native.EXE_SUFFIX,
            })

    if len(submitted_pids) != 12 or len(entries) != 52:
        raise RuntimeError("Incomplete S2 roster: expected 12 players, 6 pairs and 16 sparring bots")
    seeds = dict(SPARRING_INITIAL_ELO)
    for elo, players in SOLO_INITIAL_ELO.items():
        for pid in players:
            seeds[f"s2p_p{pid}"] = seeds[f"s2c_p{pid}"] = elo
    for elo, teams in TEAM_INITIAL_ELO.items():
        for team in teams:
            seeds[team] = elo
    for entry in entries:
        entry["initialElo"] = seeds[entry.get("team", entry["id"])]
    return entries, wasm_targets, native_targets


def merge_manifest(manifest_path: Path, s2_entries: list[dict], is_wasm: bool):
    data = json.loads(manifest_path.read_text("utf-8")) if manifest_path.is_file() else {"bots": []}
    existing = []
    for b in data.get("bots", []):
        if str(b.get("id", "")).startswith(("s2p_", "s2c_")):
            continue
        if not b.get("modes"):
            b["modes"] = ["classic"]
        existing.append(b)
    for e in s2_entries:
        item = dict(e)
        if is_wasm:
            item.pop("binary", None)
        else:
            item.pop("module", None)
            item.pop("args", None)
        existing.append(item)
    manifest_path.write_text(json.dumps({"bots": existing}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[MANIFEST] {manifest_path} -> {len(existing)} bots")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", choices=["native", "wasm", "both"], default="both")
    ap.add_argument("--jobs", type=int, default=4)
    ap.add_argument("--only-new", action="store_true")
    args = ap.parse_args()

    entries, wasm_targets, native_targets = collect_s2_entries()
    print(f"[PLAN] S2 entries={len(entries)}, unique WASM={len(wasm_targets)}, unique native={len(native_targets)}")

    if args.target in ("native", "both"):
        cxx = native.find_compiler()
        def build_n(pair):
            bid, cpp = pair
            out = NATIVE_OUT / "bots" / (bid + native.EXE_SUFFIX)
            if args.only_new and out.is_file():
                return
            native.compile_cpp(cxx, cpp, out, [HERE / "dev", cpp.parent])
        with ThreadPoolExecutor(args.jobs) as pool:
            list(pool.map(build_n, native_targets.items()))
        merge_manifest(NATIVE_OUT / "native_manifest.json", entries, is_wasm=False)

    if args.target in ("wasm", "both"):
        emxx = wasm.find_emxx()
        def build_w(pair):
            mod_id, cpp = pair
            with tempfile.TemporaryDirectory() as tmp:
                wasm.build_bot(emxx, HERE, cpp, WASM_OUT / "bots", mod_id, False, Path(tmp), only_new=args.only_new)
        with ThreadPoolExecutor(args.jobs) as pool:
            list(pool.map(build_w, wasm_targets.items()))
        merge_manifest(WASM_OUT / "bots_manifest.json", entries, is_wasm=True)


if __name__ == "__main__":
    main()
