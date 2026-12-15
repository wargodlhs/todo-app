// 백엔드: 화면의 요청을 받아 검증하고, DB에 읽고 쓰고, 결과를 응답한다.
const path = require('node:path');

// .env의 비밀값(푸시 키)을 process.env로 읽는다. 키는 코드에 적지 않는다.
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch {
  console.warn('.env 파일이 없습니다. 푸시 알림은 꺼진 상태로 실행합니다. (.env.example 참고)');
}

const express = require('express');
const webpush = require('web-push');
const db = require('./db');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- 검증 도우미 ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TAGS = 10;

function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00');
  return !Number.isNaN(d.getTime()) && localDate(d) === s;
}

function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function parseId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function badRequest(res, message) {
  return res.status(400).json({ error: message });
}

class ValidationError extends Error {}

// 추가와 수정에서 함께 쓰는 입력 검증. 통과하면 정리된 값을 돌려준다.
function validateTodoInput(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (title.length < 1 || title.length > 200) {
    throw new ValidationError('할 일은 1~200자로 입력해 주세요.');
  }

  // 특정일 할 일은 날짜가 꼭 있어야 하고, 매일 하는 일은 날짜를 저장하지 않는다
  const { type, dueDate } = validateSchedule(body);

  const rawTags = body.tags ?? [];
  if (!Array.isArray(rawTags) || rawTags.some((t) => typeof t !== 'string')) {
    throw new ValidationError('태그 형식이 올바르지 않습니다.');
  }
  const tags = [...new Set(rawTags.map((t) => t.trim()).filter(Boolean))];
  if (tags.length > MAX_TAGS) throw new ValidationError(`태그는 ${MAX_TAGS}개까지 붙일 수 있습니다.`);
  if (tags.some((t) => t.length > 30)) throw new ValidationError('태그는 30자 이내로 입력해 주세요.');

  return { title, type, dueDate, tags };
}

// 여러 SQL을 하나의 트랜잭션으로 묶는다: 전부 반영되거나, 하나라도 실패하면 전부 취소된다
function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// 종류와 날짜가 바뀔 때 새 규칙에 맞지 않아 지워질 완료 기록의 조건
//   특정일이면: 새 날짜(due_date)가 아닌 기록
//   매일이면: 만든 날 이전이거나 오늘 이후인 기록
// 미리 세기(COUNT)와 실제 지우기(DELETE)가 같은 조건을 쓰도록 한 곳에 둔다
function staleCompletionsWhere(todo, type, dueDate) {
  return type === 'dated'
    ? { sql: 'todo_id = ? AND done_date <> ?', params: [todo.id, dueDate] }
    : { sql: 'todo_id = ? AND (done_date < ? OR done_date > ?)', params: [todo.id, todo.created_date, localDate()] };
}

function countStaleCompletions(todo, type, dueDate) {
  const w = staleCompletionsWhere(todo, type, dueDate);
  return db.prepare(`SELECT COUNT(*) AS n FROM completions WHERE ${w.sql}`).get(...w.params).n;
}

function deleteStaleCompletions(todo, type, dueDate) {
  const w = staleCompletionsWhere(todo, type, dueDate);
  return Number(db.prepare(`DELETE FROM completions WHERE ${w.sql}`).run(...w.params).changes);
}

// 종류(type)와 날짜(due_date)만 검증한다
function validateSchedule(body) {
  const { type } = body ?? {};
  if (type !== 'daily' && type !== 'dated') {
    throw new ValidationError('종류는 매일 또는 특정일 중에서 골라 주세요.');
  }
  const dueDate = type === 'dated' ? body.due_date : null;
  if (type === 'dated' && !isValidDate(dueDate)) {
    throw new ValidationError('특정일 할 일은 날짜를 골라 주세요.');
  }
  return { type, dueDate };
}

function findTodo(id) {
  return db.prepare(
    'SELECT id, type, due_date, substr(created_at, 1, 10) AS created_date FROM todos WHERE id = ?'
  ).get(id);
}

// 할 일에 붙은 태그를 주어진 이름 목록으로 바꾼다 (없는 태그는 새로 만든다)
function replaceTags(todoId, names) {
  db.prepare('DELETE FROM todo_tags WHERE todo_id = ?').run(todoId);
  const insertTag = db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)');
  const findTag = db.prepare('SELECT id FROM tags WHERE name = ?');
  const link = db.prepare('INSERT INTO todo_tags (todo_id, tag_id) VALUES (?, ?)');
  for (const name of names) {
    insertTag.run(name);
    link.run(todoId, findTag.get(name).id);
  }
}

// ---------- 할 일 API ----------

// 목록 보기(Read): 그 날짜에 보여야 할 할 일과 그날의 완료 여부, 붙은 태그
//   특정일 할 일은 due_date가 그 날짜인 것,
//   매일 하는 일은 그 날짜 이전(당일 포함)에 만든 것
//   tag를 주면 그 태그가 붙은 할 일만
app.get('/api/todos', (req, res) => {
  const date = req.query.date ?? localDate();
  if (!isValidDate(date)) return badRequest(res, '날짜 형식이 올바르지 않습니다.');

  let tag = null;
  if (req.query.tag !== undefined && req.query.tag !== '') {
    tag = parseId(req.query.tag);
    if (!tag) return badRequest(res, '잘못된 태그 번호입니다.');
  }

  const rows = db.prepare(`
    SELECT t.id, t.title, t.type, t.due_date, substr(t.created_at, 1, 10) AS created_date,
           EXISTS (SELECT 1 FROM completions c
                   WHERE c.todo_id = t.id AND c.done_date = :date) AS done,
           (SELECT json_group_array(json_object('id', g.id, 'name', g.name))
            FROM todo_tags x JOIN tags g ON g.id = x.tag_id
            WHERE x.todo_id = t.id) AS tags
    FROM todos t
    WHERE ((t.type = 'dated' AND t.due_date = :date)
        OR (t.type = 'daily' AND substr(t.created_at, 1, 10) <= :date))
      AND (:tag IS NULL OR EXISTS (SELECT 1 FROM todo_tags x
                                   WHERE x.todo_id = t.id AND x.tag_id = :tag))
    ORDER BY done, t.type, t.id
  `).all({ date, tag });

  res.json(rows.map((r) => ({ ...r, done: Boolean(r.done), tags: JSON.parse(r.tags) })));
});

// 추가(Create)
app.post('/api/todos', (req, res) => {
  const input = validateTodoInput(req.body);

  const id = transaction(() => {
    const result = db.prepare(
      'INSERT INTO todos (title, type, due_date) VALUES (?, ?, ?)'
    ).run(input.title, input.type, input.dueDate);
    const newId = Number(result.lastInsertRowid);
    replaceTags(newId, input.tags);
    return newId;
  });

  res.status(201).json({ id });
});

// 수정(Update): 제목, 종류(매일/특정일), 날짜, 태그를 바꾼다
app.put('/api/todos/:id', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, '잘못된 할 일 번호입니다.');
  const input = validateTodoInput(req.body);

  const todo = findTodo(id);
  if (!todo) return res.status(404).json({ error: '할 일을 찾을 수 없습니다.' });

  const removed = transaction(() => {
    db.prepare(`
      UPDATE todos
      SET title = ?, type = ?, due_date = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(input.title, input.type, input.dueDate, id);

    // 바뀐 종류와 날짜의 규칙에 맞지 않는 완료 기록은 지운다
    const changes = deleteStaleCompletions(todo, input.type, input.dueDate);
    replaceTags(id, input.tags);
    return changes;
  });

  res.json({ removedCompletions: removed });
});

// 종류 전환 미리 보기: 바꾸면 완료 기록이 몇 개 지워지는지 센다 (아무것도 바꾸지 않음)
app.get('/api/todos/:id/schedule-preview', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, '잘못된 할 일 번호입니다.');
  const { type, dueDate } = validateSchedule(req.query);

  const todo = findTodo(id);
  if (!todo) return res.status(404).json({ error: '할 일을 찾을 수 없습니다.' });

  res.json({ removeCount: countStaleCompletions(todo, type, dueDate) });
});

// 종류 전환: 제목과 태그는 건드리지 않고 종류와 날짜만 바꾼다
app.patch('/api/todos/:id/schedule', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, '잘못된 할 일 번호입니다.');
  const { type, dueDate } = validateSchedule(req.body);

  const todo = findTodo(id);
  if (!todo) return res.status(404).json({ error: '할 일을 찾을 수 없습니다.' });

  const removed = transaction(() => {
    db.prepare(`
      UPDATE todos SET type = ?, due_date = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(type, dueDate, id);
    return deleteStaleCompletions(todo, type, dueDate);
  });

  res.json({ removedCompletions: removed, createdDate: todo.created_date });
});

// 완료 표시(Update): 그 날짜의 완료 기록을 넣거나 뺀다
app.put('/api/todos/:id/done', (req, res) => {
  const id = parseId(req.params.id);
  const { date, done } = req.body ?? {};
  if (!id) return badRequest(res, '잘못된 할 일 번호입니다.');
  if (!isValidDate(date)) return badRequest(res, '날짜 형식이 올바르지 않습니다.');
  if (typeof done !== 'boolean') return badRequest(res, '완료 여부가 올바르지 않습니다.');

  const todo = findTodo(id);
  if (!todo) return res.status(404).json({ error: '할 일을 찾을 수 없습니다.' });

  // 완료 기록은 그 할 일이 보이는 날짜에만 남길 수 있다
  if (todo.type === 'dated' && date !== todo.due_date) {
    return badRequest(res, '특정일 할 일은 그 날짜에만 완료 표시할 수 있습니다.');
  }
  if (todo.type === 'daily' && (date < todo.created_date || date > localDate())) {
    return badRequest(res, '매일 하는 일은 만든 날부터 오늘까지만 완료 표시할 수 있습니다.');
  }

  if (done) {
    db.prepare('INSERT OR IGNORE INTO completions (todo_id, done_date) VALUES (?, ?)').run(id, date);
  } else {
    db.prepare('DELETE FROM completions WHERE todo_id = ? AND done_date = ?').run(id, date);
  }
  res.status(204).end();
});

// 삭제(Delete): 완료 기록과 태그 연결은 FK의 ON DELETE CASCADE로 함께 지워진다
app.delete('/api/todos/:id', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, '잘못된 할 일 번호입니다.');

  const result = db.prepare('DELETE FROM todos WHERE id = ?').run(id);
  if (result.changes === 0) return res.status(404).json({ error: '할 일을 찾을 수 없습니다.' });
  res.status(204).end();
});

// ---------- 개수 요약 API ----------

// 보고 있는 날짜를 가운데에 둔 7일 동안의 날짜별 개수와 전체 할 일 개수
//   total : 그날 보이는 할 일 수 (매일 + 특정일)
//   done  : 그중 완료한 수
//   dated : 그날의 특정일 할 일 수 (일주일 띠에 표시)
const dayStmt = db.prepare(`
  SELECT COUNT(*) AS total,
         COALESCE(SUM(EXISTS (SELECT 1 FROM completions c
                              WHERE c.todo_id = t.id AND c.done_date = :d)), 0) AS done,
         COALESCE(SUM(t.type = 'dated'), 0) AS dated,
         COALESCE(SUM(t.type = 'dated' AND EXISTS (SELECT 1 FROM completions c
                              WHERE c.todo_id = t.id AND c.done_date = :d)), 0) AS datedDone
  FROM todos t
  WHERE (t.type = 'dated' AND t.due_date = :d)
     OR (t.type = 'daily' AND substr(t.created_at, 1, 10) <= :d)
`);

app.get('/api/summary', (req, res) => {
  const date = req.query.date ?? localDate();
  if (!isValidDate(date)) return badRequest(res, '날짜 형식이 올바르지 않습니다.');

  const base = new Date(date + 'T00:00:00');
  const week = [];
  for (let i = -3; i <= 3; i += 1) {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    const day = localDate(d);
    week.push({ date: day, ...dayStmt.get({ d: day }) });
  }

  const allTodos = db.prepare('SELECT COUNT(*) AS n FROM todos').get().n;
  res.json({ day: week[3], week, allTodos });
});

// ---------- 검색 API ----------

// 모든 날짜에서 제목으로 찾는다. tag를 주면 그 태그가 붙은 것만.
//   검색어는 SQL 문장에 이어 붙이지 않고 파라미터(?)로 넘긴다 → SQL 주입 방지
//   LIKE의 특수문자(%, _)는 글자 그대로 찾도록 \로 감싼다
app.get('/api/search', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 1 || q.length > 50) return badRequest(res, '검색어는 1~50자로 입력해 주세요.');

  let tag = null;
  if (req.query.tag !== undefined && req.query.tag !== '') {
    tag = parseId(req.query.tag);
    if (!tag) return badRequest(res, '잘못된 태그 번호입니다.');
  }

  const pattern = '%' + q.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%';

  const rows = db.prepare(`
    SELECT t.id, t.title, t.type, t.due_date, substr(t.created_at, 1, 10) AS created_date,
           (SELECT json_group_array(json_object('id', g.id, 'name', g.name))
            FROM todo_tags x JOIN tags g ON g.id = x.tag_id
            WHERE x.todo_id = t.id) AS tags
    FROM todos t
    WHERE t.title LIKE :pattern ESCAPE '\\'
      AND (:tag IS NULL OR EXISTS (SELECT 1 FROM todo_tags x
                                   WHERE x.todo_id = t.id AND x.tag_id = :tag))
    ORDER BY t.type = 'dated', t.due_date DESC, t.id DESC
    LIMIT 50
  `).all({ pattern, tag });

  res.json(rows.map((r) => ({ ...r, tags: JSON.parse(r.tags) })));
});

// ---------- 태그 API ----------

// 태그 목록과 각 태그가 붙은 할 일 개수
app.get('/api/tags', (req, res) => {
  const rows = db.prepare(`
    SELECT g.id, g.name, COUNT(x.todo_id) AS count
    FROM tags g LEFT JOIN todo_tags x ON x.tag_id = g.id
    GROUP BY g.id
    ORDER BY g.name
  `).all();
  res.json(rows);
});

// 태그 삭제: 할 일은 남고, 연결(todo_tags)만 CASCADE로 지워진다
app.delete('/api/tags/:id', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, '잘못된 태그 번호입니다.');

  const result = db.prepare('DELETE FROM tags WHERE id = ?').run(id);
  if (result.changes === 0) return res.status(404).json({ error: '태그를 찾을 수 없습니다.' });
  res.status(204).end();
});

// ---------- 푸시 알림 ----------
const pushReady = Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
if (pushReady) {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:todo-app@example.com',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY,
  );
}

function requirePush(req, res, next) {
  if (!pushReady) return res.status(503).json({ error: '푸시 키가 없습니다. .env를 설정해 주세요.' });
  next();
}

// 브라우저가 구독할 때 쓰는 공개 키 (비밀 키는 절대 보내지 않는다)
app.get('/api/push/public-key', requirePush, (req, res) => {
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY });
});

function validateSubscription(body) {
  const endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  const b64url = /^[A-Za-z0-9_-]+={0,2}$/;
  let url;
  try { url = new URL(endpoint); } catch { url = null; }
  if (!url || url.protocol !== 'https:' || endpoint.length > 1000) {
    throw new ValidationError('구독 정보가 올바르지 않습니다.');
  }
  if (typeof p256dh !== 'string' || typeof auth !== 'string'
      || !b64url.test(p256dh) || !b64url.test(auth) || p256dh.length > 200 || auth.length > 100) {
    throw new ValidationError('구독 정보가 올바르지 않습니다.');
  }
  return { endpoint, p256dh, auth };
}

// 이 브라우저를 알림 받을 곳으로 등록 (같은 브라우저는 한 번만)
app.post('/api/push/subscribe', requirePush, (req, res) => {
  const sub = validateSubscription(req.body);
  db.prepare(`
    INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth
  `).run(sub.endpoint, sub.p256dh, sub.auth);
  res.status(201).json({ ok: true });
});

// 이 브라우저의 알림 등록 해제
app.delete('/api/push/subscribe', (req, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  res.status(204).end();
});

// 알림 설정 보기, 바꾸기
const settingsStmt = db.prepare(
  'SELECT enabled, start_time, interval_minutes FROM notification_settings WHERE id = 1'
);

app.get('/api/notification-settings', (req, res) => {
  const s = settingsStmt.get();
  const subscriptions = db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n;
  res.json({ ...s, enabled: Boolean(s.enabled), subscriptions, pushReady });
});

app.put('/api/notification-settings', (req, res) => {
  const { enabled, start_time: startTime, interval_minutes: interval } = req.body ?? {};
  if (typeof enabled !== 'boolean') return badRequest(res, '알림 켜기 값이 올바르지 않습니다.');
  if (typeof startTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
    return badRequest(res, '시작 시간은 HH:MM 형식으로 입력해 주세요.');
  }
  if (!Number.isInteger(interval) || interval < 1 || interval > 1440) {
    return badRequest(res, '간격은 1~1440분 사이로 입력해 주세요.');
  }
  db.prepare(`
    UPDATE notification_settings
    SET enabled = ?, start_time = ?, interval_minutes = ?, updated_at = datetime('now', 'localtime')
    WHERE id = 1
  `).run(enabled ? 1 : 0, startTime, interval);
  lastSentAt = null; // 설정을 바꾸면 간격을 처음부터 다시 센다
  res.status(204).end();
});

// 오늘 아직 안 한 할 일
function undoneToday() {
  return db.prepare(`
    SELECT t.title FROM todos t
    WHERE ((t.type = 'dated' AND t.due_date = :d)
        OR (t.type = 'daily' AND substr(t.created_at, 1, 10) <= :d))
      AND NOT EXISTS (SELECT 1 FROM completions c WHERE c.todo_id = t.id AND c.done_date = :d)
    ORDER BY t.type, t.id
  `).all({ d: localDate() }).map((r) => r.title);
}

// 등록된 모든 브라우저로 알림을 보낸다. 사라진 구독(404, 410)은 지운다.
async function sendToAll(payload) {
  const subs = db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions').all();
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 60 * 30 },
      );
      sent += 1;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(s.endpoint);
      } else {
        console.error('푸시 전송 실패:', err.statusCode ?? err.message);
      }
    }
  }
  return { sent, total: subs.length };
}

function reminderPayload(titles) {
  const preview = titles.slice(0, 3).join(', ') + (titles.length > 3 ? ` 외 ${titles.length - 3}개` : '');
  return { title: `오늘 안 한 일이 ${titles.length}개 남았어요`, body: preview, url: '/' };
}

// 테스트 알림: 설정과 상관없이 지금 바로 보낸다
app.post('/api/push/test', requirePush, async (req, res) => {
  const titles = undoneToday();
  const payload = titles.length
    ? reminderPayload(titles)
    : { title: '테스트 알림', body: '오늘 할 일을 모두 끝냈어요.', url: '/' };
  res.json(await sendToAll(payload));
});

// 스케줄러: 30초마다 확인해서, 조건이 맞으면 알림을 보낸다
//   1) 알림이 켜져 있고  2) 지금이 시작 시간 이후이고
//   3) 오늘 안 한 일이 있고  4) 마지막으로 보낸 뒤 간격만큼 지났으면
let lastSentAt = null; // 마지막으로 보낸 시각 (서버를 다시 켜면 처음부터 센다)

async function checkReminder(now = new Date()) {
  if (!pushReady) return;
  const s = settingsStmt.get();
  if (!s.enabled) return;

  const hhmm = now.toTimeString().slice(0, 5);
  if (hhmm < s.start_time) return;

  if (lastSentAt && localDate(lastSentAt) !== localDate(now)) lastSentAt = null; // 날짜가 바뀌면 초기화
  if (lastSentAt && now - lastSentAt < s.interval_minutes * 60 * 1000) return;

  const titles = undoneToday();
  if (titles.length === 0) return;

  lastSentAt = now;
  const result = await sendToAll(reminderPayload(titles));
  console.log(`[알림] ${hhmm} 남은 할 일 ${titles.length}개, ${result.sent}/${result.total}곳에 보냄`);
}

setInterval(() => checkReminder().catch((e) => console.error(e)), 30 * 1000);

// ---------- 오류 처리 ----------
app.use('/api', (req, res) => res.status(404).json({ error: '없는 API입니다.' }));

app.use((err, req, res, next) => {
  if (err instanceof ValidationError) return badRequest(res, err.message);
  console.error(err);
  // 내부 오류 내용은 화면에 보내지 않는다
  res.status(err.status === 400 ? 400 : 500).json({ error: '요청을 처리하지 못했습니다.' });
});

// 내 컴퓨터에서만 접속되도록 127.0.0.1에만 연다
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Todo 앱 실행 중: http://localhost:${PORT}`);
});
