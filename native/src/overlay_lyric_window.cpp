#include "host.h"
#include "overlay_lyric_window.h"
#include "mainmenu_contract.h"
#include <windowsx.h>
#include <algorithm>
#include <stdexcept>

namespace neo {
namespace {
constexpr UINT_PTR saveTimer=0x4e454f42;
UINT_PTR startupTimer=0;
bool quitting=false;
void publish_state(){if(!quitting)broadcast_message(overlay_window_state());}
OverlayGeometry from_rect(const RECT& r){return {r.left,r.top,r.right-r.left,r.bottom-r.top};}
json rect_json(const OverlayGeometry& r){return {r.x,r.y,r.x+r.width,r.y+r.height};}
}
DesktopLyricWindow& DesktopLyricWindow::instance(){static DesktopLyricWindow value;return value;}
FloatingLyricWindow& FloatingLyricWindow::instance(){static FloatingLyricWindow value;return value;}
void OverlayLyricWindow::ensure_state(){
 if(loaded_)return;loaded_=true;
 const auto settings=service().settings();
 const auto all=settings.value("overlayWindows",json::object());
 state_=overlay_load_state(all.is_object()?all.value(mode(),json::object()):json::object(),desktop_);
 persisted_=state_;
}
void OverlayLyricWindow::capture_geometry(){
 if(!IsWindow(window_)||positioning_)return;
 RECT r{};if(GetWindowRect(window_,&r)){state_.geometry=from_rect(r);state_.positioned=true;}
}
void OverlayLyricWindow::persist(){
 if(!loaded_)return;
 capture_geometry();
 try{service().settings({{"overlayWindows",{{mode(),overlay_save_state(state_)}}}});persisted_=state_;}
 catch(const std::exception& e){log_event({{"event","overlay_persist_error"},{"viewMode",mode()},{"message",e.what()}});}
}
void OverlayLyricWindow::schedule_save(){if(IsWindow(window_)&&!closing_&&!positioning_)SetTimer(window_,saveTimer,180,nullptr);}
void OverlayLyricWindow::fit_monitor(bool initial){
 if(!IsWindow(window_))return;
 auto geometry=state_.geometry;
 MONITORINFO monitor{sizeof(monitor)};
 RECT intended{geometry.x,geometry.y,geometry.x+geometry.width,geometry.y+geometry.height};
 const auto target=state_.positioned?MonitorFromRect(&intended,MONITOR_DEFAULTTONEAREST):MonitorFromWindow(core_api::get_main_window(),MONITOR_DEFAULTTONEAREST);
 if(!GetMonitorInfoW(target,&monitor))return;
 const auto work=from_rect(monitor.rcWork);
 if(initial&&!state_.positioned){
  geometry.x=desktop_?work.x+(work.width-geometry.width)/2:work.x+work.width-geometry.width-32;
  geometry.y=desktop_?work.y+work.height-geometry.height-40:work.y+(work.height-geometry.height)/2;
 }
 geometry=overlay_fit_geometry(geometry,work,desktop_);
 positioning_=true;
 SetWindowPos(window_,HWND_TOPMOST,geometry.x,geometry.y,geometry.width,geometry.height,SWP_NOACTIVATE);
 positioning_=false;state_.geometry=geometry;state_.positioned=true;resize();
}
void OverlayLyricWindow::resize(){
 if(!panel_||!IsWindow(window_))return;
 panel_->resize_host();
}
void OverlayLyricWindow::create_hidden(){
 if(quitting||(window_&&IsWindow(window_)))return;
 ensure_state();
 static const bool registered=[](){
  for(const auto* name:{L"NeoESLyricDesktop",L"NeoESLyricFloating"}){
   WNDCLASSW c{};c.lpfnWndProc=wndproc;c.hInstance=core_api::get_my_instance();c.lpszClassName=name;c.hCursor=LoadCursor(nullptr,IDC_ARROW);
   // Desktop has no GDI backing bitmap/brush; all pixels come from the alpha composition tree.
   c.hbrBackground=nullptr;
   if(!RegisterClassW(&c)&&GetLastError()!=ERROR_CLASS_ALREADY_EXISTS)return false;
  }return true;
 }();
 if(!registered)throw std::runtime_error("注册歌词窗口失败");
 DWORD exStyle=desktop_?overlay_desktop_exstyle(0,state_.locked):WS_EX_NOREDIRECTIONBITMAP|WS_EX_TOPMOST|WS_EX_TOOLWINDOW;
 const auto geometry=state_.geometry;
 window_=CreateWindowExW(exStyle,desktop_?L"NeoESLyricDesktop":L"NeoESLyricFloating",desktop_?L"NeoESLyric 桌面歌词":L"NeoESLyric 悬浮歌词",
  WS_POPUP|WS_CLIPCHILDREN,geometry.x,geometry.y,geometry.width,geometry.height,nullptr,nullptr,core_api::get_my_instance(),this);
 if(!window_)throw std::runtime_error("创建歌词窗口失败");
 try{
  fit_monitor(true);
  panel_=std::make_shared<LyricPanelWindow>(std::string("overlay/")+mode(),mode());
  panel_->create(window_);resize();
 }catch(...){close(true);throw;}
}
void OverlayLyricWindow::prewarm(){
 if(!desktop_||quitting)return;
 ensure_state();
 if(window_&&IsWindow(window_))return;
 create_hidden();
 log_event({{"event","overlay_prewarmed"},{"viewMode",mode()},{"hwnd",(uint64_t)(uintptr_t)window_}});
}
void OverlayLyricWindow::open(){
 ensure_state();
 if(is_open()){ShowWindow(window_,SW_SHOWNOACTIVATE);SetWindowPos(window_,HWND_TOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE);if(panel_)panel_->update_visibility();return;}
 if(quitting)return;
 const bool wasWarm=window_&&IsWindow(window_);
 if(!wasWarm)create_hidden();
 else fit_monitor(false);
 visible_=true;state_.open=true;persist();
 ShowWindow(window_,SW_SHOWNOACTIVATE);
 SetWindowPos(window_,HWND_TOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE);
 if(panel_){panel_->update_visibility();panel_->sync(true);}
 log_event({{"event","overlay_opened"},{"viewMode",mode()},{"hwnd",(uint64_t)(uintptr_t)window_},{"locked",state_.locked},{"warm",wasWarm}});
 publish_state();
}
void OverlayLyricWindow::hide(){
 if(closing_)return;ensure_state();
 if(IsWindow(window_)){KillTimer(window_,saveTimer);capture_geometry();}
 visible_=false;state_.open=false;persist();
 if(IsWindow(window_))ShowWindow(window_,SW_HIDE);
 if(panel_)panel_->update_visibility();
 log_event({{"event","overlay_hidden"},{"viewMode",mode()},{"hwnd",(uint64_t)(uintptr_t)window_}});
 publish_state();
}
void OverlayLyricWindow::close(bool preserveOpen){
 if(closing_)return;ensure_state();closing_=true;shuttingDown_=preserveOpen;
 const auto window=window_;
 if(IsWindow(window)){KillTimer(window,saveTimer);capture_geometry();}
 visible_=false;
 if(!preserveOpen)state_.open=false;
 persist();
 if(panel_)panel_->shutdown();panel_.reset();
 if(IsWindow(window))DestroyWindow(window);
 window_=nullptr;closing_=false;shuttingDown_=false;
 if(window)log_event({{"event","overlay_closed"},{"viewMode",mode()},{"preserveOpen",preserveOpen}});
 publish_state();
}
void OverlayLyricWindow::ensure_closed(){
 ensure_state();
 if(mainmenu_contract::ensure_close_action(is_open())==mainmenu_contract::EnsureCloseAction::noOp){
  log_event({{"event","overlay_ensure_closed_noop"},{"viewMode",mode()}});
  return;
 }
 PostMessageW(window_,WM_CLOSE,0,0);
}
void OverlayLyricWindow::set_locked(bool locked){
 ensure_state();if(!desktop_)return;
 state_.locked=locked;
 if(IsWindow(window_)){
  const auto oldStyle=(std::uint32_t)GetWindowLongPtrW(window_,GWL_EXSTYLE);
  SetLastError(0);const auto result=SetWindowLongPtrW(window_,GWL_EXSTYLE,overlay_desktop_exstyle(oldStyle,locked));
  if(!result&&GetLastError())throw std::runtime_error("切换桌面歌词穿透样式失败");
  SetWindowPos(window_,HWND_TOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE|SWP_FRAMECHANGED);
  if(locked&&GetCapture()==window_)ReleaseCapture();
 }
 persist();publish_state();
 log_event({{"event","desktop_lock_changed"},{"locked",locked},{"hwnd",(uint64_t)(uintptr_t)window_}});
}
void OverlayLyricWindow::set_opacity(double opacity){
 ensure_state();if(desktop_)throw std::invalid_argument("桌面歌词保持逐像素透明");
 state_.opacity=overlay_opacity(opacity);persist();publish_state();
}
void OverlayLyricWindow::command(const json& request){
 ensure_state();
 const auto action=request.value("action",std::string());
 if(action=="open")open();
 else if(action=="close"){if(is_open())PostMessageW(window_,WM_CLOSE,0,0);else{state_.open=false;persist();publish_state();}}
 else if(action=="toggle"){if(is_open())PostMessageW(window_,WM_CLOSE,0,0);else open();}
 else if(action=="lock")set_locked(true);
 else if(action=="unlock")set_locked(false);
 else if(action=="toggle_lock")set_locked(!state_.locked);
 else if(action=="opacity"){
  if(!request.contains("value")||!request["value"].is_number())throw std::invalid_argument("窗口透明度需要数值");
  set_opacity(request["value"].get<double>());
 }else if(action=="drag"||action=="resize"){
  if(!is_open()||(desktop_&&state_.locked))return;
  const int hit=action=="drag"?HTCAPTION:overlay_resize_hit(request.value("edge",std::string()));
  ReleaseCapture();POINT point{};GetCursorPos(&point);
  // Post after WebMessageReceived returns, so the native move/size loop cannot reenter the bridge callback.
  PostMessageW(window_,WM_NCLBUTTONDOWN,hit,MAKELPARAM(point.x,point.y));
 }else throw std::invalid_argument("歌词窗口操作无效");
}
json OverlayLyricWindow::diagnostic(){
 ensure_state();capture_geometry();
 const auto geometry=state_.geometry;
 json result={{"open",is_open()},{"isOpen",is_open()},{"locked",state_.locked},{"opacity",state_.opacity},
  {"hwnd",(uint64_t)(uintptr_t)window_},{"rootHwnd",(uint64_t)(uintptr_t)window_},{"viewMode",mode()},
  {"panelId",panel_?panel_->id():std::string()},{"bounds",rect_json(geometry)},{"rect",rect_json(geometry)},
  {"geometry",{{"x",geometry.x},{"y",geometry.y},{"width",geometry.width},{"height",geometry.height}}},
  {"persisted",overlay_save_state(persisted_)},
  {"style",is_open()?(std::uint32_t)GetWindowLongPtrW(window_,GWL_STYLE):0u},
  {"inputEnabled",is_open()?IsWindowEnabled(window_)!=FALSE:true},
  {"exStyle",is_open()?(std::uint32_t)GetWindowLongPtrW(window_,GWL_EXSTYLE):0u}};
 if(panel_){
  const auto view=panel_->diagnostic();
  for(const auto* key:{"environmentIdentity","browserProcessId","compositionEnabled","defaultBackgroundAlpha","ready"})if(view.contains(key))result[key]=view[key];
  result["view"]=view;
 }
 return result;
}
LRESULT CALLBACK OverlayLyricWindow::wndproc(HWND h,UINT m,WPARAM w,LPARAM l){
 auto self=(OverlayLyricWindow*)GetWindowLongPtrW(h,GWLP_USERDATA);
 if(m==WM_NCCREATE){self=(OverlayLyricWindow*)((CREATESTRUCTW*)l)->lpCreateParams;self->window_=h;SetWindowLongPtrW(h,GWLP_USERDATA,(LONG_PTR)self);}
 if(!self)return DefWindowProcW(h,m,w,l);
 try{
  if(m==WM_CLOSE){if(self->desktop_&&!quitting)self->hide();else self->close();return 0;}
  if(m==WM_SHOWWINDOW){if(self->panel_)self->panel_->update_visibility();return 0;}
  if(m==WM_ERASEBKGND)return 1;
  if(m==WM_NCHITTEST){
   if(self->desktop_&&self->state_.locked)return HTTRANSPARENT;
   RECT rect{};GetWindowRect(h,&rect);const int x=GET_X_LPARAM(l),y=GET_Y_LPARAM(l);
   const UINT dpi=GetDpiForWindow(h);const int border=std::max(6,MulDiv(7,(int)dpi,96));
   const bool left=x<rect.left+border,right=x>=rect.right-border,top=y<rect.top+border,bottom=y>=rect.bottom-border;
   if(top)return left?HTTOPLEFT:right?HTTOPRIGHT:HTTOP;
   if(bottom)return left?HTBOTTOMLEFT:right?HTBOTTOMRIGHT:HTBOTTOM;
   if(left)return HTLEFT;if(right)return HTRIGHT;
   return HTCLIENT;
  }
  if(m==WM_MOUSEACTIVATE&&self->desktop_)return MA_NOACTIVATE;
  if(m==WM_GETMINMAXINFO){
   const UINT dpi=GetDpiForWindow(h);auto info=(MINMAXINFO*)l;
   info->ptMinTrackSize={MulDiv(self->desktop_?320:280,(int)dpi,96),MulDiv(self->desktop_?100:220,(int)dpi,96)};
   return 0;
  }
  if(m==WM_SIZE){self->resize();self->schedule_save();}
  if(m==WM_MOVE){self->schedule_save();}
  if(m==WM_EXITSIZEMOVE){self->capture_geometry();self->fit_monitor();self->persist();publish_state();return 0;}
  if(m==WM_DPICHANGED){
   if(l){self->state_.geometry=from_rect(*(RECT*)l);self->state_.positioned=true;}self->fit_monitor();self->schedule_save();return 0;
  }
  if(m==WM_DISPLAYCHANGE){self->capture_geometry();self->fit_monitor();self->schedule_save();return 0;}
  if(m==WM_TIMER&&w==saveTimer){KillTimer(h,saveTimer);self->persist();publish_state();return 0;}
  if(m==WM_DESTROY){
   if(!self->closing_){if(self->panel_)self->panel_->shutdown();self->panel_.reset();self->visible_=false;if(!self->shuttingDown_)self->state_.open=false;self->persist();}
   self->window_=nullptr;return 0;
  }
  if(m==WM_NCDESTROY){SetWindowLongPtrW(h,GWLP_USERDATA,0);return DefWindowProcW(h,m,w,l);}
  if(self->panel_){bool handled=false;const auto result=self->panel_->composition_message(m,w,l,handled);if(handled)return result;}
 }catch(const std::exception& e){log_event({{"event","overlay_window_error"},{"viewMode",self->mode()},{"message",e.what()}});}
 return DefWindowProcW(h,m,w,l);
}
void overlay_command(const json& request){
 if(!request.is_object()||!request.contains("target")||!request["target"].is_string())throw std::invalid_argument("需要歌词窗口类型");
 const auto target=request["target"].get<std::string>();
 if(target=="desktop")DesktopLyricWindow::instance().command(request);
 else if(target=="floating")FloatingLyricWindow::instance().command(request);
 else throw std::invalid_argument("歌词窗口类型无效");
}
json overlay_window_state(){return {{"type","window_state"},{"desktop",DesktopLyricWindow::instance().diagnostic()},{"floating",FloatingLyricWindow::instance().diagnostic()}};}
void restore_overlays(){
 if(quitting)return;
 for(const auto* mode:{"desktop","floating"}){
  const auto settings=service().settings();const auto all=settings.value("overlayWindows",json::object());
  const auto state=overlay_load_state(all.is_object()?all.value(mode,json::object()):json::object(),std::string(mode)=="desktop");
  if(state.open)try{overlay_command({{"target",mode},{"action","open"}});}catch(const std::exception& e){log_event({{"event","overlay_restore_error"},{"viewMode",mode},{"message",e.what()}});}
 }
}
void shutdown_overlays(){
 quitting=true;if(startupTimer){KillTimer(nullptr,startupTimer);startupTimer=0;}
 DesktopLyricWindow::instance().close(true);FloatingLyricWindow::instance().close(true);
}
class OverlayLifecycle:public initquit{
public:
 void on_init()override{
  quitting=false;
  startupTimer=SetTimer(nullptr,0,800,[](HWND,UINT,UINT_PTR timer,DWORD){KillTimer(nullptr,timer);startupTimer=0;restore_overlays();});
 }
 void on_quit()override{shutdown_overlays();}
};
static initquit_factory_t<OverlayLifecycle> lifecycle;

// Always available under View, and assignable to foobar2000 local/global shortcuts.
static mainmenu_group_popup_factory overlayGroup(mainmenu_contract::parentGuid,mainmenu_groups::view,mainmenu_commands::sort_priority_base,"NeoESLyric");
class OverlayMenuCommands:public mainmenu_commands{
public:
 t_uint32 get_command_count()override{return (t_uint32)mainmenu_contract::commandGuids.size();}
 GUID get_command(t_uint32 index)override{return mainmenu_contract::commandGuids[index<mainmenu_contract::commandGuids.size()?index:0];}
 void get_name(t_uint32 index,pfc::string_base& out)override{
  static const char* names[]={"桌面歌词（开关）","锁定/解锁桌面歌词","解锁桌面歌词","悬浮歌词（开关）",
   "确保进入全屏歌词","确保打开桌面歌词并启用罗马音","确保关闭桌面歌词"};
  out=names[index<mainmenu_contract::commandGuids.size()?index:0];
 }
 bool get_description(t_uint32 index,pfc::string_base& out)override{
  static const char* descriptions[]={"打开或关闭 NeoESLyric 桌面歌词","锁定或解锁桌面歌词鼠标操作",
   "恢复桌面歌词鼠标操作，也可为此命令配置全局快捷键","打开或关闭 NeoESLyric 悬浮歌词",
   "确保全屏歌词保持打开并可见","确保桌面歌词打开且仅将桌面注音切换为全标罗马音","确保桌面歌词关闭；重复执行不会重新打开"};
  out=descriptions[index<mainmenu_contract::commandGuids.size()?index:0];return true;
 }
 GUID get_parent()override{return mainmenu_contract::parentGuid;}
 bool get_display(t_uint32 index,pfc::string_base& out,t_uint32& flags)override{
  get_name(index,out);flags=0;
  if(index==mainmenu_contract::ensureFullscreenOpen){
   const auto fullscreen=FullscreenLyricWindow::instance().diagnostic();
   if(mainmenu_contract::checked_for_open_state(fullscreen.value("isOpen",false)))flags|=flag_checked;
   return true;
  }
  const auto state=overlay_window_state();
  if((index==mainmenu_contract::desktopToggle&&mainmenu_contract::checked_for_open_state(state["desktop"].value("open",false)))||
     (index==mainmenu_contract::desktopLockToggle&&state["desktop"].value("locked",false))||
     (index==mainmenu_contract::floatingToggle&&state["floating"].value("open",false)))flags|=flag_checked;
  return true;
 }
 void execute(t_uint32 index,ctx_t)override{
  try{
   if(index<4){overlay_command({{"target",index==mainmenu_contract::floatingToggle?"floating":"desktop"},
     {"action",index==mainmenu_contract::desktopLockToggle?"toggle_lock":index==mainmenu_contract::desktopUnlock?"unlock":"toggle"}});return;}
   if(index==mainmenu_contract::ensureFullscreenOpen){
    const auto owner=panel_for_menu_command();
    if(!mainmenu_contract::owner_is_usable(owner&&IsWindow(owner->hwnd()))){
     log_event({{"event","card_command_owner_missing"},{"command","ensure_fullscreen_open"},{"reason","no_live_panel_owner"}});return;
    }
    const auto action=mainmenu_contract::ensure_open_action(FullscreenLyricWindow::instance().diagnostic().value("isOpen",false));
    FullscreenLyricWindow::instance().open(owner);
    log_event({{"event","card_command_completed"},{"command","ensure_fullscreen_open"},
     {"action",action==mainmenu_contract::EnsureOpenAction::reaffirm?"reaffirm":"open"},
     {"isOpen",FullscreenLyricWindow::instance().diagnostic().value("isOpen",false)}});return;
   }
   if(index==mainmenu_contract::ensureDesktopRomajiOpen){
    const auto playerWindow=core_api::get_main_window();
    if(!mainmenu_contract::owner_is_usable(IsWindow(playerWindow)!=FALSE)){
     log_event({{"event","card_command_owner_missing"},{"command","ensure_desktop_romaji_open"},{"reason","no_live_player_window"}});return;
    }
    auto settings=service().settings();
    if(mainmenu_contract::desktop_romaji_mode_needs_patch(settings))
     service().settings(mainmenu_contract::desktop_romaji_settings_patch());
    const auto action=mainmenu_contract::ensure_open_action(DesktopLyricWindow::instance().is_open());
    DesktopLyricWindow::instance().open();
    broadcast_message({{"type","settings"},{"value",service().settings()}});
    broadcast_message(overlay_window_state());
    log_event({{"event","card_command_completed"},{"command","ensure_desktop_romaji_open"},
     {"action",action==mainmenu_contract::EnsureOpenAction::reaffirm?"reaffirm":"open"},
     {"desktopOpen",DesktopLyricWindow::instance().is_open()},{"desktopReadingMode",service().settings().value("desktopReadingMode",std::string())}});return;
   }
   if(index==mainmenu_contract::ensureDesktopClosed){DesktopLyricWindow::instance().ensure_closed();return;}
  }catch(const std::exception& e){
   log_event({{"event","card_command_error"},{"commandIndex",index},{"message",e.what()}});
  }
 }
};
static mainmenu_commands_factory_t<OverlayMenuCommands> menuCommands;
}
