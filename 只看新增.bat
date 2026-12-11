@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if not exist "out" mkdir "out"

set TARGET=%~1
if "%TARGET%"=="" (
  echo.
  echo   Drop a file or folder onto this bat file.
  echo   Only NEW issues will be reported.
  set /p TARGET=  Path: 
)

if "%TARGET%"=="" exit /b 1
set TARGET=%TARGET:"=%

if not exist "baseline.json" (
  echo.
  echo   baseline.json not found. Run the full scan bat first.
  pause
  exit /b 1
)

echo.
node "%~dp0bin\shipcheck.mjs" "%TARGET%" --baseline "%~dp0baseline.json" --max 20
set CODE=%ERRORLEVEL%

node "%~dp0bin\shipcheck.mjs" "%TARGET%" --baseline "%~dp0baseline.json" --json --out "%~dp0out\report-new.json" >nul 2>&1

echo.
echo   ---------------------------------------------
if %CODE%==1 echo   [BLOCK] new blocker found
if %CODE%==2 echo   [FAIL]  scan failed
if %CODE%==64 echo   [SETUP] baseline problem - see message above, then rebuild it
if %CODE%==0 echo   [OK]    no NEW blocker
echo   JSON: out\report-new.json
echo   ---------------------------------------------
echo.
pause
