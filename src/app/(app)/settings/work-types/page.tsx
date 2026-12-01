import { createClient } from "@/lib/supabase/server";
import { requireModule } from "@/lib/auth";
import { Section, Row, Note } from "@/components/SettingsForm";
import SaveButton from "@/components/SaveButton";
import { createWorkType, updateWorkType } from "./actions";

export const dynamic = "force-dynamic";

export default async function WorkTypesSettingsPage() {
  await requireModule("settings", "edit");
  const supabase = await createClient();
  const { data: types, error } = await supabase
    .from("work_types")
    .select("id, name, slug, sort_order, active")
    .order("sort_order")
    .order("name");

  if (error && /relation|does not exist|schema cache/i.test(error.message)) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-5">Work Types</h1>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">One-time setup needed</p>
          <p>
            Run migration{" "}
            <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">
              supabase/migrations/00247_staff_general_shifts.sql
            </code>{" "}
            in the Supabase SQL editor (or apply_migration), then refresh this page.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1100px] space-y-5">
      <div>
        <h1 className="page-title mb-2">Work Types</h1>
        <p className="text-sm text-zinc-500">
          Labels for non-event staff shifts (Warehouse, Errands, …). Used when staff clock general time.
        </p>
      </div>

      <Section title="Work types">
        <Note>Lower sort order appears first. Uncheck Active to hide a type from new clocks without deleting history.</Note>
        {(types ?? []).map((t) => (
          <form key={t.id} action={updateWorkType.bind(null, t.id)} className="grid gap-2 px-4 py-3.5 md:grid-cols-[1fr_100px_80px_auto] md:items-center">
            <div>
              <label className="label-xs md:hidden">Name</label>
              <input name="name" defaultValue={t.name} required className="input w-full" />
              <div className="mt-0.5 text-[11px] text-zinc-400">{t.slug}</div>
            </div>
            <div>
              <label className="label-xs">Order</label>
              <input type="number" name="sort_order" defaultValue={t.sort_order} className="input w-full" />
            </div>
            <label className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
              <input type="checkbox" name="active" defaultChecked={!!t.active} className="size-4 accent-brand-light" />
              Active
            </label>
            <div className="justify-self-end">
              <SaveButton>Save</SaveButton>
            </div>
          </form>
        ))}
        {(types ?? []).length === 0 && (
          <p className="px-4 py-6 text-center text-sm text-zinc-500">No work types yet — add one below.</p>
        )}
      </Section>

      <form action={createWorkType} className="card space-y-3 p-5">
        <h2 className="card-title">Add work type</h2>
        <Row label="Name" hint="Shown on My Hours and the time clock">
          <input name="name" required className="input w-full max-w-sm" placeholder="e.g. Warehouse" />
        </Row>
        <Row label="Sort order">
          <input type="number" name="sort_order" defaultValue={99} className="input w-28" />
        </Row>
        <div className="px-4 pb-2">
          <SaveButton savedLabel="Added">Add work type</SaveButton>
        </div>
      </form>
    </div>
  );
}
