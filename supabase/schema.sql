-- =========================================================
-- 일과 Todo: Supabase(Postgres) 표, RLS 정책, 함수
-- 사용법: Supabase 대시보드 > SQL Editor 에 전체를 붙여 넣고 Run
-- 여러 번 실행해도 되도록 IF NOT EXISTS / CREATE OR REPLACE 를 썼다.
-- =========================================================

-- ---------- 표 ----------
-- 모든 표에 user_id 를 두고, 기본값을 auth.uid()(로그인한 사용자)로 채운다.

create table if not exists public.todos (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title       text not null check (char_length(btrim(title)) between 1 and 200),
  type        text not null check (type in ('daily', 'dated')),
  due_date    date,
  created_on  date not null default ((now() at time zone 'Asia/Seoul')::date), -- 매일 하는 일이 보이기 시작하는 날
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- 특정일 할 일은 날짜가 반드시 있고, 매일 하는 일은 날짜가 없다
  check ((type = 'dated' and due_date is not null) or (type = 'daily' and due_date is null))
);
create index if not exists todos_user_due_idx on public.todos (user_id, due_date);

create table if not exists public.tags (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 30),
  created_at  timestamptz not null default now(),
  unique (user_id, name) -- 태그 이름은 사용자별로 하나
);

create table if not exists public.todo_tags (
  todo_id  bigint not null references public.todos (id) on delete cascade,
  tag_id   bigint not null references public.tags (id) on delete cascade,
  user_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  primary key (todo_id, tag_id)
);
create index if not exists todo_tags_tag_idx on public.todo_tags (tag_id);

create table if not exists public.completions (
  id          bigint generated always as identity primary key,
  todo_id     bigint not null references public.todos (id) on delete cascade,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  done_date   date not null,
  created_at  timestamptz not null default now(),
  unique (todo_id, done_date)
);

create table if not exists public.notification_settings (
  user_id           uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  enabled           boolean not null default false,
  start_time        time not null default '21:00',
  interval_minutes  integer not null default 30 check (interval_minutes between 1 and 1440),
  updated_at        timestamptz not null default now()
);

create table if not exists public.push_subscriptions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint    text not null,
  p256dh      text not null,
  auth        text not null,
  created_at  timestamptz not null default now(),
  unique (user_id, endpoint)
);

-- ---------- 권한 ----------
-- 로그인하지 않은 사용자(anon)는 아무 표에도 접근하지 못한다.
-- 로그인한 사용자(authenticated)도 아래 RLS 정책이 허락한 행만 다룬다.
revoke all on public.todos, public.tags, public.todo_tags, public.completions,
              public.notification_settings, public.push_subscriptions from anon;
grant select, insert, update, delete on public.todos, public.tags, public.todo_tags, public.completions,
              public.notification_settings, public.push_subscriptions to authenticated;

-- ---------- RLS: 행 수준 보안 ----------
alter table public.todos                 enable row level security;
alter table public.tags                  enable row level security;
alter table public.todo_tags             enable row level security;
alter table public.completions           enable row level security;
alter table public.notification_settings enable row level security;
alter table public.push_subscriptions    enable row level security;

-- 자기 행만 조회, 추가, 수정, 삭제
drop policy if exists "own todos" on public.todos;
create policy "own todos" on public.todos for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "own tags" on public.tags;
create policy "own tags" on public.tags for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- 연결 표와 완료 기록은, 연결하려는 할 일과 태그도 내 것이어야 한다
-- (남의 할 일 번호를 알아내도 거기에 기록을 붙일 수 없다)
drop policy if exists "own todo_tags" on public.todo_tags;
create policy "own todo_tags" on public.todo_tags for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.todos t where t.id = todo_id and t.user_id = (select auth.uid()))
    and exists (select 1 from public.tags g where g.id = tag_id and g.user_id = (select auth.uid()))
  );

drop policy if exists "own completions" on public.completions;
create policy "own completions" on public.completions for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.todos t where t.id = todo_id and t.user_id = (select auth.uid()))
  );

drop policy if exists "own notification_settings" on public.notification_settings;
create policy "own notification_settings" on public.notification_settings for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "own push_subscriptions" on public.push_subscriptions;
create policy "own push_subscriptions" on public.push_subscriptions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------- 함수 ----------
-- 모두 security invoker: 부른 사용자의 권한으로 실행되므로 RLS 가 그대로 적용된다.
-- 여러 SQL 을 묶어야 하는 작업(추가, 수정, 전환)은 함수 하나 = 트랜잭션 하나로 처리한다.

-- 할 일에 붙은 태그 목록 (JSON 배열)
create or replace function public.todo_tags_json(p_todo bigint)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) order by g.name), '[]'::jsonb)
  from public.todo_tags x join public.tags g on g.id = x.tag_id
  where x.todo_id = p_todo;
$$;

-- 그 날짜에 보이는 할 일과 완료 여부 (p_tag 를 주면 그 태그가 붙은 것만)
create or replace function public.get_todos(p_date date, p_tag bigint default null)
returns table (id bigint, title text, type text, due_date date, created_on date, done boolean, tags jsonb)
language sql stable security invoker set search_path = '' as $$
  select t.id, t.title, t.type, t.due_date, t.created_on,
         exists (select 1 from public.completions c where c.todo_id = t.id and c.done_date = p_date),
         public.todo_tags_json(t.id)
  from public.todos t
  where ((t.type = 'dated' and t.due_date = p_date) or (t.type = 'daily' and t.created_on <= p_date))
    and (p_tag is null or exists (select 1 from public.todo_tags x where x.todo_id = t.id and x.tag_id = p_tag))
  order by 6, t.type, t.id;
$$;

-- 하루치 개수
create or replace function public.day_summary(p_date date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'date', p_date,
    'total', count(*),
    'done', count(*) filter (where s.done),
    'dated', count(*) filter (where s.type = 'dated'),
    'datedDone', count(*) filter (where s.type = 'dated' and s.done)
  )
  from (
    select t.type,
           exists (select 1 from public.completions c where c.todo_id = t.id and c.done_date = p_date) as done
    from public.todos t
    where (t.type = 'dated' and t.due_date = p_date) or (t.type = 'daily' and t.created_on <= p_date)
  ) s;
$$;

-- 개수 요약: 그날, 앞뒤 일주일, 전체 할 일 수
create or replace function public.get_summary(p_date date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'day', public.day_summary(p_date),
    'week', (select jsonb_agg(public.day_summary(p_date + i) order by i) from generate_series(-3, 3) as i),
    'allTodos', (select count(*) from public.todos)
  );
$$;

-- 제목 검색 (모든 날짜). %, _, \ 는 글자 그대로 찾는다.
create or replace function public.search_todos(p_query text, p_tag bigint default null)
returns table (id bigint, title text, type text, due_date date, created_on date, tags jsonb)
language sql stable security invoker set search_path = '' as $$
  select t.id, t.title, t.type, t.due_date, t.created_on, public.todo_tags_json(t.id)
  from public.todos t
  where t.title ilike '%' || replace(replace(replace(p_query, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
    and (p_tag is null or exists (select 1 from public.todo_tags x where x.todo_id = t.id and x.tag_id = p_tag))
  order by (t.type = 'dated'), t.due_date desc, t.id desc
  limit 50;
$$;

-- 태그 목록과 각 태그가 붙은 할 일 수
create or replace function public.get_tags()
returns table (id bigint, name text, count bigint)
language sql stable security invoker set search_path = '' as $$
  select g.id, g.name, count(x.todo_id)
  from public.tags g left join public.todo_tags x on x.tag_id = g.id
  group by g.id, g.name
  order by g.name;
$$;

-- 할 일의 태그를 이름 목록으로 바꾼다 (없는 태그는 만든다)
create or replace function public.replace_todo_tags(p_todo bigint, p_names text[])
returns void language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.todo_tags where todo_id = p_todo;
  insert into public.tags (name)
    select distinct n from unnest(coalesce(p_names, '{}')) as n
    on conflict (user_id, name) do nothing;
  insert into public.todo_tags (todo_id, tag_id)
    select p_todo, g.id from public.tags g
    where g.name = any (coalesce(p_names, '{}')) and g.user_id = (select auth.uid());
end;
$$;

-- 할 일 추가 (할 일 + 태그를 한 트랜잭션으로)
create or replace function public.create_todo(
  p_title text, p_type text, p_due_date date, p_created_on date, p_tags text[]
) returns bigint language plpgsql security invoker set search_path = '' as $$
declare v_id bigint;
begin
  insert into public.todos (title, type, due_date, created_on)
  values (btrim(p_title), p_type, p_due_date, p_created_on)
  returning id into v_id;
  perform public.replace_todo_tags(v_id, p_tags);
  return v_id;
end;
$$;

-- 종류나 날짜가 바뀔 때 새 규칙에 맞지 않는 완료 기록인지
--   특정일이면: 새 날짜가 아닌 기록
--   매일이면: 시작일 이전이거나 오늘 이후인 기록
create or replace function public.is_stale_completion(
  p_done date, p_type text, p_due_date date, p_created_on date, p_today date
) returns boolean language sql immutable set search_path = '' as $$
  select case when p_type = 'dated' then p_done <> p_due_date
              else p_done < p_created_on or p_done > p_today end;
$$;

-- 전환 미리 보기: 지워질 완료 기록 수 (할 일이 없으면 null)
create or replace function public.preview_schedule(p_id bigint, p_type text, p_due_date date, p_today date)
returns integer language plpgsql stable security invoker set search_path = '' as $$
declare v_created date;
begin
  select created_on into v_created from public.todos where id = p_id;
  if not found then return null; end if;
  return (select count(*) from public.completions c
          where c.todo_id = p_id
            and public.is_stale_completion(c.done_date, p_type, p_due_date, v_created, p_today));
end;
$$;

-- 종류 전환: 종류, 날짜를 바꾸고 맞지 않는 완료 기록을 지운다 (한 트랜잭션)
create or replace function public.change_schedule(p_id bigint, p_type text, p_due_date date, p_today date)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_created date; v_removed integer;
begin
  update public.todos set type = p_type, due_date = p_due_date, updated_at = now()
  where id = p_id returning created_on into v_created;
  if not found then return null; end if;

  delete from public.completions c
  where c.todo_id = p_id and public.is_stale_completion(c.done_date, p_type, p_due_date, v_created, p_today);
  get diagnostics v_removed = row_count;

  return jsonb_build_object('removed', v_removed, 'createdOn', v_created);
end;
$$;

-- 수정: 제목, 종류, 날짜, 태그를 바꾸고 맞지 않는 완료 기록을 지운다 (한 트랜잭션)
create or replace function public.update_todo(
  p_id bigint, p_title text, p_type text, p_due_date date, p_tags text[], p_today date
) returns integer language plpgsql security invoker set search_path = '' as $$
declare v_created date; v_removed integer;
begin
  update public.todos set title = btrim(p_title), type = p_type, due_date = p_due_date, updated_at = now()
  where id = p_id returning created_on into v_created;
  if not found then return null; end if;

  delete from public.completions c
  where c.todo_id = p_id and public.is_stale_completion(c.done_date, p_type, p_due_date, v_created, p_today);
  get diagnostics v_removed = row_count;

  perform public.replace_todo_tags(p_id, p_tags);
  return v_removed;
end;
$$;

-- 오늘 안 한 할 일 제목 (알림용)
create or replace function public.undone_titles(p_today date)
returns setof text language sql stable security invoker set search_path = '' as $$
  select t.title from public.todos t
  where ((t.type = 'dated' and t.due_date = p_today) or (t.type = 'daily' and t.created_on <= p_today))
    and not exists (select 1 from public.completions c where c.todo_id = t.id and c.done_date = p_today)
  order by t.type, t.id;
$$;

-- 함수는 로그인한 사용자만 부를 수 있다
revoke execute on function
  public.todo_tags_json(bigint), public.get_todos(date, bigint), public.day_summary(date),
  public.get_summary(date), public.search_todos(text, bigint), public.get_tags(),
  public.replace_todo_tags(bigint, text[]), public.create_todo(text, text, date, date, text[]),
  public.is_stale_completion(date, text, date, date, date), public.preview_schedule(bigint, text, date, date),
  public.change_schedule(bigint, text, date, date), public.update_todo(bigint, text, text, date, text[], date),
  public.undone_titles(date)
from public, anon;
grant execute on function
  public.todo_tags_json(bigint), public.get_todos(date, bigint), public.day_summary(date),
  public.get_summary(date), public.search_todos(text, bigint), public.get_tags(),
  public.replace_todo_tags(bigint, text[]), public.create_todo(text, text, date, date, text[]),
  public.is_stale_completion(date, text, date, date, date), public.preview_schedule(bigint, text, date, date),
  public.change_schedule(bigint, text, date, date), public.update_todo(bigint, text, text, date, text[], date),
  public.undone_titles(date)
to authenticated;
