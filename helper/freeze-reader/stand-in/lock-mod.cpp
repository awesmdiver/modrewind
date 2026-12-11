// StandInLockMod.dll: plays a mod whose code the main thread is stuck in. Test only, never shipped.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <cstdio>

extern "C" __declspec(dllimport) void StandInPhysicsHold(CRITICAL_SECTION* cs, HANDLE held);
extern "C" __declspec(dllimport) void StandInPhysicsWork();

namespace
{
	CRITICAL_SECTION g_cs;
	volatile long g_spin = 0;

	__declspec(noinline) void WaitForPhysics()
	{
		EnterCriticalSection(&g_cs);  // never gets it
		LeaveCriticalSection(&g_cs);
	}

	// Says how far the spin has got, so a test can tell a running thread from one left paused.
	DWORD WINAPI Report(void*)
	{
		for (;;) {
			std::printf("spin %ld\n", g_spin);
			std::fflush(stdout);
			Sleep(100);
		}
	}

	__declspec(noinline) void Spin()
	{
		for (;;) g_spin = g_spin + 1;
	}
}

extern "C" __declspec(dllexport) __declspec(noinline) void StandInLockWaitForWork()
{
	HANDLE never = CreateEventW(nullptr, TRUE, FALSE, nullptr);
	StandInPhysicsWork();
	std::printf("ready\n");
	std::fflush(stdout);
	WaitForSingleObject(never, INFINITE);
	std::printf("never\n");
}

extern "C" __declspec(dllexport) __declspec(noinline) void StandInLockUpdate(int spin)
{
	if (spin) {
		std::printf("ready\n");
		std::fflush(stdout);
		CloseHandle(CreateThread(nullptr, 0, Report, nullptr, 0, nullptr));
		Spin();
	}
	InitializeCriticalSection(&g_cs);
	HANDLE held = CreateEventW(nullptr, TRUE, FALSE, nullptr);
	StandInPhysicsHold(&g_cs, held);
	WaitForSingleObject(held, INFINITE);
	std::printf("ready\n");
	std::fflush(stdout);
	WaitForPhysics();
	std::printf("never\n");
}
