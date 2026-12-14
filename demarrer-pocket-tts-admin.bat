@echo off
cd /d "%~dp0"
where.exe pocket-tts >nul 2>&1
if errorlevel 1 (
    echo Pocket TTS n'est pas installe ou n'est pas dans le PATH.
    echo Installe-le une fois avec : pip install pocket-tts
    pause
    exit /b 1
)
start "Pocket TTS - voix Estelle" cmd /k "pocket-tts serve --language french --default-voice estelle"
timeout /t 5 /nobreak >nul
node pocket-tts-admin.js
pause
