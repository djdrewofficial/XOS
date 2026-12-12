"use client";

import { useMemo, useState, useTransition } from "react";

type ServiceCat = { id: string; name: string };
type Item = {
  id?: string;
  service_category_id: string;
  name: string;
  client_facing_text: string;
  quantity: string;
  internal_value: string;
  needed_role: string;
  sort_order: string;
};

export default function PackageItemsEditor({
  packageId,
  categories,
  initialItems,
  action,
}: {
  packageId: string;
  categories: ServiceCat[];
  initialItems: Array<{
    id: string;
    service_category_id: string;
    name: string;
    client_facing_text: string | null;
    quantity: number;
    internal_value: number | null;
    needed_role: string | null;
    sort_order: number;
  }>;
  action: (packageId: string, formData: FormData) => Promise<void>;
}) {
  const blank = useMemo<Item>(
    () => ({
      service_category_id: categories[0]?.id ?? "",
      name: "",
      client_facing_text: "",
      quantity: "1",
      internal_value: "",
      needed_role: "",
      sort_order: String((initialItems.length + 1) * 10),
    }),
    [categories, initialItems.length],
  );
  const [items, setItems] = useState<Item[]>(
    initialItems.map((it) => ({
      id: it.id,
      service_category_id: it.service_category_id,
      name: it.name,
      client_facing_text: it.client_facing_text ?? "",
      quantity: String(it.quantity),
      internal_value: it.internal_value == null ? "" : String(it.internal_value),
      needed_role: it.needed_role ?? "",
      sort_order: String(it.sort_order),
    })),
  );
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  function update(i: number, patch: Partial<Item>) {
    setItems((prev) => prev.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-zinc-500">
        What this package includes, bucketed into Money-tab service boxes. Saving rewrites the current
        version snapshot. Use Create New Version on the package form when the sold inclusions change.
      </p>
      <ul className="space-y-3">
        {items.map((it, i) => (
          <li key={it.id ?? `new-${i}`} className="rounded-lg border border-zinc-200 p-3 dark:border-white/10">
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="block">
                <span className="label-xs">Name</span>
                <input
                  className="input w-full"
                  value={it.name}
                  onChange={(e) => update(i, { name: e.target.value })}
                />
              </label>
              <label className="block">
                <span className="label-xs">Service box</span>
                <select
                  className="input w-full"
                  value={it.service_category_id}
                  onChange={(e) => update(i, { service_category_id: e.target.value })}
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block sm:col-span-2">
                <span className="label-xs">Client-facing text</span>
                <input
                  className="input w-full"
                  value={it.client_facing_text}
                  onChange={(e) => update(i, { client_facing_text: e.target.value })}
                />
              </label>
              <label className="block">
                <span className="label-xs">Quantity</span>
                <input
                  type="number"
                  step="0.01"
                  className="input w-full"
                  value={it.quantity}
                  onChange={(e) => update(i, { quantity: e.target.value })}
                />
              </label>
              <label className="block">
                <span className="label-xs">Internal value (profit split)</span>
                <input
                  type="number"
                  step="0.01"
                  className="input w-full"
                  value={it.internal_value}
                  onChange={(e) => update(i, { internal_value: e.target.value })}
                  placeholder="blank = unweighted"
                />
              </label>
              <label className="block">
                <span className="label-xs">Needed role</span>
                <input
                  className="input w-full"
                  value={it.needed_role}
                  onChange={(e) => update(i, { needed_role: e.target.value })}
                  placeholder="e.g. DJ"
                />
              </label>
              <label className="block">
                <span className="label-xs">Sort</span>
                <input
                  type="number"
                  className="input w-full"
                  value={it.sort_order}
                  onChange={(e) => update(i, { sort_order: e.target.value })}
                />
              </label>
            </div>
            <button
              type="button"
              className="mt-2 text-xs font-semibold text-red-600 hover:underline dark:text-red-400"
              onClick={() => setItems((prev) => prev.filter((_, idx) => idx !== i))}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-ghost px-3 py-1.5 text-xs"
          onClick={() => setItems((prev) => [...prev, { ...blank, sort_order: String((prev.length + 1) * 10) }])}
        >
          Add item
        </button>
        <button
          type="button"
          disabled={pending}
          className="btn-primary px-4 py-1.5 text-xs disabled:cursor-wait"
          onClick={() => {
            setError(null);
            const fd = new FormData();
            fd.set(
              "items_json",
              JSON.stringify(
                items.map((it) => ({
                  service_category_id: it.service_category_id,
                  name: it.name,
                  client_facing_text: it.client_facing_text,
                  quantity: Number(it.quantity) || 1,
                  internal_value: it.internal_value === "" ? null : Number(it.internal_value),
                  needed_role: it.needed_role,
                  sort_order: Number(it.sort_order) || 0,
                })),
              ),
            );
            startTransition(async () => {
              try {
                await action(packageId, fd);
                setFlash("Saved");
                setTimeout(() => setFlash(null), 2000);
              } catch (err) {
                setError(err instanceof Error ? err.message : "Could not save package items.");
              }
            });
          }}
        >
          {pending ? "Saving…" : "Save package items"}
        </button>
        {flash && <span className="text-xs font-semibold text-emerald-600">{flash}</span>}
      </div>
      {error && <p className="text-xs font-semibold text-red-600">{error}</p>}
    </div>
  );
}
