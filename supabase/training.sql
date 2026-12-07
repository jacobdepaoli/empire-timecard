-- Training (2026-12-07): courses -> lessons, files on any page, per-person progress, graded quizzes.
-- Admins write everything and see everyone's progress. Crew see published courses meant for them
-- and their own progress. Quiz answers live in training_quiz_keys (admins only) and are graded by
-- submit_training_quiz(), so the right answers are never sent to the person taking the quiz.

create table if not exists public.training_courses (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'New course',
  description text not null default '',
  audience text not null default 'everyone' check (audience in ('everyone', 'apprentices', 'journeymen', 'people')),
  people uuid[] not null default '{}',          -- audience = 'people': exactly these employees
  required boolean not null default false,
  due_date date,
  published boolean not null default false,
  sort int not null default 0,
  created_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.training_lessons (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.training_courses(id) on delete cascade,
  title text not null default 'New lesson',
  body text not null default '',                -- light markdown: # headings, - bullets, **bold**, links
  video_url text not null default '',
  quiz jsonb not null default '[]',             -- [{ q, options: [..] }]  (no answers here)
  pass_pct int not null default 80 check (pass_pct between 0 and 100),
  published boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists training_lessons_course_idx on public.training_lessons (course_id, sort);

create table if not exists public.training_quiz_keys (
  lesson_id uuid primary key references public.training_lessons(id) on delete cascade,
  answers int[] not null default '{}'           -- index of the right option, per question
);

create table if not exists public.training_files (
  id uuid primary key default gen_random_uuid(),
  course_id uuid references public.training_courses(id) on delete cascade,   -- null + null lesson = training library
  lesson_id uuid references public.training_lessons(id) on delete cascade,
  title text not null default '',
  file_path text not null,
  file_name text not null default '',
  file_size bigint not null default 0,
  file_type text not null default '',
  created_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists training_files_course_idx on public.training_files (course_id);
create index if not exists training_files_lesson_idx on public.training_files (lesson_id);

create table if not exists public.training_progress (
  employee_id uuid not null references public.employees(id) on delete cascade,
  lesson_id uuid not null references public.training_lessons(id) on delete cascade,
  course_id uuid not null references public.training_courses(id) on delete cascade,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  best_score int,                               -- quiz lessons: best percent
  attempts int not null default 0,
  last_answers int[],
  updated_at timestamptz not null default now(),
  primary key (employee_id, lesson_id)
);
create index if not exists training_progress_course_idx on public.training_progress (course_id);

-- Who a course is for.
create or replace function public.training_for_me(c public.training_courses)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.employees e where e.id = auth.uid() and e.active and (
      c.audience = 'everyone'
      or (c.audience = 'apprentices' and e.role ilike '%apprentice%')
      or (c.audience = 'journeymen' and e.role ilike '%journeym%')
      or (c.audience = 'people' and e.id = any (c.people))
      or e.is_admin
    ))
$$;

alter table public.training_courses enable row level security;
alter table public.training_lessons enable row level security;
alter table public.training_quiz_keys enable row level security;
alter table public.training_files enable row level security;
alter table public.training_progress enable row level security;

drop policy if exists training_courses_read on public.training_courses;
create policy training_courses_read on public.training_courses for select using (public.is_admin() or (published and public.training_for_me(training_courses)));
drop policy if exists training_courses_write on public.training_courses;
create policy training_courses_write on public.training_courses for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists training_lessons_read on public.training_lessons;
create policy training_lessons_read on public.training_lessons for select using (
  public.is_admin() or (published and exists (select 1 from public.training_courses c where c.id = course_id and c.published and public.training_for_me(c))));
drop policy if exists training_lessons_write on public.training_lessons;
create policy training_lessons_write on public.training_lessons for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists training_keys_admin on public.training_quiz_keys;
create policy training_keys_admin on public.training_quiz_keys for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists training_files_read on public.training_files;
create policy training_files_read on public.training_files for select using (
  public.is_admin()
  or (course_id is null and lesson_id is null and public.is_active_employee())
  or exists (select 1 from public.training_courses c where c.id = coalesce(training_files.course_id, (select l.course_id from public.training_lessons l where l.id = training_files.lesson_id)) and c.published and public.training_for_me(c)));
drop policy if exists training_files_write on public.training_files;
create policy training_files_write on public.training_files for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists training_progress_read on public.training_progress;
create policy training_progress_read on public.training_progress for select using (employee_id = auth.uid() or public.is_admin());
-- No direct insert/update: progress is written only by training_mark() and submit_training_quiz() below,
-- so nobody can mark a quiz lesson passed without passing it.
drop policy if exists training_progress_insert on public.training_progress;
drop policy if exists training_progress_update on public.training_progress;
drop policy if exists training_progress_admin on public.training_progress;
create policy training_progress_admin on public.training_progress for delete using (public.is_admin());

-- Mark a lesson started / complete for the signed-in person. Quiz lessons can't be completed this way.
create or replace function public.training_mark(p_lesson uuid, p_done boolean)
returns void language plpgsql security definer set search_path to '' as $$
declare l public.training_lessons;
begin
  select * into l from public.training_lessons where id = p_lesson;
  if l.id is null then raise exception 'Lesson not found'; end if;
  if not exists (select 1 from public.training_courses c where c.id = l.course_id and (public.is_admin() or (c.published and l.published and public.training_for_me(c)))) then
    raise exception 'This lesson isn''t assigned to you';
  end if;
  if p_done and jsonb_array_length(l.quiz) > 0 then raise exception 'Pass the quiz to complete this lesson'; end if;
  insert into public.training_progress (employee_id, lesson_id, course_id, completed_at)
  values (auth.uid(), p_lesson, l.course_id, case when p_done then now() end)
  on conflict (employee_id, lesson_id) do update
    set completed_at = case when p_done then coalesce(public.training_progress.completed_at, now())
                            when p_done is null then public.training_progress.completed_at else null end,
        updated_at = now();
end $$;

-- Grade a quiz on the server. Returns { score, passed, correct: [bool...] }.
create or replace function public.submit_training_quiz(p_lesson uuid, p_answers int[])
returns jsonb language plpgsql security definer set search_path to '' as $$
declare l public.training_lessons; k int[]; n int; right_n int := 0; i int; pct int; passed boolean; marks jsonb := '[]';
begin
  select * into l from public.training_lessons where id = p_lesson;
  if l.id is null then raise exception 'Lesson not found'; end if;
  if not exists (select 1 from public.training_courses c where c.id = l.course_id and (public.is_admin() or (c.published and l.published and public.training_for_me(c)))) then
    raise exception 'This lesson isn''t assigned to you';
  end if;
  n := jsonb_array_length(l.quiz);
  if n = 0 then raise exception 'This lesson has no quiz'; end if;
  select answers into k from public.training_quiz_keys where lesson_id = p_lesson;
  for i in 1..n loop
    if k is not null and p_answers is not null and i <= coalesce(array_length(p_answers, 1), 0) and p_answers[i] = k[i] then
      right_n := right_n + 1; marks := marks || 'true'::jsonb;
    else marks := marks || 'false'::jsonb; end if;
  end loop;
  pct := round(100.0 * right_n / n);
  passed := pct >= l.pass_pct;
  insert into public.training_progress (employee_id, lesson_id, course_id, completed_at, best_score, attempts, last_answers)
  values (auth.uid(), p_lesson, l.course_id, case when passed then now() end, pct, 1, p_answers)
  on conflict (employee_id, lesson_id) do update
    set best_score = greatest(coalesce(public.training_progress.best_score, 0), pct),
        attempts = public.training_progress.attempts + 1,
        last_answers = p_answers,
        completed_at = coalesce(public.training_progress.completed_at, case when passed then now() end),
        updated_at = now();
  return jsonb_build_object('score', pct, 'passed', passed, 'correct', marks, 'right', right_n, 'total', n, 'pass_pct', l.pass_pct);
end $$;

grant execute on function public.training_mark(uuid, boolean) to authenticated;
grant execute on function public.submit_training_quiz(uuid, int[]) to authenticated;

-- Files: private bucket "training". Anyone active can read (rows are gated above); admins write.
insert into storage.buckets (id, name, public, file_size_limit) values ('training', 'training', false, 52428800)
on conflict (id) do update set file_size_limit = excluded.file_size_limit;
drop policy if exists training_files_obj_read on storage.objects;
create policy training_files_obj_read on storage.objects for select using (bucket_id = 'training' and public.is_active_employee());
drop policy if exists training_files_obj_ins on storage.objects;
create policy training_files_obj_ins on storage.objects for insert with check (bucket_id = 'training' and public.is_admin());
drop policy if exists training_files_obj_upd on storage.objects;
create policy training_files_obj_upd on storage.objects for update using (bucket_id = 'training' and public.is_admin());
drop policy if exists training_files_obj_del on storage.objects;
create policy training_files_obj_del on storage.objects for delete using (bucket_id = 'training' and public.is_admin());
