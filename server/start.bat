@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist pocketbase.exe (
  echo Положите pocketbase.exe в эту папку: подробности в README.md, раздел "Запуск".
  pause
  exit /b
)
rem Адрес Zakup.KG для раздела "Закуп". Здесь — Zakup.KG, запущенный на этом же компьютере.
if "%ZAKUP_URL%"=="" set ZAKUP_URL=http://127.0.0.1:8090
echo.
echo  ZSklad на этом компьютере:  http://127.0.0.1:8091
echo  С телефона в той же сети Wi-Fi:
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do for /f "tokens=1" %%b in ("%%a") do echo    http://%%b:8091
echo.
echo  Не закрывайте это окно, пока пользуетесь программой.
echo.
start "" http://127.0.0.1:8091
pocketbase.exe serve --http 0.0.0.0:8091
pause
