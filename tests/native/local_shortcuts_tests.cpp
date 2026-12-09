#include "local_shortcuts.h"
#include <iostream>
#include <stdexcept>
using namespace neo;
namespace { int checks=0; void require(bool ok,const char* text){++checks;if(!ok)throw std::runtime_error(text);} }
int main(){try{
 const LPARAM firstDown=1|(LPARAM(30)<<16);
 const LPARAM repeat=firstDown|(LPARAM(1)<<30);
 require(classify_local_shortcut(VK_OEM_1,firstDown,false,false,false,false,true)==LocalShortcutAction::toggle_desktop,"VK_OEM_1 toggles desktop lyrics");
 require(classify_local_shortcut(VK_OEM_7,firstDown,false,false,false,false,true)==LocalShortcutAction::toggle_fullscreen,"VK_OEM_7 toggles fullscreen lyrics");
 require(classify_webview_local_shortcut(true,VK_OEM_1,firstDown,false,false,false,false,true)==LocalShortcutAction::toggle_desktop,"WebView VK_OEM_1 keydown routes by virtual key");
 require(classify_webview_local_shortcut(true,VK_OEM_7,firstDown,false,false,false,false,true)==LocalShortcutAction::toggle_fullscreen,"WebView VK_OEM_7 keydown routes by virtual key");
 require(classify_webview_local_shortcut(false,VK_OEM_1,firstDown,false,false,false,false,true)==LocalShortcutAction::none,"WebView VK_OEM_1 keyup is not routed");
 require(classify_webview_local_shortcut(false,VK_OEM_7,firstDown,false,false,false,false,true)==LocalShortcutAction::none,"WebView VK_OEM_7 keyup is not routed");
 require(classify_webview_local_shortcut(true,VK_OEM_7,firstDown,false,false,false,true,true)==LocalShortcutAction::none,"WebView text input protects both OEM shortcuts");
 require(classify_webview_local_shortcut(true,VK_OEM_7,repeat,false,false,false,false,true)==LocalShortcutAction::none,"WebView key repeat does not toggle fullscreen again");
 require(classify_local_shortcut(VK_OEM_1,firstDown,true,false,false,false,true)==LocalShortcutAction::none,"Ctrl prevents local shortcut");
 require(classify_local_shortcut(VK_OEM_1,firstDown,false,true,false,false,true)==LocalShortcutAction::none,"Alt prevents local shortcut");
 require(classify_local_shortcut(VK_OEM_1,firstDown,false,false,true,false,true)==LocalShortcutAction::none,"Win prevents local shortcut");
 require(classify_local_shortcut(VK_OEM_1,firstDown,false,false,false,true,true)==LocalShortcutAction::none,"WebView text input focus prevents interception");
 require(classify_local_shortcut(VK_OEM_1,firstDown,false,false,false,false,false)==LocalShortcutAction::none,"background application never receives local shortcut");
 require(classify_local_shortcut(VK_OEM_1,repeat,false,false,false,false,true)==LocalShortcutAction::none,"key repeat does not toggle again");
 require(classify_local_shortcut(VK_OEM_7,repeat,false,false,false,false,true)==LocalShortcutAction::none,"fullscreen key repeat does not toggle again");
 require(classify_local_shortcut('A',firstDown,false,false,false,false,true)==LocalShortcutAction::none,"unrelated physical key is not intercepted");
 require(is_native_text_input_class(L"Edit"),"Edit class is protected");
 require(is_native_text_input_class(L"EDIT"),"native edit class matching is case insensitive");
 require(is_native_text_input_class(L"RichEdit50W"),"RichEdit class family is protected");
 require(is_native_text_input_class(L"ComboBox"),"ComboBox class is protected");
 require(is_native_text_input_class(L"ComboLBox"),"ComboBox dropdown list class is protected");
 require(!is_native_text_input_class(L"SysListView32"),"non-edit playlist controls remain eligible");
 std::cout<<"PASS physical-key classification and editable-focus protection: "<<checks<<" checks\n";return 0;
}catch(const std::exception& e){std::cerr<<"FAIL "<<e.what()<<'\n';return 1;}}
