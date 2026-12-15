// DB 연결과 표 생성. DB에 접근하는 코드는 이 파일과 server.js(백엔드)에만 둔다.
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(path.join(__dirname, 'todo.db'));

db.exec(`
  PRAGMA foreign_keys = ON;   -- FK 규칙(CASCADE 등)을 실제로 지키게 한다
  PRAGMA journal_mode = WAL;  -- 읽기와 쓰기가 서로 덜 막히게 한다

  CREATE TABLE IF NOT EXISTS todos (
    id         INTEGER PRIMARY KEY,
    title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
    type       TEXT NOT NULL CHECK (type IN ('daily', 'dated')),
    due_date   TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    -- 특정일 할 일은 날짜가 반드시 있고, 매일 하는 일은 날짜가 없다
    CHECK ((type = 'dated' AND due_date IS NOT NULL) OR (type = 'daily' AND due_date IS NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_todos_due_date ON todos(due_date);

  CREATE TABLE IF NOT EXISTS tags (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 30),
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS todo_tags (
    todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
    PRIMARY KEY (todo_id, tag_id)
  );
  CREATE INDEX IF NOT EXISTS idx_todo_tags_tag_id ON todo_tags(tag_id);

  CREATE TABLE IF NOT EXISTS completions (
    id         INTEGER PRIMARY KEY,
    todo_id    INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    done_date  TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    UNIQUE (todo_id, done_date)
  );

  CREATE TABLE IF NOT EXISTS notification_settings (
    id               INTEGER PRIMARY KEY CHECK (id = 1),
    enabled          INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    start_time       TEXT NOT NULL DEFAULT '21:00',
    interval_minutes INTEGER NOT NULL DEFAULT 30 CHECK (interval_minutes >= 1),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  INSERT OR IGNORE INTO notification_settings (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id         INTEGER PRIMARY KEY,
    endpoint   TEXT NOT NULL UNIQUE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
`);

module.exports = db;
