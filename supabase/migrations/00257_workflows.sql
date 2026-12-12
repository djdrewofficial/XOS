-- 00257 — Event workflows (Phase 2 of the event-page redesign).
--
-- Editable stages + steps that drive the stage tracker and next-step card.
-- Links to journey_types (couple-facing) and booking_helpers (primary / step
-- actions). Feature flag company_settings.workflows_enabled defaults OFF so
-- prod keeps today's SigningChecklist gate until Drew flips it.
--
-- DO NOT apply to production without Drew's explicit OK.

-- ---------------------------------------------------------------------------
-- Feature flag
-- ---------------------------------------------------------------------------
alter table public.company_settings
  add column if not exists workflows_enabled boolean not null default false;

comment on column public.company_settings.workflows_enabled is
  'When true, the event page stage tracker + next-step card read from workflows. Off = today''s SigningChecklist-only logic.';

-- ---------------------------------------------------------------------------
-- workflows
-- ---------------------------------------------------------------------------
create table if not exists public.workflows (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  slug             text not null,
  description      text,
  journey_type_id  uuid references public.journey_types(id) on delete set null,
  is_default       boolean not null default false,
  version          int not null default 1,
  published_at     timestamptz,
  is_active        boolean not null default true,
  sort_order       int not null default 0,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint workflows_slug_unique unique (slug)
);

create unique index if not exists workflows_one_default
  on public.workflows (is_default) where is_default;

comment on table public.workflows is
  'Ops plan for one kind of event (stages + steps). Couple-facing path stays on journey_types via journey_type_id.';

-- ---------------------------------------------------------------------------
-- workflow_stages
-- ---------------------------------------------------------------------------
create table if not exists public.workflow_stages (
  id                   uuid primary key default gen_random_uuid(),
  workflow_id          uuid not null references public.workflows(id) on delete cascade,
  name                 text not null,
  -- Sort key only, not unique: the editor reorders one row at a time and
  -- removed (inactive) stages keep their old slot.
  position             int not null default 0,
  -- Entry: status group and/or a day offset from event_date or booked_date.
  entry_status_group   text check (entry_status_group is null or entry_status_group in ('leads','pending','booked','lost')),
  entry_timing_anchor  text not null default 'event_date'
                         check (entry_timing_anchor in ('event_date','booked_date')),
  -- event_date + negative N = eligible when days-until-event <= |N| (and not past).
  -- event_date + 0 (or positive) = eligible on/after the event day (days-until <= -N).
  -- booked_date + N = eligible when days-since-booked <= N (and >= 0).
  -- null offset = status-only (and not past the event, unless status is lost).
  entry_days_offset    int,
  primary_helper_id    uuid references public.booking_helpers(id) on delete set null,
  is_active            boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create index if not exists workflow_stages_workflow_idx
  on public.workflow_stages (workflow_id, position);

-- ---------------------------------------------------------------------------
-- workflow_steps
-- ---------------------------------------------------------------------------
create table if not exists public.workflow_steps (
  id                   uuid primary key default gen_random_uuid(),
  stage_id             uuid not null references public.workflow_stages(id) on delete cascade,
  name                 text not null,
  position             int not null default 0,
  timing_anchor        text not null default 'event_date'
                         check (timing_anchor in ('event_date','booked_date','stage_start','prior_step')),
  timing_days          int,
  timing_prior_step_id uuid references public.workflow_steps(id) on delete set null,
  owner                text not null default 'office'
                         check (owner in ('office','crew','couple')),
  completion           text not null default 'manual'
                         check (completion in ('auto','manual')),
  -- Key from src/lib/workflows/checks.ts (e.g. staff_assigned, contract_signed).
  auto_check           text,
  helper_id            uuid references public.booking_helpers(id) on delete set null,
  -- Built-in UI action when no helper: copy_pay_link, generate_run_of_show, open_tab:*.
  builtin_action       text,
  is_active            boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint workflow_steps_auto_needs_key check (
    completion <> 'auto' or auto_check is not null
  )
);

create index if not exists workflow_steps_stage_idx
  on public.workflow_steps (stage_id, position);

-- ---------------------------------------------------------------------------
-- workflow_rules (assignment; first match by priority wins)
-- ---------------------------------------------------------------------------
create table if not exists public.workflow_rules (
  id                   uuid primary key default gen_random_uuid(),
  workflow_id          uuid not null references public.workflows(id) on delete cascade,
  priority             int not null,
  event_type_id        uuid references public.event_types(id) on delete cascade,
  venue_id             uuid references public.venues(id) on delete cascade,
  package_id           uuid references public.packages(id) on delete cascade,
  package_category_id  uuid references public.package_categories(id) on delete cascade,
  inquiry_source_id    uuid references public.inquiry_sources(id) on delete cascade,
  is_active            boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint workflow_rules_priority_unique unique (priority)
);

create index if not exists workflow_rules_priority_idx
  on public.workflow_rules (priority);

comment on table public.workflow_rules is
  'Top-to-bottom assignment. Null condition columns are wildcards. A row with every condition null is the default fallback.';

-- ---------------------------------------------------------------------------
-- Per-event pin + override
-- ---------------------------------------------------------------------------
alter table public.events
  add column if not exists workflow_id uuid references public.workflows(id) on delete set null,
  add column if not exists workflow_override boolean not null default false;

create index if not exists events_workflow_id_idx on public.events (workflow_id);

comment on column public.events.workflow_id is
  'Resolved workflow. Set by rules on write paths, or by hand when workflow_override is true.';
comment on column public.events.workflow_override is
  'True when staff picked the workflow from the event Actions menu; rules must not overwrite.';

-- ---------------------------------------------------------------------------
-- event_step_status (manual ticks + cached auto results)
-- ---------------------------------------------------------------------------
create table if not exists public.event_step_status (
  event_id   uuid not null references public.events(id) on delete cascade,
  step_id    uuid not null references public.workflow_steps(id) on delete cascade,
  done_at    timestamptz,
  done_by    text,
  source     text check (source is null or source in ('auto','manual','skipped')),
  note       text,
  updated_at timestamptz not null default now(),
  primary key (event_id, step_id)
);

create index if not exists event_step_status_event_idx
  on public.event_step_status (event_id);

-- ---------------------------------------------------------------------------
-- RLS — staff manage; field staff read-only on config (same pattern as journeys)
-- ---------------------------------------------------------------------------
alter table public.workflows enable row level security;
alter table public.workflow_stages enable row level security;
alter table public.workflow_steps enable row level security;
alter table public.workflow_rules enable row level security;
alter table public.event_step_status enable row level security;

do $$ begin
  create policy "staff manage workflows" on public.workflows
    for all to authenticated using (xos_is_staff()) with check (xos_is_staff());
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "staff manage workflow_stages" on public.workflow_stages
    for all to authenticated using (xos_is_staff()) with check (xos_is_staff());
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "staff manage workflow_steps" on public.workflow_steps
    for all to authenticated using (xos_is_staff()) with check (xos_is_staff());
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "staff manage workflow_rules" on public.workflow_rules
    for all to authenticated using (xos_is_staff()) with check (xos_is_staff());
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "staff manage event_step_status" on public.event_step_status
    for all to authenticated using (xos_is_staff()) with check (xos_is_staff());
exception when duplicate_object then null; end $$;

-- Who may edit workflow configuration: master admin (owner) or admin tier.
-- Same identity resolution as xos_is_master() (00256): employees linked by
-- auth_user_id or through accounts.employee_id.
create or replace function public.xos_can_edit_workflows()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.xos_is_master() or exists (
    select 1 from employees e
    where (e.auth_user_id = auth.uid()
           or e.id in (select a.employee_id from accounts a
                       where a.auth_user_id = auth.uid() and a.account_type = 'staff'))
      and e.permission_tier = 'admin'
  );
$$;
revoke all on function public.xos_can_edit_workflows() from public, anon;
grant execute on function public.xos_can_edit_workflows() to authenticated, service_role;

-- Config tables: every staff login may read (event pages resolve the workflow),
-- only owner/admin may write. Restrictive, layered on the staff policies.
do $$
declare
  t text;
  cfg text[] := array['workflows', 'workflow_stages', 'workflow_steps', 'workflow_rules'];
begin
  foreach t in array cfg loop
    execute format('drop policy if exists "workflow admin ins" on public.%I', t);
    execute format('drop policy if exists "workflow admin upd" on public.%I', t);
    execute format('drop policy if exists "workflow admin del" on public.%I', t);
    execute format(
      'create policy "workflow admin ins" on public.%I as restrictive for insert to authenticated with check (xos_can_edit_workflows())',
      t
    );
    execute format(
      'create policy "workflow admin upd" on public.%I as restrictive for update to authenticated using (xos_can_edit_workflows()) with check (xos_can_edit_workflows())',
      t
    );
    execute format(
      'create policy "workflow admin del" on public.%I as restrictive for delete to authenticated using (xos_can_edit_workflows())',
      t
    );
  end loop;
end $$;

-- Per-event progress: field staff only see / touch events they are assigned to
-- (same shape as the 00218 "assigned" tables).
drop policy if exists "field staff scope" on public.event_step_status;
create policy "field staff scope" on public.event_step_status as restrictive for all to authenticated
  using (xos_sees_all_events() or xos_is_assigned(event_id))
  with check (xos_sees_all_events() or xos_is_assigned(event_id));
