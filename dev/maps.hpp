#pragma once
#include "protocol_v3.hpp"

// Official maps for Classic (default/riverside/crosshair), Payload (v3), and Crown (lake-v3b).
// Self-contained (no filesystem I/O required) so both native server_engine and browser Wasm match identically.
inline bool select_map(hexarena::Config& cfg, const std::string& id) {
    if (id == "default") return true;
    if (id == "riverside") {
        cfg.hex_r = 100000;
        cfg.hex_h = 86600;
        cfg.spawn_r = 18000;
        cfg.zone_x = -28500;
        cfg.zone_y = 0;
        cfg.zone_r = 18000;
        cfg.item_r = 2500;
        cfg.hp_item_x = -85000;
        cfg.hp_item_y = 0;
        cfg.sp_item_x = 28500;
        cfg.sp_item_y = 0;
        cfg.walls = {
            {-17000, 45400, -11000, 57400},
            {-25500, 26800, -19500, 38800},
            {-43500, 18400, -31500, 24400},
            {4000, 17300, 16000, 23300},
            {50300, 13200, 56300, 31200},
            {-17000, -57400, -11000, -45400},
            {-25500, -38800, -19500, -26800},
            {-43500, -24400, -31500, -18400},
            {4000, -23300, 16000, -17300},
            {50300, -31200, 56300, -13200},
        };
        cfg.waters = {
            {-70000, -11300, -65500, 11300},
            {-14600, -2250, 16500, 2250},
            {40500, -2250, 75200, 2250},
            {23000, 77600, 43000, 86600},
            {23000, -86600, 43000, -77600},
        };
        return true;
    }
    if (id == "crosshair") {
        cfg.hex_r = 100000;
        cfg.hex_h = 86600;
        cfg.spawn_r = 18000;
        cfg.zone_x = 0;
        cfg.zone_y = 0;
        cfg.zone_r = 18000;
        cfg.item_r = 2500;
        cfg.hp_item_x = -62000;
        cfg.hp_item_y = 0;
        cfg.sp_item_x = 62000;
        cfg.sp_item_y = 0;
        cfg.walls = {
            {-3000, -3000, 3000, 3000},
            {-49500, -3000, -43500, 3000},
            {-43500, -3000, -37500, 3000},
            {-37500, -3000, -31500, 3000},
            {31500, -3000, 37500, 3000},
            {37500, -3000, 43500, 3000},
            {43500, -3000, 49500, 3000},
            {-3000, 31500, 3000, 37500},
            {-3000, 37500, 3000, 43500},
            {-3000, 43500, 3000, 49500},
            {-3000, -37500, 3000, -31500},
            {-3000, -43500, 3000, -37500},
            {-3000, -49500, 3000, -43500},
        };
        cfg.waters = {
            {-17600, 17900, -4200, 22300},
            {5600, 17900, 17600, 22300},
            {-23200, 4700, -18800, 15700},
            {18800, 4700, 23200, 15700},
            {-17600, -22300, -4200, -17900},
            {5600, -22300, 17600, -17900},
            {-23200, -15700, -18800, -4700},
            {18800, -15700, 23200, -4700},
            {-29000, 23000, -23000, 29000},
            {23000, 23000, 29000, 29000},
            {-29000, -29000, -23000, -23000},
            {23000, -29000, 29000, -23000},
        };
        return true;
    }
    return false;
}

inline hexarena::Config build_builtin_crown_v3b(hexarena::i64 steps = 3000) {
    using namespace hexarena;
    Config c;
    c.crown = true;
    c.crown_damage = true;
    c.crown_cooldown = true;
    c.crown_sustain = true;
    c.steps = steps;
    c.zone_r = 0;
    c.hp_item_first = c.sp_item_first = 1000000;
    c.lake.on = true;
    c.lake.cx = 0;
    c.lake.cy = 0;
    c.lake.inner = 21700;
    c.lake.outer = 45000;
    c.lake.bridge_half = 4700;
    c.lake.bridges(90000, 210000, 330000);
    c.lake.equal_edge_spawns = true;
    c.lake.mx = -17464;
    c.lake.my = 10083;
    c.lake.grass = {
        {15500, 78500, 10400, 7600},
        {-52800, -5500, 6200, 10000},
        {68500, -17200, 12800, 6500},
        {-12500, -56500, 10200, 8200},
    };
    c.crown_boost_enabled = true;
    c.crown_gates = {
        {-75000, 43300, 22000, false},
        {75000, 43300, 22000, false},
        {0, -86600, 22000, false},
    };
    c.waters.clear();
    c.walls = {
        {-4200, 74000, 3800, 82000},
        {-4200, 66000, 3800, 74000},
        {36100, 59300, 44100, 67300},
        {29800, 54300, 37800, 62300},
        {23500, 49300, 31500, 57300},
        {-60500, 13300, -52500, 21300},
        {-65200, 7200, -57200, 15200},
        {-69900, 1100, -61900, 9100},
        {-76000, -32400, -68000, -24400},
        {-68000, -31000, -60000, -23000},
        {50600, -33000, 58600, -25000},
        {58300, -36000, 66300, -28000},
        {66000, -39000, 74000, -31000},
        {-46000, -48000, -38000, -40000},
        {-38000, -48000, -30000, -40000},
        {-46000, -56000, -38000, -48000},
        {-38000, -56000, -30000, -48000},
    };
    return c;
}

inline bool select_mode_and_map(
    hexarena_proto::Mode& mode, hexarena::Config& cfg,
    const std::string& mode_str, const std::string& map_id,
    hexarena::i64 steps_override = 0, bool payload_mirror = false) {
    using hexarena_proto::Mode;
    if (!hexarena_proto::parse_mode(mode_str.empty() ? "classic" : mode_str, mode)) {
        return false;
    }
    if (mode == Mode::Classic) {
        cfg = hexarena::Config{};
        const std::string mid = map_id.empty() ? "default" : map_id;
        if (!select_map(cfg, mid)) return false;
        cfg.steps = steps_override > 0 ? steps_override : 3000;
        return true;
    }
    if (mode == Mode::Payload) {
        if (!map_id.empty() && map_id != "v3" && map_id != "payload_v3") return false;
        cfg = hexarena_proto::build_payload_config(14, payload_mirror, "");
        cfg.steps = steps_override > 0 ? steps_override : 2400;
        return true;
    }
    if (mode == Mode::Crown) {
        if (!map_id.empty() && map_id != "lake-v3b" && map_id != "crown_v3b") return false;
        cfg = build_builtin_crown_v3b(steps_override > 0 ? steps_override : 3000);
        return true;
    }
    return false;
}
