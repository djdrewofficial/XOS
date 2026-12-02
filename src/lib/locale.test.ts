import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  bcp47,
  localeFromAcceptLanguage,
  moneyLocale,
  parseAppLocale,
  resolveLocale,
  formatShortDate,
  formatMonthLabel,
  isAppLocale,
} from "./locale.ts";
import { flattenMessageKeys, tMsg, notificationCopy } from "./i18nMessages.ts";
import { money } from "./types.ts";
import { formatNyDateLong, formatClockTime, formatHm, refuseSecondOpenClockIn } from "./staffHome.ts";
import { formatScheduleDate, formatScheduleTime, buildScheduleEmail, buildScheduleSms } from "./staffSchedule.ts";
import { formatStatusLabel, monthLabel } from "./myHours.ts";
import {
  isMissingPreferredLanguageError,
  preferredLanguageFromRow,
  withPreferredLanguageFallback,
} from "./preferredLanguageColumn.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("locale resolution", () => {
  it("prefers employee language, then cookie, then Accept-Language, else en", () => {
    assert.equal(resolveLocale({ preferredLanguage: "es", cookie: "en", acceptLanguage: "en" }), "es");
    assert.equal(resolveLocale({ preferredLanguage: null, cookie: "es", acceptLanguage: "en" }), "es");
    assert.equal(resolveLocale({ acceptLanguage: "es-US,es;q=0.9,en;q=0.8" }), "es");
    assert.equal(resolveLocale({ acceptLanguage: "fr-FR,fr;q=0.9" }), "en");
    assert.equal(resolveLocale({}), "en");
  });

  it("parses locale tags and Accept-Language q-values", () => {
    assert.equal(parseAppLocale("ES-us"), "es");
    assert.equal(parseAppLocale("en_GB"), "en");
    assert.equal(isAppLocale("es"), true);
    assert.equal(isAppLocale("fr"), false);
    assert.equal(localeFromAcceptLanguage("en;q=0.8,es;q=0.9"), "es");
    assert.equal(bcp47("es"), "es-US");
    assert.equal(bcp47("en"), "en-US");
  });
});

describe("message key parity", () => {
  it("every en key has a matching es key (and vice versa)", () => {
    const en = JSON.parse(read("messages/en.json")) as Record<string, unknown>;
    const es = JSON.parse(read("messages/es.json")) as Record<string, unknown>;
    const enKeys = flattenMessageKeys(en);
    const esKeys = flattenMessageKeys(es);
    assert.deepEqual(enKeys, esKeys);
    assert.ok(enKeys.length > 100);
  });

  it("keeps a glossary and staff clock/hours terms in Spanish", () => {
    assert.match(tMsg("es", "clock.clockIn"), /Marcar entrada/);
    assert.match(tMsg("es", "clock.clockOut"), /Marcar salida/);
    assert.match(tMsg("es", "nav.myHours"), /Horas/i);
    assert.match(tMsg("es", "nav.myPay"), /Pago/i);
    assert.match(tMsg("es", "nav.receipts"), /Recibos/i);
    assert.match(tMsg("es", "myHours.requestChange"), /corrección/i);
  });
});

describe("formatters", () => {
  it("formats money in en-US and es-US", () => {
    assert.match(money(1234.5, "en"), /\$1,234\.50/);
    assert.match(moneyLocale(1234.5, "es"), /1.234,50|\$1,234\.50|1,234\.50/);
    // es-US typically still uses $ with locale-specific grouping
    const es = money(10, "es");
    assert.match(es, /\$/);
  });

  it("formats staff dates/times by locale", () => {
    const enDate = formatNyDateLong("2026-07-04", "en");
    const esDate = formatNyDateLong("2026-07-04", "es");
    assert.match(enDate, /July/);
    assert.match(esDate, /julio|Julio/i);
    assert.ok(formatScheduleDate("2026-07-04", "es").length > 0);
    assert.ok(formatScheduleTime("18:30:00", "es").length > 0);
    assert.ok(formatHm("18:30", "es").length > 0);
    assert.ok(formatClockTime("2026-07-04T22:00:00Z", "es").length > 0);
    assert.match(monthLabel("2026-07", "es"), /julio|Julio/i);
    assert.match(formatMonthLabel("2026-07", "es"), /julio|Julio/i);
    assert.match(formatShortDate("2026-07-04", "en"), /Jul/);
  });

  it("localizes status labels and second-clock-in refusal", () => {
    assert.equal(formatStatusLabel("denied", "es"), "Rechazado");
    assert.equal(formatStatusLabel("approved", "es"), "Aprobado");
    assert.match(
      refuseSecondOpenClockIn(
        [{ punch_type: "in", punched_at: "2026-07-01T14:00:00Z", event_staff_id: "es1" }],
        "es",
      )!,
      /turno/i,
    );
  });
});

describe("outbound schedule copy", () => {
  it("builds Spanish schedule email/SMS for es recipients", () => {
    const lines = [
      {
        employeeId: "e1",
        eventId: "ev1",
        eventName: "Villa Toscana",
        eventDate: "2026-07-04",
        startTime: "18:00:00",
        venueName: "Miami",
        role: "DJ",
      },
    ];
    const email = buildScheduleEmail({ firstName: "Ruben", from: "2026-07-04", to: "2026-07-04", lines, locale: "es" });
    assert.match(email.subject, /horario/i);
    assert.match(email.bodyHtml, /Hola Ruben/);
    assert.match(email.bodyHtml, /Villa Toscana/); // user data not translated
    const sms = buildScheduleSms({ firstName: "Ruben", from: "2026-07-04", to: "2026-07-04", lines, locale: "es" });
    assert.match(sms, /Hola Ruben/);
    assert.match(sms, /horario/i);
  });

  it("provides Spanish notification templates as code-side fallback", () => {
    const es = notificationCopy("es", "staff_assigned");
    assert.ok(es);
    assert.match(es!.title, /asignaron/i);
    assert.match(es!.body, /event_name/);
  });
});

describe("Log in as cannot change language", () => {
  it("updateMyProfile and updateEmployeeGeneral call assertNotImpersonating", () => {
    const account = read("src/app/(app)/account/actions.ts");
    const admin = read("src/app/(app)/staff/employees/actions.ts");
    assert.match(account, /export async function updateMyProfile/);
    assert.match(account, /assertNotImpersonating/);
    assert.match(account, /preferred_language/);
    // assertNotImpersonating must appear before the employees update in updateMyProfile
    const myProfile = account.slice(account.indexOf("export async function updateMyProfile"));
    const assertAt = myProfile.indexOf("assertNotImpersonating");
    const updateAt = myProfile.indexOf(".update({");
    assert.ok(assertAt >= 0 && updateAt > assertAt);

    const general = admin.slice(admin.indexOf("export async function updateEmployeeGeneral"));
    assert.match(general, /assertNotImpersonating/);
    assert.match(general, /preferred_language/);
    assert.match(general, /requireModule\("employees", "edit"/);
    assert.ok(general.indexOf("assertNotImpersonating") < general.indexOf(".update({"));
  });

  it("rejects invalid preferred_language instead of silently defaulting to en", () => {
    const account = read("src/app/(app)/account/actions.ts");
    const admin = read("src/app/(app)/staff/employees/actions.ts");
    assert.match(account, /Invalid language/);
    assert.match(admin, /Invalid language/);
    assert.doesNotMatch(
      account.slice(account.indexOf("export async function updateMyProfile")).slice(0, 800),
      /isAppLocale\(langRaw\) \? langRaw : "en"/,
    );
  });

  it("migration 00250 adds preferred_language with en|es check", () => {
    const sql = read("supabase/migrations/00250_employee_preferred_language.sql");
    assert.match(sql, /preferred_language/);
    assert.match(sql, /check \(preferred_language in \('en', 'es'\)\)/);
    assert.match(sql, /default 'en'/);
  });
});

describe("merge tags + deploy-order safety", () => {
  it("notification catalogs use <client_name>, never <client_full_name>", () => {
    const en = read("messages/en.json");
    const es = read("messages/es.json");
    assert.doesNotMatch(en, /client_full_name/);
    assert.doesNotMatch(es, /client_full_name/);
    assert.match(en, /<client_name>/);
    assert.match(es, /<client_name>/);
    const notify = read("src/lib/notify.ts");
    assert.match(notify, /client_full_name/);
    assert.match(notify, /normalizeStaffTpl|replaceAll\("<client_full_name>"/);
  });

  it("auth and outbound loaders fall back when preferred_language column is missing", async () => {
    assert.equal(
      isMissingPreferredLanguageError({
        code: "42703",
        message: "column employees.preferred_language does not exist",
      }),
      true,
    );
    assert.equal(isMissingPreferredLanguageError({ message: "JWT expired" }), false);
    assert.equal(preferredLanguageFromRow({ preferred_language: "es" }), "es");
    assert.equal(preferredLanguageFromRow({}), "en");
    assert.equal(preferredLanguageFromRow(null), "en");

    const missing = await withPreferredLanguageFallback<{ id: string; preferred_language?: string }>({
      withLang: async () => ({
        data: null,
        error: { message: "Could not find the 'preferred_language' column of 'employees' in the schema cache" },
      }),
      withoutLang: async () => ({ data: { id: "e1" }, error: null }),
    });
    assert.equal(missing.usedFallback, true);
    assert.equal(missing.error, null);
    assert.equal((missing.data as { preferred_language?: string })?.preferred_language, "en");

    const auth = read("src/lib/auth.ts");
    assert.match(auth, /withPreferredLanguageFallback/);
    assert.match(read("src/lib/notify.ts"), /withPreferredLanguageFallback/);
    assert.match(read("src/lib/staffScheduleSend.ts"), /withPreferredLanguageFallback/);
    assert.match(read("src/lib/staffBriefing.ts"), /withPreferredLanguageFallback/);
  });

  it("locale cookie helper is server-only and login syncs from employee preference", () => {
    const cookie = read("src/lib/localeCookie.ts");
    assert.match(cookie, /server-only/);
    assert.doesNotMatch(cookie, /"use server"/);
    assert.match(cookie, /writeLocaleCookie/);
    const sync = read("src/app/(app)/account/localeActions.ts");
    assert.match(sync, /syncMyLocaleCookie/);
    assert.match(sync, /getMe/);
    assert.match(sync, /writeLocaleCookie/);
    assert.match(sync, /preferredLanguage/);
    // Must not take a client-supplied language / FormData.
    assert.doesNotMatch(sync, /formData|FormData/);
    assert.doesNotMatch(sync, /syncMyLocaleCookie\([^)]+/);
    assert.match(read("src/app/login/page.tsx"), /syncMyLocaleCookie/);
    assert.match(read("src/app/2fa/page.tsx"), /syncMyLocaleCookie/);
    const callback = read("src/app/auth/callback/route.ts");
    assert.match(callback, /writeLocaleCookie/);
    assert.match(callback, /preferredLanguageFromRow|preferred_language/);
  });
});
