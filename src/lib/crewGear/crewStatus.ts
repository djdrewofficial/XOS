/**
 * Compact crew status line: Assigned → Notified → Confirmed → Checked in → Checked out.
 * Done steps show green ticks; the next open step gets the action button.
 */

export type CrewStatusStepId =
  | "assigned"
  | "notified"
  | "confirmed"
  | "checked_in"
  | "checked_out";

export type CrewStatusStep = {
  id: CrewStatusStepId;
  label: string;
  done: boolean;
  /** ISO timestamp when done (assigned uses created_at or null). */
  at: string | null;
  /** Field to stamp via markStaff (null for Assigned). */
  markField: "notified_at" | "confirmed_at" | "checked_in_at" | "checked_out_at" | null;
  /** True when this is the next action to take. */
  isNext: boolean;
  /** Notified / confirmed can send a message → confirm dialog. */
  needsConfirm: boolean;
};

export type StaffStatusInput = {
  notified_at?: string | null;
  confirmed_at?: string | null;
  checked_in_at?: string | null;
  checked_out_at?: string | null;
  created_at?: string | null;
};

export function crewStatusSteps(s: StaffStatusInput): CrewStatusStep[] {
  const steps: Omit<CrewStatusStep, "isNext">[] = [
    {
      id: "assigned",
      label: "Assigned",
      done: true,
      at: s.created_at ?? null,
      markField: null,
      needsConfirm: false,
    },
    {
      id: "notified",
      label: "Notified",
      done: !!s.notified_at,
      at: s.notified_at ?? null,
      markField: "notified_at",
      needsConfirm: true,
    },
    {
      id: "confirmed",
      label: "Confirmed",
      done: !!s.confirmed_at,
      at: s.confirmed_at ?? null,
      markField: "confirmed_at",
      needsConfirm: true,
    },
    {
      id: "checked_in",
      label: "Checked in",
      done: !!s.checked_in_at,
      at: s.checked_in_at ?? null,
      markField: "checked_in_at",
      needsConfirm: false,
    },
    {
      id: "checked_out",
      label: "Checked out",
      done: !!s.checked_out_at,
      at: s.checked_out_at ?? null,
      markField: "checked_out_at",
      needsConfirm: false,
    },
  ];

  const nextIdx = steps.findIndex((st) => !st.done);
  return steps.map((st, i) => ({
    ...st,
    isNext: nextIdx === i,
  }));
}

export function nextCrewAction(s: StaffStatusInput): CrewStatusStep | null {
  return crewStatusSteps(s).find((st) => st.isNext && st.markField) ?? null;
}
