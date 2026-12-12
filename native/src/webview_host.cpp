#include "host.h"
#include "overlay_lyric_window.h"
#include "installed_fonts.h"
#include "host_background_sampler.h"
#include "spectrum_bands.h"
#include "local_shortcuts.h"
#include "metadata_writer.h"
#include "mainmenu_contract.h"
#include "foobar2000/SDK/message_loop.h"
#include "foobar2000/SDK/menu.h"
#include "foobar2000/SDK/contextmenu.h"
#include <windowsx.h>
#include <shellapi.h>
#include <wincrypt.h>
#include <wincodec.h>
#include <oleauto.h>
#include <array>
#include <cstring>
#include <fstream>
#include <chrono>
#include <algorithm>
#include <limits>
namespace neo {
static const char* detect_web_image_mime(const uint8_t* data, std::size_t size){
 if(!data||size<4)return nullptr;
 if(size>=8&&data[0]==0x89&&data[1]==0x50&&data[2]==0x4E&&data[3]==0x47&&data[4]==0x0D&&data[5]==0x0A&&data[6]==0x1A&&data[7]==0x0A)return "image/png";
 if(data[0]==0xFF&&data[1]==0xD8&&data[2]==0xFF)return "image/jpeg";
 if(size>=6&&(std::memcmp(data,"GIF87a",6)==0||std::memcmp(data,"GIF89a",6)==0))return "image/gif";
 if(size>=12&&std::memcmp(data,"RIFF",4)==0&&std::memcmp(data+8,"WEBP",4)==0)return "image/webp";
 return nullptr;
}
static std::string base64_encode_bytes(const uint8_t* data, std::size_t size){
 if(!data||size==0||size>static_cast<std::size_t>(std::numeric_limits<DWORD>::max()))return {};
 DWORD outSize=0;
 if(!CryptBinaryToStringA(data,static_cast<DWORD>(size),CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,nullptr,&outSize)||outSize==0)return {};
 std::string encoded(outSize,0);
 if(!CryptBinaryToStringA(data,static_cast<DWORD>(size),CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,encoded.data(),&outSize))return {};
 encoded.resize(outSize);
 return encoded;
}
static std::vector<uint8_t> transcode_cover_jpeg(const uint8_t* data, std::size_t size, UINT maxDim=1200){
 if(!data||size==0||size>64u*1024u*1024u)return {};
 const HRESULT comHr=CoInitializeEx(nullptr,COINIT_MULTITHREADED);
 const bool needUninit=SUCCEEDED(comHr);
 std::vector<uint8_t> result;
 do{
  ComPtr<IWICImagingFactory> factory;
  if(FAILED(CoCreateInstance(CLSID_WICImagingFactory,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&factory))))break;
  ComPtr<IWICStream> inStream;
  if(FAILED(factory->CreateStream(&inStream)))break;
  if(FAILED(inStream->InitializeFromMemory(const_cast<BYTE*>(data),static_cast<DWORD>(size))))break;
  ComPtr<IWICBitmapDecoder> decoder;
  if(FAILED(factory->CreateDecoderFromStream(inStream.Get(),nullptr,WICDecodeMetadataCacheOnDemand,&decoder)))break;
  ComPtr<IWICBitmapFrameDecode> frame;
  if(FAILED(decoder->GetFrame(0,&frame)))break;
  UINT width=0,height=0;
  if(FAILED(frame->GetSize(&width,&height))||width==0||height==0)break;
  ComPtr<IWICBitmapSource> source=frame;
  if(width>maxDim||height>maxDim){
   const double scale=static_cast<double>(maxDim)/static_cast<double>(std::max(width,height));
   const UINT targetW=std::max<UINT>(1u,static_cast<UINT>(width*scale+0.5));
   const UINT targetH=std::max<UINT>(1u,static_cast<UINT>(height*scale+0.5));
   ComPtr<IWICBitmapScaler> scaler;
   if(SUCCEEDED(factory->CreateBitmapScaler(&scaler))&&SUCCEEDED(scaler->Initialize(source.Get(),targetW,targetH,WICBitmapInterpolationModeFant))){
    source=scaler;
   }
  }
  ComPtr<IWICFormatConverter> converter;
  if(SUCCEEDED(factory->CreateFormatConverter(&converter))&&SUCCEEDED(converter->Initialize(source.Get(),GUID_WICPixelFormat24bppBGR,WICBitmapDitherTypeNone,nullptr,0.0,WICBitmapPaletteTypeCustom))){
   source=converter;
  }
  ComPtr<IStream> outStream;
  if(FAILED(CreateStreamOnHGlobal(nullptr,TRUE,&outStream)))break;
  ComPtr<IWICBitmapEncoder> encoder;
  if(FAILED(factory->CreateEncoder(GUID_ContainerFormatJpeg,nullptr,&encoder)))break;
  if(FAILED(encoder->Initialize(outStream.Get(),WICBitmapEncoderNoCache)))break;
  ComPtr<IWICBitmapFrameEncode> outFrame;
  ComPtr<IPropertyBag2> props;
  if(FAILED(encoder->CreateNewFrame(&outFrame,&props)))break;
  if(props){
   PROPBAG2 option{};option.pstrName=const_cast<LPOLESTR>(L"ImageQuality");
   VARIANT value{};VariantInit(&value);value.vt=VT_R4;value.fltVal=0.90f;
   props->Write(1,&option,&value);
  }
  if(FAILED(outFrame->Initialize(props.Get())))break;
  if(FAILED(outFrame->WriteSource(source.Get(),nullptr)))break;
  if(FAILED(outFrame->Commit())||FAILED(encoder->Commit()))break;
  HGLOBAL hGlobal=nullptr;
  if(FAILED(GetHGlobalFromStream(outStream.Get(),&hGlobal))||!hGlobal)break;
  const SIZE_T outBytes=GlobalSize(hGlobal);
  if(outBytes>0&&outBytes<=8u*1024u*1024u){
   if(void* ptr=GlobalLock(hGlobal)){
    result.assign(static_cast<const uint8_t*>(ptr),static_cast<const uint8_t*>(ptr)+outBytes);
    GlobalUnlock(hGlobal);
   }
  }
 }while(false);
 if(needUninit)CoUninitialize();
 return result;
}
static std::string encode_cover_data_url(const uint8_t* data, std::size_t size){
 if(!data||size==0)return {};
 const char* mime=detect_web_image_mime(data,size);
 if(mime&&size<=1536u*1024u){
  auto encoded=base64_encode_bytes(data,size);
  return encoded.empty()?std::string():std::string("data:")+mime+";base64,"+encoded;
 }
 auto jpeg=transcode_cover_jpeg(data,size,1200);
 if(!jpeg.empty()){
  auto encoded=base64_encode_bytes(jpeg.data(),jpeg.size());
  if(!encoded.empty())return "data:image/jpeg;base64,"+encoded;
 }
 if(mime&&size<=8u*1024u*1024u){
  auto encoded=base64_encode_bytes(data,size);
  if(!encoded.empty())return std::string("data:")+mime+";base64,"+encoded;
 }
 return {};
}
static HBRUSH view_background_brush(){static HBRUSH brush=CreateSolidBrush(RGB(view_background_red,view_background_green,view_background_blue));return brush;}
static void request_fonts(std::weak_ptr<LyricPanelWindow> requester){
 // Access the cache/waiters on the UI thread; GDI enumeration and JSON creation
 // run only on explicit demand in the host-owned worker pool.
 struct Catalog {json fonts;bool loading=false;std::vector<std::weak_ptr<LyricPanelWindow>> waiters;};
 static auto catalog=std::make_shared<Catalog>();auto state=catalog;
 if(auto panel=requester.lock())log_event({{"event","fonts_requested"},{"panelId",panel->id()},{"cached",state->fonts.is_array()}});
 if(state->fonts.is_array()){if(auto panel=requester.lock())panel->send({{"type","installed_fonts"},{"fonts",state->fonts}});return;}
 state->waiters.push_back(requester);if(state->loading)return;state->loading=true;
 fb2k::splitTask([state](){
  const auto start=std::chrono::steady_clock::now();json fonts=json::array();std::string error;
  try{for(const auto& name:enumerate_installed_fonts())fonts.push_back(utf8(name));}catch(const std::exception& e){error=e.what();}
  const auto elapsed=std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count();
  fb2k::inMainThread([state,fonts=std::move(fonts),error=std::move(error),elapsed]() mutable {
   state->loading=false;auto waiters=std::move(state->waiters);state->waiters.clear();
   if(error.empty())state->fonts=std::move(fonts);
   log_event({{"event",error.empty()?"fonts_loaded":"fonts_failed"},{"fontCount",state->fonts.is_array()?state->fonts.size():0},{"enumerationMs",elapsed}});
   for(auto& weak:waiters)if(auto panel=weak.lock();panel&&IsWindow(panel->hwnd())){
    if(error.empty())panel->send({{"type","installed_fonts"},{"fonts",state->fonts}});
    else{panel->send({{"type","fonts_error"}});panel->send({{"type","notice"},{"message","字体列表加载失败，请重新打开设置"}});}
   }
  });
 });
}
static std::vector<std::weak_ptr<LyricPanelWindow>> panels;
static std::string resourceTrack;
static json lyricSnapshot,coverSnapshot;
static void hydrate_view(LyricPanelWindow& panel){
 const auto track=current_track();if(track.id.empty())return;
 if(resourceTrack!=track.id){panel.refresh(true);return;}
 if(lyricSnapshot.is_object())panel.send(lyricSnapshot);
 if(coverSnapshot.is_object())panel.send(coverSnapshot);
}
static constexpr UINT toggleFullscreenMessage=WM_APP+0x51;
static constexpr UINT openSettingsMessage=WM_APP+0x54;
static constexpr UINT_PTR prewarmTimer=2;
static constexpr UINT_PTR settingsPrewarmTimer=7;
static constexpr UINT_PTR firstPaintFallbackTimer=8;
static constexpr UINT_PTR desktopPrewarmTimer=9;
static constexpr UINT_PTR themeDebounceTimer=3,trackThemeFirstTimer=4,trackThemeSecondTimer=5;
static constexpr UINT_PTR spectrumTimer=6;
static json view_diagnostics(){json result=json::array();for(auto& weak:panels)if(auto p=weak.lock();p&&IsWindow(p->hwnd()))result.push_back(p->diagnostic());return result;}
static unsigned shortcut_code(UINT key){
 unsigned code=key;
 if(GetKeyState(VK_CONTROL)&0x8000)code|=(HOTKEYF_CONTROL<<8);
 if(GetKeyState(VK_SHIFT)&0x8000)code|=(HOTKEYF_SHIFT<<8);
 if(GetKeyState(VK_MENU)&0x8000)code|=(HOTKEYF_ALT<<8);
 if((GetKeyState(VK_LWIN)|GetKeyState(VK_RWIN))&0x8000)code|=(HOTKEYF_EXT<<8);
 return code;
}
static void forward_key(UINT key,UINT message,LPARAM physical,unsigned code){
 // Never execute a host command inside WebView2's synchronous accelerator callback.
 // Posting WM_KEYDOWN alone bypasses foobar2000's shortcut pretranslation.
 fb2k::inMainThread([key,message,physical,code](){
  const bool down=message==WM_KEYDOWN||message==WM_SYSKEYDOWN;
  if(!down){PostMessageW(core_api::get_main_window(),message,key,physical);return;}
  if(code==VK_SPACE&&(physical&(1LL<<30))){log_event({{"event","shortcut_repeat_ignored"},{"key",key}});return;}
  if(keyboard_shortcut_manager_v2::get()->process_keydown_simple(code)){
   log_event({{"event","shortcut_handled"},{"key",key},{"route","foobar_binding"}});return;
  }
  if(code==VK_SPACE){
   // Space has no default local binding in a clean portable profile. Invoke the
   // standard host command explicitly, after checking the user's bindings.
   const bool dispatched=standard_commands::main_play_or_pause();
   if(!dispatched)playback_control::get()->play_or_pause();
   broadcast_sync(true);
   auto pc=playback_control::get();
   log_event({{"event","shortcut_handled"},{"key",key},{"route","default_space"},{"standardCommand",dispatched},{"isPlaying",pc->is_playing()&&!pc->is_paused()}});return;
  }
  if(code==VK_LEFT||code==VK_RIGHT){playback_control::get()->playback_seek_delta(code==VK_LEFT?-5:5);return;}
  PostMessageW(core_api::get_main_window(),message,key,physical);
 });
}
static std::filesystem::path resources(){wchar_t p[32768];GetModuleFileNameW(core_api::get_my_instance(),p,32768);return std::filesystem::path(p).parent_path()/"web";}
void broadcast_sync(bool force){for(auto i=panels.begin();i!=panels.end();){if(auto p=i->lock()){p->sync(force);++i;}else i=panels.erase(i);}}
void broadcast_track(metadb_handle_ptr,bool newTrack){resourceTrack.clear();lyricSnapshot=nullptr;coverSnapshot=nullptr;bool loadResources=true;for(auto& w:panels)if(auto p=w.lock();p&&IsWindow(p->hwnd())){p->refresh(loadResources);if(newTrack)p->schedule_track_theme_refresh();loadResources=false;}}
void broadcast_message(const json& message){
 const auto type=message.value("type","");
 if(type=="lyrics")lyricSnapshot=message;
 if(type=="cover")coverSnapshot=message;
 for(auto& weak:panels)if(auto p=weak.lock()){
  if(type=="settings"||type=="window_state")p->update_spectrum_state();
  p->send(message);
 }
}
void broadcast_audio_outputs(){broadcast_message(audio_outputs());}

static bool native_edit_control_focused(HWND focus){
 for(HWND current=focus;IsWindow(current);current=GetParent(current)){
  wchar_t name[128]{};const int count=GetClassNameW(current,name,(int)(sizeof(name)/sizeof(name[0])));
  if(count>0&&is_native_text_input_class(std::wstring_view(name,(size_t)count)))return true;
 }
 return false;
}
static bool webview_text_control_focused(HWND focus){
 for(auto& weak:panels)if(auto panel=weak.lock();panel&&panel->text_input_focused()&&IsWindow(panel->hwnd()))
  if(panel->hwnd()==focus||IsChild(panel->hwnd(),focus))return true;
 return false;
}
static std::shared_ptr<LyricPanelWindow> panel_for_foreground(HWND focus,bool allowHidden=false){
 const HWND foreground=GetForegroundWindow();const HWND root=IsWindow(foreground)?GetAncestor(foreground,GA_ROOT):nullptr;
 std::shared_ptr<LyricPanelWindow> mainPanel;
 for(auto& weak:panels)if(auto panel=weak.lock();panel&&panel->view_mode()=="panel"&&IsWindow(panel->hwnd())&&IsWindowVisible(panel->hwnd())){
  const HWND panelRoot=GetAncestor(panel->hwnd(),GA_ROOT);
  if(panel->hwnd()==focus||IsChild(panel->hwnd(),focus))return panel;
  if(panelRoot==root)return panel;
  if(!mainPanel&&panelRoot==core_api::get_main_window())mainPanel=panel;
 }
 if(mainPanel||!allowHidden)return mainPanel;
 std::shared_ptr<LyricPanelWindow> hiddenPanel;
 for(auto& weak:panels)if(auto panel=weak.lock();panel&&panel->view_mode()=="panel"&&IsWindow(panel->hwnd())){
  const HWND panelRoot=GetAncestor(panel->hwnd(),GA_ROOT);
  if(panelRoot==core_api::get_main_window())return panel;
  if(!hiddenPanel)hiddenPanel=panel;
 }
 return hiddenPanel;
}
std::shared_ptr<LyricPanelWindow> panel_for_menu_command(){
 HWND focus=GetFocus();if(!focus)focus=GetForegroundWindow();
 return panel_for_foreground(focus,true);
}
static bool player_is_foreground(){
 DWORD pid=0;GetWindowThreadProcessId(GetForegroundWindow(),&pid);
 return pid==GetCurrentProcessId();
}
static bool is_local_key(UINT key){return key==VK_OEM_1||key==VK_OEM_7;}
static void run_local_shortcut(LocalShortcutAction action,UINT key,HWND focus,const char* route){
 try{
  if(action==LocalShortcutAction::toggle_desktop)overlay_command({{"target","desktop"},{"action","toggle"}});
  else FullscreenLyricWindow::instance().toggle_from_shortcut(panel_for_foreground(focus));
  log_event({{"event","local_shortcut_handled"},{"virtualKey",key},
   {"action",action==LocalShortcutAction::toggle_desktop?"toggle_desktop":"toggle_fullscreen"},{"route",route}});
 }catch(const std::exception& e){log_event({{"event","local_shortcut_error"},{"message",e.what()}});}
}
class LocalShortcutFilter final:public message_filter_impl_base{
public:
 LocalShortcutFilter():message_filter_impl_base(WM_KEYDOWN,WM_KEYDOWN){}
 bool pretranslate_message(MSG* message) override{
  if(!message||message->message!=WM_KEYDOWN)return false;
  const auto key=(UINT)message->wParam;
  if(key!=VK_ESCAPE&&!is_local_key(key))return false;
  if(is_local_key(key)){
   HWND focus=GetFocus();if(!focus)focus=message->hwnd;
   const HWND foreground=GetForegroundWindow();DWORD foregroundPid=0;GetWindowThreadProcessId(foreground,&foregroundPid);
   log_event({{"event","local_shortcut_message_seen"},{"virtualKey",key},{"messageHwnd",(uint64_t)(uintptr_t)message->hwnd},
    {"focusHwnd",(uint64_t)(uintptr_t)focus},{"foregroundHwnd",(uint64_t)(uintptr_t)foreground},
    {"foregroundPid",foregroundPid},{"appForeground",foregroundPid==GetCurrentProcessId()},
    {"repeat",key_is_repeated(message->lParam)}});
  }
  if(!player_is_foreground())return false;
  if(key==VK_ESCAPE){
   wchar_t name[32]{};
   const auto foreground=GetForegroundWindow();
   GetClassNameW(foreground,name,32);
   if(std::wstring_view(name)!=L"NeoESLyricSettings")return false;
   if(!key_is_repeated(message->lParam))SettingsLyricWindow::instance().request_close();
   return true;
  }
  HWND focus=GetFocus();if(!focus)focus=message->hwnd;
  const bool textFocus=native_edit_control_focused(focus)||webview_text_control_focused(focus);
  const bool control=(GetKeyState(VK_CONTROL)&0x8000)!=0;
  const bool alt=(GetKeyState(VK_MENU)&0x8000)!=0;
  const bool windowsKey=((GetKeyState(VK_LWIN)|GetKeyState(VK_RWIN))&0x8000)!=0;
  if(control||alt||windowsKey||textFocus)return false;
  const auto action=classify_local_shortcut(key,message->lParam,control,alt,windowsKey,textFocus,true);
  if(action!=LocalShortcutAction::none)run_local_shortcut(action,key,focus,"host_message_loop");
  return true;
 }
};
class LocalShortcutFilterLifetime:public initquit{
 std::unique_ptr<LocalShortcutFilter> filter_;
public:
 void on_init()override{filter_=std::make_unique<LocalShortcutFilter>();}
 void on_quit()override{filter_.reset();}
};
static initquit_factory_t<LocalShortcutFilterLifetime> localShortcutFilterLifetime;

LyricPanelWindow::~LyricPanelWindow(){shutdown();if(backgroundBrush_)DeleteObject(backgroundBrush_);}
void LyricPanelWindow::set_host_theme_source(std::function<DuiThemeColors()> source){hostThemeSource_=std::move(source);refresh_host_theme(true);}
void LyricPanelWindow::refresh_host_theme(bool sample){
 if(viewMode_!="panel"||!hostThemeSource_)return;
 ++hostThemeQueries_;const auto queried=hostThemeSource_();
 const bool testOverride=testDuiBackground_.has_value();
 const auto duiOverride=testOverride?*testDuiBackground_:queried.backgroundOverride;
 std::optional<COLORREF> sampled;
 if(sample&&hostThemeActive_&&!duiOverride){
  sampled=testBackgroundWindow_?sample_adjacent_host_background(core_api::get_main_window(),testBackgroundWindow_):sample_adjacent_host_background(core_api::get_main_window(),window_);
  ++hostBackgroundSamples_;
 }
 const auto selected=select_host_theme_colors(queried,sampled,queried.fallback.background);
 HostBackgroundSource source=testOverride?HostBackgroundSource::Synthetic:
  queried.backgroundOverride?HostBackgroundSource::Dui:
  sampled?HostBackgroundSource::Sampled:HostBackgroundSource::System;
 const bool changed=hostBackgroundSource_==HostBackgroundSource::Pending||
  host_background_changed(hostTheme_.background,selected.background)||
  hostTheme_.text!=selected.text||hostTheme_.highlight!=selected.highlight||
  hostBackgroundSource_!=source;
 if(changed)set_host_theme(selected,source);
}
void LyricPanelWindow::set_host_theme(HostThemeColors colors,HostBackgroundSource source){
 if(viewMode_!="panel")return;
 if(hostBackgroundSource_!=HostBackgroundSource::Pending&&
    !host_background_changed(hostTheme_.background,colors.background)&&hostTheme_.text==colors.text&&
    hostTheme_.highlight==colors.highlight&&hostBackgroundSource_==source)return;
 hostTheme_=colors;hostBackgroundSource_=source;++hostThemeChanges_;apply_native_background();send_host_theme();
 log_event({{"event","host_theme_colors_changed"},{"panelId",id_},{"background",host_color_css(colors.background)},{"text",host_color_css(colors.text)},{"highlight",host_color_css(colors.highlight)},{"source",host_background_source_name(source)},{"queryCount",hostThemeQueries_},{"sampleCount",hostBackgroundSamples_}});
}
void LyricPanelWindow::cancel_host_theme_refresh(HWND window){
 for(UINT_PTR timer:{themeDebounceTimer,trackThemeFirstTimer,trackThemeSecondTimer})KillTimer(window,timer);
}
void LyricPanelWindow::schedule_host_theme_refresh(){
 if(viewMode_!="panel"||!hostThemeActive_||!IsWindow(window_))return;
 cancel_host_theme_refresh(window_);SetTimer(window_,themeDebounceTimer,180,nullptr);
}
void LyricPanelWindow::schedule_track_theme_refresh(){
 if(viewMode_!="panel"||!hostThemeActive_||!IsWindow(window_))return;
 cancel_host_theme_refresh(window_);SetTimer(window_,trackThemeFirstTimer,350,nullptr);SetTimer(window_,trackThemeSecondTimer,1000,nullptr);
}
void LyricPanelWindow::update_test_host_background(const json& message){
 auto* rawWindow=message.contains("testBackgroundHwnd")?&message.at("testBackgroundHwnd"):nullptr;
 if(!rawWindow){testBackgroundWindow_=nullptr;testDuiBackground_.reset();return;}
 const auto raw=rawWindow->get<uint64_t>();const HWND candidate=reinterpret_cast<HWND>(static_cast<uintptr_t>(raw));
 DWORD pid=0;GetWindowThreadProcessId(candidate,&pid);
 if(!IsWindow(candidate)||pid!=GetCurrentProcessId()||!IsChild(core_api::get_main_window(),candidate))throw std::runtime_error("测试背景窗口必须是播放器进程内主窗口的可见子窗口");
 testBackgroundWindow_=candidate;
 if(message.contains("testDuiBackground"))testDuiBackground_=parse_host_color_css(message.at("testDuiBackground").get<std::string>());
 else testDuiBackground_=std::optional<COLORREF>{};
 schedule_host_theme_refresh();
}
void LyricPanelWindow::send_host_theme(){if(viewMode_=="panel")send({{"type","host_theme_colors"},{"background",host_color_css(hostTheme_.background)},{"text",host_color_css(hostTheme_.text)},{"highlight",host_color_css(hostTheme_.highlight)}});}
void LyricPanelWindow::apply_native_background(){
 hostThemeActive_=viewMode_=="panel"&&service().settings().value("panelBackgroundMode",std::string("host_theme"))=="host_theme";
 const COLORREF next=native_view_background(viewMode_=="panel",hostThemeActive_,hostTheme_);
 if(!backgroundBrush_||backgroundColor_!=next){auto brush=CreateSolidBrush(next);if(brush){auto old=backgroundBrush_;backgroundBrush_=brush;backgroundColor_=next;if(old)DeleteObject(old);if(IsWindow(window_))InvalidateRect(window_,nullptr,TRUE);}}
 if(controller_){ComPtr<ICoreWebView2Controller2> controller2;if(SUCCEEDED(controller_.As(&controller2))){const bool transparent=viewMode_=="desktop"||viewMode_=="floating"||viewMode_=="settings";
  controller2->put_DefaultBackgroundColor(transparent?COREWEBVIEW2_COLOR{0,0,0,0}:COREWEBVIEW2_COLOR{255,GetRValue(next),GetGValue(next),GetBValue(next)});
 }}
}
void LyricPanelWindow::shutdown(){
 stop_spectrum(false);
 const auto window=window_;if(window){KillTimer(window,1);KillTimer(window,prewarmTimer);KillTimer(window,settingsPrewarmTimer);KillTimer(window,firstPaintFallbackTimer);FullscreenLyricWindow::instance().owner_destroyed(window);if(viewMode_=="panel")SettingsLyricWindow::instance().owner_destroyed(window);}
 presentation_.navigating();if(composition_)composition_->put_RootVisualTarget(nullptr);
 if(composition_&&cursorChangedRegistered_){composition_->remove_CursorChanged(cursorChangedToken_);cursorChangedRegistered_=false;}
 if(controller_)controller_->Close();web_.Reset();controller_.Reset();composition_.Reset();
 if(compositionTarget_)compositionTarget_->SetRoot(nullptr);
 if(compositionDevice_)compositionDevice_->Commit();
 compositionVisual_.Reset();compositionTarget_.Reset();compositionDevice_.Reset();
 if(ownsWindow_&&IsWindow(window))DestroyWindow(window);window_=nullptr;
}
void LyricPanelWindow::focus(){if(!IsWindow(window_)||!presentation_.can_focus(IsWindowVisible(window_)!=FALSE))return;SetForegroundWindow(GetAncestor(window_,GA_ROOT));SetFocus(window_);if(controller_)controller_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);}
json LyricPanelWindow::diagnostic() const{
 RECT r{};if(IsWindow(window_))GetWindowRect(window_,&r);
 COREWEBVIEW2_COLOR color{255,view_background_red,view_background_green,view_background_blue};ComPtr<ICoreWebView2Controller2> controller2;BOOL visible=FALSE;
 if(controller_&&SUCCEEDED(controller_.As(&controller2)))controller2->get_DefaultBackgroundColor(&color);
 if(controller_)controller_->get_IsVisible(&visible);
 const auto root=IsWindow(window_)?GetAncestor(window_,GA_ROOT):nullptr;
 return {{"panelId",id_},{"panelHwnd",(uint64_t)(uintptr_t)window_},{"viewMode",viewMode_},{"ready",presentation_.ready},
  {"firstPaintReady",presentation_.painted},{"controllerVisible",visible!=FALSE},{"hostVisible",IsWindowVisible(window_)!=FALSE},{"backgroundArgb",{color.A,color.R,color.G,color.B}},
  {"rootHwnd",(uint64_t)(uintptr_t)root},{"compositionEnabled",composition_!=nullptr},{"directComposition",compositionDevice_!=nullptr},
   {"cursorChangedRegistered",cursorChangedRegistered_},
  {"defaultBackgroundAlpha",color.A},{"transparentBackground",color.A==0},{"style",IsWindow(root)?(uint64_t)GetWindowLongPtrW(root,GWL_STYLE):0},
  {"exStyle",IsWindow(root)?(uint64_t)GetWindowLongPtrW(root,GWL_EXSTYLE):0},
  {"hostThemeActive",hostThemeActive_},{"hostThemeSynthetic",hostBackgroundSource_==HostBackgroundSource::Synthetic},{"hostThemeSource",host_background_source_name(hostBackgroundSource_)},{"hostThemeQueries",hostThemeQueries_},{"hostThemeChanges",hostThemeChanges_},{"hostBackgroundSamples",hostBackgroundSamples_},
  {"spectrumSampling",spectrumTimerActive_},{"spectrumFrames",spectrumFrames_},{"spectrumNonZeroFrames",spectrumNonZeroFrames_},{"spectrumPeak",spectrumPeak_},
  {"nativeBackgroundRgb",host_color_css(backgroundColor_)},{"hostThemeColors",{{"background",host_color_css(hostTheme_.background)},{"text",host_color_css(hostTheme_.text)},{"highlight",host_color_css(hostTheme_.highlight)}}},
  {"environmentIdentity",environmentIdentity_},{"browserProcessId",browserProcessId_},{"bounds",{r.left,r.top,r.right,r.bottom}}};
}
void LyricPanelWindow::create(HWND parent){
 apply_native_background();
 if(viewMode_=="desktop"||viewMode_=="floating"||viewMode_=="settings"){
  ownsWindow_=false;window_=parent;if(!IsWindow(window_))throw std::runtime_error("宿主窗口无效");
  panels.push_back(weak_from_this());initialize();SetTimer(window_,1,250,nullptr);
  log_event({{"event","panel_created"},{"panelId",id_},{"viewMode",viewMode_},{"dpi",GetDpiForWindow(window_)}});return;
 }
 static bool registered=[](){WNDCLASSW c{};c.lpfnWndProc=wndproc;c.hInstance=core_api::get_my_instance();c.lpszClassName=L"NeoESLyricPanel";c.hCursor=LoadCursor(nullptr,IDC_ARROW);return RegisterClassW(&c)!=0;}();(void)registered;
 window_=CreateWindowExW(0,L"NeoESLyricPanel",L"NeoESLyric 歌词",WS_CHILD|WS_VISIBLE|WS_CLIPCHILDREN,0,0,600,500,parent,nullptr,core_api::get_my_instance(),this);
 if(!window_)throw std::runtime_error("创建歌词窗口失败");panels.push_back(weak_from_this());initialize();SetTimer(window_,1,250,nullptr);
 log_event({{"event","panel_created"},{"panelId",id_},{"viewMode",viewMode_},{"dpi",GetDpiForWindow(window_)}});
}
LRESULT CALLBACK LyricPanelWindow::wndproc(HWND h,UINT m,WPARAM w,LPARAM l){auto p=(LyricPanelWindow*)GetWindowLongPtrW(h,GWLP_USERDATA);if(m==WM_NCCREATE){p=(LyricPanelWindow*)((CREATESTRUCTW*)l)->lpCreateParams;SetWindowLongPtrW(h,GWLP_USERDATA,(LONG_PTR)p);}
 if(m==WM_ERASEBKGND){RECT r{};GetClientRect(h,&r);FillRect((HDC)w,&r,p&&p->backgroundBrush_?p->backgroundBrush_:view_background_brush());return 1;}
 if(m==WM_PAINT){PAINTSTRUCT paint{};BeginPaint(h,&paint);FillRect(paint.hdc,&paint.rcPaint,p&&p->backgroundBrush_?p->backgroundBrush_:view_background_brush());EndPaint(h,&paint);return 0;}
 if(p){if(m==WM_SIZE||m==WM_DPICHANGED||m==WM_SHOWWINDOW||m==WM_WINDOWPOSCHANGED){p->resize();p->update_spectrum_state();if(p->viewMode_=="panel")p->schedule_host_theme_refresh();return 0;}if(m==WM_TIMER){if(w==firstPaintFallbackTimer)p->first_paint_fallback();else if(w==prewarmTimer){KillTimer(h,prewarmTimer);if(p->viewMode_=="panel")try{FullscreenLyricWindow::instance().prewarm(p->shared_from_this());}catch(const std::exception& e){log_event({{"event","fullscreen_prewarm_failed"},{"message",e.what()}});}}else if(w==settingsPrewarmTimer){KillTimer(h,settingsPrewarmTimer);if(p->viewMode_=="panel")try{SettingsLyricWindow::instance().prewarm(p->shared_from_this());}catch(const std::exception& e){log_event({{"event","settings_prewarm_failed"},{"message",e.what()}});}}else if(w==desktopPrewarmTimer){KillTimer(h,desktopPrewarmTimer);if(p->viewMode_=="panel")try{DesktopLyricWindow::instance().prewarm();}catch(const std::exception& e){log_event({{"event","desktop_prewarm_failed"},{"message",e.what()}});}}else if(w==themeDebounceTimer||w==trackThemeFirstTimer||w==trackThemeSecondTimer){KillTimer(h,w);p->refresh_host_theme(true);}else if(w==spectrumTimer)p->spectrum_tick();else if(w==1)p->execute_probe();return 0;}
  if(m==toggleFullscreenMessage){try{if(p->fullscreen())FullscreenLyricWindow::instance().request_close();else FullscreenLyricWindow::instance().open(p->shared_from_this());}catch(const std::exception& e){p->send({{"type","notice"},{"message",e.what()}});}return 0;}
  if(m==openSettingsMessage&&p->viewMode_=="panel"){try{SettingsLyricWindow::instance().open(p->shared_from_this());}catch(const std::exception& e){p->send({{"type","notice"},{"message",e.what()}});}return 0;}
  if(m==WM_DESTROY){p->stop_spectrum(false);KillTimer(h,1);KillTimer(h,prewarmTimer);KillTimer(h,settingsPrewarmTimer);KillTimer(h,desktopPrewarmTimer);KillTimer(h,firstPaintFallbackTimer);p->cancel_host_theme_refresh(h);FullscreenLyricWindow::instance().owner_destroyed(h);if(p->viewMode_=="panel")SettingsLyricWindow::instance().owner_destroyed(h);if(p->composition_&&p->cursorChangedRegistered_){p->composition_->remove_CursorChanged(p->cursorChangedToken_);p->cursorChangedRegistered_=false;}if(p->controller_)p->controller_->Close();p->web_.Reset();p->controller_.Reset();p->presentation_.navigating();p->window_=nullptr;}
  if(m==WM_NCDESTROY)SetWindowLongPtrW(h,GWLP_USERDATA,0);
 }
 return DefWindowProcW(h,m,w,l);
}
void LyricPanelWindow::first_paint_fallback(){
 KillTimer(window_,firstPaintFallbackTimer);
 if(!presentation_.ready||presentation_.painted)return;
 const bool force=firstPaintRecoveryRequested_;firstPaintRecoveryRequested_=true;
 send({{"type","prepare_first_paint"},{"force",force}});
 // Let an already queued MessageChannel task finish normally. A second,
 // bounded host watchdog can still recover if that task never runs.
 if(!force)SetTimer(window_,firstPaintFallbackTimer,200,nullptr);
}
void LyricPanelWindow::update_visibility(){if(controller_&&window_)controller_->put_IsVisible(presentation_.visible(IsWindowVisible(window_)!=FALSE,fullscreen()));}
void LyricPanelWindow::resize(){if(controller_&&window_){RECT r;GetClientRect(window_,&r);controller_->put_Bounds(r);update_visibility();controller_->NotifyParentWindowPositionChanged();}}
void LyricPanelWindow::resize_host(){resize();if(compositionDevice_)compositionDevice_->Commit();}
LRESULT LyricPanelWindow::composition_message(UINT message,WPARAM w,LPARAM l,bool& handled){
 handled=false;if(!composition_||!IsWindow(window_))return 0;
 if(message==toggleFullscreenMessage){FullscreenLyricWindow::instance().open(shared_from_this());handled=true;return 0;}
 if(message==WM_SIZE||message==WM_MOVE||message==WM_WINDOWPOSCHANGED){resize_host();if(viewMode_=="panel")schedule_host_theme_refresh();return 0;}
 if(message==WM_TIMER&&w==firstPaintFallbackTimer){first_paint_fallback();handled=true;return 0;}
 if(message==WM_TIMER&&(w==themeDebounceTimer||w==trackThemeFirstTimer||w==trackThemeSecondTimer)){KillTimer(window_,w);refresh_host_theme(true);handled=true;return 0;}
 if(message==WM_TIMER&&w==1){execute_probe();handled=true;return 0;}
 if(message==WM_SETFOCUS){controller_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);handled=true;return 0;}
 if(message==WM_SETCURSOR&&LOWORD(l)==HTCLIENT){HCURSOR cursor=nullptr;composition_->get_Cursor(&cursor);SetCursor(cursor?cursor:LoadCursor(nullptr,IDC_ARROW));handled=true;return TRUE;}
 const bool mouse=(message>=WM_MOUSEFIRST&&message<=WM_MOUSELAST)||message==WM_MOUSELEAVE;
 if(!mouse)return 0;
 // Composition controllers have no child HWND: explicitly deliver client input.
 if(GetWindowLongPtrW(window_,GWL_EXSTYLE)&WS_EX_TRANSPARENT){handled=true;return 0;}
 POINT point{GET_X_LPARAM(l),GET_Y_LPARAM(l)};UINT32 data=0;
 if(message==WM_MOUSEWHEEL||message==WM_MOUSEHWHEEL){ScreenToClient(window_,&point);data=(UINT32)(INT32)GET_WHEEL_DELTA_WPARAM(w);}
 if(message==WM_XBUTTONDOWN||message==WM_XBUTTONUP||message==WM_XBUTTONDBLCLK)data=GET_XBUTTON_WPARAM(w);
 const bool down=message==WM_LBUTTONDOWN||message==WM_RBUTTONDOWN||message==WM_MBUTTONDOWN||message==WM_XBUTTONDOWN;
 const bool up=message==WM_LBUTTONUP||message==WM_RBUTTONUP||message==WM_MBUTTONUP||message==WM_XBUTTONUP;
 if(down){SetFocus(window_);controller_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);SetCapture(window_);}
 if(message==WM_MOUSEMOVE&&!trackingMouse_){TRACKMOUSEEVENT track{sizeof(track),TME_LEAVE,window_,0};TrackMouseEvent(&track);trackingMouse_=true;}
 if(message==WM_MOUSELEAVE){trackingMouse_=false;point={0,0};}
 composition_->SendMouseInput((COREWEBVIEW2_MOUSE_EVENT_KIND)message,(COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS)(LOWORD(w)&0x7f),data,point);
 if(up&&GetCapture()==window_&&!(w&(MK_LBUTTON|MK_RBUTTON|MK_MBUTTON|MK_XBUTTON1|MK_XBUTTON2)))ReleaseCapture();
 handled=true;return message==WM_XBUTTONDOWN||message==WM_XBUTTONUP||message==WM_XBUTTONDBLCLK?TRUE:0;
}
void LyricPanelWindow::initialize(){auto weak=weak_from_this();WebViewEnvManager::instance().get([weak](HRESULT hr,ICoreWebView2Environment* env){auto p=weak.lock();if(!p||!IsWindow(p->window_))return;if(FAILED(hr)){log_event({{"event","environment_failed"},{"hr",hr}});SetWindowTextW(p->window_,L"WebView2 Runtime 初始化失败");return;}
 p->environmentIdentity_=(uint64_t)(uintptr_t)env;
 if(p->viewMode_=="desktop"||p->viewMode_=="floating"||p->viewMode_=="settings"){
  hr=DCompositionCreateDevice(nullptr,__uuidof(IDCompositionDevice),(void**)p->compositionDevice_.ReleaseAndGetAddressOf());
  if(SUCCEEDED(hr))hr=p->compositionDevice_->CreateTargetForHwnd(p->window_,TRUE,&p->compositionTarget_);
  if(SUCCEEDED(hr))hr=p->compositionDevice_->CreateVisual(&p->compositionVisual_);
  if(SUCCEEDED(hr))hr=p->compositionTarget_->SetRoot(p->compositionVisual_.Get());
  if(SUCCEEDED(hr))hr=p->compositionDevice_->Commit();
  if(FAILED(hr)){log_event({{"event","composition_failed"},{"hr",hr}});return;}
  hr=WebViewEnvManager::instance().CreateCompositionController(p->window_,Microsoft::WRL::Callback<ICoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler>([weak](HRESULT status,ICoreWebView2CompositionController* composition)->HRESULT{
   auto p=weak.lock();ComPtr<ICoreWebView2Controller> controller;if(composition)composition->QueryInterface(IID_PPV_ARGS(&controller));
   if(!p||!IsWindow(p->window_)){if(controller)controller->Close();return S_OK;}
   if(SUCCEEDED(status)&&composition&&controller){
    p->composition_=composition;status=composition->put_RootVisualTarget(p->compositionVisual_.Get());
    if(SUCCEEDED(status))status=p->composition_->add_CursorChanged(Microsoft::WRL::Callback<ICoreWebView2CursorChangedEventHandler>([weak](ICoreWebView2CompositionController* sender,IUnknown*)->HRESULT{
     auto view=weak.lock();if(!view||!IsWindow(view->window_))return S_OK;
     POINT point{};GetCursorPos(&point);ScreenToClient(view->window_,&point);RECT client{};GetClientRect(view->window_,&client);
     if(PtInRect(&client,point)){HCURSOR cursor=nullptr;if(SUCCEEDED(sender->get_Cursor(&cursor)))SetCursor(cursor?cursor:LoadCursor(nullptr,IDC_ARROW));}
     return S_OK;
    }).Get(),&p->cursorChangedToken_);
    if(SUCCEEDED(status))p->cursorChangedRegistered_=true;
    ComPtr<ICoreWebView2Controller2> controller2;if(SUCCEEDED(status))status=controller.As(&controller2);
    if(SUCCEEDED(status))status=controller2->put_DefaultBackgroundColor(COREWEBVIEW2_COLOR{0,0,0,0});
    if(SUCCEEDED(status))status=p->compositionDevice_->Commit();
   }else if(SUCCEEDED(status))status=E_NOINTERFACE;
   p->controller_created(status,controller.Get());return S_OK;
  }).Get());
  if(FAILED(hr))log_event({{"event","composition_controller_failed"},{"hr",hr}});return;
 }
 env->CreateCoreWebView2Controller(p->window_,Microsoft::WRL::Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>([weak](HRESULT status,ICoreWebView2Controller* controller)->HRESULT{
  auto p=weak.lock();if(!p||!IsWindow(p->window_)){if(controller)controller->Close();return S_OK;}p->controller_created(status,controller);return S_OK;
 }).Get());});}
void LyricPanelWindow::controller_created(HRESULT status,ICoreWebView2Controller* controller){
  auto p=shared_from_this();auto weak=weak_from_this();
  if(FAILED(status)||!controller){if(controller)controller->Close();log_event({{"event","controller_failed"},{"viewMode",viewMode_},{"hr",status}});return;}
  // Do this before getting/navigating the page: the controller's initial surface
  // must never be a visible white rectangle, including during a reload.
  controller->put_IsVisible(FALSE);ComPtr<ICoreWebView2Controller2> background;
  HRESULT backgroundStatus=controller->QueryInterface(IID_PPV_ARGS(&background));
  const bool transparent=viewMode_=="desktop"||viewMode_=="floating"||viewMode_=="settings";
  if(SUCCEEDED(backgroundStatus))backgroundStatus=background->put_DefaultBackgroundColor(transparent?COREWEBVIEW2_COLOR{0,0,0,0}:COREWEBVIEW2_COLOR{255,GetRValue(backgroundColor_),GetGValue(backgroundColor_),GetBValue(backgroundColor_)});
  if(FAILED(backgroundStatus)){controller->Close();log_event({{"event","controller_background_failed"},{"hr",backgroundStatus}});return;}
  p->presentation_.navigating();p->controller_=controller;controller->get_CoreWebView2(&p->web_);p->web_->get_BrowserProcessId(&p->browserProcessId_);
  log_event({{"event","controller_environment"},{"panelId",p->id_},{"viewMode",p->viewMode_},{"environmentIdentity",p->environmentIdentity_},{"browserProcessId",p->browserProcessId_}});
  ComPtr<ICoreWebView2_3> mapping;HRESULT hr=p->web_.As(&mapping);if(SUCCEEDED(hr))hr=mapping->SetVirtualHostNameToFolderMapping(L"neoeslyric.local",resources().c_str(),COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS);
  log_event({{"event","virtual_host"},{"hr",hr},{"host","https://neoeslyric.local/"}});if(FAILED(hr))return;
  ComPtr<ICoreWebView2Settings> settings;p->web_->get_Settings(&settings);settings->put_AreDefaultContextMenusEnabled(FALSE);settings->put_IsStatusBarEnabled(FALSE);settings->put_AreDevToolsEnabled(FALSE);
  p->web_->add_NavigationStarting(Microsoft::WRL::Callback<ICoreWebView2NavigationStartingEventHandler>([weak](ICoreWebView2*,ICoreWebView2NavigationStartingEventArgs* args)->HRESULT{LPWSTR uri=nullptr;args->get_Uri(&uri);std::wstring value=uri?uri:L"";CoTaskMemFree(uri);if(value.rfind(L"https://neoeslyric.local/",0)!=0)args->put_Cancel(TRUE);else if(auto p=weak.lock()){p->presentation_.navigating();p->update_visibility();log_event({{"event","navigation_dark_gate"},{"panelId",p->id_},{"viewMode",p->viewMode_}});}return S_OK;}).Get(),&p->navigationToken_);
  p->web_->add_NewWindowRequested(Microsoft::WRL::Callback<ICoreWebView2NewWindowRequestedEventHandler>([](ICoreWebView2*,ICoreWebView2NewWindowRequestedEventArgs* a)->HRESULT{a->put_Handled(TRUE);return S_OK;}).Get(),&p->newWindowToken_);
  p->web_->add_WebMessageReceived(Microsoft::WRL::Callback<ICoreWebView2WebMessageReceivedEventHandler>([weak](ICoreWebView2*,ICoreWebView2WebMessageReceivedEventArgs* a)->HRESULT{auto p=weak.lock();if(!p)return S_OK;LPWSTR src=nullptr;a->get_Source(&src);std::wstring origin=src?src:L"";CoTaskMemFree(src);if(origin.rfind(L"https://neoeslyric.local/",0)!=0)return S_OK;LPWSTR raw=nullptr;if(SUCCEEDED(a->get_WebMessageAsJson(&raw))){try{p->receive(json::parse(utf8(raw)));}catch(const std::exception& e){p->send({{"type","notice"},{"message",e.what()}});}CoTaskMemFree(raw);}return S_OK;}).Get(),&p->messageToken_);
  controller->add_AcceleratorKeyPressed(Microsoft::WRL::Callback<ICoreWebView2AcceleratorKeyPressedEventHandler>([weak](ICoreWebView2Controller*,ICoreWebView2AcceleratorKeyPressedEventArgs* a)->HRESULT{auto p=weak.lock();if(!p)return S_OK;UINT key;a->get_VirtualKey(&key);COREWEBVIEW2_KEY_EVENT_KIND kind;a->get_KeyEventKind(&kind);INT physical;a->get_KeyEventLParam(&physical);
   const auto code=shortcut_code(key);
   const bool alt=(code&(HOTKEYF_ALT<<8))!=0,ctrl=(code&(HOTKEYF_CONTROL<<8))!=0,win=(code&(HOTKEYF_EXT<<8))!=0,shift=(code&(HOTKEYF_SHIFT<<8))!=0;
   const bool down=kind==COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN||kind==COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN;
   const bool fullscreenKey=(key==VK_F11&&!alt&&!ctrl&&!win&&!shift)||(key==VK_RETURN&&alt&&!ctrl&&!win&&!shift);
   if(p->viewMode_=="settings"&&key==VK_ESCAPE){
    a->put_Handled(TRUE);if(down&&!key_is_repeated(physical))SettingsLyricWindow::instance().request_close();return S_OK;
   }
    if(is_local_key(key)){
     const bool appForeground=player_is_foreground()&&GetAncestor(p->window_,GA_ROOT)==GetForegroundWindow();
     const auto action=classify_webview_local_shortcut(down,key,(LPARAM)physical,ctrl,alt,win,p->textFocus_,appForeground);
     log_event({{"event","local_shortcut_accelerator_seen"},{"virtualKey",key},{"viewMode",p->viewMode_},
      {"keyDown",down},{"repeat",key_is_repeated((LPARAM)physical)},{"textFocus",p->textFocus_},
      {"ctrl",ctrl},{"alt",alt},{"win",win},{"appForeground",appForeground},
      {"action",action==LocalShortcutAction::toggle_desktop?"toggle_desktop":action==LocalShortcutAction::toggle_fullscreen?"toggle_fullscreen":"none"}});
     if(action!=LocalShortcutAction::none){
      // Consume the OEM key before it reaches the DOM so the binding is based
      // on VK_OEM_1/VK_OEM_7 and independent of the active keyboard layout.
      a->put_Handled(TRUE);
      fb2k::inMainThread([weak,key,action](){if(auto view=weak.lock();view&&player_is_foreground()&&
       GetAncestor(view->hwnd(),GA_ROOT)==GetForegroundWindow())run_local_shortcut(action,key,view->hwnd(),"webview_accelerator");});
      log_event({{"event","local_shortcut_queued"},{"virtualKey",key},
       {"action",action==LocalShortcutAction::toggle_desktop?"toggle_desktop":"toggle_fullscreen"},{"route","webview_accelerator"}});
      return S_OK;
     }
    }
   if(p->viewMode_=="settings")return S_OK;
   if((p->fullscreen()&&key==VK_ESCAPE)||fullscreenKey){
    a->put_Handled(TRUE);if(down&&!(physical&(1LL<<30))){if(key==VK_ESCAPE)FullscreenLyricWindow::instance().request_close();else PostMessageW(p->window_,toggleFullscreenMessage,0,0);}return S_OK;
   }
   if(p->textFocus_&&!alt&&!win&&((!ctrl&&key<VK_F1)||(ctrl&&(key=='A'||key=='C'||key=='V'||key=='X'||key=='Z'||key=='Y'||key==VK_LEFT||key==VK_RIGHT||key==VK_HOME||key==VK_END||key==VK_BACK||key==VK_DELETE||key==VK_CONTROL))))return S_OK;
   if(key==VK_TAB||key==VK_ESCAPE||key==VK_APPS)return S_OK;
   // Printable key events are exclusively owned by the DOM host_key bridge.
   // Some WebView2 versions raise this callback for Space, others only keydown;
   // allowing the DOM path in both cases prevents missed or double toggles.
   if(!ctrl&&!alt&&!win&&keyboard_shortcut_manager::is_text_key(key))return S_OK;
   a->put_Handled(TRUE);UINT msg=kind==COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN?WM_KEYDOWN:kind==COREWEBVIEW2_KEY_EVENT_KIND_KEY_UP?WM_KEYUP:kind==COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN?WM_SYSKEYDOWN:WM_SYSKEYUP;
   forward_key(key,msg,physical,code);log_event({{"event","shortcut_forwarded"},{"key",key},{"route","accelerator"}});return S_OK;}).Get(),&p->keyToken_);
  p->resize();p->web_->Navigate(wide("https://neoeslyric.local/index.html?viewMode="+viewMode_).c_str());
}
void LyricPanelWindow::send(const json& j){if(j.value("type","")=="settings")apply_native_background();if(web_&&presentation_.ready){auto message=j;message["viewMode"]=viewMode_;message["panelId"]=id_;web_->PostWebMessageAsJson(wide(message.dump()).c_str());}}
void LyricPanelWindow::sync(bool force){update_spectrum_state();send(playback_sync_payload(force));}
void LyricPanelWindow::stop_spectrum(bool sendZero){
 const bool wasActive=spectrumTimerActive_;
 if(window_)KillTimer(window_,spectrumTimer);
 spectrumTimerActive_=false;spectrumStream_.reset();
 if(sendZero&&(wasActive||spectrumHasSentFrame_)){
  send({{"type","spectrum_frame"},{"values",json::array_t(panel_spectrum_band_count,0)}});
 }
 if(wasActive)log_event({{"event","spectrum_stopped"},{"panelId",id_},{"frames",spectrumFrames_},{"nonZeroFrames",spectrumNonZeroFrames_}});
 spectrumHasSentFrame_=false;
}
void LyricPanelWindow::update_spectrum_state(){
 if(viewMode_!="panel"||!presentation_.ready||!IsWindow(window_)){stop_spectrum(true);return;}
 const auto root=GetAncestor(window_,GA_ROOT);
 const bool visible=IsWindowVisible(window_)!=FALSE&&(!root||!IsIconic(root));
 const auto fullscreen=FullscreenLyricWindow::instance().diagnostic().value("isOpen",false);
 spectrumViewSuppressed_=fullscreen;
 const bool enabled=service().settings().value("panelSpectrumEnabled",true);
 auto playback=playback_control::get();
 const bool playing=playback->is_playing()&&!playback->is_paused();
 if(!visible||!enabled||!playing||spectrumViewSuppressed_){stop_spectrum(true);return;}
 if(spectrumTimerActive_)return;
 try{
  visualisation_manager::get()->create_stream(spectrumStream_,visualisation_manager::KStreamFlagNewFFT);
  spectrumStream_->set_channel_mode(visualisation_stream_v2::channel_mode_mono);
  if(!SetTimer(window_,spectrumTimer,33,nullptr)){spectrumStream_.reset();return;}
  spectrumTimerActive_=true;spectrumHasSentFrame_=false;
  log_event({{"event","spectrum_started"},{"panelId",id_},{"viewMode",viewMode_},{"intervalMs",33},{"fftSize",4096}});
 }catch(const std::exception& e){spectrumStream_.reset();log_event({{"event","spectrum_start_failed"},{"panelId",id_},{"message",e.what()}});}
}
void LyricPanelWindow::spectrum_tick(){
 if(!spectrumTimerActive_||viewMode_!="panel")return;
 const auto root=GetAncestor(window_,GA_ROOT);
 auto playback=playback_control::get();
 if(!IsWindowVisible(window_)||(root&&IsIconic(root))||!playback->is_playing()||playback->is_paused()||!service().settings().value("panelSpectrumEnabled",true)||spectrumViewSuppressed_){
  stop_spectrum(true);return;
 }
 constexpr unsigned fftSize=4096;
 audio_chunk_impl spectrum;
 double offset=0;
 if(!spectrumStream_||!spectrumStream_->get_absolute_time(offset)||!spectrumStream_->get_spectrum_absolute(spectrum,offset,fftSize)||spectrum.get_sample_count()==0||spectrum.get_channels()==0){
  send({{"type","spectrum_frame"},{"values",json::array_t(panel_spectrum_band_count,0)}});spectrumHasSentFrame_=true;++spectrumFrames_;return;
 }
 const auto count=std::min<std::size_t>(spectrum.get_sample_count(),fftSize/2);
 const auto channels=spectrum.get_channels();
 const auto values=aggregate_spectrum(spectrum.get_data(),count,channels,fftSize,spectrum.get_srate());
 json output=json::array();unsigned peak=0;bool nonZero=false;
 for(const auto value:values){output.push_back(value);peak=std::max(peak,static_cast<unsigned>(value));nonZero=nonZero||value!=0;}
 ++spectrumFrames_;if(nonZero)++spectrumNonZeroFrames_;spectrumPeak_=peak;spectrumHasSentFrame_=true;
 send({{"type","spectrum_frame"},{"values",std::move(output)}});
}
void LyricPanelWindow::refresh(bool loadResources){auto t=current_track();json overrides=json::object();try{overrides=service().overrides();}catch(const std::exception& e){send({{"type","notice"},{"message",std::string("读音纠错词典无效：")+e.what()}});log_event({{"event","overrides_invalid"}});}send({{"type","track"},{"trackId",t.id},{"title",t.title},{"artist",t.artist},{"album",t.album},{"quality",t.quality},{"overrides",overrides}});sync(true);if(t.id.empty()||!loadResources)return;
 resourceTrack=t.id;
 if(std::filesystem::exists(profile_path().parent_path()/"neo-test-mode"))log_event({{"event","test_track"},{"path",t.path},{"embeddedBytes",t.embedded.size()}});
 service().load(t,[id=t.id](json j){log_event({{"event","service_message"},{"type",j.value("type","")},{"source",j.value("source","")},{"rawBytes",j.value("raw",std::string()).size()}});fb2k::inMainThread([id,j=std::move(j)](){if(current_track().id==id)broadcast_message(j);});});
 // Album art extraction runs in foobar2000's worker pool; large or non-web covers are transcoded cleanly off the UI thread.
 metadb_handle_ptr track;if(playback_control::get()->get_now_playing(track)){fb2k::splitTask([track,id=t.id](){try{
  metadb_handle_list list;list.add_item(track);
  const std::array<GUID,5> artIds={album_art_ids::cover_front,album_art_ids::artist,album_art_ids::disc,album_art_ids::cover_back,album_art_ids::icon};
  pfc::list_t<GUID> ids;for(const auto& artId:artIds)ids.add_item(artId);
  auto extractor=album_art_manager_v2::get()->open(list,ids,fb2k::noAbort);
  album_art_data_ptr data;
  for(const auto& artId:artIds){
   try{auto candidate=extractor->query(artId,fb2k::noAbort);if(candidate.is_valid()&&candidate->get_size()>0){data=candidate;break;}}catch(...){}
  }
  if(!data.is_valid()||data->get_size()==0)return;
  auto dataUrl=encode_cover_data_url(static_cast<const uint8_t*>(data->get_ptr()),data->get_size());
  if(dataUrl.empty())return;
  fb2k::inMainThread([id,dataUrl=std::move(dataUrl)](){if(current_track().id==id)broadcast_message({{"type","cover"},{"trackId",id},{"cover",dataUrl}});});
 }catch(...) {}});}
}
void LyricPanelWindow::receive(const json& j){auto type=j.value("type","");auto weak=weak_from_this();
 if(type=="overlay_command"){
  // Window move/size loops and destruction must leave WebView's callback first.
  fb2k::inMainThread([weak,j](){try{overlay_command(j);}catch(const std::exception& e){if(auto p=weak.lock())p->send({{"type","notice"},{"message",e.what()}});}});return;
 }
 if(handle_playback_command(j,[weak](const json& reply){if(auto p=weak.lock())p->send(reply);}))return;
 if(type=="enter_fullscreen"){if(!fullscreen())PostMessageW(window_,toggleFullscreenMessage,0,0);return;}
 if(type=="exit_fullscreen"){FullscreenLyricWindow::instance().request_close();return;}
 if(type=="open_settings_window"&&viewMode_=="panel"){PostMessageW(window_,openSettingsMessage,0,0);return;}
 if(type=="close_settings_window"&&viewMode_=="settings"){SettingsLyricWindow::instance().request_close();return;}
 if(type=="drag_settings_window"&&viewMode_=="settings"){fb2k::inMainThread([](){SettingsLyricWindow::instance().start_drag();});return;}
 if(type=="local_shortcut"){
  const UINT key=j.value("keyCode",0u);
  const auto action=classify_local_shortcut(key,0,j.value("ctrlKey",false),j.value("altKey",false),
   j.value("metaKey",false),textFocus_,player_is_foreground()&&GetAncestor(window_,GA_ROOT)==GetForegroundWindow());
  if(action!=LocalShortcutAction::none&&!j.value("repeat",false)){
   fb2k::inMainThread([weak,action,key](){if(auto view=weak.lock();view&&player_is_foreground()&&
     GetAncestor(view->hwnd(),GA_ROOT)==GetForegroundWindow())run_local_shortcut(action,key,view->hwnd(),"webview");});
  }
  return;
 }
 if(type=="scan_missing_metadata"){
  metadb_handle_ptr handle;if(!playback_control::get()->get_now_playing(handle)){send({{"type","metadata_candidates"},{"status","no_candidates"},{"items",json::array()},{"missingFields",json::array()},{"manual",true},{"message","当前没有正在播放的本地曲目"}});return;}
  auto metadataTrack=track_from_handle(handle);
  if(j.contains("trackId")&&j["trackId"]!=metadataTrack.id)return;
  send({{"type","metadata_scan"},{"trackId",metadataTrack.id},{"manual",true},{"message","正在检查本地字段与在线候选…"}});
  schedule_metadata_scan(handle,std::move(metadataTrack),true,false);return;
 }
 if(type=="first_paint_ready"){
  KillTimer(window_,firstPaintFallbackTimer);
  if(presentation_.first_paint()){
   update_visibility();if(fullscreen()&&IsWindowVisible(window_))focus();
   // WM_TIMER is delivered only after higher-priority UI/paint work is drained.
   if(viewMode_=="panel"){SetTimer(window_,prewarmTimer,350,nullptr);SetTimer(window_,settingsPrewarmTimer,650,nullptr);SetTimer(window_,desktopPrewarmTimer,950,nullptr);schedule_host_theme_refresh();}
   log_event({{"event","first_paint_ready"},{"panelId",id_},{"viewMode",viewMode_},{"hostVisible",IsWindowVisible(window_)!=FALSE},{"controllerVisible",presentation_.visible(IsWindowVisible(window_)!=FALSE,fullscreen())}});
  }return;
 }
 if(type=="request_fonts"){request_fonts(weak);return;}
 if(type=="undo_metadata"){undo_latest_metadata();return;}
 if(type=="apply_metadata"){
  const auto selectedTrack=service().metadata_track(j.at("trackId").get<std::string>());
  if(selectedTrack.id.empty())throw std::runtime_error("该候选已失效，请重新检查歌曲信息");
  pfc::string8 canonical;filesystem::g_get_canonical_path(selectedTrack.path.c_str(),canonical);
  metadb_handle_ptr handle;metadb::get()->handle_create(handle,make_playable_location(canonical.c_str(),selectedTrack.subsong));
  apply_metadata_candidate(handle,j.at("candidateId").get<std::string>(),j.at("fields"),true,false,selectedTrack.id);return;
 }
 auto t=current_track();if(j.contains("trackId")&&j["trackId"]!=t.id)return;
 if(type=="ready"){
  firstPaintRecoveryRequested_=false;
  presentation_.ready=true;send({{"type","view_mode"}});send({{"type","settings"},{"value",service().settings()}});send_host_theme();
  // A hidden controller throttles page timers as well as rAF. Keep the native
  // timer only as a recovery path; the sentinel below normally flushes layout
  // immediately. Only the page's acknowledgement can reveal the controller.
  // Deliver local/cache lyrics before auxiliary device/window messages.
  if(viewMode_!="settings"){refresh(false);hydrate_view(*this);}
  // WebMessages preserve the initial state order. MessageChannel on the page
  // then flushes styled layout without waiting for a background timer or rAF.
  send({{"type","flush_first_paint"}});
  if(!presentation_.painted)SetTimer(window_,firstPaintFallbackTimer,120,nullptr);
  send(audio_outputs());auto state=overlay_window_state();state["type"]="window_state";send(state);
  // An actual cold settings open may precede WebMessage readiness.
  if(viewMode_=="settings"&&IsWindowVisible(GetAncestor(window_,GA_ROOT)))send({{"type","view_opened"}});
  log_event({{"event","web_ready"},{"panelId",id_},{"viewMode",viewMode_},{"environmentIdentity",environmentIdentity_},{"browserProcessId",browserProcessId_}});
 }
 else if(type=="focus")textFocus_=j.value("value",false);
 else if(type=="host_key"&&!textFocus_){int key=j.value("keyCode",0);if(key>=32&&key<=254&&keyboard_shortcut_manager::is_text_key((UINT)key)){
  LPARAM scan=1|(MapVirtualKeyW((UINT)key,MAPVK_VK_TO_VSC)<<16);if(j.value("repeat",false))scan|=(1LL<<30);
  unsigned code=(UINT)key;
  // Modern pages send event snapshots. Retain compatibility with older pages.
  if(j.contains("shiftKey")){
   if(j.value("shiftKey",false))code|=(HOTKEYF_SHIFT<<8);
   if(j.value("ctrlKey",false))code|=(HOTKEYF_CONTROL<<8);
   if(j.value("altKey",false))code|=(HOTKEYF_ALT<<8);
   if(j.value("metaKey",false))code|=(HOTKEYF_EXT<<8);
  }else code=shortcut_code((UINT)key);
  forward_key((UINT)key,WM_KEYDOWN,scan,code);log_event({{"event","shortcut_forwarded"},{"key",key},{"route","printable_key"}});
 }}
 else if(type=="diagnostic"){auto d=j;d["detailEvent"]=d.value("event","");d["event"]="frontend";log_event(d);}
 else if(type=="cache_document")service().cache_document(t.id,j.at("document"));
 else if(type=="settings"){service().settings(j.at("value"));broadcast_message({{"type","settings"},{"value",service().settings()}});}
 else if(type=="reload")refresh();
 else if(type=="set_offset"){service().set_offset(t,j.at("value").get<int>());broadcast_message({{"type","lyrics"},{"trackId",t.id},{"document",service().current(t).value("document",json())},{"raw",service().current(t).value("raw","")},{"source",service().current(t).value("source","cache")},{"offsetMs",j.at("value")}});}
 else if(type=="search"||type=="select_candidate"){const bool selected=type=="select_candidate";auto callback=[weak,id=t.id,selected](json r){fb2k::inMainThread([weak,id,selected,r=std::move(r)](){if(current_track().id!=id)return;if(selected)broadcast_message(r);else if(auto p=weak.lock())p->send(r);});};if(type=="search")service().search(t,j.value("query",""),callback);else service().select(t,j.value("id",""),callback);}
 else if(type=="save_local"||type=="save_tags"){
  metadb_handle_ptr handle;if(playback_control::get()->get_now_playing(handle))save_current_lyrics_safely(handle,type=="save_local");
 }
 else if(type=="open_directory")ShellExecuteW(window_,L"open",(service().root()/"cache").c_str(),nullptr,nullptr,SW_SHOWNORMAL);
}
void LyricPanelWindow::execute_probe(){
 update_visibility();
 // Explicit opt-in test seam, available only in a portable profile with a marker.
 auto dir=profile_path().parent_path();if(!std::filesystem::exists(dir/"portable_mode_enabled")||!std::filesystem::exists(dir/"neo-test-mode"))return;
 auto path=dir/"neo-probe.json";if(!std::filesystem::exists(path)||!web_||!presentation_.ready)return;
 try{std::ifstream f(path);json q;f>>q;if(q.contains("panelId")&&q.at("panelId")!=id_)return;auto id=q.at("id").get<std::string>();if(id==lastProbe_)return;lastProbe_=id;
 json menuCommandResult=nullptr;
 static std::string lastAction;
 // Only this existing, doubly opted-in portable probe may synthesize colors.
 // Production WebMessageReceived has no color injection command.
 if(q.contains("message")&&q["message"].value("type","")=="test_host_theme_colors"&&viewMode_=="panel"){
  const auto& m=q["message"];auto background=parse_host_color_css(m.value("background","")),text=parse_host_color_css(m.value("text","")),highlight=parse_host_color_css(m.value("highlight",""));
  if(!background||!text||!highlight)throw std::runtime_error("测试主题需要三个#RRGGBB颜色");set_host_theme({*background,*text,*highlight},HostBackgroundSource::Synthetic);
 }
 if(q.contains("message")&&q["message"].value("type","")=="test_same_process_theme_sample"&&viewMode_=="panel"){
  update_test_host_background(q.at("message"));refresh_host_theme(true);
 }
 if(q.contains("message")&&q["message"].value("type","")=="test_refresh_host_theme"&&viewMode_=="panel")refresh_host_theme(true);
 if(q.value("action","")=="new_panel"&&lastAction!=id){lastAction=id;ui_element_common_methods::get()->spawn_scratchbox(core_api::get_main_window(),ui_element_config::g_create_empty(panel_guid));}
 if(q.contains("message")&&q["message"].value("type","")=="test_metadata_candidate"){
  metadb_handle_ptr handle;if(!playback_control::get()->get_now_playing(handle))throw std::runtime_error("测试音频未播放");
  seed_portable_metadata_candidate(handle,q["message"].at("candidate"),q["message"].value("auto",false));
 } else if(q.contains("message"))receive(q.at("message"));
 if(q.contains("menuQueryIndex")){
  const auto index=q.at("menuQueryIndex").get<int>();
  if(index!=0&&index!=4)throw std::runtime_error("便携测试仅允许读取桌面开关或全屏命令状态");
  const auto guid=mainmenu_contract::commandGuids[(std::size_t)index];
  service_ptr_t<mainmenu_commands> command; t_uint32 resolvedIndex=0;
  const bool resolved=menu_item_resolver::g_resolve_main_command(guid,command,resolvedIndex);
  pfc::string8 display; t_uint32 flags=0;
  const bool displayAvailable=resolved&&command->get_display(resolvedIndex,display,flags);
  menuCommandResult={{"index",index},{"queried",true},{"resolved",resolved},
   {"resolvedIndex",resolvedIndex},{"displayAvailable",displayAvailable},{"display",display.c_str()},
   {"flags",flags},{"checked",(flags&mainmenu_commands::flag_checked)!=0}};
  if(!resolved||!displayAvailable)throw std::runtime_error("固定主菜单命令显示状态无法查询");
 }
 if(q.contains("menuCommandIndex")){
  const auto index=q.at("menuCommandIndex").get<int>();
  if(index<4||index>6)throw std::runtime_error("便携测试仅允许调用三项固定卡片联动命令");
  const auto guid=mainmenu_contract::commandGuids[(std::size_t)index];
  const bool executed=mainmenu_commands::g_execute(guid);
  service_ptr_t<mainmenu_commands> command; t_uint32 resolvedIndex=0;
  const bool resolved=menu_item_resolver::g_resolve_main_command(guid,command,resolvedIndex);
  pfc::string8 display; t_uint32 flags=0;
  const bool displayAvailable=resolved&&command->get_display(resolvedIndex,display,flags);
  menuCommandResult={{"index",index},{"executed",executed},{"resolved",resolved},
   {"resolvedIndex",resolvedIndex},{"displayAvailable",displayAvailable},{"display",display.c_str()},
   {"flags",flags},{"checked",(flags&mainmenu_commands::flag_checked)!=0}};
  if(!executed||!resolved||!displayAvailable)throw std::runtime_error("固定主菜单命令无法执行或查询显示状态");
 }
 // Test-only host-to-view injection is gated by the project portable marker
 // and its explicit neo-test-mode opt-in above. Normal runtime never accepts it.
 if(q.contains("hostMessage"))send(q.at("hostMessage"));
 if(q.contains("script")){auto output=dir/"neo-probe-result.json";auto panelId=id_,viewMode=viewMode_;auto panelHwnd=(uint64_t)(uintptr_t)window_,environmentIdentity=environmentIdentity_;auto browserProcessId=browserProcessId_;
  web_->ExecuteScript(wide(q.at("script").get<std::string>()).c_str(),Microsoft::WRL::Callback<ICoreWebView2ExecuteScriptCompletedHandler>([output,id,panelId,panelHwnd,viewMode,environmentIdentity,browserProcessId,menuCommandResult](HRESULT hr,LPCWSTR result)->HRESULT{
   try{auto host=playback_sync_payload(true);auto pc=playback_control::get();host["isPaused"]=pc->is_paused();host["outputs"]=audio_outputs();
    auto value=result?json::parse(utf8(result),nullptr,false):json();if(value.is_discarded())value=nullptr;
    std::ofstream f(output);f<<json({{"id",id},{"hr",hr},{"panelId",panelId},{"panelHwnd",panelHwnd},{"viewMode",viewMode},
      {"environmentIdentity",environmentIdentity},{"browserProcessId",browserProcessId},{"host",host},{"fullscreen",FullscreenLyricWindow::instance().diagnostic()},
      {"views",view_diagnostics()},{"overlays",overlay_window_state()},{"settingsWindow",SettingsLyricWindow::instance().diagnostic()},
      {"menuCommand",menuCommandResult},{"result",std::move(value)}}).dump(2);
   }catch(const std::exception& e){log_event({{"event","probe_result_error"},{"message",e.what()}});}return S_OK;
  }).Get());}
 }catch(const std::exception& e){log_event({{"event","probe_error"},{"message",e.what()}});}
}
}
