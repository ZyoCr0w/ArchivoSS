@echo off
cd /d "%~dp0"
where node >nul 2>&1 || (echo Primero abre iniciar_escaner.bat para instalar Node.js & pause & exit /b 1)
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\AgenteEscanerArchivoSS.vbs"
> "%VBS%" echo CreateObject("WScript.Shell").Run "cmd /c cd /d ""%~dp0"" && node escaner-agente.js", 0, False
start "" wscript "%VBS%"
echo Listo: el agente de escaner arrancara oculto cada vez que inicies Windows.
echo Para quitarlo borra: %VBS%
pause
