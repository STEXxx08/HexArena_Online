// Experimental HexArena game mode. Units: milligrid and centi-HP, as in the SDK.
std::pair<i64,i64> payload_point_q(i64 prog_q) const {
    return payload_point_fine(prog_q*10);
}
std::pair<i64,i64> payload_point_fine(i64 prog_q) const {
    constexpr i64 QMAX = 64000; // 1/40 progress: exact 70% of both speeds
    const auto &line=cfg.payload.track;
    if(line.empty()) return {0,0};
    if(!route_arc.empty() && route_arc.back()>0){auto at=route_arc.back()*iclamp(prog_q,0,QMAX);
      auto it=std::upper_bound(route_arc.begin(),route_arc.end(),at/QMAX);
      if(it==route_arc.end())return {line.back()[0],line.back()[1]};
      size_t j=it-route_arc.begin();auto n=at-QMAX*route_arc[j-1],d=(route_arc[j]-route_arc[j-1])*QMAX;
      return {line[j-1][0]+(line[j][0]-line[j-1][0])*n/d,line[j-1][1]+(line[j][1]-line[j-1][1])*n/d};}
    i64 len=0;
    auto segment=[&](size_t j){
        i64 dx=line[j][0]-line[j-1][0],dy=line[j][1]-line[j-1][1];
        return isqrt(dx*dx+dy*dy);
    };
    for(size_t i=1;i<line.size();++i)len+=segment(i);
    i64 left=len*iclamp(prog_q,0,QMAX);
    for(size_t i=1;i<line.size();++i) {
        const i64 k=segment(i)*QMAX;
        if(k && left<k) return {
            line[i-1][0]+tdiv((line[i][0]-line[i-1][0])*left,k),
            line[i-1][1]+tdiv((line[i][1]-line[i-1][1])*left,k)};
        left-=k;
    }
    return {line.back()[0],line.back()[1]};
}
std::pair<i64,i64> payload_point(i64 progress) const {
    return payload_point_q(iclamp(progress,0,1600)*4);
}
// The base remains solid before deployment, during operation and after destruction.
bool sentry_crosses(PhasePoint a,PhasePoint b,i64 radius) const {
    if(!cfg.payload.v3||!cfg.payload.use_guns)return false;
    const i64 reach=1800+radius;
    for(const auto& q:cfg.payload.towers)
        if(seg_circle_dist2(a.x,a.y,b.x,b.y,q[0],q[1])<reach*reach)return true;
    return false;
}
bool payload_inside(i64 x,i64 y,i64 rad) const {
    i64 dx=x-cart_x,dy=y-cart_y,r=cfg.payload.body+rad;
    return dx*dx+dy*dy<r*r;
}
bool payload_crosses(PhasePoint from, PhasePoint to,i64 rad) const {
    const i64 reach=cfg.payload.body+rad;
    return seg_circle_dist2(from.x,from.y,to.x,to.y,cart_x,cart_y)<reach*reach;
}
bool payload_gate_blocks(PhasePoint a,PhasePoint b,i64 radius,bool shot,bool dash=false)const {
    if(a.x==b.x && a.y==b.y)return false;
    if(cfg.payload.v3)for(auto e:cfg.payload.ledges){
      PhasePoint l{e[0],e[1]},r{e[2],e[3]};
      auto ori=[](PhasePoint a,PhasePoint b,PhasePoint c){return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);};
      i64 da=ori(l,r,a)*e[4],db=ori(l,r,b)*e[4];
      if((shot||dash)&&db>=da)continue;
      i64 r2=imax(1,radius)*imax(1,radius);
      auto sqdist=[&](PhasePoint a,PhasePoint b,PhasePoint c){return seg_circle_dist2(a.x,a.y,b.x,b.y,c.x,c.y);};
      i64 d0=sqdist(l,r,a),d1=sqdist(l,r,b);
      if(d0<r2 && d1>=d0 && ((da==0)||(db==0)||((da>0)==(db>0))))continue;
      if(da==db&&d0==d1)continue;
      if(((da>0&&db<=0)||(da<0&&db>=0))&&((ori(a,b,l)<=0&&ori(a,b,r)>=0)||(ori(a,b,l)>=0&&ori(a,b,r)<=0)))return true;
      if(std::min({d0,d1,sqdist(a,b,l),sqdist(a,b,r)})<r2)return true;
    }
    for(const auto& gate:cfg.payload.gates) {
        const auto d0=(a.y-gate.y)*gate.allow_y,d1=(b.y-gate.y)*gate.allow_y;
        const bool hard=shot&&!gate.shots_out;
        const i64 r=imax(1LL,radius);
        if(!hard && d1>=d0)continue; // permitted side, or tangent
        if(hard && d1==d0) continue;
        // Allow an existing unit in the padded rim to retreat out of the membrane.
        if((d0>=r&&d1>=r)||(d0<=-r&&d1<=-r))continue;
        if(d0*d1>=0 && iabs(d0)<r && iabs(d1)>iabs(d0))continue;
        if(NavGrid::segment_hits_rect(a.x,a.y,b.x,b.y,gate.x0-r,gate.y-r,gate.x1+r,gate.y+r))return true;
    }
    return false;
}
void step_payload() {
    cart_a=cart_d=0;
    for(int i=0;i<5;++i){
        const auto& u=units[i];
        if(!u.alive || u.hp<=0)continue;
        i64 dx=u.x-cart_x,dy=u.y-cart_y;
        // Center-in-circle; all bodies contribute equally.
        if(dx*dx+dy*dy<=cfg.payload.radius*cfg.payload.radius) {
            if(u.team==0)++cart_a; else ++cart_d;
            ++units[i].zone_hold_t;
        }
    }
    const i64 diff=cart_a-cart_d;
    if(diff>0 && cart_slow_remaining()>0 && cart_slow_owner>=0 && cart_slow_owner<5 && units[cart_slow_owner].team==1){
        const i64 progPct=iclamp(cart_progress*100/1600,0LL,100LL);
        const i64 timePct=iclamp(t*100/imax(1LL,cfg.steps),0LL,100LL);
        const i64 stagePct=(70*progPct+30*timePct)/100;
        const i64 w100=15+(205*stagePct*stagePct)/10000;
        units[cart_slow_owner].mode_extra+=w100;
    }
    for(int i=0;i<5;++i){
        const auto& u=units[i];
        if(!u.alive || u.hp<=0)continue;
        i64 dx=u.x-cart_x,dy=u.y-cart_y;
        if(dx*dx+dy*dy<=cfg.payload.radius*cfg.payload.radius){
            if((u.team==0 && diff>0) || (u.team==1 && (cart_a>0 || diff<0))) ++units[i].mode_hold_t;
        }
    }
    if(diff>=2)++cart_forward_full; else if(diff==1)++cart_forward_half;
    else if(diff<0)++cart_reverse; else ++cart_stalled;
    // Full speed (+6 quarter-units/tick = +1.5 progress/tick = 80.0 grids/s, matching Heavy body);
    // Half speed (+3 quarter-units/tick = 40.0 grids/s); Retreat (-3*retreat = -40.0 grids/s).
    const i64 dq = diff < 0 ? -3 * cfg.payload.retreat : (diff >= 2 ? 6 : (diff == 1 ? 3 : 0));
    const i64 current=cart_prog_q*10+cart_q_tenths;
    const i64 next=iclamp(current+dq*(cart_slow_remaining()?7:10),0,64000);
    if(next==current)return;
    const i64 old_x=cart_x,old_y=cart_y;
    auto pos=phase_positions();
    auto [nx,ny]=payload_point_fine(next);
    cart_x=nx; cart_y=ny;
    // Moving cover pushes an intersecting body to the nearest legal tangent
    // solution; if every tested contact position is blocked, the cart jams.
    // Roll back the full pose/progress atomically on a jam.
    std::array<int,5> order{0,1,2,3,4};
    std::sort(order.begin(),order.end(),[&](int a,int b){
        return phase_sq(pos[a],{nx,ny})<phase_sq(pos[b],{nx,ny});
    });
    for(int i:order){
        auto& u=units[i];
        if(!u.alive||!payload_inside(u.x,u.y,u.radius))continue;
        i64 d=atan2_mdeg(u.y-ny,u.x-nx);
        // Exact center: prefer the prior normal, then the reversing track vector.
        if(u.x==nx&&u.y==ny) d=(u.x==old_x&&u.y==old_y)
            ? atan2_mdeg(old_y-ny,old_x-nx) : atan2_mdeg(u.y-old_y,u.x-old_x);
        const auto r=cfg.payload.body+u.radius+5;
        bool placed=false;
        // ±3° trial order is mirrored with the contact normal's handedness
        // relative to movement, except a perfectly symmetric pair of exits.
        const i64 cross=(nx-old_x)*(u.y-ny)-(ny-old_y)*(u.x-nx);
        for(int step=0;step<=60&&!placed;++step){
            PhasePoint best{};
            int count=0;
            for(int side=0;side<(step?2:1);++side){
                const i64 sign=(side?-1:1)*(cross<0?-1:1);
                const auto a=norm_mdeg(d+sign*step*3000);
                PhasePoint p{nx+tdiv(r*cos_mdeg(a),TRIG_SCALE),ny+tdiv(r*sin_mdeg(a),TRIG_SCALE)};
                if(!point_legal_for_unit(p.x,p.y,u.radius,u.dash_t>0)||sentry_crosses({u.x,u.y},p,u.radius)||payload_gate_blocks({u.x,u.y},p,u.radius,false)||
                    NavGrid::segment_hits_obstacle(cfg,u.x,u.y,p.x,p.y,u.radius-1,u.dash_t==0)) continue;
                bool ok=true;
                for(int j=0;j<5;++j) if(j!=i&&units[j].alive) {
                    i64 rr=u.radius+units[j].radius;
                    if(phase_sq(p,{units[j].x,units[j].y})<rr*rr) {ok=false; break;}
                }
                if(!ok)continue;
                ++count; if(count==1)best=p;
                if(cross)break;
            }
            if(count==1) {u.x=best.x;u.y=best.y;placed=true;}
        }
        if(!placed) {
            for(int j=0;j<5;++j){units[j].x=pos[j].x;units[j].y=pos[j].y;}
            cart_x=old_x; cart_y=old_y; ++cart_body_block; return;
        }
    }
    cart_prog_q=next/10;
    cart_q_tenths=next%10;
    cart_progress=next/40;
    cart_best=imax(cart_best,cart_progress);
    cfg.zone_x=cart_x;cfg.zone_y=cart_y;
    if(next==64000)cart_finished=t+1;
}
void step_payload_towers() {
    for(size_t j=0;j<cart_towers.size();++j) {
        auto &st=cart_towers[j];auto q=cfg.payload.towers[j];
        auto can=[&](int i) {
            const auto& u=units[i];
            i64 dx=u.x-q[0], dy=u.y-q[1], r=cfg.payload.tower_range;
            return u.alive && u.hp>0 && !u.stealth_t && !in_own_spawn(u) &&
                dx*dx+dy*dy<=r*r &&
                !NavGrid::segment_hits_wall(cfg,q[0],q[1],u.x,u.y,0) &&
                !payload_crosses({q[0],q[1]}, {u.x,u.y},0) && !payload_gate_blocks({q[0],q[1]}, {u.x,u.y},0,true);
        };
        if(st.target>=0 && t>=st.fire) {
            const auto i=st.target;
            if(can(i)) {
                const i64 dir=atan2_mdeg(units[i].y-q[1],units[i].x-q[0]);
                const i64 dmg=apply_damage(-1,i,SRC_OTHER,cfg.payload.tower_damage,dir,false,true,false);
                if(dmg>0){++cart_tower_hits;cart_tower_damage+=dmg;if(units[i].hp<=0)cart_tower_lethal_tick[i]=t;}
            }
            st.target=-1;
        }
        if(st.target>=0 || st.ready>t)continue;
        i64 mn=-1;
        for(int i=0;i<3;++i)if(can(i)){
            auto d=phase_sq({q[0],q[1]},{units[i].x,units[i].y});
            if(mn<0||d<mn) {mn=d;st.target=i;}
            else if(d==mn) st.target=-1; // contested lock, do not give a slot precedence
        }
        if(st.target>=0){st.fire=t+cfg.payload.tower_windup;st.ready=t+cfg.payload.tower_cd;}
    }
}

#include "facilities.inc"
