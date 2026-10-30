@echo off
rem Arranca el hub de KioskCast desde la carpeta del proyecto. Cambia KIOSKCAST_MEDIA por la carpeta
rem con tus fotos y videos; si no la cambias, el hub usa la que elegiste la ultima vez en el portal.
cd /d "%~dp0hub"
set KIOSKCAST_PORT=8420
node server.js
echo.
echo El hub paro. Si el puerto estaba ocupado, cierra el otro KioskCast y vuelve a probar.
pause
