@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
where node >nul 2>&1
if errorlevel 1 (
  echo 请先安装 Node.js 22.12 或更高版本，然后重新打开此文件。
  pause
  popd
  exit /b 1
)
if not exist "node_modules\puppeteer-core\package.json" (
  echo 初次使用需要安装依赖。请在此目录打开终端，运行 npm.cmd install 后再启动。
  pause
  popd
  exit /b 1
)
node scrape.mjs %*
set "result=%errorlevel%"
echo.
pause
popd
exit /b %result%
