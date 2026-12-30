"use client";

import { useActionState } from "react";
import SaveButton from "@/components/SaveButton";
import { Section, Row, Note } from "@/components/SettingsForm";
import {
  DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
  DEFAULT_PHOTOBOOTH_DESIGNS_URL,
} from "@/lib/photoboothDesignsLink";
import { savePhotoboothDesignsLink } from "./actions";

async function saveAction(_prev: string | null, formData: FormData): Promise<string | null> {
  const res = await savePhotoboothDesignsLink(formData);
  return res.ok ? null : res.error || "Couldn't save";
}

export default function DesignsLinkForm({
  url,
  label,
  setupNeeded,
}: {
  /** Raw DB value (may be "" to mean hide). Do not pre-fill defaults over "". */
  url: string;
  label: string;
  setupNeeded: boolean;
}) {
  const [err, formAction] = useActionState(saveAction, null);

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

  return (
    <form action={formAction} className="mb-8 space-y-3">
      <Section title="Photo-strip designs link">
        <Note>
          Couples no longer browse TemplatesBooth inside the planner. Default destination is{" "}
          <code className="rounded bg-black/5 px-1 dark:bg-white/10">xpressdjs.com/photobooth-templates/</code>{" "}
          (same idea as Vibo&apos;s external button). Clear the URL and save to hide the button.
        </Note>
        <Row label="Button label" hint="Shown on the Photo Booth section in the planner">
          <input
            name="photobooth_designs_label"
            defaultValue={label}
            placeholder={DEFAULT_PHOTOBOOTH_DESIGNS_LABEL}
            className="input w-full max-w-md"
          />
        </Row>
        <Row label="Website URL" hint="Opens in the system / in-app browser — not embedded. Leave blank to hide.">
          <input
            name="photobooth_designs_url"
            type="url"
            defaultValue={url}
            placeholder={DEFAULT_PHOTOBOOTH_DESIGNS_URL}
            className="input w-full max-w-xl"
          />
        </Row>
        <div className="flex items-center gap-3 px-4 py-3">
          <SaveButton>Save link</SaveButton>
          {err && <p className="text-sm text-red-500">{err}</p>}
        </div>
      </Section>
    </form>
  );
}
