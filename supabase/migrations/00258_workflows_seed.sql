-- 00258 — Seed Standard wedding + Villa Toscana workflows (and shell Corporate /
-- Quince / Other), plus assignment rules. Idempotent by workflow slug.
--
-- Maps from today's journeys:
--   Standard wedding → journey_types "Direct (standard)"
--   Villa Toscana    → journey_types "Villa Toscana" (00124; no payment / no Quoted)
--
-- DO NOT apply to production without Drew's explicit OK (apply 00257 first).

do $seed$
declare
  j_direct   uuid;
  j_villa    uuid;
  v_villa    uuid;
  cat_villa  uuid;
  et_corp    uuid;
  et_quince  uuid;
  et_other   uuid;
  h_lead     uuid;
  h_contract uuid;
  h_booked   uuid;
  h_app      uuid;
  h_details  uuid;
  h_villa    uuid;
  h_villa_c  uuid;

  w_std      uuid;
  w_villa    uuid;
  w_corp     uuid;
  w_quince   uuid;
  w_other    uuid;

  s1 uuid; s2 uuid; s3 uuid; s4 uuid; s5 uuid; s6 uuid;
  pos int;
begin
  select id into j_direct from journey_types where name = 'Direct (standard)' limit 1;
  select id into j_villa from journey_types where name = 'Villa Toscana' limit 1;
  select id into v_villa from venues where name = 'Villa Toscana Miami' limit 1;
  select id into cat_villa from package_categories where name = 'Villa Toscana Packages' limit 1;
  select id into et_corp from event_types where name = 'Corporate' limit 1;
  select id into et_quince from event_types where name = 'Quince' limit 1;
  select id into et_other from event_types where name = 'Other' limit 1;

  select id into h_lead from booking_helpers where title = 'Active Lead' limit 1;
  select id into h_contract from booking_helpers where title = 'Send Contract' limit 1;
  select id into h_booked from booking_helpers
    where title = 'After Sign — Booking Agreement' limit 1;
  select id into h_app from booking_helpers where title = 'Send App Demo' limit 1;
  select id into h_details from booking_helpers
    where title = 'Employee Event Details & Confirmation' limit 1;
  select id into h_villa from booking_helpers where title = 'Booked - Villa Toscana' limit 1;
  select id into h_villa_c from booking_helpers
    where title = 'Booked Villa Contact Client' limit 1;

  -- =========================================================================
  -- Standard wedding (default)
  -- =========================================================================
  select id into w_std from workflows where slug = 'standard-wedding';
  if w_std is null then
    insert into workflows (name, slug, description, journey_type_id, is_default, version, published_at, sort_order)
    values (
      'Standard wedding',
      'standard-wedding',
      'Direct bookings: lead → quote → book → plan → event week → close-out. Couple path follows the Direct (standard) journey.',
      j_direct,
      true,
      1,
      now(),
      10
    )
    returning id into w_std;
  else
    update workflows set
      name = 'Standard wedding',
      description = 'Direct bookings: lead → quote → book → plan → event week → close-out. Couple path follows the Direct (standard) journey.',
      journey_type_id = coalesce(journey_type_id, j_direct),
      is_default = true,
      is_active = true,
      sort_order = 10,
      updated_at = now()
    where id = w_std;
  end if;

  -- wipe + reseed stages/steps for a clean, idempotent definition
  delete from workflow_stages where workflow_id = w_std;

  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id)
  values (gen_random_uuid(), w_std, 'Lead', 1, 'leads', 'event_date', null, h_lead)
  returning id into s1;
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id)
  values (gen_random_uuid(), w_std, 'Quoted', 2, 'pending', 'event_date', null, h_contract)
  returning id into s2;
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id)
  values (gen_random_uuid(), w_std, 'Booked', 3, 'booked', 'event_date', null, coalesce(h_app, h_booked))
  returning id into s3;
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id)
  values (gen_random_uuid(), w_std, 'Planning', 4, 'booked', 'event_date', -90, null)
  returning id into s4;
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id)
  values (gen_random_uuid(), w_std, 'Event week', 5, 'booked', 'event_date', -7, h_details)
  returning id into s5;
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id)
  values (gen_random_uuid(), w_std, 'Post-event', 6, 'booked', 'event_date', 0, null)
  returning id into s6;

  -- Lead steps
  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s1, 'Name, phone, and email on file', pos, 'event_date', null, 'office', 'auto', 'client_contact_on_file', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s1, 'Date and venue checked', pos, 'event_date', null, 'office', 'auto', 'date_and_venue_set', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s1, 'Package chosen', pos, 'event_date', null, 'office', 'auto', 'package_chosen', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, helper_id) values
    (s1, 'Follow-up text queued', pos, 'event_date', null, 'office', 'manual', null, null);

  -- Quoted
  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s2, 'Quote sent date recorded', pos, 'event_date', null, 'office', 'auto', 'quote_sent'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s2, 'Follow-up texts scheduled', pos, 'event_date', null, 'office', 'manual', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, helper_id) values
    (s2, 'Contract not sent yet', pos, 'event_date', null, 'office', 'auto', 'contract_not_sent', h_contract); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s2, 'After 7 days with no reply: suggest Ghosted', pos, 'event_date', null, 'office', 'manual', null);

  -- Booked
  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s3, 'Contract signed', pos, 'booked_date', 0, 'couple', 'auto', 'contract_signed'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s3, 'Retainer or add-on payment received', pos, 'booked_date', 3, 'couple', 'auto', 'deposit_paid', 'copy_pay_link'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, helper_id) values
    (s3, 'Planner invite sent', pos, 'booked_date', 7, 'office', 'manual', null, h_app); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s3, 'Crew assigned', pos, 'booked_date', 14, 'office', 'auto', 'staff_assigned', 'open_tab:staff');

  -- Planning
  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s4, 'Planner progress and last couple activity', pos, 'event_date', -90, 'couple', 'auto', 'planner_started', 'open_tab:notes'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s4, 'Content reports to review', pos, 'event_date', -60, 'office', 'manual', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s4, 'Planning call linked', pos, 'event_date', -45, 'office', 'manual', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s4, 'Balance schedule on track', pos, 'event_date', -30, 'office', 'auto', 'balance_schedule_ok', 'open_tab:financials');

  -- Event week
  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, helper_id) values
    (s5, 'Crew notified and confirmed', pos, 'event_date', -7, 'office', 'auto', 'staff_notified', h_details); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s5, 'Arrival times set', pos, 'event_date', -7, 'office', 'auto', 'staff_times_set', 'open_tab:staff'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s5, 'Run of show generated', pos, 'event_date', -5, 'office', 'auto', 'run_of_show_generated', 'generate_run_of_show'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s5, 'Load list built', pos, 'event_date', -3, 'crew', 'auto', 'gear_packed', 'open_tab:logistics');

  -- Post-event
  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s6, 'Crew hours approved', pos, 'event_date', 1, 'office', 'auto', 'crew_hours_approved', 'open_tab:staff'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s6, 'Expenses logged', pos, 'event_date', 2, 'office', 'manual', null, 'open_tab:financials'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s6, 'Balance at $0', pos, 'event_date', 3, 'office', 'auto', 'client_owes_zero', 'copy_pay_link'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s6, 'Review request sent', pos, 'event_date', 5, 'office', 'manual', null);

  -- =========================================================================
  -- Villa Toscana (no Quoted — venue sells the package; links Villa journey)
  -- =========================================================================
  select id into w_villa from workflows where slug = 'villa-toscana';
  if w_villa is null then
    insert into workflows (name, slug, description, journey_type_id, is_default, version, published_at, sort_order)
    values (
      'Villa Toscana',
      'villa-toscana',
      'Couples booked through Villa Toscana. The venue sells the package, so there is no quote stage. Couple path follows the Villa Toscana journey (no payment step).',
      j_villa,
      false,
      1,
      now(),
      20
    )
    returning id into w_villa;
  else
    update workflows set
      name = 'Villa Toscana',
      description = 'Couples booked through Villa Toscana. The venue sells the package, so there is no quote stage. Couple path follows the Villa Toscana journey (no payment step).',
      journey_type_id = coalesce(journey_type_id, j_villa),
      is_active = true,
      sort_order = 20,
      updated_at = now()
    where id = w_villa;
  end if;

  delete from workflow_stages where workflow_id = w_villa;

  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id, is_active)
  values (gen_random_uuid(), w_villa, 'Booked by Villa', 1, 'booked', 'booked_date', 3, h_villa, true)
  returning id into s1;
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id, is_active)
  values (gen_random_uuid(), w_villa, 'Onboarding', 2, 'booked', 'event_date', null, coalesce(h_villa_c, h_app), true)
  returning id into s2;
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id, is_active)
  values (gen_random_uuid(), w_villa, 'Planning', 3, 'booked', 'event_date', -90, null, true)
  returning id into s3;
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id, is_active)
  values (gen_random_uuid(), w_villa, 'Event week', 4, 'booked', 'event_date', -7, h_details, true)
  returning id into s4;
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id, is_active)
  values (gen_random_uuid(), w_villa, 'Post-event', 5, 'booked', 'event_date', 0, null, true)
  returning id into s5;
  -- Removed Quoted (kept inactive so the Settings UI can show "Removed from this workflow")
  insert into workflow_stages (id, workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id, is_active)
  values (gen_random_uuid(), w_villa, 'Quoted', 99, 'pending', 'event_date', null, h_contract, false);

  -- Booked by Villa
  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, helper_id) values
    (s1, 'Status set to Booked EV', pos, 'booked_date', 0, 'office', 'auto', 'status_booked', h_villa); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s1, 'Villa journey started', pos, 'booked_date', 0, 'office', 'auto', 'journey_started'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s1, 'Venue confirmation sent', pos, 'booked_date', 1, 'office', 'manual', null);

  -- Onboarding (couple journey — no payment)
  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s2, 'Couple confirmed info', pos, 'booked_date', 3, 'couple', 'manual', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s2, 'Venue partner agreement signed', pos, 'booked_date', 5, 'couple', 'auto', 'contract_signed'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, helper_id) values
    (s2, 'Onboarding call booked', pos, 'booked_date', 7, 'couple', 'manual', null, h_villa_c); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, helper_id) values
    (s2, 'App invite sent', pos, 'booked_date', 7, 'office', 'manual', null, h_app); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s2, 'Crew assigned', pos, 'booked_date', 14, 'office', 'auto', 'staff_assigned');

  -- Planning / Event week / Post (same shape as Standard, without retainer)
  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s3, 'Planner progress and last couple activity', pos, 'event_date', -90, 'couple', 'auto', 'planner_started', 'open_tab:notes'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s3, 'Content reports to review', pos, 'event_date', -60, 'office', 'manual', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s3, 'Planning call linked', pos, 'event_date', -45, 'office', 'manual', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s3, 'Client add-on balance on track', pos, 'event_date', -30, 'office', 'auto', 'balance_schedule_ok', 'open_tab:financials');

  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, helper_id) values
    (s4, 'Crew notified and confirmed', pos, 'event_date', -7, 'office', 'auto', 'staff_notified', h_details); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s4, 'Arrival times set', pos, 'event_date', -7, 'office', 'auto', 'staff_times_set', 'open_tab:staff'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s4, 'Run of show generated', pos, 'event_date', -5, 'office', 'auto', 'run_of_show_generated', 'generate_run_of_show'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s4, 'Load list built', pos, 'event_date', -3, 'crew', 'auto', 'gear_packed', 'open_tab:logistics');

  pos := 0;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check, builtin_action) values
    (s5, 'Crew hours approved', pos, 'event_date', 1, 'office', 'auto', 'crew_hours_approved', 'open_tab:staff'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s5, 'Expenses logged', pos, 'event_date', 2, 'office', 'manual', null); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s5, 'Client add-on balance at $0', pos, 'event_date', 3, 'office', 'auto', 'client_owes_zero'); pos := pos + 1;
  insert into workflow_steps (stage_id, name, position, timing_anchor, timing_days, owner, completion, auto_check) values
    (s5, 'Review request sent', pos, 'event_date', 5, 'office', 'manual', null);

  -- =========================================================================
  -- Shell workflows (Corporate / Quince / Other) — same skeleton as Standard
  -- =========================================================================
  select id into w_corp from workflows where slug = 'corporate';
  if w_corp is null then
    insert into workflows (name, slug, description, journey_type_id, is_default, version, published_at, sort_order)
    values ('Corporate', 'corporate', 'Corporate events. Starts from the Standard wedding skeleton — edit stages in Settings.', j_direct, false, 1, now(), 30)
    returning id into w_corp;
  end if;
  if not exists (select 1 from workflow_stages where workflow_id = w_corp) then
    insert into workflow_stages (workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id)
    select w_corp, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id
    from workflow_stages where workflow_id = w_std and is_active
    order by position;
  end if;

  select id into w_quince from workflows where slug = 'quince';
  if w_quince is null then
    insert into workflows (name, slug, description, journey_type_id, is_default, version, published_at, sort_order)
    values ('Quince', 'quince', 'Quinceañera events. Starts from the Standard wedding skeleton — edit stages in Settings.', j_direct, false, 1, now(), 40)
    returning id into w_quince;
  end if;
  if not exists (select 1 from workflow_stages where workflow_id = w_quince) then
    insert into workflow_stages (workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id)
    select w_quince, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id
    from workflow_stages where workflow_id = w_std and is_active
    order by position;
  end if;

  select id into w_other from workflows where slug = 'other';
  if w_other is null then
    insert into workflows (name, slug, description, journey_type_id, is_default, version, published_at, sort_order)
    values ('Other', 'other', 'Catch-all event types. Starts from the Standard wedding skeleton — edit stages in Settings.', j_direct, false, 1, now(), 50)
    returning id into w_other;
  end if;
  if not exists (select 1 from workflow_stages where workflow_id = w_other) then
    insert into workflow_stages (workflow_id, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id)
    select w_other, name, position, entry_status_group, entry_timing_anchor, entry_days_offset, primary_helper_id
    from workflow_stages where workflow_id = w_std and is_active
    order by position;
  end if;

  -- =========================================================================
  -- Assignment rules (priority ascending = first match wins)
  -- =========================================================================
  delete from workflow_rules;

  if v_villa is not null then
    insert into workflow_rules (workflow_id, priority, venue_id)
    values (w_villa, 10, v_villa);
  end if;
  if cat_villa is not null then
    insert into workflow_rules (workflow_id, priority, package_category_id)
    values (w_villa, 20, cat_villa);
  end if;
  if et_corp is not null then
    insert into workflow_rules (workflow_id, priority, event_type_id)
    values (w_corp, 30, et_corp);
  end if;
  if et_quince is not null then
    insert into workflow_rules (workflow_id, priority, event_type_id)
    values (w_quince, 40, et_quince);
  end if;
  if et_other is not null then
    insert into workflow_rules (workflow_id, priority, event_type_id)
    values (w_other, 50, et_other);
  end if;
  -- Fallback: everything else → Standard wedding
  insert into workflow_rules (workflow_id, priority)
  values (w_std, 1000);

end $seed$;
