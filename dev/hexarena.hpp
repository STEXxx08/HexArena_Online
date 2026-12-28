// hexarena.hpp —— HexArena 统一规则引擎核心（Classic 3v3 + Payload V3 + Crown Lake V3b）
//
// C++17，只依赖标准库，单个头文件。裁判程序 arena.exe 和选手程序都可以直接 #include 它。
// 全部规则运算采用 64 位有符号整数定点数（无浮点状态运算），保证跨编译器/机器逐位确定性。
//
// 定点数约定：
//   长度单位：1 格 = 100 毫格 (GRID = 100)；40 格 = 1 米 (4000 毫格/米)。
//   血量/护盾/SP：1 点 = 100 厘单位 (UNIT = 100)。
//   角度单位：1 度 = 1000 毫度 (DEG = 1000)，范围 [0, 360000)，0 = +X，90000 = +Y。
//   时间单位：1 秒 = 20 刻 (TPS = 20)，1 刻 = 50ms，单局 3000 刻 (150 秒 / 2.5 分钟)。
//
// 以下视角约定仅适用于原 3v3；Crown 测试使用绝对 0..5 席、3 个队伍及公开皇冠标记。
// 视角约定（与 soccer.hpp 统一）：
//   世界坐标中心为 (0, 0)，Team A (0..2) 出生在下方 y = -86600，Team B (3..5) 出生在上方 y = +86600。
//   地图与障碍物关于 y = 0 严格镜像对称。
//   Team A 视角 = 世界坐标；Team B 视角 = y 取反，dir_mdeg = (360000 - dir) % 360000。
//   observe(slot) 中 0 号总是自己，1..2 号为队友，3..5 号为对手。
//
// 注意：本文件刻意不使用 min / max / near / far / small / IN / OUT 等会与 <windows.h> 宏冲突的标识符。

#pragma once

#include <algorithm>
#include <limits>
#include <tuple>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <unordered_map>
#include <vector>

namespace hexarena {

using i64 = long long;
using u64 = unsigned long long;

constexpr const char* ENGINE_VERSION = "hexarena3v3-v2-phased1"; // textual wire header stays HEXARENA3V3 2
constexpr i64 GRID = 100;             // 1 格 = 100 毫格
constexpr i64 UNIT = 100;             // 1 HP / 1 SP = 100 厘单位
constexpr i64 DEG = 1000;             // 1 度 = 1000 毫度
constexpr i64 MDEG_FULL = 360000;
constexpr i64 TRIG_SCALE = 10000;     // sin/cos 定点放大倍数
constexpr i64 ACTION_ABS_MAX = 1000000000LL;
constexpr int INPUT_DELAY = 3;        // 固定 3 刻输入延迟
constexpr i64 ENERGY_BOLT_DAMAGE = 10 * UNIT;
constexpr i64 OVERLOADED_ENERGY_DAMAGE = 14 * UNIT;
constexpr int P2_DASH_TICKS = 3;
constexpr i64 P2_DASH_SPEED = 20 * GRID;
constexpr int P2_HASTE_CD = 420;
constexpr int P2_GROWTH_CD = 600;
constexpr int P2_DEFLECT_DELAY = 1;
constexpr int P2_PHANTOM_WINDUP = 16;
constexpr int P2_LASER_HASTE_LINGER = 60;
constexpr i64 LASER_STEER_MDEG = 200; // 准备、发射皆为每刻 0.2 度
constexpr int PROJ_OVERLOADED_ENERGY = 4;
constexpr int PROJ_SENTRY_HIGH_ENERGY = 5;
constexpr i64 SENTRY_HIGH_RADIUS=8*GRID, SENTRY_HIGH_SPEED=30*GRID;
constexpr i64 SENTRY_HIGH_DAMAGE=25*UNIT, SENTRY_HIGH_SLOW_T=40;
constexpr int WINDUP_DOUBLE_SNIPER = 9;
constexpr i64 SNIPER_DOUBLE_SKILL_CD = 200;
constexpr i64 P3_DOUBLE_ABORT_REFUND = 40;
constexpr i64 P3_GROWTH_OOC_TICKS = 60;
constexpr i64 P3_EMERGENCY_SHIELD_TICKS = 80;
constexpr i64 P3_DEFLECT_ACTIVE_TICKS = 14;
constexpr i64 SNIPER_CANCEL_RECOVERY = 2;
constexpr i64 ENERGY_BOLT_RADIUS = 5 * GRID;
constexpr i64 ENERGY_BOLT_PRIMARY_CD = 18;
constexpr i64 ENERGY_BOLT_OVERLOAD_CD = 12;
constexpr i64 ENERGY_OVERLOAD_TICKS = 80;

// ------------------------------------------------------------------ 整数数学与三角

inline i64 iabs(i64 x) { return x < 0 ? -x : x; }
inline i64 imin(i64 a, i64 b) { return a < b ? a : b; }
inline i64 imax(i64 a, i64 b) { return a > b ? a : b; }
inline i64 iclamp(i64 v, i64 lo, i64 hi) { return v < lo ? lo : (v > hi ? hi : v); }
inline i64 tdiv(i64 a, i64 b) { return a / b; }
inline i64 staff_base_heal(i64 target_max_hp) { return 8 * UNIT + tdiv(target_max_hp * 8, 100); }

inline i64 isqrt(i64 n) {
    if (n <= 0) return 0;
    u64 x = u64(n), bit = u64(1) << 62, res = 0;
    while (bit > x) bit >>= 2;
    while (bit != 0) {
        if (x >= res + bit) {
            x -= res + bit;
            res = (res >> 1) + bit;
        } else {
            res >>= 1;
        }
        bit >>= 2;
    }
    return i64(res);
}

inline void clamp_len(i64& x, i64& y, i64 m) {
    const i64 s = x * x + y * y;
    if (s > m * m) {
        const i64 d = isqrt(s);
        if (d > 0) {
            x = tdiv(x * m, d);
            y = tdiv(y * m, d);
        }
    }
}

inline i64 norm_mdeg(i64 a) {
    a %= MDEG_FULL;
    if (a < 0) a += MDEG_FULL;
    return a;
}

inline i64 mirror_mdeg(i64 a) {
    a = norm_mdeg(a);
    return a == 0 ? 0 : MDEG_FULL - a;
}

inline i64 angle_diff_mdeg(i64 from_a, i64 to_a) {
    i64 d = norm_mdeg(to_a) - norm_mdeg(from_a);
    if (d > 180000) d -= MDEG_FULL;
    if (d < -180000) d += MDEG_FULL;
    return d;
}

// 0..90 度整数 sin 表（×10000）
inline i64 sin_q1_mdeg(i64 mdeg) {
    static const i64 tbl[91] = {
        0,    175,  349,  523,  698,  872,  1045, 1219, 1392, 1564,
        1736, 1908, 2079, 2250, 2419, 2588, 2756, 2924, 3090, 3256,
        3420, 3584, 3746, 3907, 4067, 4226, 4384, 4540, 4695, 4848,
        5000, 5150, 5299, 5446, 5592, 5736, 5878, 6018, 6157, 6293,
        6428, 6561, 6691, 6820, 6947, 7071, 7193, 7314, 7431, 7547,
        7660, 7771, 7880, 7986, 8090, 8192, 8290, 8387, 8480, 8572,
        8660, 8746, 8829, 8910, 8988, 9063, 9135, 9205, 9272, 9336,
        9397, 9455, 9511, 9563, 9613, 9659, 9703, 9744, 9781, 9816,
        9848, 9877, 9903, 9925, 9945, 9962, 9976, 9986, 9994, 9998,
        10000
    };
    mdeg = iclamp(mdeg, 0, 90000);
    const i64 d = mdeg / 1000;
    const i64 r = mdeg % 1000;
    if (d >= 90) return 10000;
    return tbl[d] + tdiv((tbl[d + 1] - tbl[d]) * r, 1000);
}

inline i64 sin_mdeg(i64 mdeg) {
    mdeg = norm_mdeg(mdeg);
    if (mdeg <= 90000) return sin_q1_mdeg(mdeg);
    if (mdeg <= 180000) return sin_q1_mdeg(180000 - mdeg);
    if (mdeg <= 270000) return -sin_q1_mdeg(mdeg - 180000);
    return -sin_q1_mdeg(360000 - mdeg);
}

inline i64 cos_mdeg(i64 mdeg) {
    return sin_mdeg(mdeg + 90000);
}

inline i64 atan2_mdeg(i64 dy, i64 dx) {
    if (dx == 0 && dy == 0) return 0;
    const i64 ax = iabs(dx), ay = iabs(dy);
    i64 base = 0;
    if (ax >= ay) {
        // 0..45 度二分查找 tan(a) = sin(a)/cos(a) <= ay/ax
        i64 lo = 0, hi = 45000;
        while (lo < hi) {
            const i64 mid = (lo + hi + 1) >> 1;
            if (sin_q1_mdeg(mid) * ax <= ay * sin_q1_mdeg(90000 - mid)) lo = mid;
            else hi = mid - 1;
        }
        base = lo;
    } else {
        i64 lo = 0, hi = 45000;
        while (lo < hi) {
            const i64 mid = (lo + hi + 1) >> 1;
            if (sin_q1_mdeg(mid) * ay <= ax * sin_q1_mdeg(90000 - mid)) lo = mid;
            else hi = mid - 1;
        }
        base = 90000 - lo;
    }
    if (dx >= 0 && dy >= 0) return base;
    if (dx < 0 && dy >= 0) return norm_mdeg(180000 - base);
    if (dx < 0 && dy < 0) return norm_mdeg(180000 + base);
    return norm_mdeg(360000 - base);
}

struct SplitMix64 {
    u64 s = 0;
    explicit SplitMix64(u64 seed = 0) : s(seed) {}
    u64 next() {
        s += 0x9E3779B97F4A7C15ULL;
        u64 z = s;
        z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
        z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
        return z ^ (z >> 31);
    }
    i64 range(i64 lo, i64 hi) {
        if (hi <= lo) return lo;
        return lo + i64(next() % u64(hi - lo + 1));
    }
};

// ------------------------------------------------------------------ 枚举与配置

enum BodyType { BODY_LARGE = 0, BODY_MEDIUM = 1, BODY_SMALL = 2 };
enum WeaponType { WEP_ENERGY = 0, WEP_SNIPER = 1, WEP_BLADE = 2, WEP_STAFF = 3 };
enum MoveSkillType { MOVE_DASH = 0, MOVE_STEALTH = 1, MOVE_HASTE = 2 };
enum DefSkillType { DEF_DEFLECT = 0, DEF_SHIELD = 1, DEF_GROWTH = 2 };
enum UltType { ULT_LASER = 0, ULT_DEATH = 1, ULT_PHANTOM = 2, ULT_BLESS = 3 };

constexpr i64 body_base_speed(int body) {
    return body == BODY_LARGE ? 400 : body == BODY_MEDIUM ? 500 : 750;
}

constexpr i64 BLESS_TARGET_RANGE = 60000;

enum ActionKind : int {
    ACT_NONE = 0,
    ACT_MOVE = 1,        // arg0 = dir_mdeg, arg1 = speed_ratio_permille (<=0 或 >=1000 均按 1000)
    ACT_PRIMARY = 2,     // arg0 = dir_mdeg (或法杖目标视角槽位 0..2)
    ACT_SECONDARY = 3,   // arg0 = dir_mdeg (或法杖目标视角槽位 0..2)
    ACT_SKILL = 4,       // 主武器小技能：魔能陷阱 arg0=x, arg1=y（视角坐标）
    ACT_MOVE_SKILL = 5,  // 位移技能：冲刺 arg0=dir_mdeg
    ACT_DEF_SKILL = 6,   // 防御技能：偏转 arg0=dir_mdeg；应急护盾 arg0=友方视角槽位 0..2
    ACT_ULT = 7,         // 大招 / 激光转向：激光转向 arg0=目标 dir_mdeg；死亡宣告/鬼魅 arg0=敌方视角槽位 3..5；祝福 arg0=友方视角槽位 0..2
    ACT_CANCEL_LASER = 8  // 致命激光前摇专用取消：三个参数均为 0
};

enum CmdOutcome { CMD_EXECUTED = 0, CMD_CANCELED = 1, CMD_WHIFFED = 2, CMD_REJECTED = 3 };

struct CmdTrace {
    // exec_tick is queue release, even when the outcome becomes known later.
    // Arguments are world angles/coordinates or absolute target slots.
    i64 submit_tick = -1, exec_tick = -1;
    int slot = 0;
    ActionKind kind = ACT_NONE;
    i64 arg0 = 0, arg1 = 0;
    CmdOutcome outcome = CMD_EXECUTED;
    const char* reason = "ok";
};

enum DamageSource { SRC_ENERGY, SRC_SNIPER, SRC_BLADE, SRC_TRAP, SRC_ULT_LASER, SRC_ULT_DEATH, SRC_OTHER, SRC_COUNT };

struct Loadout {
    int body = BODY_MEDIUM;
    int main_w = WEP_ENERGY;
    int sub_w = WEP_SNIPER;
    int move_s = MOVE_DASH;
    int def_s = DEF_SHIELD;
    int ult_s = ULT_LASER;
    bool ok = true;

    bool operator==(const Loadout& o) const {
        return body == o.body && main_w == o.main_w && sub_w == o.sub_w &&
               move_s == o.move_s && def_s == o.def_s && ult_s == o.ult_s;
    }
    bool operator!=(const Loadout& o) const { return !(*this == o); }
};

struct Rect {
    i64 x0, y0, x1, y1;
};

// Experimental Crown mode. Ordinary 3v3 configuration remains the default.
struct CrownGate { i64 x=0,y=0,r=0; bool projectile_out=true; };
#include "lake-config.inc"
// Finite horizontal aperture; any actor may exit in the indicated Y direction.
struct PayloadGate { i64 x0,x1,y; int allow_y; bool shots_out; };
struct PayloadConfig {
    std::vector<PayloadGate> gates;
    std::vector<std::array<i64,5>> ledges; std::array<i64,2> mortar{};
    bool v3=false,use_mortar=false,use_guns=false; int variant=0;
    i64 mortar_reveal_delay = 0; // old 20-tick delay retained solely as a test control
    bool enabled = false, mirror = false;
    i64 body = 3700, radius = 15500, retreat = 1;
    i64 tower_range = 21000, tower_damage = 700, tower_cd = 22, tower_windup = 8;
    std::vector<std::array<i64,2>> track, towers;
};
struct Config {
    PayloadConfig payload;
    LakeConfig lake;
    bool crown=false;
    bool crown_damage=true,crown_cooldown=true,crown_sustain=true,crown_text_sp=false;
    int crown_hold_per_second=1,crown_pickup_points=25;
    bool crown_boost_enabled=false;
    i64 crown_boost_x=0, crown_boost_y=0;
    i64 crown_boost_first=900;   // 45 秒初刷
    i64 crown_boost_respawn=600; // 30 秒再刷
    std::vector<CrownGate> crown_gates;

    i64 steps = 3000;
    i64 hex_r = 100000;          // 正六边形边长/外接圆半径（1000 格）
    i64 hex_h = 86600;           // 内切圆半径 = 1000 * sqrt(3)/2 ≈ 866 格
    i64 spawn_r = 18000;         // 出生点半径 180 格
    i64 zone_x = 0;              // 占领区中心（随随机种子横向偏移 ±15 格）
    i64 zone_y = 0;
    i64 zone_r = 18000;          // 占领区半径 180 格
    i64 item_r = 2500;           // 道具拾取半径 25 格
    i64 hp_item_x = -54000;      // 生命道具（左侧河边）
    i64 hp_item_y = 0;
    i64 hp_item_first = 600;     // 30 秒初刷
    i64 sp_item_x = 54000;       // 充能道具（右侧河边）
    i64 sp_item_y = 0;
    i64 sp_item_first = 300;     // 15 秒初刷
    i64 item_respawn = 600;      // 30 秒再刷
    i64 respawn_ticks = 100;     // 5 秒复活
    i64 spawn_haste_ticks = 80;  // 4 秒出征加速
    i64 sp_max = 10000;          // 100 SP
    i64 sp_regen_per_tick = 5;   // 0.05 SP/刻
    i64 weapon_gcd = 10;         // 主副武器共享 0.5 秒（10 刻）公共冷却

    // 子弹碰撞半径
    i64 rad_energy = ENERGY_BOLT_RADIUS;
    i64 rad_sniper = 400;        // 4 格
    i64 rad_death = 800;         // 8 格

    // 墙体（右侧木箱横放于下方水与右侧水之间中点，占领区左侧边缘增设 3 箱长木箱，严格关于 y=0 镜像对称）
    std::vector<Rect> walls = {
        {  4000, -52000,  24000, -46000},
        {  4000,  46000,  24000,  52000},
        { 12000, -26000,  28000, -20000},
        { 12000,  20000,  28000,  26000},
        {-26000,  -9000, -20000,   9000},
        {-64000, -28000, -56000, -14000},
        {-64000,  14000, -56000,  28000},
    };
    // 水体（严格关于 y=0 镜像对称，宽度 45 格 < 冲刺 60 格）
    std::vector<Rect> waters = {
        {-28000, -36500,  -2000, -32000},
        {-28000,  32000,  -2000,  36500},
        { 42000, -14000,  46500,  14000},
    };

    std::string cfg_line() const {
        char b[256];
        std::snprintf(b, sizeof b,
                      "STEPS=%lld HEX_R=%lld HEX_H=%lld SPAWN_R=%lld ZONE_X=%lld ZONE_Y=%lld ZONE_R=%lld "
                      "HP_X=%lld SP_X=%lld",
                      steps, hex_r, hex_h, spawn_r, zone_x, zone_y, zone_r, hp_item_x, sp_item_x);
        return b;
    }
};

// ------------------------------------------------------------------ 实体与事件

struct Action {
    i64 kind = ACT_NONE;
    i64 arg0 = 0;
    i64 arg1 = 0;
    i64 arg2 = 0;
    i64 msg = 0;
    bool ok = true;
};

struct Unit {
    int slot = 0;
    int team = 0;  // 0=A(下), 1=B(上)
    Loadout lo;

    i64 x = 0, y = 0;
    i64 dir = 90000;  // 毫度

    i64 max_hp = 10000;
    i64 hp = 10000;
    i64 shield = 0;
    i64 shield_t = 0;
    i64 sp = 0;
    i64 radius = 1000;
    i64 base_speed = 500;

    bool alive = true;
    i64 respawn_t = 0;
    i64 bounty = 0;  // 0..15
    i64 kills = 0;
    i64 deaths = 0;
    i64 assists = 0;
    i64 dmg_dealt = 0;
    i64 dmg_taken = 0;
    i64 heal_done = 0;
    i64 stun_dealt_t = 0;
    i64 slow_dealt_t = 0;
    std::array<i64, SRC_COUNT> dmg_by_source{};
    // Sixths of a centi-HP represent both 100/max_hp and the blade blend
    // exactly for 60/100/150 HP. Round only when publishing the total.
    i64 rating_damage_x6 = 0;
    void credit_damage(DamageSource source, i64 dealt, i64 target_max_hp) {
        dmg_dealt += dealt;
        dmg_by_source[source] += dealt;
        i64 weight = 6;
        if (source == SRC_BLADE)
            weight = 3 + 3 * 100 * UNIT / target_max_hp;
        else if (source == SRC_ENERGY || source == SRC_SNIPER ||
                 source == SRC_ULT_LASER || source == SRC_ULT_DEATH)
            weight = 6 * 100 * UNIT / target_max_hp;
        rating_damage_x6 += dealt * weight;
    }
    // Hit counts cover weapon hits (including melee) and Death Mark. Projectile dispositions follow its current owner.
    i64 proj_hits = 0, proj_deflected = 0, proj_wall_hits = 0, proj_out_of_range = 0;
    i64 skill_whiffs = 0;
    i64 windup_evaded = 0;  // Incoming windup attacks this unit evaded (defender's statistic).
    i64 grievous_heal_blocked = 0, slow_weighted_t = 0, potential_dmg_evaded = 0;
    i64 zone_hold_t = 0, zone_suppress_dmg = 0, zone_suppress_kills = 0;
    i64 hp_item_picks = 0, sp_item_picks = 0, item_value_gained = 0;  // Effective HP/SP gained by the picker and teammates.
    i64 death_intercept_saved = 0;  // Net damage saved by intercepting an enemy Death Mark aimed at an alive teammate.
    i64 ally_shield_absorbed = 0;   // Damage absorbed by shields this unit placed on teammates.
    i64 bless_dmg_saved = 0;        // Excess lethal damage prevented by this unit's Bless 1 HP lock.
    i64 bless_lethal_saves = 0;     // Number of Bless activations that prevented at least one lethal hit.
    // Per-mode objective stats (Payload / Crown): zero-impact counters for Rating
    i64 mode_hold_t = 0;            // Payload: active cart push/contest ticks; Crown: ticks holding crown
    i64 mode_pickups = 0;           // Payload: facility ops (deploy/rebuild/mortar); Crown: scoring crown pickups
    i64 mode_target_dmg = 0;        // Payload: damage dealt to structures; Crown: damage dealt to enemy crown holder
    i64 mode_target_kills = 0;      // Payload: mortar enemy kills; Crown: kills on enemy crown holder
    i64 mode_escort_t = 0;          // Payload: mortar enemy damage; Crown: ticks escorting ally crown holder (<=240 grids)
    i64 mode_extra = 0;             // Payload: structure destroys; Crown: boost pickups + lake mortar ops

    // 冷却
    i64 crown_tied_kill_tick=-1; int crown_tied_kill_team=-1; // Unique team for tied same-phase lethal blades; never grants a seat the kill.
    bool crown_main_cd=false,crown_sub_cd=false,crown_skill_cd=false,crown_def_cd=false;
    i64 cd_main = 0;
    i64 cd_sub = 0;
    i64 cd_gcd = 0;
    i64 cd_skill = 0;
    i64 cd_move = 0;
    i64 cd_def = 0;

    // 状态时长
    i64 stun_t = 0;
    i64 windup_t = 0;
    int windup_kind = 0;  // 1=刀主, 2=刀副, 3=狙击主, 4=狙击副, 5=陷阱, 6=激光, 7=死亡宣告, 8=鬼魅一击
    i64 windup_arg0 = 0;
    i64 windup_arg1 = 0;
    bool windup_empowered = false;  // 强力击 / 双重射击首枪标记
    CmdTrace windup_cmd, double_cmd, shield_cmd, deflect_cmd, laser_cmd;
    unsigned windup_near = 0, laser_near = 0, laser_hits = 0, laser_evaded = 0;

    i64 recovery_t = 0;
    i64 slow_pct = 0;
    i64 slow_t = 0;
    i64 blade_slow_t = 0;
    i64 spawn_haste_t = 0;
    i64 haste_t = 0;
    i64 boost_haste_t = 0;     // 皇冠中心加速道具：独立+50%移速且免疫减速（本人6s/队友3s）
    i64 trap_haste_t = 0;
    bool laser_haste = false;
    i64 laser_haste_until = -1;
    i64 stealth_t = 0;
    i64 invuln_t = 0;
    i64 unstop_t = 0;
    i64 bless_lock_t = 0;  // 生命值不低于 100 (1 HP)
    int bless_owner = -1;
    bool bless_saved = false;
    i64 ult_target_cd[4]{}; // 每个大招类型各自 20 秒 (400 刻) 内不可连续指定同一目标
    i64 zone_stay_t = 0;   // 未死亡连续站占领区计时，每 120 刻 (6 秒) +1 赏金

    // 冲刺
    i64 dash_t = 0;
    i64 dash_dx = 0;
    i64 dash_dy = 0;
    i64 dash_prev_x = 0, dash_prev_y = 0, dash_step_tick = -1;
    i64 dash_slow_immune_t = 0; // 冲刺结束后保留 0.5 秒 (10 刻) 免疫减速
    bool dash_in_water = false;
    i64 dash_water_entry_x = 0;
    i64 dash_water_entry_y = 0;

    // 小技能 / 防御技能状态
    i64 overload_t = 0;
    i64 double_ready_t = 0;    // 开启双重射击后等待第一枪的时间窗 (80 刻)
    i64 double_fire_cd = 0;    // 第一枪发出后倒计时 6 刻（第 4..5 刻可提前发射）
    i64 double_charge_k = 0;   // 第一枪的蓄力档位（0..8）
    bool double_armed = false; // 窗口内是否已提交过 ACT_PRIMARY 瞄准
    i64 double_aim_dir = 0;    // 最新瞄准方向
    i64 empower_blade_t = 0;   // 强力击有效时间窗 (60 刻)
    i64 grievous_t = 0;        // 重伤状态剩余刻数（治疗效果降低 40%）
    int grievous_src_slot = -1;

    i64 deflect_delay_t = 0;   // 偏转力场前摇 2 刻（不锁移动，只延迟展开）
    i64 deflect_t = 0;
    i64 deflect_dir = 0;
    bool deflect_blocked = false;

    i64 shield_pending_t = 0;
    int shield_pending_target = -1;
    int shield_owner = -1;
    bool shield_from_laser = false;
    bool laser_shield_half_tick = false;

    i64 growth_t = 0;
    i64 last_body_dmg_t = -1000;
    i64 last_combat_action_t = -1000, grass_action_t=-10000;

    // 激光发射中
    i64 laser_t = 0;
    i64 laser_dir = 0;

    // 鬼魅一击增益
    i64 phantom_t = 0;
    int phantom_target = -1;
    i64 phantom_sp_grace_until = -1;

    // 击杀与助攻追踪（5秒 = 100刻内造成伤害或控制）
    int last_attacker = -1;
    i64 last_attack_t = -1000;
    i64 kill_sp_reward = 5 * UNIT;
    std::array<i64, 6> last_contrib_t{-10000, -10000, -10000, -10000, -10000, -10000};

    // 通信与输入延迟队列
    i64 msg = 0;
    struct DelayedAction {
        Action action;
        i64 submit_tick = -1;
    };
    std::array<DelayedAction, INPUT_DELAY> delay_q{};
    int delay_head = 0;

    bool preparing_second_shot() const { return windup_t == 0 && double_fire_cd > 0; }
    int public_windup_kind() const { return preparing_second_shot() ? WINDUP_DOUBLE_SNIPER : windup_kind; }
    i64 public_windup_t() const { return preparing_second_shot() ? double_fire_cd : windup_t; }
    i64 public_windup_dir() const { return preparing_second_shot() ? double_aim_dir : windup_arg0; }
};

struct Projectile {
    bool facility_shot=false; unsigned facilities_hit=0;
    int id = 0;
    int owner = 0;
    int team = 0;
    int kind = 0;  // 0=能量弹, 1=狙击弹, 2=穿透狙击, 3=死亡宣告, 4=过载能量弹
    i64 x = 0, y = 0;
    i64 prev_x = 0, prev_y = 0;
    i64 vx = 0, vy = 0;
    i64 speed = 2000;
    i64 dmg = ENERGY_BOLT_DAMAGE;
    i64 base_dmg = 0;
    i64 radius = ENERGY_BOLT_RADIUS;
    i64 dist_left = 50000;
    i64 ttl = 200;
    bool bypass_deflect = false;
    bool piercing = false;
    bool active = true;
    int bounces = 0;
    int target_slot = -1;       // 死亡宣告追踪目标
    i64 slow_pct = 20;          // 能量弹命中减速百分比（过载 30%）
    i64 grievous_t = 0;         // 狙击弹命中重伤时长（32..80 刻）
    std::array<bool, 6> hit_unit{};
    std::array<bool, 6> hit_deflect{};
    unsigned near_units = 0, contacted_units = 0, evaded_units = 0;
    bool from_windup = false;
    bool successful_hit = false;
    bool crown_spawn_blocked = false,mortar_hit=false;

    bool is_energy() const { return kind == 0 || kind == PROJ_OVERLOADED_ENERGY || kind == PROJ_SENTRY_HIGH_ENERGY; }
    void overload_energy() {
        kind = PROJ_OVERLOADED_ENERGY;
        dmg = base_dmg = OVERLOADED_ENERGY_DAMAGE;
        slow_pct = 30;
    }
};

struct Trap {
    int id = 0;
    int owner = 0;
    int team = 0;
    i64 x = 0, y = 0;
    i64 timer = 10;
    bool active = true;
};

struct Item {
    int kind = 0;  // 0=生命, 1=充能
    i64 x = 0, y = 0;
    bool active = false;
    i64 timer = 0;
};

enum EventType {
    EV_KILL = 1,      // a=killer, b=victim, c=bounty, d=team_score_added
    EV_WIPED = 2,     // a=wiped_team
    EV_ITEM = 3,      // a=picker, b=item_kind
    EV_ULT = 4,       // a=caster, b=ult_type, c=target_or_dir
    EV_TRAP = 5,      // a=owner, b=x, c=y
    EV_SLICE = 6,     // a=caster, b=dir, c=empowered
    EV_HEAL = 7,      // a=caster, b=target, c=amount
    EV_PHANTOM = 8,   // a=caster, b=target, c=success(1/0)
    EV_DEFLECT = 9,   // a=defender, b=proj_kind
    EV_SCORE = 10,    // a=team, b=zone_pts
    EV_SKILL = 11,    // a=caster, b=main_w(0/1/2/3), c=arg0, d=arg1
    EV_MOVE_S = 12,   // a=caster, b=move_s(0/1/2), c=dir
    EV_DEF_S = 13,    // a=caster, b=def_s(0/1/2), c=target_or_dir
    EV_SHOT = 14,     // a=caster, b=projectile kind, c=dir, d=is_main(1/0)
    EV_WINDUP = 15,   // a=caster, b=windup_kind, c=arg0, d=arg1
    EV_CRIT = 16,     // a=attacker, b=victim, c=actual_dealt, d=0
    EV_DAMAGE = 17,   // a=attacker, b=victim, c=HP + shield lost, d=HP after damage
    EV_MFIRE=40,EV_MWARN=41,EV_MBURST=42,EV_MHIT=43,EV_MDOWN=44,EV_MBUILD=45,EV_CROWN_PICK = 30, EV_CROWN_DROP = 31,
    EV_CONTROL = 18   // a=attacker, b=victim, c=0 stun / 1 slow, d=resulting duration
};

struct Event {
    EventType type;
    i64 t = 0;
    i64 a = 0, b = 0, c = 0, d = 0;
};

struct UnitObs {
    int vis_slot = 0;
    int team = 0;
    int body = 0, main_w = 0, sub_w = 0, move_s = 0, def_s = 0, ult_s = 0;
    int visible = 1;
    int alive = 1;
    i64 x = 0, y = 0, dir = 0;
    i64 hp = 0, max_hp = 0, shield = 0, sp = 0;
    i64 stun_t = 0, windup_t = 0;
    int windup_kind = 0;
    i64 recovery_t = 0, dash_t = 0, laser_t = 0;
    i64 deflect_t = 0, invuln_t = 0, unstop_t = 0, stealth_t = 0, respawn_t = 0, bless_t = 0;
    i64 cd_main = 0, cd_sub = 0, cd_gcd = 0, cd_skill = 0, cd_move = 0, cd_def = 0;
    i64 bounty = 0, msg = 0;
    i64 deflect_dir = 0;
    i64 windup_arg0 = 0, windup_arg1 = 0;
    i64 slow_t = 0, spawn_haste_t = 0, overload_t = 0, empower_blade_t = 0, double_fire_cd = 0;
    i64 ult_target_cd[4]{};
    i64 haste_t = 0, phantom_t = 0, double_ready_t = 0;
    i64 shield_t = 0, growth_t = 0, grievous_t = 0;
};

struct ProjObs {
    int kind = 0;
    int team = 0;
    i64 x = 0, y = 0, vx = 0, vy = 0, radius = 0;
    int target_slot = -1;
};

struct Obs {
    bool crown_mode=false; int mortar_state=0,mortar_owner=-1; i64 mortar_x=0,mortar_y=0,mortar_radius=0,mortar_hp=0,mortar_cd=0;
    int self_slot=-1,public_crown_holder=-1;
    i64 public_crown_x=0,public_crown_y=0;
    std::array<i64,3> crown_scores{},crown_hold_ticks{};
    i64 t = 0, left = 0, my_score = 0, opp_score = 0;
    int zone_owner = -1;  // -1 中立, 0 己方, 1 敌方
    i64 zone_prog = 0;
    int hp_item_on = 0;
    i64 hp_item_timer = 0;
    int sp_item_on = 0;
    i64 sp_item_timer = 0;
    std::array<UnitObs, 6> units{};
    std::vector<ProjObs> projs;
};

// ------------------------------------------------------------------ 导航网格（死亡宣告绕墙）

struct NavGrid {
    static constexpr int NX = 51;
    static constexpr int NY = 45;
    static constexpr i64 CELL = 4000;  // 40 格一格
    static constexpr i64 OX = -100000;
    static constexpr i64 OY = -88000;

    bool blocked[NY][NX]{};
    bool blocked_walk[NY][NX]{};

    void build(const Config& cfg) {
        for (int iy = 0; iy < NY; ++iy) {
            for (int ix = 0; ix < NX; ++ix) {
                const i64 cx = OX + ix * CELL;
                const i64 cy = OY + iy * CELL;
                bool blk = !inside_hex(cfg, cx, cy, 400);
                if (!blk) {
                    for (const Rect& w : cfg.walls) {
                        if (cx >= w.x0 - 400 && cx <= w.x1 + 400 && cy >= w.y0 - 400 && cy <= w.y1 + 400) {
                            blk = true;
                            break;
                        }
                    }
                }
                blocked[iy][ix] = blk;

                bool blk_walk = !inside_hex(cfg, cx, cy, 1600);
                if (!blk_walk) {
                    for (const Rect& w : cfg.walls) {
                        if (cx >= w.x0 - 1600 && cx <= w.x1 + 1600 && cy >= w.y0 - 1600 && cy <= w.y1 + 1600) {
                            blk_walk = true;
                            break;
                        }
                    }
                }
                if (!blk_walk) {
                    for (const Rect& w : cfg.waters) {
                        if (cx >= w.x0 - 1600 && cx <= w.x1 + 1600 && cy >= w.y0 - 1600 && cy <= w.y1 + 1600) {
                            blk_walk = true;
                            break;
                        }
                    }
                }
                blocked_walk[iy][ix] = blk_walk || cfg.lake.wet(cx,cy,1600);
            }
        }
    }

    static bool inside_hex(const Config& cfg, i64 x, i64 y, i64 margin) {
        if (y < -cfg.hex_h + margin || y > cfg.hex_h - margin) return false;
        const i64 rhs = 86600000LL - 1000LL * margin;
        if (866LL * x + 500LL * y > rhs) return false;
        if (866LL * x - 500LL * y > rhs) return false;
        if (-866LL * x + 500LL * y > rhs) return false;
        if (-866LL * x - 500LL * y > rhs) return false;
        return true;
    }

    static bool segment_hits_wall(const Config& cfg, i64 x0, i64 y0, i64 x1, i64 y1, i64 rad) {
        for (const Rect& w : cfg.walls) {
            if (segment_hits_rect(x0, y0, x1, y1, w.x0 - rad, w.y0 - rad, w.x1 + rad, w.y1 + rad))
                return true;
        }
        return false;
    }

    static bool segment_hits_obstacle(const Config& cfg, i64 x0, i64 y0, i64 x1, i64 y1, i64 rad, bool avoid_water) {
        if (segment_hits_wall(cfg, x0, y0, x1, y1, rad)) return true;
        if (avoid_water) {
            if(cfg.lake.on){
             const i64 n=imax(1,(imax(iabs(x1-x0),iabs(y1-y0))+499)/500);
             for(i64 i=0;i<=n;++i)if(cfg.lake.wet(x0+(x1-x0)*i/n,y0+(y1-y0)*i/n,rad))return true;}
            for (const Rect& w : cfg.waters) {
                if (segment_hits_rect(x0, y0, x1, y1, w.x0 - rad, w.y0 - rad, w.x1 + rad, w.y1 + rad))
                    return true;
            }
        }
        return false;
    }

    static bool segment_hits_rect(i64 x0, i64 y0, i64 x1, i64 y1, i64 rx0, i64 ry0, i64 rx1, i64 ry1) {
        if (imax(x0, x1) < rx0 || imin(x0, x1) > rx1 || imax(y0, y1) < ry0 || imin(y0, y1) > ry1)
            return false;
        const i64 dx = x1 - x0, dy = y1 - y0;
        const i64 ps[4] = {-dx, dx, -dy, dy};
        const i64 qs[4] = {x0 - rx0, rx1 - x0, y0 - ry0, ry1 - y0};
        i64 num0 = 0, den0 = 1;
        i64 num1 = 1, den1 = 1;
        for (int i = 0; i < 4; ++i) {
            const i64 p = ps[i], q = qs[i];
            if (p == 0) {
                if (q < 0) return false;
            } else if (p < 0) {
                const i64 ap = -p, aq = -q;
                if (aq * den0 > num0 * ap) { num0 = aq; den0 = ap; }
            } else {
                if (q * den1 < num1 * p) { num1 = q; den1 = p; }
            }
        }
        return num0 * den1 <= num1 * den0;
    }

    static i64 seg_pt_dist2(i64 x0, i64 y0, i64 x1, i64 y1, i64 px, i64 py) {
        const i64 dx = x1 - x0, dy = y1 - y0;
        const i64 l2 = dx * dx + dy * dy;
        if (l2 == 0) return (px - x0) * (px - x0) + (py - y0) * (py - y0);
        const i64 dot = (px - x0) * dx + (py - y0) * dy;
        if (dot <= 0) return (px - x0) * (px - x0) + (py - y0) * (py - y0);
        if (dot >= l2) return (px - x1) * (px - x1) + (py - y1) * (py - y1);
        const i64 cx = x0 + tdiv(dx * dot, l2);
        const i64 cy = y0 + tdiv(dy * dot, l2);
        return (px - cx) * (px - cx) + (py - cy) * (py - cy);
    }

    // Checks mode-specific projectile barriers (Payload uphill one-way ledges & Crown bullet-blocking spawn gates).
    static bool segment_hits_proj_barrier(const Config& cfg, i64 x0, i64 y0, i64 x1, i64 y1, i64 rad) {
        if (x0 == x1 && y0 == y1) return false;
        if (cfg.payload.enabled && cfg.payload.v3 && !cfg.payload.ledges.empty()) {
            auto ori = [](i64 ax, i64 ay, i64 bx, i64 by, i64 cx, i64 cy) {
                return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
            };
            const i64 r2 = imax(1LL, rad) * imax(1LL, rad);
            for (const auto& e : cfg.payload.ledges) {
                const i64 lx = e[0], ly = e[1], rx = e[2], ry = e[3], side = e[4];
                const i64 da = ori(lx, ly, rx, ry, x0, y0) * side;
                const i64 db = ori(lx, ly, rx, ry, x1, y1) * side;
                if (db >= da) continue; // shots may pass downhill across one-way ledges
                const i64 d0 = seg_pt_dist2(lx, ly, rx, ry, x0, y0);
                const i64 d1 = seg_pt_dist2(lx, ly, rx, ry, x1, y1);
                if (d0 < r2 && d1 >= d0 && ((da == 0) || (db == 0) || ((da > 0) == (db > 0)))) continue;
                if (da == db && d0 == d1) continue;
                if (((da > 0 && db <= 0) || (da < 0 && db >= 0)) &&
                    ((ori(x0, y0, x1, y1, lx, ly) <= 0 && ori(x0, y0, x1, y1, rx, ry) >= 0) ||
                     (ori(x0, y0, x1, y1, lx, ly) >= 0 && ori(x0, y0, x1, y1, rx, ry) <= 0))) return true;
                if (std::min({d0, d1, seg_pt_dist2(x0, y0, x1, y1, lx, ly),
                              seg_pt_dist2(x0, y0, x1, y1, rx, ry)}) < r2) return true;
            }
        }
        if (cfg.crown && !cfg.crown_gates.empty()) {
            for (const auto& g : cfg.crown_gates) {
                if (g.projectile_out) continue;
                const i64 da = (x0 - g.x) * (x0 - g.x) + (y0 - g.y) * (y0 - g.y);
                const i64 db = (x1 - g.x) * (x1 - g.x) + (y1 - g.y) * (y1 - g.y);
                const i64 outer = g.r + rad;
                if (da < g.r * g.r && db >= g.r * g.r) return true;
                if (da >= g.r * g.r && seg_pt_dist2(x0, y0, x1, y1, g.x, g.y) < outer * outer) return true;
            }
        }
        return false;
    }

    i64 find_next_dir(const Config& cfg, i64 sx, i64 sy, i64 tx, i64 ty, i64 rad, bool avoid_water = false) const {
        if (!segment_hits_obstacle(cfg, sx, sy, tx, ty, rad, avoid_water) &&
            (avoid_water || !segment_hits_proj_barrier(cfg, sx, sy, tx, ty, rad))) {
            return atan2_mdeg(ty - sy, tx - sx);
        }
        const auto& grid = avoid_water ? blocked_walk : blocked;
        auto to_ix = [&](i64 x) { return int(iclamp((x - OX + CELL / 2) / CELL, 0, NX - 1)); };
        auto to_iy = [&](i64 y) { return int(iclamp((y - OY + CELL / 2) / CELL, 0, NY - 1)); };
        const int six = to_ix(sx), siy = to_iy(sy);
        int tix = to_ix(tx), tiy = to_iy(ty);

        // 如果目标格本身略微擦墙，退到最近非阻挡格
        if (grid[tiy][tix]) {
            int best_d = 999999;
            int bx = tix, by = tiy;
            for (int dy = -2; dy <= 2; ++dy)
                for (int dx = -2; dx <= 2; ++dx) {
                    const int nx = tix + dx, ny = tiy + dy;
                    if (nx >= 0 && nx < NX && ny >= 0 && ny < NY && !grid[ny][nx]) {
                        const int dd = dx * dx + dy * dy;
                        if (dd < best_d) best_d = dd, bx = nx, by = ny;
                    }
                }
            tix = bx;
            tiy = by;
        }

        // 从目标向起点反向 BFS，保证下一步有明确路径
        int dist[NY][NX];
        for (int y = 0; y < NY; ++y)
            for (int x = 0; x < NX; ++x) dist[y][x] = -1;
        struct Node { int x, y; };
        std::array<Node, NX * NY> q{};
        int head = 0, tail = 0;
        dist[tiy][tix] = 0;
        q[tail++] = {tix, tiy};
        static const int DX[8] = {1, -1, 0, 0, 1, 1, -1, -1};
        static const int DY[8] = {0, 0, 1, -1, 1, -1, 1, -1};
        while (head < tail) {
            const Node cur = q[head++];
            if (cur.x == six && cur.y == siy) break;
            for (int k = 0; k < 8; ++k) {
                const int nx = cur.x + DX[k], ny = cur.y + DY[k];
                if (nx < 0 || nx >= NX || ny < 0 || ny >= NY) continue;
                if (dist[ny][nx] >= 0) continue;
                if (grid[ny][nx] && !(nx == six && ny == siy)) continue;
                // 对角线不能擦墙角
                if (k >= 4 && (grid[cur.y][nx] || grid[ny][cur.x])) continue;
                // 弹道寻路需尊重单向高地（仅允许顺向，逆向绕路）与阻挡弹道的出生屏障
                if (!avoid_water && segment_hits_proj_barrier(cfg, OX + nx * CELL, OY + ny * CELL,
                                                              OX + cur.x * CELL, OY + cur.y * CELL, 400)) continue;
                dist[ny][nx] = dist[cur.y][cur.x] + 1;
                q[tail++] = {nx, ny};
            }
        }
        int best_x = six, best_y = siy, best_val = 999999;
        for (int k = 0; k < 8; ++k) {
            const int nx = six + DX[k], ny = siy + DY[k];
            if (nx < 0 || nx >= NX || ny < 0 || ny >= NY) continue;
            if (dist[ny][nx] >= 0 && dist[ny][nx] < best_val) {
                if (k >= 4 && (grid[siy][nx] || grid[ny][six])) continue;
                const i64 wx = OX + nx * CELL, wy = OY + ny * CELL;
                if (segment_hits_obstacle(cfg, sx, sy, wx, wy, rad, avoid_water)) continue;
                if (!avoid_water && segment_hits_proj_barrier(cfg, sx, sy, wx, wy, rad)) continue;
                best_val = dist[ny][nx];
                best_x = nx;
                best_y = ny;
            }
        }
        if (best_val == 999999) {
            for (int k = 0; k < 8; ++k) {
                const int nx = six + DX[k], ny = siy + DY[k];
                if (nx < 0 || nx >= NX || ny < 0 || ny >= NY) continue;
                if (dist[ny][nx] >= 0 && dist[ny][nx] < best_val) {
                    if (k >= 4 && (grid[siy][nx] || grid[ny][six])) continue;
                    best_val = dist[ny][nx];
                    best_x = nx;
                    best_y = ny;
                }
            }
        }
        if (best_val < 999999) {
            const i64 wx = OX + best_x * CELL, wy = OY + best_y * CELL;
            if (wx != sx || wy != sy) return atan2_mdeg(wy - sy, wx - sx);
        }
        return atan2_mdeg(ty - sy, tx - sx);
    }
};

// ------------------------------------------------------------------ 游戏主引擎

struct Game {
    Config cfg;
    u64 seed = 1;
    SplitMix64 rng{1};
    bool log = false;
    bool over = false;
    i64 t = 0;
    i64 score[3] = {0, 0, 0};
    i64 kill_score[3] = {0, 0, 0};
    i64 zone_score[3] = {0, 0, 0};
    i64 hp_item_picks[3] = {0, 0, 0};
    i64 sp_item_picks[3] = {0, 0, 0};
    i64 zone_prog = 0;       // 正=A 队进度，负=B 队进度，满 ±60 得分
    int zone_owner = -1;     // -1/0/1
    int next_id = 1;
    int crown_holder=-1,crown_last_team=-1;
    i64 crown_x=0,crown_y=0;
    i64 crown_hold[3]{},crown_pickups[3]{},crown_deaths[3]{},crown_holder_kills[3]{};
    i64 crown_earned_hp[3]{},crown_protected_damage[3]{};
    int crown_drop_guard=-1;
#include "lake-rules.inc"


    std::array<Unit, 6> units{};
    std::array<bool, 6> no_input_delay{};
    std::array<bool, 6> is_human{}; // Human players are exempt from mortar post-fire recovery
    std::vector<Projectile> projs;
    std::vector<Trap> traps;
    Item items[2];
    Item crown_boost{2, 0, 0, false, 900};
    std::array<i64, 3> boost_item_picks{};
    std::vector<Event> events;
    std::vector<CmdTrace> cmd_traces;
    std::unordered_map<int, CmdTrace> pending_entity_cmds;  // Replay-only flight/trap provenance, keyed by entity ID.
    NavGrid nav;
    #include "mortar_common.inc"
    // Units of progress: 1600 to finish (tracked in quarter-units 0..6400 so full speed +6/tick = +1.5/tick = 80 grids/s, matching Heavy body).
    i64 cart_prog_q = 0, cart_q_tenths = 0, cart_slow_until = 0;
    int cart_slow_owner = -1;
    i64 cart_slow_remaining() const {return imax(0,cart_slow_until-t);}
    i64 cart_progress = 0, cart_best = 0, cart_finished = -1;
    i64 cart_x = 0, cart_y = 0;
    i64 cart_forward_full=0,cart_forward_half=0,cart_reverse=0,cart_stalled=0,cart_body_block=0,cart_bullets=0,cart_tower_hits=0;
    i64 cart_tower_damage=0, cart_tower_kills=0;
    std::array<i64,6> cart_tower_lethal_tick{{-1,-1,-1,-1,-1,-1}};
    int cart_a=0,cart_d=0;
    struct TowerRuntime { i64 ready=0, fire=-1; int target=-1; };
    std::vector<TowerRuntime> cart_towers;
    i64 enhanced_hits=0, enhanced_damage=0, live_redeploys=0;
    struct Site {i64 hp=MORTAR_MAX_HP,ready=0; int owner=-1,burst=0; i64 heading=0,generation=0;};
    std::array<Site,3> site{}; // 0,1 sentry; 2 mortar. Undeployed pads are not attackable.
    struct Salvo{i64 fired,x,y;int operator_slot;};
    std::vector<Salvo> salvos;
    struct Notice{i64 tick,phase,x,y; int who; i64 radius=0;}; // 0 fire, 1 telegraph, 2 impact
    std::vector<Notice> notices;
    struct Channel{int pad=-1,n=0; i64 x=0,y=0;};
    std::array<Channel,6> channels{};
    i64 sentry_shots=0,charged=0,custom_shots=0,sentry_kills=0,p_m_shots[2]{},m_hits[2]{},m_dealt[2]{},m_dead[2]{},m_warn=0,m_blast=0,site_deaths=0,rebuilt=0,deployed=0,interrupts=0;
    struct AimObservation{ i64 tick,x,y; std::vector<std::array<i64,2>> enemies;};
    // World-space, single-tick orders from independent turret processes.
    std::array<i64,2> turret_order{{-2,-2}}; // -2 default, -1 hold
    using AimFn=i64(*)(const AimObservation&); std::array<AimFn,6> sentry_aim{};
    std::array<i64,6> received_damage_tick{{-1,-1,-1,-1,-1,-1}};
    std::vector<i64> route_arc;

    explicit Game(const Config& c = Config(), u64 sd = 1, bool lg = false)
        : cfg(c), seed(sd), rng(sd), log(lg) {
        if(!cfg.crown)cfg.zone_x += rng.range(-1500, 1500);
        if(cfg.payload.enabled) {
            if (cfg.steps <= 0) cfg.steps = 2400;
            route_arc.push_back(0); for(size_t j=1;j<cfg.payload.track.size();++j){auto p=cfg.payload.track[j-1],q=cfg.payload.track[j];route_arc.push_back(route_arc.back()+isqrt((q[0]-p[0])*(q[0]-p[0])+(q[1]-p[1])*(q[1]-p[1])));}
            std::tie(cart_x,cart_y)=payload_point(0);
            cfg.zone_x=cart_x; cfg.zone_y=cart_y; cfg.zone_r=cfg.payload.radius;
            cart_towers.resize(cfg.payload.towers.size());
        }
        nav.build(cfg);
        items[0] = {0, cfg.hp_item_x, cfg.hp_item_y, false, cfg.hp_item_first};
        items[1] = {1, cfg.sp_item_x, cfg.sp_item_y, false, cfg.sp_item_first};
        crown_boost = {2, cfg.crown_boost_x, cfg.crown_boost_y, false, cfg.crown_boost_first};
        std::array<Loadout, 6> def{};
        for (int i = 0; i < 6; ++i) {
            def[i].body = i % 3;
            def[i].main_w = i % 4;
            def[i].sub_w = (i + 1) % 4;
            def[i].move_s = i % 3;
            def[i].def_s = i % 3;
            def[i].ult_s = i % 4;
        }
        set_loadouts(def);
    }

    void set_loadouts(const std::array<Loadout, 6>& los) {
        static const i64 init_x[3] = {-4500, 0, 4500};
        static const i64 init_y[3] = {-82000, -79000, -82000};
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            u = Unit{};
            u.slot = p;
            u.team = cfg.crown ? p/2 : (p < 3 ? 0 : 1);
            u.lo = los[p];
            // 合法化配置
            if (u.lo.body < 0 || u.lo.body > 2) u.lo.body = BODY_MEDIUM;
            if (u.lo.main_w < 0 || u.lo.main_w > 3) u.lo.main_w = WEP_ENERGY;
            if (u.lo.sub_w < 0 || u.lo.sub_w > 3) u.lo.sub_w = WEP_ENERGY;
            if (u.lo.move_s < 0 || u.lo.move_s > 2) u.lo.move_s = MOVE_DASH;
            if (u.lo.def_s < 0 || u.lo.def_s > 2) u.lo.def_s = DEF_SHIELD;
            if (u.lo.ult_s < 0 || u.lo.ult_s > 3) u.lo.ult_s = ULT_LASER;

            u.base_speed = body_base_speed(u.lo.body);
            if (u.lo.body == BODY_LARGE) {
                u.max_hp = 15000;
                u.radius = 1500;
            } else if (u.lo.body == BODY_MEDIUM) {
                u.max_hp = 10000;
                u.radius = 1000;
            } else {
                u.max_hp = 6000;
                u.radius = 600;
            }
            u.hp = u.max_hp;
            const int idx = p % 3;
            u.x = init_x[idx];
            u.y = u.team == 0 ? init_y[idx] : -init_y[idx];
            u.dir = u.team == 0 ? 90000 : 270000;
            if(cfg.crown) crown_spawn(u,p%2);
            if(cfg.payload.enabled && p>=3) u.x=(p==3?-3300:3300);
            if(cfg.payload.enabled && cfg.payload.mirror)u.x=-u.x;
            if(cfg.payload.enabled && p==5) {u.alive=false; u.hp=0; u.respawn_t=cfg.steps+1;}
        }
    }

    static bool in_rect(i64 x, i64 y, const Rect& r, i64 pad) {
        return x >= r.x0 - pad && x <= r.x1 + pad && y >= r.y0 - pad && y <= r.y1 + pad;
    }

    void crown_spawn(Unit& u,int lane) const {
        const auto& g=cfg.crown_gates.at(u.team);
        // Equal edge pods use the true inward edge normal, not their hand-drawn axis.
        const i64 dir=cfg.lake.equal_edge_spawns?(g.y<0?90000:g.x<0?330000:210000):atan2_mdeg(-g.y,-g.x);
        // Both positions are wholly inside the gate. Try several tangent offsets on respawn.
        for(int j=0;j<21;++j){
            const i64 side=(lane==0?-1:1)*(j==0?3000:1500+300*((j+1)/2))*(j%2?-1:1);
            const i64 depth=(cfg.lake.on?5500:0)+(j<8?0:(j%3==0?-4000:j%3==1?4000:7000));
            const i64 xx=g.x+tdiv(side*cos_mdeg(dir+90000)+depth*cos_mdeg(dir),TRIG_SCALE);
            const i64 yy=g.y+tdiv(side*sin_mdeg(dir+90000)+depth*sin_mdeg(dir),TRIG_SCALE);
            if((xx-g.x)*(xx-g.x)+(yy-g.y)*(yy-g.y)>(g.r-u.radius)*(g.r-u.radius))continue;
            if(!point_legal_for_unit(xx,yy,u.radius,false))continue;
            bool overlap=false;
            for(const auto& q:units)if(q.alive&&q.slot!=u.slot){
                const i64 dx=xx-q.x,dy=yy-q.y,rr=u.radius+q.radius;
                if(dx*dx+dy*dy<rr*rr){overlap=true;break;}
            }
            if(!overlap){u.x=xx;u.y=yy;u.dir=dir;return;}
        }
        // A full spawn waits rather than telefragging. At most two players can legally be inside.
        u.alive=false;u.hp=0;u.respawn_t=1;
    }

    int kill_sp_base()const{return cfg.crown&&cfg.crown_text_sp?6:5;}
    int ghost_sp_reward(int actor)const{return cfg.crown&&(cfg.crown_text_sp||actor==crown_holder)?25:20;}
    bool crown_discount(const Unit& u)const{return cfg.crown&&cfg.crown_cooldown&&u.slot==crown_holder;}
    static i64 crown_scaled(i64 d,bool discount){return discount?(d*4+2)/5:d;}
    i64 crown_cd(const Unit& u,i64 length) const {return crown_scaled(length,crown_discount(u));}
    i64 crown_damage(Unit& u,i64 d) {
        if(!cfg.crown||!cfg.crown_damage||u.slot!=crown_holder)return d;
        const i64 after=tdiv(d*4,5);
        crown_protected_damage[u.team]+=d-after;
        return after;
    }
    bool crown_blocks(i64 ax,i64 ay,i64 bx,i64 by,i64 radius,bool projectile)const{
        if(!cfg.crown||(ax==bx&&ay==by))return false;
        for(const auto& g:cfg.crown_gates){
            const i64 dx=ax-g.x,dy=ay-g.y,ex=bx-g.x,ey=by-g.y;
            const i64 a=dx*dx+dy*dy,b=ex*ex+ey*ey;
            const i64 center2=g.r*g.r; const i64 outer=g.r+radius;
            if(a<center2){
                if(projectile&&!g.projectile_out){
                    const i64 inner=imax(1LL,g.r-radius);
                    if(b>=inner*inner&&(b>a||a<inner*inner))return true;
                }
                continue;
            }
            if(a<=outer*outer){
                // Allow a body already in the padded rim to withdraw, without tunnelling through the disk.
                if(dx*(bx-ax)+dy*(by-ay)<0)return true;
            }else if(seg_circle_dist2(ax,ay,bx,by,g.x,g.y)<outer*outer)return true;
        }
        return false;
    }
    bool in_own_spawn(const Unit& u) const {
        if(cfg.crown){
            const auto& g=cfg.crown_gates.at(u.team);
            const i64 dx=u.x-g.x,dy=u.y-g.y;
            return dx*dx+dy*dy<g.r*g.r;
        }
        const i64 sy = u.team == 0 ? -cfg.hex_h : cfg.hex_h;
        const i64 dx = u.x, dy = u.y - sy;
        return dx * dx + dy * dy <= cfg.spawn_r * cfg.spawn_r;
    }

    bool point_legal_for_unit(i64 x, i64 y, i64 rad, bool allow_water) const {
        if (!NavGrid::inside_hex(cfg, x, y, rad)) return false;
        if(cfg.payload.enabled && (payload_inside(x,y,rad)||sentry_crosses({x,y},{x,y},rad))) return false;
        for (const Rect& w : cfg.walls) {
            if (in_rect(x, y, w, rad - 1)) return false;
        }
        if (!allow_water) {
            if(cfg.lake.wet(x,y,rad))return false;
            for (const Rect& wt : cfg.waters) {
                if (in_rect(x, y, wt, rad - 1)) return false;
            }
        }
        return true;
    }

    bool in_any_water(i64 x, i64 y, i64 rad) const {
        if(cfg.lake.wet(x,y,rad))return true;
        for (const Rect& wt : cfg.waters) {
            if (in_rect(x, y, wt, rad - 1)) return true;
        }
        return false;
    }

    struct PhasePoint { i64 x=0,y=0; };
    using PhasePoints=std::array<PhasePoint,6>;
    void step_dash_move(Unit& u,PhasePoint* requested=nullptr) const {
        const i64 prev_x = u.x, prev_y = u.y;
        u.dash_prev_x = prev_x;
        u.dash_prev_y = prev_y;
        u.dash_step_tick = t;
        if(requested)*requested={u.dash_dx,u.dash_dy};
        move_terrain(u,u.x+u.dash_dx,u.y+u.dash_dy,true);
        --u.dash_t;

        if (in_any_water(u.x, u.y, u.radius)) {
            if (!u.dash_in_water && !in_any_water(prev_x, prev_y, u.radius)) {
                i64 lo = 0, hi = 1024;
                while (lo < hi) {
                    const i64 mid = (lo + hi + 1) >> 1;
                    const i64 cx = prev_x + tdiv((u.x - prev_x) * mid, 1024);
                    const i64 cy = prev_y + tdiv((u.y - prev_y) * mid, 1024);
                    if (!in_any_water(cx, cy, u.radius)) lo = mid;
                    else hi = mid - 1;
                }
                u.dash_water_entry_x = prev_x + tdiv((u.x - prev_x) * lo, 1024);
                u.dash_water_entry_y = prev_y + tdiv((u.y - prev_y) * lo, 1024);
                u.dash_in_water = true;
            }
        } else {
            u.dash_in_water = false;
        }

        if (u.dash_t == 0) {
            u.dash_slow_immune_t = 11;  // 结束后保留 10 刻 (0.5 秒) 免疫减速
            clear_slow(u);
            if(in_any_water(u.x,u.y,u.radius))phase_finish_dash_on_land(u,{prev_x,prev_y});
            u.dash_in_water = false;
        }
    }

    void push_out_rect(i64& x, i64& y, const Rect& r, i64 rad) const {
        const i64 rx0 = r.x0 - rad, rx1 = r.x1 + rad;
        const i64 ry0 = r.y0 - rad, ry1 = r.y1 + rad;
        if (x > rx0 && x < rx1 && y > ry0 && y < ry1) {
            const i64 dl = x - rx0, dr = rx1 - x, db = y - ry0, dt = ry1 - y;
            const i64 m = imin(imin(dl, dr), imin(db, dt));
            if (m == dl) x = rx0;
            else if (m == dr) x = rx1;
            else if (m == db) y = ry0;
            else y = ry1;
        }
    }

    void clamp_to_arena(Unit& u, bool allow_water) const {
        for (int it = 0; it < 2; ++it) {
            // 六边形 6 条内向半平面
            if (u.y < -cfg.hex_h + u.radius) u.y = -cfg.hex_h + u.radius;
            if (u.y > cfg.hex_h - u.radius) u.y = cfg.hex_h - u.radius;
            const i64 rhs = 86600000LL - 1000LL * u.radius;
            auto fix_half = [&](i64 a, i64 b) {
                const i64 val = a * u.x + b * u.y;
                if (val > rhs) {
                    const i64 excess = val - rhs;
                    // 法向长度平方 = 866^2 + 500^2 ≈ 1000^2
                    u.x -= tdiv(excess * a, 1000000LL);
                    u.y -= tdiv(excess * b, 1000000LL);
                }
            };
            fix_half(866, 500);
            fix_half(866, -500);
            fix_half(-866, 500);
            fix_half(-866, -500);
            for (const Rect& w : cfg.walls) push_out_rect(u.x, u.y, w, u.radius);
            if (!allow_water) {
                for (const Rect& wt : cfg.waters) push_out_rect(u.x, u.y, wt, u.radius);
            }
        }
    }

    static i64 seg_circle_dist2(i64 x0, i64 y0, i64 x1, i64 y1, i64 cx, i64 cy) {
        const i64 dx = x1 - x0, dy = y1 - y0;
        const i64 fx = cx - x0, fy = cy - y0;
        const i64 len2 = dx * dx + dy * dy;
        i64 px = x0, py = y0;
        if (len2 > 0) {
            i64 dot = fx * dx + fy * dy;
            if (dot < 0) dot = 0;
            if (dot > len2) dot = len2;
            px = x0 + tdiv(dx * dot, len2);
            py = y0 + tdiv(dy * dot, len2);
        }
        const i64 ex = cx - px, ey = cy - py;
        return ex * ex + ey * ey;
    }

    static bool seg_circle_hit(i64 x0, i64 y0, i64 x1, i64 y1, i64 cx, i64 cy, i64 r) {
        return seg_circle_dist2(x0, y0, x1, y1, cx, cy) <= r * r;
    }

    // ------------------------------------------------------------------ 观察（统一视角）

    Obs observe(int slot) const {
        Obs o;
        const Unit& self = units[slot];
        const int my_team = self.team;
        const bool mirror=!cfg.crown&&my_team!=0;
        o.self_slot=slot;o.crown_mode=cfg.crown;
        if(cfg.crown){
            if(cfg.lake.on&&cfg.lake.mortar){o.mortar_state=mortar_stage();o.mortar_owner=o.mortar_state?m_owner:-1;
              o.mortar_hp=m_hp;o.mortar_cd=imax(0,m_next-t);
              if(o.mortar_state==2){o.mortar_x=m_x;o.mortar_y=m_y;o.mortar_radius=25000;}}
            o.public_crown_holder=crown_holder;
            o.public_crown_x=crown_x;o.public_crown_y=crown_y;
            for(int i=0;i<3;++i){o.crown_scores[i]=score[i];o.crown_hold_ticks[i]=crown_hold[i];}
        }
        o.t = t;
        o.left = cfg.steps - t;
        o.my_score = score[my_team];
        o.opp_score = cfg.crown?score[(my_team+1)%3]:score[1-my_team];
        o.zone_owner = zone_owner < 0 ? -1 : (zone_owner == my_team ? 0 : 1);
        o.zone_prog = !mirror ? zone_prog : -zone_prog;
        o.hp_item_on = items[0].active ? 1 : 0;
        o.hp_item_timer = items[0].active ? 0 : items[0].timer;
        o.sp_item_on = items[1].active ? 1 : 0;
        o.sp_item_timer = items[1].active ? 0 : items[1].timer;

        int order[6];
        order[0] = slot;
        int k = 1;
        for (int p = 0; p < 6; ++p)
            if (p != slot && units[p].team == my_team) order[k++] = p;
        for (int p = 0; p < 6; ++p)
            if (units[p].team != my_team) order[k++] = p;
        if(cfg.crown)for(int p=0;p<6;++p)order[p]=p;
        int abs_to_vis[6]{};
        for (int i = 0; i < 6; ++i) abs_to_vis[order[i]] = i;

        for (int i = 0; i < 6; ++i) {
            const Unit& u = units[order[i]];
            UnitObs& uo = o.units[i];
            uo.vis_slot = i;
            uo.team = cfg.crown ? u.team : (u.team == my_team ? 0 : 1);
            uo.body = u.lo.body;
            uo.main_w = u.lo.main_w;
            uo.sub_w = u.lo.sub_w;
            uo.move_s = u.lo.move_s;
            uo.def_s = u.lo.def_s;
            uo.ult_s = u.lo.ult_s;
            uo.alive = u.alive ? 1 : 0;
            const bool hidden = hidden_for(self,u);
            uo.visible = hidden ? 0 : 1;
            if (hidden) {
                uo.x = 0;
                uo.y = 0;
                uo.dir = 0;
                uo.hp = 0;
                uo.max_hp = u.max_hp;
                uo.shield = 0;
                uo.sp = 0;
                uo.bounty = 0;
                uo.msg = 0;
                uo.deflect_dir = 0;
                uo.windup_arg0 = 0;
                uo.windup_arg1 = 0;
                uo.slow_t = 0;
                uo.spawn_haste_t = 0;
                uo.overload_t = 0;
                uo.empower_blade_t = 0;
                uo.double_fire_cd = 0;
                for (int c = 0; c < 4; ++c) uo.ult_target_cd[c] = 0;
                uo.haste_t = 0;
                uo.phantom_t = 0;
                uo.double_ready_t = 0;
                uo.shield_t = 0;
                uo.growth_t = 0;
                uo.grievous_t = 0;
            } else {
                uo.x = u.x;
                uo.y = !mirror ? u.y : -u.y;
                uo.dir = !mirror ? u.dir : mirror_mdeg(u.dir);
                uo.hp = u.hp;
                uo.max_hp = u.max_hp;
                uo.shield = u.shield;
                uo.sp = u.sp;
                uo.stun_t = u.stun_t;
                uo.windup_t = u.public_windup_t();
                uo.windup_kind = u.public_windup_kind();
                uo.recovery_t = u.recovery_t;
                uo.dash_t = u.dash_t;
                uo.laser_t = u.laser_t;
                uo.deflect_t = u.deflect_t;
                uo.invuln_t = u.invuln_t;
                uo.unstop_t = u.unstop_t;
                uo.stealth_t = u.team == my_team ? u.stealth_t : 0;
                uo.respawn_t = u.respawn_t;
                uo.bless_t = u.bless_lock_t;
                if (u.team == my_team) {
                    uo.cd_main = u.cd_main;
                    uo.cd_sub = u.cd_sub;
                    uo.cd_gcd = u.cd_gcd;
                    uo.cd_skill = u.cd_skill;
                    uo.cd_move = u.cd_move;
                    uo.cd_def = u.cd_def;
                    uo.msg = u.msg;
                }
                if (u.slot == slot) {
                    uo.slow_t = imax(u.slow_t, u.blade_slow_t);
                    uo.spawn_haste_t = u.spawn_haste_t;
                    uo.overload_t = u.overload_t;
                    uo.empower_blade_t = u.empower_blade_t;
                    uo.double_fire_cd = u.double_fire_cd;
                    uo.haste_t = u.haste_t;
                    uo.phantom_t = u.phantom_t;
                    uo.double_ready_t = u.double_ready_t;
                }
                for (int c = 0; c < 4; ++c) uo.ult_target_cd[c] = u.ult_target_cd[c];
                uo.shield_t = u.shield_t;
                uo.growth_t = u.growth_t;
                uo.grievous_t = u.grievous_t;
                uo.bounty = u.bounty;
                uo.deflect_dir = (u.deflect_t > 0) ? (!mirror ? u.deflect_dir : mirror_mdeg(u.deflect_dir)) : 0;
                if (uo.windup_t > 0) {
                    if (u.windup_kind == 5) {
                        uo.windup_arg0 = u.windup_arg0;
                        uo.windup_arg1 = !mirror ? u.windup_arg1 : -u.windup_arg1;
                    } else if (u.windup_kind == 7 || u.windup_kind == 8) {
                        uo.windup_arg0 = (u.windup_arg0 >= 0 && u.windup_arg0 < 6) ? abs_to_vis[u.windup_arg0] : -1;
                        uo.windup_arg1 = 0;
                    } else {
                        const i64 aim = u.public_windup_dir();
                        uo.windup_arg0 = !mirror ? aim : mirror_mdeg(aim);
                        uo.windup_arg1 = 0;
                    }
                } else {
                    uo.windup_arg0 = 0;
                    uo.windup_arg1 = 0;
                }
            }
        }
        for (const Projectile& pr : projs) {
            if (!pr.active) continue;
            ProjObs po;
            po.kind = pr.kind;
            po.team = cfg.crown ? pr.team : (pr.team == my_team ? 0 : 1);
            po.x = pr.x;
            po.y = !mirror ? pr.y : -pr.y;
            po.vx = pr.vx;
            po.vy = !mirror ? pr.vy : -pr.vy;
            po.radius = pr.radius;
            po.target_slot = (pr.kind == 3 && pr.target_slot >= 0 && pr.target_slot < 6) ? abs_to_vis[pr.target_slot] : -1;
            o.projs.push_back(po);
        }
        return o;
    }

    int resolve_vis_slot(int self_slot, i64 vis_idx) const {
        const int my_team = units[self_slot].team;
        int order[6];
        order[0] = self_slot;
        int k = 1;
        for (int p = 0; p < 6; ++p)
            if (p != self_slot && units[p].team == my_team) order[k++] = p;
        for (int p = 0; p < 6; ++p)
            if (units[p].team != my_team) order[k++] = p;
        if (vis_idx < 0 || vis_idx >= 6) return -1;
        return order[vis_idx];
    }

    Action to_world_action(int slot, const Action& raw) const {
        Action a = raw;
        if (!a.ok || !action_in_range(a)) {
            a = Action{};
            a.ok = false;
            return a;
        }
        if (a.msg < 0 || a.msg > 255) a.msg = 0;
        if(cfg.crown)return a; // world coordinates and absolute target slots. No legacy 3v3 translation.
        const int my_team = units[slot].team;
        if (my_team == 1) {
            if(cfg.payload.v3 && a.kind==9)a.arg2=-a.arg2;
            if (a.kind == ACT_MOVE || a.kind == ACT_MOVE_SKILL) {
                a.arg0 = mirror_mdeg(a.arg0);
            } else if (a.kind == ACT_PRIMARY || a.kind == ACT_SECONDARY) {
                const int w = a.kind == ACT_PRIMARY ? units[slot].lo.main_w : units[slot].lo.sub_w;
                if (w != WEP_STAFF) a.arg0 = mirror_mdeg(a.arg0);
            } else if (a.kind == ACT_SKILL) {
                if (units[slot].lo.main_w == WEP_STAFF) a.arg1 = -a.arg1;
            } else if (a.kind == ACT_DEF_SKILL) {
                if (units[slot].lo.def_s == DEF_DEFLECT) a.arg0 = mirror_mdeg(a.arg0);
            } else if (a.kind == ACT_ULT) {
                if (units[slot].laser_t > 0 || units[slot].lo.ult_s == ULT_LASER) a.arg0 = mirror_mdeg(a.arg0);
            }
        }
        // 把涉及选人槽位的视角编号预先解析到绝对 slot，防止 3 刻后不变但清晰
        if ((a.kind == ACT_PRIMARY && units[slot].lo.main_w == WEP_STAFF) ||
            (a.kind == ACT_SECONDARY && units[slot].lo.sub_w == WEP_STAFF)) {
            const int idx = (a.arg0 >= 0 && a.arg0 <= 2) ? int(a.arg0) : 0;
            a.arg0 = resolve_vis_slot(slot, idx);
        } else if (a.kind == ACT_DEF_SKILL && units[slot].lo.def_s == DEF_SHIELD) {
            const int idx = (a.arg0 >= 0 && a.arg0 <= 2) ? int(a.arg0) : 0;
            a.arg0 = resolve_vis_slot(slot, idx);
        } else if (a.kind == ACT_ULT && units[slot].laser_t == 0) {
            if (units[slot].lo.ult_s == ULT_DEATH || units[slot].lo.ult_s == ULT_PHANTOM) {
                i64 idx = a.arg0;
                if (idx >= 0 && idx <= 2) idx += 3;
                a.arg0 = (idx >= 3 && idx <= 5) ? resolve_vis_slot(slot, idx) : -1;
            } else if (units[slot].lo.ult_s == ULT_BLESS) {
                const int idx = (a.arg0 >= 0 && a.arg0 <= 2) ? int(a.arg0) : 0;
                a.arg0 = resolve_vis_slot(slot, idx);
            }
        }
        return a;
    }

    static bool action_in_range(const Action& a) {
        return iabs(a.kind) <= 100 && iabs(a.arg0) <= ACTION_ABS_MAX && iabs(a.arg1) <= ACTION_ABS_MAX &&
               iabs(a.arg2) <= ACTION_ABS_MAX && iabs(a.msg) <= ACTION_ABS_MAX;
    }

    // ------------------------------------------------------------------ 核心战斗与结算

    static bool traceable(const Action& a) { return a.kind != ACT_NONE && a.kind != ACT_MOVE; }

    CmdTrace make_cmd(const Unit& u, const Action& a, i64 submitted) const {
        return {submitted, t, u.slot, static_cast<ActionKind>(a.kind), a.arg0, a.arg1};
    }

    void emit_cmd(CmdTrace& cmd, CmdOutcome outcome = CMD_EXECUTED, const char* reason = "ok") {
        if (cmd.submit_tick < 0) return;
        cmd.outcome = outcome;
        cmd.reason = reason;
        cmd_traces.push_back(cmd);
        cmd.submit_tick = -1;
    }

    void track_entity_cmd(int id, const CmdTrace& cmd) {
        if (cmd.submit_tick >= 0) pending_entity_cmds.emplace(id, cmd);
    }

    void finish_entity_cmd(int id, CmdOutcome outcome = CMD_EXECUTED, const char* reason = "ok") {
        const auto it = pending_entity_cmds.find(id);
        if (it == pending_entity_cmds.end()) return;
        emit_cmd(it->second, outcome, reason);
        pending_entity_cmds.erase(it);
    }

    void reject_cmd(const Unit& u, const Action& a, i64 submitted, const char* reason) {
        if (!traceable(a)) return;
        CmdTrace cmd = make_cmd(u, a, submitted);
        emit_cmd(cmd, CMD_REJECTED, reason);
    }

    // Resolve body constraints from independent endpoint proposals. No arbitrary direction from a team ID or slot.
    PhasePoints phase_positions() const {
        PhasePoints a{}; for (int p=0;p<6;++p) a[p]={units[p].x,units[p].y}; return a;
    }
    static i64 phase_sq(PhasePoint a,PhasePoint b){const i64 dx=a.x-b.x,dy=a.y-b.y;return dx*dx+dy*dy;}
    static PhasePoint phase_lerp(PhasePoint a,PhasePoint b,i64 k,i64 scale) {
        return {a.x+tdiv((b.x-a.x)*k,scale),a.y+tdiv((b.y-a.y)*k,scale)};
    }
    #include "payload.inc"
    PhasePoint phase_terrain(PhasePoint from,PhasePoint to,i64 radius,bool dash,bool slide_cart=true) const {
        if(from.x==to.x && from.y==to.y)return from;
        auto legal=[&](PhasePoint q){return point_legal_for_unit(q.x,q.y,radius,dash);};
        if (!legal(from)) {
            // Imported/respawn state or the last stride of a dash starting inside water.
            // Use the already legal proposed exit; don't force a water exit by selecting a world axis.
            return legal(to)&&!crown_blocks(from.x,from.y,to.x,to.y,radius,false)&&
                 (!cfg.payload.enabled||(!payload_crosses(from,to,radius)
                 &&!payload_gate_blocks(from,to,radius,false,dash)))?to:from;
        }
        auto pass=[&](PhasePoint q){return legal(q)&&
            !NavGrid::segment_hits_obstacle(cfg,from.x,from.y,q.x,q.y,radius-1,!dash)&&
            !crown_blocks(from.x,from.y,q.x,q.y,radius,false)&&
            (!cfg.payload.enabled||(!payload_crosses(from,q,radius)&&!sentry_crosses(from,q,radius)&&!payload_gate_blocks(from,q,radius,false,dash)));};
        if(pass(to))return to;
        auto clip=[&](PhasePoint dest){
            i64 a=0,b=1024;
            while(a<b){i64 mid=(a+b+1)/2;if(pass(phase_lerp(from,dest,mid,1024)))a=mid;else b=mid-1;}
            return phase_lerp(from,dest,a,1024);
        };
        const PhasePoint straight=clip(to);
        // The cart may lie behind an earlier wall. Slide on the cart only if the
        // straight clipped point is actually on its contact perimeter (binary-search tolerance).
        if(cfg.payload.enabled && slide_cart && payload_crosses(from,to,radius) &&
           isqrt(phase_sq(straight,{cart_x,cart_y}))<=cfg.payload.body+radius+3+isqrt(phase_sq(from,to))/1024) {
            const i64 dx=straight.x-cart_x,dy=straight.y-cart_y, den=dx*dx+dy*dy;
            if(den){
                const i64 rx=to.x-straight.x,ry=to.y-straight.y, dot=dx*rx+dy*ry;
                auto q=phase_terrain(straight,{straight.x+rx-tdiv(dx*dot,den),
                    straight.y+ry-tdiv(dy*dot,den)},radius,dash,false);
                return q;
            }
        }
        // Slide along a wall if one axis makes strictly better intended progress. Equal alternatives
        // retain the straight prefix instead of preferring a global axis around a symmetric corner.
        const auto side_x=clip({to.x,from.y}), side_y=clip({from.x,to.y});
        auto value=[&](PhasePoint q){return (q.x-from.x)*(to.x-from.x)+(q.y-from.y)*(to.y-from.y);};
        const i64 v=value(straight),vx=value(side_x),vy=value(side_y);
        return vx>v&&vx>vy?side_x:vy>v&&vy>vx?side_y:straight;
    }
    void move_terrain(Unit& u,i64 x,i64 y,bool dash) const {
        const auto q=phase_terrain({u.x,u.y},{x,y},u.radius,dash);
        u.x=q.x;u.y=q.y;
    }
    void phase_finish_dash_on_land(Unit& u,PhasePoint prev) const {
        const PhasePoint wet{u.x,u.y},entry{u.dash_water_entry_x,u.dash_water_entry_y};
        auto legal=[&](PhasePoint p){return point_legal_for_unit(p.x,p.y,u.radius,false);};
        bool have=false,tied=false;PhasePoint best{};std::array<i64,3> key{};
        auto candidate=[&](PhasePoint q){
            if(!legal(q))return;
            const std::array<i64,3> k{phase_sq(wet,q),phase_sq(prev,q),
                (q.x-wet.x)*u.dash_dx+(q.y-wet.y)*u.dash_dy};
            if(!have||k<key){have=true;tied=false;best=q;key=k;}
            else if(k==key&&(best.x!=q.x||best.y!=q.y))tied=true;
        };
        for(const auto& w:cfg.waters)if(in_rect(wet.x,wet.y,w,u.radius-1)){
            candidate({w.x0-u.radius,wet.y});candidate({w.x1+u.radius,wet.y});
            candidate({wet.x,w.y0-u.radius});candidate({wet.x,w.y1+u.radius});
        }
        // Same preference as the original dash for the entrance when it is reasonably near.
        if(u.dash_in_water&&legal(entry)&&(!have||tied||phase_sq(wet,entry)<=16*key[0]))best=entry;
        else if(!have||tied){
            if(!legal(prev))return; // impossible imported map/pose: no invented side; retain the constrained pose
            best=prev;
        }
        u.x=best.x;u.y=best.y;
    }
    void phase_body_contacts(const PhasePoints& start,const std::array<bool,6>& jump={},const PhasePoints* approaches=nullptr) {
        auto q=phase_positions();
        auto active=[&](int i){return units[i].alive;};
        auto rsum=[&](int a,int b){return units[a].radius+units[b].radius;};
        auto intersects=[&](int a,int b){
            const i64 r=rsum(a,b);return active(a)&&active(b)&&phase_sq(q[a],q[b])<r*r;
        };

        // A dash may NOT tunnel through another body merely because its end is past it.
        // Teleport proposals deliberately do NOT sweep the route from old to new location.
        for(int pass=0;pass<8;++pass) {
            std::array<i64,6> cap{};cap.fill(1024);
            for(int a=0;a<6;++a)for(int b=a+1;b<6;++b){
                if(!active(a)||!active(b)||jump[a]||jump[b])continue;
                const i64 r=rsum(a,b),r2=r*r;
                const PhasePoint d0{start[b].x-start[a].x,start[b].y-start[a].y};
                const PhasePoint d1{q[b].x-q[a].x,q[b].y-q[a].y};
                const i64 hi2=phase_sq(d1,{}),lo2=phase_sq(d0,{});
                if(lo2<r2 || hi2==0 || (hi2<r2 && d0.x*d1.x+d0.y*d1.y>=0))continue;
                const i64 dx=d1.x-d0.x,dy=d1.y-d0.y,den=dx*dx+dy*dy;
                if(!den)continue;
                const i64 dot=-(d0.x*dx+d0.y*dy);
                if(dot<=0)continue;
                const i64 at=iclamp(tdiv(dot*1024,den),0LL,1024LL);
                if(phase_sq(phase_lerp(d0,d1,at,1024),{})>=r2)continue;
                i64 lo=0,hi=at;
                // Search up to closest approach, so first contact wins, not the interval after passing through.
                while(lo<hi){const i64 mid=(lo+hi+1)/2;
                    const auto qa=phase_lerp(start[a],q[a],mid,1024);
                    const auto qb=phase_lerp(start[b],q[b],mid,1024);
                    if(phase_sq(qa,qb)>=r2)lo=mid;else hi=mid-1;
                }
                const i64 safe=imax(0,lo-1);cap[a]=imin(cap[a],safe);cap[b]=imin(cap[b],safe);
            }
            bool change=false;
            for(int p=0;p<6;++p)if(cap[p]<1024){
                const auto r=phase_lerp(start[p],q[p],cap[p],1024);
                if(!point_legal_for_unit(r.x,r.y,units[p].radius,units[p].dash_t>0))continue;
                change|=r.x!=q[p].x||r.y!=q[p].y;q[p]=r;
            }
            if(!change)break;
        }

        // Jacobi relaxation: all displacements computed first from the same positions, then applied.
        // Largest separations first would reintroduce ordering on exact ties.
        for(int pass=0;pass<32;++pass){
            PhasePoints nudge{};std::array<int,6> contacts{};
            for(int a=0;a<6;++a)for(int b=a+1;b<6;++b){
                if(!intersects(a,b))continue;
                i64 dx=q[b].x-q[a].x,dy=q[b].y-q[a].y,d=isqrt(dx*dx+dy*dy);
                const i64 pen=rsum(a,b)-d;
                if(!d){dx=start[b].x-start[a].x;dy=start[b].y-start[a].y;d=isqrt(dx*dx+dy*dy);}
                if(!d&&approaches){
                    dx=(*approaches)[b].x-(*approaches)[a].x;dy=(*approaches)[b].y-(*approaches)[a].y;d=isqrt(dx*dx+dy*dy);
                }
                if(!d)continue; // identical position and approach: no physically distinguished direction
                const i64 s=pen/2+2;
                const PhasePoint off{tdiv(dx*s,d),tdiv(dy*s,d)};
                nudge[a].x-=off.x;nudge[a].y-=off.y;nudge[b].x+=off.x;nudge[b].y+=off.y;
                ++contacts[a];++contacts[b];
            }
            bool change=false;
            for(int p=0;p<6;++p)if(contacts[p]){
                // Average simultaneous impulses; no single pair can take a second turn at pushing.
                const i64 div=contacts[p];
                const auto n=phase_terrain(q[p],{q[p].x+tdiv(nudge[p].x,div),q[p].y+tdiv(nudge[p].y,div)},
                                         units[p].radius,units[p].dash_t>0);
                change|=n.x!=q[p].x||n.y!=q[p].y;q[p]=n;
            }
            if(!change)break;
        }
        // A wall or dense cluster can prevent convergence. Retreat all contra-positioned members
        // to their pre-move legal positions together, expanding the retreat set if it creates contact.
        // Truly coincident history+intent remains tied; it never becomes a seat-dependent displacement.
        std::array<bool,6> rewind{};
        for(int iter=0;iter<6;++iter){
            bool changed=false;
            for(int a=0;a<6;++a)for(int b=a+1;b<6;++b){
                if(!intersects(a,b))continue;
                if(phase_sq(start[a],start[b])<rsum(a,b)*rsum(a,b) && q[a].x==start[a].x && q[a].y==start[a].y &&
                   q[b].x==start[b].x && q[b].y==start[b].y)continue;
                for(int p:{a,b})if(!rewind[p]&&point_legal_for_unit(start[p].x,start[p].y,units[p].radius,units[p].dash_t>0)){
                    rewind[p]=true;changed=true;
                }
            }
            if(!changed)break;
            for(int p=0;p<6;++p)if(rewind[p])q[p]=start[p];
        }
        for(int p=0;p<6;++p)if(active(p)){
            Unit& u=units[p];u.x=q[p].x;u.y=q[p].y;
            if(u.dash_t>0){
                if(!in_any_water(u.x,u.y,u.radius))u.dash_in_water=false;
                else if(!u.dash_in_water){
                    // A body correction, not the intended dash endpoint, put this player into water.
                    u.dash_in_water=true;u.dash_water_entry_x=start[p].x;u.dash_water_entry_y=start[p].y;
                }
            }
        }
    }

    // Phase-locked melee: read the same post-motion, post-defense geometry and mitigation for every swing.
    struct BladeRelease { bool ready=false,power=false;i64 dir=0;unsigned near_mask=0;CmdTrace cmd{}; };
    void phase_blades(std::array<BladeRelease,6>& blades) {
        if(std::none_of(blades.begin(),blades.end(),[](const BladeRelease& b){return b.ready;}))return;
        struct Hit { i64 amount=0;bool crit=false,control=false; };
        Hit hits[6][6]{};
        bool hit_any[6]{},ghost[6]{},ghost_sp[6]{},ended[6]{};
        i64 blade_heal[6]{},phantom_heal[6]{};
        for(int p=0;p<6;++p){
            ghost[p]=units[p].phantom_t>0;
            ghost_sp[p]=ghost[p]||t<=units[p].phantom_sp_grace_until;
        }
        for(int a=0;a<6;++a){
            const auto& b=blades[a];auto& u=units[a];if(!b.ready)continue;
            const i64 d=b.dir,ox=u.x+tdiv(u.radius*cos_mdeg(d),TRIG_SCALE),
                               oy=u.y+tdiv(u.radius*sin_mdeg(d),TRIG_SCALE);
            const i64 base=b.power?5500:3500;
            if(cfg.payload.v3)for(int id=0;id<3;++id)if(site_target(id,u.team)){auto q=site_xy(id);if(in_blade_arc(q[0]-ox,q[1]-oy,d,1800))hurt_site(id,base,a);}
            if(cfg.lake.on&&in_blade_arc(cfg.lake.mx-ox,cfg.lake.my-oy,d,1200))m_hurt(base);
            if(log)events.push_back({EV_SLICE,t,a,d,b.power?1:0,0});
            if(b.power)for(auto& pr:projs){
                if(!pr.active||pr.team==u.team||pr.kind==3)continue;
                const i64 dx=pr.x-ox,dy=pr.y-oy;
                if(isqrt(dx*dx+dy*dy)<=6000+pr.radius-100&&iabs(angle_diff_mdeg(d,atan2_mdeg(dy,dx)))<=75000){
                    projectile_near(pr,u);end_projectile(pr,"destroyed_by_blade");
                }
            }
            for(int p=0;p<6;++p){
                Unit& tg=units[p];if(!tg.alive||tg.team==u.team)continue;
                const i64 dx=tg.x-ox,dy=tg.y-oy;
                if(!in_blade_arc(dx,dy,d,tg.radius)){
                    if((b.near_mask&(1u<<p))||in_blade_arc(dx,dy,d,tdiv(tg.radius*3,2))||
                       (tg.dash_step_tick==t&&in_blade_arc(tg.dash_prev_x-ox,tg.dash_prev_y-oy,d,tg.radius)))
                        credit_evade(tg,base,true);
                    continue;
                }
                const i64 attack=(dx==0&&dy==0)?d:atan2_mdeg(dy,dx);
                const bool deflect=hit_deflect_shield(tg,attack);
                auto& h=hits[a][p];
                h.control=b.power&&!deflect; // unchanged: invulnerability alone is not unstoppable
                i64 v=in_own_spawn(tg)?tdiv(base,2):base;
                h.crit=tg.shield<=0&&iabs(angle_diff_mdeg(tg.dir,attack))<=60000;
                if(h.crit)v=tdiv(v*3,2);
                if(deflect){v=tdiv(v,5);if(tg.invuln_t==0)tg.deflect_blocked=true;}
                if(tg.invuln_t==0){h.amount=crown_damage(tg,v);hit_any[a]=true;++u.proj_hits;}
                if(deflect||tg.invuln_t>0)credit_evade(tg,base,true);
            }
        }
        for(int p=0;p<6;++p){
            auto& tg=units[p];i64 sum=0;
            for(int a=0;a<6;++a)if(hits[a][p].amount>0)sum+=hits[a][p].amount;
            if(!sum)continue;
            const i64 old=tg.hp,shield=imin(tg.shield,sum),body=sum-shield;
            const i64 floor=tg.bless_lock_t>0?100:0;
            const i64 after=body?imax(floor,old-body):old;
            const i64 hp=old-after;
            tg.hp=after;tg.shield-=shield;
            if(hp>0)tg.last_body_dmg_t=t; if(hp+shield>0)received_damage_tick[p]=t;
            if(shield>0&&tg.shield_owner>=0&&tg.shield_owner<6&&tg.shield_owner!=p&&units[tg.shield_owner].team==tg.team)
                units[tg.shield_owner].ally_shield_absorbed+=shield;
            if(!tg.shield){tg.shield_t=0;tg.shield_owner=-1;tg.shield_from_laser=false;}
            if(tg.bless_lock_t>0&&body>hp&&tg.bless_owner>=0&&tg.bless_owner<6&&units[tg.bless_owner].team==tg.team){
                auto& owner=units[tg.bless_owner];owner.bless_dmg_saved+=body-hp;
                if(old-body<=0&&!tg.bless_saved){tg.bless_saved=true;++owner.bless_lethal_saves;}
            }
            tg.dmg_taken+=hp+shield;
            int last=-1; i64 largest=0;
            for(int a=0;a<6;++a){
                const auto h=hits[a][p];if(!h.amount)continue;
                // Equal raw impact yields equal credit, even when victim HP caps the hit.
                // Victim HP/shield conserve the exact aggregate; at most 2 units of .01 rounding
                // can remain unattributed for each pool in a three-source pileup.
                const i64 dealt=tdiv((hp+shield)*h.amount,sum);
                if(dealt>largest){largest=dealt;last=a;}
                else if(dealt==largest&&dealt>0)last=-1;
                if(!dealt)continue;
                auto& atk=units[a];atk.credit_damage(SRC_BLADE,dealt,tg.max_hp);
                if(in_zone(tg))atk.zone_suppress_dmg+=dealt;
                record_contrib(a,tg);
                if(blades[a].power)blade_heal[a]+=tdiv(dealt*20,55);
                if(ghost[a])phantom_heal[a]+=tdiv(dealt,2);
                if(log){events.push_back({EV_DAMAGE,t,a,p,dealt,tg.hp});
                    if(h.crit)events.push_back({EV_CRIT,t,a,p,dealt,0});}
            }
            if(hp+shield>0&&old>0){
                tg.last_attacker=last;tg.last_attack_t=t;
                if(!tg.hp){
                    ended[p]=true;
                    if(cfg.crown && last<0){
                        // Equal decisive blades: two allied seats still earn their team's points.
                        // A tie between different teams is neutral; never resolve it by seat ID.
                        int who=-1;bool split=false;
                        for(int a=0;a<6;++a)if(hits[a][p].amount>0 &&
                            tdiv((hp+shield)*hits[a][p].amount,sum)==largest && largest>0){
                            if(who<0)who=units[a].team;else if(who!=units[a].team)split=true;
                        }
                        tg.crown_tied_kill_team=split?-1:who;tg.crown_tied_kill_tick=t;
                    }
                    tg.kill_sp_reward=last>=0&&ghost_sp[last]?ghost_sp_reward(last)*UNIT:kill_sp_base()*UNIT;
                    if(last>=0&&in_zone(tg))++units[last].zone_suppress_kills;
                }
            }
        }
        // Both sides have taken their damage before either party regains HP.
        // Keep strong-blade and Phantom life-steal as separate components to preserve grievous rounding.
        for(int a=0;a<6;++a){
            if(phantom_heal[a]>0)heal_unit(a,a,phantom_heal[a]);
            if(blade_heal[a]>0)heal_unit(a,a,blade_heal[a]);
        }
        for(int a=0;a<6;++a){
            auto& u=units[a];
            if(ended[a]){u.phantom_t=0;u.phantom_sp_grace_until=-1;}
            else if(u.phantom_t>0&&u.phantom_target>=0&&ended[u.phantom_target]){
                u.phantom_sp_grace_until=t+1;u.phantom_t=0;
            }
        }
        for(int p=0;p<6;++p){
            int a0=-1,n=0;for(int a=0;a<6;++a)if(hits[a][p].control){++n;a0=a;}
            if(!n)continue;
            apply_stun(units[p],1,n==1?a0:-1,true);
            apply_slow(units[p],30,40,n==1?a0:-1,true);
            if(n>1)for(int a=0;a<6;++a)if(hits[a][p].control)record_contrib(a,units[p]);
        }
        for(int p=0;p<6;++p)if(blades[p].ready){
            if(!hit_any[p])++units[p].skill_whiffs;
            if(log)emit_cmd(blades[p].cmd,hit_any[p]?CMD_EXECUTED:CMD_WHIFFED,hit_any[p]?"ok":"whiff_no_hit");
        }
    }

    // After normal movement, all due Phantoms plan from the same positions and directions.
    // A blink does not collide along a swept travel path; only its landing must fit.
    void phase_blinks(const std::array<bool,6>& finish, std::array<bool,6>& landed) {
        bool any_due=false;
        for(int p=0;p<6;++p)any_due|=finish[p]&&units[p].windup_kind==8;
        if(!any_due)return;
        const auto anchors=phase_positions();
        PhasePoints wanted=anchors;
        std::array<bool,6> jump{};
        std::array<i64,6> target_dist{};
        for(int p=0;p<6;++p){
            const Unit& u=units[p];if(!finish[p]||u.windup_kind!=8)continue;
            const int tg=int(u.windup_arg0);
            if(tg<0||tg>=6||!units[tg].alive||hidden_for(u,units[tg]))continue;
            const auto& v=units[tg];const i64 back=norm_mdeg(v.dir+180000),base=u.radius+v.radius+200;
            const auto anchor=anchors[tg];
            auto candidate=[&](i64 r,i64 a){return PhasePoint{anchor.x+tdiv(r*cos_mdeg(a),TRIG_SCALE),
                                                              anchor.y+tdiv(r*sin_mdeg(a),TRIG_SCALE)};};
            auto legal=[&](PhasePoint q){
                if(!point_legal_for_unit(q.x,q.y,u.radius,false))return false;
                if(cfg.payload.enabled&&payload_gate_blocks(anchors[p],q,u.radius,false))return false;
                if(cfg.crown)for(const auto& g:cfg.crown_gates){
                    const i64 reach=g.r+u.radius;
                    if(phase_sq(anchors[p],{g.x,g.y})>=g.r*g.r&&
                       phase_sq(q,{g.x,g.y})<reach*reach)return false;
                }
                return true;
            };
            for(int r=0;r<3&&!jump[p];++r){
                const auto d=candidate(base+r*600,back);
                if(legal(d)){wanted[p]=d;jump[p]=true;break;}
                for(int a=1;a<=6;++a){
                    const auto l=candidate(base+r*600,norm_mdeg(back+a*30000));
                    const auto rr=candidate(base+r*600,norm_mdeg(back-a*30000));
                    const bool vl=legal(l),vr=legal(rr);
                    if(vl!=vr){wanted[p]=vl?l:rr;jump[p]=true;break;}
                    if(!vl)continue;
                    // Choose the landing requiring less travel. Still tied? Seek another angle/ring;
                    // a perfectly symmetric cliff cannot prefer clockwise/world X.
                    const auto dl=phase_sq(l,anchors[p]),dr=phase_sq(rr,anchors[p]);
                    if(dl!=dr){wanted[p]=dl<dr?l:rr;jump[p]=true;break;}
                }
            }
            target_dist[p]=base+4400;
        }
        for(int round=0;round<=6;++round){
            bool any=false;
            for(int p=0;p<6;++p)if(units[p].alive){
                any|=jump[p];const auto q=jump[p]?wanted[p]:anchors[p];units[p].x=q.x;units[p].y=q.y;
            }
            if(!any)break;
            phase_body_contacts(anchors,jump);
            bool retry=false;const auto q=phase_positions();
            for(int p=0;p<6;++p)if(jump[p]){
                const int tg=int(units[p].windup_arg0);
                const i64 dist=target_dist[p];
                bool overlap=false;
                for(int j=0;j<6;++j)if(j!=p&&units[j].alive){
                    const i64 r=units[j].radius+units[p].radius;
                    overlap|=phase_sq(q[j],q[p])<r*r;
                }
                if(overlap||phase_sq(q[p],anchors[tg])>dist*dist||
                   (q[p].x==anchors[p].x&&q[p].y==anchors[p].y&&phase_sq(q[p],wanted[p])>100*100)){
                    jump[p]=false;retry=true;
                }
            }
            if(!retry)break;
        }
        for(int p=0;p<6;++p)landed[p]=jump[p];
        for(int p=0;p<6;++p)if(landed[p]){
            Unit& u=units[p];const Unit& tg=units[int(u.windup_arg0)];
            u.dir=atan2_mdeg(tg.y-u.y,tg.x-u.x);
        }
    }
    // Read a same-phase targeting conflict without awarding first slot by accident. Only these
    // three ultimates acquire target-local locks; equal nearest claimants all keep their SP.
    int phase_ult_target(const Unit& u,const Action& a) const {
        if(a.kind!=ACT_ULT||u.sp<cfg.sp_max)return -1;
        int tg=int(a.arg0);
        if(u.lo.ult_s==ULT_BLESS){
            if(tg<0||tg>=6||!units[tg].alive||units[tg].team!=u.team||
              phase_sq({u.x,u.y},{units[tg].x,units[tg].y})>BLESS_TARGET_RANGE*BLESS_TARGET_RANGE)tg=u.slot;
        }else if(u.lo.ult_s==ULT_DEATH||u.lo.ult_s==ULT_PHANTOM){
            const i64 r=u.lo.ult_s==ULT_DEATH?80000:60000;
            if(tg<0||tg>=6||!units[tg].alive||units[tg].team==u.team||hidden_for(u,units[tg])||
               phase_sq({u.x,u.y},{units[tg].x,units[tg].y})>r*r)return -1;
        }else return -1;
        return units[tg].ult_target_cd[u.lo.ult_s]==0?tg:-1;
    }
    std::array<bool,6> phase_ult_conflict(const std::array<bool,6>& ready,const Action (&act)[6])const{
        std::array<int,6> who{};who.fill(-1);
        for(int p=0;p<6;++p)if(ready[p])who[p]=phase_ult_target(units[p],act[p]);
        std::array<bool,6> lose{};
        for(int p=0;p<6;++p){
            const int v=who[p];if(v<0)continue;
            auto dist=[&](int i){return phase_sq({units[i].x,units[i].y},{units[v].x,units[v].y});};
            for(int q=0;q<6;++q)if(p!=q&&who[q]==v&&units[q].lo.ult_s==units[p].lo.ult_s&&dist(q)<=dist(p)){
                lose[p]=true;break;
            }
        }
        return lose;
    }
    void phase_action(Unit& u,const Action& act,i64 submitted,PhasePoint* requested=nullptr){
        if(cfg.lake.on && cfg.lake.mortar && (act.kind==9||act.kind==10)){
          if(act.kind==9 && NavGrid::inside_hex(cfg,act.arg0,act.arg1,0)){m_wants[u.slot]=1;m_ax[u.slot]=act.arg0;m_ay[u.slot]=act.arg1;}
          if(act.kind==10){m_repair_wants[u.slot]=1;m_ax[u.slot]=u.x;m_ay[u.slot]=u.y;}
          return;
        }
        const CmdResult res=execute_action(u,act,requested);
        if(cfg.lake.on && res.outcome==CMD_EXECUTED && act.kind==ACT_SKILL && u.lo.main_w==WEP_STAFF)u.grass_action_t=t;
        if(res.outcome==CMD_WHIFFED)++u.skill_whiffs;
        if(log&&traceable(act))track_action(u,act,submitted,res);
        if(u.deflect_t>0)u.deflect_dir=u.dir;
    }
    void phase_expand_defenses(const std::array<bool,6>& deflect,const std::array<bool,6>& shield){
        int bindings[6]{},owner[6]{};
        for(int p=0;p<6;++p){
            Unit& u=units[p];if(!u.alive)continue;
            if(deflect[p]){
                if(log)emit_cmd(u.deflect_cmd);
                u.deflect_t=P3_DEFLECT_ACTIVE_TICKS;
                u.deflect_dir=u.dir;u.deflect_blocked=false;
            }
            if(shield[p]){
                const int target=u.shield_pending_target;
                if(target>=0&&target<6&&units[target].alive){
                    ++bindings[target];owner[target]=p;
                    if(log)emit_cmd(u.shield_cmd);
                }else{
                    ++u.skill_whiffs;
                    if(log)emit_cmd(u.shield_cmd,CMD_WHIFFED,"target_dead");
                }
            }
        }
        for(int p=0;p<6;++p)if(bindings[p]&&units[p].shield<=3500){
            Unit& v=units[p];v.shield=3500;v.shield_t=P3_EMERGENCY_SHIELD_TICKS;
            v.shield_owner=bindings[p]==1?owner[p]:-1; // identical simultaneous shields do not arbitrarily assign stats
            v.shield_from_laser=false;
        }
    }

    // Post-match attribution only. Never feeds simulation, observations or tie breaks.
    struct TacticTrace {
        i64 damage=0, control=0, protection=0, zone=0, pressure=0;
        i64 ally_heal=0;
        i64 cooperation=0, escort=0, item_use=0; // thousandths of ticks / pickups
    };
    std::array<TacticTrace,6> tactics{};

    void track_tactics(i64 previous_best) {
        for (int i=0; i<(cfg.payload.enabled ? 5 : 6); ++i) {
            const auto& u=units[i];
            auto& a=tactics[i];
            // One shared, decaying signal. Simultaneous hits/CC/shields cannot stack beyond
            // full activity. Healing oneself, taking damage and picking items do not qualify.
            const i64 damage=u.dmg_dealt+u.mode_target_dmg*(cfg.payload.enabled ? 1 : 0);
            const i64 control=u.stun_dealt_t*100+u.slow_weighted_t;
            const i64 protection=a.ally_heal+u.ally_shield_absorbed+u.bless_dmg_saved+u.death_intercept_saved;
            const i64 impulse=imax((damage-a.damage)/4,imax((control-a.control)/2,(protection-a.protection)/3));
            a.pressure=imin(1000,imax(0,a.pressure-8)+impulse);
            const bool inside=u.zone_hold_t>a.zone;
            a.damage=damage; a.control=control; a.protection=protection; a.zone=u.zone_hold_t;
            if (!u.alive || u.hp<=0) { a.pressure=0; continue; }

            if (cfg.crown) {
                if (crown_holder<0 || crown_holder==i || units[crown_holder].team!=u.team) continue;
                const auto& h=units[crown_holder];
                const i64 dx=h.x-u.x, dy=h.y-u.y;
                const i64 proximity=iclamp((32000-isqrt(dx*dx+dy*dy))/16,0,1000);
                // 160..320 grids smoothstep. One credit per tick, including remote intervention.
                const i64 close=proximity*proximity*(3000-2*proximity)/1000000;
                a.escort+=close*(550+450*a.pressure/1000)/1000+(1000-close)*a.pressure/1000;
            } else {
                // Classic: net capture. Attack: new peak. Defence: hold/repel, with more
                // value for denial early on the route. No free points for empty time.
                i64 success=zone_owner==u.team ? 1000 : 0;
                if (cfg.payload.enabled) {
                    success=u.team==0 ? (cart_best>previous_best ? 1000 : 0)
                        : (cart_a<=cart_d ? 1000-cart_best*500/1600 : 0);
                }
                a.cooperation+=success*(inside ? 1000 : a.pressure)/1000;
            }
        }
    }

    void step(const Action raw_acts[6]) {
        if (over) return;

        // 1. 延迟队列推送与取出、基础倒计时更新
        Action exec_acts[6]; m_wants.fill(0);m_repair_wants.fill(0);
        i64 submit_ticks[6] = {-1,-1,-1,-1,-1,-1};
        // Apply only after death resolution: dying on the expiry/cancel tick is not refundable.
        bool double_abort_refund[6] = {};
        i64 double_abort_deaths[6];
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            double_abort_deaths[p] = u.deaths;
            // Dead packets remain structurally readable by the runner, but are
            // not intentions/messages in the following life.
            Action w = u.alive ? to_world_action(p, raw_acts[p]) : Action{};
            u.msg = w.msg;  // 存活玩家的消息本刻即可见
            if (no_input_delay[p]) {
                exec_acts[p] = w;
                if (log) submit_ticks[p] = t;
            } else {
                Unit::DelayedAction& entry = u.delay_q[u.delay_head];
                exec_acts[p] = entry.action;
                entry.action = w;
                if (log) {
                    submit_ticks[p] = entry.submit_tick;
                    entry.submit_tick = t;
                }
                u.delay_head = (u.delay_head + 1) % INPUT_DELAY;
            }
            if (log && !w.ok && raw_acts[p].kind != ACT_NONE) {
                CmdTrace cmd = make_cmd(u, raw_acts[p], t);
                cmd.exec_tick = -1;
                emit_cmd(cmd, CMD_REJECTED, "invalid_command");
            }

            // 冷却递减
            if (u.cd_main > 0) --u.cd_main;
            if (u.cd_sub > 0) --u.cd_sub;
            if (u.cd_gcd > 0) --u.cd_gcd;
            if (u.cd_skill > 0) --u.cd_skill;
            if (u.cd_move > 0) --u.cd_move;
            if (u.cd_def > 0) --u.cd_def;

            // buff 递减（stun_t / recovery_t 留到第 2 阶段用进入本刻前的状态判断后再减）
            if (u.slow_t > 0) {
                --u.slow_t;
                if (u.slow_t == 0) u.slow_pct = 0;
            }
            if (u.blade_slow_t > 0) --u.blade_slow_t;
            if (u.spawn_haste_t > 0) --u.spawn_haste_t;
            if (u.haste_t > 0) --u.haste_t;
            if (u.boost_haste_t > 0) --u.boost_haste_t;
            if (u.trap_haste_t > 0) --u.trap_haste_t;
            if (u.stealth_t > 0) --u.stealth_t;
            if (u.invuln_t > 0) --u.invuln_t;
            if (u.unstop_t > 0) --u.unstop_t;
            if (u.dash_slow_immune_t > 0) --u.dash_slow_immune_t;
            if (u.bless_lock_t > 0 && --u.bless_lock_t == 0) {
                u.bless_owner = -1;
                u.bless_saved = false;
            }
            for (int k = 0; k < 4; ++k) {
                if (u.ult_target_cd[k] > 0) --u.ult_target_cd[k];
            }
            if (u.shield_t > 0) {
                --u.shield_t;
                if (u.shield_t == 0) {
                    u.shield = 0;
                    u.shield_owner = -1;
                    u.shield_from_laser = false;
                }
            }
            if (u.overload_t > 0) --u.overload_t;
            if (u.double_ready_t > 0 && --u.double_ready_t == 0 && u.alive) {
                double_abort_refund[p] = true;
            }
            if (u.empower_blade_t > 0) --u.empower_blade_t;
            if (u.grievous_t > 0 && --u.grievous_t == 0) u.grievous_src_slot = -1;
            if (u.phantom_t > 0) {
                if (u.phantom_target < 0 || !units[u.phantom_target].alive) u.phantom_t = 0;
                else --u.phantom_t;
            }
        }

        // Phase plan: input first, self-only gating and intent. No hit or enemy control here.
        const auto motion_start=phase_positions();
        PhasePoints motion_request{};
        std::array<bool,6> op_ready{};
        std::array<bool,6> expand_deflect{},expand_shield{},ready_def{},ready_attack{},due{},landed{};
        std::array<i64,6> second{};second.fill(-1);
        std::array<BladeRelease,6> melee{};
        std::array<int,6> ghost_targets{};ghost_targets.fill(-1);
        // Previous-tick active beams still determine the existing movement-speed snapshot.
        for (Unit& u : units) {
            u.laser_haste = false;
            if (!u.alive) continue;
            u.laser_haste = t <= u.laser_haste_until;
            for (const Unit& ally : units) {
                if (ally.alive && ally.team == u.team && ally.slot != u.slot && ally.laser_t > 1 &&
                    LaserBeam(ally, ally.laser_dir).contains(u.x, u.y, u.radius)) {
                    u.laser_haste_until = t + P2_LASER_HASTE_LINGER;
                    u.laser_haste = true;
                    break;
                }
            }
        }
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            Action& act = exec_acts[p];
            if (!u.alive) {
                if (log) reject_cmd(u, act, submit_ticks[p], "dead");
                continue;
            }

            const bool in_stun = u.stun_t > 0;
            const bool in_rec = u.recovery_t > 0;
            if (u.stun_t > 0) --u.stun_t;
            if (u.recovery_t > 0) --u.recovery_t;

            // Existing deflect expiration is maintenance. Expansion belongs to defense after motion.
            if(u.deflect_delay_t>0)expand_deflect[p]=--u.deflect_delay_t==0;
            else if(u.deflect_t>0){
                --u.deflect_t;u.deflect_dir=u.dir;
                if(u.deflect_t==0&&u.deflect_blocked){u.cd_def=imax(0,u.cd_def-crown_scaled(80,u.crown_def_cd));u.deflect_blocked=false;}
            }
            if(u.shield_pending_t>0)expand_shield[p]=--u.shield_pending_t==0;
            // Dedicated laser preparation cancel. Invalid kind-8 input never cancels
            // another skill, changes aim, or inhibits ordinary timer progression.
            if (act.kind == ACT_CANCEL_LASER) {
                const bool parameters_ok = act.arg0 == 0 && act.arg1 == 0 && act.arg2 == 0;
                if (parameters_ok && !in_stun && u.windup_t > 0 && u.windup_kind == 6) {
                    if (log) {
                        CmdTrace cmd = make_cmd(u, act, submit_ticks[p]);
                        emit_cmd(cmd, CMD_EXECUTED, "laser_windup_canceled");
                    }
                    cancel_windup(u, "cancel_by_action");
                    u.sp = imin(cfg.sp_max, u.sp + 60 * UNIT);
                    continue; // Cancelling consumes this execution tick, no new recovery.
                }
                if (log) reject_cmd(u, act, submit_ticks[p],
                                    parameters_ok ? "no_laser_windup" : "invalid_cancel_args");
                act = Action{};
            }
            // 激光延续
            if (u.laser_t > 0) {
                u.last_combat_action_t = t;
                --u.laser_t;
                if (u.laser_t == 0) finish_laser(u);
                if (exec_acts[p].kind == ACT_ULT) {
                    const i64 diff = angle_diff_mdeg(u.laser_dir, exec_acts[p].arg0);
                    const i64 step_ang = iclamp(diff, -LASER_STEER_MDEG, LASER_STEER_MDEG);
                    u.laser_dir = norm_mdeg(u.laser_dir + step_ang);
                    u.dir = u.laser_dir;
                }
            }
            // 冲刺步进
            if (u.dash_t > 0) {
                step_dash_move(u,&motion_request[p]);
                if (log) reject_cmd(u, act, submit_ticks[p], "in_dash");
                continue;
            }
            // 前摇期间可调整瞄准。刀还可移动，狙击可主动取消。
            if (u.windup_t > 0) {
                if (u.windup_kind == 3 || u.windup_kind == 4) {
                    const i64 expect_act = (u.windup_kind == 3) ? ACT_PRIMARY : ACT_SECONDARY;
                    if (exec_acts[p].kind == expect_act) {
                        const i64 diff = angle_diff_mdeg(u.windup_arg0, norm_mdeg(exec_acts[p].arg0));
                        u.windup_arg0 = norm_mdeg(u.windup_arg0 + iclamp(diff, -10000, 10000));
                        u.dir = u.windup_arg0;
                        --u.windup_t;
                        const i64 c = 16 - u.windup_t;
                        if (u.windup_t == 0 || (c >= 8 && exec_acts[p].arg1 == 1)) due[p]=true;
                        continue;
                    } else if (exec_acts[p].kind == ACT_NONE) {
                        --u.windup_t;
                        if (u.windup_t == 0) due[p]=true;
                        continue;
                    } else {
                        const bool main = u.windup_kind == 3;
                        i64& cd = main ? u.cd_main : u.cd_sub;
                        cd = imax(0LL, cd - crown_scaled(sniper_cd_refund(main, 17 - u.windup_t),main?u.crown_main_cd:u.crown_sub_cd));
                        if (main && u.windup_empowered) double_abort_refund[p] = true;
                        cancel_windup(u, act.kind == ACT_MOVE || act.kind == ACT_MOVE_SKILL ? "cancel_by_move" : "cancel_by_action");
                        u.recovery_t = SNIPER_CANCEL_RECOVERY;
                        continue;
                    }
                } else {
                    if (u.windup_kind == 1 || u.windup_kind == 2) {
                        const i64 expect_act = (u.windup_kind == 1) ? ACT_PRIMARY : ACT_SECONDARY;
                        if (exec_acts[p].kind == expect_act) {
                            const i64 diff = angle_diff_mdeg(u.windup_arg0, norm_mdeg(exec_acts[p].arg0));
                            u.windup_arg0 = norm_mdeg(u.windup_arg0 + iclamp(diff, -30000, 30000));
                            u.dir = u.windup_arg0;
                            move_unit(u,u.dir,iclamp(act.arg1,0,1000),true,&motion_request[p]);
                        } else if (act.kind == ACT_MOVE) {
                            move_unit(u,norm_mdeg(act.arg0),move_input_speed(act.arg1),true,&motion_request[p]);
                        } else if (log) {
                            reject_cmd(u, act, submit_ticks[p], "in_windup");
                        }
                    } else if (u.windup_kind == 6 && act.kind == ACT_ULT) {
                        const i64 diff = angle_diff_mdeg(u.windup_arg0, act.arg0);
                        u.windup_arg0 = norm_mdeg(u.windup_arg0 + iclamp(diff, -LASER_STEER_MDEG, LASER_STEER_MDEG));
                        u.dir = u.windup_arg0;
                    } else if (log) {
                        reject_cmd(u, act, submit_ticks[p], "in_windup");
                    }
                    --u.windup_t;
                    if (u.windup_t == 0) due[p]=true;
                    continue;
                }
            }

            // 双重射击第二枪窗口状态机（继承第一枪方向，每刻最多转向 10°）
            bool double_consumed = false;
            if (u.double_fire_cd > 0) {
                if (in_stun || u.laser_t > 0) {
                    // Before this tick's decrement, 6/5/4 denote elapsed ticks 1..3.
                    if (!in_stun && u.double_fire_cd > 3) double_abort_refund[p] = true;
                    if (log) emit_cmd(u.double_cmd, CMD_CANCELED, in_stun ? "cancel_by_stun" : "cancel_by_action");
                    u.double_fire_cd = 0;
                    u.double_charge_k = 0;
                    u.double_armed = false;
                } else {
                    const i64 rem = --u.double_fire_cd;
                    if (exec_acts[p].kind == ACT_PRIMARY) {
                        if (log && !u.double_armed) u.double_cmd = make_cmd(u, act, submit_ticks[p]);
                        u.double_armed = true;
                        const i64 diff = angle_diff_mdeg(u.double_aim_dir, norm_mdeg(exec_acts[p].arg0));
                        u.double_aim_dir = norm_mdeg(u.double_aim_dir + iclamp(diff, -10000, 10000));
                        u.dir = u.double_aim_dir;
                        double_consumed = true;
                        if (rem <= 2 && exec_acts[p].arg1 == 1) {
                            u.double_fire_cd = 0;
                        }
                    } else if (!in_rec && exec_acts[p].kind != ACT_NONE) {
                        // Normally the first shot's 4-tick recovery precludes a pre-window
                        // active cancel. Keep the refund boundary explicit in the state machine.
                        if (rem > 2) double_abort_refund[p] = true;
                        u.double_fire_cd = 0;
                        u.double_charge_k = 0;
                        u.double_armed = false;
                        if (log) emit_cmd(u.double_cmd, CMD_CANCELED, act.kind == ACT_MOVE || act.kind == ACT_MOVE_SKILL ? "cancel_by_move" : "cancel_by_action");
                        u.recovery_t = SNIPER_CANCEL_RECOVERY;
                        continue;
                    }
                    if (u.double_fire_cd == 0) {
                        if (u.double_armed) {
                            if (u.stealth_t > 0) u.stealth_t = 0;
                            if (u.spawn_haste_t > 0) u.spawn_haste_t = 0;
                            u.dir = u.double_aim_dir;
                            const i64 k = imin(8LL, u.double_charge_k + 2 - rem); // 窗口第 4..6 刻加 0..2 档
                            second[p]=k;
                            u.recovery_t=4;
                            double_consumed = true;
                        }
                        u.double_charge_k = 0;
                        u.double_armed = false;
                    }
                }
            }

            if (double_consumed) continue;
            // 不可行动状态检查（眩晕/后摇/激光中）
            if (in_stun || in_rec || u.laser_t > 0) {
                if (log && !(u.laser_t > 0 && act.kind == ACT_ULT)) {
                    reject_cmd(u, act, submit_ticks[p], in_stun ? "stunned" : in_rec ? "in_recovery" : "in_laser");
                }
                continue;
            }

            if(cfg.payload.v3 && act.kind==9){op_ready[p]=true;continue;}
            if(act.kind==ACT_MOVE||act.kind==ACT_MOVE_SKILL){
                phase_action(u,act,submit_ticks[p],&motion_request[p]);
            }else if(act.kind!=ACT_NONE){
                // Preserve breaking stealth/spawn haste on an attempted non-move action, before
                // shared targetability is read for all attacks (no per-seat visibility race).
                u.stealth_t=0;u.spawn_haste_t=0;
                const bool staff=(act.kind==ACT_PRIMARY&&u.lo.main_w==WEP_STAFF)||
                                 (act.kind==ACT_SECONDARY&&u.lo.sub_w==WEP_STAFF);
                if(act.kind==ACT_DEF_SKILL||staff||(act.kind==ACT_ULT&&u.lo.ult_s==ULT_BLESS))
                    ready_def[p]=true;
                else ready_attack[p]=true;
            }
        }

        // 2. Simultaneous movement endpoints, terrain/body contacts, then due blink proposals.
        phase_body_contacts(motion_start,{},&motion_request);
        phase_blinks(due,landed);

        // 3. Defensive and restorative effects mature before any strike/shot damage.
        phase_expand_defenses(expand_deflect,expand_shield);
        const auto def_ties=phase_ult_conflict(ready_def,exec_acts);
        for(int p=0;p<6;++p)if(ready_def[p]){
            if(def_ties[p]){if(log)reject_cmd(units[p],exec_acts[p],submit_ticks[p],"target_ult_conflict");}
            else phase_action(units[p],exec_acts[p],submit_ticks[p]);
        }

        // 4. Resolve all legal releases before any new same-tick enemy control can cancel one.
        // A preparation started this tick is NOT a release; damage/control may cancel its future work.
        const auto atk_ties=phase_ult_conflict(ready_attack,exec_acts);
        for(int p=0;p<6;++p){
            if(ready_attack[p]){
                if(atk_ties[p]){if(log)reject_cmd(units[p],exec_acts[p],submit_ticks[p],"target_ult_conflict");}
                else phase_action(units[p],exec_acts[p],submit_ticks[p]);
            }else if(due[p])finish_windup(units[p],melee[p],landed[p],ghost_targets[p]);
            else if(second[p]>=0){
                Unit& u=units[p];fire_sniper(u,u.dir,true,second[p]);u.last_combat_action_t=t;
                if(log){u.double_cmd.arg0=u.dir;track_entity_cmd(projs.back().id,u.double_cmd);u.double_cmd.submit_tick=-1;
                    events.push_back({EV_SHOT,t,u.slot,2,u.dir,1});}
            }
        }
        for(int p=0;p<6;++p)if(units[p].deflect_t>0)units[p].deflect_dir=units[p].dir;
        phase_blades(melee);
        for(int p=0;p<6;++p){
            int n=0,owner=-1;
            for(int a=0;a<6;++a)if(ghost_targets[a]==p){++n;owner=a;}
            if(n)apply_stun(units[p],40,n==1?owner:-1,true);
            if(n>1)for(int a=0;a<6;++a)if(ghost_targets[a]==p)record_contrib(a,units[p]);
        }

        // 5. Beams, traps, projectiles (existing ordering), then death/respawn and end-of-tick scores.
        step_lasers();
        step_traps();
        step_projectiles();
        if(cfg.payload.v3){v3_tick(exec_acts,op_ready,motion_start);}else if(cfg.payload.enabled) step_payload_towers();
        lake_resolve(false);lake_resolve(true);

        // 5. 死亡、复活、团灭检测
        step_deaths_and_respawns();
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            // deaths has already sanitized ready state. respawn_t=1 configurations
            // can revive on the same tick; hp/alive alone would miss such a death.
            if (double_abort_refund[p] && u.alive && u.deaths == double_abort_deaths[p]) {
                u.cd_skill = imax(0LL, u.cd_skill - crown_scaled(P3_DOUBLE_ABORT_REFUND,u.crown_skill_cd));
            }
        }

        // 6. 回复、道具、占点与计分
        step_regens();
        step_items();
        if(cfg.crown) step_crown_and_sp(); else step_zone_and_sp();
        const i64 previous_best=cart_best;
        if(cfg.payload.enabled) {step_payload();units[5].sp=0;}
        track_tactics(previous_best);

        ++t;
        if (t >= cfg.steps || (cfg.payload.enabled && cart_finished>=0)) {
            over = true;
            finish_match_tracking();
        }
    }

    // ------------------------------------------------------------------ 行动与前摇完成

    void cancel_windup(Unit& u, const char* reason) {
        if (log) trace_windup_canceled(u, reason);
        if (u.windup_kind == 1 && u.windup_empowered) u.empower_blade_t = 0;
        u.windup_t = 0;
        u.windup_kind = 0;
        u.windup_arg0 = 0;
        u.windup_arg1 = 0;
        u.windup_empowered = false;
        u.windup_near = 0;
        u.windup_cmd = {};
    }

    void trace_windup_canceled(Unit& u, const char* reason) {
        u.windup_cmd.arg0 = u.windup_arg0;
        emit_cmd(u.windup_cmd, CMD_CANCELED, reason);
    }

    void interrupt_unit(Unit& u) {
        if (u.windup_t > 0) {
            if (u.windup_kind >= 6 && u.windup_kind <= 8) {
                u.sp = imin(cfg.sp_max, u.sp + 6000);  // 大招前摇被打断返还 60 SP
            }
            cancel_windup(u, "cancel_by_stun");
        }
        if (log) emit_cmd(u.double_cmd, CMD_CANCELED, "cancel_by_stun");
        u.double_fire_cd = 0;
        u.double_charge_k = 0;
        u.double_armed = false;
        if (u.stealth_t > 0) u.stealth_t = 0;
        if (u.spawn_haste_t > 0) u.spawn_haste_t = 0;
    }

    void record_contrib(int src_slot, Unit& tg) {
        if (src_slot >= 0 && src_slot < 6 && units[src_slot].team != tg.team) {
            tg.last_contrib_t[src_slot] = t;
        }
    }

    void apply_stun(Unit& tg, i64 ticks, int src_slot = -1, bool ignore_deflect = false) {
        if (!tg.alive || tg.unstop_t > 0 || (!ignore_deflect && tg.deflect_t > 0)) return;
        const i64 added = imax(0LL, ticks - tg.stun_t);
        tg.stun_t = imax(tg.stun_t, ticks);
        interrupt_unit(tg);
        if (added > 0 && src_slot >= 0 && src_slot < 6 && units[src_slot].team != tg.team) {
            units[src_slot].stun_dealt_t += added;
            if (log) events.push_back({EV_CONTROL, t, src_slot, tg.slot, 0, tg.stun_t});
        }
        record_contrib(src_slot, tg);
    }

    void apply_slow(Unit& tg, i64 pct, i64 ticks, int src_slot = -1, bool from_blade = false) {
        if (!tg.alive || tg.unstop_t > 0 || tg.dash_t > 0 || tg.dash_slow_immune_t > 0 || tg.boost_haste_t > 0) return;
        i64& timer = from_blade ? tg.blade_slow_t : tg.slow_t;
        const i64 prev_t = timer;
        const i64 prev_pct = from_blade ? (prev_t > 0 ? 30 : 0) : tg.slow_pct;
        if (pct > prev_pct || (pct == prev_pct && ticks > timer)) {
            if (!from_blade) tg.slow_pct = pct;
            timer = ticks;
            if (src_slot >= 0 && src_slot < 6 && units[src_slot].team != tg.team) {
                units[src_slot].slow_weighted_t += ticks * pct;
                if (log) events.push_back({EV_CONTROL, t, src_slot, tg.slot, 1, timer});
            }
        }
        const i64 added = imax(0LL, timer - prev_t);
        if (added > 0 && src_slot >= 0 && src_slot < 6 && units[src_slot].team != tg.team) {
            units[src_slot].slow_dealt_t += added;
        }
        record_contrib(src_slot, tg);
    }

    void apply_grievous(Unit& tg, i64 ticks, int src_slot = -1) {
        if (!tg.alive || ticks <= 0) return;
        if (ticks >= tg.grievous_t) {
            tg.grievous_t = ticks;
            tg.grievous_src_slot = src_slot;
        }
        record_contrib(src_slot, tg);
    }

    i64 reduce_heal(Unit& tg, i64 amount) {
        if (tg.grievous_t <= 0) return amount;
        const i64 reduced = tdiv(amount * 3, 5);
        if (tg.grievous_src_slot >= 0 && tg.grievous_src_slot < 6) {
            units[tg.grievous_src_slot].grievous_heal_blocked += amount - reduced;
        }
        return reduced;
    }

    i64 heal_unit(int healer_slot, int target_slot, i64 amount) {
        Unit& tg = units[target_slot];
        if (!tg.alive || amount <= 0) return 0;
        amount = reduce_heal(tg, amount);
        const i64 before = tg.hp;
        tg.hp = imin(tg.max_hp, tg.hp + amount);
        const i64 gained = tg.hp - before;
        if (gained > 0 && healer_slot >= 0 && healer_slot < 6) {
            units[healer_slot].heal_done += gained;
            if (healer_slot!=target_slot) tactics[healer_slot].ally_heal+=gained;
        }
        if (log && gained > 0) {
            events.push_back({EV_HEAL, t, healer_slot, target_slot, gained, 0});
        }
        return gained;
    }

    struct CmdResult {
        CmdOutcome outcome = CMD_EXECUTED;
        const char* reason = "ok";
    };

    void track_action(Unit& u, const Action& a, i64 submitted, CmdResult result) {
        CmdTrace cmd = make_cmd(u, a, submitted);
        if (result.outcome != CMD_EXECUTED) {
            emit_cmd(cmd, result.outcome, result.reason);
        } else if (u.windup_t > 0) {
            cmd.arg0 = u.windup_arg0;
            if (u.windup_kind == 5) cmd.arg1 = u.windup_arg1;
            u.windup_cmd = cmd;
        } else if ((a.kind == ACT_PRIMARY && u.lo.main_w == WEP_ENERGY) ||
                   (a.kind == ACT_SECONDARY && u.lo.sub_w == WEP_ENERGY)) {
            cmd.arg0 = u.dir;
            track_entity_cmd(projs.back().id, cmd);
        } else if (a.kind == ACT_DEF_SKILL && u.lo.def_s == DEF_DEFLECT) {
            u.deflect_cmd = cmd;
        } else if (a.kind == ACT_DEF_SKILL && u.lo.def_s == DEF_SHIELD) {
            cmd.arg0 = u.shield_pending_target;
            u.shield_cmd = cmd;
        } else {
            emit_cmd(cmd);
        }
    }

    static i64 sniper_cd_refund(bool main, i64 charge_c) {
        return tdiv((main ? 10 : 20) * (16 - imax(8, charge_c)), 8);
    }

    static void clear_slow(Unit& u) {
        u.slow_t = u.slow_pct = u.blade_slow_t = 0;
    }

    static i64 haste_pct(const Unit& u) {
        return (u.spawn_haste_t > 0 ? 50 : 0) + (u.haste_t > 0 ? 50 : 0) +
               (u.boost_haste_t > 0 ? 50 : 0) +
               (u.phantom_t > 0 ? 50 : 0) + (u.empower_blade_t > 0 ? 25 : 0) +
               (u.trap_haste_t > 0 ? 30 : 0) + (u.laser_haste ? 20 : 0);
    }

    static i64 status_speed_pct(const Unit& u) {
        const i64 slow = (u.slow_t > 0 ? u.slow_pct : 0) + (u.blade_slow_t > 0 ? 30 : 0);
        const i64 max_pct = u.boost_haste_t > 0 ? 290 : 240;
        return iclamp(100 + haste_pct(u) - slow, 20, max_pct);
    }

    static i64 speed_action_divisor(const Unit& u, bool blade_windup = false) {
        return (u.deflect_t > 0 ? 2 : 1) * (blade_windup ? 2 : 1);
    }

    static int effective_speed_cmp(const Unit& u) {
        const bool blade_windup = (u.windup_t > 0 && (u.windup_kind == 1 || u.windup_kind == 2));
        const i64 pct = status_speed_pct(u);
        const i64 baseline = 100 * speed_action_divisor(u, blade_windup);
        return pct > baseline ? 1 : (pct < baseline ? -1 : 0);
    }

    static i64 move_input_speed(i64 arg) {
        return arg > 0 && arg < 1000 ? arg : 1000;
    }

    void move_unit(Unit& u, i64 dir, i64 speed_permille, bool blade_windup=false, PhasePoint* requested=nullptr) {
        const i64 pct = status_speed_pct(u);
        const i64 action_divisor = speed_action_divisor(u, blade_windup);
        const i64 speed = tdiv(u.base_speed * pct * speed_permille, 100000 * action_divisor);
        const PhasePoint delta{tdiv(speed*cos_mdeg(dir),TRIG_SCALE),tdiv(speed*sin_mdeg(dir),TRIG_SCALE)};
        if(requested)*requested=delta;
        move_terrain(u,u.x+delta.x,u.y+delta.y,false);
    }

    CmdResult execute_action(Unit& u, const Action& a, PhasePoint* requested=nullptr) {
        if (a.kind == ACT_NONE) return {};

        const i64 dash_haste = (a.kind == ACT_MOVE_SKILL && u.lo.move_s == MOVE_DASH) ? haste_pct(u) : 0;
        // 任何非移动行动破除隐匿与出征加速
        if (a.kind != ACT_MOVE) {
            if (u.stealth_t > 0) u.stealth_t = 0;
            if (u.spawn_haste_t > 0) u.spawn_haste_t = 0;
        }

        if (a.kind == ACT_MOVE) {
            u.dir = norm_mdeg(a.arg0);
            move_unit(u,u.dir,move_input_speed(a.arg1),false,requested);
            return {};
        }

        if (a.kind == ACT_PRIMARY || a.kind == ACT_SECONDARY) {
            const bool is_main = (a.kind == ACT_PRIMARY);
            const int w = is_main ? u.lo.main_w : u.lo.sub_w;
            if ((is_main ? u.cd_main : u.cd_sub) > 0 || u.cd_gcd > 0) return {CMD_REJECTED, "on_cd"};
            const int mult = is_main ? 1 : 2;
            u.cd_gcd = cfg.weapon_gcd;
            (is_main?u.crown_main_cd:u.crown_sub_cd)=crown_discount(u);

            if (w == WEP_ENERGY) {
                u.dir = norm_mdeg(a.arg0);
                const bool over = (is_main && u.overload_t > 0);
                const i64 cd = over ? ENERGY_BOLT_OVERLOAD_CD : ENERGY_BOLT_PRIMARY_CD * mult;
                if (is_main) u.cd_main = crown_cd(u,cd); else u.cd_sub = crown_cd(u,cd);
                spawn_bullet(u, 0, u.dir, 2000, ENERGY_BOLT_DAMAGE, cfg.rad_energy, 50000, false, false);
                if (over) projs.back().overload_energy();
                u.last_combat_action_t = t;
                if (log) events.push_back({EV_SHOT, t, u.slot, projs.back().kind, u.dir, is_main ? 1 : 0});
                u.recovery_t = over ? 1 : 2;
            } else if (w == WEP_SNIPER) {
                u.dir = norm_mdeg(a.arg0);
                if (is_main) u.cd_main = crown_cd(u,50); else u.cd_sub = crown_cd(u,100);
                u.windup_t = 16;
                u.windup_kind = is_main ? 3 : 4;
                u.windup_arg0 = u.dir;
                u.windup_arg1 = 0;
                u.windup_empowered = (is_main && u.double_ready_t > 0);
                if (u.windup_empowered) u.double_ready_t = 0;
                u.last_combat_action_t = t;
                if (log) events.push_back({EV_WINDUP, t, u.slot, u.windup_kind, u.dir, 0});
            } else if (w == WEP_BLADE) {
                u.dir = norm_mdeg(a.arg0);
                if (is_main) u.cd_main = crown_cd(u,36); else u.cd_sub = crown_cd(u,72);
                u.windup_t = 4;
                u.windup_kind = is_main ? 1 : 2;
                u.windup_arg0 = u.dir;
                u.windup_arg1 = 0;
                u.windup_empowered = (is_main && u.empower_blade_t > 0);
                u.windup_near = blade_threats(u, u.dir);
                u.last_combat_action_t = t;
                if (log) events.push_back({EV_WINDUP, t, u.slot, u.windup_kind, u.dir, 0});
            } else if (w == WEP_STAFF) {
                if (is_main) u.cd_main = crown_cd(u,50); else u.cd_sub = crown_cd(u,100);
                u.recovery_t = 4;
                const int tg = int(a.arg0);
                if (tg < 0 || tg >= 6 || units[tg].team != u.team) return {CMD_REJECTED, "invalid_target"};
                const Unit& target = units[tg];
                if (!target.alive) return {CMD_WHIFFED, "heal_target_dead"};
                const i64 dx = target.x - u.x, dy = target.y - u.y;
                if (dx * dx + dy * dy > 40000LL * 40000LL) return {CMD_WHIFFED, "heal_out_of_range"};
                const i64 gained = heal_unit(u.slot, tg, staff_base_heal(target.max_hp));
                if (tg != u.slot) u.dir = atan2_mdeg(dy, dx);
                if (gained == 0) return {CMD_WHIFFED, "heal_target_full"};
            }
            return {};
        }

        if (a.kind == ACT_SKILL) {
            if (u.cd_skill > 0) return {CMD_REJECTED, "on_cd"};
            u.crown_skill_cd=crown_discount(u);
            if (u.lo.main_w == WEP_ENERGY) {
                u.cd_skill = crown_cd(u,240);
                u.overload_t = ENERGY_OVERLOAD_TICKS;
                if (log) events.push_back({EV_SKILL, t, u.slot, WEP_ENERGY, 0, 0});
            } else if (u.lo.main_w == WEP_SNIPER) {
                u.cd_skill = crown_cd(u,SNIPER_DOUBLE_SKILL_CD);
                u.double_ready_t = 80;
                if (log) events.push_back({EV_SKILL, t, u.slot, WEP_SNIPER, 0, 0});
            } else if (u.lo.main_w == WEP_BLADE) {
                u.cd_skill = crown_cd(u,160);
                u.empower_blade_t = 60;
                if (log) events.push_back({EV_SKILL, t, u.slot, WEP_BLADE, 0, 0});
            } else if (u.lo.main_w == WEP_STAFF) {
                i64 tx = a.arg0, ty = a.arg1;
                i64 dx = tx - u.x, dy = ty - u.y;
                clamp_len(dx, dy, 60000);
                tx = u.x + dx;
                ty = u.y + dy;
                if (dx != 0 || dy != 0) u.dir = atan2_mdeg(dy, dx);
                u.cd_skill = crown_cd(u,200);
                u.windup_t = 10;
                u.windup_kind = 5;
                u.windup_arg0 = tx;
                u.windup_arg1 = ty;
                if (log) events.push_back({EV_WINDUP, t, u.slot, 5, tx, ty});
            }
            return {};
        }

        if (a.kind == ACT_MOVE_SKILL) {
            if (u.cd_move > 0) return {CMD_REJECTED, "on_cd"};
            // 所有移动技能开启时均清除已有减速
            clear_slow(u);
            if (u.lo.move_s == MOVE_DASH) {
                const i64 d = norm_mdeg(a.arg0);
                u.dir = d;
                u.cd_move = crown_cd(u,240 - tdiv(120 * imin(100, dash_haste), 100));
                u.dash_t = P2_DASH_TICKS;
                u.dash_in_water = false;
                u.dash_dx = tdiv(P2_DASH_SPEED * cos_mdeg(d), TRIG_SCALE);
                u.dash_dy = tdiv(P2_DASH_SPEED * sin_mdeg(d), TRIG_SCALE);
                step_dash_move(u,requested);
                if (log) events.push_back({EV_MOVE_S, t, u.slot, MOVE_DASH, d, 0});
            } else if (u.lo.move_s == MOVE_STEALTH) {
                u.cd_move = crown_cd(u,420);
                u.stealth_t = 80;
                if (log) events.push_back({EV_MOVE_S, t, u.slot, MOVE_STEALTH, 0, 0});
            } else if (u.lo.move_s == MOVE_HASTE) {
                u.cd_move = crown_cd(u,P2_HASTE_CD);
                u.haste_t = 100;
                if (log) events.push_back({EV_MOVE_S, t, u.slot, MOVE_HASTE, 0, 0});
            }
            return {};
        }

        if (a.kind == ACT_DEF_SKILL) {
            if (u.cd_def > 0) return {CMD_REJECTED, "on_cd"};
            u.crown_def_cd=crown_discount(u);
            if (u.lo.def_s == DEF_DEFLECT) {
                u.cd_def = crown_cd(u,320);
                u.deflect_dir = norm_mdeg(a.arg0);
                u.dir = u.deflect_dir;
                u.deflect_delay_t = P2_DEFLECT_DELAY;
                u.deflect_blocked = false;
                if (log) events.push_back({EV_DEF_S, t, u.slot, DEF_DEFLECT, u.deflect_dir, 0});
            } else if (u.lo.def_s == DEF_SHIELD) {
                int tg = int(a.arg0);
                if (tg < 0 || tg >= 6 || units[tg].team != u.team || !units[tg].alive) tg = u.slot;
                const i64 dx = units[tg].x - u.x, dy = units[tg].y - u.y;
                if (dx * dx + dy * dy > 16000LL * 16000LL) tg = u.slot;
                u.cd_def = crown_cd(u,480);
                u.shield_pending_target = tg;
                u.shield_pending_t = 12;
                if (log) events.push_back({EV_DEF_S, t, u.slot, DEF_SHIELD, tg, 0});
            } else if (u.lo.def_s == DEF_GROWTH) {
                u.cd_def = crown_cd(u,P2_GROWTH_CD);
                u.growth_t = 100;
                if (log) events.push_back({EV_DEF_S, t, u.slot, DEF_GROWTH, u.slot, 0});
            }
            return {};
        }

        if (a.kind == ACT_ULT) {
            if (u.sp < cfg.sp_max) return {CMD_REJECTED, "no_sp"};
            if (u.lo.ult_s == ULT_LASER) {
                u.sp = 0;
                u.dir = norm_mdeg(a.arg0);
                u.windup_t = 20;
                u.windup_kind = 6;
                u.windup_arg0 = u.dir;
                u.windup_near = laser_threats(u, u.dir);
                u.last_combat_action_t = t;
                if (log) events.push_back({EV_WINDUP, t, u.slot, 6, u.dir, 0});
            } else if (u.lo.ult_s == ULT_DEATH) {
                const int tg = int(a.arg0);
                if (tg < 0 || tg >= 6 || units[tg].team == u.team || !units[tg].alive || hidden_for(u,units[tg])) return {CMD_REJECTED, "invalid_target"};
                const i64 dx = units[tg].x - u.x, dy = units[tg].y - u.y;
                if (dx * dx + dy * dy > 80000LL * 80000LL) return {CMD_REJECTED, "out_of_range"};
                if (units[tg].ult_target_cd[ULT_DEATH] > 0) return {CMD_REJECTED, "target_ult_cd"};
                u.sp = 0;
                u.dir = atan2_mdeg(dy, dx);
                u.windup_t = 20;
                u.windup_kind = 7;
                u.windup_arg0 = tg;
                units[tg].ult_target_cd[ULT_DEATH] = 400;
                u.last_combat_action_t = t;
                if (log) events.push_back({EV_WINDUP, t, u.slot, 7, tg, 0});
            } else if (u.lo.ult_s == ULT_PHANTOM) {
                const int tg = int(a.arg0);
                if (tg < 0 || tg >= 6 || units[tg].team == u.team || !units[tg].alive || hidden_for(u,units[tg])) return {CMD_REJECTED, "invalid_target"};
                const i64 dx = units[tg].x - u.x, dy = units[tg].y - u.y;
                if (dx * dx + dy * dy > 60000LL * 60000LL) return {CMD_REJECTED, "out_of_range"};
                if (units[tg].ult_target_cd[ULT_PHANTOM] > 0) return {CMD_REJECTED, "target_ult_cd"};
                u.sp = 0;
                u.dir = atan2_mdeg(dy, dx);
                u.windup_t = P2_PHANTOM_WINDUP;
                u.windup_kind = 8;
                u.windup_arg0 = tg;
                units[tg].ult_target_cd[ULT_PHANTOM] = 400;
                u.last_combat_action_t = t;
                if (log) events.push_back({EV_WINDUP, t, u.slot, 8, tg, 0});
            } else if (u.lo.ult_s == ULT_BLESS) {
                int tg = int(a.arg0);
                if (tg < 0 || tg >= 6 || units[tg].team != u.team || !units[tg].alive) tg = u.slot;
                const i64 dx = units[tg].x - u.x, dy = units[tg].y - u.y;
                if (dx * dx + dy * dy > BLESS_TARGET_RANGE * BLESS_TARGET_RANGE) tg = u.slot;
                if (units[tg].ult_target_cd[ULT_BLESS] > 0) return {CMD_REJECTED, "target_ult_cd"};
                u.sp = 0;
                for (int p = 0; p < 6; ++p) {
                    if (units[p].team == u.team && units[p].alive) {
                        heal_unit(u.slot, p, tdiv(units[p].max_hp * 3, 10));
                    }
                }
                Unit& bu = units[tg];
                bu.stun_t = 0;
                clear_slow(bu);
                bu.unstop_t = imax(bu.unstop_t, 100);
                bu.bless_lock_t = imax(bu.bless_lock_t, 100);
                bu.bless_owner = u.slot;
                bu.bless_saved = false;
                bu.ult_target_cd[ULT_BLESS] = 400;
                if (log) events.push_back({EV_ULT, t, u.slot, ULT_BLESS, tg, 0});
            } else return {CMD_REJECTED, "invalid_command"};
            return {};
        }
        return {CMD_REJECTED, "invalid_command"};
    }

    void finish_windup(Unit& u, BladeRelease& blade, bool landed, int& ghost_target) {
        const int wk = u.windup_kind;
        const i64 charge_c = 16 - u.windup_t;
        const i64 arg0 = u.windup_arg0;
        const i64 arg1 = u.windup_arg1;
        const bool empowered = u.windup_empowered;
        if (log && u.windup_cmd.submit_tick >= 0) u.windup_cmd.arg0 = arg0;
        u.windup_t = 0;
        u.windup_kind = 0;
        u.windup_arg0 = 0;
        u.windup_arg1 = 0;
        u.windup_empowered = false;
        if (wk == 1 || wk == 2) {  // 刀
            u.last_combat_action_t = t;
            blade={true,empowered,arg0,u.windup_near,u.windup_cmd};
            if(empowered)u.empower_blade_t=0;
            u.recovery_t = 4;
        } else if (wk == 3 || wk == 4) {  // 狙击
            u.last_combat_action_t = t;
            const i64 k = iclamp(charge_c - 8, 0LL, 8LL);
            const i64 refund = sniper_cd_refund(wk == 3, charge_c);
            if (wk == 3) u.cd_main = imax(0LL, u.cd_main - crown_scaled(refund,u.crown_main_cd));
            else u.cd_sub = imax(0LL, u.cd_sub - crown_scaled(refund,u.crown_sub_cd));
            fire_sniper(u, arg0, false, k);
            if (log) track_entity_cmd(projs.back().id, u.windup_cmd);
            if (log) events.push_back({EV_SHOT, t, u.slot, 1, arg0, wk == 3 ? 1 : 0});
            if (wk == 3 && empowered) {
                u.double_fire_cd = 6;
                u.double_charge_k = k;
                u.double_armed = false;
                u.double_aim_dir = u.dir;
            }
            u.recovery_t = 4;
        } else if (wk == 5) {  // 魔能陷阱
            traps.push_back({next_id++, u.slot, u.team, arg0, arg1, 0, true});
            if (log) track_entity_cmd(traps.back().id, u.windup_cmd);
            u.recovery_t = 4;
        } else if (wk == 6) {  // 致命激光
            u.last_combat_action_t = t;
            u.laser_t = 60;
            u.laser_dir = arg0;
            u.laser_near = u.windup_near;
            u.laser_hits = u.laser_evaded = 0;
            if (log) u.laser_cmd = u.windup_cmd;
            if (log) events.push_back({EV_ULT, t, u.slot, ULT_LASER, u.laser_dir, 0});
        } else if (wk == 7) {  // 死亡宣告
            const int tg = int(arg0);
            if (tg >= 0 && tg < 6 && units[tg].alive && !hidden_for(u,units[tg])) {
                u.last_combat_action_t = t;
                const i64 d = atan2_mdeg(units[tg].y - u.y, units[tg].x - u.x);
                u.dir = d;
                Projectile pr;
                pr.id = next_id++;
                pr.owner = u.slot;
                pr.team = u.team;
                pr.kind = 3;
                pr.x = u.x + tdiv((u.radius + 100) * cos_mdeg(d), TRIG_SCALE);
                pr.y = u.y + tdiv((u.radius + 100) * sin_mdeg(d), TRIG_SCALE);
                pr.prev_x = pr.x;
                pr.prev_y = pr.y;
                pr.speed = 2000;
                pr.vx = tdiv(pr.speed * cos_mdeg(d), TRIG_SCALE);
                pr.vy = tdiv(pr.speed * sin_mdeg(d), TRIG_SCALE);
                pr.dmg = 4000;
                pr.base_dmg = pr.dmg;
                pr.radius = cfg.rad_death;
                pr.dist_left = 10000000LL;
                pr.ttl = 200;
                pr.bypass_deflect = true;
                pr.target_slot = tg;
                pr.from_windup = true;
                pr.crown_spawn_blocked=crown_blocks(u.x,u.y,pr.x,pr.y,pr.radius,true);
                if (log) track_entity_cmd(pr.id, u.windup_cmd);
                projs.push_back(pr);
                if (log) events.push_back({EV_ULT, t, u.slot, ULT_DEATH, tg, 0});
            } else {
                const bool hidden = tg >= 0 && tg < 6 && units[tg].alive;
                if (hidden) credit_evade(units[tg], 13000, true);
                ++u.skill_whiffs;
                if (log) emit_cmd(u.windup_cmd, CMD_WHIFFED, hidden ? "target_hidden" : "target_dead");
            }
        } else if(wk==8){
            const int tg=int(arg0);
            if(!landed){
                u.sp=imin(cfg.sp_max,u.sp+6000);
                if(log)events.push_back({EV_PHANTOM,t,u.slot,tg,0,0});
                const bool live=tg>=0&&tg<6&&units[tg].alive;
                const bool hidden=live&&hidden_for(u,units[tg]);
                if(hidden)++units[tg].windup_evaded;
                ++u.skill_whiffs;
                if(log)emit_cmd(u.windup_cmd,CMD_WHIFFED,hidden?"target_hidden":live?"landing_blocked":"target_dead");
            }else{
                u.last_combat_action_t=t;u.phantom_t=80;u.phantom_target=tg;ghost_target=tg;
                if(log){events.push_back({EV_PHANTOM,t,u.slot,tg,1,0});
                    events.push_back({EV_ULT,t,u.slot,ULT_PHANTOM,tg,0});emit_cmd(u.windup_cmd);}
            }
        }
        if(log)u.windup_cmd.submit_tick=-1;
        u.windup_near=0;
    }

    void spawn_bullet(const Unit& u, int kind, i64 d, i64 speed, i64 dmg, i64 rad, i64 range,
                      bool piercing, bool bypass_def, i64 slow_pct = 20, i64 grievous_t = 0) {
        Projectile pr;
        pr.id = next_id++;
        pr.owner = u.slot;
        pr.team = u.team;
        pr.kind = kind;
        const i64 offset = u.radius + 100;
        pr.x = u.x + tdiv(offset * cos_mdeg(d), TRIG_SCALE);
        pr.y = u.y + tdiv(offset * sin_mdeg(d), TRIG_SCALE);
        pr.prev_x = u.x;
        pr.prev_y = u.y;
        pr.speed = speed;
        pr.vx = tdiv(speed * cos_mdeg(d), TRIG_SCALE);
        pr.vy = tdiv(speed * sin_mdeg(d), TRIG_SCALE);
        pr.dmg = dmg;
        pr.base_dmg = dmg;
        pr.radius = rad;
        pr.crown_spawn_blocked=crown_blocks(u.x,u.y,pr.x,pr.y,pr.radius,true);
        pr.dist_left = range;
        pr.ttl = 200;
        pr.piercing = piercing;
        pr.bypass_deflect = bypass_def;
        pr.slow_pct = slow_pct;
        pr.grievous_t = grievous_t;
        projs.push_back(pr);
    }

    void fire_sniper(const Unit& u, i64 d, bool piercing_second, i64 k) {
        const i64 speed = 3000 + 250 * k;
        const i64 range = 48000 + 4000 * k;
        const i64 dmg = 2100 + 175 * k;
        const i64 grievous_t = 32 + 6 * k;
        spawn_bullet(u, piercing_second ? 2 : 1, d, speed, dmg, cfg.rad_sniper, range, piercing_second, piercing_second, 20, grievous_t);
        projs.back().from_windup = true;
    }

    static void credit_evade(Unit& defender, i64 base_damage, bool from_windup) {
        defender.potential_dmg_evaded += base_damage;
        if (from_windup) ++defender.windup_evaded;
    }

    static bool in_blade_arc(i64 dx, i64 dy, i64 d, i64 rad) {
        const i64 dist = isqrt(dx * dx + dy * dy);
        return dist <= 6000 + rad - 100 && (dist <= rad || iabs(angle_diff_mdeg(d, atan2_mdeg(dy, dx))) <= 75000);
    }

    unsigned blade_threats(const Unit& u, i64 d) const {
        const i64 ox = u.x + tdiv(u.radius * cos_mdeg(d), TRIG_SCALE);
        const i64 oy = u.y + tdiv(u.radius * sin_mdeg(d), TRIG_SCALE);
        unsigned threats = 0;
        for (const Unit& tg : units) {
            if (tg.alive && tg.team != u.team && in_blade_arc(tg.x - ox, tg.y - oy, d, tg.radius)) {
                threats |= 1u << tg.slot;
            }
        }
        return threats;
    }

    // ------------------------------------------------------------------ 弹道、激光、陷阱

    bool hit_deflect_shield(const Unit& tg, i64 atk_dir) const {
        if (tg.deflect_t <= 0) return false;
        // 攻击方向需来自自身正面 ±75°（150° 扇形）
        return iabs(angle_diff_mdeg(tg.dir, norm_mdeg(atk_dir + 180000))) <= 75000;
    }

    bool in_zone(const Unit& u) const {
        const i64 dx = u.x - cfg.zone_x, dy = u.y - cfg.zone_y;
        const i64 reach = cfg.zone_r + u.radius - 100;
        return dx * dx + dy * dy <= reach * reach;
    }

    i64 apply_damage(int attacker_slot, int victim_slot, DamageSource source, i64 raw_dmg, i64 atk_dir,
                     bool hit_both_shield_and_hp, bool can_deflect, bool bypass_all_deflect,
                     bool* out_deflected = nullptr) {
        Unit& tg = units[victim_slot];
        if (!tg.alive || raw_dmg <= 0) return 0;

        i64 dmg = raw_dmg;
        // 出生点 50% 减伤
        if (in_own_spawn(tg)) dmg = tdiv(dmg, 2);

        // 背刺 120° 扇形 ×1.5（有应急护盾时免疫）
        bool is_backstab = false;
        if (tg.shield <= 0 && iabs(angle_diff_mdeg(tg.dir, atk_dir)) <= 60000) {
            dmg = tdiv(dmg * 3, 2);
            is_backstab = true;
        }

        // 偏转力场正面格挡 80%（剩 20%）
        bool deflected = false;
        if (can_deflect && !bypass_all_deflect && hit_deflect_shield(tg, atk_dir)) {
            dmg = tdiv(dmg, 5);
            deflected = true;
            if (tg.invuln_t == 0) tg.deflect_blocked = true;
        }
        if (out_deflected) *out_deflected = deflected;

        if (tg.invuln_t > 0) return 0;
        dmg=crown_damage(tg,dmg);

        const i64 hp_before = tg.hp;
        i64 actual_dealt = 0;
        i64 shield_absorbed = 0;
        i64 body_incoming = 0;
        i64 body_loss = 0;
        if (hit_both_shield_and_hp) {
            i64 sdmg = 0;
            if (tg.shield > 0) {
                sdmg = imin(tg.shield, tdiv(dmg, 2));
                tg.shield -= sdmg;
                shield_absorbed = sdmg;
                actual_dealt += sdmg;
            }
            body_incoming = dmg - sdmg;
            const i64 floor_hp = tg.bless_lock_t > 0 ? 100 : 0;
            const i64 next_hp = imax(floor_hp, tg.hp - body_incoming);
            body_loss = tg.hp - next_hp;
            tg.hp = next_hp;
            actual_dealt += body_loss;
            if (body_loss > 0) tg.last_body_dmg_t = t;
        } else {
            i64 rem = dmg;
            if (tg.shield > 0) {
                const i64 absorb = imin(tg.shield, rem);
                tg.shield -= absorb;
                rem -= absorb;
                shield_absorbed = absorb;
                actual_dealt += absorb;
            }
            if (rem > 0) {
                body_incoming = rem;
                const i64 floor_hp = tg.bless_lock_t > 0 ? 100 : 0;
                const i64 next_hp = imax(floor_hp, tg.hp - rem);
                body_loss = tg.hp - next_hp;
                tg.hp = next_hp;
                actual_dealt += body_loss;
                if (body_loss > 0) tg.last_body_dmg_t = t;
            }
        }
        if (shield_absorbed > 0 && tg.shield_owner >= 0 && tg.shield_owner < 6 &&
            tg.shield_owner != victim_slot && units[tg.shield_owner].team == tg.team) {
            units[tg.shield_owner].ally_shield_absorbed += shield_absorbed;
        }
        if (tg.shield == 0) {
            tg.shield_t = 0;
            tg.shield_owner = -1;
            tg.shield_from_laser = false;
        }
        if (tg.bless_lock_t > 0 && body_incoming > body_loss) {
            const i64 saved = body_incoming - body_loss;
            const int owner = tg.bless_owner;
            if (owner >= 0 && owner < 6 && units[owner].team == tg.team) {
                units[owner].bless_dmg_saved += saved;
                if (hp_before - body_incoming <= 0 && !tg.bless_saved) {
                    tg.bless_saved = true;
                    ++units[owner].bless_lethal_saves;
                }
            }
        }

        tg.dmg_taken += actual_dealt; if(actual_dealt)received_damage_tick[victim_slot]=t;
        if (attacker_slot >= 0 && attacker_slot < 6) {
            Unit& atk = units[attacker_slot];
            atk.credit_damage(source, actual_dealt, tg.max_hp);
            if (actual_dealt > 0 && atk.team != tg.team && in_zone(tg)) {
                atk.zone_suppress_dmg += actual_dealt;
                if (hp_before > 0 && tg.hp <= 0) ++atk.zone_suppress_kills;
            }
            if (cfg.crown && actual_dealt > 0 && atk.team != tg.team && victim_slot == crown_holder) {
                atk.mode_target_dmg += actual_dealt;
            }
            if (atk.phantom_t > 0 && atk.alive) {
                heal_unit(attacker_slot, attacker_slot, tdiv(actual_dealt, 2));  // 鬼魅：实际伤害的 50%
            }
        }
        if (actual_dealt > 0) {
            record_contrib(attacker_slot, tg);
            if (log) {
                events.push_back({EV_DAMAGE, t, attacker_slot, victim_slot, actual_dealt, tg.hp});
                if (is_backstab) events.push_back({EV_CRIT, t, attacker_slot, victim_slot, actual_dealt, 0});
            }
        }
        if (actual_dealt > 0 && hp_before > 0) {
            tg.last_attacker = attacker_slot;
            tg.last_attack_t = t;
            if (tg.hp <= 0) {
                tg.kill_sp_reward = attacker_slot >= 0 && attacker_slot < 6 &&
                    (units[attacker_slot].phantom_t > 0 || t <= units[attacker_slot].phantom_sp_grace_until)
                    ? ghost_sp_reward(attacker_slot)*UNIT : kill_sp_base()*UNIT;
                for (Unit& u : units) {
                    if (u.slot == victim_slot) {
                        u.phantom_t = 0;
                        u.phantom_sp_grace_until = -1;
                    } else if (u.phantom_target == victim_slot && u.phantom_t > 0) {
                        // Only the SP bonus survives; no extra move speed or lifesteal.
                        u.phantom_sp_grace_until = t + 1;
                        u.phantom_t = 0;
                    }
                }
            }
        }
        return actual_dealt;
    }

    struct LaserBeam {
        i64 ox, oy, ux, uy;

        LaserBeam(i64 x, i64 y, i64 radius, i64 d) :
            ox(x + tdiv(radius * cos_mdeg(d), TRIG_SCALE)),
            oy(y + tdiv(radius * sin_mdeg(d), TRIG_SCALE)), ux(cos_mdeg(d)), uy(sin_mdeg(d)) {}

        LaserBeam(const Unit& u, i64 d) : LaserBeam(u.x, u.y, u.radius, d) {}

        bool contains(i64 px, i64 py, i64 rad) const {
            const i64 dx = px - ox, dy = py - oy;
            const i64 along = tdiv(dx * ux + dy * uy, TRIG_SCALE);
            const i64 perp = iabs(tdiv(-dx * uy + dy * ux, TRIG_SCALE));
            if (along < -rad + 100 || along > 140000 + rad - 100) return false;
            i64 half_w = 4000;
            if (along < 4000) {
                if (along <= 0) half_w = 0;
                else {
                    // 圆弧增宽：4000 - sqrt(4000^2 - along^2)? 或者四分之一圆弧 sqrt(R^2 - (R-along)^2)
                    const i64 dr = 4000 - along;
                    half_w = isqrt(4000LL * 4000LL - dr * dr);
                }
            }
            return perp <= half_w + rad - 100;
        }

        bool crosses(i64 x0, i64 y0, i64 x1, i64 y1, i64 rad) const {
            const auto along = [&](i64 x, i64 y) { return tdiv((x - ox) * ux + (y - oy) * uy, TRIG_SCALE); };
            const auto side = [&](i64 x, i64 y) { return tdiv((ox - x) * uy + (y - oy) * ux, TRIG_SCALE); };
            const i64 a0 = along(x0, y0), s0 = side(x0, y0);
            const i64 a1 = along(x1, y1), s1 = side(x1, y1);
            const i64 pad = rad - 100;
            if (NavGrid::segment_hits_rect(a0, s0, a1, s1, 4000, -4000 - pad, 140000 + pad, 4000 + pad) ||
                NavGrid::segment_hits_rect(a0, s0, a1, s1, -pad, -pad, 4000, pad)) return true;
            // 前端圆弧扩宽，横向按弹丸半径放宽。
            return seg_circle_hit(a0, s0, a1, s1, 4000, pad, 4000) ||
                   seg_circle_hit(a0, s0, a1, s1, 4000, -pad, 4000);
        }
    };

    unsigned laser_threats(const Unit& u, i64 d) const {
        const LaserBeam beam(u, d);
        unsigned threats = 0;
        for (const Unit& tg : units) {
            if (tg.alive && tg.team != u.team && beam.contains(tg.x, tg.y, tg.radius)) threats |= 1u << tg.slot;
        }
        return threats;
    }

    void finish_laser(Unit& u) {
        for (Unit& tg : units) {
            const unsigned bit = 1u << tg.slot;
            if (u.laser_near & ~(u.laser_hits | u.laser_evaded) & bit) credit_evade(tg, 1000, true);
        }
        const bool hit = u.laser_hits != 0;
        if (!hit) ++u.skill_whiffs;
        if (log) emit_cmd(u.laser_cmd, hit ? CMD_EXECUTED : CMD_WHIFFED, hit ? "ok" : "whiff_no_hit");
        u.laser_near = u.laser_hits = u.laser_evaded = 0;
    }

    void step_lasers() {
        for (Unit& tg : units) {
            int shield_caster = -1;
            if (tg.alive) {
                for (const Unit& ally : units) {
                    if (ally.alive && ally.team == tg.team && ally.slot != tg.slot && ally.laser_t > 0 &&
                        LaserBeam(ally, ally.laser_dir).contains(tg.x, tg.y, tg.radius)) {
                        shield_caster = ally.slot;
                        break;
                    }
                }
            }
            if (shield_caster < 0) {
                tg.laser_shield_half_tick = false;
                continue;
            }
            tg.laser_shield_half_tick = !tg.laser_shield_half_tick;
            if (!tg.laser_shield_half_tick && (tg.shield_from_laser || tg.shield <= UNIT)) {
                tg.shield = tg.shield_from_laser ? tg.shield + UNIT : UNIT;
                tg.shield_t = 60;
                tg.shield_owner = shield_caster;
                tg.shield_from_laser = true;
            }
        }
        for (Unit& u : units) {
            if (!u.alive || u.laser_t <= 0) continue;
            const i64 d = u.laser_dir;
            const LaserBeam beam(u, d);
            if(cfg.payload.v3)for(int id=0;id<3;++id)if(site_target(id,u.team)){auto q=site_xy(id);if(beam.contains(q[0],q[1],1800))hurt_site(id,1000,u.slot);}
            if(cfg.lake.on&&beam.contains(cfg.lake.mx,cfg.lake.my,1200))m_hurt(1000);

            // 消除敌方普通子弹
            for (Projectile& pr : projs) {
                if (!pr.active || pr.team == u.team || pr.kind == 3) continue;
                if (beam.contains(pr.x, pr.y, pr.radius)) {
                    projectile_near(pr, u);
                    end_projectile(pr, "destroyed_by_laser");
                }
            }
            // 每刻 1000 (10 血) 伤害
            for (int e = 0; e < 6; ++e) {
                Unit& tg = units[e];
                if (!tg.alive || tg.team == u.team) continue;
                const unsigned bit = 1u << e;
                if (beam.contains(tg.x, tg.y, tg.radius)) {
                    bool deflected = false;
                    const i64 dealt = apply_damage(u.slot, e, SRC_ULT_LASER, 1000, d, true, true, false, &deflected);
                    if (dealt > 0) u.laser_hits |= bit;
                    if ((deflected || tg.invuln_t > 0) && !(u.laser_evaded & bit)) {
                        u.laser_evaded |= bit;
                        credit_evade(tg, 1000, true);
                    }
                } else if (beam.contains(tg.x, tg.y, tdiv(tg.radius * 3, 2)) ||
                           (tg.dash_step_tick == t && beam.contains(tg.dash_prev_x, tg.dash_prev_y, tg.radius))) {
                    u.laser_near |= bit;
                }
            }
        }
    }

    void step_traps() {
        for (Trap& tr : traps) {
            if (!tr.active) continue;
            int hit_cnt = 0;
            bool affected_target = false;
            for (int p = 0; p < 6; ++p) {
                Unit& u = units[p];
                if (!u.alive) continue;
                const i64 dx = u.x - tr.x, dy = u.y - tr.y;
                const i64 reach = 3200 + u.radius - 100;
                if (dx * dx + dy * dy <= reach * reach) {
                    if (u.team == tr.team) {
                        u.grievous_t = 0;
                        u.grievous_src_slot = -1;
                        heal_unit(tr.owner, p, 10 * UNIT + u.max_hp / 20);
                        u.trap_haste_t = 40;
                        affected_target = true;
                    } else {
                        if (u.unstop_t == 0 && u.deflect_t == 0) affected_target = true;
                        apply_stun(u, 40, tr.owner);
                    }
                    ++hit_cnt;
                }
            }
            if (log) events.push_back({EV_TRAP, t, tr.owner, tr.x, tr.y, hit_cnt});
            if (!affected_target) ++units[tr.owner].skill_whiffs;
            if (log) finish_entity_cmd(tr.id, affected_target ? CMD_EXECUTED : CMD_WHIFFED, affected_target ? "ok" : "whiff_no_hit");
            tr.active = false;
        }
        traps.erase(std::remove_if(traps.begin(), traps.end(), [](const Trap& x) { return !x.active; }), traps.end());
    }

    static DamageSource projectile_source(const Projectile& pr) {
        if (pr.is_energy()) return SRC_ENERGY;
        if (pr.kind == 3) return SRC_ULT_DEATH;
        return SRC_SNIPER;
    }

    static i64 projectile_target_damage(const Projectile& pr, int slot, i64 raw_damage) {
        return pr.kind == 3 && pr.target_slot == slot ? tdiv(raw_damage * 13, 4) : raw_damage;
    }

    static void projectile_near(Projectile& pr, const Unit& tg) {
        // Collect grazing candidates until the flight ends, in case a later segment hits the same unit.
        const unsigned bit = 1u << tg.slot;
        if ((pr.near_units | pr.contacted_units | pr.evaded_units) & bit) return;
        const i64 reach = tdiv(3 * (tg.radius + pr.radius - 100), 2);
        if (seg_circle_hit(pr.prev_x, pr.prev_y, pr.x, pr.y, tg.x, tg.y, reach)) pr.near_units |= bit;
    }

    static void projectile_evaded(Projectile& pr, Unit& tg) {
        const unsigned bit = 1u << tg.slot;
        if (pr.evaded_units & bit) return;
        pr.evaded_units |= bit;
        const i64 base_damage = pr.base_dmg > 0 ? pr.base_dmg : pr.dmg;
        credit_evade(tg, projectile_target_damage(pr, tg.slot, base_damage), pr.from_windup);
    }

    void settle_projectile_near(Projectile& pr) {
        unsigned grazed = pr.near_units & ~(pr.contacted_units | pr.evaded_units);
        for (int p = 0; grazed != 0; ++p, grazed >>= 1) {
            if (grazed & 1u) projectile_evaded(pr, units[p]);
        }
        pr.near_units = 0;
    }

    void end_projectile(Projectile& pr, const char* reason) {
        settle_projectile_near(pr);
        if (pr.kind == 3 && !pr.successful_hit && reason) ++units[pr.owner].skill_whiffs;
        if (log) {
            if (reason && !pr.successful_hit) finish_entity_cmd(pr.id, CMD_WHIFFED, reason);
            else finish_entity_cmd(pr.id);
        }
        pr.active = false;
    }

    void finish_match_tracking() {
        for (Projectile& pr : projs) {
            settle_projectile_near(pr);
            if (log) finish_entity_cmd(pr.id);
        }
        for (Unit& u : units) {
            if (u.laser_t > 0) finish_laser(u);
            if (!log) continue;
            trace_windup_canceled(u, "match_ended");
            emit_cmd(u.double_cmd, CMD_CANCELED, "match_ended");
            emit_cmd(u.deflect_cmd, CMD_CANCELED, "match_ended");
            emit_cmd(u.shield_cmd, CMD_CANCELED, "match_ended");
            for (const Unit::DelayedAction& entry : u.delay_q) {
                if (!traceable(entry.action)) continue;
                CmdTrace cmd = make_cmd(u, entry.action, entry.submit_tick);
                cmd.exec_tick = -1;
                emit_cmd(cmd, CMD_REJECTED, "match_ended");
            }
        }
    }

    bool crosses_ally_laser(const Projectile& pr, i64 x, i64 y) const {
        for (const Unit& ally : units) {
            if (ally.alive && ally.team == pr.team && ally.laser_t > 0 &&
                LaserBeam(ally, ally.laser_dir).crosses(pr.prev_x, pr.prev_y, x, y, pr.radius)) return true;
        }
        return false;
    }

    void overload_projectile_on_path(Projectile& pr, const Unit* first_hit) const {
        if (pr.kind != 0 || !crosses_ally_laser(pr, pr.x, pr.y)) return;
        if (first_hit) {
            // 用碰撞前的子段判定，避免弹丸打中光束前方目标时被强化。
            const i64 dx = pr.x - pr.prev_x, dy = pr.y - pr.prev_y;
            const i64 length = imax(1, isqrt(dx * dx + dy * dy));
            const i64 reach = first_hit->radius + pr.radius - 100;
            i64 lo = 0, hi = length;
            while (lo < hi) {
                const i64 mid = (lo + hi) / 2;
                const i64 x = pr.prev_x + tdiv(dx * mid, length);
                const i64 y = pr.prev_y + tdiv(dy * mid, length);
                if (seg_circle_hit(pr.prev_x, pr.prev_y, x, y, first_hit->x, first_hit->y, reach)) hi = mid;
                else lo = mid + 1;
            }
            if (!crosses_ally_laser(pr, pr.prev_x + tdiv(dx * lo, length), pr.prev_y + tdiv(dy * lo, length))) return;
        }
        pr.overload_energy();
    }

    void step_projectiles() {
        for (size_t i = 0; i < projs.size(); ++i) {
            Projectile& pr = projs[i];
            if (!pr.active) continue;
            if (pr.ttl <= 0 || pr.dist_left <= 0) {
                if (pr.dist_left <= 0) ++units[pr.owner].proj_out_of_range;
                end_projectile(pr, pr.dist_left <= 0 ? "out_of_range" : "whiff_no_hit");
                continue;
            }
            --pr.ttl;
            if(pr.crown_spawn_blocked){
                ++units[pr.owner].proj_wall_hits;end_projectile(pr,"crown_gate_spawn");continue;
            }

            // 死亡宣告追踪寻路
            if (pr.kind == 3) {
                const int tg = pr.target_slot;
                if (tg < 0 || tg >= 6 || !units[tg].alive || hidden_for(units[pr.owner],units[tg])) {
                    const bool hidden = tg >= 0 && tg < 6 && units[tg].alive;
                    if (hidden) projectile_evaded(pr, units[tg]);
                    end_projectile(pr, hidden ? "target_hidden" : "target_dead");
                    continue;
                }
                const i64 nd = nav.find_next_dir(cfg, pr.x, pr.y, units[tg].x, units[tg].y, pr.radius);
                pr.vx = tdiv(pr.speed * cos_mdeg(nd), TRIG_SCALE);
                pr.vy = tdiv(pr.speed * sin_mdeg(nd), TRIG_SCALE);
            }

            const i64 flight_left_at_start=pr.dist_left;
            pr.prev_x = pr.x;
            pr.prev_y = pr.y;
            i64 step_len = isqrt(pr.vx * pr.vx + pr.vy * pr.vy);
            if (step_len > pr.dist_left && step_len > 0) {
                pr.x += tdiv(pr.vx * pr.dist_left, step_len);
                pr.y += tdiv(pr.vy * pr.dist_left, step_len);
                pr.dist_left = 0;
            } else {
                pr.x += pr.vx;
                pr.y += pr.vy;
                pr.dist_left -= step_len;
            }

            // Clip only the ordinary projectile's own travel at the movable
            // cover. Collisions before that contact still resolve this tick.
            bool cart_contact = false,gate_contact=false;
            if(cfg.payload.enabled && pr.kind!=3 && !pr.piercing &&
                    payload_crosses({pr.prev_x,pr.prev_y},{pr.x,pr.y},pr.radius)) {
                const auto from=PhasePoint{pr.prev_x,pr.prev_y},to=PhasePoint{pr.x,pr.y};
                i64 lo=0,hi=4096;
                while(lo<hi){const i64 m=(lo+hi)/2;
                    if(payload_crosses(from,phase_lerp(from,to,m,4096),pr.radius))hi=m;else lo=m+1;}
                const auto q=phase_lerp(from,to,imax(0,lo-1),4096);
                pr.x=q.x; pr.y=q.y; cart_contact=true;
            }

            if(cfg.payload.enabled && payload_gate_blocks({pr.prev_x,pr.prev_y},{pr.x,pr.y},pr.radius,true)){
                const PhasePoint from{pr.prev_x,pr.prev_y},to{pr.x,pr.y};
                i64 lo=0,hi=4096;while(lo<hi){const auto m=(lo+hi)/2;
                  if(payload_gate_blocks(from,phase_lerp(from,to,m,4096),pr.radius,true))hi=m;else lo=m+1;}
                auto at=phase_lerp(from,to,imax(0,lo-1),4096);
                pr.x=at.x;pr.y=at.y;gate_contact=cart_contact=true;
            }

            // 撞六边形外边界或撞墙（死亡宣告绕墙）
            if (!NavGrid::inside_hex(cfg, pr.x, pr.y, pr.radius)) {
                ++units[pr.owner].proj_wall_hits;
                end_projectile(pr, "wall_hit");
                continue;
            }
            if (pr.kind != 3 && NavGrid::segment_hits_wall(cfg, pr.prev_x, pr.prev_y, pr.x, pr.y, pr.radius)) {
                ++units[pr.owner].proj_wall_hits;
                end_projectile(pr, "los_blocked");
                continue;
            }

            bool stops_at_gate=crown_blocks(pr.prev_x,pr.prev_y,pr.x,pr.y,pr.radius,true);
            const int entering_team=pr.team,entering_bounces=pr.bounces;
            if(stops_at_gate){
                // Sweep to the first gate contact, not the far end of this tick. Someone entirely
                // outside the pod in FRONT of its gate is still hittable by a fast shot.
                const i64 dx=pr.x-pr.prev_x,dy=pr.y-pr.prev_y;
                i64 lo=0,hi=65536;
                while(hi-lo>1){const i64 m=(lo+hi)/2;
                    if(crown_blocks(pr.prev_x,pr.prev_y,pr.prev_x+tdiv(dx*m,65536),
                                    pr.prev_y+tdiv(dy*m,65536),pr.radius,true))hi=m;else lo=m;}
                pr.x=pr.prev_x+tdiv(dx*lo,65536);pr.y=pr.prev_y+tdiv(dy*lo,65536);
            }

            // 按沿弹道先后顺序碰撞受击者
            const i64 atk_dir = atan2_mdeg(pr.vy, pr.vx);
            struct Cand { int p; i64 dist2; };
            std::vector<Cand> cands;
            unsigned grazed_this_step = 0;
            if(cfg.payload.v3)for(int id=0;id<3;++id){
                const bool wreck=id<2&&cfg.payload.use_guns&&site[id].hp<=0;
                if(!wreck&&(pr.kind==3||!site_target(id,pr.team)))continue;
                if(pr.facilities_hit&(1u<<id))continue;
                auto q=site_xy(id);
                if(seg_circle_hit(pr.prev_x,pr.prev_y,pr.x,pr.y,q[0],q[1],1800+pr.radius-100))
                    cands.push_back({6+id,phase_sq({q[0],q[1]},{pr.prev_x,pr.prev_y})});
            }
            for (int p = 0; p < 6; ++p) {
                const Unit& tg = units[p];
                if (!tg.alive || tg.team == pr.team || pr.hit_unit[p]) continue;
                const i64 reach = tg.radius + pr.radius - 100;
                if(stops_at_gate && crown_blocks(pr.prev_x,pr.prev_y,tg.x,tg.y,0,true))continue;
                const i64 dist2 = seg_circle_dist2(pr.prev_x, pr.prev_y, pr.x, pr.y, tg.x, tg.y);
                if (dist2 <= reach * reach) {
                    const i64 dx = tg.x - pr.prev_x, dy = tg.y - pr.prev_y;
                    cands.push_back({p, dx * dx + dy * dy});
                } else {
                    const i64 graze = tdiv(3 * reach, 2);
                    if (dist2 <= graze * graze || (tg.dash_step_tick == t &&
                        seg_circle_hit(pr.prev_x, pr.prev_y, pr.x, pr.y, tg.dash_prev_x, tg.dash_prev_y, reach))) {
                        grazed_this_step |= 1u << p;
                    }
                }
            }
            std::sort(cands.begin(), cands.end(), [](const Cand& a, const Cand& b) { return a.dist2 < b.dist2; });
            bool facility_hit=cfg.lake.on&&cfg.lake.mortar&&m_hp>0&&pr.kind!=3&&!pr.mortar_hit&&
                seg_circle_hit(pr.prev_x,pr.prev_y,pr.x,pr.y,cfg.lake.mx,cfg.lake.my,1200+pr.radius);
            i64 md=(cfg.lake.mx-pr.prev_x)*(cfg.lake.mx-pr.prev_x)+(cfg.lake.my-pr.prev_y)*(cfg.lake.my-pr.prev_y);
            if(facility_hit&&(pr.piercing||cands.empty()||md<cands.front().dist2)){
               m_hurt(pr.dmg);pr.mortar_hit=true;
               if(!pr.piercing){end_projectile(pr,"mortar_hit");continue;}}
            overload_projectile_on_path(pr, cands.empty()||cands.front().p>=6 ? nullptr : &units[cands.front().p]);
            if (grazed_this_step != 0 && !pr.piercing && !cands.empty() && cands.front().p<6) {
                const Unit& blocker = units[cands.front().p];
                for (const Unit& tg : units) {
                    if ((tg.x - blocker.x) * pr.vx + (tg.y - blocker.y) * pr.vy > 0) {
                        grazed_this_step &= ~(1u << tg.slot);
                    }
                }
            }
            pr.near_units |= grazed_this_step;

            for (const Cand& c : cands) {
                if (!pr.active) break;
                const int p = c.p;
                if(p>=6&&p<8&&site[p-6].hp<=0){end_projectile(pr,"facility_hit");break;}
                if(p>=6){hurt_site(p-6,pr.dmg,pr.owner);pr.facilities_hit|=1u<<(p-6);if(!pr.piercing)end_projectile(pr,"facility_hit");else if(pr.kind!=PROJ_SENTRY_HIGH_ENERGY)pr.dmg=pr.dmg*3/5;continue;}
                Unit& tg = units[p];
                const DamageSource source = projectile_source(pr);
                pr.contacted_units |= 1u << p;
                if (tg.invuln_t > 0) projectile_evaded(pr, tg);

                // Sentry penetration is independent of sniper damage decay.
                // A guard protects its owner locally without reflecting the ray.
                if (pr.kind==PROJ_SENTRY_HIGH_ENERGY) {
                    pr.hit_unit[p]=true;
                    if(tg.invuln_t>0)continue;
                    const i64 before=tg.hp;
                    bool blocked=false;
                    const i64 dealt=apply_damage(pr.owner,p,source,pr.dmg,atk_dir,true,true,false,&blocked);
                    if(blocked){
                        ++units[pr.owner].proj_deflected;
                        if(log)events.push_back({EV_DEFLECT,t,p,pr.kind,0,0});
                    }
                    if(dealt>0){
                        ++cart_tower_hits;cart_tower_damage+=dealt;
                        ++enhanced_hits;enhanced_damage+=dealt;
                        if(before>0&&tg.hp<=0)++sentry_kills;
                    }
                    if(tg.hp>0){
                        apply_stun(tg,1,pr.owner);
                        apply_slow(tg,pr.slow_pct,SENTRY_HIGH_SLOW_T,pr.owner);
                    }
                    ++units[pr.owner].proj_hits;
                    pr.successful_hit=true;
                    continue;
                }

                // 双重射击第二枪：独立经过偏转力场（本体吃 20% 漏伤 + 触发衰减），再穿本体继续衰减 60%
                if (pr.piercing) {
                    if (!pr.hit_deflect[p] && hit_deflect_shield(tg, atk_dir)) {
                        pr.hit_deflect[p] = true;
                        if (tg.invuln_t == 0) tg.deflect_blocked = true;
                        ++units[pr.owner].proj_deflected;
                        projectile_evaded(pr, tg);
                        apply_damage(pr.owner, p, source, tdiv(pr.dmg, 5), atk_dir, false, false, true);
                        pr.dmg = tdiv(pr.dmg * 3, 5);
                        if (log) events.push_back({EV_DEFLECT, t, p, pr.kind, 0, 0});
                    }
                    pr.hit_unit[p] = true;
                    if (apply_damage(pr.owner, p, source, pr.dmg, atk_dir, false, false, true) > 0) {
                        apply_grievous(tg, pr.grievous_t, pr.owner);
                    }
                    if (tg.invuln_t == 0) {
                        ++units[pr.owner].proj_hits;
                        pr.successful_hit = true;
                    }
                    pr.dmg = tdiv(pr.dmg * 3, 5);
                    continue;
                }

                // 死亡宣告：对标记目标 325% (13000)，拦截者 4000，无视偏转
                if (pr.kind == 3) {
                    const i64 ddmg = projectile_target_damage(pr, p, pr.dmg);
                    const i64 hp_before = tg.hp;
                    const i64 dealt = apply_damage(pr.owner, p, source, ddmg, atk_dir, false, false, true);
                    if (pr.target_slot >= 0 && pr.target_slot < 6 && p != pr.target_slot &&
                        units[pr.target_slot].alive && units[pr.target_slot].team == tg.team) {
                        const i64 target_dmg = projectile_target_damage(pr, pr.target_slot, pr.dmg);
                        tg.death_intercept_saved += imax(0LL, target_dmg - dealt);
                    }
                    if (p == pr.target_slot && hp_before > 0 && tg.hp <= 0) {
                        tg.kill_sp_reward = 50 * UNIT;
                    }
                    if (tg.invuln_t == 0) ++units[pr.owner].proj_hits;
                    end_projectile(pr, tg.invuln_t > 0 ? "target_invulnerable" : nullptr);
                    break;
                }

                // 常规子弹（能量弹、过载能量弹、狙击单发）
                if (hit_deflect_shield(tg, atk_dir) && pr.bounces < 4) {
                    // 偏转：格挡 80%（本体吃 20%，能量弹依然伤盾与本体），反弹原路径并归属持盾方，继承剩余射程；能量弹额外 +20% 弹速
                    if (tg.invuln_t == 0) tg.deflect_blocked = true;
                    ++units[pr.owner].proj_deflected;
                    projectile_evaded(pr, tg);
                    const int fac_src = (pr.owner >= 0 && pr.owner < 6 && units[pr.owner].team != tg.team) ? pr.owner : -1;
                    auto hpb=tg.hp;auto reflected_leak=apply_damage(fac_src, p, source, tdiv(pr.dmg, 5), atk_dir, pr.is_energy(), false, true);
                    if(pr.facility_shot&&reflected_leak>0){++cart_tower_hits;cart_tower_damage+=reflected_leak;if(hpb>0&&tg.hp<=0){if(fac_src<0)cart_tower_lethal_tick[p]=t;++sentry_kills;}}
                    if (log) finish_entity_cmd(pr.id, CMD_WHIFFED, "deflected");
                    pr.facility_shot=false;pr.owner = p;
                    pr.team = tg.team;
                    if (pr.is_energy()) {
                        pr.speed = tdiv(pr.speed * 6, 5);
                        pr.vx = -tdiv(pr.vx * 6, 5);
                        pr.vy = -tdiv(pr.vy * 6, 5);
                    } else {
                        pr.vx = -pr.vx;
                        pr.vy = -pr.vy;
                    }
                    pr.bounces++;
                    if(cart_contact){
                        // The deflection occurred in the open prefix before cart contact.
                        // Start the next reflected segment at the defender-side impact,
                        // not inside the cart, and keep the unused flight distance.
                        const PhasePoint start{pr.prev_x,pr.prev_y},end{pr.x,pr.y};
                        const i64 reach=tg.radius+pr.radius-100;
                        i64 lo=0,hi=4096;
                        while(lo<hi){const i64 m=(lo+hi)/2;const auto q=phase_lerp(start,end,m,4096);
                            if(seg_circle_dist2(start.x,start.y,q.x,q.y,tg.x,tg.y)<=reach*reach)hi=m;
                            else lo=m+1;}
                        const auto at=phase_lerp(start,end,lo,4096);
                        pr.dist_left=imax(0LL,flight_left_at_start-isqrt(phase_sq(start,at)));
                        pr.x=at.x;pr.y=at.y;cart_contact=false;
                    }
                    pr.hit_unit.fill(false);
                    pr.hit_deflect.fill(false);
                    if (log) events.push_back({EV_DEFLECT, t, p, pr.kind, 0, 0});
                    // 射程耗尽时只结算本刻格挡，避免留下无法继续飞行的反弹弹丸。
                    if (pr.dist_left == 0) end_projectile(pr, nullptr);
                    break;
                }

                const int hit_src = (pr.owner >= 0 && pr.owner < 6 && units[pr.owner].team != tg.team) ? pr.owner : -1;
                auto hpb=tg.hp;
                const i64 dealt = apply_damage(hit_src, p, source, pr.dmg, atk_dir, pr.is_energy(), false, true);
                if(pr.facility_shot&&dealt>0){++cart_tower_hits;cart_tower_damage+=dealt;if(hpb>0&&tg.hp<=0){if(hit_src<0)cart_tower_lethal_tick[p]=t;++sentry_kills;}}
                if (pr.is_energy()) apply_slow(tg, pr.slow_pct, 24, hit_src);
                if ((pr.kind == 1 || pr.kind == 2) && dealt > 0 && pr.grievous_t > 0) apply_grievous(tg, pr.grievous_t, pr.owner);
                if (tg.invuln_t == 0) ++units[pr.owner].proj_hits;
                end_projectile(pr, tg.invuln_t > 0 ? "target_invulnerable" : nullptr);
                break;
            }
            if(cart_contact && pr.active) {
                if(!gate_contact) ++cart_bullets; ++units[pr.owner].proj_wall_hits;
                end_projectile(pr,gate_contact?"payload_gate":"payload_cover");
            }
            if(stops_at_gate&&pr.active&&pr.team==entering_team&&pr.bounces==entering_bounces){
                ++units[pr.owner].proj_wall_hits;
                end_projectile(pr,"crown_gate");
            }
        }
        projs.erase(std::remove_if(projs.begin(), projs.end(), [](const Projectile& x) { return !x.active; }), projs.end());
    }

    void step_deaths_and_respawns() {
        bool just_died_team[3] = {false, false, false};
        const int death_crown=crown_holder;
        crown_drop_guard=-1;
        std::array<bool,6> dying{};std::array<i64,6> old_bounty{};
        for(int p=0;p<6;++p){dying[p]=units[p].alive&&units[p].hp<=0;old_bounty[p]=units[p].bounty;}
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            if (u.alive && u.hp <= 0) {
                u.hp = 0;u.grass_action_t=-10000;
                u.alive = false;
                u.deaths++;
                if(cfg.crown){
                    ++crown_deaths[u.team];
                    if(p==death_crown){
                        crown_drop_guard=p;
                        crown_holder=-1; crown_x=u.x; crown_y=u.y;
                        if(log)events.push_back({EV_CROWN_DROP,t,p,u.team,0,0});
                    }
                }
                u.respawn_t = cfg.payload.enabled ? (u.team==1 ? 61 : 101) : cfg.respawn_ticks;
                if (log) {
                    for (const auto& entry : u.delay_q) {
                        if (!traceable(entry.action) || entry.submit_tick < 0) continue;
                        CmdTrace cmd = make_cmd(u, entry.action, entry.submit_tick);
                        cmd.exec_tick = -1;
                        emit_cmd(cmd, CMD_CANCELED, "cancel_by_death_queue");
                    }
                }
                u.delay_q = {};
                u.delay_head = 0;
                u.msg = 0;
                u.spawn_haste_t = 0;
                u.haste_t = 0;
                u.boost_haste_t = 0;
                u.overload_t = 0;
                u.empower_blade_t = 0;
                u.shield = 0;
                u.shield_t = 0;
                u.shield_owner = -1;
                u.shield_from_laser = false;
                u.laser_shield_half_tick = false;
                u.stun_t = 0;
                if (u.laser_t > 0) finish_laser(u);
                cancel_windup(u, "cancel_by_death");
                if (log) {
                    emit_cmd(u.double_cmd, CMD_CANCELED, "cancel_by_death");
                    emit_cmd(u.deflect_cmd, CMD_CANCELED, "cancel_by_death");
                    emit_cmd(u.shield_cmd, CMD_CANCELED, "cancel_by_death");
                }
                u.recovery_t = 0;
                u.laser_t = 0;
                u.laser_dir = 0;
                u.dash_t = 0;
                u.dash_slow_immune_t = 0;
                u.dash_in_water = false;
                u.stealth_t = 0;
                u.deflect_t = 0;
                u.deflect_delay_t = 0;
                u.deflect_dir = 0;
                u.deflect_blocked = false;
                u.growth_t = 0;
                u.grievous_t = 0;
                u.grievous_src_slot = -1;
                u.invuln_t = 0;
                u.unstop_t = 0;
                u.bless_lock_t = 0;
                u.bless_owner = -1;
                u.bless_saved = false;
                u.double_ready_t = 0; // Dead activations cannot expire and claim the refund.
                u.double_fire_cd = 0;
                u.double_charge_k = 0;
                u.double_armed = false;
                u.double_aim_dir = 0;
                u.shield_pending_t = 0;
                u.shield_pending_target = -1;
                u.zone_stay_t = 0;
                clear_slow(u);
                u.trap_haste_t = 0;
                u.laser_haste_until = -1;
                u.laser_haste = false;
                u.phantom_t = 0;
                u.phantom_target = -1;
                u.phantom_sp_grace_until = -1;
                for (Unit& ally : units) {
                    if (ally.team == u.team) ally.sp = imin(cfg.sp_max, ally.sp + 6 * UNIT);
                }

                const bool tower_death = cart_tower_lethal_tick[p]==t;
                if(tower_death) ++cart_tower_kills;
                const int a0=u.last_attacker;
                const bool hostile_attacker=a0>=0&&a0<6&&units[a0].team!=u.team;
                const int atk_team=cfg.crown?(hostile_attacker?units[a0].team:(u.crown_tied_kill_tick==t?u.crown_tied_kill_team:-1)):1-u.team;
                u.crown_tied_kill_team=-1;
                const int killer = (!tower_death && hostile_attacker && units[a0].team == atk_team) ? a0 : -1;
                const i64 add_score=(tower_death||atk_team<0)?0:cfg.crown?(p==death_crown?20:10):(cfg.payload.enabled?(atk_team==1?10:0):10+old_bounty[p]);
                if(atk_team>=0){score[atk_team]+=add_score;kill_score[atk_team]+=add_score;}
                const i64 lost_bounty=(cfg.crown||cfg.payload.enabled)?0:old_bounty[p];
                u.bounty = 0;
                if(cfg.crown&&p==death_crown&&atk_team>=0) ++crown_holder_kills[atk_team];
                if (killer >= 0) {
                    units[killer].kills++;
                    if (cfg.crown && p == death_crown) ++units[killer].mode_target_kills;
                    if(!cfg.crown&&!cfg.payload.enabled&&!dying[killer])units[killer].bounty=imin(15,units[killer].bounty+3);
                    i64 kill_sp=u.kill_sp_reward;
                    if(cfg.crown){
                        kill_sp=imax(kill_sp,kill_sp_base()*UNIT);
                        if(killer==death_crown&&cfg.crown_sustain){
                            kill_sp=imax(kill_sp,20*UNIT);
                            // A lethal exchange still yields SP, but never resurrects the killer.
                            if(!dying[killer])crown_earned_hp[atk_team]+=heal_unit(killer,killer,30*UNIT);
                        }
                    }
                    units[killer].sp = imin(cfg.sp_max, units[killer].sp + kill_sp);
                }
                for (int a = 0; a < 6; ++a) {
                    if (!tower_death && a != killer && units[a].team == atk_team && (t - u.last_contrib_t[a] <= 100)) {
                        units[a].assists++;
                        units[a].sp = imin(cfg.sp_max, units[a].sp + 3 * UNIT);
                    }
                }
                u.last_contrib_t.fill(-10000);
                u.kill_sp_reward = 5 * UNIT;
                just_died_team[u.team] = true;
                if (log) events.push_back({EV_KILL, t, killer, p, lost_bounty, add_score});
            }
        }

        // 团灭补偿（仅当该队本刻发生阵亡且 3 人全灭时触发）
        for (int tm = 0; tm < (cfg.crown?3:2); ++tm) {
            if (!just_died_team[tm]) continue;
            bool all_dead = true;
            const int width=cfg.crown?2:3;
            for (int i = 0; i < width; ++i)
                if (units[tm * width + i].alive) all_dead = false;
            if (all_dead) {
                for (int i = 0; i < width; ++i) {
                    units[tm * width + i].sp = imin(cfg.sp_max, units[tm * width + i].sp + 15 * UNIT);
                }
                if (log) events.push_back({EV_WIPED, t, tm, 0, 0, 0});
            }
        }

        // 复活倒计时与出生点合法采样
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            if (u.alive) continue;
            if(cfg.payload.enabled && p==5) continue;
            if (u.respawn_t > 0) --u.respawn_t;
            if (u.respawn_t == 0) {
                u.alive = true;
                u.hp = u.max_hp;
                u.spawn_haste_t = cfg.spawn_haste_ticks;
                if(cfg.crown){
                    crown_spawn(u,p%2);
                    u.last_contrib_t.fill(-10000);
                    continue;
                }
                const i64 sy = u.team == 0 ? -cfg.hex_h : cfg.hex_h;
                i64 rx = 0, ry = u.team == 0 ? -cfg.hex_h + u.radius + 500 : cfg.hex_h - u.radius - 500;
                for (int attempt = 0; attempt < 40; ++attempt) {
                    const i64 cx = (cfg.payload.enabled && cfg.payload.mirror ? -1 : 1) * rng.range(-cfg.spawn_r + u.radius, cfg.spawn_r - u.radius);
                    const i64 dy = rng.range(u.radius + 200, cfg.spawn_r - u.radius);
                    const i64 cy = u.team == 0 ? (sy + dy) : (sy - dy);
                    if (cx * cx + dy * dy > (cfg.spawn_r - u.radius) * (cfg.spawn_r - u.radius)) continue;
                    if (!point_legal_for_unit(cx, cy, u.radius, false)) continue;
                    bool overlap = false;
                    for (int q = 0; q < 6; ++q) {
                        if (q == p || !units[q].alive) continue;
                        const i64 ox = units[q].x - cx, oy = units[q].y - cy;
                        const i64 rr = units[q].radius + u.radius;
                        if (ox * ox + oy * oy < rr * rr) {
                            overlap = true;
                            break;
                        }
                    }
                    if (!overlap) {
                        rx = cx;
                        ry = cy;
                        break;
                    }
                }
                u.x = rx;
                u.y = ry;
                u.dir = u.team == 0 ? 90000 : 270000;
                u.last_contrib_t.fill(-10000);
                clamp_to_arena(u, false);
            }
        }
    }

    void step_regens() {
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            if (!u.alive) continue;
            // 出生点回血：每秒回复 30% 最大生命值
            if (in_own_spawn(u)) {
                const i64 inc = reduce_heal(u, tdiv(u.max_hp * 3, 200));
                u.hp = imin(u.max_hp, u.hp + inc);
            }
            // 野蛮生长：持续 100 刻，每 2 刻回血（脱战 16/s，战时 10/s）
            if (u.growth_t > 0) {
                --u.growth_t;
                if (u.growth_t % 2 == 0) {
                    const i64 last_combat_t = imax(u.last_body_dmg_t, u.last_combat_action_t);
                    const i64 inc = reduce_heal(u, (t - last_combat_t >= P3_GROWTH_OOC_TICKS) ? 160 : 100);
                    const i64 before = u.hp;
                    u.hp = imin(u.max_hp, u.hp + inc);
                    u.heal_done += (u.hp - before);
                }
            }
        }
    }

    void step_items() {
        for (int k = 0; k < 2; ++k) {
            Item& it = items[k];
            if (!it.active) {
                if (it.timer > 0) --it.timer;
                if (it.timer == 0) it.active = true;
                continue;
            }
            // Nearest living unit in its pickup reach; exact tied minimum remains unclaimed this tick.
            int best_slots[6]{};
            int best_cnt = 0;
            i64 best_d2 = 0;
            for (int p = 0; p < 6; ++p) {
                const Unit& u = units[p];
                if (!u.alive) continue;
                const i64 dx = u.x - it.x, dy = u.y - it.y;
                const i64 d2 = dx * dx + dy * dy;
                const i64 reach = u.radius + cfg.item_r - 100;
                if (d2 <= reach * reach) {
                    if (best_cnt == 0 || d2 < best_d2) {
                        best_d2 = d2;
                        best_slots[0] = p;
                        best_cnt = 1;
                    } else if (d2 == best_d2) {
                        best_slots[best_cnt++] = p;
                    }
                }
            }
            const int picker=best_cnt==1?best_slots[0]:-1;
            if (picker >= 0) {
                Unit& pk = units[picker];
                if (it.kind == 0) {  // 生命道具
                    hp_item_picks[pk.team]++;
                    ++pk.hp_item_picks;
                    // Ally HP is already credited in heal_done. Only the picker's own
                    // missing health affects item utility; SP uses actual party restoration.
                    tactics[picker].item_use+=1000*(pk.max_hp-pk.hp)/imax(1,pk.max_hp);
                    pk.item_value_gained += pk.max_hp - pk.hp;
                    pk.hp = pk.max_hp;
                    pk.invuln_t = imax(pk.invuln_t, 40);
                    for (int q = 0; q < 6; ++q) {
                        if (q != picker && units[q].team == pk.team && units[q].alive) {
                            const i64 restored=heal_unit(picker, q, tdiv(units[q].max_hp * 3, 10));
                            pk.item_value_gained += restored;
                            tactics[picker].ally_heal-=restored;
                        }
                    }
                } else {  // 充能道具
                    sp_item_picks[pk.team]++;
                    ++pk.sp_item_picks;
                    const i64 prior_value=pk.item_value_gained;
                    const i64 before = pk.sp;
                    pk.sp = imin(cfg.sp_max, pk.sp + 3000);
                    pk.item_value_gained += pk.sp - before;
                    pk.unstop_t = imax(pk.unstop_t, 80);
                    pk.stun_t = 0;
                    clear_slow(pk);
                    for (int q = 0; q < 6; ++q) {
                        if (q != picker && units[q].team == pk.team) {
                            const i64 before = units[q].sp;
                            units[q].sp = imin(cfg.sp_max, units[q].sp + 1000);
                            pk.item_value_gained += units[q].sp - before;
                        }
                    }
                    tactics[picker].item_use+=imin(1000,(pk.item_value_gained-prior_value)/5);
                }
                it.active = false;
                it.timer = cfg.item_respawn;
                if (log) events.push_back({EV_ITEM, t, picker, it.kind, 0, 0});
            }
        }
        // 皇冠模式中心加速道具：开局45s初刷，拾取后30s再刷；刷新拾取者技能CD，本人6s/队友3s独立+50%加速且免疫减速
        if (cfg.crown && cfg.crown_boost_enabled) {
            Item& it = crown_boost;
            if (!it.active) {
                if (it.timer > 0) --it.timer;
                if (it.timer == 0) it.active = true;
            } else {
                int best_slots[6]{};
                int best_cnt = 0;
                i64 best_d2 = 0;
                for (int p = 0; p < 6; ++p) {
                    const Unit& u = units[p];
                    if (!u.alive) continue;
                    const i64 dx = u.x - it.x, dy = u.y - it.y;
                    const i64 d2 = dx * dx + dy * dy;
                    const i64 reach = u.radius + cfg.item_r - 100;
                    if (d2 <= reach * reach) {
                        if (best_cnt == 0 || d2 < best_d2) {
                            best_d2 = d2;
                            best_slots[0] = p;
                            best_cnt = 1;
                        } else if (d2 == best_d2) {
                            best_slots[best_cnt++] = p;
                        }
                    }
                }
                const int picker = best_cnt == 1 ? best_slots[0] : -1;
                if (picker >= 0) {
                    Unit& pk = units[picker];
                    boost_item_picks[pk.team]++;
                    // 刷新拾取者全部技能冷却
                    pk.cd_main = 0;
                    pk.cd_sub = 0;
                    pk.cd_gcd = 0;
                    pk.cd_skill = 0;
                    pk.cd_move = 0;
                    pk.cd_def = 0;
                    pk.double_fire_cd = 0;
                    pk.crown_main_cd = pk.crown_sub_cd = pk.crown_skill_cd = pk.crown_def_cd = false;
                    // 本人6秒(120刻)独立+50%加速并免疫减速
                    pk.boost_haste_t = imax(pk.boost_haste_t, 120);
                    clear_slow(pk);
                    // 存活队友3秒(60刻)独立+50%加速并免疫减速
                    for (int q = 0; q < 6; ++q) {
                        if (q != picker && units[q].team == pk.team && units[q].alive) {
                            units[q].boost_haste_t = imax(units[q].boost_haste_t, 60);
                            clear_slow(units[q]);
                        }
                    }
                    it.active = false;
                    it.timer = cfg.crown_boost_respawn;
                    ++units[picker].mode_extra;
                    if (log) events.push_back({EV_ITEM, t, picker, 2, 0, 0});
                }
            }
        }
    }

    void step_crown_and_sp() {
        for(auto& u:units)u.sp=imin(cfg.sp_max,u.sp+cfg.sp_regen_per_tick);
        if(crown_holder<0){
            i64 distance=std::numeric_limits<i64>::max();
            int best=-1;
            for(const auto& u:units){
                if(!u.alive||u.hp<=0||u.slot==crown_drop_guard||in_own_spawn(u))continue;
                const i64 dx=u.x-crown_x,dy=u.y-crown_y,d=dx*dx+dy*dy;
                const i64 reach=u.radius+500; // 5-grid Crown pick-up radius plus body contact.
                if(d>reach*reach)continue;
                if(d<distance){distance=d;best=u.slot;}
                else if(d==distance)best=-1; // An exact distance tie does not choose a seat.
            }
            if(best>=0){
                crown_holder=best;const int tm=units[best].team;
                const i64 pts=tm!=crown_last_team?cfg.crown_pickup_points:0;
                if(tm!=crown_last_team){++crown_pickups[tm];score[tm]+=pts;++units[best].mode_pickups;}
                crown_last_team=tm;
                if(log)events.push_back({EV_CROWN_PICK,t,best,tm,pts,score[tm]});
            }
        }
        if(crown_holder>=0){
            const auto& u=units[crown_holder];const int tm=u.team;
            crown_x=u.x;crown_y=u.y;
            const i64 prev=crown_hold[tm]++;
            ++units[crown_holder].mode_hold_t;
            for(int q=0;q<6;++q){
                if(q==crown_holder||units[q].team!=tm||!units[q].alive||units[q].hp<=0)continue;
                const i64 dx=units[q].x-u.x,dy=units[q].y-u.y;
                if(dx*dx+dy*dy<=24000LL*24000LL) ++units[q].mode_escort_t;
            }
            score[tm]+=(crown_hold[tm]*cfg.crown_hold_per_second)/20-(prev*cfg.crown_hold_per_second)/20;
        }
    }
    int crown_winner() const {
        auto key=[&](int i){return std::make_tuple(score[i],crown_hold[i]);};
        int best=0;for(int i=1;i<3;++i)if(key(i)>key(best))best=i;
        for(int i=0;i<3;++i)if(i!=best&&key(i)==key(best))return -1;
        return best;
    }
    std::array<int,3> crown_ranks() const {
        auto key=[&](int i){return std::make_tuple(score[i],crown_hold[i]);};
        std::array<int,3> rk{1,1,1};
        for(int i=0;i<3;++i)for(int j=0;j<3;++j)if(key(j)>key(i))++rk[i];
        return rk;
    }
    static int payload_match_winner(i64 best0,i64 fin0,i64 def_score0,i64 best1,i64 fin1,i64 def_score1) {
        if(best0!=best1)return best0>best1?0:1;
        if(best0>=1600){
            if(fin0!=fin1)return fin0<fin1?0:1;
            return -1;
        }
        if(def_score0!=def_score1)return def_score0>def_score1?0:1;
        return -1;
    }

    void step_zone_and_sp() {
        int cnt[2] = {0, 0};
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            u.sp = imin(cfg.sp_max, u.sp + cfg.sp_regen_per_tick);
            if(cfg.payload.enabled) {u.zone_stay_t=0; continue;}
            if (!u.alive) {
                u.zone_stay_t = 0;
                continue;
            }
            if (in_zone(u)) {
                cnt[u.team]++;
                ++u.zone_hold_t;  // Each occupant contributes to the net capture rate, including ties.
                u.zone_stay_t++;
                if (u.zone_stay_t >= 120) {
                    u.zone_stay_t -= 120;
                    u.bounty = imin(15, u.bounty + 1);
                }
            } else {
                u.zone_stay_t = 0;
            }
        }
        const int diff = cnt[0] - cnt[1];
        if (diff != 0) {
            const int win_t = diff > 0 ? 0 : 1;
            const int n = diff > 0 ? diff : -diff;
            // 净多 1/2/3 人：1.5s(30刻) / 1.0s(20刻) / 0.8s(16刻) 1 分；LCM(30,20,16)=240
            const i64 rate = (n == 1) ? 8 : (n == 2 ? 12 : 15);
            zone_owner = win_t;
            zone_prog += (win_t == 0 ? rate : -rate);
            if (zone_prog >= 240) {
                score[0] += 1;
                zone_score[0] += 1;
                zone_prog -= 240;
                if (log) events.push_back({EV_SCORE, t, 0, score[0], 0, 0});
            } else if (zone_prog <= -240) {
                score[1] += 1;
                zone_score[1] += 1;
                zone_prog += 240;
                if (log) events.push_back({EV_SCORE, t, 1, score[1], 0, 0});
            }
        } else {
            zone_owner = -1;
        }
    }

    // ------------------------------------------------------------------ 摘要与地图 JSON

    std::string map_json() const {
        std::string s = "{\"hex_r\":" + std::to_string(cfg.hex_r) + ",\"hex_h\":" + std::to_string(cfg.hex_h) +
                        ",\"spawn_r\":" + std::to_string(cfg.spawn_r) + ",\"zone\":{\"x\":" + std::to_string(cfg.zone_x) +
                        ",\"y\":" + std::to_string(cfg.zone_y) + ",\"r\":" + std::to_string(cfg.zone_r) +
                        "},\"items\":[{\"kind\":0,\"x\":" + std::to_string(cfg.hp_item_x) + ",\"y\":" +
                        std::to_string(cfg.hp_item_y) + ",\"r\":" + std::to_string(cfg.item_r) +
                        "},{\"kind\":1,\"x\":" + std::to_string(cfg.sp_item_x) + ",\"y\":" +
                        std::to_string(cfg.sp_item_y) + ",\"r\":" + std::to_string(cfg.item_r) + "}],\"walls\":[";
        for (size_t i = 0; i < cfg.walls.size(); ++i) {
            const Rect& w = cfg.walls[i];
            if (i) s += ',';
            s += "[" + std::to_string(w.x0) + "," + std::to_string(w.y0) + "," + std::to_string(w.x1) + "," +
                 std::to_string(w.y1) + "]";
        }
        s += "],\"waters\":[";
        for (size_t i = 0; i < cfg.waters.size(); ++i) {
            const Rect& w = cfg.waters[i];
            if (i) s += ',';
            s += "[" + std::to_string(w.x0) + "," + std::to_string(w.y0) + "," + std::to_string(w.x1) + "," +
                 std::to_string(w.y1) + "]";
        }
        s += "]}";
        return s;
    }

    std::string state_repr() const {
        std::string o = std::to_string(t) + "|" + std::to_string(score[0]) + "," + std::to_string(score[1]) + "|" +
                        std::to_string(zone_prog);
        for (const Unit& u : units) {
            o += "|" + std::to_string(u.x) + "," + std::to_string(u.y) + "," + std::to_string(u.dir) + "," +
                 std::to_string(u.hp) + "," + std::to_string(u.shield) + "," + std::to_string(u.sp) + "," +
                 std::to_string(u.alive ? 1 : 0);
        }
        return o;
    }

    std::string digest() const;
};

namespace detail {
inline std::string sha1_hex(const std::string& msg) {
    uint32_t h[5] = {0x67452301u, 0xEFCDAB89u, 0x98BADCFEu, 0x10325476u, 0xC3D2E1F0u};
    std::string m = msg;
    const u64 bits = u64(msg.size()) * 8;
    m += char(0x80);
    while (m.size() % 64 != 56) m += char(0);
    for (int i = 7; i >= 0; --i) m += char((bits >> (8 * i)) & 0xFF);
    auto rol = [](uint32_t x, int k) { return (x << k) | (x >> (32 - k)); };
    for (size_t off = 0; off < m.size(); off += 64) {
        uint32_t w[80];
        for (int i = 0; i < 16; ++i)
            w[i] = (uint32_t(uint8_t(m[off + 4 * i])) << 24) | (uint32_t(uint8_t(m[off + 4 * i + 1])) << 16) |
                   (uint32_t(uint8_t(m[off + 4 * i + 2])) << 8) | uint32_t(uint8_t(m[off + 4 * i + 3]));
        for (int i = 16; i < 80; ++i) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
        for (int i = 0; i < 80; ++i) {
            uint32_t f, k;
            if (i < 20) f = (b & c) | (~b & d), k = 0x5A827999u;
            else if (i < 40) f = b ^ c ^ d, k = 0x6ED9EBA1u;
            else if (i < 60) f = (b & c) | (b & d) | (c & d), k = 0x8F1BBCDCu;
            else f = b ^ c ^ d, k = 0xCA62C1D6u;
            const uint32_t tmp = rol(a, 5) + f + e + k + w[i];
            e = d;
            d = c;
            c = rol(b, 30);
            b = a;
            a = tmp;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
    }
    char buf[41];
    for (int i = 0; i < 5; ++i) std::snprintf(buf + 8 * i, 9, "%08x", unsigned(h[i]));
    return std::string(buf, 40);
}
}  // namespace detail

inline std::string Game::digest() const { return detail::sha1_hex(state_repr()).substr(0, 16); }

// ------------------------------------------------------------------ 文本协议编解码

struct SeriesHistory {
    i64 round_idx = 0;                 // 0 = 系列赛首局或独立单局
    bool has_prev = false;             // 是否有上一小局
    i64 prev_score[3] = {-1, -1, -1};  // 上一小局 [当前A队分, 当前B队分, 当前C队分(仅Crown)]
    std::array<Loadout, 6> prev_los{}; // 上一小局 6 人最终配装（按当前小局绝对槽位 0..5 对齐）
};

inline SeriesHistory series_history_for_round(const SeriesHistory& previous, i64 round_idx, bool sides_changed) {
    SeriesHistory history = previous;
    history.round_idx = round_idx;
    if (history.has_prev && sides_changed) {
        std::swap(history.prev_score[0], history.prev_score[1]);
        for (int p = 0; p < 3; ++p) std::swap(history.prev_los[p], history.prev_los[p + 3]);
    }
    return history;
}

inline SeriesHistory series_history_for_crown_round(const SeriesHistory& previous, i64 round_idx, int shift_teams) {
    SeriesHistory history = previous;
    history.round_idx = round_idx;
    const int s = ((shift_teams % 3) + 3) % 3;
    if (history.has_prev && s != 0) {
        i64 ns[3]{};
        std::array<Loadout, 6> nlos{};
        for (int tm = 0; tm < 3; ++tm) {
            ns[tm] = previous.prev_score[(tm - s + 3) % 3];
        }
        for (int p = 0; p < 6; ++p) {
            nlos[size_t(p)] = previous.prev_los[size_t((p - 2 * s + 6) % 6)];
        }
        for (int tm = 0; tm < 3; ++tm) history.prev_score[tm] = ns[tm];
        history.prev_los = nlos;
    }
    return history;
}

inline std::array<int, 6> viewer_slot_order(int slot) {
    const int my_team = (slot < 3) ? 0 : 1;
    std::array<int, 6> order{};
    order[0] = slot;
    int k = 1;
    for (int p = 0; p < 6; ++p)
        if (p != slot && (p < 3 ? 0 : 1) == my_team) order[k++] = p;
    for (int p = 0; p < 6; ++p)
        if ((p < 3 ? 0 : 1) != my_team) order[k++] = p;
    return order;
}

inline std::string protocol_header(const Config& c, int team_idx, int slot_in_team, i64 step_ms, i64 first_ms,
                                   const SeriesHistory& hist = SeriesHistory{}) {
    char b[1024];
    int n = std::snprintf(
        b, sizeof b,
        "HEXARENA3V3 2\n%lld %lld %lld %lld %lld %lld %lld %lld %lld %lld\n"
        "%d %d %lld %lld\n%zu %zu\n",
        c.steps, c.hex_r, c.hex_h, c.spawn_r, c.zone_x, c.zone_y, c.zone_r,
        c.hp_item_x, c.sp_item_x, c.item_r,
        team_idx, slot_in_team, step_ms, first_ms, c.walls.size(), c.waters.size());
    std::string out(b, size_t(n));
    for (const Rect& r : c.walls) {
        char rb[128];
        int rn = std::snprintf(rb, sizeof rb, "%lld %lld %lld %lld\n", r.x0, r.y0, r.x1, r.y1);
        out.append(rb, size_t(rn));
    }
    for (const Rect& r : c.waters) {
        char rb[128];
        int rn = std::snprintf(rb, sizeof rb, "%lld %lld %lld %lld\n", r.x0, r.y0, r.x1, r.y1);
        out.append(rb, size_t(rn));
    }
    // 固定 7 行系列赛历史块：ROUND_IDX PREV_MY_SCORE PREV_OPP_SCORE + 6 行上一局最终配装（按视角顺序 0..5）
    char hb[128];
    const i64 my_prev = hist.has_prev ? hist.prev_score[team_idx] : -1;
    const i64 op_prev = hist.has_prev ? hist.prev_score[1 - team_idx] : -1;
    int hn = std::snprintf(hb, sizeof hb, "%lld %lld %lld\n", hist.round_idx, my_prev, op_prev);
    out.append(hb, size_t(hn));
    const std::array<int, 6> order = viewer_slot_order(team_idx * 3 + slot_in_team);
    for (int i = 0; i < 6; ++i) {
        if (!hist.has_prev) {
            out += "-1 -1 -1 -1 -1 -1\n";
        } else {
            const Loadout& lo = hist.prev_los[size_t(order[size_t(i)])];
            char lb[64];
            int ln = std::snprintf(lb, sizeof lb, "%d %d %d %d %d %d\n",
                                   lo.body, lo.main_w, lo.sub_w, lo.move_s, lo.def_s, lo.ult_s);
            out.append(lb, size_t(ln));
        }
    }
    return out;
}

inline Loadout parse_loadout(const std::string& line) {
    Loadout lo;
    i64 v[6];
    int k = 0;
    size_t i = 0, n = line.size();
    auto space = [](char ch) { return ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n'; };
    while (true) {
        while (i < n && space(line[i])) ++i;
        if (i >= n) break;
        if (k == 6) { lo.ok = false; return lo; }
        bool neg = false;
        if (line[i] == '+' || line[i] == '-') neg = line[i] == '-', ++i;
        if (i >= n || line[i] < '0' || line[i] > '9') { lo.ok = false; return lo; }
        i64 x = 0;
        while (i < n && line[i] >= '0' && line[i] <= '9') {
            x = x * 10 + (line[i] - '0');
            if (x > 100) { lo.ok = false; return lo; }
            ++i;
        }
        if (i < n && !space(line[i])) { lo.ok = false; return lo; }
        v[k++] = neg ? -x : x;
    }
    if (k != 6) { lo.ok = false; return lo; }
    lo.body = int(v[0]);
    lo.main_w = int(v[1]);
    lo.sub_w = int(v[2]);
    lo.move_s = int(v[3]);
    lo.def_s = int(v[4]);
    lo.ult_s = int(v[5]);
    if (lo.body < 0 || lo.body > 2 || lo.main_w < 0 || lo.main_w > 3 || lo.sub_w < 0 || lo.sub_w > 3 ||
        lo.move_s < 0 || lo.move_s > 2 || lo.def_s < 0 || lo.def_s > 2 || lo.ult_s < 0 || lo.ult_s > 3) {
        lo.ok = false;
    }
    return lo;
}

inline std::string protocol_loadouts_arr(const std::array<Loadout, 6>& los, int slot) {
    const std::array<int, 6> order = viewer_slot_order(slot);
    std::string out;
    for (int i = 0; i < 6; ++i) {
        const Loadout& lo = los[size_t(order[size_t(i)])];
        char b[64];
        int n = std::snprintf(b, sizeof b, "%d %d %d %d %d %d\n", lo.body, lo.main_w, lo.sub_w, lo.move_s, lo.def_s, lo.ult_s);
        out.append(b, size_t(n));
    }
    return out;
}

inline std::string protocol_loadouts(const Game& g, int slot) {
    std::array<Loadout, 6> los{};
    for (int p = 0; p < 6; ++p) los[size_t(p)] = g.units[size_t(p)].lo;
    return protocol_loadouts_arr(los, slot);
}

inline bool parse_draft_msg(const std::string& line, i64& msg_out) {
    msg_out = 0;
    size_t i = 0, n = line.size();
    auto space = [](char ch) { return ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n'; };
    while (i < n && space(line[i])) ++i;
    if (i >= n) return false;
    bool neg = false;
    if (line[i] == '+' || line[i] == '-') neg = (line[i] == '-'), ++i;
    if (i >= n || line[i] < '0' || line[i] > '9') return false;
    i64 x = 0;
    while (i < n && line[i] >= '0' && line[i] <= '9') {
        x = x * 10 + (line[i] - '0');
        if (x > 255) return false;
        ++i;
    }
    while (i < n && space(line[i])) ++i;
    if (i < n) return false;
    if (neg) return false;
    msg_out = x;
    return true;
}

inline std::string protocol_draft_msgs(const std::array<i64, 6>& msgs, int slot) {
    const std::array<int, 6> order = viewer_slot_order(slot);
    char b[64];
    int n = std::snprintf(b, sizeof b, "%lld %lld %lld\n",
                          msgs[size_t(order[0])], msgs[size_t(order[1])], msgs[size_t(order[2])]);
    return std::string(b, size_t(n));
}

struct DraftResult {
    std::array<Loadout, 6> final_los{};
    std::array<int, 2> swapped_slot{-1, -1};
    std::array<int, 2> candidate_count{0, 0};
    std::array<std::array<int, 3>, 2> candidates{{{-1, -1, -1}, {-1, -1, -1}}};
    std::array<const char*, 2> adjudication{"none", "none"};
};

inline DraftResult resolve_draft_swaps(u64 seed,
                                       const std::array<Loadout, 6>& init_los,
                                       const std::array<Loadout, 6>& req_los) {
    DraftResult res;
    res.final_los = init_los;
    for (int tm = 0; tm < 2; ++tm) {
        auto& cands = res.candidates[tm];
        int nc = 0;
        for (int p = tm * 3; p < tm * 3 + 3; ++p) {
            if (req_los[size_t(p)].ok && req_los[size_t(p)] != init_los[size_t(p)]) {
                cands[size_t(nc++)] = p;
            }
        }
        res.candidate_count[size_t(tm)] = nc;
        if (nc == 1) {
            res.adjudication[tm] = "single";
            const int pick = cands[0];
            res.final_los[size_t(pick)] = req_los[size_t(pick)];
            res.swapped_slot[size_t(tm)] = pick;
        } else if (nc >= 2) {
            res.adjudication[tm] = "random_roll";
            SplitMix64 drng(seed ^ (tm == 0 ? 0x5357415041303031ULL : 0x5357415042303032ULL));
            const int pick = cands[size_t(drng.range(0, nc - 1))];
            res.final_los[size_t(pick)] = req_los[size_t(pick)];
            res.swapped_slot[size_t(tm)] = pick;
        }
    }
    return res;
}

inline std::string protocol_step(const Obs& o) {
    char b[256];
    int n = std::snprintf(b, sizeof b, "%lld %lld %lld %lld %d %lld %d %lld %d %lld %zu\n",
                          o.t, o.left, o.my_score, o.opp_score, o.zone_owner, o.zone_prog,
                          o.hp_item_on, o.hp_item_timer, o.sp_item_on, o.sp_item_timer, o.projs.size());
    std::string out(b, size_t(n));
    for (int i = 0; i < 6; ++i) {
        const UnitObs& u = o.units[i];
        char ub[512];
        int un = std::snprintf(
            ub, sizeof ub,
            "%d %d %d %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %d %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld %lld\n",
            u.vis_slot, u.team, u.visible, i64(u.alive), u.x, u.y, u.dir, u.hp, u.max_hp, u.shield, u.sp,
            u.stun_t, u.windup_t, u.windup_kind, u.recovery_t, u.dash_t, u.laser_t, u.deflect_t, u.invuln_t, u.unstop_t, u.stealth_t,
            u.respawn_t, u.bless_t, u.cd_main, u.cd_sub, u.cd_gcd, u.cd_skill, u.cd_move, u.cd_def);
        // 附带 bounty、msg、deflect_dir、windup_arg0、windup_arg1 及 15 个扩展冷却/状态字段在同一行末尾（共 49 字段）
        out.append(ub, size_t(un - 1));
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
    for (const ProjObs& pr : o.projs) {
        char pb[160];
        int pn = std::snprintf(pb, sizeof pb, "%d %d %lld %lld %lld %lld %lld %d\n",
                               pr.kind, pr.team, pr.x, pr.y, pr.vx, pr.vy, pr.radius, pr.target_slot);
        out.append(pb, size_t(pn));
    }
    return out;
}

inline Action parse_action(const std::string& line) {
    Action a;
    i64 v[5];
    int k = 0;
    size_t i = 0, n = line.size();
    auto space = [](char ch) { return ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n'; };
    while (true) {
        while (i < n && space(line[i])) ++i;
        if (i >= n) break;
        if (k == 5) { a.ok = false; return a; }
        bool neg = false;
        if (line[i] == '+' || line[i] == '-') neg = line[i] == '-', ++i;
        if (i >= n || line[i] < '0' || line[i] > '9') { a.ok = false; return a; }
        i64 x = 0;
        while (i < n && line[i] >= '0' && line[i] <= '9') {
            x = x * 10 + (line[i] - '0');
            if (x > ACTION_ABS_MAX) { a.ok = false; return a; }
            ++i;
        }
        if (i < n && !space(line[i])) { a.ok = false; return a; }
        v[k++] = neg ? -x : x;
    }
    if (k != 5) { a.ok = false; return a; }
    a.kind = v[0];
    a.arg0 = v[1];
    a.arg1 = v[2];
    a.arg2 = v[3];
    a.msg = v[4];
    return a;
}

}  // namespace hexarena

#include "turret.inc"
