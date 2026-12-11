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

## Google Calendar (.ics)

- `GET /api/calendar/sample.ics` — 샘플 .ics 다운로드.
- 달력 탭에서 .ics 텍스트를 붙여넣고 “파싱” → 이벤트 후보만 표시 (dry-run, 확정 안 함).
- 실제 Google Calendar API 동기화는 아직 연결되지 않음 (아래 참조).

## Mock vs 실연동

| 항목 | 프로토타입 | 실연동 시 필요한 것 |
|---|---|---|
| 예약 | 메모리 Mock 데이터 (서버 재시작 시 초기화) | 각 OTA 파트너센터 API 키/계정, DB 저장 |
| 가격 변경 | 시뮬레이션만 (dry-run) | OTA 가격 변경 API + 사장 승인 절차 |
| 채널 닫기/열기 | 시뮬레이션 결과 표시만 | OTA 판매 상태 API |
| Google Calendar | .ics 파싱 스텁 | Google Calendar API OAuth, 캘린더 ID |
| 경쟁가 | 샘플 5곳, 수기 입력 | 경쟁가 수집 소스(수기/크롤링/제휴) + 업데이트 주기 |

**자격증명/키는 절대 코드에 넣지 마세요.** 사용자/금콩/태콩이 제공할 때
환경변수나 별도 설정 파일로 주입하는 구조로 설계돼 있습니다 (DESIGN.md §5 참조).

## 검증

```bash
node --check server.js
node --check public/app.js
node server.js & curl http://localhost:3000/ | head
curl http://localhost:3000/api/status
curl -X POST http://localhost:3000/api/pricing/simulate -H 'Content-Type: application/json' -d '{"date":"2026-12-12","typeId":"STD"}'
```

## 파일

- `DESIGN.md` — 설계안 (데이터 모델, API/어댑터, 동기화 설계, 중복예약 방지)
- `server.js` — Node 서버 + Mock API + 가격 규칙 엔진
- `public/index.html`, `public/app.js`, `public/style.css` — 프론트엔드
