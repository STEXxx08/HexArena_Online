// engine_wasm.cpp —— HexArena 多模式浏览器 WebAssembly 规则引擎宿主
//
// 支持 Classic 3v3 / Payload V3 (3攻2守) / Crown Lake V3b (2v2v2) 全套权威规则：
//   - human_slot = -1（全 AI 观战）或 0..5（真人占据任意有效席位，零输入延迟、免迫击炮后摇）
//   - 完整 3 阶段 BP 握手、Payload 守方 TURRET_AI 独立炮台协议、逐刻 S/P/EV/extLines 输出
//   - 回放导出：Classic 输出 HEXARENA-REPLAY 1，Payload/Crown 输出 HEXARENA-REPLAY 2 <mode>

#include "engine_shared.hpp"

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
using namespace hexarena_online;
using hexarena_proto::Mode;

namespace {

std::vector<std::string> split_pipe(const std::string& s) {
    std::vector<std::string> res;
    std::stringstream ss(s);
    std::string item;
    while (std::getline(ss, item, '|')) res.push_back(item);
    return res;
}

struct MatchSession {
    Mode mode = Mode::Classic;
    u64 seed = 1;
    int human_slot = -1;
    std::unique_ptr<Game> game;
    std::array<std::string, 6> names{"A1", "A2", "A3", "B1", "B2", "B3"};
    std::array<Loadout, 6> init_los{};
    std::array<bool, 6> has_turret{};
    std::array<i64, 6> draft_msgs{};
    std::array<Loadout, 6> req_los{};
    std::array<Action, 6> pending_bot_acts{};
    std::array<i64, 2> pending_turret_orders{{-2, -2}};
    std::vector<std::string> player_lines;
    std::string init_state_line;
    std::vector<std::string> init_ext_lines;
    bool record_replay = false;
    std::string replay;
    size_t ev_done = 0;
    size_t notice_cursor_obs = 0;
    size_t notice_cursor_frame = 0;
    bool stats_written = false;
    std::string scratch;

    const char* ret(std::string s) {
        scratch = std::move(s);
        return scratch.c_str();
    }
};

std::unique_ptr<MatchSession> g_sess;

int create_session_impl(
    int seed_lo, int seed_hi, int steps, int human_slot,
    const char* names_pipe, const std::string& mode_str, const std::string& map_id) {
    g_sess = std::make_unique<MatchSession>();
    g_sess->seed = (u64(uint32_t(seed_hi)) << 32) | u64(uint32_t(seed_lo));
    if (g_sess->seed == 0) g_sess->seed = 1;

    Mode mode = Mode::Classic;
    Config cfg;
    if (!select_mode_and_map(mode, cfg, mode_str, map_id, steps, false)) {
        g_sess.reset();
        return 0;
    }
    cfg.steps = std::max<i64>(100, std::min<i64>(7200, cfg.steps));
    g_sess->mode = mode;
    g_sess->human_slot = hexarena_proto::slot_active(mode, human_slot) ? human_slot : -1;
    g_sess->game = std::make_unique<Game>(cfg, g_sess->seed, true);
    if (g_sess->human_slot >= 0) {
        g_sess->game->no_input_delay[g_sess->human_slot] = true;
        g_sess->game->is_human[g_sess->human_slot] = true;
    }

    auto ns = split_pipe(names_pipe ? names_pipe : "");
    for (int p = 0; p < 6; ++p) {
        if (p < int(ns.size()) && !ns[p].empty()) g_sess->names[p] = ns[p];
        g_sess->init_los[p] = Loadout{p % 3, WEP_ENERGY, WEP_BLADE, MOVE_DASH, DEF_SHIELD, ULT_LASER, true};
        g_sess->req_los[p].ok = false;
    }
    return 1;
}

}  // namespace

// 向后兼容旧签名 (Classic)
HA_API int ha_create(int seed_lo, int seed_hi, int steps, int human_slot, const char* names_pipe, int map_index) {
    if (map_index < 0 || map_index > 2) return 0;
    const char* mid = map_index == 1 ? "riverside" : map_index == 2 ? "crosshair" : "default";
    return create_session_impl(seed_lo, seed_hi, steps, human_slot, names_pipe, "classic", mid);
}

// 新多模式入口：mode_str = "classic"|"payload"|"crown", map_id = "default"|"riverside"|"crosshair"|"v3"|"lake-v3b"
HA_API int ha_create_ex(
    int seed_lo, int seed_hi, int steps, int human_slot,
    const char* names_pipe, const char* mode_str, const char* map_id) {
    return create_session_impl(
        seed_lo, seed_hi, steps, human_slot, names_pipe,
        mode_str ? std::string(mode_str) : "classic",
        map_id ? std::string(map_id) : "");
}

HA_API void ha_destroy() {
    g_sess.reset();
}

HA_API void ha_set_record_replay(int enabled) {
    if (g_sess) g_sess->record_replay = enabled != 0;
}

HA_API const char* ha_get_init_header(int slot) {
    if (!g_sess || !hexarena_proto::slot_active(g_sess->mode, slot)) return "";
    return g_sess->ret(bot_init_header(g_sess->mode, g_sess->game->cfg, slot, 50, 1000));
}

HA_API int ha_set_init_loadout(int slot, const char* line) {
    if (!g_sess || !hexarena_proto::slot_active(g_sess->mode, slot)) return 0;
    const bool allow_turret = (g_sess->mode == Mode::Payload && (slot == 3 || slot == 4));
    bool has_turret = false;
    Loadout lo = parse_init_loadout_with_turret(line ? line : "", allow_turret, has_turret);
    if (lo.ok) {
        g_sess->init_los[slot] = lo;
        g_sess->has_turret[slot] = has_turret;
        return has_turret ? 2 : 1;
    }
    return 0;
}

HA_API const char* ha_get_draft_loadouts(int slot) {
    if (!g_sess || !hexarena_proto::slot_active(g_sess->mode, slot)) return "";
    return g_sess->ret(bot_draft_loadouts(g_sess->mode, g_sess->init_los, slot));
}

HA_API void ha_set_draft_msg(int slot, const char* line) {
    if (!g_sess || !hexarena_proto::slot_active(g_sess->mode, slot)) return;
    i64 msg = 0;
    if (!parse_draft_msg(line ? line : "", msg)) msg = 0;
    g_sess->draft_msgs[slot] = msg;
}

HA_API const char* ha_get_draft_msgs(int slot) {
    if (!g_sess || !hexarena_proto::slot_active(g_sess->mode, slot)) return "";
    return g_sess->ret(bot_draft_msgs(g_sess->mode, g_sess->draft_msgs, slot));
}

HA_API void ha_set_req_loadout(int slot, const char* line) {
    if (!g_sess || !hexarena_proto::slot_active(g_sess->mode, slot)) return;
    Loadout lo = parse_loadout(line ? line : "");
    g_sess->req_los[slot] = lo;
}

HA_API int ha_finalize_draft() {
    if (!g_sess) return 0;
    const Mode mode = g_sess->mode;
    Game& g = *g_sess->game;
    if (g_sess->human_slot >= 0 && !g_sess->req_los[g_sess->human_slot].ok) {
        g_sess->req_los[g_sess->human_slot] = g_sess->init_los[g_sess->human_slot];
    }
    const MultiDraftResult dr = resolve_mode_draft(mode, g_sess->seed, g_sess->init_los, g_sess->req_los);
    g.set_loadouts(dr.final_los);

    const bool record = g_sess->record_replay;
    std::string& rep = g_sess->replay;
    if (record) {
        rep.clear();
        rep.reserve(2u << 20);
        if (mode == Mode::Classic) {
            rep += "HEXARENA-REPLAY 1\n";
        } else {
            rep += std::string("HEXARENA-REPLAY 2 ") + hexarena_proto::mode_name(mode) + "\n";
        }
        rep += "CFG " + g.cfg.cfg_line() + "\nSEED " + std::to_string(g_sess->seed) +
               "\nSTEPS " + std::to_string(g.cfg.steps) + "\nMAP_JSON " + map_json_for_mode(mode, g) + "\n";
        for (int p = 0; p < 6; ++p) {
            if (!hexarena_proto::slot_active(mode, p)) continue;
            const Loadout& ilo = g_sess->init_los[p];
            const std::string tlbl = team_label(mode, p);
            char ib[128];
            int in = std::snprintf(
                ib, sizeof ib, "INIT_PLAYER %d %s %d %d %d %d %d %d %d\n",
                p, tlbl.c_str(), slot_display_index(mode, p),
                ilo.body, ilo.main_w, ilo.sub_w, ilo.move_s, ilo.def_s, ilo.ult_s);
            rep.append(ib, size_t(in));
        }
        rep += "DRAFT_SWAP " + std::to_string(dr.swapped_slot[0]) + " " + std::to_string(dr.swapped_slot[1]);
        if (mode == Mode::Crown) rep += " " + std::to_string(dr.swapped_slot[2]);
        rep += "\n";
    }

    g_sess->player_lines.clear();
    for (int p = 0; p < 6; ++p) {
        if (!hexarena_proto::slot_active(mode, p)) continue;
        const Loadout& lo = g.units[p].lo;
        const std::string tlbl = team_label(mode, p);
        char pb[256];
        int pn = std::snprintf(
            pb, sizeof pb, "PLAYER %d %s %d %d %d %d %d %d %d %s",
            p, tlbl.c_str(), slot_display_index(mode, p),
            lo.body, lo.main_w, lo.sub_w, lo.move_s, lo.def_s, lo.ult_s,
            g_sess->names[p].c_str());
        std::string pline(pb, size_t(pn));
        g_sess->player_lines.push_back(pline);
        if (record) rep += pline + "\n";
    }
    g_sess->init_state_line = state_line(mode, g);
    g_sess->notice_cursor_frame = 0;
    g_sess->notice_cursor_obs = 0;
    g_sess->init_ext_lines = ext_lines_vec(mode, g, g_sess->notice_cursor_frame);
    if (record) {
        rep += "LIMITS 50.00 1000.00\n" + g_sess->init_state_line + "\n";
        for (const auto& ex : g_sess->init_ext_lines) rep += ex + "\n";
    }
    return 1;
}

HA_API const char* ha_get_final_loadouts(int slot) {
    if (!g_sess || !hexarena_proto::slot_active(g_sess->mode, slot)) return "";
    return g_sess->ret(bot_final_loadouts(g_sess->mode, *g_sess->game, slot));
}

HA_API const char* ha_get_start_json() {
    if (!g_sess) return "{}";
    const Mode mode = g_sess->mode;
    std::string out = "{\"ok\":true,\"mode\":" + json_escape(hexarena_proto::mode_name(mode));
    out += ",\"map\":" + map_json_for_mode(mode, *g_sess->game);
    out += ",\"players\":" + json_str_array(g_sess->player_lines);
    out += ",\"humanSlot\":" + std::to_string(g_sess->human_slot);
    out += ",\"stateLine\":" + json_escape(g_sess->init_state_line);
    out += ",\"extLines\":" + json_str_array(g_sess->init_ext_lines);
    out += ",\"steps\":" + std::to_string(g_sess->game->cfg.steps);
    out += ",\"replayName\":\"wasm-live.txt\"}";
    return g_sess->ret(std::move(out));
}

HA_API const char* ha_get_bot_obs(int slot) {
    if (!g_sess || !hexarena_proto::slot_active(g_sess->mode, slot)) return "";
    return g_sess->ret(bot_step_obs(g_sess->mode, *g_sess->game, slot, g_sess->notice_cursor_obs));
}

HA_API void ha_commit_obs_tick() {
    if (g_sess && g_sess->game && g_sess->mode == Mode::Payload) {
        g_sess->notice_cursor_obs = g_sess->game->notices.size();
    }
}

HA_API const char* ha_get_turret_obs_json() {
    if (!g_sess || !g_sess->game || g_sess->mode != Mode::Payload) return "[]";
    const Game& g = *g_sess->game;
    std::string out = "[";
    for (int id = 0; id < 2; ++id) {
        if (id) out.push_back(',');
        const auto& st = g.site[id];
        const bool want = (st.hp > 0 && (st.owner == 3 || st.owner == 4) && g_sess->has_turret[size_t(st.owner)]);
        out += "{\"id\":" + std::to_string(id) +
               ",\"owner\":" + std::to_string(st.owner) +
               ",\"generation\":" + std::to_string(st.generation) +
               ",\"active\":" + (want ? "true" : "false");
        if (want) {
            out += ",\"header\":" + json_escape(turret_header_text(g, id));
            out += ",\"frame\":" + json_escape(turret_frame_text(g, id));
        }
        out += "}";
    }
    out += "]";
    return g_sess->ret(std::move(out));
}

HA_API void ha_set_turret_order(int id, const char* line) {
    if (!g_sess || id < 0 || id > 1) return;
    i64 order = -2;
    if (parse_turret_angle(line ? line : "", order)) {
        g_sess->pending_turret_orders[size_t(id)] = order;
    }
}

HA_API void ha_set_bot_action(int slot, const char* line) {
    if (!g_sess || !hexarena_proto::slot_active(g_sess->mode, slot)) return;
    g_sess->pending_bot_acts[slot] = parse_bot_action(g_sess->mode, line ? line : "");
}

HA_API const char* ha_step_tick(
    int h_kind, int h_a0, int h_a1, int h_a2,
    int mv_on, int mv_dir, int aim_on, int aim_dir) {
    if (!g_sess || !g_sess->game) return "{\"active\":false,\"over\":true}";
    const Mode mode = g_sess->mode;
    Game& g = *g_sess->game;
    if (g.over) return "{\"active\":false,\"over\":true}";

    Action acts[6]{};
    for (int p = 0; p < 6; ++p) {
        acts[p] = g_sess->pending_bot_acts[p];
        g_sess->pending_bot_acts[p] = Action{};
    }

    const int hs = g_sess->human_slot;
    if (hs >= 0 && hexarena_proto::slot_active(mode, hs)) {
        acts[hs] = build_human_raw_action(mode, g, hs, h_kind, h_a0, h_a1, h_a2, mv_on, mv_dir, aim_on, aim_dir);
    }

    if (mode == Mode::Payload) {
        g.turret_order = g_sess->pending_turret_orders;
        g_sess->pending_turret_orders = {-2, -2};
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

    std::string sl = state_line(mode, g);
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

    std::vector<std::string> ext_lines = ext_lines_vec(mode, g, g_sess->notice_cursor_frame);
    if (record) {
        for (const auto& ex : ext_lines) g_sess->replay += ex + "\n";
    }

    std::vector<std::string> stats;
    if (g.over && !g_sess->stats_written) {
        stats = stat_lines_vec(mode, g);
        if (record) {
            for (const auto& s : stats) g_sess->replay += s + "\n";
        }
        g_sess->stats_written = true;
    }

    std::string out = "{\"active\":";
    out += g.over ? "false" : "true";
    out += ",\"over\":";
    out += g.over ? "true" : "false";
    out += ",\"mode\":" + json_escape(hexarena_proto::mode_name(mode));
    out += ",\"t\":" + std::to_string(g.t);
    out += ",\"humanSlot\":" + std::to_string(hs);
    out += ",\"scoreA\":" + std::to_string(g.score[0]);
    out += ",\"scoreB\":" + std::to_string(g.score[1]);
    out += ",\"scoreC\":" + std::to_string(g.score[2]);
    if (mode == Mode::Payload) {
        out += ",\"cartProgress\":" + std::to_string(g.cart_progress);
        out += ",\"cartBest\":" + std::to_string(g.cart_best);
        out += ",\"cartFinished\":" + std::to_string(g.cart_finished);
    } else if (mode == Mode::Crown) {
        out += ",\"crownHold\":[" + std::to_string(g.crown_hold[0]) + "," +
               std::to_string(g.crown_hold[1]) + "," + std::to_string(g.crown_hold[2]) + "]";
    }
    out += ",\"stateLine\":" + json_escape(sl);
    out += ",\"projLines\":" + json_str_array(proj_lines);
    out += ",\"newEvents\":" + json_str_array(new_evs);
    out += ",\"extLines\":" + json_str_array(ext_lines);
    out += ",\"statLines\":" + json_str_array(stats);
    out += "}";
    return g_sess->ret(std::move(out));
}

HA_API const char* ha_get_stats_json() {
    if (!g_sess || !g_sess->game) return "[]";
    return g_sess->ret(json_str_array(stat_lines_vec(g_sess->mode, *g_sess->game)));
}

HA_API const char* ha_export_replay() {
    if (!g_sess || !g_sess->record_replay || g_sess->replay.empty()) return "";
    Game& g = *g_sess->game;
    std::string rep = g_sess->replay;
    if (!g_sess->stats_written) {
        for (const auto& s : stat_lines_vec(g_sess->mode, g)) rep += s + "\n";
    }
    if (g_sess->mode == Mode::Crown) {
        rep += "END " + std::to_string(g.score[0]) + " " + std::to_string(g.score[1]) + " " +
               std::to_string(g.score[2]) + " " + g.digest() + "\n";
    } else {
        rep += "END " + std::to_string(g.score[0]) + " " + std::to_string(g.score[1]) + " " + g.digest() + "\n";
    }
    return g_sess->ret(std::move(rep));
}

HA_API int ha_is_over() {
    return (!g_sess || !g_sess->game || g_sess->game->over) ? 1 : 0;
}
