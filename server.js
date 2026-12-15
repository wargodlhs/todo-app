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

  const { type } = body;
  if (type !== 'daily' && type !== 'dated') {
    throw new ValidationError('종류는 매일 또는 특정일 중에서 골라 주세요.');
  }
  // 특정일 할 일은 날짜가 꼭 있어야 하고, 매일 하는 일은 날짜를 저장하지 않는다
  const dueDate = type === 'dated' ? body.due_date : null;
  if (type === 'dated' && !isValidDate(dueDate)) {
    throw new ValidationError('특정일 할 일은 날짜를 골라 주세요.');
  }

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
    SELECT t.id, t.title, t.type, t.due_date,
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

  const todo = db.prepare(
    'SELECT id, substr(created_at, 1, 10) AS created_date FROM todos WHERE id = ?'
  ).get(id);
  if (!todo) return res.status(404).json({ error: '할 일을 찾을 수 없습니다.' });

  const removed = transaction(() => {
    db.prepare(`
      UPDATE todos
      SET title = ?, type = ?, due_date = ?, updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(input.title, input.type, input.dueDate, id);

    // 바뀐 종류와 날짜의 규칙에 맞지 않는 완료 기록은 지운다
    //   특정일로 바꾸면: 새 날짜의 기록만 남긴다
    //   매일로 바꾸면: 만든 날부터 오늘까지의 기록만 남긴다
    const result = input.type === 'dated'
      ? db.prepare('DELETE FROM completions WHERE todo_id = ? AND done_date <> ?')
          .run(id, input.dueDate)
      : db.prepare('DELETE FROM completions WHERE todo_id = ? AND (done_date < ? OR done_date > ?)')
          .run(id, todo.created_date, localDate());

    replaceTags(id, input.tags);
    return result.changes;
  });

  res.json({ removedCompletions: Number(removed) });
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
