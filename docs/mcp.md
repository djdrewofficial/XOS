# XOS MCP connector

Agents call XOS over a remote MCP server. There is no staff login, no browser session, and no password manager. A service token is a separate identity: a random bearer secret, stored only as a SHA-256 hash, with its own scopes.

This is not a second copy of the business rules. Contract email, booking helpers, payments, and the outbox call the same functions the office screens use.

## Why it is hosted in the Next.js app

The public site `https://xos.xpressdjs.com` sits behind Cloudflare. OAuth Connect (browser authorize, `.well-known` metadata, `/login`) must use that custom domain — the raw Netlify hostname origin-locks ordinary GETs.

XOS already treats a few `/api` routes as machine endpoints. They authenticate themselves, and the origin lock skips them, so `POST /api/mcp` still answers on both the custom domain and the raw Netlify hostname for Bearer service tokens.

The MCP route is one of those endpoints: `POST /api/mcp`.

A Supabase Edge Function was the other option. It was not used because the send path cannot move there without reimplementing it. Contract mail renders the quote, investment, and payment plan in the Next.js process, then the outbox fills the tags the database does not know (`quote_summary`, `payment_plan`, `document_sign_link`) and attaches the Booking Agreement. Sending that from SQL alone drops those tags. The edge function also cannot run the PDF and mail code the app already runs. Putting the connector in the app lets every tool call those functions directly. Vendor credentials stay in the Netlify environment. They are not in the token, the tool list, or the audit log.

The server is stateless streamable HTTP. Each POST is one JSON-RPC message and the response is JSON. There is no session id and no SSE stream. `GET` and `DELETE` return 405.

## What a call does

1. The bearer token is hashed and looked up. Missing, unknown, revoked, expired, and rotated-past-overlap tokens are rejected. The raw token is not written to the audit log.
2. The token must hold every scope the tool requires. Anything else is denied.
3. Reads run immediately.
4. Money, deletes, client email, client texts, contract sends, and helper runs do not run on the first call by default. The first call returns a receipt: who would be contacted, the exact text, and the version of any template or helper. Nothing is sent or changed. Exception: when a master admin turns on **Run helpers without XOS approval** for that token, `helpers_run` alone skips the receipt and runs immediately (other confirm tools keep the receipt). The decision is read from the token row, never from a tool argument.
5. `xos_confirm` only reports that status. Calling it is not approval and does not run the action. A signed-in master admin opens Settings → Agent Access and approves that receipt. If a template or helper changed after the preview, approval stops and nothing runs. A chat host must still show its own draft card. The confirmation id is not that card.
6. Every call is audited: token name, tool, redacted arguments, status, timing, confirmation id. Direct helper runs also record helper id, event id, recipients (from the preview), and the result.
7. A write can send `Idempotency-Key` (header or `idempotency_key` argument). The same key and the same arguments return the first result and do not run again. A different call with the same key is rejected.
8. Rate limits (editable under Settings → Agent Access after migration `00272`): **600 read calls** per token per minute (list/search/summary, tools/list, ping), **120 write calls** per token per minute, and **20 actual write executions** (and confirm previews) per minute. Failed logins are limited per IP. Read tools are annotated `readOnlyHint: true`.

`xos_whoami` lists the token's scopes and the tools those scopes allow.

## Scopes

A new token starts with no scopes. Grant only what that agent should do.

| Scope | Allows |
| --- | --- |
| `read.events` / `write.events` | Events |
| `read.clients` / `write.clients` | Clients |
| `read.venues` / `write.venues` | Venues |
| `read.vendors` / `write.vendors` | Vendors |
| `read.staff` / `write.staff` | Employees |
| `read.catalog` | Packages and add-ons |
| `read.equipment` | Equipment |
| `read.documents` / `write.documents` | Documents |
| `read.planning` / `write.planning` | Planner |
| `read.inbox` | Inbox |
| `read.reports` | Reports |
| `read.settings` | Settings reads, helpers, templates |
| `money` | Payments, schedules, balances |
| `money.payroll` | Payroll figures and wage rates |
| `delete` | Permanent deletes and client erasure |
| `comms.email` | Client or staff email |
| `comms.sms` | Client texts |
| `comms.contract` | Send a Booking Agreement / e-sign email |
| `helpers.run` | Run a booking helper |

A helper that emails also needs `comms.email`. If that email attaches a contract, it also needs `comms.contract`. A helper that texts needs `comms.sms`. The preview says which.

## Tools

`CONFIRM` means the first call only stores a receipt. A person approves it in XOS. `xos_confirm` does not run it.

Built in, any valid token:

- `xos_whoami` — what this token can do
- `xos_confirm` — read whether a person has approved a receipt. It does not approve and it does not run.

| Tool | Scopes | Confirm |
| --- | --- | --- |
| search | any token; results follow read scopes | |
| events_list | read.events | Date range, multi-status, type/venue/client filters, offset/cursor paging (limit ≤ 500), named fields on each row; optional `include_balance` with `money` |
| events_search | read.events | Same filters as `events_list` (preferred name for agent search) |
| events_summary | read.events | Counts for a filter set grouped by status / event type / month / venue |
| events_get | read.events | |
| events_get_join_links | read.events | |
| events_form_options | read.events | |
| events_create | write.events | |
| events_update | write.events | |
| events_set_status | write.events | yes |
| events_set_comms_paused | write.events | |
| events_set_demo_mode | write.planning | yes |
| events_send_app_demo | write.planning, comms.email, comms.sms | yes |
| events_archive | write.events | yes |
| events_unarchive | write.events | |
| events_delete | delete | yes |
| events_add_note | write.events | |
| events_delete_note | delete | yes |
| events_add_client | write.events, write.clients | |
| events_set_contract_holder | write.events | |
| events_remove_client | write.events | yes |
| events_add_addon | write.events | |
| events_remove_addon | write.events | yes |
| events_update_financials | write.events, money | yes |
| events_assign_staff | write.events, write.staff | |
| events_remove_staff | write.events | yes |
| events_set_planning_template | write.planning | no (migration bypass) |
| planning_get | read.planning | Sections include `songs_enabled` / `song_limit` (Music-tab playlists = songs on + null/unlimited or limit ≥ 10), legacy `is_playlist`, and nested `songs` |
| planning_save_answers | write.planning | no (migration bypass). Batch upsert `planning_question_answers`; `overwrite` default false skips non-empty answers |
| planning_add_songs | write.planning | no (migration bypass). Batch insert `planning_songs` in order; skips title+artist dupes; optional strict `match_spotify` |
| planning_update_song | write.planning | no (migration bypass). Update one song; `clear_spotify` / `rematch_spotify` |
| planning_delete_songs | write.planning | no (migration bypass). Delete `song_ids[]` scoped to `event_id` |
| planning_rematch_songs | write.planning | no (migration bypass). Batch re-verify Spotify links; optional `section_id` / `dry_run` |
| planner_event_edit | write.planning | add/update/delete section, questions, attach_library_section (`module=photobooth`); notes via `client_notes`/`staff_notes`, times via `time_label` |
| clients_list | read.clients | |
| clients_get | read.clients | |
| clients_create | write.clients | |
| clients_update | write.clients | |
| clients_anonymize | delete | yes |
| clients_invite | comms.email | yes |
| clients_reset_password | comms.email | yes |
| venues_list | read.venues | |
| venues_get | read.venues | |
| venues_create | write.venues | |
| venues_archive | write.venues | |
| vendors_list | read.vendors | |
| vendors_get | read.vendors | |
| vendors_create | write.vendors | |
| staff_list | read.staff | |
| staff_get | read.staff | |
| staff_create | write.staff | |
| staff_set_active | write.staff | |
| staff_update_wages | money.payroll | yes |
| staff_invite | comms.email | yes |
| packages_list | read.catalog | |
| equipment_list | read.equipment | |
| documents_list | read.documents | |
| documents_get | read.documents | |
| documents_download_pdf | read.documents | Branded PDF as base64; no email, no signing request |
| documents_generate | write.documents | |
| documents_send_for_signature | comms.contract | yes |
| documents_set_status | write.documents | yes |
| payments_list | money | |
| payments_add | money | yes |
| payments_update | money | yes |
| payments_confirm | money | yes |
| payments_remove | money | yes |
| payments_restore | money | yes |
| payments_save_schedule | money | yes |
| payments_add_schedule | money | yes |
| payments_proposal_link | read.events | |
| reports_outstanding | read.reports, money | |
| payroll_generate | money.payroll | yes |
| payroll_log_payment | money.payroll | yes |
| time_punches_list | money.payroll | |
| event_staff_time_pay | money.payroll | |
| timesheet_approve | money.payroll | yes |
| timesheet_unlock | money.payroll | yes |
| time_punch_admin_upsert | money.payroll | yes |
| timeclock_list_clocked_in | money.payroll | |
| timeclock_list_punches | money.payroll | |
| timeclock_edit_punch | money.payroll | yes |
| timeclock_add_punch | money.payroll | yes |
| timeclock_close_punch | money.payroll | yes |
| timeclock_delete_punch | money.payroll | yes (always human) |
| timeclock_approve | money.payroll | yes |
| timeclock_unapprove | money.payroll | yes |
| timeclock_recompute_split | money.payroll | yes |
| timeclock_mark_paid | money.payroll | yes |
| timeclock_mark_unpaid | money.payroll | yes (always human) |
| helpers_list | read.settings | |
| helpers_preview | helpers.run | |
| helpers_run | helpers.run, plus comms scopes the helper needs | yes |
| email_templates_list | read.settings | |
| app_notifications_list | read.settings | |
| app_notifications_preview | read.settings | |
| app_notifications_send | write.events | yes |
| app_notification_screens_save | write.settings | |
| app_notification_templates_save | write.settings | yes |
| app_notifications_manual_preview | read.settings | |
| app_notifications_manual_send | write.settings | yes (always human) |
| app_notifications_send_test | write.settings | yes |
| comms_list_app_migration_events | write.settings | |
| comms_send_app_migration_batch | write.settings, plus comms.email and/or comms.sms for the channels enabled | no (migration bypass) |
| comms_send_email_template | comms.email, and comms.contract when the template attaches a document | yes |
| comms_send_sms | comms.sms | yes |
| comms_drain_outbox | comms.email, comms.sms | yes |
| comms_run_scheduled | comms.email, comms.sms | yes |
| inbox_list | read.inbox | |
| inbox_get | read.inbox | |
| inbox_reply | read.inbox, plus comms.email or comms.sms for the channel | yes |
| settings_overview | read.settings | |

`documents_send_for_signature` calls `sendDocumentForSignature`, the same function as the document page's Send for signature button.

`helpers_run` has two paths, both chosen server-side from the token row:

- Default (receipt): freezes effects, waits for Agent Access approval, then `mcp_run_helper_claim` (hold GUC → claim held rows → drain `sending`).
- Token flag on: same as the event-page helper button — `executeBookingHelper` (`run_booking_helper` + `drainEventOutbox`) with no hold GUC and no receipt. No new tool parameters; call `helpers_run` the same way.

`comms_send_email_template` queues the row the way a helper's send-email action does, then runs the same outbox.

`comms_list_app_migration_events` and `comms_send_app_migration_batch` mirror `/app-migration` and `/api/app-migration/*` (settings edit). The batch tool always needs an explicit `event_ids` list (max 50) and defaults to the Switch-from-Vibo templates. For the Vibo→Xpress App migration, `comms_send_app_migration_batch`, `events_set_planning_template`, `planning_save_answers`, `planning_add_songs`, `planning_update_song`, `planning_delete_songs`, and `planning_rematch_songs` skip Agent Access receipts for all MCP auth modes (trusted API tokens and OAuth); scope checks and audit logging still apply. Re-enable approval by removing them from `MIGRATION_SKIP_XOS_APPROVAL_TOOLS` in `src/lib/mcp/auth.ts`.

Group B planner migration notes: answers live in `planning_question_answers.answer` (text; multiselect is `a|b`). Songs live in `planning_songs` and render without Spotify ids (`provider=manual` + title/artist/artwork). Section times are `planning_sections.time_label` (not start/end columns). Photo-booth is `planner_event_edit` action `attach_library_section` with `module=photobooth` (clones the library section; does not add a billing add-on).

## Not exposed

These stay off the connector on purpose.

- Signing a Booking Agreement, confirming a proposal, paying, and redeeming a join code. Those are the client's own steps.
- Passkeys, two-factor, password changes, and the forgot-password page. Agents are not staff.
- Auth email templates, and anything the iOS app uses to sign in.
- Inbound webhooks (Mailgun, PayPal, HighLevel, Fireflies) and OAuth callbacks (Spotify, HighLevel).
- Photo and file uploads. Those need a file from the browser.
- The permission grid. A bad edit can lock the office out.
- Dev-only routes.

There are no Supabase Edge Functions in this repo. The Netlify scheduled functions only call the same outbox and sync code the tools call.

## Mint, rotate, revoke

Master admin only. Settings → Agent Access (`/settings/mcp`).

1. After an explicit approval, apply `supabase/migrations/00219_mcp_service_access.sql` and `supabase/migrations/00220_mcp_approval_and_guards.sql` through the numbered migration history (the same process that records every other file in `supabase_migrations.schema_migrations`). Do not paste them as an untracked SQL editor script. The page shows "One-time setup needed" until those tables exist. This repo does not apply them. Helper direct-run also needs `00225_mcp_helpers_skip_xos_approval.sql` (column defaults to false; existing tokens stay off until a master admin flips the toggle). Trusted agent needs `00227_mcp_auto_approve.sql` the same way.
2. Create a token. Name it, pick scopes, optional expiry. The raw token is shown once on that screen. It is not saved, not logged, and not put in the address bar. Copy it into the agent's secret store.
3. Optionally turn on **Trusted agent** on that token row. Master admin only. Most gated tools then run immediately and are written to `mcp_audit_log` (shown under Recent agent activity). Hard deletes, anonymize, void document, and the other tools listed in `ALWAYS_HUMAN_APPROVAL_TOOLS` still need an Agent Access receipt. You can also turn on **Run helpers without XOS approval** for `helpers_run` alone without trusting every tool.
4. Rotate when you want a new secret. The new token works immediately. The old one keeps working for the overlap you set (default 24 hours, `0` turns it off now), then it stops. Both hashes stay in the table; the raw values do not.
5. Revoke kills a token immediately, including during an overlap.

The table stores `token_prefix` (the start of the token, so you can tell them apart) and `token_hash`. Row Level Security is on and the API roles have no grants. The settings page reads through the server after the master-admin check.

Audit rows are in `mcp_audit_log`. Confirmations are in `mcp_confirmations`. Idempotency keys are in `mcp_idempotency_keys`. Rate limits reuse `rate_limit_hits`.

## Deploy

Drew approves each of these. Nothing in this change deploys or applies the migration by itself.

Do these in order. Each step waits for your approval. Do not mint a token or register a connector before the code that reads these tables is deployed.

1. Review the migration files `00219`, `00220`, and `00221` against the history already recorded in `supabase_migrations.schema_migrations`.
2. Apply those exact files through that history. Do not paste them as an untracked script.
3. Roll out the code (merge to `main` so Netlify builds it). Do not deploy with the local Netlify CLI.
4. Only after that, mint a service token in Settings → Agent Access and register the connector.

Deploying this code before `00220` makes Remove client on the event page fail closed, because that button calls `mcp_remove_event_client`. Deploying it before `00221` makes Choose primary client, Add client, the contract-holder toggle, and Merge venues fail closed the same way, and agent approvals cannot be claimed. Those buttons are coupled to the migrations. The connector stays unregistered until you approve step 4.

OAuth Connect and its metadata use the public custom domain `https://xos.xpressdjs.com` (issuer, protected-resource metadata, authorize/token/register, and the WWW-Authenticate `resource_metadata` URL). The raw `*.netlify.app` host origin-locks ordinary GETs (`/login`, `/.well-known/*`) with 403, so browser authorize cannot run there.

`POST /api/mcp` still works on both hosts for existing Bearer service tokens. Prefer the custom domain for new connectors.

## Register the connector

### OAuth Connect (preferred)

Agents that support MCP OAuth (Notion/Slack-style Connect) do not need a pasted token:

1. Add a custom connector with URL `https://xos.xpressdjs.com/api/mcp` and **no** auth header.
2. Click Connect. Sign in to XOS if prompted, then click **Allow** on the confirmation screen (client name and redirect host are shown; no scope picker).
3. The connection uses that staff member’s existing XOS role permissions. Audit log shows e.g. `Drew Segura (OAuth)`.
4. Revoke later in Settings → Agent Access under OAuth connections.

`GET /api/mcp/oauth/authorize` only renders that confirmation. A grant and authorization code are issued only on an explicit same-origin `POST` with a CSRF token bound to the signed-in staff user and the exact authorize parameters. Cancel returns `error=access_denied` to the registered redirect URI. Dynamic client registration accepts `https:` redirect URIs, and `http:` only for loopback (`localhost`, `127.0.0.1`, `[::1]`).

Service tokens still work for clients that only support a static Bearer header.

### Service token (Bearer)

Use streamable HTTP (also called HTTP), not stdio.

- URL: `https://xos.xpressdjs.com/api/mcp` (also accepted on the Netlify hostname for older setups)
- Header name: `Authorization`
- Header value: `Bearer <the token from Agent Access>`

The word `Bearer` and a space are required. Do not put the token in the URL.

Cursor custom MCP server, or any client that speaks remote MCP:

```json
{
  "mcpServers": {
    "xos": {
      "url": "https://xos.xpressdjs.com/api/mcp",
      "headers": {
        "Authorization": "Bearer <paste the token here>"
      }
    }
  }
}
```

This server has not been registered against a live agent. Do not treat a URL in this document as a connected connector.

The deploy preview of `4d930541d82debe5d85ef3de498d48e611a63ab2` failed in about 23 seconds with no public error message, and the build-log API returned unauthorized. A local `next build` of that tree failed because `events/actions.ts` re-exported `HelperSmsOverride` and `HelperSmsPrompt` from a `"use server"` file. Turbopack treats those as server-action exports. The types now come from `src/lib/bookingHelperRun.ts`, and a later local production build completed. That local build is not a Netlify deploy, and this branch has not been deployed.

The transport follows the 2025-06-18 streamable HTTP rules that were checked in the spec: one POST endpoint, JSON responses, `GET` returns 405 because there is no SSE stream. `initialize` negotiates the protocol version — it echoes a supported request (`2025-06-18` or `2025-03-26`) and otherwise answers with `2025-06-18`. Missing `MCP-Protocol-Version` on later requests is accepted as the older 2025-03-26 client; any well-formed `YYYY-MM-DD` header is accepted, and only malformed values get HTTP 400. That is a spec reading, not a completed client handshake.

After a person connects it, `xos_whoami` should list only the granted scopes. A risky tool returns a receipt. A person approves that receipt in XOS. `xos_confirm` does not do that approval.

## More office tools

These call the same records as the office screens. A person still approves anything marked confirm in the tool.

`payroll_settings_save` `email_template_lifecycle` `planner_template_admin` `photobooth_admin` `app_invites_send` `employees_profile` `employees_photo` `vendors_category` `clients_sms_consent` `payment_reminders_delete` `assistant_article_status` `content_restore` `app_members_remove` `signing_requirements` `staff_settings_save` `payment_settings_save` `company_mail_settings` `venues_mileage` `catalog_items` `equipment_catalog` `custom_date_fields` `inbox_mark_read` `fireflies_link` `scheduled_comms_revert` `helpers_lifecycle` `notification_audiences` `expense_lists` `directory_labels` `events_record` `events_notes` `events_staff_log` `events_equipment_mark` `events_addon_wording` `documents_manage` `events_file_upload` `events_file_label` `events_file_delete` `file_labels_save` `events_equipment_flags` `staff_time_off` `catalog_categories` `addons_equipment_defaults` `venues_room` `payment_reminder_rules` `merge_tags_save` `mileage_settings` `daily_status_actions` `email_signature_save` `email_blackouts` `content_moderation` `briefing_settings` `ai_tasks_save` `jobs_launch` `app_invites_revoke` `events_release_held_sends` `packages_weekday_prices` `helpers_button` `document_template_blocks` `photobooth_backdrops` `briefing_prefs` `assistant_articles` `planner_questions` `planner_event_edit` `venues_contact` `vendors_contact` `spotify_sync_event` `spotify_export` `events_create_onboarding` `events_add_expense` `events_delete_expense` `events_add_trip` `events_delete_trip` `events_add_equipment` `events_remove_equipment` `events_add_vendor` `events_remove_vendor` `events_set_primary_client` `events_set_contract_holder` `scheduled_comms_skip` `scheduled_comms_override` `fireflies_review` `packages_update` `packages_add_date_price` `packages_delete_date_price` `addons_update` `venues_update` `venues_merge` `vendors_update` `vendor_suggestions_review` `staff_update` `timesheet_requests` `equipment_update` `equipment_report_damage` `equipment_resolve_damage` `email_templates_update` `helpers_update` `statuses_save` `statuses_delete` `sources_save` `custom_fields_save` `planner_templates_save` `notifications_update` `journeys_save` `dashboard_layout_save` `expense_categories_add` `settings_general_update`

Still not tools, on purpose:

- Client signing, proposal confirm, and the client portal acting as the couple. Those are the couple's own ceremony.
- Passkeys, two-factor, password changes, and auth email templates.
- Minting or rotating agent tokens from an agent token.
- The permission grid and staff-settings permission checkboxes. An agent must not grant itself access.
- Spotify export and playlist import. Those use the signed-in staff member's own Spotify login.
- HighLevel and other OAuth connect buttons. Those are browser redirects.
- Employee self check-in and an employee filing their own timesheet. Those actions are bound to the signed-in person, not to an office token. Office approval of a correction request is `timesheet_requests`. Approving/locking hourly punch timesheets for payroll is `timesheet_approve` / `timesheet_unlock` (and bulk `timeclock_approve` / `timeclock_unapprove`). Punch ledger reads are `time_punches_list`, `event_staff_time_pay`, `timeclock_list_clocked_in`, and `timeclock_list_punches`. Admin punch edits use `timeclock_edit_punch` / `timeclock_add_punch` / `timeclock_close_punch` / `timeclock_delete_punch` / `timeclock_recompute_split`. Bookkeeping marks approved hours paid with `timeclock_mark_paid` (or `payroll_log_payment`); reversing paid is `timeclock_mark_unpaid` and always needs a person.

A dropped response can be retried with the same `Idempotency-Key`. Do not reuse a key for a different action.
