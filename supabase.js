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
// sid → { userId, email, accessToken, refreshToken, expiresAt(초), refreshing }
// 서버를 다시 켜면 비워지므로 다시 로그인해야 한다.
const sessions = new Map();

function createSession(session) {
  const sid = crypto.randomBytes(32).toString('base64url');
  sessions.set(sid, {
    userId: session.user.id,
    email: session.user.email,
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresAt: session.expires_at,
    refreshing: null,
  });
  return sid;
}

// 만료 1분 전이면 토큰을 갱신한다. 동시에 여러 요청이 와도 갱신은 한 번만 한다.
async function freshSession(sid) {
  const s = sessions.get(sid);
  if (!s) return null;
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

function deleteSession(sid) {
  sessions.delete(sid);
}

// 알림 스케줄러용: 사용자마다 가장 최근 세션 번호 하나
function sessionIdsByUser() {
  const byUser = new Map();
  for (const [sid, s] of sessions) byUser.set(s.userId, sid);
  return byUser;
}

module.exports = {
  authClient, userClient, createSession, freshSession, deleteSession, sessionIdsByUser,
};
