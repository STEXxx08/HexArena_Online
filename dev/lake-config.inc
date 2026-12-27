struct LakeGrass {i64 x,y,rx,ry;};
struct LakeConfig {
 bool on=false, mortar=true, bushes=true, equal_edge_spawns=false;
 int mortar_lead=0;
 int mortar_impact_delay()const{return mortar_lead+60;}
 i64 cx=0,cy=6000,inner=21700,outer=45000,bridge_half=4700,mx=-13300,my=19000;
 std::array<i64,3> angles{90000,210000,330000};
 std::array<i64,3> bc{0,-8660,8660},bs{10000,-5000,-5000};
 void bridges(i64 n,i64 sw,i64 se){
  angles={n,sw,se};for(int k=0;k<3;++k){bc[k]=cos_mdeg(angles[k]);bs[k]=sin_mdeg(angles[k]);}
 }
 std::vector<LakeGrass> grass;
 int bridge(i64 x,i64 y,i64 r)const{
  x-=cx;y-=cy;
  for(int k=0;k<3;++k)if(x*bc[k]+y*bs[k]>=0&&iabs(-x*bs[k]+y*bc[k])<=(bridge_half-r)*10000)return k;
  return -1;
 }
 bool wet(i64 x,i64 y,i64 r)const{
  if(!on)return false;const i64 dx=x-cx,dy=y-cy,d=dx*dx+dy*dy;
  return d>(inner-r)*(inner-r)&&d<(outer+r)*(outer+r)&&bridge(x,y,r)<0;
 }
 int bush(i64 x,i64 y)const{
  if(!on||!bushes)return -1;
  for(int i=0;i<(int)grass.size();++i){auto e=grass[i];i64 dx=x-e.x,dy=y-e.y;
   if(iabs(dx)>e.rx||iabs(dy)>e.ry)continue;
   if(dx*dx*e.ry*e.ry+dy*dy*e.rx*e.rx<=e.rx*e.rx*e.ry*e.ry)return i;}
  return -1;
 }
};
