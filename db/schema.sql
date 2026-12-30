-- Run this once in the Supabase dashboard: SQL Editor -> New query -> Run.
-- Each signed-in user gets one row that holds their punches and pay period settings.

create table if not exists public.timeclock_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  entries jsonb not null default '[]'::jsonb,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Row level security: a user can read and write only their own row.
alter table public.timeclock_state enable row level security;

create policy "Users read own time clock state"
  on public.timeclock_state
  for select
  using (auth.uid() = user_id);

create policy "Users insert own time clock state"
  on public.timeclock_state
  for insert
  with check (auth.uid() = user_id);

create policy "Users update own time clock state"
  on public.timeclock_state
  for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
