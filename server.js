// 백엔드: 화면의 요청을 받아 검증하고, DB에 읽고 쓰고, 결과를 응답한다.
const path = require('node:path');
const express = require('express');
const db = require('./db');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- 검증 도우미 ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

// ---------- 할 일 API ----------

// 목록 보기(Read): 그 날짜에 보여야 할 할 일과 그날의 완료 여부
//   특정일 할 일은 due_date가 그 날짜인 것,
//   매일 하는 일은 그 날짜 이전(당일 포함)에 만든 것
app.get('/api/todos', (req, res) => {
  const date = req.query.date ?? localDate();
  if (!isValidDate(date)) return badRequest(res, '날짜 형식이 올바르지 않습니다.');

  const rows = db.prepare(`
    SELECT t.id, t.title, t.type, t.due_date,
           EXISTS (SELECT 1 FROM completions c
                   WHERE c.todo_id = t.id AND c.done_date = :date) AS done
    FROM todos t
    WHERE (t.type = 'dated' AND t.due_date = :date)
       OR (t.type = 'daily' AND substr(t.created_at, 1, 10) <= :date)
    ORDER BY done, t.type, t.id
  `).all({ date });

  res.json(rows.map((r) => ({ ...r, done: Boolean(r.done) })));
});

// 추가(Create)
app.post('/api/todos', (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (title.length < 1 || title.length > 200) {
    return badRequest(res, '할 일은 1~200자로 입력해 주세요.');
  }

  const { type } = req.body;
  if (type !== 'daily' && type !== 'dated') {
    return badRequest(res, '종류는 매일 또는 특정일 중에서 골라 주세요.');
  }
  // 특정일 할 일은 날짜가 꼭 있어야 하고, 매일 하는 일은 날짜를 저장하지 않는다
  const dueDate = type === 'dated' ? req.body.due_date : null;
  if (type === 'dated' && !isValidDate(dueDate)) {
    return badRequest(res, '특정일 할 일은 날짜를 골라 주세요.');
  }

  const result = db.prepare(
    'INSERT INTO todos (title, type, due_date) VALUES (?, ?, ?)'
  ).run(title, type, dueDate);

  res.status(201).json({ id: Number(result.lastInsertRowid) });
});

// 완료 표시(Update): 그 날짜의 완료 기록을 넣거나 뺀다
app.put('/api/todos/:id/done', (req, res) => {
  const id = parseId(req.params.id);
  const { date, done } = req.body ?? {};
  if (!id) return badRequest(res, '잘못된 할 일 번호입니다.');
  if (!isValidDate(date)) return badRequest(res, '날짜 형식이 올바르지 않습니다.');
  if (typeof done !== 'boolean') return badRequest(res, '완료 여부가 올바르지 않습니다.');

  const todo = db.prepare(
    'SELECT id, type, due_date, substr(created_at, 1, 10) AS created_date FROM todos WHERE id = ?'
  ).get(id);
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

// ---------- 오류 처리 ----------
app.use('/api', (req, res) => res.status(404).json({ error: '없는 API입니다.' }));

app.use((err, req, res, next) => {
  console.error(err);
  // 내부 오류 내용은 화면에 보내지 않는다
  res.status(err.status === 400 ? 400 : 500).json({ error: '요청을 처리하지 못했습니다.' });
});

// 내 컴퓨터에서만 접속되도록 127.0.0.1에만 연다
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Todo 앱 실행 중: http://localhost:${PORT}`);
});
