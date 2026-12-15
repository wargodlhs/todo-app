// 화면 코드: DB에 직접 접근하지 않고, 백엔드 API(/api/...)에만 요청한다.

const $ = (sel) => document.querySelector(sel);

function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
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

    const title = document.createElement('span');
    title.textContent = todo.title; // textContent라서 입력한 HTML이 실행되지 않는다

    const del = document.createElement('button');
    del.className = 'delete';
    del.textContent = '삭제';
    del.addEventListener('click', () => removeTodo(todo.id));

    li.append(check, title, del);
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

async function removeTodo(id) {
  try {
    await api('DELETE', `/api/todos/${id}`);
    showError();
  } catch (e) {
    showError(e.message);
  }
  await loadTodos();
}

$('#add-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#title');
  const title = input.value.trim();
  if (!title) return showError('할 일을 입력해 주세요.');
  try {
    await api('POST', '/api/todos', { title });
    input.value = '';
    showError();
    await loadTodos();
  } catch (err) {
    showError(err.message);
  }
});

$('#today').textContent = new Date().toLocaleDateString('ko-KR', {
  year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
});

loadTodos().catch((e) => showError(e.message));
