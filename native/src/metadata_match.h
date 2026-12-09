#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace neo {

struct MetadataInput {
	std::string title;
	std::string artist;
	std::string album;
	bool hasCover = false;
	bool hasLyrics = false;
	// Zero, negative, NaN, and infinity mean that duration is unavailable.
	double durationMs = 0;
};

struct MetadataCandidate {
	std::string title;
	std::string artist;
	std::string album;
	std::string coverUrl;
	double durationMs = 0;
	bool hasLyrics = false;
};

struct MetadataPatchPreview {
	std::optional<std::string> artist;
	std::optional<std::string> album;
	std::optional<std::string> coverUrl;
	// This records that a lyric payload is available; lyric text is intentionally
	// not fabricated by the pure metadata matcher.
	std::optional<bool> hasLyrics;
};

struct MetadataMatch {
	int score = 0;
	std::string band = "low";
	bool autoQueue = false;
	std::vector<std::string> missingFields;
	MetadataPatchPreview patchPreview;
};

namespace metadata_match_detail {

inline bool whitespace(std::uint32_t value) {
	return value == 0x20 || (value >= 0x09 && value <= 0x0d) || value == 0x85 ||
		value == 0xa0 || value == 0x1680 || (value >= 0x2000 && value <= 0x200a) ||
		value == 0x2028 || value == 0x2029 || value == 0x202f || value == 0x205f ||
		value == 0x3000;
}

inline bool punctuation(std::uint32_t value) {
	if (value < 128) {
		const auto c = static_cast<unsigned char>(value);
		return (c >= '!' && c <= '/') || (c >= ':' && c <= '@') ||
			(c >= '[' && c <= '`') || (c >= '{' && c <= '~');
	}
	return (value >= 0x2000 && value <= 0x206f) || (value >= 0x2e00 && value <= 0x2e7f) ||
		(value >= 0x3000 && value <= 0x303f) || (value >= 0xfe10 && value <= 0xfe1f) ||
		(value >= 0xfe30 && value <= 0xfe6f) || (value >= 0xff01 && value <= 0xff0f) ||
		(value >= 0xff1a && value <= 0xff20) || (value >= 0xff3b && value <= 0xff40) ||
		(value >= 0xff5b && value <= 0xff65);
}

inline std::vector<std::uint32_t> decode_utf8(std::string_view text) {
	std::vector<std::uint32_t> result;
	for (std::size_t i = 0; i < text.size();) {
		const auto first = static_cast<unsigned char>(text[i]);
		std::uint32_t value = 0xfffd;
		std::size_t count = 1;
		if (first < 0x80) value = first;
		else if ((first & 0xe0) == 0xc0) { value = first & 0x1f; count = 2; }
		else if ((first & 0xf0) == 0xe0) { value = first & 0x0f; count = 3; }
		else if ((first & 0xf8) == 0xf0) { value = first & 0x07; count = 4; }
		else { result.push_back(value); ++i; continue; }

		if (count > 1) {
			if (i + count > text.size()) { result.push_back(0xfffd); ++i; continue; }
			bool valid = true;
			for (std::size_t j = 1; j < count; ++j) {
				const auto next = static_cast<unsigned char>(text[i + j]);
				if ((next & 0xc0) != 0x80) { valid = false; break; }
				value = (value << 6) | (next & 0x3f);
			}
			const std::uint32_t minimum = count == 2 ? 0x80 : count == 3 ? 0x800 : 0x10000;
			if (!valid || value < minimum || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
				result.push_back(0xfffd); ++i; continue;
			}
		}
		result.push_back(value);
		i += count;
	}
	return result;
}

inline std::vector<std::uint32_t> normalize(std::string_view text) {
	auto decoded = decode_utf8(text);
	std::vector<std::uint32_t> result;
	result.reserve(decoded.size());
	for (auto value : decoded) {
		if (whitespace(value) || punctuation(value)) continue;
		if (value >= 'A' && value <= 'Z') value += 'a' - 'A';
		result.push_back(value);
	}
	return result;
}

inline bool has_text(std::string_view text) { return !normalize(text).empty(); }

inline double similarity(std::string_view left, std::string_view right) {
	const auto a = normalize(left);
	const auto b = normalize(right);
	if (a.empty() || b.empty()) return 0.0;
	if (a == b) return 1.0;
	constexpr std::size_t maxLength = 2048;
	if (a.size() > maxLength || b.size() > maxLength) return 0.0;

	std::vector<std::size_t> row(b.size() + 1);
	for (std::size_t i = 0; i <= b.size(); ++i) row[i] = i;
	for (std::size_t i = 1; i <= a.size(); ++i) {
		std::size_t diagonal = row[0];
		row[0] = i;
		for (std::size_t j = 1; j <= b.size(); ++j) {
			const auto previous = row[j];
			row[j] = (std::min)({ row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] == b[j - 1] ? 0 : 1) });
			diagonal = previous;
		}
	}
	return 1.0 - static_cast<double>(row.back()) / static_cast<double>((std::max)(a.size(), b.size()));
}

inline bool known_duration(double value) {
	return std::isfinite(value) && value > 0.0;
}

inline int duration_credit(double differenceMs) {
	if (differenceMs <= 3000.0) return 100;
	if (differenceMs <= 8000.0) {
		return static_cast<int>(std::lround(100.0 * (8000.0 - differenceMs) / 5000.0));
	}
	return 0;
}

} // namespace metadata_match_detail

inline std::vector<std::string> missing_metadata_fields(const MetadataInput& input) {
	std::vector<std::string> result;
	if (!metadata_match_detail::has_text(input.artist)) result.emplace_back("artist");
	if (!metadata_match_detail::has_text(input.album)) result.emplace_back("album");
	if (!input.hasCover) result.emplace_back("cover");
	if (!input.hasLyrics) result.emplace_back("lyrics");
	return result;
}

inline MetadataMatch evaluate_metadata_match(const MetadataInput& input, const MetadataCandidate& candidate) {
	MetadataMatch result;
	result.missingFields = missing_metadata_fields(input);

	const auto titleScore = metadata_match_detail::similarity(input.title, candidate.title);
	const bool artistKnown = metadata_match_detail::has_text(input.artist);
	const auto artistScore = artistKnown ? metadata_match_detail::similarity(input.artist, candidate.artist) : 0.0;
	const bool durationKnown = metadata_match_detail::known_duration(input.durationMs) &&
		metadata_match_detail::known_duration(candidate.durationMs);
	const auto durationDifference = durationKnown ? std::abs(input.durationMs - candidate.durationMs) : 0.0;

	// Omit unavailable dimensions from the denominator. Missing source artist or
	// duration therefore does not lower confidence by itself.
	double weighted = titleScore * 60.0;
	double weights = 60.0;
	if (artistKnown) { weighted += artistScore * 25.0; weights += 25.0; }
	if (durationKnown) { weighted += (metadata_match_detail::duration_credit(durationDifference) / 100.0) * 15.0; weights += 15.0; }
	double score = weights > 0.0 ? weighted / weights * 100.0 : 0.0;
	// A duration mismatch beyond eight seconds is a distinct negative signal.
	if (durationKnown && durationDifference > 8000.0) score -= 15.0;
	result.score = static_cast<int>(std::lround((std::clamp)(score, 0.0, 100.0)));
	result.band = result.score >= 85 ? "high" : result.score >= 60 ? "medium" : "low";

	const bool titleStrong = titleScore >= 0.82;
	const bool artistStrong = !artistKnown || artistScore >= 0.70;
	const bool durationSafe = !durationKnown || durationDifference <= 3000.0;
	result.autoQueue = !result.missingFields.empty() && result.score >= 85 && titleStrong && artistStrong && durationSafe;

	// Preview only values that are both missing and present in this candidate.
	if (!metadata_match_detail::has_text(input.artist) && metadata_match_detail::has_text(candidate.artist))
		result.patchPreview.artist = candidate.artist;
	if (!metadata_match_detail::has_text(input.album) && metadata_match_detail::has_text(candidate.album))
		result.patchPreview.album = candidate.album;
	if (!input.hasCover && metadata_match_detail::has_text(candidate.coverUrl))
		result.patchPreview.coverUrl = candidate.coverUrl;
	if (!input.hasLyrics && candidate.hasLyrics) result.patchPreview.hasLyrics = true;
	return result;
}

// Keep genuinely selectable low-confidence matches available for manual review,
// while hiding nameless provider records and unrelated search noise. This is a
// preview threshold only; the >=85 automatic-write safeguards above stay intact.
inline constexpr int metadata_preview_min_score = 30;
inline bool metadata_candidate_visible(const MetadataCandidate& candidate, const MetadataMatch& match) {
	return metadata_match_detail::has_text(candidate.title) && match.score >= metadata_preview_min_score;
}

} // namespace neo
