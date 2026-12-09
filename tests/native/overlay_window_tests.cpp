#include "overlay_state.h"
#include <iostream>
#include <limits>
#include <stdexcept>
using namespace neo;
namespace {int checks=0;void require(bool ok,const char* text){++checks;if(!ok)throw std::runtime_error(text);}}
int main(){
 try{
  const auto desktop=overlay_load_state(nlohmann::json::object(),true);
  require(!desktop.open&&!desktop.locked&&!desktop.positioned,"desktop starts closed, unlocked, unpositioned");
  require(desktop.geometry.width==920&&desktop.geometry.height==190&&desktop.opacity==1.,"desktop dimensions and pixel-alpha opacity");
  const auto floating=overlay_load_state(nlohmann::json::object(),false);
  require(floating.geometry.width==420&&floating.geometry.height==580&&floating.opacity==.88,"floating default compact size and opacity");
  const auto restored=overlay_load_state({{"open",true},{"locked",true},{"x",-1800},{"y",100},{"width",800},{"height",180}},true);
  require(restored.open&&restored.locked&&restored.positioned&&restored.geometry.x==-1800,"negative-monitor geometry and lock roundtrip");
  const auto roundtrip=overlay_load_state(overlay_save_state(restored),true);
  require(overlay_save_state(roundtrip)==overlay_save_state(restored),"persisted desktop state stable roundtrip");
  const auto unlockedStyle=overlay_desktop_exstyle(0x08000000u,false),lockedStyle=overlay_desktop_exstyle(unlockedStyle,true);
  require((unlockedStyle&0x00200088u)==0x00200088u,"desktop composition/topmost/toolwindow styles present");
  require((lockedStyle&0x20u)!=0,"lock applies WS_EX_TRANSPARENT");
  require(overlay_desktop_exstyle(lockedStyle,false)==unlockedStyle,"unlock removes transparent/input-compatibility bits and restores original composition styles");
  require((lockedStyle&0x00080000u)!=0,"locked desktop has required cross-process input compatibility flag");
  require((unlockedStyle&0x00080020u)==0,"unlocked desktop has neither transparent nor layered input flags");
  require((lockedStyle&0x08000000u)!=0,"style toggling retains unrelated flags");
  auto fitted=overlay_fit_geometry({10000,-10000,20000,20000},{0,0,1920,1040},true);
  require(fitted.x==0&&fitted.y==0&&fitted.width==1920&&fitted.height==1040,"offscreen/oversize geometry fully restored to workarea");
  fitted=overlay_fit_geometry({-1600,40,800,180},{-1920,0,1920,1080},true);
  require(fitted.x==-1600&&fitted.y==40&&fitted.width==800,"valid secondary negative monitor position preserved");
  fitted=overlay_fit_geometry({0,0,1,1},{0,0,1920,1040},false);
  require(fitted.width==280&&fitted.height==220,"floating minimum dimensions enforced");
  fitted=overlay_fit_geometry({0,0,800,800},{0,0,200,100},false);
  require(fitted.width==200&&fitted.height==100,"tiny monitor fits without invalid clamp bounds");
  require(overlay_opacity(-10)==.25&&overlay_opacity(10)==1.&&overlay_opacity(.72)==.72,"opacity clamped and precision retained");
  for(const double value:{std::numeric_limits<double>::quiet_NaN(),std::numeric_limits<double>::infinity()}){
   bool rejected=false;try{overlay_opacity(value);}catch(const std::invalid_argument&){rejected=true;}require(rejected,"nonfinite opacity rejected");
  }
  const auto corrupt=overlay_load_state({{"open","yes"},{"locked",1},{"x",1e100},{"y",0},{"width",-9},{"height","hi"},{"opacity",-1}},false);
  require(!corrupt.open&&!corrupt.locked&&!corrupt.positioned&&corrupt.geometry.width==420&&corrupt.geometry.height==580,"corrupt persisted fields fall back safely");
  require(corrupt.opacity==.25,"stored opacity lower bound");
  require(!overlay_load_state({{"locked",true}},false).locked,"floating window never adopts desktop click-through lock");
  require(overlay_load_state({{"opacity",.1}},true).opacity==1.,"desktop opacity independent from floating transparency");
  require(overlay_resize_hit("left")==10&&overlay_resize_hit("right")==11&&overlay_resize_hit("bottomRight")==17,"native resize edges mapped correctly");
  bool rejected=false;try{overlay_resize_hit("arbitrary");}catch(const std::invalid_argument&){rejected=true;}require(rejected,"invalid native resize code rejected");
  std::cout<<"PASS overlay persistence, lock/unlock styles, monitor recovery, opacity and resizing: "<<checks<<" checks\n";return 0;
 }catch(const std::exception& e){std::cerr<<"FAIL "<<e.what()<<'\n';return 1;}
}
