@echo off
REM LensLab - public sharing over the internet via a free Cloudflare quick tunnel.
REM Downloads cloudflared on first use (~55 MB), opens a temporary https URL.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\public.ps1"
pause
