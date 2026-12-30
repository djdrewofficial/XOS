"use client";

import { useActionState, useState } from "react";
import SaveButton from "@/components/SaveButton";
import { Section, Row, Note } from "@/components/SettingsForm";
import {
  DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
  DEFAULT_PHOTOBOOTH_DESIGNS_URL,
} from "@/lib/photoboothDesignsLink";
import { savePhotoboothDesignsLink } from "./actions";

export type DesignsLinkSaveResult = { ok: true } | { ok: false; error: string };

type SaveState = DesignsLinkSaveResult | null;

export default function DesignsLinkForm({
  url,
  label,
  setupNeeded,
  /** Injectable for local/mocked harnesses — default hits the real server action. */
  save = savePhotoboothDesignsLink,
}: {
  /** Raw DB value (may be "" to mean hide). Do not pre-fill defaults over "". */
  url: string;
  label: string;
  setupNeeded: boolean;
  save?: (formData: FormData) => Promise<DesignsLinkSaveResult>;
}) {
  const [labelVal, setLabelVal] = useState(label);
  const [urlVal, setUrlVal] = useState(url);

  const [state, formAction] = useActionState(
    async (_prev: SaveState, formData: FormData): Promise<SaveState> => {
      try {
        const res = await save(formData);
        if (res.ok) return { ok: true };
        return { ok: false, error: res.error || "Couldn't save" };
      } catch (ex) {
        return { ok: false, error: ex instanceof Error ? ex.message : "Couldn't save" };
      }
    },
    null,
  );

  if (setupNeeded) {
    return (
      <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
        <p className="mb-2 font-semibold">One-time setup needed</p>
        <p>
          Apply migration{" "}
          <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00278_photobooth_designs_link.sql</code>{" "}
          (needs Drew&apos;s approval) to enable the designs website button settings.
        </p>
      </div>
    );
  }

  const err = state && !state.ok ? state.error : null;
  // Only pass success once a submit has completed — omit until then so SaveButton
  // stays in its default idle state (and other callers can omit the prop entirely).
  const success = state == null ? undefined : state.ok;

  return (
    <form action={formAction} className="mb-8 space-y-3" noValidate>
      <Section title="Photo-strip designs link">
        <Note>
          Couples no longer browse TemplatesBooth inside the planner. Default destination is{" "}
          <code className="rounded bg-black/5 px-1 dark:bg-white/10">xpressdjs.com/photobooth-templates/</code>{" "}
          (same idea as Vibo&apos;s external button). Clear the URL and save to hide the button.
        </Note>
        <Row label="Button label" hint="Shown on the Photo Booth section in the planner">
          <input
            name="photobooth_designs_label"
            value={labelVal}
            onChange={(e) => setLabelVal(e.target.value)}
            placeholder={DEFAULT_PHOTOBOOTH_DESIGNS_LABEL}
            className="input w-full max-w-md"
          />
        </Row>
        <Row label="Website URL" hint="Opens in the system / in-app browser — not embedded. Leave blank to hide.">
          <input
            name="photobooth_designs_url"
            type="url"
            value={urlVal}
            onChange={(e) => setUrlVal(e.target.value)}
            placeholder={DEFAULT_PHOTOBOOTH_DESIGNS_URL}
            className="input w-full max-w-xl"
            data-testid="photobooth-designs-url"
          />
        </Row>
        <div className="flex items-center gap-3 px-4 py-3">
          <SaveButton success={success}>Save link</SaveButton>
          {err && (
            <p className="text-sm text-red-500" data-testid="photobooth-designs-error">
              {err}
            </p>
          )}
        </div>
      </Section>
    </form>
  );
}
