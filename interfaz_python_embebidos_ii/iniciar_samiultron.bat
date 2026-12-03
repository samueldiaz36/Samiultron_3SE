@echo off
cd /d "%~dp0"
echo Iniciando Samiultron 3SE...
start "" "http://localhost:8000/#voz"
py server.py
pause
