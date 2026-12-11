#pragma once

// Precompiled header for the plugin (not the core or the tests, which stay game-free).

#include <chrono>
#include <cstdint>
#include <cstddef>
#include <cstring>
#include <filesystem>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

using namespace std::literals;

#include <RE/Skyrim.h>
#include <SKSE/SKSE.h>

#include <spdlog/sinks/ostream_sink.h>
