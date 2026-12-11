// A stand-in for a frozen game, for testing the freeze reader. Never shipped.
//
//   modrewind-freeze-stand-in.exe lock   the main thread, inside StandInLockMod.dll, waits for a critical section that a
//                                        thread inside StandInPhysicsMod.dll holds and never lets go (a mod stuck on
//                                        another mod's lock, like the 1 December freeze)
//   modrewind-freeze-stand-in.exe spin   the main thread spins inside StandInLockMod.dll (busy, not waiting)
//   modrewind-freeze-stand-in.exe busy   the main thread waits inside StandInLockMod.dll for an event nobody sets (no
//                                        owner for Windows to name) while a thread spins inside StandInPhysicsMod.dll
//   modrewind-freeze-stand-in.exe window a second thread owns a window (off the screen) and spins; the first only sleeps
//
// Prints "ready" once frozen, then stays frozen until it is killed.

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <cstdio>
#include <cstring>

extern "C" __declspec(dllimport) void StandInLockUpdate(int spin);
extern "C" __declspec(dllimport) void StandInLockWaitForWork();

namespace
{
	DWORD WINAPI WindowThread(void*)
	{
		CreateWindowExW(WS_EX_NOACTIVATE, L"STATIC", L"ModRewind stand-in", WS_POPUP | WS_VISIBLE, -32000, -32000, 8, 8,
			nullptr, nullptr, nullptr, nullptr);
		std::printf("window %lu\n", GetCurrentThreadId());
		std::fflush(stdout);
		StandInLockUpdate(1);
		return 0;
	}
}

int main(int argc, char** argv)
{
	int spin = argc > 1 && !std::strcmp(argv[1], "spin");
	std::printf("pid %lu\n", GetCurrentProcessId());
	std::fflush(stdout);
	if (argc > 1 && !std::strcmp(argv[1], "window")) {
		CloseHandle(CreateThread(nullptr, 0, WindowThread, nullptr, 0, nullptr));
		Sleep(INFINITE);
	}
	if (argc > 1 && !std::strcmp(argv[1], "busy")) StandInLockWaitForWork();  // never returns
	StandInLockUpdate(spin);  // never returns
	return 0;
}
