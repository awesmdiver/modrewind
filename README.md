<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/modrewind-logo.svg">
    <img src="docs/images/modrewind-logo-light.svg" alt="ModRewind" width="480">
  </picture>
</p>

<p align="center"><b>Find the trouble. Get back to playing.</b></p>

ModRewind is a free app for 64-bit Windows, for players of Skyrim Special Edition and Anniversary Edition (Steam or GOG, 1.5.97 and 1.6.x) who mod with **Vortex** or **Mod Organizer 2**. Skyrim VR is built in but untested. It is in testing: grab the latest **pre-release** from the [Releases page](https://github.com/awesmdiver/modrewind/releases) and tell us what you find.

> **Mod Organizer 2:** ModRewind can follow your game runs and notice crashes and freezes, but change history, matching crash clues to your mods, and Undo work with Vortex only for now.

## What it does
- **Remember every change** you make to your mods, in order, with versions.
- **Notice how each game session went:** a good run, a crash or a freeze. For a run that closed normally, it shows the last save you made.
- **Speak up when the game freezes,** including a loading screen that never ends: a small pop-up tells you what to do.
- **Speak up after a crash,** with a button straight to what happened.
- **Read Windows crash dumps** to explain a crash even when Crash Logger or Trainwreck wrote no report. If Windows isn't saving crash data, ModRewind says so and shows how to turn it on or move it off your C: drive (see **Help**).
- **Find freeze clues by itself.** ModRewind has its own freeze reader (it uses Windows' wait chains), and it also reads Crash Logger's freeze records and other freeze reports, so freeze clues don't depend on Crash Logger.
- **Read Crash Logger and Trainwreck reports,** and name the mod a model or texture came from, including files inside `.bsa` archives (Vortex only for now).
- **Check crashes against known ones:** known Skyrim and mod crashes, hook frameworks told apart from the mod that called them, and a patch left enabled without its base mod.
- **Gather more clues:** a missing master, a plugin SKSE could not load, scripts piling up, graphics driver trouble and full graphics memory.
- **Time your loading:** start-up, new game and save load times, the slowest plugins, and every stutter, with the programs that were busy on your PC at the time.
- **Explain a crash:** what kind of crash it is (like a missing object), the likely causes, what you changed since your last good run, and anything unusual loaded in the game.
- **Ask your AI / Save a report:** put everything found about a crash or freeze (clues, recent changes, logs, your mod list, busy programs) into one plain-text file for an AI chat or another person. API keys and tokens are removed automatically.
- **Disable a suspect mod** (and the mods that need it) in one click through Vortex, then undo that too if you like.
- **Undo back to your last good run** in one click, then bring changes back one at a time to find the culprit.
- **Send logs** to help improve ModRewind: it gathers them, and you post them on GitHub or send them to the author on Discord.

## Getting started
1. Download `ModRewind-Setup-<version>.exe` from the [Releases page](https://github.com/awesmdiver/modrewind/releases) and run it. It installs for you alone (no administrator rights) and includes everything it needs to run. ModRewind then sits by the clock: right-click its icon for the menu. The installer isn't signed yet, so Windows may ask you to confirm.
2. With Vortex, ModRewind needs the **Vortex Bridge**. It is a Vortex **extension**, not a mod. The installer checks Vortex and walks you through it, and ModRewind shows the same steps later: in Vortex, click **Home**, then **Extensions**, drag `vortex-bridge.zip` onto the **Drop File(s)** box, and restart Vortex. The file is in the `plugins` folder inside your ModRewind folder, and it is attached to each release too. **Updating it?** Remove the old Vortex Bridge in Vortex first and restart Vortex, then add the new zip. If you add it on top, Vortex shows both until it restarts. Already have an older one? History needs 0.33.0 or newer, and Undo needs 0.34.0 or newer.
3. To see how your game runs go, install the game plugin: click **Show the plugin** in ModRewind (or take `ModRewind_<version>.zip` from the release), install it in Vortex or Mod Organizer 2 like any other mod, then play once. It needs **SKSE** and **Address Library for SKSE Plugins**. **Updating it?** Remove the old plugin in your mod manager first: each version is its own zip.

ModRewind keeps its own data (your change history, marks, notes and game runs) in a `data` folder inside its own folder, with a few backup copies. Updating leaves it alone, and uninstalling keeps it unless you tick delete.

## Privacy and safety
ModRewind runs on your PC and sends nothing by itself. Even **Check for updates** only runs when you click it. It never changes Skyrim, your saves, Vortex or Mod Organizer 2, except when you press **Undo** or disable a suspect mod. Reports have API keys and tokens removed, and crash-dump memory is never copied into them.

## Found a problem?
Press **Send logs** in ModRewind: it gathers a report and opens a new issue on this project's GitHub page. No GitHub account? Send the file to **awesmdiver** in a direct message on Discord. Nothing is sent until you do it.

## Credits
ModRewind builds on open-source work by others:
- **Phostwood's Crash Analyzer** by Phostwood (GPL-3.0), the signs that name each kind of crash: https://github.com/Phostwood/crash-analyzer
- **ZeroHook** (GPL-3.0), read for how it approaches crash logs (no code or data included): https://github.com/GS-ZeroHook/ZeroHook
- **CommonLibSSE-NG** (MIT), the base of ModRewind's game plugin and the source of the game function names in crash facts: https://github.com/CharmedBaryon/CommonLibSSE-NG, with fmt, spdlog and rapidcsv
- **Address Library for SKSE Plugins**, which the game plugin needs: https://www.nexusmods.com/skyrimspecialedition/mods/32444
- **SKSE Load Time Profiler** by A. Ege Yilmaz (GPL-3.0-or-later), how the game plugin sees what is loading and how long it takes: https://github.com/QTR-Modding/SKSELoadTimeProfiler
- **SSE Engine Fixes** by aers (MIT), where the game plugin notes that Skyrim is closing: https://github.com/aers/EngineFixesSkyrim64
- **Express** (MIT), the app's local web server: https://github.com/expressjs/express
- **Node.js** (MIT), which the installer includes to run the app: https://nodejs.org
- **Inno Setup** by Jordan Russell and Martijn Laan, which builds the installer: https://jrsoftware.org/isinfo.php
- **Tullius CTD Logger** by Tullius (GPL-3.0), its list of hook frameworks and the rule that a crash's victims are not its culprits: https://github.com/servaltullius/Tullius_ctd_loger
- **Crash Fix Compendium** by Yuof (GPL-3.0-or-later), the known crashes ModRewind checks against: https://github.com/Yuof/CrashFixCompendium
- **CrashLoggerSSE** by alandtse and contributors (GPL-3.0-or-later), how its reports and freeze records are laid out (no code included): https://github.com/alandtse/CrashLoggerSSE
- **Crash Detective** by Miss Lafka, the ideas of naming game files' mods and reading Trainwreck reports (no code used): Nexus mod 199712

Full licence details and the remaining credits (The Watcher, BlackBox, CrashLogCollector and the bundled parts) are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Where each part of ModRewind comes from is in [docs/SOURCES-GUIDE.md](docs/SOURCES-GUIDE.md).

## Running from source
You need Node.js 22.5 or newer. Run `npm install`, then `npm start` to start it and `npm test` to run the tests.

## Licence
GPL-3.0. See [LICENSE](LICENSE).
