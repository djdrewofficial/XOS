/**
 * One run at a time. The busy flag is set synchronously on the first call, so
 * a second click that lands before React re-renders the disabled button is
 * dropped instead of starting a second helper run (and a second send).
 */
export type RunGuard = {
  readonly busy: boolean;
  run<T>(fn: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }>;
};

export function createRunGuard(): RunGuard {
  let busy = false;
  return {
    get busy() {
      return busy;
    },
    async run<T>(fn: () => Promise<T>) {
      if (busy) return { ran: false as const };
      busy = true;
      try {
        return { ran: true as const, value: await fn() };
      } finally {
        busy = false;
      }
    },
  };
}
