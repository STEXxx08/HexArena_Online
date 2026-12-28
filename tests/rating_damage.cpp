#include "../dev/engine_shared.hpp"
#include <cassert>
using namespace hexarena_online;

int main() {
    Game g;
    for (int p=0; p<6; ++p) {
        auto& u=g.units[p];
        u.slot=p;
        u.team=p/3;
        u.alive=p==0 || p==1 || p==3;
        u.x=p==3 ? 22000 : 20000;
        u.y=20000;
    }
    auto& target=g.units[3];
    auto& a=g.units[0];
    for (auto source : {SRC_ENERGY,SRC_SNIPER,SRC_ULT_LASER,SRC_ULT_DEATH}) {
        for (int hp : {6000,10000,15000}) {
            target.hp=target.max_hp=hp;
            auto prev=a.rating_damage_x6;
            auto dealt=g.apply_damage(0,3,source,hp/10,0,false,false,true);
            assert(dealt==hp/10 && a.rating_damage_x6-prev==6000);
        }
    }
    assert(a.dmg_dealt==12400 && a.rating_damage_x6==72000);
    assert(stat_lines_vec(Mode::Classic,g).front()=="STAT 0 12400 0 0 0 0 0 0 0 12000");
    // Two simultaneous swings split one light target's remaining HP.
    target.max_hp=6000;
    target.hp=3000;
    std::array<Game::BladeRelease,6> blades{};
    blades[0].ready=blades[1].ready=true;
    g.phase_blades(blades);
    for (int p : {0,1}) {
        assert(g.units[p].dmg_by_source[SRC_BLADE]==1500);
        assert(g.units[p].rating_damage_x6==(p==0 ? 72000 : 0)+12000);
    }
    Unit u;
    for (int i=0; i<6; ++i) u.credit_damage(SRC_BLADE,1,15000);
    assert(u.rating_damage_x6==30);
    u.credit_damage(SRC_OTHER,100,6000);
    assert(u.rating_damage_x6==630);
}
