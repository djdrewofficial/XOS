import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadCompanyTodayYmd } from "./companyTimezone.ts";
import { eventDateIsPast } from "./payer/visibility.ts";

const fakeSettings = (timezone: string | null) =>
  ({
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: timezone === null ? null : { timezone } }) }),
      }),
    }),
  }) as unknown as SupabaseClient;

// 2026-12-15 03:30 UTC = Dec 14, 10:30 PM in New York, Dec 14 7:30 PM in LA.
const lateEvening = new Date("2026-12-15T03:30:00Z");

describe("loadCompanyTodayYmd", () => {
  it("uses company_settings.timezone, not the server's UTC date", async () => {
    assert.equal(await loadCompanyTodayYmd(fakeSettings("America/New_York"), lateEvening), "2026-12-14");
    assert.equal(await loadCompanyTodayYmd(fakeSettings("Asia/Tokyo"), lateEvening), "2026-12-15");
  });

  it("falls back to America/New_York when unset", async () => {
    assert.equal(await loadCompanyTodayYmd(fakeSettings(null), lateEvening), "2026-12-14");
    assert.equal(await loadCompanyTodayYmd(fakeSettings(""), lateEvening), "2026-12-14");
  });

  it("an event dated today in New York stays payable late in the evening (UTC already tomorrow)", async () => {
    const today = await loadCompanyTodayYmd(fakeSettings("America/New_York"), lateEvening);
    assert.equal(eventDateIsPast("2026-12-14", today), false);
    assert.equal(eventDateIsPast("2026-12-13", today), true);
  });
});
