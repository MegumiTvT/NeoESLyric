#include "metadata_write_policy.h"
#include <iostream>
#include <limits>
#include <stdexcept>

using namespace neo;
namespace {
int checks = 0;
void require(bool value, const char* message) {
    ++checks;
    if (!value) throw std::runtime_error(message);
}
template<typename Fn> void require_invalid(Fn fn, const char* message) {
    bool rejected = false;
    try { fn(); } catch (const std::invalid_argument&) { rejected = true; }
    require(rejected, message);
}
template<typename Fn> void require_oversized(Fn fn, const char* message) {
    bool rejected = false;
    try { fn(); } catch (const std::length_error&) { rejected = true; }
    require(rejected, message);
}
}

int main() {
    try {
        validate_metadata_backup_size(0);
        validate_metadata_backup_size(metadata_backup_limit - 1);
        validate_metadata_backup_size(metadata_backup_limit);
        require(metadata_backup_limit == 64u * 1024u * 1024u,
                "writable snapshots fit the undo reader's 64 MiB limit including the boundary");
        require_oversized([] { validate_metadata_backup_size(metadata_backup_limit + 1); },
                          "snapshot one byte above undo capacity is rejected before media mutation");
        require_oversized([] { validate_metadata_backup_size(std::numeric_limits<std::size_t>::max()); },
                          "snapshot size validation rejects extreme values without overflow or allocation");

        MetadataWriteState blank{"  ", "", "", false};
        MetadataWriteCandidate full;
        full.artist = "Aimer"; full.album = "Sun Dance"; full.lyrics = "[00:00.00]Hikari";
        full.hasCover = true; full.coverBytes = "jpeg";
        auto high = plan_metadata_write(blank, full, true, false);
        require(high.allowed && high.fields.size() == 4, "high confidence fills all blank fields");
        require(high.fields[0] == "artist" && high.fields[3] == "cover", "stable field order");

        MetadataWriteState existing{"Existing Artist", "Existing Album", "Existing lyrics", true};
        auto preserved = plan_metadata_write(existing, full, true, false);
        require(!preserved.allowed && preserved.fields.empty(), "non-empty metadata is never overwritten");
        require(preserved.reason == "no blank fields supplied by candidate", "no-op reason is explicit");

        auto rejected = plan_metadata_write(blank, full, false, false);
        require(!rejected.allowed && rejected.requiresConfirmation, "low confidence waits for confirmation");
        auto confirmed = plan_metadata_write(blank, full, false, true);
        require(confirmed.allowed && confirmed.fields.size() == 4, "confirmed candidate uses blank-only patch");

        MetadataWriteCandidate partial; partial.artist = "Replacement"; partial.album = "New Album";
        auto mixed = plan_metadata_write(existing, partial, true, false);
        require(!mixed.allowed, "candidate cannot force a non-empty replacement");

        auto wav = classify_metadata_media("C:/fixtures/song.WAV");
        require(wav.mode == MetadataMediaMode::sidecar && wav.lyricsPath.extension() == ".lrc" &&
                wav.coverPath.filename() == "cover.jpg", "WAV uses same-directory sidecars");
        auto cue = classify_metadata_media("C:/fixtures/disc.cue", false, "yrc", "png");
        require(cue.mode == MetadataMediaMode::sidecar && cue.lyricsPath.extension() == ".yrc" &&
                cue.coverPath.filename() == "cover.png", "CUE uses requested sidecar formats");
        auto mp3 = classify_metadata_media("C:/fixtures/song.mp3");
        require(mp3.mode == MetadataMediaMode::embedded && mp3.lyricsPath.empty(), "known tag format stays embedded");
        auto unknown = classify_metadata_media("C:/fixtures/song.bin");
        require(unknown.mode == MetadataMediaMode::sidecar, "unknown format takes safe fallback");
        auto readonly = classify_metadata_media("C:/fixtures/song.mp3", true);
        require(readonly.mode == MetadataMediaMode::sidecar, "read-only media takes safe fallback");

        const auto backup = tag_backup_path("C:/profile", "op/42 unsafe");
        require(backup.parent_path().filename() == "tag_backups" && backup.extension() == ".json" &&
                backup.filename().string().find('/') == std::string::npos,
                "backup path is scoped and sanitized");
        require(blank_metadata(" \t\r\n") && !blank_metadata("0"), "blank check handles whitespace only");
        require(blank_metadata("\xc2\xa0\xe3\x80\x80\xe2\x80\x89"),
                "NBSP, ideographic space and thin space are blank");
        require(!blank_metadata("???") && !blank_metadata("、") && !blank_metadata("　?　"),
                "punctuation is existing user data even when matcher ignores it");
        require(!blank_metadata(std::string("\xff", 1)), "invalid UTF-8 is preserved as nonblank");
        MetadataWriteState punctuated{"???", "、", "\xe3\x80\x80", true};
        const auto protectedPatch = plan_metadata_write(punctuated, full, true, true);
        require(protectedPatch.fields == std::vector<std::string>{"lyrics"},
                "punctuation artist and album stay intact while Unicode-blank lyrics fill");

        auto normalized = classify_metadata_media("C:/fixtures/song.wav", false, "QRC", ".PNG");
        require(normalized.lyricsPath.extension() == ".qrc" && normalized.coverPath.extension() == ".png",
                "supported sidecar extensions normalize case and leading dot");
        for (const auto* extension : {"../escape.lrc", ".lrc/../../escape", "\\escape", ":stream", "", ".json", ".exe"})
            require_invalid([&] { classify_metadata_media("C:/fixtures/song.wav", false, extension); },
                            "unsafe or unsupported lyric extension is rejected before path construction");
        for (const auto* extension : {"../outside.jpg", ".jpg/../../outside", ".jpeg", ".svg", "", ":stream"})
            require_invalid([&] { classify_metadata_media("C:/fixtures/song.wav", false, ".lrc", extension); },
                            "unsafe or unsupported cover extension is rejected before path construction");
        const auto boundedBackup = tag_backup_path("C:/profile", std::string(96, 'a'));
        require(boundedBackup.filename().string().size() == 101,
                "maximum length operation id produces bounded backup basename");
        require_invalid([&] { tag_backup_path("C:/profile", std::string(97, 'a')); },
                        "long operation id is rejected without truncation collisions");
        require(tag_backup_path("C:/profile", "../outside:stream").parent_path() == tag_backup_directory("C:/profile"),
                "backup operation id cannot choose a parent directory or alternate data stream");
        std::cout << "PASS metadata write policy: " << checks << " checks\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL " << e.what() << '\n';
        return 1;
    }
}
