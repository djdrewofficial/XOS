-- Rollback for 00268_payment_auto_tag_past_events.sql. NOT a numbered
-- migration — run by hand in the SQL editor if needed.
--
-- Order: revert/redeploy the app code FIRST (this PR's decidePaymentPayer writes
-- payer_source = 'auto', which the restored check below rejects), then run this.
--
-- render_merge_tags and run_scheduled_emails were patched IN PLACE (prod is
-- ahead of the repo copies), so the spliced text is removed rather than an old
-- repo definition being restored. run_payment_reminders was replaced wholesale
-- from 00256 and is restored to that body verbatim (byte-identical to 00256,
-- including substitute-<pay_link>-AFTER-render_merge_tags). Do not "fix"
-- pay_link order here — that would break the deep-equal rollback test.

-- 1. Auto-tag trigger + helper.
drop trigger if exists payments_set_venue_check_payer on public.payments;
drop function if exists public.trg_payments_set_venue_check_payer();
drop function if exists public.event_has_venue_charges(uuid);

-- 2. payer_source: 'auto' → 'rule' (what decidePaymentPayer wrote before 00268
--    for an inferred venue Check), then the 00261 check without 'auto'.
update public.payments set payer_source = 'rule' where payer_source = 'auto';
alter table public.payments drop constraint if exists payments_payer_source_check;
alter table public.payments
  add constraint payments_payer_source_check
  check (payer_source is null or payer_source in ('rule', 'override', 'backfill'));
comment on column public.payments.payer_source is null;

-- 3. run_scheduled_emails: un-splice the past-event skip.
do $mig$
declare
  d text;
  anchor text := 'if t.sched_payments <> ''any'' then';
  block text := $b$if t.sched_payments <> 'any' then
        -- Balance-due / payment-status templates: do not nag after the event.
        if e.event_date is not null and e.event_date < v_today then continue; end if;$b$;
begin
  d := pg_get_functiondef('public.run_scheduled_emails()'::regprocedure);
  if position(block in d) > 0 then
    execute replace(d, block, anchor);
  end if;
end
$mig$;

-- 4. render_merge_tags: un-splice the past-event pay-link blanking.
do $mig$
declare
  d text;
  past_prefix text := $b$
  -- Past events: never offer a client pay link via merge tags.
  if e.event_date is not null and e.event_date < public.xos_company_today() then
    out_text := replace(out_text, '<pay_link>', '');
    out_text := replace(out_text, '<payment_link>', '');
    out_text := replace(out_text, '<payment_button>', '');
  end if;
  $b$;
begin
  d := pg_get_functiondef('public.render_merge_tags(uuid,text)'::regprocedure);
  if position(past_prefix in d) > 0 then
    execute replace(d, past_prefix, '');
  end if;
end
$mig$;

-- 5. run_payment_reminders: the 00256 body, verbatim.
create or replace function public.run_payment_reminders()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  tz text;
  v_today date;
  v_base text := 'https://xos.xpressdjs.com';
  r record;
  sp record;
  t_email record;
  t_sms record;
  v_sender jsonb;
  v_pay_link text;
  v_claim uuid;
  qmail int := 0;
  qsms int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('xos.run_payment_reminders')) then
    return jsonb_build_object('skipped', 'already running', 'ran_at', now());
  end if;

  select coalesce(timezone, 'America/New_York') into tz from company_settings where id = true;
  v_today := (now() at time zone coalesce(tz, 'America/New_York'))::date;

  for r in select * from payment_reminder_rules where is_active loop
    for sp in
      select s.id as sp_id, s.event_id, s.amount, s.due_date,
             e.pay_token, e.client_id,
             c.email as client_email, c.cell_phone as client_cell
      from scheduled_payments s
      join events e on e.id = s.event_id and e.archived_at is null
      left join clients c on c.id = e.client_id
      where s.due_date is not null and not event_financials_hidden(s.event_id)
        and s.due_date + r.offset_days = v_today
        and not exists (
          select 1 from payments p
          where p.scheduled_payment_id = s.id and p.status = 'approved' and p.deleted_at is null)
        and coalesce((select sum(amount) from payments p
                      where p.event_id = e.id and p.status = 'approved' and p.deleted_at is null), 0)
            < coalesce((select sum(amount) from scheduled_payments s2 where s2.event_id = e.id), 0)
        and not exists (
          select 1 from payment_reminder_sends x where x.scheduled_payment_id = s.id and x.rule_id = r.id)
    loop
      v_claim := null;
      insert into payment_reminder_sends (scheduled_payment_id, rule_id)
      values (sp.sp_id, r.id)
      on conflict do nothing
      returning id into v_claim;
      if v_claim is null then
        continue;
      end if;

      v_pay_link := v_base || '/pay/' || sp.pay_token;

      if r.send_email and r.email_template_id is not null
         and sp.client_email is not null and sp.client_email <> '' then
        select subject, body_html into t_email from email_templates where id = r.email_template_id and is_active;
        if found then
          v_sender := resolve_sender(sp.event_id, 'company');
          insert into email_log (event_id, client_id, template_id, to_address,
                                 from_name, from_address, reply_to, subject, body_html, status)
          values (sp.event_id, sp.client_id, r.email_template_id, sp.client_email,
                  v_sender->>'name', v_sender->>'email', v_sender->>'reply_to',
                  render_merge_tags(sp.event_id, t_email.subject),
                  replace(render_merge_tags(sp.event_id, t_email.body_html), '<pay_link>', v_pay_link),
                  'queued');
          qmail := qmail + 1;
        end if;
      end if;

      if r.send_sms and r.sms_template_id is not null
         and sp.client_cell is not null and sp.client_cell <> '' then
        select body_html into t_sms from email_templates where id = r.sms_template_id and is_active and is_sms;
        if found then
          insert into sms_log (event_id, client_id, to_number, body, status)
          values (sp.event_id, sp.client_id, sp.client_cell,
                  xos_html_to_sms(replace(render_merge_tags(sp.event_id, t_sms.body_html), '<pay_link>', v_pay_link)),
                  'queued');
          qsms := qsms + 1;
        end if;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('emails', qmail, 'texts', qsms, 'ran_at', now());
end;
$$;
revoke all on function public.run_payment_reminders() from public, anon, authenticated;
grant execute on function public.run_payment_reminders() to service_role;

-- 6. Last: render_merge_tags no longer references it.
drop function if exists public.xos_company_today();

notify pgrst, 'reload schema';
