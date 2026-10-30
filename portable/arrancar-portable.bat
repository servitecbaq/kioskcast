@echo off
rem KioskCast hub portable. No necesita Node instalado: usa el node.exe de al lado.
cd /d "%~dp0hub"

if not exist "%~dp0node.exe" goto nonode
if not exist server.js goto nohub

echo ===============================================
echo  KioskCast - hub portable
echo  Cierra esta ventana o pulsa Ctrl+C para pararlo.
echo  Si no cambias nada, los videos salen de "%~dp0media"
echo ===============================================
echo.
"%~dp0node.exe" server.js
echo.
echo El hub paro. Si el puerto estaba ocupado, cierra el otro KioskCast y vuelve a probar.
pause
exit /b

:nonode
echo Falta node.exe al lado de este .bat. Copia la carpeta portable entera.
pause
exit /b

:nohub
echo Falta la carpeta hub con server.js. Copia la carpeta portable entera.
pause
exit /b
