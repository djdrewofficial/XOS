# XOS Consent & Silent GHL Sync — Handoff for Codex

**Status:** Development / review only. **NOT deployed. Migrations NOT applied. Camila NOT connected. No HighLevel workflows modified.**

**Branch:** `cursor/sms-consent-silent-ghl-sync-e191`  
**Base:** `main`  
**Draft PR:** https://github.com/djdrewofficial/XOS/pull/162  
**Updated commit:** `bff6f5e830ffe0de92da18a9ea605647135d786d`

---

## Revision note (Codex review of 248034a)

This handoff supersedes the first draft. Changes address:

1. Natural-language false negatives / reversed intent (apostrophes, “Stop please”, “Text me less”, “Don’t stop texting me”)
2. Fail-closed sync enablement reads; requeue vs suppress; single-thread refresh must not clear global failure
3. Fresh GHL SMS DND before automated send; auth OTP exception documented
4. Advisory-locked consent RPC (STOP wins ties); undated STOP → hold; no non-atomic fallback
5. All inbox sync entry points through silent sync; mocked integration tests + **local Postgres concurrency EXECUTED**

---

## 1. Issues discovered (original + Codex)

| Issue | Location | Fix |
|---|---|---|
| First-word consent false positives | old `classifySmsKeyword` | Whole-message + phrases |
| Apostrophe split (`Don't` → `don t`) | `normalizeForPhrases` | Strip apostrophes (straight + curly) |
| `"Stop please"` missed | classifier | Politeness trailing + exact phrases |
| `"Text me less"` missed | HOLD_PHRASES | Added |
| `"Don't stop texting me"` → STOP | substring match | Negation patterns → **hold** |
| Settings read failure treated as disabled | `loadConsentSyncHealth` | `resolveSyncEnabledFlag` modes |
| Single refresh marked global healthy | `ghlSilentSync` | Refresh never `markConsentSync(true)` |
| Fetch/write/consent errors hidden | `highlevel` sync | Propagate; watermark only on durable complete |
| Undated STOP used epoch (could lose) | `smsOptOut` | Undated STOP/ambiguous → **hold** |
| Non-atomic RPC fallback | `smsOptOut` | Removed; RPC failure → `ok:false` |
| First-insert race (no row to lock) | `00276` | `pg_advisory_xact_lock(hashtextextended(phone))` |
| Equal-timestamp START over STOP | `00276` | STOP wins ties |
| Outbox before sync | `send-outbox` | Sync moved to `/api/cron/sync-inbox` |
| Inbox tick/page bypassed silent controls | inbox routes | All use `runSilentConversationSync` |

---

## 2. Verification matrix

### EXECUTED

| Case | How |
|---|---|
| EN/ES opt-outs, false positives, START/UNSTOP | `smsKeywordClassify.test.ts` |
| Codex NL regressions (apostrophe, Stop please, Text me less, Don’t stop…) | same |
| Sync enablement: failed read / missing row / missing column / disabled / enabled | `smsDeliveryGate.test.ts` |
| Requeue vs suppress (stale sync, STOP, DND unavailable/active) | same |
| Camila eligibility (flag OFF, quiet hours) | `camilaEligibility.test.ts` |
| Silent-sync import / inbox wiring architecture | `ghlSilentSync.architecture.test.ts`, `consentSync.integration.test.ts` |
| Mocked transport: un-mocked `fetch` fails suite | `consentSync.integration.test.ts` |
| **Local Postgres concurrency** (advisory lock, STOP wins tie, duplicate provider id, parallel first insert) | `scripts/sms-consent-concurrency-local.sh` → **PASS** |
| `tsc --noEmit` | clean |
| eslint on changed files | clean except pre-existing `Date.now` purity warning on inbox page (unchanged logic) |

### INSPECTED ONLY

| Item | Notes |
|---|---|
| Live GHL DND API shape | `fetchContactSmsDnd` reads `contact.dnd` / `dndSettings.SMS.status`; not live-called |
| Webhook opt-out notice suppression + rate-limit dedupe | Code path inspected + unit wiring; not hit against real GHL |
| Netlify deploy preview from CI | Prior CI green on earlier SHA; this revision re-pushes draft |

### UNVERIFIED

| Item | Why |
|---|---|
| End-to-end against production/shared Supabase | Hard rule: no shared DB |
| Real HighLevel API round-trips | Hard rule: no GHL calls |
| Real outbound SMS / Mailgun / Camila | Hard rule: mocked only |
| Full `npm test` suite | Many **pre-existing** failures unrelated to this PR (migration/pg fixtures, etc.) |

### Pre-existing test failures (not introduced here)

Full `npm test` previously showed ~39 failures (migration replay, library, mcp, notify, etc.). Targeted consent/sync suite is the gate for this PR.

---

## 3. HighLevel DND freshness design

1. **When:** Immediately before automated SMS send in `processSmsOutbox`, **after** contact upsert/resolve (`fetchContactSmsDnd(contactId)`).
2. **Source:** `GET /contacts/{id}` → `dnd` / `dndSettings.SMS.status` (`active` / `permanent` / `yes` ⇒ blocked).
3. **Freshness:** Observation stamped `checkedAt=now`; `evaluateDndFreshness` treats missing/invalid as `unavailable`, age &gt; `GHL_DND_STALE_MS` (5 min) as `stale`.
4. **Disposition:**
   - DND **active** → `suppress` (definitive)
   - DND **unavailable/stale** → `requeue` (row returns to `queued` with error; **not dropped**)
5. **XOS suppression** (`sms_opt_outs` / hold) still checked first; both must clear.

### Auth-code exception (owner review required)

`sendDirectSms` (Supabase Auth Send SMS hook / OTP login) **intentionally bypasses** the outbox + this delivery gate so login codes are not written to `sms_log` or blocked by marketing/STOP sync staleness.  
**Legal/product decision:** confirm whether STOP / GHL DND should eventually block OTP. Until then, document as a deliberate exception — do not silently change without Drew’s approval.

---

## 4. Proposed migrations (still NOT applied)

| Order | File | Changes in this revision |
|---|---|---|
| 1 | `00276_sms_consent_hardening.sql` | Advisory lock; STOP wins equal `signal_at`; in-txn dedupe; audit once; **service_role only** (revoke public/anon/authenticated); resilient when roles missing locally |
| 2 | `00277_ghl_sync_controls.sql` | Unchanged intent — flags default false + `last_consent_sync_*` |

**Apply order:** 00276 → 00277 after `npm run db:snapshot`.  
**Do not apply** until Drew approves.

---

## 5. Test results (this revision)

```bash
# Unit / integration (mocked)
node --import ./scripts/register-ts-ext.mjs --experimental-strip-types \
  --experimental-detect-module --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test \
  src/lib/smsKeywordClassify.test.ts \
  src/lib/smsDeliveryGate.test.ts \
  src/lib/ghlSyncControls.test.ts \
  src/lib/camilaEligibility.test.ts \
  src/lib/smsConsentSignals.test.ts \
  src/lib/ghlSilentSync.architecture.test.ts \
  src/lib/consentSync.integration.test.ts \
  src/lib/aiConsent.test.ts
# → 110 pass / 0 fail

# Local disposable Postgres concurrency
sudo -u postgres ./scripts/sms-consent-concurrency-local.sh
# → sms-consent-concurrency-local: PASS

./node_modules/.bin/tsc --noEmit   # clean
```

---

## 6. Remaining risks & launch blockers

1. Migrations unapplied — consent RPC / hold columns / sync flags absent until apply.
2. Once `ghl_conversation_sync_enabled=true`, automated SMS **requeues** if sync failed/stale/unverified.
3. Staff manual opt-out uses **admin client** after RBAC (RPC is service_role-only).
4. Auth OTP exception (above).
5. Live DND field names may vary by GHL account — verify with one dry contact fetch in a controlled window before launch.
6. Disabled GHL workflows stay disabled; use a **new** Custom Webhook only for silent sync.

---

## 7. Codex — silent sync reconnect (unchanged intent)

1. Snapshot DB → apply 00276 → 00277.  
2. Confirm all `ghl_*` flags false.  
3. `update company_settings set ghl_conversation_sync_enabled = true` only.  
4. Schedule `GET/POST /api/cron/sync-inbox` with `Authorization: Bearer <CRON_SECRET>` every 2–5 min.  
5. Optional webhook: `POST /api/highlevel/webhook` + header `x-xos-key: <CRON_SECRET>`.  
6. Verify: no new queued SMS from webhook, no inbound_message bells, `last_consent_sync_ok=true`, Camila flag false.  
7. Leave staff notifications / Camila / auto-replies **OFF**.

Env var **names only:** `CRON_SECRET`, `HIGHLEVEL_PI_TOKEN`, `HIGHLEVEL_LOCATION_ID`.

---

## 8. Rollback plan

### Code
- Keep draft; or revert commits on the branch / close PR. If merged: revert merge (coordinate — Netlify auto-deploys).

### Schema (only if migrations were applied)
1. Prefer snapshot / PITR restore (`docs/db-recovery-runbook.md`).
2. Soft: set all `ghl_*` flags false.
3. Hard drop of `apply_sms_opt_signal` / `sms_consent_events` / new columns only if snapshot unavailable.

### GHL
- Disable any **new** silent-sync webhook. Do not re-enable the two previously disabled workflows as “rollback.”

---

## 9. Consent layers

| Layer | Gate | START effect |
|---|---|---|
| Auth OTP | `sendDirectSms` (exception) | N/A |
| Transactional | `sms_opt_outs` + hold + sync health + fresh DND | Clears suppression only |
| Marketing | `smsMarketingConsent` (+ above) | **Never** grants |

Missing / failed / stale consent → **requeue** (not drop) unless denial is definitive (STOP / hold / marketing / DND active).

---

*Revised after Codex review. Stop after push to draft branch — no merge, deploy, or live DB writes.*
