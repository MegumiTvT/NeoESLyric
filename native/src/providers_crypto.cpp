#include "providers_crypto.h"
#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <string_view>
#include <vector>
extern "C" {
#include "providers_des.h"
}
#include <miniz_tinfl.h>
namespace neo {
namespace {
void reverse_words(unsigned char* bytes, std::size_t count) {
 for (std::size_t i = 0; i < count; i += 4) std::reverse(bytes + i, bytes + i + 4);
}
int hex_value(char ch) {
 if (ch >= '0' && ch <= '9') return ch - '0';
 if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
 if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
 throw std::runtime_error("QRC 十六进制内容无效");
}
void append_utf8(std::string& out, std::uint32_t codepoint) {
 if (codepoint <= 0x7f) out += static_cast<char>(codepoint);
 else if (codepoint <= 0x7ff) {
  out += static_cast<char>(0xc0 | (codepoint >> 6));
  out += static_cast<char>(0x80 | (codepoint & 0x3f));
 } else if (codepoint <= 0xffff) {
  out += static_cast<char>(0xe0 | (codepoint >> 12));
  out += static_cast<char>(0x80 | ((codepoint >> 6) & 0x3f));
  out += static_cast<char>(0x80 | (codepoint & 0x3f));
 } else {
  out += static_cast<char>(0xf0 | (codepoint >> 18));
  out += static_cast<char>(0x80 | ((codepoint >> 12) & 0x3f));
  out += static_cast<char>(0x80 | ((codepoint >> 6) & 0x3f));
  out += static_cast<char>(0x80 | (codepoint & 0x3f));
 }
}
bool decode_numeric_entity(std::string_view entity, std::uint32_t& value) {
 if (entity.size() < 2 || entity[0] != '#') return false;
 int base = 10;
 std::size_t pos = 1;
 if (pos < entity.size() && (entity[pos] == 'x' || entity[pos] == 'X')) { base = 16; ++pos; }
 if (pos == entity.size()) return false;
 std::uint64_t parsed = 0;
 for (; pos < entity.size(); ++pos) {
  const unsigned char ch = static_cast<unsigned char>(entity[pos]);
  int digit = -1;
  if (ch >= '0' && ch <= '9') digit = ch - '0';
  else if (base == 16 && ch >= 'a' && ch <= 'f') digit = ch - 'a' + 10;
  else if (base == 16 && ch >= 'A' && ch <= 'F') digit = ch - 'A' + 10;
  if (digit < 0 || digit >= base || parsed > (0x10ffffu - static_cast<unsigned>(digit)) / static_cast<unsigned>(base)) return false;
  parsed = parsed * static_cast<unsigned>(base) + static_cast<unsigned>(digit);
 }
 if (parsed == 0 || parsed > 0x10ffff || (parsed >= 0xd800 && parsed <= 0xdfff)) return false;
 value = static_cast<std::uint32_t>(parsed);
 return true;
}
std::string xml_unescape(std::string_view text) {
 std::string out;
 out.reserve(text.size());
 for (std::size_t i = 0; i < text.size();) {
  if (text[i] != '&') { out += text[i++]; continue; }
  const auto end = text.find(';', i + 1);
  if (end == std::string_view::npos || end - i > 16) { out += text[i++]; continue; }
  const auto entity = text.substr(i + 1, end - i - 1);
  if (entity == "amp") out += '&';
  else if (entity == "lt") out += '<';
  else if (entity == "gt") out += '>';
  else if (entity == "quot") out += '"';
  else if (entity == "apos") out += '\'';
  else {
   std::uint32_t codepoint = 0;
   if (!decode_numeric_entity(entity, codepoint)) { out.append(text.substr(i, end - i + 1)); i = end + 1; continue; }
   append_utf8(out, codepoint);
  }
  i = end + 1;
 }
 return out;
}
bool xml_name_char(unsigned char ch) {
 return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == ':' || ch == '-' || ch == '.';
}
}
std::string decode_qrc(const std::string& hex) {
 if (hex.empty()) return {};
 if (hex.size() % 16 || hex.size() > 16 * 1024 * 1024) throw std::runtime_error("QRC 加密长度无效");
 std::vector<unsigned char> bytes(hex.size() / 2);
 for (std::size_t i=0; i<bytes.size(); ++i) bytes[i] = static_cast<unsigned char>((hex_value(hex[i*2]) << 4) | hex_value(hex[i*2+1]));
 // This is a published format constant, not an account credential.
 std::array<unsigned char, 24> key{};
 const std::string formatKey = "!@#)(*$%123ZXC!@!@#)(NHL";
 std::copy(formatKey.begin(), formatKey.end(), key.begin());
 reverse_words(key.data(), key.size());
 unsigned char schedule[3][16][6]{};
 neo_qrc_three_des_key_setup(key.data(), schedule, DES_DECRYPT);
 reverse_words(bytes.data(), bytes.size());
 for (std::size_t i=0; i<bytes.size(); i+=8) neo_qrc_three_des_crypt(bytes.data()+i, bytes.data()+i, schedule);
 reverse_words(bytes.data(), bytes.size());
 std::vector<char> result(8 * 1024 * 1024);
 // QRC may zero-pad the decrypted zlib stream to a complete DES block.
 // Accept only up to seven trailing zero bytes; do not mask arbitrary corruption.
 for (std::size_t trim = 0; trim <= 7 && trim < bytes.size(); ++trim) {
  if (trim && bytes[bytes.size() - trim] != 0) break;
  const auto input_size = bytes.size() - trim;
  const auto size = tinfl_decompress_mem_to_mem(result.data(), result.size(), bytes.data(), input_size, TINFL_FLAG_PARSE_ZLIB_HEADER);
  if (size != TINFL_DECOMPRESS_MEM_TO_MEM_FAILED) return {result.data(), size};
 }
 throw std::runtime_error("QRC 解压失败");
}
std::string decode_krc(const std::string& binary) {
 constexpr std::size_t max_compressed = 16 * 1024 * 1024;
 constexpr std::size_t max_decompressed = 32 * 1024 * 1024;
 static constexpr std::array<unsigned char, 16> key{
  0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47,
  0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69
 };
 if (binary.size() < 5) throw std::runtime_error("KRC 文件截断：缺少 krc1 头或压缩数据");
 if (binary.size() > max_compressed) throw std::runtime_error("KRC 压缩数据超过限制");
 if (binary.compare(0, 4, "krc1") != 0) throw std::runtime_error("KRC 文件头魔数无效");
 std::vector<unsigned char> payload(binary.size() - 4);
 for (std::size_t i = 0; i < payload.size(); ++i)
  payload[i] = static_cast<unsigned char>(binary[i + 4]) ^ key[i % key.size()];
 std::vector<char> result(max_decompressed);
 const auto size = tinfl_decompress_mem_to_mem(result.data(), result.size(), payload.data(), payload.size(), TINFL_FLAG_PARSE_ZLIB_HEADER);
 if (size == TINFL_DECOMPRESS_MEM_TO_MEM_FAILED) throw std::runtime_error("KRC zlib 数据损坏或解压超过 32 MiB 限制");
 std::string text(result.data(), size);
 if (text.size() >= 3 && static_cast<unsigned char>(text[0]) == 0xef && static_cast<unsigned char>(text[1]) == 0xbb && static_cast<unsigned char>(text[2]) == 0xbf)
  text.erase(0, 3);
 return text;
}
std::string extract_qrc_lyric_content(const std::string& text) {
 constexpr std::string_view attribute = "LyricContent";
 std::size_t pos = 0;
 while ((pos = text.find(attribute, pos)) != std::string::npos) {
  const bool left_boundary = pos == 0 || !xml_name_char(static_cast<unsigned char>(text[pos - 1]));
  const auto after_name = pos + attribute.size();
  const bool right_boundary = after_name == text.size() || !xml_name_char(static_cast<unsigned char>(text[after_name]));
  if (!left_boundary || !right_boundary) { pos = after_name; continue; }
  auto equal = after_name;
  while (equal < text.size() && std::isspace(static_cast<unsigned char>(text[equal]))) ++equal;
  if (equal == text.size() || text[equal] != '=') { pos = after_name; continue; }
  ++equal;
  while (equal < text.size() && std::isspace(static_cast<unsigned char>(text[equal]))) ++equal;
  if (equal == text.size() || (text[equal] != '\'' && text[equal] != '"')) { pos = after_name; continue; }
  const char quote = text[equal++];
  const auto end = text.find(quote, equal);
  if (end == std::string::npos) throw std::runtime_error("QRC XML LyricContent 属性未闭合");
  return xml_unescape(std::string_view(text).substr(equal, end - equal));
 }
 return xml_unescape(text);
}
}
