-- READ-ONLY audit: upcoming events that have a mapped photobooth add-on but
-- whose planner is missing the photobooth moment, OR has it outside the intro
-- chapter ("Let's Plan" / "Let's Get Started!"). 'removed_by_couple' means the
-- couple deleted it themselves; the backfill leaves those alone.
--
-- Safe to run anytime. Does not write.
-- Example real gap: Mia & Dylan (36842c7f-3be0-4979-b0ce-bcf9c039a1ab) —
-- Lux Photo-Booth add-on attached, Wedding 2026 template seeded, no photobooth section.

with mapped_photobooth as (
  select distinct
    ast.addon_id,
    ast.template_section_id,
    pts.title as section_title
  from public.addon_section_templates ast
  join public.planning_template_sections pts on pts.id = ast.template_section_id
  where pts.module = 'photobooth'
),
attached as (
  select
    e.id as event_id,
    e.name as event_name,
    e.event_date,
    e.planning_seeded,
    e.planning_template_id,
    pt.name as planning_template_name,
    a.id as addon_id,
    a.name as addon_name,
    m.template_section_id,
    m.section_title
  from public.events e
  join public.event_addons ea on ea.event_id = e.id
  join public.addons a on a.id = ea.addon_id
  join mapped_photobooth m on m.addon_id = a.id
  left join public.planning_templates pt on pt.id = e.planning_template_id
  where e.event_date >= current_date
    and e.archived_at is null
),
pb as (
  select
    ps.event_id,
    ps.id as section_id,
    ps.sort_order,
    ps.template_section_id
  from public.planning_sections ps
  where ps.module = 'photobooth'
    and ps.deleted_by_host_at is null
),
-- Chapter membership: content rows after an intro headline and before the next headline.
chapter_bounds as (
  select
    e.id as event_id,
    h.id as headline_id,
    h.title as headline_title,
    h.sort_order as chapter_start,
    coalesce(
      (
        select min(h2.sort_order)
        from public.planning_sections h2
        where h2.event_id = e.id
          and h2.section_type = 'headline'
          and h2.deleted_by_host_at is null
          and h2.sort_order > h.sort_order
      ),
      2147483647
    ) as chapter_end_exclusive
  from public.events e
  join public.planning_sections h on h.event_id = e.id
  where h.section_type = 'headline'
    and h.deleted_by_host_at is null
    and lower(trim(h.title)) in (
      lower(trim('Let''s Plan')),
      lower(trim('Let''s Get Started!')),
      lower(trim('Let''s get started!'))
    )
)
select
  att.event_id,
  att.event_name,
  att.event_date,
  att.planning_seeded,
  att.planning_template_name,
  att.addon_name,
  att.template_section_id,
  pb.section_id as photobooth_section_id,
  pb.sort_order as photobooth_sort_order,
  cb.headline_title as intro_chapter_title,
  case
    when pb.section_id is null and exists (
      select 1 from public.planning_sections del
      where del.event_id = att.event_id
        and del.module = 'photobooth'
        and del.deleted_by_host_at is not null
    ) then 'removed_by_couple'
    when pb.section_id is null then 'missing'
    when cb.headline_id is null then 'present_no_intro_chapter'
    when pb.sort_order > cb.chapter_start
      and pb.sort_order < cb.chapter_end_exclusive then 'inside_intro'
    else 'outside_intro'
  end as photobooth_status
from attached att
left join pb on pb.event_id = att.event_id
left join chapter_bounds cb on cb.event_id = att.event_id
where
  pb.section_id is null
  or cb.headline_id is null
  or not (
    pb.sort_order > cb.chapter_start
    and pb.sort_order < cb.chapter_end_exclusive
  )
order by att.event_date, att.event_name;
