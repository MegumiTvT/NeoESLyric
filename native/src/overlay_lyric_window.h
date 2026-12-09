#pragma once
#include <windows.h>
#include <nlohmann/json.hpp>
#include <memory>
#include "overlay_state.h"
namespace neo {
class LyricPanelWindow;
class OverlayLyricWindow {
public:
 void prewarm();
 void open();
 void close(bool preserveOpen=false);
 void ensure_closed();
 void set_locked(bool);
 void set_opacity(double);
 void command(const nlohmann::json&);
 nlohmann::json diagnostic();
 bool is_open() const{return window_&&IsWindow(window_)&&visible_;}
protected:
 explicit OverlayLyricWindow(bool desktop):desktop_(desktop){}
private:
 static LRESULT CALLBACK wndproc(HWND,UINT,WPARAM,LPARAM);
 const char* mode() const{return desktop_?"desktop":"floating";}
 void ensure_state();void create_hidden();void hide();void persist();void capture_geometry();void schedule_save();void fit_monitor(bool initial=false);void resize();
 bool desktop_=false,loaded_=false,visible_=false,closing_=false,positioning_=false,shuttingDown_=false;
 HWND window_=nullptr;
 OverlayState state_{},persisted_{};
 std::shared_ptr<LyricPanelWindow> panel_;
};
class DesktopLyricWindow final:public OverlayLyricWindow {
 DesktopLyricWindow():OverlayLyricWindow(true){}
public:static DesktopLyricWindow& instance();
};
class FloatingLyricWindow final:public OverlayLyricWindow {
 FloatingLyricWindow():OverlayLyricWindow(false){}
public:static FloatingLyricWindow& instance();
};
void overlay_command(const nlohmann::json&);
nlohmann::json overlay_window_state();
void restore_overlays();
void shutdown_overlays();
}
