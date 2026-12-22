@echo off
setlocal
cd /d "%~dp0"
echo NeuralChrome setup
echo.
if /i "%~1"=="--no-browser" (
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
) else if /i "%~1"=="--setup-sdk" (
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -SetupRuntime -LaunchChrome
) else (
    powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -LaunchChrome
)
if errorlevel 1 (
    echo.
    echo Setup failed. Review the error above.
    pause
    exit /b 1
)
echo.
echo Setup complete. Keep this folder in place while using NeuralChrome.
if /i not "%~1"=="--no-browser" pause
exit /b 0
