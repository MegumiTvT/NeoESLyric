#pragma once
#include <windows.h>
#include <objbase.h>
#include <WebView2.h>
#include <wrl.h>
#include <dcomp.h>
#include <foobar2000/SDK/foobar2000.h>
#include <foobar2000/SDK/vis.h>
#include <filesystem>
#include <functional>
#include <memory>
#include <vector>
#include "lyric_service.h"
#include "playback_controls.h"
#include "view_presentation.h"
#include "host_theme.h"
namespace neo {
using Microsoft::WRL::ComPtr;
std::wstring wide(const std::string&);
std::string utf8(const std::wstring&);
std::filesystem::path profile_path();
void log_event(const json&);
Service& service();
struct ILyricPanelHost { virtual HWND parent() const=0; virtual std::string panel_id() const=0; virtual ~ILyricPanelHost()=default; };
class WebViewEnvManager {
public:
 static WebViewEnvManager& instance();
 void get(std::function<void(HRESULT,ICoreWebView2Environment*)>);
 HRESULT CreateCompositionController(HWND,ICoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler*);
private:
 ComPtr<ICoreWebView2Environment> env_; bool creating_=false;
 std::vector<std::function<void(HRESULT,ICoreWebView2Environment*)>> waiters_;
};
class LyricPanelWindow : public std::enable_shared_from_this<LyricPanelWindow> {
public:
 explicit LyricPanelWindow(std::string id,std::string viewMode="panel"):id_(std::move(id)),viewMode_(std::move(viewMode)){}
 ~LyricPanelWindow();
 void create(HWND);
 void resize_host();
 LRESULT composition_message(UINT,WPARAM,LPARAM,bool& handled);
 HWND hwnd() const{return window_;}
 const std::string& id() const{return id_;}
 const std::string& view_mode() const{return viewMode_;}
 bool fullscreen() const{return viewMode_=="fullscreen";}
 bool text_input_focused() const{return textFocus_;}
 bool first_paint_ready() const{return presentation_.painted;}
 void focus();
 void update_visibility();
 void shutdown();
 json diagnostic() const;
 void send(const json&);
 void refresh(bool loadResources=true);
 void sync(bool force=false);
 void update_spectrum_state();
 void spectrum_tick();
 void execute_probe();
 void set_host_theme_source(std::function<DuiThemeColors()>);
 void schedule_host_theme_refresh();
 void schedule_track_theme_refresh();
private:
 static LRESULT CALLBACK wndproc(HWND,UINT,WPARAM,LPARAM);
 void initialize(); void controller_created(HRESULT,ICoreWebView2Controller*); void receive(const json&); void resize();
 void apply_native_background();
 void send_host_theme();
 void refresh_host_theme(bool sample);
 void set_host_theme(HostThemeColors,HostBackgroundSource);
 void cancel_host_theme_refresh(HWND);
 void update_test_host_background(const json&);
 void stop_spectrum(bool sendZero);
 void first_paint_fallback();
 HWND window_=nullptr; std::string id_,viewMode_; bool textFocus_=false;ViewPresentation presentation_;
 bool ownsWindow_=true,trackingMouse_=false;
 bool firstPaintRecoveryRequested_=false;
 uint64_t environmentIdentity_=0;UINT32 browserProcessId_=0;
 ComPtr<ICoreWebView2Controller> controller_; ComPtr<ICoreWebView2> web_;
 ComPtr<ICoreWebView2CompositionController> composition_;
 ComPtr<IDCompositionDevice> compositionDevice_; ComPtr<IDCompositionTarget> compositionTarget_; ComPtr<IDCompositionVisual> compositionVisual_;
 EventRegistrationToken messageToken_{},keyToken_{},navigationToken_{},newWindowToken_{},cursorChangedToken_{};
 bool cursorChangedRegistered_=false;
 std::string lastProbe_;
 HostThemeColors hostTheme_;
 std::function<DuiThemeColors()> hostThemeSource_;
 HostBackgroundSource hostBackgroundSource_=HostBackgroundSource::Pending;
 HWND testBackgroundWindow_=nullptr;
 std::optional<std::optional<COLORREF>> testDuiBackground_;
 HBRUSH backgroundBrush_=nullptr;COLORREF backgroundColor_=RGB(view_background_red,view_background_green,view_background_blue);
 bool hostThemeActive_=false;
 unsigned hostThemeQueries_=0,hostThemeChanges_=0,hostBackgroundSamples_=0;
 service_ptr_t<visualisation_stream_v2> spectrumStream_;
 bool spectrumTimerActive_=false,spectrumHasSentFrame_=false;
 bool spectrumViewSuppressed_=false;
 unsigned long long spectrumFrames_=0,spectrumNonZeroFrames_=0;
 unsigned spectrumPeak_=0;
};
/** One owned borderless window; its renderer uses the same shared environment. */
class FullscreenLyricWindow {
public:
 static FullscreenLyricWindow& instance();
 void prewarm(const std::shared_ptr<LyricPanelWindow>&);
 void open(const std::shared_ptr<LyricPanelWindow>&);
 void toggle_from_shortcut(const std::shared_ptr<LyricPanelWindow>&);
 void request_close();
 void close(bool restoreFocus=true);
 void owner_destroyed(HWND);
 json diagnostic() const;
private:
 static LRESULT CALLBACK wndproc(HWND,UINT,WPARAM,LPARAM);
 void create_hidden(const std::shared_ptr<LyricPanelWindow>&);void hide(bool restoreFocus=true);void fit_monitor();void resize();
 HWND window_=nullptr,ownerHwnd_=nullptr;bool closing_=false,fading_=false;
 double lastShowElapsedMs_=0;bool lastShowWasWarm_=false;unsigned createCount_=0;
 HRESULT transitionsStatus_=E_PENDING;
 std::weak_ptr<LyricPanelWindow> owner_;
 std::shared_ptr<LyricPanelWindow> panel_;
};
/** A non-modal settings editor owned by the foobar2000 main window. */
class SettingsLyricWindow {
public:
 static SettingsLyricWindow& instance();
 void prewarm(const std::shared_ptr<LyricPanelWindow>&);
 void open(const std::shared_ptr<LyricPanelWindow>&);
 void start_drag();
 void request_close();
 void close(bool restoreFocus=true);
 void owner_destroyed(HWND);
 json diagnostic() const;
private:
 static LRESULT CALLBACK wndproc(HWND,UINT,WPARAM,LPARAM);
 void hide(bool restoreFocus=true);
 void resize();
 HWND window_=nullptr,ownerHwnd_=nullptr;
 bool closing_=false;
 std::weak_ptr<LyricPanelWindow> owner_;
 std::shared_ptr<LyricPanelWindow> panel_;
};
extern const GUID panel_guid;
void broadcast_sync(bool=false);
void broadcast_track(metadb_handle_ptr,bool newTrack=false);
void broadcast_message(const json&);
void broadcast_audio_outputs();
std::shared_ptr<LyricPanelWindow> panel_for_menu_command();
Track current_track();
Track track_from_handle(metadb_handle_ptr);
void schedule_metadata_scan(metadb_handle_ptr,Track,bool manual=false,bool libraryScan=false);
}
