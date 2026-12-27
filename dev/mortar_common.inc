// Shared Mortar specification for Payload V3 and Crown Lake V3b.
// Effective fire tick (+0): broadcast fire + telegraph (250 grids).
// Impact tick (+60 = 3s): linear 200->40 dmg, 30% slow for 4->0.8s.
static constexpr i64 MORTAR_RADIUS = 25000;
static constexpr i64 MORTAR_FLIGHT = 60;
static constexpr i64 MORTAR_MAX_HP = 25000;
static constexpr i64 MORTAR_COOLDOWN = 500;
static constexpr i64 MORTAR_REBUILD_TICKS = 100;
static constexpr i64 MORTAR_RECOVERY_TICKS = 6; // 0.3s post-fire recovery for AI bots (exempt for human players)
static constexpr i64 MORTAR_SLOW_PCT = 30;
static std::pair<i64, i64> mortar_effect_curve(i64 d) {
    if (d > MORTAR_RADIUS || d < 0) return {0, 0};
    return {20000 - (16000 * d + 12500) / MORTAR_RADIUS,
            80 - (64 * d + 12500) / MORTAR_RADIUS};
}
