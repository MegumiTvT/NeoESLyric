#include "view_presentation.h"
#include "installed_fonts.h"
#include "host_theme.h"
#include <algorithm>
#include <iostream>
#include <stdexcept>
using namespace neo;
namespace {int checks=0;void require(bool value,const char* text){++checks;if(!value)throw std::runtime_error(text);}}
int main(){try{
 ViewPresentation view;
 require(view_background_red==13&&view_background_green==17&&view_background_blue==23,"opaque host/controller fallback is #0D1117");
 require(!view.ready&&!view.painted&&!view.visible(true),"new controller hidden before DOM handshake");
 require(!view.visible(false,true),"background fullscreen cannot bypass initial handshake");
 require(!view.first_paint()&&!view.painted,"out-of-order first paint does not bypass bridge handshake");
 view.ready=true;
 require(!view.visible(true),"bridge-ready alone cannot reveal an unpainted WebView");
 require(!view.visible(false,true),"background fullscreen still waits for its first prepared frame");
 require(view.first_paint()&&view.painted&&view.visible(true)&&view.can_focus(true),"first painted visible host reveals controller and permits focus");
 require(!view.visible(false),"prewarmed hidden parent leaves controller hidden");
 require(view.visible(false,true)&&!view.can_focus(false),"fullscreen can keep composing under hidden HWND without becoming focus eligible");
 require(view.visible(true),"resident view reveals synchronously without another navigation");
 require(!view.visible(false)&&view.painted,"hide retains prepared document for reopen");
 view.navigating();
 require(!view.ready&&!view.painted&&!view.visible(true),"reload atomically reinstates both readiness gates");
 require(!view.visible(false,true)&&!view.can_focus(false),"reload suppresses background composition as well as hidden focus");
 view.ready=true;require(!view.visible(true),"reload handshake still waits for its new painted frame");
 view.first_paint();require(view.visible(true),"reload can reveal its prepared replacement");
 const auto fonts=enumerate_installed_fonts();
 require(!fonts.empty(),"Windows EnumFontFamiliesExW returns installed font families");
 require(std::is_sorted(fonts.begin(),fonts.end())&&std::adjacent_find(fonts.begin(),fonts.end())==fonts.end(),"font family list is deterministic and duplicate-free");
 require(std::none_of(fonts.begin(),fonts.end(),[](const auto& name){return name.empty()||name[0]==L'@';}),"font list omits empty and vertical duplicate aliases");
 const HostThemeColors light{RGB(247,248,250),RGB(27,31,38),RGB(0,102,204)};
 const HostThemeColors dark{RGB(13,17,23),RGB(240,243,248),RGB(136,191,255)};
 require(host_color_css(RGB(255,0,0))=="#ff0000","COLORREF red converts without BGR inversion");
 require(host_color_css(RGB(0,17,255))=="#0011ff","COLORREF preserves low channels and leading zeros");
 require(parse_host_color_css("#f7f8fa")==light.background,"CSS parser returns Windows COLORREF");
 require(parse_host_color_css("#88BFFF")==dark.highlight,"CSS parser permits upper-case hex");
 require(!parse_host_color_css("f7f8fa"),"portable color probe rejects missing hash");
 require(!parse_host_color_css("#fff"),"portable color probe rejects short hex");
 require(!parse_host_color_css("#ffffffff"),"portable color probe rejects implicit alpha");
 require(!parse_host_color_css("#gg0011"),"portable color probe rejects malformed channels");
 require(native_view_background(true,true,light)==light.background,"panel host theme uses exact light DUI background");
 require(native_view_background(true,true,dark)==dark.background,"panel host theme uses exact dark DUI background");
 require(native_view_background(true,false,light)==dark.background,"non-host panel retains deep fallback");
 require(native_view_background(false,true,light)==dark.background,"fullscreen retains deep fallback with host theme enabled for panel");
 require(parse_host_color_css(host_color_css(light.text))==light.text,"light text survives native/CSS roundtrip");
 require(parse_host_color_css(host_color_css(dark.highlight))==dark.highlight,"dark highlight survives native/CSS roundtrip");
 require(host_background_changed(RGB(20,20,20),RGB(23,20,20)),"theme sampler accepts a real three-channel-step change");
 require(!host_background_changed(RGB(20,20,20),RGB(22,20,20)),"theme sampler filters two-channel-step noise");
 const DuiThemeColors undefined{light,std::nullopt};
 require(select_host_theme_colors(undefined,RGB(234,216,213),RGB(255,255,255)).background==RGB(234,216,213),"undefined DUI background prefers the adjacent in-process sample");
 const DuiThemeColors explicitColor{light,RGB(247,248,250)};
 require(select_host_theme_colors(explicitColor,RGB(234,216,213),RGB(255,255,255)).background==RGB(247,248,250),"explicit DUI background overrides sampled sibling colour");
 require(select_host_theme_colors(undefined,std::nullopt,RGB(250,249,248)).background==RGB(250,249,248),"sampling failure uses the DUI system-colour fallback");
 std::cout<<"PASS view readiness, reload, resident visibility, installed fonts and host-colour selection: "<<checks<<" checks; fontFamilies="<<fonts.size()<<'\n';return 0;
 }catch(const std::exception& e){std::cerr<<"FAIL "<<e.what()<<'\n';return 1;}}
