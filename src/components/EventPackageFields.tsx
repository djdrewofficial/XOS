"use client";

import { useState } from "react";

/** Package + override inputs for the legacy edit form. Changing the package
    clears a stale price override so the server can apply date/weekday pricing. */
export default function EventPackageFields({
  packageId,
  packagePriceOverride,
  packages,
  inputClass,
  labelClass,
}: {
  packageId: string;
  packagePriceOverride: number | string | null | undefined;
  packages: { id: string; name: string }[];
  inputClass: string;
  labelClass: string;
}) {
  const [pkg, setPkg] = useState(packageId);
  const [override, setOverride] = useState(
    packagePriceOverride != null && packagePriceOverride !== "" ? String(packagePriceOverride) : "",
  );

  return (
    <>
      <div>
        <label className={labelClass}>Package</label>
        <select
          name="package_id"
          value={pkg}
          className={inputClass}
          onChange={(e) => {
            const next = e.target.value;
            setPkg(next);
            if (next !== packageId) setOverride("");
          }}
        >
          <option value="">—</option>
          {packages.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className={labelClass}>Package Price Override ($)</label>
        <input
          type="number"
          step="0.01"
          name="package_price_override"
          value={override}
          onChange={(e) => setOverride(e.target.value)}
          className={inputClass}
          placeholder="blank = package default"
        />
      </div>
    </>
  );
}
