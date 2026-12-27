    i64 m_hp=MORTAR_MAX_HP,m_next=0,m_fire=-10000,m_x=0,m_y=0; int m_owner=-1;
    std::array<int,6> m_repair{},m_wants{},m_repair_wants{};
    std::array<i64,6> m_ax{},m_ay{};
    int m_shots=0,m_hosten=0,m_friend=0,m_self=0,m_drops=0,m_kills=0,m_downed=0,m_rebuilt=0;
    i64 m_raw_host=0,m_raw_ally=0;
    int grass_patch(const Unit& u)const{return cfg.lake.bush(u.x,u.y);}
    bool hidden_for(const Unit& viewer,const Unit& target)const{
      if(viewer.team==target.team||!target.alive)return false;
      if(target.stealth_t)return true;const auto q=grass_patch(target);
      return q>=0&&grass_patch(viewer)!=q&&t-imax(target.last_combat_action_t,target.grass_action_t)>=40;
    }
    int mortar_stage()const{return m_fire<0||t>m_fire+cfg.lake.mortar_impact_delay()?0:t>=m_fire+cfg.lake.mortar_lead?2:1;}
    bool in_mreach(const Unit& u)const{
      i64 dx=u.x-cfg.lake.mx,dy=u.y-cfg.lake.my;return dx*dx+dy*dy<=5500LL*5500;}
    static i64 mr_damage(i64 d){return mortar_effect_curve(d).first;}
    static i64 mr_slow(i64 d){return mortar_effect_curve(d).second;}
    void m_hurt(i64 dmg){
      if(!cfg.lake.on||!cfg.lake.mortar||m_hp<=0||dmg<=0)return;
      m_hp=imax(0,m_hp-dmg);if(m_hp==0){++m_downed;if(log)events.push_back({EV_MDOWN,t,0,0,0,0});}
    }
    void lake_resolve(bool after_damage){
      if(!cfg.lake.on||!cfg.lake.mortar)return;
      if(after_damage){
       for(int i=0;i<6;++i){const auto& u=units[i];
         if(m_hp>0||!m_repair_wants[i]||!u.alive||u.hp<=0||u.stun_t||!in_mreach(u)||u.last_body_dmg_t==t||u.last_attack_t==t||u.x!=m_ax[i]||u.y!=m_ay[i])m_repair[i]=0;
         else ++m_repair[i];}
       if(m_hp==0&&*std::max_element(m_repair.begin(),m_repair.end())>=MORTAR_REBUILD_TICKS){
         for(int i=0;i<6;++i)if(m_repair[i]>=MORTAR_REBUILD_TICKS)++units[i].mode_extra;
         m_hp=MORTAR_MAX_HP;++m_rebuilt;m_repair.fill(0);if(log)events.push_back({EV_MBUILD,t,0,0,0,0});}
       return;
      }
      if(m_hp>0&&t>=m_next){
       int who=-1;bool tied=false;i64 best=std::numeric_limits<i64>::max();
       for(int i=0;i<6;++i)if(m_wants[i]&&in_mreach(units[i])){
        const auto& u=units[i];const i64 dx=u.x-cfg.lake.mx,dy=u.y-cfg.lake.my,k=dx*dx+dy*dy;
        if(k<best){best=k;who=i;tied=false;}else if(k==best)tied=true;}
       if(who>=0&&!tied){m_owner=who;m_fire=t;m_next=t+MORTAR_COOLDOWN;m_x=m_ax[who];m_y=m_ay[who];units[who].grass_action_t=t;++units[who].mode_extra;
         if(!is_human[who])units[who].recovery_t=imax(units[who].recovery_t,MORTAR_RECOVERY_TICKS);
         ++m_shots;if(log)events.push_back({EV_MFIRE,t,who,cfg.lake.mortar_lead?-1:m_x,cfg.lake.mortar_lead?0:m_y,cfg.lake.mortar_lead?0:25000});}
      }
      if(t==m_fire+cfg.lake.mortar_lead&&m_fire>=0&&log)events.push_back({EV_MWARN,t,m_owner,m_x,m_y,25000});
      if(t==m_fire+cfg.lake.mortar_impact_delay()&&m_fire>=0){
       if(log)events.push_back({EV_MBURST,t,m_owner,m_x,m_y,25000});
       for(auto& u:units)if(u.alive&&u.hp>0){i64 dx=u.x-m_x,dy=u.y-m_y;
        if(dx*dx+dy*dy>25000LL*25000)continue;i64 d=isqrt(dx*dx+dy*dy);
        const bool ally=u.team==units[m_owner].team;
        i64 raw=mr_damage(d),sl=mr_slow(d);
        if(ally){m_raw_ally+=raw;if(u.slot==m_owner)++m_self;else ++m_friend;}else{++m_hosten;m_raw_host+=raw;}
        const i64 hp_before=u.hp;
        i64 dealt=apply_damage(ally?-1:m_owner,u.slot,SRC_OTHER,raw,norm_mdeg(u.dir+180000),false,false,true);
        apply_slow(u,MORTAR_SLOW_PCT,sl,ally?-1:m_owner);
        if(hp_before>0&&u.hp<=0){++m_kills;if(ally)cart_tower_lethal_tick[u.slot]=t;if(u.slot==crown_holder)++m_drops;}
        if(log)events.push_back({EV_MHIT,t,m_owner,u.slot,dealt,sl});
       }
      }
    }
