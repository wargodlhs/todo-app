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

// "운동, 건강" → ['운동', '건강']
function parseTags(text) {
  return text.split(',').map((t) => t.trim()).filter(Boolean);
}

function el(tag, props = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const state = { date: localDate(), tag: null, editingId: null, query: '', highlightId: null };

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    showAuth(); // 세션이 끝났으면 로그인 화면으로
    throw new Error('로그인이 필요합니다.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || '요청에 실패했습니다.');
  }
  return res.status === 204 ? null : res.json();
}

// 안내 문구: 오류는 빨간색(error), 일반 안내는 중립색(info)으로 구분한다
//   action을 주면 문구 뒤에 바로가기 버튼을 붙인다 ({ label, onClick })
function showMessage(message, kind = 'info', action) {
  const box = $('#message');
  box.textContent = message || '';
  box.className = message ? kind : '';
  if (message && action) {
    const link = el('button', { type: 'button', className: 'link', textContent: action.label });
    link.addEventListener('click', action.onClick);
    box.append(' ', link);
  }
}
const showError = (message) => showMessage(message, 'error');
const showInfo = (message, action) => showMessage(message, 'info', action);

async function refresh() {
  try {
    await Promise.all([loadTags(), loadSummary(), state.query ? loadResults() : loadTodos()]);
  } catch (e) {
    showError(e.message);
  }
}

// ---------- 개수 요약과 일주일 띠 ----------
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

async function loadSummary() {
  const { day, week, allTodos } = await api('GET', `/api/summary?date=${state.date}`);

  // A. 개수 요약 한 줄
  $('#summary').textContent = day.total
    ? `이 날짜 ${day.total}개 (완료 ${day.done}) / 전체 할 일 ${allTodos}개`
    : `이 날짜 0개 / 전체 할 일 ${allTodos}개`;

  // C. 일주일 띠: 숫자는 그날의 특정일 할 일 수 (매일 하는 일은 날마다 같아서 뺀다)
  const today = localDate();
  const strip = $('#week');
  strip.replaceChildren();
  for (const d of week) {
    const dt = new Date(d.date + 'T00:00:00');
    const allDone = d.dated > 0 && d.datedDone === d.dated;
    const btn = el('button', { type: 'button', className: 'day' }, [
      el('small', { className: 'dow', textContent: WEEKDAYS[dt.getDay()] }),
      el('span', { className: 'dom', textContent: String(dt.getDate()) }),
      el('small', { className: 'count', textContent: d.dated ? String(d.dated) : '·' }),
    ]);
    btn.classList.toggle('selected', d.date === state.date);
    btn.classList.toggle('today', d.date === today);
    btn.classList.toggle('has', d.dated > 0);
    btn.classList.toggle('all-done', allDone);
    btn.classList.toggle('weekend', dt.getDay() === 0 || dt.getDay() === 6);
    btn.setAttribute('aria-label',
      `${dt.getMonth() + 1}월 ${dt.getDate()}일 ${WEEKDAYS[dt.getDay()]}요일, 특정일 할 일 ${d.dated}개${allDone ? ', 모두 완료' : ''}`);
    btn.addEventListener('click', () => setViewDate(d.date));
    strip.append(btn);
  }
}

// ---------- 검색 ----------
// 검색어가 있으면 날짜 목록 대신 검색 결과를 보여 준다
function setQuery(q) {
  state.query = q.trim();
  $('#results-section').hidden = !state.query;
  $('#list-section').hidden = Boolean(state.query);
  refresh();
}

let searchTimer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => setQuery(e.target.value), 250); // 입력이 멈추면 검색
});
$('#search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.target.value = ''; setQuery(''); }
});

function scheduleLabel(todo) {
  return todo.type === 'daily'
    ? `${todo.created_date.slice(5).replace('-', '/')}부터 매일`
    : todo.due_date.replace(/-/g, '/');
}

async function loadResults() {
  const query = new URLSearchParams({ q: state.query });
  if (state.tag) query.set('tag', state.tag);
  const results = await api('GET', `/api/search?${query}`);

  $('#results-label').textContent = results.length
    ? `'${state.query}' 검색 결과 ${results.length}개${results.length === 50 ? ' (최대 50개까지 표시)' : ''}`
    : `'${state.query}'에 맞는 할 일이 없습니다.`;

  const list = $('#results');
  list.replaceChildren();
  for (const todo of results) {
    const badge = el('small', {
      className: `badge static ${todo.type}`,
      textContent: todo.type === 'daily' ? '매일' : '특정일',
    });
    const body = el('div', { className: 'body' }, [el('span', { textContent: todo.title })]);
    if (todo.tags.length) {
      body.append(el('div', { className: 'tags' },
        todo.tags.map((t) => el('small', { className: 'tag', textContent: `#${t.name}` }))));
    }
    const when = el('small', { className: 'when', textContent: scheduleLabel(todo) });

    // 결과를 누르면 그 할 일이 보이는 날짜로 이동한다 (매일 하는 일은 오늘)
    const go = el('button', { type: 'button', className: 'result' }, [badge, body, when]);
    go.setAttribute('aria-label', `${todo.title}, ${scheduleLabel(todo)}, 이 날짜로 이동`);
    go.addEventListener('click', () => openResult(todo));

    list.append(el('li', {}, [go]));
  }
}

function openResult(todo) {
  $('#search').value = '';
  state.query = '';
  $('#results-section').hidden = true;
  $('#list-section').hidden = false;
  state.highlightId = todo.id;
  setViewDate(todo.type === 'daily' ? localDate() : todo.due_date);
}

// ---------- 날짜 이동 ----------
function setViewDate(date) {
  state.date = date;
  state.editingId = null;
  showMessage(''); // 다른 날짜로 가면 이전 안내 문구는 지운다
  $('#view-date').value = date;
  $('#due-date').value = date; // 새 특정일 할 일의 기본 날짜 = 보고 있는 날짜

  const today = localDate();
  const label = new Date(date + 'T00:00:00').toLocaleDateString('ko-KR', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
  });
  $('#view-label').textContent = date === today ? `${label} (오늘)` : label;
  refresh();
}

$('#prev-day').addEventListener('click', () => setViewDate(shiftDate(state.date, -1)));
$('#next-day').addEventListener('click', () => setViewDate(shiftDate(state.date, 1)));
$('#go-today').addEventListener('click', () => setViewDate(localDate()));
$('#view-date').addEventListener('change', (e) => {
  if (e.target.value) setViewDate(e.target.value);
});

// ---------- 태그 막대 (거르기, 삭제) ----------
async function loadTags() {
  const tags = await api('GET', '/api/tags');
  if (state.tag && !tags.some((t) => t.id === state.tag)) state.tag = null;

  const bar = $('#tag-bar');
  bar.replaceChildren();
  if (tags.length === 0) return;

  const chip = (label, id) => {
    const b = el('button', { type: 'button', className: 'chip', textContent: label });
    b.classList.toggle('active', state.tag === id);
    b.addEventListener('click', () => { state.tag = id; refresh(); });
    return b;
  };

  bar.append(chip('전체', null));
  for (const t of tags) bar.append(chip(`${t.name} ${t.count}`, t.id));

  if (state.tag) {
    const selected = tags.find((t) => t.id === state.tag);
    const del = el('button', { type: 'button', className: 'chip danger', textContent: '이 태그 삭제' });
    del.addEventListener('click', () => removeTag(selected));
    bar.append(del);
  }
}

async function removeTag(tag) {
  if (!confirm(`'${tag.name}' 태그를 삭제할까요? 할 일은 남고 태그만 떨어집니다.`)) return;
  try {
    await api('DELETE', `/api/tags/${tag.id}`);
    state.tag = null;
    showError();
  } catch (e) {
    showError(e.message);
  }
  await refresh();
}

// ---------- 목록 ----------
async function loadTodos() {
  const query = new URLSearchParams({ date: state.date });
  if (state.tag) query.set('tag', state.tag);
  const todos = await api('GET', `/api/todos?${query}`);

  const list = $('#list');
  list.replaceChildren();
  for (const todo of todos) {
    list.append(todo.id === state.editingId ? renderEditor(todo) : renderItem(todo));
  }
  $('#empty').hidden = todos.length > 0;

  // 검색 결과에서 넘어온 할 일은 잠깐 강조해서 보여 준다
  if (state.highlightId) {
    const target = list.querySelector(`li[data-id="${state.highlightId}"]`);
    state.highlightId = null;
    if (target) {
      target.classList.add('highlight');
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setTimeout(() => target.classList.remove('highlight'), 2000);
    }
  }
}

function renderItem(todo) {
  const li = el('li');
  li.dataset.id = todo.id;
  li.classList.toggle('done', todo.done);

  const check = el('input', { type: 'checkbox', checked: todo.done });
  check.addEventListener('change', () => toggleDone(todo.id, check.checked));

  // 종류 배지는 버튼: 누르면 매일 ↔ 특정일로 바뀐다
  const nextLabel = todo.type === 'daily' ? '특정일' : '매일';
  const badge = el('button', {
    type: 'button',
    className: `badge ${todo.type}`,
    textContent: todo.type === 'daily' ? '매일' : '특정일',
    title: `누르면 ${nextLabel}(으)로 바뀝니다`,
  });
  badge.setAttribute('aria-label', `${badge.textContent}, 누르면 ${nextLabel}(으)로 바뀝니다`);
  badge.addEventListener('click', () => toggleType(todo));

  // textContent라서 입력한 HTML이 실행되지 않는다
  const body = el('div', { className: 'body' }, [el('span', { textContent: todo.title })]);
  if (todo.tags.length) {
    body.append(el('div', { className: 'tags' },
      todo.tags.map((t) => el('small', { className: 'tag', textContent: `#${t.name}` }))));
  }

  const edit = el('button', { className: 'small', textContent: '수정' });
  edit.addEventListener('click', () => { state.editingId = todo.id; loadTodos(); });

  const del = el('button', { className: 'small danger', textContent: '삭제' });
  del.addEventListener('click', () => removeTodo(todo));

  li.append(check, badge, body, edit, del);
  return li;
}

// 수정 모드: 제목, 종류(매일/특정일), 날짜, 태그를 바꾼다
function renderEditor(todo) {
  const name = `edit-type-${todo.id}`;
  const title = el('input', { type: 'text', value: todo.title, maxLength: 200 });
  const daily = el('input', { type: 'radio', name, value: 'daily', checked: todo.type === 'daily' });
  const dated = el('input', { type: 'radio', name, value: 'dated', checked: todo.type === 'dated' });
  const date = el('input', { type: 'date', value: todo.due_date ?? state.date, hidden: todo.type === 'daily' });
  const tags = el('input', {
    type: 'text', value: todo.tags.map((t) => t.name).join(', '), placeholder: '태그 (쉼표로 구분)',
  });
  [daily, dated].forEach((r) => r.addEventListener('change', () => { date.hidden = daily.checked; }));

  const save = el('button', { type: 'submit', textContent: '저장' });
  const cancel = el('button', { type: 'button', className: 'small', textContent: '취소' });
  cancel.addEventListener('click', () => { state.editingId = null; loadTodos(); });

  const form = el('form', { className: 'editor' }, [
    title,
    el('div', { className: 'add-options' }, [
      el('label', {}, [dated, ' 특정일']),
      el('label', {}, [daily, ' 매일']),
      date,
    ]),
    tags,
    el('div', { className: 'editor-actions' }, [cancel, save]),
  ]);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = daily.checked ? 'daily' : 'dated';
    const dueDate = type === 'dated' ? date.value : null;
    if (!title.value.trim()) return showError('할 일을 입력해 주세요.');
    if (type === 'dated' && !dueDate) return showError('날짜를 골라 주세요.');

    // 종류나 날짜가 바뀌면 새 규칙에 맞지 않는 완료 기록이 지워지므로 먼저 묻는다
    const scheduleChanged = type !== todo.type || dueDate !== todo.due_date;
    if (scheduleChanged && !confirm('종류나 날짜를 바꾸면 새 규칙에 맞지 않는 완료 기록이 지워집니다. 저장할까요?')) {
      return;
    }

    try {
      const result = await api('PUT', `/api/todos/${todo.id}`, {
        title: title.value, type, due_date: dueDate ?? undefined, tags: parseTags(tags.value),
      });
      state.editingId = null;
      showInfo(result.removedCompletions
        ? `저장했습니다. 맞지 않는 완료 기록 ${result.removedCompletions}개를 지웠습니다.` : '');
    } catch (err) {
      showError(err.message);
    }
    await refresh();
  });

  const li = el('li', { className: 'editing' }, [form]);
  setTimeout(() => title.focus());
  return li;
}

// 배지 클릭으로 종류 전환
//   매일 → 특정일: 지금 보고 있는 날짜로 잡는다
//   특정일 → 매일: 날짜를 비운다
//   지워질 완료 기록이 있을 때만 먼저 묻는다
async function toggleType(todo) {
  const type = todo.type === 'daily' ? 'dated' : 'daily';
  const dueDate = type === 'dated' ? state.date : null;
  const query = new URLSearchParams({ type });
  if (dueDate) query.set('due_date', dueDate);

  try {
    const { removeCount } = await api('GET', `/api/todos/${todo.id}/schedule-preview?${query}`);
    const label = type === 'daily' ? '매일' : `특정일(${dueDate})`;
    if (removeCount > 0 && !confirm(`'${todo.title}'을(를) ${label}(으)로 바꾸면 완료 기록 ${removeCount}개가 지워집니다. 바꿀까요?`)) {
      return;
    }

    const result = await api('PATCH', `/api/todos/${todo.id}/schedule`, {
      type, due_date: dueDate ?? undefined,
    });

    const notes = [`'${todo.title}'을(를) ${label}(으)로 바꿨습니다.`];
    if (result.removedCompletions) notes.push(`완료 기록 ${result.removedCompletions}개를 지웠습니다.`);
    // 매일 하는 일은 만든 날부터 보이므로, 그 이전 날짜 화면에서는 사라진다
    if (type === 'daily' && state.date < result.createdDate) {
      notes.push(`매일 하는 일은 만든 날(${result.createdDate})부터 보입니다.`);
    }
    showInfo(notes.join(' '));
  } catch (e) {
    showError(e.message);
  }
  await refresh();
}

async function toggleDone(id, done) {
  try {
    await api('PUT', `/api/todos/${id}/done`, { date: state.date, done });
    showError();
  } catch (e) {
    showError(e.message);
  }
  await refresh();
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
  await refresh();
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
    const { id } = await api('POST', '/api/todos', {
      title,
      type,
      due_date: type === 'dated' ? dueDate : undefined,
      tags: parseTags($('#tags').value),
    });
    input.value = '';
    $('#tags').value = '';

    // B. 보고 있는 날짜에 안 보이는 곳에 추가했으면 알려 주고, 바로 갈 수 있게 한다
    const today = localDate();
    const target = type === 'dated' ? dueDate : today;
    const visibleHere = type === 'dated' ? dueDate === state.date : today <= state.date;
    if (visibleHere) {
      showMessage('');
    } else {
      const where = type === 'dated'
        ? `${dueDate.slice(5).replace('-', '/')}에`
        : `매일 하는 일로(오늘부터 보임)`;
      showInfo(`'${title}'을(를) ${where} 추가했습니다.`, {
        label: '그 날짜로 이동',
        onClick: () => { state.highlightId = id; setViewDate(target); },
      });
    }
  } catch (err) {
    showError(err.message);
  }
  await refresh();
});

// ---------- 알림 설정 ----------
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

// 공개 키(base64url)를 브라우저가 요구하는 바이트 배열로 바꾼다
function urlBase64ToUint8Array(base64) {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  if (!pushSupported) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

async function loadNotifySettings() {
  const s = await api('GET', '/api/notification-settings');
  $('#notify-enabled').checked = s.enabled;
  $('#notify-start').value = s.start_time;
  $('#notify-interval').value = s.interval_minutes;

  const sub = await currentSubscription().catch(() => null);
  let status;
  if (!s.pushReady) status = '서버에 푸시 키가 없습니다 (.env 확인)';
  else if (!pushSupported) status = '이 브라우저는 푸시 알림을 지원하지 않습니다';
  else if (Notification.permission === 'denied') status = '알림 권한이 차단되어 있습니다 (브라우저 설정에서 허용)';
  else if (sub) status = '알림 받는 중';
  else status = '알림 받지 않음';
  $('#push-status').textContent = status;

  const canUse = s.pushReady && pushSupported && Notification.permission !== 'denied';
  $('#push-subscribe').hidden = !canUse || Boolean(sub);
  $('#push-unsubscribe').hidden = !sub;
  $('#push-test').disabled = !s.pushReady || s.subscriptions === 0;
}

$('#push-subscribe').addEventListener('click', async () => {
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('알림 권한을 허용해야 받을 수 있습니다.');

    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const { publicKey } = await api('GET', '/api/push/public-key');
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    await api('POST', '/api/push/subscribe', sub.toJSON());
    showInfo('이 브라우저에서 알림을 받습니다.');
  } catch (e) {
    showError(e.message);
  }
  await loadNotifySettings().catch((e) => showError(e.message));
});

$('#push-unsubscribe').addEventListener('click', async () => {
  try {
    const sub = await currentSubscription();
    if (sub) {
      await api('DELETE', '/api/push/subscribe', { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    showInfo('이 브라우저에서 알림을 받지 않습니다.');
  } catch (e) {
    showError(e.message);
  }
  await loadNotifySettings().catch((e) => showError(e.message));
});

$('#push-test').addEventListener('click', async () => {
  try {
    const { sent, total } = await api('POST', '/api/push/test');
    showInfo(`테스트 알림을 ${total}곳 중 ${sent}곳에 보냈습니다.`);
  } catch (e) {
    showError(e.message);
  }
});

$('#notify-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const interval = Number($('#notify-interval').value);
  if (!$('#notify-start').value) return showError('시작 시간을 입력해 주세요.');
  if (!Number.isInteger(interval) || interval < 1 || interval > 1440) {
    return showError('간격은 1~1440분 사이로 입력해 주세요.');
  }
  try {
    await api('PUT', '/api/notification-settings', {
      enabled: $('#notify-enabled').checked,
      start_time: $('#notify-start').value,
      interval_minutes: interval,
    });
    showInfo($('#notify-enabled').checked
      ? `알림을 켰습니다. ${$('#notify-start').value}부터 ${interval}분마다 확인합니다.`
      : '알림을 껐습니다.');
  } catch (err) {
    showError(err.message);
  }
});

// ---------- 로그인 ----------
function showAuth() {
  $('#app').hidden = true;
  $('#auth').hidden = false;
  $('#auth-email').focus();
}

function showApp(email) {
  $('#auth').hidden = true;
  $('#app').hidden = false;
  $('#account-email').textContent = email;
  loadNotifySettings().catch((e) => showError(e.message));
  setViewDate(localDate());
}

function migratedMessage(migrated) {
  if (!migrated) return '';
  if (migrated.error) return '로컬 데이터를 옮기지 못했습니다. 서버 로그를 확인해 주세요.';
  return `내 컴퓨터(todo.db)의 할 일 ${migrated.todos}개와 완료 기록 ${migrated.completions}개를 이 계정으로 옮겼습니다.`;
}

async function submitAuth(kind) {
  const email = $('#auth-email').value.trim();
  const password = $('#auth-password').value;
  const box = $('#auth-message');
  if (!email || password.length < 8) {
    box.textContent = '이메일과 8자 이상의 비밀번호를 입력해 주세요.';
    return;
  }
  try {
    const res = await api('POST', `/api/auth/${kind}`, { email, password });
    if (res?.needsConfirm) {
      box.textContent = res.message;
      return;
    }
    box.textContent = '';
    $('#auth-password').value = '';
    showApp(res.email);
    const note = migratedMessage(res.migrated);
    if (note) showInfo(note);
  } catch (e) {
    box.textContent = e.message;
  }
}

$('#auth-form').addEventListener('submit', (e) => { e.preventDefault(); submitAuth('login'); });
$('#signup').addEventListener('click', () => submitAuth('signup'));
$('#logout').addEventListener('click', async () => {
  await api('POST', '/api/auth/logout').catch(() => {});
  showAuth();
});

// 처음 열 때: 로그인되어 있으면 앱, 아니면 로그인 화면
api('GET', '/api/auth/me')
  .then((me) => showApp(me.email))
  .catch(() => showAuth());
