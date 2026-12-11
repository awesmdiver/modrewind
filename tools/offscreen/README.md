# offscreen: tests that open windows, without touching the screen

Runs a program on a hidden Windows desktop of its own (`CreateDesktop`, then `STARTUPINFO.lpDesktop`). Its windows, and
those of everything it starts, are never seen and never take the keyboard. The desktop is never switched to. Anything
still running when the program ends is stopped with it. Two files, nothing to install: copy the folder into a project.

- Node script: `require('<path>/offscreen').stayOffScreen();` as the first line that matters. `--on-screen` turns it off.
- Anything else: `pwsh offscreen.ps1 <program> [arguments...]`. A PowerShell script re-runs itself that way when
  `$env:OFFSCREEN_DESKTOP` is empty (see ModRewind's `tests/installer-pictures.ps1`).
- A check that only means something on the real screen: `onScreenOnly('what')`, or skip that part without `--on-screen`.

## What works there

Windows and their controls, `PostMessage` clicks, dark mode, the screen's scaling, `PrintWindow(…, 2)` pictures. No
window is ever "the one in use", so a title bar is drawn greyed out: post `WM_NCACTIVATE` (0x86, 1) before a picture.

## What does not

- **No taskbar:** no icon by the clock, no tray notices, no taskbar buttons.
- **No window in front:** focus, `SetForegroundWindow` and anything about which window is on top can't be checked,
  and the dotted keyboard focus box is not drawn.
- **Explorer and the browser are not stopped.** Opening a folder, file or address is handed to the copy already running
  on the real desktop. A test must still switch those off itself.
