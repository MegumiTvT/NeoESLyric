#include "host_background_sampler.h"
#include "host_theme.h"
#include <iostream>
#include <stdexcept>
using namespace neo;
namespace { void require(bool value,const char* message){if(!value)throw std::runtime_error(message);}
LRESULT CALLBACK surface_proc(HWND hwnd,UINT message,WPARAM w,LPARAM l){
 if(message==WM_ERASEBKGND||message==WM_PRINTCLIENT||message==WM_PAINT){
  HDC dc=reinterpret_cast<HDC>(w);PAINTSTRUCT paint{};
  if(message==WM_PAINT)dc=BeginPaint(hwnd,&paint);
  RECT bounds{};GetClientRect(hwnd,&bounds);HBRUSH brush=CreateSolidBrush(RGB(234,216,213));FillRect(dc,&bounds,brush);DeleteObject(brush);
  if(message==WM_PAINT)EndPaint(hwnd,&paint);return 1;
 }
 return DefWindowProcW(hwnd,message,w,l);
}
}
int main(){try{
 HINSTANCE instance=GetModuleHandleW(nullptr);WNDCLASSW cls{};cls.lpfnWndProc=surface_proc;cls.hInstance=instance;cls.lpszClassName=L"NeoThemeSamplerTest";
 require(RegisterClassW(&cls)!=0,"test window class registers");
 HWND main=CreateWindowExW(0,cls.lpszClassName,L"main",WS_OVERLAPPEDWINDOW,100,100,900,650,nullptr,nullptr,instance,nullptr);
 require(IsWindow(main),"same-process player main window is created");
 HWND sibling=CreateWindowExW(0,cls.lpszClassName,L"pink sibling",WS_CHILD,0,0,440,76,main,nullptr,instance,nullptr);
 HWND panel=CreateWindowExW(0,cls.lpszClassName,L"lyric panel",WS_CHILD,0,80,440,360,main,nullptr,instance,nullptr);
 require(IsWindow(sibling)&&IsWindow(panel),"adjacent sibling and panel are created");
 ShowWindow(main,SW_SHOWNOACTIVATE);ShowWindow(sibling,SW_SHOWNOACTIVATE);ShowWindow(panel,SW_SHOWNOACTIVATE);UpdateWindow(main);UpdateWindow(sibling);
 const auto sampled=sample_adjacent_host_background(main,panel);
 require(sampled.has_value(),"visible adjacent same-process sibling background is sampled");
 require(*sampled==RGB(234,216,213),"multi-point median returns exact pastel-pink sibling colour");
 HWND occluder=CreateWindowExW(WS_EX_TOPMOST,cls.lpszClassName,L"occluder",WS_POPUP,100,100,440,76,nullptr,nullptr,instance,nullptr);
 require(IsWindow(occluder),"test occluder is created");ShowWindow(occluder,SW_SHOWNOACTIVATE);SetWindowPos(occluder,HWND_TOPMOST,100,100,440,76,SWP_NOACTIVATE|SWP_SHOWWINDOW);
 const auto occluded=sample_adjacent_host_background(main,panel);
 require(occluded&&*occluded==RGB(234,216,213),"occlusion does not change same-process PrintWindow colour");
 const DuiThemeColors undefined{{RGB(255,255,255),RGB(0,0,0),RGB(0,102,204)},std::nullopt};
 const auto selected=select_host_theme_colors(undefined,occluded,RGB(255,255,255));
 require(selected.background==RGB(234,216,213),"undefined DUI colour uses adjacent rendered theme colour");
 const DuiThemeColors explicitDui{{RGB(17,34,51),RGB(0,0,0),RGB(0,102,204)},RGB(17,34,51)};
 require(select_host_theme_colors(explicitDui,occluded,RGB(255,255,255)).background==RGB(17,34,51),"explicit DUI colour takes priority over neighbour sampling");
 require(host_background_changed(RGB(0,0,0),RGB(3,0,0))&&!host_background_changed(RGB(0,0,0),RGB(2,0,0)),"theme refresh ignores sub-threshold channel jitter");
 ShowWindow(main,SW_MINIMIZE);
 require(!sample_adjacent_host_background(main,panel),"minimized main window safely disables sibling sampling");
 DestroyWindow(occluder);DestroyWindow(main);
 std::cout<<"PASS same-process adjacent theme sampling and selection: 8 checks; sample=#ead8d5; occluded=#ead8d5\n";return 0;
}catch(const std::exception& error){std::cerr<<"FAIL "<<error.what()<<'\n';return 1;}}
