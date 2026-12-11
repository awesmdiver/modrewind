# ModRewind: technical notes

Maintainer-facing. What a player sees is in `README.md`; the plan and the decisions behind it are kept by the maintainer.

## Run recorder (SKSE plugin, `skse/`)

A small SKSE plugin, `000ModRewindRunRecorder.dll` (1.2.0; `ModRewindRunRecorder.dll` before), that writes what
happened during each game run.
**It judges nothing**: the app reads the file later and decides good run, crash, freeze or "Result
unknown" (build plan, "Words used the same way everywhere").

### Supported games

| Runtime | Status |
| :--- | :--- |
| Skyrim SE 1.5.97 | Supported |
| Skyrim AE 1.6.x (current Steam build, incl. 1.6.1170) | Supported |
| Skyrim VR | Built in (CommonLibSSE-NG with SE, AE and VR on), **untested** |

One DLL for all of them: CommonLibSSE-NG v3.7.0 with the version-independent plugin declaration, so
it finds game addresses through **Address Library for SKSE Plugins**, which the player must have
installed (almost every modded setup does). The game version and runtime are written on the first
line of every run file.

### Where the files go

`run-<UTC start>Z-pid<pid>.jsonl`, in ModRewind's own `data\runs` since plugin 1.0.0, else in
`<Documents>\My Games\<game>\ModRewind\runs`.

- **ModRewind's folder:** the installed app writes `HKCU\Software\ModRewind`, value `DiaryFolder`
  (`lib/storage.js` `point`). The plugin uses it (`mm::AppDiaryFolder`) only when it is the full path of a folder that
  is there and a file can really be made in it; otherwise it writes in Documents, and the app says so
  (`diaryElsewhere`). Uninstall removes the value. A copy of the app run from the source never sets it.

- `<Documents>` comes from `SHGetKnownFolderPath(FOLDERID_Documents)` (`mm::DocumentsFolder()`), so a
  moved or OneDrive Documents folder works.
- `<game>` is the folder SKSE itself writes `skse64.log` to: `Skyrim VR` for VR, `Skyrim Special Edition
  GOG` when the game folder has `Galaxy64.dll` and no `steam_api64.dll`, otherwise `Skyrim Special
  Edition` (SE and AE). Fixed names (`core/game_folder.*`), not CommonLibSSE-NG's `log_directory()`: that
  reads the name from a game address (`RELOCATION_ID(508778, 380738)`) which holds `"Skyrim.INI"` on AE
  1.6.1170, so 1.0.0 wrote to `My Games\Skyrim.INI` (the app still reads there, see "Where data comes from").
- One file per run, created with `CREATE_NEW` (never overwrites; a clash gets `-2`, `-3`...).
  **Old run files are kept**; cleaning them up is the app's job.
- Opened shared for reading, so the app can read a run file while the game is still running.
- Before the rename to ModRewind (2026-12-03) the folder was `ModMender\runs`. The app reads those runs where they
  are, after the new folders (`paths.js` `runsFolders`); nothing is moved, since the page is built from the run files.

The plugin's own log: `<Documents>\My Games\<game>\SKSE\ModRewindRunRecorder.log`.

### File format (schema 1)

One JSON object per line (JSON Lines), UTF-8, `\n` endings. Every line has:

| Field | Meaning |
| :--- | :--- |
| `seq` | Line number in this file, from 1, in the order lines reached the file |
| `t` | Wall-clock time, UTC, `2026-12-02T15:30:12.345Z` |
| `event` | What happened (below) |

The **first line** is always `run_started` and carries `schema` (currently `1`). A reader checks
`schema` first and treats a higher number it does not know as "can't read this run" rather than
guessing. Fields are only ever added within a schema number; a removal or a change of meaning bumps
it.

| `event` | Extra fields | Written when |
| :--- | :--- | :--- |
| `run_started` | `schema`, `plugin_version`, `pid`, `game_version` (`1.6.1170.0`), `runtime` (`SE`/`AE`/`VR`), `game_path` (the exe), `skse_version`, `heartbeat_s`, `stop_after_s`, `slow_load_s`, `stutter_ms` (1.1.0) | The plugin loads (SKSE start-up) |
| `data_loaded` | | SKSE `kDataLoaded`: all plugins' records are loaded |
| `main_menu` | `count` (1 = first time this run) | The Main Menu opens. `count` > 1 is a quit-to-main-menu |
| `new_game` | | SKSE `kNewGame` |
| `save_loaded` | `save` (file name, no extension), `ok` (bool) | SKSE `kPostLoadGame`; the name comes from `kPreLoadGame` |
| `save_loading` (1.2.0) | `save` | SKSE `kPreLoadGame` |
| `slow_item` (1.2.0) | `kind` (`file`/`mod`), `name`, `ms`, `message` (mods: which SKSE message) | A plugin file or a mod's message handler took 2 s or more. At most 100 a run |
| `load_times` (1.2.0) | `files`, `mods`: lists of `[name, ms]` | The first Main Menu: everything timed up to then |
| `save_made` | `save` | SKSE `kSaveGame` (any save the game makes through its save path) |
| `heartbeat` | `since_moved_ms`, `phase` (`starting`/`playing`/`quitting`), `loading`, `minimised`, `background` | Every `HeartbeatSeconds` (default 5) |
| `stopped` | `stopped_at` (time of the last move, or the end of the last loading screen if later), `since_moved_ms` (from that same point), `loading` (always `false` since the loading add-on, kept for the format), `minimised`, `background` | The main thread has not moved for `StopAfterSeconds` (default 10), **outside a loading screen** |
| `moving_again` | `stop_ms` (how long the stop lasted), `loading`, `minimised`, `background` | The main thread moves again after a `stopped` |
| `loading_started` | | The Loading Menu opens |
| `loading_ended` | `duration_ms` (how long the loading screen was up) | The Loading Menu closes |
| `slow_load` | `since_moved_ms`, `loading_for_ms`, `minimised`, `background` | The main thread has been quiet for `SlowLoadSeconds` (default 60) **during** a loading screen. At most one per loading screen |
| `stutter` (1.1.0) | `stutter_ms` (how long the main thread was stuck), `ended_at` (when it moved again), `also` (more stutters in the same 5 s, not written on their own), `phase`, `loading` (always `false`), `minimised`, `background` | The main thread was stuck for at least `StutterMs` (default 1000) and moved again **without** a `stopped`, outside a loading screen, between the first Main Menu and `quit_started`. At most one line per 5 s (see "Stutters" below) |
| `budget_reached` | `budget_bytes` | The file reached `MaxRunFileMB`; heartbeats stop, other lines continue |
| `quit_started` | `via` (`quit_game_flag` or `game_shutdown`) | The game set its own "quit" flag (`RE::Main::quitGame`, read by the writer thread every tick), or reached its own shutdown: it is beginning to close |
| `clean_quit` | `via` (`game_shutdown`, or none from process exit) | The game reached its own shutdown (the hook below), or the process is ending normally (`DLL_PROCESS_DETACH`) **after** `quit_started` |
| `process_exit` | | The process is ending normally but the game never set its quit flag (another mod or a crash handler called `exit`) |

`minimised` and `background` are `null` until the game window is known. `background` means another
program's window has the focus. Since 1.2.0, `heartbeat`, `stopped` and `slow_load` also carry `busy_kind`, `busy` and
`busy_for_ms` when something was being loaded at that moment.

### What is loading, and how long it took (1.2.0)

Ported in part from SKSE Load Time Profiler (`core/load_hooks.h`); `LoadTimes=0` leaves both hooks out.

- **Plugin files:** a call hook where the game reads one plugin file. The place is found by the instructions around
  the call (`FindFileLoadCall`), only on 1.6.1170 and 1.7.104, and only when there is exactly one; checked in both
  games' files (call at RVA `0x1B9A03` and `0x1BEFB3`; 1.6.1170's is Address Library 13753+0x323). Anything else:
  one log line, no hook. A hook already on the call is chained.
- **SKSE mods:** SKSE's `RegisterListener` is replaced, so each handler for SKSE's messages is timed. The
  replacement **jumps** on to whatever was there (`register_hook.asm`), so a profiler wrapped before us still sees
  the mod as its caller; one wrapped after us calls us, and the mod is then found further up the stack.
- **Load order is why the DLL is `000…`:** SKSE loads by file name, and a listener registered before ours cannot be
  seen. With the old name 215 of 436 plugins on a large setup loaded before it.
- **Not seen:** the time a DLL spends in its own load; mods' messages to each other; a plugin sorting before `000M`;
  a mod that kept its own copy of the register function; opening and closing plugin files (the profiler counts those
  too, so its per-file times are a little higher).
- **Cost:** nothing is written per item. The current one is copied into a mapped 512-byte file beside the run file
  (`<run>.now`), which Windows writes out even when the game dies. Measured on the build PC: 0.7 µs an item, 3 ms to
  build the summary of 10,000.
- **The app** (`run-stage.js`): one stage per run and per stop (`starting`, `main_menu`, `new_game`,
  `loading_save`, `playing`, `closing`; `doing` is its words), the busy item, and new game and save load times as a
  whole (`gameLoads`; a save load of 24.7 s matched the profiler's 24.7 s). Two copies of the plugin in one game give
  two run files: the newer one is kept (`onePerGame`).
- **Never the lead:** our frames are on the stack while a file or handler runs. With the game or a mod below them they
  are `passedOn` (crash facts) or skipped (freeze clues).

Example:

```json
{"seq":1,"t":"2026-12-02T15:30:12.345Z","event":"run_started","schema":1,"plugin_version":"1.0.0","pid":4321,"game_version":"1.6.1170.0","runtime":"AE","game_path":"E:\\Games\\Skyrim Special Edition\\SkyrimSE.exe","skse_version":"2.2.6.0","heartbeat_s":5,"stop_after_s":10,"slow_load_s":60}
{"seq":2,"t":"2026-12-02T15:30:31.002Z","event":"data_loaded"}
{"seq":3,"t":"2026-12-02T15:30:40.511Z","event":"main_menu","count":1}
{"seq":9,"t":"2026-12-02T15:31:02.870Z","event":"save_loaded","save":"Save 12 - Lydia  Whiterun  01.22.31","ok":true}
{"seq":40,"t":"2026-12-02T15:34:00.120Z","event":"stopped","stopped_at":"2026-12-02T15:33:50.020Z","since_moved_ms":10100,"loading":false,"minimised":false,"background":false}
{"seq":44,"t":"2026-12-02T15:34:25.300Z","event":"moving_again","stop_ms":35200,"loading":false,"minimised":false,"background":false}
{"seq":80,"t":"2026-12-02T15:40:11.000Z","event":"quit_started","via":"quit_game_flag"}
{"seq":81,"t":"2026-12-02T15:40:12.400Z","event":"clean_quit"}
```

#### Reading rule (the app must follow it)

A line counts only when it ends with `\n` and parses as a JSON object. **Skip any other line, not
just the last one.** A crash can leave a torn last line; at process exit the final line is written
with a leading `\n` when the writer thread may have died mid-write, so a torn fragment can also sit
just before `clean_quit`. `ReadCompleteLines()` in `skse/src/core/run_writer.cpp` is the reference
and the unit tests hold the plugin to it.

**An event the app does not know is skipped** (`run-files.js` `summarise`: its `switch` has no case for it), so a new
event is added within schema 1, never with a schema bump: the `stutter` line (plugin 1.1.0) reads as nothing at all to
an app from before it (`tests/test-stutters.js` checks the rest of the run reads the same with and without it).

### How the heartbeat means something

A heartbeat from a timer alone proves only that the timer runs. So:

- A **writer thread** owns all disk work. Every 250 ms it asks the **main game thread** to run a
  tiny task through SKSE's task queue (`TaskInterface::AddTask`). When the main thread gets to it,
  it records "I moved" (a steady clock read into an atomic). A stuck main thread never runs it.
- Only one such task is asked for at a time, so a long freeze does not pile up tasks. The time asked is stored
  before the "waiting" flag, so an answer from the main thread never reads an earlier question's time.
- **No tasks once the game is quitting** (1.1.1): the game is taking itself apart, and on a game with no quit hook
  nothing else would stop the writer thread. Heartbeats continue; their `since_moved_ms` then only grows, which no
  rule in the app reads after `quit_started`.
- The Main Menu and Loading Menu events are asked for at `kPostLoad`, again at `kInputLoaded` and `kDataLoaded` if the
  game's UI was not there yet; if it never is, the plugin's log says freezes and stutters are not noted.
- The writer compares now with the last move: that is `since_moved_ms`. Crossing
  `StopAfterSeconds` writes one `stopped`; the next move writes one `moving_again` with the stop's
  length (accurate to about 250 ms).
- The clock is `QueryUnbiasedInterruptTime`, which **does not count PC sleep**, so closing a laptop
  lid is not a freeze.
- Stop detection is **armed at the first Main Menu** and **disarmed at `quit_started`**: engine
  start-up (the hang watchdog's territory) and shutdown may take their time. Heartbeats are written
  in every phase.
- Window state comes from `IsIconic` / `GetForegroundWindow` on the game window (`RE::Main::wnd`).
  Neither sends the window a message, so neither can hang on a frozen game. (`IsHungAppWindow` was
  ruled out by the hang watchdog's testing: it missed real hangs and added long delays.)
- **No call stacks.** The plugin never reads stacks inside the game (reading stacks from inside the game risks the
  game itself). Freeze clues are taken from
  outside the game by the app (see "Freeze clues" below), triggered by the plugin's `stopped` line.

**Why 10 seconds for `StopAfterSeconds`:** a normal frame is milliseconds and a few seconds' hitch
(autosave, cell load, shader compile) is common, so anything under about 5 s would fill run files
with noise. Ten seconds is where a player starts calling it a freeze, and short enough that a
freeze that is later killed in Task Manager is still on record before the kill. Range 3 to 600.

#### Loading screens are not freezes

A quiet main thread during a loading screen is normal: a big save, a long cell load or shader
compiling can keep it busy for minutes, and a loading screen that ran past 10 seconds must not read
as a freeze. So (the same rule The Watcher uses):

- While the Loading Menu is open there is **never a `stopped`**. If the main thread stays quiet
  for `SlowLoadSeconds` (default 60, range 10 to 3600) the run file gets **one `slow_load`** for
  that loading screen and nothing more. A slow load is evidence for the app ("this load was very
  slow"), not a result.
- `stopped` is only for gameplay and menus outside loading. When a loading screen closes, its clock
  starts again from the later of the last move and the load's end, so time spent loading never
  counts towards a stop (and never shows in `stopped_at` or `stop_ms`). A game that freezes the
  moment a load ends still gets its `stopped` after `StopAfterSeconds`.
- 60 seconds: long enough that ordinary loads in a big load order never trigger it, short enough
  that a load that is truly stuck is on record before the player gives up and kills the game.
- `loading_started` and `loading_ended` (with `duration_ms`) are written for every loading
  screen, so the app sees every load and how long it took. A repeated open or close for the same
  screen is written once.
- **Less work while loading:** the heartbeat keeps its pace, but the main thread is asked to check
  in once a second instead of four times, and milestone lines skip the force-to-disk step while the
  disk is busy with the game's own reads (they still reach Windows at once, so a game crash loses
  nothing; the `loading_ended` line is forced to disk and carries them with it). The plugin has no
  heavier work (no sampling, no stacks) to pause.

##### The pause before a new game or save load (`lib/stuck-load.js` `stillStarting`)

Skyrim can stand still for 20 to 30 s after a new game or a save load begins, before the loading screen opens, so the
plugin writes `stopped` (measured on real runs). No plugin change.

- **Which stops** (`run-files.js`, `loadStart`): one that began from 5 s before to 30 s after a `new_game` or a
  `save_loaded` with `ok: false` (written as some loads begin), with no `loading_ended` or `moving_again` in between.
- **Not a freeze until it has lasted 60 s** (`LOAD_START_PAUSE_MS`): no notice, no freeze reader, no Froze label. The
  time is counted to the run's last line (heartbeats go on while the game is stuck), or to when a game that stopped
  writing was last seen running; that second case is only noticed after 2 minutes.
- A crash record wins at once, as always. A game closed within the minute reads **Result unknown**, never Froze or
  Closed normally.

##### A stuck loading screen (the app's rule, `lib/stuck-load.js`)

The plugin writes no `stopped` on a loading screen, so a load that never ends is found by the app from the heartbeats.
No plugin change: it works with the installed plugin and on old run files. Two rules; whichever is met first.

**Quiet.** A loading screen is **stuck** when it has not ended, the game was not quitting or minimised, and the main
thread has not moved (`since_moved_ms`) for the limit:

| Loading screen | Limit | Never above |
| :--- | :--- | :--- |
| After the first main menu (saves, doors, fast travel) | 3 minutes | 10 minutes |
| Before it (the game starting up) | 10 minutes | 20 minutes |

The limit is also never under **twice** the longest quiet stretch in a loading screen that *did* end, of the same kind,
in this run or an earlier one, so a slow PC gets more room. Only earlier loads count, so an old run's answer never
changes.

**Why these numbers** (the director's 40 real runs, 2026-12-03 to 10, 92 finished loading screens): after the main
menu the longest quiet stretch of a load that ended was 79 s; while starting up it was 190 s (a 308 s load). The one
stuck load (2026-12-10) had been quiet 284 s when the main thread moved once, then went quiet again until the game was
ended. At 3 minutes that run is the only one flagged.

**Length.** An endless loading screen can leave the main thread moving now and then, which the quiet rule never sees.
So a loading screen is also stuck when it has been up, with the game in the foreground, for:

| Loading screen | Limit | Never above |
| :--- | :--- | :--- |
| After the first main menu | 8 minutes | 15 minutes |
| Before it | 15 minutes | 30 minutes |

The limit is never under **2.5 times** the longest finished load of that kind (this run or an earlier one). Not counted:
minimised or background time (Skyrim may be paused), and more than 60 s of any one gap between heartbeats (a sleeping
PC). Nothing is claimed after a `save_made` inside the load (its end line was lost), and a second `loading_started`
starts the clock again. Far more patient than the review's 5 minutes: a wrong "frozen" is worse than a late one, and
5 minutes is under the 308 s a real start-up load took. Measured by replaying real runs. Not proven: that a real endless loading screen keeps the main
thread moving (in the real runs, finished loads were quiet for nearly their whole length).

- Found by length: the stop has `longLoad: true`, `at` = the start of the load, and its freeze clues are Possible at
  most (the main thread was still moving).
- A stuck load is added to `run.stops` (`stuckLoad: true`, `loading: false`, `at` = the last move), so it is judged
  **Froze**, gets freeze checks and the notice, and See why dates it from the last move.
- One move inside the same loading screen does not end it: the same freeze until `loading_ended`.
- A loading screen that ends after all was only slow: no stop is kept, and the notice closes.

#### Stutters (1.1.0)

A hitch too short to be a freeze still spoils play, and its cause is often another program (a cloud sync, the
antivirus, a busy desktop tool eating the processor). So the plugin notes each one, and the app adds what else was busy
(see "Stutters and what was busy" under the app).

- **Measured from the question, not the last answer:** when the writer asks for a ping it notes the time
  (`_pingAskedMs`); when the main thread answers, `MarkProgress` keeps how long the question waited (`_stuckMaxMs`, the
  longest since the last tick). That is the time the main thread was provably stuck, to within one frame, and
  `progress_monitor` gets it each tick. (The gap between two answers would add up to 250 ms of the writer's own pace.)
- A wait of at least `StutterMs` (default 1000, range 500 to 9000, pulled below `StopAfterSeconds`) is a stutter when
  the main thread moved again **without** a `stopped` (a stop's end is a `moving_again`, never a stutter), the
  game is armed (first Main Menu to `quit_started`) and no loading screen is up. Time on a loading screen is cut off the
  front, the same way a stop's clock starts again when a load ends, so a load is never a stutter. So is time before
  arming (1.1.1): without that, the wait for the first Main Menu was written as one long stutter.
- A line held back for the 5 s gap says what was true **when it happened** (1.1.1): `phase` is always `playing`,
  `loading` always `false`, and `minimised` / `background` are the window's state at the time, even if a load or a
  quit has started by the time it is written.
- **At most one line per 5 s:** the first stutter is written at once; later ones within 5 s of that line are held, and
  once 5 s have passed the longest of them is written with the rest counted in `also`. A burst of hitches costs one line.
- Written as `LineKind::kHeartbeat`: not forced to disk, and past `MaxRunFileMB` no longer written, like heartbeats.
- Why 1 second: under that a hitch is the kind every big load order has (cell loads, autosaves); a second is where a
  player calls it a stutter, and still well under the 10 s of a freeze.

### Budget

| | Budget | Measured (unit test, NVMe, Release) |
| :--- | :--- | :--- |
| Writer-thread time per heartbeat | under 1 ms | about 3 µs |
| Main-thread time per ping | a clock read and two flag reads | (not measurable in a test) |
| File size per hour | under 256 KB | about 110 KB at 5 s heartbeats (157 bytes a line) |
| Stutter lines | at most one per 5 s | about 200 bytes a line: 140 KB an hour at the very worst (a stutter every 5 s), usually nothing |
| File size per run | `MaxRunFileMB`, default 16 MB, then heartbeats stop; 64 KB more is kept for the remaining milestone lines | |

Heartbeat lines are handed to the OS with one `WriteFile` each and no user-space buffer, so a game
crash never loses a written line. Milestone lines (`run_started`, saves, `stopped`, quits) are also
`FlushFileBuffers`'d so they survive a Windows crash or power loss; heartbeats are not, to keep them
cheap.

### When writing fails

- Can't find Documents, can't create the folder or the file: no recording this run, one line in
  the plugin's log, the game runs normally.
- A write fails or is cut short (disk full, file deleted, anything): the writer **turns itself off
  for the rest of the run** and never retries. It never throws into the game and never stops it.
  The run file simply ends; the app treats a run file that ends early as evidence for "Result
  unknown", not a crash.
- Every plugin entry point (SKSE messages, the menu sink, the ping, the writer loop, the exit line)
  catches everything.
- At process exit the writer and queue locks are only *tried*, never waited on: the other threads
  are already gone, and one may have died holding a lock.
- The exit lines are written under Windows' loader lock, so they allocate and free no memory (1.1.1): the last line is
  built on the stack (`ExitLine`), queued lines are written where they sit, and the disk is forced once, at the end.
- A pass of the writer thread that throws still waits for the next tick, so it can never spin a processor core.
- Paths are never turned into the old Windows code page (`path.string()` throws for a user name outside it): the log
  file is opened by its wide path and paths are logged as UTF-8. Failing to open the log changes nothing else.
- The `Recorder` and `RunWriter` are created once and never destroyed, so no destructor runs during
  process exit and waits on a thread that no longer exists.

### Settings: `Data\SKSE\Plugins\ModRewindRunRecorder.ini`

| Key | Default | Range |
| :--- | :--- | :--- |
| `Enabled` | 1 | 0 or 1 |
| `HeartbeatSeconds` | 5 | 1 to 60 |
| `StopAfterSeconds` | 10 | 3 to 600 |
| `SlowLoadSeconds` | 60 | 10 to 3600 |
| `MaxRunFileMB` | 16 | 1 to 1024 |
| `StutterMs` | 1000 | 500 to 9000, and below `StopAfterSeconds` (1.1.0) |
| `LoadTimes` | 1 | 0 or 1 (1.2.0) |

A missing file or key gives the default; out-of-range values are pulled into range.

### Safety

No network, no service, no other process, nothing outside the game's own process. The DLL imports
only Windows system libraries and the Visual C++ runtime (checked with `dumpbin /dependents`). It
writes only inside `ModRewind\runs\` and its own SKSE log.

### Code layout

```
skse/
├── CMakeLists.txt              # plugin + tests; -DMODREWIND_TESTS_ONLY=ON builds just the tests
├── ModRewindRunRecorder.ini    # settings template, staged next to the DLL
├── src/
│   ├── main.cpp                # SKSE glue: messages, Main Menu sink, ping task, run_started
│   ├── dllmain.cpp             # the process-exit line (raw <Windows.h>, kept apart from CommonLibSSE)
│   └── core/                   # game-free, unit-tested
│       ├── json_line.*         # one JSON line, escaping (stray non-UTF-8 bytes become \u00XX)
│       ├── run_writer.*        # file sink, seq numbers, budget, failure rule, reading rule
│       ├── progress_monitor.*  # heartbeat / stopped / moving_again / slow_load / stutter decisions, pure logic
│       ├── recorder.*          # writer thread, ping handshake, milestone queue
│       ├── settings.*          # the .ini
│       ├── quit_hook.*         # which game versions get the quit hook, and the check before writing
│       ├── load_times.*        # what is loading now (the .now file), slow items, the summary
│       ├── load_hooks.*        # finding the file load call; wrapping SKSE's listeners (register_hook.asm)
│       └── platform.*          # steady clock, window state, paths
└── tests/test_main.cpp         # no game needed
```

### Building

From any shell (Visual Studio 2022 or later with the C++ workload):

```cmd
cmake -S skse -B skse/build -DCMAKE_SKIP_INSTALL_RULES=ON
cmake --build skse/build --config Release
```

The first build fetches CommonLibSSE-NG, fmt, spdlog and rapidcsv (same pins as the hang
watchdog) and takes a few minutes. To reuse the hang watchdog's already-fetched copies, add
`-DFETCHCONTENT_SOURCE_DIR_COMMONLIBSSE=<its build>/_deps/commonlibsse-src` (and the same for
`FMT`, `SPDLOG`, `RAPIDCSV`). The DLL and the `.ini` are staged in `skse/dist/SKSE/Plugins/`,
ready to zip and install through a mod manager; the build never copies into a game folder.

**The mod zip, one command:** `npm run package:game-plugin` (`scripts/package-game-plugin.js`) builds
the plugin (cmake from `CMAKE`, PATH, or Visual Studio via vswhere: `scripts/find-cmake.js`, `build:helper` too) and writes
`github-releases/game-plugin/ModRewind_<version>.zip` (`SKSE/Plugins/000ModRewindRunRecorder.dll` and
`.ini` at the top of the zip, packed with Windows' `tar.exe`, listing checked), plus `CONTENTS.txt`
and `SHA256SUMS.txt` beside it. The new zip is made as `new-<name>` and checked before older zips (either name) go,
so a failed build keeps the last one (the Bridge zip does the same). The version
has one source, `skse/CMakeLists.txt`'s `project(... VERSION x.y.z)`: CMake passes it to `main.cpp` as
`MODREWIND_VERSION_*` for the SKSE plugin info and the log line, and the script reads it for the name.
Why the name carries it: Vortex shows no version for a mod made from a plain zip. The catch: Vortex
names such a mod after the zip, so every version is a new mod there (the old one must be removed, or
both deploy the same DLL); the history folds the swap into one **Updated** row (`timeline.js`,
`OUR_PLUGINS`: name "ModRewind Game Plugin", version read from the zip's name, one fold key across the
mod ids). History from before the rename keeps its own entry: `ModMender_<version>.zip` and the pre-1.0.1
`ModMender-Game-Plugin.zip` show as "ModMender Game Plugin" and fold only among themselves, the unversioned one
counted as older than any versioned one. Packing deletes zips under either old name from the folder.
No `fomod/info.xml` in the zip, on purpose (checked 2026-12-03): neither manager reads its version for a zip
without an installer. Vortex sets `attributes.version` only from the download's `modInfo` (Nexus or the
meta lookup: `download_management/index.ts` `attributeExtractor`, `mod_management/util/extractors.ts`); its own
`info.xml` reader is commented out (`installer_fomod_shared/index.ts`: "reading and parsing xml files just for
the sake of finding the fomod's name - it's not worth the hassle"), the FOMOD engine has no attribute
instruction (`fomod-installer` `Instruction.cs`), and it only takes archives with `ModuleConfig.xml`. MO2 reads
`info.xml` only inside its FOMOD dialog, which needs `ModuleConfig.xml` (`installerfomod.cpp`
`isArchiveSupported`), so a version there means an installer dialog. `MODREWIND_DEPS_DIR=<another build>/_deps` reuses already-fetched
dependencies; `MODREWIND_SKIP_BUILD=1` packs what `skse/dist` holds. The whole
`github-releases/game-plugin/` folder is gitignored (rebuilt, never committed). The app looks for the
newest `ModRewind_<version>.zip` there when run from the project, and in `plugins\` when installed, where
`vortex-bridge.zip` is too (`lib/shipped-files.js`; `lib/game-plugin.js`, `MODREWIND_GAME_PLUGIN_ZIP` overrides): with no game
runs the page shows a two-step card (`#firstSteps`, `drawFirstSteps`; no warning line for it) whose **Show the
plugin** opens Explorer with the zip selected (`POST /api/game-plugin/show`, "Showing a file" below); no zip, no
button. The first run takes the card away; See why hides it.

**The version in Vortex (`lib/plugin-version.js`):** while the Bridge answers (and only when something it decides
from changed: see "Quiet while you play"), the app puts the plugin's
version on its own mod with `POST /mods/set-attributes {modId, attributes:{version}}` (Vortex's `setModAttributes`), so
Vortex's Version column shows it. Our mod = an id or name that `OUR_PLUGINS` matches (candidates from the history's
picture and entries, then `GET /mods/:id` each) **and** `SKSE\Plugins\000ModRewindRunRecorder.dll` (or the old name) in its staging folder
(`GET /paths`); no staging folder, nothing set. The version comes from the mod's own name (`ModRewind_<version>`, the
CMake version the DLL also carries; the DLL has no Windows file-version resource to read). An old-named copy takes the
newest run file's `plugin_version` (`run-files.js` `pluginVersion`), only when it is our only mod. Set only when Vortex
has none or an older one, never lowered, once per mod and version (`data/plugin-version.json`: `sent`, `stamps`). The
Bridge records an older-to-newer set as `updated`; `history-store.readEntries` drops entries that match a stamp
(`isOwnStamp`: same mod, same archive and file, the stamped from/to), so it is never shown or undone.

**The Vortex Bridge zip:** `npm run build:bridge-zip` (`scripts/build-bridge-zip.js`, ported from
Vortex Collection Tools' `build-bridge-zip.ps1`) writes `vortex-bridge.zip` beside the app
(gitignored) from the Bridge repo (`BRIDGE_REPO`, else beside this project, beside the main project,
or `<workspace>\vortex-tools\vortex-bridge`): refuses a checkout behind its remote, packs only the
runtime allowlist (`index.js`, `history.js`, `info.json`, `package.json`, `LICENSE`, `README.md`), then
reads it back with `lib/bridge-package.js` (VCT's zip reader) for a missing `require` and the
`info.json` version. The rule is VCT's: a Bridge that answers with a version older than the zip's (or
none) gets `checks.bridgeUpdate`, shown as one warning line with **How to update**; below 0.33.0 the too-old line gets
the same button instead, and so does an undo refused for an old Bridge. A closed Vortex, a current Bridge or no zip: no
line. `MODREWIND_BRIDGE_ZIP` overrides the path.

**The steps** are Vortex Collection Tools' own, word for word (its `bridgeInstallMethodsTpl` and
`bridgeOutdatedBodyTpl`), as two templates in `web/public/index.html` shown by `app.js` `openBridgeSteps`, with
**Show the Bridge** (`POST /api/bridge-zip/show`, "Showing a file"). The installer carries its own copy
(`BuildBridge`); `tests/test-bridge-update.js` holds the two together. **First-install** steps replace the "isn't
answering" line only while no Bridge has ever answered here (`bridge-answered.json`, or a kept change history) and
`%APPDATA%\Vortex` exists (`checks.bridgeNew`; `MODREWIND_VORTEX_DATA` for tests).

Tests only (seconds, no download):

```cmd
cmake -S skse -B skse/build-tests -DMODREWIND_TESTS_ONLY=ON
cmake --build skse/build-tests --config Release
skse\build-tests\Release\ModRewindRunRecorderTests.exe
```

Test files go under `<MODREWIND_TEST_DIR>\run-recorder\` (else a `modrewind-tests` folder in the system temp folder).

### How a quit is recorded (1.0.1, narrowed in 1.1.1)

SSE Engine Fixes' safe exit (`bSafeExit`, on by default; MIT, `src/patches/safe_exit.h`) replaces
WinMain's call to `Main::Shutdown` (SE id 35545 +0x35, AE id 36544 +0x1AE) with one that ends the
process with `TerminateProcess`, so `DLL_PROCESS_DETACH` never runs. 1.0.0 recorded the quit only
from a main-thread task (which never ran once the loop ended) and the process exit (which never
ran): real runs had no quit line at all. Now:

- The writer thread reads `Main::quitGame` every tick (250 ms) and writes `quit_started` straight
  to disk (`Recorder::NoteQuitStarted`, once per run, flushed even during a loading screen).
- A call hook on that same WinMain call (`ShutdownHook` in `main.cpp`) writes `quit_started` (if
  not yet) and `clean_quit` (`via: game_shutdown`) on the main thread, after stopping the writer
  thread (`Recorder::Shutdown`), then calls whatever was there: Engine Fixes patches first (it loads
  through its preloader), so the hook chains to its replacement and both run.
- **Only where the address is confirmed** (`core/quit_hook.cpp`): SE 1.5.97 (+0x35) and AE 1.6.317, 318, 323, 342,
  353, 629, 640, 659, 1130, 1170 and 1179 (+0x1AE). Source: Engine Fixes' own patch of that call, whose releases
  cover those versions; 1.6.1170 is also confirmed by real runs. Any other
  version (a newer game, VR) is not touched and its address is not even looked up. Before writing, the spot must be a
  5-byte `E8` call whose target is executable memory (`IsCallToCode`).
- It is written at `kDataLoaded` (1.1.1), after other plugins have patched while loading, so theirs is passed on to
  instead of replacing ours. The jump's memory is reserved at load. A quit before then has only the quit flag.
- `DLL_PROCESS_DETACH` writes nothing when the shutdown hook already wrote the last line.

### Known limits (to confirm on a live run)

- The shutdown hook has run in the real game on AE 1.6.1170 only (installed at load, as 1.0.1 did; not yet from
  `kDataLoaded`). The other listed versions rest on Engine Fixes' source. Where it is skipped, the quit flag still
  gives `quit_started`, and the app's rule for a run that ended with no crash record (below) still settles the result.
- Whether SKSE's task queue runs during loading screens is unconfirmed. Either way a load is never
  a `stopped`; if the queue does not run, every load longer than `SlowLoadSeconds` gets a
  `slow_load`, even one that was busy rather than stuck.
- Loading is known only from the Loading Menu. A load with no loading screen (a quick door) is
  treated as gameplay; if it takes longer than `StopAfterSeconds` it is a `stopped`.
- A crash before SKSE loads this plugin leaves no run file at all (the app must not read "no file"
  as "no run").

## The app (`server.js`, `lib/`, `web/public/`)

A local web app on Node and Express, the same shape as ModPacer: `start.bat` checks Node, installs
the one dependency on first run, then starts the tray program ("The tray" below) when it is built, else `server.js`.
It uses `pushd` (a network folder works), refuses a Node.js older than `package.json`'s `engines` (the number is in both
files), installs again when `node_modules\express` is missing (a failed install can leave the folder), and passes the
server's exit code on.
The server listens on `127.0.0.1:47830`; the browser opens once it does. Node 22.5 or newer.

Our files are written beside and renamed (`data-dir.js` `replaceFile`), waiting under a second for a hold by antivirus
or OneDrive. Before anything is changed, "is Skyrim (or MO2) running" must answer no: a process list that can't be read
is not a no.

### Safety (ported from ModPacer)

- Listens on `127.0.0.1` only. `lib/local-guard.js` runs before every route: the `Host` must be
  `127.0.0.1`/`localhost` on our port (stops DNS rebinding), an `Origin` must be our own page,
  `Sec-Fetch-Site: cross-site` is refused (under `/api`, `same-site` too: that is a page on another
  port of this PC), and every write needs the `X-ModRewind: 1` header and a JSON body (a plain web
  form can send neither).
- A strict CSP with no inline script (the theme starter is its own file, `theme-boot.js`, for that
  reason), `nosniff`, no referrer, no framing. No CORS headers at all.
- The page sets every mod, save and note name with `textContent`, never as HTML.
- Run ids in routes must match `^run-[A-Za-z0-9_-]{1,80}$`; notes are stripped of control
  characters and cut at 500.
- `lib/safe-input.js`: `within(folder, name)` for any name from a Vortex record or MO2 list that is
  joined to a folder (`path.relative` answers with a whole path, not `..`, for another drive or a
  share); no quote or line break in a path given to Explorer; `openBrowser` takes only our own page.
- The page makes a link or opens a tab only for an `http(s)` address (`webLink`, `app.js`). The notice
  window's `--open` takes only `http://127.0.0.1:<1 to 5 digits>` then nothing, `/`, `?` or `#`, with
  no `@`, backslash, quote, space or control character (`OwnPage`, `helper/freeze-notice`).

### Where data comes from

| What | Where | Module |
| :--- | :--- | :--- |
| Mod history | the Vortex Bridge's `/history` (0.33.0+), read in pages from the last `seq` seen | `history-store.js` |
| Starting picture | `/history/picture`, once | `history-store.js` |
| Game runs | `data\runs\*.jsonl`, `<Documents>\My Games\<game>\ModRewind\runs\*.jsonl` (and the old `ModMender`), then the stored copies in the database | `run-files.js`, `paths.js` |
| Crash reports | `<Documents>\My Games\<game>\SKSE\` and `SKSE\Crashlogs\`, `crash-*.log` | `crash-records.js` |
| Windows crash data | `SkyrimSE.exe.<pid>.dmp` (and VR) in `%LOCALAPPDATA%\CrashDumps` or the folder Windows' `LocalDumps` settings name | `crash-records.js`, `windows-dumps.js` |
| Windows events | Application log, ids 1000 (crash) and 1002 (hang), last 30 days | `crash-records.js` |
| Is the game alive | The run's pid still exists (no program started); `tasklist` once per run, and again when the heartbeats stop. For a frozen game gone quiet, also its start time (`Win32_Process`), then `tasklist` once a minute | `run-signals.js` |

`Documents` comes from Windows (`[Environment]::GetFolderPath('MyDocuments')`), so a moved or
OneDrive folder works. `<game>` is each of `Skyrim Special Edition`, `Skyrim Special Edition GOG`,
`Skyrim VR` and, last, `Skyrim.INI`: the game plugin's first build (1.0.0, like every plugin on
CommonLibSSE-NG 3.7.0's `log_directory()`) wrote there on AE 1.6.1170, and Crash Logger may too, so runs and
crash reports already there still show. The app only reads that folder; it never moves or deletes anything in it.
Every folder has an environment override (`MODREWIND_DATA_DIR`,
`MODREWIND_RUNS_DIR`, `MODREWIND_CRASH_REPORT_DIR`, `MODREWIND_CRASHDUMPS_DIR`,
`MODREWIND_EVENTS_FILE`, `MODREWIND_BRIDGE_URL`, `MODREWIND_ALIVE_PIDS`, `MODREWIND_DOCUMENTS`); the
tests and the screenshot use them so they never read a real install.

**Always-loaded plugins (`native-plugins.js`).** Vortex keeps a filler on/off flag for the game's own
masters, DLCs, `_ResourcePack.esl` and Creation Club plugins that flips by itself; Bridge 0.36.0 stops
recording it and hides the old flips from `/history`, but ModRewind's copy was fetched before. So
`history-store.readEntries` leaves out `pluginEnabled`/`pluginDisabled` for those plugins **on read**
(the `.jsonl` stays exactly as the Bridge sent it, and a newly known plugin applies to old entries
too), and `readPicture` reads them as on, as 0.36.0 does, so an undo never toggles one. A batch of
only those has no rows left and is not shown. The list is decided as the Bridge's `nativePluginIds`
does: Vortex's built-in list (copied from the Bridge), `<game folder>\Skyrim.ccc` (game folder from
the newest run file's `game_path`), and `GET /plugins/:name` → `flags` containing `native`, asked only
for on/off plugins nothing else settles (`null` flags are asked again after 10 min). Learned answers
and game folders live in `data/native-plugins.json`.

### Load times kept

`lib/load-history.js`, called each refresh (`app-state.js`), keeps one record per finished run in the database
(`load-times.json`, keyed by run id). The first refresh takes in every run `readRuns` returns, files and stored
diaries alike, so there is no separate import. A record is rewritten when the run's result or times change and is
never removed.

- **Kept:** date, result, game exe and version, `startMs`, each new game and save load, what the game plugin timed
  (counts and the 5 slowest, from 1.2.0), slow items, and `on`: plugins and mods turned on at the start, from the
  Vortex history (null where the history does not reach, and for Mod Organizer 2).
- **Three times, never added:** start to main menu (the run file's first line, written as SKSE loads the plugin, to
  `main_menu`), new game and save load (`lib/run-stage.js`, the pause before the loading screen included where the run
  file marks it).
- **Usual:** the median over runs that ended `good` or `closed`, same exe, each run counting once (its own median
  when it loaded several times), with the number of runs. Crashed and frozen runs keep their times but do not count.
- **Shown** only as lines in Copy summary and Ask your AI (`linesFor`), this run left out of its own usual.
- **Not comparable across plugin versions:** 1.2.0 loads first and marks a save load's start (`save_loading`), so its
  start and save times begin earlier than older runs' do.
- **Mod list changes** are not weighed yet; `on` is kept so they can be.

### The app's own data folder

`data\` beside `server.js`, installed or run from the repository. `MODREWIND_DATA_DIR` overrides it. `lib/data-dir.js`
and the tray decide the same way. Below, `data/` means this folder.

**One database, `modrewind.db`** (`lib/db.js`, Node's own `node:sqlite`): `journal_mode=WAL` (checked),
`synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`, schema number in `user_version`. Only the app writes it
(the port keeps it to one app; the plugin appends text, the helpers hand results back).

- **The names did not change.** `data-dir.js` sends a path that names one of the small stores (`STORES`) to the
  database; `writeJsonAtomic`, `readJson`, `readJsonCached`, `fileMark`, `appendText`, `listStores` work for both.
  Never read or write one of those with `fs`: the file is not there.
- **Tables:** `docs` (name, body, version, mtime), `lines` (appends to the history, so a sync adds rows instead of
  rewriting it), `diaries` (each finished run's own bytes and its `.now` text), `meta`.
- **Still files:** `deployments/`, `evidence/unwind/`, `logs/`, `reports/`, `settings.json` (the player may write it)
  and `layout.json`. The large ones keep their names, which already name their contents (deployment time, build id).

**Starting** (`lib/storage.js` `start`, after the port is taken and before anything but `/api/ping` is answered): the
folder must be writable; the database is checked (`repair`); old files are moved in (`lib/move.js`); a backup is made
if the newest is a day old.

- **Backups** (`lib/backups.js`): `data/backups`, SQLite's online backup (never a copy of the live file), each passing
  `integrity_check`, the last 5.
- **Damaged** (SQLite says corrupt or not a database, or the file is gone but a backup is there): the files go to
  `data/damaged-<time>/`, the newest good backup takes their place, diaries still on disk are read again, and the page
  says so. With no good backup a new one starts, and the page says that. Busy, refused or a disk error is not damage:
  the app does not start.
- **Newer database:** nothing is written, the tray says it, the server ends.
- **Any other failed start** (`cannotStart` in `server.js`, also for `layout.json` being refused): the log gets
  "ModRewind did not start:" and the real error, the tray gets `cannot-start full|refused|other` (`storage.whyNot`) and
  words it. A start with Windows stays quiet; the message shows when ModRewind is opened. Telling the plugin where to
  write never stops a start.

**The one-time move** (`lib/move.js`), from `%LOCALAPPDATA%\ModRewind` and from loose files in `data/`: every known
file is stored or copied and read back; the database is backed up and the backup checked to hold each document; only
then is the old file removed, if it is still the same. Anything unknown, unreadable or different stays, with a log
line. `settings.json` is copied, never removed. Running it again after a stop anywhere finishes it. Layout is 2.
- A backup that fails removes nothing and the app starts: it already reads the database. Files whose document the app
  has changed since are then left in the old place for good ("holds something else").
- It stops the start only when Windows or SQLite refused to bring in a document (or `settings.json`) that is not there
  already: starting would write a new one over its name. A file whose own content is bad never stops it.

**Diaries** (`lib/diaries.js`, once a minute while no game runs): a diary quiet for 2 minutes whose game process has
ended is stored in one transaction and read back; a backup is made; then, in the installed app only, a file that is in
a checked backup and unchanged is removed (with its `.now`). A torn, unknown or pid-less diary is left. `readRuns`
shows a stored run when its file is gone. Test builds of the installer (`TEST BUILD` in `installed.marker`) never
remove diaries, set the registry value or look in `%LOCALAPPDATA%`.

- `layout.json`: `{ layout, app }` (`lib/data-layout.js`). A server that knows only an older layout writes nothing and
  ends; the tray says why. Raise `LAYOUT` only for a change an older version could not read safely.

- `history/<game>.jsonl`: our copy of the Bridge history, appended to; `.state.json` holds the last
  `seq`. If the Bridge's last `seq` is ever lower than ours (its file was reset), our copy is renamed
  `.before-<time>` and reading starts again from 0. Nothing is deleted.
- **A new install starts from today.** A game with neither file (and no database just lost with no good backup) takes
  nothing older: the first read notes the Bridge's last `seq` (`startSeq`, `startedAt`) and stores an empty history.
  Once per game; a copy with history keeps pulling everything after its own `seq`.
- `history/<game>.picture.json`: the starting picture. The Bridge takes it when Vortex starts, so where that is before
  `startSeq` the entries between are applied to it (`upToStart`, `state-model.rollForward`), every time it is fetched.
- Runs from before `startedAt` are flagged `beforeHistory`: still listed, never the "last good run" (no undo back to
  one, no "changed since"), and no mod list is claimed for them. The tests' stand-in Bridges count as already read
  unless started with `newInstall`.
- `marks.json`: the player's marks (good / problem) and notes, by run id.
- `plugin-version.json`: the game plugin versions the app set on its own mod in Vortex (`lib/plugin-version.js`).
- `run-signals.json`: crash records found for each run, kept so a result does not change when the
  Windows log rolls over. `settledFor` marks a run whose records were looked for after its window closed.

**A frozen game that stops writing (`run-signals.js` `isAlive`).** A run normally reads as over when its file has not
been written for 2 minutes (`FRESH_MS`). A freeze can stop the plugin's writer thread too (it shares the game's memory
locks; one real run had a 116 s gap between heartbeats inside a stuck load), which would end the checks and the notice
while Skyrim is still on screen. So the newest run, with an unended stop and a quiet file, stays running while its
process is Skyrim **and** started with the run (the freeze reader's window: no more than 30 s after or 10 min before the
first line). The start time is asked once through PowerShell and WMI (which also answers for a game run as
administrator), then the id is watched (`tasklist` once a minute); a "not running" answer is final until the app restarts, and no answer
changes nothing. `seenAliveAt` is kept in `run-signals.json` (at most once a minute) so the crash-record window, See
why's frozen-for time and the shutdown cut-off count from when the game was last seen. A freeze that stops the writer
**before** the plugin wrote `stopped` is still read as over.
- `stutter-busy/<run id>.json`: the busiest other programs at each of a run's stutters (`lib/pc-watch.js`).
- `crash-busy/<run id>.json`: the watcher's last two samples of a live run that ended badly (`lib/pc-watch.js`), for
  See why's What else was running.
- `watched.json`: the stretches ModRewind was running (`lib/watched.js`), for See why's note on a game it missed.

### Merging runs and changes (`timeline.js`)

- A change goes under the first run that started after it; changes after the newest run's start
  go under "Not played yet". Runs newest first; changes inside a run newest first.
- `stateAt(start)`: the newest change before the run started (`stateSeq`) and the active profile then
  (the last `profileSwitched` before it, else any entry's profile, else the picture). The undo item
  uses `stateSeq` as the state to go back to.
- `recordingStarted` and `watchStarted` are markers and are not shown. `gap` shows as "Not recorded".
- A batch (same `batch` id, five or more rows in one run) folds into one row; the search opens it. Its bold
  words (`batchCountText`): "N rules changed" (only rules), "N mods" (no rules), "N changes" (both).
- Rule changes that change nothing are dropped before anything else (`lib/rule-key.js`): within one batch, a rule
  on a mod removed and added back the same (net zero) is not a row, not counted, and not in any Undo. Vortex
  re-saves every rule of a mod with only `idHint` or `versionMatch: "*"` added or dropped, and the Bridge compares
  rules whole, so it records each as removed + added (432 and 436 entries on 2026-12-03 for 4 real rules).
  `ruleKey` (shared with `lib/undo/state-model.js`) leaves those two fields out.
- A rule added to or removed from a collection is a membership change, not a rule: the row is about the
  member (`addedToCollection` / `removedFromCollection`, "Changed", "Added to / Removed from <collection>",
  filter category `mod`). Neither the history entries nor the picture carry Vortex's mod `type`, so
  `isCollectionId` reads the id Vortex gives collections: `vortex_collection_<id>` (made by the player) or
  `collection_<...>` (installed from Nexus). The row's `modId` stays the collection's; undo is unchanged
  (the `rules` step puts the collection's member list back).
- Collection rows are Vortex housekeeping and can't affect the game. `foldCollections` (last, after
  `foldBatches`) gathers every one in a group, plus any folded batch made only of them, into one
  `fold: 'collection'` row at the newest ("Collection changed", "N mods", no Undo; each row inside keeps
  its own). Its open state is keyed by the oldest row's seq (`openKey`) so a newer one joining doesn't
  close it; like other folds it is forgotten on reload. They are never suspects: See why's
  `changesSinceGood` drops them (rows and count), the group header's `changeCount` skips them, `needsOf`
  skips every collection id, and the evidence's per-mod changes skip `isCollectionEntry` entries.
- One row per real change (`foldChains`): one mod's steps, each within `CHAIN_GAP_MS` (5 min; a real
  Vortex rollback spread its four steps over 4 min) of the one before, fold when they match
  `off? + (removed + installed | updated) + on?` (Updated / Rolled back / Reinstalled),
  `installed + on` (Installed) or `off + removed` (Removed). Anything else stays one row per step. The
  raw rows stay in `.steps`; the row's `seqs` go to `/api/undo/plan` as `{ seqs }`, which is the same
  `undoThis` path as a batch. Rows in a folded batch and undone rows never chain.
- Newer or older: `compareVersions` drops a leading `v`, reads numbers and words in order (numbers as
  numbers, words alphabetically); a trailing word (beta, rc) is older than nothing, a trailing number
  newer. Same version, or one side unknown: Reinstalled (it can't honestly say which way).
- Plugin moves each within `SORT_GAP_MS` (60 s) of the one before fold into one `sorted` row (two or
  more; one move stays "Moved"). Moves within `SORT_AFTER_DEPLOY_MS` (3 min) after an undo finished
  count as that undo's (Vortex re-sorts after the deploy, after the undo noted its end).
- Each row carries `dot` and `cat` (`version` / `mod` / `move` / `other`); the page's filters
  (`web/public/history-filters.js`, also loaded by the tests) go by `cat`.
- The page folds by group (a run bar or "Not played yet" plus its rows): `web/public/history-groups.js`
  `plan()` decides, pure and tested. Newest two groups open, the rest closed; the player's toggles live
  in memory only (a reload resets them). Groups older than `lastGoodRunId` hide behind "Show older
  history". While Find or a Show chip other than All is on, every group is searched and a group with a
  match opens (toggles made during a search are kept apart and dropped when the search changes). The
  run bar's time words (`timeWords`, also used by See why) live there too: "Playing for" while running,
  "Played N" once finished, plus "crashed/froze while ..." for crashes and freezes. The real-browser
  check is `tests/history-groups-shots.js`.
- `cleanModName`: a mod Vortex named after its archive (`X.zip`) shows without the extension, without a
  Nexus file suffix, and with spaces for dashes when it had no spaces.

### The crash line and row marks (`crash-line.js`)

- `app-state.js` reads the crashed runs' evidence in the background (`evidence.forRuns`: one read of
  every crash, then `suspects.rate` per run), only when a crashed run or its records changed; the
  view shows the cached result. Until then the line is `pending` (empty, same height).
- The line: at most two leads (strongest first), `+N more`, the separate "changed" tag, the source.
  A report from another logger (`crash-report.js loggerOf`) is `unreadable`; a freeze is `freeze`.
  The newest run gets an empty `reserve` line so its result never moves the page.
- Row marks: a row under run k takes the mark of the nearest crash at k or newer, with no good run
  between, that names its mod. Tint only for Strong and Likely.

### Judging a run (`run-result.js`)

First match wins, and the raw signals are kept (`why`, `crashSources`):

1. Unreadable file (first line not `run_started`, or a newer schema): Result unknown.
2. Still running: no ending line, file written in the last 2 minutes, and the pid is a Skyrim process.
3. The player's mark: Good run, Problem run, or Crashed (the run bar's Crashed button on a Result unknown run; no evidence, so no See why).
4. Crashed while closing: `quit_started` and a crash record, with or without `clean_quit`. Ahead of Good run
   because a game can crash while it unloads, after it has written `clean_quit`.
5. Good run: a save loaded or a new game started, a save made, and a clean quit.
6. Crashed: no `clean_quit` and a crash record.
7. Froze: a `stopped` that was not minimised and not loading, with no `moving_again` after it, and no
   `clean_quit`. A stop the game got over is a hitch, even when the game later ended with no quit line.
8. Closed with Task Manager: only from a Windows record (none exists by default, so never today).
9. Closed normally: a clean quit that was not a good run.
9b. No quit line (1.0.0 runs, or a quit the plugin missed): the game has ended (`run-signals.js`
    `hasEnded`: not running, and five minutes, the crash-record window, have passed since its last
    line), no freeze, not ended on a loading screen, and no crash record. Good run when a save was
    loaded or a new game started and a save was made; else Closed normally. Until the window
    passes it stays Result unknown, so a late crash dump or Windows event is never missed.
10. Otherwise Result unknown. **A missing record alone is never a crash or a Task Manager close.**

Which run a crash record belongs to (`crash-records.js` `recordsForRun`):

- **A record with a process id** (dumps, Windows events, Crash Logger's reports): that pid, from one minute before the
  run's start to five minutes after its last line. The next run's start does not cut it off (a report can be finished
  after a quick restart), unless Windows gave the next game the same pid.
- **A report without one** (Trainwreck): from the run's start to the next run's, and never against a run that quit
  cleanly.
- A report's time is the `CRASH TIME` written inside it (local), else the file's.
- Kept reports are checked again on each look (`stillTheirs`), so one an earlier version matched by time alone moves
  to its own run.
- Records are looked for until a run quits cleanly; after a clean quit, until one look past the five minutes
  (`run-signals.js` `needsRecords`).
- Hang events (1002) are kept but make no label.

**Windows' process ids** (`parsePid`): a number where the event's template types it (`win:HexInt32`, seen on
Windows 11). In older events it is text, and event 1000 writes hex with no `0x`
([sample](https://learn.microsoft.com/answers/a/1492318),
[sample](https://learn.microsoft.com/answers/questions/649861/fatal-exception-0xc0000005-from-user32dll.html)). No
older event 1002 sample was found: its text is read as hex only when it cannot be decimal.

**A pid used again:** a dump is named by pid alone, so a file written more than five minutes from the record's time is
another crash's (`dump-reader.js` `SAME_DUMP_MS`); records no run claims are one crash only within five minutes.

### Live updates

`app-state.js` recomputes every 5 s and bumps a version when the view's hash changes. The page asks
`/api/state?have=<version>` every 3 s and only redraws when the version moved (ModPacer's poll; no
server push). The page never redraws while a note is being typed.

Rules that keep the page from tripping over itself (`test-page-fixes.js`, headless Edge):

- **One state poll at a time**, and its answer is dropped if something newer was drawn meanwhile or a
  note is being typed. The note's text lives in `noteDraft`, so any redraw keeps it.
- **See why is redrawn only when its model changed** (`whyDrawn`), so open details, focus and selected
  text survive the Turn off poll. `refreshWhy(true)` forces it (after an undo: the buttons depend on
  more than the model).
- **One owner for the Turn off timer** (`turnGen`): moving between pages (`route`) or starting a follow
  makes older answers schedule nothing.
- **An undo that ends on See why** redraws it, and opens What's left when it is part-done. Three missed
  status answers in a row show the "Can't reach ModRewind" warning in the pop-up, with Close.
- **"See and undo"** sets `focusSeq` and leaves See why; `showHistory()` scrolls to the row, which only
  works once the history is visible.
- **"Can't reach ModRewind" on See why** (`#checks` is hidden there) sits in `.downline`, a slot that is
  always on the error line (or the run bar), so nothing moves.
- **Send logs** opens its tab on the click itself and sends it to GitHub once the file is saved, so a
  pop-up blocker can't swallow it.

**Warnings: one reserved line (`#checks`, `drawChecks`).** Always 30 px tall, empty when nothing is
wrong, so the list never moves. `warnings()` orders them (ModRewind unreachable: first load failed or
3 polls in a row; Bridge not answering; too old / newer one ready) and the line shows the
first, ellipsised, with its button, plus a `+N` pill (ModRewind's `.what` look) whose `:hover` /
`:focus-within` list shows every warning with its own button. `test-warning-line.js` measures the
header in headless Edge (over its debugging port) with 0, 1 and 3 warnings.

**A busy Vortex is not "not answering"** (`app-state.js` `bridgeQuiet`, ported from ModPacer's
`applyStartingWindow` and `isVortexRunning`): when the Bridge refuses or times out and `Vortex.exe` is
running (`vortex-process.js`, `tasklist`, at most once a minute; `MODREWIND_VORTEX_RUNNING` in tests), the state is `waiting`
(nothing shown) for 2 minutes of continuous silence, then `down`. Any answer resets it. Vortex not
running: `down` at once.

### Quiet while you play

The refresh runs every 5 s while Skyrim is being played, so with nothing new it must do next to nothing
(rules: `tests/test-quiet-tick.js`). Keep these:

- **A file is read again only when it changed** (`data-dir.js` `fileMark`, `readJsonCached`; `readEntries` and
  `readPicture` the same way). What they hand out is shared: copy before changing. A run file that grew is read from the
  last whole line (`run-files.js`). A game folder is listed again only when the folder's time moved (`files-to-mods.js`).
- **The history is built again only when something in it changed** (`app-state.js` `timelineFor`). A running game's
  `end` moves with each heartbeat and is left out of the comparison, so in the page's view it is as of the last build.
  A new field in `timeline.build` taken from a run must be added to that comparison.
- **Crash records are looked for until one look after the run's 5-minute window, then never again** (`run-signals.js`
  `stillLooking`, `note`), a clean quit's included (a game can crash while it unloads). That look needs answers from Windows asked after the window closed (`allRecords().asOf`).
  A Windows question that keeps failing is retried less often (up to every 30 minutes); after 3 failures the run is left
  until ModRewind is started again, without being marked on disk. So PowerShell runs only around a game that just ended.
- **Nothing is rewritten unchanged:** `run-signals.json` is saved only for a new record or a settled run, the history's
  `.state.json` only when it changed, and `/history` is not asked for when `/history/info` shows nothing new.
- **Programs:** `tasklist` is not used to watch a running game (above), and `Vortex.exe` is looked up at most once a
  minute while the Bridge is silent, not at all again during a game.
- **Vortex is asked about our plugin's mod** only when its history, the plugin version that last ran or what was sent
  changed, or after the Bridge was away (`plugin-version.js` `stampIfChanged`).

Still done each refresh: `/health` and `/history/info`, a look at each run, history and data file's size and time, and
the listing of the run folders. `modrewind-pc-watch.exe` still samples during a game (see "Stutters and what was busy").

### Tests

`npm test` runs `tests/test-*.js` on synthetic fixtures (`tests/fixtures/story.js`, made-up names) and a
stand-in Bridge (`tests/fake-bridge.js`). `tests/_setup.js` points every folder at
`<MODREWIND_TEST_DIR>\` (else the system temp folder) before any app module loads.
`node tests/screenshot.js` (add `--empty` for the first-opening checklist) takes headless Edge screenshots
into `tests/screenshots/`; `--serve` keeps the stand-in running to look by hand.

## The tray (`helper/tray/`, `lib/tray-link.js`)

`helper/bin/ModRewind.exe` is the app's face: it owns the tray icon and runs `node server.js` with no window
(`<app>\runtime\node.exe` when bundled, else the PC's Node). It finds `server.js` beside itself or two folders up
(`helper\bin`), and sets that as the working folder. `start.bat` starts it when it is built.

**Why a native program of our own:** the other helpers already are (same build, static runtime, nothing new to ship or
credit). A Node tray library brings a bundled third-party binary; a PowerShell tray is slow to start and a common
antivirus false alarm.

**No new network door.** Tray and server talk over the server's own standard input and output, so the tray only ever
hears the process it started:

| Direction | Lines |
| :--- | :--- |
| server → tray | `@tray listening <port>`, `@tray status <waiting\|watching\|frozen\|crashed> <last crash id\|-> <game 0\|1>` (every 2 s), `@tray port-modrewind <port> [handled]`, `@tray port-other <port>`, `@tray page <new\|shown\|behind>`, `@tray update <newer\|current\|unknown> <mine> [new]` |
| tray → server | `quit`, `session-end`, `check-updates`, `open <#why/run\|->`; end of input means `quit` |

Every other line the server prints goes to `data\logs\server.log` (1 MB, one older `.1`). Under the tray `log()` dates
each line and runs it through `cleanKeys` (`ai-report.js`).

- **One copy:** mutex `Local\ModRewind.Tray`. A second start sets the event `Local\ModRewind.Open` (made before the
  mutex, so it works while the first is still starting) and ends. A copy started another way (`node server.js`) holds
  the port: the new server pings it, and only if it answers as ModRewind does the tray show its page ("Opening the
  page") and end. So two copies never both watch.
- **The mutex is held until the server has ended**, so an installer waiting for it never replaces files in use and two
  servers never share `data`. While the first copy is quitting it sets `Local\ModRewind.Leaving`; a second start then
  waits (up to 35 s) and takes over, instead of asking a window that is already gone.
- **Ownership:** the server is put in a job object (kill on close) before it runs a single instruction, so every helper
  goes with it. Nothing is ever ended by name. The tray opens the browser itself, from outside the job, when the server answers
  `page new` ("Opening the page"). The job allows
  breakaway for one thing: the notice's button starts a copy of the notice helper outside it (`--open-only`), or the
  browser it opens would close with ModRewind. The game and mod managers are never started by ModRewind.
- **Stopped:** the server's process ends, or 45 s pass with no status line (time asleep not counted). The icon loses
  its dot; Open (or double-click) ends the old job and starts again. A page is only opened once the new server says it
  is listening.
- **Quit** asks first only while Skyrim runs (the server says so, or a `SkyrimSE.exe` / `SkyrimVR.exe` is listed). The
  server frees the port at once, then waits up to 20 s for a freeze check under way: the reader pauses game threads
  one at a time and must not be cut off in between. `WM_CLOSE` to the window class `ModRewindTray` quits without asking
  (for the installer; then wait for the mutex to go). A message box still up is closed as if by its x.
- **Signing out / shutting down:** no question. The tray asks to be told before other programs
  (`SetProcessShutdownParameters`), and the server marks the games still being written about `cutOffAt` in
  `run-signals.json`. `run-result.js` ignores crash records from that moment on. The tray then ends too: the server
  going is no failure, so no box.
- **Explorer restarts:** the icon is added again on `TaskbarCreated`.
- **Start with Windows:** one value, `HKCU\...\CurrentVersion\Run` `ModRewind` = `"<exe>" --quiet`, shared with the
  installer. Ticked only when the value points at a program that exists and `Explorer\StartupApproved\Run` has not
  switched it off. That switch is the player's: it is never written.
- **Icon states:** `tray-link.js` `status()`: frozen is a running run with an open stop (`freeze-clues` `openStop`),
  crashed is `crash-notice.js` `pending()`. The dot is drawn onto the app icon at run time.
- **Check for updates** asks GitHub for the latest release of `awesmdiver/modrewind`, only on the click. No release
  readable (the page is private today) is `unknown`, never "up to date". No answer from the server in 20 s says
  "Couldn't check for updates".
- **Missing helpers** are looked for once as the server starts (`helpers-present.js`) and named on the warning line.
- **A refused check:** the freeze reader's "access denied" is kept as `refused` on the capture, and See why says so
  (Skyrim run as administrator). ModRewind never runs as administrator.
- **Tests** (`tests/test-tray.js`) drive the real program with its own names, port and registry key; the variables
  are listed at the top of `helper/tray/main.cpp`.

## Opening the page (`lib/page-open.js`, `web/public/page-open.js`)

One page, however ModRewind is asked for: no page open, one opens; a page open, it reloads and its window comes
forward. Ported from MultiProxy's `dashboard_open.py`.

- **Knowing a page is there:** each page holds a server-sent-events line (`GET /api/page/line`). A closed tab drops it
  at once, so a page closed a moment ago never stops a new one; a hidden tab keeps it (its timers would slow to once
  a minute). At most 4 lines, the rest get 204: a browser allows 6 connections to one address.
- **Across a restart or update:** `data\page-open.txt` is refreshed while a page is there and removed when the last
  one closes (not when ModRewind itself goes). Seen in the last 10 minutes, the next start waits up to 4 s for the page
  to come back before opening one. Each start has a new `boot` id: a page that sees it change reloads.
- **Who asks:** the tray (`open` on its pipe, for shortcuts, installer and icon), a second `server.js` and the notice
  button (`POST /api/page/open` → `{ handled }`; false means the caller opens one). A tray that hears nothing for 12 s
  opens one anyway. A start with Windows asks for nothing.
- **Bringing it forward:** the page puts `ModRewind (xxxx)` in its title for a moment and `ModRewind.exe --front-title`
  looks for the window with it, so only a window with ModRewind as its showing tab matches, in any browser.
- **Behind other tabs:** a browser can't be told to switch from outside. The tray shows "ModRewind is already open in
  your browser." Without the tray (run from source) another page is opened instead.
- **Half done** (`halfDone`): a pop-up (undo, turn-off, a question, a report), the path box, a note or a search being
  typed, a file being made. Then the page only catches up. See why asked over the crash pop-up closes it and goes.
- Not covered: a tab the browser has unloaded to save memory is not an open page, so another opens.

## Showing a file (`lib/show-file.js`, `helper/tray/show.cpp`)

The one way ModRewind opens Explorer on a file: Show the plugin, Show the Bridge, the report to send.

- **Why not just run Explorer:** Windows does not let a background program (our server) put a window in front, so
  Explorer only flashed on the taskbar.
- **Why `ModRewind.exe --show-file <path>`:** it needs Win32 calls (a script would mean compiling them on every click),
  the program is already shipped beside the app, and it works the same when the server runs without the tray. It is its
  own short process: no mutex, icon or server. The running tray is not asked, since it has no more right to the front.
- **What it does:** `SHOpenFolderAndSelectItems` (uses a window already on that folder), finds that window through
  `IShellWindows`, restores it if minimised, then `SetForegroundWindow` while attached to the front window's input
  (Vortex Collection Tools' way); a second try adds a key nothing uses. It looks at `GetForegroundWindow` before
  claiming success.
- **A tab behind another (Windows 11):** the shell does not turn to it. `WM_COMMAND 0xA221` ("go to tab N") is
  undocumented; the result is checked, so if Windows drops it the page shows the path instead.
- **Exit codes** 10 in front, 11 nothing opened, 12 opened but behind. Never 0: an older `ModRewind.exe` answers 0.
- **When it is not in front** (or the program is missing): the answer is `{ inFront: false, path }` (plain
  `explorer /select,` too, unless a window was already opened) and the page shows the path with **Copy** in a box that
  floats under the button (`sayWhere`, `.wherefile`), so nothing moves. Expected when the window in front belongs to a
  program run as administrator (not tested).
- Run from source, the helper must be built (`npm run build:helper`). The window itself is not covered by tests.

## The Windows installer (`installer/`, `scripts/build-installer.js`)

`npm run build:installer` makes `github-releases\ModRewind-Setup-<version>.exe` and its `.sha256`. Nothing is
published. Needs Inno Setup 6, Visual Studio (the helpers are configured with `--fresh`), a Vortex Bridge checkout and
the game plugin zip for the version in `skse/CMakeLists.txt`. The build stages everything in `build\installer\stage`
and stops if anything is missing, untracked under `lib`/`web`, or on the never-ship list. Ported from SkyrimNet
MultiProxy's installer.

- **Per user**, `%LOCALAPPDATA%\Programs\ModRewind`. The fixed `AppId` in `installer/modrewind.iss` is how an upgrade
  finds the copy: never change it.
- **Screens** New: welcome, folder, how it runs,
  progress, complete. Update: one page (folder, button **Update**), no tick boxes: the startup entry and desktop
  shortcut are kept as found. Removing: ask, closing, progress, complete. Progress lines are our own and name only
  what is happening (Closing, only if a copy was running; Adding shortcuts, only on a new install). "The game mod
  changed too" shows when the old copy's `plugins\` (before that layout, `github-releases\game-plugin\`) lacked the zip this installer carries (the
  zip's name has the version; logged as `Game mod changed: 0|1`).
- **Vortex Bridge page**, between progress and complete, only with `%APPDATA%\Vortex` there: no Bridge in its
  `plugins\` (a folder named `vortex-bridge`, or whose `info.json` says "Vortex Bridge") = install steps; the newest
  one older than the zip's (`BridgeVersion`, passed by the build) or unreadable = update steps; else no page. Never in a
  silent install. Vortex's folder is only read. The window grows for this page (`WidenForBridge`) and the two methods sit
  side by side, so nothing scrolls. **Show the Bridge** runs `ModRewind.exe --show-file` after
  `AllowSetForegroundWindow`. Test builds find no Vortex without `/VORTEXDIR=`; `/NOSHOW=1` opens nothing. Pictures:
  `tests/installer-bridge-pictures.ps1`. Vortex's shared (all users) mode keeps extensions elsewhere and is not looked at.
- **Look:** `WizardBackColor` and the mockup's colours for fields and grey text, `hidebevels`, our logo, Inno's
  built-in `windows11` style. No custom style file: making a `.vsf` needs Delphi's tools and none we found may clearly be
  shipped, so buttons, tick boxes, title bar and progress bar are the style's own. Text with bold parts is laid out by
  `Flow` (a static text takes one style). A path too long for its field takes a second line.
- **Tick boxes** (`TickAt`, `TickIndent`): the box alone, its words drawn beside it by `Flow` and clickable, so every
  screen has one gap and one left edge. The box keeps the words for a screen reader. The finished screen's is Inno's
  `RunList`, matched with `Offset`.
- **Starting focus** is a button, never a tick box (the style draws its dotted box on a focused one): **Install**,
  **Finish**, and **Cancel** on the removal window, where Enter straight away therefore cancels.
- **Uninstaller:** Windows' progress window is gone by `usPostUninstall` (using it there raises a null pointer), so
  the last screen is our own form, and nothing can be shown while history is deleted. `Pump` keeps our own windows
  painting while it waits.
- **Running copies:** Setup asks the tray to quit (`WM_CLOSE`) whichever folder it runs from (there is one tray per
  user), waits for the mutex and until none of the install folder's programs is in use. A copy with no tray
  (`node server.js`) has nothing to ask: it is found by `/api/ping` on port 47830 and Setup stops with a line saying to
  close its window. No route that quits the server was added. Nothing is ever ended. If a copy was running, the
  installed one is started quietly (the closed one, if nothing got installed). With Skyrim running, the player is told
  first.
- **Inno's preparing page** (`wpPreparing`) is shown whenever there is a `PrepareToInstall`, before and after the
  closing page, so `CurPageChanged` gives it our title and no description, and its message sits at the left with no icon.
  The closing page stays up through every wait: left early, the bare page shows through while files are still being let
  go. Setup has no other page of Inno's that is left as it comes (the rest are disabled, unused, or restyled).
- **`plugins\`** holds both zips a person installs in their mod manager. An update removes the older game mod there and,
  from before that layout, `github-releases\` (only once empty) and the root `vortex-bridge.zip`, only in a folder with
  our `installed.marker`. Uninstall removes `plugins\`.
- **Removing** closes only a copy whose program is inside the install folder.
- **Startup entry:** ticked for a new install; an upgrade starts from what is there. Only an entry that points into the
  install folder is ever removed.
- **Uninstall** removes the program and the `DiaryFolder` value, and keeps `{app}\data`. The tick removes that folder
  and nothing else: a link is removed, never followed. The Apps list runs it with `/SILENT /PAGE=1` (our screens, no second question). Run by hand,
  Windows' own question and "was removed" message appear as well.
- **Kept history is found again:** a removal that leaves `data\modrewind.db` writes `HKCU\Software\ModRewind`
  `KeptHistory` (the program folder); one that deletes it clears that value. A new install starts the folder page there
  (unless `/DIR=` is given) and, when it carries a history on, writes `DiaryFolder` itself, so the game mod writes there
  before ModRewind is first opened. Nothing is deleted on the way: `[InstallDelete]` still needs `installed.marker`.
- **Browse** is ours: Inno's adds `\ModRewind` to whatever is picked, which made a second, empty copy under a folder
  that already held one. A folder with `installed.marker` or a history is taken as it is. A copy run from its source
  (`server.js`, no marker) does not count.
- **The install folder** may not be, hold or sit inside `%LOCALAPPDATA%\ModRewind` (where the data used to be), be
  synced to the cloud (OneDrive, Dropbox, Google Drive, by path) or be unwritable without administrator rights.
- **Node.js update:** change `installer/node-runtime.json` (version, URL and the checksum from nodejs.org's
  `SHASUMS256.txt`).
- **Testing:** `npm run build:installer -- --test` then `node tests/installer-lifecycle.js`. A test build has its own
  identity, name, data folder, tray name and port, worked out from the checkout it is built in
  (`scripts/test-identity.js`), so terminals can test at the same time. Scripts close and delete only what carries their
  own. Its folders are `<MODREWIND_WORK_DIR>\modrewind-installer\<tag>` and `...\installer-look\<tag>` (the pictures; else the system temp folder).
  The real installer's identity is fixed in the script. The
  pages are not clicked by that run: after changing page code take pictures of every screen with
  `tests\installer-pictures.ps1` (it drives only windows carrying its own name). Build the helpers first: a stale tray
  puts a test copy's data in the wrong folder. The lifecycle run starts a copy from `build\installer\stage` and leaves
  a history there, so build again before the pictures (`installer-pictures-build.js` refuses otherwise: packed, that
  history would be removed with the program). The picture script only touches windows of its own run.
- **Grey text** (`Mute`): the dark style paints its own text colour unless `seFont` is taken out of the control's
  `StyleElements`.
- **Other screen scalings** can be checked without changing Windows: Inno sizes the whole wizard from its dialog font,
  so on a 150% screen `--test-font 6` or `12` lays out as about 100% or 200% (`--test-style light|dark` fixes the look).
- **Not signed.** To be signed before a public release: `ModRewind-Setup-*.exe`, the uninstaller (Inno's `SignTool`),
  `ModRewind.exe`, the four helpers and the game plugin DLL. `node.exe` already carries its publisher's signature.

## Tests stay off the screen (`tools/offscreen/`)

Anything a test or picture script opens goes on a hidden Windows desktop, never the one the person is working on (a Task
View virtual desktop would not do: new windows still come up in front). What works there and what doesn't is in
`tools/offscreen/README.md`; the folder stands alone so our other installers can copy it.

- **A new script that can open a window** calls `require('../tools/offscreen/offscreen').stayOffScreen()` first (a
  `.ps1` does what `tests/installer-pictures.ps1` does at its top). Checks that need no window run the installer with
  `/VERYSILENT /SUPPRESSMSGBOXES` as well.
- **Explorer and the browser still reach the real screen**, so tests keep `MODREWIND_NO_EXPLORER`, `MODREWIND_NO_BROWSER`
  (`tests/_setup.js`) and `MODREWIND_TRAY_ANSWER`.
- **Only on the real screen** (not run by default): the icon by the clock (`node tests/test-tray.js --on-screen`), tray
  notices, which window is in front and the dotted keyboard focus box, Explorer coming forward. A script for one of
  these calls `onScreenOnly()` and refuses without `--on-screen`.
- **Pictures** match the real screen at its scaling, light and dark.

## Crash evidence (`lib/evidence/`, `helper/dump-reader/`)

No screens; See why draws it. `GET /api/crashes/:id/evidence` (a run id, or `crash-pid<N>-<s>` for a crash no
run claims) and `GET /api/crashes/:id/crash-report` (the raw report, as JSON text). Read only.

### One crash, counted once

`index.js collect()`: runs judged Crashed / Crashed while closing, with their records; then records no run claims,
grouped by process id (a crash report's pid comes from its PROCESS INFO; its time from `CRASH TIME:`, not the file
time). A report whose pid differs from the run's is dropped; one with no pid matches by time and is *loose*.

A loose report may be another crash's. Its stack, lead and records are still shown, but the other sources' error,
registers and loaded files come first (the report only fills what they lack), and the error key, signature and `path`
are built as if it were not there (`crash-facts.js` `withoutLoose`). So a crash with only a loose report, which includes
every Trainwreck report with no crash data, is grouped with no other crash.

### Sources, in order of trust

- **Crash report** (`crash-report.js`): Crash Logger SSE/AE or Trainwreck text. Facts only: error, pid, frames (probable / scan),
  registers, named objects (record + plugin), modules, plugins. Each frame keeps `fn`, the function Crash Logger
  resolved (the text after `|`, cut to the qualified name: no source path, which holds the mod author's folders, no
  return type, parameters or decorated name). Module names match case-insensitively (`KERNEL32.DLL`).
  Trainwreck (`parseTrainwreck`, chosen by its `trainwreck vN` second line) fills the same shape from space-indented
  sections. It writes no crash time, pid, `.esp` list or record names, so it is always matched by file time (a loose
  source: it never raises a mark by itself) and names no records. Layout taken from three public v1.4.0 reports.
  Crash Logger before 1.20.1 writes a register's record (`File:`, `FormID:`, `Name:`) on the lines one step under
  the register; deeper lines are about the place it sits in. Light plugins read `[FE:  0]`.
- **Crash data** (`dump-reader.js` → `helper/dump-reader`, C++): dbghelp's `MiniDumpReadDumpStream` + `StackWalk64`.
  Windows' dumps hold no code, so code and unwind tables come from the module file on disk, only when its
  TimeDateStamp and SizeOfImage match the dump. Also a stack scan (return addresses after a call instruction).
  60 s and 768 MB limits (job object). Results cached in `data/evidence/dumps/` (read again when the reader's format
  moves on, or when tables a walk was missing have since been kept). Build: `npm run build:helper`
  (CMake + VS; `CMAKE=` when not on PATH) → `helper/bin/modrewind-dump-reader.exe` (gitignored), or
  `MODREWIND_DUMP_READER`. No reader: the crash data source is skipped. The disk file is mapped with
  `LOAD_LIBRARY_AS_IMAGE_RESOURCE` alone (adding `AS_DATAFILE` can give the on-disk layout). Every stream's counts are
  held to the stream's size.
  The walk of the other threads (below) is capped at 5 s; the crashing thread's own walk does not depend on it.
#### Walking past files that have changed (`helper/dump-reader/tables.h`)

Windows' small dumps hold no module headers, code or unwind tables. When a module's file is no longer the build that
crashed, `StackWalk64` gets no function table, takes the function for one with no frame and reads whatever is on top of
its stack as the return address: the walk turns to rubbish at that module. Seen with a runtime swapper, which puts
1.7.104 back over `SkyrimSE.exe` as soon as 1.6.1170 closes (every walk ended at `SkyrimSE.exe+0xCE95EB`), and with
mods turned off or updated after the crash.

- While a run is live, `dump-reader.js` `watch` runs the reader with `--keep-process <pid>`, when first seen and 90 s
  later. It lists the process's modules (read only), opens each one's **mapped** file (right even if the name has been
  given to another build since) and keeps headers, `.pdata` and the unwind records in `data/evidence/unwind/`,
  compressed. **No code, no data, nothing from the process's memory.** Windows' background priority; a build already
  kept costs a header read. About 600 files and 33 MB on a very large setup, 2 s the first time. Builds no game has
  loaded for 60 days are removed.
- Files are named by header timestamp and image size, which the dump records per module, so a table only ever serves its
  own build. The walk uses: dump memory, then the matching file on disk, then the kept tables. With kept tables the
  walker's code reads (its "is this function already leaving?" check) get zeros; the stack scan still says *unknown*.
- **A walk ends at the first file with nothing to walk out of it** (no headers from any of the three): that line is
  kept, nothing after it. `crash-facts.js` `walkedLines` cuts an older kept answer the same way, so a guessed line
  never reads as walked or gives a thread an owner.
- `missing` in the answer lists modules the walk had no tables for. When the game exe is one, copies beside it
  (`*skyrim(se|vr)*` `.exe`/`.bak`/... in the game folder and its subfolders but `Data`) are tried.
- A crash before the first look, or from before ModRewind ran during play, has only the disk.

- **Windows records**: Application 1000/1002 (`crash-records.js`); in `windows-records.js` (±10 min): System 4101
  driver reset, 2004 low memory, errors from `nvlddmkm` (13, 14, 153) and `amdkmdag`/`amdwddmg`, and WER 1001
  `LiveKernelEvent` 141/117 (the graphics card stopped answering); drive errors (`disk` 7, 11, 51, 153; Ntfs 55;
  `storahci`/`stornvme` 129) and `WHEA-Logger` hardware errors (level 3 = corrected, which can come by the hundred),
  both for Ask your AI only (`see-why.js` `PC_ONLY`). WER logs one report again for weeks (200 events for
  one dump on the dev PC), so its time comes from the dump's name (`WATCHDOG-yyyymmdd-hhmm`), never the event.
  See why shows one graphics row (reset, then hang, then error).

### Files to mods (`files-to-mods.js`)

Vortex's `Data\vortex.deployment.json` (and the root `.dinput`/`.enb` records) is streamed (210 MB on a real setup,
~1 s) keeping only `.dll .exe .asi .esp .esm .esl`, and kept as `data/deployments/<kind>-<deploymentTime>.json`
whenever it changes (background, from `app-state.js`; off with `MODREWIND_NO_DEPLOYMENT_SNAPSHOTS=1`). A crash
uses the newest snapshot at or before it (`deployment-at-run`); older crashes use the oldest one
(`later-deployment`, `uncertain` when the history shows a change to that mod since). Not in the record:
`notFromMod`. No snapshot at all: `unknown`. The Bridge has no route for this record; it is read from disk.
"Before it" means before the run started (the files the game loaded), not before the crash.

The record is read by line, following its indentation: a line ending `{` or `[` opens a level, a bare closing bracket
ends one, so a file's own lists (`merged`) don't end the file list. Not indented: parsed whole (≤ 64 MB). Ends with a
level still open (Vortex mid-write): an error, read again next refresh.

An `unknown` owner (Mod Organizer 2, or no snapshot yet) is still named: freeze and crash rows show the file name with
"mod unknown", and get no Turn off (that needs a mod).

### Facts, same finding, marks

- `crash-facts.js`: each stack as entries (consecutive lines in one module are one entry). `module-kinds.js` sorts
  modules: game, hook framework (Tullius's list), overlay, driver, Windows, other. The lead is the first entry that
  is not a victim (game, framework, Windows, driver, unknown), per source. An entry keeps `fns`, every line's `fn`
  in order (Technical details shows the first, the rest on hover); a stack scan line's name never joins an entry read as
  a call. `lead.calledBy` is the crash report's next entry
  after the lead when it is another mod's file (`callerOf`): probable lines only, never the stack scan, never the
  game, Windows or a driver. See why shows it on the lead's row.
- Kinds go by name, then path: a file under `C:\Windows` is Windows' even with a framework's name (`d3d11.dll`,
  `dxgi.dll`; overlays and drivers there keep their kind). A source with no paths takes a System32 name as Windows'
  (`systemPath`, never a framework's name, never a file a mod deployed). ModRewind's own plugin found by a stack scan
  is never named (a leftover of its ping).
- Same finding (`suspects.js` `alike`): `signature = errorKey | lead module` equal (errorKey adds the fast-fail code
  for 0xC0000409; with no lead from a source tied to the crash the signature is null and never matches), **or**, so that removing the first mod does not make the same crash look new, all of: the same
  errorKey, the same place where it stopped (`path.at`, module+offset), the same game version when both say, and 3 or
  more shared places in the game's own code (`path.game`: up to 10 near the top of each stack, walk and scan, the
  stopping place not counted). The error alone is never enough: a crash with only a Windows record (no fast-fail code,
  no stack) joins nothing this way. Compared against the crash being looked at only (not chained).
- A mod a like crash happened without (its file is not in that crash's full list of loaded files; a full list holds the
  game exe) is "not needed": the lead is capped at Possible (`why: not-needed`), and its row says so. `earlierLeads`:
  mods first in an earlier like crash and no part of this one, shown in Other findings ("You turned it off" only when
  the change history says so). When another mod was first in some like crashes (`like.mixed`), rows of one mark sort:
  not-needed last, then by how many like crashes they are in.
- Windows keeps only the newest few dumps. A deleted one that ModRewind had read still counts, from the kept answer in
  `data/evidence/dumps` (`dump-reader.js` `kept`, `crash-records.js` `crashDumps`).
- A stack walk that reaches no mod takes the mods after it from the stack scan (`crash-facts.js` `dumpFrames`).
- Known game functions (`game-functions.js`, `data/game-functions.json`): Address Library names a game line (names are
  AE ids, 1.6 only), kept in the crash's `gameFunctions`.

#### Hooks that only pass a request along (`pass-along.js`)

The shape, on lines read as calls only: a game function (any one Address Library places, named or not), then two or
more mods' files in a row. The outermost one asked. The ones between are **not** passed over for being between: a hook
that damages what it passes looks the same, and so does a library that asks the game for another mod. A file is passed
over (`passedOn`: never the lead, still in the rows) only on one of:

- **absent** (`suspects.js` `settle`): a like crash reached the same function and its full list of loaded files does
  not hold the file;
- **own-log**: `<name>.log` in the SKSE folder has a line saying a hook went in that names the function, or an address
  ending in the function's last four hex digits (the game loads on a 64 KB line), **and** another mod further out
  started the crashing thread (`facts.threadOwner`: the walk reached `ntdll` and the first non-Windows file inside is a
  mod's). The log is the one on disk now, so after a mod update it speaks for the newer build.

No list of mods. `facts.passAlong` says which files and why. Because the pass-over changes a crash's lead and
signature, `settle` reads every crash first and then re-ranks (`facts.mark`), before `rate`.

#### The best guess for a crash read part way (`suspects.js` `settle`, `facts.guess`)

The lead line gives the best guess. A crash whose walk stopped for a missing file (`facts.cutShort`) among the mods
a game function was reached through, or before any mod, gets the mod that **every** like crash read to its thread's
start names as both lead and thread owner (for the same function, when this walk got that far). It must be loaded here
and in all like crashes and show somewhere in this one (the search counts for this only). Not when a crash report read
this crash's stack.

`rate` lists it first: Possible, no sources, `why: 'asker-in-like-crashes'` (See why links it to the crash data, where
the pop-up says why); the measured lead becomes `involved` and
keeps its reason. `facts.lead` and `signature` are untouched, so a guess never counts as support, "first in N crashes"
or an earlier lead anywhere.

#### Saved facts with no row of their own yet

- `facts.otherThreads`: for each game function on the crashing walk, how many other threads were inside it
  (`walked`, with a count per file) and how many were only found by searching their stack (`scanned`); never added
  together. A function's `.pdata` entry is the unit, so a split function counts low: read them as "at least".
  It is what was seen, not proof of a race.
- `facts.runtimeArgument` (`runtime-argument.js`): on fast-fail 5 in `ucrtbase.dll`, the C function called and, when
  proved, its empty first argument. The proof needs the runtime file on disk to be the dump's build: one jump into the
  complaint, taken on `test rcx, rcx`, no fall-through, and the caller's copy of its argument (passed on by the
  instruction before the call) in a register still zero that the failing function never saved (so never changed). Code
  is read an instruction at a time (`x64-length.js`; an instruction it does not know proves nothing), while the search
  for other jumps in stays byte by byte so none is missed. Asked when the dump is first read and kept with the
  reader's answer, since a Windows update replaces the file. Checked against ucrtbase 10.0.26100 (this PC's); other
  code layouts give the function name only.
- `facts.runStage`: from the run file, its stage, what was loading, what had been slow, what it was doing, whether a loading screen was up and for how long, and how
  long since the new game, the save load and the start. null for a crash no run claims.

- `suspects.js` marks: **Strong** = the lead, named first by the crash report (tight pid match) and the crash data in
  2+ like crashes, in each of which at least one of the two read it as a call (`lead.walked`: dump walk or the report's
  stack, not a scan; two scans search the same memory; otherwise `why: both-sources-scanned`); **Likely** = the lead in 2+ like crashes, or the lead whose own code was running (`own-code-at-crash`,
  even on a first crash: pid-matched report, first mod in the `[P]` lines, a resolved function name, not a framework;
  `crash-facts.js` `ownCodeAt`); **Possible** = other mod-owned modules in the first 10 entries, frameworks included.
  One crash: nothing above Likely. Loose reports never raise. A change to a mod is
  reported beside it, never raises it. Named records are context, not marks.

### Mods' own function names (`function-names.js`)

For every walked line in a mod's DLL: when the file at the dump's module path has the dump's header time and image
size, the function holding `offset - 1` is found in `.pdata` (chained ranges back to the first) and every
`lea reg, [rip+x]` in the code is read once. A text counts when it is a whole qualified C++ name outside the usual
libraries (`LIBRARIES`). It is the function's name only when it is the one such text the function points at **and no
other function points at it**; otherwise it is a candidate, shown in Technical details only, marked "possible". Inlined
loggers are why. Computed when the dump is read (about 0.1 s for a 75 MB DLL) and kept with the answer
(`functions`, `namesVersion`), so an update to the mod later loses nothing; raise `VERSION` when the rules change.
`inIts` (`see-why.js`) is the innermost walked line of the row's file, and never a pass-along file's.

### Mod crashes we have worked out (`mod-crashes.js`, `data/known-mod-crashes.json`)

All must hold, from the crash data alone: exception and fast-fail code; the mod's DLL is one of the entry's builds
(header time and size from the dump, never a folder or version name); the walk goes through the entry's offset; that
mod is the walk's asker of the entry's game function; and at least `otherThreads` other threads of that mod were walked
into the same function. A match replaces See why's best guess (marks unchanged) and adds the author's facts to
Technical details, Copy summary, Ask your AI and the report.

Before adding an entry, prove and write down: the cause as far as it can be shown, and say
what is only indicated; the same path in two or more crashes; the exact build's header time and size, read from a dump;
the offset in that build; and that nothing else in the player's crashes matches it. A new build of the mod is a new
look, not a copied number. The words go through the copy review.

### Known crashes (`known-crashes.js`)

`data/crash-fix-compendium.json` from `npm run refresh:crash-catalogue -- --repo <clone> --addrlib <plugins dir>`
(clones when no `--repo`). A match needs the faulting module+offset; game offsets are for 1.6.1170, other AE
versions go through Address Library (`address-library.js`, id + distance; `MODREWIND_ADDRLIB_DIR`). Only 1.6: 1.5.97
numbers its ids differently, so it can't be translated. Then signs (registers as 64-bit values, exception, names in the
report text): when a register or name can be checked, one must hold (the exception alone is shared by most crashes);
with only the exception to check, it must hold. An address with `needs` counts only when the report text holds one of them (never without a report): the
read lock `+0CC90CF` ends three different crashes. A page the tool can't read, or an address on it that is not the
crash place, is fixed in `crash-fix-compendium.overrides.json`. `CrashFixCompendium.log`
gives each fix's state and fire count.


## Freeze clues (`lib/freeze-clues/`, `helper/freeze-reader/`)

Which mods a frozen game was stuck in, looked at **from outside the game** while it is frozen (Tullius CTD Logger's
and The Watcher's approach). Nothing of ours is loaded into the game or written to it.

### When

`lib/app-state.js` calls `freezeClues.watch(runs)` each refresh (5 s). A run that is still running and whose last
`stopped` has no `moving_again` (not minimised; a stuck loading screen counts, an ordinary one never) gets **one capture per stop** (at most 5 per
run), one capture at a time, in the background. So the first check comes 10 to 15 s into a freeze (the plugin's
`StopAfterSeconds` plus one refresh). **The app must be open while the game runs**: a freeze with no capture shows only
what 1.0 showed, plus a line asking the player to keep ModRewind open. Started by the app, never by the game (under MO2
a helper started from inside the game runs in its virtual file system and can fail silently).
`MODREWIND_NO_FREEZE_CLUES=1` turns capturing off (the tests set it); `MODREWIND_FREEZE_READER` points at another build.

### The reader (`modrewind-freeze-reader.exe`)

`npm run build:helper` builds it with the dump reader into `helper/bin/` (gitignored); C++, static runtime, 256 MB job
limit. Args: `--pid --exe --started-ms --checks 12 --every-ms 1000 --max-ms 18000`. It refuses a process whose exe name
differs or that started more than 30 s after / 10 min before the run's first line (a reused process id). Main thread = the thread
that owns the game's window (visible, no owner, not a tool window; the oldest such thread when there are several), or
with no window the process's earliest-created thread. `start.mainBy` and `start.oldestThread` are stored with each
capture: that Skyrim's window is on its main thread has not been checked on a real game. Creation times can tie. The
module list is replaced only by a good read, so a failed one keeps the names already seen. Each check:

1. `GetThreadWaitChain` (synchronous session, `WCTP_GETINFO_ALL_FLAGS`) for the main thread; for every other thread,
   kept only when Windows reports a cycle (deadlock). The other threads get 1 s per check, the next check carrying on
   where this one stopped (threads already in a cycle first), so a game with many threads can't use up the deadline.
2. For the main thread, every game thread its chain names as an owner, cycle threads, and, when the chain names no
   other game thread, the 2 threads that used the most processor time since the last check (`GetThreadTimes`; only
   those that ran a tenth of it or more; 8 stacks at most):
   `SuspendThread` → `GetThreadContext` → `VirtualQueryEx` + one `ReadProcessMemory` of the stack (≤ 512 KB) →
   `ResumeThread`. Reads only in between (not timed separately). Process handle: query + read +
   synchronize only (no write rights); thread handles: suspend/resume + get context.
3. Walk with `StackWalk64` over the copied stack, code read live from the game, each module's `.pdata` read once and
   kept (headers checked first; neither changes while the game runs); plus a scan of return addresses after a call
   instruction (the dump reader's test) as a fallback. A stack read that stops part way keeps the bytes it got.

One JSON line per check, flushed at once (`start`, `check`..., `end`, or `error`); the app keeps what it got even if
it is cut off. `end.why` is `the game closed` or `out of time` when it stopped short. Checks start `--every-ms` apart
(the check's own time counts), at least 100 ms of rest between two.

#### A paused game thread is always released

A suspended thread stays suspended if whoever suspended it goes away, so:

- `__finally` releases it, inside an `__except` (without a handler an unhandled fault ends the process before any
  `__finally` runs). Nothing is allocated during a pause.
- A watchdog thread releases a pause older than 2 s (a read that never returns); that stack is thrown away.
- `--max-ms` is the reader's own deadline: no new pause after it, and the watchdog releases and ends the process even
  with the main thread stuck in a wait chain call. The app passes checks x interval + 6 s (18 s), under the 20 s the
  server waits for it on Quit (`tray-link.js` `FINISH_MS`) and the tray's 25 s.
- It is started detached (`run-hidden.js` `execOutliving`): Node ends an ordinary child when it exits or is killed, at
  whatever moment that is. The app's own time limit (checks x interval + 60 s) stays as a last resort.
- **Not covered:** something else ending the reader within the few ms of a pause (Task Manager, or the tray ending its
  job object after the server has died, which takes detached children too).

A check takes ~200 ms on the stand-in (most of it is the wait chain of every
thread). **Why not a process snapshot:** `PssCaptureSnapshot` with a VA clone (Tullius's dump) charges the game's whole
private memory a second time; thread contexts alone would still need a live stack read, so pausing the 2 or 3 threads we
read gives an exact stack for less. Dropped: the wait chain's `WaitTime` (not a usable length on this Windows).

Stored per run in `data/freeze-clues/<run id>.json` (`captures[]`: `stopAt`, times, the slimmed checks, `error`).

### Marks (`analyse.js`)

Per usable check (no error, a main-thread stack, taken before the stop's `moving_again`): **lead** = the first
mod-owned file on the main thread's stack after Windows', the game's, the drivers', frameworks' and overlays' files
(the crash rule: those are where it shows, not who did it; overlays sit in every frame's drawing path); **holder** =
when the chain says the main thread is `blocked`, the lead of each game thread the chain names as owner; **path** =
other mod-owned files in the main stack's first 10 entries (frameworks included, never leads). Owners come from
`files-to-mods.ownersAt(capture time)`.

- **Likely**: the lead at every usable check, at least 3, on the **walked** stack each time, not a framework. One freeze
  never makes anything Strong. A walk under 3 frames falls back to the scan of return addresses, which can hold stale
  ones, and every check of one frozen game repeats the same leftovers; so a lead the walk never reached stays Possible
  (a file on the short walk itself counts as walked). Crash Logger's records are all scans: alone, never Likely.
- **Possible**: a lead at fewer checks, a holder, the path, and:
  - **deadlock**: the lead of each other thread in a wait cycle, whether or not the main thread's chain reaches it;
  - **busy**: the lead of a busy thread, only when seen at half the checks after the first, and at least 2. A busy
    thread is not proof of anything (it may be another waiter, or ordinary background work);
  - everything on a loading screen found stuck by length (`longLoad`).

Our own run recorder is never a deadlock or busy clue.

Words follow the data: "waiting inside its code" only when the chain says `blocked`, "running its code" when
`running`, else "in its code"; "The thread Skyrim's main thread was waiting on was in its code" only from a chain owner.
Mods on the path are "On that path" (BlackBox's wording), never blamed. Technical details: the first check's wait chain
as one line, then the main thread's entries with offsets.

The capture shown is the last real stop's, else a later one, never an earlier stop's (the game got over that one).

### Crash Logger's freeze records (`crashlogger-records.js`)

`threaddump-*.log` (hotkey) and `freezedump-*.log` (automatic, 1.28.0+) beside the crash reports. Listed through
`other-reports.js` (written within 15 minutes of the run's last line) and dropped when made
before the freeze began. The main thread of each record is one "check" for `analyse.js`, so the marks follow the same
rules (all scan, so always Possible); a mod our own checks also name keeps our mark and gains the record as a second
link, whose pop-up leaves out its own "Why this mark" when the marks differ.

- **Why a record's list is a clue only:** after the first line it is every code address found on the thread's stack,
  not a walked call stack. Our own run recorder's addresses are dropped (its ping leaves them there).
- **Which thread is main:** an automatic record names it. A hotkey record does not: the id from our own capture or an
  automatic record of the run. With neither, that record gives no clues: `THREAD 1` is only the first one listed.
- No module paths in a record, so a name found in System32 counts as Windows' own.
- A custom "Crashlog Directory" in `CrashLogger.ini` is not followed (crash reports have the same limit).

### Other mods' freeze reports (`other-reports.js`)

Shown in See why's Other findings, opened as plain text with credit. Never parsed (Crash Logger's records apart, above): BlackBox's `Hang_*.txt` in
`<Documents>\My Games\<game>\SKSE\BlackBox\`, and Tullius CTD Logger's `SkyrimDiag_*Hang*_SkyrimDiagReport.txt` in
`<game>\Data\SKSE\Plugins\Tullius Ctd Logs\` or `%LOCALAPPDATA%\SkyrimDiag\Tullius Ctd Logs\` (MO2's overwrite folder
is not known yet). A file belongs to a run when written between its start and 5 min after its last line, and before
the next run began (all three sources).
`GET /api/runs/:id/freeze-report?source=&file=` reads only a file that listing returns (≤ 512 KB; Crash Logger's ≤ 8 MB).
`MODREWIND_BLACKBOX_DIR`, `MODREWIND_TULLIUS_DIR` override the folders.

### Known limits

- **Many locks are invisible.** Skyrim's spin locks (`BSSpinLock` and the like), SRW locks (MSVC's `std::mutex`) and
  plain events name no owner, so only the busy threads are looked at, and a holder that is asleep is missed; naming it
  needs the lock's address and layout from the game (BlackBox does this; not done).
- No reported cycle does not prove there is no deadlock (The Watcher's note); a thread's stack names whose code it was
  in, not who is at fault.
- A main thread that is busy (not blocked) moves between checks; its lead must still be the same at every check for
  Likely.
- Only the first capture's first usable check feeds Technical details and the pop-up's chain.
- Tested on a stand-in frozen program (`helper/freeze-reader/stand-in`: a main thread inside one DLL waiting on a
  critical section held by a thread inside another), never on the real game.

### Tests

`tests/test-freeze-clues.js`: marks and words on made-up captures, the reports finder, and two live tests that run the
real reader on the stand-in (skipped when it is not built). `node tests/see-why-shots.js` draws Example C (made-up
names) in both themes and its pop-up.

`tests/test-freeze-reader-safety.js`: a paused thread is released when a read hangs or faults, the deadline, the main
thread by its window, and the reader finishing after the program that started it is killed. It uses
`modrewind-freeze-reader-test.exe` (the same source with `--test-hold-ms` and `--test-fault`, built beside the
stand-in, never shipped).


## The freeze notice (`lib/freeze-notice.js`, `helper/freeze-notice/`)

Tells the player while the game is frozen. `app-state.js` calls it after the freeze clues; one notice per stop of a
running run, closed when the stop ends (`moving_again`, or the stuck load's `loading_ended`) or the run stops being
live. Closing it with its x keeps it closed for that freeze. Ordinary freezes get it too, so it appears 10 to 15 s into
one.

- **A window of our own** (`modrewind-freeze-notice.exe`, built by `npm run build:helper`), not a Windows
  notification: Windows' Do Not Disturb turns itself on during full screen games and would swallow it.
- `WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`: on top, never takes focus (not even when clicked), no taskbar
  button. Nothing is drawn into the game or sent to it.
- **Where:** where Windows' own notices are, bottom right of the main screen (the one with the taskbar clock), wherever
  the game is. 24 px (scaled by that screen's DPI) inside the work area, so it clears a taskbar of any height; with an
  auto-hidden taskbar the work area is the whole screen. Its height comes from its lines, upward from that corner.
- **Exclusive full screen hides it** (no outside window can draw over that). When Windows reports one
  (`QUNS_RUNNING_D3D_FULL_SCREEN`), it is on the main screen (or its window can't be found) and there is a second
  screen, the notice goes to the bottom right of that one. Borderless and windowed are fine.
- **Kept, to count false alarms:** `data/freeze-notices.json`, the last 200 windows: run, `stopAt`, `shownAt`,
  `recovered` (true: it moved again; false: the game ended first) and `afterMs`, how long it stood still. The log says
  the same in one line.
- Ends by itself when the app or the game ends. Not built: no notice, one log line. A window that fails to start does
  not count as told (`showWindow`'s `onFail`, the crash notice too), so the page says it.
- **Words only claim what is true:** "checking it now" only after the freeze reader has made a real check
  (`freezeClues.checking`; the window waits up to 15 s for it). The hotkey line comes from the player's
  `<game>\Data\SKSE\Plugins\CrashLogger.ini` (`lib/crash-logger-hotkey.js`) and needs `CrashLogger.dll` beside it,
  `Enable Thread Dump Hotkey` on, and key codes we can name. Under Mod Organizer 2 those files are not in `Data`, so
  the line is left out.
- `--render <file.bmp>` draws it without showing it. `MODREWIND_NO_FREEZE_NOTICE=1` turns it off (the tests set it).
  Tests: `tests/test-stuck-load.js`. Not yet tried over the real game.


## The crash notice (`lib/crash-notice.js`)

Says once that Skyrim crashed, in the freeze notice's window, with **See why**.

- **One crash, one pop-up:** every answer carrying the history's `version` also carries `crashSettled`: the runs this
  window announced, plus those whose See why was opened. The page's own pop-up (`see-why.js`, `settleCrashes`) skips
  them and closes one already up (it can show "closed unexpectedly" before the crash record arrives). With no helper
  nothing is announced, so the page still says it. Kept in memory only.
- **One freeze, one pop-up:** `crashSettled` also holds the runs the freeze notice showed a window for. A run that ended
  before its window was up (it waits for the first check) still gets the page's pop-up.

- **Who is told:** the newest run, judged `crashed` or `crashedClosing`, that ended while the app was open (the app saw
  it running, or it started after the app did). So nothing is kept on disk, and a restart never brings up an old crash.
  A run marked by the player, a freeze, an unknown result and a normal quit are never told.
- Called from `app-state.js` **after** the new view is published, so the button always finds the run. It does nothing
  until `server.js` is listening and has given it the address.
- The window closes on its x or its button, when See why for that run is opened (`/api/runs/:id/see-why`), when the
  next game starts, or when the app ends.
- With no game running there is no `--game`; it sits in the same corner as the freeze notice. `--button` and `--open` add the
  button; the helper refuses any address that is not `http://127.0.0.1:`.
- `MODREWIND_NO_FREEZE_NOTICE=1` turns it off too. Tests: `tests/test-crash-notice.js`. The click that opens the
  browser has not been tried by hand.

## Stutters and what was busy (`lib/pc-watch.js`, `lib/stutters.js`, `helper/pc-watch/`)

The plugin's `stutter` lines (1.1.0, "Stutters" under the run recorder) say when and how long; this says what else was
busy on the PC then, so a stutter caused by another program points at it. Nothing runs inside the game.

### The watcher (`modrewind-pc-watch.exe`)

`npm run build:helper` builds it into `helper/bin/` (gitignored); C++, static runtime, Windows' own libraries only. Args:
`--parent <app pid> --every-ms 5000 --top 5 --skip <game pid>`. Every 5 s one JSON line: `t`, `cpu` (whole PC busy, from
`GetSystemTimes`), `memFreeMB` / `memTotalMB` (`GlobalMemoryStatusEx`), `top` (the 5 busiest other programs: name and
share of the whole processor over the interval, summed per program name), `topMem` (the 5 programs using the most
memory: name and `mb`, the private working set summed per program name), `gameMB` (the `--skip` process's working set; absent once
it is gone), `gpu` (below), `selfCpuMs` (its own processor time). Entries of both lists also carry `product` / `desc`
and, for a shared engine, `owner` (below).

- **Why `NtQuerySystemInformation(SystemProcessInformation)`:** one call gives every process's name and processor time,
  with no handle to any of them (so the antivirus and other protected processes are seen too). `tasklist`, PowerShell
  or WMI each start a heavy program or query per sample; `typeperf` fixes its process list when it starts and gives
  localised counter names.
- Below-normal priority; ends on its own when the app ends (it waits on the parent's handle), so it never lingers.
- **Measured cost:** 109 ms of processor time over 62 s (12 samples) on the dev PC with about 350 processes and a
  compile running: **0.18% of one core** on average (about 9 ms a sample; the last 5 s took 16 ms, 0.3%). With memory per
  program (2026-12-05): 125 ms over 62 s with about 500 processes, **0.2% of one core** (about 10 ms a sample). Memory
  comes from the same call, so it adds next to nothing.
- **Private working set for other programs** (`WorkingSetPrivateSize`; the whole set when that reads as nonsense):
  summing whole working sets counted shared DLLs once per process, gigabytes too much for a browser. It is also what
  Task Manager's Memory column shows. The game keeps the whole working set, as Crash Logger's PROCESS MEMORY line does.
- **Processor shares** are of `GetSystemTimes`' total, the same clock as `cpu` (it stands still in sleep), kept within
  0 to 100. A program started since the last sample counts all its time, so a short updater or scan is not missed.
- The game itself (`--skip`), the idle process and the watcher are left out of the lists.

### The PC's readings (`helper/pc-watch/readings.h`)

Added to each line, **each left out when it can't be had** (never a zero for unknown). All without administrator rights:

| Key | From | Notes |
|---|---|---|
| `commit` | `GetPerformanceInfo` | committed memory and its limit: allocations fail at the limit with RAM to spare |
| `pageFile` | `NtQuerySystemInformation(SystemPageFileInformation)` | size and use now; `sizeMB: 0` means there is none |
| `game` | the same process list as the rest | share of the whole processor, committed memory, handles, threads |
| `gpuLoad` | `GPU Engine(*engtype_3D)` counters | the 3D engine of the game's card, everyone and the game; compute-only load is not counted |
| `gpuCard.tempC` | `D3DKMTQueryAdapterInfo` (`ADAPTERPERFDATA`, what Task Manager shows) | any make; NVML when Windows gives none |
| `gpuCard.powerW`, `powerLimitW`, `heldBackBy` | `nvml.dll` from System32 | NVIDIA only, and only with exactly one NVIDIA card. `heldBackBy`: `heat`, `power`, `hardware`; a card at its power limit under load is ordinary |
| `drives` | `GetDiskFreeSpaceEx`, `LogicalDisk % Idle Time` | `--drives` plus the page files' drives; network drives are skipped (a look could stall) |

Once per game, a `{"pc":…}` line: Windows' build and release, each present display adapter's driver version, driver
date and install date (SetupAPI device properties), and the page files' drive letters. No processor temperature or
throttling: Windows gives none reliably without a driver.

`pc-watch.js` finds the game's drive from the run's exe path and the mods' drive from `stagingPath` at the top of
`Data\vortex.deployment.json` (Mod Organizer 2's mods drive is not looked up). A run that ends badly saves
`history` (every kept sample's numbers, about the last minute), `pc` and `roles` in `data/crash-busy/<run id>.json`
beside `samples`; a freeze look saves the same as `captures[].pc` in its record. `see-why.js` carries them as
`pcReadings`, which only `ai-report.js` reads ("The PC at the time").

**Cost, measured** (dev PC, about 500 processes, both builds side by side for 66 s on a stand-in): the previous watcher
11.8 ms of processor time a sample (0.23% of one core), with these 16.9 ms (**0.34% of one core**), below-normal
priority, nothing inside the game. Not measured with Skyrim running, and the counters' own work outside this process is
not in the figure.

### Program names (`lib/program-names.js`)

Shown as `Alienware Command Center (AWCC.UCSubAgent.exe)`; the file alone when there is no name. Worked out as each line
is read and saved as `app` in the record, so older records stay as they were.

- **Read without opening the program:** `NtQuerySystemInformation(SystemProcessIdInformation)` gives a process's file
  from its id, protected ones too; the watcher reads that file's version details (`\\?\GLOBALROOT` + the NT path),
  once per file. Files on network shares are not read. Only for the processes that make the lists.
- **Rule:** product name, else description. A value that is only the file name again (with or without `.exe`), looks
  like a path, or is empty is not a name. Every part of Windows has the product "Microsoft Windows Operating System",
  so its description is used (else "Windows"). Trademark signs are dropped; 80 characters at most.
- **Built-in list, Windows' own only** (checked on Windows 11): `MsMpEng.exe` is "Windows Defender"; `System`,
  `Secure System`, `Registry` and `Memory Compression` are "Windows" (nothing to read).
- **Processes of one name that say different things** (two programs' `claude.exe`) get no name: one is never given
  another's.
- **Shared engines** (`msedgewebview2.exe`, `QtWebEngineProcess.exe`, `CefSharp.BrowserSubprocess.exe`): each owner's
  share is its own entry. The owner is the first ancestor that isn't the engine, believed only when older than its child
  (ids are reused), never `explorer.exe`, `svchost.exe`, a shell or another part that starts things for others. No
  owner, or one with no name: the engine's own name.

### Graphics memory

`gpu: { usedMB, totalMB, gameMB }`: dedicated memory of the card the game is on (the one it holds the most of), from the
counters `GPU Process Memory` and `GPU Adapter Memory` ("Dedicated Usage", any make of card) and the card's size from
DXGI (`DedicatedVideoMemory`, matched by LUID). Sent only when all three are known and the card has 512 MB or more of its
own (a chip that borrows the PC's memory has a token amount, and "N% full" of it would mean nothing). Missing counters
mean no `gpu` at all, never zero. Load comes from the GPU Engine counters (above).

- The query is opened once and collected each sample; a wildcard counter picks up processes that appear later.
- **Measured** (dev PC, RTX 5090, about 500 processes, a stand-in holding 2 GB read back as 2,064 MB; not measured with
  Skyrim itself): opening costs about 0.25 s of processor time once, a collect under 1 ms. Over 60 s the watcher used
  437 ms against the previous build's 125 ms, about 280 ms of it that one-off start; after it about 14 ms a sample,
  **0.3% of one core** at below-normal priority.

### When (`pc-watch.js`)

`app-state.js` calls `watch(runs)` each refresh (5 s): a run judged `running` starts the watcher (the newest live run's
pid is skipped); no live run stops it. The last 14 samples (about a minute) are kept in memory. For each stutter of a live
run (not minimised) with nothing saved yet, `pickSample` takes the sample whose interval overlaps the stutter most, once
a sample after its end exists; a stutter older than every kept sample is saved as `null` (not looked for again). Saved
in `data/stutter-busy/<run id>.json` keyed by the stutter's `ended_at` in ms. `MODREWIND_NO_PC_WATCH=1` turns it off
(the tests set it); `MODREWIND_PC_WATCH` points at another build. A watcher that ends on its own within 30 s three times
in a row is not started again for that game. A run that has just ended is given its last stutters' samples before they
are dropped. No watcher built, or the app closed while playing: the
stutters still show, without the busy part.

At a crash: each `watch` notes which runs were live (`noteEnded`, before `stop()` drops the samples). A run that was live
and is not now keeps its last two samples taken while the game was still there (those with `gameMB`; for an older helper,
those up to the run's last line plus one interval) in memory until its result is in. A result other than `running`,
`good` or `closed` (a crash, a freeze, Result unknown, Task Manager) saves them to `data/crash-busy/<run id>.json`; a good
or normal close drops them, and so does 10 minutes with no result. A run that ended while the app was closed has none.

### The row (`stutters.js`, `app.js` `stutterRow`)

`timeline.build` puts `run.stutters` on each run (`null` when there were none, or only while minimised): `count`
(lines plus their `also`), `longestMs`, `label`, `often` (the same program first at more than half of the stutters that
have a sample, and at least two), and `lines` newest first, each with its 3 busiest programs. The page draws it as the
first row of the run's group in the batch row's look (`details.hrow`; closed by default; program names in `code`), hidden
while Find or a chip narrows the list. A group whose only row is its stutters still folds. A stutter never changes a
run's result.

### What else was running (`see-why.js` `runningRow`)

One Other findings row on a crashed or froze run's See why, first in the list. Its first line is the whole processor's
use and Skyrim's share of it, from the last saved sample only (no other source has them). Then PC memory % and Skyrim's
memory from the crash report's `PHYSICAL MEMORY` / `PROCESS MEMORY` (working set) lines when there is one
(`crash-report.js` `memory`, carried as `ev.other.memory`), because they are taken at the crash itself; otherwise from the
last saved sample (up to 5 s before). The other heavy apps (up to 3, 500 MB or more, `.exe` names only: "System" and
"Memory Compression" are Windows) and the Programs pop-up (both top-5 lists, PC, Skyrim and graphics memory) come
from the sample only, so there is no Programs button without one. 90% full or more is the warning tag (`.wtag`). GB is
1,024 MB, as Windows and Crash Logger count it. `line` is the one line Copy summary and Ask your AI carry.

The graphics pair ("Graphics memory was N% full", "Skyrim was using N GB") is the second line, from the newest saved
sample that has `gpu`, never from the crash report (which has no figure for Skyrim). Warning tag at 95% (graphics memory
often sits high while playing, the same limit as the report's "nearly full" finding).

### A game ModRewind did not watch (`lib/watched.js`)

Said at the top of See why and in every text that leaves the app (`see-why.js` `notWatchedNote`), only with the lines
true for that run.

- **How it is known:** `app-state.js` notes each refresh in `watched.json`; a silence over 90 s ends a stretch. No stretch
  touching the run = not running; one that misses its start or end by more than 90 s = part. A run older than the record
  is "not running" only if its crash records were first looked for more than 4 minutes after it ended
  (`run-signals.json` `firstChecked`). Anything unclear says nothing. Saved readings or a freeze capture overrule "not
  running". Missing figures alone never count.
- **Gone for good:** the PC's readings and busy programs (`pc-watch`), the look at a frozen game (`freeze-clues`), SKSE's
  and Papyrus' logs once a later game writes over them (`run-clues.js` `lost`), the missing-masters question once plugins
  change (`mastersUnchecked`), and the deployment in effect then (`files-to-mods.js` `later-deployment`).
- **Still found afterwards:** crash reports, crash data, Windows' records, the run file, Vortex's change history, load
  times, and the logs when no later game has run.
- **Not listed:** `dump-reader`'s unwind tables (a crash's walk may be weaker without them) and asset-file matching,
  which needs the deployment record from then and is covered by the mod files line.

### Tests

`tests/test-watched.js`: the three answers, the lines listed, the texts, and the processor figures.
`tests/test-stutters.js`: the `stutter` line read (and a run reading the same without it), the watcher's lines and
`pickSample`, saving a live run's samples, and the row (none, several, often busy). `node tests/stutter-shots.js` draws
a made-up run's row closed and open in both themes, with checks. The plugin side is in `skse/tests/test_main.cpp`
(`stutter_*`).


## Undo (`lib/undo/`)

The confirm, the checks and the steps of "Undo to last good run" and "Undo this". Vortex only; Mod Organizer 2 is a
later item.

### Planned from the target state (`state-model.js`, `plan.js`)

- A **state** is mods (version, archive, installer choices, rules), on/off per profile, the active profile, and the
  active profile's plugins in load order. `stateAt(seq)` starts from the Bridge's picture and applies the history
  forwards or backwards to `seq`.
- **To last good run:** the target is `stateAt(stateSeq)` of that run. **Undo this:** the target is now, with the
  mods and plugins the change touched put back as they were just before it; later changes to those same subjects
  are undone too and listed (`later`, the confirm's warning). A mod added to or taken out of a collection (a rule on
  the collection's own mod) has that one rule as its subject (`subjectsOf` → `rule:<collection id>\n<rule key>`), so
  only that member goes out or back in; other members and their later changes are left alone. `diff` gives a
  collection one line per member ("<mod> — take it out of <collection>" / "put it back in <collection>"); the rules
  step diffs the live list against that target, so the Bridge gets one `applyRules` item.
- `diff(now, target)` gives steps in a fixed order (profile, remove, replace, reinstall, version, enable, rules, one deploy,
  plugin, order) and one **line per change**; "N changes" counts lines, and a line is done when all its steps are.
- Plugins and load order only when both states hold the same profile's plugins and no profile switch is involved
  (Vortex keeps only the active profile's). They run after the deploy: a reinstalled mod's plugins appear then.
- **Same file, other version number** (edited in Vortex; same `archiveId` and `fileId`): a `version` step,
  `POST /mods/set-attributes` and read back. Installing the same archive again would change nothing. It needs no
  download and, alone, no deploy.
- Changes made by an earlier undo (inside its stretches, "Stretches of the history" below) are never counted as undone
  again.

### Fetch and check first (`archives.js`, `nexus.js`)

VCT's order: the download Vortex recorded (finished, file inside the downloads folder, size and MD5 where recorded),
then another record of the same Nexus file or file name (not one installed as another mod), then the bare file in
the downloads folder if no record names it (registered as the first change), then Nexus for a Premium key
(`data/settings.json` `nexusApiKey` or `NEXUS_API_KEY`; ported from VCT `lib/nexus-mod-download.js` and ModPacer
`lib/nexus.js`). A free account, no key or a bad key gives the file's Nexus page, never a workaround. Non-FOMOD
installer choices stop it (recipe 14). Any stop here changes nothing (`abandoned`).

### Running (`runner.js`, `journal.js`, `index.js`)

- **Ready:** Skyrim not running (`tasklist`; `MODREWIND_GAME_RUNNING` in tests), Bridge 0.34.0+, Skyrim in Vortex,
  no deploy, dialog, external changes or install in progress.
- **Journal:** `data/undo/<id>.json`, written before and after each step (`todo/running/done/failed`). A file left
  `running` or `fetching` with no live runner is "cut off"; Finish runs the same steps again.
- **Every step checks Vortex first**, so finishing never repeats blindly: removal sees the mod already gone;
  install looks for a mod holding the archive; removals and installs are **never resent** after no answer, only
  read back (recipes 4 and 14). Removal is real only when staging has real files and the archive is there, else
  record-only (VCT `stagingHasRealFiles`).
- **Older version:** fetch first, then remove the current mod, then install the old archive asking for the same id
  (Vortex may pick another: the id map feeds the rules step). Installing beside the current one could make Vortex
  ask a replace question.
- **Rules:** one batch after the installs, read back, the missing ones sent once more (ModPacer's
  `applyAndConfirmRules`). **Deploy:** ModPacer's `deploy-job.js` ported (stale "done" ignored until seen active,
  outcome read fresh, `needToDeploy` re-checked 3 times). **Load order:** a one-plugin `set-order` reads the live
  order, then the target order filtered to the plugins the profile has.
- A deploy whose call failed and that Vortex then shows neither running nor done (15 s, no question or external
  changes waiting) stops the wait as unfinished. One waiting on a question is waited for (recipe 9).
- **Same archive, other installer choices** (an `updated` entry): a `replace` step marked `reconfigure`, which
  removes the mod and installs the archive with the earlier choices. A `reinstalled` entry needs nothing: the Bridge
  records it only when nothing the history keeps changed.
- `appState.refresh()` always answers with a view read after the call (a compute under way is followed by one more,
  shared), so `fromSeq` / `endSeq` are current. The timer uses `join()`.
- The game is the one Vortex had open at the last sync (`historyStore.currentGame()`), not the newest history file.
  A history that starts again also sets the old starting picture aside and asks for the new one until it arrives.
- The timeline shows the undo as its own header and hides what is inside its stretches; rows a finished undo undid
  say "Undone".

### Stretches of the history (`spans.js`, `timeline.insideSpan`)

An undo or a Turn off marks which entries are its own, so they are not shown as the player's. Showing one too many is
the safer mistake: a hidden change is lost to the player.

- **One stretch per go** (`fromSeq`, `endSeq`, `endBy`, `finishedAt`): the first run, then one in `more` for each Finish
  or Retry deploy. What the player changed between two goes stays in the history.
- **The end** (`spans.close`): the history is synced and `endSeq` noted, and `endBy` = the time it finished, so an entry
  Vortex had made by then but that is read later is still the change's own. When Vortex doesn't answer at the end,
  `endBy` gets 60 s more.
- **No end seen** (ModRewind closed): no `endSeq`; `endBy` closes it by time from the last progress, 10 min (the deploy
  call's limit) when a deploy, install or profile switch was under way, else 60 s. A Turn off uses 10 min.
- **Numbers that stopped meaning anything:** a record notes its `game`; `history-store` notes `restartedAt` when the
  Bridge's numbers start again. A stretch begun before that, or in the other game, hides nothing, and an older undo's
  `undone` list marks nothing. The saved record is left as it is.
- **Same game:** finishing an undo or a Turn off, or pressing a confirm, is refused when Vortex has the other Skyrim
  open, and a Partial Turn off doesn't settle from that game's answer. Records from before `game` was noted are not
  checked.

### Tests

`tests/test-undo-plan.js` (plan, fetch-first, journal) and `tests/test-undo-run.js` against `tests/fake-vortex.js`, a
stand-in Bridge holding a small Vortex in memory with failure injection (`failNext`). Story in
`tests/fixtures/undo-story.js`. `tests/test-interrupted.js` covers cut-off, partial, double-press, dead-deploy and
cut-off-download cases; `tests/test-loose-ends.js` the stretches, version edits and the other game.


## See why (`lib/see-why.js`, `web/public/see-why.js`)

- `GET /api/runs/:id/see-why` words a crashed run's evidence for the page (`forCrash`) or what is known of a freeze
  (`forFreeze`); the page only draws. `buildApp({ evidenceFor })` swaps the evidence source (the screenshots' stand-in
  examples).
- Rows: Strong, Likely, then Possible, each by place in the crash report's stack (else the crash data's). "Listed in the
  order they appear in the crash" only when that equals the plain place order and every row's place is from the same
  source (`orderNote`); otherwise just "Clues, not proof." The `#` column counts the rows shown. Up to 4 rows show; more Possible fold.
- The lead line (`bestGuess`): "Best guess:" when the first mod has a higher mark than the next, is the one that
  asked, or is the guess from like crashes; else the first two. Frameworks and mods the crash has happened without are
  only named when nothing else is and their mark is above Possible. "No clear cause found" only with nothing to name.
  Nothing above Possible: every row is listed open. What to try: exactly one Strong/Likely row, a mod, not a framework,
  and no known crash.
- A mod that is off or gone now (`offNow`) is never advised to be turned off: the lead line drops that sentence (two
  guesses offer the first named mod still on, else just "Neither is certain."), and `tryStep` is empty for Copy summary
  and Ask your AI while the card says it is off. Those texts get the same `current` as the page.
- "Asked" is `facts.asker`: this walk shows a game function reached through the mod that started the thread. It gives
  "Requested this", the "job it asked for" sentence (the like-crash guess gives that too) and the names in "What Skyrim
  was doing".
- "What Skyrim was doing" (`doingRows`): only for a function with plain words (`JOBS`, by Address Library id), read as a
  call. Beside it, what was being read ("A description"), with "requested by" when the asker is known. The count is the other threads walked inside it (`otherThreads`, never the scanned ones) plus this one; "All
  from" needs the asker in every one of those walks.
- A hook in `passAlong` that neither asked nor is the guess leaves the table for an Other findings row, unless the
  table would be empty.
- Other findings and What Skyrim was doing rows with nothing to click are two columns (`.other.two`).
- Named records go on the lead row's "What we saw", never as rows. `suspects.js` now passes the owner's `uncertain` line.
- The page opens See why at `#why/<run id>`. Screen 4's pop-up fires once per run that this page saw running (or that
  ended after the page opened) and then ended crashed, froze, unknown or with Task Manager.
- `node tests/see-why-shots.js` drives headless Edge over its DevTools port: Examples A, B, D and a freeze in both
  themes, plus the pop-up open/close check. Fixtures: `tests/fixtures/see-why-examples.js`.
### Refined page and Turn off (`lib/turn-off.js`, `lib/mo2.js`)

- The run bar carries the error (or freeze) line and **History**; "Later: after you turned off X, your next N runs were
  good" (`laterLine`) shows only when the first turn-off of a listed mod after this run is followed by good runs.
- Rows: `unchanged` dims "Unchanged"; `changedVer` is the history's version chip (`timeline.describe(...).ver`).
  Evidence links are quiet buttons; the pop-up title is the mod plus its mark pill; a wait chain draws as chips.
- What to try card (`cardFor`): the same one-firm-mod rule as `tryStep`, plus "now" from `seeWhyCurrent` in
  `server.js` (the state model at the last seq, this run's Turn off, the undo count from `undo.countToGood`). The mods
  that need it: on in the active profile, with a `requires` rule pointing at it (id, idHint or archive id); collections
  never count. With a card the footer Undo turns plain and shows its count; a count of 0 hides it.
- Turn off: `runner.ready()` first (the undo's own check), then `POST /profiles/mods/set-enabled` per mod on the active
  profile, then the undo's own `deploy()` (recipe 9). A deploy that didn't end or still needs deploying is `partial`;
  `settlePartial` asks `/mods/deploy-all/progress` at most every 15 s while the card is shown and turns it `done` once
  `needToDeploy` is false. One process-wide guard (`lib/undo/exclusive.js`): an undo and a Turn off never run
  together, and the place is taken before the ready check is awaited, so a double press can't start two.
- **Interrupted:** `list()` turns a `running` record no run in this process owns into `partial` (ModRewind closed).
  A switch that fails after another worked, or gets no answer and can't be read back, is `partial` too; `failed` means
  nothing changed. `unfinished` = not every mod is confirmed switched: no deploy (a mod that needs the named one may
  still be on), never settles by itself, and the card's button is "Finish turning off", which sends the switches again
  (idempotent) and then deploys. Same route as Retry deploy.
- Records in `data/turn-offs.json`, with the stretches described under "Stretches of the history". The history folds a
  record's `disabled` entries and the plugin moves
  and on/offs inside its spans into one "Turned off" row whose `seqs` the usual Undo takes; that one undo turns every
  mod back on. After a span ends only Vortex's re-sort is taken (3 minutes, as for an undo): a plugin switched on or
  off then is the player's.
- A patch left on without its mod (`lib/left-on.js`, Vortex only): in the history window "Changed since the last good
  run" uses (good run's start to this run's start, so a mod turned off while the good run was still open counts), a mod
  M `disabled`/`removed` and still off at the run's start, and a mod P on then that owned, in the deployment snapshot the
  run used, a path M owned in the snapshots before M's change (newest back to the first without M, 20 at most: P may
  have taken the shared file before M was turned off). Snapshots keep only DLLs, exes and plugins, so only
  those count; no staging-folder listing. **A replaced M is not missing** (`lib/same-mod.js`, the Collection Tools
  rule): M is skipped when any mod that is on is the same archive (`fileMD5`), or is the same Nexus page and the same
  line of files (same file id; the same `newestFileId`, or one's is the other's file id; or the same logical file name
  with the version taken out, read from `logicalFileName`, the shown name or the download's name), unless the two share
  a file id under other archives (md5, else names). `"unknown"` is no newest file: Vortex groups two of them, which
  would hide a patch. The version keys need Bridge 0.38.0; history without them is judged by names. `state-model.js`
  keeps them and drops them on an `updated` entry before taking that side's. Installed by hand (either side without
  Nexus details): skipped when that mod holds every one of M's kept files and the names differ only by version. Always one Other findings row (`source: 'changes'`, no button). When the crash
  points at P (P's row, or the error module / a row's file is one of the shared files) it replaces What to try, adds
  "Its mod, M, was turned off at ..." to P's row, and the card is `action: 'on'`: `turnOff.start({ action: 'on' })`
  turns M back on through the same path (record `action: 'on'`, folded into one "Turned on" row; `forRun(.., { action
  })` keeps the two kinds apart). A removed M gets the line only (install it again), no button.
- The card's reserved second line polls `GET /api/turn-off/check` every 3 s (Skyrim, and whether the Bridge answers;
  never deploy state, so an idle Vortex isn't asked about deploys).
- Copy summary: `GET /api/runs/:id/summary`, `summaryText` then `lib/ai-report.js` `cleanKeys`. Only keys are left
  out (director, 2026-12-04); Windows names, folders and save names stay.
- Ask your AI / Save a report: `GET /api/runs/:id/report?for=ai|report` -> `{ text, fileName, contents, note }`
  (`lib/ai-report.js`). One file, CRLF, `cleanKeys` over all of it: note to the AI (ai only), what we found, changes
  since the last good run, the raw crash report, Windows crash data, the run file's stages, the mod list and load order.
  A freeze's "what we found" repeats `drawFreeze` (mods, marks, other findings) plus each mod's "What the records show",
  so the file keeps the caveats the page puts in pop-ups; instead of a crash report it carries every Crash Logger record
  See why lists for the run, whole up to `otherReports.read`'s 8 MB. BlackBox and Tullius reports are named, not copied.
  The mod list is Vortex's picture moved to the last history entry before the run started (`state-model.stateAt`);
  `lib/mo2.js` `readProfile` reads an MO2 profile the same shape, not wired until MO2 profiles are detected. The page
  saves through `showSaveFilePicker` (the browser's Windows Save dialog, parented to its window); a browser without it,
  or one that refuses it (the click's activation ran out during the fetch), falls back to a plain download.
- `cleanKeys`: known key shapes anywhere (`sk-…`, `AIza…`, `ghp_…`, JWTs, private key blocks, ...), web-address
  passwords and key query values, an `Authorization` header's value and `Bearer …` however it is written (outside a
  header, lower case only counts with a 16+ character value holding a digit), and settings whose name says
  secret/token/password/api key (quoted, escaped quotes, JSON nested in a log line). A quoted value ends at the quote
  escaped as deeply as the one that opened it, else at the end of the line (`quotedEnd`). A name that only ends in "key" or "auth" (hotkeys) counts only when its
  value looks like a key (16+ characters, letters and digits). Numbers and on/off words are never removed.
- Send logs (`lib/send-logs.js`, `web/public/send-logs.js`): ModRewind holds no GitHub token and uploads nothing; the
  player posts the file. `POST /api/send-logs { runId|null }` builds it once and keeps it in memory (last 5), so Look
  at the report and `POST /api/send-logs/open { id }` use the same text; `open` writes it to `data\reports\` and shows it
  ("Showing a file"), and the page opens the new-issue address. That address carries only ModRewind's own words (the crash
  type's headline from our catalogue, the version). `runId` null = the newest run; one with no See why gets the run,
  the recent changes (100 at most) and the mod list instead of findings. Reports are never deleted by ModRewind.
- Its cleaning (`lib/scrub.js`) is stricter than Ask your AI's: `cleanKeys`, then email addresses, whatever follows
  `\Users\` in any path, whatever follows `OneDrive - ` (work and school folders are named after a person or an
  organisation), and this PC's user and computer names as whole words. Generic account names (`User`, `Admin`,
  ...) are only taken out of paths. Text sources only; no dump is ever read into it.
- Size: at most 9.5 MB (under GitHub's 25 MB for a text file and Discord's 10 MB without Nitro). The crash report,
  freeze records and the log are cut in steps at line ends, and the file lists what was left out near its top.
- `lib/app-log.js`: the server's `log()` lines, also with `MODREWIND_QUIET`, in `data\logs\modrewind.log` (and `.1`,
  512 KB each); a line repeating back to back is counted. `cleanKeys` runs before a line is written.
- `lib/mo2.js`: MO2's file path (`modlist.txt` `+`/`-`, refused while `ModOrganizer.exe` runs, written beside and
  renamed). Not wired to the page: ModRewind doesn't detect MO2 profiles yet.
- `node tests/screenshot-see-why.js [folder]`: the refined page's states from stand-in answers (headless Edge over
  DevTools; capture uses a viewport as tall as the page, since capturing beyond the viewport stalls headless Edge).

## Game files named in a crash

`lib/evidence/asset-files.js` reads the model, texture, animation, sound and script paths a crash report names and
names the mod whose deployed copy won. The deployment record lists hundreds of thousands of game files, so each snapshot keeps them in a
separate `<kind>-<time>.assets.gz` (about 2 MB on a large setup), opened only when a report names a file.

A mod is named only when certain: the file is a deployed loose file (it wins over any archive), the snapshot is the one
in effect at the run (never a later one, unlike DLLs and plugins), and the history has no mod change between that
deployment and the run. Crashes older than the first file list therefore get nothing. The result never reaches the
marks. Mod Organizer 2 has no deployment record and is not matched.

A file with no loose copy can still be named from an archive (`archives.js` reads a `.bsa`'s file table only): when
exactly one archive in Data holds it, that archive is a deployed mod's and it is not newer than the run. Only for the
crash being shown (all 809 archives on the dev PC take about 0.3 s); one unreadable archive and nothing is said.
A file list's first line is `#2`; an older list has no sounds or scripts, so those stay unnamed until the same
deployment is read again, which rewrites it (and the copy, which then keeps the archives).

## Clues from the run's own logs (`lib/run-clues.js`)

Skyrim writes these over at the next launch, so the newest run's are read when it ends badly and kept in
`data/run-clues.json`. A log is the run's only when last written between its start and 5 minutes after its end.

- **SKSE** (`skse64.log` / `sksevr.log`): `plugin X.dll (…) disabled, …` / `reported as incompatible …`, and
  `couldn't load plugin`. `loaded correctly` and `no version data` (every ordinary DLL) are normal. The line shape was
  read from a real log; no real failing line was at hand, so an unmatched wording says nothing.
- **Papyrus** (`Papyrus.0.log`, only with logging on): "Suspended stack count is over our warning threshold". `VM is
  freezing` happens at every save and is ignored.
- **Missing masters:** see below.

## Missing masters (`lib/masters.js`)

An enabled plugin whose TES4 `MAST` file is absent from Data or disabled. The rule is Vortex Collection Tools'
(`missing-masters-scan.js`, `esp-header.js`): enabled means not ghosted and not listed in `plugins.txt` without a `*`,
so unlisted base game and Creation Club files count. A compressed header is skipped. Differences: asynchronous,
headers cached by size and time, linked files count as files, `plugins.txt` is read as Windows-1252, and a non-ASCII
name is not claimed missing when a file differs from it only in those letters (another code page). Vortex only (needs
`Data/vortex.deployment.json`).

- **After a bad run** (`run-clues.js`): only with no mod or plugin change since the run. The mod a file came from is
  looked up in the kept deployments; what removed or disabled it, in the history.
- **See why:** a crash while starting or loading leads with the first master (`leadWithMaster`); otherwise it heads
  Other findings. A patch left on (`left-on.js`) about the same two mods gives no second row.
- **Before playing:** `now()` answers with its last look and looks again in the background when Data, the deployment,
  `plugins.txt` or the history changes. It shows on the "Not played yet" bar, which keeps its height; the warning line
  takes it when that bar isn't on the page (nothing changed since the last run, or a search hides it).
- **A crash while loading plugins is a run:** the game plugin starts the run file in `SKSEPluginLoad`, before any
  plugin file is read. See why still needs a crash record (Windows or a crash logger).

Other findings also gets "nearly full" graphics memory (95% or more of Crash Logger's GPU MEMORY line) and two named
game parts from the call stack and registers (`crash-type.js` `hints`: path-finding, a model's lighting).

Other findings' "A model was being loaded" row uses the same answers: a model with a certain mod gets "(from <mod>)"
after its path, and Copy summary and Ask your AI carry it with the row.

## Help (`web/public/help.js`, `lib/addons.js`)

Footer link, pop-up built with `showPanel`. Instructions only: the player copies each command (the three are constants in `help.js`; `tests/test-help.js` pins them). Nothing posts to the server except the existing Show plugin button.
- **Dots** come from `view.checks.addons` (`lib/addons.js`, read only). Game plugin: run files exist. Bridge: has answered (now or before); grey when Vortex's folder isn't on the PC, which is the stand-in for "Mod Organizer 2 is the manager" (ModRewind doesn't know the manager yet). Crash Logger / Trainwreck: the DLL in the newest run's `Data\SKSE\Plugins`, or their report files; grey when absent, no dot when the game folder is unknown. Under MO2 the DLLs live in mod folders, so only reports show them.
- `view.checks.pluginZipHelp` says the plugin zip is there (the first-run `pluginZip` only exists before any run).

## Fixes from the first security review

- **S1** Reading changes nothing: "seen" is `POST /api/runs/:id/seen` (the page sends it as it opens See why). In the running app (`opts.ready`), `GET /api/state` and See why wait for the first look the app's own start began (`appState.waitFirst`) and never start one.
- **S2** `bridge.isBridge()` (`/health` `id: "vortex-bridge"`, in every Bridge since 0.32.0; the undo needs 0.34.0) is checked in `runner.ready()` and again before the fetch phase writes into the downloads folder. The Nexus address is built from two whole numbers; only `.7z`, `.zip`, `.rar` are accepted (`nexus.isArchiveName`, also for a file found in the downloads folder).
- **S3** The undo confirm's warning line (`mayDownload`, folder read from the verified Bridge in `server.js downloadsFolderNamed`).
- **S4** `lib/installed-guard.js`, first thing `server.js` does: with `installed.marker` beside it (not a TEST BUILD), every `MODREWIND_*` except `TRAY` and `TRAY_ASKED` is deleted from the environment. `MODREWIND_NEXUS_URL` is used only if https or http to this PC.
- **S5** The tray (`OwnPage` on its own port, one `ShellExecuteW` behind it; the releases page and Windows' startup apps are literals through `ShellOpenFixed`) and the freeze notice (`OwnPage` at the sink as well as at the start) refuse any other address. The tray's `Page(part)` is the only place that builds an address from the server's words (`open`, `why`, `new`, `behind` lines); the freeze notice's address comes only from `--open`/`--open-only`, which `lib/freeze-notice.js` fills with the page address.
