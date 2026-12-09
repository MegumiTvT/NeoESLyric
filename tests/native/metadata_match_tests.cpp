#include "metadata_match.h"
#include <cmath>
#include <iostream>
#include <stdexcept>

using namespace neo;

namespace {
int checks = 0;
void require(bool value, const char* message) {
	++checks;
	if (!value) throw std::runtime_error(message);
}

MetadataInput full_input() {
	return {"Hikari", "Aimer", "Sun Dance", true, true, 10000.0};
}
MetadataCandidate full_candidate(double duration = 10000.0) {
	return {"Hikari", "Aimer", "Sun Dance", "https://cover.example/large.jpg", duration, true};
}
}

int main() {
	try {
		{
			auto input = full_input();
		auto match = evaluate_metadata_match(input, full_candidate());
		require(match.missingFields.empty(), "fully complete track has no missing fields");
		require(!match.autoQueue, "fully complete track is a no-op");
		require(!match.patchPreview.artist && !match.patchPreview.album && !match.patchPreview.coverUrl && !match.patchPreview.hasLyrics,
			"fully complete track has an empty patch preview");
		}
		{
			MetadataInput input{"Hikari", "", "", false, false, 10000.0};
			auto match = evaluate_metadata_match(input, full_candidate());
			require(match.missingFields == std::vector<std::string>({"artist", "album", "cover", "lyrics"}),
				"missing fields use the exact stable order");
			require(match.patchPreview.artist == "Aimer" && match.patchPreview.album == "Sun Dance" &&
				match.patchPreview.coverUrl == "https://cover.example/large.jpg" && match.patchPreview.hasLyrics == true,
				"preview contains the supplied values for blank fields only");
		}
		{
			MetadataInput input{"Hikari", "Existing Artist", "Existing Album", true, true, 10000.0};
			MetadataCandidate candidate{"Hikari", "Different Artist", "Different Album", "https://cover.example/replacement.jpg", 10000.0, true};
			auto match = evaluate_metadata_match(input, candidate);
			require(match.missingFields.empty(), "existing values are not classified as missing");
			require(!match.patchPreview.artist && !match.patchPreview.album && !match.patchPreview.coverUrl && !match.patchPreview.hasLyrics,
				"candidate never overwrites existing artist, album, cover, or lyrics");
		}
		{
			MetadataInput input{"Hikari", "Aimer", "", false, false, 10000.0};
			auto atThree = evaluate_metadata_match(input, full_candidate(13000.0));
			auto atEight = evaluate_metadata_match(input, full_candidate(18000.0));
			auto beyondEight = evaluate_metadata_match(input, full_candidate(18001.0));
			require(atThree.score == 100 && atThree.autoQueue, "duration error at three seconds receives full credit");
			require(atEight.score < atThree.score && atEight.score == 85 && !atEight.autoQueue,
				"duration error at eight seconds receives reduced partial credit");
			require(beyondEight.score + 10 <= atEight.score && beyondEight.score < 85 && !beyondEight.autoQueue,
				"duration error beyond eight seconds incurs a clear penalty");
		}
		{
			MetadataInput input{"Hikari", "Aimer", "", false, false, 10000.0};
			auto high = evaluate_metadata_match(input, full_candidate());
			MetadataCandidate wrong{"Completely Different", "Unknown Singer", "", "", 30000.0, false};
			auto low = evaluate_metadata_match(input, wrong);
			require(high.band == "high" && high.score >= 85 && high.autoQueue,
				"strong title and artist match is high confidence and queueable");
			require(low.band == "low" && low.score < 60 && !low.autoQueue,
				"weak title, artist, and duration match is low confidence");
		}
		{
			MetadataInput input{"Hikari", "Aimer", "Sun Dance", false, false, 10000.0};
			MetadataCandidate candidate{"Hikari", "Aimer", "Sun Dance", "", 10000.0, false};
			auto match = evaluate_metadata_match(input, candidate);
			require(match.missingFields == std::vector<std::string>({"cover", "lyrics"}),
				"missing art and lyrics remain listed when candidate supplies neither");
			require(!match.patchPreview.coverUrl && !match.patchPreview.hasLyrics,
				"unavailable art and lyrics are omitted from preview");
		}
		{
			MetadataInput input{"Hikari", "", "Sun Dance", true, true, 10000.0};
			MetadataCandidate candidate{"Hikari", "", "Sun Dance", "", 10000.0, false};
			auto match = evaluate_metadata_match(input, candidate);
			require(match.score == 100 && match.autoQueue,
				"absent input artist is neutral and does not block a strong title match");
		}
		require(metadata_match_detail::similarity("夜、明け", "夜明け") == 1.0,
			"unicode punctuation is ignored during title normalization");
		{
			MetadataInput input{"Hikari", "Aimer", "", false, false, 10000.0};
			for (const auto& title : {"", " \t\r\n", "　\xc2\xa0", "「」", "  「　」  "}) {
				auto candidate = full_candidate(); candidate.title = title;
				auto match = evaluate_metadata_match(input, candidate);
				require(!metadata_candidate_visible(candidate, match),
					"empty, Unicode whitespace and empty quotation titles never enter metadata preview");
			}
			MetadataCandidate empty{"", "", "", "", 10000.0, false};
			require(!metadata_candidate_visible(empty, evaluate_metadata_match(input, empty)),
				"duration alone cannot make an empty provider record selectable");
			auto high = full_candidate();
			require(metadata_candidate_visible(high, evaluate_metadata_match(input, high)),
				"normal high-confidence matches remain visible");
			auto medium = full_candidate(30000.0);
			const auto mediumMatch = evaluate_metadata_match(input, medium);
			require(mediumMatch.band == "medium" && metadata_candidate_visible(medium, mediumMatch) && !mediumMatch.autoQueue,
				"medium-confidence duration mismatch remains available for explicit review");
			auto unrelated = full_candidate(30000.0); unrelated.title = "zzzzzz"; unrelated.artist = "zzzzz";
			const auto unrelatedMatch = evaluate_metadata_match(input, unrelated);
			require(unrelatedMatch.score < metadata_preview_min_score && !metadata_candidate_visible(unrelated, unrelatedMatch),
				"very low-scoring unrelated provider results are hidden");
			auto candidate = full_candidate();
			MetadataMatch boundary;
			boundary.score = metadata_preview_min_score - 1;
			require(!metadata_candidate_visible(candidate, boundary), "preview threshold rejects 29 points");
			boundary.score = metadata_preview_min_score;
			require(metadata_candidate_visible(candidate, boundary), "preview threshold retains 30-point manual fallback");
			boundary.score = 59;
			require(metadata_candidate_visible(candidate, boundary) && !boundary.autoQueue,
				"selectable low-confidence candidates stay manual-only");
			MetadataInput missingDimensions{"夜明け", "", "", false, false, 0};
			MetadataCandidate titleOnly{"夜明け", "", "Sun Dance", "", 0, false};
			const auto titleOnlyMatch = evaluate_metadata_match(missingDimensions, titleOnly);
			require(titleOnlyMatch.score == 100 && metadata_candidate_visible(titleOnly, titleOnlyMatch),
				"missing artist and duration do not hide a strong title-only match");
		}
		std::cout << "PASS pure metadata matching and blank-only patch previews: " << checks << " checks\n";
		return 0;
	} catch (const std::exception& e) {
		std::cerr << "FAIL " << e.what() << '\n';
		return 1;
	}
}
