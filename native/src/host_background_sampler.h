#pragma once
#include <windows.h>
#include <algorithm>
#include <array>
#include <optional>
#include <vector>

namespace neo {
// Render only visible same-process siblings inside the player's main window.
inline std::optional<COLORREF> sample_adjacent_host_background(HWND main,HWND panel) {
 if(!IsWindow(main)||!IsWindow(panel)||IsIconic(main)||!IsWindowVisible(main)||!IsWindowVisible(panel))return {};
 DWORD owner=0;GetWindowThreadProcessId(main,&owner);
 if(owner!=GetCurrentProcessId()||!IsChild(main,panel))return {};
 RECT panelRect{};GetWindowRect(panel,&panelRect);
 struct Candidate {HWND window;RECT rect;int score;bool above;};
 std::vector<Candidate> candidates;
 struct Search {HWND panel;RECT panelRect;DWORD owner;std::vector<Candidate>* out;};
 Search search{panel,panelRect,owner,&candidates};
 EnumChildWindows(main,[](HWND window,LPARAM data)->BOOL {
  auto& s=*reinterpret_cast<Search*>(data);
  if(window==s.panel||IsChild(s.panel,window)||IsChild(window,s.panel)||
     !IsWindowVisible(window)||IsIconic(window))return TRUE;
  DWORD pid=0;GetWindowThreadProcessId(window,&pid);if(pid!=s.owner)return TRUE;
  RECT r{};if(!GetWindowRect(window,&r)||r.right-r.left<24||r.bottom-r.top<24)return TRUE;
  const int horizontal=std::min(r.right,s.panelRect.right)-std::max(r.left,s.panelRect.left);
  const int vertical=std::min(r.bottom,s.panelRect.bottom)-std::max(r.top,s.panelRect.top);
  const int topGap=s.panelRect.top-r.bottom,leftGap=s.panelRect.left-r.right;
  if(topGap>=0&&topGap<=12&&horizontal>=24)s.out->push_back({window,r,topGap*10-horizontal/100,true});
  if(leftGap>=0&&leftGap<=12&&vertical>=24)s.out->push_back({window,r,leftGap*10-vertical/100,false});
  return TRUE;
 },reinterpret_cast<LPARAM>(&search));
 std::sort(candidates.begin(),candidates.end(),[](const Candidate& a,const Candidate& b){return a.score<b.score;});
 HDC screen=GetDC(nullptr);if(!screen)return {};
 std::optional<COLORREF> result;
 for(const auto& item:candidates) {
  RECT client{};GetClientRect(item.window,&client);
  POINT origin{0,0};ClientToScreen(item.window,&origin);
  const int width=client.right,height=client.bottom;
  if(width<24||height<24||width>4096||height>2160)continue;
  HDC dc=CreateCompatibleDC(screen);if(!dc)continue;
  BITMAPINFO info{};info.bmiHeader.biSize=sizeof(BITMAPINFOHEADER);
  info.bmiHeader.biWidth=width;info.bmiHeader.biHeight=-height;
  info.bmiHeader.biPlanes=1;info.bmiHeader.biBitCount=32;info.bmiHeader.biCompression=BI_RGB;
  void* pixels=nullptr;HBITMAP bitmap=CreateDIBSection(screen,&info,DIB_RGB_COLORS,&pixels,nullptr,0);
  if(!bitmap){DeleteDC(dc);continue;}
  HGDIOBJ previous=SelectObject(dc,bitmap);
  const COLORREF sentinel=RGB(255,0,255);
  RECT entire{0,0,width,height};HBRUSH fill=CreateSolidBrush(sentinel);
  FillRect(dc,&entire,fill);DeleteObject(fill);
  auto collect=[&](){
   std::vector<COLORREF> colors;
   const int spanStart=item.above?std::max(item.rect.left,search.panelRect.left):std::max(item.rect.top,search.panelRect.top);
   const int spanEnd=item.above?std::min(item.rect.right,search.panelRect.right):std::min(item.rect.bottom,search.panelRect.bottom);
   for(int offset:{8,12,16})for(int step=1;step<=7;++step){
    const int along=spanStart+(spanEnd-spanStart)*step/8;
    const int x=item.above?along-origin.x:item.rect.right-offset-origin.x;
    const int y=item.above?item.rect.bottom-offset-origin.y:along-origin.y;
    if(x<0||y<0||x>=width||y>=height)continue;
    const auto pixel=reinterpret_cast<const unsigned*>(pixels)[y*width+x];
    const COLORREF color=RGB((pixel>>16)&255,(pixel>>8)&255,pixel&255);
    if(color!=sentinel)colors.push_back(color);
   }
   return colors;
  };
  bool rendered=PrintWindow(item.window,dc,PW_RENDERFULLCONTENT)!=FALSE;
  auto colors=rendered?collect():std::vector<COLORREF>{};
  // Some custom windows report PrintWindow success while leaving the DC blank.
  // Retry using only their synchronous WM_PRINTCLIENT implementation.
  if(colors.size()<9){
   fill=CreateSolidBrush(sentinel);FillRect(dc,&entire,fill);DeleteObject(fill);
   DWORD_PTR ignored=0;rendered=SendMessageTimeoutW(item.window,WM_PRINTCLIENT,
    reinterpret_cast<WPARAM>(dc),PRF_CLIENT|PRF_CHILDREN,SMTO_ABORTIFHUNG,100,&ignored)!=0;
   if(rendered)colors=collect();
  }
  SelectObject(dc,previous);DeleteObject(bitmap);DeleteDC(dc);
  if(colors.size()<9)continue;
  std::array<std::vector<int>,3> channels;
  for(auto c:colors){channels[0].push_back(GetRValue(c));channels[1].push_back(GetGValue(c));channels[2].push_back(GetBValue(c));}
  std::array<int,3> median{};
  for(int i=0;i<3;++i){auto& values=channels[i];std::nth_element(values.begin(),values.begin()+values.size()/2,values.end());median[i]=values[values.size()/2];}
  int agreeing=0;
  for(auto c:colors)if(abs(GetRValue(c)-median[0])<=12&&abs(GetGValue(c)-median[1])<=12&&abs(GetBValue(c)-median[2])<=12)++agreeing;
  if(agreeing*2<static_cast<int>(colors.size()))continue;
  result=RGB(median[0],median[1],median[2]);break;
 }
 ReleaseDC(nullptr,screen);
 return result;
}
}
