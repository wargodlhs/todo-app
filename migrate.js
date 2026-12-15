// 로컬 SQLite(todo.db)의 데이터를 처음 로그인한 계정의 Supabase 로 한 번만 옮긴다.
//   - todo.db 가 있고, 아직 옮긴 적이 없고(.migrated.json 없음), 그 계정에 할 일이 0개일 때만 옮긴다.
//   - 옮긴 뒤에도 todo.db 는 지우지 않는다 (백업).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_FILE = path.join(__dirname, 'todo.db');
const MARKER = path.join(__dirname, '.migrated.json');

async function migrateIfNeeded(sb, userId) {
  if (!fs.existsSync(DB_FILE) || fs.existsSync(MARKER)) return null;

  const { count, error: countError } = await sb.from('todos').select('id', { count: 'exact', head: true });
  if (countError) throw countError;
  if (count > 0) return null;

  const local = new DatabaseSync(DB_FILE, { readOnly: true });
  const todos = local.prepare('SELECT id, title, type, due_date, substr(created_at, 1, 10) AS created_on FROM todos ORDER BY id').all();
  const tagsOf = local.prepare(
    'SELECT g.name FROM todo_tags x JOIN tags g ON g.id = x.tag_id WHERE x.todo_id = ?'
  );
  const doneOf = local.prepare('SELECT done_date FROM completions WHERE todo_id = ?');
  const settings = local.prepare(
    'SELECT enabled, start_time, interval_minutes FROM notification_settings WHERE id = 1'
  ).get();

  let movedTodos = 0;
  let movedCompletions = 0;
  for (const t of todos) {
    const { data: newId, error } = await sb.rpc('create_todo', {
      p_title: t.title,
      p_type: t.type,
      p_due_date: t.due_date,
      p_created_on: t.created_on,
      p_tags: tagsOf.all(t.id).map((r) => r.name),
    });
    if (error) throw error;
    movedTodos += 1;

    const rows = doneOf.all(t.id).map((r) => ({ todo_id: newId, done_date: r.done_date }));
    if (rows.length) {
      const { error: doneError } = await sb.from('completions').insert(rows);
      if (doneError) throw doneError;
      movedCompletions += rows.length;
    }
  }

  if (settings) {
    await sb.from('notification_settings').upsert({
      enabled: Boolean(settings.enabled),
      start_time: settings.start_time,
      interval_minutes: settings.interval_minutes,
    }, { onConflict: 'user_id' });
  }
  local.close();

  const result = { todos: movedTodos, completions: movedCompletions };
  fs.writeFileSync(MARKER, JSON.stringify({ userId, at: new Date().toISOString(), ...result }, null, 2));
  return result;
}

module.exports = { migrateIfNeeded };
