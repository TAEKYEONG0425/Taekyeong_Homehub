# StayOps — 모텔 통합 예약 / 가격 / 경쟁가 프로토타입

> **샘플/데모 데이터만 사용합니다.** 화면의 예약·가격·경쟁가는 실제 예약/매출이 아닙니다.

## 실행 방법 (로컬)

```bash
cd stayops
node server.js
# → http://localhost:3000
```

- Node.js 18+ 필요. 외부 의존성 없음 (`package.json`에 dependencies 없음).
- 포트 변경: `PORT=3001 node server.js`
- 상태 파일 위치 변경: `STATE_FILE=/tmp/stayops-state.json node server.js` (기본값 `data/state.json`)

## 데이터 저장 (영속화)

- 예약·가격 규칙·경쟁 모텔은 **`data/state.json`**에 저장됩니다. 서버를 껐다 켜도 유지돼요.
- 서버 시작 시 `data/state.json`을 읽고, 없으면 샘플 데이터로 초기 생성합니다.
- 파일이 손상되면 `data/state.json.corrupt-<시간>`으로 백업하고 샘플로 다시 만듭니다.
- 예약 추가/취소, 규칙 변경, 경쟁 모텔 변경 시마다 즉시 저장합니다 (원자적 저장: 임시 파일 쓰고 이름 바꾸기).
- ⚠️ `data/state.json`은 샘플 데이터 포함 — 실제 운영 DB가 아닙니다. `stayops/.gitignore`에 포함돼 있어 Git에는 올라가지 않습니다.

## 해밀스테이 설정

- 모텔: **해밀스테이** — 디럭스 14실(3층 301·302·303·305·306·307·308 / 5층 501·502·503·505·506·507·508), 미니룸 2실(3층 309 / 5층 509), 총 16실. 4호(304·504)는 없는 호실.
- 기본가 (**임시값, 사장 확정 전**): 디럭스 85,000원 / 미니룸 45,000원. `server.js` 상단 `CONFIG`에서 변경.

## 화면

1. **통합 달력** — 채널 5곳(네이버, 여기어때, 놀, 꿀스테이, 아고다) + Google Calendar + 직접 예약.
   일간/주간/월간 보기, 객실 타입·채널 필터, 예약 추가/취소. 중복 예약은 서버에서 409로 거부.
2. **가격 엔진** — 가격 규칙 목록/토글/추가, 시뮬레이션(dry-run) 실행.
   시뮬레이션은 실제 가격·채널을 바꾸지 않습니다.
3. **경쟁가 대시보드** — 반경(기본 3km) 내 경쟁 모텔 평일/주말/당일가, 내 가격과 차이,
   추천가, 막대 차트. 경쟁 모텔 추가/편집 가능.

## 설정 바꾸기

- 모텔 이름, 객실 수/타입, 기본가: `server.js` 상단 `CONFIG`에서 변경.
- 가격 규칙: 화면에서 추가/토글하거나 `server.js`의 `pricingRules`에서 변경.
- 경쟁 모텔: 화면에서 추가하거나 `server.js`의 `competitors`에서 변경.
- 반경 기본값: `CONFIG.radiusKmDefault` (기본 3km).

## Google Calendar (.ics) 및 동기화

- `GET /api/calendar/sample.ics` — 샘플 .ics 다운로드.
- 달력 탭에서 .ics 텍스트를 붙여넣고 “파싱” → 이벤트 후보만 표시 (dry-run, 확정 안 함).
- `POST /api/calendar/ics/confirm` — 파싱한 이벤트를 실제 예약으로 확정. 빈 방을 자동 배정하고, 중복이면 `conflicts`로 돌려주고 저장하지 않음.
- `GET /api/sync/status` — 채널별 어댑터 설정 상태 (설정됨/미설정, 필요한 환경변수).
- `POST /api/sync/run` — 전체 채널 동기화 dry-run. 실제 가격 변경·채널 닫기는 하지 않음.

## 실연동 연결 방법 (키/자격증명 절대 코드에 넣지 말 것)

연동은 **환경변수**로만 주입합니다. 키가 없으면 어댑터는 `configured: false`를 보고하고 동기화를 건너뜁니다.

| 채널 | 필요한 환경변수 | 비고 |
|---|---|---|
| Google Calendar (.ics URL) | `GOOGLE_CALENDAR_ICS_URL` | 캘린더 설정에서 받은 .ics 주소. 읽기 전용, 후보로만 가져옴 |
| Google Calendar (API) | `GOOGLE_CALENDAR_ID`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | OAuth 2.0, `events.list/insert` — 토큰 교환은 구현 필요 (스텁) |
| 네이버 | `NAVER_PARTNER_ID`, `NAVER_API_KEY` | 파트너센터 발급 |
| 여기어때 | `YEOGI_PARTNER_ID`, `YEOGI_API_KEY` | 파트너센터 발급 |
| 놀 (NOL) | `NOL_PARTNER_ID`, `NOL_API_KEY` | 파트너센터 발급 |
| 꿀스테이 | `KKULSTAY_PARTNER_ID`, `KKULSTAY_API_KEY` | 파트너센터 발급 |
| 아고다 | `AGODA_PARTNER_ID`, `AGODA_API_KEY` | 파트너센터 발급 |

절차: ① 각 파트너센터에서 계정/키 발급 (사장·금콩·태콩) → ② 서버 실행 환경에 환경변수로 설정 → ③ `GET /api/sync/status`로 `configured: true` 확인 → ④ `POST /api/sync/run` dry-run 확인 → ⑤ 채널별 실연동 함수(`listBookings`/`updatePrice`/`closeChannel`)를 `lib/adapters.js`의 스텁 자리에 실제 API 호출로 교체. 자세한 인터페이스는 `DESIGN.md` §5 참조.

## Mock vs 실연동

| 항목 | 현재 상태 | 실연동 시 필요한 것 |
|---|---|---|
| 예약 | `data/state.json`에 영속 저장 (샘플 데이터) | 각 OTA 파트너센터 API 키/계정, 실 DB |
| 가격 변경 | 시뮬레이션만 (dry-run) | OTA 가격 변경 API + 사장 승인 절차 |
| 채널 닫기/열기 | 시뮬레이션 결과 표시만 | OTA 판매 상태 API |
| Google Calendar | .ics 파싱 + 확정 엔드포인트, API는 스텁 | Google Calendar API OAuth, 캘린더 ID |
| 경쟁가 | 샘플 5곳, 수기 입력 (state.json 저장) | 경쟁가 수집 소스(수기/크롤링/제휴) + 업데이트 주기 |

## 검증 (테스트)

```bash
npm test            # node --test test/ — API·중복예약(409)·시뮬레이션·영속화·동기화 상태
node --check server.js
node --check public/app.js
node server.js & curl http://localhost:3000/ | head
curl http://localhost:3000/api/status
curl -X POST http://localhost:3000/api/pricing/simulate -H 'Content-Type: application/json' -d '{"date":"2026-12-12","typeId":"MINI"}'
curl http://localhost:3000/api/sync/status
```

## 파일

- `DESIGN.md` — 설계안 (데이터 모델, API/어댑터, 동기화 설계, 중복예약 방지)
- `server.js` — Node 서버 + API + 가격 규칙 엔진
- `lib/store.js` — `data/state.json` 영속 저장/로드
- `lib/ics.js` — .ics 파싱
- `lib/adapters.js` — Google Calendar + OTA 5사 어댑터 인터페이스/스텁
- `test/api.test.js` — API 테스트 (Node 내장 `node:test`만 사용)
- `data/state.json` — 실행 시 자동 생성되는 영속 상태 (Git 제외 권장)
- `public/index.html`, `public/app.js`, `public/style.css` — 프론트엔드
