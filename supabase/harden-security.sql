-- PsyCheck security hardening
-- Run this in: Supabase Dashboard → SQL Editor → New query → Run
-- Safe to re-run.

-- Signup always creates a student profile. Staff roles are assigned only in
-- the SQL editor, never from the browser.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, role, student_id, year_level)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    'student',
    new.raw_user_meta_data ->> 'student_id',
    new.raw_user_meta_data ->> 'year_level'
  )
  on conflict (id) do update
  set
    full_name = coalesce(excluded.full_name, public.profiles.full_name),
    student_id = coalesce(excluded.student_id, public.profiles.student_id),
    year_level = coalesce(excluded.year_level, public.profiles.year_level);

  return new;
end;
$$;

-- Block role changes from the client. Service role (dashboard SQL) can still
-- promote a counselor/admin.
create or replace function public.protect_profile_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' and auth.role() <> 'service_role' then
    new.role := 'student';
  end if;

  if tg_op = 'UPDATE'
     and new.role is distinct from old.role
     and auth.role() <> 'service_role' then
    raise exception 'Role cannot be changed from the client';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_profile_role on public.profiles;

create trigger protect_profile_role
  before insert or update on public.profiles
  for each row
  execute function public.protect_profile_role();

drop policy if exists "Users can insert own profile" on public.profiles;
create policy "Users can insert own profile"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id and role = 'student');

drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Bind appointment identity to the signed-in student profile.
create or replace function public.appointments_bind_student()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  student public.profiles%rowtype;
begin
  if auth.role() = 'service_role' then
    return new;
  end if;

  select * into student from public.profiles where id = auth.uid();

  if student.id is null or student.role <> 'student' then
    raise exception 'Only students can create appointments';
  end if;

  new.student_user_id := student.id;
  new.student_name := coalesce(nullif(trim(student.full_name), ''), new.student_name);
  new.student_id := coalesce(nullif(trim(student.student_id), ''), new.student_id);
  new.email := coalesce(student.email, new.email);
  new.year_level := coalesce(student.year_level, new.year_level);
  new.meeting_link := '';
  new.status := 'Pending';

  return new;
end;
$$;

drop trigger if exists appointments_bind_student on public.appointments;

create trigger appointments_bind_student
  before insert on public.appointments
  for each row
  execute function public.appointments_bind_student();

alter table public.appointments
  drop constraint if exists appointments_meeting_link_https;

alter table public.appointments
  add constraint appointments_meeting_link_https
  check (
    meeting_link is null
    or meeting_link = ''
    or meeting_link ~* '^https://'
  );
