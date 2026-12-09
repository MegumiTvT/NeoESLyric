#pragma once
#include <windows.h>
#include <string_view>

namespace neo {
enum class LocalShortcutAction { none, toggle_desktop, toggle_fullscreen };

constexpr bool key_is_repeated(LPARAM keyData) noexcept {
 return (static_cast<unsigned long long>(keyData)&(1ULL<<30))!=0;
}

constexpr LocalShortcutAction classify_local_shortcut(UINT virtualKey,LPARAM keyData,
 bool control,bool alt,bool windowsKey,bool textInputFocused,bool appForeground) noexcept {
 if(!appForeground||control||alt||windowsKey||textInputFocused||key_is_repeated(keyData))return LocalShortcutAction::none;
 if(virtualKey==VK_OEM_1)return LocalShortcutAction::toggle_desktop;
 if(virtualKey==VK_OEM_7)return LocalShortcutAction::toggle_fullscreen;
 return LocalShortcutAction::none;
}

constexpr LocalShortcutAction classify_webview_local_shortcut(bool keyDown,UINT virtualKey,LPARAM keyData,
 bool control,bool alt,bool windowsKey,bool textInputFocused,bool appForeground) noexcept {
 if(!keyDown)return LocalShortcutAction::none;
 return classify_local_shortcut(virtualKey,keyData,control,alt,windowsKey,textInputFocused,appForeground);
}

inline bool is_native_text_input_class(std::wstring_view name) noexcept {
 auto equals=[](std::wstring_view value,std::wstring_view expected){
  return value.size()==expected.size()&&CompareStringOrdinal(value.data(),(int)value.size(),expected.data(),(int)expected.size(),TRUE)==CSTR_EQUAL;
 };
 auto starts=[](std::wstring_view value,std::wstring_view prefix){
  return value.size()>=prefix.size()&&CompareStringOrdinal(value.data(),(int)prefix.size(),prefix.data(),(int)prefix.size(),TRUE)==CSTR_EQUAL;
 };
 return equals(name,L"Edit")||starts(name,L"RichEdit")||starts(name,L"ComboBox")||equals(name,L"ComboLBox");
}
}
