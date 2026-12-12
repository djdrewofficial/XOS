"use client";

import { useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faPhone, faCommentSms, faEnvelope } from "@fortawesome/free-solid-svg-icons";
import { startConversation, sendInboxReply } from "@/app/(app)/inbox/actions";
import { displayPhone } from "@/lib/phone";
import { CONFIRM_ARM_MS } from "@/lib/sendConfirm";

type Channel = "sms" | "email";

/**
 * Call / Text / Email for a client card on the v2 Client tab.
 * Call uses tel:. Text (and Email, when an XOS thread exists) open the in-app
 * composer and never send without an explicit confirm step; Email with no
 * thread falls back to mailto:.
 */
export default function ClientContactActions({
  eventId,
  clientId,
  firstName,
  phone,
  email,
  conversationId,
}: {
  eventId: string;
  clientId: string;
  firstName: string;
  phone: string | null;
  email: string | null;
  /** Existing HL thread when one is already matched to this client. */
  conversationId?: string | null;
}) {
  const [open, setOpen] = useState<Channel | null>(null);
  const [draft, setDraft] = useState("");
  const [subject, setSubject] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const armedAtRef = useRef(0);
  const sendingRef = useRef(false);

  const telHref = phone ? `tel:${phone.replace(/[^\d+]/g, "")}` : null;
  const phoneLabel = phone ? displayPhone(phone) : "";

  function close() {
    setOpen(null);
    setDraft("");
    setSubject("");
    setConfirming(false);
    setError(null);
  }

  function requestSend() {
    if (!draft.trim()) {
      setError("Write a message first.");
      return;
    }
    if (open === "email" && !email) {
      setError("This client has no email on file.");
      return;
    }
    if (open === "sms" && !phone) {
      setError("This client has no phone on file.");
      return;
    }
    if (open === "email" && !conversationId) {
      setError("There is no email thread with this client in XOS yet.");
      return;
    }
    setError(null);
    armedAtRef.current = Date.now();
    setConfirming(true);
  }

  function doSend() {
    if (!open || sendingRef.current) return;
    if (Date.now() - armedAtRef.current < CONFIRM_ARM_MS) return;
    sendingRef.current = true;
    const channel = open;
    const body = draft.trim();
    startTransition(async () => {
      try {
        if (channel === "sms") {
          if (conversationId) {
            const fd = new FormData();
            fd.set("body", body);
            fd.set("channel", "SMS");
            await sendInboxReply(conversationId, fd);
          } else {
            const fd = new FormData();
            fd.set("body", body);
            fd.set("phone", phone ?? "");
            fd.set("client_id", clientId);
            fd.set("label", firstName);
            fd.set("origin", eventId);
            await startConversation(fd);
          }
        } else {
          if (!conversationId) throw new Error("No email thread yet.");
          const fd = new FormData();
          fd.set("body", body);
          fd.set("channel", "Email");
          if (subject.trim()) fd.set("subject", subject.trim());
          await sendInboxReply(conversationId, fd);
        }
        close();
      } catch (err) {
        setConfirming(false);
        setError(err instanceof Error ? err.message : "Couldn't send. Try again.");
      } finally {
        sendingRef.current = false;
      }
    });
  }

  const dialog =
    open && typeof document !== "undefined"
      ? createPortal(
          <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-3 sm:items-center" role="dialog" aria-modal="true">
            <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-xl dark:bg-[#14101f]">
              <div className="border-b border-zinc-200 px-4 py-3 dark:border-white/10">
                <h2 className="text-sm font-bold text-zinc-900 dark:text-white">
                  {confirming
                    ? open === "sms"
                      ? `Send this text to ${firstName}?`
                      : `Send this email to ${firstName}?`
                    : open === "sms"
                      ? `Text ${firstName}`
                      : `Email ${firstName}`}
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500">
                  {open === "sms" ? phoneLabel || "No phone" : email || "No email"}
                  {confirming ? " Nothing sends until you confirm." : " Review the message, then confirm to send."}
                </p>
              </div>
              <div className="space-y-3 px-4 py-3">
                {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</p>}
                {!confirming && open === "email" && (
                  <label className="block">
                    <span className="label-xs">Subject</span>
                    <input
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      className="input mt-1 w-full py-2 text-sm"
                      placeholder="Subject…"
                    />
                  </label>
                )}
                {!confirming ? (
                  <label className="block">
                    <span className="label-xs">Message</span>
                    <textarea
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      rows={4}
                      className="input mt-1 w-full resize-y text-sm"
                      placeholder={open === "sms" ? `Text ${firstName}…` : `Email ${firstName}…`}
                    />
                  </label>
                ) : (
                  <div className="rounded-lg bg-zinc-50 p-3 text-sm text-zinc-800 dark:bg-white/[0.05] dark:text-zinc-100">
                    {open === "email" && subject.trim() && (
                      <p className="mb-2 text-xs font-semibold text-zinc-500">Subject: {subject.trim()}</p>
                    )}
                    <p className="whitespace-pre-wrap">{draft}</p>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-200 px-4 py-3 dark:border-white/10">
                <button type="button" onClick={confirming ? () => setConfirming(false) : close} className="btn-ghost min-h-11 px-4 text-sm" disabled={pending}>
                  {confirming ? "Back" : "Cancel"}
                </button>
                {!confirming ? (
                  <button type="button" onClick={requestSend} className="btn-primary min-h-11 px-4 text-sm">
                    Review &amp; send
                  </button>
                ) : (
                  <button type="button" onClick={doSend} className="btn-primary min-h-11 px-4 text-sm" disabled={pending}>
                    {pending ? "Sending…" : "Confirm send"}
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <div className="mt-3 flex flex-wrap gap-2">
        {telHref && (
          <a href={telHref} className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-3 text-sm">
            <FontAwesomeIcon icon={faPhone} className="size-3.5" /> Call
          </a>
        )}
        {phone && (
          <button
            type="button"
            onClick={() => {
              setOpen("sms");
              setConfirming(false);
              setError(null);
            }}
            className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-3 text-sm"
          >
            <FontAwesomeIcon icon={faCommentSms} className="size-3.5" /> Text
          </button>
        )}
        {email && !conversationId && (
          <a
            href={`mailto:${email}`}
            className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-3 text-sm"
            title="No email thread in XOS yet. Opens your mail app."
          >
            <FontAwesomeIcon icon={faEnvelope} className="size-3.5" /> Email
          </a>
        )}
        {email && conversationId && (
          <button
            type="button"
            onClick={() => {
              setOpen("email");
              setConfirming(false);
              setError(null);
            }}
            className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-3 text-sm"
          >
            <FontAwesomeIcon icon={faEnvelope} className="size-3.5" /> Email
          </button>
        )}
      </div>
      {dialog}
    </>
  );
}
