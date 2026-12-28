#pragma once
#include "maps.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdio>
#include <sstream>
#include <string>
#include <vector>

namespace hexarena_online {

using namespace hexarena;
using hexarena_proto::Mode;

inline std::string json_escape(const std::string& s) {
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

inline std::string json_str_array(const std::vector<std::string>& items) {
    std::string out = "[";
    for (size_t i = 0; i < items.size(); ++i) {
        if (i) out.push_back(',');
        out += json_escape(items[i]);
    }
    out.push_back(']');
    return out;
}

inline std::string loadout_to_json(const Loadout& lo) {
    char b[160];
    std::snprintf(
        b, sizeof b,
        "{\"body\":%d,\"main\":%d,\"sub\":%d,\"move\":%d,\"def\":%d,\"ult\":%d}",
        lo.body, lo.main_w, lo.sub_w, lo.move_s, lo.def_s, lo.ult_s);
    return b;
}

inline int unit_flags(const Game& g, const Unit& u) {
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
    if (g.cfg.lake.on && u.alive && g.grass_patch(u) >= 0 &&
        g.t - std::max(u.last_combat_action_t, u.grass_action_t) >= 40 &&
        u.slot != g.crown_holder) {
        fl |= 1 << 17;
    }
    return fl;
}

inline std::string state_line(Mode mode, const Game& g) {
    char b[256];
    int n = std::snprintf(
        b, sizeof b, "S %lld %lld %lld %d %lld %d %lld %d %lld",
        g.t, g.score[0], g.score[1], g.zone_owner, g.zone_prog,
        g.items[0].active ? 1 : 0, g.items[0].timer,
        g.items[1].active ? 1 : 0, g.items[1].timer);
    std::string out(b, size_t(n));
    for (int p = 0; p < 6; ++p) {
        if (!hexarena_proto::slot_active(mode, p)) {
            out += " | 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0";
            continue;
        }
        const Unit& u = g.units[p];
        char ub[448];
        int un = std::snprintf(
            ub, sizeof ub,
            " | %lld %lld %lld %lld %lld %lld %lld %d %lld %d %lld %lld %lld %lld %d %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld",
            u.x, u.y, u.dir, u.hp, u.max_hp, u.shield, u.sp, u.alive ? 1 : 0, u.respawn_t,
            unit_flags(g, u), u.laser_t, u.laser_dir, u.bounty, u.deflect_dir,
            u.public_windup_kind(), u.public_windup_t(), u.recovery_t,
            u.cd_main, u.cd_sub, u.cd_skill, u.cd_move, u.cd_def, u.public_windup_dir(),
            u.kills, u.deaths, u.assists);
        out.append(ub, size_t(un));
    }
    return out;
}

inline std::string fmt_event(const Event& e) {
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
        case EV_CROWN_PICK: nm = "crown_pick"; break;
        case EV_CROWN_DROP: nm = "crown_drop"; break;
        case EV_MFIRE: nm = "mfire"; break;
        case EV_MWARN: nm = "mwarn"; break;
        case EV_MBURST: nm = "mburst"; break;
        case EV_MHIT: nm = "mhit"; break;
        case EV_MDOWN: nm = "mdown"; break;
        case EV_MBUILD: nm = "mbuild"; break;
        default: return "";
    }
    std::snprintf(b, sizeof b, "EV %lld %s %lld %lld %lld %lld", e.t, nm, e.a, e.b, e.c, e.d);
    return b;
}

inline std::vector<std::string> split_lines_nonempty(const std::string& text) {
    std::vector<std::string> out;
    size_t pos = 0;
    while (pos < text.size()) {
        size_t nl = text.find('\n', pos);
        if (nl == std::string::npos) nl = text.size();
        std::string ln = text.substr(pos, nl - pos);
        if (!ln.empty() && ln.back() == '\r') ln.pop_back();
        if (!ln.empty()) out.push_back(std::move(ln));
        pos = nl + 1;
    }
    return out;
}

inline std::vector<std::string> ext_lines_vec(Mode mode, const Game& g, size_t& payload_notice_cursor) {
    if (mode == Mode::Classic) return {};
    std::string raw = hexarena_proto::replay_v2_ext_lines(mode, g, payload_notice_cursor);
    if (mode == Mode::Payload) payload_notice_cursor = g.notices.size();
    return split_lines_nonempty(raw);
}

inline std::string team_label(Mode mode, int abs_slot) {
    if (mode == Mode::Crown) {
        static const char* kNames[3] = {"A", "B", "C"};
        return kNames[hexarena_proto::slot_team(mode, abs_slot)];
    }
    return abs_slot < 3 ? "A" : "B";
}

inline int slot_display_index(Mode mode, int abs_slot) {
    return hexarena_proto::slot_in_team(mode, abs_slot) + 1;
}

inline Loadout parse_init_loadout_with_turret(
    const std::string& line, bool allow_turret, bool& has_turret_out) {
    has_turret_out = false;
    std::istringstream iss(line);
    std::vector<std::string> toks;
    std::string tok;
    while (iss >> tok) {
        toks.push_back(tok);
        if (toks.size() > 8) break;
    }
    if (toks.size() == 7 && allow_turret && toks[6] == "TURRET_AI") {
        has_turret_out = true;
        toks.pop_back();
    }
    if (toks.size() != 6) {
        Loadout bad;
        bad.ok = false;
        return bad;
    }
    std::string rebuilt = toks[0] + " " + toks[1] + " " + toks[2] + " " + toks[3] + " " + toks[4] + " " + toks[5];
    return parse_loadout(rebuilt);
}

struct MultiDraftResult {
    std::array<Loadout, 6> final_los{};
    std::array<int, 3> swapped_slot{-1, -1, -1};
};

inline MultiDraftResult resolve_mode_draft(
    Mode mode, u64 seed,
    const std::array<Loadout, 6>& init_los,
    const std::array<Loadout, 6>& req_los) {
    MultiDraftResult res;
    res.final_los = init_los;
    if (mode == Mode::Classic) {
        const DraftResult dr = resolve_draft_swaps(seed, init_los, req_los);
        res.final_los = dr.final_los;
        res.swapped_slot[0] = dr.swapped_slot[0];
        res.swapped_slot[1] = dr.swapped_slot[1];
        return res;
    }
    const int n_teams = hexarena_proto::mode_team_count(mode);
    SplitMix64 rng(seed ^ 0x5A5A3C3C9E3779B9ULL);
    for (int tm = 0; tm < n_teams; ++tm) {
        std::vector<int> cands;
        for (int p = 0; p < 6; ++p) {
            if (!hexarena_proto::slot_active(mode, p)) continue;
            if (hexarena_proto::slot_team(mode, p) != tm) continue;
            const auto& r = req_los[size_t(p)];
            const auto& b = init_los[size_t(p)];
            if (r.ok && r != b) cands.push_back(p);
        }
        if (cands.size() == 1) {
            res.swapped_slot[size_t(tm)] = cands[0];
            res.final_los[size_t(cands[0])] = req_los[size_t(cands[0])];
        } else if (cands.size() >= 2) {
            const int chosen = cands[size_t(rng.range(0, i64(cands.size()) - 1))];
            res.swapped_slot[size_t(tm)] = chosen;
            res.final_los[size_t(chosen)] = req_los[size_t(chosen)];
        }
    }
    return res;
}

inline int abs_to_vis_slot(Mode mode, const Game& g, int viewer_slot, int abs_slot) {
    if (mode == Mode::Crown) return abs_slot;
    for (int k = 0; k < 6; ++k) {
        if (g.resolve_vis_slot(viewer_slot, k) == abs_slot) return k;
    }
    return 0;
}

inline Action world_to_raw_action(Mode mode, const Game& g, int slot, const Action& world_a) {
    Action r = world_a;
    const Unit& u = g.units[slot];
    if (!r.ok) return Action{};
    const bool mirror_y = (mode != Mode::Crown && u.team == 1);

    if (r.kind == hexarena_proto::ACT_FACILITY || r.kind == hexarena_proto::ACT_REBUILD) {
        Action unified = r;
        if (mode == Mode::Payload && r.kind == hexarena_proto::ACT_FACILITY && mirror_y) {
            unified.arg2 = -world_a.arg2;
        }
        auto mapped = hexarena_proto::map_unified_action(mode, unified);
        return mapped.valid ? mapped.engine_action : Action{};
    }

    if (r.kind == ACT_PRIMARY || r.kind == ACT_SECONDARY) {
        const int w = (r.kind == ACT_PRIMARY) ? u.lo.main_w : u.lo.sub_w;
        if (w == WEP_STAFF) {
            r.arg0 = abs_to_vis_slot(mode, g, slot, int(world_a.arg0));
        } else if (mirror_y) {
            r.arg0 = mirror_mdeg(world_a.arg0);
        }
    } else if (r.kind == ACT_MOVE || r.kind == ACT_MOVE_SKILL) {
        if (mirror_y) r.arg0 = mirror_mdeg(world_a.arg0);
    } else if (r.kind == ACT_SKILL) {
        if (u.lo.main_w == WEP_STAFF && mirror_y) r.arg1 = -world_a.arg1;
    } else if (r.kind == ACT_DEF_SKILL) {
        if (u.lo.def_s == DEF_DEFLECT) {
            if (mirror_y) r.arg0 = mirror_mdeg(world_a.arg0);
        } else if (u.lo.def_s == DEF_SHIELD) {
            r.arg0 = abs_to_vis_slot(mode, g, slot, int(world_a.arg0));
        }
    } else if (r.kind == ACT_ULT) {
        if (u.laser_t > 0 || u.lo.ult_s == ULT_LASER) {
            if (mirror_y) r.arg0 = mirror_mdeg(world_a.arg0);
        } else {
            r.arg0 = abs_to_vis_slot(mode, g, slot, int(world_a.arg0));
        }
    }
    return r;
}

constexpr i64 BLADE_STEER_DEADZONE_MDEG = 30000;

inline i64 blade_forward_permille(i64 cur_dir, i64 target_aim, int mv_on, i64 mv_dir) {
    if (mv_on == 0) return 0;
    const i64 turn_diff = angle_diff_mdeg(cur_dir, norm_mdeg(target_aim));
    const i64 next_dir = norm_mdeg(cur_dir + iclamp(turn_diff, -30000, 30000));
    const i64 mv_diff = iabs(angle_diff_mdeg(next_dir, norm_mdeg(mv_dir)));
    if (mv_diff >= 75000) return 0;
    return iclamp(tdiv(cos_mdeg(mv_diff), 10), 0, 1000);
}

inline bool can_human_cast_now(Mode mode, const Game& g, int slot, const Action& raw_a) {
    if (!raw_a.ok) return false;
    const Unit& u = g.units[slot];
    if (!u.alive || u.stun_t > 0 || u.dash_t > 0) return false;

    if (raw_a.kind == hexarena_proto::ACT_FACILITY || raw_a.kind == hexarena_proto::ACT_REBUILD) {
        if (mode == Mode::Classic) return false;
        return u.windup_t == 0 && u.laser_t == 0;
    }
    if (raw_a.kind < ACT_PRIMARY || raw_a.kind > ACT_CANCEL_LASER) return false;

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
        int tg = mode == Mode::Crown ? int(raw_a.arg0) : g.resolve_vis_slot(slot, raw_a.arg0);
        if (u.lo.ult_s == ULT_DEATH || u.lo.ult_s == ULT_PHANTOM) {
            if (tg < 0 || tg >= 6 || !hexarena_proto::slot_active(mode, tg) ||
                g.units[tg].team == u.team || !g.units[tg].alive || g.hidden_for(u, g.units[tg]))
                return false;
            const i64 dx = g.units[tg].x - u.x, dy = g.units[tg].y - u.y;
            const i64 maxd = (u.lo.ult_s == ULT_DEATH) ? 80000LL : 60000LL;
            if (dx * dx + dy * dy > maxd * maxd) return false;
            return g.units[tg].ult_target_cd[u.lo.ult_s] <= 1;
        }
        if (u.lo.ult_s == ULT_BLESS) {
            if (tg < 0 || tg >= 6 || !hexarena_proto::slot_active(mode, tg) ||
                g.units[tg].team != u.team || !g.units[tg].alive) tg = slot;
            const i64 dx = g.units[tg].x - u.x, dy = g.units[tg].y - u.y;
            if (dx * dx + dy * dy > 60000LL * 60000LL) tg = slot;
            return g.units[tg].ult_target_cd[ULT_BLESS] <= 1;
        }
    }
    return false;
}

inline Action build_human_raw_action(
    Mode mode, const Game& g, int hs,
    i64 h_kind, i64 h_a0, i64 h_a1, i64 h_a2,
    int mv_on, i64 mv_dir, int aim_on, i64 aim_dir) {
    Action human_world{h_kind, h_a0, h_a1, h_a2, 0, true};
    if (!Game::action_in_range(human_world)) human_world.ok = false;

    const Unit& hu = g.units[hs];
    Action act = world_to_raw_action(mode, g, hs, human_world);
    if (human_world.kind >= ACT_PRIMARY && !can_human_cast_now(mode, g, hs, act)) {
        if (mv_on != 0) {
            act = world_to_raw_action(mode, g, hs, Action{ACT_MOVE, mv_dir, 1000, 0, 0, true});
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
                act = world_to_raw_action(mode, g, hs, Action{expect_k, human_world.arg0, fwd, 0, 0, true});
            } else if (mv_on != 0) {
                const i64 aim_diff = (aim_on != 0) ? iabs(angle_diff_mdeg(cur_dir, norm_mdeg(aim_dir))) : 0;
                if (aim_on != 0 && aim_diff > BLADE_STEER_DEADZONE_MDEG) {
                    const i64 fwd = blade_forward_permille(cur_dir, aim_dir, mv_on, mv_dir);
                    act = world_to_raw_action(mode, g, hs, Action{expect_k, aim_dir, fwd, 0, 0, true});
                } else {
                    act = world_to_raw_action(mode, g, hs, Action{ACT_MOVE, mv_dir, 1000, 0, 0, true});
                }
            } else if (aim_on != 0) {
                act = world_to_raw_action(mode, g, hs, Action{expect_k, aim_dir, 0, 0, 0, true});
            }
        } else if (aim_on != 0) {
            if (hu.laser_t > 0 || hu.windup_kind == 6) {
                if (human_world.kind != ACT_ULT && human_world.kind != ACT_CANCEL_LASER) {
                    act = world_to_raw_action(mode, g, hs, Action{ACT_ULT, aim_dir, 0, 0, 0, true});
                }
            } else if (hu.windup_t > 0 && (hu.windup_kind == 3 || hu.windup_kind == 4)) {
                const i64 expect_k = (hu.windup_kind == 3) ? ACT_PRIMARY : ACT_SECONDARY;
                if (!act.ok || act.kind == ACT_NONE) {
                    act = world_to_raw_action(mode, g, hs, Action{expect_k, aim_dir, 0, 0, 0, true});
                }
            } else if (hu.double_fire_cd > 0 && hu.lo.main_w == WEP_SNIPER) {
                if (!act.ok || act.kind == ACT_NONE || (act.kind == ACT_MOVE && hu.recovery_t > 0)) {
                    act = world_to_raw_action(mode, g, hs, Action{ACT_PRIMARY, aim_dir, 0, 0, 0, true});
                }
            }
        }
    }
    return act;
}

inline std::vector<std::string> stat_lines_vec(Mode mode, const Game& g) {
    std::vector<std::string> out;
    out.reserve(40);
    for (int p = 0; p < 6; ++p) {
        const Unit& u = g.units[p];
        char sb[384];
        int sn = std::snprintf(
            sb, sizeof sb, "STAT %d %lld %lld %lld %lld %lld %lld %lld %lld %lld",
            p, u.dmg_dealt, u.dmg_taken, u.heal_done, u.stun_dealt_t, u.slow_dealt_t,
            u.kills, u.deaths, u.assists, (u.rating_damage_x6 + 3) / 6);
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

        const auto& trace=g.tactics[p];
        sn = std::snprintf(sb, sizeof sb, "TACTIC_STAT %d %lld %lld %lld",
            p, trace.cooperation, trace.escort, trace.item_use);
        out.emplace_back(sb, size_t(sn));

        if (mode != Mode::Classic) {
            sn = std::snprintf(
                sb, sizeof sb, "MODE_STAT %d %lld %lld %lld %lld %lld %lld",
                p, u.mode_hold_t, u.mode_pickups, u.mode_target_dmg,
                u.mode_target_kills, u.mode_escort_t, u.mode_extra);
            out.emplace_back(sb, size_t(sn));
        }
    }
    const int n_teams = hexarena_proto::mode_team_count(mode);
    for (int tm = 0; tm < n_teams; ++tm) {
        char tb[160];
        int tn = std::snprintf(
            tb, sizeof tb, "TEAM_STAT %d %lld %lld %lld %lld",
            tm, g.kill_score[tm], g.zone_score[tm], g.hp_item_picks[tm], g.sp_item_picks[tm]);
        out.emplace_back(tb, size_t(tn));
    }
    return out;
}

inline std::string turret_header_text(const Game& g, int id) {
    const auto xy = g.site_xy(id);
    std::ostringstream s;
    s << "HEXARENA_TURRET 1\n" << id << ' ' << xy[0] << ' ' << -xy[1] << ' '
      << g.cfg.walls.size() << ' ' << g.cfg.payload.ledges.size() << '\n';
    for (const auto& w : g.cfg.walls)
        s << w.x0 << ' ' << -w.y1 << ' ' << w.x1 << ' ' << -w.y0 << '\n';
    for (const auto& e : g.cfg.payload.ledges)
        s << e[0] << ' ' << -e[1] << ' ' << e[2] << ' ' << -e[3] << ' ' << -e[4] << '\n';
    return s.str();
}

inline std::string turret_frame_text(const Game& g, int id) {
    const auto& site = g.site[id];
    std::ostringstream s;
    s << g.t << ' ' << site.hp << ' ' << std::max<i64>(0, site.ready - g.t) << ' '
      << site.burst << ' ' << g.cart_x << ' ' << -g.cart_y << ' ' << g.cart_progress << '\n';
    for (int p = 0; p < 5; ++p) {
        const auto& u = g.units[p];
        if (!u.alive || (site.owner >= 0 && g.hidden_for(g.units[site.owner], u))) {
            s << "0 0 0 0 0 0 0 0 0 0 0\n";
            continue;
        }
        s << "1 " << u.x << ' ' << -u.y << ' ' << u.hp << ' ' << u.shield << ' '
          << u.lo.body << ' ' << u.lo.main_w << ' ' << u.invuln_t << ' ' << u.deflect_t
          << ' ' << u.stun_t << ' ' << int(g.in_own_spawn(u)) << '\n';
    }
    return s.str();
}

inline bool parse_turret_angle(const std::string& line, i64& out_raw_order) {
    std::istringstream iss(line);
    i64 val = -2;
    std::string extra;
    if (!(iss >> val) || (iss >> extra)) return false;
    if (val == -1) {
        out_raw_order = -1;
        return true;
    }
    if (val >= 0 && val < 360000) {
        out_raw_order = mirror_mdeg(val);
        return true;
    }
    return false;
}

inline std::string map_json_for_mode(Mode mode, const Game& g) {
    if (mode == Mode::Classic) return g.map_json();
    return hexarena_proto::protocol_v3_map_json(mode, g);
}

inline std::string bot_init_header(
    Mode mode, const Config& cfg, int abs_slot, i64 step_ms, i64 first_ms,
    const SeriesHistory& hist = SeriesHistory{}) {
    if (mode == Mode::Classic) {
        return protocol_header(cfg, abs_slot < 3 ? 0 : 1, abs_slot % 3, step_ms, first_ms, hist);
    }
    return hexarena_proto::protocol_v3_header(mode, cfg, abs_slot, step_ms, first_ms, hist);
}

inline std::string bot_draft_loadouts(Mode mode, const std::array<Loadout, 6>& los, int abs_slot) {
    if (mode == Mode::Classic) return protocol_loadouts_arr(los, abs_slot);
    return hexarena_proto::protocol_v3_loadouts(mode, los, abs_slot);
}

inline std::string bot_draft_msgs(Mode mode, const std::array<i64, 6>& msgs, int abs_slot) {
    if (mode == Mode::Classic) return protocol_draft_msgs(msgs, abs_slot);
    return hexarena_proto::protocol_v3_draft_msgs(mode, msgs, abs_slot);
}

inline std::string bot_final_loadouts(Mode mode, const Game& g, int abs_slot) {
    if (mode == Mode::Classic) return protocol_loadouts(g, abs_slot);
    std::array<Loadout, 6> los{};
    for (int p = 0; p < 6; ++p) los[size_t(p)] = g.units[size_t(p)].lo;
    return hexarena_proto::protocol_v3_loadouts(mode, los, abs_slot);
}

inline std::string bot_step_obs(Mode mode, const Game& g, int abs_slot, size_t payload_notice_cursor) {
    if (mode == Mode::Classic) return protocol_step(g.observe(abs_slot));
    return hexarena_proto::protocol_v3_step(mode, g, abs_slot, payload_notice_cursor);
}

inline Action parse_bot_action(Mode mode, const std::string& line) {
    Action a = parse_action(line);
    if (!a.ok) return Action{};
    if (mode == Mode::Classic) return a;
    auto mapped = hexarena_proto::map_unified_action(mode, a);
    return mapped.valid ? mapped.engine_action : Action{};
}

}  // namespace hexarena_online
