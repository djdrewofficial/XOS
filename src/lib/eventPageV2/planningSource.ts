/**
 * Resolve which planning tool an event uses for the v2 Planning tab.
 * Stored `planning_source` wins; otherwise derive from existing data
 * (no DB backfill required).
 */

export type PlanningSource = "xos" | "vibo";

export type PlanningSourceFacts = {
  /** Explicit column on events (null / missing = derive). */
  planning_source?: string | null;
  planning_seeded?: boolean | null;
  vibo_link?: string | null;
};

export function normalizePlanningSource(raw: string | null | undefined): PlanningSource | null {
  if (raw === "xos" || raw === "vibo") return raw;
  return null;
}

/** Non-empty Vibo URL (trimmed). */
export function hasViboLink(link: string | null | undefined): boolean {
  return !!(link && String(link).trim());
}

/**
 * Effective source for the tab. Returns null when neither tool has a signal
 * and nothing was stored (UI shows the picker / empty state).
 */
export function resolvePlanningSource(facts: PlanningSourceFacts): PlanningSource | null {
  const stored = normalizePlanningSource(facts.planning_source);
  if (stored) return stored;
  if (facts.planning_seeded) return "xos";
  if (hasViboLink(facts.vibo_link)) return "vibo";
  return null;
}

/** True when the stored value differs from what we would derive (office override). */
export function planningSourceIsOverride(facts: PlanningSourceFacts): boolean {
  const stored = normalizePlanningSource(facts.planning_source);
  if (!stored) return false;
  const derived = resolvePlanningSource({
    planning_seeded: facts.planning_seeded,
    vibo_link: facts.vibo_link,
  });
  return derived !== stored;
}
