#pragma once
#include "settings_store.h"
#include <functional>
#include <memory>
#include <vector>
namespace neo {
struct Track {
 std::string id, path, title, artist, album, embedded;
 double durationMs = 0;
 std::string quality;
 bool hasCover = false;
 bool hasLyrics = false;
 unsigned subsong = 0;
};
class Service {
public:
 using Callback = std::function<void(json)>;
 explicit Service(const std::filesystem::path& profileRoot);
 ~Service();
 Service(const Service&) = delete;
 Service& operator=(const Service&) = delete;
 void load(Track track, Callback callback);
 void inspect_missing_metadata(Track track, Callback callback, bool manual = false, bool libraryScan = false);
 void search(Track track, std::string query, Callback callback);
 void select(Track track, std::string candidateId, Callback callback);
 void set_offset(const Track& track, int milliseconds);
 void update_document(const Track& track, const json& document);
 void cache_document(const std::string& trackId, const json& document);
 std::string save_local(const Track& track);
 json current(const Track& track) const;
 json pending_metadata() const;
 // Return native-owned candidate data for an explicit metadata write.
 Track metadata_track(const std::string& trackId) const;
 json metadata_candidate(const Track& track, const std::string& candidateId, const json& fields) const;
 void seed_metadata_test_candidate(const Track& track, const json& candidate);
 json settings() const;
 void settings(const json& value);
 json overrides() const;
 std::filesystem::path root() const;
 // Stable SHA-256 cache names, independent of std::hash implementation.
 static std::string fingerprint(const std::string& key);
private:
 struct Impl;
 std::unique_ptr<Impl> impl_;
};
}
