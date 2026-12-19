@echo off
setlocal
cd /d "%~dp0"

title Re-Reader Static Web Server
set "PORT=8000"
set "URL=http://127.0.0.1:%PORT%"
set "PY_EXE="
set "PY_ARGS="

if exist ".venv\Scripts\python.exe" (
    set "PY_EXE=%~dp0.venv\Scripts\python.exe"
)

if not defined PY_EXE (
    for %%V in (Python314 Python313 Python312 Python311) do (
        if not defined PY_EXE if exist "%LOCALAPPDATA%\Programs\Python\%%V\python.exe" (
            set "PY_EXE=%LOCALAPPDATA%\Programs\Python\%%V\python.exe"
        )
    )
)

if not defined PY_EXE (
    py -3 -c "import sys" >nul 2>nul
    if not errorlevel 1 (
        set "PY_EXE=py"
        set "PY_ARGS=-3"
    )
)

if not defined PY_EXE (
    python -c "import sys" >nul 2>nul
    if not errorlevel 1 (
        set "PY_EXE=python"
    )
)

if not defined PY_EXE (
    echo [ERROR] Python 3 was not found. Install Python 3.11+ and retry.
    pause
    exit /b 1
)

echo Using Python: "%PY_EXE%" %PY_ARGS%
echo Starting static Re-Reader at %URL% ...
echo Press Ctrl+C or close this window to stop the server.

start "" /b cmd /c "timeout /t 2 /nobreak >nul & start %URL%"

"%PY_EXE%" %PY_ARGS% -c "import mimetypes, http.server; mimetypes.add_type('application/javascript', '.mjs'); http.server.ThreadingHTTPServer(('127.0.0.1', %PORT%), http.server.SimpleHTTPRequestHandler).serve_forever()"
if errorlevel 1 (
    echo [ERROR] Server stopped with an error.
    pause
    exit /b 1
)
