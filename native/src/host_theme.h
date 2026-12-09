#pragma once
#include <windows.h>
#include <optional>
#include <string>
#include "view_presentation.h"
namespace neo {
enum class HostBackgroundSource { Pending, Dui, Sampled, System, Synthetic };
inline const char* host_background_source_name(HostBackgroundSource source) {
 switch(source) {
 case HostBackgroundSource::Dui: return "dui";
 case HostBackgroundSource::Sampled: return "sampled";
 case HostBackgroundSource::System: return "system";
 case HostBackgroundSource::Synthetic: return "synthetic";
 default: return "pending";
 }
}
struct HostThemeColors {
 COLORREF background=RGB(view_background_red,view_background_green,view_background_blue);
 COLORREF text=RGB(240,243,248),highlight=RGB(136,191,255);
};
struct DuiThemeColors {
 HostThemeColors fallback;
 std::optional<COLORREF> backgroundOverride;
};
inline bool host_background_changed(COLORREF previous,COLORREF next) {
 const auto changed=[](int a,int b){return a-b>2||b-a>2;};
 return changed(GetRValue(previous),GetRValue(next))||
        changed(GetGValue(previous),GetGValue(next))||
        changed(GetBValue(previous),GetBValue(next));
}
inline HostThemeColors select_host_theme_colors(const DuiThemeColors& dui,
                                                std::optional<COLORREF> sampled,
                                                COLORREF systemFallback) {
 auto selected=dui.fallback;
 selected.background=dui.backgroundOverride.value_or(sampled.value_or(systemFallback));
 return selected;
}
// ui_element_instance_callback::query_color returns Windows COLORREF (BGR),
// while CSS and WebView2 expose RGB. Keep the conversion shared and explicit.
inline std::string host_color_css(COLORREF color){
 constexpr char hex[]="0123456789abcdef";std::string value="#000000";
 const BYTE channels[]={GetRValue(color),GetGValue(color),GetBValue(color)};
 for(unsigned i=0;i<3;++i){value[1+i*2]=hex[channels[i]>>4];value[2+i*2]=hex[channels[i]&15];}
 return value;
}
inline std::optional<COLORREF> parse_host_color_css(const std::string& value){
 if(value.size()!=7||value[0]!='#')return {};
 unsigned rgb=0;for(unsigned i=1;i<7;++i){const char c=value[i];unsigned n;
  if(c>='0'&&c<='9')n=c-'0';else if(c>='a'&&c<='f')n=c-'a'+10;else if(c>='A'&&c<='F')n=c-'A'+10;else return {};
  rgb=(rgb<<4)|n;
 }return RGB((rgb>>16)&255,(rgb>>8)&255,rgb&255);
}
inline COLORREF native_view_background(bool panel,bool hostTheme,const HostThemeColors& colors){
 return panel&&hostTheme?colors.background:RGB(view_background_red,view_background_green,view_background_blue);
}
}
