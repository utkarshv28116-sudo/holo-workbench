@echo off
setlocal
cd /d "%~dp0"
if not exist "dist\index.html" (
  echo Building Holo Workbench for first launch...
  call npm run build
  if errorlevel 1 (
    echo Build failed.
    pause
    exit /b 1
  )
)
start "" /B ".\node_modules\.bin\electron.cmd" .
endlocal
