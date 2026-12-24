@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
node "%~dp0harness\apps\cli\lib\bin.js" %*
exit /b %errorlevel%
