"use client";

import { useMemo, useState } from "react";

export type ActivityLogRow = {
  id: string;
  created_at: string;
  actor: string;
  action: string;
};

export default function EventActivityTab({ logs }: { logs: ActivityLogRow[] }) {
  const [who, setWho] = useState("");
  const [what, setWhat] = useState("");
  const [date, setDate] = useState("");

  const actors = useMemo(() => {
    const set = new Set(logs.map((l) => l.actor).filter(Boolean));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [logs]);

  const filtered = logs.filter((l) => {
    if (who && l.actor !== who) return false;
    if (what && !l.action.toLowerCase().includes(what.toLowerCase())) return false;
    if (date) {
      const day = l.created_at.slice(0, 10);
      if (day !== date) return false;
    }
    return true;
  });

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-end gap-3 border-b border-zinc-200 px-4 py-3 dark:border-white/10">
        <div>
          <label className="label-xs">Who</label>
          <select value={who} onChange={(e) => setWho(e.target.value)} className="input min-w-40 py-1.5 text-sm">
            <option value="">Anyone</option>
            {actors.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-48 flex-1">
          <label className="label-xs">What</label>
          <input
            value={what}
            onChange={(e) => setWhat(e.target.value)}
            placeholder="Filter by action…"
            className="input w-full py-1.5 text-sm"
          />
        </div>
        <div>
          <label className="label-xs">Date</label>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="input py-1.5 text-sm" />
        </div>
        {(who || what || date) && (
          <button
            type="button"
            onClick={() => {
              setWho("");
              setWhat("");
              setDate("");
            }}
            className="btn-ghost px-3 py-1.5 text-xs"
          >
            Clear
          </button>
        )}
      </div>
      <div className="max-h-[32rem] overflow-y-auto">
        <table className="w-full text-sm">
          <tbody>
            {filtered.map((l) => (
              <tr key={l.id} className="row">
                <td className="whitespace-nowrap px-4 py-2 text-xs text-zinc-400 dark:text-zinc-600">
                  {new Date(l.created_at).toLocaleString()}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-xs font-semibold text-brand dark:text-brand-lighter">
                  {l.actor}
                </td>
                <td className="px-3 py-2 text-zinc-700 dark:text-zinc-300">{l.action}</td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={3} className="px-4 py-8 text-center text-sm text-zinc-400">
                  No matching activity.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
