#pragma once
#include "host.h"
namespace neo {
void apply_metadata_candidate(metadb_handle_ptr handle, const std::string& candidateId,
 const json& fields, bool explicitConfirmation, bool automatic = false,
 const std::string& trackIdOverride = {});
void save_current_lyrics_safely(metadb_handle_ptr handle, bool sidecarOnly = false);
void undo_latest_metadata();
void seed_portable_metadata_candidate(metadb_handle_ptr handle, const json& value, bool automatic);
}
