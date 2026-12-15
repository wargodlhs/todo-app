# 일과 Todo

매일 하는 일과 특정일 할 일을 나눠 관리하는 Todo 앱입니다. 데이터는 Supabase(클라우드 Postgres)에 저장되고, 로그인한 사용자는 자기 할 일만 볼 수 있습니다.

- 요구사항: [PRD.md](PRD.md)
- DB 설계: [DB_DESIGN.md](DB_DESIGN.md) (SQLite 시절 설계), [supabase/schema.sql](supabase/schema.sql) (현재 표, RLS, 함수)
- 로컬 SQLite 버전: Git 태그 `v1-sqlite`

## 확인 기록

- **로컬 저장**: 로컬에서 일정을 만들고 수정과 완료까지 한 뒤, 서버를 껐다 켜도 정보가 그대로 있음.
- **Supabase 저장**: Supabase에서 서버를 재시작하고 다시 로그인해서 보니 데이터가 그대로 저장되어 있음을 확인.
- **클라우드 전환**: Supabase 프로젝트를 만들고 SQL Editor에서 `schema.sql`을 실행함. 처음에는 시킨 대로 했는데 안 되어서 보니 권한 허용이 안 되어 있는 것을 확인하고 수정 후 정상적으로 생성되는 것을 봄.
- **RLS**: 다른 계정에서 로그인하니 기존 로그인으로 저장했던 정보들이 나오지 않음.

## 작동 화면

계정 이메일은 캡처에서 가렸습니다.

### 로컬 SQLite 버전 (태그 `v1-sqlite`)

| 추가 | 완료 표시 | 서버를 껐다 켠 뒤에도 남음 |
|---|---|---|
| ![추가](screenshots/1-local/03-추가-결과.jpg) | ![완료](screenshots/1-local/04-완료-표시.jpg) | ![재시작 후](screenshots/1-local/10-서버-재시작-후에도-남음.jpg) |

| 삭제 전 | 삭제 후 | 검색 |
|---|---|---|
| ![삭제 전](screenshots/1-local/05-삭제-전.jpg) | ![삭제 후](screenshots/1-local/06-삭제-후.jpg) | ![검색](screenshots/1-local/07-검색.jpg) |

나머지: [첫 화면](screenshots/1-local/01-첫화면.jpg), [추가 입력](screenshots/1-local/02-추가-입력.jpg), [태그 거르기](screenshots/1-local/08-태그-거르기.jpg), [다른 날짜 보기](screenshots/1-local/09-다른-날짜-보기.jpg)

### Supabase 버전

| 추가 | 완료 표시 | 서버를 껐다 켜고 다시 로그인해도 남음 |
|---|---|---|
| ![추가](screenshots/2-supabase/03-추가.jpg) | ![완료](screenshots/2-supabase/04-완료-표시.jpg) | ![재시작 후](screenshots/2-supabase/05-서버-재시작-후에도-남음.jpg) |

| 삭제 | 다른 계정에는 안 보임 (RLS) | 로그인 화면 |
|---|---|---|
| ![삭제](screenshots/2-supabase/06-삭제.jpg) | ![RLS](screenshots/2-supabase/08-다른-계정에는-안-보임-RLS.jpg) | ![로그인](screenshots/2-supabase/01-로그인-화면.jpg) |

로그인하지 않고 API를 직접 요청하면 막힘:

![로그인 없이 요청](screenshots/2-supabase/09-로그인-없이-API-요청하면-차단.png)

나머지: [로그인 후 목록](screenshots/2-supabase/02-로그인-후-목록.jpg), [검색](screenshots/2-supabase/07-검색.jpg)

## 기능

- 할 일 추가, 목록, 완료 표시, 삭제, 수정
- 매일 하는 일 / 특정일 할 일 구분 (배지를 누르면 서로 바뀜)
- 날짜 이동, 앞뒤 일주일 띠(날짜별 특정일 할 일 수), 개수 요약
- 태그 여러 개 붙이기(N:M), 태그로 거르기
- 모든 날짜에서 제목 검색, 결과를 누르면 그 날짜로 이동
- 오늘 안 한 일이 있으면 설정한 시간부터 일정 간격마다 브라우저 푸시 알림
- 이메일 로그인 (Supabase Auth)

## 구조

```
화면(public/) → 백엔드(Express, server.js) → Supabase
                   └ 로그인한 사용자의 토큰으로 요청 → RLS가 자기 데이터만 허용
```

| 파일 | 역할 |
|---|---|
| `public/` | 화면. 백엔드 API(`/api/...`)에만 요청한다 |
| `server.js` | API, 입력 검증, 알림 스케줄러 |
| `supabase.js` | Supabase 연결, 로그인 세션(서버 메모리, HttpOnly 쿠키) |
| `migrate.js` | 예전 로컬 DB(todo.db)를 첫 로그인 계정으로 한 번 옮김 |
| `supabase/schema.sql` | 표 6개, RLS 정책, DB 함수 |

## 실행 방법

1. Node.js 22.4 이상 (내장 `node:sqlite`, `process.loadEnvFile` 사용)
2. 패키지 설치
   ```
   npm install
   ```
3. Supabase 프로젝트를 만들고, SQL Editor에서 `supabase/schema.sql`을 실행
4. `.env.example`을 `.env`로 복사하고 값 채우기
   - `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`: 대시보드 > Project Settings > API Keys (publishable 키만, secret 키는 쓰지 않음)
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`: `npx web-push generate-vapid-keys`
5. 실행 후 http://localhost:3000
   ```
   npm start
   ```

## 보안에서 지킨 것

- 비밀값은 `.env`에만 두고 Git에 올리지 않음
- DB 접근은 백엔드에서만, 사용자 토큰으로 → Supabase RLS 적용 (service_role 키 미사용)
- 로그인하지 않은 사용자(anon)는 표와 함수에 접근 불가
- 검색어 등 입력은 파라미터로 넘김 (SQL 주입 방지), 백엔드에서 모든 입력 다시 검증
- 비밀번호는 직접 저장하지 않고 Supabase Auth가 bcrypt 해시로 저장
- 서버는 127.0.0.1에만 열림

## 알려진 제한

- 알림은 서버가 켜져 있고, 서버를 켠 뒤 한 번 로그인해야 온다 (세션을 서버 메모리에 두기 때문)
- 날짜는 서버 컴퓨터의 시간대 기준
