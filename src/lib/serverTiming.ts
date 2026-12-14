/** Tiny helpers for Server-Timing headers and structured timing logs. */

export type TimingMarks = Record<string, number>;

export function timingHeader(marks: TimingMarks): string {
  return Object.entries(marks)
    .map(([name, ms]) => `${name};dur=${Math.max(0, ms).toFixed(1)}`)
    .join(", ");
}

export function logTimings(label: string, marks: TimingMarks): void {
  const rounded: TimingMarks = {};
  for (const [k, v] of Object.entries(marks)) rounded[k] = Math.round(v);
  console.info(`[${label}]`, JSON.stringify(rounded));
}

export function markMs(started: number, now = performance.now()): number {
  return Math.max(0, now - started);
}
