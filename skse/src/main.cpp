// ModRewindRunRecorder - SKSE plugin
// Writes what happened during each game run into ModRewind's data\runs folder when the app has said where that is,
// else to Documents\My Games\<game>\ModRewind\runs\, one
// file per run, for the ModRewind app to judge later. The plugin judges nothing itself.
// Format and reasons: ../../TECHNICAL.md ("Run recorder").

#include "PCH.h"

#include "core/game_folder.h"
#include "core/json_line.h"
#include "core/load_hooks.h"
#include "core/load_times.h"
#include "core/platform.h"
#include "core/quit_hook.h"
#include "core/recorder.h"
#include "core/run_writer.h"
#include "core/settings.h"

#include <atomic>
#include <fstream>
#include <stdexcept>

SKSEPluginInfo(
    .Version = { MODREWIND_VERSION_MAJOR, MODREWIND_VERSION_MINOR, MODREWIND_VERSION_PATCH, 0 },  // CMakeLists.txt project()
    .Name = "ModRewindRunRecorder",
    .Author = "awesmdiver", )

namespace
{
    constexpr int         kSchema = 1;
    constexpr const char* kPluginVersion = MODREWIND_VERSION_STRING;  // CMakeLists.txt project()

    // Created once and never freed: the process exit tears the threads down, and a destructor
    // running then could wait forever on a thread that no longer exists.
    mm::RunWriter* g_writer = nullptr;
    mm::Recorder*  g_recorder = nullptr;
    mm::LoadTimes* g_loads = nullptr;  // null with LoadTimes=0

    std::atomic<void*> g_gameWindow{ nullptr };
    std::string        g_pendingLoad;  // main thread only
    int                g_mainMenuCount = 0;  // main thread only

    mm::JsonLine Line(std::string_view a_event)
    {
        return mm::JsonLine(a_event, mm::UnixNowMs());
    }

    void Milestone(mm::JsonLine&& a_line)
    {
        if (g_recorder) {
            g_recorder->Milestone(a_line.Finish());
        }
    }

    void MarkProgress()
    {
        if (g_recorder) {
            g_recorder->MarkProgress();
        }
    }

    // ---------------------------------------------------------------- the main-thread ping

    // Runs on the main thread when it gets round to its SKSE task queue. Kept tiny: a clock read,
    // two flag reads and, at most once per run, one queued line.
    void OnPingUnsafe();

    void OnPing()
    {
        try {
            OnPingUnsafe();
        } catch (...) {
        }
    }

    void OnPingUnsafe()
    {
        MarkProgress();
        const auto main = RE::Main::GetSingleton();
        if (!main) {
            return;
        }
        if (!g_gameWindow.load() && main->wnd) {
            g_gameWindow = reinterpret_cast<void*>(main->wnd);
        }
        if (main->quitGame) {
            g_recorder->NoteQuitStarted("quit_game_flag");
        }
    }

    void RequestPing()
    {
        if (const auto tasks = SKSE::GetTaskInterface()) {
            tasks->AddTask([]() { OnPing(); });
        } else {
            throw std::runtime_error("no task interface");  // the recorder un-marks the ping
        }
    }

    // ---------------------------------------------------------------- game events

    class MenuWatcher : public RE::BSTEventSink<RE::MenuOpenCloseEvent>
    {
    public:
        static MenuWatcher* GetSingleton()
        {
            static MenuWatcher singleton;
            return &singleton;
        }

        RE::BSEventNotifyControl ProcessEvent(const RE::MenuOpenCloseEvent* a_event,
            RE::BSTEventSource<RE::MenuOpenCloseEvent>*) override
        {
            MarkProgress();
            if (!a_event || !g_recorder) {
                return RE::BSEventNotifyControl::kContinue;
            }
            try {
                OnMenu(*a_event);
            } catch (...) {
            }
            return RE::BSEventNotifyControl::kContinue;
        }

    private:
        static void OnMenu(const RE::MenuOpenCloseEvent& e)
        {
            const auto a_event = &e;
            if (a_event->menuName == RE::LoadingMenu::MENU_NAME) {
                g_recorder->SetLoading(a_event->opening);
            } else if (a_event->opening && a_event->menuName == RE::MainMenu::MENU_NAME) {
                // The first opening is the "made it past start-up" signal the hang watchdog uses
                // (its TECHNICAL.md, "Why the Main Menu, not an SKSE message"). Later openings
                // are quit-to-main-menu, recorded too so the app sees them.
                ++g_mainMenuCount;
                Milestone(std::move(Line("main_menu").Int("count", g_mainMenuCount)));
                if (g_loads) {
                    g_loads->FinishStartup();  // the first time: every file and mod, in one line
                }
                if (g_recorder->GetPhase() == mm::Phase::kStarting) {
                    g_recorder->SetPhase(mm::Phase::kPlaying);
                }
            }
        }
    };

    // Without the menu events there is no main_menu or loading line, so no freeze or stutter is
    // ever noted. The game's UI may not exist yet at the first try: asked again on later messages.
    void WatchMenus(bool a_lastTry)
    {
        static bool watching = false;
        if (watching) {
            return;
        }
        if (const auto ui = RE::UI::GetSingleton()) {
            ui->AddEventSink(MenuWatcher::GetSingleton());
            watching = true;
        } else if (a_lastTry) {
            SKSE::log::warn("No menu events from the game: freezes and stutters are not noted this run");
        }
    }

    void InstallShutdownHook();

    std::string SaveName(const SKSE::MessagingInterface::Message* a_msg)
    {
        if (!a_msg->data || a_msg->dataLen == 0) {
            return {};
        }
        const auto text = static_cast<const char*>(a_msg->data);
        return std::string(text, ::strnlen(text, a_msg->dataLen));
    }

    void OnSKSEMessage(SKSE::MessagingInterface::Message* a_msg)
    {
        MarkProgress();
        if (!g_recorder) {
            return;
        }
        try {
            switch (a_msg->type) {
            case SKSE::MessagingInterface::kPostLoad:
            case SKSE::MessagingInterface::kInputLoaded:
                WatchMenus(false);
                break;
            case SKSE::MessagingInterface::kDataLoaded:
                Milestone(Line("data_loaded"));
                WatchMenus(true);
                // This late so another mod that patched the same call while loading is already
                // there, and is passed on to rather than writing over us.
                InstallShutdownHook();
                break;
            case SKSE::MessagingInterface::kNewGame:
                Milestone(Line("new_game"));
                break;
            case SKSE::MessagingInterface::kPreLoadGame:
                g_pendingLoad = SaveName(a_msg);
                Milestone(std::move(Line("save_loading").Str("save", g_pendingLoad)));
                break;
            case SKSE::MessagingInterface::kPostLoadGame:
                // For this message SKSE passes the result itself in the data pointer.
                Milestone(std::move(Line("save_loaded").Str("save", g_pendingLoad).Bool("ok", a_msg->data != nullptr)));
                g_pendingLoad.clear();
                break;
            case SKSE::MessagingInterface::kSaveGame:
                Milestone(std::move(Line("save_made").Str("save", SaveName(a_msg))));
                break;
            default:
                break;
            }
        } catch (...) {
            // A lost line is fine; a broken game is not.
        }
    }

    // ---------------------------------------------------------------- start-up

    // <Documents>\My Games\<game>, where SKSE writes skse64.log. Built here rather than taken from
    // SKSE::log::log_directory(), which reads the folder name from a game address that holds
    // "Skyrim.INI" on AE 1.6.1170 (TECHNICAL.md, "Where the files go").
    std::optional<std::filesystem::path> GameFolder()
    {
        const auto docs = mm::DocumentsFolder();
        if (docs.empty()) {
            return std::nullopt;
        }
        auto edition = mm::GameEdition::kSteam;
        if (REL::Module::IsVR()) {
            edition = mm::GameEdition::kVr;
        } else if (mm::LooksLikeGogInstall(mm::ExePath().parent_path())) {
            edition = mm::GameEdition::kGog;
        }
        return mm::MyGamesFolder(docs, edition);
    }

    void InitializeLog()
    {
        const auto game = GameFolder();
        if (!game) {
            return;
        }
        const auto dir = *game / "SKSE";
        std::error_code ec;
        std::filesystem::create_directories(dir, ec);
        // Opened by its wide path: turning it into the old Windows code page throws for a user name
        // outside it. Never freed, so the log stays usable until the process is gone.
        static auto* file = new std::ofstream(dir / L"ModRewindRunRecorder.log", std::ios::binary | std::ios::trunc);
        if (!file->is_open()) {
            return;
        }
        auto sink = std::make_shared<spdlog::sinks::ostream_sink_mt>(*file, true);
        auto log = std::make_shared<spdlog::logger>("global", std::move(sink));
        log->set_level(spdlog::level::info);
        log->flush_on(spdlog::level::info);
        spdlog::set_default_logger(std::move(log));
        spdlog::set_pattern("[%Y-%m-%d %T] [%l] %v");
    }

    // A path for the log, as UTF-8. Never path.string(), which throws outside the code page.
    std::string Shown(const std::filesystem::path& a_path)
    {
        return mm::WideToUtf8(a_path.native());
    }

    std::unique_ptr<mm::FileSink> OpenRunFile(const std::filesystem::path& a_dir, std::int64_t a_now,
        std::filesystem::path& a_path)
    {
        auto name = mm::RunFileName(a_now, mm::ProcessId());
        for (int attempt = 0; attempt < 5; ++attempt) {
            a_path = a_dir / name;
            if (attempt > 0) {
                a_path.replace_filename(std::filesystem::path(name).stem().wstring() + L"-" +
                                        std::to_wstring(attempt + 1) + L".jsonl");
            }
            unsigned long error = 0;
            if (auto sink = mm::FileSink::Create(a_path, &error)) {
                return sink;
            }
            SKSE::log::warn("Could not create {} (Windows error {})", Shown(a_path), error);
        }
        return nullptr;
    }

    std::int64_t SteadyUs()
    {
        return std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
    }

    std::string RuntimeName()
    {
        if (REL::Module::IsVR()) {
            return "VR";
        }
        return REL::Module::IsAE() ? "AE" : "SE";
    }

    void StartRecording(const SKSE::LoadInterface* a_skse)
    {
        const auto settings = mm::Settings::Load(mm::OwnModuleDir() / "ModRewindRunRecorder.ini");
        if (!settings.enabled) {
            SKSE::log::info("Turned off in ModRewindRunRecorder.ini (Enabled=0)");
            return;
        }

        const auto now = mm::UnixNowMs();
        std::filesystem::path runPath;
        std::unique_ptr<mm::FileSink> sink;
        // ModRewind's own folder when the app has said where it is and a file can really be made there.
        if (const auto asked = mm::AppDiaryFolder(); !asked.empty()) {
            sink = OpenRunFile(asked, now, runPath);
            if (!sink) {
                SKSE::log::warn("Could not write in ModRewind's folder {}; writing in Documents", Shown(asked));
            }
        }
        if (!sink) {
            const auto game = GameFolder();  // Documents\My Games\<game>
            if (!game) {
                SKSE::log::error("Could not find the Documents folder; not recording this run");
                return;
            }
            const auto runsDir = *game / "ModRewind" / "runs";
            std::error_code ec;
            std::filesystem::create_directories(runsDir, ec);
            sink = OpenRunFile(runsDir, now, runPath);
            if (!sink) {
                SKSE::log::error("Could not create a run file in {}; not recording this run", Shown(runsDir));
                return;
            }
        }

        g_writer = new mm::RunWriter(std::move(sink), settings.maxRunFileMB * 1024ULL * 1024ULL);

        const auto exe = mm::ExePath();
        g_writer->Write(mm::JsonLine("run_started", now)
                            .Int("schema", kSchema)
                            .Str("plugin_version", kPluginVersion)
                            .Int("pid", mm::ProcessId())
                            .Str("game_version", REL::Module::get().version().string("."))
                            .Str("runtime", RuntimeName())
                            .Str("game_path", mm::WideToUtf8(exe.native()))
                            .Str("skse_version", REL::Version::unpack(a_skse->SKSEVersion()).string("."))
                            .Int("heartbeat_s", settings.heartbeatSeconds)
                            .Int("stop_after_s", settings.stopAfterSeconds)
                            .Int("slow_load_s", settings.slowLoadSeconds)
                            .Int("stutter_ms", settings.stutterMs)
                            .Finish(),
            mm::LineKind::kMilestone);

        mm::RecorderHooks hooks;
        hooks.steadyMs = &mm::SteadyMs;
        hooks.wallMs = &mm::UnixNowMs;
        hooks.requestPing = &RequestPing;
        hooks.window = []() { return mm::QueryWindow(g_gameWindow.load()); };
        // Read from the writer thread: once the game starts quitting its main thread may never
        // run our ping again. One bool in a game object that lives as long as the process.
        hooks.quitRequested = []() {
            const auto main = RE::Main::GetSingleton();
            return main && main->quitGame;
        };

        if (settings.loadTimes) {
            // Beside the run file, same name: what is loading right now.
            auto* now_ = new mm::NowFile(std::filesystem::path(runPath).replace_extension(L".now"));
            g_loads = new mm::LoadTimes({ &SteadyUs, &mm::UnixNowMs }, now_, [](std::string a_line) {
                if (g_recorder) {
                    g_recorder->Milestone(std::move(a_line));
                }
            });
            hooks.busy = []() { return g_loads->Current(); };
        }

        g_recorder = new mm::Recorder(*g_writer, settings, std::move(hooks));
        g_recorder->Start();
        SKSE::log::info("Recording this run to {}", Shown(runPath));
    }
}

// ---------------------------------------------------------------- the game's own shutdown

// WinMain calls Main::Shutdown once its main loop ends after a normal quit (Quit to desktop, the
// console's qqq). SSE Engine Fixes' "safe exit" (bSafeExit, on by default) replaces that call with
// one that ends the process outright (TerminateProcess), so DllMain never runs and the run never
// got its last line. This hook sits on the same call and passes on to whatever is there (the
// game's own Shutdown, or Engine Fixes' replacement when it patched first, which it does: it
// loads through its preloader before SKSE plugins). It writes "clean_quit" first, on the main
// thread, with every thread still alive.
//
// Where the call is comes from a short list of game versions with a published source
// (core/quit_hook.cpp). Any other version is left untouched.
namespace
{
    struct ShutdownHook
    {
        static std::uintptr_t Thunk(std::uintptr_t a1, std::uintptr_t a2, std::uintptr_t a3, std::uintptr_t a4)
        {
            try {
                if (g_recorder) {
                    g_recorder->NoteQuitStarted("game_shutdown");
                    g_recorder->Shutdown(Line("clean_quit").Str("via", "game_shutdown").Finish());
                }
            } catch (...) {
            }
            return original(a1, a2, a3, a4);
        }

        static inline REL::Relocation<std::uintptr_t(std::uintptr_t, std::uintptr_t, std::uintptr_t, std::uintptr_t)> original;
    };

    std::uintptr_t g_quitCall = 0;  // 0: no hook on this game, or already installed

    // At load: is this a game version we know, and room for the jump (SKSE hands that out while
    // plugins load).
    void PrepareShutdownHook()
    {
        const auto version = REL::Module::get().version();
        const auto offset = mm::QuitHookOffset(version[0], version[1], version[2], REL::Module::IsVR());
        if (!offset) {
            SKSE::log::info("Quit hook: not used on this game version (no checked address); the quit flag is still watched");
            return;
        }
        const REL::Relocation<std::uintptr_t> winMain{ REL::RelocationID(35545, 36544) };
        g_quitCall = winMain.address() + *offset;
    }

    void InstallShutdownHook()
    {
        const auto site = std::exchange(g_quitCall, 0);
        if (!site) {
            return;
        }
        if (!mm::IsCallToCode(reinterpret_cast<const void*>(site))) {
            SKSE::log::warn("Quit hook: not installed (that spot is not the expected call); the quit flag is still watched");
            return;
        }
        ShutdownHook::original = SKSE::GetTrampoline().write_call<5>(site, ShutdownHook::Thunk);
        SKSE::log::info("Quit hook installed");
    }
}

// ---------------------------------------------------------------- what is loading

// Idea and the per-file call: SKSE Load Time Profiler (core/load_hooks.h has its notice).
namespace
{
    struct FileLoadHook
    {
        // (data handler, plugin file, flag); four are passed on so nothing is lost either way.
        static std::uintptr_t Thunk(std::uintptr_t a1, RE::TESFile* a_file, std::uintptr_t a3, std::uintptr_t a4)
        {
            std::string_view name;
            if (a_file) {
                name = { a_file->fileName, ::strnlen(a_file->fileName, sizeof(a_file->fileName)) };
            }
            g_loads->Begin(mm::LoadKind::kFile, name);
            const auto result = original(a1, a_file, a3, a4);
            g_loads->End();
            return result;
        }

        static inline REL::Relocation<std::uintptr_t(std::uintptr_t, RE::TESFile*, std::uintptr_t, std::uintptr_t)> original;
    };

    void InstallFileLoadHook()
    {
        const auto version = REL::Module::get().version();
        if (!mm::FileLoadHookKnown(version[0], version[1], version[2], REL::Module::IsVR())) {
            SKSE::log::info("Load times: plugin files are not timed on this game version (no checked address)");
            return;
        }
        const auto text = REL::Module::get().segment(REL::Segment::textx);
        const auto at = mm::FindFileLoadCall(reinterpret_cast<const std::uint8_t*>(text.address()), text.size());
        if (!at || !mm::IsCallToCode(reinterpret_cast<const void*>(text.address() + *at))) {
            SKSE::log::warn("Load times: plugin files are not timed (the game's code is not as expected there)");
            return;
        }
        FileLoadHook::original = SKSE::GetTrampoline().write_call<5>(text.address() + *at, FileLoadHook::Thunk);
        SKSE::log::info("Load times: timing plugin files");
    }

    const char* MessageName(std::uint32_t a_type)
    {
        static constexpr const char* kNames[] = { "PostLoad", "PostPostLoad", "PreLoadGame", "PostLoadGame", "SaveGame",
            "DeleteGame", "InputLoaded", "NewGame", "DataLoaded" };
        return a_type < std::size(kNames) ? kNames[a_type] : "";
    }

    void InstallListenerTiming(const SKSE::LoadInterface* a_skse)
    {
        const auto table = static_cast<mm::MessagingTable*>(a_skse->QueryInterface(SKSE::LoadInterface::kMessaging));
        mm::ListenerTimer timer;
        timer.begin = [](const char* a_module, std::uint32_t a_message) {
            g_loads->Begin(mm::LoadKind::kMod, a_module, MessageName(a_message));
        };
        timer.end = []() { g_loads->End(); };
        if (mm::WrapListeners(table, timer)) {
            SKSE::log::info("Load times: timing SKSE mods' message handlers");
        } else {
            SKSE::log::warn("Load times: SKSE mods are not timed (SKSE's messaging is not as expected)");
        }
    }
}

// The last line of a run, called from DllMain (dllmain.cpp) while the process is ending normally
// (the game quitting, or anything else that ends it through ExitProcess). It does not run when the
// process is killed outright (Task Manager, most crash handlers), which is exactly the difference
// the app needs.
void ModRewindOnProcessExit() noexcept
{
    if (!g_recorder) {
        return;
    }
    try {
        // "clean_quit" only after the game itself started quitting; an exit without that (another
        // mod calling exit, a crash handler that exits politely) is recorded as what it is, and the
        // app decides. Nothing when the game's own shutdown already wrote the last line.
        char       line[96];  // no memory allocation here: Windows is unloading the game
        const auto size = mm::ExitLine(line, sizeof(line), g_recorder->QuitStarted());
        if (size > 0) {
            g_recorder->Final({ line, size });
        }
    } catch (...) {
    }
}

SKSEPluginLoad(const SKSE::LoadInterface* a_skse)
{
    try {
        InitializeLog();
    } catch (...) {
        // No log file; the recording does not need it.
    }
    SKSE::Init(a_skse);
    SKSE::log::info("ModRewindRunRecorder {} by awesmdiver", kPluginVersion);

    try {
        StartRecording(a_skse);
        if (g_recorder) {
            SKSE::AllocTrampoline(2 * 14);  // the file load hook and the quit hook
            PrepareShutdownHook();
        }
    } catch (const std::exception& e) {
        SKSE::log::error("Not recording this run: {}", e.what());
    } catch (...) {
        SKSE::log::error("Not recording this run");
    }

    const auto messages = SKSE::GetMessagingInterface();
    if (!messages || !messages->RegisterListener(OnSKSEMessage)) {
        SKSE::log::error("No messages from SKSE: freezes, saves and loads are not noted this run");
    }
    // After our own listener, which is not timed. Never let either stop the game from starting.
    if (g_loads) {
        try {
            InstallListenerTiming(a_skse);
            InstallFileLoadHook();
        } catch (const std::exception& e) {
            SKSE::log::warn("Load times: not timing ({})", e.what());
        } catch (...) {
        }
    }
    return true;
}
