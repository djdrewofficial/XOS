import { createClient } from "@/lib/supabase/server";
import {
  DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
  DEFAULT_PHOTOBOOTH_DESIGNS_URL,
} from "@/lib/photoboothDesignsLink";
import BackdropManager, { type Backdrop } from "./BackdropManager";
import DesignsLinkForm from "./DesignsLinkForm";

export const dynamic = "force-dynamic";

export default async function PhotoBoothSettingsPage() {
  const supabase = await createClient();
  const [{ data }, linkRes] = await Promise.all([
    supabase
      .from("photobooth_backdrops")
      .select("id, name, category, image_url, is_active, sort_order")
      .order("sort_order"),
    supabase
      .from("company_settings")
      .select("photobooth_designs_url, photobooth_designs_label")
      .eq("id", true)
      .maybeSingle(),
  ]);

  const setupNeeded = Boolean(
    linkRes.error &&
      (/photobooth_designs_/i.test(linkRes.error.message) ||
        linkRes.error.code === "PGRST204" ||
        /column/i.test(linkRes.error.message)),
  );
  // Until 00276 is applied, preview the known default in the form so staff see
  // what couples get; after apply, DB defaults/backfill own the values.
  const designsUrl =
    (linkRes.data?.photobooth_designs_url as string | null) ??
    (setupNeeded ? DEFAULT_PHOTOBOOTH_DESIGNS_URL : "");
  const designsLabel =
    (linkRes.data?.photobooth_designs_label as string | null) ??
    (setupNeeded ? DEFAULT_PHOTOBOOTH_DESIGNS_LABEL : "");

  return (
    <div className="max-w-[1700px]">
      <div className="mb-5">
        <h1 className="page-title mb-1">Photo Booth Backdrops</h1>
        <p className="text-sm text-zinc-500">
          Curate the backdrops couples swipe through in the planner&apos;s Photo Booth section. Photo-strip designs open
          on your website via the button below — they are no longer embedded from TemplatesBooth.
        </p>
      </div>

      <DesignsLinkForm url={designsUrl} label={designsLabel} setupNeeded={setupNeeded} />

      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-zinc-500">Backdrops</h2>
      <BackdropManager backdrops={(data ?? []) as Backdrop[]} />
    </div>
  );
}
