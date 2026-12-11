// Test only (tests/test-unwind.js): a stand-in game for the dump reader. It faults a few calls deep, writes its own
// small crash dump (as Windows' crash data is: no code, no unwind tables), says "ready" and waits, still loaded, until
// its input closes. A second thread waits at the same depth in the same functions.   modrewind-dump-stand-in.exe <out.dmp>
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dbghelp.h>

#include <cstdio>

namespace
{
	const wchar_t* g_out = nullptr;

	LONG Write(EXCEPTION_POINTERS* at)
	{
		HANDLE f = CreateFileW(g_out, GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr);
		if (f == INVALID_HANDLE_VALUE) return EXCEPTION_EXECUTE_HANDLER;
		MINIDUMP_EXCEPTION_INFORMATION info{ GetCurrentThreadId(), at, FALSE };
		MiniDumpWriteDump(GetCurrentProcess(), GetCurrentProcessId(), f, MiniDumpNormal, &info, nullptr, nullptr);
		CloseHandle(f);
		return EXCEPTION_EXECUTE_HANDLER;
	}

	volatile int* g_nowhere = nullptr;
	volatile char g_sink = 0;
	DWORD g_main = 0;
	HANDLE g_there = nullptr;

	// Each keeps room on the stack and has work left after its call, so none is folded into its caller.
	__declspec(noinline) void Fault()
	{
		volatile char room[200] = {};
		if (GetCurrentThreadId() != g_main) {
			SetEvent(g_there);
			Sleep(INFINITE);
		}
		*g_nowhere = room[1];
		g_sink = room[2];
	}
	__declspec(noinline) void Third()
	{
		volatile char room[168] = {};
		Fault();
		g_sink = room[3];
	}
	__declspec(noinline) void Second()
	{
		volatile char room[136] = {};
		Third();
		g_sink = room[4];
	}
	__declspec(noinline) void First()
	{
		volatile char room[104] = {};
		Second();
		g_sink = room[5];
	}
	DWORD WINAPI Alongside(LPVOID)
	{
		First();
		return 0;
	}
}

int wmain(int argc, wchar_t** argv)
{
	if (argc < 2) return 1;
	g_out = argv[1];
	g_main = GetCurrentThreadId();
	g_there = CreateEventW(nullptr, TRUE, FALSE, nullptr);
	CreateThread(nullptr, 0, Alongside, nullptr, 0, nullptr);
	WaitForSingleObject(g_there, 10000);
	__try {
		First();
	} __except (Write(GetExceptionInformation())) {
	}
	std::puts("ready");
	std::fflush(stdout);
	while (std::getchar() != EOF) {
	}
	return 0;
}
