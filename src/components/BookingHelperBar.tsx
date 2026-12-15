"use client";

import { useEffect, useLayoutEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faChevronDown,
  faCopy,
  faFileContract,
  faLink,
  faMusic,
  faPaperPlane,
  faPause,
  faPlay,
  faUsers,
} from "@fortawesome/free-solid-svg-icons";
import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import {
  runBookingHelper,
  getHelperSmsPrompts,
  getHelperRecipientPreview,
  getHelperStaffRecipientPreview,
  getHelperEmailPreview,
  getProposalShortLink,
  setEventStatus,
  undoEventStatusChange,
} from "@/app/(app)/events/actions";
import type {
  HelperEmailPreview,
  HelperRecipientOverride,
  HelperSmsOverride,
  HelperSmsPrompt,
  HelperStaffRecipientPreview,
  HelperStepRecipientPreview,
} from "@/lib/bookingHelperRun";
import type { HelperAction } from "@/lib/helperSummary";
import {
  channelsHint,
  groupHelpers,
  helperDisabledReason,
  helperRunsWithoutConfirm,
  helperUndoable,
  isCrewSendHelper,
  isStatusOnlyHelper,
  statusGroupDotClass,
  statusGroupKind,
  targetStatusId,
  type HelperGroupId,
} from "@/lib/eventPageV2/helpers";
import { sideEffectSummary } from "@/lib/eventPageV2/sideEffects";
import { createRunGuard } from "@/lib/eventPageV2/runGuard";
import { RUN_HELPER_EVENT } from "@/components/workflows/RunHelperLink";
import HelperSendConfirmDialog from "@/components/event-v2/HelperSendConfirmDialog";

type Helper = {
  id: string;
  title: string;
  button_text: string;
  button_bg: string;
  button_fg: string;
  button_font_size?: number | null;
  button_font_weight?: number | null;
  visible_status_ids: string[];
  hide_if_payment_made: boolean;
  hide_if_already_ran: boolean;
  hide_if_helpers_ran: string[];
  summary: string[];
  actions?: HelperAction[] | null;
  /** helper has at least one SMS action flagged "prompt to send" */
  sms_prompt?: boolean;
  /** helper has at least one client email/SMS step */
  has_client_sends?: boolean;
  /** helper has staff email/SMS or any send (phase 3 dialog) */
  has_sends?: boolean;
  webhook_url?: string | null;
};

type StatusOption = {
  id: string;
  name: string;
  color: string;
  text_color: string;
  is_booked_group?: boolean | null;
  is_leads_group?: boolean | null;
  is_lost_sale_group?: boolean | null;
};

type Lookups = {
  statuses?: Record<string, string>;
  journeys?: Record<string, string>;
  employees?: Record<string, string>;
  dateDefs?: Record<string, string>;
  emailTemplates?: Record<string, string>;
  staffNames?: string[];
};

/** The operator's decision for one prompted text: send it or not, and the final wording. */
type SmsChoice = { send: boolean; body: string };

type UndoState = {
  /** status to put back */
  previousStatusId: string;
  /** status the click set; Undo is refused if it has changed since */
  changedToStatusId: string;
  /** server time the change started (from the action) */
  sinceIso: string;
  helperId: string | null;
  label: string;
};

function helperIcon(h: Helper): IconDefinition {
  const t = `${h.title} ${h.button_text}`.toLowerCase();
  if (t.includes("contract")) return faFileContract;
  if (t.includes("app demo") || t.includes("demo")) return faMusic;
  if (t.includes("receipt") || t.includes("payment")) return faLink;
  if (t.includes("employee") || t.includes("crew") || t.includes("staff")) return faUsers;
  if (h.has_sends || h.has_client_sends) return faPaperPlane;
  return faPaperPlane;
}

export default function BookingHelperBar({
  eventId,
  statusId,
  helpers,
  ranHelperIds,
  hasPayments,
  variant = "bar",
  primaryHelperId = null,
  eventMenu = null,
  /** When false, skip id={`helper-${id}`} anchors (avoids duplicates when the header is rendered twice for mobile footer). */
  assignHelperAnchors = true,
  menuPlacement = "down",
  statuses = [],
  financialsHidden = false,
  statusName = null,
  lookups = {},
  commsPaused = false,
  onToggleComms,
  statusAutomations = {},
}: {
  eventId: string;
  statusId: string | null;
  helpers: Helper[];
  ranHelperIds: string[];
  hasPayments: boolean;
  /** "bar" = classic colored buttons. "header" = primary CTA + Actions menu (event page v2). */
  variant?: "bar" | "header";
  /** When set, that helper becomes the purple primary button (workflow stage). */
  primaryHelperId?: string | null;
  /** Archive / Delete rows rendered at the bottom of the Actions menu (Event group). */
  eventMenu?: ReactNode;
  assignHelperAnchors?: boolean;
  /** "up" opens the Actions menu above the bar (phone sticky footer). Positioning still uses a portal. */
  menuPlacement?: "down" | "up";
  statuses?: StatusOption[];
  financialsHidden?: boolean;
  statusName?: string | null;
  lookups?: Lookups;
  commsPaused?: boolean;
  onToggleComms?: () => void | Promise<void>;
  /** status id → automations a direct status change also runs (auto helpers, app notifications) */
  statusAutomations?: Record<string, string[]>;
}) {
  const [confirm, setConfirm] = useState<Helper | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [prompts, setPrompts] = useState<HelperSmsPrompt[] | null>(null);
  const [recipientSteps, setRecipientSteps] = useState<HelperStepRecipientPreview[] | null>(null);
  const [staffSteps, setStaffSteps] = useState<HelperStaffRecipientPreview[] | null>(null);
  const [emailPreviews, setEmailPreviews] = useState<HelperEmailPreview[] | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [choices, setChoices] = useState<Record<number, SmsChoice>>({});
  /** Checked client ids per step index. Missing-channel contacts stay unchecked. */
  const [checkedByStep, setCheckedByStep] = useState<Record<number, Set<string>>>({});
  const [menuOpen, setMenuOpen] = useState(false);
  const [undo, setUndo] = useState<UndoState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [statusConfirm, setStatusConfirm] = useState<StatusOption | null>(null);
  // one helper run / status change at a time from this bar (no double sends)
  const guardRef = useRef(createRunGuard());
  const menuRef = useRef<HTMLDivElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const openHelperRef = useRef<(h: Helper) => void>(() => {});
  const [menuBox, setMenuBox] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  } | null>(null);

  const statusNamesById = Object.fromEntries(statuses.map((s) => [s.id, s.name]));
  const visCtx = {
    statusId,
    statusName,
    ranHelperIds,
    hasPayments,
    financialsHidden,
    statusNamesById,
  };

  // Classic bar: hide non-applicable helpers (unchanged). Phase 3 header keeps
  // every helper and greys with a reason instead.
  const classicVisible = helpers.filter((h) => {
    if (h.visible_status_ids.length > 0 && (!statusId || !h.visible_status_ids.includes(statusId))) return false;
    if (h.hide_if_payment_made && hasPayments) return false;
    if (h.hide_if_already_ran && ranHelperIds.includes(h.id)) return false;
    if (h.hide_if_helpers_ran.some((id) => ranHelperIds.includes(id))) return false;
    return true;
  });
  const visible =
    variant === "header"
      ? helpers.filter((h) => !helperDisabledReason(h, visCtx))
      : classicVisible;

  useEffect(() => {
    if (!menuOpen) return;
    function onDown(e: MouseEvent) {
      const t = e.target as Node;
      if (menuRef.current?.contains(t)) return;
      if (menuBtnRef.current?.contains(t)) return;
      const portal = document.getElementById("xos-actions-menu-portal");
      if (portal?.contains(t)) return;
      setMenuOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  useLayoutEffect(() => {
    if (!menuOpen || !menuBtnRef.current) {
      setMenuBox(null);
      return;
    }
    const measure = () => {
      const r = menuBtnRef.current!.getBoundingClientRect();
      const width = Math.min(window.innerWidth - 16, 22 * 16);
      let left = r.right - width;
      if (left < 8) left = 8;
      if (menuPlacement === "up") {
        setMenuBox({ bottom: window.innerHeight - r.top + 8, left, width });
      } else {
        setMenuBox({ top: r.bottom + 8, left, width });
      }
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [menuOpen, menuPlacement]);

  function helperHasAnySend(h: Helper) {
    return (h.actions ?? []).some((a) =>
      ["send_email", "send_sms", "send_email_staff", "send_sms_staff", "send_app_demo", "send_app_notification"].includes(
        a.type,
      ),
    );
  }
  function helperHasSms(h: Helper) {
    return (h.actions ?? []).some((a) => a.type === "send_sms" || a.type === "send_sms_staff");
  }
  function helperHasEmail(h: Helper) {
    return (h.actions ?? []).some((a) => a.type === "send_email" || a.type === "send_email_staff");
  }
  function helperHasClientSend(h: Helper) {
    return (h.actions ?? []).some((a) => (a.type === "send_email" || a.type === "send_sms") && a.to !== "custom");
  }
  function helperHasStaffSend(h: Helper) {
    return (h.actions ?? []).some((a) => a.type === "send_email_staff" || a.type === "send_sms_staff");
  }

  function close() {
    setConfirm(null);
    setPrompts(null);
    setRecipientSteps(null);
    setStaffSteps(null);
    setEmailPreviews(null);
    setChoices({});
    setCheckedByStep({});
    setLoadingPreview(false);
  }

  function showToast(msg: string, undoState: UndoState | null = null) {
    setToast(msg);
    setUndo(undoState);
    setTimeout(() => {
      setToast(null);
      setUndo(null);
    }, 8000);
  }

  function runStatusHelper(h: Helper) {
    const prev = statusId;
    const target = targetStatusId(h.actions);
    const undoable = helperUndoable(h) && !!prev && !!target && target !== prev;
    startTransition(async () => {
      await guardRef.current.run(async () => {
        try {
          const { startedAt } = await runBookingHelper(eventId, h.id);
          const label = h.button_text || h.title;
          if (undoable) {
            showToast(`Status updated to ${label}`, {
              previousStatusId: prev!,
              changedToStatusId: target!,
              sinceIso: startedAt,
              helperId: h.id,
              label,
            });
          } else {
            showToast(`“${label}” applied`);
          }
        } catch (e) {
          setError(e instanceof Error ? e.message : "Something went wrong running this helper.");
        }
      });
    });
  }

  /* Opening the dialog loads recipient checklists (and prompted SMS bodies). */
  function open(h: Helper) {
    setMenuOpen(false);
    setError(null);

    // Greyed rows never run, however they were reached (menu, primary, Next step).
    if (variant === "header" && helperDisabledReason(h, visCtx)) return;

    // Status-only: no send dialog — run immediately with toast (+ Undo when pure).
    if (variant === "header" && helperRunsWithoutConfirm(h)) {
      runStatusHelper(h);
      return;
    }

    setConfirm(h);
    setPrompts(null);
    setRecipientSteps(null);
    setStaffSteps(null);
    setEmailPreviews(null);
    setChoices({});
    setCheckedByStep({});

    const needsPreview = !!(h.sms_prompt || h.has_client_sends || h.has_sends);
    if (!needsPreview && variant !== "header") return;
    if (!needsPreview && variant === "header" && !helperHasAnySend(h)) return;

    setLoadingPreview(true);
    // Header: one failed preview must not hide the others, but it is reported
    // (the classic dialog shows the error too) rather than silently empty.
    const failed: string[] = [];
    function soft<T>(what: string, p: Promise<T[]>): Promise<T[]> {
      return p.catch((e) => {
        failed.push(`${what}: ${e instanceof Error ? e.message : "failed"}`);
        return [] as T[];
      });
    }
    Promise.all([
      h.sms_prompt || (variant === "header" && helperHasSms(h))
        ? variant === "header"
          ? soft("Text preview", getHelperSmsPrompts(eventId, h.id))
          : getHelperSmsPrompts(eventId, h.id)
        : Promise.resolve([] as HelperSmsPrompt[]),
      h.has_client_sends || (variant === "header" && helperHasClientSend(h))
        ? variant === "header"
          ? soft("Recipients", getHelperRecipientPreview(eventId, h.id))
          : getHelperRecipientPreview(eventId, h.id)
        : Promise.resolve([] as HelperStepRecipientPreview[]),
      variant === "header" && helperHasStaffSend(h)
        ? soft("Crew recipients", getHelperStaffRecipientPreview(eventId, h.id))
        : Promise.resolve([] as HelperStaffRecipientPreview[]),
      variant === "header" && helperHasEmail(h)
        ? soft("Email preview", getHelperEmailPreview(eventId, h.id))
        : Promise.resolve([] as HelperEmailPreview[]),
    ])
      .then(([rows, steps, staff, emails]) => {
        if (failed.length > 0) setError(`Couldn't load part of the preview. ${failed.join(" · ")}`);
        setPrompts(rows);
        setChoices(Object.fromEntries(rows.map((r) => [r.index, { send: r.recipients.length > 0, body: r.body }])));
        setRecipientSteps(steps);
        setStaffSteps(staff);
        setEmailPreviews(emails);
        setCheckedByStep(
          Object.fromEntries(
            steps.map((s) => [
              s.index,
              new Set(s.candidates.filter((c) => c.canSend).map((c) => c.clientId)),
            ]),
          ),
        );
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't load this helper's preview."))
      .finally(() => setLoadingPreview(false));
  }

  // Keep the Next-step listener pointing at the latest open() without reading
  // the ref during render (eslint react-hooks/refs).
  useEffect(() => {
    openHelperRef.current = open;
  });

  // v2 Next-step "Run helper" buttons. Only the copy that is on screen answers
  // (the header copy is hidden on phones, the footer copy on desktop).
  useEffect(() => {
    if (variant !== "header") return;
    function onRun(e: Event) {
      const root = menuRef.current;
      if (!root || root.getClientRects().length === 0) return;
      const id = (e as CustomEvent<string>).detail;
      const h = visible.find((x) => x.id === id);
      if (h) openHelperRef.current(h);
      else setMenuOpen(true);
    }
    window.addEventListener(RUN_HELPER_EVENT, onRun);
    return () => window.removeEventListener(RUN_HELPER_EVENT, onRun);
  });

  if (variant === "bar" && visible.length === 0) return null;
  if (variant === "header" && helpers.length === 0 && !eventMenu && !primaryHelperId) return null;

  /* Direct picks go through setEventStatus, which runs this status's
     automations. When it has any, ask first and offer no Undo. */
  function pickDirectStatus(s: StatusOption) {
    if (!statusId || s.id === statusId) return;
    setMenuOpen(false);
    if ((statusAutomations[s.id] ?? []).length > 0) {
      setStatusConfirm(s);
      return;
    }
    runDirectStatus(s, true);
  }

  function runDirectStatus(s: StatusOption, undoable: boolean) {
    if (!statusId || s.id === statusId) return;
    const prev = statusId;
    startTransition(async () => {
      await guardRef.current.run(async () => {
        try {
          const { changedAt } = await setEventStatus(eventId, s.id);
          setStatusConfirm(null);
          showToast(
            `Status updated to ${s.name}`,
            undoable
              ? { previousStatusId: prev, changedToStatusId: s.id, sinceIso: changedAt, helperId: null, label: s.name }
              : null,
          );
        } catch (e) {
          setStatusConfirm(null);
          setError(e instanceof Error ? e.message : "Couldn't change status.");
        }
      });
    });
  }

  function undoStatus() {
    if (!undo) return;
    const u = undo;
    setUndo(null);
    setToast(null);
    startTransition(async () => {
      await guardRef.current.run(async () => {
        try {
          const res = await undoEventStatusChange(eventId, {
            fromStatusId: u.previousStatusId,
            toStatusId: u.changedToStatusId,
            sinceIso: u.sinceIso,
            helperId: u.helperId,
          });
          if (res.ok) showToast("Status restored");
          else setError(res.error);
        } catch (e) {
          setError(e instanceof Error ? e.message : "Couldn't undo status change.");
        }
      });
    });
  }

  async function copyProposal() {
    setMenuOpen(false);
    const res = await getProposalShortLink(eventId);
    if ("error" in res) {
      setError(res.error);
      return;
    }
    try {
      await navigator.clipboard.writeText(res.url);
      setCopiedLink(true);
      showToast("Proposal link copied");
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      showToast(res.url);
    }
  }

  function toggleRecipient(stepIndex: number, clientId: string, canSend: boolean) {
    if (!canSend) return;
    setCheckedByStep((prev) => {
      const next = new Set(prev[stepIndex] ?? []);
      if (next.has(clientId)) next.delete(clientId);
      else next.add(clientId);
      return { ...prev, [stepIndex]: next };
    });
  }

  function run(h: Helper) {
    setError(null);
    // unticked → skip that text entirely; edited → send the operator's wording
    const smsOverrides: Record<string, HelperSmsOverride> = {};
    for (const p of prompts ?? []) {
      const choice = choices[p.index] ?? { send: true, body: p.body };
      if (!choice.send || p.recipients.length === 0) smsOverrides[p.index] = { skip: true };
      else if (choice.body.trim() !== p.body.trim()) smsOverrides[p.index] = { body: choice.body };
    }

    const recipientOverrides: Record<string, HelperRecipientOverride> = {};
    for (const step of recipientSteps ?? []) {
      const checked = checkedByStep[step.index] ?? new Set();
      const sendable = step.candidates.filter((c) => c.canSend).map((c) => c.clientId);
      const selected = sendable.filter((id) => checked.has(id));
      if (selected.length === 0) {
        recipientOverrides[String(step.index)] = { skip: true };
      } else {
        // Always pass the explicit list so the engine/fan-out matches the checkboxes.
        recipientOverrides[String(step.index)] = { client_ids: selected };
      }
    }

    startTransition(async () => {
      await guardRef.current.run(async () => {
        try {
          await runBookingHelper(
            eventId,
            h.id,
            Object.keys(smsOverrides).length > 0 ? smsOverrides : undefined,
            Object.keys(recipientOverrides).length > 0 ? recipientOverrides : undefined,
          );
          close();
          setDone(h.title);
          setTimeout(() => setDone(null), 6000);
        } catch (e) {
          setError(e instanceof Error ? e.message : "Something went wrong running this helper.");
        }
      });
    });
  }

  const primaryConfigured = primaryHelperId
    ? helpers.find((h) => h.id === primaryHelperId) ?? null
    : null;
  // Crew-send helpers (Employee Event Details, etc.) live on Crew & Gear — never the giant header CTA.
  const headerEligible = (h: (typeof helpers)[number] | null | undefined) =>
    !!h && !isCrewSendHelper(h) && !helperDisabledReason(h, visCtx);
  const primary =
    (headerEligible(primaryConfigured) ? primaryConfigured : null) ??
    (variant === "header" ? visible.find((h) => headerEligible(h)) ?? null : null) ??
    // Still surface the stage primary (disabled) when nothing else is available — but not crew-sends.
    (variant === "header" && primaryConfigured && !isCrewSendHelper(primaryConfigured)
      ? primaryConfigured
      : null);

  // Status-only helpers that target a status — exclude those statuses from the
  // direct-status list so we don't show duplicates.
  const statusOnlyTargetIds = new Set(
    helpers
      .filter((h) => isStatusOnlyHelper(h.actions))
      .map((h) => targetStatusId(h.actions))
      .filter(Boolean) as string[],
  );

  const directStatuses = statuses.filter((s) => !statusOnlyTargetIds.has(s.id));

  const helpersInMenu = helpers.filter((h) => !primary || h.id !== primary.id);
  const grouped = groupHelpers(helpersInMenu);

  const classicDialog = confirm && variant === "bar" ? (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => !pending && close()}
    >
      <div
        className={`max-h-[85vh] w-full overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-white/10 dark:bg-zinc-900 ${
          confirm.sms_prompt || confirm.has_client_sends ? "max-w-lg" : "max-w-md"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-center text-lg font-extrabold text-zinc-900 dark:text-white">{confirm.title}</h3>
        <p className="mt-1 text-center text-sm font-semibold text-zinc-600 dark:text-zinc-300">
          Confirm the following actions…
        </p>
        <ul className="mx-auto mt-4 max-w-xs space-y-1.5 text-center text-sm text-zinc-600 dark:text-zinc-400">
          {confirm.summary.length === 0 ? (
            <li className="text-zinc-400">This helper has no configured actions.</li>
          ) : (
            confirm.summary.map((s, i) => <li key={i}>{s}</li>)
          )}
        </ul>
        {loadingPreview && (
          <div className="mt-4 text-center text-sm text-zinc-500">Loading recipients…</div>
        )}
        {(recipientSteps ?? []).map((step) => {
          const checked = checkedByStep[step.index] ?? new Set();
          return (
            <div
              key={`recip-${step.index}`}
              className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-white/10 dark:bg-white/[0.03]"
            >
              <div className="text-sm font-bold text-zinc-800 dark:text-zinc-100">
                {step.channel === "email" ? "Email recipients" : "Text recipients"}
              </div>
              <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                {step.configSummary}
                {step.templateName ? ` · ${step.templateName}` : ""}
              </div>
              {step.candidates.length === 0 ? (
                <div className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                  No contacts matched this step&apos;s recipient setting.
                </div>
              ) : (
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
                          onChange={() => toggleRecipient(step.index, c.clientId, c.canSend)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold text-zinc-800 dark:text-zinc-100">{c.name}</span>
                          <span className="block text-xs text-zinc-500 dark:text-zinc-400">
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
              )}
            </div>
          );
        })}
        {(prompts ?? []).map((p) => {
          const choice = choices[p.index] ?? { send: true, body: p.body };
          const noRecipient = p.recipients.length === 0;
          return (
            <div
              key={p.index}
              className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-white/10 dark:bg-white/[0.03]"
            >
              <label className="flex cursor-pointer items-center gap-2 text-sm font-bold text-zinc-800 dark:text-zinc-100">
                <input
                  type="checkbox"
                  checked={choice.send && !noRecipient}
                  disabled={noRecipient || pending}
                  onChange={(ev) => setChoices((s) => ({ ...s, [p.index]: { ...choice, send: ev.target.checked } }))}
                  className="size-4 accent-brand-light"
                />
                Send this text
              </label>
              <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                {p.label}
                {p.template ? ` · ${p.template}` : ""}
              </div>
              {noRecipient ? (
                <div className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                  No phone number on file — nothing will be texted.
                </div>
              ) : (
                <>
                  <div className="mt-0.5 text-[11px] text-zinc-400 dark:text-zinc-500">
                    {p.recipients.map((r) => (r.name ? `${r.name} (${r.phone})` : r.phone)).join(", ")}
                  </div>
                  <textarea
                    rows={5}
                    value={choice.body}
                    disabled={!choice.send || pending}
                    onChange={(ev) => setChoices((s) => ({ ...s, [p.index]: { ...choice, body: ev.target.value } }))}
                    className="input mt-2 w-full text-sm disabled:opacity-50"
                  />
                </>
              )}
            </div>
          );
        })}
        {error && (
          <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-center text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
            {error}
          </div>
        )}
        <div className="mt-5 flex justify-center gap-3">
          <button
            type="button"
            disabled={pending}
            onClick={close}
            className="rounded-lg bg-red-500 px-6 py-2 text-sm font-bold text-white shadow transition-all hover:brightness-110 disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={pending || loadingPreview}
            onClick={() => run(confirm)}
            className="rounded-lg bg-emerald-500 px-7 py-2 text-sm font-bold text-white shadow transition-all hover:brightness-110 disabled:opacity-60"
          >
            {pending ? "Starting…" : "OK"}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  const phase3Dialog =
    confirm && variant === "header" ? (
      <HelperSendConfirmDialog
        title={confirm.button_text || confirm.title}
        loading={loadingPreview}
        pending={pending}
        error={error}
        recipientSteps={recipientSteps ?? []}
        staffSteps={staffSteps ?? []}
        emailPreviews={emailPreviews ?? []}
        prompts={prompts ?? []}
        choices={choices}
        checkedByStep={checkedByStep}
        hasDirectSends={helperHasAnySend(confirm)}
        sideEffectText={[
          sideEffectSummary(confirm.actions, {
            ...lookups,
            statuses: lookups.statuses ?? statusNamesById,
          }),
          (confirm.webhook_url ?? "").trim() ? "It also triggers this helper's webhook." : null,
        ]
          .filter(Boolean)
          .join(" ") || null}
        onClose={() => !pending && close()}
        onConfirm={() => run(confirm)}
        onToggleRecipient={toggleRecipient}
        onChoice={(index, next) => setChoices((s) => ({ ...s, [index]: next }))}
      />
    ) : null;

  const statusConfirmDialog =
    statusConfirm && variant === "header" && typeof document !== "undefined"
      ? createPortal(
          <div
            className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
            onClick={() => !pending && setStatusConfirm(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="status-confirm-title"
              className="w-full max-w-md rounded-t-2xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-white/10 dark:bg-zinc-900 sm:rounded-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 id="status-confirm-title" className="text-lg font-extrabold text-zinc-900 dark:text-white">
                Change status to {statusConfirm.name}?
              </h3>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">
                This status runs automations, which can email, text or notify the client:
              </p>
              <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-zinc-700 dark:text-zinc-200">
                {(statusAutomations[statusConfirm.id] ?? []).map((name, i) => (
                  <li key={i}>{name}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">There is no Undo for this change.</p>
              {error && (
                <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
                  {error}
                </div>
              )}
              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setStatusConfirm(null)}
                  className="rounded-lg px-4 py-2 text-sm font-semibold text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/10"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => runDirectStatus(statusConfirm, false)}
                  className="btn-primary rounded-lg px-5 py-2 text-sm shadow-md shadow-brand/30 disabled:opacity-60"
                >
                  {pending ? "Changing…" : "Change status"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  function renderHelperRow(h: Helper & { disabledReason?: string | null }, group: HelperGroupId) {
    const reason = h.disabledReason ?? helperDisabledReason(h, visCtx);
    const disabled = !!reason;
    const targetId = targetStatusId(h.actions);
    const targetStatus = targetId ? statuses.find((s) => s.id === targetId) : null;
    const showDot = group === "change_status" || group === "change_status_and_send";
    const right =
      reason ??
      (group === "change_status_and_send" && targetStatus ? targetStatus.name : null) ??
      (group === "send_to_client" || group === "send_to_crew" ? channelsHint(h.actions) : null);

    return (
      <button
        key={h.id}
        type="button"
        role="menuitem"
        disabled={disabled || pending}
        id={assignHelperAnchors ? `helper-${h.id}` : undefined}
        onClick={() => !disabled && open(h)}
        className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${
          disabled
            ? "cursor-not-allowed text-zinc-400 dark:text-zinc-600"
            : "font-medium text-zinc-800 hover:bg-brand/5 dark:text-zinc-100 dark:hover:bg-white/[0.06]"
        }`}
      >
        {showDot ? (
          <span
            className={`size-2.5 shrink-0 rounded-full ${statusGroupDotClass(
              statusGroupKind(targetStatus ?? null),
            )}`}
            aria-hidden
          />
        ) : (
          <FontAwesomeIcon
            icon={helperIcon(h)}
            className={`size-3.5 shrink-0 ${disabled ? "opacity-40" : "opacity-70"}`}
          />
        )}
        <span className="min-w-0 flex-1 truncate">{h.button_text || h.title}</span>
        {right && (
          <span className={`shrink-0 text-[11px] ${disabled ? "italic text-zinc-400" : "text-zinc-400"}`}>
            {right}
          </span>
        )}
      </button>
    );
  }

  const menuPortal =
    menuOpen && menuBox && typeof document !== "undefined"
      ? createPortal(
          <div
            id="xos-actions-menu-portal"
            role="menu"
            style={{
              position: "fixed",
              top: menuBox.top,
              bottom: menuBox.bottom,
              left: menuBox.left,
              width: menuBox.width,
              zIndex: 70,
            }}
            className="max-h-[min(70vh,32rem)] overflow-y-auto rounded-xl border border-zinc-200 bg-white py-1 shadow-xl dark:border-white/10 dark:bg-zinc-900"
          >
            {/* Change status: helpers + direct status picks */}
            {(grouped.some((g) => g.group === "change_status") || directStatuses.length > 0) && (
              <div className="border-b border-zinc-100 py-1 dark:border-white/[0.06]">
                <div className="flex items-baseline justify-between gap-2 px-3 py-1">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">Change status</span>
                  <span className="text-[10px] text-zinc-400">Nothing is sent</span>
                </div>
                {(grouped.find((g) => g.group === "change_status")?.helpers ?? []).map((h) =>
                  renderHelperRow({ ...h, disabledReason: helperDisabledReason(h, visCtx) }, "change_status"),
                )}
                {directStatuses.map((s) => {
                  const isCurrent = s.id === statusId;
                  const runsAutomations = (statusAutomations[s.id] ?? []).length > 0;
                  return (
                    <button
                      key={`status-${s.id}`}
                      type="button"
                      role="menuitem"
                      disabled={isCurrent || pending}
                      onClick={() => pickDirectStatus(s)}
                      className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${
                        isCurrent
                          ? "cursor-not-allowed text-zinc-400 dark:text-zinc-600"
                          : "font-medium text-zinc-800 hover:bg-brand/5 dark:text-zinc-100 dark:hover:bg-white/[0.06]"
                      }`}
                    >
                      <span
                        className={`size-2.5 shrink-0 rounded-full ${statusGroupDotClass(statusGroupKind(s))}`}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate">{s.name}</span>
                      {isCurrent ? (
                        <span className="shrink-0 text-[11px] italic text-zinc-400">Current status</span>
                      ) : runsAutomations ? (
                        <span className="shrink-0 text-[11px] text-amber-600 dark:text-amber-400">Runs automations</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}

            {grouped
              .filter((g) => g.group !== "change_status")
              .map((g) => (
                <div key={g.group} className="border-b border-zinc-100 py-1 dark:border-white/[0.06]">
                  <div className="flex items-baseline justify-between gap-2 px-3 py-1">
                    <span className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">{g.label}</span>
                    <span className="text-[10px] text-zinc-400">{g.hint}</span>
                  </div>
                  {g.helpers.map((h) =>
                    renderHelperRow({ ...h, disabledReason: helperDisabledReason(h, visCtx) }, g.group),
                  )}
                  {g.group === "send_to_client" && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={copyProposal}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-zinc-800 hover:bg-brand/5 dark:text-zinc-100 dark:hover:bg-white/[0.06]"
                    >
                      <FontAwesomeIcon icon={faCopy} className="size-3.5 shrink-0 opacity-70" />
                      <span className="min-w-0 flex-1 truncate">
                        {copiedLink ? "Copied proposal link" : "Copy proposal link"}
                      </span>
                    </button>
                  )}
                </div>
              ))}

            {/* Copy proposal when no client-send helpers exist */}
            {grouped.every((g) => g.group !== "send_to_client") && (
              <div className="border-b border-zinc-100 py-1 dark:border-white/[0.06]">
                <div className="flex items-baseline justify-between gap-2 px-3 py-1">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">Send to client</span>
                  <span className="text-[10px] text-zinc-400">Asks you to confirm</span>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={copyProposal}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-zinc-800 hover:bg-brand/5 dark:text-zinc-100 dark:hover:bg-white/[0.06]"
                >
                  <FontAwesomeIcon icon={faCopy} className="size-3.5 shrink-0 opacity-70" />
                  <span className="min-w-0 flex-1 truncate">
                    {copiedLink ? "Copied proposal link" : "Copy proposal link"}
                  </span>
                </button>
              </div>
            )}

            <div className="border-t border-zinc-200 pt-1 dark:border-white/10">
              <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wide text-zinc-400">Event</div>
              {onToggleComms && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    void onToggleComms();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-zinc-800 hover:bg-brand/5 dark:text-zinc-100 dark:hover:bg-white/[0.06]"
                >
                  <FontAwesomeIcon
                    icon={commsPaused ? faPlay : faPause}
                    className="size-3.5 shrink-0 opacity-70"
                  />
                  <span>{commsPaused ? "Resume auto messages" : "Pause auto messages"}</span>
                </button>
              )}
              {eventMenu}
            </div>
          </div>,
          document.body,
        )
      : null;

  const toastPortal =
    (toast || done) && typeof document !== "undefined"
      ? createPortal(
          <div
            className={`fixed z-[75] w-[min(100vw-2rem,22rem)] rounded-lg border px-3 py-2 text-sm font-semibold shadow-lg ${
              menuPlacement === "up" ? "bottom-24 right-3" : "top-20 right-3"
            } ${
              done
                ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
                : "border-zinc-200 bg-white text-zinc-800 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
            }`}
          >
            {done ? (
              <>✓ &ldquo;{done}&rdquo; started — its actions are running.</>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span>{toast}</span>
                {undo && (
                  <button
                    type="button"
                    onClick={undoStatus}
                    className="shrink-0 text-xs font-bold uppercase tracking-wide text-brand hover:underline"
                  >
                    Undo
                  </button>
                )}
              </div>
            )}
          </div>,
          document.body,
        )
      : null;

  if (variant === "header") {
    return (
      <div className="relative flex w-full flex-wrap items-center justify-end gap-2" ref={menuRef}>
        {primary && (
          <button
            type="button"
            id={assignHelperAnchors ? `helper-${primary.id}` : undefined}
            onClick={() => open(primary)}
            disabled={!!helperDisabledReason(primary, visCtx) || pending}
            className="btn-primary inline-flex min-w-0 flex-1 items-center justify-center gap-2 px-4 py-2 text-sm shadow-md shadow-brand/30 disabled:opacity-50 sm:flex-none"
          >
            <FontAwesomeIcon icon={faPaperPlane} className="size-3.5" />
            <span className="max-w-[14rem] truncate">{primary.button_text || primary.title}</span>
          </button>
        )}
        <button
          type="button"
          ref={menuBtnRef}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          onClick={() => setMenuOpen((o) => !o)}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-semibold text-zinc-800 shadow-sm hover:bg-zinc-50 dark:border-white/15 dark:bg-white/[0.04] dark:text-zinc-100 dark:hover:bg-white/[0.08] ${
            primary ? "" : "flex-1 sm:flex-none"
          }`}
        >
          Actions
          <FontAwesomeIcon icon={faChevronDown} className="size-3 opacity-70" />
        </button>

        {menuPortal}
        {toastPortal}
        {phase3Dialog}
        {statusConfirmDialog}
        {error && !confirm && !statusConfirm && (
          <div className="absolute right-0 top-full z-30 mt-2 w-full min-w-[16rem] rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
            {error}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mb-6 card p-3">
      <div className="mb-2 text-xs font-bold uppercase tracking-wide text-zinc-600 dark:text-zinc-400">
        Booking Helpers
      </div>
      <div className="flex flex-wrap gap-2">
        {visible.map((h) => (
          <button
            key={h.id}
            id={assignHelperAnchors ? `helper-${h.id}` : undefined}
            type="button"
            onClick={() => open(h)}
            className="rounded px-3 py-1.5 shadow-sm transition-transform hover:scale-105"
            style={{
              backgroundColor: h.button_bg,
              color: h.button_fg,
              fontSize: `${h.button_font_size ?? 14}px`,
              fontWeight: h.button_font_weight ?? 700,
            }}
          >
            {h.button_text}
          </button>
        ))}
      </div>

      {done && (
        <div className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          ✓ &ldquo;{done}&rdquo; started — its actions are running.
        </div>
      )}

      {classicDialog}
    </div>
  );
}
