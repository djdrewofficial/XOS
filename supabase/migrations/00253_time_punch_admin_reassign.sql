-- 00253: extend office punch UPDATE RPC so admins can reassign a punch to
-- another event assignment (or general shift) in one audited transaction.
-- Depends on 00232 (xos_time_punch_admin_update) and 00247 (staff_shift_id).
-- Safe to re-run. Does not change production data by itself.

create or replace function public.xos_time_punch_admin_update(
  p_id uuid,
  p_patch jsonb,
  p_reason text
)
returns public.time_punches
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.time_punches;
  new_es uuid;
  new_ss uuid;
  new_event uuid;
  new_emp uuid;
  es_row record;
  ss_row record;
begin
  if auth.uid() is not null and not public.xos_sees_all_events() then
    raise exception 'only office can edit punches' using errcode = '42501';
  end if;
  perform public.xos_set_punch_edit_reason(p_reason);

  select * into r from public.time_punches where id = p_id;
  if r.id is null then
    raise exception 'punch not found' using errcode = 'P0002';
  end if;

  new_es := case
    when p_patch ? 'event_staff_id' then nullif(p_patch->>'event_staff_id', '')::uuid
    else r.event_staff_id
  end;
  new_ss := case
    when p_patch ? 'staff_shift_id' then nullif(p_patch->>'staff_shift_id', '')::uuid
    else r.staff_shift_id
  end;

  -- Reassigning to an event assignment clears the general-shift parent (and vice versa).
  if p_patch ? 'event_staff_id' and nullif(p_patch->>'event_staff_id', '') is not null then
    new_ss := null;
  end if;
  if p_patch ? 'staff_shift_id' and nullif(p_patch->>'staff_shift_id', '') is not null then
    new_es := null;
  end if;

  if new_es is not null then
    select es.id, es.employee_id, es.event_id
      into es_row
    from public.event_staff es
    where es.id = new_es;
    if es_row.id is null then
      raise exception 'assignment not found' using errcode = 'P0002';
    end if;
    new_emp := es_row.employee_id;
    new_event := es_row.event_id;
  elsif new_ss is not null then
    select ss.id, ss.employee_id
      into ss_row
    from public.staff_shifts ss
    where ss.id = new_ss;
    if ss_row.id is null then
      raise exception 'shift not found' using errcode = 'P0002';
    end if;
    new_emp := ss_row.employee_id;
    new_event := null;
  else
    raise exception 'punch must belong to an event assignment or a general shift'
      using errcode = '23514';
  end if;

  update public.time_punches tp
  set
    event_staff_id = new_es,
    staff_shift_id = new_ss,
    event_id = new_event,
    employee_id = new_emp,
    punch_type = coalesce(p_patch->>'punch_type', tp.punch_type),
    punched_at = coalesce((p_patch->>'punched_at')::timestamptz, tp.punched_at),
    lat = case when p_patch ? 'lat' then nullif(p_patch->>'lat', '')::numeric else tp.lat end,
    lng = case when p_patch ? 'lng' then nullif(p_patch->>'lng', '')::numeric else tp.lng end,
    accuracy_m = case when p_patch ? 'accuracy_m' then nullif(p_patch->>'accuracy_m', '')::numeric else tp.accuracy_m end,
    venue_lat = case when p_patch ? 'venue_lat' then nullif(p_patch->>'venue_lat', '')::numeric else tp.venue_lat end,
    venue_lng = case when p_patch ? 'venue_lng' then nullif(p_patch->>'venue_lng', '')::numeric else tp.venue_lng end,
    distance_m = case when p_patch ? 'distance_m' then nullif(p_patch->>'distance_m', '')::numeric else tp.distance_m end,
    location_missing = coalesce((p_patch->>'location_missing')::boolean, tp.location_missing),
    note = case when p_patch ? 'note' then nullif(p_patch->>'note', '') else tp.note end,
    source = coalesce(nullif(p_patch->>'source', ''), 'admin'),
    deleted_at = case
      when p_patch ? 'deleted_at' then nullif(p_patch->>'deleted_at', '')::timestamptz
      else tp.deleted_at
    end
  where tp.id = p_id
  returning * into r;

  if r.id is null then
    raise exception 'punch not found' using errcode = 'P0002';
  end if;
  return r;
end;
$$;

comment on function public.xos_time_punch_admin_update(uuid, jsonb, text) is
  'Office punch UPDATE with reason in one transaction; supports reassign to event_staff or staff_shift (audited by trigger).';
