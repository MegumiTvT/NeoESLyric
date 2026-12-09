#include "host.h"
namespace neo {
class PortableTestBootstrap : public initquit {
public:
 void on_init() override {
  const auto root=profile_path().parent_path();
  if(!std::filesystem::exists(root/"portable_mode_enabled")||!std::filesystem::exists(root/"neo-test-mode"))return;
  SetTimer(nullptr,0,1200,[](HWND,UINT,UINT_PTR id,DWORD){KillTimer(nullptr,id);try{ui_element_common_methods::get()->spawn_scratchbox(core_api::get_main_window(),ui_element_config::g_create_empty(panel_guid));log_event({{"event","test_dui_scratchbox"}});}catch(const std::exception& e){log_event({{"event","test_bootstrap_error"},{"message",e.what()}});}});
 }
 void on_quit() override{}
};
static initquit_factory_t<PortableTestBootstrap> bootstrap;
}
