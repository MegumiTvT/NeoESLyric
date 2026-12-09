#include "playback_controls.h"
#include <iostream>
#include <limits>

using namespace neo;
namespace {
int checks=0;
void require(bool value,const char* message){++checks;if(!value)throw std::runtime_error(message);}
void invalid(const json& request){bool rejected=false;try{parse_playback_request(request);}catch(const std::invalid_argument&){rejected=true;}require(rejected,"invalid command payload must be rejected");}
}
int main(){
 try{
  require(parse_playback_request({{"type","play_pause"}}).action==PlaybackAction::playPause,"play/pause dispatch");
  require(parse_playback_request({{"type","previous"}}).action==PlaybackAction::previous,"previous dispatch");
  require(parse_playback_request({{"type","next"}}).action==PlaybackAction::next,"next dispatch");
  require(parse_playback_request({{"type","toggle_mute"}}).action==PlaybackAction::mute,"mute dispatch");
  require(parse_playback_request({{"type","list_audio_outputs"}}).action==PlaybackAction::listOutputs,"device enumeration dispatch");
  require(parse_playback_request({{"type","settings"}}).action==PlaybackAction::unhandled,"unrelated command remains with host");
  require(parse_playback_request(json::array()).action==PlaybackAction::unhandled,"nonobject command ignored");
  require(parse_playback_request({{"type",3}}).action==PlaybackAction::unhandled,"nonstring command ignored");
  require(parse_playback_request({{"type","seek"},{"positionMs",1234.5}}).value==1234.5,"precise fractional seek preserved");
  require(parse_playback_request({{"type","seek"},{"positionMs",-50}}).value==0,"negative seek bounded");
  require(bounded_seek(10000,5000)==5000,"seek cannot exceed current duration");
  require(bounded_seek(1234.5,0)==1234.5,"seekable unknown-length stream retained");
  invalid({{"type","seek"}});invalid({{"type","seek"},{"positionMs","1000"}});
  invalid({{"type","seek"},{"positionMs",std::numeric_limits<double>::infinity()}});
  invalid({{"type","set_volume"},{"volumeDb",std::numeric_limits<double>::quiet_NaN()}});
  invalid({{"type","set_volume"},{"volumeDb",nullptr}});
  require(parse_playback_request({{"type","set_volume"},{"volumeDb",30}}).value==0,"positive volume safely capped at 0dB");
  require(parse_playback_request({{"type","set_volume"},{"volumeDb",-200}}).value==-100,"mute floor bounded");
  require(parse_playback_request({{"type","set_volume"},{"volumeDb",-17.25}}).value==-17.25,"volume precision preserved");
  require(normalized_volume(-100)==0&&normalized_volume(0)==1&&normalized_volume(-50)==.5,"volume normalization endpoints and midpoint");
  require(normalized_volume(100)==1&&normalized_volume(-200)==0,"normalization range bounded");
  require(normalized_volume(std::numeric_limits<double>::infinity())==0,"invalid volume safely maps to zero");
  require(playback_state_name(false,false)=="stopped","stop state");
  require(playback_state_name(true,false)=="playing","playing state");
  require(playback_state_name(true,true)=="paused","pause state");
  require(playback_state_name(false,true)=="stopped","inactive state takes precedence over stale pause");
  const auto one=audio_output_id("output-shared","device-1"),two=audio_output_id("output-exclusive","device-1");
  require(one!=two,"same physical endpoint under different output modes remains distinct");
  require(parse_playback_request({{"type","select_audio_output"},{"id",one}}).deviceId==one,"opaque output/device ID roundtrip");
  require(parse_playback_request({{"type","select_audio_output"},{"deviceId",two}}).deviceId==two,"deviceId compatibility alias");
  invalid({{"type","select_audio_output"},{"id",""}});invalid({{"type","select_audio_output"},{"id",17}});
  invalid({{"type","select_audio_output"},{"id",std::string(161,'x')}});
  std::cout<<"PASS native playback validation, seek precision/range, volume normalization, state, and stable output mode IDs: "<<checks<<" checks\n";
  return 0;
 }catch(const std::exception& e){std::cerr<<"FAIL "<<e.what()<<"\n";return 1;}
}
