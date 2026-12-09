#include "host.h"
#include <dwmapi.h>
#include <windowsx.h>
#include <algorithm>

namespace neo {
static constexpr UINT closeSettingsMessage=WM_APP+0x53;
static constexpr int settingsBaseWidth=700;
static constexpr int settingsBaseHeight=760;
static constexpr int settingsMinWidth=480;
static constexpr int settingsMinHeight=500;
static constexpr DWORD dwmDarkModeAttr=20;
static constexpr DWORD dwmCornerAttr=33;
static constexpr DWORD dwmBackdropAttr=38;
static constexpr DWORD dwmCornerRound=2;
static constexpr DWORD dwmBackdropTransient=3;

static void apply_glass_chrome(HWND hwnd){
 MARGINS margins{-1,-1,-1,-1};
 DwmExtendFrameIntoClientArea(hwnd,&margins);
 BOOL dark=TRUE;
 DwmSetWindowAttribute(hwnd,dwmDarkModeAttr,&dark,sizeof(dark));
 DWORD corner=dwmCornerRound;
 DwmSetWindowAttribute(hwnd,dwmCornerAttr,&corner,sizeof(corner));
 DWORD backdrop=dwmBackdropTransient;
 DwmSetWindowAttribute(hwnd,dwmBackdropAttr,&backdrop,sizeof(backdrop));
}

SettingsLyricWindow& SettingsLyricWindow::instance(){static SettingsLyricWindow value;return value;}

void SettingsLyricWindow::prewarm(const std::shared_ptr<LyricPanelWindow>& owner){
 if(!owner||!IsWindow(owner->hwnd())||owner->view_mode()!="panel")return;
 if(IsWindow(window_))return;
 owner_=owner;ownerHwnd_=owner->hwnd();
 static bool registered=[](){
  WNDCLASSW c{};c.lpfnWndProc=wndproc;c.hInstance=core_api::get_my_instance();
  c.lpszClassName=L"NeoESLyricSettings";c.hCursor=LoadCursor(nullptr,IDC_ARROW);
  c.hbrBackground=(HBRUSH)GetStockObject(BLACK_BRUSH);
  return RegisterClassW(&c)!=0||GetLastError()==ERROR_CLASS_ALREADY_EXISTS;
 }();
 if(!registered)throw std::runtime_error("注册独立设置窗口失败");
 const HWND main=core_api::get_main_window();
 const UINT dpi=IsWindow(main)?GetDpiForWindow(main):96;
 int width=MulDiv(settingsBaseWidth,(int)dpi,96);
 int height=MulDiv(settingsBaseHeight,(int)dpi,96);
 RECT panelBounds{};GetWindowRect(owner->hwnd(),&panelBounds);
 MONITORINFO monitor{sizeof(monitor)};RECT work{};
 if(GetMonitorInfoW(MonitorFromWindow(owner->hwnd(),MONITOR_DEFAULTTONEAREST),&monitor))work=monitor.rcWork;
 else SystemParametersInfoW(SPI_GETWORKAREA,0,&work,0);
 width=std::min(width,(int)work.right-(int)work.left);height=std::min(height,(int)work.bottom-(int)work.top);
 const int gap=MulDiv(16,(int)dpi,96);
 int x=panelBounds.right+gap;if(x+width>work.right)x=panelBounds.left-width-gap;
 x=std::clamp(x,(int)work.left,std::max((int)work.left,(int)work.right-width));
 const int y=std::clamp((int)panelBounds.top,(int)work.top,std::max((int)work.top,(int)work.bottom-height));
 window_=CreateWindowExW(WS_EX_TOOLWINDOW,L"NeoESLyricSettings",L"NeoESLyric 面板外观与设置",
  WS_POPUP|WS_THICKFRAME|WS_SYSMENU|WS_CLIPCHILDREN,x,y,width,height,
  main,nullptr,core_api::get_my_instance(),this);
 if(!window_){owner_.reset();ownerHwnd_=nullptr;throw std::runtime_error("创建独立设置窗口失败");}
 apply_glass_chrome(window_);
 SetWindowPos(window_,nullptr,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER|SWP_NOACTIVATE|SWP_FRAMECHANGED);
 try{panel_=std::make_shared<LyricPanelWindow>(owner->id()+"/settings","settings");panel_->create(window_);resize();ShowWindow(window_,SW_HIDE);
  log_event({{"event","settings_prewarmed"},{"ownerPanelId",owner->id()},{"window",(uint64_t)(uintptr_t)window_},{"hidden",true}});
 }catch(...){close(false);throw;}
}

void SettingsLyricWindow::open(const std::shared_ptr<LyricPanelWindow>& owner){
 if(!owner||!IsWindow(owner->hwnd())||owner->view_mode()!="panel")return;
 owner_=owner;ownerHwnd_=owner->hwnd();
 static bool registered=[](){
  WNDCLASSW c{};c.lpfnWndProc=wndproc;c.hInstance=core_api::get_my_instance();
  c.lpszClassName=L"NeoESLyricSettings";c.hCursor=LoadCursor(nullptr,IDC_ARROW);
  c.hbrBackground=(HBRUSH)GetStockObject(BLACK_BRUSH);
  return RegisterClassW(&c)!=0||GetLastError()==ERROR_CLASS_ALREADY_EXISTS;
 }();
 if(!registered)throw std::runtime_error("注册独立设置窗口失败");
 if(!IsWindow(window_)){
  const HWND main=core_api::get_main_window();
  const UINT dpi=IsWindow(main)?GetDpiForWindow(main):96;
  int width=MulDiv(settingsBaseWidth,(int)dpi,96);
  int height=MulDiv(settingsBaseHeight,(int)dpi,96);
  RECT panelBounds{};GetWindowRect(owner->hwnd(),&panelBounds);
  MONITORINFO monitor{sizeof(monitor)};RECT work{};
  if(GetMonitorInfoW(MonitorFromWindow(owner->hwnd(),MONITOR_DEFAULTTONEAREST),&monitor))work=monitor.rcWork;
  else SystemParametersInfoW(SPI_GETWORKAREA,0,&work,0);
  const int workLeft=(int)work.left,workTop=(int)work.top,workRight=(int)work.right,workBottom=(int)work.bottom;
  width=std::min(width,workRight-workLeft);height=std::min(height,workBottom-workTop);
  const int gap=MulDiv(16,(int)dpi,96);
  int x=panelBounds.right+gap;
  if(x+width>work.right)x=panelBounds.left-width-gap;
  x=std::clamp(x,workLeft,std::max(workLeft,workRight-width));
  const int y=std::clamp((int)panelBounds.top,workTop,std::max(workTop,workBottom-height));
  window_=CreateWindowExW(WS_EX_TOOLWINDOW,L"NeoESLyricSettings",L"NeoESLyric 面板外观与设置",
   WS_POPUP|WS_THICKFRAME|WS_SYSMENU|WS_CLIPCHILDREN,x,y,width,height,
   main,nullptr,core_api::get_my_instance(),this);
  if(!window_){owner_.reset();ownerHwnd_=nullptr;throw std::runtime_error("创建独立设置窗口失败");}
  apply_glass_chrome(window_);
  SetWindowPos(window_,nullptr,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER|SWP_NOACTIVATE|SWP_FRAMECHANGED);
  try{
   panel_=std::make_shared<LyricPanelWindow>(owner->id()+"/settings","settings");
   panel_->create(window_);resize();
  }catch(...){close(false);throw;}
 }
 if(panel_)panel_->send({{"type","view_opened"}});
 ShowWindow(window_,SW_SHOWNORMAL);SetWindowPos(window_,HWND_TOP,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE);
 SetForegroundWindow(window_);if(panel_)panel_->focus();
 log_event({{"event","settings_window_opened"},{"ownerPanelId",owner->id()},
  {"window",(uint64_t)(uintptr_t)window_},{"environmentIdentity",panel_?panel_->diagnostic().value("environmentIdentity",uint64_t{}):0},
  {"browserProcessId",panel_?panel_->diagnostic().value("browserProcessId",uint32_t{}):0}});
}

void SettingsLyricWindow::start_drag(){
 if(!IsWindow(window_)||!IsWindowVisible(window_))return;
 ReleaseCapture();
 POINT point{};GetCursorPos(&point);
 PostMessageW(window_,WM_NCLBUTTONDOWN,HTCAPTION,MAKELPARAM(point.x,point.y));
}
void SettingsLyricWindow::request_close(){if(IsWindow(window_)&&IsWindowVisible(window_))PostMessageW(window_,closeSettingsMessage,0,0);}
void SettingsLyricWindow::hide(bool restoreFocus){
 if(!IsWindow(window_))return;
 ShowWindow(window_,SW_HIDE);if(panel_){panel_->resize_host();panel_->send({{"type","view_hidden"}});}
 const auto owner=owner_.lock();const bool valid=owner&&IsWindow(ownerHwnd_)&&owner->hwnd()==ownerHwnd_;
 if(restoreFocus&&valid)owner->focus();
 log_event({{"event","settings_window_hidden"},{"window",(uint64_t)(uintptr_t)window_},
  {"restoredFocus",restoreFocus&&valid}});
}
void SettingsLyricWindow::close(bool restoreFocus){
 if(closing_)return;closing_=true;
 const auto owner=owner_.lock();const HWND ownerHwnd=ownerHwnd_;const HWND window=window_;
 if(panel_)panel_->shutdown();panel_.reset();
 if(IsWindow(window))DestroyWindow(window);
 window_=nullptr;owner_.reset();ownerHwnd_=nullptr;closing_=false;
 if(restoreFocus&&owner&&IsWindow(ownerHwnd)&&owner->hwnd()==ownerHwnd)owner->focus();
}
void SettingsLyricWindow::owner_destroyed(HWND hwnd){if(hwnd&&hwnd==ownerHwnd_)close(false);}
void SettingsLyricWindow::resize(){
 if(!IsWindow(window_)||!panel_)return;
 panel_->resize_host();
}
json SettingsLyricWindow::diagnostic() const{
 RECT bounds{};if(IsWindow(window_))GetWindowRect(window_,&bounds);
 const auto owner=owner_.lock();
 const auto style=IsWindow(window_)?(uint64_t)GetWindowLongPtrW(window_,GWL_STYLE):0;
 const auto exStyle=IsWindow(window_)?(uint64_t)GetWindowLongPtrW(window_,GWL_EXSTYLE):0;
 return {{"isOpen",IsWindow(window_)&&IsWindowVisible(window_)},{"isResident",IsWindow(window_)!=FALSE},
  {"ownerPanelId",owner?owner->id():std::string{}},{"window",(uint64_t)(uintptr_t)window_},
  {"style",style},{"exStyle",exStyle},{"hasCaption",(style&WS_CAPTION)!=0},
  {"hasThickFrame",(style&WS_THICKFRAME)!=0},{"hasSystemMenu",(style&WS_SYSMENU)!=0},
  {"panel",panel_?panel_->diagnostic():json::object()},{"bounds",{bounds.left,bounds.top,bounds.right,bounds.bottom}}};
}
LRESULT CALLBACK SettingsLyricWindow::wndproc(HWND hwnd,UINT message,WPARAM wParam,LPARAM lParam){
 auto self=(SettingsLyricWindow*)GetWindowLongPtrW(hwnd,GWLP_USERDATA);
 if(message==WM_NCCREATE){self=(SettingsLyricWindow*)((CREATESTRUCTW*)lParam)->lpCreateParams;SetWindowLongPtrW(hwnd,GWLP_USERDATA,(LONG_PTR)self);}
 if(message==WM_NCCALCSIZE&&wParam==TRUE)return 0;
 if(message==WM_ERASEBKGND){
  RECT rect{};GetClientRect(hwnd,&rect);
  FillRect((HDC)wParam,&rect,(HBRUSH)GetStockObject(BLACK_BRUSH));
  return 1;
 }
 if(self){
  if(message==WM_NCHITTEST){
   RECT rect{};GetWindowRect(hwnd,&rect);
   const int x=GET_X_LPARAM(lParam),y=GET_Y_LPARAM(lParam);
   const UINT dpi=GetDpiForWindow(hwnd);
   const int border=std::max(6,MulDiv(7,(int)dpi,96));
   const bool left=x<rect.left+border,right=x>=rect.right-border,top=y<rect.top+border,bottom=y>=rect.bottom-border;
   if(top)return left?HTTOPLEFT:right?HTTOPRIGHT:HTTOP;
   if(bottom)return left?HTBOTTOMLEFT:right?HTBOTTOMRIGHT:HTBOTTOM;
   if(left)return HTLEFT;if(right)return HTRIGHT;
   return HTCLIENT;
  }
  if(message==WM_GETMINMAXINFO){auto info=(MINMAXINFO*)lParam;const UINT dpi=GetDpiForWindow(hwnd);
   info->ptMinTrackSize.x=MulDiv(settingsMinWidth,(int)dpi,96);info->ptMinTrackSize.y=MulDiv(settingsMinHeight,(int)dpi,96);return 0;}
  if(message==WM_SIZE||message==WM_DPICHANGED){if(message==WM_DPICHANGED){auto rect=(RECT*)lParam;SetWindowPos(hwnd,nullptr,rect->left,rect->top,rect->right-rect->left,rect->bottom-rect->top,SWP_NOZORDER|SWP_NOACTIVATE);}self->resize();return 0;}
  if(message==closeSettingsMessage||(message==WM_KEYDOWN&&wParam==VK_ESCAPE)){self->hide(true);return 0;}
  if(message==WM_CLOSE){self->hide(true);return 0;}
  if(message==WM_DESTROY){if(!self->closing_){if(self->panel_)self->panel_->shutdown();self->panel_.reset();self->window_=nullptr;self->owner_.reset();self->ownerHwnd_=nullptr;} }
  if(message==WM_NCDESTROY)SetWindowLongPtrW(hwnd,GWLP_USERDATA,0);
  if(self->panel_){bool handled=false;const auto result=self->panel_->composition_message(message,wParam,lParam,handled);if(handled)return result;}
 }
 return DefWindowProcW(hwnd,message,wParam,lParam);
}
class SettingsWindowShutdown:public initquit{
public:void on_init()override{}void on_quit()override{SettingsLyricWindow::instance().close(false);}
};
static initquit_factory_t<SettingsWindowShutdown> settingsWindowShutdown;
}
