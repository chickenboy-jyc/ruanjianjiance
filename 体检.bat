@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if not exist "out" mkdir "out"

set TARGET=%~1
if "%TARGET%"=="" (
  echo.
  echo   Drop a file or folder onto this bat file.
  echo   Or type a path here:
  set /p TARGET=  Path: 
)

if "%TARGET%"=="" exit /b 1
set TARGET=%TARGET:"=%

echo.
node "%~dp0bin\shipcheck.mjs" "%TARGET%" --max 20
set CODE=%ERRORLEVEL%

node "%~dp0bin\shipcheck.mjs" "%TARGET%" --json --out "%~dp0out\report.json" >nul 2>&1

echo.
echo   ---------------------------------------------
if %CODE%==1 echo   [BLOCK] fix before ship
if %CODE%==2 echo   [FAIL]  scan failed
if %CODE%==64 echo   [SETUP] bad path or arguments - see message above
if %CODE%==0 echo   [OK]    no blocker
echo   JSON: out\report.json
echo   ---------------------------------------------
echo.
pause
