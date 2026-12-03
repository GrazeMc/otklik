@echo off
set "NODE=C:\Users\knext\tools\node\node.exe"
if not exist "%NODE%" set "NODE=node"
cd /d "C:\Users\knext\projects\otklik"
:loop
"%NODE%" -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
if %errorlevel%==0 (
  ping 127.0.0.1 -n 6 >nul
  goto loop
)
"%NODE%" server.js
ping 127.0.0.1 -n 4 >nul
goto loop
