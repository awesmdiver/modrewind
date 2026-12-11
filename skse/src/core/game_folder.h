#pragma once

// Where the plugin writes: the same <Documents>\My Games\<game> folder SKSE itself uses for
// skse64.log. Not CommonLibSSE-NG's log_directory(): on AE 1.6.1170 the game address it reads the
// folder name from holds "Skyrim.INI", so it wrote to My Games\Skyrim.INI (TECHNICAL.md,
// "Where the files go").

#include <filesystem>
#include <string_view>

namespace mm
{
    enum class GameEdition
    {
        kSteam,  // SE and AE share one folder
        kGog,
        kVr,
    };

    // The folder name SKSE uses under My Games for each edition.
    std::wstring_view GameFolderName(GameEdition a_edition);

    // GOG's game folder has Galaxy64.dll and no steam_api64.dll.
    bool LooksLikeGogInstall(const std::filesystem::path& a_gameDir);

    // <documents>\My Games\<game>
    std::filesystem::path MyGamesFolder(const std::filesystem::path& a_documents, GameEdition a_edition);
}
