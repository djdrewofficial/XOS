-- 00268: Auto-tag venue Check payments (payer_source='auto') + skip past-event
-- pay links / payment reminders / balance-due scheduled sends.
--
-- FILE ONLY — do not apply to production from this PR. Rollback notes at bottom.

-- ---------------------------------------------------------------------------
-- 1. Allow payer_source = 'auto' on payments (triggers / decidePaymentPayer).
-- ---------------------------------------------------------------------------
do $$
declare
  c name;
begin
  select con.conname into c
  from pg_constraint con
  where con.conrelid = 'public.payments'::regclass
    and con.contype = 'c'
    and pg_get_constraintdef(con.oid) ilike '%payer_source%';
  if c is not null then
    execute format('alter table public.payments drop constraint %I', c);
  end if;
end $$;

alter table public.payments
  add constraint payments_payer_source_check
  check (payer_source is null or payer_source in ('rule', 'override', 'backfill', 'auto'));

comment on column public.payments.payer_source is
  'rule = stored from line rules; auto = Check on a venue-charged event; override / backfill are never overwritten by triggers.';

-- ---------------------------------------------------------------------------
-- 2. Venue-charged? Same rule as event_balances_by_payer / splitEventMoney:
--    venue charges AFTER the discount split (discount comes off the client
--    side first, the excess off the venue side) must be > 0. Security definer,
--    no session gate — for triggers (event_balances_by_payer rejects field staff).
-- ---------------------------------------------------------------------------
create or replace function public.event_has_venue_charges(p_event_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_yes boolean;
begin
  select coalesce(sum(l.amount) filter (where l.payer = 'venue'), 0)
           - case when bool_or(l.payer = 'venue')
                  then greatest(
                         (select abs(coalesce(ev.discount1_amount, 0) + coalesce(ev.discount2_amount, 0))
                            from public.events ev where ev.id = p_event_id)
                         - greatest(coalesce(sum(l.amount) filter (where l.payer = 'client'), 0), 0),
                         0)
                  else 0 end
         > 0.009
    into v_yes
  from (
    select public.effective_line_payer(
             e.package_payer, e.package_payer_source, e.id, 'package', e.package_id
           ) as payer,
           coalesce(e.package_price_override, e.package_price_locked, p.default_price, 0)::numeric as amount
    from public.events e
    left join public.packages p on p.id = e.package_id
    where e.id = p_event_id
      and (e.package_id is not null
           or coalesce(e.package_price_override, e.package_price_locked, p.default_price, 0) <> 0)
    union all
    select public.effective_line_payer(
             e.fees_payer, e.fees_payer_source, e.id, 'fees', null
           ),
           (coalesce(e.overtime_fee, 0) + coalesce(e.travel_fee, 0) + coalesce(v.setup_fee, 0))::numeric
    from public.events e
    left join public.venues v on v.id = e.venue_id
    where e.id = p_event_id
    union all
    select public.effective_line_payer(
             ea.payer, ea.payer_source, ea.event_id, 'addon', ea.addon_id
           ),
           (coalesce(ea.quantity, 1)
              * coalesce(ea.price_override, ea.price_locked, a.default_price, 0))::numeric
    from public.event_addons ea
    left join public.addons a on a.id = ea.addon_id
    where ea.event_id = p_event_id
  ) l;
  return coalesce(v_yes, false);
end;
$$;
revoke all on function public.event_has_venue_charges(uuid) from public, anon, authenticated;
grant execute on function public.event_has_venue_charges(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. BEFORE trigger: Check + venue-charged → payer=venue, source=auto, partner
--    = the event venue's partner (null when the venue has none). An inferred
--    venue tag (auto / rule) that stops applying — method corrected off Check,
--    payment moved to another event — goes back to client. Untagged non-Check
--    rows stay untagged. Never touches override / backfill. Flag off → no-op.
-- ---------------------------------------------------------------------------
create or replace function public.trg_payments_set_venue_check_payer()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_partner uuid;
begin
  if not public.payer_model_enabled() then
    return new;
  end if;

  if new.payer_source in ('override', 'backfill') and new.payer is not null then
    return new;
  end if;

  if new.event_id is not null
     and public.xos_payment_method_kind(new.method) = 'check'
     and public.event_has_venue_charges(new.event_id) then
    select bp.id
      into v_partner
    from public.events e
    join public.billing_partners bp
      on bp.venue_id = e.venue_id and bp.is_active
    where e.id = new.event_id
    order by bp.created_at, bp.id
    limit 1;

    new.payer := 'venue';
    new.billing_partner_id := v_partner;
    new.payer_source := 'auto';
  elsif new.payer = 'venue' and new.payer_source in ('auto', 'rule') then
    new.payer := 'client';
    new.billing_partner_id := null;
    new.payer_source := 'rule';
  end if;
  return new;
end;
$$;
revoke all on function public.trg_payments_set_venue_check_payer() from public, anon, authenticated;

drop trigger if exists payments_set_venue_check_payer on public.payments;
create trigger payments_set_venue_check_payer
  before insert or update of method, event_id, payer, payer_source, billing_partner_id
  on public.payments
  for each row execute function public.trg_payments_set_venue_check_payer();

-- ---------------------------------------------------------------------------
-- 4. Company-local "today" for past-event guards (America/New_York default).
-- ---------------------------------------------------------------------------
create or replace function public.xos_company_today()
returns date
language sql
stable
security definer
set search_path to 'public'
as $$
  select (now() at time zone coalesce(
    (select timezone from public.company_settings where id = true),
    'America/New_York'
  ))::date;
$$;
revoke all on function public.xos_company_today() from public, anon;
grant execute on function public.xos_company_today() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Payment reminders: never queue for events whose event_date is past.
--    Replaced wholesale from 00256 (+ one filter line), so stop if prod's body
--    is neither 00256's nor this one (same preflight as 00256).
-- ---------------------------------------------------------------------------
do $$
declare
  v_md5 text;
begin
  select md5(regexp_replace(btrim(p.prosrc), '\s+', ' ', 'g')) into v_md5
  from pg_proc p where p.oid = to_regprocedure('public.run_payment_reminders()');
  if v_md5 is null then
    raise exception '00268 preflight: run_payment_reminders() is missing';
  end if;
  -- Allow: 00256 body (prod today), earlier 00268 drafts, this body's md5.
  if v_md5 not in (
    'd13a1d5b424a4a55a9d333c31d4cb47e',
    '4ff46baa30e0718fc873cfe7e8b87e71',
    '7f63e1fb276d0e3239a0b2976133fc34',
    'b9d9729df5075aa0ca6384d2f9578cb6'
  ) then
    raise exception '00268 preflight: run_payment_reminders() differs from 00256 (md5 %). Reconcile before applying.', v_md5;
  end if;
end $$;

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
        -- Past events: no client payment reminders (staff can still record manually).
        and (e.event_date is null or e.event_date >= v_today)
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
                  -- Substitute <pay_link> BEFORE render_merge_tags: supported_merge_tags()
                  -- has payment_link/payment_button but not pay_link, so the unknown-tag
                  -- stripper would blank it if we replaced after. Editor-saved templates
                  -- store it as &lt;pay_link&gt; (or %3Cpay_link%3E inside an href).
                  render_merge_tags(sp.event_id, regexp_replace(t_email.body_html,
                    '(<|&lt;|%3[Cc])pay_link(>|&gt;|%3[Ee])', v_pay_link, 'g')),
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
                  xos_html_to_sms(render_merge_tags(sp.event_id, regexp_replace(t_sms.body_html,
                    '(<|&lt;|%3[Cc])pay_link(>|&gt;|%3[Ee])', v_pay_link, 'g'))),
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

-- ---------------------------------------------------------------------------
-- 6. Scheduled emails: balance/payment filters skip past event_date.
-- ---------------------------------------------------------------------------
do $mig$
declare
  d text;
  anchor text := 'if t.sched_payments <> ''any'' then';
  block text := $b$if t.sched_payments <> 'any' then
        -- Balance-due / payment-status templates: do not nag after the event.
        if e.event_date is not null and e.event_date < v_today then continue; end if;$b$;
begin
  d := pg_get_functiondef('public.run_scheduled_emails()'::regprocedure);
  if position('e.event_date is not null and e.event_date < v_today' in d) = 0 then
    if (length(d) - length(replace(d, anchor, ''))) / length(anchor) <> 1 then
      raise exception 'run_scheduled_emails: sched_payments anchor not found exactly once — not patched';
    end if;
    execute replace(d, anchor, block);
  end if;
end
$mig$;

-- ---------------------------------------------------------------------------
-- 7. Merge tags: blank pay links when the event date is past (company TZ).
-- ---------------------------------------------------------------------------
do $mig$
declare
  d text;
  -- 00218 widened the gate to also blank money tags for field staff.
  anchor_field text := 'if event_financials_hidden(e.id) or (auth.uid() is not null and xos_is_field_staff()) then';
  anchor_plain text := 'if event_financials_hidden(e.id) then';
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
  if position('e.event_date is not null and e.event_date < public.xos_company_today()' in d) > 0 then
    return;
  end if;
  if (length(d) - length(replace(d, anchor_field, ''))) / length(anchor_field) = 1 then
    execute replace(d, anchor_field, past_prefix || anchor_field);
    return;
  end if;
  if position(anchor_field in d) = 0
     and (length(d) - length(replace(d, anchor_plain, ''))) / length(anchor_plain) = 1 then
    execute replace(d, anchor_plain, past_prefix || anchor_plain);
    return;
  end if;
  raise exception 'render_merge_tags: hide-financials anchor not found exactly once — not patched';
end
$mig$;

-- Rollback: supabase/migrations/rollback/00268_payment_auto_tag_past_events_down.sql
-- (revert the app deploy first — it writes payer_source = 'auto'). It un-splices
-- render_merge_tags / run_scheduled_emails in place (prod is ahead of the repo
-- copies), restores run_payment_reminders to 00256 verbatim, moves 'auto' rows
-- to 'rule' before restoring the payer_source check, then drops the new objects.
