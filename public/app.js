// 화면 코드: DB에 직접 접근하지 않고, 백엔드 API(/api/...)에만 요청한다.

const $ = (sel) => document.querySelector(sel);

function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function shiftDate(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return localDate(d);
}

const state = { date: localDate() };

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || '요청에 실패했습니다.');
  }
  return res.status === 204 ? null : res.json();
}

function showError(message) {
  $('#error').textContent = message || '';
}

// ---------- 날짜 이동 ----------
function setViewDate(date) {
  state.date = date;
  $('#view-date').value = date;
  $('#due-date').value = date; // 새 특정일 할 일의 기본 날짜 = 보고 있는 날짜

  const today = localDate();
  const label = new Date(date + 'T00:00:00').toLocaleDateString('ko-KR', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
  });
  $('#view-label').textContent = date === today ? `${label} (오늘)` : label;
  loadTodos().catch((e) => showError(e.message));
}

$('#prev-day').addEventListener('click', () => setViewDate(shiftDate(state.date, -1)));
$('#next-day').addEventListener('click', () => setViewDate(shiftDate(state.date, 1)));
$('#go-today').addEventListener('click', () => setViewDate(localDate()));
$('#view-date').addEventListener('change', (e) => {
  if (e.target.value) setViewDate(e.target.value);
});

// ---------- 목록 ----------
async function loadTodos() {
  const todos = await api('GET', `/api/todos?date=${state.date}`);
  const list = $('#list');
  list.replaceChildren();

  for (const todo of todos) {
    const li = document.createElement('li');
    li.classList.toggle('done', todo.done);

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = todo.done;
    check.addEventListener('change', () => toggleDone(todo.id, check.checked));

    const badge = document.createElement('small');
    badge.className = `badge ${todo.type}`;
    badge.textContent = todo.type === 'daily' ? '매일' : '특정일';

    const title = document.createElement('span');
    title.textContent = todo.title; // textContent라서 입력한 HTML이 실행되지 않는다

    const del = document.createElement('button');
    del.className = 'delete';
    del.textContent = '삭제';
    del.addEventListener('click', () => removeTodo(todo));

    li.append(check, badge, title, del);
    list.append(li);
  }
  $('#empty').hidden = todos.length > 0;
}

async function toggleDone(id, done) {
  try {
    await api('PUT', `/api/todos/${id}/done`, { date: state.date, done });
    showError();
  } catch (e) {
    showError(e.message);
  }
  await loadTodos();
}

async function removeTodo(todo) {
  // 매일 하는 일은 지우면 모든 날짜의 완료 기록도 함께 사라지므로 한 번 더 묻는다
  if (todo.type === 'daily' && !confirm(`'${todo.title}'을(를) 삭제하면 모든 날짜의 완료 기록도 사라집니다. 삭제할까요?`)) {
    return;
  }
  try {
    await api('DELETE', `/api/todos/${todo.id}`);
    showError();
  } catch (e) {
    showError(e.message);
  }
  await loadTodos();
}

// ---------- 추가 ----------
function selectedType() {
  return document.querySelector('input[name="type"]:checked').value;
}

document.querySelectorAll('input[name="type"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    $('#due-date').hidden = selectedType() === 'daily';
  });
});

$('#add-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#title');
  const title = input.value.trim();
  const type = selectedType();
  const dueDate = $('#due-date').value;

  if (!title) return showError('할 일을 입력해 주세요.');
  if (type === 'dated' && !dueDate) return showError('날짜를 골라 주세요.');

  try {
    await api('POST', '/api/todos', {
      title,
      type,
      due_date: type === 'dated' ? dueDate : undefined,
    });
    input.value = '';
    showError();
    await loadTodos();
  } catch (err) {
    showError(err.message);
  }
});

setViewDate(state.date);
