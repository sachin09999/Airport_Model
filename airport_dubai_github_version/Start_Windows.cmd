@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not exist ".venv\Scripts\python.exe" (
    python -m venv .venv || exit /b 1
)
set "PY=.venv\Scripts\python.exe"
"%PY%" deploy.py check || exit /b 1
"%PY%" -c "import importlib.metadata as m; assert m.version('paho-mqtt') == '2.1.0'" >nul 2>&1
if errorlevel 1 (
    "%PY%" -m pip install -r requirements.txt || exit /b 1
)
"%PY%" server.py
exit /b %errorlevel%
