@echo off
setlocal
pushd "%~dp0" || exit /b 1
set PORT=8765
set URL=http://127.0.0.1:%PORT%/

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing '%URL%' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if not errorlevel 1 (
  start "" "%URL%"
  popd
  exit /b 0
)

set PY=
where py >nul 2>&1 && set PY=py
if not defined PY where python >nul 2>&1 && set PY=python
if not defined PY where python3 >nul 2>&1 && set PY=python3

if not defined PY (
  echo Python was not found. Opening index.html directly.
  start "" "%~dp0index.html"
  popd
  exit /b 0
)

start "weld-annot" %PY% -m http.server %PORT% --bind 127.0.0.1
ping -n 2 127.0.0.1 >nul
start "" "%URL%"
popd
exit /b 0
