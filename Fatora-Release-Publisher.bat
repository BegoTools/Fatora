@echo off
setlocal
cd /d "%~dp0"

set "SCRIPT=%~dp0scripts\fatora_release_publisher.py"
if not exist "%SCRIPT%" (
  echo [ERROR] Script not found: "%SCRIPT%"
  pause
  exit /b 1
)

where pythonw.exe >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" pythonw.exe "%SCRIPT%"
  exit /b 0
)

where pyw.exe >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" pyw.exe "%SCRIPT%"
  exit /b 0
)

where python.exe >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" python.exe "%SCRIPT%"
  exit /b 0
)

echo [ERROR] Python 3 was not found on PATH.
pause
exit /b 1
