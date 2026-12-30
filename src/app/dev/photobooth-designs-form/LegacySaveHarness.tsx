"use client";

import SaveButton from "@/components/SaveButton";

/** In-memory stand-in for a throw-on-error settings save — no DB I/O. */
async function mockLegacySave(_formData: FormData) {
  await new Promise((r) => setTimeout(r, 200));
}

export default function LegacySaveHarness() {
  return (
    <form action={mockLegacySave} className="card space-y-3 p-4" data-testid="legacy-save-form">
      <label className="block text-sm text-zinc-600">
        Note
        <input
          name="note"
          defaultValue="legacy"
          className="input mt-1 w-full max-w-md"
          data-testid="legacy-save-note"
        />
      </label>
      <SaveButton>Save settings</SaveButton>
    </form>
  );
}
