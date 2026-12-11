cmake_minimum_required(VERSION 3.24)
project(modrewind_dump_reader LANGUAGES CXX)

# One small exe, static C runtime so it needs no Visual C++ redistributable.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_executable(modrewind-dump-reader main.cpp)
target_compile_features(modrewind-dump-reader PRIVATE cxx_std_20)
target_compile_options(modrewind-dump-reader PRIVATE /W4 /permissive- /utf-8 /EHsc)
target_compile_definitions(modrewind-dump-reader PRIVATE UNICODE _UNICODE)
target_link_libraries(modrewind-dump-reader PRIVATE dbghelp psapi cabinet)

# Test only: the stand-in game of tests/test-unwind.js. Not copied to helper/bin or shipped.
add_executable(modrewind-dump-stand-in stand-in/main.cpp)
target_compile_features(modrewind-dump-stand-in PRIVATE cxx_std_20)
target_compile_options(modrewind-dump-stand-in PRIVATE /W4 /permissive- /utf-8 /EHa)
target_compile_definitions(modrewind-dump-stand-in PRIVATE UNICODE _UNICODE)
target_link_libraries(modrewind-dump-stand-in PRIVATE dbghelp)
