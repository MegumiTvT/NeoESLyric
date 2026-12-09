#pragma once

#include <array>
#include <cstddef>
#include <nlohmann/json.hpp>
#include <windows.h>

namespace neo::mainmenu_contract {

inline constexpr GUID parentGuid = {0xc1bbef07, 0x8cfb, 0x49ee, {0x82, 0x67, 0xae, 0xf6, 0x61, 0x1d, 0x2b, 0x90}};
inline constexpr std::array<GUID, 7> commandGuids = {{
    {0x9b764ad1, 0xd64b, 0x411d, {0x9d, 0x17, 0x6a, 0xdb, 0xaa, 0x00, 0x2b, 0x01}},
    {0x9b764ad1, 0xd64b, 0x411d, {0x9d, 0x17, 0x6a, 0xdb, 0xaa, 0x00, 0x2b, 0x02}},
    {0x9b764ad1, 0xd64b, 0x411d, {0x9d, 0x17, 0x6a, 0xdb, 0xaa, 0x00, 0x2b, 0x03}},
    {0x9b764ad1, 0xd64b, 0x411d, {0x9d, 0x17, 0x6a, 0xdb, 0xaa, 0x00, 0x2b, 0x04}},
    {0x9b764ad1, 0xd64b, 0x411d, {0x9d, 0x17, 0x6a, 0xdb, 0xaa, 0x00, 0x2b, 0x05}},
    {0x9b764ad1, 0xd64b, 0x411d, {0x9d, 0x17, 0x6a, 0xdb, 0xaa, 0x00, 0x2b, 0x06}},
    {0x9b764ad1, 0xd64b, 0x411d, {0x9d, 0x17, 0x6a, 0xdb, 0xaa, 0x00, 0x2b, 0x07}},
}};

enum CommandIndex : std::size_t {
    desktopToggle = 0,
    desktopLockToggle = 1,
    desktopUnlock = 2,
    floatingToggle = 3,
    ensureFullscreenOpen = 4,
    ensureDesktopRomajiOpen = 5,
    ensureDesktopClosed = 6,
};

enum class EnsureOpenAction { open, reaffirm };
enum class EnsureCloseAction { close, noOp };
constexpr EnsureOpenAction ensure_open_action(bool isOpen) noexcept {
    return isOpen ? EnsureOpenAction::reaffirm : EnsureOpenAction::open;
}
constexpr EnsureCloseAction ensure_close_action(bool isOpen) noexcept {
    return isOpen ? EnsureCloseAction::close : EnsureCloseAction::noOp;
}

constexpr bool guid_equal(const GUID& left, const GUID& right) noexcept {
    if (left.Data1 != right.Data1 || left.Data2 != right.Data2 || left.Data3 != right.Data3) return false;
    for (std::size_t i = 0; i < 8; ++i) if (left.Data4[i] != right.Data4[i]) return false;
    return true;
}

constexpr bool command_guids_are_unique() noexcept {
    for (std::size_t i = 0; i < commandGuids.size(); ++i)
        for (std::size_t j = i + 1; j < commandGuids.size(); ++j)
            if (guid_equal(commandGuids[i], commandGuids[j])) return false;
    return true;
}

constexpr bool checked_for_open_state(bool isOpen) noexcept { return isOpen; }
constexpr bool owner_is_usable(bool isValid) noexcept { return isValid; }

inline nlohmann::json desktop_romaji_settings_patch() {
    return {{"desktopReadingMode", "romaji_all"}};
}
inline bool desktop_romaji_mode_needs_patch(const nlohmann::json& settings) {
    return !settings.contains("desktopReadingMode") || !settings["desktopReadingMode"].is_string() ||
        settings["desktopReadingMode"].get<std::string>() != "romaji_all";
}

} // namespace neo::mainmenu_contract
