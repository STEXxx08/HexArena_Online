#pragma once
#include <array>
#include <iostream>
#include <vector>

namespace turret {
using I = long long;
constexpr int HOLD = -1;
struct Target {
    int visible=0;
    I x=0,y=0,hp=0,shield=0;
    int body=0,main_weapon=0,invulnerable=0,deflect=0,stun=0,spawn=0;
};
struct Observation {
    int id=0;
    I x=0,y=0,t=0,hp=0,cooldown=0,burst=0,cart_x=0,cart_y=0,progress=0;
    std::vector<std::array<I,4>> walls;
    std::vector<std::array<I,5>> ledges;
    std::array<Target,5> units; // 0..2 attackers, 3..4 defenders; mirrored Y
};
// Call after consuming "HEXARENA_TURRET 1". The policy object lives for one deployment.
template<class Policy> int run(Policy policy) {
    Observation o;
    size_t nw=0,nl=0;
    if (!(std::cin>>o.id>>o.x>>o.y>>nw>>nl)) return 1;
    o.walls.resize(nw); o.ledges.resize(nl);
    for(auto& w:o.walls) for(auto& a:w) std::cin>>a;
    for(auto& e:o.ledges) for(auto& a:e) std::cin>>a;
    while(std::cin>>o.t>>o.hp>>o.cooldown>>o.burst>>o.cart_x>>o.cart_y>>o.progress) {
        for(auto& u:o.units)
            if(!(std::cin>>u.visible>>u.x>>u.y>>u.hp>>u.shield>>u.body>>u.main_weapon
                 >>u.invulnerable>>u.deflect>>u.stun>>u.spawn)) return 1;
        std::cout << policy(static_cast<const Observation&>(o)) << '\n' << std::flush;
    }
    return 0;
}
}
