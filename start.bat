@echo off
setlocal
rem pushd, not cd: it also works when ModRewind sits in a network folder.
pushd "%~dp0"
if errorlevel 1 goto no_folder
rem Which Node.js runs ModRewind: one bundled in this folder (runtime\node.exe) first, a Node.js installed on the PC
rem second, and the "needs Node.js" message only when neither exists. (ModPacer's start.bat, ported.)
set "NODE_EXE=%~dp0runtime\node.exe"
set "NODE_IS_BUNDLED=1"
set "VIA="
if exist "%NODE_EXE%" goto have_node
set "NODE_IS_BUNDLED="
where node >nul 2>nul
if errorlevel 1 goto no_node
set "NODE_EXE=node"
rem An installed "node" can itself be a script, which needs call to come back here.
set "VIA=call"
:have_node
rem The oldest Node.js ModRewind runs on: package.json "engines".
%VIA% "%NODE_EXE%" -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=5)?0:1)"
if errorlevel 1 goto old_node
rem Looks for the package itself: a failed install can leave an empty node_modules behind.
if exist node_modules\express\package.json goto have_parts
if defined NODE_IS_BUNDLED goto incomplete
echo Installing what ModRewind needs, one time only...
call npm install --omit=dev
if errorlevel 1 goto install_failed
:have_parts
rem With the tray program built (npm run build:helper), ModRewind lives in the tray and this window closes.
if not exist "%~dp0helper\bin\ModRewind.exe" goto run_server
start "" "%~dp0helper\bin\ModRewind.exe"
popd
exit /b 0
:run_server
rem server.js opens the browser once it is listening, or opens the copy that is already running.
%VIA% "%NODE_EXE%" server.js
set "CODE=%errorlevel%"
if not "%CODE%"=="0" pause
popd
exit /b %CODE%

:no_folder
echo.
echo ModRewind couldn't open its own folder. Copy it to a folder on this PC, then double-click start.bat again.
echo.
pause
exit /b 1
:no_node
echo.
echo ModRewind needs Node.js, and it isn't installed on this PC yet.
echo Get the LTS version from https://nodejs.org, install it, then double-click start.bat again.
goto stop
:old_node
echo.
echo ModRewind needs Node.js 22.5 or newer, and the one on this PC is older.
echo Get the LTS version from https://nodejs.org, install it, then double-click start.bat again.
goto stop
:incomplete
echo This copy is missing its node_modules folder. Download ModRewind again and unzip all of it.
goto stop
:install_failed
echo.
echo ModRewind couldn't install what it needs. Check your internet connection, then double-click start.bat again.
:stop
echo.
pause
popd
exit /b 1
