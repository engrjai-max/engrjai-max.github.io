-- Apply one reviewed selection and its per-item history in a single transaction.
begin;
create or replace function public.bulk_edit_punch_items(
  edits jsonb, editor_name text, editor_session uuid
) returns integer
language plpgsql security invoker set search_path = '' as $$
declare
  edit jsonb;
  patch jsonb;
  prior jsonb;
  actual jsonb;
  changes jsonb;
  old_item public.punch_items%rowtype;
  new_item public.punch_items%rowtype;
  changed integer := 0;
begin
  if editor_session is null or coalesce(char_length(btrim(editor_name)),0) not between 2 and 120
    or edits is null or jsonb_typeof(edits) <> 'array' or jsonb_array_length(edits) = 0 then
    raise exception 'Provide an editor name, session and selected items.';
  end if;

  -- Lock in a stable order. Reject stale fields rather than overwriting other edits.
  for edit in select value from jsonb_array_elements(edits) order by value->>'id' loop
    patch := edit->'after';
    if jsonb_typeof(patch) is distinct from 'object' or patch = '{}'::jsonb
      or patch - array['discipline','subcontractors','priority','location','inspection_date'] <> '{}'::jsonb then
      raise exception 'Unsupported bulk edit.';
    end if;
    select * into old_item from public.punch_items where id = (edit->>'id')::uuid for update;
    if not found then raise exception 'An item is no longer available. Refresh and select again.'; end if;
    prior := to_jsonb(old_item);
    if exists (select 1 from jsonb_object_keys(patch) k where prior->k is distinct from edit->'before'->k) then
      raise exception 'An item changed since the review. Refresh and select again.';
    end if;
    new_item := jsonb_populate_record(old_item, patch);
    if (patch ? 'priority' and coalesce(new_item.priority,'') not in ('H','M','L'))
      or (patch ? 'location' and coalesce(btrim(new_item.location),'') = '')
      or (patch ? 'inspection_date' and new_item.inspection_date is null)
      or (patch ? 'subcontractors' and jsonb_typeof(patch->'subcontractors') <> 'array') then
      raise exception 'Invalid bulk edit value.';
    end if;
    update public.punch_items set
      discipline = new_item.discipline,
      subcontractors = new_item.subcontractors,
      priority = new_item.priority,
      location = new_item.location,
      inspection_date = new_item.inspection_date
    where id = old_item.id returning * into new_item;
    if not found then raise exception 'An item could not be updated.'; end if;

    actual := to_jsonb(new_item);
    select jsonb_object_agg(k, jsonb_build_object('from', prior->k, 'to', actual->k))
      into changes from jsonb_object_keys(patch) k where prior->k is distinct from actual->k;
    if changes is not null then
      insert into public.punch_item_audit(actor_name, session_id, action, item_id, details)
        values (btrim(editor_name), editor_session, 'update', old_item.id,
          jsonb_build_object('bulk', true, 'description', 'Bulk edit · PL-' || lpad(old_item.item_number::text,
            greatest(4,length(old_item.item_number::text)),'0') || ' ' || old_item.description, 'changes', changes));
      changed := changed + 1;
    end if;
  end loop;
  return changed;
end;
$$;
revoke all on function public.bulk_edit_punch_items(jsonb,text,uuid) from public, anon;
grant execute on function public.bulk_edit_punch_items(jsonb,text,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
