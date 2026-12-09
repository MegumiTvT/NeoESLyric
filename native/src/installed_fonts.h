#pragma once
#include <windows.h>
#include <set>
#include <string>
#include <vector>
namespace neo {
inline int CALLBACK collect_installed_font(const LOGFONTW* font,const TEXTMETRICW*,DWORD,LPARAM data){
 if(font->lfFaceName[0]&&font->lfFaceName[0]!=L'@')reinterpret_cast<std::set<std::wstring>*>(data)->insert(font->lfFaceName);return 1;
}
inline std::vector<std::wstring> enumerate_installed_fonts(){
 std::set<std::wstring> names;HDC dc=GetDC(nullptr);
 if(dc){LOGFONTW font{};font.lfCharSet=DEFAULT_CHARSET;EnumFontFamiliesExW(dc,&font,collect_installed_font,reinterpret_cast<LPARAM>(&names),0);ReleaseDC(nullptr,dc);}
 return {names.begin(),names.end()};
}
}
