// 백엔드: 화면의 요청을 받아 검증하고, Supabase(DB)에 읽고 쓰고, 결과를 응답한다.
//   - DB 에 접근하는 코드는 백엔드에만 있다. 화면은 이 서버의 /api 에만 요청한다.
//   - DB 요청은 로그인한 사용자의 토큰으로 보내므로, Supabase 의 RLS 가 "자기 데이터만" 허용한다.
const path = require('node:path');

// .env 의 비밀값을 process.env 로 읽는다. 키는 코드에 적지 않는다.
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch {
  console.warn('.env 파일이 없습니다. (.env.example 참고)');
}

const express = require('express');
const webpush = require('web-push');
const {
  authClient, userClient, createSession, freshSession, deleteSession, sessionIdsByUser,
} = require('./supabase');
const { migrateIfNeeded } = require('./migrate');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const COOKIE = 'sid';

// ---------- 보안 헤더 ----------
app.disable('x-powered-by'); // 서버 종류(Express)를 알리지 않는다
app.use((req, res, next) => {
  // CSP: 이 서버의 파일만 불러오고, 다른 사이트의 스크립트나 인라인 스크립트는 실행하지 않는다
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'", // 다른 사이트가 이 앱을 iframe 으로 띄우지 못한다 (클릭재킹 방지)
  ].join('; '));
  res.setHeader('X-Frame-Options', 'DENY');           // 오래된 브라우저용 iframe 차단
  res.setHeader('X-Content-Type-Options', 'nosniff'); // 파일 종류를 추측해서 실행하지 않게
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- 검증 도우미 ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TAGS = 10;

function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00');
  return !Number.isNaN(d.getTime()) && localDate(d) === s;
}

function parseId(raw) {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

class ValidationError extends Error {}
class NotFoundError extends Error {}

function check(cond, message) {
  if (!cond) throw new ValidationError(message);
}

function validateSchedule(body) {
  const { type } = body ?? {};
  check(type === 'daily' || type === 'dated', '종류는 매일 또는 특정일 중에서 골라 주세요.');
  const dueDate = type === 'dated' ? body.due_date : null;
  check(type === 'daily' || isValidDate(dueDate), '특정일 할 일은 날짜를 골라 주세요.');
  return { type, dueDate };
}

function validateTodoInput(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  check(title.length >= 1 && title.length <= 200, '할 일은 1~200자로 입력해 주세요.');
  const { type, dueDate } = validateSchedule(body);

  const rawTags = body.tags ?? [];
  check(Array.isArray(rawTags) && rawTags.every((t) => typeof t === 'string'), '태그 형식이 올바르지 않습니다.');
  const tags = [...new Set(rawTags.map((t) => t.trim()).filter(Boolean))];
  check(tags.length <= MAX_TAGS, `태그는 ${MAX_TAGS}개까지 붙일 수 있습니다.`);
  check(tags.every((t) => t.length <= 30), '태그는 30자 이내로 입력해 주세요.');
  return { title, type, dueDate, tags };
}

function optionalTag(raw) {
  if (raw === undefined || raw === '') return null;
  const tag = parseId(raw);
  check(tag, '잘못된 태그 번호입니다.');
  return tag;
}

// Supabase 응답에서 오류가 있으면 던지고, 없으면 data 를 돌려준다
function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

// DB 에서 받은 할 일을 화면이 쓰던 모양으로 맞춘다
const toClient = (t) => ({ ...t, created_date: t.created_on });

// ---------- 쿠키 ----------
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function setSessionCookie(res, sid) {
  // HttpOnly: 화면의 JS 가 읽지 못한다. SameSite=Lax: 다른 사이트에서 보낸 요청에는 붙지 않는다.
  res.setHeader('Set-Cookie', `${COOKIE}=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 7}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

// ---------- 로그인 확인 미들웨어 ----------
// 로그인한 요청에만 req.sb(그 사용자의 토큰을 실은 DB 클라이언트)를 붙인다
async function requireAuth(req, res, next) {
  const sid = readCookie(req, COOKIE);
  const session = sid ? await freshSession(sid) : null;
  if (!session) {
    clearSessionCookie(res);
    return res.status(401).json({ error: '로그인이 필요합니다.' });
  }
  req.sid = sid;
  req.user = { id: session.userId, email: session.email };
  req.sb = userClient(session.accessToken);
  next();
}

// ---------- 로그인 API ----------
function validateCredentials(body) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254, '이메일 형식이 올바르지 않습니다.');
  check(password.length >= 8 && password.length <= 72, '비밀번호는 8~72자로 입력해 주세요.');
  return { email, password };
}

// 로그인에 성공하면 세션을 만들고, 처음이면 로컬 데이터를 옮긴다
async function startSession(res, session) {
  const sid = createSession(session);
  setSessionCookie(res, sid);

  let migrated = null;
  try {
    migrated = await migrateIfNeeded(userClient(session.access_token), session.user.id);
  } catch (err) {
    console.error('로컬 데이터 옮기기 실패:', err.message);
    migrated = { error: true };
  }
  return { email: session.user.email, migrated };
}

// 가입 (비밀번호는 Supabase Auth 가 안전하게 저장한다. 직접 저장하지 않는다)
app.post('/api/auth/signup', async (req, res) => {
  const { email, password } = validateCredentials(req.body);
  const { data, error } = await authClient().auth.signUp({ email, password });
  if (error) return res.status(400).json({ error: authErrorMessage(error) });
  if (!data.session) {
    return res.status(202).json({ needsConfirm: true, message: '확인 메일을 보냈습니다. 메일의 링크를 누른 뒤 로그인해 주세요.' });
  }
  res.status(201).json(await startSession(res, data.session));
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = validateCredentials(req.body);
  const { data, error } = await authClient().auth.signInWithPassword({ email, password });
  if (error) return res.status(401).json({ error: authErrorMessage(error) });
  res.json(await startSession(res, data.session));
});

app.post('/api/auth/logout', async (req, res) => {
  const sid = readCookie(req, COOKIE);
  if (sid) await deleteSession(sid);
  clearSessionCookie(res);
  res.status(204).end();
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ email: req.user.email });
});

// 로그인 실패 이유를 너무 자세히 알려 주지 않는다 (어느 이메일이 가입됐는지 알 수 없게)
function authErrorMessage(error) {
  if (error.code === 'invalid_credentials') return '이메일 또는 비밀번호가 맞지 않습니다.';
  if (error.code === 'email_not_confirmed') return '메일 확인을 마친 뒤 로그인해 주세요.';
  if (error.code === 'user_already_exists') return '가입할 수 없는 이메일입니다. 로그인해 보세요.';
  if (error.code === 'weak_password') return '더 강한 비밀번호를 써 주세요.';
  if (error.status === 429) return '요청이 너무 많습니다. 잠시 뒤 다시 해 주세요.';
  return '로그인 처리에 실패했습니다.';
}

// 아래 API 는 모두 로그인이 필요하다
app.use('/api', requireAuth);

// ---------- 할 일 API ----------

// 목록 보기(Read): 그 날짜에 보이는 할 일과 완료 여부, 태그
app.get('/api/todos', async (req, res) => {
  const date = req.query.date ?? localDate();
  check(isValidDate(date), '날짜 형식이 올바르지 않습니다.');
  const tag = optionalTag(req.query.tag);

  const rows = unwrap(await req.sb.rpc('get_todos', { p_date: date, p_tag: tag }));
  res.json(rows.map(toClient));
});

// 추가(Create): 할 일과 태그를 한 트랜잭션(DB 함수)으로
app.post('/api/todos', async (req, res) => {
  const input = validateTodoInput(req.body);
  const id = unwrap(await req.sb.rpc('create_todo', {
    p_title: input.title,
    p_type: input.type,
    p_due_date: input.dueDate,
    p_created_on: localDate(),
    p_tags: input.tags,
  }));
  res.status(201).json({ id });
});

// 수정(Update): 제목, 종류, 날짜, 태그
app.put('/api/todos/:id', async (req, res) => {
  const id = parseId(req.params.id);
  check(id, '잘못된 할 일 번호입니다.');
  const input = validateTodoInput(req.body);

  const removed = unwrap(await req.sb.rpc('update_todo', {
    p_id: id, p_title: input.title, p_type: input.type, p_due_date: input.dueDate,
    p_tags: input.tags, p_today: localDate(),
  }));
  if (removed === null) throw new NotFoundError();
  res.json({ removedCompletions: removed });
});

// 종류 전환 미리 보기: 지워질 완료 기록 수
app.get('/api/todos/:id/schedule-preview', async (req, res) => {
  const id = parseId(req.params.id);
  check(id, '잘못된 할 일 번호입니다.');
  const { type, dueDate } = validateSchedule(req.query);

  const count = unwrap(await req.sb.rpc('preview_schedule', {
    p_id: id, p_type: type, p_due_date: dueDate, p_today: localDate(),
  }));
  if (count === null) throw new NotFoundError();
  res.json({ removeCount: count });
});

// 종류 전환: 종류와 날짜만 바꾼다
app.patch('/api/todos/:id/schedule', async (req, res) => {
  const id = parseId(req.params.id);
  check(id, '잘못된 할 일 번호입니다.');
  const { type, dueDate } = validateSchedule(req.body);

  const result = unwrap(await req.sb.rpc('change_schedule', {
    p_id: id, p_type: type, p_due_date: dueDate, p_today: localDate(),
  }));
  if (result === null) throw new NotFoundError();
  res.json({ removedCompletions: result.removed, createdDate: result.createdOn });
});

// 완료 표시(Update): 그 날짜의 완료 기록을 넣거나 뺀다
app.put('/api/todos/:id/done', async (req, res) => {
  const id = parseId(req.params.id);
  const { date, done } = req.body ?? {};
  check(id, '잘못된 할 일 번호입니다.');
  check(isValidDate(date), '날짜 형식이 올바르지 않습니다.');
  check(typeof done === 'boolean', '완료 여부가 올바르지 않습니다.');

  const todo = unwrap(await req.sb.from('todos')
    .select('id, type, due_date, created_on').eq('id', id).maybeSingle());
  if (!todo) throw new NotFoundError();

  // 완료 기록은 그 할 일이 보이는 날짜에만 남길 수 있다
  check(todo.type !== 'dated' || date === todo.due_date, '특정일 할 일은 그 날짜에만 완료 표시할 수 있습니다.');
  check(todo.type !== 'daily' || (date >= todo.created_on && date <= localDate()),
    '매일 하는 일은 만든 날부터 오늘까지만 완료 표시할 수 있습니다.');

  if (done) {
    unwrap(await req.sb.from('completions')
      .upsert({ todo_id: id, done_date: date }, { onConflict: 'todo_id,done_date', ignoreDuplicates: true }));
  } else {
    unwrap(await req.sb.from('completions').delete().eq('todo_id', id).eq('done_date', date));
  }
  res.status(204).end();
});

// 삭제(Delete): 완료 기록과 태그 연결은 FK 의 ON DELETE CASCADE 로 함께 지워진다
app.delete('/api/todos/:id', async (req, res) => {
  const id = parseId(req.params.id);
  check(id, '잘못된 할 일 번호입니다.');
  const rows = unwrap(await req.sb.from('todos').delete().eq('id', id).select('id'));
  if (rows.length === 0) throw new NotFoundError();
  res.status(204).end();
});

// ---------- 개수 요약, 검색, 태그 ----------
app.get('/api/summary', async (req, res) => {
  const date = req.query.date ?? localDate();
  check(isValidDate(date), '날짜 형식이 올바르지 않습니다.');
  res.json(unwrap(await req.sb.rpc('get_summary', { p_date: date })));
});

// 검색어는 DB 함수에 파라미터로 넘긴다 → SQL 주입 방지
app.get('/api/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  check(q.length >= 1 && q.length <= 50, '검색어는 1~50자로 입력해 주세요.');
  const tag = optionalTag(req.query.tag);
  const rows = unwrap(await req.sb.rpc('search_todos', { p_query: q, p_tag: tag }));
  res.json(rows.map(toClient));
});

app.get('/api/tags', async (req, res) => {
  const rows = unwrap(await req.sb.rpc('get_tags'));
  res.json(rows.map((r) => ({ ...r, count: Number(r.count) })));
});

app.delete('/api/tags/:id', async (req, res) => {
  const id = parseId(req.params.id);
  check(id, '잘못된 태그 번호입니다.');
  const rows = unwrap(await req.sb.from('tags').delete().eq('id', id).select('id'));
  if (rows.length === 0) throw new NotFoundError();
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

app.get('/api/push/public-key', requirePush, (req, res) => {
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY });
});

// 브라우저 회사의 푸시 서버 주소만 허용한다.
// 아무 주소나 받으면, 서버가 그 주소로 요청을 보내게 만들 수 있다(SSRF).
const PUSH_HOSTS = [
  'fcm.googleapis.com',               // Chrome, Edge(일부), Android
  'updates.push.services.mozilla.com', // Firefox
  'web.push.apple.com',               // Safari
];
const PUSH_HOST_SUFFIXES = ['.notify.windows.com', '.push.apple.com']; // Edge(WNS), Apple

function isAllowedPushEndpoint(endpoint) {
  let url;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

function validateSubscription(body) {
  const endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  const b64url = /^[A-Za-z0-9_-]+={0,2}$/;
  check(typeof endpoint === 'string' && endpoint.length <= 1000 && isAllowedPushEndpoint(endpoint),
    '지원하지 않는 푸시 주소입니다.');
  check(typeof p256dh === 'string' && typeof auth === 'string' && b64url.test(p256dh) && b64url.test(auth)
    && p256dh.length <= 200 && auth.length <= 100, '구독 정보가 올바르지 않습니다.');
  return { endpoint, p256dh, auth };
}

app.post('/api/push/subscribe', requirePush, async (req, res) => {
  const sub = validateSubscription(req.body);
  unwrap(await req.sb.from('push_subscriptions').upsert(sub, { onConflict: 'user_id,endpoint' }));
  res.status(201).json({ ok: true });
});

app.delete('/api/push/subscribe', async (req, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
  unwrap(await req.sb.from('push_subscriptions').delete().eq('endpoint', endpoint));
  res.status(204).end();
});

const DEFAULT_SETTINGS = { enabled: false, start_time: '21:00', interval_minutes: 30 };

async function getSettings(sb) {
  const row = unwrap(await sb.from('notification_settings')
    .select('enabled, start_time, interval_minutes').maybeSingle());
  return row ? { ...row, start_time: row.start_time.slice(0, 5) } : DEFAULT_SETTINGS;
}

app.get('/api/notification-settings', async (req, res) => {
  const s = await getSettings(req.sb);
  const { count } = await req.sb.from('push_subscriptions').select('id', { count: 'exact', head: true });
  res.json({ ...s, subscriptions: count ?? 0, pushReady });
});

app.put('/api/notification-settings', async (req, res) => {
  const { enabled, start_time: startTime, interval_minutes: interval } = req.body ?? {};
  check(typeof enabled === 'boolean', '알림 켜기 값이 올바르지 않습니다.');
  check(typeof startTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(startTime), '시작 시간은 HH:MM 형식으로 입력해 주세요.');
  check(Number.isInteger(interval) && interval >= 1 && interval <= 1440, '간격은 1~1440분 사이로 입력해 주세요.');

  unwrap(await req.sb.from('notification_settings').upsert({
    enabled, start_time: startTime, interval_minutes: interval, updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' }));
  lastSentAt.delete(req.user.id); // 설정을 바꾸면 간격을 처음부터 다시 센다
  res.status(204).end();
});

// 그 사용자의 모든 브라우저로 보낸다. 사라진 구독(404, 410)은 지운다.
async function sendToUser(sb, payload) {
  const subs = unwrap(await sb.from('push_subscriptions').select('endpoint, p256dh, auth'));
  let sent = 0;
  for (const s of subs) {
    // 저장된 주소도 보내기 직전에 한 번 더 확인한다 (예전에 저장된 주소 대비)
    if (!isAllowedPushEndpoint(s.endpoint)) continue;
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 60 * 30 },
      );
      sent += 1;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        await sb.from('push_subscriptions').delete().eq('endpoint', s.endpoint);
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

async function undoneTitles(sb) {
  return unwrap(await sb.rpc('undone_titles', { p_today: localDate() }));
}

app.post('/api/push/test', requirePush, async (req, res) => {
  const titles = await undoneTitles(req.sb);
  const payload = titles.length
    ? reminderPayload(titles)
    : { title: '테스트 알림', body: '오늘 할 일을 모두 끝냈어요.', url: '/' };
  res.json(await sendToUser(req.sb, payload));
});

// 스케줄러: 30초마다, 서버 메모리에 세션이 있는 사용자마다 그 사용자의 권한으로 확인한다
//   (service_role 키를 쓰지 않으므로 RLS 가 그대로 적용된다.
//    서버를 다시 켜거나 로그아웃하면 세션이 없어지므로, 다시 로그인해야 알림이 온다)
const lastSentAt = new Map(); // userId → 마지막으로 보낸 시각

async function checkUser(userId, sid, now) {
  const session = await freshSession(sid);
  if (!session) return;
  const sb = userClient(session.accessToken);

  const s = await getSettings(sb);
  if (!s.enabled) return;

  const hhmm = now.toTimeString().slice(0, 5);
  if (hhmm < s.start_time) return;

  const last = lastSentAt.get(userId);
  if (last && localDate(last) === localDate(now) && now - last < s.interval_minutes * 60 * 1000) return;

  const titles = await undoneTitles(sb);
  if (titles.length === 0) return;

  lastSentAt.set(userId, now);
  const result = await sendToUser(sb, reminderPayload(titles));
  console.log(`[알림] ${hhmm} 남은 할 일 ${titles.length}개, ${result.sent}/${result.total}곳에 보냄`);
}

async function checkReminders() {
  if (!pushReady) return;
  const now = new Date();
  for (const [userId, sid] of sessionIdsByUser()) {
    await checkUser(userId, sid, now).catch((e) => console.error('[알림] 확인 실패:', e.message));
  }
}

setInterval(checkReminders, 30 * 1000);

// ---------- 오류 처리 ----------
app.use('/api', (req, res) => res.status(404).json({ error: '없는 API입니다.' }));

app.use((err, req, res, next) => {
  if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
  if (err instanceof NotFoundError) return res.status(404).json({ error: '찾을 수 없습니다.' });
  // DB 제약 위반(CHECK, UNIQUE)은 입력 문제로 본다
  if (err.code === '23514' || err.code === '23505') return res.status(400).json({ error: '입력값이 올바르지 않습니다.' });
  console.error(err);
  // 내부 오류 내용은 화면에 보내지 않는다
  res.status(err.status === 400 ? 400 : 500).json({ error: '요청을 처리하지 못했습니다.' });
});

// 내 컴퓨터에서만 접속되도록 127.0.0.1에만 연다
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Todo 앱 실행 중: http://localhost:${PORT}`);
});
