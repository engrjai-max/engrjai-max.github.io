-- Optional assignments. Existing rows keep their number and start unassigned.
begin;
alter table public.punch_items
  add column if not exists discipline text check (discipline in ('CSA','MEPF')),
  add column if not exists subcontractors text[] not null default '{}';

create table if not exists public.punch_subcontractors (
  name text primary key check (char_length(name) between 1 and 120 and name = btrim(name))
);
create unique index if not exists punch_subcontractors_lower_name
  on public.punch_subcontractors (lower(name));
alter table public.punch_subcontractors enable row level security;
revoke all on public.punch_subcontractors from public, anon, authenticated;
grant select, insert on public.punch_subcontractors to authenticated;
create policy "Team can read subcontractors" on public.punch_subcontractors
  for select to authenticated using (true);
create policy "Team can add subcontractors" on public.punch_subcontractors
  for insert to authenticated with check (true);

-- Remember names in the same transaction as the item. Concurrent submissions
-- reuse the first saved spelling, even if capitalization or spacing differs.
create or replace function public.punch_normalize_subcontractors()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  tag text;
  canonical text;
  tags text[] := '{}';
begin
  foreach tag in array new.subcontractors loop
    tag := btrim(regexp_replace(tag, '[[:space:]]+', ' ', 'g'));
    if tag is null or tag = '' then continue; end if;
    insert into public.punch_subcontractors(name) values (tag) on conflict do nothing;
    select name into strict canonical from public.punch_subcontractors
      where lower(name) = lower(tag);
    if not canonical = any(tags) then tags := array_append(tags, canonical); end if;
  end loop;
  new.subcontractors := tags;
  return new;
end;
$$;
create trigger punch_normalize_subcontractors
before insert or update of subcontractors on public.punch_items
for each row when (cardinality(new.subcontractors) > 0)
execute function public.punch_normalize_subcontractors();
notify pgrst, 'reload schema';
commit;
