#include "game_folder.h"

namespace mm
{
    std::wstring_view GameFolderName(GameEdition a_edition)
    {
        switch (a_edition) {
        case GameEdition::kGog:
            return L"Skyrim Special Edition GOG";
        case GameEdition::kVr:
            return L"Skyrim VR";
        default:
            return L"Skyrim Special Edition";
        }
    }

    bool LooksLikeGogInstall(const std::filesystem::path& a_gameDir)
    {
        std::error_code ec;
        return std::filesystem::exists(a_gameDir / L"Galaxy64.dll", ec) &&
               !std::filesystem::exists(a_gameDir / L"steam_api64.dll", ec);
    }

    std::filesystem::path MyGamesFolder(const std::filesystem::path& a_documents, GameEdition a_edition)
    {
        return a_documents / L"My Games" / GameFolderName(a_edition);
    }
}
