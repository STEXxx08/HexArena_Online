#include "../dev/hexarena.hpp"
#include <cassert>

using namespace hexarena;

int main() {
    Game g;
    auto& a=g.units[0];
    auto& b=g.units[1];
    a.alive=b.alive=true;
    a.hp=b.hp=10000;
    a.team=b.team=0;
    g.zone_owner=0;
    g.track_tactics(0);
    assert(g.tactics[0].cooperation==0); // no passive award to an idle teammate
    a.dmg_dealt+=4000;
    a.stun_dealt_t+=20;
    g.track_tactics(0);
    assert(g.tactics[0].cooperation==1000); // simultaneous evidence counted once
    g.zone_owner=1;
    g.track_tactics(0);
    assert(g.tactics[0].cooperation==1000);

    g.cfg.payload.enabled=true;
    g.cart_best=600;
    g.track_tactics(600);
    assert(g.tactics[0].cooperation==1000);
    g.track_tactics(599);
    assert(g.tactics[0].cooperation>1000);
    a.team=1;
    g.cart_a=2; g.cart_d=1;
    const auto before=g.tactics[0].cooperation;
    g.track_tactics(600);
    assert(g.tactics[0].cooperation==before);
    g.cart_a=0;
    g.track_tactics(600);
    assert(g.tactics[0].cooperation>before);

    g.cfg.payload.enabled=false;
    g.cfg.crown=true;
    g.crown_holder=1;
    a.team=0;
    a.y=b.y=0;
    b.x=0;
    auto escort=[&](i64 dist) {
        a.x=dist;
        const auto prev=g.tactics[0].escort;
        g.track_tactics(0);
        return g.tactics[0].escort-prev;
    };
    for(int t=0;t<126;++t) escort(40000);
    assert(escort(40000)==0);
    assert(escort(16000)==550);
    assert(escort(24000)==275);
    assert(escort(32000)==0);
    a.ally_shield_absorbed+=3000;
    assert(escort(40000)==1000);
    assert(escort(40000)==992);
    a.alive=false;
    assert(escort(0)==0);
    a.alive=true;
    assert(escort(40000)==0);
    assert(g.tactics[1].escort==0); // holder cannot escort themselves
}
