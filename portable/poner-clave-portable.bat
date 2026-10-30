@echo off
rem Dejar clave al portal del hub portable. La contrasena se escribe a mano cuando la pide:
rem no se guarda en ningun fichero, solo queda el hash en hub\settings.json.
cd /d "%~dp0hub"
"%~dp0node.exe" server.js --set-password
pause
