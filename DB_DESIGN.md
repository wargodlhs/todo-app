# DB 구조 설계 (SQLite)

## 구조도

```mermaid
erDiagram
  todos ||--o{ todo_tags : "붙는다"
  tags ||--o{ todo_tags : "붙는다"
  todos ||--o{ completions : "완료 기록을 가진다"

  todos {
    integer id PK
    text title "NOT NULL"
    text type "daily 또는 dated"
    text due_date "dated일 때만, YYYY-MM-DD"
    text created_at
    text updated_at
  }
  tags {
    integer id PK
    text name "UNIQUE, NOT NULL"
    text created_at
  }
  todo_tags {
    integer todo_id PK,FK
    integer tag_id PK,FK
  }
  completions {
    integer id PK
    integer todo_id FK "NOT NULL"
    text done_date "YYYY-MM-DD"
    text created_at
  }
  notification_settings {
    integer id PK "항상 1"
    integer enabled "0 또는 1"
    text start_time "HH:MM"
    integer interval_minutes "1 이상"
    text updated_at
  }
  push_subscriptions {
    integer id PK
    text endpoint "UNIQUE"
    text p256dh
    text auth
    text created_at
  }
```

## 표별 설명

| 표 | 역할 | 핵심 규칙 |
|---|---|---|
| `todos` | 할 일 | `type`은 `daily`(매일) 또는 `dated`(특정일). `dated`면 `due_date` 필수, `daily`면 `due_date`는 비움 |
| `tags` | 카테고리(태그) 목록 | 이름 중복 불가 |
| `todo_tags` | 할 일과 태그를 잇는 연결 표 | `todo_id + tag_id`가 PK라서 같은 태그를 두 번 붙일 수 없음 |
| `completions` | 날짜별 완료 기록 | 한 할 일은 같은 날짜에 한 번만 완료(`todo_id + done_date` UNIQUE) |
| `notification_settings` | 알림 시작 시간, 간격 | 행은 항상 1개 |
| `push_subscriptions` | 브라우저 푸시 수신 정보 | 같은 브라우저는 한 번만 등록 |

## 관계
- `todos` N : M `tags` — `todo_tags`로 잇는다. 할 일 하나에 태그 여러 개, 태그 하나에 할 일 여러 개가 붙는다. 할 일이나 태그를 지우면 그에 연결된 `todo_tags` 행만 지운다(ON DELETE CASCADE).
- `todos` 1 : N `completions` — 할 일을 지우면 완료 기록도 함께 지운다(ON DELETE CASCADE).

## 완료 처리 방식
- 매일 하는 일: 완료한 날마다 `completions`에 그 날짜로 1행을 넣는다. 다음 날에는 자동으로 미완료 상태가 된다.
- 특정일 할 일: 완료하면 `due_date` 날짜로 1행을 넣는다.
- 완료를 취소하면 그 행을 지운다.

## 수정 시 완료 기록 정리
종류(매일/특정일)나 날짜를 바꾸면, 새 규칙에 맞지 않는 완료 기록을 한 트랜잭션 안에서 지운다.
- 특정일로 바꾸거나 날짜를 옮기면: 새 `due_date`의 기록만 남긴다.
- 매일로 바꾸면: 만든 날부터 오늘까지의 기록만 남긴다.

## 기능별 조회
- 특정일만 보기: 그날이 `due_date`인 특정일 할 일 + 그날 이전에 만든 매일 하는 일, 각각 그날의 완료 여부 (확정)
- 태그로 거르기: `todo_tags`를 거쳐 해당 태그가 붙은 할 일
- 검색: `title`에 검색어가 포함된 할 일(파라미터화 쿼리로)
- 알림: 현재 시각이 `start_time` 이후이고, 오늘 미완료 할 일이 있으면 `interval_minutes`마다 `push_subscriptions`의 브라우저로 보낸다. 서버가 켜져 있어야 동작한다.

## 색인
- `todos(due_date)`: 특정일 조회
- `todo_tags(tag_id)`: 태그별 조회 (`todo_id`로 찾는 쪽은 PK가 색인 역할을 겸함)
- `completions(todo_id, done_date)`: UNIQUE 제약이 색인 역할을 겸함

## 비밀값
- 푸시용 VAPID 키는 `.env`에 둔다(무료, `web-push` 라이브러리로 생성).
