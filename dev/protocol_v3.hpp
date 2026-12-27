// protocol_v3.hpp — HexArena 3 unified protocol serializer, map loader, and action router.
// Shared directly by runner/hexarena_runner.cpp and HexArena_Online.
//
// Legacy compatibility: when mode == Classic and --legacy-proto is passed,
// hexarena_runner calls hexarena::protocol_header / protocol_step (HEXARENA3V3 2) verbatim.
#pragma once

#include "hexarena.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace hexarena_proto {

using hexarena::i64;

enum class Mode : int {
    Classic = 0,
    Payload = 1,
    Crown = 2,
};

enum class CoordMode : int {
    TeamMirrorY = 0,
    WorldAbs = 1,
};

constexpr int PROTO_VERSION = 3;
constexpr int PROTO_SCHEMA_REV = 1;

// Unified extension action IDs across all modes (0..8 match classic v3.4).
constexpr i64 ACT_FACILITY = 9;   // arg0 = pad (0/1/2), arg1 = x, arg2 = y
constexpr i64 ACT_REBUILD = 10;   // arg0 = pad (0/1/2), arg1 = 0, arg2 = 0

constexpr int PAYLOAD_DISABLED_SLOT = 5;
constexpr int MORTAR_PAD_ID = 2;

inline const char* mode_name(Mode m) {
    switch (m) {
        case Mode::Classic: return "classic";
        case Mode::Payload: return "payload";
        case Mode::Crown: return "crown";
    }
    return "unknown";
}

inline bool parse_mode(const std::string& s, Mode& out) {
    if (s == "classic") { out = Mode::Classic; return true; }
    if (s == "payload") { out = Mode::Payload; return true; }
    if (s == "crown") { out = Mode::Crown; return true; }
    return false;
}

inline CoordMode mode_coord(Mode m) {
    return m == Mode::Crown ? CoordMode::WorldAbs : CoordMode::TeamMirrorY;
}

inline int mode_team_count(Mode m) {
    return m == Mode::Crown ? 3 : 2;
}

inline int mode_active_seats(Mode m) {
    return m == Mode::Payload ? 5 : 6;
}

inline bool slot_active(Mode m, int abs_slot) {
    if (abs_slot < 0 || abs_slot >= 6) return false;
    return !(m == Mode::Payload && abs_slot == PAYLOAD_DISABLED_SLOT);
}

inline int slot_team(Mode m, int abs_slot) {
    return m == Mode::Crown ? (abs_slot / 2) : (abs_slot < 3 ? 0 : 1);
}

inline int slot_in_team(Mode m, int abs_slot) {
    return m == Mode::Crown ? (abs_slot % 2) : (abs_slot % 3);
}

inline std::array<int, 6> viewer_order(Mode m, int self_slot) {
    std::array<int, 6> order{0, 1, 2, 3, 4, 5};
    if (m == Mode::Crown) return order;
    const int my_team = slot_team(m, self_slot);
    order[0] = self_slot;
    int k = 1;
    for (int p = 0; p < 6; ++p)
        if (p != self_slot && slot_team(m, p) == my_team) order[k++] = p;
    for (int p = 0; p < 6; ++p)
        if (slot_team(m, p) != my_team) order[k++] = p;
    return order;
}

inline int abs_to_vis(Mode m, int self_slot, int abs_slot) {
    if (abs_slot < 0 || abs_slot >= 6) return -1;
    const auto ord = viewer_order(m, self_slot);
    for (int i = 0; i < 6; ++i) {
        if (ord[size_t(i)] == abs_slot) return i;
    }
    return -1;
}

// ---------- Mode Map Loaders ----------

inline void load_payload_map_json(const std::string& map_path, hexarena::Config& c, bool mirror) {
    using namespace hexarena;
    std::ifstream f(map_path, std::ios::binary);
    if (!f) throw std::runtime_error("payload map: cannot open " + map_path);
    std::string data((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
    size_t pos = (data.compare(0, 3, "\xEF\xBB\xBF") == 0) ? 3 : 0;

    auto skip = [&]() {
        while (pos < data.size() && (data[pos] == ' ' || data[pos] == '\t' || data[pos] == '\r' || data[pos] == '\n')) ++pos;
    };
    auto take = [&](char ch) -> bool {
        skip();
        if (pos < data.size() && data[pos] == ch) { ++pos; return true; }
        return false;
    };
    auto expect = [&](char ch) {
        if (!take(ch)) throw std::runtime_error(std::string("payload map: expected '") + ch + "'");
    };
    auto read_str = [&]() -> std::string {
        expect('"');
        std::string out;
        while (pos < data.size() && data[pos] != '"') {
            if (data[pos] == '\\' && pos + 1 < data.size()) ++pos;
            out.push_back(data[pos++]);
        }
        expect('"');
        return out;
    };
    auto read_i64 = [&]() -> i64 {
        skip();
        size_t s = pos;
        if (pos < data.size() && data[pos] == '-') ++pos;
        while (pos < data.size() && data[pos] >= '0' && data[pos] <= '9') ++pos;
        if (pos == s || (pos == s + 1 && data[s] == '-')) throw std::runtime_error("payload map: expected integer");
        return std::stoll(data.substr(s, pos - s));
    };
    auto read_bool = [&]() -> bool {
        skip();
        if (data.compare(pos, 4, "true") == 0) { pos += 4; return true; }
        if (data.compare(pos, 5, "false") == 0) { pos += 5; return false; }
        throw std::runtime_error("payload map: expected boolean");
    };
    auto read_vec_i64 = [&](size_t n) -> std::vector<i64> {
        expect('[');
        std::vector<i64> v;
        if (!take(']')) {
            do { v.push_back(read_i64()); } while (take(','));
            expect(']');
        }
        if (v.size() != n) throw std::runtime_error("payload map: array length mismatch");
        return v;
    };
    auto read_mat_i64 = [&](size_t cols) -> std::vector<std::vector<i64>> {
        expect('[');
        std::vector<std::vector<i64>> m;
        if (!take(']')) {
            do { m.push_back(read_vec_i64(cols)); } while (take(','));
            expect(']');
        }
        return m;
    };

    c.walls.clear();
    c.waters.clear();
    c.payload.gates.clear();
    c.payload.towers.clear();
    c.payload.ledges.clear();
    c.payload.track.clear();

    expect('{');
    if (!take('}')) {
        do {
            const std::string key = read_str();
            expect(':');
            if (key == "mode" || key == "name") {
                (void)read_str();
            } else if (key == "v3") {
                c.payload.v3 = read_bool();
            } else if (key == "tower_range") {
                c.payload.tower_range = read_i64();
            } else if (key == "walls") {
                for (const auto& q : read_mat_i64(4)) c.walls.push_back({q[0], q[1], q[2], q[3]});
            } else if (key == "waters") {
                for (const auto& q : read_mat_i64(4)) c.waters.push_back({q[0], q[1], q[2], q[3]});
            } else if (key == "hp_item") {
                auto q = read_vec_i64(2); c.hp_item_x = q[0]; c.hp_item_y = q[1];
            } else if (key == "sp_item") {
                auto q = read_vec_i64(2); c.sp_item_x = q[0]; c.sp_item_y = q[1];
            } else if (key == "towers") {
                for (const auto& q : read_mat_i64(2)) c.payload.towers.push_back({q[0], q[1]});
            } else if (key == "mortar") {
                auto q = read_vec_i64(2); c.payload.mortar = {q[0], q[1]};
            } else if (key == "ledges") {
                for (const auto& q : read_mat_i64(5)) c.payload.ledges.push_back({q[0], q[1], q[2], q[3], q[4]});
            } else if (key == "track") {
                for (const auto& q : read_mat_i64(2)) c.payload.track.push_back({q[0], q[1]});
            } else {
                throw std::runtime_error("payload map: unknown key " + key);
            }
        } while (take(','));
        expect('}');
    }
    if (c.payload.track.size() < 2) throw std::runtime_error("payload map: track must have >= 2 points");
    if (mirror) {
        for (auto& g : c.payload.gates) { auto x = g.x0; g.x0 = -g.x1; g.x1 = -x; }
        for (auto& q : c.payload.track) q[0] = -q[0];
        for (auto& q : c.payload.towers) q[0] = -q[0];
        c.payload.mortar[0] = -c.payload.mortar[0];
        for (auto& l : c.payload.ledges) { l[0] = -l[0]; l[2] = -l[2]; l[4] = -l[4]; }
        for (auto* grp : {&c.walls, &c.waters})
            for (auto& w : *grp) { auto a = w.x0; w.x0 = -w.x1; w.x1 = -a; }
        c.hp_item_x = -c.hp_item_x;
        c.sp_item_x = -c.sp_item_x;
    }
}

inline hexarena::Config build_payload_config(int variant = 14, bool mirror = false, const std::string& map_path = "") {
    using namespace hexarena;
    Config c;
    c.steps = 2400;
    c.payload.enabled = true;
    c.payload.mirror = mirror;
    if (!map_path.empty()) {
        auto& p = c.payload;
        p.v3 = true;
        p.tower_range = 65000;
        p.variant = variant;
        p.use_mortar = (variant != 15 && variant != 16);
        p.use_guns = (variant != 16);
        p.mortar_reveal_delay = (variant == 21 ? 20 : 0);
        load_payload_map_json(map_path, c, mirror);
        return c;
    }
    if (variant >= 14) {
        #include "v3map.inc"
    }
    // Fallback for legacy variants (< 14) kept identical to escort.hpp
    c.payload.track = {{0, -53000}, {-10500, -26000}, {-10500, -9500}, {11500, 12000}, {11500, 31000}, {0, 57000}};
    c.waters = {};
    c.walls = {{-35500, -42000, -23500, -36000}, {21500, -24500, 28500, -16500},
               {-29500, 16500, -20000, 26500}, {28500, 19000, 34000, 34500}};
    c.hp_item_x = -25500; c.hp_item_y = 0;
    c.sp_item_x = 28000; c.sp_item_y = 0;
    if (mirror) {
        for (auto& g : c.payload.gates) { auto x = g.x0; g.x0 = -g.x1; g.x1 = -x; }
        for (auto& q : c.payload.track) q[0] = -q[0];
        for (auto& q : c.payload.towers) q[0] = -q[0];
        for (auto* grp : {&c.walls, &c.waters})
            for (auto& w : *grp) { auto a = w.x0; w.x0 = -w.x1; w.x1 = -a; }
        c.hp_item_x = -c.hp_item_x;
        c.sp_item_x = -c.sp_item_x;
    }
    return c;
}

inline hexarena::Config build_crown_config(const std::string& map_path, int gate = 1, int traits = 15, i64 steps = 3000) {
    using namespace hexarena;
    Config c;
    c.crown = true;
    c.crown_damage = (traits & 1) != 0;
    c.crown_cooldown = (traits & 2) != 0;
    c.crown_sustain = (traits & 4) != 0;
    if (!(traits & 8)) c.crown_pickup_points = 0;
    c.steps = steps;
    c.zone_r = 0;
    c.walls.clear();
    c.waters.clear();
    c.crown_gates = {{0, -65000, 15000, gate == 0}, {56292, 32500, 15000, gate == 0}, {-56292, 32500, 15000, gate == 0}};
    if (map_path.empty()) return c;

    std::ifstream f(map_path);
    if (!f) throw std::runtime_error("crown map: cannot open " + map_path);
    c.crown_gates.clear();
    c.walls.clear();
    int axes = 0;
    std::string line;
    auto check = [](bool ok, const char* msg) {
        if (!ok) throw std::runtime_error(std::string("crown map: ") + msg);
    };
    while (std::getline(f, line)) {
        auto pos = line.find('#');
        if (pos != std::string::npos) line.resize(pos);
        std::istringstream i(line);
        std::string word, junk;
        if (!(i >> word)) continue;
        i64 x, y, z, w;
        if (word == "lake") {
            auto& L = c.lake;
            check(bool(i >> L.cx >> L.cy >> L.inner >> L.outer >> L.bridge_half), "invalid lake");
            check(L.inner >= 15000 && L.outer > L.inner + 6000 && L.outer <= 65000 && L.bridge_half >= 2000 && L.bridge_half < 10000, "lake bounds");
            L.on = true;
            c.crown_boost_enabled = true;
        } else if (word == "bridges") {
            check(bool(i >> x >> y >> z), "invalid bridges");
            check(x >= 0 && z < 360000 && y - x >= 60000 && z - y >= 60000 && 360000 + x - z >= 60000, "bridge angles");
            c.lake.bridges(x, y, z);
        } else if (word == "equal_edge_spawns") {
            check(!c.lake.equal_edge_spawns, "duplicate equal_edge_spawns");
            c.lake.equal_edge_spawns = true;
        } else if (word == "mortar") {
            check(bool(i >> c.lake.mx >> c.lake.my), "invalid mortar");
        } else if (word == "grass") {
            check(bool(i >> x >> y >> z >> w), "invalid grass");
            check(z > 0 && z <= 20000 && w > 0 && w <= 20000, "grass bounds");
            c.lake.grass.push_back({x, y, z, w});
        } else if (word == "no_items") {
            check(++axes == 1, "duplicate item directive");
            c.hp_item_first = c.sp_item_first = 1000000;
        } else if (word == "gate") {
            std::string gm;
            check(bool(i >> x >> y >> z >> gm), "invalid gate");
            check(iabs(x) <= 100000 && iabs(y) <= 86600 && z >= 3000 && z <= 22000, "gate bounds");
            check(gm == "scenario" || gm == "unit_out_bullet_out" || gm == "unit_out_bullet_block", "gate mode");
            c.crown_gates.push_back({x, y, z, gm == "scenario" ? gate == 0 : gm == "unit_out_bullet_out"});
        } else if (word == "wall") {
            check(bool(i >> x >> y >> z >> w), "invalid wall");
            check(x < z && y < w && x >= -100000 && z <= 100000 && y >= -86600 && w <= 86600, "wall bounds");
            c.walls.push_back({x, y, z, w});
        } else if (word == "ring_squares") {
            check(bool(i >> x >> y >> z >> w), "invalid ring_squares");
            check(x >= 1 && x <= 60 && y >= 0 && y <= 80000 && z >= 100 && z <= 15000 && iabs(w) <= 360000, "ring bounds");
            for (int n = 0; n < x; ++n) {
                auto a = w + n * 360000 / x;
                auto xx = tdiv(y * cos_mdeg(a), TRIG_SCALE), yy = tdiv(y * sin_mdeg(a), TRIG_SCALE);
                c.walls.push_back({xx - z, yy - z, xx + z, yy + z});
            }
        } else if (word == "item_axis") {
            check(bool(i >> x >> y), "invalid item_axis");
            check(++axes == 1 && x > 0 && x < 80000 && iabs(y) <= 360000, "item_axis bounds");
            auto a = y;
            c.hp_item_x = tdiv(x * cos_mdeg(a), TRIG_SCALE);
            c.hp_item_y = tdiv(x * sin_mdeg(a), TRIG_SCALE);
            c.sp_item_x = -c.hp_item_x;
            c.sp_item_y = -c.hp_item_y;
        } else {
            check(false, "unknown directive");
        }
        check(!(i >> junk), "trailing tokens");
    }
    check(c.crown_gates.size() == 3 && axes == 1, "expected 3 gates and 1 item directive");
    return c;
}

// ---------- Confirmed Security Redaction ----------

inline int redact_crown_holder(const hexarena::Game& g, int viewer_slot) {
    if (g.crown_holder < 0 || g.crown_holder >= 6) return -1;
    if (viewer_slot < 0 || viewer_slot >= 6) return -1;
    return g.hidden_for(g.units[viewer_slot], g.units[g.crown_holder]) ? -1 : g.crown_holder;
}

// ---------- Unified Action Routing ----------

struct MappedAction {
    bool valid = true;
    const char* reject_reason = nullptr;
    hexarena::Action engine_action{};
};

inline MappedAction map_unified_action(Mode mode, const hexarena::Action& in) {
    MappedAction out;
    out.engine_action = in;
    if (!in.ok) {
        out.valid = false;
        out.reject_reason = "parse_error";
        out.engine_action = hexarena::Action{};
        return out;
    }
    if (in.kind >= 0 && in.kind <= 8) {
        return out;
    }
    if (mode == Mode::Classic) {
        out.valid = false;
        out.reject_reason = "unknown_act";
        out.engine_action = hexarena::Action{};
        return out;
    }
    if (mode == Mode::Payload) {
        if (in.kind == ACT_FACILITY) {
            if (in.arg0 < 0 || in.arg0 > 2) {
                out.valid = false;
                out.reject_reason = "invalid_pad";
                out.engine_action = hexarena::Action{};
            }
            // Engine mirrors arg2 for team 1 when kind == 9.
            return out;
        }
        if (in.kind == ACT_REBUILD) {
            if (in.arg0 < 0 || in.arg0 > 2) {
                out.valid = false;
                out.reject_reason = "invalid_pad";
                out.engine_action = hexarena::Action{};
                return out;
            }
            out.engine_action.kind = 9;
            out.engine_action.arg1 = 0;
            out.engine_action.arg2 = 0;
            return out;
        }
        out.valid = false;
        out.reject_reason = "unknown_act";
        out.engine_action = hexarena::Action{};
        return out;
    }
    // Mode::Crown
    if (in.kind == ACT_FACILITY) {
        if (in.arg0 != MORTAR_PAD_ID) {
            out.valid = false;
            out.reject_reason = "invalid_pad";
            out.engine_action = hexarena::Action{};
            return out;
        }
        out.engine_action.kind = 9;
        out.engine_action.arg0 = in.arg1;
        out.engine_action.arg1 = in.arg2;
        out.engine_action.arg2 = 0;
        return out;
    }
    if (in.kind == ACT_REBUILD) {
        if (in.arg0 != MORTAR_PAD_ID) {
            out.valid = false;
            out.reject_reason = "invalid_pad";
            out.engine_action = hexarena::Action{};
            return out;
        }
        out.engine_action.kind = 10;
        out.engine_action.arg0 = 0;
        out.engine_action.arg1 = 0;
        out.engine_action.arg2 = 0;
        return out;
    }
    out.valid = false;
    out.reject_reason = "unknown_act";
    out.engine_action = hexarena::Action{};
    return out;
}

// ---------- HEXARENA 3 <mode> Protocol Serializers ----------

inline std::string protocol_v3_header(
    Mode mode, const hexarena::Config& c, int abs_slot, i64 step_ms, i64 first_ms,
    const hexarena::SeriesHistory& hist = hexarena::SeriesHistory{}) {
    const int n_teams = mode_team_count(mode);
    const int n_active = mode_active_seats(mode);
    const int tm = slot_team(mode, abs_slot);
    const int sit = slot_in_team(mode, abs_slot);
    const int coord = int(mode_coord(mode));
    const i64 ysign = (mode != Mode::Crown && tm == 1) ? -1 : 1;

    const auto order = viewer_order(mode, abs_slot);
    std::string mask(6, '1');
    for (int i = 0; i < 6; ++i) mask[size_t(i)] = slot_active(mode, order[size_t(i)]) ? '1' : '0';

    std::vector<std::string> ext;
    if (mode == Mode::Payload) {
        ext.push_back("VARIANT " + std::to_string(c.payload.variant) + " " +
                      std::to_string(c.payload.mirror ? 1 : 0) + " " + std::to_string(tm));
        ext.push_back("ITEM_POS " + std::to_string(c.hp_item_x) + " " + std::to_string(ysign * c.hp_item_y) + " " +
                      std::to_string(c.sp_item_x) + " " + std::to_string(ysign * c.sp_item_y));
        ext.push_back("TRACK " + std::to_string(c.payload.track.size()));
        for (const auto& q : c.payload.track) {
            ext.push_back(std::to_string(q[0]) + " " + std::to_string(ysign * q[1]));
        }
        ext.push_back("LEDGE " + std::to_string(c.payload.ledges.size()));
        for (const auto& e : c.payload.ledges) {
            ext.push_back(std::to_string(e[0]) + " " + std::to_string(ysign * e[1]) + " " +
                          std::to_string(e[2]) + " " + std::to_string(ysign * e[3]) + " " +
                          std::to_string(ysign * e[4]));
        }
        ext.push_back("SITES 3");
        for (int id = 0; id < 2 && id < int(c.payload.towers.size()); ++id) {
            ext.push_back(std::to_string(id) + " " + std::to_string(c.payload.towers[id][0]) + " " +
                          std::to_string(ysign * c.payload.towers[id][1]) + " 0");
        }
        ext.push_back("2 " + std::to_string(c.payload.mortar[0]) + " " +
                      std::to_string(ysign * c.payload.mortar[1]) + " 1");
        ext.push_back("MORTAR_SPEC " + std::to_string(hexarena::Game::MORTAR_RADIUS) + " " +
                      std::to_string(hexarena::Game::MORTAR_FLIGHT) + " " +
                      std::to_string(c.payload.mortar_reveal_delay));
    } else if (mode == Mode::Crown) {
        if (c.lake.on) {
            ext.push_back("LAKE " + std::to_string(c.lake.cx) + " " + std::to_string(c.lake.cy) + " " +
                          std::to_string(c.lake.inner) + " " + std::to_string(c.lake.outer) + " " +
                          std::to_string(c.lake.bridge_half) + " " +
                          std::to_string(c.lake.angles[0]) + " " + std::to_string(c.lake.angles[1]) + " " +
                          std::to_string(c.lake.angles[2]));
        }
        ext.push_back("GATES " + std::to_string(c.crown_gates.size()));
        for (const auto& gt : c.crown_gates) {
            ext.push_back(std::to_string(gt.x) + " " + std::to_string(gt.y) + " " +
                          std::to_string(gt.r) + " " + std::to_string(gt.projectile_out ? 1 : 0));
        }
        ext.push_back("GRASS " + std::to_string(c.lake.grass.size()));
        for (const auto& gr : c.lake.grass) {
            ext.push_back(std::to_string(gr.x) + " " + std::to_string(gr.y) + " " +
                          std::to_string(gr.rx) + " " + std::to_string(gr.ry));
        }
        if (c.lake.on && c.lake.mortar) {
            ext.push_back("MORTAR " + std::to_string(c.lake.mx) + " " + std::to_string(c.lake.my) + " " +
                          std::to_string(hexarena::Game::MORTAR_RADIUS) + " " +
                          std::to_string(hexarena::Game::MORTAR_FLIGHT) + " " +
                          std::to_string(c.lake.mortar_lead));
        }
        if (c.crown_boost_enabled) {
            ext.push_back("BOOST_POS " + std::to_string(c.crown_boost_x) + " " + std::to_string(c.crown_boost_y) + " " +
                          std::to_string(c.item_r) + " " + std::to_string(c.crown_boost_first) + " " +
                          std::to_string(c.crown_boost_respawn));
        }
    }

    std::string out;
    char b[512];
    int n = std::snprintf(
        b, sizeof b,
        "HEXARENA %d %s %d\n"
        "%lld %lld %lld %lld %lld %lld %lld %lld %lld %lld\n"
        "%d %d %d %d %d %lld %lld %d\n"
        "%s\n"
        "%zu %zu\n",
        PROTO_VERSION, mode_name(mode), PROTO_SCHEMA_REV,
        c.steps, c.hex_r, c.hex_h, c.spawn_r, c.zone_x, ysign * c.zone_y, c.zone_r,
        c.hp_item_x, c.sp_item_x, c.item_r,
        tm, sit, abs_slot, n_teams, n_active, step_ms, first_ms, coord,
        mask.c_str(),
        c.walls.size(), c.waters.size());
    out.append(b, size_t(n));
    for (const auto& r : c.walls) {
        const i64 y0 = ysign == 1 ? r.y0 : -r.y1;
        const i64 y1 = ysign == 1 ? r.y1 : -r.y0;
        out += std::to_string(r.x0) + " " + std::to_string(y0) + " " + std::to_string(r.x1) + " " + std::to_string(y1) + "\n";
    }
    for (const auto& r : c.waters) {
        const i64 y0 = ysign == 1 ? r.y0 : -r.y1;
        const i64 y1 = ysign == 1 ? r.y1 : -r.y0;
        out += std::to_string(r.x0) + " " + std::to_string(y0) + " " + std::to_string(r.x1) + " " + std::to_string(y1) + "\n";
    }
    out += std::to_string(ext.size()) + "\n";
    for (const auto& ln : ext) out += ln + "\n";

    // Fixed history block (prev scores + 6 prev loadouts in viewer order)
    out += std::to_string(hist.round_idx) + " " + std::to_string(n_teams);
    for (int t = 0; t < n_teams; ++t) {
        out += " " + std::to_string(hist.has_prev && t < 3 ? hist.prev_score[t] : -1);
    }
    out += "\n";
    for (int i = 0; i < 6; ++i) {
        const int p = order[size_t(i)];
        if (!hist.has_prev || !slot_active(mode, p)) {
            out += "-1 -1 -1 -1 -1 -1\n";
        } else {
            const auto& lo = hist.prev_los[size_t(p)];
            out += std::to_string(lo.body) + " " + std::to_string(lo.main_w) + " " + std::to_string(lo.sub_w) + " " +
                   std::to_string(lo.move_s) + " " + std::to_string(lo.def_s) + " " + std::to_string(lo.ult_s) + "\n";
        }
    }
    return out;
}

inline std::string protocol_v3_loadouts(Mode mode, const std::array<hexarena::Loadout, 6>& los, int abs_slot) {
    const auto order = viewer_order(mode, abs_slot);
    std::string out;
    for (int i = 0; i < 6; ++i) {
        const int p = order[size_t(i)];
        if (!slot_active(mode, p)) {
            out += "-1 -1 -1 -1 -1 -1\n";
        } else {
            const auto& lo = los[size_t(p)];
            out += std::to_string(lo.body) + " " + std::to_string(lo.main_w) + " " + std::to_string(lo.sub_w) + " " +
                   std::to_string(lo.move_s) + " " + std::to_string(lo.def_s) + " " + std::to_string(lo.ult_s) + "\n";
        }
    }
    return out;
}

inline std::string protocol_v3_draft_msgs(Mode mode, const std::array<i64, 6>& msgs, int abs_slot) {
    const auto order = viewer_order(mode, abs_slot);
    const int my_team = slot_team(mode, abs_slot);
    i64 out_m[3] = {-1, -1, -1};
    int k = 0;
    for (int i = 0; i < 6 && k < 3; ++i) {
        const int p = order[size_t(i)];
        if (slot_active(mode, p) && slot_team(mode, p) == my_team) {
            out_m[k++] = msgs[size_t(p)];
        }
    }
    return std::to_string(out_m[0]) + " " + std::to_string(out_m[1]) + " " + std::to_string(out_m[2]) + "\n";
}

inline std::string protocol_v3_step(
    Mode mode, const hexarena::Game& g, int abs_slot, size_t payload_notice_cursor = 0) {
    const hexarena::Obs o = g.observe(abs_slot);
    const int n_teams = mode_team_count(mode);
    const i64 ysign = (mode != Mode::Crown && slot_team(mode, abs_slot) == 1) ? -1 : 1;

    std::vector<std::string> ext;
    if (mode == Mode::Payload) {
        // STRICT ISOLATION: cart_a / cart_d are NEVER serialized here!
        ext.push_back("CART " + std::to_string(g.cart_x) + " " + std::to_string(ysign * g.cart_y) + " " +
                      std::to_string(g.cfg.payload.body) + " " + std::to_string(g.cfg.payload.radius) + " " +
                      std::to_string(g.cart_progress) + " " + std::to_string(g.cart_best) + " " +
                      std::to_string(g.cart_finished) + " " + std::to_string(g.cart_slow_remaining()));
        for (int id = 0; id < 3; ++id) {
            const int owner_vis = g.site[id].owner >= 0 ? abs_to_vis(mode, abs_slot, g.site[id].owner) : -1;
            const int kind = id == 2 ? 1 : 0;
            ext.push_back("SITE " + std::to_string(id) + " " + std::to_string(kind) + " " +
                          std::to_string(g.site[id].hp) + " " + std::to_string(g.site[id].ready) + " " +
                          std::to_string(owner_vis));
        }
        for (int actor = 0; actor < 5; ++actor) {
            const auto& ch = g.channels[actor];
            if (ch.n > 0) ext.push_back("REPAIR " + std::to_string(abs_to_vis(mode, abs_slot, actor)) +
                " " + std::to_string(ch.pad) + " " + std::to_string(ch.n) +
                " " + std::to_string(hexarena::Game::MORTAR_REBUILD_TICKS));
        }
        for (size_t k = payload_notice_cursor; k < g.notices.size(); ++k) {
            const auto& nt = g.notices[k];
            const int who_vis = nt.who >= 0 ? abs_to_vis(mode, abs_slot, nt.who) : -1;
            ext.push_back("NOTICE " + std::to_string(nt.tick) + " " + std::to_string(nt.phase) + " " +
                          std::to_string(nt.x) + " " + std::to_string(ysign * nt.y) + " " +
                          std::to_string(nt.radius) + " " + std::to_string(who_vis));
        }
    } else if (mode == Mode::Crown) {
        // CONFIRMED SECURITY RULE: redact holder to -1 when hidden by grass or stealth!
        const int pub_holder = redact_crown_holder(g, abs_slot);
        ext.push_back("CROWN " + std::to_string(g.crown_x) + " " + std::to_string(g.crown_y) + " " +
                      std::to_string(pub_holder) + " " +
                      std::to_string(g.crown_hold[0]) + " " + std::to_string(g.crown_hold[1]) + " " +
                      std::to_string(g.crown_hold[2]));
        const int mstate = (g.cfg.lake.on && g.cfg.lake.mortar) ? g.mortar_stage() : 0;
        const int mowner = mstate ? g.m_owner : -1;
        const i64 mx = (mstate == 2) ? g.m_x : 0;
        const i64 my = (mstate == 2) ? g.m_y : 0;
        const i64 mr = (mstate == 2) ? hexarena::Game::MORTAR_RADIUS : 0;
        const i64 mcd = std::max<i64>(0, g.m_next - g.t);
        ext.push_back("MORTAR " + std::to_string(mstate) + " " + std::to_string(g.m_hp) + " " +
                      std::to_string(mcd) + " " + std::to_string(mowner) + " " +
                      std::to_string(mx) + " " + std::to_string(my) + " " + std::to_string(mr));
        if (g.cfg.crown_boost_enabled) {
            ext.push_back("BOOST " + std::to_string(g.crown_boost.active ? 1 : 0) + " " +
                          std::to_string(g.crown_boost.timer) + " " +
                          std::to_string(g.crown_boost.x) + " " + std::to_string(g.crown_boost.y));
        }
    }

    std::string out;
    out += std::to_string(o.t) + " " + std::to_string(o.left) + " " + std::to_string(n_teams);
    if (mode == Mode::Crown) {
        for (int i = 0; i < 3; ++i) out += " " + std::to_string(g.score[i]);
    } else {
        out += " " + std::to_string(o.my_score) + " " + std::to_string(o.opp_score);
    }
    char hdr[160];
    int hn = std::snprintf(hdr, sizeof hdr, " %d %lld %d %lld %d %lld %zu %zu\n",
                           o.zone_owner, o.zone_prog, o.hp_item_on, o.hp_item_timer,
                           o.sp_item_on, o.sp_item_timer, o.projs.size(), ext.size());
    out.append(hdr, size_t(hn));

    for (int i = 0; i < 6; ++i) {
        const auto& u = o.units[i];
        char ub[512];
        int un = std::snprintf(
            ub, sizeof ub,
            "%d %d %d %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %d %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld",
            u.vis_slot, u.team, u.visible, i64(u.alive), u.x, u.y, u.dir, u.hp, u.max_hp, u.shield, u.sp,
            u.stun_t, u.windup_t, u.windup_kind, u.recovery_t, u.dash_t, u.laser_t, u.deflect_t, u.invuln_t, u.unstop_t, u.stealth_t,
            u.respawn_t, u.bless_t, u.cd_main, u.cd_sub, u.cd_gcd, u.cd_skill, u.cd_move, u.cd_def);
        out.append(ub, size_t(un));
        char tb[320];
        int tn = std::snprintf(
            tb, sizeof tb,
            " %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld\n",
            u.bounty, u.msg, u.deflect_dir, u.windup_arg0, u.windup_arg1,
            u.slow_t, u.spawn_haste_t, u.overload_t, u.empower_blade_t, u.double_fire_cd,
            u.ult_target_cd[0], u.ult_target_cd[1], u.ult_target_cd[2], u.ult_target_cd[3],
            u.haste_t, u.phantom_t, u.double_ready_t, u.shield_t, u.growth_t, u.grievous_t);
        out.append(tb, size_t(tn));
    }
    for (const auto& pr : o.projs) {
        char pb[160];
        int pn = std::snprintf(pb, sizeof pb, "%d %d %lld %lld %lld %lld %lld %d\n",
                               pr.kind, pr.team, pr.x, pr.y, pr.vx, pr.vy, pr.radius, pr.target_slot);
        out.append(pb, size_t(pn));
    }
    for (const auto& ln : ext) out += ln + "\n";
    return out;
}

// ---------- Unified Replay MAP_JSON & Frame Extensions ----------

inline std::string protocol_v3_map_json(Mode mode, const hexarena::Game& g) {
    auto rects_json = [](const std::vector<hexarena::Rect>& rs) {
        std::string s = "[";
        for (size_t i = 0; i < rs.size(); ++i) {
            if (i) s += ',';
            s += "[" + std::to_string(rs[i].x0) + "," + std::to_string(rs[i].y0) + "," +
                 std::to_string(rs[i].x1) + "," + std::to_string(rs[i].y1) + "]";
        }
        return s + "]";
    };
    const auto& c = g.cfg;
    std::string s = "{\"mode\":\"";
    s += mode_name(mode);
    s += "\",\"hex_r\":" + std::to_string(c.hex_r) +
         ",\"hex_h\":" + std::to_string(c.hex_h) +
         ",\"spawn_r\":" + std::to_string(c.spawn_r) +
         ",\"zone\":{\"x\":" + std::to_string(c.zone_x) + ",\"y\":" + std::to_string(c.zone_y) + ",\"r\":" + std::to_string(c.zone_r) + "}" +
         ",\"items\":" + (mode == Mode::Crown && c.hp_item_first > 100000
             ? std::string("[]")
             : ("[{\"kind\":0,\"x\":" + std::to_string(c.hp_item_x) + ",\"y\":" + std::to_string(c.hp_item_y) + ",\"r\":" + std::to_string(c.item_r) +
                "},{\"kind\":1,\"x\":" + std::to_string(c.sp_item_x) + ",\"y\":" + std::to_string(c.sp_item_y) + ",\"r\":" + std::to_string(c.item_r) + "}]")) +
         ",\"walls\":" + rects_json(c.walls) +
         ",\"waters\":" + rects_json(c.waters);

    if (mode == Mode::Payload) {
        s += ",\"payload\":{\"variant\":" + std::to_string(c.payload.variant) +
             ",\"mirror\":" + (c.payload.mirror ? "true" : "false") +
             ",\"body\":" + std::to_string(c.payload.body) +
             ",\"radius\":" + std::to_string(c.payload.radius) +
             ",\"mortar\":[" + std::to_string(c.payload.mortar[0]) + "," + std::to_string(c.payload.mortar[1]) + "]" +
             ",\"mortar_spec\":{\"radius\":" + std::to_string(hexarena::Game::MORTAR_RADIUS) +
             ",\"flight\":" + std::to_string(hexarena::Game::MORTAR_FLIGHT) +
             ",\"reveal_delay\":" + std::to_string(c.payload.mortar_reveal_delay) + "},\"track\":[";
        for (size_t i = 0; i < c.payload.track.size(); ++i) {
            if (i) s += ',';
            s += "[" + std::to_string(c.payload.track[i][0]) + "," + std::to_string(c.payload.track[i][1]) + "]";
        }
        s += "],\"ledges\":[";
        for (size_t i = 0; i < c.payload.ledges.size(); ++i) {
            if (i) s += ',';
            const auto& e = c.payload.ledges[i];
            s += "[" + std::to_string(e[0]) + "," + std::to_string(e[1]) + "," + std::to_string(e[2]) + "," +
                 std::to_string(e[3]) + "," + std::to_string(e[4]) + "]";
        }
        s += "],\"towers\":[";
        for (size_t i = 0; i < c.payload.towers.size(); ++i) {
            if (i) s += ',';
            s += "[" + std::to_string(c.payload.towers[i][0]) + "," + std::to_string(c.payload.towers[i][1]) + "]";
        }
        s += "]}}";
    } else if (mode == Mode::Crown) {
        s += ",\"crown\":{\"lake\":{\"on\":" + std::string(c.lake.on ? "true" : "false") +
             ",\"cx\":" + std::to_string(c.lake.cx) + ",\"cy\":" + std::to_string(c.lake.cy) +
             ",\"inner\":" + std::to_string(c.lake.inner) + ",\"outer\":" + std::to_string(c.lake.outer) +
             ",\"bridge_half\":" + std::to_string(c.lake.bridge_half) +
             ",\"angles\":[" + std::to_string(c.lake.angles[0]) + "," + std::to_string(c.lake.angles[1]) + "," + std::to_string(c.lake.angles[2]) + "]}" +
             ",\"mortar\":[" + std::to_string(c.lake.mx) + "," + std::to_string(c.lake.my) + "]" +
             ",\"mortar_spec\":{\"radius\":" + std::to_string(hexarena::Game::MORTAR_RADIUS) +
             ",\"flight\":" + std::to_string(hexarena::Game::MORTAR_FLIGHT) +
             ",\"reveal_delay\":" + std::to_string(c.lake.mortar_lead) + "},\"gates\":[";
        for (size_t i = 0; i < c.crown_gates.size(); ++i) {
            if (i) s += ',';
            const auto& gt = c.crown_gates[i];
            s += "[" + std::to_string(gt.x) + "," + std::to_string(gt.y) + "," + std::to_string(gt.r) + "," + (gt.projectile_out ? "1" : "0") + "]";
        }
        s += "],\"grass\":[";
        for (size_t i = 0; i < c.lake.grass.size(); ++i) {
            if (i) s += ',';
            const auto& gr = c.lake.grass[i];
            s += "[" + std::to_string(gr.x) + "," + std::to_string(gr.y) + "," + std::to_string(gr.rx) + "," + std::to_string(gr.ry) + "]";
        }
        s += "],\"boost\":{\"enabled\":" + std::string(c.crown_boost_enabled ? "true" : "false") +
             ",\"x\":" + std::to_string(c.crown_boost_x) + ",\"y\":" + std::to_string(c.crown_boost_y) +
             ",\"r\":" + std::to_string(c.item_r) + ",\"first\":" + std::to_string(c.crown_boost_first) +
             ",\"respawn\":" + std::to_string(c.crown_boost_respawn) + "}}}";
    } else {
        s += "}";
    }
    return s;
}

inline std::string replay_v2_ext_lines(
    Mode mode, const hexarena::Game& g, size_t payload_notice_cursor = 0,
    i64 tick_offset = 0, const int* slot_map = nullptr, int half_idx = 0) {
    auto map_slot = [&](int s) -> int {
        if (s < 0 || s >= 6) return -1;
        return slot_map ? slot_map[s] : s;
    };
    const i64 rt = tick_offset + g.t;
    std::string out;
    if (mode == Mode::Payload) {
        const int atk_team = half_idx ? 1 : 0;
        const int def_team = 1 - atk_team;
        out += "CART " + std::to_string(rt) + " " + std::to_string(g.cart_x) + " " + std::to_string(g.cart_y) + " " +
               std::to_string(g.cart_progress) + " " + std::to_string(g.cart_best) + " " +
               std::to_string(g.cart_a) + " " + std::to_string(g.cart_d) + " " + std::to_string(g.cart_finished) + " " +
               std::to_string(atk_team) + " " + std::to_string(half_idx) + " " + std::to_string(g.cart_slow_remaining()) + "\n";
        for (int id = 0; id < 3; ++id) {
            out += "SITE " + std::to_string(rt) + " " + std::to_string(id) + " " +
                   std::to_string(g.site[id].hp) + " " + std::to_string(g.site[id].ready) + " " +
                   std::to_string(map_slot(g.site[id].owner)) + " " + std::to_string(def_team) + " " +
                   std::to_string(g.site[id].heading) + " " + std::to_string(g.site[id].generation) + "\n";
        }
        for (int actor = 0; actor < 5; ++actor) {
            const auto& ch = g.channels[actor];
            if (ch.n > 0) out += "REPAIR " + std::to_string(rt) + " " + std::to_string(map_slot(actor)) +
                " " + std::to_string(ch.pad) + " " + std::to_string(ch.n) +
                " " + std::to_string(hexarena::Game::MORTAR_REBUILD_TICKS) + "\n";
        }
        for (size_t k = payload_notice_cursor; k < g.notices.size(); ++k) {
            const auto& nt = g.notices[k];
            out += "NOTICE " + std::to_string(tick_offset + nt.tick) + " " + std::to_string(nt.phase) + " " +
                   std::to_string(nt.x) + " " + std::to_string(nt.y) + " " +
                   std::to_string(nt.radius) + " " + std::to_string(map_slot(nt.who)) + "\n";
        }
    } else if (mode == Mode::Crown) {
        out += "CROWN " + std::to_string(rt) + " " + std::to_string(g.crown_x) + " " + std::to_string(g.crown_y) + " " +
               std::to_string(g.crown_holder) + " " + std::to_string(g.score[0]) + " " +
               std::to_string(g.score[1]) + " " + std::to_string(g.score[2]) + " " +
               std::to_string(g.crown_hold[0]) + " " + std::to_string(g.crown_hold[1]) + " " +
               std::to_string(g.crown_hold[2]) + "\n";
        const int mstate = (g.cfg.lake.on && g.cfg.lake.mortar) ? g.mortar_stage() : 0;
        out += "MORTAR " + std::to_string(rt) + " " + std::to_string(mstate) + " " +
               std::to_string(g.m_hp) + " " + std::to_string(std::max<i64>(0, g.m_next - g.t)) + " " +
               std::to_string(mstate ? g.m_owner : -1) + " " +
               std::to_string(mstate == 2 ? g.m_x : 0) + " " + std::to_string(mstate == 2 ? g.m_y : 0) + " " +
               std::to_string(mstate == 2 ? hexarena::Game::MORTAR_RADIUS : 0) + "\n";
        if (g.cfg.crown_boost_enabled) {
            out += "BOOST " + std::to_string(rt) + " " + std::to_string(g.crown_boost.active ? 1 : 0) + " " +
                   std::to_string(g.crown_boost.timer) + " " +
                   std::to_string(g.crown_boost.x) + " " + std::to_string(g.crown_boost.y) + "\n";
        }
    }
    return out;
}

}  // namespace hexarena_proto
