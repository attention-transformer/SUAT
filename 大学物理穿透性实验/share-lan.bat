@echo off
REM LensLab - LAN mode: other phones / PCs on the same Wi-Fi can open the printed URL.
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo [!] .venv not found. Run run.bat once or create the virtualenv first.
  pause
  exit /b 1
)
echo ============================================================
echo  LensLab - same Wi-Fi sharing
echo  Keep this window open. Press Ctrl+C to stop.
echo ============================================================
".venv\Scripts\python.exe" -m lenslab.server --share --port 8765
pause
