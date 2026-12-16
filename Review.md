# AIFFEL Campus Agent Code Review Templete
- 개발자 : 이화송
- 리뷰어 : 김동준

# ART(Agent Review Template)
[x]  **1. 원하는 기능이 의도한 대로 동작하나요?**
- 요청(프롬프트)한 기능이 정상적으로 구현되었는지?
- 실제 실행 화면/결과물을 캡처하여 근거로 첨부

코더가 저장소 `screenshots/`에 남긴 실행 캡처를 근거로 확인했습니다. (리뷰어가 직접 실행한 것은 아닙니다.)

| 확인한 기능 | 캡처 |
|---|---|
| 로그인 후 목록, 태그 거르기, 개수 요약, 일주일 띠 | ![목록](Review_fig/01_list.jpg) |
| 할 일 추가 | ![추가](Review_fig/02_add.jpg) |
| 완료 표시 (취소선, "완료 1" 반영) | ![완료](Review_fig/03_done.jpg) |
| 서버를 껐다 켜고 다시 로그인해도 데이터 유지 | ![재시작 후](Review_fig/04_persist.jpg) |
| 다른 계정으로 로그인하면 내 할 일이 안 보임 (RLS) | ![RLS](Review_fig/05_rls.jpg) |
| 로그인 없이 API를 직접 요청하면 `{"error":"로그인이 필요합니다."}` | ![차단](Review_fig/06_no_login_blocked.png) |

[x]  **2. 보안 검토를 수행했나요?**
- API 키, 비밀번호 등 민감 정보가 코드에 하드코딩되지 않았는지
- 사용자 입력값 검증 등 기본 보안 사항 확인
- 외부 데이터/의존성 사용 시 출처와 위험 검토했는지

- **민감 정보**: 키는 `.env`에서만 읽고(`process.loadEnvFile`), `.env`는 `.gitignore`에 있습니다. 저장소에는 `.env.example`만 있습니다. DB 접속은 publishable 키만 쓰고 `service_role` 키는 쓰지 않습니다.
- **접근 제어**: 모든 표에 RLS가 켜져 있고 정책이 `user_id = auth.uid()`입니다. `anon` 권한은 회수했습니다. 완료 기록과 태그 연결 표는 연결하려는 할 일도 내 것이어야 하도록 `with check`로 막았습니다. DB 함수는 모두 `security invoker`입니다.
- **입력 검증**: 서버에서 제목 길이, 날짜 형식(실제 존재하는 날짜인지까지), 태그 개수와 길이, 이메일과 비밀번호 형식, 알림 설정 범위를 모두 다시 검증합니다. 검색어는 DB 함수에 파라미터로 넘기고 `%`, `_`, `\`는 이스케이프합니다. 본문 크기는 10kb로 제한합니다.
- **웹 보안**: CSP, `X-Frame-Options`, `nosniff`, `Referrer-Policy` 헤더를 설정했습니다. 세션 쿠키는 `HttpOnly; SameSite=Lax`이고 토큰은 서버 메모리에만 있습니다. `public/`에는 `innerHTML`, `eval` 사용이 없습니다. 로그인 실패 메시지는 가입 여부를 알 수 없게 뭉뚱그렸고, 로그아웃 시 Supabase 토큰도 폐기합니다.
- **SSRF 방지**: 푸시 구독 주소를 브라우저 회사 도메인 허용 목록으로 제한하고, 저장된 주소도 전송 직전에 다시 확인합니다.
- **의존성**: `@supabase/supabase-js`, `express`, `web-push` 세 개로 적고 모두 널리 쓰이는 공식 패키지입니다.

[ ]  **3. 에러가 난 부분을 디버깅하여 "문제를 해결한 기록"을 남겼나요?**
- 에이전트가 만든 코드의 오류를 어떻게 발견하고 수정했는지
- 새로운 시도 및 추가 실험이 기록되어 있는지

부분적으로 충족합니다.
- 있는 것: README에 "Supabase 전환 후 처음에는 시킨 대로 했는데 안 되어서 보니 권한 허용이 안 되어 있는 것을 확인하고 수정했다"는 기록이 있습니다. 실제로 `schema.sql`에 `grant ... to authenticated`가 들어 있어 수정이 반영됐습니다. 커밋 `보안 보강`, `Supabase로 전환`에서 시도의 흐름도 볼 수 있습니다.
- 부족한 것: 에이전트에게 준 프롬프트, 실제 오류 메시지, 원인을 찾은 과정이 남아 있지 않습니다. 보안 보강(푸시 주소 허용 목록, 토큰 폐기 등)이 어떤 계기로 추가됐는지도 기록이 없습니다.
- 코더에게 확인할 점: 오류 메시지가 무엇이었는지, 어떻게 원인이 권한이라고 판단했는지 (리뷰 발표에서 확인 후 갱신)

# 참고 링크 및 코드 개선

## 1.리뷰 시 참고한 링크가 있다면 링크와 간략한 설명을 첨부합니다.

- [Supabase: Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security) : RLS 정책의 `auth.uid()` 사용법과 `(select auth.uid())` 형태의 성능 권장 사항
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) : 세션 ID, 쿠키 속성(`HttpOnly`, `Secure`, `SameSite`), 만료 기준
- [OWASP SSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) : 푸시 구독 주소를 허용 목록으로 제한한 방식의 근거
- [express-rate-limit](https://github.com/express-rate-limit/express-rate-limit) : 로그인 시도 제한을 추가할 때 쓸 수 있는 미들웨어

## 2.리뷰를 통해 개선을 제안할 부분이 있다면 내용과 간략한 설명을 첨부합니다.

1. **로그인 시도 제한 추가** (`server.js`의 `/api/auth/login`, `/api/auth/signup`)
   - 지금은 Supabase가 돌려주는 429에만 의존합니다. 앱 쪽에서도 IP나 이메일 기준으로 횟수를 제한하면 비밀번호 대입 공격을 앞단에서 줄일 수 있습니다.
2. **세션 저장 방식 개선** (`supabase.js`의 `sessions` Map)
   - 세션을 서버 메모리에만 두어서, 서버를 다시 켜면 모두 로그아웃되고 푸시 알림도 멈춥니다. README의 "알려진 제한"에도 있는 내용입니다. 서버가 하나이고 개인용이라면 지금 방식도 충분하지만, 알림을 꼭 받아야 한다면 암호화한 refresh token을 DB나 파일에 두는 방법을 검토해 볼 수 있습니다.
3. **`DB_DESIGN.md` 최신화**
   - SQLite 시절 설계라 지금의 Supabase 구조(6개 표, RLS, DB 함수)와 다릅니다. README에 안내가 있지만, 파일 맨 위에 "과거 설계"라고 적거나 `schema.sql` 기준으로 갱신하면 처음 읽는 사람이 덜 헷갈립니다.
4. **시간대 기준 통일** (`server.js`의 `localDate()`, `schema.sql`의 `created_on` 기본값)
   - 서버 컴퓨터의 시간대로 날짜를 계산하는데, DB 기본값은 `Asia/Seoul`입니다. 앱이 `created_on`을 직접 넘기므로 지금은 문제가 없지만, 다른 시간대의 컴퓨터에서 서버를 켜면 날짜가 어긋날 수 있습니다. 한쪽으로 통일하는 것을 제안합니다.

# 총평

**잘한 점**
- 보안 설계가 탄탄합니다. DB 접근을 로그인한 사용자의 토큰으로만 하고 `service_role` 키를 쓰지 않아서 RLS가 그대로 적용됩니다. 서버에서 입력을 다시 검증하고, 푸시 주소는 허용 목록으로 제한한 점이 인상적이었습니다.
- 추가, 수정, 종류 전환처럼 여러 SQL이 묶이는 작업을 DB 함수 하나(트랜잭션)로 처리해서 데이터가 어긋나지 않게 했습니다.
- 기능마다 캡처로 확인한 기록이 있고, 다른 계정에서 데이터가 안 보이는 것(RLS)과 로그인 없이 API를 요청하면 막히는 것까지 직접 검증해 둔 점이 좋았습니다.
- 처음 만든 SQLite 버전을 `v1-sqlite` 태그로 남겨 두어서 Supabase로 바뀐 과정을 따라가기 쉽습니다.

**아쉬운 점**
- 에이전트에게 준 프롬프트, 실제 오류 메시지, 원인을 찾은 과정이 거의 남아 있지 않습니다. README에 권한 오류를 고쳤다는 한 줄이 있어서, 어떻게 원인을 찾았는지 더 알고 싶었습니다.
- `DB_DESIGN.md`가 SQLite 시절 설계 그대로입니다. 앱은 이 파일을 읽지 않고 실제 DB는 `supabase/schema.sql`로 만들어지므로 **동작에는 문제가 없습니다.** 다만 `user_id` 열, RLS 정책, `created_on` 열 등이 빠져 있어서 처음 읽는 사람은 현재 구조로 오해할 수 있습니다. README에 "SQLite 시절 설계"라고 안내되어 있으니, 파일 맨 위에도 같은 안내를 적거나 `schema.sql` 기준으로 갱신하면 좋겠습니다.
- 개선 제안(로그인 시도 제한, 세션 저장 방식, 시간대 통일)은 대부분 여러 사람이 쓰는 환경을 가정했을 때 필요한 것들입니다. 개인용 로컬 앱이라면 지금 상태로도 충분하고, 참고용으로 읽어 주시면 됩니다.

**한 줄 평**: 보안과 데이터 일관성을 에이전트에게 맡겨 놓고 끝내지 않고 직접 챙긴 흔적이 잘 보이는 앱이었습니다. 과정 기록만 조금 더 남기면 더 좋을 것 같습니다.