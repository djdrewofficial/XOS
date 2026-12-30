-- IDEMPOTENT BACKFILL — DO NOT RUN without Drew's approval.
-- Shared prod/dev Supabase DB. Review the audit query in
-- scripts/audit-photobooth-planner-gaps.sql first.
--
-- For each upcoming, non-archived, planning_seeded event that:
--   • has a mapped photobooth add-on, AND
--   • has NO planning_sections.module = 'photobooth' row,
-- clone the library photobooth template section (+ its questions) into the
-- end of the intro chapter ("Let's Plan", else "Let's Get Started!"), shifting
-- later sort_orders by +1. Skips events with no intro headline (appends at
-- max(sort_order)+1 only when the event already has sections).
--
-- Safe to re-run: events that already have a photobooth section are skipped.

do $$
declare
  pb_template_id uuid := '5b6dc85b-7678-4351-9721-72d0c95d0665'; -- Your Photo-booth Xperience (library)
  r record;
  ts record;
  insert_pos int;
  chapter_start int;
  next_headline int;
  max_ord int;
  new_section_id uuid;
  q record;
begin
  select * into ts
  from public.planning_template_sections
  where id = pb_template_id;
  if ts.id is null then
    raise exception 'Photobooth library template section % not found', pb_template_id;
  end if;

  for r in
    with mapped as (
      select distinct ast.addon_id
      from public.addon_section_templates ast
      where ast.template_section_id = pb_template_id
    )
    select e.id as event_id, e.name as event_name
    from public.events e
    where e.event_date >= current_date
      and e.archived_at is null
      and e.planning_seeded is true
      and exists (
        select 1
        from public.event_addons ea
        join mapped m on m.addon_id = ea.addon_id
        where ea.event_id = e.id
      )
      and not exists (
        select 1
        from public.planning_sections ps
        where ps.event_id = e.id
          and ps.module = 'photobooth'
      )
      and exists (
        select 1 from public.planning_sections ps where ps.event_id = e.id
      )
    order by e.event_date, e.name
  loop
    select max(ps.sort_order) into max_ord
    from public.planning_sections ps
    where ps.event_id = r.event_id;
    max_ord := coalesce(max_ord, -1);

    select h.sort_order into chapter_start
    from public.planning_sections h
    where h.event_id = r.event_id
      and h.section_type = 'headline'
      and h.deleted_by_host_at is null
      and lower(trim(h.title)) in (
        lower(trim('Let''s Plan')),
        lower(trim('Let''s Get Started!')),
        lower(trim('Let''s get started!'))
      )
    order by
      case lower(trim(h.title))
        when lower(trim('Let''s Plan')) then 0
        else 1
      end,
      h.sort_order
    limit 1;

    if chapter_start is null then
      insert_pos := max_ord + 1;
    else
      select min(h2.sort_order) into next_headline
      from public.planning_sections h2
      where h2.event_id = r.event_id
        and h2.section_type = 'headline'
        and h2.deleted_by_host_at is null
        and h2.sort_order > chapter_start;
      insert_pos := coalesce(next_headline, max_ord + 1);
    end if;

    -- Open a gap.
    update public.planning_sections
    set sort_order = sort_order + 1
    where event_id = r.event_id
      and sort_order >= insert_pos;

    insert into public.planning_sections (
      event_id,
      template_section_id,
      title,
      icon,
      section_type,
      intro,
      time_label,
      client_editable,
      guest_enabled,
      song_limit,
      must_play_limit,
      songs_enabled,
      questions_enabled,
      notes_enabled,
      time_enabled,
      is_playlist,
      on_timeline,
      on_music,
      ai_picks_enabled,
      section_cover_url,
      permissions,
      module,
      sort_order
    )
    values (
      r.event_id,
      ts.id,
      ts.title,
      ts.icon,
      ts.section_type,
      ts.intro,
      ts.time_label,
      ts.client_editable,
      ts.guest_enabled,
      ts.song_limit,
      ts.must_play_limit,
      ts.songs_enabled,
      ts.questions_enabled,
      ts.notes_enabled,
      ts.time_enabled,
      coalesce(ts.is_playlist, false),
      null,
      null,
      ts.ai_picks_enabled,
      ts.section_cover_url,
      ts.permissions,
      ts.module,
      insert_pos
    )
    returning id into new_section_id;

    for q in
      select *
      from public.planning_template_questions
      where template_section_id = ts.id
      order by sort_order
    loop
      insert into public.planning_questions (
        section_id,
        event_id,
        prompt,
        help_text,
        answer_type,
        options,
        required,
        sort_order,
        condition_values
      )
      values (
        new_section_id,
        r.event_id,
        q.prompt,
        q.help_text,
        q.answer_type,
        q.options,
        q.required,
        q.sort_order,
        coalesce(q.condition_values, '{}'::text[])
      );
    end loop;

    raise notice 'Inserted photobooth section % on % (%) at sort_order %',
      new_section_id, r.event_name, r.event_id, insert_pos;
  end loop;
end $$;
