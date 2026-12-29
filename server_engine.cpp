// server_engine.cpp —— HexArena 多模式原生权威引擎进程（Classic 3v3 / Payload V3 / Crown Lake V3b）
//
// 通过 stdin/stdout 行分隔 JSON (NDJSON) 通信，支持：
//   - 三大模式：classic (3v3) / payload (3攻2守, 5席) / crown (2v2v2, 6席)
//   - 任意 6 位 humanMask（多位真人零延迟 + 迫击炮免后摇 + 设施动作 9/10 映射）
//   - 完整 3 阶段 BP 握手（支持 2 队及 3 队独立换人裁决、以及 Payload 守方 TURRET_AI 声明）
//   - Payload 独立哨兵 AI 观测/指令接口 (turret_obs / turretOrders)
//   - 高速无内存膨胀推帧，附带 extLines（CART/SITE/REPAIR/NOTICE/CROWN/MORTAR/BOOST）

#include "engine_shared.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

using namespace hexarena;
using namespace hexarena_online;
using hexarena_proto::Mode;

namespace {

struct JVal {
    enum Type { J_NULL, J_BOOL, J_NUM, J_STR, J_ARR, J_OBJ } type = J_NULL;
    bool b = false;
    i64 num = 0;
    std::string str;
    std::vector<JVal> arr;
    std::map<std::string, JVal> obj;

    const JVal* get(const std::string& k) const {
        if (type != J_OBJ) return nullptr;
        auto it = obj.find(k);
        return it == obj.end() ? nullptr : &it->second;
    }
    i64 as_int(const std::string& k, i64 def = 0) const {
        const JVal* v = get(k);
        if (!v) return def;
        if (v->type == J_NUM) return v->num;
        if (v->type == J_BOOL) return v->b ? 1 : 0;
        if (v->type == J_STR) return std::atoll(v->str.c_str());
        return def;
    }
    bool as_bool(const std::string& k, bool def = false) const {
        const JVal* v = get(k);
        if (!v) return def;
        if (v->type == J_BOOL) return v->b;
        if (v->type == J_NUM) return v->num != 0;
        return def;
    }
    std::string as_str(const std::string& k, const std::string& def = "") const {
        const JVal* v = get(k);
        if (!v || v->type != J_STR) return def;
        return v->str;
    }
};

struct JsonParser {
    const std::string& s;
    size_t i = 0;

    void skip_ws() {
        while (i < s.size() && (unsigned char)s[i] <= ' ') ++i;
    }
    bool parse(JVal& out) {
        skip_ws();
        if (i >= s.size()) return false;
        char c = s[i];
        if (c == '{') return parse_obj(out);
        if (c == '[') return parse_arr(out);
        if (c == '"') {
            out = JVal{};
            out.type = JVal::J_STR;
            return parse_str(out.str);
        }
        if (c == 't' && s.compare(i, 4, "true") == 0) {
            i += 4; out = JVal{}; out.type = JVal::J_BOOL; out.b = true; return true;
        }
        if (c == 'f' && s.compare(i, 5, "false") == 0) {
            i += 5; out = JVal{}; out.type = JVal::J_BOOL; out.b = false; return true;
        }
        if (c == 'n' && s.compare(i, 4, "null") == 0) {
            i += 4; out = JVal{}; return true;
        }
        if (c == '-' || (c >= '0' && c <= '9')) return parse_num(out);
        return false;
    }
    bool parse_str(std::string& out) {
        if (i >= s.size() || s[i] != '"') return false;
        ++i;
        out.clear();
        while (i < s.size()) {
            char c = s[i++];
            if (c == '"') return true;
            if (c == '\\') {
                if (i >= s.size()) return false;
                char e = s[i++];
                switch (e) {
                    case '"': case '\\': case '/': out.push_back(e); break;
                    case 'b': out.push_back('\b'); break;
                    case 'f': out.push_back('\f'); break;
                    case 'n': out.push_back('\n'); break;
                    case 'r': out.push_back('\r'); break;
                    case 't': out.push_back('\t'); break;
                    case 'u': {
                        if (i + 4 > s.size()) return false;
                        unsigned cp = 0;
                        for (int k = 0; k < 4; ++k) {
                            char h = s[i++];
                            cp <<= 4;
                            if (h >= '0' && h <= '9') cp |= unsigned(h - '0');
                            else if (h >= 'a' && h <= 'f') cp |= unsigned(h - 'a' + 10);
                            else if (h >= 'A' && h <= 'F') cp |= unsigned(h - 'A' + 10);
                            else return false;
                        }
                        if (cp < 0x80) out.push_back(char(cp));
                        else if (cp < 0x800) {
                            out.push_back(char(0xC0 | (cp >> 6)));
                            out.push_back(char(0x80 | (cp & 0x3F)));
                        } else {
                            out.push_back(char(0xE0 | (cp >> 12)));
                            out.push_back(char(0x80 | ((cp >> 6) & 0x3F)));
                            out.push_back(char(0x80 | (cp & 0x3F)));
                        }
                        break;
                    }
                    default: out.push_back(e); break;
                }
            } else {
                out.push_back(c);
            }
        }
        return false;
    }
    bool parse_num(JVal& out) {
        size_t start = i;
        if (s[i] == '-') ++i;
        if (i >= s.size() || !std::isdigit((unsigned char)s[i])) return false;
        while (i < s.size() && std::isdigit((unsigned char)s[i])) ++i;
        bool is_float = false;
        if (i < s.size() && s[i] == '.') {
            is_float = true;
            ++i;
            while (i < s.size() && std::isdigit((unsigned char)s[i])) ++i;
        }
        if (i < s.size() && (s[i] == 'e' || s[i] == 'E')) {
            is_float = true;
            ++i;
            if (i < s.size() && (s[i] == '+' || s[i] == '-')) ++i;
            while (i < s.size() && std::isdigit((unsigned char)s[i])) ++i;
        }
        out = JVal{};
        out.type = JVal::J_NUM;
        out.num = is_float
            ? i64(std::strtod(s.substr(start, i - start).c_str(), nullptr))
            : std::strtoll(s.substr(start, i - start).c_str(), nullptr, 10);
        return true;
    }
    bool parse_arr(JVal& out) {
        ++i;
        out = JVal{};
        out.type = JVal::J_ARR;
        skip_ws();
        if (i < s.size() && s[i] == ']') { ++i; return true; }
        while (i < s.size()) {
            JVal item;
            if (!parse(item)) return false;
            out.arr.push_back(std::move(item));
            skip_ws();
            if (i < s.size() && s[i] == ',') { ++i; continue; }
            if (i < s.size() && s[i] == ']') { ++i; return true; }
            return false;
        }
        return false;
    }
    bool parse_obj(JVal& out) {
        ++i;
        out = JVal{};
        out.type = JVal::J_OBJ;
        skip_ws();
        if (i < s.size() && s[i] == '}') { ++i; return true; }
        while (i < s.size()) {
            skip_ws();
            std::string key;
            if (!parse_str(key)) return false;
            skip_ws();
            if (i >= s.size() || s[i] != ':') return false;
            ++i;
            JVal val;
            if (!parse(val)) return false;
            out.obj[std::move(key)] = std::move(val);
            skip_ws();
            if (i < s.size() && s[i] == ',') { ++i; continue; }
            if (i < s.size() && s[i] == '}') { ++i; return true; }
            return false;
        }
        return false;
    }
};

struct Session {
    Mode mode = Mode::Classic;
    u64 seed = 1;
    int human_mask = 0;
    std::unique_ptr<Game> game;
    std::array<std::string, 6> names{"A1", "A2", "A3", "B1", "B2", "B3"};
    std::array<Loadout, 6> init_los{};
    std::array<bool, 6> has_turret{};
    std::array<i64, 6> draft_msgs{};
    std::array<Loadout, 6> req_los{};
    SeriesHistory series_hist{};
    std::vector<std::string> player_lines;
    std::string init_state_line;
    std::vector<std::string> init_ext_lines;
    size_t ev_done = 0;
    size_t notice_cursor_obs = 0;
    size_t notice_cursor_frame = 0;
};

std::unique_ptr<Session> g_sess;

std::string mode_summary_fields(Mode mode, const Game& g) {
    std::string out = ",\"mode\":" + json_escape(hexarena_proto::mode_name(mode));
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
    return out;
}

std::string handle_cmd(const JVal& req) {
    const std::string cmd = req.as_str("cmd");
    if (cmd == "quit") return "{\"ok\":true,\"quit\":true}";

    if (cmd == "create") {
        g_sess = std::make_unique<Session>();
        u64 seed = 0;
        if (const JVal* sv = req.get("seed")) {
            seed = (sv->type == JVal::J_STR) ? std::strtoull(sv->str.c_str(), nullptr, 10) : u64(sv->num);
        }
        if (seed == 0) seed = 1;
        g_sess->seed = seed;
        g_sess->human_mask = int(req.as_int("humanMask", 0)) & 63;

        const std::string mode_str = req.as_str("mode", "classic");
        const std::string map_id = req.as_str("mapId", "");
        const i64 steps_req = req.as_int("steps", 0);
        const bool mirror = req.as_bool("mirror", false);

        Config cfg;
        Mode mode = Mode::Classic;
        if (!select_mode_and_map(mode, cfg, mode_str, map_id, steps_req, mirror)) {
            return "{\"ok\":false,\"error\":\"bad_mode_or_map\"}";
        }
        cfg.steps = std::max<i64>(100, std::min<i64>(7200, cfg.steps));
        g_sess->mode = mode;
        g_sess->game = std::make_unique<Game>(cfg, seed, true);
        for (int p = 0; p < 6; ++p) {
            if (!hexarena_proto::slot_active(mode, p)) {
                g_sess->init_los[p] = Loadout{};
                g_sess->init_los[p].ok = true;
                g_sess->req_los[p].ok = false;
                continue;
            }
            if ((g_sess->human_mask >> p) & 1) {
                g_sess->game->no_input_delay[p] = true;
                g_sess->game->is_human[p] = true;
            }
            g_sess->init_los[p] = Loadout{p % 3, WEP_ENERGY, WEP_BLADE, MOVE_DASH, DEF_SHIELD, ULT_LASER, true};
            g_sess->req_los[p].ok = false;
        }
        if (const JVal* nv = req.get("names"); nv && nv->type == JVal::J_ARR) {
            for (int p = 0; p < 6 && p < int(nv->arr.size()); ++p) {
                if (nv->arr[p].type == JVal::J_STR && !nv->arr[p].str.empty()) {
                    g_sess->names[p] = nv->arr[p].str;
                }
            }
        }
        if (const JVal* sh = req.get("seriesHistory"); sh && sh->type == JVal::J_OBJ) {
            SeriesHistory hist{};
            hist.round_idx = std::max<i64>(0, sh->as_int("roundIdx", 0));
            hist.has_prev = sh->as_bool("hasPrev", false);
            if (const JVal* ps = sh->get("prevScore"); ps && ps->type == JVal::J_ARR) {
                for (size_t t = 0; t < 3 && t < ps->arr.size(); ++t) {
                    hist.prev_score[t] = i64(ps->arr[t].num);
                }
            }
            if (const JVal* pl = sh->get("prevLoadouts"); pl && pl->type == JVal::J_ARR && pl->arr.size() >= 6) {
                for (int p = 0; p < 6; ++p) {
                    const JVal& item = pl->arr[size_t(p)];
                    if (item.type == JVal::J_OBJ) {
                        Loadout lo;
                        lo.body = int(item.as_int("body", 1));
                        lo.main_w = int(item.as_int("main", 0));
                        lo.sub_w = int(item.as_int("sub", 0));
                        lo.move_s = int(item.as_int("move", 0));
                        lo.def_s = int(item.as_int("def", 0));
                        lo.ult_s = int(item.as_int("ult", 0));
                        lo.ok = true;
                        hist.prev_los[size_t(p)] = lo;
                    }
                }
            }
            const bool sides_changed = sh->as_bool("sidesChanged", false);
            g_sess->series_hist = (mode == Mode::Crown)
                ? hist
                : series_history_for_round(hist, hist.round_idx, sides_changed);
        }
        return "{\"ok\":true,\"mode\":" + json_escape(hexarena_proto::mode_name(mode)) +
               ",\"activeSeats\":" + std::to_string(hexarena_proto::mode_active_seats(mode)) +
               ",\"nTeams\":" + std::to_string(hexarena_proto::mode_team_count(mode)) +
               ",\"steps\":" + std::to_string(cfg.steps) + "}";
    }

    if (!g_sess || !g_sess->game) {
        return "{\"ok\":false,\"error\":\"no_session\"}";
    }

    const Mode mode = g_sess->mode;
    Game& g = *g_sess->game;

    if (cmd == "init_header") {
        int slot = int(req.as_int("slot", -1));
        if (!hexarena_proto::slot_active(mode, slot)) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        std::string hdr = bot_init_header(mode, g.cfg, slot, 50, 1000, g_sess->series_hist);
        return "{\"ok\":true,\"text\":" + json_escape(hdr) + "}";
    }

    if (cmd == "set_init_loadout") {
        int slot = int(req.as_int("slot", -1));
        if (!hexarena_proto::slot_active(mode, slot)) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        const bool allow_turret = (mode == Mode::Payload && (slot == 3 || slot == 4));
        bool has_turret = false;
        Loadout lo = parse_init_loadout_with_turret(req.as_str("line"), allow_turret, has_turret);
        if (lo.ok) {
            g_sess->init_los[slot] = lo;
            g_sess->has_turret[slot] = has_turret;
        }
        return std::string("{\"ok\":true,\"valid\":") + (lo.ok ? "true" : "false") +
               ",\"hasTurret\":" + (has_turret ? "true" : "false") + "}";
    }

    if (cmd == "get_init_loadouts") {
        std::string out = "{\"ok\":true,\"loadouts\":[";
        for (int p = 0; p < 6; ++p) {
            if (p) out.push_back(',');
            out += loadout_to_json(g_sess->init_los[p]);
        }
        out += "],\"hasTurret\":[";
        for (int p = 0; p < 6; ++p) {
            if (p) out.push_back(',');
            out += g_sess->has_turret[p] ? "true" : "false";
        }
        out += "]}";
        return out;
    }

    if (cmd == "draft_loadouts") {
        int slot = int(req.as_int("slot", -1));
        if (!hexarena_proto::slot_active(mode, slot)) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        return "{\"ok\":true,\"text\":" + json_escape(bot_draft_loadouts(mode, g_sess->init_los, slot)) + "}";
    }

    if (cmd == "set_draft_msg") {
        int slot = int(req.as_int("slot", -1));
        if (!hexarena_proto::slot_active(mode, slot)) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        i64 msg = 0;
        if (!parse_draft_msg(req.as_str("line"), msg)) msg = 0;
        g_sess->draft_msgs[slot] = msg;
        return "{\"ok\":true}";
    }

    if (cmd == "draft_msgs") {
        int slot = int(req.as_int("slot", -1));
        if (!hexarena_proto::slot_active(mode, slot)) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        return "{\"ok\":true,\"text\":" + json_escape(bot_draft_msgs(mode, g_sess->draft_msgs, slot)) + "}";
    }

    if (cmd == "set_req_loadout") {
        int slot = int(req.as_int("slot", -1));
        if (!hexarena_proto::slot_active(mode, slot)) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        Loadout lo = parse_loadout(req.as_str("line"));
        g_sess->req_los[slot] = lo;
        return std::string("{\"ok\":true,\"valid\":") + (lo.ok ? "true" : "false") + "}";
    }

    if (cmd == "finalize_draft") {
        const MultiDraftResult dr = resolve_mode_draft(mode, g_sess->seed, g_sess->init_los, g_sess->req_los);
        g.set_loadouts(dr.final_los);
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
            g_sess->player_lines.emplace_back(pb, size_t(pn));
        }
        g_sess->init_state_line = state_line(mode, g);
        g_sess->notice_cursor_frame = 0;
        g_sess->notice_cursor_obs = 0;
        g_sess->init_ext_lines = ext_lines_vec(mode, g, g_sess->notice_cursor_frame);

        std::string out = "{\"ok\":true,\"mode\":" + json_escape(hexarena_proto::mode_name(mode));
        out += ",\"swappedSlot\":[" + std::to_string(dr.swapped_slot[0]) + "," +
               std::to_string(dr.swapped_slot[1]) + "," + std::to_string(dr.swapped_slot[2]) + "]";
        out += ",\"finalLoadouts\":[";
        for (int p = 0; p < 6; ++p) {
            if (p) out.push_back(',');
            out += loadout_to_json(g.units[p].lo);
        }
        out += "],\"hasTurret\":[";
        for (int p = 0; p < 6; ++p) {
            if (p) out.push_back(',');
            out += g_sess->has_turret[p] ? "true" : "false";
        }
        out += "],\"start\":{\"ok\":true,\"mode\":" + json_escape(hexarena_proto::mode_name(mode));
        out += ",\"map\":" + map_json_for_mode(mode, g);
        out += ",\"players\":" + json_str_array(g_sess->player_lines);
        out += ",\"stateLine\":" + json_escape(g_sess->init_state_line);
        out += ",\"extLines\":" + json_str_array(g_sess->init_ext_lines);
        out += ",\"seed\":" + json_escape(std::to_string(g_sess->seed));
        out += ",\"steps\":" + std::to_string(g.cfg.steps);
        out += ",\"cfgLine\":" + json_escape(g.cfg.cfg_line());
        out += ",\"swappedSlot\":[" + std::to_string(dr.swapped_slot[0]) + "," +
               std::to_string(dr.swapped_slot[1]) + "," + std::to_string(dr.swapped_slot[2]) + "]";
        out += "}}";
        return out;
    }

    if (cmd == "final_loadouts") {
        int slot = int(req.as_int("slot", -1));
        if (!hexarena_proto::slot_active(mode, slot)) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        return "{\"ok\":true,\"text\":" + json_escape(bot_final_loadouts(mode, g, slot)) + "}";
    }

    if (cmd == "bot_obs") {
        std::string out = "{\"ok\":true,\"obs\":{";
        bool first = true;
        if (const JVal* sv = req.get("slots"); sv && sv->type == JVal::J_ARR) {
            for (const JVal& item : sv->arr) {
                int slot = int(item.num);
                if (!hexarena_proto::slot_active(mode, slot)) continue;
                if (!first) out.push_back(',');
                first = false;
                out += "\"" + std::to_string(slot) + "\":" +
                       json_escape(bot_step_obs(mode, g, slot, g_sess->notice_cursor_obs));
            }
        }
        if (mode == Mode::Payload) g_sess->notice_cursor_obs = g.notices.size();
        out += "}";
        if (mode == Mode::Payload) {
            out += ",\"turrets\":[";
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
        }
        out += "}";
        return out;
    }

    if (cmd == "step") {
        if (g.over) {
            return "{\"ok\":true,\"over\":true,\"t\":" + std::to_string(g.t) + mode_summary_fields(mode, g) + "}";
        }

        Action acts[6]{};
        if (const JVal* ba = req.get("botActions"); ba && ba->type == JVal::J_OBJ) {
            for (int p = 0; p < 6; ++p) {
                if (!hexarena_proto::slot_active(mode, p)) continue;
                // The server may temporarily drive a disconnected human with a
                // native baseline. Explicit human input below always wins.
                auto it = ba->obj.find(std::to_string(p));
                if (it != ba->obj.end() && it->second.type == JVal::J_STR) {
                    acts[p] = parse_bot_action(mode, it->second.str);
                }
            }
        }
        if (const JVal* hi = req.get("humanInputs"); hi && hi->type == JVal::J_OBJ) {
            for (int p = 0; p < 6; ++p) {
                if (!hexarena_proto::slot_active(mode, p)) continue;
                if (!((g_sess->human_mask >> p) & 1)) continue;
                auto it = hi->obj.find(std::to_string(p));
                if (it != hi->obj.end() && it->second.type == JVal::J_OBJ) {
                    const JVal& d = it->second;
                    acts[p] = build_human_raw_action(
                        mode, g, p,
                        d.as_int("k", 0), d.as_int("a0", 0), d.as_int("a1", 0), d.as_int("a2", 0),
                        int(d.as_int("mvOn", 0)), d.as_int("mvDir", 0),
                        int(d.as_int("aimOn", 0)), d.as_int("aimDir", 0));
                }
            }
        }
        if (mode == Mode::Payload) {
            g.turret_order = {-2, -2};
            if (const JVal* to = req.get("turretOrders"); to && to->type == JVal::J_OBJ) {
                for (int id = 0; id < 2; ++id) {
                    auto it = to->obj.find(std::to_string(id));
                    if (it != to->obj.end() && it->second.type == JVal::J_STR) {
                        i64 order = -2;
                        if (parse_turret_angle(it->second.str, order)) g.turret_order[size_t(id)] = order;
                    }
                }
            }
        }

        g.step(acts);

        std::string sl = state_line(mode, g);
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
            if (!es.empty()) new_evs.push_back(std::move(es));
        }

        std::vector<std::string> ext_lines = ext_lines_vec(mode, g, g_sess->notice_cursor_frame);

        std::string out = "{\"ok\":true,\"over\":";
        out += g.over ? "true" : "false";
        out += ",\"t\":" + std::to_string(g.t);
        out += mode_summary_fields(mode, g);
        out += ",\"stateLine\":" + json_escape(sl);
        out += ",\"projLines\":" + json_str_array(proj_lines);
        out += ",\"newEvents\":" + json_str_array(new_evs);
        out += ",\"extLines\":" + json_str_array(ext_lines);
        if (g.over) {
            out += ",\"statLines\":" + json_str_array(stat_lines_vec(mode, g));
            out += ",\"digest\":" + json_escape(g.digest());
        }
        out += "}";
        return out;
    }

    if (cmd == "stats") {
        std::string out = "{\"ok\":true" + mode_summary_fields(mode, g);
        out += ",\"statLines\":" + json_str_array(stat_lines_vec(mode, g));
        out += ",\"digest\":" + json_escape(g.digest()) + "}";
        return out;
    }

    return "{\"ok\":false,\"error\":\"unknown_cmd\"}";
}

}  // namespace

int main() {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);

    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        JVal req;
        JsonParser parser{line, 0};
        if (!parser.parse(req) || req.type != JVal::J_OBJ) {
            std::cout << "{\"ok\":false,\"error\":\"invalid_json\"}\n" << std::flush;
            continue;
        }
        const std::string resp = handle_cmd(req);
        std::cout << resp << '\n' << std::flush;
        if (req.as_str("cmd") == "quit") break;
    }
    return 0;
}
