@echo off
setlocal
cd /d "%~dp0"

title Re-Reader Voice Server
set "PORT=8000"
set "URL=http://127.0.0.1:%PORT%"
set "PY_EXE="
set "PY_ARGS="

REM 1. Prefer local virtual environment if present
if exist ".venv\Scripts\python.exe" (
    set "PY_EXE=%~dp0.venv\Scripts\python.exe"
)

REM 2. Check standard user Python installs (3.14 down to 3.11)
if not defined PY_EXE (
    for %%V in (Python314 Python313 Python312 Python311) do (
        if not defined PY_EXE if exist "%LOCALAPPDATA%\Programs\Python\%%V\python.exe" (
            set "PY_EXE=%LOCALAPPDATA%\Programs\Python\%%V\python.exe"
        )
    )
)

REM 3. Fallback to py launcher
if not defined PY_EXE (
    py -3 -c "import sys" >nul 2>nul
    if not errorlevel 1 (
        set "PY_EXE=py"
        set "PY_ARGS=-3"
    )
)

REM 4. Fallback to python on PATH (skips Windows Store alias if non-functional)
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

REM Ensure required packages are available
"%PY_EXE%" %PY_ARGS% -c "import fastapi, uvicorn, pypdf, docx, bs4, multipart" >nul 2>nul
if errorlevel 1 (
    echo Installing missing dependencies from requirements.txt...
    "%PY_EXE%" %PY_ARGS% -m pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Failed to install dependencies.
        pause
        exit /b 1
    )
)

echo Starting Re-Reader at %URL% ...
echo Press Ctrl+C or close this window to stop the server.

REM Open default browser after 2 seconds
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start %URL%"

"%PY_EXE%" %PY_ARGS% -m uvicorn app:app --host 127.0.0.1 --port %PORT%
if errorlevel 1 (
    echo [ERROR] Server stopped with an error.
    pause
    exit /b 1
)
