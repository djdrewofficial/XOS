# XOS Consent & Silent GHL Sync — Handoff for Codex

**Status:** Development / review only. **NOT deployed. Migrations NOT applied. Camila NOT connected. No HighLevel workflows modified.**

**Branch:** `cursor/sms-consent-silent-ghl-sync-e191`  
**Base:** `main`  
**Draft PR:** https://github.com/djdrewofficial/XOS/pull/162

---

## 1. Issues discovered (with file/line references)

### A. First-word consent false positives (`src/lib/smsOptOut.ts`, pre-change)

`classifySmsKeyword()` took the **first whitespace-separated token** of any inbound body and matched it against STOP/START keyword lists:

```ts
const first = t.split(/\s+/)[0].replace(/[^A-Z]/g, "");
if (STOP_KEYWORDS.includes(t) || STOP_KEYWORDS.includes(first)) return "stop";
if (START_KEYWORDS.includes(t) || START_KEYWORDS.includes(first)) return "start";
```

**Impact:**

| Message | Old result | Correct |
|---|---|---|
| `Start time is 6 PM` | `start` (resubscribe) | no change |
| `Start with cocktail hour` | `start` | no change |
| `Stop by at 5` | `stop` | no change |
| `Cancel my consultation` | `stop` (CANCEL keyword) | no change |
| `YES` / `Sí` | no change (already) | no change |

Also: `START_KEYWORDS` included `SUBSCRIBE` / `OPTIN`, which are not deliberate standalone resubscribe commands per the new policy (only `START` / `UNSTOP`).

### B. Missing timestamps invent “fresh” permission (`src/lib/highlevel.ts` ~398–405, `recordSmsOptSignal`)

When `date_added` was missing, sync passed `signalAt: undefined`, and `recordSmsOptSignal` defaulted to `new Date()`. Re-syncing an **undated historical START** could clear a newer STOP.

### C. Webhook mixed sync + staff notifications (`src/app/api/highlevel/webhook/route.ts`)

Same `POST` handler called `refreshConversation` / `syncHighLevelConversations` **and** `dispatchNotification(..., "inbound_message")` with no independent kill switch. Any re-enabled GHL webhook would notify staff.

### D. Outbox drained SMS before conversation sync (`src/app/api/cron/send-outbox/route.ts`)

Order was: `processOutbox` → `processSmsOutbox` → … → `syncHighLevelConversations`. A STOP received seconds earlier could still be unseen when automated SMS drained.

### E. No fail-closed path for consent lookup errors

`isPhoneOptedOut` treated missing rows as subscribed (OK for transactional default) but also treated **query failures** like “not opted out” (fail open). Automated delivery must fail closed.

### F. No hold-for-review, no audit history, no atomic apply

Ambiguous opt-out language was ignored. Concurrent upserts were read-then-write. No `sms_consent_events` trail. No provider-message idempotency.

### G. Camila

No Camila agent wiring existed in code (only unrelated name strings in fixtures). Architecture needed a pure eligibility module + OFF flags before any future connection.

---

## 2. Implemented changes

### Consent classification (pure)

- **New** `src/lib/smsKeywordClassify.ts` — whole-message CTIA keywords, bilingual EN/ES phrases, accent-insensitive folding, ambiguous → `hold`. Never first-word.
- `src/lib/smsOptOut.ts` re-exports classifier; adds `checkSmsSuppression` (fail closed), `applyInboundSmsConsent`, hold support, timestamp / duplicate rules, RPC-first apply with client fallback.

### Pre-delivery gate

- **New** `src/lib/smsDeliveryGate.ts` — sync health + suppression + marketing combine; `CONSENT_SYNC_STALE_MS = 15 minutes`.
- `processSmsOutbox` in `src/lib/highlevel.ts` calls `gateAutomatedSmsDelivery` immediately before send. Staff-initiated rows (`bypass_comms_pause`) skip **staleness** only; STOP/hold/marketing still apply.
- Staleness is enforced **only when** `ghl_conversation_sync_enabled === true` (so turning sync off does not freeze all automated SMS before launch).

### Silent sync separation

- **New** `src/lib/ghlSyncControls.ts` — four flags, all default OFF.
- **New** `src/lib/ghlSilentSync.ts` — sync/refresh only; **no** notify / outbox / Camila / Mailgun imports.
- **Rewrote** `src/app/api/highlevel/webhook/route.ts` — auth unchanged (`x-xos-key` / `CRON_SECRET`); sync gated; notifications only via dynamic import when `staffNotificationsAllowed`.
- **New** `src/app/api/cron/sync-inbox/route.ts` — dedicated authenticated sync (Bearer `CRON_SECRET` or `cron_auth.token`).
- **Updated** `src/app/api/cron/send-outbox/route.ts` — removed conversation sync entirely.

### Camila prep (disconnected)

- **New** `src/lib/camilaEligibility.ts` — pure eligibility decision (consent/DND, booked, consultation, handoff, active events, duplicates, prefs, quiet hours America/New_York, EN/ES). Feature flag OFF. **Zero** Camila calls / sends.

### Proposed migrations (NOT applied)

1. `supabase/migrations/00276_sms_consent_hardening.sql`
2. `supabase/migrations/00277_ghl_sync_controls.sql`

### Tests

- `smsKeywordClassify.test.ts`, `smsDeliveryGate.test.ts`, `ghlSyncControls.test.ts`, `camilaEligibility.test.ts`, `smsConsentSignals.test.ts`, `ghlSilentSync.architecture.test.ts`
- Updated `aiConsent.test.ts` wiring assertion for `gateAutomatedSmsDelivery`

---

## 3. Branch & draft PR

- Branch: `cursor/sms-consent-silent-ghl-sync-e191`
- Draft PR URL: https://github.com/djdrewofficial/XOS/pull/162 (must remain draft)

---

## 4. Proposed database migrations (NOT applied)

| Order | File | Purpose |
|---|---|---|
| 1 | `00276_sms_consent_hardening.sql` | `hold_for_review`, `provider_message_id` on `sms_opt_outs`; `sms_consent_events` audit table; `apply_sms_opt_signal()` atomic RPC |
| 2 | `00277_ghl_sync_controls.sql` | `company_settings.ghl_*` flags (all `default false`); `hl_sync_state.last_consent_sync_*` health columns |

**Safe apply order:** 00276 → 00277.  
**Do not apply** until Drew approves. Dev and prod share project `qjnzicqvzmvwryisjvip`.

Before any apply on shared prod: `npm run db:snapshot` (needs `SUPABASE_DB_URL`) per `docs/db-recovery-runbook.md`.

---

## 5. Test results

Commands (isolated; mocked / pure — no Supabase, no HighLevel, no outbound):

```bash
node --import ./scripts/register-ts-ext.mjs --experimental-strip-types \
  --experimental-detect-module --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test \
  src/lib/smsKeywordClassify.test.ts \
  src/lib/smsDeliveryGate.test.ts \
  src/lib/ghlSyncControls.test.ts \
  src/lib/camilaEligibility.test.ts \
  src/lib/smsConsentSignals.test.ts \
  src/lib/ghlSilentSync.architecture.test.ts \
  src/lib/aiConsent.test.ts
```

**Result:** 85 tests, 85 pass, 0 fail.

```bash
./node_modules/.bin/tsc --noEmit   # clean (exit 0)
npx eslint <changed files>         # clean (exit 0)
```

**Assertions covered:** EN/ES opt-outs, false-positive sentences, START/UNSTOP only, hold phrases, duplicate/historical signals, missing timestamps, concurrent ordering, DND/suppression gate, failed lookups, stale sync, STOP-before-pending-text model, silent-sync import boundaries, Camila flag OFF / no send imports.

**Not run against live DB or GHL** (by design).

---

## 6. Remaining risks & launch blockers

1. **Migrations unapplied** — hold column, audit table, RPC, sync flags, consent-sync health columns absent in prod until 00276/00277 are applied. Code degrades (RPC fallback; staleness inactive while sync flag off).
2. **Silent sync defaults OFF** — enabling requires an explicit `company_settings` update after migration.
3. **Staleness gate** — once sync is enabled, automated SMS blocks if sync fails or is older than 15 minutes. Staff replies with `bypass_comms_pause` still send (after STOP/hold/marketing checks).
4. **GHL contact DND live lookup** — XOS honors `sms_opt_outs` (including historical `ghl_dnd` source) at send time; this PR does **not** call GHL `dndSettings` on every send. Future improvement: sync DND into `sms_opt_outs` during silent sync.
5. **Auth OTP (`sendDirectSms`)** — still bypasses the outbox / marketing / STOP gate (existing design for login codes). Confirm legal posture before changing.
6. **Camila** — eligibility only; connecting would be a separate, reviewed change with flags still default OFF.
7. **Do not re-enable** GHL workflows “Inbound SMS Alert to Xpress Leads” or “Website SMS Instant Webhook” as part of silent sync (already disabled; leave untouched). Use a **new** Custom Webhook action only for XOS silent sync if needed.
8. **Full `npm test` suite** has many pre-existing failures unrelated to this PR (migration/pg fixtures, etc.). Gate this PR on the targeted suite + `tsc` + eslint above.

---

## 7. Exact steps for Codex — reconnect HighLevel for SILENT sync only

**Goal:** inbound conversations + consent updates flow into XOS with **zero** staff notifications, **zero** outbound queues, **zero** Camila.

### Prerequisites

1. Drew has approved this draft PR approach.
2. Apply migrations in order on the shared project (after `npm run db:snapshot`):
   - `00276_sms_consent_hardening.sql`
   - `00277_ghl_sync_controls.sql`
3. Confirm flags are still false:

```sql
select ghl_conversation_sync_enabled,
       ghl_staff_notifications_enabled,
       ghl_camila_enabled,
       ghl_automated_customer_responses_enabled
from company_settings where id = true;
-- expect all false
```

### Env vars (names only — never paste values)

| Var | Role |
|---|---|
| `CRON_SECRET` | Shared secret for webhook header `x-xos-key` and cron `Authorization: Bearer …` |
| `HIGHLEVEL_PI_TOKEN` | Existing Private Integration token (Contacts + Conversations read) |
| `HIGHLEVEL_LOCATION_ID` | Existing location id |

Do **not** create new outbound send scopes for this step.

### Enable silent sync only

```sql
update company_settings
set ghl_conversation_sync_enabled = true
-- leave these FALSE:
-- ghl_staff_notifications_enabled
-- ghl_camila_enabled
-- ghl_automated_customer_responses_enabled
where id = true;
```

### Schedule dedicated sync (no outbox)

Point a scheduler (pg_cron `net.http_post` or external) at:

- `GET` or `POST` `https://xos.xpressdjs.com/api/cron/sync-inbox`
- Header: `Authorization: Bearer <CRON_SECRET>` (or DB `cron_auth.token`)
- Cadence: every **2–5 minutes** (must be &lt; 15m staleness)
- Optional: `?full=1` once for backfill; `?force=1` bypasses the settings flag (use only in emergencies)

**Do not** put sync back into `/api/cron/send-outbox`.

### Webhook (optional real-time)

1. Leave disabled workflows untouched.
2. If adding a new GHL Custom Webhook for “Customer Replied” / inbound message:
   - URL: `https://xos.xpressdjs.com/api/highlevel/webhook`
   - Header: `x-xos-key: <CRON_SECRET>`
3. Confirm response JSON shows `controls.staffNotificationsEnabled: false`, `sideEffects.staffNotification: false`, and no Camila / auto-reply activity.

### Verify zero outbound

1. Tail Netlify / function logs around a test inbound STOP — expect sync JSON only.
2. Confirm `sms_log` gains **no** new `queued` rows from the webhook path.
3. Confirm `notifications` table gains **no** `inbound_message` rows.
4. Confirm `hl_sync_state.last_consent_sync_ok = true` and `last_consent_sync_at` recent.
5. Confirm Camila flag still false; no Camila HTTP calls in logs.

### Only later (separate change control)

- `ghl_staff_notifications_enabled = true` — staff bell
- Automated customer responses — not implemented (noop)
- Camila — not implemented beyond eligibility

---

## 8. Rollback plan

### Code

1. Close/revert the draft PR; do not merge.
2. If merged already: revert the merge commit on `main` (Netlify auto-deploys — coordinate with Drew).

### Schema (if migrations were applied)

1. Prefer restore from the pre-apply `npm run db:snapshot` / PITR per `docs/db-recovery-runbook.md`.
2. Soft rollback without drop (keeps audit data):

```sql
update company_settings set
  ghl_conversation_sync_enabled = false,
  ghl_staff_notifications_enabled = false,
  ghl_camila_enabled = false,
  ghl_automated_customer_responses_enabled = false
where id = true;
```

3. Hard rollback of objects only if snapshot restore is unavailable (destructive — review before running): drop `apply_sms_opt_signal`, `sms_consent_events`, and the added columns. Prefer snapshot restore.

### GHL

- Disable any **new** Custom Webhook added for silent sync.
- Do not re-enable the two previously disabled workflows as a “rollback.”

---

## 9. Consent layer summary (for reviewers)

| Layer | Mechanism | START effect |
|---|---|---|
| Authentication (OTP) | `sendDirectSms` (bypasses outbox) | N/A |
| Transactional SMS | `sms_opt_outs.opted_out` / `hold_for_review` via delivery gate | Clears suppression only |
| Marketing SMS | `sms_marketing_consent_events` + legacy `clients.sms_opt_in` | **Never** grants |

Missing marketing consent never grants permission. Failed consent lookups block automated delivery.

---

*Generated for Drew / Codex review. Stop after implementation + isolated testing — no deploy, no live DB writes, no messaging activation.*
