#include "lyric_service.h"
#include "metadata_match.h"
#include "metadata_write_policy.h"
#include "providers_crypto.h"
#include <windows.h>
#include <winhttp.h>
#include <bcrypt.h>
#include <algorithm>
#include <atomic>
#include <array>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <fstream>
#include <future>
#include <iomanip>
#include <map>
#include <set>
#include <sstream>
#include <thread>
#pragma comment(lib,"winhttp.lib")
#pragma comment(lib,"bcrypt.lib")
namespace neo {
namespace {
constexpr std::size_t maxResponse = 8 * 1024 * 1024;
std::wstring wide(const std::string& s) {
 if (s.empty()) return {};
 int size=MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,s.data(),static_cast<int>(s.size()),nullptr,0);
 if (!size) throw std::runtime_error("UTF-8 文本无效");
 std::wstring out(static_cast<std::size_t>(size),L'\0');
 MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,s.data(),static_cast<int>(s.size()),out.data(),size); return out;
}
std::string utf8(const std::wstring& s) {
 if (s.empty()) return {};
 int size=WideCharToMultiByte(CP_UTF8,0,s.data(),static_cast<int>(s.size()),nullptr,0,nullptr,nullptr);
 std::string out(static_cast<std::size_t>(size),'\0');
 WideCharToMultiByte(CP_UTF8,0,s.data(),static_cast<int>(s.size()),out.data(),size,nullptr,nullptr);return out;
}
std::string escape(const std::string& input) {
 static constexpr char hex[]="0123456789ABCDEF";
 std::string out;
 for (unsigned char c:input) {
  if ((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='-'||c=='_'||c=='.'||c=='~') out+=static_cast<char>(c);
  else {out+='%';out+=hex[c>>4];out+=hex[c&15];}
 } return out;
}
struct Internet {HINTERNET value=nullptr; ~Internet(){if(value)WinHttpCloseHandle(value);} operator HINTERNET()const{return value;}};
std::string request(const std::string& input) {
 auto url=wide(input);URL_COMPONENTS parts{};parts.dwStructSize=sizeof(parts);parts.dwHostNameLength=static_cast<DWORD>(-1);parts.dwUrlPathLength=static_cast<DWORD>(-1);parts.dwExtraInfoLength=static_cast<DWORD>(-1);
 if(!WinHttpCrackUrl(url.c_str(),0,0,&parts)||parts.nScheme!=INTERNET_SCHEME_HTTPS) throw std::runtime_error("音源 URL 无效");
 std::wstring host(parts.lpszHostName,parts.dwHostNameLength), path(parts.lpszUrlPath,parts.dwUrlPathLength);path.append(parts.lpszExtraInfo,parts.dwExtraInfoLength);
 Internet session{WinHttpOpen(L"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,WINHTTP_NO_PROXY_NAME,WINHTTP_NO_PROXY_BYPASS,0)};
 if(!session.value)throw std::runtime_error("WinHTTP 会话创建失败");
 WinHttpSetTimeouts(session,5000,7000,7000,10000);
 Internet connection{WinHttpConnect(session,host.c_str(),parts.nPort,0)};
 Internet handle{connection.value?WinHttpOpenRequest(connection,L"GET",path.c_str(),nullptr,WINHTTP_NO_REFERER,WINHTTP_DEFAULT_ACCEPT_TYPES,WINHTTP_FLAG_SECURE):nullptr};
 if(!handle.value)throw std::runtime_error("WinHTTP 请求创建失败");
 DWORD decompression=WINHTTP_DECOMPRESSION_FLAG_ALL;WinHttpSetOption(handle,WINHTTP_OPTION_DECOMPRESSION,&decompression,sizeof(decompression));
 std::wstring headers=L"Accept: application/json\r\n";
 if(host==L"c.y.qq.com"||host==L"u.y.qq.com")headers+=L"Referer: https://y.qq.com/\r\n";
 if(host==L"music.163.com")headers+=L"Referer: https://music.163.com/\r\n";
 if(!WinHttpSendRequest(handle,headers.c_str(),static_cast<DWORD>(headers.size()),WINHTTP_NO_REQUEST_DATA,0,0,0)||!WinHttpReceiveResponse(handle,nullptr))throw std::runtime_error("音源连接失败 (WinHTTP "+std::to_string(GetLastError())+")");
 DWORD status=0,size=sizeof(status);if(!WinHttpQueryHeaders(handle,WINHTTP_QUERY_STATUS_CODE|WINHTTP_QUERY_FLAG_NUMBER,WINHTTP_HEADER_NAME_BY_INDEX,&status,&size,WINHTTP_NO_HEADER_INDEX)||status!=200)throw std::runtime_error("音源 HTTP "+std::to_string(status));
 std::string body;char buffer[16384];DWORD read=0;
 do {if(!WinHttpReadData(handle,buffer,sizeof(buffer),&read))throw std::runtime_error("音源读取失败");if(body.size()+read>maxResponse)throw std::runtime_error("音源响应超过限制");body.append(buffer,read);}while(read);
 return body;
}
json request_json(const std::string& url) {return json::parse(request(url));}
std::wstring normalized(const std::string& input) {
 auto s=wide(input);std::wstring out;
 for(auto c:s)if(iswalnum(c)||c>=0x3000)out+=static_cast<wchar_t>(towlower(c));
 return out;
}
double similarity(const std::string& a,const std::string& b) {
 auto x=normalized(a),y=normalized(b);if(x.empty()||y.empty())return 0;
 if(x==y)return 1;
 if(x.find(y)!=std::wstring::npos||y.find(x)!=std::wstring::npos)return static_cast<double>((std::min)(x.size(),y.size()))/static_cast<double>((std::max)(x.size(),y.size()))*.3+.65;
 if(x.size()>512||y.size()>512)return 0;
 std::vector<std::size_t> row(y.size()+1);for(std::size_t j=0;j<row.size();++j)row[j]=j;
 for(std::size_t i=1;i<=x.size();++i){std::size_t prev=row[0];row[0]=i;for(std::size_t j=1;j<=y.size();++j){auto next=row[j];row[j]=(std::min)({row[j]+1,row[j-1]+1,prev+(x[i-1]==y[j-1]?0:1)});prev=next;}}
 return 1.-static_cast<double>(row.back())/static_cast<double>((std::max)(x.size(),y.size()));
}
std::string join_artists(const json& artists) {
 std::string out;if(!artists.is_array())return out;
 for(auto& a:artists){if(!out.empty())out+=" / ";out+=a.value("name",std::string{});}return out;
}
double number_value(const json& object,const char* key,double fallback=0){
 if(!object.contains(key))return fallback;const auto& v=object[key];try{if(v.is_number())return v.get<double>();if(v.is_string())return std::stod(v.get<std::string>());}catch(...){}return fallback;
}
long long integer_value(const json& object,const char* key,long long fallback=0){
 if(!object.contains(key))return fallback;const auto& v=object[key];try{if(v.is_number_integer())return v.get<long long>();if(v.is_string())return std::stoll(v.get<std::string>());}catch(...){}return fallback;
}
std::string string_value(const json& object,const char* key,std::string fallback={}){
 if(!object.contains(key))return fallback;const auto& v=object[key];try{if(v.is_string())return v.get<std::string>();if(v.is_number_integer())return std::to_string(v.get<long long>());}catch(...){}return fallback;
}
std::string html_entities(std::string text) {
 const std::pair<const char*,const char*> values[]={{"&amp;","&"},{"&lt;","<"},{"&gt;",">"},{"&quot;","\""},{"&apos;","'"},{"&#39;","'"},{"&#10;","\n"},{"&#13;","\r"}};
 for(auto& [from,to]:values){std::size_t pos=0;while((pos=text.find(from,pos))!=std::string::npos){text.replace(pos,strlen(from),to);pos+=strlen(to);}}return text;
}
std::string base64(const std::string& text) {
 static const char alphabet[]="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
 std::string out;unsigned int bits=0;int count=-6;
 for(unsigned char ch:text){bits=(bits<<8)|ch;count+=8;while(count>=0){out+=alphabet[(bits>>count)&63];count-=6;}}
 if(count>-6)out+=alphabet[((bits<<8)>>(count+8))&63];while(out.size()%4)out+='=';return out;
}
std::string decode_base64(const std::string& text){
 std::string out;unsigned int buffer=0;int bits=0;
 for(unsigned char c:text){if(c=='=')break;int value=-1;if(c>='A'&&c<='Z')value=c-'A';else if(c>='a'&&c<='z')value=c-'a'+26;else if(c>='0'&&c<='9')value=c-'0'+52;else if(c=='+')value=62;else if(c=='/')value=63;else if(c==' '||c=='\n'||c=='\r')continue;else throw std::runtime_error("Base64 歌词内容无效");buffer=(buffer<<6)|static_cast<unsigned int>(value);bits+=6;if(bits>=8){bits-=8;out+=static_cast<char>((buffer>>bits)&255);}}
 return out;
}
std::string read_local_lyric(const std::filesystem::path& path){
 std::error_code ec;auto size=std::filesystem::file_size(path,ec);if(ec||size>maxResponse)throw std::runtime_error("本地歌词不存在或超过大小限制");
 std::ifstream file(path,std::ios::binary);if(!file)throw std::runtime_error("无法读取本地歌词");
 std::string raw(static_cast<std::size_t>(size),'\0');file.read(raw.data(),static_cast<std::streamsize>(size));if(static_cast<std::size_t>(file.gcount())!=size)throw std::runtime_error("本地歌词读取不完整");
 if(raw.size()>=4&&raw.compare(0,4,"krc1")==0)return decode_krc(raw);
 auto text=read_text(path);
 if(text.find("<QrcInfos")!=std::string::npos||text.find("LyricContent=")!=std::string::npos)text=extract_qrc_lyric_content(text);
 auto ext=path.extension();if(ext==L".qrc"&&!text.empty()&&text.size()%16==0&&std::all_of(text.begin(),text.end(),[](char c){return (c>='0'&&c<='9')||(c>='A'&&c<='F')||(c>='a'&&c<='f');}))text=decode_qrc(text);
 return text;
}
std::string decode_qq_field(const json& data,const char* key,int crypt){
 if(!data.contains(key)||!data[key].is_string())return {};
 auto value=data[key].get<std::string>();if(value.empty())return {};
 bool plain=value.find("<QrcInfos")!=std::string::npos||value.rfind("[",0)==0;
 bool hex=value.size()%2==0&&std::all_of(value.begin(),value.end(),[](char c){return (c>='0'&&c<='9')||(c>='A'&&c<='F')||(c>='a'&&c<='f');});
 if(plain)value=html_entities(std::move(value));
 else if(crypt==1){if(!hex)throw std::runtime_error(std::string("QQ ")+key+" 字段不是有效的加密 QRC 十六进制");value=decode_qrc(value);}
 else value=decode_base64(value);
 return extract_qrc_lyric_content(value);
}
int response_crypt(const json& data){
 if(!data.contains("crypt"))return 1;
 try{if(data["crypt"].is_number_integer())return data["crypt"].get<int>();if(data["crypt"].is_string())return std::stoi(data["crypt"].get<std::string>());}catch(...){}
 return 1;
}
struct Candidate {std::string id,source,title,artist,album,coverUrl,remoteId,mid,raw,translation,romaji,warning,coverBytes; double durationMs=0,score=0;bool eligible=false;};
bool has_qrc_words(const std::string& raw){
 std::size_t line=0;
 while(line<raw.size()){
  auto end=raw.find_first_of("\r\n",line);if(end==std::string::npos)end=raw.size();
  auto close=raw.find(']',line);if(close<end&&close!=std::string::npos){auto open=raw.find('(',close+1);if(open<end&&open!=std::string::npos&&open>close+1){auto finish=raw.find(')',open+1);if(finish<end&&finish!=std::string::npos){auto comma=raw.find(',',open+1);if(comma<finish&&comma!=std::string::npos)return true;}}}
  line=end+1;
 }
 return false;
}
std::string candidate_format(const Candidate& c){
 if(!c.raw.empty()){
  if(c.raw.find("]<")!=std::string::npos)return "krc";
  if(c.raw.find("](")!=std::string::npos)return "yrc";
  if(has_qrc_words(c.raw)||c.raw.find("LyricContent")!=std::string::npos)return "qrc";
 }
 if(c.source=="kugou")return "krc";
 if(c.source=="qqmusic")return c.warning.find("回退逐行")!=std::string::npos?"lrc":"qrc";
 if(c.source=="netease")return "yrc";
 return "lrc";
}
json summary(const Candidate& c){auto format=candidate_format(c);return {{"id",c.id},{"source",c.source},{"title",c.title},{"artist",c.artist},{"album",c.album},{"coverUrl",c.coverUrl},{"durationMs",c.durationMs},{"score",c.score},{"warning",c.warning},{"format",format},{"wordSynced",format!="lrc"}};}
struct SearchResult {std::vector<Candidate> items;std::string source,error;};
void score(Candidate& c,const Track& t,int priority) {
 auto title=similarity(t.title,c.title),artist=t.artist.empty()?1:similarity(t.artist,c.artist);
 auto error=std::abs(c.durationMs-t.durationMs);
 bool duration=t.durationMs<=0||c.durationMs<=0||error<=3000;
 c.eligible=title>=.55&&artist>=.4&&duration;
 c.score=title*55+artist*25+(duration?15:-20)+priority;
  if(candidate_format(c)!="lrc")c.score+=12;
  if(!c.translation.empty())c.score+=4;
}
std::string member_lyric(const json& value,const char* key){if(!value.contains(key)||!value[key].is_object())return {};return value[key].value("lyric",std::string{});}
void fetch(Candidate& c) {
 if(!c.raw.empty())return;
 if(c.source=="netease"){
  auto j=request_json("https://music.163.com/api/song/lyric/v1?id="+escape(c.remoteId)+"&lv=-1&tv=-1&rv=-1&yv=-1&ytv=-1&yrv=-1");
  c.raw=member_lyric(j,"yrc");if(c.raw.empty())c.raw=member_lyric(j,"lrc");
  c.translation=member_lyric(j,"ytlrc");if(c.translation.empty())c.translation=member_lyric(j,"tlyric");
  c.romaji=member_lyric(j,"yromalrc");if(c.romaji.empty())c.romaji=member_lyric(j,"romalrc");
 }else if(c.source=="qqmusic"){
  try{
   json payload={{"comm",{{"ct",11},{"cv",1003006}}},{"req_0",{{"module","music.musichallSong.PlayLyricInfo"},{"method","GetPlayLyricInfo"},{"param",{{"songID",std::stoll(c.remoteId)},{"songName",base64(c.title)},{"singerName",base64(c.artist)},{"qrc",1},{"roma",1},{"trans",1},{"crypt",1}}}}}};
   auto j=request_json("https://u.y.qq.com/cgi-bin/musicu.fcg?data="+escape(payload.dump()));auto d=j.at("req_0").at("data");auto crypt=response_crypt(d);
   c.raw=decode_qq_field(d,"lyric",crypt);c.translation=decode_qq_field(d,"trans",crypt);c.romaji=decode_qq_field(d,"roma",crypt);
   if(c.raw.empty())throw std::runtime_error("QQ 未返回 QRC 原文");
  }catch(const std::exception& error){
   c.warning=std::string("QQ QRC 回退逐行：")+error.what();
   auto j=request_json("https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid="+escape(c.mid)+"&songid="+escape(c.remoteId)+"&format=json&nobase64=1&g_tk=5381");
   c.raw=html_entities(j.value("lyric",std::string{}));c.translation=html_entities(j.value("trans",std::string{}));
  }
 }else if(c.source=="kugou"){
  auto url="https://lyrics.kugou.com/download?ver=1&client=pc&id="+escape(c.remoteId)+"&accesskey="+escape(c.mid)+"&fmt=krc&charset=utf8";
  auto j=request_json(url);auto encoded=j.value("content",std::string{});if(encoded.empty())throw std::runtime_error("酷狗返回空歌词");
  c.raw=decode_krc(decode_base64(encoded));if(c.raw.empty())throw std::runtime_error("酷狗 KRC 解密后为空");
 }
 if(c.raw.empty())throw std::runtime_error("该候选没有可用歌词");
}
SearchResult provider(const std::string& source,const Track& track,const std::string& query,int priority,bool fetchLyrics) {
 SearchResult result;result.source=source;
 try {
  if(source=="netease") {
   auto j=request_json("https://music.163.com/api/search/get/web?s="+escape(query)+"&type=1&limit=8");
   if(j.contains("result")&&j["result"].contains("songs"))for(auto& s:j["result"]["songs"]){Candidate c;c.source=source;c.remoteId=std::to_string(s.at("id").get<long long>());c.id=source+":"+c.remoteId;c.title=s.value("name",std::string{});c.artist=join_artists(s.value("artists",json::array()));auto album=s.value("album",json::object());if(album.is_object()){c.album=album.value("name",std::string{});c.coverUrl=album.value("picUrl",std::string{});if(!c.coverUrl.empty())c.coverUrl+="?param=1200y1200";}c.durationMs=s.value("duration",0.);score(c,track,priority);result.items.push_back(std::move(c));}
  }else if(source=="qqmusic") {
   try{
    auto j=request_json("https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w="+escape(query)+"&format=json&p=1&n=8");
    if(j.contains("data")&&j["data"].contains("song"))for(auto& s:j["data"]["song"].value("list",json::array())){Candidate c;c.source=source;c.remoteId=std::to_string(s.at("songid").get<long long>());c.id=source+":"+c.remoteId;c.mid=s.value("songmid",std::string{});c.title=s.value("songname",std::string{});c.artist=join_artists(s.value("singer",json::array()));c.album=s.value("albumname",std::string{});auto albumMid=s.value("albummid",std::string{});if(!albumMid.empty())c.coverUrl="https://y.gtimg.cn/music/photo_new/T002R800x800M000"+albumMid+".jpg?max_age=2592000";c.durationMs=s.value("interval",0.)*1000.;score(c,track,priority);result.items.push_back(std::move(c));}
    if(result.items.empty())throw std::runtime_error("client_search_cp 未返回候选");
   }catch(const std::exception&){
    json payload={{"comm",{{"ct",24},{"cv",0}}},{"req_1",{{"module","music.search.SearchCgiService"},{"method","DoSearchForQQMusicDesktop"},{"param",{{"query",query},{"search_type",0},{"num_per_page",8},{"page_num",1}}}}}};
    auto j=request_json("https://u.y.qq.com/cgi-bin/musicu.fcg?data="+escape(payload.dump()));auto list=j.at("req_1").at("data").at("body").value("song",json::object()).value("list",json::array());
    for(auto& s:list){Candidate c;c.source=source;c.remoteId=std::to_string(s.value("id",0LL));c.id=source+":"+c.remoteId;c.mid=s.value("mid",std::string{});c.title=s.value("name",std::string{});c.artist=join_artists(s.value("singer",json::array()));c.album=s.value("albumname",std::string{});auto albumMid=s.value("albummid",std::string{});if(!albumMid.empty())c.coverUrl="https://y.gtimg.cn/music/photo_new/T002R800x800M000"+albumMid+".jpg?max_age=2592000";c.durationMs=s.value("interval",0.)*1000.;score(c,track,priority);result.items.push_back(std::move(c));}
    if(result.items.empty())result.error="QQ 搜索接口未返回候选";
   }
  }else if(source=="kugou"){
   auto j=request_json("https://songsearch.kugou.com/song_search_v2?keyword="+escape(query)+"&page=1&pagesize=8");
   auto songs=j.value("data",json::object()).value("lists",json::array());
   std::vector<Candidate> ranked;
   for(auto& s:songs){Candidate c;c.source=source;c.remoteId=string_value(s,"FileHash");c.id=source+":"+c.remoteId;c.mid=string_value(s,"AlbumID");c.title=html_entities(string_value(s,"SongName"));c.artist=html_entities(string_value(s,"SingerName"));c.album=html_entities(string_value(s,"AlbumName"));c.coverUrl=string_value(s,"Image");c.durationMs=number_value(s,"Duration")*1000.;score(c,track,priority);ranked.push_back(std::move(c));}
   std::stable_sort(ranked.begin(),ranked.end(),[](auto&a,auto&b){return a.score>b.score;});
   std::size_t attempted=0;
   if(!fetchLyrics)result.items=std::move(ranked);
   else for(auto& song:ranked){if(!song.eligible||attempted++>=8)continue;
    try{
     auto lyricSearch=request_json("https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&hash="+escape(song.remoteId)+"&keyword="+escape(song.title+" "+song.artist)+"&duration="+std::to_string(static_cast<long long>(song.durationMs)));
     auto matches=lyricSearch.value("candidates",json::array());
      for(auto& item:matches){Candidate c=song;c.remoteId=std::to_string(integer_value(item,"id"));c.mid=string_value(item,"accesskey");c.title=html_entities(string_value(item,"song",song.title));c.artist=html_entities(string_value(item,"singer",song.artist));auto duration=number_value(item,"duration");if(duration>0)c.durationMs=duration<1000?duration*1000.:duration;c.id=source+":"+c.remoteId+":"+song.remoteId;score(c,track,priority);if(c.eligible)result.items.push_back(std::move(c));}
    }catch(const std::exception&){/* One missing lyric result must not hide other sources. */}
   }
  }else if(source=="lrclib") {
   auto j=request_json("https://lrclib.net/api/search?q="+escape(query));
   if(j.is_array())for(auto& s:j){if(result.items.size()>=8)break;Candidate c;c.source=source;c.remoteId=std::to_string(s.at("id").get<long long>());c.id=source+":"+c.remoteId;c.title=s.value("trackName",std::string{});c.artist=s.value("artistName",std::string{});c.album=s.value("albumName",std::string{});c.durationMs=s.value("duration",0.)*1000.;c.raw=s.value("syncedLyrics",json{}).is_string()?s["syncedLyrics"].get<std::string>():std::string{};if(c.raw.empty()&&s.value("plainLyrics",json{}).is_string())c.raw=s["plainLyrics"].get<std::string>();if(c.raw.empty())continue;score(c,track,priority);result.items.push_back(std::move(c));}
  }
  std::stable_sort(result.items.begin(),result.items.end(),[](auto&a,auto&b){return a.score>b.score;});
  if(source=="kugou"&&result.items.empty()&&result.error.empty())result.error="酷狗未找到匹配的 KRC 歌词";
  // Fetch the best eligible result. Other candidates remain selectable on demand.
  if(fetchLyrics)for(auto& c:result.items)if(c.eligible){try{fetch(c);score(c,track,priority);break;}catch(const std::exception& e){result.error=e.what();c.eligible=false;}}
 }catch(const std::exception& e){result.error=e.what();}
 return result;
}
std::filesystem::path media_path(const Track& t) {
 auto path=t.path;
 if(path.starts_with("file://")){
  path=path.substr(7);
  if(path.size()>2&&path[0]=='/'&&path[2]==':')path.erase(0,1);
  if(path.size()>1&&path[1]!=':'&&path[0]!='/')path="//"+path;
  std::string decoded;for(std::size_t i=0;i<path.size();++i){if(path[i]=='%'&&i+2<path.size()&&isxdigit(static_cast<unsigned char>(path[i+1]))&&isxdigit(static_cast<unsigned char>(path[i+2]))){auto value=[](char c){return c<='9'?c-'0':(c>='a'?c-'a'+10:c-'A'+10);};decoded+=static_cast<char>((value(path[i+1])<<4)|value(path[i+2]));i+=2;}else decoded+=path[i];}path=std::move(decoded);
 }
 if(path.find("://")!=std::string::npos)return {};
 return std::filesystem::path(wide(path));
}
bool existing_nonempty_file(const std::filesystem::path& path,std::uintmax_t maximum=8*1024*1024){
 std::error_code ec;auto size=std::filesystem::file_size(path,ec);return !ec&&size>0&&size<=maximum;
}
bool local_lyrics_exist(const Track& track){
 if(track.hasLyrics||!track.embedded.empty())return true;auto path=media_path(track);if(path.empty()||!path.has_filename())return false;if(track.subsong){auto ext=path.extension();path.replace_extension();path+=L".track-"+std::to_wstring(track.subsong);path+=ext;}
 auto title=track.artist+" - "+track.title;for(char& ch:title)if(ch=='/'||ch=='\\'||ch==':'||ch=='*'||ch=='?'||ch=='\"'||ch=='<'||ch=='>'||ch=='|')ch='_';
 for(auto ext:{L".yrc",L".qrc",L".krc",L".lrc",L".txt"}){auto sidecar=path;sidecar.replace_extension(ext);if(existing_nonempty_file(sidecar))return true;sidecar=path.parent_path()/(wide(title)+ext);if(existing_nonempty_file(sidecar))return true;}
 return false;
}
bool local_cover_exists(const Track& track){
 if(track.hasCover)return true;auto path=media_path(track);if(path.empty()||!path.has_filename())return false;
 constexpr std::uintmax_t maxImageBytes=16*1024*1024;
 const auto base=path.stem().wstring();const std::array<std::wstring,5> stems={base,L"cover",L"folder",L"front",L"album"};
 const std::array<std::wstring,4> extensions={L".jpg",L".jpeg",L".png",L".webp"};
 for(const auto& stem:stems)for(const auto& extension:extensions)if(existing_nonempty_file(path.parent_path()/(stem+extension),maxImageBytes))return true;
 return false;
}
json lyric_message(const Track& t,const Candidate& c,int offset) {
 return {{"type","lyrics"},{"trackId",t.id},{"source",c.source},{"raw",c.raw},{"translation",c.translation},{"romaji",c.romaji},{"offsetMs",offset},{"candidate",summary(c)}};
}
}
struct Service::Impl {
 std::filesystem::path root;SettingsStore settings;
 mutable std::mutex mutex;std::condition_variable cv;std::deque<std::function<void()>> tasks;
 bool stopping=false;std::vector<std::thread> workers;
 std::uint64_t serial=0;std::map<std::string,std::uint64_t> generation;
 std::map<std::string,json> current;
 std::map<std::string,std::vector<Candidate>> candidates;
 std::map<std::string,int> offsets;
 std::map<std::string,std::chrono::steady_clock::time_point> metadataLastRequest;
 std::set<std::string> metadataInFlight;
 std::map<std::string,json> metadataPending;
 std::map<std::string,Track> metadataTracks;
 std::mutex metadataRateMutex;
 std::chrono::steady_clock::time_point nextMetadataRequest{};
 explicit Impl(std::filesystem::path profile):root(std::move(profile)/L"neo_eslyric"),settings(root){
  std::filesystem::create_directories(root/L"cache");
  auto path=root/L"offsets.json";
  if(std::filesystem::exists(path)){auto j=json::parse(read_text(path));if(j.is_object())for(auto i=j.begin();i!=j.end();++i)if(i.value().is_number_integer())offsets[i.key()]=i.value().get<int>();}
  for(int i=0;i<2;++i)workers.emplace_back([this]{for(;;){std::function<void()> f;{std::unique_lock lock(mutex);cv.wait(lock,[this]{return stopping||!tasks.empty();});if(stopping&&tasks.empty())return;f=std::move(tasks.front());tasks.pop_front();}try{f();}catch(...){/* Jobs report errors through their own callback. */}}});
 }
 ~Impl(){{std::lock_guard lock(mutex);stopping=true;tasks.clear();}cv.notify_all();for(auto& w:workers)if(w.joinable())w.join();}
 void enqueue(std::function<void()> fn){{std::lock_guard lock(mutex);if(stopping)return;if(tasks.size()>=64)tasks.pop_front();tasks.push_back(std::move(fn));}cv.notify_one();}
 std::uint64_t begin(const std::string& id){std::lock_guard lock(mutex);auto token=++serial;generation[id]=token;while(generation.size()>64){auto i=generation.begin();if(i->first==id)++i;generation.erase(i);}return token;}
 bool active(const std::string& id,std::uint64_t token){std::lock_guard lock(mutex);auto i=generation.find(id);return !stopping&&i!=generation.end()&&i->second==token;}
 int offset(const std::string& id){std::lock_guard lock(mutex);auto i=offsets.find(id);return i==offsets.end()?0:i->second;}
 std::filesystem::path cache_path(const std::string& id){return root/L"cache"/(Service::fingerprint(id)+".json");}
 bool store(const std::string& id,json& message,std::uint64_t token){std::lock_guard lock(mutex);if(stopping||generation.find(id)==generation.end()||generation.at(id)!=token)return false;if(offsets.contains(id)){message["offsetMs"]=offsets[id];if(message.contains("document"))message["document"]["offsetMs"]=message["document"].value("baseOffsetMs",0)+offsets[id];}current[id]=message;while(current.size()>64){auto i=current.begin();if(i->first==id)++i;current.erase(i);}atomic_write(cache_path(id),message.dump());return true;}
 void publish(const Track& track,json message,const Callback& callback,std::uint64_t token){if(store(track.id,message,token))callback(std::move(message));}
 void online(const Track& track,const std::string& query,const Callback& callback,bool automatic,std::uint64_t token){
  auto config=settings.get();auto enabled=config.value("sources",json::object());auto order=config.value("sourcePriority",json::array({"netease","qqmusic","kugou","lrclib"}));
  std::vector<std::future<SearchResult>> jobs;std::set<std::string> launched;
  int priority=3;
  for(auto& s:order){if(!s.is_string())continue;auto source=s.get<std::string>();if(source!="netease"&&source!="qqmusic"&&source!="kugou"&&source!="lrclib")continue;if(!launched.insert(source).second||!enabled.value(source,true))continue;jobs.push_back(std::async(std::launch::async,provider,source,track,query,priority--,true));}
  std::vector<Candidate> all;json statuses=json::array();
  for(auto& job:jobs){auto r=job.get();statuses.push_back({{"source",r.source},{"ok",r.error.empty()},{"count",r.items.size()},{"error",r.error}});for(auto& c:r.items)all.push_back(std::move(c));}
  std::stable_sort(all.begin(),all.end(),[](auto&a,auto&b){return a.score>b.score;});
  json items=json::array();for(auto& c:all)items.push_back(summary(c));
  {std::lock_guard lock(mutex);if(stopping||generation.find(track.id)==generation.end()||generation.at(track.id)!=token)return;candidates[track.id]=all;while(candidates.size()>64){auto i=candidates.begin();if(i->first==track.id)++i;candidates.erase(i);}}
  callback({{"type","provider_status"},{"trackId",track.id},{"items",statuses}});
  callback({{"type","candidates"},{"trackId",track.id},{"items",items}});
  if(automatic){auto best=std::find_if(all.begin(),all.end(),[](auto& c){return c.eligible&&!c.raw.empty();});
   if(best!=all.end())publish(track,lyric_message(track,*best,offset(track.id)),callback,token);
   else {callback({{"type","lyrics"},{"trackId",track.id},{"source","cache"},{"raw",""},{"offsetMs",offset(track.id)}});callback({{"type","notice"},{"trackId",track.id},{"message",all.empty()?"未找到歌词，可从右键菜单手动搜索":"找到候选歌词，请手动确认曲目匹配"}});}
  }
 }
};
Service::Service(const std::filesystem::path& profile):impl_(std::make_unique<Impl>(profile)){}
Service::~Service()=default;
std::string Service::fingerprint(const std::string& key){
 BCRYPT_ALG_HANDLE alg=nullptr;BCRYPT_HASH_HANDLE hash=nullptr;
 if(BCryptOpenAlgorithmProvider(&alg,BCRYPT_SHA256_ALGORITHM,nullptr,0)<0)throw std::runtime_error("SHA-256 不可用");
 DWORD bytes=0,objectLength=0;BCryptGetProperty(alg,BCRYPT_OBJECT_LENGTH,reinterpret_cast<PUCHAR>(&objectLength),sizeof(objectLength),&bytes,0);
 std::vector<unsigned char> object(objectLength);unsigned char digest[32]{};
 auto status=BCryptCreateHash(alg,&hash,object.data(),objectLength,nullptr,0,0);
 if(status>=0)status=BCryptHashData(hash,reinterpret_cast<PUCHAR>(const_cast<char*>(key.data())),static_cast<ULONG>(key.size()),0);
 if(status>=0)status=BCryptFinishHash(hash,digest,sizeof(digest),0);
 if(hash)BCryptDestroyHash(hash);BCryptCloseAlgorithmProvider(alg,0);
 if(status<0)throw std::runtime_error("SHA-256 计算失败");
 std::ostringstream out;for(unsigned char ch:digest)out<<std::hex<<std::setw(2)<<std::setfill('0')<<static_cast<int>(ch);return out.str();
}
void Service::load(Track t,Callback callback){
 auto* p=impl_.get();auto token=p->begin(t.id);p->enqueue([p,token,t=std::move(t),callback=std::move(callback)]{
  if(!p->active(t.id,token))return;
  try{
   int offset=p->offset(t.id);Candidate c;c.id="local:"+t.id;
   auto try_load_cache=[&](bool requireManual)->bool{
    auto cache=p->cache_path(t.id);
    if(!std::filesystem::exists(cache))return false;
    try{
     auto msg=json::parse(read_text(cache));
     if(msg.is_object()&&msg.value("trackId",std::string{})==t.id&&(!msg.value("raw",std::string{}).empty()||msg.contains("document"))&&(!requireManual||msg.value("manualSelection",false))){
      msg["type"]="lyrics";
      if(!msg.contains("originalSource")&&msg.value("source",std::string{})!="cache")msg["originalSource"]=msg.value("source",std::string{});
      msg["source"]="cache";
      if(msg.contains("document")&&msg["document"].is_object())msg["document"]["source"]="cache";
      msg["offsetMs"]=offset;
      if(p->store(t.id,msg,token))callback(std::move(msg));
      return true;
     }
    }catch(const std::exception& e){
     if(!requireManual&&p->active(t.id,token))callback({{"type","notice"},{"trackId",t.id},{"message",std::string("缓存读取失败，继续搜索：")+e.what()}});
    }
    return false;
   };
   if(try_load_cache(true))return;
   if(!t.embedded.empty()){c.source="embedded";c.raw=t.embedded;p->publish(t,lyric_message(t,c,offset),callback,token);return;}
   auto path=media_path(t);
   if(t.subsong){auto ext=path.extension();path.replace_extension();path+=L".track-"+std::to_wstring(t.subsong);path+=ext;}
   if(!path.empty()&&path.has_filename()){
    std::vector<std::filesystem::path> names;
    auto title=t.artist+" - "+t.title;for(char& ch:title)if(ch=='/'||ch=='\\'||ch==':'||ch=='*'||ch=='?'||ch=='\"'||ch=='<'||ch=='>'||ch=='|')ch='_';
    for(auto ext:{L".yrc",L".qrc",L".krc",L".lrc",L".txt"}){auto lyric=path;lyric.replace_extension(ext);names.push_back(lyric);names.push_back(path.parent_path()/(wide(title)+ext));}
    for(auto& name:names){std::error_code ec;if(!std::filesystem::is_regular_file(name,ec))continue;try{auto raw=read_local_lyric(name);if(raw.empty())continue;c.source="local_file";c.raw=std::move(raw);auto msg=lyric_message(t,c,offset);msg["localPath"]=utf8(name.wstring());p->publish(t,std::move(msg),callback,token);return;}catch(const std::exception& e){if(p->active(t.id,token))callback({{"type","notice"},{"trackId",t.id},{"message",std::string("本地歌词读取失败，继续查找：")+e.what()}});}}
   }
   if(try_load_cache(false))return;
   p->online(t,t.title+" "+t.artist,callback,true,token);
  }catch(const std::exception& e){callback({{"type","notice"},{"trackId",t.id},{"message",std::string("加载歌词失败：")+e.what()}});}
 });
}
void Service::inspect_missing_metadata(Track t,Callback callback,bool manual,bool libraryScan){
 auto* p=impl_.get();
 p->enqueue([p,t=std::move(t),callback=std::move(callback),manual,libraryScan]() mutable {
  bool claimed=false;
  auto finish=[&](){if(claimed){std::lock_guard lock(p->mutex);p->metadataInFlight.erase(t.id);}};
  try{
   if(t.id.empty()){callback({{"type","metadata_candidates"},{"status","no_candidates"},{"items",json::array()},{"missingFields",json::array()},{"message","曲目标识无效"}});return;}
   const auto config=p->settings.get();
   if(!manual&&!config.value("autoCompleteMissingInfo",true)){
    callback({{"type","metadata_candidates"},{"trackId",t.id},{"status","disabled"},{"items",json::array()},{"missingFields",json::array()}});return;
   }
   t.hasLyrics=local_lyrics_exist(t);
   t.hasCover=local_cover_exists(t);


   MetadataInput input{t.title,t.artist,t.album,t.hasCover,t.hasLyrics,t.durationMs};
   auto missing=missing_metadata_fields(input);
   const auto allowMissing=[&](const std::string& field){
    if(field=="artist")return config.value("autoCompleteArtist",true);
    if(field=="album")return config.value("autoCompleteAlbum",true);
    if(field=="cover")return config.value("autoCompleteCover",true);
    if(field=="lyrics")return config.value("autoCompleteLyrics",true);
    return false;
   };
   missing.erase(std::remove_if(missing.begin(),missing.end(),[&](const auto& field){return !allowMissing(field);}),missing.end());
   json missingJson=json::array();for(const auto& field:missing)missingJson.push_back(field);
   if(missing.empty()){
    callback({{"type","metadata_candidates"},{"trackId",t.id},{"status","complete"},{"items",json::array()},{"missingFields",json::array()},{"providers",json::array()},{"providerQueriesLaunched",0},{"networkRequests",0}});return;
   }
   if(!manual){
    const auto now=std::chrono::steady_clock::now();
    std::string skip;
    {
     std::lock_guard lock(p->mutex);
     auto previous=p->metadataLastRequest.find(t.id);
     if(previous!=p->metadataLastRequest.end()&&now-previous->second<std::chrono::minutes(10))skip="近期已检查过这首歌，已跳过重复请求";
     else if(!p->metadataInFlight.insert(t.id).second)skip="这首歌的信息正在后台检查";
     else{p->metadataLastRequest[t.id]=now;while(p->metadataLastRequest.size()>256)p->metadataLastRequest.erase(p->metadataLastRequest.begin());claimed=true;}
    }
    if(!skip.empty()){callback({{"type","metadata_candidates"},{"trackId",t.id},{"status","no_candidates"},{"items",json::array()},{"missingFields",missingJson},{"message",skip}});return;}
   }
   if(!manual){
    std::unique_lock rate(p->metadataRateMutex);
    auto now=std::chrono::steady_clock::now();if(p->nextMetadataRequest>now)std::this_thread::sleep_until(p->nextMetadataRequest);
    p->nextMetadataRequest=std::chrono::steady_clock::now()+std::chrono::milliseconds(libraryScan?1400:450);
   }
   auto query=t.title;if(!t.artist.empty())query+=" "+t.artist;if(!t.album.empty())query+=" "+t.album;
   const auto enabled=config.value("sources",json::object());const auto order=config.value("sourcePriority",json::array({"netease","qqmusic","kugou","lrclib"}));
   const bool lookupLyrics=allowMissing("lyrics")&&!input.hasLyrics;
   std::vector<std::future<SearchResult>> jobs;std::set<std::string> launched;int priority=3;
   for(const auto& item:order){
    if(!item.is_string())continue;const auto source=item.get<std::string>();
    if(source!="netease"&&source!="qqmusic"&&source!="kugou"&&source!="lrclib")continue;
    if(!launched.insert(source).second||!enabled.value(source,true))continue;
    if(source=="lrclib"&&!lookupLyrics)continue;
    jobs.push_back(std::async(std::launch::async,provider,source,t,query,priority--,lookupLyrics));
   }
   std::vector<Candidate> all;json statuses=json::array();
   for(auto& job:jobs){auto result=job.get();statuses.push_back({{"source",result.source},{"ok",result.error.empty()},{"count",result.items.size()},{"error",result.error}});for(auto& c:result.items)all.push_back(std::move(c));}
   std::stable_sort(all.begin(),all.end(),[](const auto& a,const auto& b){return a.score>b.score;});
   json items=json::array();
   for(auto& candidate:all){
    MetadataCandidate candidateInput{candidate.title,candidate.artist,candidate.album,candidate.coverUrl,candidate.durationMs,!candidate.raw.empty()};
    auto match=evaluate_metadata_match(input,candidateInput);
    if(!metadata_candidate_visible(candidateInput,match))continue;
    match.missingFields.erase(std::remove_if(match.missingFields.begin(),match.missingFields.end(),[&](const auto& field){return !allowMissing(field);}),match.missingFields.end());
    json patch=json::object();
    if(allowMissing("artist")&&match.patchPreview.artist)patch["artist"]=*match.patchPreview.artist;
    if(allowMissing("album")&&match.patchPreview.album)patch["album"]=*match.patchPreview.album;
    if(allowMissing("cover")&&match.patchPreview.coverUrl)patch["coverUrl"]=*match.patchPreview.coverUrl;
    if(allowMissing("lyrics")&&match.patchPreview.hasLyrics&&*match.patchPreview.hasLyrics&&!candidate.raw.empty())patch["lyrics"]="候选歌词可用";
    if(patch.empty())continue;
    const bool queue=match.autoQueue&&!patch.empty()&&config.value("autoCompleteMissingInfo",true);
    auto summaryValue=summary(candidate);summaryValue["score"]=match.score;summaryValue["confidence"]=match.band;
    summaryValue["autoQueue"]=queue;summaryValue["requiresConfirmation"]=!queue;
    json patchFields=json::array();
    if(patch.contains("artist"))patchFields.push_back("artist");
    if(patch.contains("album"))patchFields.push_back("album");
    if(patch.contains("coverUrl"))patchFields.push_back("cover");
    if(patch.contains("lyrics"))patchFields.push_back("lyrics");
    summaryValue["missingFields"]=std::move(patchFields);summaryValue["unfilledFields"]=match.missingFields;summaryValue["patchPreview"]=std::move(patch);
    summaryValue["lyricAvailable"]=!candidate.raw.empty();summaryValue["trackId"]=t.id;
    if(queue){std::lock_guard lock(p->mutex);p->metadataPending[candidate.id]=summaryValue;while(p->metadataPending.size()>128)p->metadataPending.erase(p->metadataPending.begin());}
    items.push_back(std::move(summaryValue));
   }
   std::stable_sort(items.begin(),items.end(),[](const json& left,const json& right){return left.value("score",0)>right.value("score",0);});
   if(items.size()>16)items.erase(items.begin()+16,items.end());
   {std::lock_guard lock(p->mutex);p->candidates[t.id]=all;p->metadataTracks[t.id]=t;while(p->metadataTracks.size()>128)p->metadataTracks.erase(p->metadataTracks.begin());while(p->candidates.size()>64){auto i=p->candidates.begin();if(i->first==t.id)++i;p->candidates.erase(i);}}
   callback({{"type","metadata_candidates"},{"trackId",t.id},{"status",items.empty()?"no_candidates":"ready"},{"missingFields",missingJson},{"items",std::move(items)},{"providers",std::move(statuses)},{"providerQueriesLaunched",jobs.size()},{"libraryScan",libraryScan}});
  }catch(const std::exception& e){
   callback({{"type","metadata_candidates"},{"trackId",t.id},{"status","no_candidates"},{"items",json::array()},{"message",std::string("在线匹配暂不可用：")+e.what()}});
  }
  finish();
 });
}
void Service::search(Track t,std::string query,Callback callback){auto* p=impl_.get();auto token=p->begin(t.id);p->enqueue([p,token,t=std::move(t),query=std::move(query),callback=std::move(callback)]{if(!p->active(t.id,token))return;try{p->online(t,query.empty()?t.title+" "+t.artist:query,callback,false,token);}catch(const std::exception& e){callback({{"type","notice"},{"trackId",t.id},{"message",std::string("搜索失败：")+e.what()}});}});}
void Service::select(Track t,std::string id,Callback callback){auto* p=impl_.get();auto token=p->begin(t.id);p->enqueue([p,token,t=std::move(t),id=std::move(id),callback=std::move(callback)]{if(!p->active(t.id,token))return;try{Candidate c;bool found=false;{std::lock_guard lock(p->mutex);for(auto& item:p->candidates[t.id])if(item.id==id){c=item;found=true;break;}}if(!found)throw std::runtime_error("候选已失效，请重新搜索");fetch(c);auto msg=lyric_message(t,c,p->offset(t.id));msg["manualSelection"]=true;p->publish(t,std::move(msg),callback,token);}catch(const std::exception& e){callback({{"type","notice"},{"trackId",t.id},{"message",std::string("选择歌词失败：")+e.what()}});}});}
void Service::set_offset(const Track& t,int offset){
 if(offset < -3600000 || offset > 3600000)throw std::runtime_error("偏移超出范围");
 std::lock_guard lock(impl_->mutex);impl_->offsets[t.id]=offset;atomic_write(impl_->root/L"offsets.json",json(impl_->offsets).dump());
 auto found=impl_->current.find(t.id);if(found!=impl_->current.end()){found->second["offsetMs"]=offset;if(found->second.contains("document"))found->second["document"]["offsetMs"]=found->second["document"].value("baseOffsetMs",0)+offset;atomic_write(impl_->cache_path(t.id),found->second.dump());}
}
void Service::update_document(const Track& t,const json& d){cache_document(t.id,d);}
void Service::cache_document(const std::string& id,const json& d){
 if(!d.is_object()||!d.contains("lines")||!d["lines"].is_array()||d.dump().size()>maxResponse)throw std::runtime_error("歌词 IR 无效");
 std::lock_guard lock(impl_->mutex);auto i=impl_->current.find(id);if(i==impl_->current.end())return;i->second["document"]=d;
 if(impl_->offsets.contains(id))i->second["document"]["offsetMs"]=i->second["document"].value("baseOffsetMs",0)+impl_->offsets[id];atomic_write(impl_->cache_path(id),i->second.dump());
}
json Service::current(const Track& t)const{std::lock_guard lock(impl_->mutex);auto i=impl_->current.find(t.id);return i==impl_->current.end()?json::object():i->second;}
json Service::pending_metadata()const{std::lock_guard lock(impl_->mutex);json result=json::array();for(const auto& [id,item]:impl_->metadataPending)result.push_back(item);return result;}
Track Service::metadata_track(const std::string& id)const{std::lock_guard lock(impl_->mutex);auto i=impl_->metadataTracks.find(id);return i==impl_->metadataTracks.end()?Track{}:i->second;}
json Service::metadata_candidate(const Track& t,const std::string& candidateId,const json& fields)const{
 Candidate found;bool exists=false;
 {std::lock_guard lock(impl_->mutex);auto tracks=impl_->candidates.find(t.id);
  if(tracks!=impl_->candidates.end())for(const auto& candidate:tracks->second)if(candidate.id==candidateId){found=candidate;exists=true;break;}}
 if(!exists)return json::object();
 const auto selected=[&](const char* field){return std::find(fields.begin(),fields.end(),json(field))!=fields.end();};
 if(selected("lyrics")&&found.raw.empty())try{fetch(found);}catch(const std::exception& e){found.warning=e.what();}
 if(selected("cover")&&found.coverBytes.empty()&&!found.coverUrl.empty())try{found.coverBytes=request(found.coverUrl.starts_with("http://")?"https://"+found.coverUrl.substr(7):found.coverUrl);}catch(const std::exception& e){found.warning=e.what();}
 auto value=summary(found);value["raw"]=found.raw;value["translation"]=found.translation;value["romaji"]=found.romaji;
 if(!found.warning.empty())value["warning"]=found.warning;
 value["coverBytes"]=json::binary(std::vector<uint8_t>(found.coverBytes.begin(),found.coverBytes.end()));
 value["lyricAvailable"]=!found.raw.empty();return value;
}
void Service::seed_metadata_test_candidate(const Track& t,const json& value){
 Candidate c;c.id=value.at("id").get<std::string>();c.source="portable_fixture";c.title=value.value("title",std::string{});
 c.artist=value.value("artist",std::string{});c.album=value.value("album",std::string{});c.raw=value.value("raw",std::string{});c.durationMs=value.value("durationMs",0.);
 c.coverUrl=value.value("coverPath",std::string{});
 if(!c.coverUrl.empty()){std::ifstream f(std::filesystem::path(wide(c.coverUrl)),std::ios::binary);c.coverBytes.assign(std::istreambuf_iterator<char>(f),{});if(c.coverBytes.size()>8*1024*1024)throw std::runtime_error("测试封面过大");}
 std::lock_guard lock(impl_->mutex);impl_->candidates[t.id]={std::move(c)};impl_->metadataTracks[t.id]=t;
}
std::string Service::save_local(const Track& t){
 auto msg=current(t);auto raw=msg.value("raw",std::string{});if(raw.empty())throw std::runtime_error("没有可保存的歌词");
 auto audio=media_path(t);if(audio.empty()||!audio.has_filename())throw std::runtime_error("仅支持保存到本地音频目录");
 auto path=audio;if(t.subsong){auto ext=path.extension();path.replace_extension();path+=L".track-"+std::to_wstring(t.subsong);path+=ext;}
 Candidate formatProbe;formatProbe.source=msg.value("source",std::string{});formatProbe.raw=raw;auto format=candidate_format(formatProbe);
 auto ext=format=="krc"?L".krc":format=="qrc"?L".qrc":format=="yrc"?L".yrc":L".lrc";path.replace_extension(ext);
 if(std::filesystem::exists(path))throw std::runtime_error("同名歌词已存在，已保留原文件");
 const auto operation="local-"+std::to_string(GetTickCount64())+"-"+fingerprint(t.id+std::to_string(GetTickCount64())).substr(0,12);
 auto snapshot=impl_->root/L"tag_backups"/(operation+".json");
 json backup={{"schemaVersion",1},{"operationId",operation},{"trackId",t.id},{"path",utf8(audio.wstring())},{"subsong",t.subsong},{"mode","sidecar"},{"status","prepared"},
  {"originalTags",{{"ARTIST",json::array({t.artist})},{"ALBUM",json::array({t.album})},{"LYRICS",json::array({t.embedded})}}},{"originalCoverHex",""},{"writes",json::object()},
  {"files",json::array({{{"path",utf8(path.wstring())},{"existed",false},{"beforeHex",""},{"afterSha256",fingerprint(raw)},{"applied",false}}})},{"fields",json::array({"lyrics"})}};
  auto saveBackup=[&](){auto serialized=backup.dump(2);validate_metadata_backup_size(serialized.size());atomic_write(snapshot,serialized);};
  saveBackup();
 HANDLE file=CreateFileW(path.c_str(),GENERIC_WRITE,FILE_SHARE_READ,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
 if(file==INVALID_HANDLE_VALUE)throw std::runtime_error(GetLastError()==ERROR_FILE_EXISTS?"同名歌词已存在，已保留原文件":"无法在音频目录创建歌词");
 DWORD count=0;BOOL ok=WriteFile(file,raw.data(),static_cast<DWORD>(raw.size()),&count,nullptr);BOOL flushed=FlushFileBuffers(file);CloseHandle(file);
 if(!ok||!flushed||count!=raw.size()){DeleteFileW(path.c_str());throw std::runtime_error("保存歌词不完整");}
  backup["files"][0]["applied"]=true;backup["status"]="written";saveBackup();atomic_write(snapshot.parent_path()/"latest.json",json({{"snapshot",snapshot.filename().string()}}).dump());
 return utf8(path.wstring());
}
json Service::settings()const{return impl_->settings.get();}
void Service::settings(const json& j){impl_->settings.set(j);}
json Service::overrides()const{return impl_->settings.overrides();}
std::filesystem::path Service::root()const{return impl_->root;}
}
