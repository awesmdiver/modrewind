cmake_minimum_required(VERSION 3.24)
project(modrewind_pc_watch LANGUAGES CXX)

# One small exe, static C runtime so it needs no Visual C++ redistributable. Only Windows' own libraries (ntdll is loaded
# at run time): pdh and dxgi for graphics, version for the programs' names, setupapi for the graphics driver.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_executable(modrewind-pc-watch main.cpp)
target_compile_features(modrewind-pc-watch PRIVATE cxx_std_20)
target_compile_options(modrewind-pc-watch PRIVATE /W4 /permissive- /utf-8 /EHsc)
target_compile_definitions(modrewind-pc-watch PRIVATE UNICODE _UNICODE)
target_link_libraries(modrewind-pc-watch PRIVATE pdh dxgi version setupapi advapi32)
