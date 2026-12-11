cmake_minimum_required(VERSION 3.24)
project(modrewind_freeze_reader LANGUAGES CXX)

# One small exe, static C runtime so it needs no Visual C++ redistributable.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_executable(modrewind-freeze-reader main.cpp)
target_compile_features(modrewind-freeze-reader PRIVATE cxx_std_20)
target_compile_options(modrewind-freeze-reader PRIVATE /W4 /permissive- /utf-8 /EHsc)
target_compile_definitions(modrewind-freeze-reader PRIVATE UNICODE _UNICODE)
target_link_libraries(modrewind-freeze-reader PRIVATE dbghelp advapi32 user32)

# The stand-in frozen game for tests (never shipped): an exe and two "mod" DLLs, built without optimisation so every
# function keeps its own frame.
option(MODREWIND_FREEZE_STAND_IN "Build the stand-in frozen game for tests" ON)
if(MODREWIND_FREEZE_STAND_IN)
	add_library(StandInPhysicsMod SHARED stand-in/physics-mod.cpp)
	add_library(StandInLockMod SHARED stand-in/lock-mod.cpp)
	target_link_libraries(StandInLockMod PRIVATE StandInPhysicsMod)
	add_executable(modrewind-freeze-stand-in stand-in/stand-in.cpp)
	target_link_libraries(modrewind-freeze-stand-in PRIVATE StandInLockMod)
	# The reader once more, able to make its own reads hang or fault while a thread is paused (tests only).
	add_executable(modrewind-freeze-reader-test main.cpp)
	target_compile_features(modrewind-freeze-reader-test PRIVATE cxx_std_20)
	target_compile_options(modrewind-freeze-reader-test PRIVATE /W4 /permissive- /utf-8 /EHsc)
	target_compile_definitions(modrewind-freeze-reader-test PRIVATE UNICODE _UNICODE MODREWIND_FREEZE_READER_TEST)
	target_link_libraries(modrewind-freeze-reader-test PRIVATE dbghelp advapi32 user32)
	target_link_libraries(modrewind-freeze-stand-in PRIVATE user32)
	foreach(t StandInPhysicsMod StandInLockMod modrewind-freeze-stand-in)
		target_compile_options(${t} PRIVATE /Od /Oy- /W3)
	endforeach()
endif()
