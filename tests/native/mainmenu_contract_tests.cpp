#include "mainmenu_contract.h"
#include <iostream>
#include <stdexcept>
#include <string>

using namespace neo::mainmenu_contract;
namespace {
int checks=0;
void require(bool value,const char* message){++checks;if(!value)throw std::runtime_error(message);}
}

int main(){
 try{
  constexpr GUID expectedParent={0xc1bbef07,0x8cfb,0x49ee,{0x82,0x67,0xae,0xf6,0x61,0x1d,0x2b,0x90}};
  require(guid_equal(parentGuid,expectedParent),"existing parent GUID remains stable");
  constexpr GUID expected[]={{0x9b764ad1,0xd64b,0x411d,{0x9d,0x17,0x6a,0xdb,0xaa,0,0x2b,1}},
   {0x9b764ad1,0xd64b,0x411d,{0x9d,0x17,0x6a,0xdb,0xaa,0,0x2b,2}},
   {0x9b764ad1,0xd64b,0x411d,{0x9d,0x17,0x6a,0xdb,0xaa,0,0x2b,3}},
   {0x9b764ad1,0xd64b,0x411d,{0x9d,0x17,0x6a,0xdb,0xaa,0,0x2b,4}},
   {0x9b764ad1,0xd64b,0x411d,{0x9d,0x17,0x6a,0xdb,0xaa,0,0x2b,5}},
   {0x9b764ad1,0xd64b,0x411d,{0x9d,0x17,0x6a,0xdb,0xaa,0,0x2b,6}},
   {0x9b764ad1,0xd64b,0x411d,{0x9d,0x17,0x6a,0xdb,0xaa,0,0x2b,7}}};
  require(commandGuids.size()==7,"menu exposes seven fixed commands");
  require(command_guids_are_unique(),"command GUIDs are unique");
  for(std::size_t i=0;i<commandGuids.size();++i){
   require(guid_equal(commandGuids[i],expected[i]),"existing and added command GUID mapping remains stable");
   require(!guid_equal(commandGuids[i],parentGuid),"command GUID differs from parent GUID");
  }
  require(ensure_open_action(false)==EnsureOpenAction::open,"ensure-open on closed window requests open");
  require(ensure_open_action(true)==EnsureOpenAction::reaffirm,"ensure-open on open window reaffirms without closing");
  require(ensure_close_action(true)==EnsureCloseAction::close,"ensure-close on open window requests close");
  require(ensure_close_action(false)==EnsureCloseAction::noOp,"ensure-close on closed window is a no-op");
  require(checked_for_open_state(false)==false&&checked_for_open_state(true)==true,"checked state follows actual open state");
  require(owner_is_usable(false)==false&&owner_is_usable(true)==true,"missing owner is rejected safely");

  const auto patch=desktop_romaji_settings_patch();
  require(patch.is_object()&&patch.size()==1,"romaji command patches exactly one setting");
  require(patch.value("desktopReadingMode",std::string())=="romaji_all","desktop reading mode is set to all romaji");
  require(desktop_romaji_mode_needs_patch({}),"missing desktop mode is repaired");
  require(desktop_romaji_mode_needs_patch({{"desktopReadingMode",17}}),"malformed desktop mode is repaired safely");
  require(!desktop_romaji_mode_needs_patch({{"desktopReadingMode","romaji_all"}}),"already-correct desktop mode is left unchanged");
  nlohmann::json original={{"desktopReadingMode","off"},{"panelReadingMode","furigana_kanji"},
   {"fullscreenReadingMode","off"},{"floatingReadingMode","romaji_all"},{"romajiSource","source_romaji"},
   {"panelFontSize",27},{"unrelatedSetting",true}};
  auto changed=original;changed.merge_patch(patch);
  require(changed["desktopReadingMode"]=="romaji_all","desktop mode changes to requested value");
  for(const char* key:{"panelReadingMode","fullscreenReadingMode","floatingReadingMode","romajiSource","panelFontSize","unrelatedSetting"})
   require(changed[key]==original[key],"all non-desktop settings remain unchanged");
  std::cout<<"PASS fixed main-menu GUIDs, idempotent command policy, owner guard and settings patch: "<<checks<<" checks\n";
  return 0;
 }catch(const std::exception& e){std::cerr<<"FAIL "<<e.what()<<'\n';return 1;}
}
