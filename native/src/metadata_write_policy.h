#pragma once

#include "metadata_match.h"
#include <algorithm>
#include <cctype>
#include <cstddef>
#include <filesystem>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace neo {

// The writer and undo reader must accept the same maximum serialized size.
// Binary originals are hex-encoded, so checking individual source sizes is
// insufficient to guarantee that a prepared snapshot can later be restored.
inline constexpr std::size_t metadata_backup_limit = 64u * 1024u * 1024u;

inline void validate_metadata_backup_size(std::size_t serializedBytes) {
    if (serializedBytes > metadata_backup_limit)
        throw std::length_error("标签回滚快照超过安全大小限制");
}

// SDK-independent policy used by the real writer and by offline tests.  The
// writer must pass freshly read values here; this type never caches a track.
struct MetadataWriteState {
    std::string artist;
    std::string album;
    std::string lyrics;
    bool hasCover = false;
};

struct MetadataWriteCandidate {
    std::optional<std::string> artist;
    std::optional<std::string> album;
    std::optional<std::string> lyrics;
    bool hasCover = false;
    std::string coverBytes;
};

struct MetadataWritePlan {
    bool allowed = false;
    bool requiresConfirmation = false;
    std::vector<std::string> fields;
    std::string reason;
};

enum class MetadataMediaMode { embedded, sidecar };

struct MetadataMediaPlan {
    MetadataMediaMode mode = MetadataMediaMode::embedded;
    std::filesystem::path audioPath;
    std::filesystem::path lyricsPath;
    std::filesystem::path coverPath;
    std::string reason;
};

inline std::string lower_ascii(std::string value) {
    std::transform(value.begin(), value.end(), value.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
    });
    return value;
}

inline bool blank_metadata(std::string_view value) {
    // Matching normalization deliberately ignores punctuation; a destructive
    // write must instead preserve every non-whitespace code point. Invalid
    // UTF-8 is decoded as U+FFFD, so it is preserved as nonblank too.
    const auto codePoints = metadata_match_detail::decode_utf8(value);
    return std::all_of(codePoints.begin(), codePoints.end(), [](std::uint32_t c) {
        return metadata_match_detail::whitespace(c);
    });
}

inline std::string metadata_sidecar_extension(std::string value, bool cover) {
    value = lower_ascii(std::move(value));
    if (value.empty() || value.front() != '.') value.insert(0, 1, '.');
    const bool allowed = cover ? (value == ".jpg" || value == ".png") :
        (value == ".lrc" || value == ".yrc" || value == ".qrc" || value == ".krc");
    if (!allowed) throw std::invalid_argument("unsupported metadata sidecar extension");
    return value;
}

inline bool embedded_metadata_extension(std::string_view extension) {
    const auto ext = lower_ascii(std::string(extension));
    // These are formats for which foobar2000's normal metadb writer is the
    // appropriate path. Unknown extensions deliberately take the safe route.
    return ext == ".mp3" || ext == ".flac" || ext == ".m4a" || ext == ".mp4" ||
           ext == ".ogg" || ext == ".oga" || ext == ".opus" || ext == ".ape" ||
           ext == ".wv" || ext == ".tta" || ext == ".aif" || ext == ".aiff";
}

inline MetadataMediaPlan classify_metadata_media(const std::filesystem::path& audio,
                                                  bool readOnly = false,
                                                  std::string lyricExtension = ".lrc",
                                                  std::string coverExtension = ".jpg") {
    MetadataMediaPlan result;
    result.audioPath = audio;
    lyricExtension = metadata_sidecar_extension(std::move(lyricExtension), false);
    coverExtension = metadata_sidecar_extension(std::move(coverExtension), true);
    const auto ext = lower_ascii(audio.extension().string());
    const bool sidecar = readOnly || ext == ".wav" || ext == ".cue" || !embedded_metadata_extension(ext);
    if (!sidecar) return result;

    result.mode = MetadataMediaMode::sidecar;
    result.reason = readOnly ? "media is read-only" :
        (ext == ".wav" || ext == ".cue" ? "container uses safe sidecar fallback" :
         "embedded editor support is not proven for this extension");
    result.lyricsPath = audio;
    result.lyricsPath.replace_extension(lyricExtension);
    result.coverPath = audio.parent_path() / "cover";
    result.coverPath += coverExtension;
    return result;
}

inline MetadataWritePlan plan_metadata_write(const MetadataWriteState& current,
                                             const MetadataWriteCandidate& candidate,
                                             bool highConfidence,
                                             bool explicitConfirmation) {
    MetadataWritePlan result;
    result.requiresConfirmation = !highConfidence;
    if (!highConfidence && !explicitConfirmation) {
        result.reason = "candidate confirmation is required before writing";
        return result;
    }
    // Every check below is against the freshly read state. Never use the
    // candidate to replace a non-empty field, even after confirmation.
    if (blank_metadata(current.artist) && candidate.artist && !blank_metadata(*candidate.artist))
        result.fields.emplace_back("artist");
    if (blank_metadata(current.album) && candidate.album && !blank_metadata(*candidate.album))
        result.fields.emplace_back("album");
    if (blank_metadata(current.lyrics) && candidate.lyrics && !blank_metadata(*candidate.lyrics))
        result.fields.emplace_back("lyrics");
    if (!current.hasCover && candidate.hasCover && !candidate.coverBytes.empty())
        result.fields.emplace_back("cover");
    if (result.fields.empty()) {
        result.reason = "no blank fields supplied by candidate";
        return result;
    }
    result.allowed = true;
    result.reason = highConfidence ? "high-confidence blank-only patch" : "confirmed blank-only patch";
    return result;
}

inline std::filesystem::path tag_backup_directory(const std::filesystem::path& profileRoot) {
    return profileRoot / "neo_eslyric" / "tag_backups";
}

inline std::filesystem::path tag_backup_path(const std::filesystem::path& profileRoot,
                                              std::string_view operationId) {
    // Reject instead of truncating: two long identifiers must never silently
    // collapse to one backup filename and replace the earlier recovery point.
    constexpr std::size_t maxOperationIdBytes = 96;
    if (operationId.size() > maxOperationIdBytes)
        throw std::invalid_argument("metadata backup operation id is too long");
    std::string safe;
    safe.reserve(operationId.size());
    for (const auto c : operationId) {
        const auto ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
            (c >= '0' && c <= '9') || c == '-' || c == '_';
        safe.push_back(ok ? c : '_');
    }
    if (safe.empty()) safe = "latest";
    return tag_backup_directory(profileRoot) / (safe + ".json");
}

} // namespace neo
