@echo off
REM LensLab launcher: start the local web app at http://127.0.0.1:8765
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo [!] .venv not found. Create it with: python -m venv .venv
  echo     then: .venv\Scripts\python -m pip install -i https://mirrors.aliyun.com/pypi/simple/ opencv-python-headless numpy
  pause
  exit /b 1
)
start "" http://127.0.0.1:8765
".venv\Scripts\python.exe" lenslab\server.py %*
pause
