@echo off
set "NODE=C:\Users\knext\tools\node\node.exe"
if not exist "%NODE%" set "NODE=node"
cd /d "C:\Users\knext\projects\otklik"
"%NODE%" -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
if %errorlevel%==0 goto open
start "Отклик" /min "%NODE%" "%~dp0server.js"
set /a n=0
:wait
set /a n+=1
ping 127.0.0.1 -n 2 >nul
"%NODE%" -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
if %errorlevel%==0 goto open
if %n% lss 60 goto wait
:open
start "" http://127.0.0.1:8787/
