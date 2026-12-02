-- ════════════════════════════════════════════════════════════════════════════
--  Messages: private groups, rename, and pictures (2026-12-02). Run after messages.sql.
--  channel = whole crew can see it; admins create/edit.
--  group   = private, chosen members; any member edits the name/picture and adds people;
--            the creator (or Jacob) removes people or deletes it; anyone can leave.
--  Pictures live in the existing private message-photos bucket under <conversation id>/,
--  so the same "can you see this conversation" rule covers them.
-- ════════════════════════════════════════════════════════════════════════════
alter table public.conversations drop constraint if exists conversations_kind_check;
alter table public.conversations add constraint conversations_kind_check check (kind in ('channel', 'dm', 'group'));
alter table public.conversations add column if not exists photo_path text default '';

-- Who may edit a conversation's name, topic and picture.
create or replace function public.can_edit_conversation(p_conv uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_active_employee() and exists (
    select 1 from public.conversations c where c.id = p_conv and (
      (c.kind = 'channel' and (public.is_admin() or c.created_by = auth.uid()))
      or (c.kind = 'group' and exists (select 1 from public.conversation_members m where m.conversation_id = c.id and m.employee_id = auth.uid()))))
$$;

create or replace function public.create_group(p_name text, p_members uuid[], p_topic text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid; n text := btrim(coalesce(p_name, ''));
begin
  if not public.is_active_employee() then raise exception 'Not allowed'; end if;
  if n = '' then raise exception 'Name the group.'; end if;
  insert into public.conversations (kind, name, topic, created_by) values ('group', left(n, 60), left(btrim(coalesce(p_topic, '')), 200), auth.uid()) returning id into v;
  insert into public.conversation_members (conversation_id, employee_id)
    select v, e.id from public.employees e where e.active and (e.id = auth.uid() or e.id = any(coalesce(p_members, '{}')))
  on conflict do nothing;
  return v;
end $$;

create or replace function public.update_conversation(p_conv uuid, p_name text default null, p_topic text default null, p_photo text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_edit_conversation(p_conv) then raise exception 'You can''t change this conversation.'; end if;
  if p_name is not null and btrim(p_name) = '' then raise exception 'The name can''t be blank.'; end if;
  if p_photo is not null and p_photo <> '' and split_part(p_photo, '/', 1) <> p_conv::text then raise exception 'Bad picture.'; end if;
  update public.conversations set
    name = coalesce(left(btrim(replace(p_name, '#', '')), 60), name),
    topic = coalesce(left(btrim(p_topic), 200), topic),
    photo_path = coalesce(p_photo, photo_path)
  where id = p_conv;
end $$;

-- Members add people; the creator or Jacob removes them; anyone removes themselves (leave).
create or replace function public.add_group_members(p_conv uuid, p_members uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.conversations where id = p_conv and kind = 'group') or not public.can_edit_conversation(p_conv) then raise exception 'Not allowed'; end if;
  insert into public.conversation_members (conversation_id, employee_id)
    select p_conv, e.id from public.employees e where e.active and e.id = any(coalesce(p_members, '{}'))
  on conflict do nothing;
end $$;

create or replace function public.remove_group_member(p_conv uuid, p_member uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  select * into c from public.conversations where id = p_conv and kind = 'group';
  if c.id is null or not public.is_active_employee() then raise exception 'Not allowed'; end if;
  if p_member <> auth.uid() and c.created_by is distinct from auth.uid() and not public.is_super() then raise exception 'Only the person who made the group can remove people.'; end if;
  delete from public.conversation_members where conversation_id = p_conv and employee_id = p_member;
end $$;

create or replace function public.delete_group(p_conv uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.conversations where id = p_conv and kind = 'group' and (created_by = auth.uid() or public.is_super())) then
    raise exception 'Only the person who made the group can delete it.';
  end if;
  delete from public.conversations where id = p_conv;
end $$;

create or replace function public.conversation_people(p_conv uuid)
returns table (id uuid, name text, photo_url text, role text)
language sql stable security definer set search_path = '' as $$
  select e.id, e.name, e.photo_url, e.role from public.conversation_members m join public.employees e on e.id = m.employee_id
  where m.conversation_id = p_conv and e.active and public.can_access_conversation(p_conv)
    and exists (select 1 from public.conversations c where c.id = p_conv and c.kind <> 'channel')
  order by e.name
$$;

-- Inbox now returns the picture, creator, and member count. (Return type changed, so drop first.)
drop function if exists public.my_conversations();
create function public.my_conversations()
returns table (id uuid, kind text, name text, topic text, other_id uuid, other_name text, other_photo text,
               last_message_at timestamptz, last_body text, last_author text, unread integer,
               photo_path text, created_by uuid, members integer)
language sql stable security definer set search_path = '' as $$
  select c.id, c.kind, c.name, c.topic, o.id, o.name, o.photo_url, c.last_message_at,
         lm.body, lm.author_name,
         (select count(*)::int from public.messages x
           where x.conversation_id = c.id and x.author_id is distinct from auth.uid()
             and x.created_at > coalesce(me.last_read_at, 'epoch')),
         c.photo_path, c.created_by,
         case when c.kind = 'group' then (select count(*)::int from public.conversation_members m where m.conversation_id = c.id) end
  from public.conversations c
  left join public.conversation_members me on me.conversation_id = c.id and me.employee_id = auth.uid()
  left join lateral (select e.id, e.name, e.photo_url from public.conversation_members m join public.employees e on e.id = m.employee_id
                     where c.kind = 'dm' and m.conversation_id = c.id and m.employee_id <> auth.uid() limit 1) o on true
  left join lateral (select x.body, x.author_name, x.photos from public.messages x where x.conversation_id = c.id order by x.created_at desc limit 1) lm on true
  where public.can_access_conversation(c.id)
  order by (c.kind = 'channel') desc, c.last_message_at desc
$$;

revoke all on function public.can_edit_conversation(uuid), public.create_group(text, uuid[], text), public.update_conversation(uuid, text, text, text),
  public.add_group_members(uuid, uuid[]), public.remove_group_member(uuid, uuid), public.delete_group(uuid), public.conversation_people(uuid), public.my_conversations() from public, anon;
grant execute on function public.can_edit_conversation(uuid), public.create_group(text, uuid[], text), public.update_conversation(uuid, text, text, text),
  public.add_group_members(uuid, uuid[]), public.remove_group_member(uuid, uuid), public.delete_group(uuid), public.conversation_people(uuid), public.my_conversations() to authenticated;
