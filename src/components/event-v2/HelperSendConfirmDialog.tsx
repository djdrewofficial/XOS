"use client";

import { createPortal } from "react-dom";
import type {
  HelperEmailPreview,
  HelperSmsPrompt,
  HelperStaffRecipientPreview,
  HelperStepRecipientPreview,
} from "@/lib/bookingHelperRun";

type SmsChoice = { send: boolean; body: string };

/**
 * Phase 3 send-confirm dialog (mockup 06). Reuses the existing helper preview /
 * run pipeline — this is only the confirm UI (who, channels, preview, editable
 * text, side effects).
 */
export default function HelperSendConfirmDialog({
  title,
  loading,
  pending,
  error,
  recipientSteps,
  staffSteps,
  emailPreviews,
  prompts,
  choices,
  checkedByStep,
  sideEffectText,
  hasDirectSends = true,
  onClose,
  onConfirm,
  onToggleRecipient,
  onChoice,
}: {
  title: string;
  loading: boolean;
  pending: boolean;
  error: string | null;
  recipientSteps: HelperStepRecipientPreview[];
  staffSteps: HelperStaffRecipientPreview[];
  emailPreviews: HelperEmailPreview[];
  prompts: HelperSmsPrompt[];
  choices: Record<number, SmsChoice>;
  checkedByStep: Record<number, Set<string>>;
  sideEffectText: string | null;
  /** false for helpers that send nothing themselves (chained helper, journey, webhook) */
  hasDirectSends?: boolean;
  onClose: () => void;
  onConfirm: () => void;
  onToggleRecipient: (stepIndex: number, clientId: string, canSend: boolean) => void;
  onChoice: (index: number, next: SmsChoice) => void;
}) {
  const clientPeople = recipientSteps.flatMap((s) =>
    s.candidates.filter((c) => c.canSend || (checkedByStep[s.index] ?? new Set()).has(c.clientId)),
  );
  const staffPeople = staffSteps.flatMap((s) => s.candidates);
  const uniqueClientNames = [...new Map(clientPeople.map((c) => [c.clientId, c])).values()];
  const uniqueStaffNames = [...new Map(staffPeople.map((c) => [c.employeeId, c])).values()];

  const hasEmail =
    emailPreviews.length > 0 ||
    recipientSteps.some((s) => s.channel === "email") ||
    staffSteps.some((s) => s.channel === "email");
  const hasText =
    prompts.length > 0 ||
    recipientSteps.some((s) => s.channel === "sms") ||
    staffSteps.some((s) => s.channel === "sms");

  // each person once, even when they get both an email and a text
  const checkedClientIds = new Set(Object.values(checkedByStep).flatMap((set) => [...set]));
  const sendableCount =
    checkedClientIds.size + uniqueStaffNames.filter((s) => s.canSend).length;

  const toRows = [
    ...uniqueClientNames.map((p) => ({
      key: `c-${p.clientId}`,
      name: p.name,
      detail: [p.role, p.canSend ? null : p.warning].filter(Boolean).join(" · "),
    })),
    ...uniqueStaffNames.map((p) => ({
      key: `s-${p.employeeId}`,
      name: p.name,
      detail: [p.role, p.canSend ? null : p.warning].filter(Boolean).join(" · "),
    })),
  ];

  const dialog = (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
      onClick={() => !pending && onClose()}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-zinc-200 bg-white shadow-2xl dark:border-white/10 dark:bg-zinc-900 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="helper-send-title"
      >
        <div className="border-b border-zinc-100 px-5 pt-5 pb-3 dark:border-white/[0.06]">
          <h3 id="helper-send-title" className="text-lg font-extrabold text-zinc-900 dark:text-white">
            {title}
          </h3>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Check who gets this and what it says. Nothing goes out until you press Send.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {loading && <div className="text-sm text-zinc-500">Loading preview…</div>}

          {/* TO */}
          <section>
            <div className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">To</div>
            {toRows.length === 0 && !loading ? (
              <p className="mt-1 text-sm text-amber-700 dark:text-amber-300">
                {hasDirectSends
                  ? "No event contacts or crew matched. Custom-address and app steps still run."
                  : "This helper sends nothing itself. See what else it does below."}
              </p>
            ) : (
              <ul className="mt-1.5 space-y-2">
                {toRows.map((row) => (
                  <li key={row.key} className="text-sm">
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100">{row.name}</span>
                    {row.detail && (
                      <span className="ml-1 text-xs text-zinc-500 dark:text-zinc-400">{row.detail}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  hasEmail
                    ? "bg-brand/15 text-brand dark:bg-brand/25 dark:text-brand-lighter"
                    : "bg-zinc-100 text-zinc-400 dark:bg-white/5"
                }`}
              >
                Email
              </span>
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  hasText
                    ? "bg-brand/15 text-brand dark:bg-brand/25 dark:text-brand-lighter"
                    : "bg-zinc-100 text-zinc-400 dark:bg-white/5"
                }`}
              >
                Text
              </span>
            </div>
          </section>

          {/* Client recipient checkboxes when multiple contacts */}
          {recipientSteps.map((step) => {
            const checked = checkedByStep[step.index] ?? new Set();
            if (step.candidates.length <= 1 && staffSteps.length === 0) return null;
            return (
              <div
                key={`recip-${step.index}`}
                className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-white/10 dark:bg-white/[0.03]"
              >
                <div className="text-sm font-bold text-zinc-800 dark:text-zinc-100">
                  {step.channel === "email" ? "Email recipients" : "Text recipients"}
                </div>
                <div className="mt-0.5 text-xs text-zinc-500">
                  {step.configSummary}
                  {step.templateName ? ` · ${step.templateName}` : ""}
                </div>
                <ul className="mt-2 space-y-2">
                  {step.candidates.map((c) => (
                    <li key={c.clientId}>
                      <label
                        className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-sm ${
                          c.canSend
                            ? "cursor-pointer border-zinc-200 bg-white dark:border-white/10 dark:bg-zinc-900"
                            : "cursor-not-allowed border-amber-200 bg-amber-50/80 opacity-90 dark:border-amber-500/30 dark:bg-amber-500/10"
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5 size-4 accent-brand-light"
                          checked={c.canSend && checked.has(c.clientId)}
                          disabled={!c.canSend || pending}
                          onChange={() => onToggleRecipient(step.index, c.clientId, c.canSend)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold text-zinc-800 dark:text-zinc-100">{c.name}</span>
                          <span className="block text-xs text-zinc-500">
                            {step.channel === "email" ? c.email || "No email" : c.phone || "No phone"}
                            {c.role ? ` · ${c.role}` : ""}
                          </span>
                          {c.warning && (
                            <span className="mt-1 block text-xs font-medium text-amber-700 dark:text-amber-300">
                              {c.warning}
                            </span>
                          )}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}

          {/* EMAIL PREVIEW */}
          {emailPreviews.map((ep) => (
            <section key={`email-${ep.index}`}>
              <div className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">
                Email preview
              </div>
              <div className="mt-1.5 rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-sm dark:border-white/10 dark:bg-white/[0.03]">
                <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                  Subject: {ep.subject || "(no subject)"}
                </div>
                {ep.templateName && (
                  <div className="mt-0.5 text-xs text-zinc-500">{ep.templateName}</div>
                )}
                {ep.excerpt && (
                  <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                    {ep.excerpt}
                  </p>
                )}
              </div>
            </section>
          ))}

          {/* TEXT MESSAGE (editable when prompted) */}
          {prompts.map((p) => {
            const choice = choices[p.index] ?? { send: true, body: p.body };
            const noRecipient = p.recipients.length === 0;
            return (
              <section key={`sms-${p.index}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">
                    Text message (you can edit it)
                  </div>
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                    <input
                      type="checkbox"
                      checked={choice.send && !noRecipient}
                      disabled={noRecipient || pending}
                      onChange={(ev) => onChoice(p.index, { ...choice, send: ev.target.checked })}
                      className="size-3.5 accent-brand-light"
                    />
                    Send
                  </label>
                </div>
                <div className="mt-0.5 text-xs text-zinc-500">
                  {p.label}
                  {p.template ? ` · ${p.template}` : ""}
                </div>
                {noRecipient ? (
                  <div className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                    No phone number on file — nothing will be texted.
                  </div>
                ) : (
                  <>
                    <div className="mt-0.5 text-[11px] text-zinc-400">
                      {p.recipients.map((r) => (r.name ? `${r.name} (${r.phone})` : r.phone)).join(", ")}
                    </div>
                    <textarea
                      rows={4}
                      value={choice.body}
                      disabled={!choice.send || pending}
                      onChange={(ev) => onChoice(p.index, { ...choice, body: ev.target.value })}
                      className="input mt-2 w-full text-sm disabled:opacity-50"
                    />
                    <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-400">
                      <span>Edits apply to this send only — the template is untouched.</span>
                      <span>{choice.body.trim().length} chars</span>
                    </div>
                  </>
                )}
              </section>
            );
          })}

          {sideEffectText && (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm text-zinc-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-200">
              <span className="font-semibold text-emerald-700 dark:text-emerald-300">✓ </span>
              {sideEffectText}
            </div>
          )}

          {error && (
            <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-100 px-5 py-3 dark:border-white/[0.06]">
          <button
            type="button"
            disabled={pending}
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm font-semibold text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/10"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={pending || loading}
            onClick={onConfirm}
            className="btn-primary rounded-lg px-5 py-2 text-sm shadow-md shadow-brand/30 disabled:opacity-60"
          >
            {pending
              ? hasDirectSends
                ? "Sending…"
                : "Running…"
              : !hasDirectSends
                ? "Run"
                : sendableCount <= 1
                  ? "Send"
                  : `Send to ${sendableCount} people`}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document === "undefined") return dialog;
  return createPortal(dialog, document.body);
}
