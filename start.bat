@echo off
setlocal
cd /d "%~dp0"
set PORT=8000
echo Iniciando ARCA (Presupuestos, APU y Cotizaciones) at http://127.0.0.1:%PORT%
start "" http://127.0.0.1:%PORT%
C:\Users\aldan\AppData\Local\Programs\Python\Python313\python.exe server\app.py
