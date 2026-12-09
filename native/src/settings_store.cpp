#include "settings_store.h"
#include <windows.h>
#include <algorithm>
#include <fstream>
#include <stdexcept>
namespace neo {
std::string read_text(const std::filesystem::path& path, std::size_t maximum) {
 std::error_code ec;
 auto size = std::filesystem::file_size(path, ec);
 if (ec || size > maximum) throw std::runtime_error("文件不存在或超过大小限制");
 std::ifstream file(path, std::ios::binary);
 if (!file) throw std::runtime_error("无法读取文件");
 std::string text(static_cast<std::size_t>(size), '\0');
 file.read(text.data(), static_cast<std::streamsize>(size));
 if (static_cast<std::size_t>(file.gcount()) != size) throw std::runtime_error("文件读取不完整");
 if (text.size() >= 3 && text.compare(0, 3, "\xef\xbb\xbf") == 0) return text.substr(3);
 if (text.size() >= 2 && (((unsigned char)text[0] == 0xff && (unsigned char)text[1] == 0xfe) || ((unsigned char)text[0] == 0xfe && (unsigned char)text[1] == 0xff))) {
  if (text.size() % 2) throw std::runtime_error("UTF-16 文件长度无效");
  std::wstring wide;
  for (std::size_t i = 2; i + 1 < text.size(); i += 2) {
   auto a = static_cast<unsigned char>(text[i]), b = static_cast<unsigned char>(text[i+1]);
   wide.push_back(static_cast<wchar_t>((unsigned char)text[0] == 0xff ? a | (b << 8) : b | (a << 8)));
  }
  int bytes = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, wide.data(), static_cast<int>(wide.size()), nullptr, 0, nullptr, nullptr);
  if (bytes <= 0 && !wide.empty()) throw std::runtime_error("UTF-16 编码无效");
  std::string utf8(static_cast<std::size_t>(bytes), '\0');
  WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, wide.data(), static_cast<int>(wide.size()), utf8.data(), bytes, nullptr, nullptr);
  return utf8;
 }
 if (!text.empty() && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), static_cast<int>(text.size()), nullptr, 0) <= 0)
  throw std::runtime_error("歌词需要 UTF-8 或带 BOM 的 UTF-16 编码");
 return text;
}
void atomic_write(const std::filesystem::path& path, const std::string& value) {
 std::filesystem::create_directories(path.parent_path());
 auto temporary = path; temporary += L".tmp";
 { std::ofstream out(temporary, std::ios::binary | std::ios::trunc);
  if (!out) throw std::runtime_error("无法写入临时文件");
  out.write(value.data(), static_cast<std::streamsize>(value.size())); out.flush();
  if (!out) throw std::runtime_error("写入文件失败");
 }
 if (!MoveFileExW(temporary.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
  throw std::runtime_error("原子替换文件失败");
}
SettingsStore::SettingsStore(std::filesystem::path root) : root_(std::move(root)) {
 std::filesystem::create_directories(root_);
 auto path = root_ / L"settings.json";
 if (std::filesystem::exists(path)) {
  try {
  auto existing = json::parse(read_text(path, 2 * 1024 * 1024));
  if (!existing.is_object()) throw std::runtime_error("设置文件格式无效");
  value_ = std::move(existing);
  } catch(const std::exception& e) { loadError_=std::string("设置读取失败，已保留原文件：")+e.what(); }
 }
 if (!value_.contains("sources") || !value_["sources"].is_object()) value_["sources"] = {{"netease",true},{"qqmusic",true},{"kugou",true},{"lrclib",true}};
 else if (!value_["sources"].contains("kugou")) value_["sources"]["kugou"] = true;
 if (!value_.contains("sourcePriority") || !value_["sourcePriority"].is_array()) value_["sourcePriority"] = {"netease","qqmusic","kugou","lrclib"};
 else {
  auto& priority=value_["sourcePriority"];
  if(std::find(priority.begin(),priority.end(),json("kugou"))==priority.end())priority.push_back("kugou");
 }
 for(const auto* key:{"autoCompleteMissingInfo","autoCompleteArtist","autoCompleteAlbum","autoCompleteCover","autoCompleteLyrics"})
  if(!value_.contains(key)||!value_[key].is_boolean())value_[key]=true;
}
json SettingsStore::get() const { std::lock_guard lock(mutex_); auto result=value_;if(!loadError_.empty())result["_warning"]=loadError_;return result; }
void SettingsStore::set(const json& value) {
 if (!value.is_object() || value.dump().size() > 2 * 1024 * 1024) throw std::runtime_error("设置内容无效");
 std::lock_guard lock(mutex_);
 if(!loadError_.empty())throw std::runtime_error(loadError_);
 auto merged = value_; merged.merge_patch(value);
 if(!merged["sources"].is_object()||!merged["sourcePriority"].is_array())throw std::runtime_error("在线音源设置格式无效");
 for(const auto* key:{"netease","qqmusic","kugou","lrclib"})if(merged["sources"].contains(key)&&!merged["sources"][key].is_boolean())throw std::runtime_error("在线音源开关需要布尔值");
 for(const auto* key:{"autoCompleteMissingInfo","autoCompleteArtist","autoCompleteAlbum","autoCompleteCover","autoCompleteLyrics"})
  if(merged.contains(key)&&!merged[key].is_boolean())throw std::runtime_error("自动补全策略开关需要布尔值");
 atomic_write(root_ / L"settings.json", merged.dump(2)); value_ = std::move(merged);
}
json SettingsStore::overrides() const {
 auto path = root_ / L"pronunciation_overrides.json";
 if (!std::filesystem::exists(path)) return {{"global",json::object()},{"tracks",json::object()}};
 try {
 auto result = json::parse(read_text(path, 2 * 1024 * 1024));
 if (!result.is_object()) throw std::runtime_error("读音纠错词典格式无效");
 return result;
 }catch(const std::exception& e){return {{"global",json::object()},{"tracks",json::object()},{"_warning",std::string("纠错词典读取失败，已保留原文件：")+e.what()}};}
}
}
