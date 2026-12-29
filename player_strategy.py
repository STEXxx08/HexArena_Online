"""Adapt the private S2 individual entries at build time, without modifying submissions."""
from pathlib import Path
import re

# Keep the original prediction queues in sync with what the player actually sent.
BRIDGE = r"""
namespace player_input {
using namespace hexarena;
template<class Units>
Action apply(online::Profile profile, const Config& cfg, const Units& units,
             int self, int body, int tick, Action a) {
    static online::Human input(cfg, online::tune[profile], online::radius(body));
    const auto& me = units[self];
    if (!me.alive) { input.reset(); return {}; }
    auto from = online::pt(me);
    int look = -1;
    double best = 60000;
    for (int i=0; i<6; ++i) {
        const auto& enemy = units[i];
        if (!enemy.visible || !enemy.alive || enemy.team == me.team) continue;
        auto d = online::pt(enemy) - from;
        if (d.len() < best) { best = d.len(); look = d.ang(); }
    }
    double speed = body_base_speed(body) *
        (1 + .50*(me.haste_t>3 || me.spawn_haste_t>3) + .25*(me.empower_blade_t>3)
           - .24*(me.slow_t>3)) * (me.deflect_t>3 ? .5 : 1);
    // A move or unrelated skill cancels a pending sniper shot.
    if (me.windup_t && (me.windup_kind==3 || me.windup_kind==4)
        && a.kind != (me.windup_kind==3 ? ACT_PRIMARY : ACT_SECONDARY)) a = {};
    auto out = input.act(a, from, speed, tick, look);
    out.msg = a.msg;
    return out;
}
}
"""

def patch(src, old, new):
    if src.count(old) != 1:
        raise ValueError(f'Unexpected S2 source revision at {old!r}')
    return src.replace(old, new)

# Only change the attacking loadouts. Sol's light defenders still race for the mortar.
SOL_ATTACK = """if(attack){
            if(slot==0)return {BODY_MEDIUM,WEP_BLADE,WEP_BLADE,MOVE_HASTE,DEF_SHIELD,ULT_BLESS,true};
            if(slot==1)return {BODY_MEDIUM,WEP_BLADE,WEP_BLADE,MOVE_HASTE,DEF_SHIELD,ULT_PHANTOM,true};
            return {BODY_LARGE,WEP_STAFF,WEP_BLADE,MOVE_HASTE,DEF_GROWTH,ULT_BLESS,true};
        }
        """

TURRET = """if(magic=="HEXARENA_TURRET") {
   if(profile==ASTRA)return turret::run(pb_astra::turretAI);
   if(profile==SOLAR)return turret::run(pb_sol_cart::TurretPolicy{});
   if(profile==CAT)return turret::run(pb_cat_cart::decide_turret);
   return online_s2::run_turret(profile);
 }"""

DISPATCH = """if(version!=3 || rev!=1 || (modeStr!="payload" && modeStr!="crown"))return 2;
   if(profile==ASTRA)return pb_astra::play(modeStr);
   if(profile==SOLAR)return modeStr=="payload"?pb_sol_cart::play():pb_sol_lake::play();
   if(profile==CAT)return modeStr=="payload"?pb_cat_cart::play():pb_cat_lake::play();
   return online_s2::run_v3(profile, modeStr);"""


def adapt(main, directory, staging):
    """Keep the classic dispatcher and the two casual profiles in the existing package."""
    parts = [BRIDGE]
    entries = [(4, 'astra', 'p4'), (5, 'sol_cart', 'payload'), (5, 'sol_lake', 'crown'),
               (1, 'cat_cart', 'payload'), (1, 'cat_lake', 'crown')]
    for pid, name, mode in entries:
        source = directory / str(pid) / 'submission' / (mode + '.cpp')
        # The wrapper already includes the engine and standard headers globally.
        code = re.sub(r'^#include .*$', '', source.read_text('utf-8-sig'), flags=re.M)
        src, entry = code.rsplit('int main()', 1)
        if pid == 4:
            src += 'int play(string mode){string mask; int absid,nt,ns,s,f,c;\n'
            # Only main() has an implicit return on end of input.
            src += entry.split('cin>>mode>>rev;', 1)[1].rsplit('}', 1)[0] + '    return 0;\n}\n'
            src = patch(src, 'A a=decide();',
                        'A a=player_input::apply(online::ASTRA,cfg,u,me,lo[me].body,T,decide());')
        elif pid == 5:
            if mode == 'payload':
                start = src.index('if(attack){', src.index('Loadout choose()'))
                end = src.index('bool second=', start)
                src = src[:start] + SOL_ATTACK + src[end:]
            src = patch(src, 'Action a=decide();',
                        'Action a=player_input::apply(online::SOLAR,g.cfg,u,self,lo[self].body,tick,decide());')
            src = patch(src, 'line();printlo(a);', 'line();printlo(initial[self]);')
            src += ('int play(){Player p; if(!p.readHeader("HEXARENA 3 ' + mode +
                    ' 1"))return 2; p.handshake();p.play();return 0;}\n')
        else:
            slot = '0' if mode == 'payload' else 'abs_slot'
            src = patch(src, 'my_q[my_q_head] = act;',
                        f'act = player_input::apply(online::CAT,cfg,u,{slot},los[{slot}].body,t,act);\n'
                        '            my_q[my_q_head] = act;')
            # Keep Neon's original payload counter-picks. Crown remains fixed.
            if mode == 'crown':
                src = patch(src, 'Loadout bp_lo = pick_bp_loadout();',
                            f'Loadout bp_lo = init_los[{slot}];')
            src += 'int play(){' + mode.capitalize() + 'Bot bot; return bot.run();}\n'
        parts.append('namespace pb_' + name + ' {\n' + src + '\n}\n')
    (staging / 'individual.inc').write_text('\n'.join(parts), encoding='utf-8')
    main = patch(main, '#include "s2_modes.inc"', '#include "s2_modes.inc"\n#include "individual.inc"')
    main = patch(main, 'if(magic=="HEXARENA_TURRET") return online_s2::run_turret(profile);', TURRET)
    return patch(main, 'return online_s2::run_v3(profile, modeStr);', DISPATCH)


def add_player_bp(main):
    """Offer one proposal per player. The room decides which one is accepted."""
    policy = Path(__file__).with_name('dev').joinpath('player_bp.inc').read_text('utf-8')
    src = main.read_text('utf-8')
    src = patch(src, '#include "cat_core.inc"', policy + '\n#include "cat_core.inc"')
    i = src.index(' // Server role router chooses our preset.')
    j = src.index(' for(auto& l:actual)', i)
    src = src[:i] + ' putKit(std::cout,classicProposal(profile,seeded.data(),round,m,e));\n' + src[j:]
    src = patch(src, 'Seat controller{cfg,actual,profile,slot,p};',
                'Seat controller{cfg,actual,profile,slot,classicRole(profile,actual[0],p)};')
    main.write_text(src, encoding='utf-8')
    cat = main.with_name('cat_core.inc')
    src = cat.read_text('utf-8')
    src = patch(src, 'const Loadout req_lo = init_los[0];',
                'const Loadout req_lo = online::classicProposal(online::CAT,init_los,round_idx,prev_my_score,prev_opp_score);')
    src = patch(src, 'slot_in_team,preset_id,false};',
                'slot_in_team,online::classicRole(online::CAT,my_lo,preset_id),false};')
    cat.write_text(src, encoding='utf-8')


def package():
    import hashlib
    import json
    import runpy
    import tempfile
    import zipfile

    root = Path(__file__).resolve().parent / 'bin'
    private = root / 's2-sources'
    builder = runpy.run_path(str(private / 'player-bots' / 'build_player_bots.py'))
    dest = root / 's2-player-bots-private.zip'
    with tempfile.TemporaryDirectory(dir=root) as temp:
        staging = Path(temp)
        main = builder['prepare_sources'](staging)
        if not (staging / 'individual.inc').exists():
            main.write_text(adapt(main.read_text('utf-8'), private / 'second_half', staging), encoding='utf-8')
        add_player_bp(main)
        hashes = {}
        with zipfile.ZipFile(dest, 'w', zipfile.ZIP_DEFLATED) as z:
            for item in sorted(staging.iterdir()):
                key = 'src/' + item.name
                data = item.read_bytes()
                z.writestr(key, data)
                hashes[key] = hashlib.sha256(data).hexdigest()
            z.writestr('release-hashes.json', json.dumps({
                'format': 's2-player-sources-v1', 'unchanged_files': {},
                'source_and_program_sha256': hashes,
            }))
    print(dest)


if __name__ == '__main__':
    package()
