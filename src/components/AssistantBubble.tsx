"use client";

import { useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faRobot, faXmark, faPaperPlane } from "@fortawesome/free-solid-svg-icons";

type Msg = { role: "user" | "assistant"; content: string };

const GREETING: Msg = {
  role: "assistant",
  content: "Hi! I'm your XOS assistant. Ask me anything about the system or how we do things. (I'm in training — the more you add to the Knowledge Base, the sharper I get.)",
};

/** XOS Assistant chat. Lives in the top bar as an icon; panel drops below when open. */
export default function AssistantBubble() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([GREETING]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    setError(null);
    const next = [...messages, { role: "user" as const, content: text }];
    setMessages(next);
    setInput("");
    setBusy(true);
    try {
      const res = await fetch("/api/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next.filter((m) => m !== GREETING) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      setMessages((m) => [...m, { role: "assistant", content: data.reply || "(no response)" }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Assistant error.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={rootRef} className="relative print:hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? "Close assistant" : "Open assistant"}
        aria-expanded={open}
        className={`group relative flex size-9 items-center justify-center rounded-lg transition-all ${
          open
            ? "bg-gradient-to-r from-brand to-brand-light text-white shadow-lg shadow-brand/40"
            : "text-zinc-500 hover:bg-black/[0.05] hover:text-brand dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-brand-lighter"
        }`}
      >
        <FontAwesomeIcon icon={open ? faXmark : faRobot} className="text-[15px]" />
        {!open && (
          <span className="pointer-events-none absolute top-full mt-2 hidden whitespace-nowrap rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-semibold text-white shadow-lg group-hover:block dark:bg-white dark:text-zinc-900">
            Assistant
            <span className="absolute -top-1 left-1/2 size-2 -translate-x-1/2 rotate-45 bg-zinc-900 dark:bg-white" />
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-[60] mt-2 flex h-[32rem] max-h-[min(78vh,calc(100dvh-5rem))] w-[22rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-white/[0.08] dark:bg-zinc-950">
          <div className="flex items-center justify-between bg-gradient-to-r from-brand to-brand-light px-4 py-3 text-white">
            <span className="flex items-center gap-2 font-semibold">
              <FontAwesomeIcon icon={faRobot} /> XOS Assistant
              <span className="rounded bg-white/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide">beta</span>
            </span>
            <button type="button" onClick={() => setOpen(false)} className="rounded p-1 hover:bg-white/20" aria-label="Close">
              <FontAwesomeIcon icon={faXmark} />
            </button>
          </div>

          <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${
                    m.role === "user"
                      ? "bg-brand text-white"
                      : "bg-black/[0.05] text-zinc-800 dark:bg-white/[0.08] dark:text-zinc-100"
                  }`}
                >
                  {m.content}
                </div>
              </div>
            ))}
            {busy && (
              <div className="flex justify-start">
                <div className="rounded-2xl bg-black/[0.05] px-3 py-2 text-sm text-zinc-500 dark:bg-white/[0.08]">Thinking…</div>
              </div>
            )}
            {error && <p className="px-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
          </div>

          <div className="border-t border-zinc-200 p-2 dark:border-white/[0.08]">
            <div className="flex items-end gap-2">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
                rows={1}
                placeholder="Ask the assistant…"
                className="input max-h-28 flex-1 resize-none py-2 text-sm"
              />
              <button
                type="button"
                onClick={send}
                disabled={busy || !input.trim()}
                className="btn-primary px-3 py-2 text-sm disabled:opacity-40"
                aria-label="Send"
              >
                <FontAwesomeIcon icon={faPaperPlane} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
