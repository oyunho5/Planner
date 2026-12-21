-- =========================================================
-- 플래너 데이터베이스 만들기
-- Supabase 화면 왼쪽의 "SQL Editor"에 이 파일 내용을 통째로 붙여넣고 Run 을 누르세요.
-- 한 번만 실행하면 됩니다.
-- =========================================================

-- 1) 표(테이블) 3개. 엑셀 시트 3장이라고 생각하면 돼요.
--    user_id: 누구의 데이터인지. 로그인한 사람의 id가 자동으로 들어갑니다.
create table if not exists todos (
  id         text primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  text       text not null,
  date       date not null,
  done       boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists workouts (
  id         text primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  name       text not null,
  sets       int  not null,
  reps       int  not null,
  kg         numeric,
  date       date not null,
  created_at timestamptz not null default now()
);

create table if not exists study (
  id         text primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  subject    text,
  minutes    int  not null,
  date       date not null,
  created_at timestamptz not null default now()
);

-- 2) 보안 규칙 (RLS: Row Level Security)
--    "자기 데이터만 보고, 쓰고, 지울 수 있다". 이게 없으면 남의 기록도 보일 수 있어요.
alter table todos    enable row level security;
alter table workouts enable row level security;
alter table study    enable row level security;

create policy "own todos"    on todos    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own workouts" on workouts for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own study"    on study    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 3) 로그인한 사용자가 표를 읽고 쓸 수 있게 허락 (프로젝트 설정에 따라 자동으로 안 될 수 있어서 직접 적어요)
grant select, insert, update, delete on todos, workouts, study to authenticated;

-- 4) 캘린더 일정 표 (2026-12-12 추가). 이미 1~3을 실행했다면 이 부분만 실행해도 돼요.
create table if not exists events (
  id         text primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  title      text not null,
  date       date not null,
  time       text,
  cat        text,
  color      text,
  created_at timestamptz not null default now()
);
alter table events enable row level security;
create policy "own events" on events for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update, delete on events to authenticated;

-- 5) 일정 알림 (2026-12-12 추가). 이미 1~4를 실행했다면 이 부분만 실행해도 돼요.
alter table events add column if not exists remind    int;                         -- 몇 분 전에 알릴지 (없으면 알림 없음)
alter table events add column if not exists notify_at timestamptz;                 -- 실제로 알릴 시각
alter table events add column if not exists notified  boolean not null default false;

-- 알림을 받을 기기 목록 (아이폰마다 주소가 하나씩 생겨요)
create table if not exists push_subs (
  endpoint   text primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
alter table push_subs enable row level security;
create policy "own subs" on push_subs for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update, delete on push_subs to authenticated;

-- 6) 공부 시작·끝 시각 (2026-12-12 추가)
alter table study add column if not exists start_at timestamptz;
alter table study add column if not exists end_at   timestamptz;

-- 7) 세트별 무게·횟수 (2026-12-12 추가). 예: [{"kg":60,"reps":10},{"kg":70,"reps":8}]
alter table workouts add column if not exists detail jsonb;

-- 8) 할 일 분류(색) (2026-12-12 추가)
alter table todos add column if not exists cat   text;
alter table todos add column if not exists color text;

-- 9) 하루 안에서 운동 순서 (2026-12-12 추가)
alter table workouts add column if not exists ord int;

-- 10) 부위·종목·분류 설정을 계정에 저장 (모든 기기에서 같게) (2026-12-12 추가)
create table if not exists user_settings (
  user_id    uuid primary key default auth.uid() references auth.users on delete cascade,
  data       jsonb not null,
  updated_at timestamptz not null default now()
);
alter table user_settings enable row level security;
drop policy if exists "own settings" on user_settings;
create policy "own settings" on user_settings for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update, delete on user_settings to authenticated;

-- 11) 운동 시간 (하루에 하나: 시작·끝 시각) (2026-12-12 추가)
create table if not exists gym_times (
  id         text primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  date       date not null,
  start_at   timestamptz not null,
  end_at     timestamptz not null,
  created_at timestamptz not null default now()
);
alter table gym_times enable row level security;
drop policy if exists "own gym_times" on gym_times;
create policy "own gym_times" on gym_times for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update, delete on gym_times to authenticated;

-- 12) 공부 중 휴식 (2026-12-12 추가). 예: [{"s":"2026-12-12T06:00:00Z","e":"2026-12-12T06:30:00Z"}]
alter table study add column if not exists breaks jsonb;

-- 13) 생각 탭: 할 일·캘린더·운동·공부에 대한 팁과 생각 (2026-12-13 추가)
create table if not exists notes (
  id         text primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  area       text not null,          -- todo / cal / gym / study
  topic      text not null,          -- 분류·부위·과목 이름
  body       text not null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table notes enable row level security;
drop policy if exists "own notes" on notes;
create policy "own notes" on notes for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update, delete on notes to authenticated;

-- 14) 할 일 메모: 뭘 했는지 자세히 적기 (2026-12-17 추가)
alter table todos add column if not exists memo text;

-- 15) 일정 끝 시간: 주·일 보기에서 블록 길이로 써요 (2026-12-20 추가)
alter table events add column if not exists end_time text;
