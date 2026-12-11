cmake_minimum_required(VERSION 3.24)
project(modrewind_tray LANGUAGES CXX RC)

# ModRewind.exe, the tray program: windowed (no console), static C runtime. Its icon is the app's own, and its version
# comes from package.json, so Windows' startup list and Task Manager show "ModRewind".
set(APP_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../..")
file(READ "${APP_ROOT}/package.json" PACKAGE_JSON)
string(JSON APP_VERSION GET "${PACKAGE_JSON}" version)
string(REGEX MATCH "^([0-9]+)\\.([0-9]+)\\.([0-9]+)" _ "${APP_VERSION}")
set(APP_VERSION_COMMAS "${CMAKE_MATCH_1},${CMAKE_MATCH_2},${CMAKE_MATCH_3},0")
set(APP_ICON "${APP_ROOT}/web/public/icons/modrewind.ico")
get_filename_component(APP_ICON "${APP_ICON}" ABSOLUTE)
configure_file(tray.rc.in "${CMAKE_CURRENT_BINARY_DIR}/tray.rc" @ONLY)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${APP_ROOT}/package.json")

set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_executable(ModRewind WIN32 main.cpp show.cpp "${CMAKE_CURRENT_BINARY_DIR}/tray.rc")
target_compile_features(ModRewind PRIVATE cxx_std_20)
target_compile_options(ModRewind PRIVATE $<$<COMPILE_LANGUAGE:CXX>:/W4 /permissive- /utf-8 /EHsc>)
target_compile_definitions(ModRewind PRIVATE UNICODE _UNICODE)
target_link_libraries(ModRewind PRIVATE user32 gdi32 shell32 ole32 oleaut32 uuid comctl32 advapi32)
