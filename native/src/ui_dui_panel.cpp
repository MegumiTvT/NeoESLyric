#include "host.h"
#include <objbase.h>
namespace neo {
const GUID panel_guid={0x6df0b2c1,0x870d,0x4da4,{0xb4,0x71,0x49,0x52,0xea,0xc3,0x81,0x15}};
class PanelInstance : public ui_element_instance, public ILyricPanelHost {
 std::string id_;std::shared_ptr<LyricPanelWindow> panel_;ui_element_instance_callback_ptr callback_;
public:
 PanelInstance(HWND parent,ui_element_config::ptr cfg,ui_element_instance_callback_ptr cb):callback_(cb){
  if(cfg->get_data_size()>0&&cfg->get_data_size()<128)id_.assign((const char*)cfg->get_data(),cfg->get_data_size());
  if(id_.empty()){GUID g;CoCreateGuid(&g);wchar_t s[40];StringFromGUID2(g,s,40);id_=utf8(s);}
  panel_=std::make_shared<LyricPanelWindow>(id_);
  // SDK ui_element.h: query_color returns false for an undefined override;
  // callback::getSysColor supplies the host's dark/light-aware fallback.
  panel_->set_host_theme_source([cb=callback_](){
   t_ui_color background=0;
   const bool explicitBackground=cb->query_color(ui_color_background,background);
   auto query=[&](const GUID& what,int fallback){
    t_ui_color value=0;
    return cb->query_color(what,value)?value:cb->getSysColor(fallback);
   };
   return DuiThemeColors{
    {explicitBackground?background:cb->getSysColor(COLOR_WINDOW),query(ui_color_text,COLOR_WINDOWTEXT),query(ui_color_highlight,COLOR_HOTLIGHT)},
    explicitBackground?std::optional<COLORREF>(background):std::nullopt
   };
  });
  panel_->create(parent);
 }
 HWND parent() const override{return GetParent(panel_->hwnd());}
 std::string panel_id() const override{return id_;}
 HWND get_wnd() override{return panel_->hwnd();}
 GUID get_guid() override{return panel_guid;}
 GUID get_subclass() override{return ui_element_subclass_playback_information;}
 void notify(const GUID& what,t_size,const void*,t_size) override{
  if(what==ui_element_notify_colors_changed||what==ui_element_notify_visibility_changed)panel_->schedule_host_theme_refresh();
 }
 void set_configuration(ui_element_config::ptr) override{ /* panel identity is stable for its lifetime */ }
 ui_element_config::ptr get_configuration() override{return ui_element_config::g_create(panel_guid,id_.data(),id_.size());}
};
class PanelElement : public ui_element_v2 {
public:
 GUID get_guid() override{return panel_guid;}
 GUID get_subclass() override{return ui_element_subclass_playback_information;}
 void get_name(pfc::string_base& s) override{s="NeoESLyric 歌词";}
 bool get_description(pfc::string_base& s) override{s="日语注音与逐字歌词面板";return true;}
 ui_element_config::ptr get_default_configuration() override{return ui_element_config::g_create_empty(panel_guid);}
 ui_element_instance_ptr instantiate(HWND parent,ui_element_config::ptr cfg,ui_element_instance_callback_ptr cb) override{return new service_impl_t<PanelInstance>(parent,cfg,cb);}
 ui_element_children_enumerator_ptr enumerate_children(ui_element_config::ptr) override{return nullptr;}
 t_uint32 get_flags() override{return KFlagHavePopupCommand;}
 bool bump() override{return false;}
};
static service_factory_single_t<PanelElement> factory;
}
