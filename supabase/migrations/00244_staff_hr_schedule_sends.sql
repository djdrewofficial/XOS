-- Staff / HR: audit log for "Send schedule" from the Who's Working dashboard,
-- plus point the legacy time-off bell link at the new employee profile URL.
-- Not applied by the agent; Drew applies via Supabase MCP / SQL editor after merge.

-- ============ Schedule send audit ============
create table if not exists public.staff_schedule_sends (
  id uuid primary key default gen_random_uuid(),
  sent_by uuid references public.employees(id) on delete set null,
  range_start date not null,
  range_end date not null,
  recipient_count int not null default 0,
  email_count int not null default 0,
  sms_count int not null default 0,
  skipped jsonb not null default '[]'::jsonb,
  recipients jsonb not null default '[]'::jsonb,
  email_log_ids uuid[] not null default '{}',
  sms_log_ids uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

create index if not exists staff_schedule_sends_created_idx
  on public.staff_schedule_sends (created_at desc);

alter table public.staff_schedule_sends enable row level security;

do $$ begin
  create policy "authenticated full access" on public.staff_schedule_sends
    for all to authenticated using (true) with check (true);
exception when duplicate_object then null;
end $$;

-- Restrictive field-staff policy (office sees all; field staff see none of the
-- company-wide send log). Mirrors the pattern in 00218.
do $$ begin
  create policy "field_staff_staff_schedule_sends" on public.staff_schedule_sends
    as restrictive for all to authenticated
    using (public.xos_sees_all_events())
    with check (public.xos_sees_all_events());
exception when duplicate_object then null;
end $$;

-- ============ Time-off notification href → Staff / HR employees path ============
-- Keep the live notify_time_off() title/body/employee-name lookup exactly as in
-- production (00032 + later edits). Change ONLY the href to the new profile path.
-- Trigger time_off_notify (after insert on employee_time_off) is unchanged.
create or replace function public.notify_time_off()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare emp_name text;
begin
  if new.status = 'pending' then
    select first_name || ' ' || last_name into emp_name from employees where id = new.employee_id;
    perform create_notification(
      'time_off_requests',
      format('Time off request — %s', coalesce(emp_name, 'employee')),
      format('%s → %s', new.start_date, new.end_date),
      '/staff/employees/' || new.employee_id::text
    );
  end if;
  return new;
end;
$$;

-- Catalog row used by the newer notification dispatcher (href for in-app bell).
update public.notification_types
set href_tpl = '/staff/time-off'
where key = 'time_off_request'
  and (href_tpl is null or href_tpl in ('/employees', '/employees/'));
