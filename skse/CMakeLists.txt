cmake_minimum_required(VERSION 3.24)

# ModRewind run recorder: an SKSE plugin that writes what happened during each game run.
# Built the same way as skyrim-hang-watchdog. See ../TECHNICAL.md ("Run recorder").
#
#   Plugin + tests:  cmake -B build -S . && cmake --build build --config Release
#   Tests only (no CommonLibSSE download, builds in seconds):
#                    cmake -B build-tests -S . -DMODREWIND_TESTS_ONLY=ON
#                    cmake --build build-tests --config Release
#                    build-tests\Release\ModRewindRunRecorderTests.exe

# The plugin's one version: its log line, its SKSE plugin info and the zip's name (ModRewind_<version>.zip, made by
# scripts/package-game-plugin.js) all come from here.
project(ModRewindRunRecorder VERSION 1.0.0 LANGUAGES CXX ASM_MASM)

option(MODREWIND_TESTS_ONLY "Build only the game-free core and its tests" OFF)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(MSVC)
    add_compile_options("$<$<COMPILE_LANGUAGE:CXX>:/MP;/W4;/permissive-;/Zc:preprocessor;/EHsc;/utf-8;/wd4068;/wd4200;/wd4201;/wd4324>")
endif()

# ---------------------------------------------------------------- game-free core
add_library(ModRewindCore STATIC
    src/core/json_line.cpp
    src/core/run_writer.cpp
    src/core/settings.cpp
    src/core/progress_monitor.cpp
    src/core/recorder.cpp
    src/core/platform.cpp
    src/core/game_folder.cpp
    src/core/quit_hook.cpp
    src/core/load_times.cpp
    src/core/load_hooks.cpp
    src/core/register_hook.asm
)
target_include_directories(ModRewindCore PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(ModRewindCore PUBLIC shell32 ole32 advapi32)  # SHGetKnownFolderPath, CoTaskMemFree, RegGetValueW
if(MSVC)
    target_compile_options(ModRewindCore PRIVATE $<$<COMPILE_LANGUAGE:CXX>:/WX>)
endif()

# ---------------------------------------------------------------- tests (no game needed)
add_executable(ModRewindRunRecorderTests tests/test_main.cpp)
target_link_libraries(ModRewindRunRecorderTests PRIVATE ModRewindCore)
if(MSVC)
    target_compile_options(ModRewindRunRecorderTests PRIVATE /WX)
endif()

if(MODREWIND_TESTS_ONLY)
    return()
endif()

# ---------------------------------------------------------------- dependencies (as the hang watchdog)
set(CMAKE_INTERPROCEDURAL_OPTIMIZATION ON)
set(CMAKE_INTERPROCEDURAL_OPTIMIZATION_DEBUG OFF)
include(FetchContent)

FetchContent_Declare(fmt
    GIT_REPOSITORY https://github.com/fmtlib/fmt.git
    GIT_TAG 10.2.1
    GIT_SHALLOW TRUE
    FIND_PACKAGE_ARGS CONFIG)
FetchContent_MakeAvailable(fmt)

set(SPDLOG_FMT_EXTERNAL ON CACHE BOOL "" FORCE)
FetchContent_Declare(spdlog
    GIT_REPOSITORY https://github.com/gabime/spdlog.git
    GIT_TAG v1.13.0
    GIT_SHALLOW TRUE
    FIND_PACKAGE_ARGS CONFIG)
FetchContent_MakeAvailable(spdlog)

FetchContent_Declare(rapidcsv
    GIT_REPOSITORY https://github.com/d99kris/rapidcsv.git
    GIT_TAG v8.83
    GIT_SHALLOW TRUE)
FetchContent_MakeAvailable(rapidcsv)
set(RAPIDCSV_INCLUDE_DIRS "${rapidcsv_SOURCE_DIR}/src" CACHE PATH "" FORCE)
list(APPEND CMAKE_INCLUDE_PATH "${rapidcsv_SOURCE_DIR}/src")

# SE, AE and VR are all on (CommonLibSSE-NG's default): one DLL for every runtime, using the
# Address Library to find the game's addresses.
set(BUILD_TESTS OFF CACHE BOOL "" FORCE)
FetchContent_Declare(CommonLibSSE
    GIT_REPOSITORY https://github.com/CharmedBaryon/CommonLibSSE-NG.git
    GIT_TAG v3.7.0
    GIT_SHALLOW TRUE)
FetchContent_MakeAvailable(CommonLibSSE)
if(TARGET CommonLibSSE)
    target_compile_options(CommonLibSSE PRIVATE /wd4996 /wd5082)
endif()

# ---------------------------------------------------------------- the plugin
add_library(${PROJECT_NAME} SHARED
    src/main.cpp
    src/dllmain.cpp
    src/PCH.h
)
# SKSE loads plugins in file name order, and a mod's message listener can only be timed when ours is
# loaded before it. The name sorts ahead of other early plugins (00LoadTimeProfiler included).
set_target_properties(${PROJECT_NAME} PROPERTIES OUTPUT_NAME "000ModRewindRunRecorder")
target_include_directories(${PROJECT_NAME} PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src ${RAPIDCSV_INCLUDE_DIRS})
target_link_libraries(${PROJECT_NAME} PRIVATE ModRewindCore CommonLibSSE::CommonLibSSE)
target_compile_definitions(${PROJECT_NAME} PRIVATE
    MODREWIND_VERSION_MAJOR=${PROJECT_VERSION_MAJOR}
    MODREWIND_VERSION_MINOR=${PROJECT_VERSION_MINOR}
    MODREWIND_VERSION_PATCH=${PROJECT_VERSION_PATCH}
    MODREWIND_VERSION_STRING="${PROJECT_VERSION}")
target_precompile_headers(${PROJECT_NAME} PRIVATE src/PCH.h)
# Raw <Windows.h> and CommonLibSSE's Windows wrappers do not mix: keep dllmain.cpp out of the PCH.
set_source_files_properties(src/dllmain.cpp PROPERTIES SKIP_PRECOMPILE_HEADERS ON)
if(MSVC)
    target_compile_options(${PROJECT_NAME} PRIVATE /WX /wd4189)
endif()

# Stage a ready-to-zip mod folder in dist/ (never copied into a real game folder).
add_custom_command(TARGET ${PROJECT_NAME} POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_CURRENT_SOURCE_DIR}/dist/SKSE/Plugins"
    COMMAND ${CMAKE_COMMAND} -E copy $<TARGET_FILE:${PROJECT_NAME}> "${CMAKE_CURRENT_SOURCE_DIR}/dist/SKSE/Plugins/"
    COMMAND ${CMAKE_COMMAND} -E copy "${CMAKE_CURRENT_SOURCE_DIR}/ModRewindRunRecorder.ini" "${CMAKE_CURRENT_SOURCE_DIR}/dist/SKSE/Plugins/"
)
