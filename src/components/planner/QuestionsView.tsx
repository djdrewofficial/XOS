"use client";

import { useMemo, useState, useTransition } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faArrowLeft, faArrowRight, faCheckCircle } from "@fortawesome/free-solid-svg-icons";
import type { PlanningQuestion, PlanningSection, PlannerRole, QuestionOption } from "@/lib/planning";
import {
  flattenQuestions,
  groupByChapter,
  sectionQuestionStats,
  type FlatQuestion,
} from "@/components/planner/plannerModel";
import { saveAnswer } from "@/app/portal/plan/[eventId]/actions";
import FieldHistory from "@/components/planner/FieldHistory";

const optLabel = (o: QuestionOption): string => (typeof o === "string" ? o : o.label);
const optImage = (o: QuestionOption): string | null => (typeof o === "string" ? null : o.image ?? null);

function qVisible(q: PlanningQuestion, answers: Record<string, string>): boolean {
  if (!q.condition_question_id) return true;
  const ctrl = answers[q.condition_question_id];
  if (ctrl == null) return true;
  if (q.condition_values.length === 0) return ctrl.trim() !== "";
  const parts = ctrl.split("|");
  return q.condition_values.some((v) => parts.includes(v) || ctrl === v);
}

export default function QuestionsView({
  eventId,
  sections,
  role,
  mode,
  onModeChange,
  initialSectionId = null,
  renderSectionDetail,
}: {
  eventId: string;
  sections: PlanningSection[];
  role: PlannerRole;
  mode: "guided" | "all";
  onModeChange: (m: "guided" | "all") => void;
  initialSectionId?: string | null;
  renderSectionDetail: (section: PlanningSection) => React.ReactNode;
}) {
  const flat = useMemo(() => flattenQuestions(sections), [sections]);
  const chapters = useMemo(
    () =>
      groupByChapter(sections, (s) => s.questions_enabled && s.questions.length > 0 && s.module !== "photobooth"),
    [sections],
  );

  const total = flat.length;
  const answered = flat.filter((f) => (f.question.answer ?? "").trim() !== "").length;
  const left = Math.max(0, total - answered);
  const pctDone = total === 0 ? 0 : Math.round((answered / total) * 100);

  const [filter, setFilter] = useState<"all" | "left" | "done">("all");
  const [chapterKey, setChapterKey] = useState<string | null>(null);
  const [guidedIndex, setGuidedIndex] = useState(0);

  const initialChapterKey = initialSectionId
    ? (chapters.find((c) => c.sections.some((s) => s.id === initialSectionId))?.key ?? null)
    : null;
  const resolvedChapterKey =
    (chapterKey && chapters.some((c) => c.key === chapterKey) ? chapterKey : null) ??
    initialChapterKey ??
    chapters[0]?.key ??
    null;

  const unanswered = flat.filter((f) => !(f.question.answer ?? "").trim());
  const guidedItems = unanswered.length > 0 ? unanswered : flat;
  const resolvedGuidedIndex =
    guidedItems.length === 0 ? 0 : Math.min(guidedIndex, guidedItems.length - 1);

  const selectedChapter = chapters.find((c) => c.key === resolvedChapterKey) ?? chapters[0] ?? null;
  const selectedSection =
    selectedChapter?.sections.find((s) => s.id === initialSectionId) ??
    selectedChapter?.sections[0] ??
    null;

  const guidedFocus = guidedItems[resolvedGuidedIndex] ?? null;
  const guidedChapterKey =
    mode === "guided" && guidedFocus
      ? (chapters.find((c) => c.sections.some((s) => s.id === guidedFocus.section.id))?.key ?? null)
      : null;
  const highlightChapterKey = guidedChapterKey ?? resolvedChapterKey;
  const headerMoment =
    mode === "guided" && guidedFocus
      ? guidedFocus.section
      : selectedSection;
  const headerEyebrow = headerMoment
    ? [
        headerMoment.title,
        headerMoment.time_label,
      ]
        .filter(Boolean)
        .join(" · ")
    : selectedChapter?.title || "Planning";

  const filteredChapters = chapters
    .map((c) => {
      const stats = c.sections.reduce(
        (acc, s) => {
          const st = sectionQuestionStats(s);
          return { total: acc.total + st.total, answered: acc.answered + st.answered, left: acc.left + st.left };
        },
        { total: 0, answered: 0, left: 0 },
      );
      return { ...c, stats };
    })
    .filter((c) => {
      if (filter === "left") return c.stats.left > 0;
      if (filter === "done") return c.stats.total > 0 && c.stats.left === 0;
      return c.stats.total > 0;
    });

  return (
    <div>
      <div className="xpl-topbar">
        <div>
          <p className="xpl-eyebrow">{headerEyebrow}</p>
          <h1 className="xpl-page-title">Planning Questions</h1>
        </div>
        <div className="xpl-mode-toggle">
          <button type="button" className={mode === "guided" ? "is-on" : ""} onClick={() => onModeChange("guided")}>
            Guided Focus
          </button>
          <button type="button" className={mode === "all" ? "is-on" : ""} onClick={() => onModeChange("all")}>
            All Questions
          </button>
        </div>
      </div>

      <div className="xpl-split is-questions">
        <aside className="xpl-card xpl-card-pad">
          <p className="text-sm font-bold text-[var(--xpl-ink)]">
            {answered} of {total}
          </p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--xpl-sunken)]">
            <div className="h-full rounded-full bg-[var(--xpl-red)]" style={{ width: `${pctDone}%` }} />
          </div>
          <p className="mt-1 text-xs font-semibold text-[var(--xpl-ink-3)]">{pctDone}% complete</p>

          <div className="mt-4 flex flex-wrap gap-1">
            {(
              [
                ["all", `All (${total})`],
                ["left", `Left (${left})`],
                ["done", `Done (${answered})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilter(id)}
                className={`rounded-full px-3 py-1.5 text-[11px] font-bold ${
                  filter === id ? "bg-[var(--xpl-purple)] text-white" : "bg-[var(--xpl-sunken)] text-[var(--xpl-ink-2)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mt-4 space-y-2">
            {filteredChapters.map((c) => {
              const done = c.stats.left === 0 && c.stats.total > 0;
              return (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => {
                    setChapterKey(c.key);
                    onModeChange("all");
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-[14px] border px-3 py-2.5 text-left ${
                    highlightChapterKey === c.key
                      ? "border-[var(--xpl-purple-deep)] bg-[var(--xpl-surface-2)]"
                      : "border-[var(--xpl-line)] bg-white"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--xpl-red)]">
                      {String(c.index).padStart(2, "0")}
                    </div>
                    <div className="truncate text-sm font-bold text-[var(--xpl-ink)]">{c.title}</div>
                    <div className="text-[11px] text-[var(--xpl-ink-3)]">
                      {c.stats.answered} of {c.stats.total} answered
                    </div>
                  </div>
                  {done ? (
                    <span className="xpl-pill-done">✓</span>
                  ) : c.stats.left > 0 ? (
                    <span className="xpl-pill-red">{c.stats.left} left</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </aside>

        <main>
          {mode === "guided" ? (
            <GuidedQuestions
              eventId={eventId}
              items={guidedItems}
              unansweredOnly={unanswered.length > 0}
              index={resolvedGuidedIndex}
              setIndex={setGuidedIndex}
              role={role}
            />
          ) : selectedSection ? (
            renderSectionDetail(selectedSection)
          ) : (
            <div className="xpl-card xpl-card-pad text-sm text-[var(--xpl-ink-3)]">No questions in this chapter yet.</div>
          )}
        </main>
      </div>
    </div>
  );
}

function GuidedQuestions({
  eventId,
  items,
  unansweredOnly,
  index,
  setIndex,
  role,
}: {
  eventId: string;
  items: FlatQuestion[];
  unansweredOnly: boolean;
  index: number;
  setIndex: (n: number) => void;
  role: PlannerRole;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const answerMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const it of items) m[it.question.id] = answers[it.question.id] ?? it.question.answer ?? "";
    return m;
  }, [items, answers]);

  if (items.length === 0) {
    return (
      <div className="xpl-card xpl-card-pad text-center">
        <h2 className="xpl-serif text-2xl">You&apos;re all caught up</h2>
        <p className="mt-2 text-sm text-[var(--xpl-ink-3)]">Every planning question has an answer.</p>
      </div>
    );
  }

  const i = Math.min(index, items.length - 1);
  const current = items[i];
  const prev = i > 0 ? items[i - 1] : null;
  const visibleIndex = (() => {
    for (let idx = i; idx < items.length; idx++) {
      if (qVisible(items[idx].question, answerMap)) return idx;
    }
    return i;
  })();
  const active = items[visibleIndex] ?? current;
  const activeQ = active.question;

  return (
    <div>
      {prev && (answerMap[prev.question.id] ?? "").trim() && (
        <div className="xpl-card mb-4 flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wide text-[var(--xpl-ink-3)]">
              {String(visibleIndex).padStart(2, "0")} {prev.question.prompt}
            </p>
            <p className="truncate text-sm text-[var(--xpl-ink-2)]">{answerMap[prev.question.id]}</p>
          </div>
          <button type="button" className="xpl-btn-soft shrink-0" onClick={() => setIndex(visibleIndex - 1)}>
            Edit answer
          </button>
        </div>
      )}

      <div className="xpl-card xpl-card-pad">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12px] font-bold uppercase tracking-wide text-[var(--xpl-red)]">
            {String(visibleIndex + 1).padStart(2, "0")} of {String(items.length).padStart(2, "0")}
            {active.group ? ` · ${active.group}` : ""}
          </p>
          {active.section.guest_enabled && role !== "guest" && (
            <span className="rounded-full bg-[var(--xpl-surface-2)] px-3 py-1 text-[11px] font-bold text-[var(--xpl-purple)]">
              Open to guests
            </span>
          )}
        </div>
        <h2 className="xpl-serif text-[28px] leading-tight">{activeQ.prompt}</h2>
        {activeQ.help_text && <p className="mt-2 text-sm text-[var(--xpl-ink-2)]">{activeQ.help_text}</p>}

        <div className="mt-5">
          <QuestionEditor
            eventId={eventId}
            question={activeQ}
            value={answerMap[activeQ.id] ?? ""}
            onChange={(v) => setAnswers((a) => ({ ...a, [activeQ.id]: v }))}
          />
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--xpl-line)] pt-4">
          <p className="text-xs font-semibold text-[var(--xpl-ink-3)]">
            <span className="mr-1 inline-block h-2 w-2 rounded-full bg-[var(--xpl-success)]" />
            Draft saved automatically
          </p>
          <div className="flex gap-2">
            <button type="button" className="xpl-btn-soft" disabled={visibleIndex === 0} onClick={() => setIndex(visibleIndex - 1)}>
              <FontAwesomeIcon icon={faArrowLeft} className="mr-2" />
              Back
            </button>
            <button
              type="button"
              className="xpl-btn-red"
              onClick={() => {
                if (visibleIndex < items.length - 1) setIndex(visibleIndex + 1);
              }}
            >
              {visibleIndex >= items.length - 1 ? (unansweredOnly ? "Done" : "Finish") : "Save & continue"}{" "}
              <FontAwesomeIcon icon={faArrowRight} className="ml-1" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function QuestionEditor({
  eventId,
  question,
  value,
  onChange,
}: {
  eventId: string;
  question: PlanningQuestion;
  value: string;
  onChange: (v: string) => void;
}) {
  const [pending, start] = useTransition();
  const answered = value.trim() !== "";

  function persist(v: string) {
    if (v !== (question.answer ?? "")) start(() => saveAnswer(eventId, question.id, v));
  }
  function pick(v: string) {
    onChange(v);
    persist(v);
  }

  const pill = (active: boolean) =>
    `rounded-xl border px-4 py-2 text-sm font-semibold transition ${
      active
        ? "border-[var(--xpl-purple)] bg-[var(--xpl-purple)] text-white"
        : "border-[var(--xpl-line)] text-[var(--xpl-ink-2)] hover:border-[var(--xpl-purple)]"
    }`;

  return (
    <div>
      <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wide">
        <FontAwesomeIcon icon={faCheckCircle} className={answered ? "text-[var(--xpl-success)]" : "text-[var(--xpl-ink-3)]"} />
        {answered ? "Answered" : "Your answer"}
      </div>
      {question.answer_type === "long" ? (
        <textarea
          className="input min-h-[120px] w-full border-[var(--xpl-red)]!"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => persist(value)}
        />
      ) : question.answer_type === "select" ? (
        <div className="flex flex-wrap gap-2">
          {question.options.map((o) => {
            const l = optLabel(o);
            return (
              <button key={l} type="button" className={pill(value === l)} onClick={() => pick(l)}>
                {l}
              </button>
            );
          })}
        </div>
      ) : question.answer_type === "image_select" ? (
        <div className="flex flex-wrap gap-3">
          {question.options.map((o) => {
            const l = optLabel(o);
            const img = optImage(o);
            const active = value === l;
            return (
              <button
                key={l}
                type="button"
                onClick={() => pick(l)}
                className={`w-28 overflow-hidden rounded-xl border-2 text-left ${
                  active ? "border-[var(--xpl-purple)]" : "border-[var(--xpl-line)]"
                }`}
              >
                {img ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={img} alt={l} className="h-28 w-full object-cover" />
                ) : (
                  <div className="flex h-28 items-center justify-center bg-[var(--xpl-sunken)] text-[var(--xpl-ink-3)]">Img</div>
                )}
                <p className="truncate px-2 py-1.5 text-xs font-medium">{l}</p>
              </button>
            );
          })}
        </div>
      ) : question.answer_type === "yesno" ? (
        <div className="flex gap-2">
          {["Yes", "No"].map((o) => (
            <button key={o} type="button" className={pill(value === o)} onClick={() => pick(o)}>
              {o}
            </button>
          ))}
        </div>
      ) : question.answer_type === "scale" ? (
        <div className="flex flex-wrap gap-1.5">
          {Array.from({ length: 10 }, (_, n) => String(n + 1)).map((n) => (
            <button key={n} type="button" className={`h-9 w-9 ${pill(value === n)}`} onClick={() => pick(n)}>
              {n}
            </button>
          ))}
        </div>
      ) : question.answer_type === "multiselect" ? (
        <div className="flex flex-wrap gap-2">
          {question.options.map((o) => {
            const l = optLabel(o);
            const selected = new Set(value ? value.split("|").filter(Boolean) : []);
            return (
              <button
                key={l}
                type="button"
                className={pill(selected.has(l))}
                onClick={() => {
                  const next = new Set(selected);
                  if (next.has(l)) next.delete(l);
                  else next.add(l);
                  pick(Array.from(next).join("|"));
                }}
              >
                {l}
              </button>
            );
          })}
        </div>
      ) : (
        <input
          className="input w-full"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => persist(value)}
        />
      )}
      {pending && <span className="mt-1 block text-xs text-[var(--xpl-ink-3)]">Saving…</span>}
      <FieldHistory questionId={question.id} />
    </div>
  );
}
