; ModRewind, the Windows installer. Built by scripts\build-installer.js, which passes AppVersion, AppVersionNumbers,
; StageDir, OutputDir, OutputBase, GamePluginZip (the game mod's zip name, which carries its version) and BridgeVersion
; (the Vortex Bridge in the zip we ship). Ported from SkyrimNet MultiProxy's installer (installer\multiproxy.iss).
; Per user, no administrator rights. Writes the program folder, its shortcuts, its own startup entry and two values of its
; own (HKCU\Software\ModRewind: where kept history is, and where the game mod writes), nothing else: never the game, mods,
; saves, Vortex or Mod Organizer 2. Player data is in {app}\data (lib\data-dir.js): an update leaves
; it, and uninstall keeps it unless asked. The app itself moves what an older version kept in %LOCALAPPDATA%\ModRewind.
; Colours are the ones the page uses.
;
; Test switches, so a test never touches a real copy: /TRAYNAME= (the tray's MODREWIND_TRAY_NAME), /PORT= (where to
; look for a copy with no tray), /RUNKEY= (another key for the startup entry), /APPKEY= (another for our two values), /GAME=0|1 (instead of looking for
; Skyrim), /STARTWITHWINDOWS=0|1, /DESKTOPICON=0|1, /DELETEDATA=1 (a silent uninstall). A test build (TestDataDir
; defined) has its own identity, name and data folder, and without the switches still never finds a real copy. Only a
; test build also takes /DESKTOPDIR= (where the desktop shortcut goes), /BROWSEPICK= (the folder Browse is answered with,
; in place of its window), /VORTEXDIR= (a stand-in for Vortex's own folder; without it a test build finds no Vortex),
; /NOSHOW=1 (Show the Bridge opens nothing) and /PAUSE=ms (holds each progress line, for
; pictures), and may be compiled with TestStyle (light or dark) and TestFont (a bigger dialog font, standing in for
; display scaling).

#ifndef AppVersion
  #error Run scripts\build-installer.js (it supplies AppVersion, StageDir and OutputDir).
#endif
#ifndef TestStyle
  #define TestStyle "dynamic"
#endif
#define Logo "..\web\public\icons\modrewind-192.png"

#ifdef TestDataDir
  ; Each checkout's test build is its own (scripts\test-identity.js).
  #define AppName TestName
  #define AppGuid TestGuid
#else
  #define AppName "ModRewind"
  ; Fixed for ever: this is how an upgrade finds the copy it replaces.
  #define AppGuid "{B3A9D6C4-5F21-4E8B-A0C7-19E4D2F6A853}"
#endif

[Setup]
AppId={{#AppGuid}
AppName={#AppName}
AppVersion={#AppVersion}
VersionInfoVersion={#AppVersionNumbers}.0
AppPublisher=awesmdiver
AppPublisherURL=https://github.com/awesmdiver/modrewind
#ifdef TestDataDir
; Never outside the test's own folders, even with no /DIR=.
DefaultDirName={#TestDataDir}\..\..\default
#else
DefaultDirName={localappdata}\Programs\{#AppName}
#endif
UsePreviousAppDir=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableWelcomePage=yes
PrivilegesRequired=lowest
WizardStyle=modern {#TestStyle} hidebevels
; The mockup's --panel, light and dark.
#if TestStyle == "dark"
WizardBackColor=#1b1e26
#else
WizardBackColor=#ffffff
#endif
#if TestStyle == "dynamic"
WizardBackColorDynamicDark=#1b1e26
WizardSmallImageFileDynamicDark={#Logo}
WizardSmallImageBackColorDynamicDark=none
#endif
WizardSmallImageFile={#Logo}
WizardSmallImageBackColor=none
Compression=lzma2/normal
SolidCompression=yes
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBase}
UninstallDisplayName={#AppName}
UninstallDisplayIcon={app}\ModRewind.exe
SetupIconFile=..\web\public\icons\modrewind.ico
UninstallFilesDir={app}\uninstall
; We ask the running copy to quit ourselves; Windows' restart manager would end programs.
CloseApplications=no
RestartApplications=no
ArchitecturesInstallIn64BitMode=x64compatible
ArchitecturesAllowed=x64compatible
SetupLogging=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

#ifdef TestFont
[LangOptions]
DialogFontSize={#TestFont}
#endif

[Messages]
SetupWindowTitle={#AppName} Setup
ButtonBack=&Back
ButtonNext=&Next
ButtonInstall=&Install
ButtonFinish=&Finish
WizardUninstalling=Removing ModRewind
UninstallStatusLabel=
StatusUninstalling=Removing files…
UninstallAppFullTitle=Uninstall %1
FinishedLabel=
FinishedLabelNoIcons=
ClickFinish=

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#Logo}"; DestName: "logo.png"; Flags: dontcopy

[InstallDelete]
; An upgrade clears our own folders, so a file a newer version dropped does not stay. Only in a folder that is ours.
Type: filesandordirs; Name: "{app}\lib"; Check: IsOurFolder
Type: filesandordirs; Name: "{app}\web"; Check: IsOurFolder
Type: filesandordirs; Name: "{app}\node_modules"; Check: IsOurFolder
; The game mod of the version before, and where both zips were before plugins\.
Type: files; Name: "{app}\plugins\ModRewind_*.zip"; Check: IsOurFolder
Type: filesandordirs; Name: "{app}\github-releases\game-plugin"; Check: IsOurFolder
Type: dirifempty; Name: "{app}\github-releases"; Check: IsOurFolder
Type: files; Name: "{app}\vortex-bridge.zip"; Check: IsOurFolder

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\ModRewind.exe"; WorkingDir: "{app}"; BeforeInstall: SayShortcuts
Name: "{code:DesktopFolder}\{#AppName}"; Filename: "{app}\ModRewind.exe"; WorkingDir: "{app}"; Check: WantDesktop; BeforeInstall: SayShortcuts

[Run]
Filename: "{app}\ModRewind.exe"; WorkingDir: "{app}"; Description: "Open ModRewind now"; Flags: postinstall nowait skipifsilent

[Code]
const
  WM_CLOSE_MESSAGE = $0010;
  RunValue = 'ModRewind';

type
  TWindowsMessage = record
    Window: HWND;
    Message: UINT;
    WParam, LParam: Longint;
    Time: DWORD;
    X, Y: Longint;
  end;

var
  FolderPage: TInputDirWizardPage;
  AboutPage, ChoicesPage, UpdatePage: TWizardPage;
  ClosingPage: TOutputMarqueeProgressWizardPage;
  ClosingShown: Boolean;
  KeptLine: TNewStaticText;
  FoundHistory: Boolean;
  ChkStartup, ChkDesktop, ChkDelete: TNewCheckBox;
  Step: TNewStaticText;
  Upgrade, WasRunning, DeleteData, ClosedForRemoval, ModChanged, FinishBuilt, BridgeBuilt, BridgeWide: Boolean;
  { The Vortex Bridge page: which steps, the version Vortex has ('' when it can't be told), and the window as it was. }
  BridgePage: TWizardPage;
  BridgeSteps: Integer;
  BridgeHave: String;
  BridgeFile: TNewStaticText;
  OldLeft, OldTop, OldWidth, OldHeight: Integer;
  RunningProgram: String;

function PeekMessage(var Msg: TWindowsMessage; Window: HWND; First, Last, Remove: UINT): BOOL; external 'PeekMessageW@user32.dll stdcall';
function TranslateMessage(var Msg: TWindowsMessage): BOOL; external 'TranslateMessage@user32.dll stdcall';
function DispatchMessage(var Msg: TWindowsMessage): Longint; external 'DispatchMessageW@user32.dll stdcall';

function GetWindowThreadProcessId(Wnd: HWND; var ProcessId: DWORD): DWORD; external 'GetWindowThreadProcessId@user32.dll stdcall';
function OpenProcess(Access: DWORD; Inherit: BOOL; ProcessId: DWORD): THandle; external 'OpenProcess@kernel32.dll stdcall';
function QueryFullProcessImageName(Process: THandle; Flags: DWORD; Name: String; var Size: DWORD): BOOL; external 'QueryFullProcessImageNameW@kernel32.dll stdcall';
function CloseHandle(Handle: THandle): BOOL; external 'CloseHandle@kernel32.dll stdcall';
function AllowSetForegroundWindow(ProcessId: DWORD): BOOL; external 'AllowSetForegroundWindow@user32.dll stdcall';
function CreateFile(Name: String; Access, Share: DWORD; Security: Integer; Creation, Flags: DWORD; Template: THandle): THandle; external 'CreateFileW@kernel32.dll stdcall';
function GetFileAttributes(Name: String): DWORD; external 'GetFileAttributesW@kernel32.dll stdcall';
function RemoveDirectory(Name: String): BOOL; external 'RemoveDirectoryW@kernel32.dll stdcall';

{ Where an older version kept the data. }
function OldDataFolder: String;
begin
#ifdef TestDataDir
  Result := '{#TestDataDir}';
#else
  Result := ExpandConstant('{localappdata}') + '\ModRewind';
#endif
end;

function DataFolder: String;
begin
  Result := ExpandConstant('{app}') + '\data';
end;

{ Our own key: DiaryFolder (read by the game mod) and KeptHistory (the folder a removed copy left its history in). }
function AppKey: String;
begin
#ifdef TestDataDir
  Result := ExpandConstant('{param:APPKEY|Software\ModRewindTest\{#TestTag}\app}');
#else
  Result := 'Software\ModRewind';
#endif
end;

{ A history of ours that an install in Dir would carry on with. A copy run from its source is not one to install over. }
function HasHistory(const Dir: String): Boolean;
var
  At: String;
begin
  At := AddBackslash(Dir);
  Result := (Dir <> '') and FileExists(At + 'data\modrewind.db') and
            (FileExists(At + 'installed.marker') or not FileExists(At + 'server.js'));
end;

function HoldsModRewind(const Dir: String): Boolean;
begin
  Result := (Dir <> '') and (FileExists(AddBackslash(Dir) + 'installed.marker') or HasHistory(Dir));
end;

function RunKey: String;
begin
#ifdef TestDataDir
  Result := ExpandConstant('{param:RUNKEY|Software\ModRewindTest\{#TestTag}\run}');
#else
  Result := ExpandConstant('{param:RUNKEY|Software\Microsoft\Windows\CurrentVersion\Run}');
#endif
end;

function TrayName: String;
begin
#ifdef TestDataDir
  Result := ExpandConstant('{param:TRAYNAME|.setup-test-{#TestTag}}');
#else
  Result := ExpandConstant('{param:TRAYNAME|}');
#endif
end;

function ServerPort: String;
begin
#ifdef TestDataDir
  Result := ExpandConstant('{param:PORT|1}');
#else
  Result := ExpandConstant('{param:PORT|47830}');
#endif
end;

function Inside(const Path, Folder: String): Boolean;
begin
  Result := Pos(Lowercase(AddBackslash(Folder)), Lowercase(AddBackslash(Path))) = 1;
end;

{ Does the startup entry start the copy in Dir? Another copy's entry is never ours to remove. }
function StartupIsOurs(const Dir: String): Boolean;
var
  Value: String;
begin
  Result := RegQueryStringValue(HKEY_CURRENT_USER, RunKey, RunValue, Value) and
            (Pos(Lowercase('"' + AddBackslash(Dir)), Lowercase(Value)) = 1);
end;

function DesktopFolder(Param: String): String;
begin
  Result := ExpandConstant('{autodesktop}');
#ifdef TestDataDir
  if ExpandConstant('{param:DESKTOPDIR|}') <> '' then
    Result := ExpandConstant('{param:DESKTOPDIR|}');
#endif
end;

function DesktopShortcut: String;
begin
  Result := DesktopFolder('') + '\{#AppName}.lnk';
end;

{ Windows' waiting messages, so a window paints and its bar moves while we wait. }
procedure Pump;
var
  Msg: TWindowsMessage;
begin
  while PeekMessage(Msg, 0, 0, 0, 1) do
  begin
    TranslateMessage(Msg);
    DispatchMessage(Msg);
  end;
end;

{ A test build can hold each progress line long enough to be looked at. }
procedure Hold;
#ifdef TestDataDir
var
  I: Integer;
#endif
begin
#ifdef TestDataDir
  for I := 1 to StrToIntDef(ExpandConstant('{param:PAUSE|0}'), 0) div 20 do
  begin
    Pump;
    Sleep(20);
  end;
#endif
end;

{ The line over the progress bar: only ever a step that is happening. }
procedure Say(const Text: String);
begin
  if Step = nil then
    exit;
  Step.Caption := Text;
  Step.Update;
  Hold;
end;

procedure SayShortcuts;
begin
  { An update adds none: it keeps the ones there are. }
  if not Upgrade then
    Say('Adding shortcuts…');
end;

function IsOurFolder: Boolean;
begin
  Result := FileExists(ExpandConstant('{app}') + '\installed.marker');
end;

function WantDesktop: Boolean;
begin
  Result := ChkDesktop.Checked;
end;

{ ---- the running copy: asked to quit, then waited for. Nothing is ever ended, by name or otherwise. ---- }

{ The tray's window, whichever folder its program is in. There is one tray per signed-in user. }
function AnyTray: HWND;
begin
  Result := FindWindowByClassName('ModRewindTray' + TrayName);
end;

function TrayRunning: Boolean;
begin
  Result := CheckForMutexes('Local\ModRewind.Tray' + TrayName);
end;

{ The program a window belongs to, or ''. }
function ProgramOf(Wnd: HWND): String;
var
  ProcessId, Size: DWORD;
  Process: THandle;
  Name: String;
begin
  Result := '';
  if Wnd = 0 then
    exit;
  GetWindowThreadProcessId(Wnd, ProcessId);
  Process := OpenProcess($1000, False, ProcessId);       { PROCESS_QUERY_LIMITED_INFORMATION }
  if Process = 0 then
    exit;
  Size := 1024;
  SetLength(Name, Size);
  if QueryFullProcessImageName(Process, 0, Name, Size) then
    Result := Copy(Name, 1, Size);
  CloseHandle(Process);
end;

{ The tray's window, only when its program is the one in Dir. }
function OurTray(const Dir: String): HWND;
begin
  Result := AnyTray;
  if not Inside(ProgramOf(Result), Dir) then
    Result := 0;
end;

{ Lets windows paint and the moving bar move while we wait. }
procedure Breathe;
begin
  if IsUninstaller then
    Pump
  else if ClosingShown then
    ClosingPage.Animate
  else
    Pump;
end;

{ Asks the tray to quit (only the one in OnlyDir, when given) and waits for its mutex to go: it is held until its server
  has ended, and a freeze check under way gets up to 25 seconds. One still starting has no window yet, and one waiting
  to take over makes a new one, so each window seen is asked once. }
procedure QuitTray(const OnlyDir: String);
var
  Wnd, Asked: HWND;
  I: Integer;
begin
  Asked := 0;
  for I := 1 to 400 do
  begin
    if not TrayRunning then
      break;
    if OnlyDir = '' then
      Wnd := AnyTray
    else
      Wnd := OurTray(OnlyDir);
    if (Wnd <> 0) and (Wnd <> Asked) then
    begin
      Asked := Wnd;
      PostMessage(Wnd, WM_CLOSE_MESSAGE, 0, 0);
    end;
    Breathe;
    Sleep(100);
  end;
end;

{ A copy started without the tray (node server.js) has no window to ask. It is known by its answer on the port. }
function ServerAnswers: Boolean;
var
  Http: Variant;
  Answer: String;
begin
  Result := False;
  try
    Http := CreateOleObject('WinHttp.WinHttpRequest.5.1');
    Http.SetProxy(1);                                     { straight to this PC, never through a proxy }
    Http.SetTimeouts(1000, 1000, 2000, 2000);
    Http.Open('GET', 'http://127.0.0.1:' + ServerPort + '/api/ping', False);
    Http.Send('');
    Answer := Http.ResponseText;                          { a Variant: Pos needs a String }
    Result := Pos('"app":"modrewind"', Answer) > 0;
  except
    Log('No ModRewind answers on port ' + ServerPort);
  end;
end;

{ A program that is running cannot be opened for writing. }
function InUse(const FileName: String): Boolean;
var
  Handle: THandle;
begin
  Result := False;
  if not FileExists(FileName) then
    exit;
  Handle := CreateFile(FileName, $40000000, 7, 0, 3, 0, 0);
  if Handle = THandle(-1) then
    Result := True
  else
    CloseHandle(Handle);
end;

function AnyInUse(const Dir: String): Boolean;
begin
  Result := InUse(Dir + '\ModRewind.exe') or InUse(Dir + '\runtime\node.exe') or
            InUse(Dir + '\helper\bin\modrewind-dump-reader.exe') or InUse(Dir + '\helper\bin\modrewind-freeze-reader.exe') or
            InUse(Dir + '\helper\bin\modrewind-freeze-notice.exe') or InUse(Dir + '\helper\bin\modrewind-pc-watch.exe');
end;

{ True once none of the programs in Dir is in use. }
function ProgramsStopped(const Dir: String): Boolean;
var
  I: Integer;
begin
  for I := 1 to 100 do
  begin
    if not AnyInUse(Dir) then
      break;
    Breathe;
    Sleep(100);
  end;
  Result := not AnyInUse(Dir);
end;

function SkyrimRunning: Boolean;
var
  Locator, Services, Found: Variant;
begin
  if ExpandConstant('{param:GAME|}') <> '' then
  begin
    Result := ExpandConstant('{param:GAME|}') = '1';
    exit;
  end;
  Result := False;
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Services := Locator.ConnectServer('.', 'root\CIMV2');
    Found := Services.ExecQuery('SELECT Name FROM Win32_Process WHERE Name="SkyrimSE.exe" OR Name="SkyrimVR.exe"');
    Result := Found.Count > 0;
  except
    Log('Could not look for Skyrim: ' + GetExceptionMessage);
  end;
end;

{ Only when closing a copy would end a watch under way. }
function MayStopWatching(Closing: Boolean): Boolean;
begin
  Result := True;
  if Closing and SkyrimRunning then
    Result := SuppressibleMsgBox('Skyrim is running.' + #13#10 + #13#10 + 'ModRewind will stop watching for this game.',
                                 mbConfirmation, MB_OKCANCEL, IDOK) = IDOK;
end;

{ ---- how the screens look ---- }

{ The mockup's colours for the dark and light looks, as Windows writes them ($00BBGGRR). }
function Pick(Dark, Light: Integer): Integer;
begin
  if IsDarkInstallMode then
    Result := Dark
  else
    Result := Light;
end;

{ Grey words (--muted). A style paints its own text colour over ours unless the text is taken out of its hands. }
procedure Mute(Text: TNewStaticText);
begin
  Text.StyleElements := Text.StyleElements - [seFont];
  Text.Font.Color := Pick($00C4B5AD, $00695547);
end;

{ A tick box's height from the font as drawn at this display's scaling. The form is given: the uninstaller has no
  WizardForm. }
function CheckHeight(Form: TWinControl): Integer;
var
  M: TNewStaticText;
begin
  M := TNewStaticText.Create(Form);
  M.Parent := Form;
  M.AutoSize := True;
  M.Caption := 'Wg';
  Result := M.Height + ScaleY(6);
  M.Free;
end;

function Words(Parent: TWinControl; const Text: String; Left, Top: Integer): TNewStaticText;
begin
  Result := TNewStaticText.Create(Parent);
  Result.Parent := Parent;
  Result.AutoSize := True;
  Result.Left := Left;
  Result.Top := Top;
  Result.Caption := Text;
end;

function Piece(Parent: TWinControl; Left, Top: Integer; Bold, Muted: Boolean; const Text: String): TNewStaticText;
begin
  Result := TNewStaticText.Create(Parent);
  Result.Parent := Parent;
  Result.AutoSize := True;
  Result.ShowAccelChar := False;
  Result.Left := Left;
  Result.Top := Top;
  if Muted then
    Mute(Result);
  if Bold then
    Result.Font.Style := [fsBold];
  Result.Caption := Text;
end;

{ A paragraph with bold parts between *stars*, wrapped to Width. A text takes one style, so each line is one text per
  style. Returns the height used; Clicked, when given, is what a click on any of it does. }
function Flow(Parent: TWinControl; Text: String; Left, Top, Width: Integer; Muted: Boolean; Clicked: TNotifyEvent): Integer;
var
  Current, Probe: TNewStaticText;
  Word, Before: String;
  Bold, Space: Boolean;
  X, Y, Gap, LineHeight, P: Integer;
begin
  Probe := Piece(Parent, 0, 0, False, Muted, 'a a');
  Gap := Probe.Width;
  LineHeight := Probe.Height + ScaleY(2);
  Probe.Caption := 'aa';
  Gap := Gap - Probe.Width;
  Probe.Free;
  X := Left;
  Y := Top;
  Bold := False;
  Space := False;
  Current := nil;
  while Text <> '' do
  begin
    if Text[1] = '*' then
    begin
      Bold := not Bold;
      Delete(Text, 1, 1);
      Current := nil;
    end
    else if Text[1] = ' ' then
    begin
      Space := True;
      Delete(Text, 1, 1);
    end
    else
    begin
      P := 1;
      while (P <= Length(Text)) and (Text[P] <> ' ') and (Text[P] <> '*') do
        P := P + 1;
      Word := Copy(Text, 1, P - 1);
      Delete(Text, 1, P - 1);
      { Onto the line's text of this style, when it still fits. }
      if Current <> nil then
      begin
        Before := Current.Caption;
        if Space then
          Current.Caption := Before + ' ' + Word
        else
          Current.Caption := Before + Word;
        if Current.Left + Current.Width > Left + Width then
        begin
          Current.Caption := Before;
          Current := nil;
          X := Left;
          Y := Y + LineHeight;
          Space := False;
        end;
      end;
      { Else a new text: after what is on the line, or at the start of the next. }
      if Current = nil then
      begin
        if Space and (X > Left) then
          X := X + Gap;
        Current := Piece(Parent, X, Y, Bold, Muted, Word);
        if (X > Left) and (X + Current.Width > Left + Width) then
        begin
          Y := Y + LineHeight;
          Current.Left := Left;
          Current.Top := Y;
        end;
        if Clicked <> nil then
          Current.OnClick := Clicked;
      end;
      X := Current.Left + Current.Width;
      Space := False;
    end;
  end;
  Result := Y + LineHeight - Top;
end;

{ A bulleted or numbered line. Returns where the next one starts. }
function Item(Parent: TWinControl; const Mark, Text: String; Left, Top, Width: Integer; Muted: Boolean): Integer;
begin
  Piece(Parent, Left, Top, False, Muted, Mark);
  Result := Top + Flow(Parent, Text, Left + ScaleX(18), Top, Width - ScaleX(18), Muted, nil) + ScaleY(4);
end;

function Block(Parent: TWinControl; Left, Top, Width, Height, Color: Integer): TPanel;
begin
  Result := TPanel.Create(Parent);
  Result.Parent := Parent;
  Result.StyleElements := [];
  Result.BevelOuter := bvNone;
  Result.ParentBackground := False;
  Result.Color := Color;
  Result.SetBounds(Left, Top, Width, Height);
end;

{ A path too wide for its field goes onto a second line after a backslash: it is never shortened. }
function Lines(Measure: TNewStaticText; const Path: String; Width: Integer): String;
var
  I, Cut: Integer;
begin
  Result := Path;
  Measure.Caption := Path;
  if Measure.Width <= Width then
    exit;
  Cut := 0;
  for I := 1 to Length(Path) do
    if Path[I] = '\' then
    begin
      Measure.Caption := Copy(Path, 1, I);
      if Measure.Width <= Width then
        Cut := I;
    end;
  if Cut > 0 then
    Result := Copy(Path, 1, Cut) + #13#10 + Copy(Path, Cut + 1, Length(Path));
end;

{ A folder shown in a field: --line round --inset. Returns the height used. }
function Field(Parent: TWinControl; const Text: String; Left, Top, Width: Integer): Integer;
var
  Edge, Fill: TPanel;
  Path: TNewStaticText;
  Shown: String;
begin
  Path := TNewStaticText.Create(Parent);
  Path.Parent := Parent;
  Path.AutoSize := True;
  Path.ShowAccelChar := False;
  Path.Font.Name := 'Consolas';
  Shown := Lines(Path, Text, Width - ScaleX(20));
  Path.Caption := 'Wg';
  Result := Path.Height + ScaleY(14);
  if Pos(#13#10, Shown) > 0 then
    Result := Result + Path.Height;
  Edge := Block(Parent, Left, Top, Width, Result, Pick($0040332D, $00E2D6CF));
  Fill := Block(Edge, 1, 1, Width - 2, Result - 2, Pick($00201815, $00FCF9F7));
  Path.Parent := Fill;
  Path.StyleElements := [];
  Path.Color := Fill.Color;
  Path.Font.Color := Pick($00F9F5F1, $002A170F);
  Path.AutoSize := False;
  Path.SetBounds(ScaleX(9), ScaleY(6), Width - ScaleX(20), Result - ScaleY(12));
  Path.Caption := Shown;
end;

procedure LogoOn(Parent: TWinControl; const Png: String; Left, Top: Integer);
var
  Image: TBitmapImage;
begin
  if not FileExists(Png) then
    exit;
  Image := TBitmapImage.Create(Parent);
  Image.Parent := Parent;
  Image.SetBounds(Left, Top, ScaleX(40), ScaleX(40));
  Image.Stretch := True;
  Image.BackColor := clNone;
  Image.PngImage.LoadFromFile(Png);
end;

{ ---- the Vortex Bridge: Vortex's own folder is only looked at, never written to ---- }

const
  StepsNone = 0;
  StepsInstall = 1;
  StepsUpdate = 2;

function VortexFolder: String;
begin
#ifdef TestDataDir
  Result := ExpandConstant('{param:VORTEXDIR|}');
#else
  Result := ExpandConstant('{userappdata}\Vortex');
#endif
end;

{ The value of "version" in an info.json, or ''. }
function VersionIn(const Json: String): String;
var
  P: Integer;
  Rest: String;
begin
  Result := '';
  P := Pos('"version"', Json);
  if P = 0 then
    exit;
  Rest := Copy(Json, P + 9, Length(Json));
  P := Pos('"', Rest);
  if P = 0 then
    exit;
  Rest := Copy(Rest, P + 1, Length(Rest));
  P := Pos('"', Rest);
  if P > 1 then
    Result := Copy(Rest, 1, P - 1);
end;

{ No Bridge among Vortex's extensions: the install steps. The newest one there older than ours, or one whose version
  can't be told: the update steps. Ours or newer, or no Vortex: nothing. }
procedure LookForBridge;
var
  Found: TFindRec;
  Plugins, Dir, Version: String;
  Text: AnsiString;
  Json: String;
  Here, Ours, Best: Int64;
  Any, Known: Boolean;
begin
  BridgeSteps := StepsNone;
  BridgeHave := '';
  if (VortexFolder = '') or not DirExists(VortexFolder) then
    exit;
  Any := False;
  Known := False;
  Plugins := VortexFolder + '\plugins';
  if FindFirst(Plugins + '\*', Found) then
  try
    repeat
      if ((Found.Attributes and FILE_ATTRIBUTE_DIRECTORY) = 0) or (Found.Name = '.') or (Found.Name = '..') then
        continue;
      Dir := Plugins + '\' + Found.Name;
      Json := '';
      if LoadStringFromFile(Dir + '\info.json', Text) then
        Json := String(Text);
      if (CompareText(Found.Name, 'vortex-bridge') <> 0) and (Pos('"Vortex Bridge"', Json) = 0) then
        continue;
      Any := True;
      Version := VersionIn(Json);
      if StrToVersion(Version, Here) and (not Known or (ComparePackedVersion(Here, Best) > 0)) then
      begin
        Known := True;
        Best := Here;
        BridgeHave := Version;
      end;
    until not FindNext(Found);
  finally
    FindClose(Found);
  end;
  if not Any then
    BridgeSteps := StepsInstall
  else if not Known or not StrToVersion('{#BridgeVersion}', Ours) or (ComparePackedVersion(Best, Ours) < 0) then
    BridgeSteps := StepsUpdate;
  Log('Vortex Bridge steps: ' + IntToStr(BridgeSteps) + ', there: ' + BridgeHave + ', ours: {#BridgeVersion}');
end;

{ Explorer on the zip, in front (helper\tray\show.cpp: 10 in front, 12 open behind). Where it is, either way. }
procedure ShowBridge(Sender: TObject);
var
  App, Zip: String;
  Code: Integer;
begin
  App := ExpandConstant('{app}');
  Zip := App + '\plugins\vortex-bridge.zip';
#ifdef TestDataDir
  if ExpandConstant('{param:NOSHOW|0}') = '1' then
  begin
    Log('Show the Bridge: ' + Zip);
    BridgeFile.Visible := True;
    exit;
  end;
#endif
  { This window is in front: the program we start may put its own there. }
  AllowSetForegroundWindow($FFFFFFFF);
  if not Exec(App + '\ModRewind.exe', '--show-file "' + Zip + '"', App, SW_SHOWNORMAL, ewWaitUntilTerminated, Code) then
    Code := -1;
  Log('Show the Bridge answered ' + IntToStr(Code));
  if (Code <> 10) and (Code <> 12) then
    ShellExec('', ExpandConstant('{win}\explorer.exe'), '/select,"' + Zip + '"', '', SW_SHOWNORMAL, ewNoWait, Code);
  BridgeFile.Visible := True;
end;

{ The steps, word for word from Vortex Collection Tools (and web\public\index.html): the two methods side by side, so
  nothing scrolls. Built once the window has its size for this page. }
procedure BuildBridge;
var
  Surface: TWinControl;
  Show: TNewButton;
  Top, Width, Column, Right, A, B: Integer;
begin
  BridgeBuilt := True;
  Surface := BridgePage.Surface;
  Width := BridgePage.SurfaceWidth;
  Column := (Width - ScaleX(28)) div 2;
  Right := Column + ScaleX(28);
  if BridgeSteps = StepsInstall then
    Top := Flow(Surface, 'Vortex Bridge is a Vortex extension (not a mod) for tracking and undoing your mod changes.', 0, 0, Width, False, nil) + ScaleY(16)
  else
  begin
    Top := 0;
    if BridgeHave <> '' then
      Top := Flow(Surface, 'Vortex has v' + BridgeHave + '; ModRewind includes v{#BridgeVersion}.', 0, 0, Width, False, nil) + ScaleY(10);
    Top := Top + Flow(Surface, '*How to update.* Remove the old Vortex Bridge before you install the new one. If you add the new one on top, Vortex shows both until it restarts, and removing the older one then removes the new one too.', 0, Top, Width, False, nil) + ScaleY(10);
    Top := Top + Flow(Surface, 'vortex-bridge.zip is in the plugins folder inside your ModRewind folder.', 0, Top, Width, False, nil) + ScaleY(16);
  end;

  A := Top + Flow(Surface, '*Method 1: Through Vortex (Recommended)*', 0, Top, Column, False, nil) + ScaleY(6);
  B := Top + Flow(Surface, '*Method 2: Manual*', Right, Top, Column, False, nil) + ScaleY(6);
  if BridgeSteps = StepsInstall then
  begin
    A := Item(Surface, '1.', 'In Vortex, click *Home*, then *Extensions*.', 0, A, Column, False);
    A := Item(Surface, '2.', 'Drag vortex-bridge.zip onto the *Drop File(s)* box at the bottom of the page.', 0, A, Column, False);
    A := Item(Surface, '3.', 'Restart Vortex.', 0, A, Column, False);
    B := Item(Surface, '1.', 'Extract vortex-bridge.zip into its own folder.', Right, B, Column, False);
    B := Item(Surface, '2.', 'Copy the vortex-bridge folder into %APPDATA%\Vortex\plugins\ and overwrite the existing files.', Right, B, Column, False);
    B := Item(Surface, '3.', 'Restart Vortex.', Right, B, Column, False);
  end
  else
  begin
    A := Item(Surface, '1.', 'In Vortex, click *Home*, then *Extensions*.', 0, A, Column, False);
    A := Item(Surface, '2.', 'Find *Vortex Bridge* and click *Remove*.', 0, A, Column, False);
    A := Item(Surface, '3.', 'Restart Vortex to finish removing it.', 0, A, Column, False);
    A := Item(Surface, '4.', 'Click *Home*, then *Extensions* again.', 0, A, Column, False);
    A := Item(Surface, '5.', 'Drag vortex-bridge.zip onto the *Drop File(s)* box at the bottom of the page.', 0, A, Column, False);
    A := Item(Surface, '6.', 'Restart Vortex to finish installing it.', 0, A, Column, False);
    B := Item(Surface, '1.', 'If you added the old one through Vortex, remove it there first.', Right, B, Column, False);
    B := Item(Surface, '2.', 'Close Vortex.', Right, B, Column, False);
    B := Item(Surface, '3.', 'Extract vortex-bridge.zip into its own folder.', Right, B, Column, False);
    B := Item(Surface, '4.', 'Copy the vortex-bridge folder into %APPDATA%\Vortex\plugins\ and overwrite the existing files.', Right, B, Column, False);
    B := Item(Surface, '5.', 'Start Vortex.', Right, B, Column, False);
  end;
  if B > A then
    A := B;

  Show := TNewButton.Create(Surface);
  Show.Parent := Surface;
  Show.Caption := 'Show the Bridge';
  Show.SetBounds(0, A + ScaleY(14), ScaleX(130), CheckHeight(WizardForm) + ScaleY(8));
  Show.OnClick := @ShowBridge;
  { Its place is kept, so nothing moves when it appears. }
  BridgeFile := Words(Surface, '', 0, Show.Top + Show.Height + ScaleY(8));
  BridgeFile.ShowAccelChar := False;
  BridgeFile.AutoSize := False;
  BridgeFile.WordWrap := True;
  BridgeFile.SetBounds(0, BridgeFile.Top, Width, ScaleY(40));
  BridgeFile.Caption := 'The file is here: ' + ExpandConstant('{app}') + '\plugins\vortex-bridge.zip';
  Mute(BridgeFile);
  BridgeFile.Visible := False;
end;

{ This page needs more room than the others: the window grows for it, about its middle, and goes back after. }
procedure WidenForBridge(Wide: Boolean);
begin
  if Wide = BridgeWide then
    exit;
  BridgeWide := Wide;
  if Wide then
  begin
    OldLeft := WizardForm.Left;
    OldTop := WizardForm.Top;
    OldWidth := WizardForm.ClientWidth;
    OldHeight := WizardForm.ClientHeight;
    WizardForm.ClientWidth := ScaleX(740);
    WizardForm.ClientHeight := ScaleY(500);
    WizardForm.Left := OldLeft - (WizardForm.ClientWidth - OldWidth) div 2;
    WizardForm.Top := OldTop - (WizardForm.ClientHeight - OldHeight) div 2;
  end
  else
  begin
    WizardForm.ClientWidth := OldWidth;
    WizardForm.ClientHeight := OldHeight;
    WizardForm.Left := OldLeft;
    WizardForm.Top := OldTop;
  end;
end;

{ ---- the pages ---- }

{ ---- tick boxes: the box alone, its words beside it, so every screen has the same gap and the same left edge ---- }

{ How far the words start from the box's left edge. }
function TickIndent: Integer;
begin
  Result := ScaleX(24);
end;

{ The form is given: the uninstaller has no WizardForm. }
function TickAt(Surface, Form: TWinControl; Left, Top: Integer; const Name: String): TNewCheckBox;
begin
  Result := TNewCheckBox.Create(Surface);
  Result.Parent := Surface;
  Result.SetBounds(Left, Top, ScaleX(15), CheckHeight(Form));
  { The words are drawn beside it; the box keeps them too, for a screen reader, pushed past its edge by the spaces. }
  Result.Caption := '            ' + Name;
end;

procedure ToggleStartup(Sender: TObject);
begin
  ChkStartup.Checked := not ChkStartup.Checked;
end;

procedure ToggleDesktop(Sender: TObject);
begin
  ChkDesktop.Checked := not ChkDesktop.Checked;
end;

procedure ToggleDelete(Sender: TObject);
begin
  ChkDelete.Checked := not ChkDelete.Checked;
end;

{ What ModRewind is, for a new install. }
procedure CreateAboutPage;
var
  Surface: TWinControl;
  Top, Width: Integer;
begin
  AboutPage := CreateCustomPage(wpWelcome, 'Welcome to ModRewind', '');
  Surface := AboutPage.Surface;
  Width := AboutPage.SurfaceWidth;
  Top := Flow(Surface, '*Find the trouble. Get back to playing.*', 0, 0, Width, False, nil) + ScaleY(14);
  Top := Item(Surface, #$2022, '*Notices* crashes, freezes and stuck loading screens, with clues about which mods were involved.', ScaleX(4), Top, Width - ScaleX(4), False);
  Top := Item(Surface, #$2022, '*Remembers* your mod changes and undoes them, back to your last good run.', ScaleX(4), Top, Width - ScaleX(4), False);
  Flow(Surface, 'Mod Organizer 2: crashes and freezes are noticed. Mod names, change history and Undo need Vortex.', 0, Top + ScaleY(14), Width, True, nil);
end;

procedure CreateChoicesPage;
var
  Surface: TWinControl;
  Top, Width, Indent: Integer;
begin
  ChoicesPage := CreateCustomPage(FolderPage.ID, 'How should ModRewind run?', '');
  Surface := ChoicesPage.Surface;
  Width := ChoicesPage.SurfaceWidth;
  Indent := TickIndent;
  ChkStartup := TickAt(Surface, WizardForm, 0, 0, 'Start with Windows');
  Top := ScaleY(3) + Flow(Surface, '*Start with Windows*, as an icon by the clock', Indent, ScaleY(3), Width - Indent, False, @ToggleStartup) + ScaleY(6);
  Top := Top + Flow(Surface, 'So ModRewind can:', Indent, Top, Width - Indent, True, nil) + ScaleY(2);
  Top := Item(Surface, #$2022, '*Warn you* when the game freezes or a loading screen sticks.', Indent, Top, Width - Indent, True);
  Top := Item(Surface, #$2022, '*Pop up after a crash* with what happened.', Indent, Top, Width - Indent, True);
  Top := Item(Surface, #$2022, '*Note what else your PC was doing*—can''t be recovered later.', Indent, Top, Width - Indent, True);
  Top := Top + Flow(Surface, 'Turn it off any time from the icon.', Indent, Top, Width - Indent, True, nil) + ScaleY(8);
  ChkDesktop := TickAt(Surface, WizardForm, 0, Top, 'Add a desktop shortcut');
  Top := Top + ScaleY(3) + Flow(Surface, 'Add a desktop shortcut', Indent, Top + ScaleY(3), Width - Indent, False, @ToggleDesktop) + ScaleY(4);
  Flow(Surface, 'Opens in your browser.', Indent, Top, Width - Indent, True, nil);
end;

{ An update asks nothing: it says where it is going, and keeps the choices there are. }
procedure CreateUpdatePage;
var
  Surface: TWinControl;
  Top, Width: Integer;
begin
  UpdatePage := CreateCustomPage(ChoicesPage.ID, 'Update ModRewind', '');
  Surface := UpdatePage.Surface;
  Width := UpdatePage.SurfaceWidth;
  Top := Flow(Surface, 'Folder:', 0, 0, Width, False, nil) + ScaleY(6);
  Top := Top + Field(Surface, WizardDirValue, 0, Top, Width) + ScaleY(12);
  Flow(Surface, 'Your history is kept.', 0, Top, Width, True, nil);
end;

procedure FolderChanged(Sender: TObject);
begin
  KeptLine.Visible := HasHistory(RemoveBackslashUnlessRoot(Trim(FolderPage.Values[0])));
end;

{ Inno's own Browse adds \ModRewind to whatever is picked. A folder that already holds ModRewind is taken as it is. }
procedure BrowseClicked(Sender: TObject);
var
  Dir: String;
begin
  Dir := FolderPage.Values[0];
#ifdef TestDataDir
  if ExpandConstant('{param:BROWSEPICK|}') <> '' then
    Dir := ExpandConstant('{param:BROWSEPICK|}')
  else
#endif
  if not BrowseForFolder(SetupMessage(msgBrowseDialogLabel), Dir, True) then
    exit;
  Dir := RemoveBackslashUnlessRoot(Dir);
  if HoldsModRewind(Dir) then
    FolderPage.Values[0] := Dir
  else
    FolderPage.Values[0] := AddBackslash(Dir) + 'ModRewind';
end;

procedure InitializeWizard;
var
  Previous, Kept: String;
begin
  Previous := '';
  Upgrade := RegQueryStringValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#AppGuid}_is1',
                                 'InstallLocation', Previous);

  WizardForm.PageNameLabel.Font.Size := WizardForm.PageNameLabel.Font.Size + 3;
  WizardForm.PageNameLabel.AdjustHeight;
  { The logo clear of the corner. }
  with WizardForm.WizardSmallBitmapImage do
    SetBounds(Left - ScaleX(12), ScaleY(10), ScaleX(40), ScaleX(40));

  CreateAboutPage;
  FolderPage := CreateInputDirPage(AboutPage.ID, 'Where should ModRewind go?', '', 'Your history stays in this folder too.', True, 'ModRewind');
  FolderPage.Add('');
  FolderPage.Values[0] := WizardDirValue;
  { A new install starts with the folder a removed copy left its history in. }
  if not Upgrade and (ExpandConstant('{param:DIR|}') = '') and
     RegQueryStringValue(HKEY_CURRENT_USER, AppKey, 'KeptHistory', Kept) and HasHistory(Kept) then
    FolderPage.Values[0] := Kept;
  { Under the box, where nothing else is, so no other words move. }
  KeptLine := Words(FolderPage.Surface, 'Existing history found here.', 0,
                    FolderPage.Edits[0].Top + FolderPage.Edits[0].Height + ScaleY(12));
  FolderPage.Edits[0].OnChange := @FolderChanged;
  FolderPage.Buttons[0].OnClick := @BrowseClicked;
  FolderChanged(nil);
  CreateChoicesPage;
  CreateUpdatePage;

  if Upgrade then
    ClosingPage := CreateOutputMarqueeProgressPage('Updating ModRewind', '')
  else
    ClosingPage := CreateOutputMarqueeProgressPage('Installing ModRewind', '');

  { Inno's preparing page, when it has something to say: on the same left edge as the rest, with no icon beside it. }
  WizardForm.PreparingErrorBitmapImage.SetBounds(0, 0, 0, 0);
  WizardForm.PreparingLabel.Left := 0;
  WizardForm.PreparingLabel.Width := WizardForm.PreparingPage.Width;

  { Our own line in place of the technical one and the file names. }
  Step := Words(WizardForm.InstallingPage, '', WizardForm.StatusLabel.Left, WizardForm.StatusLabel.Top);
  WizardForm.StatusLabel.Visible := False;
  WizardForm.FilenameLabel.Visible := False;

  { After the files are in, so its button has a zip to show. A silent install never sees it. }
  if not WizardSilent then
    LookForBridge;
  if BridgeSteps = StepsInstall then
    BridgePage := CreateCustomPage(wpInstalling, 'Install Vortex Bridge', '')
  else
    BridgePage := CreateCustomPage(wpInstalling, 'Update Vortex Bridge', '');

  { Ticked for a new install only. An update keeps what the player has now, and shows no tick boxes. }
  if Upgrade then
  begin
    ChkStartup.Checked := StartupIsOurs(RemoveBackslashUnlessRoot(Previous));
    ChkDesktop.Checked := FileExists(DesktopShortcut);
  end
  else
  begin
    ChkStartup.Checked := True;
    ChkDesktop.Checked := False;
  end;
  if ExpandConstant('{param:STARTWITHWINDOWS|}') <> '' then
    ChkStartup.Checked := ExpandConstant('{param:STARTWITHWINDOWS|}') = '1';
  if ExpandConstant('{param:DESKTOPICON|}') <> '' then
    ChkDesktop.Checked := ExpandConstant('{param:DESKTOPICON|}') = '1';
end;

{ An update needs no introduction or questions, and goes where the program already is: a second folder would leave the
  first behind. }
function ShouldSkipPage(PageID: Integer): Boolean;
begin
  if PageID = BridgePage.ID then
    Result := (BridgeSteps = StepsNone) or WizardSilent
  else if Upgrade then
    Result := (PageID = AboutPage.ID) or (PageID = FolderPage.ID) or (PageID = ChoicesPage.ID)
  else
    Result := PageID = UpdatePage.ID;
end;

function ChosenFolder: String;
begin
  if Upgrade then
    Result := WizardDirValue
  else
    Result := RemoveBackslashUnlessRoot(Trim(FolderPage.Values[0]));
end;

{ A folder a cloud service copies while it is in use would damage the history. }
function IsSynced(const Dir: String): Boolean;
var
  Names: array of String;
  Path, Root: String;
  I: Integer;
begin
  Result := False;
  Names := ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'];
  for I := 0 to GetArrayLength(Names) - 1 do
  begin
    Root := GetEnv(Names[I]);
    if (Root <> '') and Inside(Dir, Root) then
      Result := True;
  end;
  Path := Lowercase(AddBackslash(Dir));
  if (Pos('\onedrive\', Path) > 0) or (Pos('\onedrive - ', Path) > 0) or (Pos('\dropbox\', Path) > 0) or
     (Pos('\google drive\', Path) > 0) or (Pos('\my drive\', Path) > 0) then
    Result := True;
end;

{ Can files be made there as the signed-in user? Folders made to find out are removed again. }
function CanWrite(const Dir: String): Boolean;
var
  Probe, Made: String;
begin
  Made := Dir;
  while (Length(ExtractFileDir(Made)) > 3) and not DirExists(ExtractFileDir(Made)) do
    Made := ExtractFileDir(Made);
  if DirExists(Made) then
    Made := '';
  Result := ForceDirectories(Dir);
  if Result then
  begin
    Probe := Dir + '\modrewind-write-check.tmp';
    Result := SaveStringToFile(Probe, 'x', False);
    if Result then
      DeleteFile(Probe);
  end;
  if Made <> '' then
  begin
    Probe := Dir;
    while Length(Probe) >= Length(Made) do
    begin
      if not RemoveDirectory(Probe) then
        break;
      Probe := ExtractFileDir(Probe);
    end;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Dir: String;
begin
  Result := True;
  if CurPageID = FolderPage.ID then
  begin
    Dir := ChosenFolder;
    if Length(Dir) < 4 then
    begin
      SuppressibleMsgBox('Please choose a folder, not a whole drive.', mbError, MB_OK, IDOK);
      Result := False;
    end
    else if Inside(Dir, OldDataFolder) or Inside(OldDataFolder, Dir) then
    begin
      SuppressibleMsgBox('ModRewind keeps your history in that folder. Please choose another one.', mbError, MB_OK, IDOK);
      Result := False;
    end
    else if IsSynced(Dir) then
    begin
      SuppressibleMsgBox('That folder is copied to the cloud, which can damage your history.', mbError, MB_OK, IDOK);
      Result := False;
    end
    else if not CanWrite(Dir) then
    begin
      SuppressibleMsgBox('ModRewind can''t write to that folder.', mbError, MB_OK, IDOK);
      Result := False;
    end
    else
      WizardForm.DirEdit.Text := Dir;
  end
  else if (CurPageID = ChoicesPage.ID) or (CurPageID = UpdatePage.ID) then
    Result := MayStopWatching(TrayRunning);
end;

{ The last screen: no picture down the side, our words, then Open ModRewind now. }
procedure BuildFinished;
var
  Surface: TWinControl;
  Title: TNewStaticText;
  Left, Top, Width: Integer;
begin
  FinishBuilt := True;
  Surface := WizardForm.FinishedPage;
  Left := ScaleX(22);
  Width := WizardForm.FinishedPage.Width - 2 * Left;
  WizardForm.WizardBitmapImage2.Visible := False;
  WizardForm.FinishedLabel.Visible := False;
  ExtractTemporaryFile('logo.png');
  LogoOn(Surface, ExpandConstant('{tmp}\logo.png'), Left + Width - ScaleX(40), ScaleY(14));

  Title := WizardForm.FinishedHeadingLabel;
  Title.SetBounds(Left, ScaleY(20), Width - ScaleX(48), Title.Height);
  if Upgrade then
    Title.Caption := 'ModRewind is updated'
  else
    Title.Caption := 'ModRewind is installed';
  Title.AdjustHeight;
  Top := Title.Top + Title.Height + ScaleY(24);

  if not Upgrade then
  begin
    Top := Top + Flow(Surface, 'Next:', Left, Top, Width, False, nil) + ScaleY(8);
    Top := Item(Surface, '1.', 'In ModRewind, click *Show the plugin* and install the game mod in your mod manager. *Without it, ModRewind can''t see your game.*', Left, Top, Width, False);
    Top := Item(Surface, '2.', 'Play Skyrim once.', Left, Top, Width, False) + ScaleY(10);
  end
  else if ModChanged then
    Top := Top + Flow(Surface, '*The game mod changed too.* In ModRewind, click *Show the plugin* and install it again in your mod manager.', Left, Top, Width, False, nil) + ScaleY(16);

  { The list draws its box this far in, and as far again before the words. }
  WizardForm.RunList.Offset := ScaleX(13);
  WizardForm.RunList.SetBounds(Left - WizardForm.RunList.Offset + ScaleX(2), Top, Width, WizardForm.RunList.Height);
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  WidenForBridge(CurPageID = BridgePage.ID);
  if CurPageID = BridgePage.ID then
  begin
    if not BridgeBuilt then
      BuildBridge;
    WizardForm.NextButton.Caption := SetupMessage(msgButtonNext);
    WizardForm.ActiveControl := WizardForm.NextButton;
  end
  else if CurPageID = ChoicesPage.ID then
    WizardForm.NextButton.Caption := SetupMessage(msgButtonInstall)
  else if CurPageID = UpdatePage.ID then
    WizardForm.NextButton.Caption := '&Update'
#ifdef TestDataDir
  else if (CurPageID = FolderPage.ID) and (ExpandConstant('{param:BROWSEPICK|}') <> '') then
    BrowseClicked(nil)
#endif
  { wpPreparing is Inno's own: it shows while PrepareToInstall looks around, and carries what it answers. }
  else if (CurPageID = wpPreparing) or (CurPageID = wpInstalling) then
  begin
    if Upgrade then
      WizardForm.PageNameLabel.Caption := 'Updating ModRewind'
    else
      WizardForm.PageNameLabel.Caption := 'Installing ModRewind';
    WizardForm.PageDescriptionLabel.Caption := '';
  end
  else if (CurPageID = wpFinished) and not FinishBuilt then
    BuildFinished;
  { No way back to the Bridge page: the install is over. }
  if CurPageID = wpFinished then
    WizardForm.BackButton.Visible := False;
  { Opened with the keyboard on the button, never on a tick box, which would show its dotted box. Tab still reaches them. }
  if (CurPageID = ChoicesPage.ID) or (CurPageID = wpFinished) then
    WizardForm.ActiveControl := WizardForm.NextButton;
end;

{ Is this installer's game mod already there? A copy from before plugins\ kept it elsewhere. }
function CarriedGameMod(const App: String): Boolean;
begin
  if DirExists(App + '\plugins') then
    Result := FileExists(App + '\plugins\{#GamePluginZip}')
  else
    Result := FileExists(App + '\github-releases\game-plugin\{#GamePluginZip}');
end;

{ Every running copy has to go, from any folder: while one runs, the installed one can't. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  App: String;
begin
  Result := '';
  { Asked now, while the old copy's files are still there: did it carry this same game mod? }
  ModChanged := not CarriedGameMod(ExpandConstant('{app}'));
  Log('Game mod changed: ' + IntToStr(Ord(ModChanged)));
  WasRunning := TrayRunning;
  RunningProgram := ProgramOf(AnyTray);
  App := ExpandConstant('{app}');
  FoundHistory := not Upgrade and HasHistory(App);
  { Painted before anything that can take a while. }
  WizardForm.Update;
  Hold;
  { The closing page stays up until every wait and look is over, so the bare page never shows through. }
  ClosingShown := WasRunning or AnyInUse(App);
  if ClosingShown then
  begin
    ClosingPage.SetText('Closing ModRewind…', '');
    ClosingPage.Show;
  end;
  try
    if WasRunning then
    begin
      Breathe;
      Hold;
      QuitTray('');
    end;
    if TrayRunning or not ProgramsStopped(App) then
      Result := 'ModRewind is still running. Quit it from its icon by the clock, then run this setup again.'
    else if ServerAnswers then
      Result := 'ModRewind is still running in its own window. Close that window, then run this setup again.';
  finally
    if ClosingShown then
    begin
      ClosingShown := False;
      ClosingPage.Hide;
    end;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  App: String;
begin
  App := ExpandConstant('{app}');
  if CurStep = ssInstall then
    Say('Copying files…');
  if CurStep = ssPostInstall then
  begin
    if ChkStartup.Checked then
      RegWriteStringValue(HKEY_CURRENT_USER, RunKey, RunValue, '"' + App + '\ModRewind.exe" --quiet')
    else if StartupIsOurs(App) then
      RegDeleteValue(HKEY_CURRENT_USER, RunKey, RunValue);
    if Upgrade and not ChkDesktop.Checked then
      DeleteFile(DesktopShortcut);
    { A history carried on with: the game mod is pointed at it now, not only once ModRewind has been opened. }
    if FoundHistory and ForceDirectories(App + '\data\runs') then
      RegWriteStringValue(HKEY_CURRENT_USER, AppKey, 'DiaryFolder', App + '\data\runs');
  end;
  { The Apps list's Uninstall shows our one page and no second question. }
  if CurStep = ssDone then
    RegWriteStringValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#AppGuid}_is1',
                        'UninstallString', '"' + ExpandConstant('{uninstallexe}') + '" /SILENT /PAGE=1');
end;

{ A copy was running before: the installed one runs now, quietly. If nothing got installed, the one that was closed
  runs again. A second start beside one already open does nothing. }
procedure DeinitializeSetup;
var
  Exe: String;
  Code: Integer;
begin
  if not WasRunning then
    exit;
  Exe := ExpandConstant('{app}') + '\ModRewind.exe';
  if not FileExists(Exe) then
    Exe := RunningProgram;
  if FileExists(Exe) then
    Exec(Exe, '--quiet', ExtractFileDir(Exe), SW_SHOWNORMAL, ewNoWait, Code);
end;

{ ---- uninstall: ask, say what is happening, say it is done. The program, its shortcuts and its startup entry; the data
  only when ticked. ---- }

function Dialog(Height: Integer): TSetupForm;
begin
  Result := CreateCustomForm(ScaleX(460), Height, True, False);
  Result.Caption := 'Uninstall {#AppName}';
end;

function Heading(Form: TSetupForm; const Text: String): Integer;
var
  Title: TNewStaticText;
begin
  Title := Words(Form, Text, ScaleX(22), ScaleY(20));
  Title.Font.Style := [fsBold];
  Title.Font.Size := Title.Font.Size + 3;
  LogoOn(Form, ExpandConstant('{tmp}\logo.png'), Form.ClientWidth - ScaleX(62), ScaleY(14));
  Result := Title.Top + Title.Height + ScaleY(22);
end;

function Button(Form: TSetupForm; const Text: String; Right, Top, Answer: Integer): TNewButton;
begin
  Result := TNewButton.Create(Form);
  Result.Parent := Form;
  Result.Caption := Text;
  Result.ModalResult := Answer;
  Result.SetBounds(Right - ScaleX(100), Top, ScaleX(100), CheckHeight(Form) + ScaleY(8));
end;

function AskToRemove: Boolean;
var
  Form: TSetupForm;
  Remove, Cancel: TNewButton;
  Top, Left, Width: Integer;
begin
  Form := Dialog(ScaleY(260));
  Left := ScaleX(22);
  Width := Form.ClientWidth - 2 * Left;
  Top := Heading(Form, 'Remove ModRewind?');
  ChkDelete := TickAt(Form, Form, Left, Top, 'Also delete my history');
  Top := Top + ScaleY(3) + Flow(Form, 'Also delete my history', Left + TickIndent, Top + ScaleY(3), Width - TickIndent, False, @ToggleDelete) + ScaleY(4);
  Top := Top + Flow(Form, 'This can''t be undone.', Left + TickIndent, Top, Width - TickIndent, True, nil) + ScaleY(12);
  Top := Top + Flow(Form, 'Your mods and saves are not touched.', Left, Top, Width, True, nil) + ScaleY(22);
  Cancel := Button(Form, 'Cancel', Form.ClientWidth - Left, Top, mrCancel);
  Cancel.Cancel := True;
  Remove := Button(Form, 'Remove', Cancel.Left - ScaleX(8), Top, mrOk);
  Remove.Default := True;
  Form.ClientHeight := Top + Cancel.Height + ScaleY(16);
  { So Enter, straight away, cancels: the focused button is the one Enter presses. }
  Form.ActiveControl := Cancel;
  Result := Form.ShowModal = mrOk;
  DeleteData := Result and ChkDelete.Checked;
  Form.Free;
end;

{ Up while the running copy is asked to quit, before Windows' progress window opens. }
procedure CloseForRemoval(const App: String);
var
  Form: TSetupForm;
  Bar: TNewProgressBar;
  Top, Left, Width: Integer;
begin
  Form := Dialog(ScaleY(150));
  Left := ScaleX(22);
  Width := Form.ClientWidth - 2 * Left;
  Top := Heading(Form, 'Removing ModRewind');
  Top := Top + Flow(Form, 'Closing ModRewind…', Left, Top, Width, False, nil) + ScaleY(8);
  Bar := TNewProgressBar.Create(Form);
  Bar.Parent := Form;
  Bar.SetBounds(Left, Top, Width, ScaleY(14));
  Bar.Style := npbstMarquee;
  Form.ClientHeight := Top + Bar.Height + ScaleY(28);
  Form.Show;
  Breathe;
  Hold;
  QuitTray(App);
  Form.Free;
end;

procedure Removed;
var
  Form: TSetupForm;
  Ok: TNewButton;
  Top, Left, Width: Integer;
begin
  Form := Dialog(ScaleY(260));
  Left := ScaleX(22);
  Width := Form.ClientWidth - 2 * Left;
  Top := Heading(Form, 'ModRewind is removed');
  { Said only as it is: deleted when that was asked for and the folder has gone, kept when it is there and was not. }
  if DeleteData and not DirExists(DataFolder) then
    Top := Top + Flow(Form, 'Your history was deleted.', Left, Top, Width, False, nil) + ScaleY(14)
  else if not DeleteData and DirExists(DataFolder) then
  begin
    Top := Top + Flow(Form, 'Your history is kept in:', Left, Top, Width, False, nil) + ScaleY(6);
    Top := Top + Field(Form, DataFolder, Left, Top, Width) + ScaleY(14);
  end;
  Top := Top + Flow(Form, 'If you installed the game mod, remove it in your mod manager.', Left, Top, Width, False, nil) + ScaleY(22);
  Ok := Button(Form, 'OK', Form.ClientWidth - Left, Top, mrOk);
  Ok.Default := True;
  Ok.Cancel := True;
  Form.ClientHeight := Top + Ok.Height + ScaleY(16);
  Form.ShowModal;
  Form.Free;
end;

{ Opened from the Apps list (or run by hand): our screens. A test's silent run shows none. }
function WithScreens: Boolean;
begin
  Result := not UninstallSilent or (ExpandConstant('{param:PAGE|0}') = '1');
end;

procedure InitializeUninstallProgressForm;
begin
  UninstallProgressForm.PageNameLabel.Font.Size := UninstallProgressForm.PageNameLabel.Font.Size + 3;
  UninstallProgressForm.PageNameLabel.AdjustHeight;
  UninstallProgressForm.PageDescriptionLabel.Caption := '';
  with UninstallProgressForm.WizardSmallBitmapImage do
    SetBounds(UninstallProgressForm.MainPanel.Width - ScaleX(52), ScaleY(10), ScaleX(40), ScaleX(40));
end;

function InitializeUninstall: Boolean;
var
  App: String;
begin
  Result := True;
  App := ExpandConstant('{app}');
  DeleteData := False;
  { Kept aside for the last screen: by then the program's own copy is gone. }
  FileCopy(App + '\web\public\icons\modrewind-192.png', ExpandConstant('{tmp}\logo.png'), False);
  if not WithScreens then
    DeleteData := ExpandConstant('{param:DELETEDATA|0}') = '1'
  else
    Result := AskToRemove;
  if Result then
    Result := MayStopWatching(OurTray(App) <> 0);
  if not Result then
    exit;
  { Removing closes only the installed copy: one run from another folder is left alone. }
  ClosedForRemoval := OurTray(App) <> 0;
  if ClosedForRemoval then
  begin
    if WithScreens then
      CloseForRemoval(App)
    else
      QuitTray(App);
  end;
  if not ProgramsStopped(App) then
  begin
    SuppressibleMsgBox('ModRewind is still running. Quit it from its icon by the clock, then remove it again.', mbError, MB_OK, IDOK);
    Result := False;
  end;
end;

{ The whole data folder and nothing outside it. A link is removed as a link, never followed: DelTree does not enter
  one inside the folder, and a folder that is itself a link only loses the link. }
procedure RemoveData;
var
  Dir: String;
  Attributes: DWORD;
begin
  Dir := DataFolder;
  if not DirExists(Dir) then
    exit;
  Attributes := GetFileAttributes(Dir);
  if (Attributes and $400) <> 0 then          { FILE_ATTRIBUTE_REPARSE_POINT }
    RemoveDirectory(Dir)
  else
    DelTree(Dir, True, True, True);
  if DirExists(Dir) then
    SuppressibleMsgBox('Some of your history couldn''t be deleted. It is in ' + Dir, mbInformation, MB_OK, IDOK);
end;

{ The value the game plugin reads, when it points into the copy being removed. }
procedure RemovePointer(const App: String);
var
  Value: String;
begin
  if RegQueryStringValue(HKEY_CURRENT_USER, AppKey, 'DiaryFolder', Value) and Inside(Value, App) then
  begin
    RegDeleteValue(HKEY_CURRENT_USER, AppKey, 'DiaryFolder');
    RegDeleteKeyIfEmpty(HKEY_CURRENT_USER, AppKey);
  end;
end;

{ After a removal: a history still there is remembered for the next install; one that was deleted is forgotten. }
procedure RememberHistory(const App: String);
var
  Value: String;
begin
  if HasHistory(App) then
    RegWriteStringValue(HKEY_CURRENT_USER, AppKey, 'KeptHistory', App)
  else if RegQueryStringValue(HKEY_CURRENT_USER, AppKey, 'KeptHistory', Value) and (CompareText(Value, App) = 0) then
  begin
    RegDeleteValue(HKEY_CURRENT_USER, AppKey, 'KeptHistory');
    RegDeleteKeyIfEmpty(HKEY_CURRENT_USER, AppKey);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  App: String;
begin
  App := ExpandConstant('{app}');
  if CurUninstallStep = usUninstall then
  begin
    Hold;
    if StartupIsOurs(App) then
      RegDeleteValue(HKEY_CURRENT_USER, RunKey, RunValue);
    RemovePointer(App);
  end
  else if CurUninstallStep = usPostUninstall then
  begin
    if DeleteData then
    begin
      RemoveData;
      RemoveDir(App);                      { empty now: the uninstaller left it for the data }
    end;
    RememberHistory(App);
    { Windows' progress window has closed by now. Run by hand, not from the Apps list, Windows' own "was removed"
      message ends it. }
    if UninstallSilent and WithScreens then
      Removed;
  end;
end;

{ Closed for a removal that did not happen: running again, quietly. }
procedure DeinitializeUninstall;
var
  Code: Integer;
begin
  if ClosedForRemoval and FileExists(ExpandConstant('{app}') + '\ModRewind.exe') then
    Exec(ExpandConstant('{app}') + '\ModRewind.exe', '--quiet', ExpandConstant('{app}'), SW_SHOWNORMAL, ewNoWait, Code);
end;
