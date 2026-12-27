// V3 private judge state; deliver only mission_view()/notices to a player.
std::array<i64,2> site_xy(int id)const{return id==2?cfg.payload.mortar:cfg.payload.towers.at(id);}
bool site_target(int id,int team)const{
    return site[id].hp>0&&(id==2?cfg.payload.use_mortar:cfg.payload.use_guns&&team==0);
}
// Structures take the raw weapon hit only. No facing bonus, debuffs or unit CC.
void hurt_site(int id,i64 dmg,int attacker=-1){if(site[id].hp<=0)return;
    const i64 dealt=imin(site[id].hp,imax(0LL,dmg));
    site[id].hp=imax(0,site[id].hp-dmg);
    if(attacker>=0&&attacker<6&&dealt>0){
        units[attacker].mode_target_dmg+=dealt;
        if(!site[id].hp)++units[attacker].mode_extra;
    }
    if(!site[id].hp){++site_deaths;site[id].owner=-1;site[id].burst=0;
       for(auto& ch:channels)if(ch.pad==id)ch=Channel{};}}
static std::pair<i64,i64> mortar_effect(i64 d){return mortar_effect_curve(d);}
void blast_salvo(const Salvo&s){
    ++m_blast;notices.push_back({t,2,s.x,s.y,s.operator_slot,MORTAR_RADIUS});if(cfg.payload.variant==19||cfg.payload.variant==20)return;
    const auto cartDist2=phase_sq({cart_x,cart_y},{s.x,s.y});
    if(cartDist2<=MORTAR_RADIUS*MORTAR_RADIUS){
        const i64 nextSlow=t+mortar_effect(isqrt(cartDist2)).second;
        if(nextSlow>cart_slow_until){
            cart_slow_until=nextSlow;
            if(s.operator_slot>=0 && s.operator_slot<5 && units[s.operator_slot].team==1)
                cart_slow_owner=s.operator_slot;
        }
    }
    for(int p=0;p<5;++p){auto &u=units[p];if(!u.alive||u.hp<=0)continue;
      auto sq=phase_sq({u.x,u.y},{s.x,s.y});if(sq>25000LL*25000LL)continue;
      auto spec=mortar_effect(isqrt(sq));int friendly=u.team==units[s.operator_slot].team;
      const int src = friendly ? -1 : s.operator_slot;
      i64 hp=u.hp;auto dealt=apply_damage(src,p,SRC_OTHER,spec.first,norm_mdeg(u.dir+180000),false,false,true);
      if(dealt){++m_hits[friendly];m_dealt[friendly]+=dealt;
        if(!friendly&&s.operator_slot>=0&&s.operator_slot<6){units[s.operator_slot].mode_escort_t+=dealt;if(hp>0&&u.hp==0)++units[s.operator_slot].mode_target_kills;}
        if(hp>0 && u.hp==0){++m_dead[friendly];if(friendly)cart_tower_lethal_tick[p]=t;}}
      if(!u.invuln_t)apply_slow(u,MORTAR_SLOW_PCT,spec.second,src);
    }
}
void reveal_salvo(const Salvo& s){
    ++m_warn;notices.push_back({t,1,s.x,s.y,s.operator_slot,MORTAR_RADIUS});
}
void tick_salvos(){
    const i64 lag=cfg.payload.mortar_reveal_delay, impact=lag+MORTAR_FLIGHT;
    for(const auto &s:salvos){
        if(lag>0 && t==s.fired+lag)reveal_salvo(s);
        if(t==s.fired+impact)blast_salvo(s);
    }
    salvos.erase(std::remove_if(salvos.begin(),salvos.end(),[&](auto z){return t>=z.fired+impact;}),salvos.end());
}
void launch_mortar(int p,i64 x,i64 y){
    auto& st=site[2];st.ready=t+MORTAR_COOLDOWN;++p_m_shots[units[p].team];
    if(p>=0&&p<6)++units[p].mode_pickups;
    if(!is_human[p])units[p].recovery_t=imax(units[p].recovery_t,MORTAR_RECOVERY_TICKS);
    notices.push_back({t,0,0,0,p});salvos.push_back({t,x,y,p});
    if(cfg.payload.mortar_reveal_delay==0)reveal_salvo(salvos.back());
}
void v3_sentry(int i, i64 manual_dir = -2){
    if(manual_dir == -1)return;
    auto& st=site[i];if(!cfg.payload.use_guns||st.hp<=0||st.owner<0)return;
    auto q=site_xy(i);AimObservation obs{t,q[0],q[1],{}};
    int best=-1; i64 small=65000LL*65000LL+1;
    for(int p=0;p<3;++p){const auto& u=units[p];if(!u.alive||!u.hp||u.stealth_t||in_own_spawn(u))continue;
       auto d=phase_sq({q[0],q[1]},{u.x,u.y});if(d>65000LL*65000LL)continue;
       obs.enemies.push_back({u.x,u.y});if(d<small){best=p;small=d;}else if(d==small)best=-1;
    }
    if(manual_dir<0 && (obs.enemies.empty()||(!sentry_aim[st.owner]&&best<0)))return;
    i64 dir;
    if(manual_dir>=0){dir=manual_dir;}
    else if(sentry_aim[st.owner]){dir=sentry_aim[st.owner](obs);if(dir<0)return;dir=norm_mdeg(dir);}
    else{SplitMix64 roll(seed^((u64)t*0x9e3779b97f4a7c15ULL)^((u64)i<<32));
       dir=norm_mdeg(atan2_mdeg(units[best].y-q[1],units[best].x-q[0])+(cfg.payload.mirror?-1:1)*roll.range(-4500,4500));}
    // The actuator slews during warmup and cooldown. A shot is spent only on alignment.
    const i64 change=angle_diff_mdeg(st.heading,dir);
    st.heading=norm_mdeg(st.heading+iclamp(change,-10000,10000));
    if(iabs(change)>10000 || t<st.ready || obs.enemies.empty())return;
    if(manual_dir>=0||sentry_aim[st.owner])++custom_shots;
    const bool over=st.burst==3;
    auto u=units[st.owner];u.x=q[0];u.y=q[1];u.radius=0;
    if(over)spawn_bullet(u,PROJ_SENTRY_HIGH_ENERGY,dir,SENTRY_HIGH_SPEED,SENTRY_HIGH_DAMAGE,
                         SENTRY_HIGH_RADIUS,65000,true,false,30);
    else spawn_bullet(u,0,dir,2000,ENERGY_BOLT_DAMAGE,cfg.rad_energy,65000,false,false);
    auto &pr=projs.back();pr.x=pr.prev_x=q[0];pr.y=pr.prev_y=q[1];pr.facility_shot=true;
    if(over)++charged;++sentry_shots;
    st.burst=(st.burst+1)%4;st.ready=t+(st.burst==3?8:16);
}
void v3_tick(const Action acts[6],const std::array<bool,6>& ready,const PhasePoints& prev){
    tick_salvos();
    // Input 9: arg0=pad 0/1/2. Hold every tick to rebuild; mortar x/y from caller perspective.
    std::array<std::vector<int>,3> candidates;
    for(int p=0;p<5;++p){auto& u=units[p];auto& ch=channels[p];int id=ready[p]?int(acts[p].arg0):-1;
       bool ok=id>=0&&id<=2&&u.alive&&u.hp>0&&u.stun_t==0&&!u.dash_t&&!u.laser_t&&!u.windup_t
            && (id==2?cfg.payload.use_mortar:cfg.payload.use_guns&&u.team==1);
       if(ok){auto q=site_xy(id);ok=phase_sq({u.x,u.y},{q[0],q[1]})<=6000LL*6000LL&&
             !payload_gate_blocks({u.x,u.y},{q[0],q[1]},1,false)&&
             !NavGrid::segment_hits_wall(cfg,u.x,u.y,q[0],q[1],1);}
       bool channel_ok=ok&&received_damage_tick[p]!=t&&prev[p].x==u.x&&prev[p].y==u.y;
       if(ch.n && (!channel_ok||id!=ch.pad||u.x!=ch.x||u.y!=ch.y)){++interrupts;ch=Channel{};}
       if(!ok)continue;
       auto &st=site[id];
       if(st.hp<=0||(id<2&&st.owner>=0)){if(!channel_ok)continue;if(!ch.n){ch.pad=id;ch.x=u.x;ch.y=u.y;}if(++ch.n>=MORTAR_REBUILD_TICKS)candidates[id].push_back(p);}
       else if(id<2&&st.owner<0)candidates[id].push_back(p);
       else if(id==2&&st.ready<=t&&NavGrid::inside_hex(cfg,acts[p].arg1,acts[p].arg2,0))candidates[id].push_back(p);
    }
    for(int id=0;id<3;++id){
       auto q=site_xy(id);int best=-1;i64 small=1LL<<60;
       for(int p:candidates[id]){auto d=phase_sq({q[0],q[1]},{units[p].x,units[p].y});
           if(d<small){small=d;best=p;}else if(d==small)best=-1;}
       if(best<0)continue;
       auto &st=site[id];const bool mortar_was_live=st.hp>0;
       const bool replacing=id<2&&st.owner>=0;
       if(st.hp<=0||replacing){st.hp=MORTAR_MAX_HP;if(replacing)++live_redeploys;else ++rebuilt;if(id==2&&best>=0&&best<6)++units[best].mode_pickups;for(auto& ch:channels)if(ch.pad==id)ch=Channel{};}
       if(id<2){
           if(!replacing)st.heading=norm_mdeg(atan2_mdeg(cart_y-q[1],cart_x-q[0]));
           st.owner=best;st.ready=t+16;st.burst=0;++deployed;++st.generation;
           if(best>=0&&best<6)++units[best].mode_pickups;
           turret_order[id]=-1; // discard the previous controller's last response
       }
       else if(candidates[id].size()&&st.ready<=t&&channels[best].n==0 && acts[best].arg0==2){
           // A rebuild completion is an action in itself, not an automatic firing command.
           // Only if it was already operational at beginning of this resolution.
           if(mortar_was_live)launch_mortar(best,acts[best].arg1,acts[best].arg2);
       }
    }
    for(int j=0;j<2;++j){
        v3_sentry(j, turret_order[j]);
        turret_order[j]=-2;
    }
}
