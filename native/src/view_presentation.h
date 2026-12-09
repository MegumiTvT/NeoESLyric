#pragma once
namespace neo {
// A navigation never exposes WebView's unpainted default surface.  The Win32
// parent paints these exact opaque sRGB channels until the page is prepared.
inline constexpr unsigned char view_background_red=13;
inline constexpr unsigned char view_background_green=17;
inline constexpr unsigned char view_background_blue=23;
struct ViewPresentation {
 bool ready=false,painted=false;
 void navigating(){ready=false;painted=false;}
 bool first_paint(){if(!ready)return false;painted=true;return true;}
 // Only resident fullscreen opts into background composition. Its ancestor HWND
 // remains SW_HIDE; document readiness and interactive focus stay separate.
 bool visible(bool hostVisible,bool keepRendering=false)const{return ready&&painted&&(hostVisible||keepRendering);}
 bool can_focus(bool hostVisible)const{return ready&&painted&&hostVisible;}
};
}
