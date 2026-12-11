// ModRewind.exe --show-file <path>: opens the file's folder with it selected, in front (show.cpp).
#pragma once

namespace modrewind
{
    // Not 0: an older ModRewind.exe, which does not know --show-file, ends with 0 as a second start of the tray.
    constexpr int kShownInFront = 10;
    constexpr int kNotShown = 11;      // nothing could be opened
    constexpr int kShownBehind = 12;   // opened, but Windows did not let it come to the front

    int ShowFile(const wchar_t* path);

    // ModRewind.exe --front-title <text>: the visible window whose title holds the text, brought to the front.
    // kNotShown when there is none (ModRewind's page is on a tab behind others).
    int FrontTitle(const wchar_t* text);
}
