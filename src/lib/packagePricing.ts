/** Resolve a package's effective price for an event date.
    Priority matches applyPackageSelection / DJEP: custom date range >
    weekday price > catalog default. Pure helper for previews and tests. */

export type PackagePriceInput = {
  default_price: number | string | null | undefined;
  weekday_prices?: Record<string, number> | null;
};

export type PackageDatePriceRow = {
  price: number | string;
  start_date: string;
  end_date: string;
  created_at?: string | null;
};

/** Local day-of-week for a YYYY-MM-DD date (0=Sun … 6=Sat), matching applyPackageSelection. */
export function eventDateDow(eventDate: string): string {
  const [y, m, d] = eventDate.split("-").map(Number);
  return String(new Date(y, m - 1, d).getDay());
}

/** Effective package price for a date. `dateRanges` should already be filtered
    or may be a full list — matching ranges win by newest `created_at`. */
export function resolvePackagePrice(
  pkg: PackagePriceInput,
  eventDate: string | null | undefined,
  dateRanges: PackageDatePriceRow[] | null | undefined = [],
): number {
  let effective = Number(pkg.default_price ?? 0);
  if (!Number.isFinite(effective)) effective = 0;
  if (!eventDate) return effective;

  const weekday = pkg.weekday_prices ?? {};
  const dow = eventDateDow(eventDate);
  if (weekday[dow] !== undefined) {
    const w = Number(weekday[dow]);
    if (Number.isFinite(w)) effective = w;
  }

  const matches = (dateRanges ?? [])
    .filter((r) => r.start_date <= eventDate && r.end_date >= eventDate)
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  if (matches.length) {
    const p = Number(matches[0].price);
    if (Number.isFinite(p)) effective = p;
  }
  return effective;
}

/** What to store as package_price_override after selection when staff did not
    enter a custom price: date/weekday difference from catalog default, else null. */
export function autoPackagePriceOverride(
  pkg: PackagePriceInput,
  eventDate: string | null | undefined,
  dateRanges: PackageDatePriceRow[] | null | undefined = [],
): number | null {
  const effective = resolvePackagePrice(pkg, eventDate, dateRanges);
  const catalog = Number(pkg.default_price ?? 0);
  return effective !== (Number.isFinite(catalog) ? catalog : 0) ? effective : null;
}
