import { notFound } from "next/navigation";
import DesignsLinkFormHarness from "./Harness";
import LegacySaveHarness from "./LegacySaveHarness";

export const dynamic = "force-dynamic";

/**
 * Local-only mocked harnesses for SaveButton / photobooth designs-link.
 * Validates in-memory only — never writes to Supabase.
 * Enabled only when PHOTOBOOTH_FORM_PREVIEW=1 (middleware short-circuits too).
 * Never set that env in real prod/Netlify.
 */
export default function PhotoboothDesignsFormDevPage() {
  if (process.env.PHOTOBOOTH_FORM_PREVIEW !== "1") notFound();
  return (
    <div className="mx-auto max-w-3xl space-y-10 p-6">
      <div>
        <h1 className="page-title mb-2">Photobooth designs form (mock)</h1>
        <p className="mb-6 text-sm text-zinc-500">
          Local harness — saves are validated in-memory only (no shared DB writes). Uses{" "}
          <code className="rounded bg-black/5 px-1">success</code> on SaveButton.
        </p>
        <DesignsLinkFormHarness />
      </div>

      <div>
        <h2 className="mb-2 text-lg font-semibold">Legacy SaveButton (no success prop)</h2>
        <p className="mb-4 text-sm text-zinc-500">
          Mirrors most settings forms: server action completes without a Result flag. Repeat saves
          must work after the Saved flash ends.
        </p>
        <LegacySaveHarness />
      </div>
    </div>
  );
}
