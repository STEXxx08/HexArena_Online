// engine_wasm.cpp —— HexArena 3v3 浏览器 WebAssembly 规则引擎宿主
//
// 复用 dev/hexarena.hpp 唯一权威规则与 dev/live_host.cpp 交互逻辑，
// 去除 Win32 进程/管道依赖，供前端 Web Worker 同步调用：
//   - 支持 human_slot = 0..5（真人占据任意席位 + 5 AI）
//   - 支持 human_slot = -1（全 6 AI 对战 / 玩家自研程序对抗 AI 队）
//   - 完整保留开局 3 阶段 BP 握手、逐刻 S/P/EV 帧输出、赛后统计与 HEXARENA-REPLAY 1 回放导出
//
// 编译方式：运行配套 build_wasm.py，或手动执行：
//   em++ -std=c++17 -O2 -I dev engine_wasm.cpp -o docs/wasm/hexarena_engine.js \
//     -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createHexArenaEngine \
//     -sALLOW_MEMORY_GROWTH=1 -sENVIRONMENT=worker,web \
//     -sEXPORTED_RUNTIME_METHODS='["UTF8ToString","stringToUTF8","lengthBytesUTF8"]' \
//     -sEXPORTED_FUNCTIONS='["_malloc","_free","_ha_create","_ha_destroy","_ha_set_record_replay","_ha_get_init_header","_ha_set_init_loadout","_ha_get_draft_loadouts","_ha_set_draft_msg","_ha_get_draft_msgs","_ha_set_req_loadout","_ha_finalize_draft","_ha_get_final_loadouts","_ha_get_start_json","_ha_get_bot_obs","_ha_set_bot_action","_ha_step_tick","_ha_get_stats_json","_ha_export_replay","_ha_is_over"]'

#include "maps.hpp"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define HA_API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define HA_API extern "C"
#endif

#include <algorithm>
#include <array>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

using namespace hexarena;

namespace {

int unit_flags(const Unit& u) {
    int fl = 0;
    if (u.stun_t > 0) fl |= 1 << 0;
    if (u.public_windup_t() > 0) fl |= 1 << 1;
    if (u.recovery_t > 0) fl |= 1 << 2;
    if (u.dash_t > 0) fl |= 1 << 3;
    if (u.deflect_t > 0) fl |= 1 << 4;
    if (u.stealth_t > 0) fl |= 1 << 5;
    if (u.invuln_t > 0) fl |= 1 << 6;
    if (u.unstop_t > 0) fl |= 1 << 7;
    if (u.bless_lock_t > 0) fl |= 1 << 8;
    if (u.growth_t > 0) fl |= 1 << 9;
    if (u.phantom_t > 0) fl |= 1 << 10;
    if (Game::effective_speed_cmp(u) > 0) fl |= 1 << 11;
    if (u.overload_t > 0) fl |= 1 << 12;
    if (u.double_ready_t > 0 || u.double_fire_cd > 0 || (u.windup_kind == 3 && u.windup_empowered)) fl |= 1 << 13;
    if (u.empower_blade_t > 0 || (u.windup_kind == 1 && u.windup_empowered)) fl |= 1 << 14;
    if (Game::effective_speed_cmp(u) < 0) fl |= 1 << 15;
    if (u.grievous_t > 0) fl |= 1 << 16;
    return fl;
}

std::string state_line(const Game& g) {
    char b[256];
    int n = std::snprintf(
        b, sizeof b, "S %lld %lld %lld %d %lld %d %lld %d %lld",
        g.t, g.score[0], g.score[1], g.zone_owner, g.zone_prog,
        g.items[0].active ? 1 : 0, g.items[0].timer,
        g.items[1].active ? 1 : 0, g.items[1].timer);
    std::string out(b, size_t(n));
    for (int p = 0; p < 6; ++p) {
        const Unit& u = g.units[p];
        char ub[448];
        int un = std::snprintf(
            ub, sizeof ub,
            " | %lld %lld %lld %lld %lld %lld %lld %d %lld %d %lld %lld %lld %lld %d %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld",
            u.x, u.y, u.dir, u.hp, u.max_hp, u.shield, u.sp, u.alive ? 1 : 0, u.respawn_t,
            unit_flags(u), u.laser_t, u.laser_dir, u.bounty, u.deflect_dir,
            u.public_windup_kind(), u.public_windup_t(), u.recovery_t,
            u.cd_main, u.cd_sub, u.cd_skill, u.cd_move, u.cd_def, u.public_windup_dir(),
            u.kills, u.deaths, u.assists);
        out.append(ub, size_t(un));
    }
    return out;
}

std::string fmt_event(const Event& e) {
    char b[200];
    const char* nm = nullptr;
    switch (e.type) {
        case EV_KILL: nm = "kill"; break;
        case EV_WIPED: nm = "wiped"; break;
        case EV_ITEM: nm = "item"; break;
        case EV_ULT: nm = "ult"; break;
        case EV_TRAP: nm = "trap"; break;
        case EV_SLICE: nm = "slice"; break;
        case EV_HEAL: nm = "heal"; break;
        case EV_PHANTOM: nm = "phantom"; break;
        case EV_DEFLECT: nm = "deflect"; break;
        case EV_SCORE: nm = "score"; break;
        case EV_SKILL: nm = "skill"; break;
        case EV_MOVE_S: nm = "move_s"; break;
        case EV_DEF_S: nm = "def_s"; break;
        case EV_SHOT: nm = "shot"; break;
        case EV_WINDUP: nm = "windup"; break;
        case EV_CRIT: nm = "crit"; break;
        case EV_DAMAGE: nm = "damage"; break;
        case EV_CONTROL: nm = "control"; break;
        default: return "";
    }
    std::snprintf(b, sizeof b, "EV %lld %s %lld %lld %lld %lld", e.t, nm, e.a, e.b, e.c, e.d);
    return b;
}

int abs_to_vis_slot(const Game& g, int viewer_slot, int abs_slot) {
    for (int k = 0; k < 6; ++k) {
        if (g.resolve_vis_slot(viewer_slot, k) == abs_slot) return k;
    }
    return 0;
}

Action world_to_raw_action(const Game& g, int slot, const Action& world_a) {
    Action r = world_a;
    const Unit& u = g.units[slot];
    if (!r.ok) return Action{};
    if (r.kind == ACT_PRIMARY || r.kind == ACT_SECONDARY) {
        const int w = (r.kind == ACT_PRIMARY) ? u.lo.main_w : u.lo.sub_w;
        if (w == WEP_STAFF) {
            r.arg0 = abs_to_vis_slot(g, slot, int(world_a.arg0));
        } else if (u.team == 1) {
            r.arg0 = mirror_mdeg(world_a.arg0);
        }
    } else if (r.kind == ACT_MOVE || r.kind == ACT_MOVE_SKILL) {
        if (u.team == 1) r.arg0 = mirror_mdeg(world_a.arg0);
    } else if (r.kind == ACT_SKILL) {
        if (u.lo.main_w == WEP_STAFF && u.team == 1) r.arg1 = -world_a.arg1;
    } else if (r.kind == ACT_DEF_SKILL) {
        if (u.lo.def_s == DEF_DEFLECT) {
            if (u.team == 1) r.arg0 = mirror_mdeg(world_a.arg0);
        } else if (u.lo.def_s == DEF_SHIELD) {
            r.arg0 = abs_to_vis_slot(g, slot, int(world_a.arg0));
        }
    } else if (r.kind == ACT_ULT) {
        if (u.laser_t > 0 || u.lo.ult_s == ULT_LASER) {
            if (u.team == 1) r.arg0 = mirror_mdeg(world_a.arg0);
        } else {
            r.arg0 = abs_to_vis_slot(g, slot, int(world_a.arg0));
        }
    }
    return r;
}

constexpr i64 BLADE_STEER_DEADZONE_MDEG = 30000; // 刀前摇 30° 死区阈值

// 计算刀前摇转向时的沿刀向正向推进比例（0..1000）：WASD 与新刀向夹角 < 75° 时按余弦投影推进，侧移/后撤则原地转刀
i64 blade_forward_permille(i64 cur_dir, i64 target_aim, int mv_on, i64 mv_dir) {
    if (mv_on == 0) return 0;
    const i64 turn_diff = angle_diff_mdeg(cur_dir, norm_mdeg(target_aim));
    const i64 next_dir = norm_mdeg(cur_dir + iclamp(turn_diff, -30000, 30000));
    const i64 mv_diff = iabs(angle_diff_mdeg(next_dir, norm_mdeg(mv_dir)));
    if (mv_diff >= 75000) return 0;
    return iclamp(tdiv(cos_mdeg(mv_diff), 10), 0, 1000);
}

bool can_human_cast_now(const Game& g, int slot, const Action& raw_a) {
    if (!raw_a.ok || raw_a.kind < ACT_PRIMARY || raw_a.kind > ACT_CANCEL_LASER) return false;
    const Unit& u = g.units[slot];
    if (!u.alive || u.stun_t > 0 || u.dash_t > 0) return false;

    if (raw_a.kind == ACT_CANCEL_LASER) return u.windup_kind == 6;
    if (raw_a.kind == ACT_ULT && (u.laser_t > 0 || u.windup_kind == 6)) return true;
    if (raw_a.kind == ACT_PRIMARY &&
        (u.windup_kind == 1 || u.windup_kind == 3 || (u.lo.main_w == WEP_SNIPER && u.double_fire_cd > 0))) {
        return true;
    }
    if (raw_a.kind == ACT_SECONDARY && (u.windup_kind == 2 || u.windup_kind == 4)) return true;

    if (u.windup_t > 0 || u.recovery_t > 0 || u.laser_t > 0) return false;

    if (raw_a.kind == ACT_PRIMARY) return u.cd_main <= 1 && u.cd_gcd <= 1;
    if (raw_a.kind == ACT_SECONDARY) return u.cd_sub <= 1 && u.cd_gcd <= 1;
    if (raw_a.kind == ACT_SKILL) return u.cd_skill <= 1;
    if (raw_a.kind == ACT_MOVE_SKILL) return u.cd_move <= 1;
    if (raw_a.kind == ACT_DEF_SKILL) return u.cd_def <= 1;
    if (raw_a.kind == ACT_ULT) {
        if (u.sp < g.cfg.sp_max) return false;
        if (u.lo.ult_s == ULT_LASER) return true;
        int tg = g.resolve_vis_slot(slot, raw_a.arg0);
        if (u.lo.ult_s == ULT_DEATH || u.lo.ult_s == ULT_PHANTOM) {
            if (tg < 0 || tg >= 6 || g.units[tg].team == u.team || !g.units[tg].alive || g.units[tg].stealth_t > 0)
                return false;
            const i64 dx = g.units[tg].x - u.x, dy = g.units[tg].y - u.y;
            const i64 maxd = (u.lo.ult_s == ULT_DEATH) ? 80000LL : 60000LL;
            if (dx * dx + dy * dy > maxd * maxd) return false;
            return g.units[tg].ult_target_cd[u.lo.ult_s] <= 1;
        }
        if (u.lo.ult_s == ULT_BLESS) {
            if (tg < 0 || tg >= 6 || g.units[tg].team != u.team || !g.units[tg].alive) tg = slot;
            const i64 dx = g.units[tg].x - u.x, dy = g.units[tg].y - u.y;
            if (dx * dx + dy * dy > 60000LL * 60000LL) tg = slot;
            return g.units[tg].ult_target_cd[ULT_BLESS] <= 1;
        }
    }
    return false;
}

std::vector<std::string> stat_lines_vec(const Game& g) {
    std::vector<std::string> out;
    out.reserve(26);
    for (int p = 0; p < 6; ++p) {
        const Unit& u = g.units[p];
        char sb[384];
        int sn = std::snprintf(
            sb, sizeof sb, "STAT %d %lld %lld %lld %lld %lld %lld %lld %lld",
            p, u.dmg_dealt, u.dmg_taken, u.heal_done, u.stun_dealt_t, u.slow_dealt_t,
            u.kills, u.deaths, u.assists);
        out.emplace_back(sb, size_t(sn));

        std::string ds = "DMG_SRC " + std::to_string(p);
        for (i64 v : u.dmg_by_source) ds += ' ' + std::to_string(v);
        out.push_back(std::move(ds));

        sn = std::snprintf(
            sb, sizeof sb, "HIT_STAT %d %lld %lld %lld %lld %lld %lld",
            p, u.proj_hits, u.proj_deflected, u.proj_wall_hits, u.proj_out_of_range,
            u.skill_whiffs, u.windup_evaded);
        out.emplace_back(sb, size_t(sn));

        sn = std::snprintf(
            sb, sizeof sb,
            "ADV_STAT %d %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld",
            p, u.grievous_heal_blocked, u.slow_weighted_t, u.potential_dmg_evaded, u.zone_hold_t,
            u.zone_suppress_dmg, u.zone_suppress_kills, u.hp_item_picks, u.sp_item_picks,
            u.item_value_gained, u.death_intercept_saved, u.ally_shield_absorbed,
            u.bless_dmg_saved, u.bless_lethal_saves);
        out.emplace_back(sb, size_t(sn));
    }
    for (int tm = 0; tm < 2; ++tm) {
        char tb[160];
        int tn = std::snprintf(
            tb, sizeof tb, "TEAM_STAT %d %lld %lld %lld %lld",
            tm, g.kill_score[tm], g.zone_score[tm], g.hp_item_picks[tm], g.sp_item_picks[tm]);
        out.emplace_back(tb, size_t(tn));
    }
    return out;
}

std::string json_escape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    out.push_back('"');
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') {
            out.push_back('\\');
            out.push_back(char(c));
        } else if (c == '\n') {
            out += "\\n";
        } else if (c == '\r') {
            out += "\\r";
        } else if (c == '\t') {
            out += "\\t";
        } else if (c < 0x20) {
            char b[8];
            std::snprintf(b, sizeof b, "\\u%04x", c);
            out += b;
        } else {
            out.push_back(char(c));
        }
    }
    out.push_back('"');
    return out;
}

std::string json_str_array(const std::vector<std::string>& items) {
    std::string out = "[";
    for (size_t i = 0; i < items.size(); ++i) {
        if (i) out.push_back(',');
        out += json_escape(items[i]);
    }
    out.push_back(']');
    return out;
}

std::vector<std::string> split_pipe(const std::string& s) {
    std::vector<std::string> res;
    std::stringstream ss(s);
    std::string item;
    while (std::getline(ss, item, '|')) res.push_back(item);
    return res;
}

struct MatchSession {
    u64 seed = 1;
    int human_slot = -1; // -1 = 全 AI 对战；0..5 = 真人玩家席位
    std::unique_ptr<Game> game;
    std::array<std::string, 6> names{"A1", "A2", "A3", "B1", "B2", "B3"};
    std::array<Loadout, 6> init_los{};
    std::array<i64, 6> draft_msgs{};
    std::array<Loadout, 6> req_los{};
    std::array<Action, 6> pending_bot_acts{};
    std::vector<std::string> player_lines;
    std::string init_state_line;
    bool record_replay = false;
    std::string replay;
    size_t ev_done = 0;
    bool stats_written = false;
    std::string scratch; // 用于向 JS 返回字符串指针（下次调用前有效）

    const char* ret(std::string s) {
        scratch = std::move(s);
        return scratch.c_str();
    }
};

std::unique_ptr<MatchSession> g_sess;

} // namespace

// ------------------------------------------------------------------ 导出给 JS Web Worker 的 C API

// 1) 创建对局：human_slot = -1 表示全 AI 模式，0..5 表示人类席位；names_pipe 为 "A1|A2|A3|B1|B2|B3"
HA_API int ha_create(int seed_lo, int seed_hi, int steps, int human_slot, const char* names_pipe, int map_index) {
    g_sess = std::make_unique<MatchSession>();
    g_sess->seed = (u64(uint32_t(seed_hi)) << 32) | u64(uint32_t(seed_lo));
    if (g_sess->seed == 0) g_sess->seed = 1;
    g_sess->human_slot = (human_slot >= 0 && human_slot < 6) ? human_slot : -1;

    Config cfg;
    if (map_index < 0 || map_index > 2) return 0;
    select_map(cfg, map_index == 1 ? "riverside" : map_index == 2 ? "crosshair" : "default");
    cfg.steps = std::max<i64>(100, std::min<i64>(7200, steps));
    g_sess->game = std::make_unique<Game>(cfg, g_sess->seed, true);
    if (g_sess->human_slot >= 0) {
        g_sess->game->no_input_delay[g_sess->human_slot] = true;
    }

    auto ns = split_pipe(names_pipe ? names_pipe : "");
    for (int p = 0; p < 6; ++p) {
        if (p < int(ns.size()) && !ns[p].empty()) g_sess->names[p] = ns[p];
        g_sess->init_los[p] = Loadout{p % 3, WEP_ENERGY, WEP_BLADE, MOVE_DASH, DEF_SHIELD, ULT_LASER, true};
        g_sess->req_los[p].ok = false;
    }
    return 1;
}

HA_API void ha_destroy() {
    g_sess.reset();
}

HA_API void ha_set_record_replay(int enabled) {
    if (g_sess) g_sess->record_replay = enabled != 0;
}

// 2) BP 阶段 1：获取下发给指定席位 AI 的开局协议头
HA_API const char* ha_get_init_header(int slot) {
    if (!g_sess || slot < 0 || slot >= 6) return "";
    return g_sess->ret(protocol_header(g_sess->game->cfg, slot < 3 ? 0 : 1, slot % 3, 50, 1000));
}

// 设置某席位初始配装（"BODY MAIN SUB MOVE DEF ULT"）
HA_API int ha_set_init_loadout(int slot, const char* line) {
    if (!g_sess || slot < 0 || slot >= 6) return 0;
    Loadout lo = parse_loadout(line ? line : "");
    if (lo.ok) {
        g_sess->init_los[slot] = lo;
        return 1;
    }
    return 0;
}

// 3) BP 阶段 2：获取下发给指定席位的 6 人初始配装文本
HA_API const char* ha_get_draft_loadouts(int slot) {
    if (!g_sess || slot < 0 || slot >= 6) return "";
    return g_sess->ret(protocol_loadouts_arr(g_sess->init_los, slot));
}

HA_API void ha_set_draft_msg(int slot, const char* line) {
    if (!g_sess || slot < 0 || slot >= 6) return;
    i64 msg = 0;
    if (!parse_draft_msg(line ? line : "", msg)) msg = 0;
    g_sess->draft_msgs[slot] = msg;
}

// 4) BP 阶段 3：获取下发给指定席位的己方 3 人换人沟通整数
HA_API const char* ha_get_draft_msgs(int slot) {
    if (!g_sess || slot < 0 || slot >= 6) return "";
    return g_sess->ret(protocol_draft_msgs(g_sess->draft_msgs, slot));
}

HA_API void ha_set_req_loadout(int slot, const char* line) {
    if (!g_sess || slot < 0 || slot >= 6) return;
    Loadout lo = parse_loadout(line ? line : "");
    g_sess->req_los[slot] = lo;
}

// 5) 裁决 BP 换人、初始化回放头并返回最终配装
HA_API int ha_finalize_draft() {
    if (!g_sess) return 0;
    Game& g = *g_sess->game;
    if (g_sess->human_slot >= 0 && !g_sess->req_los[g_sess->human_slot].ok) {
        g_sess->req_los[g_sess->human_slot] = g_sess->init_los[g_sess->human_slot];
    }
    const DraftResult dr = resolve_draft_swaps(g_sess->seed, g_sess->init_los, g_sess->req_los);
    g.set_loadouts(dr.final_los);

    const bool record = g_sess->record_replay;
    std::string& rep = g_sess->replay;
    if (record) {
        rep.clear();
        rep.reserve(2u << 20);
        rep += "HEXARENA-REPLAY 1\nCFG " + g.cfg.cfg_line() + "\nSEED " + std::to_string(g_sess->seed) +
               "\nSTEPS " + std::to_string(g.cfg.steps) + "\nMAP_JSON " + g.map_json() + "\n";
        for (int p = 0; p < 6; ++p) {
            const Loadout& ilo = g_sess->init_los[p];
            char ib[128];
            int in = std::snprintf(
                ib, sizeof ib, "INIT_PLAYER %d %s %d %d %d %d %d %d %d\n",
                p, p < 3 ? "A" : "B", p % 3 + 1,
                ilo.body, ilo.main_w, ilo.sub_w, ilo.move_s, ilo.def_s, ilo.ult_s);
            rep.append(ib, size_t(in));
        }
        rep += "DRAFT_SWAP " + std::to_string(dr.swapped_slot[0]) + " " + std::to_string(dr.swapped_slot[1]) + "\n";
    }

    g_sess->player_lines.clear();
    for (int p = 0; p < 6; ++p) {
        const Loadout& lo = g.units[p].lo;
        char pb[256];
        int pn = std::snprintf(
            pb, sizeof pb, "PLAYER %d %s %d %d %d %d %d %d %d %s",
            p, p < 3 ? "A" : "B", p % 3 + 1,
            lo.body, lo.main_w, lo.sub_w, lo.move_s, lo.def_s, lo.ult_s,
            g_sess->names[p].c_str());
        std::string pline(pb, size_t(pn));
        g_sess->player_lines.push_back(pline);
        if (record) rep += pline + "\n";
    }
    g_sess->init_state_line = state_line(g);
    if (record) rep += "LIMITS 50.00 1000.00\n" + g_sess->init_state_line + "\n";
    return 1;
}

HA_API const char* ha_get_final_loadouts(int slot) {
    if (!g_sess || slot < 0 || slot >= 6) return "";
    return g_sess->ret(protocol_loadouts(*g_sess->game, slot));
}

// 返回与 /api/custom/start 兼容的初始 JSON
HA_API const char* ha_get_start_json() {
    if (!g_sess) return "{}";
    std::string out = "{\"ok\":true,\"map\":";
    out += g_sess->game->map_json();
    out += ",\"players\":";
    out += json_str_array(g_sess->player_lines);
    out += ",\"humanSlot\":" + std::to_string(g_sess->human_slot);
    out += ",\"stateLine\":" + json_escape(g_sess->init_state_line);
    out += ",\"replayName\":\"wasm-live.txt\"}";
    return g_sess->ret(std::move(out));
}

// 6) 每刻循环：先取各 AI 席位观测文本 -> 写入各 AI 输出行 -> 推进 1 刻并返回前端帧 JSON
HA_API const char* ha_get_bot_obs(int slot) {
    if (!g_sess || slot < 0 || slot >= 6) return "";
    return g_sess->ret(protocol_step(g_sess->game->observe(slot)));
}

HA_API void ha_set_bot_action(int slot, const char* line) {
    if (!g_sess || slot < 0 || slot >= 6) return;
    Action a = parse_action(line ? line : "");
    g_sess->pending_bot_acts[slot] = a.ok ? a : Action{};
}

// 推进 1 刻：human_slot == -1 时忽略真人输入参数；返回与 /api/custom/stream 单帧兼容的 JSON
HA_API const char* ha_step_tick(
    int h_kind, int h_a0, int h_a1, int h_a2,
    int mv_on, int mv_dir, int aim_on, int aim_dir) {
    if (!g_sess || !g_sess->game) return "{\"active\":false,\"over\":true}";
    Game& g = *g_sess->game;
    if (g.over) return "{\"active\":false,\"over\":true}";

    Action acts[6]{};
    for (int p = 0; p < 6; ++p) {
        acts[p] = g_sess->pending_bot_acts[p];
        g_sess->pending_bot_acts[p] = Action{};
    }

    const int hs = g_sess->human_slot;
    if (hs >= 0) {
        Action human_world{h_kind, h_a0, h_a1, h_a2, 0, true};
        if (!Game::action_in_range(human_world)) human_world.ok = false;

        const Unit& hu = g.units[hs];
        acts[hs] = world_to_raw_action(g, hs, human_world);
        if (human_world.kind >= ACT_PRIMARY && !can_human_cast_now(g, hs, acts[hs])) {
            if (mv_on != 0) {
                acts[hs] = world_to_raw_action(g, hs, Action{ACT_MOVE, mv_dir, 1000, 0, 0, true});
            } else {
                acts[hs] = Action{};
            }
        }
        if (hu.alive && hu.stun_t == 0 && hu.dash_t == 0) {
            if (hu.windup_t > 0 && (hu.windup_kind == 1 || hu.windup_kind == 2)) {
                const i64 expect_k = (hu.windup_kind == 1) ? ACT_PRIMARY : ACT_SECONDARY;
                const i64 cur_dir = norm_mdeg(hu.windup_arg0);
                if (human_world.ok && human_world.kind == expect_k) {
                    const i64 fwd = blade_forward_permille(cur_dir, human_world.arg0, mv_on, mv_dir);
                    acts[hs] = world_to_raw_action(g, hs, Action{expect_k, human_world.arg0, fwd, 0, 0, true});
                } else if (mv_on != 0) {
                    const i64 aim_diff = (aim_on != 0) ? iabs(angle_diff_mdeg(cur_dir, norm_mdeg(aim_dir))) : 0;
                    if (aim_on != 0 && aim_diff > BLADE_STEER_DEADZONE_MDEG) {
                        const i64 fwd = blade_forward_permille(cur_dir, aim_dir, mv_on, mv_dir);
                        acts[hs] = world_to_raw_action(g, hs, Action{expect_k, aim_dir, fwd, 0, 0, true});
                    } else {
                        acts[hs] = world_to_raw_action(g, hs, Action{ACT_MOVE, mv_dir, 1000, 0, 0, true});
                    }
                } else if (aim_on != 0) {
                    acts[hs] = world_to_raw_action(g, hs, Action{expect_k, aim_dir, 0, 0, 0, true});
                }
            } else if (aim_on != 0) {
                if (hu.laser_t > 0 || hu.windup_kind == 6) {
                    if (human_world.kind != ACT_ULT && human_world.kind != ACT_CANCEL_LASER) {
                        acts[hs] = world_to_raw_action(g, hs, Action{ACT_ULT, aim_dir, 0, 0, 0, true});
                    }
                } else if (hu.windup_t > 0 && (hu.windup_kind == 3 || hu.windup_kind == 4)) {
                    const i64 expect_k = (hu.windup_kind == 3) ? ACT_PRIMARY : ACT_SECONDARY;
                    if (!acts[hs].ok || acts[hs].kind == ACT_NONE) {
                        acts[hs] = world_to_raw_action(g, hs, Action{expect_k, aim_dir, 0, 0, 0, true});
                    }
                } else if (hu.double_fire_cd > 0 && hu.lo.main_w == WEP_SNIPER) {
                    if (!acts[hs].ok || acts[hs].kind == ACT_NONE ||
                        (acts[hs].kind == ACT_MOVE && hu.recovery_t > 0)) {
                        acts[hs] = world_to_raw_action(g, hs, Action{ACT_PRIMARY, aim_dir, 0, 0, 0, true});
                    }
                }
            }
        }
    }

    const bool record = g_sess->record_replay;
    if (record) {
        for (const Projectile& pr : g.projs) {
            if (!pr.active) continue;
            char pb[160];
            int pn = std::snprintf(
                pb, sizeof pb, "P %lld %d %d %d %d %lld %lld %lld %lld %lld\n",
                g.t, pr.id, pr.owner, pr.team, pr.kind, pr.x, pr.y, pr.vx, pr.vy, pr.radius);
            g_sess->replay.append(pb, size_t(pn));
        }
    }

    g.step(acts);

    std::string sl = state_line(g);
    if (record) g_sess->replay += sl + "\n";

    std::vector<std::string> proj_lines;
    for (const Projectile& pr : g.projs) {
        if (!pr.active) continue;
        char pb[160];
        int pn = std::snprintf(
            pb, sizeof pb, "P %lld %d %d %d %d %lld %lld %lld %lld %lld",
            g.t, pr.id, pr.owner, pr.team, pr.kind, pr.x, pr.y, pr.vx, pr.vy, pr.radius);
        proj_lines.emplace_back(pb, size_t(pn));
    }

    std::vector<std::string> new_evs;
    for (; g_sess->ev_done < g.events.size(); ++g_sess->ev_done) {
        std::string es = fmt_event(g.events[g_sess->ev_done]);
        if (!es.empty()) {
            if (record) g_sess->replay += es + "\n";
            new_evs.push_back(std::move(es));
        }
    }

    std::vector<std::string> stats;
    if (g.over && !g_sess->stats_written) {
        stats = stat_lines_vec(g);
        if (record) {
            for (const auto& s : stats) g_sess->replay += s + "\n";
        }
        g_sess->stats_written = true;
    }

    std::string out = "{\"active\":";
    out += g.over ? "false" : "true";
    out += ",\"over\":";
    out += g.over ? "true" : "false";
    out += ",\"t\":" + std::to_string(g.t);
    out += ",\"humanSlot\":" + std::to_string(hs);
    out += ",\"stateLine\":" + json_escape(sl);
    out += ",\"projLines\":" + json_str_array(proj_lines);
    out += ",\"newEvents\":" + json_str_array(new_evs);
    out += ",\"statLines\":" + json_str_array(stats);
    out += "}";
    return g_sess->ret(std::move(out));
}

HA_API const char* ha_get_stats_json() {
    if (!g_sess || !g_sess->game) return "[]";
    return g_sess->ret(json_str_array(stat_lines_vec(*g_sess->game)));
}

HA_API const char* ha_export_replay() {
    if (!g_sess || !g_sess->record_replay || g_sess->replay.empty()) return "";
    Game& g = *g_sess->game;
    std::string rep = g_sess->replay;
    if (!g_sess->stats_written) {
        for (const auto& s : stat_lines_vec(g)) rep += s + "\n";
    }
    rep += "END " + std::to_string(g.score[0]) + " " + std::to_string(g.score[1]) + " " + g.digest() + "\n";
    return g_sess->ret(std::move(rep));
}

HA_API int ha_is_over() {
    return (!g_sess || !g_sess->game || g_sess->game->over) ? 1 : 0;
}
