#include "lyric_service.h"
#include "providers_crypto.h"
#ifdef __cplusplus
extern "C" {
#endif
#include "providers_des.h"
#ifdef __cplusplus
}
#endif
#include <algorithm>
#include <array>
#include <cstdint>
#include <filesystem>
#include <future>
#include <fstream>
#include <atomic>
#include <condition_variable>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <chrono>
#include <miniz_tinfl.h>
using namespace neo;
void require(bool test,const char* name){if(!test)throw std::runtime_error(name);}
namespace {
void crypto_reverse_words(std::vector<unsigned char>& bytes){for(std::size_t i=0;i<bytes.size();i+=4)std::reverse(bytes.begin()+i,bytes.begin()+i+4);}
std::vector<unsigned char> crypto_zlib_store(const std::string& text){
 require(text.size()<=65535,"crypto fixture exceeds stored block size");auto len=static_cast<std::uint16_t>(text.size());auto inverse=static_cast<std::uint16_t>(~len);
 std::vector<unsigned char> out{0x78,0x01,0x01,static_cast<unsigned char>(len),static_cast<unsigned char>(len>>8),static_cast<unsigned char>(inverse),static_cast<unsigned char>(inverse>>8)};
 out.insert(out.end(),text.begin(),text.end());std::uint32_t a=1,b=0;for(unsigned char c:text){a=(a+c)%65521;b=(b+a)%65521;}auto sum=(b<<16)|a;
 out.push_back(static_cast<unsigned char>(sum>>24));out.push_back(static_cast<unsigned char>(sum>>16));out.push_back(static_cast<unsigned char>(sum>>8));out.push_back(static_cast<unsigned char>(sum));return out;
}
std::string crypto_encode_qrc(const std::string& text){
 auto bytes=crypto_zlib_store(text);while(bytes.size()%8)bytes.push_back(0);crypto_reverse_words(bytes);
 std::array<unsigned char,24> key{};const std::string raw="!@#)(*$%123ZXC!@!@#)(NHL";std::copy(raw.begin(),raw.end(),key.begin());for(std::size_t i=0;i<key.size();i+=4)std::reverse(key.begin()+i,key.begin()+i+4);
 unsigned char schedule[3][16][6]{};neo_qrc_three_des_key_setup(key.data(),schedule,DES_ENCRYPT);for(std::size_t i=0;i<bytes.size();i+=8)neo_qrc_three_des_crypt(bytes.data()+i,bytes.data()+i,schedule);crypto_reverse_words(bytes);
 static constexpr char alphabet[]="0123456789abcdef";std::string out;for(auto c:bytes){out+=alphabet[c>>4];out+=alphabet[c&15];}return out;
}
std::string crypto_encode_krc(const std::string& text){
 static constexpr std::array<unsigned char,16> key{0x40,0x47,0x61,0x77,0x5e,0x32,0x74,0x47,0x51,0x36,0x31,0x2d,0xce,0xd2,0x6e,0x69};
 auto bytes=crypto_zlib_store(text);std::string out="krc1";for(std::size_t i=0;i<bytes.size();++i)out+=static_cast<char>(bytes[i]^key[i%key.size()]);return out;
}
template<class F> void crypto_expect_error(F&& fn,const char* message){bool failed=false;try{fn();}catch(const std::exception&){failed=true;}require(failed,message);}
void test_provider_crypto(){
 const std::string qrc="<QrcInfos><LyricInfo LyricContent=\"[0,1000]hello(0,500)&amp;world(500,500)\"/></QrcInfos>";
 auto encryptedQrc=crypto_encode_qrc(qrc);std::vector<unsigned char> decrypted(encryptedQrc.size()/2);auto nibble=[](char c){return c<='9'?c-'0':(c>='a'?c-'a'+10:c-'A'+10);};
 for(std::size_t i=0;i<decrypted.size();++i)decrypted[i]=static_cast<unsigned char>((nibble(encryptedQrc[i*2])<<4)|nibble(encryptedQrc[i*2+1]));crypto_reverse_words(decrypted);
 std::array<unsigned char,24> qrcKey{};const std::string qrcKeyText="!@#)(*$%123ZXC!@!@#)(NHL";std::copy(qrcKeyText.begin(),qrcKeyText.end(),qrcKey.begin());for(std::size_t i=0;i<qrcKey.size();i+=4)std::reverse(qrcKey.begin()+i,qrcKey.begin()+i+4);unsigned char qrcSchedule[3][16][6]{};neo_qrc_three_des_key_setup(qrcKey.data(),qrcSchedule,DES_DECRYPT);for(std::size_t i=0;i<decrypted.size();i+=8)neo_qrc_three_des_crypt(decrypted.data()+i,decrypted.data()+i,qrcSchedule);crypto_reverse_words(decrypted);
 auto expectedZlib=crypto_zlib_store(qrc);while(expectedZlib.size()%8)expectedZlib.push_back(0);require(std::equal(decrypted.begin(),decrypted.end(),expectedZlib.begin(),expectedZlib.end()),"QRC test encoder DES inverse");
 std::vector<char> unpacked(4096);auto unpackedSize=tinfl_decompress_mem_to_mem(unpacked.data(),unpacked.size(),decrypted.data(),crypto_zlib_store(qrc).size(),TINFL_FLAG_PARSE_ZLIB_HEADER);require(unpackedSize!=TINFL_DECOMPRESS_MEM_TO_MEM_FAILED&&std::string(unpacked.data(),unpackedSize)==qrc,"QRC fixture zlib payload");
 require(decode_qrc(encryptedQrc)==qrc,"QRC 3DES+zlib roundtrip");
 crypto_expect_error([]{decode_qrc("abc");},"QRC invalid length rejected");crypto_expect_error([]{decode_qrc("000000000000000g");},"QRC invalid hex rejected");
 require(extract_qrc_lyric_content("<QrcInfos LyricContent=\"[0,1]&quot;&apos;&lt;&gt;&amp;&#65;&#x4E2D;\"/>")=="[0,1]\"'<>&A中","QRC XML entity extraction");
 const std::string plain="[0,1000]plain(0,1000)";require(extract_qrc_lyric_content(plain)==plain,"plain QRC accepted");
 std::cout<<"PASS native QQ QRC encrypt/decrypt, invalid payloads, XML entities, and plain QRC\n";
 const std::string krc="\xef\xbb\xbf[100,900]<0,400,0>hello<400,500,0>world\r\n";
 require(decode_krc(crypto_encode_krc(krc))==krc.substr(3),"KRC XOR+zlib roundtrip and BOM removal");
 crypto_expect_error([]{decode_krc("bad!12345");},"KRC invalid magic rejected");crypto_expect_error([]{decode_krc("krc1");},"KRC truncated file rejected");
 auto damaged=crypto_encode_krc("corrupt");damaged[4]^=0x7f;crypto_expect_error([&]{decode_krc(damaged);},"KRC corrupt zlib rejected");
 std::cout<<"PASS native KRC encrypt/decrypt, BOM stripping, invalid magic, truncated/corrupt input\n";
}
}
json await_load(Service& service,Track track){
 std::promise<json> promise;auto future=promise.get_future();std::atomic<bool> fulfilled=false;
 service.load(track,[&](json m){if(m.value("type",std::string{})=="lyrics"&&!fulfilled.exchange(true))promise.set_value(m);});
 require(future.wait_for(std::chrono::seconds(70))==std::future_status::ready,"load timeout");return future.get();
}
int main(int argc,char** argv){
 try{
  test_provider_crypto();
  if(argc<2)throw std::runtime_error("pass unique empty test directory");
  auto root=std::filesystem::path(argv[1]);std::filesystem::create_directories(root);
  require(!std::filesystem::exists(root/L"neo_eslyric"),"test directory must be fresh");
  Track t{"synthetic:one",(root/L"track.wav").string(),"Synthetic","Test","Fixture","[00:00.00]synthetic",10000};
  {
   Service service(root);require(Service::fingerprint("abc")=="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad","SHA-256");
   service.settings({{"sources",{{"netease",false},{"qqmusic",false},{"kugou",false},{"lrclib",false}}},{"fontSize",43}});
   service.settings({{"backgroundMode","cover_blur"},{"panelBackgroundMode","solid"},{"backgroundMix",0.72},{"backgroundBlur",68}});
   require(service.settings()["backgroundMode"]=="cover_blur"&&service.settings()["panelBackgroundMode"]=="solid","fullscreen and panel background choices remain independent");
   service.settings({{"padding",62}});
   auto mergedSettings=service.settings();
   require(mergedSettings["backgroundMode"]=="cover_blur"&&mergedSettings["panelBackgroundMode"]=="solid"&&mergedSettings["backgroundBlur"]==68&&mergedSettings["backgroundMix"]==0.72,"unrelated settings patch preserves cover blur mode and parameters");
   service.settings({{"panelBackgroundMode","host_theme"}});
   require(service.settings()["backgroundMode"]=="cover_blur","panel mode patch preserves fullscreen cover blur");
   auto writtenSettings=json::parse(read_text(service.root()/L"settings.json"));
   require(writtenSettings["backgroundMode"]=="cover_blur"&&writtenSettings["panelBackgroundMode"]=="host_theme"&&writtenSettings["padding"]==62,"cover blur settings persisted to disk after merged patches");
   auto embedded=await_load(service,t);require(embedded["source"]=="embedded","embedded first");
   service.set_offset(t,500);service.cache_document(t.id,{{"format","line_synced"},{"lines",json::array({{{"index",0},{"startMs",0},{"endMs",1000},{"text","synthetic"}}})}});
   auto cached=service.current(t);require(cached["offsetMs"]==500&&cached["document"]["offsetMs"]==500,"offset updates full IR");
   service.cache_document(t.id,{{"format","line_synced"},{"baseOffsetMs",100},{"offsetMs",600},{"lines",json::array()}});
   require(service.current(t)["document"]["offsetMs"]==600,"base100 plus user500 equals600");
   service.set_offset(t,0);require(service.current(t)["document"]["offsetMs"]==100,"reset preserves base offset");
   service.set_offset(t,500);require(service.current(t)["document"]["offsetMs"]==600,"user offset restores total");
   auto local=service.save_local(t);require(std::filesystem::exists(std::filesystem::path(local)),"save local");bool rejected=false;try{service.save_local(t);}catch(const std::exception&){rejected=true;}require(rejected,"preserve existing local sidecar");
   t.embedded.clear();t.path="file://"+t.path;auto sidecar=await_load(service,t);require(sidecar["source"]=="local_file","local before cache");
   // Change audio basename to bypass the same-directory file, preserving the fingerprint.
   t.path=(root/L"other.wav").string();auto hit=await_load(service,t);require(hit["source"]=="cache"&&hit["offsetMs"]==500,"cache offline");
   Track sourceCache{"synthetic:source-cache","","Synthetic","Test","Fixture","",5000};
   const auto sourceCachePath=service.root()/L"cache"/(Service::fingerprint(sourceCache.id)+".json");
   atomic_write(sourceCachePath,json({{"type","lyrics"},{"trackId",sourceCache.id},{"source","netease"},{"raw","[00:00.00]synthetic"},{"document",{{"source","netease"},{"format","line_synced"},{"lines",json::array()}}}}).dump());
   for(int reload=0;reload<2;++reload){auto result=await_load(service,sourceCache);require(result["source"]=="cache","cached top-level source");require(result["originalSource"]=="netease","original provider survives consecutive cache reloads");require(result["document"]["source"]=="cache","cached IR source");}
   auto persistedSource=json::parse(read_text(sourceCachePath));require(persistedSource["originalSource"]=="netease"&&persistedSource["document"]["source"]=="cache","cache source metadata persisted");
   std::cout<<"PASS original provider retained across repeated cache reloads and IR source normalized\n";
   Track manualTrack{"synthetic:manual-override",(root/L"manual.wav").string(),"Manual","Test","Fixture","[00:00.00]embedded-old",5000};
   std::ofstream(root/L"manual.lrc")<<"[00:00.00]local-old";
   const auto manualCachePath=service.root()/L"cache"/(Service::fingerprint(manualTrack.id)+".json");
   atomic_write(manualCachePath,json({{"type","lyrics"},{"trackId",manualTrack.id},{"source","netease"},{"manualSelection",true},{"raw","[00:00.00]manual-picked"}}).dump());
   auto manualHit=await_load(service,manualTrack);
   require(manualHit["source"]=="cache"&&manualHit["raw"]=="[00:00.00]manual-picked"&&manualHit.value("manualSelection",false),"manual selection overrides embedded and local lyrics after restart");
   service.cache_document(manualTrack.id,{{"format","line_synced"},{"lines",json::array({{{"index",0},{"startMs",0},{"endMs",1000},{"text","manual-picked"}}})}});
   auto manualReload=await_load(service,manualTrack);
   require(manualReload["raw"]=="[00:00.00]manual-picked"&&manualReload.value("manualSelection",false),"manual selection survives cache_document writeback");
   std::cout<<"PASS manual lyric selection persists over embedded and local lyrics across restarts\n";
   Track uri{"synthetic:uri","file:///"+(root/L"a b.wav").generic_string(),"URI","Test","Fixture","",5000};
   std::ofstream(root/L"a b.yrc",std::ios::binary)<<"[0,1000](0,1000,0)synthetic";
   auto pct=uri.path.find("a b");if(pct!=std::string::npos)uri.path.replace(pct,3,"a%20b");
   auto uriHit=await_load(service,uri);require(uriHit["source"]=="local_file","file:/// URI percent-decoded");
   Track priorityTrack{"synthetic:priority",(root/L"priority.wav").string(),"Priority","Test","Fixture","",5000};
   std::ofstream(root/L"priority.lrc")<<"[00:00.00]line";
   std::ofstream(root/L"priority.krc",std::ios::binary)<<crypto_encode_krc("[0,1000]<0,1000,0>word");
   std::ofstream(root/L"priority.qrc")<<crypto_encode_qrc("[0,1000]word(0,1000)");
   std::ofstream(root/L"priority.yrc")<<"[0,1000](0,1000,0)word";
   auto priorityHit=await_load(service,priorityTrack);require(priorityHit["raw"]=="[0,1000](0,1000,0)word","local YRC precedes QRC/KRC/LRC");
   Track krcTrack{"synthetic:krc",(root/L"krc.wav").string(),"KRC","Test","Fixture","",5000};
   const std::string krcText="[1000,900]<0,400,0>君<400,500,0>へ";
   std::ofstream(root/L"krc.krc",std::ios::binary)<<crypto_encode_krc(krcText);
   auto krcHit=await_load(service,krcTrack);require(krcHit["source"]=="local_file"&&krcHit["raw"]==krcText,"local encrypted KRC discovery and decode");
   Track qrcTrack{"synthetic:qrc",(root/L"qrc.wav").string(),"QRC","Test","Fixture","",5000};
   const std::string qrcText="[1000,900]君(1000,400)へ(1400,500)";
   std::ofstream(root/L"qrc.qrc")<<crypto_encode_qrc(qrcText);
   auto qrcHit=await_load(service,qrcTrack);require(qrcHit["source"]=="local_file"&&qrcHit["raw"]==qrcText,"local encrypted QRC discovery and decode");
   Track saveTrack{"synthetic:save-krc",(root/L"save-krc.wav").string(),"Save KRC","Test","Fixture","[0,1000]<0,1000,0>saved",5000};
   auto savedKrc=await_load(service,saveTrack);auto savedKrcPath=service.save_local(saveTrack);
   require(std::filesystem::path(savedKrcPath).extension()==L".krc"&&read_text(savedKrcPath)==savedKrc["raw"].get<std::string>(),"save_local infers KRC extension");
   std::cout<<"PASS local sidecar YRC/QRC/KRC/LRC priority, encrypted QRC/KRC decode, and KRC save extension\n";
   Track utf16{"synthetic:utf16",(root/L"utf16.wav").string(),"UTF16","Test","Fixture","",5000};
   {std::ofstream f(root/L"utf16.lrc",std::ios::binary);const unsigned char text[]={0xff,0xfe,'[',0,'0',0,'0',0,':',0,'0',0,'0',0,']',0,'x',0};f.write(reinterpret_cast<const char*>(text),sizeof(text));}
   auto utf16Hit=await_load(service,utf16);require(utf16Hit["raw"]=="[00:00]x","UTF16 BOM decoded");
   Track corrupt{"synthetic:corrupt","","Corrupt","Test","Fixture","",5000};
   std::ofstream(service.root()/L"cache"/(Service::fingerprint(corrupt.id)+".json"))<<"{ broken json";
   auto fallback=await_load(service,corrupt);require(fallback["raw"]=="","corrupt cache gracefully falls through");
   Track completeMetadata{"synthetic:metadata-complete",(root/L"metadata-track.wav").string(),"metadata-track","Known Artist","Known Album","",5000};
   std::ofstream(root/L"metadata-track.lrc")<<"[00:00.00]local lyric";
   std::ofstream(root/L"cover.jpg",std::ios::binary)<<"fixture-cover";
   std::promise<json> metadataPromise;auto metadataFuture=metadataPromise.get_future();
   service.inspect_missing_metadata(completeMetadata,[&](json value){metadataPromise.set_value(std::move(value));},true,false);
   require(metadataFuture.wait_for(std::chrono::seconds(5))==std::future_status::ready,"complete metadata inspection returns");
   auto metadataResult=metadataFuture.get();require(metadataResult["status"]=="complete"&&metadataResult["items"].empty()&&metadataResult["providers"].empty(),"complete metadata and same-directory assets skip all provider requests");
   service.set_offset(t,-100);service.set_offset(t,500);
   std::cout<<"PASS base/user offset sum and reset\n";
   std::cout<<"PASS percent-encoded file:/// URI, UTF16 BOM, corrupt cache fallback\n";
   std::cout<<"PASS local priority, offline cache, complete IR, offset, safe save, SHA-256\n";
  }
  {
   Service reloaded(root);require(reloaded.settings()["fontSize"]==43,"settings persisted");
   const auto restoredSettings=reloaded.settings();
   require(restoredSettings["backgroundMode"]=="cover_blur"&&restoredSettings["panelBackgroundMode"]=="host_theme"&&restoredSettings["backgroundBlur"]==68&&restoredSettings["backgroundMix"]==0.72&&restoredSettings["padding"]==62,"independent background modes and merged appearance settings survive restart");
   require(restoredSettings["sources"]["netease"]==false&&restoredSettings["sources"]["qqmusic"]==false&&restoredSettings["sources"]["kugou"]==false&&restoredSettings["sources"]["lrclib"]==false,"appearance settings preserve provider switches");
   auto hit=await_load(reloaded,t);require(hit["source"]=="cache"&&hit["offsetMs"]==500,"offset persisted");std::cout<<"PASS settings and offset survive restart\n";
   auto badRoot=root/L"bad-settings";std::filesystem::create_directories(badRoot/L"neo_eslyric");
   std::ofstream(badRoot/L"neo_eslyric"/L"settings.json")<<"{ invalid";
   std::ofstream(badRoot/L"neo_eslyric"/L"pronunciation_overrides.json")<<"{ invalid";
   {Service invalid(badRoot);require(invalid.settings().contains("_warning"),"invalid settings warning");require(invalid.overrides().contains("_warning"),"invalid overrides warning");require(read_text(badRoot/L"neo_eslyric"/L"settings.json")=="{ invalid","invalid settings preserved");}
   std::cout<<"PASS corrupt settings/overrides recovery preserves originals\n";
   auto legacyRoot=root/L"legacy-settings";std::filesystem::create_directories(legacyRoot/L"neo_eslyric");
   std::ofstream(legacyRoot/L"neo_eslyric"/L"settings.json")<<R"({"fontSize":24,"sources":{"netease":false,"qqmusic":true,"lrclib":false},"sourcePriority":["lrclib","netease"]})";
   {Service migrated(legacyRoot);auto value=migrated.settings();require(value["fontSize"]==24,"legacy unrelated setting retained");require(value["sources"]["kugou"]==true&&value["sources"]["netease"]==false&&value["sources"]["lrclib"]==false,"legacy source toggle migrated");require(value["sourcePriority"]==json::array({"lrclib","netease","kugou"}),"legacy source priority migrated without reordering");
    require(value["autoCompleteMissingInfo"]==true&&value["autoCompleteArtist"]==true&&value["autoCompleteAlbum"]==true&&value["autoCompleteCover"]==true&&value["autoCompleteLyrics"]==true,"legacy settings receive safe metadata auto-detection defaults");
    migrated.settings({{"autoCompleteMissingInfo",false},{"autoCompleteArtist",false},{"autoCompleteAlbum",true},{"autoCompleteCover",false},{"autoCompleteLyrics",true}});
    auto options=migrated.settings();require(options["autoCompleteMissingInfo"]==false&&options["autoCompleteArtist"]==false&&options["autoCompleteAlbum"]==true&&options["autoCompleteCover"]==false&&options["autoCompleteLyrics"]==true,"metadata strategies persist independently");
    bool invalidRejected=false;try{migrated.settings({{"autoCompleteLyrics","true"}});}catch(...){invalidRejected=true;}require(invalidRejected,"metadata strategy rejects non-boolean values");}
   std::cout<<"PASS legacy settings smoothly add Kugou while preserving user settings\n";
   if(argc>2){
    Track online{"public-test:hello","","Hello","Adele","Hello","",295500};
    reloaded.settings({{"sources",{{"netease",true},{"qqmusic",true},{"kugou",false},{"lrclib",true}}}});
    std::mutex mutex;std::condition_variable cv;bool ready=false;json status,choices;
    reloaded.search(online,"Hello Adele",[&](json m){std::lock_guard lock(mutex);if(m["type"]=="provider_status")status=m;if(m["type"]=="candidates"){choices=m;ready=true;cv.notify_one();}});
    {std::unique_lock lock(mutex);require(cv.wait_for(lock,std::chrono::seconds(90),[&]{return ready;}),"online timeout");}
    require(status["items"].size()==3,"three providers executed");
    for(auto& source:status["items"])std::cout<<"PROVIDER "<<source.dump()<<"\n";
    for(const char* source:{"netease","qqmusic","lrclib"}){
     std::string id;for(auto& c:choices["items"])if(c["source"]==source){id=c["id"].get<std::string>();break;}
     require(!id.empty(),"provider yielded no candidate");std::promise<json> picked;auto future=picked.get_future();
     reloaded.select(online,id,[&](json m){picked.set_value(std::move(m));});
     require(future.wait_for(std::chrono::seconds(40))==std::future_status::ready,"candidate timeout");auto message=future.get();
     require(message["type"]=="lyrics"&&!message.value("raw",std::string{}).empty(),"candidate fetch");
     std::string raw=message["raw"].get<std::string>();std::cout<<"FETCH "<<source<<" bytes="<<raw.size()<<" translation="<<message.value("translation",std::string{}).size()<<" qrc="<<(raw.find("LyricContent")!=std::string::npos)<<" detail="<<message["candidate"].value("warning",std::string{})<<"\n";
     if(std::string(source)=="qqmusic")require(raw.find("LyricContent")!=std::string::npos,"QQ QRC decode must succeed without LRC fallback");
    }
    std::cout<<"PASS three live providers incl. native QQ QRC decode\n";
   }
  }
  return 0;
 }catch(const std::exception& e){std::cerr<<"FAIL "<<e.what()<<"\n";return 1;}
}
