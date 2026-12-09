#pragma once
#include <nlohmann/json.hpp>
#include <filesystem>
#include <mutex>
#include <string>
namespace neo {
using json = nlohmann::json;
std::string read_text(const std::filesystem::path& path, std::size_t maxBytes = 8 * 1024 * 1024);
void atomic_write(const std::filesystem::path& path, const std::string& value);
class SettingsStore {
public:
 explicit SettingsStore(std::filesystem::path root);
 json get() const;
 void set(const json& value);
 json overrides() const;
private:
 std::filesystem::path root_;
 mutable std::mutex mutex_;
 json value_ = json::object();
 std::string loadError_;
};
}
