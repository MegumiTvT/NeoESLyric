#include "metadata_writer.h"
#include "metadata_write_policy.h"
#include "metadata_match.h"
#include <foobar2000/SDK/album_art_helpers.h>
#include <foobar2000/SDK/file_info_filter.h>
#include <foobar2000/SDK/file_lock_manager.h>
#include <atomic>
#include <fstream>
#include <map>
#include <mutex>
#include <set>

namespace neo {
namespace {
std::atomic<bool> writerBusy{false};
std::atomic<unsigned long long> operationSerial{0};
constexpr std::size_t backupLimit = metadata_backup_limit;
std::string path_text(const std::filesystem::path& path){return utf8(path.wstring());}
metadb_handle_ptr handle_for_snapshot(const std::filesystem::path& path,unsigned subsong){
 pfc::string8 canonical;filesystem::g_get_canonical_path(path_text(path).c_str(),canonical);
 metadb_handle_ptr handle;metadb::get()->handle_create(handle,make_playable_location(canonical.c_str(),subsong));return handle;
}
std::filesystem::path local_path(metadb_handle_ptr handle){
 pfc::string8 native;
 if(!handle||!filesystem::g_get_native_path(handle->get_path(),native))throw std::runtime_error("仅支持本地音频文件");
 auto result=std::filesystem::path(wide(native.c_str()));
 if(!result.is_absolute()||!std::filesystem::is_regular_file(result))throw std::runtime_error("本地音频文件不可用");
 return result;
}
std::string file_bytes(const std::filesystem::path& path,std::size_t maximum=backupLimit){
 const auto size=std::filesystem::file_size(path);if(size>maximum)throw std::runtime_error("快照文件超出安全大小限制");
 std::ifstream in(path,std::ios::binary);if(!in)throw std::runtime_error("无法读取原文件");
 std::string bytes(static_cast<std::size_t>(size),'\0');in.read(bytes.data(),static_cast<std::streamsize>(size));
 if(static_cast<std::size_t>(in.gcount())!=size)throw std::runtime_error("原文件读取不完整");return bytes;
}
std::string hex_bytes(std::string_view bytes){
 constexpr char digits[]="0123456789abcdef";std::string text; text.reserve(bytes.size()*2);
 for(unsigned char c:bytes){text+=digits[c>>4];text+=digits[c&15];}return text;
}
std::string unhex(const std::string& text){
 if(text.size()%2||text.size()>backupLimit*2)throw std::runtime_error("快照二进制无效");
 auto value=[](char c){if(c>='0'&&c<='9')return c-'0';if(c>='a'&&c<='f')return c-'a'+10;throw std::runtime_error("快照二进制无效");};
 std::string result;result.reserve(text.size()/2);for(std::size_t i=0;i<text.size();i+=2)result+=static_cast<char>(value(text[i])*16+value(text[i+1]));return result;
}
std::string bytes_from_art(album_art_data_ptr data){return data?std::string(static_cast<const char*>(data->get_ptr()),data->get_size()):std::string{};}
std::string cover_extension(const std::string& bytes){
 if(bytes.size()>3&&static_cast<unsigned char>(bytes[0])==0xff&&static_cast<unsigned char>(bytes[1])==0xd8&&static_cast<unsigned char>(bytes[2])==0xff)return ".jpg";
 if(bytes.size()>8&&bytes.compare(0,8,"\x89PNG\r\n\x1a\n")==0)return ".png";
 throw std::runtime_error("封面仅接受有效 JPEG / PNG 图像");
}
json tag_values(const file_info& info,const char* key){json result=json::array();for(t_size i=0;i<info.meta_get_count_by_name(key);++i)result.push_back(info.meta_get(key,i));return result;}
json all_tags(const file_info& info){json result=json::object();for(t_size i=0;i<info.meta_get_count();++i){json values=json::array();for(t_size j=0;j<info.meta_enum_value_count(i);++j)values.push_back(info.meta_enum_value(i,j));result[info.meta_enum_name(i)]=std::move(values);}return result;}
bool field_blank(const file_info& info,const char* key){for(const auto& value:tag_values(info,key))if(!blank_metadata(value.get<std::string>()))return false;return true;}
std::string first_nonblank(const file_info& info,const char* key){for(const auto& value:tag_values(info,key))if(!blank_metadata(value.get<std::string>()))return value.get<std::string>();return {};}
bool lyrics_blank(const file_info& info){return field_blank(info,"LYRICS")&&field_blank(info,"UNSYNCEDLYRICS")&&field_blank(info,"UNSYNCED LYRICS");}
bool local_cover_present(const std::filesystem::path& audio){
 for(const auto& stem:{audio.stem().wstring(),std::wstring(L"cover"),std::wstring(L"folder"),std::wstring(L"front"),std::wstring(L"album")})
  for(const auto* ext:{L".jpg",L".jpeg",L".png",L".webp"}){std::error_code ec;const auto path=audio.parent_path()/(stem+ext);if(std::filesystem::is_regular_file(path,ec)&&std::filesystem::file_size(path,ec)>0)return true;}
 return false;
}
bool local_lyrics_present(std::filesystem::path audio,unsigned subsong=0){
 if(subsong){auto ext=audio.extension();audio.replace_extension();audio+=L".track-"+std::to_wstring(subsong);audio+=ext;}
 for(const auto* ext:{L".lrc",L".yrc",L".qrc",L".krc",L".txt"}){auto path=audio;path.replace_extension(ext);std::error_code ec;if(std::filesystem::is_regular_file(path,ec)&&std::filesystem::file_size(path,ec)>0)return true;}return false;
}
std::string query_cover(const char* location,file_ptr fileHint={}){
 try{return bytes_from_art(album_art_extractor::g_open(fileHint,location,fb2k::noAbort)->query(album_art_ids::cover_front,fb2k::noAbort));}
 catch(const exception_album_art_not_found&){return {};}
 catch(const exception_album_art_unsupported_format&){return {};}
 catch(const pfc::exception_not_implemented&){return {};}
}
struct Transaction {
 metadb_handle_ptr handle;Track track;std::filesystem::path audio,snapshot;
 json data,patch,fields=json::array();std::string candidateId;std::string cover;bool undo=false,coverUpdated=false,overwriteLyrics=false;
 std::string error;
 void save(){auto serialized=data.dump(2);validate_metadata_backup_size(serialized.size());atomic_write(snapshot,serialized);}
 void latest(){atomic_write(snapshot.parent_path()/"latest.json",json({{"snapshot",snapshot.filename().string()}}).dump());}
 void prepare(const file_info& info,const std::string& coverBefore={}){
  if(!data.is_null())return;
  const auto operation=std::to_string(GetTickCount64())+"-"+std::to_string(++operationSerial);
  snapshot=tag_backup_path(profile_path(),operation);
  data={{"schemaVersion",1},{"operationId",operation},{"trackId",track.id},{"path",path_text(audio)},{"subsong",handle->get_subsong_index()},
   {"status","prepared"},{"originalTags",all_tags(info)},{"originalCoverHex",hex_bytes(coverBefore)},
   {"writes",json::object()},{"files",json::array()},{"fields",json::array()}};
  save();
  log_event({{"event","metadata_snapshot_prepared"},{"operationId",operation},{"snapshotPath",path_text(snapshot)},{"trackId",track.id}});
 }
};
void notify_result(const std::shared_ptr<Transaction>& tx,const std::string& status,const std::string& message){
 writerBusy=false;json result={{"type",tx->undo?"metadata_undo_result":"metadata_write_result"},{"status",status},{"trackId",tx->track.id},{"fields",tx->fields},{"candidateId",tx->candidateId},{"message",message}};
 if(!tx->data.is_null()){result["operationId"]=tx->data.value("operationId",std::string{});result["snapshotPath"]=path_text(tx->snapshot);result["mode"]=tx->data.value("mode",std::string("embedded"));}
 log_event({{"event",tx->undo?"metadata_undo":"metadata_tag_write"},{"result",result}});
 fb2k::inMainThread([result=std::move(result),handle=tx->handle](){broadcast_message(result);if(handle&&current_track().id==track_from_handle(handle).id)broadcast_track(handle);});
}
void begin_busy(){bool expected=false;if(!writerBusy.compare_exchange_strong(expected,true))throw std::runtime_error("已有歌曲信息操作正在进行，请稍候");}
void create_file_exclusive(const std::filesystem::path& path,const std::string& bytes){
 auto temp=path;temp+=L".neo-new-"+std::to_wstring(GetTickCount64());
 HANDLE file=CreateFileW(temp.c_str(),GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
 if(file==INVALID_HANDLE_VALUE)throw std::runtime_error("无法创建旁挂临时文件");
 DWORD written=0;const BOOL ok=WriteFile(file,bytes.data(),static_cast<DWORD>(bytes.size()),&written,nullptr);const BOOL flushed=FlushFileBuffers(file);CloseHandle(file);
 if(!ok||!flushed||written!=bytes.size()){DeleteFileW(temp.c_str());throw std::runtime_error("旁挂文件写入不完整");}
 // Move without REPLACE_EXISTING rechecks races after the snapshot is durable.
 if(!MoveFileExW(temp.c_str(),path.c_str(),MOVEFILE_WRITE_THROUGH)){DeleteFileW(temp.c_str());throw std::runtime_error("同名旁挂文件已存在或不可写，已保留原文件");}
}
void record_file(const std::shared_ptr<Transaction>& tx,const std::filesystem::path& path,const std::string& next,bool replacing=false){
 const bool exists=std::filesystem::exists(path);if(exists&&!replacing)return;
 const auto before=exists?file_bytes(path):std::string{};
 tx->data["files"].push_back({{"path",path_text(path)},{"existed",exists},{"beforeHex",hex_bytes(before)},{"afterSha256",Service::fingerprint(next)},{"applied",false}});tx->save();
 if(exists){if(file_bytes(path)!=before)throw std::runtime_error("旁挂文件已变化，取消本次写入");atomic_write(path,next);}else create_file_exclusive(path,next);
 tx->data["files"].back()["applied"]=true;tx->latest();tx->save();
}
void write_sidecars(const std::shared_ptr<Transaction>& tx,const file_info& info){
 std::string artBefore=query_cover(tx->handle->get_path());
 tx->prepare(info,artBefore);tx->data["mode"]="sidecar";tx->save();
 if(tx->patch.contains("lyrics")&&lyrics_blank(info)&&!local_lyrics_present(tx->audio,tx->track.subsong)){
  auto target=tx->audio;if(tx->track.subsong){target.replace_extension();target+=L".track-"+std::to_wstring(tx->track.subsong);target+=tx->audio.extension();}std::string ext=tx->patch.value("format",std::string("lrc"));if(ext!="yrc"&&ext!="qrc"&&ext!="krc")ext="lrc";target.replace_extension("."+ext);
  record_file(tx,target,tx->patch.at("lyrics").get<std::string>());tx->fields.push_back("lyrics");
 }
 if(!tx->cover.empty()&&artBefore.empty()&&!local_cover_present(tx->audio)){
  auto target=tx->audio.parent_path()/("cover"+cover_extension(tx->cover));record_file(tx,target,tx->cover);tx->fields.push_back("cover");
 }
 auto cache=tx->audio;if(tx->track.subsong)cache+=L".track-"+std::to_wstring(tx->track.subsong);cache+=L".neo-metadata.json";json cacheValue=json::object();bool changed=false;
 if(std::filesystem::exists(cache))cacheValue=json::parse(read_text(cache));
 for(const auto* name:{"artist","album"})if(tx->patch.contains(name)&&field_blank(info,std::string(name==std::string("artist")?"ARTIST":"ALBUM").c_str())&&
  (!cacheValue.contains(name)||(cacheValue[name].is_string()&&blank_metadata(cacheValue[name].get<std::string>())))){
  cacheValue[name]=tx->patch[name];tx->fields.push_back(name);changed=true;
 }
 if(changed){cacheValue["schemaVersion"]=1;cacheValue["trackId"]=tx->track.id;record_file(tx,cache,cacheValue.dump(2),std::filesystem::exists(cache));}
 tx->data["fields"]=tx->fields;tx->data["status"]="written";tx->save();
 notify_result(tx,tx->fields.empty()?"noop":"written",tx->fields.empty()?"现有信息已完整，已保留所有原内容":"已安全补全到同目录文件，可撤销");
}
class MetadataFilter: public file_info_filter_v2 {
 std::shared_ptr<Transaction> tx_;
 void validate_restore(const file_info& info) const {
  for(auto entry=tx_->data["writes"].begin();entry!=tx_->data["writes"].end();++entry){
   const auto current=tag_values(info,entry.key().c_str());
   if(current!=entry.value()["after"]&&current!=entry.value()["before"])throw std::runtime_error("标签在补全后已被修改，已保留新内容；回滚已停止");
  }
 }
 void prepare_patch(const file_info& info){
  tx_->prepare(info);tx_->data["mode"]="embedded";tx_->data["writes"]=json::object();
  tx_->fields=tx_->coverUpdated?json::array({"cover"}):json::array();
  for(const auto& entry:std::map<std::string,std::string>{{"artist","ARTIST"},{"album","ALBUM"},{"lyrics","LYRICS"}}){
   const bool allowOverwriteLyrics=entry.first=="lyrics"&&tx_->overwriteLyrics;
   if(!tx_->patch.contains(entry.first))continue;
   const auto value=tx_->patch.at(entry.first).get<std::string>();if(blank_metadata(value))continue;
   if(!allowOverwriteLyrics&&(!field_blank(info,entry.second.c_str())||(entry.first=="lyrics"&&!lyrics_blank(info))))continue;
   const auto before=tag_values(info,entry.second.c_str());
   if(allowOverwriteLyrics&&before==json::array({value}))continue;
   tx_->data["writes"][entry.second]={{"before",before},{"after",json::array({value})}};
   tx_->fields.push_back(entry.first);
  }
  tx_->data["fields"]=tx_->fields;tx_->save();
 }
public:
 explicit MetadataFilter(std::shared_ptr<Transaction> tx):tx_(std::move(tx)){}
 bool apply_filter(trackRef,t_filestats,file_info& info) override {
  if(tx_->undo){
   bool changed=false;validate_restore(info);
   for(auto entry=tx_->data["writes"].begin();entry!=tx_->data["writes"].end();++entry){const auto& key=entry.key();if(tag_values(info,key.c_str())==entry.value()["before"])continue;info.meta_remove_field(key.c_str());for(const auto& value:entry.value()["before"])info.meta_add(key.c_str(),value.get<std::string>().c_str());changed=true;}
   return changed||tx_->data.value("coverWritten",false);
  }
  prepare_patch(info);
  // No metadata mutation occurs before the complete original snapshot is durable.
  for(auto entry=tx_->data["writes"].begin();entry!=tx_->data["writes"].end();++entry)info.meta_set(entry.key().c_str(),entry.value()["after"][0].get<std::string>().c_str());
  return !tx_->fields.empty()||!tx_->cover.empty();
 }
 filterStatus_t before_tag_update(const char* location,file_ptr fileHint,abort_callback& aborter) override {
  // The core calls this hook before apply_filter. Read under its existing
  // exclusive media lock so the complete recovery point precedes cover/tag writes.
  input_info_reader::ptr reader;input_entry::g_open_for_info_read(reader,fileHint,location,aborter);
  file_info_impl info;reader->get_info(tx_->handle->get_subsong_index(),info,aborter);reader.release();
  if(tx_->undo){
   validate_restore(info);
   if(tx_->data.value("coverWritten",false)){
    auto editor=album_art_editor::g_open(fileHint,location,aborter);std::string current;try{current=bytes_from_art(editor->query(album_art_ids::cover_front,aborter));}catch(const exception_album_art_not_found&){}
    const auto original=unhex(tx_->data.value("originalCoverHex",std::string{}));
    if(current!=original){
     if(Service::fingerprint(current)!=tx_->data.value("coverAfterSha256",std::string{}))throw std::runtime_error("封面在补全后已变化，回滚已停止");
     if(original.empty())editor->remove(album_art_ids::cover_front);else editor->set(album_art_ids::cover_front,album_art_data_impl::g_create(original.data(),original.size()),aborter);editor->commit(aborter);
    }
   }return tx_->data["writes"].empty()?filterAlreadyUpdated:filterProceed;
  }
  prepare_patch(info);
  tx_->data["originalCoverHex"]=hex_bytes(query_cover(location,fileHint));tx_->save();
  // before_tag_update runs with fb2k's exclusive media lock already held.
  if(!tx_->cover.empty()){
   auto editor=album_art_editor::g_open(fileHint,location,aborter);std::string current;try{current=bytes_from_art(editor->query(album_art_ids::cover_front,aborter));}catch(const exception_album_art_not_found&){}
   tx_->data["originalCoverHex"]=hex_bytes(current);tx_->save();
   if(current.empty()&&!local_cover_present(tx_->audio)){
    tx_->data["coverWritten"]=true;tx_->data["coverAfterSha256"]=Service::fingerprint(tx_->cover);tx_->save();
    editor->set(album_art_ids::cover_front,album_art_data_impl::g_create(tx_->cover.data(),tx_->cover.size()),aborter);editor->commit(aborter);tx_->coverUpdated=true;tx_->fields.push_back("cover");tx_->latest();
   }
  }
  if(!tx_->data["writes"].empty()){tx_->data["metadataAttempted"]=true;tx_->save();tx_->latest();return filterProceed;}
  return tx_->coverUpdated?filterAlreadyUpdated:filterNoUpdate;
 }
 void after_tag_update(const char*,service_ptr_t<input_info_reader>,abort_callback&) override{}
 void after_all_tag_updates(abort_callback&) override{}
 bool filter_error(const char*,const char* message) override{tx_->error=message?message:"标签写入失败";return true;}
};
void start_embedded(const std::shared_ptr<Transaction>& tx){
 fb2k::inMainThread([tx](){
  metadb_handle_list list;list.add_item(tx->handle);
  auto notify=fb2k::makeCompletionNotify([tx](unsigned code){
   try{
    const bool ok=code==metadb_io::update_info_success&&tx->error.empty();
    if(!tx->data.is_null()){tx->data["fields"]=tx->fields;tx->data["status"]=tx->undo?(ok?"restored":"undo_error"):(ok?"written":"write_error");tx->save();}
    notify_result(tx,ok?(tx->undo?"restored":tx->fields.empty()?"noop":"written"):"error",ok?(tx->undo?"已恢复补全前的标签与封面":tx->fields.empty()?(tx->overwriteLyrics?"当前歌词已保存在音频标签中":"现有信息已完整，已保留所有原内容"):(tx->overwriteLyrics?"已将当前歌词写入音频标签，可撤销":"歌曲信息已安全补全，可撤销")):(tx->error.empty()?"操作未完成，写前快照已保留":tx->error));
   }catch(const std::exception& e){notify_result(tx,"error",e.what());}
  });
  metadb_io_v2::get()->update_info_async(list,new service_impl_t<MetadataFilter>(tx),core_api::get_main_window(),metadb_io_v2::op_flag_no_errors|metadb_io_v2::op_flag_background|metadb_io_v2::op_flag_delay_ui,notify);
 });
}
void run_write(metadb_handle_ptr handle,json candidate,json fields,bool confirmed,bool automatic,bool forceSidecar,bool overwriteLyrics=false){
 auto tx=std::make_shared<Transaction>();tx->handle=handle;tx->track=track_from_handle(handle);tx->candidateId=candidate.value("id",std::string{});tx->overwriteLyrics=overwriteLyrics;
 try{
  tx->audio=local_path(handle);
  auto mediaReadLock=file_lock_manager::get()->acquire_read(handle->get_path(),fb2k::noAbort);
  input_info_reader::ptr reader;input_entry::g_open_for_info_read(reader,nullptr,handle->get_path(),fb2k::noAbort);file_info_impl info;reader->get_info(handle->get_subsong_index(),info,fb2k::noAbort);reader.release();
  MetadataInput input{field_blank(info,"TITLE")?tx->track.title:first_nonblank(info,"TITLE"),first_nonblank(info,"ARTIST"),first_nonblank(info,"ALBUM"),false,!lyrics_blank(info),info.get_length()*1000};
  MetadataCandidate matchCandidate{candidate.value("title",std::string{}),candidate.value("artist",std::string{}),candidate.value("album",std::string{}),candidate.value("coverUrl",std::string{}),candidate.value("durationMs",0.),!candidate.value("raw",std::string{}).empty()};
  const auto match=evaluate_metadata_match(input,matchCandidate);
  if(!confirmed&&!match.autoQueue)throw std::runtime_error("该候选需要用户确认后才能补全");
  std::set<std::string> selected;for(const auto& field:fields)if(field.is_string())selected.insert(field.get<std::string>());
  const auto config=service().settings();
  auto selectedField=[&](const char* name,const char* setting){return selected.count(name)&&config.value(setting,true);};
  if(automatic&&!config.value("autoCompleteMissingInfo",true))throw std::runtime_error("自动补全已关闭");
  if(selectedField("artist","autoCompleteArtist")&&!blank_metadata(candidate.value("artist",std::string{})))tx->patch["artist"]=candidate["artist"];
  if(selectedField("album","autoCompleteAlbum")&&!blank_metadata(candidate.value("album",std::string{})))tx->patch["album"]=candidate["album"];
  if(selectedField("lyrics","autoCompleteLyrics")){
   if(!blank_metadata(candidate.value("raw",std::string{}))){tx->patch["lyrics"]=candidate["raw"];tx->patch["format"]=candidate.value("format",std::string("lrc"));}
   else if(tx->patch.empty()&&tx->cover.empty()&&!candidate.value("warning",std::string{}).empty())throw std::runtime_error("获取在线歌词失败："+candidate.value("warning",std::string{}));
  }
  if(selectedField("cover","autoCompleteCover")&&candidate.contains("coverBytes")&&candidate["coverBytes"].is_binary()){const auto& bytes=candidate["coverBytes"].get_binary();tx->cover.assign(bytes.begin(),bytes.end());if(!tx->cover.empty())cover_extension(tx->cover);}
  if(tx->patch.empty()&&tx->cover.empty()){notify_result(tx,"noop","没有可补全的已选字段");return;}
  const DWORD attrs=GetFileAttributesW(tx->audio.c_str());const bool readOnly=attrs!=INVALID_FILE_ATTRIBUTES&&(attrs&FILE_ATTRIBUTE_READONLY);
  auto media=classify_metadata_media(tx->audio,readOnly);const bool cueLike=handle->get_subsong_index()!=0||info.meta_get_count_by_name("CUESHEET")>0;
  if(forceSidecar||cueLike||media.mode==MetadataMediaMode::sidecar||(!tx->cover.empty()&&!album_art_editor::g_is_supported_path(handle->get_path())))write_sidecars(tx,info);
  else {mediaReadLock.release();start_embedded(tx);}
 }catch(const std::exception& e){if(!tx->data.is_null())try{tx->data["status"]="write_error";tx->data["fields"]=tx->fields;tx->save();}catch(...){}notify_result(tx,"error",e.what());}
}
}
void apply_metadata_candidate(metadb_handle_ptr handle,const std::string& candidateId,const json& fields,bool explicitConfirmation,bool automatic,const std::string& trackIdOverride){
 if(!handle||!fields.is_array())throw std::runtime_error("补全请求无效");begin_busy();
 fb2k::splitTask([handle,candidateId,fields,explicitConfirmation,automatic,trackIdOverride](){try{auto track=track_from_handle(handle);auto candidate=json::object();if(!trackIdOverride.empty()){auto lookup=track;lookup.id=trackIdOverride;candidate=service().metadata_candidate(lookup,candidateId,fields);}if(candidate.empty())candidate=service().metadata_candidate(track,candidateId,fields);if(candidate.empty())throw std::runtime_error("候选已失效，请重新检查歌曲信息");run_write(handle,std::move(candidate),fields,explicitConfirmation,automatic,false);}catch(const std::exception& e){auto tx=std::make_shared<Transaction>();tx->handle=handle;tx->track=track_from_handle(handle);notify_result(tx,"error",e.what());}});
}
void save_current_lyrics_safely(metadb_handle_ptr handle,bool sidecarOnly){
 if(!handle)throw std::runtime_error("当前没有播放曲目");auto track=track_from_handle(handle);const auto message=service().current(track);const auto raw=message.value("raw",std::string{});if(raw.empty())throw std::runtime_error("当前没有可保存的歌词");
 begin_busy();json candidate={{"title",track.title},{"artist",track.artist},{"album",track.album},{"durationMs",track.durationMs},{"raw",raw},{"format",message.value("candidate",json::object()).value("format",std::string("lrc"))}};
 fb2k::splitTask([handle,candidate=std::move(candidate),sidecarOnly](){run_write(handle,candidate,json::array({"lyrics"}),true,false,sidecarOnly,!sidecarOnly);});
}
void undo_latest_metadata(){
 begin_busy();fb2k::splitTask([](){auto tx=std::make_shared<Transaction>();tx->undo=true;
  try{
   auto dir=tag_backup_directory(profile_path());auto latest=json::parse(read_text(dir/"latest.json"));auto filename=latest.at("snapshot").get<std::string>();if(std::filesystem::path(filename).filename()!=std::filesystem::path(filename))throw std::runtime_error("快照路径无效");
   tx->snapshot=dir/filename;tx->data=json::parse(read_text(tx->snapshot,backupLimit));tx->audio=std::filesystem::path(wide(tx->data.at("path").get<std::string>()));tx->track.id=tx->data.at("trackId").get<std::string>();
   if(tx->data.value("status",std::string{})=="restored")throw std::runtime_error("最近一次补全已撤销");
   if(tx->data.value("mode",std::string{})=="sidecar"){
    // Infer a completed physical write from its checksum too: a crash can
    // happen between the atomic media rename and persisting applied=true.
    std::vector<json> restore;
    for(const auto& entry:tx->data["files"]){
     auto path=std::filesystem::path(wide(entry.at("path").get<std::string>()));if(path.parent_path()!=tx->audio.parent_path())throw std::runtime_error("旁挂回滚路径不匹配");
     const bool exists=std::filesystem::exists(path);const auto current=exists?file_bytes(path):std::string{};const auto before=unhex(entry.at("beforeHex").get<std::string>());
     if(exists&&Service::fingerprint(current)==entry.at("afterSha256").get<std::string>()){restore.push_back(entry);continue;}
     if((entry.at("existed").get<bool>()&&exists&&current==before)||(!entry.at("existed").get<bool>()&&!exists))continue;
     if(!entry.value("applied",false))continue;
     throw std::runtime_error("旁挂文件已被修改，已保留新内容；回滚已停止");
    }
    for(const auto& entry:restore){auto path=std::filesystem::path(wide(entry.at("path").get<std::string>()));if(entry.at("existed").get<bool>())atomic_write(path,unhex(entry.at("beforeHex").get<std::string>()));else if(!DeleteFileW(path.c_str()))throw std::runtime_error("无法撤销旁挂文件");}
    tx->fields=tx->data.value("fields",json::array());tx->data["status"]="restored";tx->save();tx->handle=handle_for_snapshot(tx->audio,tx->data.value("subsong",0u));notify_result(tx,"restored","已恢复补全前的旁挂文件状态");return;
   }
   tx->handle=handle_for_snapshot(tx->audio,tx->data.value("subsong",0u));tx->track=track_from_handle(tx->handle);tx->fields=tx->data.value("fields",json::array());start_embedded(tx);
  }catch(const std::exception& e){notify_result(tx,"error",e.what());}
 });
}
void seed_portable_metadata_candidate(metadb_handle_ptr handle,const json& value,bool automatic){
 const auto dir=std::filesystem::weakly_canonical(profile_path().parent_path());const auto path=std::filesystem::weakly_canonical(local_path(handle));
 auto inside=[&](const std::filesystem::path& target){auto r=target.lexically_relative(dir);return !r.empty()&&!r.is_absolute()&&*r.begin()!=L"..";};
 if(!std::filesystem::exists(dir/"portable_mode_enabled")||!std::filesystem::exists(dir/"neo-test-mode")||!inside(path))throw std::runtime_error("测试候选仅允许便携目录内的音频副本");
 auto candidate=value;if(candidate.contains("coverPath")){auto cover=std::filesystem::weakly_canonical(std::filesystem::path(wide(candidate.at("coverPath").get<std::string>())));if(!inside(cover))throw std::runtime_error("测试封面必须位于便携目录内");}
 const auto track=track_from_handle(handle);service().seed_metadata_test_candidate(track,candidate);
 MetadataInput input{track.title,track.artist,track.album,false,!track.embedded.empty(),track.durationMs};MetadataCandidate c{candidate.value("title",std::string{}),candidate.value("artist",std::string{}),candidate.value("album",std::string{}),candidate.value("coverPath",std::string{}),candidate.value("durationMs",0.),!candidate.value("raw",std::string{}).empty()};auto match=evaluate_metadata_match(input,c);
 json patch=json::object(),fields=json::array();if(match.patchPreview.artist){patch["artist"]=*match.patchPreview.artist;fields.push_back("artist");}if(match.patchPreview.album){patch["album"]=*match.patchPreview.album;fields.push_back("album");}if(match.patchPreview.coverUrl){patch["coverUrl"]=*match.patchPreview.coverUrl;fields.push_back("cover");}if(match.patchPreview.hasLyrics){patch["lyrics"]="候选歌词可用";fields.push_back("lyrics");}
 candidate.erase("raw");candidate.erase("coverPath");candidate["trackId"]=track.id;candidate["score"]=match.score;candidate["confidence"]=match.band;candidate["autoQueue"]=match.autoQueue;candidate["requiresConfirmation"]=!match.autoQueue;candidate["patchPreview"]=patch;candidate["missingFields"]=fields;
 broadcast_message({{"type","metadata_candidates"},{"trackId",track.id},{"status","ready"},{"manual",!automatic},{"items",json::array({candidate})},{"missingFields",fields}});
 if(automatic&&match.autoQueue)apply_metadata_candidate(handle,candidate.at("id").get<std::string>(),fields,false,true);
}
}
