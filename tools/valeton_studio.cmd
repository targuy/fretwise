@echo off
rem Rig Studio - mode Valeton GP-150, edition locale des fichiers PRST.
cd /d "%~dp0.."
pixi run valeton-studio %*
if errorlevel 1 pause
