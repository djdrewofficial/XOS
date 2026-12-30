"use client";

import DesignsLinkForm from "@/app/(app)/settings/photobooth/DesignsLinkForm";
import {
  DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
  DEFAULT_PHOTOBOOTH_DESIGNS_URL,
  normalizePhotoboothDesignsLabel,
  photoboothDesignsUrlForStorage,
} from "@/lib/photoboothDesignsLink";

/** In-memory stand-in for savePhotoboothDesignsLink — same validation, zero DB I/O. */
async function mockSave(formData: FormData) {
  // Tiny delay so Saving… is visible in browser tests
  await new Promise((r) => setTimeout(r, 200));
  const rawUrl = (formData.get("photobooth_designs_url") ?? "").toString();
  const rawLabel = (formData.get("photobooth_designs_label") ?? "").toString().trim();
  const stored = photoboothDesignsUrlForStorage(rawUrl);
  if (!stored.ok) return { ok: false as const, error: stored.error };
  // Touch label the same way production does (blank → null / display default)
  void (rawLabel ? normalizePhotoboothDesignsLabel(rawLabel) : null);
  void stored.value;
  return { ok: true as const };
}

export default function DesignsLinkFormHarness() {
  return (
    <DesignsLinkForm
      url={DEFAULT_PHOTOBOOTH_DESIGNS_URL}
      label={DEFAULT_PHOTOBOOTH_DESIGNS_LABEL}
      setupNeeded={false}
      save={mockSave}
    />
  );
}
