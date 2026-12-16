// server_engine.cpp —— HexArena 3v3 原生权威引擎进程（供 Node.js 联机服与本地 CLI 评测调用）
//
// 通过 stdin/stdout 行分隔 JSON (NDJSON) 通信，支持：
//   - 任意 6 位 humanMask（多位真人零延迟 + 完整视角映射/瞄准跟踪）
//   - 完整 3 阶段 BP 握手（含真人队伍投票换装）
//   - 高速无内存膨胀推帧（不缓存 2MB 回放字符串，赛后回放由客户端拼装）

#include "maps.hpp"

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

namespace {

// ------------------------------------------------------------ 轻量级 JSON 解析与序列化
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
            i += 4;
            out = JVal{};
            out.type = JVal::J_BOOL;
            out.b = true;
            return true;
        }
        if (c == 'f' && s.compare(i, 5, "false") == 0) {
            i += 5;
            out = JVal{};
            out.type = JVal::J_BOOL;
            out.b = false;
            return true;
        }
        if (c == 'n' && s.compare(i, 4, "null") == 0) {
            i += 4;
            out = JVal{};
            return true;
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
        if (is_float) {
            out.num = i64(std::strtod(s.substr(start, i - start).c_str(), nullptr));
        } else {
            out.num = std::strtoll(s.substr(start, i - start).c_str(), nullptr, 10);
        }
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

std::string loadout_to_json(const Loadout& lo) {
    char b[160];
    std::snprintf(
        b, sizeof b,
        "{\"body\":%d,\"main\":%d,\"sub\":%d,\"move\":%d,\"def\":%d,\"ult\":%d}",
        lo.body, lo.main_w, lo.sub_w, lo.move_s, lo.def_s, lo.ult_s);
    return b;
}

// ------------------------------------------------------------ 规则与人类输入映射（复用 engine_wasm.cpp 逻辑）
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

Action build_human_raw_action(
    const Game& g, int hs,
    i64 h_kind, i64 h_a0, i64 h_a1, i64 h_a2,
    int mv_on, i64 mv_dir, int aim_on, i64 aim_dir) {
    Action human_world{h_kind, h_a0, h_a1, h_a2, 0, true};
    if (!Game::action_in_range(human_world)) human_world.ok = false;

    const Unit& hu = g.units[hs];
    Action act = world_to_raw_action(g, hs, human_world);
    if (human_world.kind >= ACT_PRIMARY && !can_human_cast_now(g, hs, act)) {
        if (mv_on != 0) {
            act = world_to_raw_action(g, hs, Action{ACT_MOVE, mv_dir, 1000, 0, 0, true});
        } else {
            act = Action{};
        }
    }
    if (hu.alive && hu.stun_t == 0 && hu.dash_t == 0) {
        if (hu.windup_t > 0 && (hu.windup_kind == 1 || hu.windup_kind == 2)) {
            const i64 expect_k = (hu.windup_kind == 1) ? ACT_PRIMARY : ACT_SECONDARY;
            const i64 cur_dir = norm_mdeg(hu.windup_arg0);
            if (human_world.ok && human_world.kind == expect_k) {
                const i64 fwd = blade_forward_permille(cur_dir, human_world.arg0, mv_on, mv_dir);
                act = world_to_raw_action(g, hs, Action{expect_k, human_world.arg0, fwd, 0, 0, true});
            } else if (mv_on != 0) {
                const i64 aim_diff = (aim_on != 0) ? iabs(angle_diff_mdeg(cur_dir, norm_mdeg(aim_dir))) : 0;
                if (aim_on != 0 && aim_diff > BLADE_STEER_DEADZONE_MDEG) {
                    const i64 fwd = blade_forward_permille(cur_dir, aim_dir, mv_on, mv_dir);
                    act = world_to_raw_action(g, hs, Action{expect_k, aim_dir, fwd, 0, 0, true});
                } else {
                    act = world_to_raw_action(g, hs, Action{ACT_MOVE, mv_dir, 1000, 0, 0, true});
                }
            } else if (aim_on != 0) {
                act = world_to_raw_action(g, hs, Action{expect_k, aim_dir, 0, 0, 0, true});
            }
        } else if (aim_on != 0) {
            if (hu.laser_t > 0 || hu.windup_kind == 6) {
                if (human_world.kind != ACT_ULT && human_world.kind != ACT_CANCEL_LASER) {
                    act = world_to_raw_action(g, hs, Action{ACT_ULT, aim_dir, 0, 0, 0, true});
                }
            } else if (hu.windup_t > 0 && (hu.windup_kind == 3 || hu.windup_kind == 4)) {
                const i64 expect_k = (hu.windup_kind == 3) ? ACT_PRIMARY : ACT_SECONDARY;
                if (!act.ok || act.kind == ACT_NONE) {
                    act = world_to_raw_action(g, hs, Action{expect_k, aim_dir, 0, 0, 0, true});
                }
            } else if (hu.double_fire_cd > 0 && hu.lo.main_w == WEP_SNIPER) {
                if (!act.ok || act.kind == ACT_NONE || (act.kind == ACT_MOVE && hu.recovery_t > 0)) {
                    act = world_to_raw_action(g, hs, Action{ACT_PRIMARY, aim_dir, 0, 0, 0, true});
                }
            }
        }
    }
    return act;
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

struct Session {
    u64 seed = 1;
    int human_mask = 0;
    std::unique_ptr<Game> game;
    std::array<std::string, 6> names{"A1", "A2", "A3", "B1", "B2", "B3"};
    std::array<Loadout, 6> init_los{};
    std::array<i64, 6> draft_msgs{};
    std::array<Loadout, 6> req_los{};
    SeriesHistory series_hist{};
    std::vector<std::string> player_lines;
    std::string init_state_line;
    size_t ev_done = 0;
};

std::unique_ptr<Session> g_sess;

std::string handle_cmd(const JVal& req) {
    const std::string cmd = req.as_str("cmd");
    if (cmd == "quit") {
        return "{\"ok\":true,\"quit\":true}";
    }

    if (cmd == "create") {
        g_sess = std::make_unique<Session>();
        u64 seed = 0;
        if (const JVal* sv = req.get("seed")) {
            seed = (sv->type == JVal::J_STR) ? std::strtoull(sv->str.c_str(), nullptr, 10) : u64(sv->num);
        }
        if (seed == 0) seed = 1;
        g_sess->seed = seed;
        g_sess->human_mask = int(req.as_int("humanMask", 0)) & 63;

        Config cfg;
        if (!select_map(cfg, req.as_str("mapId", "default")))
            return "{\"ok\":false,\"error\":\"bad_map\"}";
        cfg.steps = std::max<i64>(100, std::min<i64>(7200, req.as_int("steps", 3000)));
        g_sess->game = std::make_unique<Game>(cfg, seed, true);
        for (int p = 0; p < 6; ++p) {
            if ((g_sess->human_mask >> p) & 1) {
                g_sess->game->no_input_delay[p] = true;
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
            if (const JVal* ps = sh->get("prevScore"); ps && ps->type == JVal::J_ARR && ps->arr.size() >= 2) {
                hist.prev_score[0] = i64(ps->arr[0].num);
                hist.prev_score[1] = i64(ps->arr[1].num);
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
            g_sess->series_hist = series_history_for_round(hist, hist.round_idx, sides_changed);
        }
        return "{\"ok\":true}";
    }

    if (!g_sess || !g_sess->game) {
        return "{\"ok\":false,\"error\":\"no_session\"}";
    }

    if (cmd == "init_header") {
        int slot = int(req.as_int("slot", -1));
        if (slot < 0 || slot >= 6) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        std::string hdr = protocol_header(g_sess->game->cfg, slot < 3 ? 0 : 1, slot % 3, 50, 1000, g_sess->series_hist);
        return "{\"ok\":true,\"text\":" + json_escape(hdr) + "}";
    }

    if (cmd == "set_init_loadout") {
        int slot = int(req.as_int("slot", -1));
        if (slot < 0 || slot >= 6) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        Loadout lo = parse_loadout(req.as_str("line"));
        if (lo.ok) g_sess->init_los[slot] = lo;
        return std::string("{\"ok\":true,\"valid\":") + (lo.ok ? "true" : "false") + "}";
    }

    if (cmd == "get_init_loadouts") {
        std::string out = "{\"ok\":true,\"loadouts\":[";
        for (int p = 0; p < 6; ++p) {
            if (p) out.push_back(',');
            out += loadout_to_json(g_sess->init_los[p]);
        }
        out += "]}";
        return out;
    }

    if (cmd == "draft_loadouts") {
        int slot = int(req.as_int("slot", -1));
        if (slot < 0 || slot >= 6) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        return "{\"ok\":true,\"text\":" + json_escape(protocol_loadouts_arr(g_sess->init_los, slot)) + "}";
    }

    if (cmd == "set_draft_msg") {
        int slot = int(req.as_int("slot", -1));
        if (slot < 0 || slot >= 6) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        i64 msg = 0;
        if (!parse_draft_msg(req.as_str("line"), msg)) msg = 0;
        g_sess->draft_msgs[slot] = msg;
        return "{\"ok\":true}";
    }

    if (cmd == "draft_msgs") {
        int slot = int(req.as_int("slot", -1));
        if (slot < 0 || slot >= 6) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        return "{\"ok\":true,\"text\":" + json_escape(protocol_draft_msgs(g_sess->draft_msgs, slot)) + "}";
    }

    if (cmd == "set_req_loadout") {
        int slot = int(req.as_int("slot", -1));
        if (slot < 0 || slot >= 6) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        Loadout lo = parse_loadout(req.as_str("line"));
        g_sess->req_los[slot] = lo;
        return std::string("{\"ok\":true,\"valid\":") + (lo.ok ? "true" : "false") + "}";
    }

    if (cmd == "finalize_draft") {
        Game& g = *g_sess->game;
        const DraftResult dr = resolve_draft_swaps(g_sess->seed, g_sess->init_los, g_sess->req_los);
        g.set_loadouts(dr.final_los);
        g_sess->player_lines.clear();
        for (int p = 0; p < 6; ++p) {
            const Loadout& lo = g.units[p].lo;
            char pb[256];
            int pn = std::snprintf(
                pb, sizeof pb, "PLAYER %d %s %d %d %d %d %d %d %d %s",
                p, p < 3 ? "A" : "B", p % 3 + 1,
                lo.body, lo.main_w, lo.sub_w, lo.move_s, lo.def_s, lo.ult_s,
                g_sess->names[p].c_str());
            g_sess->player_lines.emplace_back(pb, size_t(pn));
        }
        g_sess->init_state_line = state_line(g);

        std::string out = "{\"ok\":true,\"swappedSlot\":[";
        out += std::to_string(dr.swapped_slot[0]) + "," + std::to_string(dr.swapped_slot[1]) + "],\"finalLoadouts\":[";
        for (int p = 0; p < 6; ++p) {
            if (p) out.push_back(',');
            out += loadout_to_json(g.units[p].lo);
        }
        out += "],\"start\":{\"ok\":true,\"map\":" + g.map_json();
        out += ",\"players\":" + json_str_array(g_sess->player_lines);
        out += ",\"stateLine\":" + json_escape(g_sess->init_state_line);
        out += ",\"seed\":" + json_escape(std::to_string(g_sess->seed));
        out += ",\"steps\":" + std::to_string(g.cfg.steps);
        out += ",\"cfgLine\":" + json_escape(g.cfg.cfg_line());
        out += ",\"swappedSlot\":[" + std::to_string(dr.swapped_slot[0]) + "," + std::to_string(dr.swapped_slot[1]) + "]";
        out += "}}";
        return out;
    }

    if (cmd == "final_loadouts") {
        int slot = int(req.as_int("slot", -1));
        if (slot < 0 || slot >= 6) return "{\"ok\":false,\"error\":\"bad_slot\"}";
        return "{\"ok\":true,\"text\":" + json_escape(protocol_loadouts(*g_sess->game, slot)) + "}";
    }

    if (cmd == "bot_obs") {
        std::string out = "{\"ok\":true,\"obs\":{";
        bool first = true;
        if (const JVal* sv = req.get("slots"); sv && sv->type == JVal::J_ARR) {
            for (const JVal& item : sv->arr) {
                int slot = int(item.num);
                if (slot < 0 || slot >= 6) continue;
                if (!first) out.push_back(',');
                first = false;
                out += "\"" + std::to_string(slot) + "\":" + json_escape(protocol_step(g_sess->game->observe(slot)));
            }
        }
        out += "}}";
        return out;
    }

    if (cmd == "step") {
        Game& g = *g_sess->game;
        if (g.over) {
            return "{\"ok\":true,\"over\":true,\"t\":" + std::to_string(g.t) +
                   ",\"scoreA\":" + std::to_string(g.score[0]) +
                   ",\"scoreB\":" + std::to_string(g.score[1]) + "}";
        }

        Action acts[6]{};
        if (const JVal* ba = req.get("botActions"); ba && ba->type == JVal::J_OBJ) {
            for (int p = 0; p < 6; ++p) {
                if ((g_sess->human_mask >> p) & 1) continue;
                auto it = ba->obj.find(std::to_string(p));
                if (it != ba->obj.end() && it->second.type == JVal::J_STR) {
                    Action a = parse_action(it->second.str);
                    acts[p] = a.ok ? a : Action{};
                }
            }
        }
        if (const JVal* hi = req.get("humanInputs"); hi && hi->type == JVal::J_OBJ) {
            for (int p = 0; p < 6; ++p) {
                if (!((g_sess->human_mask >> p) & 1)) continue;
                auto it = hi->obj.find(std::to_string(p));
                if (it != hi->obj.end() && it->second.type == JVal::J_OBJ) {
                    const JVal& d = it->second;
                    acts[p] = build_human_raw_action(
                        g, p,
                        d.as_int("k", 0), d.as_int("a0", 0), d.as_int("a1", 0), d.as_int("a2", 0),
                        int(d.as_int("mvOn", 0)), d.as_int("mvDir", 0),
                        int(d.as_int("aimOn", 0)), d.as_int("aimDir", 0));
                }
            }
        }

        g.step(acts);

        std::string sl = state_line(g);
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

        std::string out = "{\"ok\":true,\"over\":";
        out += g.over ? "true" : "false";
        out += ",\"t\":" + std::to_string(g.t);
        out += ",\"scoreA\":" + std::to_string(g.score[0]);
        out += ",\"scoreB\":" + std::to_string(g.score[1]);
        out += ",\"stateLine\":" + json_escape(sl);
        out += ",\"projLines\":" + json_str_array(proj_lines);
        out += ",\"newEvents\":" + json_str_array(new_evs);
        if (g.over) {
            out += ",\"statLines\":" + json_str_array(stat_lines_vec(g));
            out += ",\"digest\":" + json_escape(g.digest());
        }
        out += "}";
        return out;
    }

    if (cmd == "stats") {
        Game& g = *g_sess->game;
        std::string out = "{\"ok\":true,\"scoreA\":" + std::to_string(g.score[0]);
        out += ",\"scoreB\":" + std::to_string(g.score[1]);
        out += ",\"statLines\":" + json_str_array(stat_lines_vec(g));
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
