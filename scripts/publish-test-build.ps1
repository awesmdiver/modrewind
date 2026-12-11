<#
.SYNOPSIS
  Publishes one ModRewind TEST build to the public repo as a GitHub pre-release. Dry run unless -Publish is given.

.DESCRIPTION
  Reads github-releases\<Build>\ in the main project folder (the installer, SHA256SUMS.txt, CONTENTS.txt, the game plugin zip, the
  Vortex Bridge zip and an optional RELEASE-NOTES.md) and creates a pre-release tagged exactly <Build>, titled "<Build> (test build)",
  with those files attached. It never marks anything "Latest", never publishes a real release (the build name must contain -test)
  and never overwrites an existing tag.
  It refuses: a missing installer, a checksum file that does not match, a sub-folder, any file whose name contains "key", ".pfx",
  ".pem" or ".env", a tag that already exists, and a repository that is still private or empty.
  It needs the gh program, already signed in; it never reads or writes a token.
  Run it only with the director's go-ahead: the result is public.

.PARAMETER Build        The build name, for example 1.0.0-test1.
.PARAMETER Publish      Really create the release. Without it, only prints what would happen.
.PARAMETER Repo         The public repo. Defaults to awesmdiver/modrewind.
.PARAMETER ReleasesRoot For tests: the folder that holds the build folders. Defaults to github-releases in the main project folder.
.PARAMETER WorkFolder   Where the release-notes file is written. Defaults to `$env:MODREWIND_WORK_DIR`\publish-test-build when that is set, else a folder under the system temp folder.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Build,
    [switch]$Publish,
    [string]$Repo = 'awesmdiver/modrewind',
    [string]$ReleasesRoot = '',
    [string]$WorkFolder = ''
)
$ErrorActionPreference = 'Stop'

function Stop-Publish([string]$why) {
    Write-Host ("Publishing stopped: " + $why) -ForegroundColor Red
    exit 1
}

$root = Split-Path -Parent $PSScriptRoot

# ---- the build name ----------------------------------------------------------------------------------------------------------------------
if ($Build -notmatch '^[0-9A-Za-z][0-9A-Za-z._-]*$') { Stop-Publish "the build name has characters a tag cannot have." }
if ($Build -notlike '*-test*') { Stop-Publish "this script only publishes test builds (the name needs -test in it); a real release is never published here." }

# ---- the build folder --------------------------------------------------------------------------------------------------------------------
if (-not $ReleasesRoot) {
    $common = (& git -C $root rev-parse --path-format=absolute --git-common-dir 2>$null)
    if ($LASTEXITCODE -eq 0 -and $common) { $main = Split-Path -Parent ([string]$common).Trim() } else { $main = $root }
    $ReleasesRoot = Join-Path $main 'github-releases'
}
$folder = Join-Path $ReleasesRoot $Build
if (-not (Test-Path -LiteralPath $folder -PathType Container)) { Stop-Publish ("the folder " + $folder + " was not found.") }
$folderFull = (Resolve-Path -LiteralPath $folder).Path.TrimEnd('\')

if (@(Get-ChildItem -LiteralPath $folderFull -Directory -Force).Count -gt 0) { Stop-Publish "the build folder has a sub-folder; only plain files are attached." }
$files = @(Get-ChildItem -LiteralPath $folderFull -File -Force | Sort-Object Name)
foreach ($f in $files) {
    if (-not ($f.FullName.StartsWith($folderFull + '\', [System.StringComparison]::OrdinalIgnoreCase))) { Stop-Publish ("a file outside the build folder: " + $f.FullName) }
    if ($f.Name -match '(?i)key|\.pfx|\.pem|\.env') { Stop-Publish ("the file " + $f.Name + " looks private (its name has key, .pfx, .pem or .env); nothing was published.") }
}

# ---- the installer and the checksums -----------------------------------------------------------------------------------------------------
# The installer is named after the build (ModRewind-Setup-1.0.0-test1.exe) or after its version alone (ModRewind-Setup-1.0.0.exe).
$installerName = "ModRewind-Setup-$Build.exe"
$version = ($Build -replace '-test.*$', '')
$installer = $files | Where-Object { $_.Name -ieq $installerName } | Select-Object -First 1
if (-not $installer) {
    $installerName = "ModRewind-Setup-$version.exe"
    $installer = $files | Where-Object { $_.Name -ieq $installerName } | Select-Object -First 1
}
if (-not $installer) { Stop-Publish ("the installer ModRewind-Setup-" + $Build + ".exe is missing from the build folder.") }
$sums = $files | Where-Object { $_.Name -ieq 'SHA256SUMS.txt' } | Select-Object -First 1
if (-not $sums) { Stop-Publish "SHA256SUMS.txt is missing from the build folder." }
$listed = @{}
foreach ($line in (Get-Content -LiteralPath $sums.FullName)) {
    $m = [regex]::Match($line, '^\s*([0-9A-Fa-f]{64})\s+\*?(.+?)\s*$')
    if ($m.Success) { $listed[$m.Groups[2].Value.ToLowerInvariant()] = $m.Groups[1].Value.ToLowerInvariant() }
}
if (-not $listed.ContainsKey($installer.Name.ToLowerInvariant())) { Stop-Publish "SHA256SUMS.txt does not list the installer." }
foreach ($name in @($listed.Keys)) {
    $f = $files | Where-Object { $_.Name -ieq $name } | Select-Object -First 1
    if (-not $f) { continue }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($f.FullName)
    try { $actual = ([System.BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant() } finally { $stream.Dispose(); $sha.Dispose() }
    if ($actual -ne $listed[$name]) { Stop-Publish ("SHA256SUMS.txt does not match " + $f.Name + ".") }
}

# ---- the repository must be public and not empty -----------------------------------------------------------------------------------------
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Stop-Publish "the gh program was not found." }
$repoJson = (& gh repo view $Repo --json visibility,isEmpty 2>$null) -join "`n"
$repoInfo = $null
if ($LASTEXITCODE -eq 0 -and $repoJson) { try { $repoInfo = $repoJson | ConvertFrom-Json } catch { $repoInfo = $null } }
if (-not $repoInfo) { Stop-Publish ("the public repo is not ready: " + $Repo + " could not be read (it may not exist, or gh is not signed in).") }
if ([string]$repoInfo.visibility -ine 'public') { Stop-Publish ("the public repo is not ready: " + $Repo + " is still private. Making it public needs the director's go.") }
if ($repoInfo.isEmpty) { Stop-Publish ("the public repo is not ready: " + $Repo + " is still empty. Push the clean first commit first (see RELEASING.md).") }

# ---- the tag must be new -----------------------------------------------------------------------------------------------------------------
& gh release view $Build --repo $Repo *> $null
if ($LASTEXITCODE -eq 0) { Stop-Publish ("the tag " + $Build + " already exists on " + $Repo + "; it is never overwritten.") }

# ---- the release notes -------------------------------------------------------------------------------------------------------------------
$notes = New-Object System.Collections.Generic.List[string]
$notes.Add('**This is a test build.** It is for testers, not for everyone. The latest real release is on the Releases page without the "Pre-release" label.')
$notes.Add('')
$notes.Add("**What to install:** download ``$($installer.Name)`` and run it. The other files are the Skyrim plugin and the Vortex Bridge extension, which the installer also carries; ``SHA256SUMS.txt`` lets you check the download.")
$notes.Add('')
$notes.Add('**Found a problem?** Please tell the tester group where you got this build.')
$rn = $files | Where-Object { $_.Name -ieq 'RELEASE-NOTES.md' } | Select-Object -First 1
if ($rn) {
    $section = New-Object System.Collections.Generic.List[string]
    $level = 0
    foreach ($line in (Get-Content -LiteralPath $rn.FullName)) {
        $h = [regex]::Match($line, '^(#+)\s+(.*?)\s*$')
        if ($level -eq 0) {
            if ($h.Success -and $h.Groups[2].Value -match '^(?i)for the director') { $level = $h.Groups[1].Value.Length; $section.Add('## ' + $h.Groups[2].Value) }
        } else {
            if ($h.Success -and $h.Groups[1].Value.Length -le $level) { break }
            $section.Add($line)
        }
    }
    if ($section.Count -gt 0) { $notes.Add(''); foreach ($s in $section) { $notes.Add($s) } }
}
$notesText = ($notes -join "`n").TrimEnd() + "`n"

$title = "$Build (test build)"
Write-Host ("Repo:  " + $Repo)
Write-Host ("Tag:   " + $Build)
Write-Host ("Title: " + $title)
Write-Host "Pre-release: yes. Latest: no."
Write-Host "Attaches:"
foreach ($f in $files) { Write-Host ("  " + $f.Name) }
Write-Host "Notes:"
Write-Host $notesText

if (-not $Publish) {
    Write-Host "Dry run: nothing was published. Add -Publish (with the director's go-ahead) to create it." -ForegroundColor Yellow
    exit 0
}

if (-not $WorkFolder) {
    $base = if ($env:MODREWIND_WORK_DIR) { $env:MODREWIND_WORK_DIR } else { [IO.Path]::GetTempPath() }
    $WorkFolder = Join-Path $base 'publish-test-build'
}
New-Item -ItemType Directory -Force -Path $WorkFolder | Out-Null
$notesFile = Join-Path $WorkFolder ("notes-" + $Build + ".md")
[System.IO.File]::WriteAllText($notesFile, $notesText, (New-Object System.Text.UTF8Encoding($false)))
$ghArgs = @('release', 'create', $Build, '--repo', $Repo, '--prerelease', '--latest=false', '--title', $title, '--notes-file', $notesFile) + @($files | ForEach-Object { $_.FullName })
& gh @ghArgs
if ($LASTEXITCODE -ne 0) { Stop-Publish "gh could not create the release." }
Write-Host ("Published " + $Build + " as a pre-release on " + $Repo + ".") -ForegroundColor Green
