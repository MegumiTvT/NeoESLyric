#include "host.h"
#include <stdexcept>
#include <chrono>
#include <dwmapi.h>

namespace neo {
static constexpr UINT beginCloseMessage=WM_APP+0x52;
static constexpr UINT_PTR fadeTimer=1;
static HBRUSH fullscreen_background_brush(){static HBRUSH brush=CreateSolidBrush(RGB(view_background_red,view_background_green,view_background_blue));return brush;}
FullscreenLyricWindow& FullscreenLyricWindow::instance(){static FullscreenLyricWindow value;return value;}

static HMONITOR monitor_for_target(HWND target){
 if(!IsWindow(target))return MonitorFromPoint({0,0},MONITOR_DEFAULTTOPRIMARY);
 const HWND root=GetAncestor(target,GA_ROOT);
 if(IsWindow(root)&&IsIconic(root)){
  WINDOWPLACEMENT wp{sizeof(wp)};
  if(GetWindowPlacement(root,&wp))return MonitorFromRect(&wp.rcNormalPosition,MONITOR_DEFAULTTONEAREST);
 }
 return MonitorFromWindow(target,MONITOR_DEFAULTTONEAREST);
}
void FullscreenLyricWindow::create_hidden(const std::shared_ptr<LyricPanelWindow>& owner){
 if(!owner||owner->fullscreen()||!IsWindow(owner->hwnd())||IsWindow(window_))return;
 static bool registered=[](){WNDCLASSW c{};c.lpfnWndProc=wndproc;c.hInstance=core_api::get_my_instance();c.lpszClassName=L"NeoESLyricFullscreen";c.hCursor=LoadCursor(nullptr,IDC_ARROW);c.hbrBackground=fullscreen_background_brush();return RegisterClassW(&c)!=0;}();
 (void)registered;owner_=owner;ownerHwnd_=owner->hwnd();
 MONITORINFO monitor{sizeof(monitor)};
 if(!GetMonitorInfoW(monitor_for_target(ownerHwnd_),&monitor))throw std::runtime_error("无法确定全屏显示器");
 const auto r=monitor.rcMonitor;
 window_=CreateWindowExW(WS_EX_APPWINDOW,L"NeoESLyricFullscreen",L"NeoESLyric 沉浸全屏",WS_POPUP|WS_CLIPCHILDREN,
  r.left,r.top,r.right-r.left,r.bottom-r.top,nullptr,nullptr,core_api::get_my_instance(),this);
 if(!window_){owner_.reset();ownerHwnd_=nullptr;throw std::runtime_error("创建沉浸全屏窗口失败");}
 // DWM's default popup show transition can briefly expose the bright player
 // behind this ready surface. Scope the opt-out to this HWND; the page still
 // owns its deliberate 180ms close fade and the system animation policy stays.
 const BOOL disableTransitions=TRUE;
 transitionsStatus_=DwmSetWindowAttribute(window_,DWMWA_TRANSITIONS_FORCEDISABLED,&disableTransitions,sizeof(disableTransitions));
 try{
  panel_=std::make_shared<LyricPanelWindow>(owner->id()+"/fullscreen","fullscreen");panel_->create(window_);resize();++createCount_;
  log_event({{"event","fullscreen_prewarmed"},{"ownerPanelId",owner->id()},{"window",(uint64_t)(uintptr_t)window_},{"hidden",true},{"createCount",createCount_},{"dwmTransitionsDisableHr",transitionsStatus_}});
 }catch(...){close(false);throw;}
}
void FullscreenLyricWindow::prewarm(const std::shared_ptr<LyricPanelWindow>& owner){create_hidden(owner);}
void FullscreenLyricWindow::open(const std::shared_ptr<LyricPanelWindow>& owner){
 if(!owner||owner->fullscreen()||!IsWindow(owner->hwnd()))return;
 // A resident fullscreen WebView belongs to the panel that created it. Do not
 // silently rebind its owner while retaining a different panel's content.
 if(IsWindow(window_)&&owner_.lock()!=owner)close(false);
 const auto start=std::chrono::steady_clock::now();
 lastShowWasWarm_=IsWindow(window_)&&panel_&&panel_->first_paint_ready();
 create_hidden(owner);if(!IsWindow(window_)||!panel_)return;
 owner_=owner;ownerHwnd_=owner->hwnd();KillTimer(window_,fadeTimer);fading_=false;fit_monitor();
 // Hidden views already receive lyric/artwork/settings broadcasts. Resync only
 // the live clock: replaying the document here would unnecessarily rebuild it.
 panel_->sync(true);panel_->send({{"type","view_opened"}});
 ShowWindow(window_,SW_SHOW);resize();SetForegroundWindow(window_);panel_->focus();
 if(auto source=owner_.lock())source->update_spectrum_state();
 lastShowElapsedMs_=std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count();
 log_event({{"event","fullscreen_opened"},{"ownerPanelId",owner->id()},{"window",(uint64_t)(uintptr_t)window_},{"warm",lastShowWasWarm_},{"showElapsedMs",lastShowElapsedMs_},{"createCount",createCount_}});
}
void FullscreenLyricWindow::toggle_from_shortcut(const std::shared_ptr<LyricPanelWindow>& owner){
 if(IsWindow(window_)&&IsWindowVisible(window_)){request_close();return;}
 auto target=owner;
 if(!target)target=owner_.lock();
 if(target)open(target);
}

void FullscreenLyricWindow::request_close(){if(IsWindow(window_)&&IsWindowVisible(window_))PostMessageW(window_,beginCloseMessage,0,0);}
void FullscreenLyricWindow::hide(bool restoreFocus){
 if(!IsWindow(window_))return;KillTimer(window_,fadeTimer);fading_=false;
 ShowWindow(window_,SW_HIDE);if(panel_){panel_->resize_host();panel_->send({{"type","view_hidden"}});}
 const auto owner=owner_.lock();const bool validOwner=owner&&IsWindow(ownerHwnd_)&&owner->hwnd()==ownerHwnd_;
 const HWND ownerRoot=validOwner?GetAncestor(ownerHwnd_,GA_ROOT):nullptr;
 const bool canRestoreFocus=restoreFocus&&validOwner&&IsWindowVisible(ownerHwnd_)&&(!IsWindow(ownerRoot)||!IsIconic(ownerRoot));
 if(validOwner)owner->update_spectrum_state();
 if(canRestoreFocus)owner->focus();
 log_event({{"event","fullscreen_hidden"},{"window",(uint64_t)(uintptr_t)window_},{"resident",true},{"restoredFocus",canRestoreFocus}});
}
void FullscreenLyricWindow::close(bool restoreFocus){
 if(closing_)return;closing_=true;
 const auto owner=owner_.lock();const HWND ownerHwnd=ownerHwnd_;const HWND window=window_;if(window)KillTimer(window,fadeTimer);fading_=false;
 if(panel_)panel_->shutdown();panel_.reset();
 if(IsWindow(window))DestroyWindow(window);window_=nullptr;owner_.reset();ownerHwnd_=nullptr;closing_=false;
 const HWND ownerRoot=IsWindow(ownerHwnd)?GetAncestor(ownerHwnd,GA_ROOT):nullptr;
 const bool canRestoreFocus=restoreFocus&&owner&&IsWindow(ownerHwnd)&&owner->hwnd()==ownerHwnd&&IsWindowVisible(ownerHwnd)&&(!IsWindow(ownerRoot)||!IsIconic(ownerRoot));
 if(canRestoreFocus)owner->focus();
 if(window)log_event({{"event","fullscreen_closed"},{"destroyed",true},{"restoredFocus",canRestoreFocus}});
}
void FullscreenLyricWindow::owner_destroyed(HWND hwnd){if(hwnd&&hwnd==ownerHwnd_){if(IsWindowVisible(window_))hide(false);owner_.reset();ownerHwnd_=nullptr;}}
void FullscreenLyricWindow::resize(){
 if(window_&&panel_&&IsWindow(panel_->hwnd())){RECT r{};GetClientRect(window_,&r);MoveWindow(panel_->hwnd(),0,0,r.right,r.bottom,TRUE);panel_->resize_host();}
}
void FullscreenLyricWindow::fit_monitor(){
 if(!IsWindow(window_))return;MONITORINFO monitor{sizeof(monitor)};
 if(GetMonitorInfoW(monitor_for_target(IsWindow(ownerHwnd_)?ownerHwnd_:window_),&monitor)){
  const auto r=monitor.rcMonitor;SetWindowPos(window_,nullptr,r.left,r.top,r.right-r.left,r.bottom-r.top,SWP_NOZORDER|SWP_NOACTIVATE);
 }resize();
}
json FullscreenLyricWindow::diagnostic() const{
 RECT bounds{},monitorBounds{};if(IsWindow(window_)){GetWindowRect(window_,&bounds);MONITORINFO monitor{sizeof(monitor)};if(GetMonitorInfoW(MonitorFromWindow(window_,MONITOR_DEFAULTTONEAREST),&monitor))monitorBounds=monitor.rcMonitor;}
 auto result=json{{"isOpen",IsWindow(window_)&&IsWindowVisible(window_)},{"isResident",IsWindow(window_)!=FALSE},{"isReady",panel_&&panel_->first_paint_ready()},
  {"dwmTransitionsDisabled",IsWindow(window_)&&SUCCEEDED(transitionsStatus_)},{"dwmTransitionsDisableHr",transitionsStatus_},
  {"lastShowElapsedMs",lastShowElapsedMs_},{"lastShowWasWarm",lastShowWasWarm_},{"createCount",createCount_},{"closing",closing_||fading_},{"hwnd",(uint64_t)(uintptr_t)window_},{"ownerHwnd",(uint64_t)(uintptr_t)ownerHwnd_},
  {"bounds",{bounds.left,bounds.top,bounds.right,bounds.bottom}},{"rect",{bounds.left,bounds.top,bounds.right,bounds.bottom}},
  {"monitorBounds",{monitorBounds.left,monitorBounds.top,monitorBounds.right,monitorBounds.bottom}},{"monitorRect",{monitorBounds.left,monitorBounds.top,monitorBounds.right,monitorBounds.bottom}},
  {"panelId",panel_?panel_->id():std::string()}};
 if(panel_){const auto view=panel_->diagnostic();result["environmentIdentity"]=view.at("environmentIdentity");result["browserProcessId"]=view.at("browserProcessId");result["firstPaintReady"]=view.at("firstPaintReady");result["controllerVisible"]=view.at("controllerVisible");}return result;
}
LRESULT CALLBACK FullscreenLyricWindow::wndproc(HWND h,UINT m,WPARAM w,LPARAM l){
 auto self=(FullscreenLyricWindow*)GetWindowLongPtrW(h,GWLP_USERDATA);
 if(m==WM_NCCREATE){self=(FullscreenLyricWindow*)((CREATESTRUCTW*)l)->lpCreateParams;SetWindowLongPtrW(h,GWLP_USERDATA,(LONG_PTR)self);}
 if(m==WM_ERASEBKGND){RECT r{};GetClientRect(h,&r);FillRect((HDC)w,&r,fullscreen_background_brush());return 1;}
 if(m==WM_PAINT){PAINTSTRUCT paint{};BeginPaint(h,&paint);FillRect(paint.hdc,&paint.rcPaint,fullscreen_background_brush());EndPaint(h,&paint);return 0;}
 if(self){
  if(m==WM_CLOSE){self->request_close();return 0;}
  if(m==beginCloseMessage){if(!self->closing_&&!self->fading_){self->fading_=true;if(self->panel_)self->panel_->send({{"type","view_closing"},{"durationMs",180}});if(!SetTimer(h,fadeTimer,180,nullptr))self->hide();}return 0;}
  if(m==WM_TIMER&&w==fadeTimer){KillTimer(h,fadeTimer);self->hide();return 0;}
  if(m==WM_SIZE||m==WM_SHOWWINDOW){self->resize();return 0;}
  if(m==WM_DPICHANGED||m==WM_DISPLAYCHANGE){self->fit_monitor();return 0;}
  if(m==WM_SETFOCUS){if(self->panel_)self->panel_->focus();return 0;}
  if(m==WM_KEYDOWN&&w==VK_ESCAPE){self->request_close();return 0;}
  if(m==WM_DESTROY){self->window_=nullptr;self->fading_=false;if(!self->closing_){if(self->panel_)self->panel_->shutdown();self->panel_.reset();self->owner_.reset();self->ownerHwnd_=nullptr;}return 0;}
  if(m==WM_NCDESTROY)SetWindowLongPtrW(h,GWLP_USERDATA,0);
 }return DefWindowProcW(h,m,w,l);
}
class FullscreenShutdown:public initquit{public:void on_init()override{}void on_quit()override{FullscreenLyricWindow::instance().close(false);}};
static initquit_factory_t<FullscreenShutdown> fullscreenShutdown;
}
