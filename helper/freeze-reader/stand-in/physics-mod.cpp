// StandInPhysicsMod.dll: plays a mod whose thread holds a lock and never lets it go. Test only, never shipped.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

namespace
{
	struct Args
	{
		CRITICAL_SECTION* cs;
		HANDLE held;
	};
	Args g_args;

	__declspec(noinline) void Simulate()
	{
		Sleep(INFINITE);
	}

	volatile long g_work = 0;

	DWORD WINAPI Worker(void*)
	{
		for (;;) g_work = g_work + 1;
	}

	DWORD WINAPI Holder(void*)
	{
		EnterCriticalSection(g_args.cs);
		SetEvent(g_args.held);
		Simulate();
		return 0;
	}
}

extern "C" __declspec(dllexport) void StandInPhysicsWork()
{
	CloseHandle(CreateThread(nullptr, 0, Worker, nullptr, 0, nullptr));
}

extern "C" __declspec(dllexport) void StandInPhysicsHold(CRITICAL_SECTION* cs, HANDLE held)
{
	g_args = { cs, held };
	CloseHandle(CreateThread(nullptr, 0, Holder, nullptr, 0, nullptr));
}
