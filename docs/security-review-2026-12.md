# Security review fixes (Dec 2026)

Migrations:
- `supabase/migrations/00256_security_review_fixes.sql` (initial couple view + MFA sessions)
- `supabase/migrations/00269_audit_a1_a4_access_fixes.sql` (A1–A4 follow-up)

## Couple-safe events (`event_couple_view`)

Columns exposed to hosts via the view (and only when `xos_is_host(id)`):

- Identity / schedule: `id`, `event_number`, `name`, `event_date`, `setup_time`, `start_time`, `end_time`, `guest_count`, `client_id`, `event_type_id`, `status_id`, `venue_id`, `venue_room_id`, `use_client_address`, `package_id`, `package_description_override`, `planning_template_id`, `cover_photo_url`, `cover_photo_hidden_at`, `demo_mode`, `archived_at`, `updated_at`, `hide_financials`, `financials_hidden`
- Money (NULL when `event_financials_hidden`): `package_price_override`, `package_price_locked`, `overtime_hours`, `overtime_hourly`, `overtime_fee`, `travel_fee`, `discount1_label`, `discount1_amount`, `discount2_label`, `discount2_amount`, `deposit_value`, `billing_terms`, `billing_terms_count`, `autopay_enabled`

**Not** exposed: `internal_notes`, `pay_token`, autopay vault/customer ids, consent IP/UA/name, salesperson/POC, custom_fields, journey internals, package_payer*.

### xpress-client (confirmed 2026-12-15)

The live app no longer does `select('*')` on `events`. Named columns only:

| Surface | Columns |
| --- | --- |
| My Event account (visibility) | `id, event_type_id, hide_financials, package_id` |
| My Event prices (when financials visible) | `package_price_override, package_price_locked, travel_fee, overtime_fee, discount1_label, discount1_amount, discount2_label, discount2_amount, billing_terms` |
| Welcome snapshot | `name, event_date, venue_id, package_id, client_id, cover_photo_url` |
| Planning / event list | `id, name, event_date, cover_photo_url, venue_id, package_id, demo_mode` |
| Account delete helper | `client_id, name` |

### 00269 host lockdown

- Column-level `REVOKE SELECT` on secret/staff columns from `authenticated` / `anon` / `public` on base `events` (hosts cannot read them even with `select *`).
- Hosts keep the `"read own events"` RLS policy so the named selects above still work.
- Office staff read full rows via `xos_staff_events` (security definer); field staff keep `xos_fs_events`. `eventSource()` points office at `xos_staff_events`.
- **Residual until the app switches to `event_couple_view`:** price columns remain selectable on base `events` when financials are hidden (venue-paid). The app already gates display client-side; API-level nulling for hosts requires the view. Prefer migrating My Event / Welcome / planning reads to `event_couple_view`, then drop host SELECT on base `events`.

## Active staff (A1)

`getMe`, middleware, MCP OAuth, and DB helpers (`xos_is_staff`, `xos_is_field_staff`, `xos_current_employee_id`, `xos_current_tier`) require `employees.is_active`. Deactivated users lose staff access on the next request (permission cookie is cleared when inactive). Payroll history stays on the employee row.

## MFA / permission gate fail-closed (A3)

`decideMfaGate` challenges when assurance is unread for MFA-required roles (or when an enrolled factor is unanswered). Valid email / passkey / trusted-device proofs still allow. Middleware fails closed to `/login?error=session` on unexpected permission errors, except login / 2FA / account security / auth recovery / passkey API routes.

## Role lookup deny (A4)

Event delete / archive tier checks go through `getMe` — a failed or missing lookup denies. Dashboard and login landing no longer invent `master_admin` on a miss.

## MFA choice (H2)

Email / passkey step-up are **not** Supabase MFA factors, so JWTs stay `aal1`. Enforcing `aal2` in RLS would lock out every staff session that used email/passkey/trusted-device. Safe path:

- Web: existing middleware `decideMfaGate` (cookies).
- MCP Allow screen: same gate before consent.
- Mobile staff `/api/mobile/*`: `staff_mfa_sessions` table + SSO/email recording; pre-00256 sessions grandfathered for 30 days (`staff_mfa_rollout.grandfather_until`).
- Couples: untouched.

## Rollback

See `supabase/migrations/rollback/00269_audit_a1_a4_access_fixes_down.sql` and the 00256 notes below.

- Drop policies added as `"staff only"` / `"master writes *"` / `"office only"` / storage staff policies and restore prior permissive policies from 00230/00244/00252 if needed.
- `drop view if exists public.event_couple_view;`
- `drop table if exists public.staff_mfa_sessions, public.staff_mfa_rollout;`
- Re-grant `claim_*` / `resolve_sender` to authenticated if rolling back C2/L2 (not recommended).
- Function bodies: restore from prior migration definitions (`run_payment_reminders`, `run_scheduled_emails` payment filter, `xos_employees_field_guard`, etc.).

Do **not** apply these migrations until `npm run db:snapshot` has been taken.
