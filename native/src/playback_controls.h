#pragma once
#include "settings_store.h"
#include <algorithm>
#include <cmath>
#include <functional>
#include <stdexcept>
#include <string>

namespace neo {
// Shared, SDK-independent validation used by the real command dispatcher and
// native unit tests. The slider is linear in dB over foobar2000's [-100, 0] range.
enum class PlaybackAction { unhandled, playPause, previous, next, seek, volume, mute, listOutputs, selectOutput };
struct PlaybackRequest {
 PlaybackAction action = PlaybackAction::unhandled;
 std::string command;
 double value = 0;
 std::string deviceId;
};
inline double playback_number(const json& request,const char* field){
 const auto it=request.find(field);
 if(it==request.end()||!it->is_number())throw std::invalid_argument(std::string(field)+" 必须为有限数值");
 const auto value=it->get<double>();
 if(!std::isfinite(value))throw std::invalid_argument(std::string(field)+" 必须为有限数值");
 return value;
}
inline PlaybackRequest parse_playback_request(const json& request){
 PlaybackRequest value;
 if(!request.is_object()||!request.contains("type")||!request["type"].is_string())return value;
 value.command=request["type"].get<std::string>();
 if(value.command=="play_pause")value.action=PlaybackAction::playPause;
 else if(value.command=="previous")value.action=PlaybackAction::previous;
 else if(value.command=="next")value.action=PlaybackAction::next;
 else if(value.command=="seek"){value.action=PlaybackAction::seek;value.value=std::max(0.0,playback_number(request,"positionMs"));}
 else if(value.command=="set_volume"){value.action=PlaybackAction::volume;value.value=std::clamp(playback_number(request,"volumeDb"),-100.0,0.0);}
 else if(value.command=="toggle_mute")value.action=PlaybackAction::mute;
 else if(value.command=="list_audio_outputs")value.action=PlaybackAction::listOutputs;
 else if(value.command=="select_audio_output"){
  value.action=PlaybackAction::selectOutput;
  const char* field=request.contains("id")?"id":"deviceId";
  if(!request.contains(field)||!request[field].is_string())throw std::invalid_argument("请选择有效的音频输出设备");
  value.deviceId=request[field].get<std::string>();
  if(value.deviceId.empty()||value.deviceId.size()>160)throw std::invalid_argument("音频输出设备 ID 无效");
 }
 return value;
}
inline double normalized_volume(double db){
 return std::isfinite(db)?std::clamp((db+100.0)/100.0,0.0,1.0):0.0;
}
inline double bounded_seek(double positionMs,double durationMs){
 return durationMs>0?std::clamp(positionMs,0.0,durationMs):std::max(0.0,positionMs);
}
inline std::string playback_state_name(bool active,bool paused){
 return active?(paused?"paused":"playing"):"stopped";
}
inline std::string audio_output_id(const std::string& output,const std::string& device){return output+":"+device;}

json playback_sync_payload(bool force=false);
json audio_outputs();
bool handle_playback_command(const json&,std::function<void(const json&)> reply);
// Supplied by the window host: send one current list to every live WebView.
void broadcast_audio_outputs();
}
