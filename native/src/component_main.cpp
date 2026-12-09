#include "host.h"
#include <fstream>
#include <mutex>
#include <chrono>
DECLARE_COMPONENT_VERSION("NeoESLyric", "0.1.0", "全中文歌词 / 本地日语注音 / WebView2\n第一阶段 Default UI x64");
VALIDATE_COMPONENT_FILENAME("foo_neo_eslyric.dll");
namespace neo {
std::wstring wide(const std::string& s){if(s.empty())return {}; int n=MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,s.data(),(int)s.size(),nullptr,0); if(!n)throw std::runtime_error("无效 UTF-8");std::wstring v(n,0);MultiByteToWideChar(CP_UTF8,0,s.data(),(int)s.size(),v.data(),n);return v;}
std::string utf8(const std::wstring& s){if(s.empty())return {};int n=WideCharToMultiByte(CP_UTF8,0,s.data(),(int)s.size(),nullptr,0,nullptr,nullptr);std::string v(n,0);WideCharToMultiByte(CP_UTF8,0,s.data(),(int)s.size(),v.data(),n,nullptr,nullptr);return v;}
std::filesystem::path profile_path(){pfc::string8 path;filesystem::g_get_native_path(core_api::get_profile_path(),path);return std::filesystem::path(wide(path.c_str()));}
Service& service(){static Service v(profile_path());return v;}
void log_event(const json& j){static std::mutex m;std::lock_guard lock(m);try {auto event=j;event["monotonicMs"]=std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();std::filesystem::create_directories(service().root());std::ofstream f(service().root()/"diagnostics.jsonl",std::ios::app);f<<event.dump()<<'\n';}catch(...) {}}
}
