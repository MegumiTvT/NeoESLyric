#include "host.h"
#include "playback_controls.h"
#include <chrono>
#include <vector>

namespace neo {
namespace {
struct AudioOutput {
 GUID output{},device{};
 std::string id,name,type;
};
std::string guid_text(const GUID& value){return pfc::print_guid(value).c_str();}
std::string output_id(const GUID& output,const GUID& device){return audio_output_id(guid_text(output),guid_text(device));}
std::vector<AudioOutput> enumerate_outputs(const output_manager_v2::ptr& manager){
 std::vector<AudioOutput> result;
 manager->listDevices([&](const char* fullName,const GUID& output,const GUID& device){
  std::string type="音频输出";
  try{auto entry=output_entry::g_try_find(output);if(entry.is_valid()){const auto name=entry->get_name();if(name&&*name)type=name;}}catch(const std::exception&){}
  result.push_back({output,device,output_id(output,device),fullName?fullName:"未命名输出设备",std::move(type)});
 });
 return result;
}
void send_reply(const std::function<void(const json&)>& reply,const json& value){if(reply)reply(value);}
}

json playback_sync_payload(bool force){
 auto pc=playback_control::get();auto track=current_track();
 const bool active=pc->is_playing(),paused=active&&pc->is_paused();
 const double db=pc->get_volume();
 auto extended=playback_control_v3::tryGet();
 const bool custom=extended.is_valid()&&extended->custom_volume_is_active();
 bool muted=pc->is_muted();
 if(custom){
  auto latest=playback_control_v4::tryGet();
  if(latest.is_valid()){auto volume=latest->get_volume_interface();if(volume.is_valid()&&volume->getStyle()==volume_control::styleArbitrary)muted=volume->arbitraryGetMute();}
 }
 const auto tick=std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
 return {{"type","playback_sync"},{"trackId",track.id},{"isPlaying",active&&!paused},{"isPaused",paused},
  {"playbackState",playback_state_name(active,paused)},{"positionMs",pc->playback_get_position()*1000},
  {"durationMs",track.durationMs},{"hostTickMs",tick},{"force",force},
  {"volumeDb",custom?json():json(std::isfinite(db)?std::clamp(db,-100.0,0.0):-100.0)},
  {"volumeNormalized",custom||muted?0.0:normalized_volume(db)},{"muted",muted},{"customVolume",custom},
  {"canSeek",active&&pc->playback_can_seek()}};
}

json audio_outputs(){
 json message={{"type","audio_outputs"},{"devices",json::array()},{"selectedId",""},{"ok",true}};
 try{
  auto manager=output_manager_v2::get();auto config=manager->getCoreConfig();
  auto selectedId=output_id(config.m_output,config.m_device);message["selectedId"]=selectedId;
  bool selectedListed=false;
  for(const auto& output:enumerate_outputs(manager)){
   const bool selected=output.id==selectedId;selectedListed|=selected;
   message["devices"].push_back({{"id",output.id},{"outputType",output.type},{"name",output.name},{"selected",selected},{"available",true}});
  }
  if(!selectedListed)message["devices"].push_back({{"id",selectedId},{"outputType","当前输出"},{"name","当前输出设备（暂不可用）"},{"selected",true},{"available",false}});
 }catch(const std::exception& e){message["ok"]=false;message["error"]=std::string("无法枚举播放器音频输出：")+e.what();}
 return message;
}

bool handle_playback_command(const json& request,std::function<void(const json&)> reply){
 PlaybackRequest parsed;
 try{parsed=parse_playback_request(request);}
 catch(const std::exception& e){
  json result={{"type","command_result"},{"command",request.value("type",std::string())},{"ok",false},{"error",e.what()}};
  if(request.contains("requestId"))result["requestId"]=request["requestId"];
  send_reply(reply,result);return true;
 }
 if(parsed.action==PlaybackAction::unhandled)return false;
 // Web messages can arrive during nested UI callbacks. Always leave that stack
 // before invoking playback_control or changing foobar2000 output configuration.
 fb2k::inMainThread([request,parsed,reply=std::move(reply)](){
  json result={{"type","command_result"},{"command",parsed.command},{"ok",true}};
  if(request.contains("requestId"))result["requestId"]=request["requestId"];
  try{
   auto pc=playback_control::get();
   switch(parsed.action){
    case PlaybackAction::playPause:pc->play_or_pause();break;
    case PlaybackAction::previous:pc->previous();break;
    case PlaybackAction::next:pc->next();break;
    case PlaybackAction::seek:{
     if(request.contains("trackId")&&request["trackId"]!=current_track().id)throw std::runtime_error("曲目已切换，请重新调整播放位置");
     if(!pc->is_playing()||!pc->playback_can_seek())throw std::runtime_error("当前曲目暂不支持定位播放位置");
     const double target=bounded_seek(parsed.value,pc->playback_get_length()*1000);
     pc->playback_seek(target/1000);result["positionMs"]=target;break;
    }
    case PlaybackAction::volume:{
     auto extended=playback_control_v3::tryGet();
     if(extended.is_valid()&&extended->custom_volume_is_active())throw std::runtime_error("当前输出采用设备专用音量，请使用播放器原生音量控制");
     pc->set_volume((float)parsed.value);result["volumeDb"]=pc->get_volume();break;
    }
    case PlaybackAction::mute:pc->volume_mute_toggle();break;
    case PlaybackAction::listOutputs:{auto outputs=audio_outputs();send_reply(reply,outputs);if(!outputs.value("ok",false))throw std::runtime_error(outputs.value("error",std::string("音频设备枚举失败")));break;}
    case PlaybackAction::selectOutput:{
     auto manager=output_manager_v2::get();auto devices=enumerate_outputs(manager);
     const auto found=std::find_if(devices.begin(),devices.end(),[&](const auto& device){return device.id==parsed.deviceId;});
     if(found==devices.end())throw std::runtime_error("音频输出设备已断开或 ID 无效，请刷新列表");
     // Only the player's output/device pair changes. Buffer, bit-depth, flags,
     // Windows default endpoint and system sound settings remain untouched.
     manager->setCoreConfigDevice(found->output,found->device);
     const auto config=manager->getCoreConfig();
     result["selectedId"]=output_id(config.m_output,config.m_device);
     if(result["selectedId"]!=parsed.deviceId)throw std::runtime_error("播放器未确认所选输出设备，请检查设备是否可用");
     broadcast_audio_outputs();break;
    }
    default:break;
   }
   if(parsed.action!=PlaybackAction::listOutputs)broadcast_sync(true);
  }catch(const std::exception& e){result["ok"]=false;result["error"]=e.what();}
  log_event({{"event","playback_command"},{"command",parsed.command},{"ok",result["ok"]}});
  send_reply(reply,result);
 });
 return true;
}

class AudioOutputNotifications : public initquit,private output_config_change_callback,private output_devices_notify {
public:
 void on_init() override{
  manager_=output_manager_v2::tryGet();
  if(manager_.is_valid())manager_->addCallback(this);
  register_notify();
 }
 void on_quit() override{
  unregister_notify();
  if(manager_.is_valid()){manager_->removeCallback(this);manager_.release();}
 }
private:
 void outputConfigChanged() override{queue_update();}
 void output_devices_changed() override{queue_update();}
 void queue_update(){fb2k::inMainThread([](){broadcast_audio_outputs();broadcast_sync(true);});}
 output_manager_v2::ptr manager_;
};
static initquit_factory_t<AudioOutputNotifications> audioOutputNotifications;
}
