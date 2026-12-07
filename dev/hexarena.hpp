// hexarena.hpp —— 3v3 AI 程序对抗竞技场 规则引擎（唯一权威实现）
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
// 视角约定（与 soccer.hpp 统一）：
//   世界坐标中心为 (0, 0)，Team A (0..2) 出生在下方 y = -86600，Team B (3..5) 出生在上方 y = +86600。
//   地图与障碍物关于 y = 0 严格镜像对称。
//   Team A 视角 = 世界坐标；Team B 视角 = y 取反，dir_mdeg = (360000 - dir) % 360000。
//   observe(slot) 中 0 号总是自己，1..2 号为队友，3..5 号为对手。
//
// 注意：本文件刻意不使用 min / max / near / far / small / IN / OUT 等会与 <windows.h> 宏冲突的标识符。

#pragma once

#include <algorithm>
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

constexpr const char* ENGINE_VERSION = "hexarena3v3-v2";
constexpr i64 GRID = 100;             // 1 格 = 100 毫格
constexpr i64 UNIT = 100;             // 1 HP / 1 SP = 100 厘单位
constexpr i64 DEG = 1000;             // 1 度 = 1000 毫度
constexpr i64 MDEG_FULL = 360000;
constexpr i64 TRIG_SCALE = 10000;     // sin/cos 定点放大倍数
constexpr i64 ACTION_ABS_MAX = 1000000000LL;
constexpr int INPUT_DELAY = 3;        // 固定 3 刻输入延迟
constexpr i64 ENERGY_BOLT_DAMAGE = 10 * UNIT;
constexpr i64 ENERGY_BOLT_RADIUS = 5 * GRID;
constexpr i64 ENERGY_BOLT_PRIMARY_CD = 18;
constexpr i64 ENERGY_BOLT_OVERLOAD_CD = 10;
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
    ACT_ULT = 7          // 大招 / 激光转向：激光转向 arg0=目标 dir_mdeg；死亡宣告/鬼魅 arg0=敌方视角槽位 3..5；祝福 arg0=友方视角槽位 0..2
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

struct Config {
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

    // 冷却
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
    i64 spawn_haste_t = 0;
    i64 haste_t = 0;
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
    i64 double_fire_cd = 0;    // 第一枪发出后倒计时 6 刻（0.3 秒；第 4..6 刻支持 arg1==1 提前发射第二枪）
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

    i64 growth_t = 0;
    i64 last_body_dmg_t = -1000;
    i64 last_combat_action_t = -1000;

    // 激光发射中
    i64 laser_t = 0;
    i64 laser_dir = 0;

    // 鬼魅一击增益
    i64 phantom_t = 0;
    int phantom_target = -1;

    // 击杀与助攻追踪（5秒 = 100刻内造成伤害或控制）
    int last_attacker = -1;
    i64 last_attack_t = -1000;
    std::array<i64, 6> last_contrib_t{-10000, -10000, -10000, -10000, -10000, -10000};

    // 通信与输入延迟队列
    i64 msg = 0;
    struct DelayedAction {
        Action action;
        i64 submit_tick = -1;
    };
    std::array<DelayedAction, INPUT_DELAY> delay_q{};
    int delay_head = 0;
};

struct Projectile {
    int id = 0;
    int owner = 0;
    int team = 0;
    int kind = 0;  // 0=能量弹, 1=狙击弹, 2=穿透狙击(双重第二枪), 3=死亡宣告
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
    i64 grievous_t = 0;         // 狙击弹命中重伤时长（36..60 刻，双重二枪固定 60 刻）
    std::array<bool, 6> hit_unit{};
    std::array<bool, 6> hit_deflect{};
    unsigned near_units = 0, contacted_units = 0, evaded_units = 0;
    bool from_windup = false;
    bool successful_hit = false;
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
    EV_SHOT = 14,     // a=caster, b=kind(0/1/2), c=dir, d=is_main(1/0)
    EV_WINDUP = 15,   // a=caster, b=windup_kind, c=arg0, d=arg1
    EV_CRIT = 16,     // a=attacker, b=victim, c=actual_dealt, d=0
    EV_DAMAGE = 17,   // a=attacker, b=victim, c=HP + shield lost, d=HP after damage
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
                blocked_walk[iy][ix] = blk_walk;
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

    i64 find_next_dir(const Config& cfg, i64 sx, i64 sy, i64 tx, i64 ty, i64 rad, bool avoid_water = false) const {
        if (!segment_hits_obstacle(cfg, sx, sy, tx, ty, rad, avoid_water)) {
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
    i64 score[2] = {0, 0};
    i64 kill_score[2] = {0, 0};
    i64 zone_score[2] = {0, 0};
    i64 hp_item_picks[2] = {0, 0};
    i64 sp_item_picks[2] = {0, 0};
    i64 zone_prog = 0;       // 正=A 队进度，负=B 队进度，满 ±60 得分
    int zone_owner = -1;     // -1/0/1
    int next_id = 1;

    std::array<Unit, 6> units{};
    std::array<bool, 6> no_input_delay{};
    std::vector<Projectile> projs;
    std::vector<Trap> traps;
    Item items[2];
    std::vector<Event> events;
    std::vector<CmdTrace> cmd_traces;
    std::unordered_map<int, CmdTrace> pending_entity_cmds;  // Replay-only flight/trap provenance, keyed by entity ID.
    NavGrid nav;

    explicit Game(const Config& c = Config(), u64 sd = 1, bool lg = false)
        : cfg(c), seed(sd), rng(sd), log(lg) {
        cfg.zone_x += rng.range(-1500, 1500);
        nav.build(cfg);
        items[0] = {0, cfg.hp_item_x, cfg.hp_item_y, false, cfg.hp_item_first};
        items[1] = {1, cfg.sp_item_x, cfg.sp_item_y, false, cfg.sp_item_first};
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
            u.team = p < 3 ? 0 : 1;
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
        }
    }

    static bool in_rect(i64 x, i64 y, const Rect& r, i64 pad) {
        return x >= r.x0 - pad && x <= r.x1 + pad && y >= r.y0 - pad && y <= r.y1 + pad;
    }

    bool in_own_spawn(const Unit& u) const {
        const i64 sy = u.team == 0 ? -cfg.hex_h : cfg.hex_h;
        const i64 dx = u.x, dy = u.y - sy;
        return dx * dx + dy * dy <= cfg.spawn_r * cfg.spawn_r;
    }

    bool point_legal_for_unit(i64 x, i64 y, i64 rad, bool allow_water) const {
        if (!NavGrid::inside_hex(cfg, x, y, rad)) return false;
        for (const Rect& w : cfg.walls) {
            if (in_rect(x, y, w, rad - 1)) return false;
        }
        if (!allow_water) {
            for (const Rect& wt : cfg.waters) {
                if (in_rect(x, y, wt, rad - 1)) return false;
            }
        }
        return true;
    }

    bool in_any_water(i64 x, i64 y, i64 rad) const {
        for (const Rect& wt : cfg.waters) {
            if (in_rect(x, y, wt, rad - 1)) return true;
        }
        return false;
    }

    void step_dash_move(Unit& u) const {
        const i64 prev_x = u.x, prev_y = u.y;
        u.dash_prev_x = prev_x;
        u.dash_prev_y = prev_y;
        u.dash_step_tick = t;
        u.x += u.dash_dx;
        u.y += u.dash_dy;
        clamp_to_arena(u, true);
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
            u.slow_t = 0;
            u.slow_pct = 0;
            if (in_any_water(u.x, u.y, u.radius)) {
                Unit best_u = u;
                clamp_to_arena(best_u, false);
                i64 best_d2 = (best_u.x - u.x) * (best_u.x - u.x) + (best_u.y - u.y) * (best_u.y - u.y);
                for (const Rect& wt : cfg.waters) {
                    if (!in_rect(u.x, u.y, wt, u.radius - 1)) continue;
                    const i64 cands[4][2] = {
                        {wt.x0 - u.radius, u.y},
                        {wt.x1 + u.radius, u.y},
                        {u.x, wt.y0 - u.radius},
                        {u.x, wt.y1 + u.radius},
                    };
                    for (int k = 0; k < 4; ++k) {
                        Unit cu = u;
                        cu.x = cands[k][0];
                        cu.y = cands[k][1];
                        clamp_to_arena(cu, false);
                        if (in_any_water(cu.x, cu.y, u.radius)) continue;
                        const i64 cd2 = (cu.x - u.x) * (cu.x - u.x) + (cu.y - u.y) * (cu.y - u.y);
                        if (cd2 < best_d2) {
                            best_d2 = cd2;
                            best_u = cu;
                        }
                    }
                }
                const i64 edx = u.x - u.dash_water_entry_x;
                const i64 edy = u.y - u.dash_water_entry_y;
                const i64 d_entry2 = edx * edx + edy * edy;
                if (u.dash_in_water && d_entry2 <= 16 * best_d2) {
                    u.x = u.dash_water_entry_x;
                    u.y = u.dash_water_entry_y;
                } else {
                    u.x = best_u.x;
                    u.y = best_u.y;
                }
                clamp_to_arena(u, false);
            }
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
        o.t = t;
        o.left = cfg.steps - t;
        o.my_score = score[my_team];
        o.opp_score = score[1 - my_team];
        o.zone_owner = zone_owner < 0 ? -1 : (zone_owner == my_team ? 0 : 1);
        o.zone_prog = my_team == 0 ? zone_prog : -zone_prog;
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
        int abs_to_vis[6]{};
        for (int i = 0; i < 6; ++i) abs_to_vis[order[i]] = i;

        for (int i = 0; i < 6; ++i) {
            const Unit& u = units[order[i]];
            UnitObs& uo = o.units[i];
            uo.vis_slot = i;
            uo.team = u.team == my_team ? 0 : 1;
            uo.body = u.lo.body;
            uo.main_w = u.lo.main_w;
            uo.sub_w = u.lo.sub_w;
            uo.move_s = u.lo.move_s;
            uo.def_s = u.lo.def_s;
            uo.ult_s = u.lo.ult_s;
            uo.alive = u.alive ? 1 : 0;
            const bool hidden = (u.team != my_team && u.stealth_t > 0 && u.alive);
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
                uo.y = my_team == 0 ? u.y : -u.y;
                uo.dir = my_team == 0 ? u.dir : mirror_mdeg(u.dir);
                uo.hp = u.hp;
                uo.max_hp = u.max_hp;
                uo.shield = u.shield;
                uo.sp = u.sp;
                uo.stun_t = u.stun_t;
                uo.windup_t = u.windup_t;
                uo.windup_kind = u.windup_kind;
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
                if (i == 0) {
                    uo.slow_t = u.slow_t;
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
                uo.deflect_dir = (u.deflect_t > 0) ? (my_team == 0 ? u.deflect_dir : mirror_mdeg(u.deflect_dir)) : 0;
                if (u.windup_t > 0) {
                    if (u.windup_kind == 5) {
                        uo.windup_arg0 = u.windup_arg0;
                        uo.windup_arg1 = my_team == 0 ? u.windup_arg1 : -u.windup_arg1;
                    } else if (u.windup_kind == 7 || u.windup_kind == 8) {
                        uo.windup_arg0 = (u.windup_arg0 >= 0 && u.windup_arg0 < 6) ? abs_to_vis[u.windup_arg0] : -1;
                        uo.windup_arg1 = 0;
                    } else {
                        uo.windup_arg0 = my_team == 0 ? u.windup_arg0 : mirror_mdeg(u.windup_arg0);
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
            po.team = pr.team == my_team ? 0 : 1;
            po.x = pr.x;
            po.y = my_team == 0 ? pr.y : -pr.y;
            po.vx = pr.vx;
            po.vy = my_team == 0 ? pr.vy : -pr.vy;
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
        const int my_team = units[slot].team;
        if (my_team == 1) {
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

    void step(const Action raw_acts[6]) {
        if (over) return;

        // 1. 延迟队列推送与取出、基础倒计时更新
        Action exec_acts[6];
        i64 submit_ticks[6];
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            Action w = to_world_action(p, raw_acts[p]);
            u.msg = w.msg;  // 消息本刻即可见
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
            if (u.spawn_haste_t > 0) --u.spawn_haste_t;
            if (u.haste_t > 0) --u.haste_t;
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
                }
            }
            if (u.overload_t > 0) --u.overload_t;
            if (u.double_ready_t > 0) --u.double_ready_t;
            if (u.empower_blade_t > 0) --u.empower_blade_t;
            if (u.grievous_t > 0 && --u.grievous_t == 0) u.grievous_src_slot = -1;
            if (u.phantom_t > 0) {
                if (u.phantom_target < 0 || !units[u.phantom_target].alive) u.phantom_t = 0;
                else --u.phantom_t;
            }
        }

        // 2. 延迟展开 & 前摇完成 & 动作执行 & 移动
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            const Action& act = exec_acts[p];
            if (!u.alive) {
                if (log) reject_cmd(u, act, submit_ticks[p], "dead");
                continue;
            }

            const bool in_stun = u.stun_t > 0;
            const bool in_rec = u.recovery_t > 0;
            if (u.stun_t > 0) --u.stun_t;
            if (u.recovery_t > 0) --u.recovery_t;

            // 偏转力场前摇展开与朝向同步（始终覆盖正面 150°）
            if (u.deflect_delay_t > 0) {
                --u.deflect_delay_t;
                if (u.deflect_delay_t == 0) {
                    if (log) emit_cmd(u.deflect_cmd);
                    u.deflect_t = 12;
                    u.deflect_dir = u.dir;
                    u.deflect_blocked = false;
                }
            } else if (u.deflect_t > 0) {
                --u.deflect_t;
                u.deflect_dir = u.dir;
                if (u.deflect_t == 0 && u.deflect_blocked) {
                    u.cd_def = imax(0, u.cd_def - 80);
                    u.deflect_blocked = false;
                }
            }
            // 应急护盾信标展开
            if (u.shield_pending_t > 0) {
                --u.shield_pending_t;
                if (u.shield_pending_t == 0 && u.shield_pending_target >= 0) {
                    Unit& tg = units[u.shield_pending_target];
                    if (tg.alive) {
                        tg.shield = imax(tg.shield, 3500);
                        tg.shield_t = 58;
                        tg.shield_owner = u.slot;
                        if (log) emit_cmd(u.shield_cmd);
                    } else {
                        ++u.skill_whiffs;
                        if (log) emit_cmd(u.shield_cmd, CMD_WHIFFED, "target_dead");
                    }
                }
            }
            // 激光延续
            if (u.laser_t > 0) {
                u.last_combat_action_t = t;
                --u.laser_t;
                if (u.laser_t == 0) finish_laser(u);
                if (exec_acts[p].kind == ACT_ULT) {
                    const i64 diff = angle_diff_mdeg(u.laser_dir, exec_acts[p].arg0);
                    const i64 step_ang = iclamp(diff, -200, 200);
                    u.laser_dir = norm_mdeg(u.laser_dir + step_ang);
                    u.dir = u.laser_dir;
                }
            }
            // 冲刺步进
            if (u.dash_t > 0) {
                step_dash_move(u);
                if (log) reject_cmd(u, act, submit_ticks[p], "in_dash");
                continue;
            }
            // 前摇倒计时完成触发（狙击前摇每刻最多转向 20°、第 8..16 刻支持 arg1==1 提前击发或取消返还 40% CD，刀前摇每刻最多转向 60°）
            if (u.windup_t > 0) {
                if (u.windup_kind == 3 || u.windup_kind == 4) {
                    const i64 expect_act = (u.windup_kind == 3) ? ACT_PRIMARY : ACT_SECONDARY;
                    if (exec_acts[p].kind == expect_act) {
                        const i64 diff = angle_diff_mdeg(u.windup_arg0, norm_mdeg(exec_acts[p].arg0));
                        u.windup_arg0 = norm_mdeg(u.windup_arg0 + iclamp(diff, -20000, 20000));
                        u.dir = u.windup_arg0;
                        --u.windup_t;
                        const i64 c = 16 - u.windup_t;
                        if (u.windup_t == 0 || (c >= 8 && exec_acts[p].arg1 == 1)) finish_windup(u);
                        continue;
                    } else if (exec_acts[p].kind == ACT_NONE) {
                        --u.windup_t;
                        if (u.windup_t == 0) finish_windup(u);
                        continue;
                    } else {
                        if (u.windup_kind == 3) u.cd_main = imax(0LL, u.cd_main - 20);
                        else u.cd_sub = imax(0LL, u.cd_sub - 40);
                        cancel_windup(u, act.kind == ACT_MOVE || act.kind == ACT_MOVE_SKILL ? "cancel_by_move" : "cancel_by_action");
                    }
                } else {
                    if (u.windup_kind == 1 || u.windup_kind == 2) {
                        const i64 expect_act = (u.windup_kind == 1) ? ACT_PRIMARY : ACT_SECONDARY;
                        if (exec_acts[p].kind == expect_act) {
                            const i64 diff = angle_diff_mdeg(u.windup_arg0, norm_mdeg(exec_acts[p].arg0));
                            u.windup_arg0 = norm_mdeg(u.windup_arg0 + iclamp(diff, -60000, 60000));
                            u.dir = u.windup_arg0;
                        } else if (log) {
                            reject_cmd(u, act, submit_ticks[p], "in_windup");
                        }
                    } else if (log) {
                        reject_cmd(u, act, submit_ticks[p], "in_windup");
                    }
                    --u.windup_t;
                    if (u.windup_t == 0) {
                        finish_windup(u);
                    }
                    continue;
                }
            }

            // 双重射击第二枪窗口状态机（继承第一枪方向，每刻最多转向 20°；第 4..6 刻支持 arg1==1 提前发射）
            bool double_consumed = false;
            if (u.double_fire_cd > 0) {
                if (in_stun || u.laser_t > 0) {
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
                        u.double_aim_dir = norm_mdeg(u.double_aim_dir + iclamp(diff, -20000, 20000));
                        u.dir = u.double_aim_dir;
                        double_consumed = true;
                        if (rem <= 2 && exec_acts[p].arg1 == 1) {
                            u.double_fire_cd = 0;
                        }
                    } else if (!in_rec && exec_acts[p].kind != ACT_NONE) {
                        // 后摇后执行其他非空操作：立即取消第二枪并正常执行该操作，不进入第二枪后摇
                        u.double_fire_cd = 0;
                        u.double_armed = false;
                        if (log) emit_cmd(u.double_cmd, CMD_CANCELED, act.kind == ACT_MOVE || act.kind == ACT_MOVE_SKILL ? "cancel_by_move" : "cancel_by_action");
                    }
                    if (u.double_fire_cd == 0) {
                        if (u.double_armed) {
                            if (u.stealth_t > 0) u.stealth_t = 0;
                            if (u.spawn_haste_t > 0) u.spawn_haste_t = 0;
                            u.dir = u.double_aim_dir;
                            const i64 k = imin(8LL, u.double_charge_k + 2 - rem); // 窗口第 4..6 刻加 0..2 档
                            fire_sniper(u, u.dir, true, k);
                            u.last_combat_action_t = t;
                            if (log) {
                                u.double_cmd.arg0 = u.dir;
                                track_entity_cmd(projs.back().id, u.double_cmd);
                                u.double_cmd.submit_tick = -1;
                            }
                            if (log) events.push_back({EV_SHOT, t, u.slot, 2, u.dir, 1});
                            u.recovery_t = 4;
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

            // 执行本刻行动
            const CmdResult result = execute_action(u, act);
            if (result.outcome == CMD_WHIFFED) ++u.skill_whiffs;
            if (log && traceable(act)) track_action(u, act, submit_ticks[p], result);
            if (u.deflect_t > 0) u.deflect_dir = u.dir;
        }

        // 3. 刚体碰撞修正（只对存活单位，与编号无关）
        resolve_unit_collisions();

        // 4. 激光、陷阱、弹道步进与命中
        step_lasers();
        step_traps();
        step_projectiles();

        // 5. 死亡、复活、团灭检测
        step_deaths_and_respawns();

        // 6. 回复、道具、占点与计分
        step_regens();
        step_items();
        step_zone_and_sp();

        ++t;
        if (t >= cfg.steps) {
            over = true;
            finish_match_tracking();
        }
    }

    // ------------------------------------------------------------------ 行动与前摇完成

    void cancel_windup(Unit& u, const char* reason) {
        if (log) trace_windup_canceled(u, reason);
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

    void apply_slow(Unit& tg, i64 pct, i64 ticks, int src_slot = -1) {
        if (!tg.alive || tg.unstop_t > 0 || tg.dash_t > 0 || tg.dash_slow_immune_t > 0) return;
        const i64 prev_t = tg.slow_t;
        if (pct > tg.slow_pct || (pct == tg.slow_pct && ticks > tg.slow_t)) {
            tg.slow_pct = pct;
            tg.slow_t = ticks;
            if (src_slot >= 0 && src_slot < 6 && units[src_slot].team != tg.team) {
                units[src_slot].slow_weighted_t += ticks * pct;
                if (log) events.push_back({EV_CONTROL, t, src_slot, tg.slot, 1, tg.slow_t});
            }
        }
        const i64 added = imax(0LL, tg.slow_t - prev_t);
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

    CmdResult execute_action(Unit& u, const Action& a) {
        if (a.kind == ACT_NONE) return {};

        // 任何非移动行动破除隐匿与出征加速
        if (a.kind != ACT_MOVE) {
            if (u.stealth_t > 0) u.stealth_t = 0;
            if (u.spawn_haste_t > 0) u.spawn_haste_t = 0;
        }

        if (a.kind == ACT_MOVE) {
            const i64 d = norm_mdeg(a.arg0);
            u.dir = d;
            i64 spd = u.base_speed;
            i64 pct = 100;
            if (u.spawn_haste_t > 0) pct += 50;
            if (u.haste_t > 0) pct += 50;
            if (u.phantom_t > 0) pct += 50;
            if (u.deflect_t > 0) pct = tdiv(pct, 2);
            if (u.slow_t > 0) pct = tdiv(pct * (100 - u.slow_pct), 100);
            spd = tdiv(spd * pct, 100);
            if (a.arg1 > 0 && a.arg1 < 1000) spd = tdiv(spd * a.arg1, 1000);
            u.x += tdiv(spd * cos_mdeg(d), TRIG_SCALE);
            u.y += tdiv(spd * sin_mdeg(d), TRIG_SCALE);
            clamp_to_arena(u, false);
            return {};
        }

        if (a.kind == ACT_PRIMARY || a.kind == ACT_SECONDARY) {
            const bool is_main = (a.kind == ACT_PRIMARY);
            const int w = is_main ? u.lo.main_w : u.lo.sub_w;
            if ((is_main ? u.cd_main : u.cd_sub) > 0 || u.cd_gcd > 0) return {CMD_REJECTED, "on_cd"};
            const int mult = is_main ? 1 : 2;
            u.cd_gcd = cfg.weapon_gcd;

            if (w == WEP_ENERGY) {
                u.dir = norm_mdeg(a.arg0);
                const bool over = (is_main && u.overload_t > 0);
                const i64 cd = over ? ENERGY_BOLT_OVERLOAD_CD : ENERGY_BOLT_PRIMARY_CD * mult;
                if (is_main) u.cd_main = cd; else u.cd_sub = cd;
                spawn_bullet(u, 0, u.dir, 2000, ENERGY_BOLT_DAMAGE, cfg.rad_energy, 50000, false, false, over ? 30 : 20);
                u.last_combat_action_t = t;
                if (log) events.push_back({EV_SHOT, t, u.slot, 0, u.dir, is_main ? 1 : 0});
                u.recovery_t = over ? 1 : 2;
            } else if (w == WEP_SNIPER) {
                u.dir = norm_mdeg(a.arg0);
                if (is_main) u.cd_main = 50; else u.cd_sub = 100;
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
                if (is_main) u.cd_main = 36; else u.cd_sub = 72;
                u.windup_t = 4;
                u.windup_kind = is_main ? 1 : 2;
                u.windup_arg0 = u.dir;
                u.windup_arg1 = 0;
                u.windup_empowered = (is_main && u.empower_blade_t > 0);
                if (u.windup_empowered) u.empower_blade_t = 0;
                u.windup_near = blade_threats(u, u.dir);
                u.last_combat_action_t = t;
                if (log) events.push_back({EV_WINDUP, t, u.slot, u.windup_kind, u.dir, 0});
            } else if (w == WEP_STAFF) {
                if (is_main) u.cd_main = 50; else u.cd_sub = 100;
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
            if (u.lo.main_w == WEP_ENERGY) {
                u.cd_skill = 240;
                u.overload_t = ENERGY_OVERLOAD_TICKS;
                if (log) events.push_back({EV_SKILL, t, u.slot, WEP_ENERGY, 0, 0});
            } else if (u.lo.main_w == WEP_SNIPER) {
                u.cd_skill = 160;
                u.double_ready_t = 80;
                if (log) events.push_back({EV_SKILL, t, u.slot, WEP_SNIPER, 0, 0});
            } else if (u.lo.main_w == WEP_BLADE) {
                u.cd_skill = 160;
                u.empower_blade_t = 60;
                if (log) events.push_back({EV_SKILL, t, u.slot, WEP_BLADE, 0, 0});
            } else if (u.lo.main_w == WEP_STAFF) {
                i64 tx = a.arg0, ty = a.arg1;
                i64 dx = tx - u.x, dy = ty - u.y;
                clamp_len(dx, dy, 60000);
                tx = u.x + dx;
                ty = u.y + dy;
                if (dx != 0 || dy != 0) u.dir = atan2_mdeg(dy, dx);
                u.cd_skill = 200;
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
            u.slow_t = 0;
            u.slow_pct = 0;
            if (u.lo.move_s == MOVE_DASH) {
                const i64 d = norm_mdeg(a.arg0);
                u.dir = d;
                u.cd_move = 240;
                u.dash_t = 4;
                u.dash_in_water = false;
                u.dash_dx = tdiv(1500 * cos_mdeg(d), TRIG_SCALE);
                u.dash_dy = tdiv(1500 * sin_mdeg(d), TRIG_SCALE);
                step_dash_move(u);
                if (log) events.push_back({EV_MOVE_S, t, u.slot, MOVE_DASH, d, 0});
            } else if (u.lo.move_s == MOVE_STEALTH) {
                u.cd_move = 420;
                u.stealth_t = 80;
                if (log) events.push_back({EV_MOVE_S, t, u.slot, MOVE_STEALTH, 0, 0});
            } else if (u.lo.move_s == MOVE_HASTE) {
                u.cd_move = 360;
                u.haste_t = 100;
                if (log) events.push_back({EV_MOVE_S, t, u.slot, MOVE_HASTE, 0, 0});
            }
            return {};
        }

        if (a.kind == ACT_DEF_SKILL) {
            if (u.cd_def > 0) return {CMD_REJECTED, "on_cd"};
            if (u.lo.def_s == DEF_DEFLECT) {
                u.cd_def = 320;
                u.deflect_dir = norm_mdeg(a.arg0);
                u.dir = u.deflect_dir;
                u.deflect_delay_t = 2;
                u.deflect_blocked = false;
                if (log) events.push_back({EV_DEF_S, t, u.slot, DEF_DEFLECT, u.deflect_dir, 0});
            } else if (u.lo.def_s == DEF_SHIELD) {
                int tg = int(a.arg0);
                if (tg < 0 || tg >= 6 || units[tg].team != u.team || !units[tg].alive) tg = u.slot;
                const i64 dx = units[tg].x - u.x, dy = units[tg].y - u.y;
                if (dx * dx + dy * dy > 16000LL * 16000LL) tg = u.slot;
                u.cd_def = 480;
                u.shield_pending_target = tg;
                u.shield_pending_t = 12;
                if (log) events.push_back({EV_DEF_S, t, u.slot, DEF_SHIELD, tg, 0});
            } else if (u.lo.def_s == DEF_GROWTH) {
                u.cd_def = 540;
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
                if (tg < 0 || tg >= 6 || units[tg].team == u.team || !units[tg].alive || units[tg].stealth_t > 0) return {CMD_REJECTED, "invalid_target"};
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
                if (tg < 0 || tg >= 6 || units[tg].team == u.team || !units[tg].alive || units[tg].stealth_t > 0) return {CMD_REJECTED, "invalid_target"};
                const i64 dx = units[tg].x - u.x, dy = units[tg].y - u.y;
                if (dx * dx + dy * dy > 60000LL * 60000LL) return {CMD_REJECTED, "out_of_range"};
                if (units[tg].ult_target_cd[ULT_PHANTOM] > 0) return {CMD_REJECTED, "target_ult_cd"};
                u.sp = 0;
                u.dir = atan2_mdeg(dy, dx);
                u.windup_t = 15;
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
                bu.slow_t = 0;
                bu.slow_pct = 0;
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

    void finish_windup(Unit& u) {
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
            const bool hit = execute_blade(u, arg0, empowered);
            if (!hit) ++u.skill_whiffs;
            if (log) emit_cmd(u.windup_cmd, hit ? CMD_EXECUTED : CMD_WHIFFED, hit ? "ok" : "whiff_no_hit");
            u.recovery_t = 4;
        } else if (wk == 3 || wk == 4) {  // 狙击
            u.last_combat_action_t = t;
            const i64 k = iclamp(charge_c - 8, 0LL, 8LL);
            const i64 refund = tdiv((wk == 3 ? 10LL : 20LL) * (16 - (8 + k)), 8LL);
            if (wk == 3) u.cd_main = imax(0LL, u.cd_main - refund);
            else u.cd_sub = imax(0LL, u.cd_sub - refund);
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
            if (tg >= 0 && tg < 6 && units[tg].alive && units[tg].stealth_t == 0) {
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
                if (log) track_entity_cmd(pr.id, u.windup_cmd);
                projs.push_back(pr);
                if (log) events.push_back({EV_ULT, t, u.slot, ULT_DEATH, tg, 0});
            } else {
                const bool hidden = tg >= 0 && tg < 6 && units[tg].alive;
                if (hidden) credit_evade(units[tg], 13000, true);
                ++u.skill_whiffs;
                if (log) emit_cmd(u.windup_cmd, CMD_WHIFFED, hidden ? "target_hidden" : "target_dead");
            }
        } else if (wk == 8) {  // 鬼魅一击（准备期间目标走出范围依然可成功释放，仅死亡或隐匿时失败）
            const int tg = int(arg0);
            bool ok = (tg >= 0 && tg < 6 && units[tg].alive && units[tg].stealth_t == 0);
            if (!ok) {
                u.sp = imin(cfg.sp_max, u.sp + 6000);
                if (log) events.push_back({EV_PHANTOM, t, u.slot, tg, 0, 0});
                const bool hidden = tg >= 0 && tg < 6 && units[tg].alive;
                if (hidden) ++units[tg].windup_evaded;
                ++u.skill_whiffs;
                if (log) emit_cmd(u.windup_cmd, CMD_WHIFFED, hidden ? "target_hidden" : "target_dead");
            } else {
                u.last_combat_action_t = t;
                finish_phantom(u, tg);
                if (log) emit_cmd(u.windup_cmd);
            }
        }
        if (log) u.windup_cmd.submit_tick = -1;
        u.windup_near = 0;
    }

    void finish_phantom(Unit& u, int tg) {
        Unit& target = units[tg];
        const i64 back_dir = norm_mdeg(target.dir + 180000);
        const i64 want_dist = target.radius + u.radius + 200;
        i64 dest_x = target.x + tdiv(want_dist * cos_mdeg(back_dir), TRIG_SCALE);
        i64 dest_y = target.y + tdiv(want_dist * sin_mdeg(back_dir), TRIG_SCALE);
        if (!point_legal_for_unit(dest_x, dest_y, u.radius, false)) {
            // 在目标周围找最近合法点
            bool found = false;
            for (int r_step = 0; r_step < 3 && !found; ++r_step) {
                const i64 rr = want_dist + r_step * 600;
                for (int a_step = 0; a_step < 12; ++a_step) {
                    const i64 ang = norm_mdeg(back_dir + (a_step % 2 == 0 ? 1 : -1) * (a_step / 2) * 30000);
                    const i64 cx = target.x + tdiv(rr * cos_mdeg(ang), TRIG_SCALE);
                    const i64 cy = target.y + tdiv(rr * sin_mdeg(ang), TRIG_SCALE);
                    if (point_legal_for_unit(cx, cy, u.radius, false)) {
                        dest_x = cx;
                        dest_y = cy;
                        found = true;
                        break;
                    }
                }
            }
            if (!found) {
                dest_x = target.x;
                dest_y = target.y;
            }
        }
        u.x = dest_x;
        u.y = dest_y;
        clamp_to_arena(u, false);
        u.dir = atan2_mdeg(target.y - u.y, target.x - u.x);
        apply_stun(target, 40, u.slot, true);
        u.phantom_t = 60;
        u.phantom_target = tg;
        if (log) events.push_back({EV_PHANTOM, t, u.slot, tg, 1, 0});
        if (log) events.push_back({EV_ULT, t, u.slot, ULT_PHANTOM, tg, 0});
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
        const i64 dmg = piercing_second ? 3500 : 2100 + 175 * k;
        const i64 grievous_t = piercing_second ? 60 : 36 + 3 * k;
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

    bool execute_blade(Unit& u, i64 d, bool empowered) {
        const i64 ox = u.x + tdiv(u.radius * cos_mdeg(d), TRIG_SCALE);
        const i64 oy = u.y + tdiv(u.radius * sin_mdeg(d), TRIG_SCALE);
        const i64 dmg = empowered ? 5500 : 3500;
        if (log) events.push_back({EV_SLICE, t, u.slot, d, empowered ? 1 : 0, 0});

        // 消除攻击范围内的敌方普通子弹（包含强化狙击弹，不含死亡宣告）
        if (empowered) {
            for (Projectile& pr : projs) {
                if (!pr.active || pr.team == u.team || pr.kind == 3) continue;
                const i64 dx = pr.x - ox, dy = pr.y - oy;
                const i64 dist = isqrt(dx * dx + dy * dy);
                if (dist <= 6000 + pr.radius - 100) {
                    const i64 ang = atan2_mdeg(dy, dx);
                    if (iabs(angle_diff_mdeg(d, ang)) <= 75000) {
                        projectile_near(pr, u);
                        end_projectile(pr, "destroyed_by_blade");
                    }
                }
            }
        }
        // 伤害敌方角色（攻击距离 60 格，模型边缘交叉 >= 1 格）
        bool hit_any = false;
        i64 total_lifesteal = 0;
        for (int p = 0; p < 6; ++p) {
            Unit& tg = units[p];
            if (!tg.alive || tg.team == u.team) continue;
            const i64 dx = tg.x - ox, dy = tg.y - oy;
            if (in_blade_arc(dx, dy, d, tg.radius)) {
                const i64 atk_dir = (dx == 0 && dy == 0) ? d : atan2_mdeg(dy, dx);
                bool deflected = false;
                const i64 dealt = apply_damage(u.slot, p, SRC_BLADE, dmg, atk_dir, false, true, false, &deflected);
                if (empowered) {
                    if (dealt > 0) total_lifesteal += tdiv(dealt * 20, 55);
                    if (!deflected) {
                        apply_stun(tg, 1, u.slot, true);
                        apply_slow(tg, 30, 40, u.slot);
                    }
                }
                if (deflected || tg.invuln_t > 0) credit_evade(tg, dmg, true);
                if (tg.invuln_t == 0) {
                    hit_any = true;
                    ++u.proj_hits;
                }
            } else if ((u.windup_near & (1u << p)) || in_blade_arc(dx, dy, d, tdiv(tg.radius * 3, 2)) ||
                       (tg.dash_step_tick == t && in_blade_arc(tg.dash_prev_x - ox, tg.dash_prev_y - oy, d, tg.radius))) {
                credit_evade(tg, dmg, true);
            }
        }
        if (total_lifesteal > 0) heal_unit(u.slot, u.slot, total_lifesteal);
        return hit_any;
    }

    // ------------------------------------------------------------------ 碰撞、弹道、激光、陷阱

    void resolve_unit_collisions() {
        i64 X[6], Y[6];
        for (int p = 0; p < 6; ++p) X[p] = units[p].x, Y[p] = units[p].y;
        for (int a = 0; a < 6; ++a) {
            if (!units[a].alive) continue;
            for (int b = a + 1; b < 6; ++b) {
                if (!units[b].alive) continue;
                const i64 R = units[a].radius + units[b].radius;
                i64 dx = X[b] - X[a], dy = Y[b] - Y[a];
                i64 d2 = dx * dx + dy * dy;
                if (d2 >= R * R) continue;
                i64 pen;
                if (d2 == 0) {
                    pen = R + 1;
                    if (units[a].team != units[b].team) {
                        dx = 0;
                        dy = 1;  // A 在下，B 在上，镜像分离
                    } else {
                        dx = 1;
                        dy = 0;
                    }
                    d2 = 1;
                } else {
                    pen = R - isqrt(d2) + 1;
                }
                const i64 d = isqrt(d2);
                const i64 sx = tdiv(pen * dx, 2 * d), sy = tdiv(pen * dy, 2 * d);
                units[a].x -= sx;
                units[a].y -= sy;
                units[b].x += sx;
                units[b].y += sy;
            }
        }
        for (int p = 0; p < 6; ++p) {
            if (units[p].alive) clamp_to_arena(units[p], units[p].dash_t > 0);
        }
    }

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

        tg.dmg_taken += actual_dealt;
        if (attacker_slot >= 0 && attacker_slot < 6) {
            Unit& atk = units[attacker_slot];
            atk.dmg_dealt += actual_dealt;
            atk.dmg_by_source[source] += actual_dealt;
            if (actual_dealt > 0 && atk.team != tg.team && in_zone(tg)) {
                atk.zone_suppress_dmg += actual_dealt;
                if (hp_before > 0 && tg.hp <= 0) ++atk.zone_suppress_kills;
            }
            if (atk.phantom_t > 0 && atk.alive) {
                heal_unit(attacker_slot, attacker_slot, actual_dealt);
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
        for (Unit& u : units) {
            if (!u.alive || u.laser_t <= 0) continue;
            const i64 d = u.laser_dir;
            const LaserBeam beam(u, d);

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
                    const i64 dealt = apply_damage(u.slot, e, SRC_ULT_LASER, 1000, d, false, true, false, &deflected);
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
            bool hit_enemy = false;
            for (int p = 0; p < 6; ++p) {
                Unit& u = units[p];
                if (!u.alive) continue;
                const i64 dx = u.x - tr.x, dy = u.y - tr.y;
                const i64 reach = 3200 + u.radius - 100;
                if (dx * dx + dy * dy <= reach * reach) {
                    if (u.team != tr.team && u.unstop_t == 0 && u.deflect_t == 0) hit_enemy = true;
                    apply_stun(u, 40, tr.owner);
                    ++hit_cnt;
                }
            }
            if (log) events.push_back({EV_TRAP, t, tr.owner, tr.x, tr.y, hit_cnt});
            if (!hit_enemy) ++units[tr.owner].skill_whiffs;
            if (log) finish_entity_cmd(tr.id, hit_enemy ? CMD_EXECUTED : CMD_WHIFFED, hit_enemy ? "ok" : "whiff_no_hit");
            tr.active = false;
        }
        traps.erase(std::remove_if(traps.begin(), traps.end(), [](const Trap& x) { return !x.active; }), traps.end());
    }

    static DamageSource projectile_source(const Projectile& pr) {
        if (pr.kind == 0) return SRC_ENERGY;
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

            // 死亡宣告追踪寻路
            if (pr.kind == 3) {
                const int tg = pr.target_slot;
                if (tg < 0 || tg >= 6 || !units[tg].alive || units[tg].stealth_t > 0) {
                    const bool hidden = tg >= 0 && tg < 6 && units[tg].alive;
                    if (hidden) projectile_evaded(pr, units[tg]);
                    end_projectile(pr, hidden ? "target_hidden" : "target_dead");
                    continue;
                }
                const i64 nd = nav.find_next_dir(cfg, pr.x, pr.y, units[tg].x, units[tg].y, pr.radius);
                pr.vx = tdiv(pr.speed * cos_mdeg(nd), TRIG_SCALE);
                pr.vy = tdiv(pr.speed * sin_mdeg(nd), TRIG_SCALE);
            }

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

            // 按沿弹道先后顺序碰撞受击者
            const i64 atk_dir = atan2_mdeg(pr.vy, pr.vx);
            struct Cand { int p; i64 dist2; };
            std::vector<Cand> cands;
            unsigned grazed_this_step = 0;
            for (int p = 0; p < 6; ++p) {
                const Unit& tg = units[p];
                if (!tg.alive || tg.team == pr.team || pr.hit_unit[p]) continue;
                const i64 reach = tg.radius + pr.radius - 100;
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
            if (grazed_this_step != 0 && !pr.piercing && !cands.empty()) {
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
                Unit& tg = units[p];
                const DamageSource source = projectile_source(pr);
                pr.contacted_units |= 1u << p;
                if (tg.invuln_t > 0) projectile_evaded(pr, tg);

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
                        apply_grievous(tg, pr.grievous_t > 0 ? pr.grievous_t : 60, pr.owner);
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
                        // 只有标记目标被此弹击杀才返还 50 SP。
                        units[pr.owner].sp = imin(cfg.sp_max, units[pr.owner].sp + 5000);
                    }
                    if (tg.invuln_t == 0) ++units[pr.owner].proj_hits;
                    end_projectile(pr, tg.invuln_t > 0 ? "target_invulnerable" : nullptr);
                    break;
                }

                // 常规子弹（能量弹 0 / 狙击单发 1）
                if (hit_deflect_shield(tg, atk_dir) && pr.bounces < 4) {
                    // 偏转：格挡 80%（本体吃 20%，能量弹依然伤盾与本体），反弹原路径并归属持盾方，继承剩余射程；能量弹额外 +20% 弹速
                    if (tg.invuln_t == 0) tg.deflect_blocked = true;
                    ++units[pr.owner].proj_deflected;
                    projectile_evaded(pr, tg);
                    apply_damage(pr.owner, p, source, tdiv(pr.dmg, 5), atk_dir, pr.kind == 0, false, true);
                    if (log) finish_entity_cmd(pr.id, CMD_WHIFFED, "deflected");
                    pr.owner = p;
                    pr.team = tg.team;
                    if (pr.kind == 0) {
                        pr.speed = tdiv(pr.speed * 6, 5);
                        pr.vx = -tdiv(pr.vx * 6, 5);
                        pr.vy = -tdiv(pr.vy * 6, 5);
                    } else {
                        pr.vx = -pr.vx;
                        pr.vy = -pr.vy;
                    }
                    pr.bounces++;
                    pr.hit_unit.fill(false);
                    pr.hit_deflect.fill(false);
                    if (log) events.push_back({EV_DEFLECT, t, p, pr.kind, 0, 0});
                    // 射程耗尽时只结算本刻格挡，避免留下无法继续飞行的反弹弹丸。
                    if (pr.dist_left == 0) end_projectile(pr, nullptr);
                    break;
                }

                const i64 dealt = apply_damage(pr.owner, p, source, pr.dmg, atk_dir, pr.kind == 0, false, true);
                if (pr.kind == 0) apply_slow(tg, pr.slow_pct, 24, pr.owner);
                if ((pr.kind == 1 || pr.kind == 2) && dealt > 0 && pr.grievous_t > 0) apply_grievous(tg, pr.grievous_t, pr.owner);
                if (tg.invuln_t == 0) ++units[pr.owner].proj_hits;
                end_projectile(pr, tg.invuln_t > 0 ? "target_invulnerable" : nullptr);
                break;
            }
        }
        projs.erase(std::remove_if(projs.begin(), projs.end(), [](const Projectile& x) { return !x.active; }), projs.end());
    }

    void step_deaths_and_respawns() {
        bool just_died_team[2] = {false, false};
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            if (u.alive && u.hp <= 0) {
                u.hp = 0;
                u.alive = false;
                u.deaths++;
                u.respawn_t = cfg.respawn_ticks;
                u.shield = 0;
                u.shield_t = 0;
                u.shield_owner = -1;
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
                u.dash_t = 0;
                u.dash_slow_immune_t = 0;
                u.dash_in_water = false;
                u.stealth_t = 0;
                u.deflect_t = 0;
                u.deflect_delay_t = 0;
                u.deflect_blocked = false;
                u.growth_t = 0;
                u.grievous_t = 0;
                u.grievous_src_slot = -1;
                u.invuln_t = 0;
                u.unstop_t = 0;
                u.bless_lock_t = 0;
                u.bless_owner = -1;
                u.bless_saved = false;
                u.double_fire_cd = 0;
                u.double_charge_k = 0;
                u.double_armed = false;
                u.shield_pending_t = 0;
                u.zone_stay_t = 0;
                u.sp = imin(cfg.sp_max, u.sp + 1000);  // 阵亡 +10 SP

                const int atk_team = 1 - u.team;
                const i64 add_score = 10 + u.bounty;
                score[atk_team] += add_score;
                kill_score[atk_team] += add_score;
                const i64 lost_bounty = u.bounty;
                u.bounty = 0;

                const int killer = (u.last_attacker >= 0 && units[u.last_attacker].team == atk_team) ? u.last_attacker : -1;
                if (killer >= 0) {
                    units[killer].kills++;
                    units[killer].bounty = imin(15, units[killer].bounty + 3);
                    units[killer].sp = imin(cfg.sp_max, units[killer].sp + 500);  // 击杀 +5 SP
                }
                for (int a = 0; a < 6; ++a) {
                    if (a != killer && units[a].team == atk_team && (t - u.last_contrib_t[a] <= 100)) {
                        units[a].assists++;
                    }
                }
                u.last_contrib_t.fill(-10000);
                just_died_team[u.team] = true;
                if (log) events.push_back({EV_KILL, t, killer, p, lost_bounty, add_score});
            }
        }

        // 团灭补偿（仅当该队本刻发生阵亡且 3 人全灭时触发）
        for (int tm = 0; tm < 2; ++tm) {
            if (!just_died_team[tm]) continue;
            bool all_dead = true;
            for (int i = 0; i < 3; ++i)
                if (units[tm * 3 + i].alive) all_dead = false;
            if (all_dead) {
                for (int i = 0; i < 3; ++i) {
                    units[tm * 3 + i].sp = imin(cfg.sp_max, units[tm * 3 + i].sp + 2000);
                }
                if (log) events.push_back({EV_WIPED, t, tm, 0, 0, 0});
            }
        }

        // 复活倒计时与出生点合法采样
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            if (u.alive) continue;
            if (u.respawn_t > 0) --u.respawn_t;
            if (u.respawn_t == 0) {
                u.alive = true;
                u.hp = u.max_hp;
                u.spawn_haste_t = cfg.spawn_haste_ticks;
                const i64 sy = u.team == 0 ? -cfg.hex_h : cfg.hex_h;
                i64 rx = 0, ry = u.team == 0 ? -cfg.hex_h + u.radius + 500 : cfg.hex_h - u.radius - 500;
                for (int attempt = 0; attempt < 40; ++attempt) {
                    const i64 cx = rng.range(-cfg.spawn_r + u.radius, cfg.spawn_r - u.radius);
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
                    const i64 inc = reduce_heal(u, (t - last_combat_t >= 40) ? 160 : 100);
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
            // 按离道具最近优先拾取（等距时按种子随机等概率抽取）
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
            const int picker = (best_cnt == 0) ? -1 : (best_cnt == 1 ? best_slots[0] : best_slots[rng.range(0, best_cnt - 1)]);
            if (picker >= 0) {
                Unit& pk = units[picker];
                if (it.kind == 0) {  // 生命道具
                    hp_item_picks[pk.team]++;
                    ++pk.hp_item_picks;
                    pk.item_value_gained += pk.max_hp - pk.hp;
                    pk.hp = pk.max_hp;
                    pk.invuln_t = imax(pk.invuln_t, 40);
                    for (int q = 0; q < 6; ++q) {
                        if (q != picker && units[q].team == pk.team && units[q].alive) {
                            pk.item_value_gained += heal_unit(picker, q, tdiv(units[q].max_hp * 3, 10));
                        }
                    }
                } else {  // 充能道具
                    sp_item_picks[pk.team]++;
                    ++pk.sp_item_picks;
                    const i64 before = pk.sp;
                    pk.sp = imin(cfg.sp_max, pk.sp + 3000);
                    pk.item_value_gained += pk.sp - before;
                    pk.unstop_t = imax(pk.unstop_t, 80);
                    pk.stun_t = 0;
                    pk.slow_t = 0;
                    pk.slow_pct = 0;
                    for (int q = 0; q < 6; ++q) {
                        if (q != picker && units[q].team == pk.team) {
                            const i64 before = units[q].sp;
                            units[q].sp = imin(cfg.sp_max, units[q].sp + 1000);
                            pk.item_value_gained += units[q].sp - before;
                        }
                    }
                }
                it.active = false;
                it.timer = cfg.item_respawn;
                if (log) events.push_back({EV_ITEM, t, picker, it.kind, 0, 0});
            }
        }
    }

    void step_zone_and_sp() {
        int cnt[2] = {0, 0};
        for (int p = 0; p < 6; ++p) {
            Unit& u = units[p];
            u.sp = imin(cfg.sp_max, u.sp + cfg.sp_regen_per_tick);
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
    i64 prev_score[2] = {-1, -1};      // 上一小局 [当前A队分, 当前B队分]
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
