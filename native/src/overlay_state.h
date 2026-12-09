#pragma once
#include <nlohmann/json.hpp>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <string>
#include <stdexcept>

namespace neo {
// SDK-independent policy shared by the real windows and native regression tests.
struct OverlayGeometry { int x=0,y=0,width=0,height=0; };
struct OverlayState {
 bool open=false,locked=false,positioned=false;
 double opacity=.88;
 OverlayGeometry geometry{};
};
inline int overlay_integer(const nlohmann::json& value,const char* key,int fallback,int minimum,int maximum){
 const auto it=value.find(key);
 if(it==value.end()||!it->is_number())return fallback;
 const double number=it->get<double>();
 if(!std::isfinite(number)||number<minimum||number>maximum)return fallback;
 return static_cast<int>(std::lround(number));
}
inline double overlay_opacity(double value){
 if(!std::isfinite(value))throw std::invalid_argument("窗口透明度需要有限数值");
 return std::clamp(value,.25,1.);
}
inline OverlayState overlay_load_state(const nlohmann::json& value,bool desktop){
 OverlayState state;state.opacity=desktop?1.:.88;
 state.geometry.width=desktop?920:420;state.geometry.height=desktop?190:580;
 if(!value.is_object())return state;
 if(value.contains("open")&&value["open"].is_boolean())state.open=value["open"].get<bool>();
 if(desktop&&value.contains("locked")&&value["locked"].is_boolean())state.locked=value["locked"].get<bool>();
 state.geometry.x=overlay_integer(value,"x",0,-100000,100000);
 state.geometry.y=overlay_integer(value,"y",0,-100000,100000);
 state.positioned=value.contains("x")&&value["x"].is_number()&&value.contains("y")&&value["y"].is_number()
  &&std::isfinite(value["x"].get<double>())&&std::isfinite(value["y"].get<double>())
  &&std::abs(value["x"].get<double>())<=100000&&std::abs(value["y"].get<double>())<=100000;
 state.geometry.width=overlay_integer(value,"width",state.geometry.width,desktop?320:280,8192);
 state.geometry.height=overlay_integer(value,"height",state.geometry.height,desktop?100:220,8192);
 if(!desktop&&value.contains("opacity")&&value["opacity"].is_number()){
  const double opacity=value["opacity"].get<double>();if(std::isfinite(opacity))state.opacity=overlay_opacity(opacity);
 }
 return state;
}
inline nlohmann::json overlay_save_state(const OverlayState& state){
 return {{"open",state.open},{"locked",state.locked},{"opacity",state.opacity},
  {"x",state.geometry.x},{"y",state.geometry.y},{"width",state.geometry.width},{"height",state.geometry.height}};
}
inline OverlayGeometry overlay_fit_geometry(OverlayGeometry value,OverlayGeometry work,bool desktop){
 const int availableWidth=std::max(1,work.width),availableHeight=std::max(1,work.height);
 value.width=std::clamp(value.width,std::min(desktop?320:280,availableWidth),availableWidth);
 value.height=std::clamp(value.height,std::min(desktop?100:220,availableHeight),availableHeight);
 value.x=std::clamp(value.x,work.x,work.x+availableWidth-value.width);
 value.y=std::clamp(value.y,work.y,work.y+availableHeight-value.height);
 return value;
}
inline std::uint32_t overlay_desktop_exstyle(std::uint32_t existing,bool locked){
 // Always use GPU composition. LAYERED is an input hit-test compatibility
 // flag only while locked; no COLORKEY, SetLayeredWindowAttributes or bitmap upload.
 existing|=0x00200000u|0x00000008u|0x00000080u;
 return locked?existing|0x00080020u:existing&~0x00080020u;
}
inline int overlay_resize_hit(const std::string& edge){
 // Values are the documented Win32 HT* resize codes, kept SDK-independent here.
 if(edge=="left")return 10;if(edge=="right")return 11;
 if(edge=="top")return 12;if(edge=="topLeft")return 13;if(edge=="topRight")return 14;
 if(edge=="bottom")return 15;if(edge=="bottomLeft")return 16;if(edge=="bottomRight")return 17;
 throw std::invalid_argument("窗口缩放方向无效");
}
}
