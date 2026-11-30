"use client";

import { useState, useTransition } from "react";
import { confirmSendStaffSchedule } from "@/app/(app)/staff/actions";

export type SendSchedulePreviewRow = {
  employeeId: string;
  name: string;
  email: string | null;
  phone: string | null;
  willEmail: boolean;
  willSms: boolean;
  skipReason: string | null;
  emailSubject: string;
  smsBody: string;
  lineCount: number;
};

/** Preview + explicit confirm for Staff / HR "Send schedule". Nothing sends on mount. */
export default function SendSchedulePanel({
  from,
  to,
  recipients,
  sampleEmailHtml,
  sampleSms,
}: {
  from: string;
  to: string;
  recipients: SendSchedulePreviewRow[];
  sampleEmailHtml: string;
  sampleSms: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const sendable = recipients.filter((r) => r.willEmail || r.willSms);
  const skipped = recipients.filter((r) => !r.willEmail && !r.willSms);

  function onConfirm() {
    setResult(null);
    const fd = new FormData();
    fd.set("from", from);
    fd.set("to", to);
    fd.set("confirm", "yes");
    startTransition(async () => {
      const res = await confirmSendStaffSchedule(fd);
      setResult({
        ok: res.ok,
        text: res.ok ? res.message ?? "Sent." : res.error ?? "Send failed.",
      });
      if (res.ok) setOpen(false);
    });
  }

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="card-title mb-0">Send schedule</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Each person gets only their own assignments, by email and text when we have contact info.
          </p>
        </div>
        <button
          type="button"
          className="btn-primary px-4 py-2 text-sm"
          onClick={() => {
            setResult(null);
            setOpen(true);
          }}
          disabled={sendable.length === 0}
        >
          Send schedule…
        </button>
      </div>

      {sendable.length === 0 && (
        <p className="mt-3 text-sm text-amber-700 dark:text-amber-300">
          Nobody in this range has both an assignment and a usable email or phone.
        </p>
      )}

      {result && (
        <p
          className={`mt-3 text-sm ${result.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-600 dark:text-red-400"}`}
        >
          {result.text}
        </p>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 backdrop-blur-sm sm:items-center">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="send-schedule-title"
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 shadow-xl dark:bg-zinc-900"
          >
            <h3 id="send-schedule-title" className="text-lg font-semibold text-zinc-900 dark:text-white">
              Confirm send
            </h3>
            <p className="mt-1 text-sm text-zinc-500">
              {from} to {to}. Review recipients, then confirm. Nothing has been sent yet.
            </p>

            <div className="mt-4 space-y-2">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                Will receive ({sendable.length})
              </h4>
              <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-700">
                {sendable.map((r) => (
                  <li key={r.employeeId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="font-medium">{r.name}</span>
                    <span className="text-xs text-zinc-500">
                      {r.lineCount} event{r.lineCount === 1 ? "" : "s"}
                      {r.willEmail ? " · email" : ""}
                      {r.willSms ? " · text" : ""}
                      {r.skipReason ? ` · ${r.skipReason}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            {skipped.length > 0 && (
              <div className="mt-4 space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                  Skipped ({skipped.length})
                </h4>
                <ul className="space-y-1 text-sm text-zinc-600 dark:text-zinc-400">
                  {skipped.map((r) => (
                    <li key={r.employeeId}>
                      {r.name}: {r.skipReason ?? "Skipped"}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-700">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Sample email</h4>
                <p className="mt-1 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {sendable[0]?.emailSubject ?? "(no sample)"}
                </p>
                <div
                  className="prose prose-sm mt-2 max-w-none text-zinc-600 dark:text-zinc-400"
                  dangerouslySetInnerHTML={{ __html: sampleEmailHtml }}
                />
              </div>
              <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-700">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Sample text</h4>
                <pre className="mt-2 whitespace-pre-wrap text-xs text-zinc-600 dark:text-zinc-400">{sampleSms}</pre>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-ghost px-4 py-2 text-sm"
                disabled={pending}
                onClick={() => setOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary px-4 py-2 text-sm disabled:opacity-50"
                disabled={pending || sendable.length === 0}
                onClick={onConfirm}
              >
                {pending ? "Sending…" : `Confirm & send to ${sendable.length}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
