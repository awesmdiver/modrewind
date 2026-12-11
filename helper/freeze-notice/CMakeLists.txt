cmake_minimum_required(VERSION 3.24)
project(modrewind_freeze_notice LANGUAGES CXX)

# One small windowed exe (no console), static C runtime so it needs no Visual C++ redistributable.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_executable(modrewind-freeze-notice WIN32 main.cpp)
target_compile_features(modrewind-freeze-notice PRIVATE cxx_std_20)
target_compile_options(modrewind-freeze-notice PRIVATE /W4 /permissive- /utf-8 /EHsc)
target_compile_definitions(modrewind-freeze-notice PRIVATE UNICODE _UNICODE)
target_link_libraries(modrewind-freeze-notice PRIVATE user32 gdi32 shell32 shcore ole32 winhttp)
