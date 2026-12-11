@echo off
cd /d "%~dp0"
title Agente de escaner - ArchivoSS
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js no esta instalado. Instalando con winget...
    winget install -e --id OpenJS.NodeJS.LTS --silent
    echo Listo. Cierra esta ventana y vuelve a abrir iniciar_escaner.bat
    pause
    exit /b 0
)
echo Deja esta ventana abierta. La pagina de ArchivoSS detecta el escaner sola.
node escaner-agente.js
pause
