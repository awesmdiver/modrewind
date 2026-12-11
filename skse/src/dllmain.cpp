// DllMain lives on its own because it needs <Windows.h>, which does not mix with CommonLibSSE's
// own Windows wrappers in main.cpp.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>

void ModRewindOnProcessExit() noexcept;

BOOL APIENTRY DllMain(HMODULE, DWORD a_reason, LPVOID a_reserved)
{
    // a_reserved is non-null when the whole process is ending (not a FreeLibrary). By then every
    // other thread has been stopped, so this must not wait on anything.
    if (a_reason == DLL_PROCESS_DETACH && a_reserved != nullptr) {
        ModRewindOnProcessExit();
    }
    return TRUE;
}
