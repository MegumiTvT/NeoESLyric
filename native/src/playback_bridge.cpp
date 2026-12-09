#include "host.h"
#include "metadata_writer.h"
#include <chrono>
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <set>
#include <thread>
namespace neo {
static metadb_handle_ptr playing;
Track track_from_handle(metadb_handle_ptr h){
 Track t;if(!h)return t;t.subsong=h->get_subsong_index();
 t.path=h->get_path();pfc::string8 native;if(filesystem::g_get_native_path(t.path.c_str(),native))t.path=native.c_str();t.id=Service::fingerprint(t.path+"|"+std::to_string(h->get_subsong_index()));
 file_info_impl f;if(h->get_info(f)){auto get=[&](const char* k){auto v=f.meta_get(k,0);return std::string(v?v:"");};t.title=get("TITLE");t.artist=get("ARTIST");t.album=get("ALBUM");t.embedded=get("LYRICS");if(t.embedded.empty())t.embedded=get("UNSYNCEDLYRICS");if(t.embedded.empty())t.embedded=get("UNSYNCED LYRICS");t.hasLyrics=!t.embedded.empty();t.durationMs=f.get_length()*1000;
  auto append=[&](const std::string& value){if(!value.empty()){if(!t.quality.empty())t.quality+=" · ";t.quality+=value;}};
  const char* codec=f.info_get("codec");if(codec)append(codec);
  const auto bits=f.info_get_int("bitspersample"),rate=f.info_get_int("samplerate"),bitrate=f.info_get_bitrate();
  if(bits>0)append(std::to_string(bits)+" bit");
  if(rate>0){auto khz=std::to_string(rate/1000.0);while(!khz.empty()&&khz.back()=='0')khz.pop_back();if(!khz.empty()&&khz.back()=='.')khz.pop_back();append(khz+" kHz");}
  if(bits<=0&&bitrate>0)append(std::to_string(bitrate)+" kbps");
 }
 // Sidecar metadata is only a fallback for genuinely blank native tags.
 try{
  auto cache=std::filesystem::path(wide(t.path));if(t.subsong)cache+=L".track-"+std::to_wstring(t.subsong);cache+=L".neo-metadata.json";
  if(std::filesystem::is_regular_file(cache)){auto value=json::parse(read_text(cache));if(value.value("trackId",std::string{})==t.id){
   if(t.artist.empty())t.artist=value.value("artist",std::string{});if(t.album.empty())t.album=value.value("album",std::string{});
  }}
 }catch(...){}
 if(t.title.empty())t.title=utf8(std::filesystem::path(wide(t.path)).stem().wstring());return t;
}
Track current_track(){metadb_handle_ptr handle;if(!playback_control::get()->get_now_playing(handle))return {};return track_from_handle(handle);}
namespace {
std::mutex libraryQueueMutex;
std::deque<metadb_handle_ptr> libraryQueue;
std::set<std::string> queuedLibraryIds;
bool libraryWorkerActive=false;
constexpr std::size_t maxQueuedLibraryTracks=2048;
struct LibraryTaskCompletion {std::mutex mutex;std::condition_variable ready;bool done=false;};
void scan_metadata_assets(metadb_handle_ptr handle,Track track,bool manual,bool libraryScan,std::function<void()> onComplete={}){
 try{
  track.hasCover=false;
  metadb_handle_list list;list.add_item(handle);pfc::list_t<GUID> ids;ids.add_item(album_art_ids::cover_front);
  auto extractor=album_art_manager_v2::get()->open(list,ids,fb2k::noAbort);auto data=extractor->query(album_art_ids::cover_front,fb2k::noAbort);
  track.hasCover=data&&data->get_size()>0;
 }catch(...){}
 service().inspect_missing_metadata(track,[handle,id=track.id,title=track.title,manual,libraryScan,onComplete=std::move(onComplete)](json message){
  message["trackId"]=id;message["trackTitle"]=title;message["manual"]=manual;message["libraryScan"]=libraryScan;
  if(message.value("type",std::string{})=="metadata_candidates")log_event({{"event","metadata_assist_result"},{"trackId",id},{"status",message.value("status",std::string{})},{"providerQueriesLaunched",message.value("providerQueriesLaunched",0)},{"candidateCount",message.value("items",json::array()).size()},{"missingFields",message.value("missingFields",json::array())},{"manual",manual},{"libraryScan",libraryScan}});
  fb2k::inMainThread([handle,manual,message=std::move(message)](){
   broadcast_message(message);
   if(message.value("type",std::string{})=="metadata_candidates"&&service().settings().value("autoCompleteMissingInfo",true)){
    for(const auto& item:message.value("items",json::array()))if(item.value("autoQueue",false)){
     try{apply_metadata_candidate(handle,item.at("id").get<std::string>(),item.value("missingFields",json::array()),false,true);}catch(const std::exception& e){broadcast_message({{"type","notice"},{"message",e.what()}});}break;
    }
   }
  });
  if(onComplete)onComplete();
 },manual,libraryScan);
}
void start_library_worker(){
 {
  std::lock_guard lock(libraryQueueMutex);if(libraryWorkerActive||libraryQueue.empty())return;libraryWorkerActive=true;
 }
 fb2k::splitTask([](){
  for(;;){
   metadb_handle_ptr handle;
   {
    std::lock_guard lock(libraryQueueMutex);
    if(libraryQueue.empty()){libraryWorkerActive=false;return;}
    handle=libraryQueue.front();libraryQueue.pop_front();
   }
   try{
    auto track=track_from_handle(handle);if(track.id.empty())continue;
    auto completion=std::make_shared<LibraryTaskCompletion>();
    scan_metadata_assets(handle,std::move(track),false,true,[completion](){std::lock_guard lock(completion->mutex);completion->done=true;completion->ready.notify_one();});
    std::unique_lock lock(completion->mutex);
    if(!completion->ready.wait_for(lock,std::chrono::seconds(75),[&](){return completion->done;})){
     log_event({{"event","metadata_library_scan_timeout"}});
     lock.unlock();std::lock_guard queueLock(libraryQueueMutex);libraryWorkerActive=false;return;
    }
   }catch(...){}
  }
 });
}
void enqueue_library_tracks(metadb_handle_list_cref items){
 if(!service().settings().value("autoCompleteMissingInfo",true))return;
 std::size_t dropped=0;
 {
  std::lock_guard lock(libraryQueueMutex);
  for(t_size i=0;i<items.get_count();++i){
   auto handle=items.get_item(i);if(!handle)continue;
   pfc::string8 path;if(!filesystem::g_get_native_path(handle->get_path(),path))path=handle->get_path();
   auto id=std::string(path.c_str())+"|"+std::to_string(handle->get_subsong_index());
   if(!queuedLibraryIds.insert(id).second)continue;
   while(queuedLibraryIds.size()>4096)queuedLibraryIds.erase(queuedLibraryIds.begin());
   if(libraryQueue.size()>=maxQueuedLibraryTracks){queuedLibraryIds.erase(id);++dropped;continue;}
   libraryQueue.push_back(handle);
  }
 }
 if(dropped)log_event({{"event","metadata_library_queue_capped"},{"dropped",dropped},{"maxQueued",maxQueuedLibraryTracks}});
 start_library_worker();
}
class NewLibraryItemsCallback : public library_callback {
public:
 void on_items_added(metadb_handle_list_cref items) override{enqueue_library_tracks(items);}
 void on_items_removed(metadb_handle_list_cref) override{}
 void on_items_modified(metadb_handle_list_cref) override{}
};
static library_callback_factory_t<NewLibraryItemsCallback> libraryItemsCallback;
}
void schedule_metadata_scan(metadb_handle_ptr handle,Track track,bool manual,bool libraryScan){
 if(!manual&&!service().settings().value("autoCompleteMissingInfo",true))return;
 if(!handle||track.id.empty())return;
 fb2k::splitTask([handle,track=std::move(track),manual,libraryScan]()mutable{scan_metadata_assets(handle,std::move(track),manual,libraryScan);});
}
class PlaybackCallbacks : public play_callback_static {
public:
 unsigned get_flags() override{return flag_on_playback_all;}
 void on_playback_starting(play_control::t_track_command,bool) override{fb2k::inMainThread([](){broadcast_sync(true);});}
 void on_playback_new_track(metadb_handle_ptr t) override{playing=t;broadcast_track(t,true);if(service().settings().value("autoCompleteMissingInfo",true))schedule_metadata_scan(t,track_from_handle(t),false,false);}
 void on_playback_stop(play_control::t_stop_reason) override{playing.release();broadcast_sync(true);}
 void on_playback_seek(double) override{broadcast_sync(true);}
 void on_playback_pause(bool) override{broadcast_sync(true);}
 void on_playback_edited(metadb_handle_ptr t) override{broadcast_track(t);}
 void on_playback_dynamic_info(const file_info&) override{}
 void on_playback_dynamic_info_track(const file_info&) override{broadcast_track(playing);}
 void on_playback_time(double) override{broadcast_sync();}
 void on_volume_change(float) override{broadcast_sync();}
};
static play_callback_static_factory_t<PlaybackCallbacks> callbacks;
}
