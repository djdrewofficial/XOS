# Security review fixes (Dec 2026)

Migration: `supabase/migrations/00256_security_review_fixes.sql`.

## Couple-safe events (`event_couple_view`)

Columns exposed to hosts via the view (and only when `xos_is_host(id)`):

- Identity / schedule: `id`, `event_number`, `name`, `event_date`, `setup_time`, `start_time`, `end_time`, `guest_count`, `client_id`, `event_type_id`, `status_id`, `venue_id`, `venue_room_id`, `use_client_address`, `package_id`, `package_description_override`, `planning_template_id`, `cover_photo_url`, `cover_photo_hidden_at`, `demo_mode`, `archived_at`, `updated_at`, `hide_financials`, `financials_hidden`
- Money (NULL when `event_financials_hidden`): `package_price_override`, `package_price_locked`, `overtime_hours`, `overtime_hourly`, `overtime_fee`, `travel_fee`, `discount1_label`, `discount1_amount`, `discount2_label`, `discount2_amount`, `deposit_value`, `billing_terms`, `billing_terms_count`, `autopay_enabled`

**Not** exposed: `internal_notes`, `pay_token`, autopay vault/customer ids, consent IP/UA/name, salesperson/POC, custom_fields, journey internals.

### Backward compatibility

The live xpress-client app still does `from('events').select('*')` in `loadAccount`. This migration **adds** the view only; hosts keep direct `events` SELECT so the shipped app does not crash. After the app PR switches My Event to `event_couple_view`, a follow-up migration can restrict host SELECT on `events` (or column-revoke secrets) without breaking clients.

## MFA choice (H2)

Email / passkey step-up are **not** Supabase MFA factors, so JWTs stay `aal1`. Enforcing `aal2` in RLS would lock out every staff session that used email/passkey/trusted-device. Safe path:

- Web: existing middleware `decideMfaGate` (cookies).
- MCP Allow screen: same gate before consent.
- Mobile staff `/api/mobile/*`: `staff_mfa_sessions` table + SSO/email recording; pre-00256 sessions grandfathered for 30 days (`staff_mfa_rollout.grandfather_until`).
- Couples: untouched.

## Rollback

- Drop policies added as `"staff only"` / `"master writes *"` / `"office only"` / storage staff policies and restore prior permissive policies from 00230/00244/00252 if needed.
- `drop view if exists public.event_couple_view;`
- `drop table if exists public.staff_mfa_sessions, public.staff_mfa_rollout;`
- Re-grant `claim_*` / `resolve_sender` to authenticated if rolling back C2/L2 (not recommended).
- Function bodies: restore from prior migration definitions (`run_payment_reminders`, `run_scheduled_emails` payment filter, `xos_employees_field_guard`, etc.).

Do **not** apply this migration until `npm run db:snapshot` has been taken.
