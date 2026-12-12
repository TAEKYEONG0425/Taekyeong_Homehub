# 해밀 프런트 화면 — HaemilViewer.exe

프런트 PC 화면 두 개를 폰에서 그대로 보는 프로그램입니다.

| 창 | 서버 주소 | 무엇을 할 수 있나 |
| --- | --- | --- |
| **1번 창** SMP 객실 현황판 | `/front-viewer/` | 보기 + **터치**(클릭·더블클릭·스크롤) |
| **2번 창** JWC CMS `6-3F` 밝히는 CCTV | `/cctv/bright/` | **보기 전용** (16:9, 모바일 390px 기준) |

- 서버는 `wss://stayops.193-123-164-212.sslip.io/api/front-viewer/ws` 하나만 씁니다(haemil 고정 주소).
- 이 프로그램은 **나가는 연결만** 엽니다. 공유기·방화벽 설정을 건드리지 않습니다.
- cloudflared 임시 주소·문자 발송은 쓰지 않습니다.

---

## 1. 받기 — 두 가지 길

**⑴ 30초 빌드 (인터넷 필요 없음, 가장 빠름)**

`front-viewer` 폴더를 Windows PC(프런트 PC)로 복사한 뒤 **`build-exe.bat` 를 더블클릭**합니다.
같은 폴더에 `HaemilViewer.exe` 가 생깁니다. Windows 에 들어 있는 `.NET Framework csc.exe` 만 씁니다
(Visual Studio·Node.js·인터넷 설치 필요 없음).

**⑵ GitHub Actions 결과물 내려받기**

저장소에 `.github/workflows/front-viewer-exe.yml` 이 들어간 뒤부터는
GitHub → **Actions** → `front-viewer-exe` → 최근 실행 → **Artifacts** → `HaemilViewer` 로 받습니다.

- `HaemilViewer.exe` — 실행 파일 하나(다른 설치 없음, .NET Framework 4.x 는 Windows 기본)
- `HaemilViewer.zip` — exe + `viewer.json.example` + 이 설명서 묶음

## 2. 놓기

`HaemilViewer.exe` 를 **빈 폴더 하나**에 둡니다. 예: `C:\Haemil\`

## 3. 토큰 넣기 (처음 한 번)

1. `HaemilViewer.exe` 를 **더블클릭**합니다.
2. Windows 가 *"관리자 권한으로 실행하시겠습니까?"* 라고 물으면 **예**.
   (SMP 창이 관리자 권한으로 떠 있어도 터치가 닿게 하려고 필요합니다.)
3. 창이 뜨면 **[설정 (서버·토큰)]** → 토큰 칸에 서버의 `STAYOPS_FRONT_VIEWER_TOKEN` 과 **같은 값**을 붙여 넣고 **[저장]**.
   - 서버 주소는 그대로 두면 됩니다.
   - 저장하면 같은 폴더의 `viewer.json` 에 기록되고 자동으로 다시 연결합니다.

> 토큰은 **영문·숫자·`-`·`_`** 만 쓰세요(웹소켓 프로토콜 이름에도 들어갑니다).

## 4. 창 고르기 (처음 한 번)

1. 객실 현황판(SMP)과 밝히는 CCTV(`6-3F`) 창을 먼저 띄웁니다.
2. HaemilViewer 창에서 **[1번 창 선택 (SMP)]** → 목록에서 SMP 창을 고릅니다.
3. **[2번 창 선택 (CCTV)]** → `6-3F` 창을 고릅니다.

고른 창은 같은 폴더의 **`window.json`** 에 기억됩니다. 다음부터는 **프로그램만 켜면 자동으로 다시 찾습니다**
(창 제목이 바뀌어도 제목 일부·`SMP`·`6-3F` 키워드로 찾습니다).

## 5. 보기

- 폰/PC 브라우저에서 `https://stayops.193-123-164-212.sslip.io/front-viewer/` (1번 창)
- `https://stayops.193-123-164-212.sslip.io/cctv/bright/` (2번 창, 보기 전용)

이 프로그램 창의 **[보는 화면 열기]** 를 누르면 1번 창 화면이 PC 브라우저로 열립니다.

---

## 상태 표시

프로그램 위쪽에 이렇게 보입니다.

```
● 서버 연결됨   ·   1번 창 보내는 중   ·   2번 창 보내는 중
```

- `○ 서버 연결 안 됨` — 인터넷·토큰·서버 주소를 확인하세요. 끊기면 **1초 → 2초 → 4초 → … 60초** 간격으로 스스로 다시 붙습니다.
- `1번 창 없음` — 창이 닫혔거나 아직 고르지 않았습니다. **[창 다시 찾기]** 또는 **[1번 창 선택]**.
- 아래 기록 칸에 무슨 일이 있었는지 시간과 함께 남습니다.

## 설정 파일 (viewer.json)

| 키 | 뜻 | 기본값 |
| --- | --- | --- |
| `serverWsUrl` | StayOps 서버 터널 주소 | `wss://stayops.193-123-164-212.sslip.io/api/front-viewer/ws` |
| `token` | 서버 토큰(같은 값) | (비어 있음) |
| `forceEveryMs` | 화면이 멈춰 있어도 이 간격마다 한 장 보냄 | `2500` |
| `slots.smp.width` / `height` | 1번 창은 쓰지 않음 — 창 전체를 줄이지 않고 16개 타일만 잘라 원본 해상도(최대 폭 1600px)로 보냄 | (무시) |
| `slots.cctv.width` / `height` | 2번 창 크기 — **16:9 로 두세요** | `640×360` |
| `slots.*.maxFps` | 초당 최대 장수(1~12) | smp `4`, cctv `3` |
| `slots.*.quality` | JPEG 품질(20~95) — 1번 창은 85 아래로는 내려가지 않음 | smp `62`→실제 85, cctv `56` |
| `slots.*.titleMatch` | 창을 자동으로 찾을 때 쓰는 제목 키워드 | smp `SMP`, cctv `6-3F` |

> 화면이 뚝뚝 끊기면 `maxFps` 를 낮추세요. 1번 창은 **16개 객실 타일만 잘라 고화질(원본 해상도·품질 85)** 로 올리므로,
> 예전 720×450 보다 그림이 훨씬 선명합니다(글씨가 뭉개지지 않음).

## 문제가 생기면

| 증상 | 확인 |
| --- | --- |
| `○ 서버 연결 안 됨` | 토큰이 서버와 같은지(401), 주소 오타, 서버가 켜져 있는지 |
| 화면이 안 나오고 "창을 기다리는 중" | 1·2번 창을 아직 고르지 않음 → **[창 선택]** |
| 화면이 까맣게 나옴 | 그 창이 **최소화**되어 있음 → 최소화를 풀어 주세요 |
| 터치가 안 먹음 | 관리자 권한으로 실행했는지(매니페스트), SMP 창이 살아 있는지 |
| 프로그램이 안 열림 | Windows 가 막으면 *추가 정보 → 실행* |

---

## 직접 빌드 (개발자)

Windows 에서 .NET Framework `csc.exe` 하나면 됩니다(외부 라이브러리 없음). `build-exe.bat` 더블클릭이
같은 명령을 실행합니다.

```bat
set FW=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319
%FW%\csc.exe /nologo /target:winexe /langversion:5 /out:HaemilViewer.exe ^
  /win32manifest:app.manifest ^
  /r:%FW%\System.dll /r:%FW%\System.Core.dll /r:%FW%\System.Drawing.dll /r:%FW%\System.Windows.Forms.dll ^
  HaemilViewer.cs
```

`.github/workflows/front-viewer-exe.yml` 를 저장소에 넣으면 GitHub Actions(`windows-latest`)가 같은 명령으로
빌드해 `HaemilViewer` Artifact 로 올립니다(`front-viewer/**` 변경 또는 수동 `workflow_dispatch`).
