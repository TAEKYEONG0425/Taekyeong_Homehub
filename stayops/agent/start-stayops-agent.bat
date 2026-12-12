@echo off
chcp 65001 >nul
title StayOps 집 PC 에이전트
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [오류] Node.js 22 이상이 필요합니다.
  echo        https://nodejs.org 에서 LTS 버전을 설치한 뒤 이 창을 다시 열어 주세요.
  echo.
  pause
  exit /b 1
)

if not exist "%~dp0.env" (
  echo.
  echo [안내] .env 파일이 없습니다. .env.example 을 복사해 .env 로 저장하고
  echo        STAYOPS_HOME_AGENT_TOKEN 값을 채워 주세요.
  echo.
  pause
  exit /b 1
)

echo StayOps 집 PC 에이전트를 시작합니다. 이 창을 닫으면 연결이 끊깁니다.
echo.
node "%~dp0home-pc-agent.mjs"
echo.
echo 에이전트가 멈췄습니다. 위 메시지를 확인해 주세요.
pause
