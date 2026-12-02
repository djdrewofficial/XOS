-- Atomic Change Package for events: switch package, clear overrides, delete
-- confirmed default add-ons/equipment, apply new defaults (without re-adding
-- removed ones), and write one rich Event Log entry. Never touches payments.
--
-- Also teaches log_event_changes() to skip its short "Package changed to …"
-- line when xos.skip_package_log = '1' (transaction-local), so Change Package
-- can write a single detailed log without a duplicate.

create or replace function public.log_event_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_booked boolean;
  v_def uuid;
  v_skip_pkg text;
begin
  if tg_op = 'INSERT' then
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Event created');
    return new;
  end if;

  if old.status_id is distinct from new.status_id then
    select name, is_booked_group into v_name, v_booked from event_statuses where id = new.status_id;
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Status changed to ' || coalesce(v_name, '(none)'));

    select id into v_def from custom_date_definitions where name = 'Date Status Changed';
    if v_def is not null then
      insert into event_custom_dates (event_id, definition_id, value)
      values (new.id, v_def, current_date)
      on conflict (event_id, definition_id) do update set value = excluded.value;
    end if;

    if coalesce(v_booked, false) and new.booked_date is null then
      new.booked_date := current_date;
      insert into event_logs (event_id, actor, action)
      values (new.id, current_actor(), 'Date Booked set to ' || current_date::text);
    end if;
  end if;

  if old.event_date is distinct from new.event_date then
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Event date changed: ' || coalesce(old.event_date::text, '—') || ' → ' || coalesce(new.event_date::text, '—'));
  end if;
  if old.start_time is distinct from new.start_time or old.end_time is distinct from new.end_time or old.setup_time is distinct from new.setup_time then
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Times changed: setup ' || coalesce(new.setup_time::text, '—') || ', start ' || coalesce(new.start_time::text, '—') || ', end ' || coalesce(new.end_time::text, '—'));
  end if;
  if old.venue_id is distinct from new.venue_id then
    select name into v_name from venues where id = new.venue_id;
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Venue changed to ' || coalesce(v_name, '(none)'));
  end if;
  -- Change Package sets xos.skip_package_log so it can write one rich log line.
  v_skip_pkg := nullif(current_setting('xos.skip_package_log', true), '');
  if old.package_id is distinct from new.package_id and coalesce(v_skip_pkg, '') <> '1' then
    select name into v_name from packages where id = new.package_id;
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Package changed to ' || coalesce(v_name, '(none)'));
  end if;
  if old.name is distinct from new.name then
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Event name changed to "' || coalesce(new.name, '') || '"');
  end if;
  if old.inquiry_source_id is distinct from new.inquiry_source_id then
    select name into v_name from inquiry_sources where id = new.inquiry_source_id;
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Inquiry source set to ' || coalesce(v_name, '(none)'));
  end if;
  if old.contract_sent_date is distinct from new.contract_sent_date then
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Contract Sent date set to ' || coalesce(new.contract_sent_date::text, '—'));
  end if;
  if old.contract_due_date is distinct from new.contract_due_date then
    insert into event_logs (event_id, actor, action)
    values (new.id, current_actor(), 'Contract Due date set to ' || coalesce(new.contract_due_date::text, '—'));
  end if;

  return new;
end;
$$;

create or replace function public.change_event_package(
  p_event_id uuid,
  p_new_package_id uuid,
  p_custom_price numeric default null,
  p_remove_event_addon_ids uuid[] default '{}',
  p_remove_event_equipment_ids uuid[] default '{}',
  p_skip_deposit boolean default false,
  p_actor text default null,
  p_log_action text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_event record;
  v_old_pkg record;
  v_new_pkg record;
  v_old_name text;
  v_old_price numeric;
  v_new_price numeric;
  v_effective numeric;
  v_dow text;
  v_range_price numeric;
  v_weekday jsonb;
  v_manual boolean;
  v_override numeric;
  v_removed_addon_ids uuid[] := '{}';
  v_removed_item_ids uuid[] := '{}';
  v_removed_system_ids uuid[] := '{}';
  v_added_addon_ids uuid[] := '{}';
  v_addon record;
  v_equip record;
  v_actor text;
  v_log text;
begin
  if p_new_package_id is null then
    raise exception 'Choose a package.';
  end if;

  select e.id, e.event_date, e.package_id, e.package_price_override, e.package_price_locked,
         e.deposit_value
    into v_event
  from events e
  where e.id = p_event_id
  for update;
  if not found then
    raise exception 'Event not found.';
  end if;

  if v_event.package_id is not distinct from p_new_package_id then
    raise exception 'That package is already on this event.';
  end if;

  select p.id, p.name, p.default_price, p.deposit_value, p.deposit_pct, p.weekday_prices
    into v_new_pkg
  from packages p
  where p.id = p_new_package_id;
  if not found then
    raise exception 'Package not found.';
  end if;

  if v_event.package_id is not null then
    select p.id, p.name, p.default_price, p.weekday_prices
      into v_old_pkg
    from packages p
    where p.id = v_event.package_id;
  end if;
  v_old_name := coalesce(v_old_pkg.name, case when v_event.package_id is null then 'No package' else 'Previous package' end);
  v_old_price := coalesce(
    v_event.package_price_override,
    v_event.package_price_locked,
    v_old_pkg.default_price,
    0
  );

  -- Resolve new package effective price: date range > weekday > default
  v_effective := coalesce(v_new_pkg.default_price, 0);
  if v_event.event_date is not null then
    v_weekday := coalesce(v_new_pkg.weekday_prices, '{}'::jsonb);
    v_dow := extract(dow from v_event.event_date)::int::text;
    if v_weekday ? v_dow then
      v_effective := (v_weekday ->> v_dow)::numeric;
    end if;
    select pdp.price into v_range_price
    from package_date_prices pdp
    where pdp.package_id = p_new_package_id
      and pdp.start_date <= v_event.event_date
      and pdp.end_date >= v_event.event_date
    order by pdp.created_at desc
    limit 1;
    if found then
      v_effective := v_range_price;
    end if;
  end if;
  v_new_price := v_effective;

  v_manual := p_custom_price is not null;
  if v_manual then
    if p_custom_price < 0 then
      raise exception 'Custom price cannot be negative.';
    end if;
    v_override := p_custom_price;
    v_new_price := p_custom_price;
  else
    if v_effective is distinct from coalesce(v_new_pkg.default_price, 0) then
      v_override := v_effective;
    else
      v_override := null;
    end if;
  end if;

  -- Catalog ids for confirmed removals (do not re-add as new defaults)
  select coalesce(array_agg(ea.addon_id), '{}')
    into v_removed_addon_ids
  from event_addons ea
  where ea.event_id = p_event_id
    and ea.id = any (coalesce(p_remove_event_addon_ids, '{}'));

  select coalesce(array_agg(ee.item_id) filter (where ee.item_id is not null), '{}'),
         coalesce(array_agg(ee.system_id) filter (where ee.system_id is not null), '{}')
    into v_removed_item_ids, v_removed_system_ids
  from event_equipment ee
  where ee.event_id = p_event_id
    and ee.id = any (coalesce(p_remove_event_equipment_ids, '{}'));

  -- Skip the short trigger log; we write one rich line below.
  perform set_config('xos.skip_package_log', '1', true);

  update events
  set package_id = p_new_package_id,
      package_price_override = v_override,
      package_description_override = null
  where id = p_event_id;

  if coalesce(array_length(p_remove_event_addon_ids, 1), 0) > 0 then
    delete from event_addons
    where event_id = p_event_id
      and id = any (p_remove_event_addon_ids);
  end if;

  if coalesce(array_length(p_remove_event_equipment_ids, 1), 0) > 0 then
    delete from event_equipment
    where event_id = p_event_id
      and id = any (p_remove_event_equipment_ids);
  end if;

  -- Deposit default only when allowed and still 0 (never touch payments)
  if not coalesce(p_skip_deposit, false) and coalesce((select deposit_value from events where id = p_event_id), 0) = 0 then
    if v_new_pkg.deposit_pct is not null and v_new_pkg.deposit_pct > 0 then
      update events
      set deposit_value = round(v_effective * v_new_pkg.deposit_pct) / 100
      where id = p_event_id;
    elsif coalesce(v_new_pkg.deposit_value, 0) > 0 then
      update events
      set deposit_value = v_new_pkg.deposit_value
      where id = p_event_id;
    end if;
  end if;

  -- New package default add-ons (skip existing + confirmed removals)
  for v_addon in
    select pad.addon_id, pad.quantity
    from package_addon_defaults pad
    where pad.package_id = p_new_package_id
      and not exists (
        select 1 from event_addons ea
        where ea.event_id = p_event_id and ea.addon_id = pad.addon_id
      )
      and not (pad.addon_id = any (v_removed_addon_ids))
  loop
    insert into event_addons (event_id, addon_id, quantity)
    values (p_event_id, v_addon.addon_id, coalesce(nullif(v_addon.quantity, 0), 1));
    v_added_addon_ids := array_append(v_added_addon_ids, v_addon.addon_id);

    -- Addon equipment defaults (same skip-if-exists rules as assignAddonEquipment)
    insert into event_equipment (event_id, item_id, system_id, quantity)
    select p_event_id, aed.item_id, aed.system_id, aed.quantity
    from addon_equipment_defaults aed
    where aed.addon_id = v_addon.addon_id
      and (
        (aed.item_id is not null and not exists (
          select 1 from event_equipment ee
          where ee.event_id = p_event_id and ee.item_id = aed.item_id
        ) and not (aed.item_id = any (v_removed_item_ids)))
        or
        (aed.system_id is not null and aed.item_id is null and not exists (
          select 1 from event_equipment ee
          where ee.event_id = p_event_id and ee.system_id = aed.system_id
        ) and not (aed.system_id = any (v_removed_system_ids)))
      );
  end loop;

  -- Package equipment defaults
  for v_equip in
    select ped.item_id, ped.system_id, ped.quantity
    from package_equipment_defaults ped
    where ped.package_id = p_new_package_id
  loop
    if v_equip.item_id is not null then
      if v_equip.item_id = any (v_removed_item_ids) then
        continue;
      end if;
      if exists (
        select 1 from event_equipment ee
        where ee.event_id = p_event_id and ee.item_id = v_equip.item_id
      ) then
        continue;
      end if;
    elsif v_equip.system_id is not null then
      if v_equip.system_id = any (v_removed_system_ids) then
        continue;
      end if;
      if exists (
        select 1 from event_equipment ee
        where ee.event_id = p_event_id and ee.system_id = v_equip.system_id
      ) then
        continue;
      end if;
    else
      continue;
    end if;
    insert into event_equipment (event_id, item_id, system_id, quantity)
    values (p_event_id, v_equip.item_id, v_equip.system_id, coalesce(nullif(v_equip.quantity, 0), 1));
  end loop;

  v_actor := coalesce(nullif(btrim(p_actor), ''), current_actor(), 'system');
  v_log := coalesce(
    nullif(btrim(p_log_action), ''),
    'Package changed from ' || v_old_name || ' to ' || v_new_pkg.name
  );
  insert into event_logs (event_id, actor, action)
  values (p_event_id, v_actor, v_log);

  return jsonb_build_object(
    'ok', true,
    'old_package_name', v_old_name,
    'old_price', v_old_price,
    'new_package_name', v_new_pkg.name,
    'new_price', v_new_price,
    'added_addon_ids', to_jsonb(v_added_addon_ids)
  );
end;
$$;

revoke all on function public.change_event_package(uuid, uuid, numeric, uuid[], uuid[], boolean, text, text) from public, anon;
grant execute on function public.change_event_package(uuid, uuid, numeric, uuid[], uuid[], boolean, text, text) to authenticated, service_role;

comment on function public.change_event_package(uuid, uuid, numeric, uuid[], uuid[], boolean, text, text) is
  'Atomic event package change with confirmed add-on/equipment removals; never writes payments.';
