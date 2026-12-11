# ModRewind sources guide

One page for **where everything in ModRewind comes from**: what we read from the player's PC, what we took from other
projects, what we only took ideas from, and what we built ourselves. It is a living guide: **any build that adds or
changes a source updates it in the same change**. Last updated 2026-12-10.

Companion files: `THIRD-PARTY-NOTICES.md` (the legal credit list), the maintainer's notes on each
project we looked at (date, licence, what was read, what was decided), `TECHNICAL.md` (how the code works).

## 1. Code and data taken from other projects (GPL-3.0 compatible, credited)

| Taken | From | Licence | Where it lives | Taken on |
| :--- | :--- | :--- | :--- | :--- |
| Hook-framework list (DLL names and the reason each shows up in stacks) and the "victims are not culprits" rule | Tullius CTD Logger, by Tullius | GPL-3.0 | `lib/evidence/data/hook-frameworks.json`, `lib/evidence/suspects.js` | 2026-12-02 |
| Known-crash catalogue (fix key, summary line, page link, signs: module and offset, Address Library id, registers) | Crash Fix Compendium, by Yuof | GPL-3.0-or-later | `lib/evidence/data/crash-fix-compendium.json`, built by `tools/refresh-crash-catalogue.js`; overrides in `crash-fix-compendium.overrides.json`; matched in `lib/evidence/known-crashes.js` | 2026-12-02, refreshed 2026-12-10 |
| Two named game parts: path-finding class names and the lighting shader (the names only; our words) | Phostwood's Crash Analyzer (`js/crashIndicatorsMap.js`) | GPL-3.0 | `lib/evidence/crash-type.js` (`hints`), shown in Other findings | 2026-12-10 |
| Crash types: `Object Reference: None`, divide by zero, the `.STRINGS` crash, a save or load crash, and the game's `A0D789` crash (the signs that name each kind; our own plain words) | Phostwood's Crash Analyzer (`js/diagnoses.js`) | GPL-3.0 | Taken 2026-12-05 into `lib/evidence/data/crash-types.json` (commit `6bd9962`), read by `lib/evidence/crash-type.js`. Fix steps, links and anything needing data we do not read were not taken. Since 2026-12-10 two are read more narrowly than there: the save and load manager only outside the raw stack, `A0D789` only as the game's own offset. Credit line on See why, `THIRD-PARTY-NOTICES.md`. | 2026-12-05 |

| The names of two game functions for their Address Library ids (`TESDescription::GetDescription`, `TESFile::Duplicate`); names only | CommonLibSSE-NG, by CharmedBaryon and the CommonLibSSE contributors | MIT | `lib/evidence/data/game-functions.json` | 2026-12-10 |

| How to time loading: the call where the game reads one plugin file, and wrapping SKSE's `RegisterListener` with a small stub per listener (code ported and changed) | SKSE Load Time Profiler, by A. Ege Yilmaz | GPL-3.0-or-later with modding and linking exceptions | `skse/src/core/load_hooks.*`, `skse/src/main.cpp` | 2026-12-10 |

## 2. Ideas only, our own code

| Project | Licence | What the idea was | Our version |
| :--- | :--- | :--- | :--- |
| Phostwood's Crash Analyzer | GPL-3.0 | The layout Crash Logger before 1.20.1 gave a register's record (from the sample in a comment in `js/diagnoses.js`); no code | `lib/evidence/crash-report.js` |
| Phostwood's Crash Log Analyzer | GPL-3.0 | Plain diagnoses with confidence tiers; a de-noised "highest confidence" summary | See why and the marks (crash types now come from it, see above) |
| ZeroHook | GPL-3.0 (README only) | Windows' own error records, how long the game ran, grouped repeats, third-party DLLs in the game | `lib/evidence/windows-records.js`, run length on the run marker, "Also found" |
| The Watcher | GPL-3.0-or-later (per author's post) | Loading screens are not freezes; a helper that cannot outlive the game; wait chains from a separate program with a time limit; honest limits | Run recorder rules, `helper/freeze-reader`, `lib/freeze-clues` |
| Tullius CTD Logger | GPL-3.0 | Wait chains from outside the game; quick answer first; reading results safely | `helper/freeze-reader`, See why layout |
| CrashLoggerSSE, by alandtse and contributors | GPL-3.0-or-later with exceptions | The file names and layout of its freeze records and newer report sections, read from its source (`7380e4d`); no code | `lib/freeze-clues/crashlogger-records.js`, `lib/evidence/crash-report.js` |
| SSE Engine Fixes, by aers | MIT | Which call in the game is its shutdown, and on which game versions: addresses and offsets only, no code | `skse/src/core/quit_hook.cpp` (the quit hook) |
| BlackBox | none published, no source | Who holds the lock; "on that path, not blamed" wording | Freeze clues wording only |
| Crash Detective, by Miss Lafka | none (README only; source never opened) | Match the meshes, textures and animations a crash names to their mods | `lib/evidence/asset-files.js` |
| CrashLoggerSSE | GPL-3.0-or-later with exceptions | Where and how its reports write game file names (facts only) | `lib/evidence/asset-files.js` |
| CrashLogCollector | GPL-3.0 (README only) | A bundle for the player's own AI | `lib/ai-report.js` ("Ask your AI") |
| Crash Detective | none; README only | Reading Trainwreck reports | `lib/evidence/crash-report.js` |
| Crash Detective, by Miss Lafka | none in the download (README only, source not opened) | Coming up by itself after a crash | The "Skyrim crashed" notice, `lib/crash-notice.js` |

## 3. What we read from the player's PC

| Source | What we use it for | Code |
| :--- | :--- | :--- |
| Crash Logger SSE/AE crash logs (`.log`) | The crash itself: exception, stack, modules, plugin list; newer ones add the game state, missing masters, the access violation analysis and the model being loaded | `lib/evidence/crash-report.js`, `crash-facts.js` |
| Each game's `Saves` folder under `Documents\My Games` (`.ess` file names and times; the first bytes of the newest one written during a Closed normally run: its header, never the body) | The last save a Closed normally run made: the character's name, level, location and save number, shown on the run bar, with the file name on hover. Read only, per the public UESP "Save File Format" layout; nothing taken from another project | `lib/last-save.js` |
| Trainwreck crash logs (`.log`) | The same facts, except there is no plugin (`.esp`) list, record name, crash time or process id in them: matched to a run by time | `lib/evidence/crash-report.js` |
| Crash Logger freeze records (`threaddump-*.log`, `freezedump-*.log`) | Which mods were on the main thread of a frozen game | `lib/freeze-clues/crashlogger-records.js` |
| `CrashLogger.log` | Which Crash Logger version is installed (one line on a freeze when it can't record freezes itself) | `lib/freeze-clues/crashlogger-records.js` |
| Windows crash dumps (`%LOCALAPPDATA%\CrashDumps`) | Crashes with no log: the plugin DLLs on the crashing thread | `helper/dump-reader`, `lib/evidence/dump-reader.js` |
| The game's list of loaded files, and from each file its unwind tables (no code), while a game runs | So the crash data can be walked after a swapper or an update has replaced the file | `helper/dump-reader` (`tables.h`), `lib/evidence/dump-reader.js` |
| Windows' crash dump settings (the `LocalDumps` registry key, read only), by the rules on Microsoft's "Collecting user-mode dumps" page | Where Skyrim's dumps are, and whether Windows keeps any | `lib/windows-dumps.js` |
| Windows' process list, graphics counters (`GPU Process Memory`, `GPU Adapter Memory`), each card's size (DXGI) and each program file's product name and description, while a game runs | What else was busy, how full graphics memory was, and which application a program belongs to | `helper/pc-watch`, `lib/pc-watch.js`, `lib/program-names.js` |
| Windows' memory totals and page files, the `GPU Engine` and `LogicalDisk` counters, free drive space, the card's temperature (Windows' adapter figure), Windows' version, each graphics driver's version and dates, and Skyrim's processor, committed memory, handle and thread figures | The PC at the time of a crash or freeze, for Ask your AI | `helper/pc-watch/readings.h`, `lib/pc-watch.js` |
| NVIDIA's `nvml.dll` (comes with their driver; called, nothing copied or shipped) | Power use and why the card was slowing itself down | `helper/pc-watch/readings.h` |
| The top of Vortex's deployment record (`stagingPath`) | Which drive the mods are on | `lib/pc-watch.js` |
| Windows event records (crashes, hangs, driver resets and errors, live kernel events 141/117, low memory, drive errors, hardware errors from WHEA) | A second signal for hung, and "Also found" | `lib/evidence/windows-records.js`, `lib/crash-records.js` |
| `CrashLogger.ini` and whether `CrashLogger.dll` is there | The thread dump key combination the "Skyrim looks frozen" notice tells the player to press | `lib/crash-logger-hotkey.js` |
| `CrashFixCompendium.log` (when present) | Which of its fixes are on and how often they fired | `lib/evidence/` |
| `skse64.log` / `sksevr.log` | Plugins SKSE did not load | `lib/run-clues.js` |
| `Papyrus.0.log` (only when script logging is on) | Whether scripts piled up during the run | `lib/run-clues.js` |
| `plugins.txt` and each plugin's header (layout as xEdit and UESP describe it; checked on real files) | An enabled plugin that needs one that is absent or disabled | `lib/masters.js` |
| The `.bsa` archives' file tables (names only; checked on real archives) | Which mod's archive holds a file the crash names | `lib/evidence/archives.js` |
| Address Library | Turning game addresses into function ids | `lib/evidence/address-library.js` |
| Our own SKSE run recorder files | When a run started and ended, heartbeat, run signals, which plugin file or SKSE mod was loading, load times | `skse/`, `lib/run-files.js`, `lib/run-signals.js` |
| Vortex, through the Vortex Bridge | Mod state, load-order rules, installs and updates, and the changes we undo | `lib/bridge-client.js`, `lib/bridge-package.js`; see the Bridge guide `vortex-tools/vortex-bridge/docs/USING-THE-BRIDGE.md` |
| Vortex's deployment record, game files (models, textures, animations) | Which mod's copy of a file a crash names had won, kept as a compressed list beside each saved copy | `lib/evidence/files-to-mods.js`, `asset-files.js` |
| Mod Organizer 2 files | The same facts for MO2 players | `lib/mo2.js` |
| A mod's own SKSE log (`<plugin name>.log`), only for a mod found between a game function and the one that asked | Whether it says it hooked that function; nothing of the log is kept | `lib/evidence/pass-along.js` |
| Windows' C runtime file (`ucrtbase.dll`), when it stopped the game | Which value it was handed empty | `lib/evidence/runtime-argument.js` |
| A mod's DLL on disk, only when it is the very build the crash data loaded: its unwind table and the text its code points at | The mod's own name for the function in the crash (mods that log through spdlog keep it). Nothing of the file is kept but the names | `lib/evidence/function-names.js` |
| The player's save and game plugins | Which plugin and save were loaded | `lib/game-plugin.js` |

## 4. What we built ourselves

- **The tray program** (icon states, menu, Start with Windows): `helper/tray`, `lib/tray-link.js`.
- **Check for updates:** the latest release of our own `awesmdiver/modrewind` on GitHub, asked only on the click: `lib/update-check.js`.
- **Change history and undo:** `lib/history-store.js`, `lib/undo/`, `data/history`.
- **When one mod is another version of another:** ported from our own Vortex Collection Tools (`lib/duplicate-version-lists.js`, `lib/ucv2-continue-classify.js`), which follows Vortex's own grouping, on the version details the Vortex Bridge records (0.38.0 and newer): `lib/same-mod.js`.
- **Run marks** (good, crashed, hung, stuttered) and "last good run": `lib/marks.js`, `lib/run-result.js`, `lib/stutters.js`.
- **See why:** the page that ranks suspects from the evidence: `lib/see-why.js`, `lib/evidence/suspects.js`, `files-to-mods.js`.
- **Telling a pass-along hook from the mod that asked**, by evidence and never a list of mods: our own rules, from reading crash dumps: `lib/evidence/pass-along.js`, `suspects.js`.
- **Other threads in the same game function, and the C runtime's empty value:** `helper/dump-reader`, `lib/evidence/runtime-argument.js`. Written by us, from reading crash dumps.
- **Crashes in mods that we have worked out** (one so far: SkyrimNet 1.4.2), each matched on the crash data alone: our own findings: `lib/evidence/data/known-mod-crashes.json`, `mod-crashes.js`.
- **Naming a mod's function from its own file**, with no symbol files: `lib/evidence/function-names.js`, from the PE file layout Microsoft documents.
- **Freeze reader helper** (wait chains, with a time limit): `helper/freeze-reader`.
- **PC watch** (what else was busy, memory and graphics memory, and the last minute's readings of the PC): `helper/pc-watch`, `lib/pc-watch.js`. The naming rules and the short list for Windows' own processes are ours (`lib/program-names.js`).
- **Busy-thread look** for locks Windows can't name (Windows' own thread times): `helper/freeze-reader`, `lib/freeze-clues/analyse.js`.
- **Stuck loading screen** rule and the **freeze notice** window (also used after a crash): `lib/stuck-load.js`, `lib/freeze-notice.js`, `lib/crash-notice.js`, `helper/freeze-notice`.
- **Ask your AI bundle:** `lib/ai-report.js`.
- **Send logs:** `lib/send-logs.js`, `lib/scrub.js`. It includes **ModRewind's own log** (`data\logs\modrewind.log`, `lib/app-log.js`).
- **Missing masters:** the rule (which plugins count as enabled, how a header is read) is ported from our own Vortex Collection Tools (`lib/missing-masters-scan.js`, `lib/esp-header.js`, same author): `lib/masters.js`.
- **Native plugin list** (known SKSE plugins and versions): `data/native-plugins.json`.

## 5. What the Windows installer bundles

| Bundled | From | Licence | Pinned by |
| :--- | :--- | :--- | :--- |
| `node.exe` | nodejs.org's Windows zip, version 26.15.0 | MIT and the licences of its parts (`runtime\LICENSE`) | `installer/node-runtime.json` (checksum) |
| Express and the libraries it needs | npm | MIT, BSD-3-Clause (qs), ISC | `package-lock.json` |
| `vortex-bridge.zip` | our Vortex Bridge repo | MIT | the repo's current files at build time |
| Game plugin zip, helper programs, tray program | built from this repository | GPL-3.0 | this repository |

## 6. How to keep this guide true

1. Add a row in the right section the moment a source is added, changed or dropped, in the same change as the code.
2. A new outside project also gets a note of what was read and decided, and a `THIRD-PARTY-NOTICES.md` line when anything beyond an idea is taken.
3. Read the licence first. Reusable (GPL, MIT and the like): source may be read; code and data only with credit. Unsure or none: ask the director before opening source.
4. Keep rows short; the detail lives in the linked file.
