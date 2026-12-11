# Third-party notices

ModRewind is GPL-3.0. It includes the following from other projects, each under a licence that works with GPL-3.0.

## Tullius CTD Logger (GPL-3.0), by Tullius

- **Taken:** the list of hook frameworks and engine-wide patchers (DLL names and the one-line reason each one shows up
  in crash stacks without being the cause), in `lib/evidence/data/hook-frameworks.json`, and the "victims are not
  culprits" rule from its *Reading Results Safely* guidance (when the first module in a stack is the game, a hook
  framework, the crash logger or a Windows file, the first mod-owned module after it is the lead).
- **Taken on:** 2026-12-02. Licence: GPL-3.0. Credit: Tullius.

## Crash Fix Compendium (GPL-3.0-or-later), by Yuof

- **Taken:** facts from its fix pages, generated into `lib/evidence/data/crash-fix-compendium.json` by
  `tools/refresh-crash-catalogue.js`: each fix's key, the first sentence of its line in the README's fix table, the
  link to its page, and the signs its page names (faulting module and offset, Address Library id, registers,
  exceptions, function names). The file records the commit and the date it was taken. Our corrections to what the tool
  reads are in `crash-fix-compendium.overrides.json`, each quoting the page.
- No code is taken. ModRewind also reads the player's own `CrashFixCompendium.log`, when present.

## Phostwood's Crash Analyzer (GPL-3.0), by Phostwood

- **Taken:** which signs name a kind of crash, from `js/diagnoses.js` (the `Object Reference: None` check, the divide-by-zero
  sign, the `.STRINGS` crash, `BGSSaveLoadManager`, `A0D789`), in `lib/evidence/data/crash-types.json`; the file records
  the commit (`6bd9962`) and the date. The plain words, keys and the matching code (`lib/evidence/crash-type.js`) are
  ours. Its fix steps, links and environment checks are not taken.
- **Also taken (2026-12-10):** the class names that point at path-finding (from its path-finding list in
  `js/crashIndicatorsMap.js`) and the lighting shader name (from its mesh list), in `lib/evidence/crash-type.js`.
- **Taken on:** 2026-12-05. Licence: GPL-3.0. Credit: Phostwood, https://github.com/Phostwood/crash-analyzer

## CommonLibSSE-NG (MIT), by CharmedBaryon and the CommonLibSSE contributors

- **Taken:** the names of two game functions for their Address Library ids (`TESDescription::GetDescription`,
  `TESFile::Duplicate`), in `lib/evidence/data/game-functions.json`. Names only.
- **Taken on:** 2026-12-10. https://github.com/CharmedBaryon/CommonLibSSE-NG

## SKSE Load Time Profiler (GPL-3.0-or-later, with a Skyrim modding exception and a linking exception), by A. Ege Yilmaz

- Copyright (C) 2026 A. Ege Yilmaz. https://github.com/QTR-Modding/SKSELoadTimeProfiler
- **Taken (v1.3.3):** from `src/MessagingProfiler.cpp`, replacing SKSE's `RegisterListener` and the small stub per
  listener that times its handler; from `src/Hooks.cpp`, which call reads one plugin file and its shape. Changed here:
  the registration jumps on instead of calling, the call is found by its instructions on checked game versions only,
  and the keeping of times is our own. In ModRewind's game plugin: `skse/src/core/load_hooks.*`, `register_hook.asm`,
  `skse/src/main.cpp`.
- Not taken: its overlay, exports, and save, script and asset hooks.
- **Taken on:** 2026-12-10.

## Bundled in the Windows installer

- **Node.js 26.15.0** (MIT, with the licences of the parts inside it), by the OpenJS Foundation and contributors,
  https://nodejs.org. Only `node.exe`, unchanged, with its full licence file as `runtime\LICENSE`. The version and
  checksum are pinned in `installer/node-runtime.json`.
- **Express** (MIT), https://github.com/expressjs/express, and the libraries it needs, at the versions in
  `package-lock.json`. Each keeps its own licence file under `node_modules\`. MIT, except **qs** (BSD-3-Clause) and
  **inherits**, **once**, **setprototypeof**, **wrappy** (ISC).
- **Vortex Bridge** (MIT), our own, as `vortex-bridge.zip` with its licence inside.
- The installer is made with **Inno Setup**, by Jordan Russell and Martijn Laan, https://jrsoftware.org (its own
  licence). The installer's shape is ported from our SkyrimNet MultiProxy installer.

## Ideas only, no code

- **SSE Engine Fixes** (MIT, by aers, https://github.com/aers/EngineFixesSkyrim64): where the game calls its own
  shutdown (Address Library ids, offsets and the game versions they hold for) was read from its "safe exit" patch.
  Those facts are used by the game plugin's quit hook; no code from it is included.
- **Reading Trainwreck reports (2026-12-10):** the idea comes from the README of **Crash Detective** (by Miss Lafka,
  Nexus mod 199712; no licence, its source was not opened). The report layout was read from reports players posted
  publicly; **Trainwreck** is by Ryan McKenzie (its source was not opened). None of either's code is included.
- **CrashLoggerSSE** (GPL-3.0-or-later with a modding exception and a GPL-3.0 linking exception), by alandtse and
  contributors, https://github.com/alandtse/CrashLoggerSSE: its source (commit `7380e4d`) was read for the names and
  layout of its freeze records and newer crash report sections, so ModRewind can read the files it writes on the
  player's PC. No code from it is included.

- **ZeroHook (GPL-3.0):** read for how it approaches crash logs. No code or data from it is included. (What ModRewind
  takes from Phostwood's Crash Analyzer is listed in its own section above.)
- **Crash Detective**, by Miss Lafka (Nexus mod 199712, no licence in the download): the idea of coming up by itself
  after a crash, from its README. Its source was not opened; nothing from it is included.
- **Freeze clues (2026-12-04):** the way of looking at a frozen game from a separate program, with Windows' wait chain,
  comes from **Tullius CTD Logger** (GPL-3.0, by Tullius; its helper's `WctCapture.cpp` was read) and **The Watcher**
  (GPL-3.0-or-later, by Tonycubed2). "On that path, not blamed" for mods further down the stuck thread, and showing a
  player's own freeze reports, come from **BlackBox**'s mod page (no source published). ModRewind's freeze reader
  (`helper/freeze-reader`) is its own code; none of theirs is included.
- **Game files named in a crash (2026-12-10):** matching the models, textures and animations a crash report names to
  their mods is an idea from **Crash Detective**'s README (by Miss Lafka; no licence, its source was not opened).
  Where **CrashLoggerSSE** (GPL-3.0-or-later with exceptions) writes those names was read in its source. ModRewind's
  matching (`lib/evidence/asset-files.js`) is its own code; none of theirs is included.
