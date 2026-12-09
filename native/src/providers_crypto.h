#pragma once
#include <string>
namespace neo {
// Decode QQ Music's 3DES/zlib QRC payload (hex encoded).
std::string decode_qrc(const std::string& hexadecimal);
// Decode a complete binary Kugou KRC file (krc1 header + XOR/zlib payload).
std::string decode_krc(const std::string& binary);
// Extract the LyricContent attribute from a QRC XML wrapper and XML-unescape it.
// Plain QRC text is accepted unchanged apart from XML entity decoding.
std::string extract_qrc_lyric_content(const std::string& text);
}
