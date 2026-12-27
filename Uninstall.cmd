@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
set "entry=%~dp0setup.mjs"
if not exist "%entry%" (
  echo Extract the complete archive, then open Uninstall.cmd from the extracted folder.
  if not "%~1"=="--batch" pause
  exit /b 1
)
set "nodebin=%ProgramFiles%\nodejs\node.exe"
if not exist "%nodebin%" set "nodebin=node.exe"
"%nodebin%" "%entry%" uninstall
set "result=%errorlevel%"
if not "%~1"=="--batch" pause
exit /b %result%
