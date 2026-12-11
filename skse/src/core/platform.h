#pragma once

// The few raw Windows calls the plugin needs, kept out of the plugin's own file because
// CommonLibSSE's Windows wrappers and <Windows.h> do not mix in one file.

#include <cstdint>
#include <filesystem>

#include "recorder.h"

namespace mm
{
    // Milliseconds on a clock that does not count time the PC spent asleep, so closing a laptop
    // lid is not mistaken for a frozen game.
    std::int64_t SteadyMs();

    // Is the window minimised, and does another program have the focus? Safe from any thread:
    // these calls never send the window a message, so they cannot hang on a frozen game.
    WindowState QueryWindow(void* a_hwnd);

    unsigned long ProcessId();
    std::filesystem::path ExePath();
    // The folder this plugin's own DLL sits in (Data\SKSE\Plugins).
    std::filesystem::path OwnModuleDir();
    // The Documents folder as Windows reports it (SHGetKnownFolderPath, so a moved or OneDrive
    // Documents folder works); empty if Windows cannot say.
    std::filesystem::path DocumentsFolder();
    // Where the ModRewind app asked for run files: HKCU\Software\ModRewind, DiaryFolder. Empty when it
    // has not, or the value is not the full path of a folder that is there.
    std::filesystem::path AppDiaryFolder(const wchar_t* a_key = L"Software\\ModRewind");
}
