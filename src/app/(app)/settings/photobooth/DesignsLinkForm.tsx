"use client";

import { useState, useTransition } from "react";
import SaveButton from "@/components/SaveButton";
import { Section, Row, Note } from "@/components/SettingsForm";
import {
  DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
  DEFAULT_PHOTOBOOTH_DESIGNS_URL,
} from "@/lib/photoboothDesignsLink";
import { savePhotoboothDesignsLink } from "./actions";

export default function DesignsLinkForm({
  url,
  label,
  setupNeeded,
}: {
  url: string;
  label: string;
  setupNeeded: boolean;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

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

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr(null);
    const fd = new FormData(e.currentTarget);
    start(async () => {
      try {
        const res = await savePhotoboothDesignsLink(fd);
        if (!res.ok) setErr(res.error);
      } catch (ex) {
        setErr(ex instanceof Error ? ex.message : "Couldn't save");
      }
    });
  }

  return (
    <form onSubmit={onSubmit} className="mb-8 space-y-3">
      <Section title="Photo-strip designs link">
        <Note>
          Couples no longer browse TemplatesBooth inside the planner. Default destination is{" "}
          <code className="rounded bg-black/5 px-1 dark:bg-white/10">xpressdjs.com/photobooth-templates/</code>{" "}
          (same idea as Vibo&apos;s external button). Clear the URL to hide the button.
        </Note>
        <Row label="Button label" hint="Shown on the Photo Booth section in the planner">
          <input
            name="photobooth_designs_label"
            defaultValue={label || DEFAULT_PHOTOBOOTH_DESIGNS_LABEL}
            placeholder={DEFAULT_PHOTOBOOTH_DESIGNS_LABEL}
            className="input w-full max-w-md"
            disabled={pending}
          />
        </Row>
        <Row label="Website URL" hint="Opens in the system / in-app browser — not embedded">
          <input
            name="photobooth_designs_url"
            type="url"
            defaultValue={url || DEFAULT_PHOTOBOOTH_DESIGNS_URL}
            placeholder={DEFAULT_PHOTOBOOTH_DESIGNS_URL}
            className="input w-full max-w-xl"
            disabled={pending}
          />
        </Row>
        <div className="flex items-center gap-3 px-4 py-3">
          <SaveButton disabled={pending}>Save link</SaveButton>
          {err && <p className="text-sm text-red-500">{err}</p>}
        </div>
      </Section>
    </form>
  );
}
