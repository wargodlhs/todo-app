// Supabase 연결과 로그인 세션 관리 (백엔드 전용)
//   - 접속 키는 .env 의 publishable 키만 쓴다. secret(service_role) 키는 쓰지 않는다.
//   - DB 요청은 항상 "로그인한 사용자의 토큰"으로 보낸다 → Supabase 가 그 사용자 기준으로 RLS 를 적용한다.
//   - 세션(토큰)은 서버 메모리에만 두고, 브라우저에는 무작위 세션 번호만 HttpOnly 쿠키로 준다.
const crypto = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');

const URL_ = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!URL_ || !KEY) {
  throw new Error('.env 에 SUPABASE_URL 과 SUPABASE_PUBLISHABLE_KEY 를 넣어 주세요. (.env.example 참고)');
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

// 로그인 전용 클라이언트 (가입, 로그인, 토큰 갱신)
function authClient() {
  return createClient(URL_, KEY, clientOptions);
}

// 그 사용자의 토큰을 실은 DB 클라이언트
function userClient(accessToken) {
  return createClient(URL_, KEY, {
    ...clientOptions,
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

// ---------- 세션 저장소 (서버 메모리) ----------
// sid → { userId, email, accessToken, refreshToken, expiresAt(초), loginAt(ms), refreshing }
// 서버를 다시 켜면 비워지므로 다시 로그인해야 한다.
const sessions = new Map();
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 로그인 후 7일이 지나면 다시 로그인 (쿠키 Max-Age 와 같음)

function createSession(session) {
  const sid = crypto.randomBytes(32).toString('base64url');
  sessions.set(sid, {
    userId: session.user.id,
    email: session.user.email,
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresAt: session.expires_at,
    loginAt: Date.now(),
    refreshing: null,
  });
  return sid;
}

// Supabase 쪽에서도 이 세션의 토큰을 무효로 만든다 (refresh token 폐기)
async function revokeTokens(accessToken) {
  try {
    const res = await fetch(`${URL_}/auth/v1/logout?scope=local`, {
      method: 'POST',
      headers: { apikey: KEY, Authorization: `Bearer ${accessToken}` },
    });
    // 204 = 폐기됨. 이미 만료된 토큰이면 401/403 이 오는데, 그때는 쓸 수 없는 토큰이라 괜찮다.
    if (!res.ok && res.status !== 401 && res.status !== 403) console.error('Supabase 로그아웃 실패:', res.status);
  } catch (err) {
    console.error('Supabase 로그아웃 실패:', err.message);
  }
}

function isExpired(s) {
  return Date.now() - s.loginAt > SESSION_MAX_AGE_MS;
}

// 만료 1분 전이면 토큰을 갱신한다. 동시에 여러 요청이 와도 갱신은 한 번만 한다.
async function freshSession(sid) {
  const s = sessions.get(sid);
  if (!s) return null;
  if (isExpired(s)) {
    await deleteSession(sid);
    return null;
  }
  if (s.expiresAt - 60 > Date.now() / 1000) return s;

  if (!s.refreshing) {
    s.refreshing = authClient().auth.refreshSession({ refresh_token: s.refreshToken })
      .then(({ data, error }) => {
        if (error || !data.session) {
          sessions.delete(sid);
          return null;
        }
        s.accessToken = data.session.access_token;
        s.refreshToken = data.session.refresh_token;
        s.expiresAt = data.session.expires_at;
        return s;
      })
      .finally(() => { s.refreshing = null; });
  }
  return s.refreshing;
}

// 로그아웃: 서버 메모리에서 지우고, Supabase 쪽 토큰도 폐기한다
async function deleteSession(sid) {
  const s = sessions.get(sid);
  if (!s) return;
  sessions.delete(sid);
  await revokeTokens(s.accessToken);
}

// 1시간마다 7일이 지난 세션을 정리한다 (메모리가 계속 늘지 않게)
setInterval(() => {
  for (const [sid, s] of sessions) if (isExpired(s)) deleteSession(sid);
}, 60 * 60 * 1000).unref();

// 알림 스케줄러용: 사용자마다 가장 최근 세션 번호 하나
function sessionIdsByUser() {
  const byUser = new Map();
  for (const [sid, s] of sessions) byUser.set(s.userId, sid);
  return byUser;
}

module.exports = {
  authClient, userClient, createSession, freshSession, deleteSession, sessionIdsByUser,
};
