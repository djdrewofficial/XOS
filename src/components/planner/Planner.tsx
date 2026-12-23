"use client";

import { Fragment, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faHeart as faHeartSolid,
  faTrash,
  faCheckCircle,
  faNoteSticky,
  faUserGroup,
  faLock,
  faGear,
  faStar as faStarSolid,
  faArrowsUpDown,
  faRotateLeft,
  faClockRotateLeft,
  faChevronDown,
  faChevronUp,
  faClock,
} from "@fortawesome/free-solid-svg-icons";
import { faHeart as faHeartOutline, faStar as faStarOutline } from "@fortawesome/free-regular-svg-icons";
import { faSpotify } from "@fortawesome/free-brands-svg-icons";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type {
  EventPlanning,
  PlanningSection,
  PlanningSong,
  PlanningQuestion,
  PlannerRole,
  Person,
  SectionPermissions,
  QuestionOption,
  EventVendor,
} from "@/lib/planning";
import MusicSearch from "@/components/planner/MusicSearch";
import PeoplePanel from "@/components/planner/PeoplePanel";
import SectionSettings from "@/components/planner/SectionSettings";
import MyEventTab from "@/components/planner/MyEventTab";
import type { EventAccount, SentEmail, SentText } from "@/lib/eventAccount";
import VendorTeamModule from "@/components/planner/VendorTeamModule";
import PhotoBoothModule from "@/components/planner/PhotoBoothModule";
import SpotifyImport from "@/components/planner/SpotifyImport";
import { PreviewButton } from "@/components/planner/previewPlayer";
import PlannerShell from "@/components/planner/PlannerShell";
import OverviewView from "@/components/planner/OverviewView";
import MusicView from "@/components/planner/MusicView";
import QuestionsView from "@/components/planner/QuestionsView";
import {
  findPhotoboothSection,
  findVendorsSection,
  isMusicPlaylistSection,
  isOnTimeline,
  isPlannerView,
  totalSongCount,
  type PlannerView,
} from "@/components/planner/plannerModel";
import {
  saveAnswer,
  addSong,
  removeSong,
  updateSongNote,
  reorderSongs,
  toggleLike,
  toggleMustPlay,
  setSectionGuestAccess,
  setSectionTime,
  reorderSections,
  deleteSection,
  restoreSection,
  addSection,
  addLibrarySection,
  listLibrarySections,
  disablePlaylistSync,
} from "@/app/portal/plan/[eventId]/actions";
import type { LibrarySectionOption } from "@/app/portal/plan/[eventId]/plannerActionTypes";
import { faPlus } from "@fortawesome/free-solid-svg-icons";
import FieldHistory, { FieldHistoryProvider } from "@/components/planner/FieldHistory";
import SectionMomentNotes, { DoNotPlayText } from "@/components/planner/SectionMomentNotes";
import { isDoNotPlaySectionTitle } from "@/lib/planningNotes";

// Client-safe permission check (mirrors planning.permAllows; can't import the
// server-only module's value exports into a client component).
function allows(perms: SectionPermissions, action: string, role: PlannerRole): boolean {
  if (role === "staff") return true;
  const roles = perms?.[action] ?? ["dj", "host"];
  return role === "host" ? roles.includes("host") : false;
}

const optLabel = (o: QuestionOption): string => (typeof o === "string" ? o : o.label);
const optImage = (o: QuestionOption): string | null => (typeof o === "string" ? null : o.image ?? null);

// Client-side mirror of planning.questionVisible (server-only module can't be
// imported here). Show a conditional question only when its controller matches.
function qVisible(q: PlanningQuestion, answers: Record<string, string>): boolean {
  if (!q.condition_question_id) return true;
  const ctrl = answers[q.condition_question_id];
  if (ctrl == null) return true;
  if (q.condition_values.length === 0) return ctrl.trim() !== "";
  const parts = ctrl.split("|");
  return q.condition_values.some((v) => parts.includes(v) || ctrl === v);
}

export default function Planner({
  eventId,
  eventName,
  eventDate,
  coverPhotoUrl,
  venueLabel = null,
  leadDjName = null,
  planning,
  people,
  vendors,
  role,
  account,
  messages,
  paypalClientId,
  staffCanEdit = true,
  demoMode = false,
  initialView = null,
}: {
  eventId: string;
  eventName: string;
  eventDate: string | null;
  coverPhotoUrl: string | null;
  venueLabel?: string | null;
  leadDjName?: string | null;
  planning: EventPlanning;
  people: { hosts: Person[]; guests: Person[] };
  vendors: EventVendor[];
  role: PlannerRole;
  account: EventAccount | null;
  messages: { emails: SentEmail[]; texts: SentText[] };
  paypalClientId: string | null;
  /** Staff with events=view can read notes but not change them. Hosts ignore this. */
  staffCanEdit?: boolean;
  /** Staff-only: event is in Demo Mode with sample planning data. */
  demoMode?: boolean;
  /** Optional starting view (e.g. demo-ui screenshots). */
  initialView?: PlannerView | null;
}) {
  const isGuest = role === "guest";
  const isStaff = role === "staff";
  const canEditCover = isStaff || role === "host";

  const [view, setView] = useState<PlannerView>(() => {
    if (initialView && isPlannerView(initialView)) {
      return isGuest && initialView === "account" ? "questions" : initialView;
    }
    if (typeof window !== "undefined") {
      const tab = new URLSearchParams(window.location.search).get("tab");
      if (isPlannerView(tab)) return isGuest && tab === "account" ? "questions" : tab;
    }
    return isGuest ? "questions" : "overview";
  });
  const [mode, setMode] = useState<"guided" | "all">("guided");
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      const s = new URLSearchParams(window.location.search).get("s");
      if (s && planning.sections.some((x) => x.id === s)) return s;
    }
    return planning.sections.find((s) => s.section_type !== "headline")?.id ?? null;
  });
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [reorderMode, setReorderMode] = useState(false);

  const serverOrderSig = planning.sections.map((s) => `${s.id}:${s.sort_order}`).join(",");
  const [orderState, setOrderState] = useState({ sig: serverOrderSig, sections: planning.sections });
  if (orderState.sig !== serverOrderSig) {
    setOrderState({ sig: serverOrderSig, sections: planning.sections });
  }
  const order = orderState.sections;
  const setOrder = (next: PlanningSection[]) => setOrderState({ sig: serverOrderSig, sections: next });

  const [libraryOptions, setLibraryOptions] = useState<LibrarySectionOption[]>([]);
  useEffect(() => {
    if (isStaff) listLibrarySections(eventId).then(setLibraryOptions).catch(() => {});
  }, [isStaff, eventId]);

  function selectSection(id: string) {
    setSelectedId(id);
    const url = new URL(window.location.href);
    url.searchParams.set("s", id);
    window.history.replaceState(null, "", url.toString());
  }

  function navigate(next: PlannerView, sectionId?: string) {
    setView(next);
    if (sectionId) selectSection(sectionId);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    if (sectionId) url.searchParams.set("s", sectionId);
    window.history.replaceState(null, "", url.toString());
    scrollPlannerTop();
  }

  const router = useRouter();
  useEffect(() => {
    let last = Date.now();
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - last > 20_000) {
        last = Date.now();
        router.refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [router]);

  const sections = order;
  const timelineSections = sections.filter((s) => s.section_type === "headline" || isOnTimeline(s));
  const firstTimeline = timelineSections.find((s) => s.section_type !== "headline") ?? null;
  const picked = sections.find((s) => s.id === selectedId) ?? null;
  const selected =
    picked && picked.section_type !== "headline" ? picked : firstTimeline;
  const settingsSection = planning.sections.find((s) => s.id === settingsId) ?? null;

  const qLeft = Math.max(0, planning.totalQuestions - planning.answeredQuestions);
  const songTotal = totalSongCount(sections);
  const playlistCount = sections.filter(isMusicPlaylistSection).length;
  const booth = findPhotoboothSection(sections);
  const vendorsSec = findVendorsSection(sections);
  const timelineCount = sections.filter(isOnTimeline).length;

  const badges = {
    timeline: timelineCount > 0 ? { text: String(timelineCount) } : null,
    music: songTotal > 0 ? { text: String(songTotal) } : playlistCount > 0 ? { text: String(playlistCount) } : null,
    questions: qLeft > 0 ? { text: `${qLeft} left`, red: true } : planning.totalQuestions > 0 ? { text: "Done" } : null,
    photobooth: booth ? { text: "Setup" } : null,
    vendors: vendors.length > 0 ? { text: String(vendors.length) } : null,
    people:
      people.hosts.length + people.guests.length > 0
        ? { text: String(people.hosts.length + people.guests.length) }
        : null,
  };

  function renderSectionDetail(section: PlanningSection, withTimelineNav = false) {
    const moments = timelineSections.filter((s) => s.section_type !== "headline");
    const idx = moments.findIndex((s) => s.id === section.id);
    let chapterLabel: string | null = null;
    let momentIndex: number | null = null;
    let momentN = 0;
    for (const s of timelineSections) {
      if (s.section_type === "headline") {
        chapterLabel = s.title;
        continue;
      }
      momentN += 1;
      if (s.id === section.id) {
        momentIndex = momentN;
        break;
      }
    }
    const prev = idx > 0 ? moments[idx - 1] : null;
    const next = idx >= 0 && idx < moments.length - 1 ? moments[idx + 1] : null;

    return (
      <SectionDetail
        eventId={eventId}
        section={section}
        role={role}
        vendors={vendors}
        staffCanEdit={staffCanEdit}
        doNotPlayNotes={planning.doNotPlayNotes}
        chapterLabel={withTimelineNav ? chapterLabel : null}
        momentIndex={withTimelineNav ? momentIndex : null}
        onSettings={isStaff ? () => setSettingsId(section.id) : null}
        onPrev={withTimelineNav && prev ? () => selectSection(prev.id) : null}
        onNext={withTimelineNav && next ? () => selectSection(next.id) : null}
        prevLabel={withTimelineNav && prev ? prev.title : null}
        nextLabel={withTimelineNav && next ? next.title : null}
      />
    );
  }

  let body: React.ReactNode = null;
  if (view === "overview" && !isGuest) {
    body = (
      <OverviewView
        eventId={eventId}
        eventName={eventName}
        eventDate={eventDate}
        coverPhotoUrl={coverPhotoUrl}
        canEditCover={canEditCover}
        planning={planning}
        account={account}
        people={people}
        vendors={vendors}
        sections={sections}
        onNavigate={navigate}
      />
    );
  } else if (view === "music") {
    body = (
      <MusicView
        eventId={eventId}
        sections={sections}
        role={role}
        doNotPlayNotes={planning.doNotPlayNotes}
        staffCanEdit={staffCanEdit}
      />
    );
  } else if (view === "questions") {
    body = (
      <QuestionsView
        eventId={eventId}
        sections={sections}
        role={role}
        mode={mode}
        onModeChange={setMode}
        initialSectionId={selectedId}
        renderSectionDetail={renderSectionDetail}
      />
    );
  } else if (view === "account" && !isGuest) {
    body = (
      <MyEventTab
        account={account}
        messages={messages}
        paypalClientId={paypalClientId}
        people={people}
        vendors={vendors}
        photoboothLabel={booth ? booth.title : null}
        onInvite={() => navigate("people")}
        onPeople={() => navigate("people")}
        onVendors={() => navigate("vendors")}
        onPhotobooth={booth ? () => navigate("photobooth", booth.id) : undefined}
      />
    );
  } else if (view === "people" && !isGuest) {
    body = (
      <>
        <div className="xpl-topbar">
          <div>
            <p className="xpl-eyebrow">Collaboration</p>
            <h1 className="xpl-page-title">People &amp; Guests</h1>
          </div>
        </div>
        <PeoplePanel
          eventId={eventId}
          hosts={people.hosts}
          guests={people.guests}
          canManage={isStaff || role === "host"}
        />
      </>
    );
  } else if (view === "photobooth" && !isGuest) {
    body = (
      <>
        <div className="xpl-topbar">
          <div>
            <p className="xpl-eyebrow">Details &amp; extras</p>
            <h1 className="xpl-page-title">Photo Booth</h1>
          </div>
        </div>
        <div className="xpl-card xpl-card-pad">
          <PhotoBoothModule eventId={eventId} canEdit={isStaff || role === "host"} isStaff={isStaff} />
        </div>
      </>
    );
  } else if (view === "vendors" && !isGuest) {
    body = (
      <>
        <div className="xpl-topbar">
          <div>
            <p className="xpl-eyebrow">Details &amp; extras</p>
            <h1 className="xpl-page-title">Vendor Team</h1>
          </div>
        </div>
        <div className="xpl-card xpl-card-pad">
          <VendorTeamModule eventId={eventId} vendors={vendors} canEdit={isStaff || role === "host"} />
        </div>
        {vendorsSec && isStaff && (
          <button type="button" className="xpl-link-red mt-3" onClick={() => setSettingsId(vendorsSec.id)}>
            Moment settings
          </button>
        )}
      </>
    );
  } else if (view === "activity" && isStaff) {
    body = (
      <>
        <div className="xpl-topbar">
          <div>
            <p className="xpl-eyebrow">Staff</p>
            <h1 className="xpl-page-title">Activity</h1>
          </div>
        </div>
        <ActivityLog entries={planning.auditLog} />
      </>
    );
  } else if (sections.length === 0) {
    body = (
      <div className="xpl-card xpl-card-pad text-center text-sm text-[var(--xpl-ink-3)]">
        {isGuest
          ? "Nothing to fill out just yet. Check back soon!"
          : isStaff
            ? "No chapters or moments yet."
            : "Your DJ is still setting things up. Check back soon!"}
      </div>
    );
  } else {
    body = (
      <div>
        <div className="xpl-topbar">
          <div>
            <p className="xpl-eyebrow">
              {eventDate
                ? new Date(eventDate + "T00:00:00")
                    .toLocaleDateString(undefined, { weekday: "short", month: "long", day: "numeric", year: "numeric" })
                    .toUpperCase()
                : "Your day"}
            </p>
            <h1 className="xpl-page-title">Wedding Timeline</h1>
            {isStaff && demoMode && (
              <span className="mt-2 inline-block rounded bg-amber-500 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-white">
                Demo Mode
              </span>
            )}
          </div>
          {!isGuest && (
            <div className="xpl-topbar-actions">
              <button type="button" className="xpl-btn-soft" onClick={() => setReorderMode((v) => !v)}>
                <FontAwesomeIcon icon={faArrowsUpDown} /> {reorderMode ? "Done reordering" : "Reorder moments"}
              </button>
              {isStaff && (
                <button
                  type="button"
                  className="xpl-btn-red"
                  onClick={async () => {
                    const after = selected?.sort_order ?? sections[sections.length - 1]?.sort_order ?? 0;
                    const res = await addSection(eventId, after, { title: "New moment", section_type: "timeline" });
                    if (res?.ok && res.id) {
                      selectSection(res.id);
                      setSettingsId(res.id);
                    }
                  }}
                >
                  + Add moment
                </button>
              )}
            </div>
          )}
        </div>

        {isGuest ? (
          <div className="space-y-5">
            {sections
              .filter((s) => s.section_type !== "headline" && (s.guest_enabled || s.questions.length > 0 || s.songs_enabled))
              .map((s) => (
                <div key={s.id}>{renderSectionDetail(s)}</div>
              ))}
          </div>
        ) : (
          <div className="xpl-split is-timeline">
            <aside className="max-h-[calc(100vh-8rem)] overflow-y-auto pr-1 [scrollbar-width:thin]">
              <SectionList
                sections={reorderMode ? sections : timelineSections}
                selectedId={selected?.id ?? null}
                role={role}
                libraryOptions={libraryOptions}
                onSelect={(id) => {
                  selectSection(id);
                  setView("timeline");
                }}
                onSettings={(id) => setSettingsId(id)}
                onReorder={(next) => {
                  setOrder(next);
                  reorderSections(
                    eventId,
                    next.map((s) => s.id),
                  );
                }}
                onDelete={(id) => deleteSection(eventId, id)}
                onInsert={async (afterSortOrder, input) => {
                  const res = await addSection(eventId, afterSortOrder, input);
                  if (res?.ok && isStaff && res.id) {
                    selectSection(res.id);
                    setSettingsId(res.id);
                  }
                }}
                onInsertTemplate={async (afterSortOrder, templateSectionId) => {
                  const res = await addLibrarySection(eventId, afterSortOrder, templateSectionId);
                  if (res?.ok && res.id) selectSection(res.id);
                }}
              />
              {isStaff && planning.hostDeletedSections.length > 0 && (
                <HostDeletedSections eventId={eventId} sections={planning.hostDeletedSections} />
              )}
            </aside>
            <main>{selected && renderSectionDetail(selected, true)}</main>
          </div>
        )}
      </div>
    );
  }

  return (
    <FieldHistoryProvider eventId={eventId} entries={isStaff ? planning.auditLog : []}>
      <PlannerShell
        eventId={eventId}
        eventName={eventName}
        eventDate={eventDate}
        venueLabel={venueLabel}
        leadDjName={leadDjName}
        planning={planning}
        view={view}
        onView={navigate}
        role={role}
        badges={badges}
      >
        {isGuest && (
          <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <FontAwesomeIcon icon={faUserGroup} className="mr-2" />
            You can see and fill out the parts of this event that were opened for guests.
          </div>
        )}
        {body}
      </PlannerShell>

      {settingsSection && (
        <SectionSettings eventId={eventId} section={settingsSection} onClose={() => setSettingsId(null)} />
      )}
    </FieldHistoryProvider>
  );
}

// ────────────────────────── Section list (drag reorder) ─────────────────────────

function SectionList({
  sections,
  selectedId,
  role,
  libraryOptions,
  onSelect,
  onSettings,
  onReorder,
  onDelete,
  onInsert,
  onInsertTemplate,
}: {
  sections: PlanningSection[];
  selectedId: string | null;
  role: PlannerRole;
  libraryOptions: LibrarySectionOption[];
  onSelect: (id: string) => void;
  onSettings: (id: string) => void;
  onReorder: (next: PlanningSection[]) => void;
  onDelete: (id: string) => void;
  onInsert: (afterSortOrder: number, input?: { title?: string; icon?: string }) => void | Promise<unknown>;
  onInsertTemplate: (afterSortOrder: number, templateSectionId: string) => void | Promise<unknown>;
}) {
  const canReorder = role === "staff" || role === "host";
  const canAdd = role === "staff" || role === "host";
  const [activeId, setActiveId] = useState<string | null>(null);

  // Drag starts only after a small move so plain clicks still select. Pointer
  // sensor covers mouse + touch; keyboard sensor keeps it accessible.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const chapterNums = new Map<string, number>();
  let chapterN = 0;
  for (const s of sections) {
    if (s.section_type === "headline") {
      chapterN += 1;
      chapterNums.set(s.id, chapterN);
    }
  }

  if (!canReorder) {
    return (
      <div className="space-y-2">
        {sections.map((s) => (
          <SectionCard
            key={s.id}
            section={s}
            active={s.id === selectedId}
            role={role}
            canReorder={false}
            chapterNum={chapterNums.get(s.id)}
            onClick={() => onSelect(s.id)}
            onSettings={() => onSettings(s.id)}
            onDelete={() => onDelete(s.id)}
          />
        ))}
      </div>
    );
  }

  const ids = sections.map((s) => s.id);
  const active = sections.find((s) => s.id === activeId) ?? null;

  function onDragStart(e: DragStartEvent) {
    setActiveId(String(e.active.id));
  }
  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    const { active: a, over } = e;
    if (!over || a.id === over.id) return;
    const from = ids.indexOf(String(a.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onReorder(arrayMove(sections, from, to));
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setActiveId(null)}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {canAdd && (
          <InsertBar
            disabled={!!activeId}
            onAdd={(input) => onInsert(-1, input)}
            libraryOptions={libraryOptions}
            onAddTemplate={(tid) => onInsertTemplate(-1, tid)}
          />
        )}
        {sections.map((s) => (
          <Fragment key={s.id}>
            <SortableSection id={s.id}>
              {(handleProps, dragging) => (
                <SectionCard
                  section={s}
                  active={s.id === selectedId}
                  role={role}
                  canReorder
                  handleProps={handleProps}
                  placeholder={dragging}
                  chapterNum={chapterNums.get(s.id)}
                  onClick={() => onSelect(s.id)}
                  onSettings={() => onSettings(s.id)}
                  onDelete={() => onDelete(s.id)}
                />
              )}
            </SortableSection>
            {canAdd && (
              <InsertBar
                disabled={!!activeId}
                onAdd={(input) => onInsert(s.sort_order, input)}
                libraryOptions={libraryOptions}
                onAddTemplate={(tid) => onInsertTemplate(s.sort_order, tid)}
              />
            )}
          </Fragment>
        ))}
      </SortableContext>

      {/* The lifted clone that follows the cursor. */}
      <DragOverlay>
        {active ? (
          <SectionCard
            section={active}
            active={active.id === selectedId}
            role={role}
            canReorder
            overlay
            chapterNum={chapterNums.get(active.id)}
            onClick={() => {}}
            onSettings={() => {}}
            onDelete={() => {}}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

/** Sortable wrapper: applies the live shift transform + exposes drag-handle
    props. While dragging, its in-place slot becomes a dashed drop placeholder. */
function SortableSection({
  id,
  children,
}: {
  id: string;
  children: (handleProps: Record<string, unknown>, dragging: boolean) => React.ReactNode;
}) {
  const { setNodeRef, transform, transition, isDragging, attributes, listeners } = useSortable({ id });
  const style = { transform: CSS.Transform.toString(transform), transition };
  return (
    <div ref={setNodeRef} style={style}>
      {children({ ...attributes, ...listeners }, isDragging)}
    </div>
  );
}

/** The "+" insertion control that lives between section cards (Vibo-style).
    Always occupies a small fixed gap so the list spacing stays constant; while a
    drag is in progress it's just an inert spacer. */
function InsertBar({
  onAdd,
  onAddTemplate,
  libraryOptions,
  disabled,
}: {
  onAdd: (input?: { title?: string; icon?: string }) => void | Promise<unknown>;
  onAddTemplate: (templateSectionId: string) => void | Promise<unknown>;
  libraryOptions: LibrarySectionOption[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [icon, setIcon] = useState("");
  const [pending, start] = useTransition();

  function add() {
    start(async () => {
      await onAdd({ title: title.trim() || undefined, icon: icon.trim() || undefined });
      setOpen(false);
      setTitle("");
      setIcon("");
    });
  }

  function addTemplate(id: string) {
    start(async () => {
      await onAddTemplate(id);
      setOpen(false);
    });
  }

  if (open) {
    return (
      <div className="my-1.5 rounded-xl border border-brand/40 bg-brand/[0.03] p-3">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-brand dark:text-brand-lighter">New moment</p>
        <div className="flex gap-2">
          <input className="input w-14 text-center" placeholder="🎉" value={icon} onChange={(e) => setIcon(e.target.value)} />
          <input
            autoFocus
            className="input flex-1"
            placeholder="Moment name"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
              if (e.key === "Escape") setOpen(false);
            }}
          />
        </div>
        <div className="mt-2 flex gap-2">
          <button onClick={add} disabled={pending} className="btn-primary px-3 py-1.5 text-sm disabled:opacity-50">
            {pending ? "Adding…" : "Add blank moment"}
          </button>
          <button onClick={() => setOpen(false)} className="btn-ghost px-3 py-1.5 text-sm">Cancel</button>
        </div>

        {libraryOptions.length > 0 && (
          <div className="mt-3 border-t border-brand/15 pt-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">From Moment Templates</p>
            <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
              {libraryOptions.map((o) => (
                <button
                  key={o.id}
                  onClick={() => addTemplate(o.id)}
                  disabled={pending}
                  className="flex w-full items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-left text-sm transition hover:border-brand hover:bg-brand/[0.04] disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.02]"
                >
                  <span className="text-base">{o.icon || "📄"}</span>
                  <span className="flex-1 truncate font-medium text-zinc-800 dark:text-zinc-100">{o.title}</span>
                  {o.module && (
                    <span className="rounded-full bg-brand/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-brand dark:text-brand-lighter">{o.module}</span>
                  )}
                  {o.question_count > 0 && <span className="text-xs text-zinc-400">{o.question_count} Q</span>}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Inert spacer during drag (keeps gaps from collapsing as cards animate).
  if (disabled) return <div className="h-2" aria-hidden />;

  return (
    <div className="group relative flex h-2 items-center justify-center">
      {/* invisible taller hit area so the thin line is easy to hover */}
      <span className="absolute inset-x-0 -inset-y-2" />
      <div className="absolute inset-x-1 top-1/2 h-px -translate-y-1/2 bg-brand/30 opacity-0 transition group-hover:opacity-100" />
      <button
        onClick={() => setOpen(true)}
        className="relative z-10 flex h-4 w-4 items-center justify-center rounded-full bg-brand text-[9px] text-white opacity-0 shadow transition hover:scale-125 group-hover:opacity-100"
        title="Add a moment here"
      >
        <FontAwesomeIcon icon={faPlus} />
      </button>
    </div>
  );
}

function SectionCard({
  section,
  active,
  role,
  canReorder,
  handleProps,
  placeholder,
  overlay,
  chapterNum,
  onClick,
  onSettings,
  onDelete,
}: {
  section: PlanningSection;
  active: boolean;
  role: PlannerRole;
  canReorder: boolean;
  handleProps?: Record<string, unknown>;
  placeholder?: boolean; // this slot is the drop target while its card is lifted
  overlay?: boolean; // rendered in the DragOverlay (the floating clone)
  chapterNum?: number;
  onClick: () => void;
  onSettings: () => void;
  onDelete: () => void;
}) {
  const [pending, start] = useTransition();
  const qDone = section.answered_count;
  const qTotal = section.questions.length;
  const complete = qTotal > 0 && qDone === qTotal;
  const isStaff = role === "staff";
  const canDelete = allows(section.permissions, "delete", role);

  const Grip = canReorder ? (
    <span
      {...(handleProps ?? {})}
      className="cursor-grab touch-none text-sm text-zinc-300 opacity-40 transition hover:text-brand group-hover:opacity-100 active:cursor-grabbing dark:text-zinc-600"
      onClick={(e) => e.stopPropagation()}
      title="Drag to reorder"
    >
      <FontAwesomeIcon icon={faArrowsUpDown} />
    </span>
  ) : null;

  if (section.section_type === "headline") {
    const num = chapterNum != null ? String(chapterNum).padStart(2, "0") : null;
    return (
      <div
        className={`group flex items-center gap-2 rounded-lg px-2 pb-1 pt-4 ${
          placeholder ? "opacity-40 outline-2 outline-dashed outline-brand/50" : ""
        } ${overlay ? "bg-white shadow-2xl ring-2 ring-brand dark:bg-zinc-900" : ""}`}
      >
        {Grip}
        {/* Headlines are group dividers - not navigable (they have no detail page). */}
        <span className="flex-1 text-left text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--xpl-red,#fe3a3b)]">
          {num ? <span className="mr-1.5 opacity-80">{num}</span> : null}
          {section.title}
        </span>
        {isStaff && (
          <button onClick={onSettings} className="text-zinc-300 opacity-0 group-hover:opacity-100 hover:text-brand" title="Chapter settings">
            <FontAwesomeIcon icon={faGear} />
          </button>
        )}
      </div>
    );
  }

  const leftQ =
    qTotal > 0 && !complete ? (
      <span className="xpl-badge-warn">{qTotal - qDone} left</span>
    ) : qTotal > 0 && complete ? (
      <span className="xpl-badge-ok">✓ Done</span>
    ) : null;

  return (
    <div
      className={`group w-full rounded-2xl border bg-white p-3.5 transition ${
        active
          ? "border-[var(--xpl-purple,#4b328e)] shadow-md ring-1 ring-[var(--xpl-purple,#4b328e)]/25"
          : "border-[var(--xpl-line,#e8e0f5)] hover:border-[var(--xpl-purple,#4b328e)]/40 hover:shadow-sm"
      } ${placeholder ? "opacity-40 outline-2 outline-dashed outline-brand/60" : ""} ${
        overlay ? "rotate-1 scale-[1.03] cursor-grabbing border-brand shadow-2xl ring-2 ring-brand/30" : ""
      }`}
    >
      <div className="flex items-center gap-3">
        {Grip}
        {section.time_label && (
          <button onClick={onClick} className="w-16 shrink-0 text-left text-xs font-bold text-[var(--xpl-ink-3,#7a6f96)]">
            {section.time_label}
          </button>
        )}
        <button onClick={onClick} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--xpl-surface-2,#f3edff)] text-sm">
            {section.icon || "●"}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-bold text-[var(--xpl-ink,#1a122e)]">{section.title}</span>
            <span className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--xpl-ink-3,#7a6f96)]">
              {section.songs_enabled && (
                <span>
                  {section.songs.length}
                  {section.song_limit != null ? `/${section.song_limit}` : ""} songs
                </span>
              )}
              {qTotal > 0 && (
                <span>
                  {qDone}/{qTotal} questions
                </span>
              )}
            </span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          {leftQ}
          <div className="flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
            {isStaff && (
              <button onClick={onSettings} className="text-zinc-300 hover:text-brand" title="Moment settings">
                <FontAwesomeIcon icon={faGear} />
              </button>
            )}
            {canDelete && (
              <button
                onClick={() => {
                  if (confirm(role === "staff" ? "Permanently delete this moment?" : "Remove this moment?")) start(() => onDelete());
                }}
                disabled={pending}
                className="text-zinc-300 hover:text-red-500"
                title={role === "staff" ? "Delete moment" : "Remove moment"}
              >
                <FontAwesomeIcon icon={faTrash} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function HostDeletedSections({ eventId, sections }: { eventId: string; sections: PlanningSection[] }) {
  const [pending, start] = useTransition();
  return (
    <div className="mt-4 rounded-2xl border border-dashed border-zinc-300 p-3 dark:border-white/10">
      <p className="mb-2 px-1 text-xs font-bold uppercase tracking-wider text-zinc-400">Host Deleted Moments</p>
      <ul className="space-y-1.5">
        {sections.map((s) => (
          <li key={s.id} className="flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm dark:border-white/10">
            <span className="flex-1 text-zinc-500">
              {s.icon} {s.title}
              {s.deleted_by_host_name && <span className="block text-xs text-zinc-400">removed by {s.deleted_by_host_name}</span>}
            </span>
            <button onClick={() => start(() => restoreSection(eventId, s.id))} disabled={pending} className="text-zinc-400 hover:text-brand" title="Restore">
              <FontAwesomeIcon icon={faRotateLeft} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ActivityLog({ entries }: { entries: EventPlanning["auditLog"] }) {
  return (
    <div className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-white/[0.08] dark:bg-white/[0.02]">
      <h3 className="mb-1 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-brand dark:text-brand-lighter">
        <FontAwesomeIcon icon={faClockRotateLeft} /> Activity
      </h3>
      <p className="mb-4 text-sm text-zinc-500 dark:text-zinc-400">Every change to this planner — staff only.</p>
      {entries.length === 0 ? (
        <p className="text-sm text-zinc-400">No activity yet.</p>
      ) : (
        <ul className="space-y-2">
          {entries.map((e) => (
            <li key={e.id} className="flex items-start gap-3 border-b border-zinc-100 pb-2 text-sm last:border-0 dark:border-white/[0.04]">
              <span className="mt-0.5 shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-zinc-500 dark:bg-white/10">{e.actor_role}</span>
              <div className="min-w-0 flex-1">
                <span className="font-medium text-zinc-800 dark:text-zinc-100">{e.actor_name}</span>{" "}
                <span className="text-zinc-600 dark:text-zinc-300">{e.action.toLowerCase()}</span>
                {e.detail && <span className="text-zinc-500"> — {e.detail}</span>}
              </div>
              <time className="shrink-0 text-xs text-zinc-400">
                {new Date(e.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              </time>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Inline time editor for time-enabled sections — sits top-left of the header.
function SectionTimeEditor({ eventId, sectionId, value, canEdit }: { eventId: string; sectionId: string; value: string | null; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");

  if (!canEdit) {
    return value ? (
      <div className="mb-2 inline-flex items-center gap-1.5 text-sm font-semibold text-zinc-500 dark:text-zinc-400">
        <FontAwesomeIcon icon={faClock} /> {value}
      </div>
    ) : null;
  }

  if (editing) {
    const save = (v: string | null) => start(async () => { await setSectionTime(eventId, sectionId, v); setEditing(false); });
    return (
      <div className="mb-2 flex items-center gap-2">
        <FontAwesomeIcon icon={faClock} className="text-zinc-400" />
        <input
          autoFocus
          className="input w-32 py-1 text-sm"
          placeholder="5:00 PM"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") save(draft); if (e.key === "Escape") { setDraft(value ?? ""); setEditing(false); } }}
        />
        <button onClick={() => save(draft)} disabled={pending} className="btn-primary px-3 py-1 text-xs disabled:opacity-50">Save</button>
        {value && <button onClick={() => save(null)} disabled={pending} className="text-xs text-zinc-400 hover:text-red-500">Clear</button>}
        <button onClick={() => { setDraft(value ?? ""); setEditing(false); }} className="text-xs text-zinc-400 hover:text-zinc-600">Cancel</button>
      </div>
    );
  }

  return (
    <button
      onClick={() => { setDraft(value ?? ""); setEditing(true); }}
      className={`mb-2 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm font-semibold transition ${
        value
          ? "border-brand/30 bg-brand/5 text-brand dark:text-brand-lighter"
          : "border-dashed border-zinc-300 text-zinc-400 hover:border-brand hover:text-brand dark:border-white/15"
      }`}
      title="Edit moment time"
    >
      <FontAwesomeIcon icon={faClock} /> {value || "Add a time"}
    </button>
  );
}

// ───────────────────────────── Section detail ─────────────────────────────

function SectionDetail({
  eventId,
  section,
  role,
  vendors,
  staffCanEdit = true,
  doNotPlayNotes = null,
  chapterLabel = null,
  momentIndex = null,
  onPrev = null,
  onNext = null,
  prevLabel = null,
  nextLabel = null,
  onSettings = null,
}: {
  eventId: string;
  section: PlanningSection;
  role: PlannerRole;
  vendors: EventVendor[];
  staffCanEdit?: boolean;
  doNotPlayNotes?: string | null;
  chapterLabel?: string | null;
  momentIndex?: number | null;
  onPrev?: (() => void) | null;
  onNext?: (() => void) | null;
  prevLabel?: string | null;
  nextLabel?: string | null;
  onSettings?: (() => void) | null;
}) {
  const isStaff = role === "staff";
  const isGuest = role === "guest";
  // Live answer map drives conditional question visibility (re-inits per section
  // since SectionDetail is keyed by section id).
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const m: Record<string, string> = {};
    for (const q of section.questions) m[q.id] = q.answer ?? "";
    return m;
  });
  const isPhotoBooth = section.module === "photobooth";
  const canEditSongs =
    section.songs_enabled &&
    (isStaff || (!section.locked && role === "host" && section.client_editable));
  const canAddSongs = canEditSongs || (isGuest && section.songs_enabled && !section.locked);
  // Photo Booth is a special module - its own layout replaces songs + questions.
  const showSongs = !isPhotoBooth && section.songs_enabled && section.section_type !== "headline";
  const showQuestions = !isPhotoBooth && section.questions_enabled && section.questions.length >= 0;
  const atLimit = section.song_limit != null && section.songs.length >= section.song_limit;
  const mustPlayFull = section.must_play_limit != null && section.must_play_count >= section.must_play_limit;
  const canMustPlay = !isGuest && (isStaff || role === "host");
  // Long song lists show a short preview with a prominent "show all" expander so
  // they don't bury the questions. songsOpen = show the full (scroll-capped) list.
  const [songsOpen, setSongsOpen] = useState(false);
  const SONG_PREVIEW = 4;
  const visibleQs = section.questions.filter((q) => qVisible(q, answers));
  const answeredQs = visibleQs.filter((q) => (answers[q.id] ?? q.answer ?? "").trim()).length;

  if (section.section_type === "headline") {
    return (
      <div className="flex items-center gap-3 py-2">
        <h2 className="text-sm font-bold uppercase tracking-[0.2em] text-zinc-400">
          {section.icon} {section.title}
        </h2>
        <div className="h-px flex-1 bg-zinc-200 dark:bg-white/10" />
      </div>
    );
  }

  return (
    <div className="xpl-inspector">
      {section.section_cover_url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={section.section_cover_url} alt="" className="h-32 w-full object-cover md:h-40" />
      )}
      <div className="xpl-inspector-body">
        <div className="xpl-inspector-top">
          <div className="min-w-0">
            {(momentIndex != null || chapterLabel) && (
              <p className="xpl-inspector-kicker">
                {momentIndex != null ? `Moment ${String(momentIndex).padStart(2, "0")}` : "Moment"}
                {chapterLabel ? ` · ${chapterLabel}` : ""}
              </p>
            )}
            {section.time_enabled && (
              <SectionTimeEditor
                eventId={eventId}
                sectionId={section.id}
                value={section.time_label}
                canEdit={!isGuest && allows(section.permissions, "change_time", role)}
              />
            )}
          </div>
          {onSettings && isStaff && (
            <button type="button" className="xpl-btn-soft" onClick={onSettings}>
              <FontAwesomeIcon icon={faGear} /> Settings
            </button>
          )}
        </div>

        <div className="mb-1 flex flex-wrap items-center gap-2">
          <h2 className="xpl-inspector-title">
            {section.icon && <span className="mr-2">{section.icon}</span>}
            {section.title}
          </h2>
          {section.locked && (
            <span className="inline-flex items-center gap-1 rounded-full bg-zinc-200 px-2 py-0.5 text-xs text-zinc-600 dark:bg-white/10 dark:text-zinc-300">
              <FontAwesomeIcon icon={faLock} /> Locked
            </span>
          )}
        </div>
        {section.intro && <p className="xpl-inspector-intro">{section.intro}</p>}

        <SectionMomentNotes
          eventId={eventId}
          sectionId={section.id}
          notes={section.client_notes}
          staffNotes={isStaff ? section.staff_notes : null}
          showNotes={isStaff || (section.notes_enabled && (isGuest || allows(section.permissions, "edit_notes", role) || !!section.client_notes))}
          canEditNotes={isStaff ? staffCanEdit : section.notes_enabled && (isGuest || allows(section.permissions, "edit_notes", role))}
          showStaffNotes={isStaff}
        />

        {isStaff && (
          <label className="mb-5 flex w-fit cursor-pointer items-center gap-2 rounded-lg border border-[var(--xpl-line)] px-3 py-2 text-xs font-medium text-[var(--xpl-ink-2)]">
            <GuestToggle eventId={eventId} sectionId={section.id} enabled={section.guest_enabled} />
            <FontAwesomeIcon icon={faUserGroup} className="text-amber-500" /> Let guests see and fill out this moment
          </label>
        )}

        {section.module === "vendors" && (
          <VendorTeamModule eventId={eventId} vendors={vendors} canEdit={isStaff || role === "host"} />
        )}

        {isPhotoBooth && <PhotoBoothModule eventId={eventId} canEdit={isStaff || role === "host"} isStaff={isStaff} />}

        {showQuestions && section.questions.length > 0 && (
          <section className="xpl-inspector-section">
            <div className="xpl-inspector-section-head">
              <h3>Questions</h3>
              <span>
                {answeredQs}/{visibleQs.length}
              </span>
            </div>
            <div className="space-y-5">
              {visibleQs.map((q) => (
                <QuestionField
                  key={q.id}
                  eventId={eventId}
                  question={q}
                  value={answers[q.id] ?? ""}
                  onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))}
                />
              ))}
            </div>
          </section>
        )}

        {showSongs && section.spotify_sync_playlist_name && (
          <SpotifySyncBanner
            eventId={eventId}
            sectionId={section.id}
            playlistName={section.spotify_sync_playlist_name}
            syncedAt={section.spotify_synced_at}
            canEdit={canEditSongs}
          />
        )}

        {!isGuest && isDoNotPlaySectionTitle(section.title) && (
          <div className="mb-4">
            <DoNotPlayText eventId={eventId} text={doNotPlayNotes} canEdit={isStaff ? staffCanEdit : true} />
          </div>
        )}
        {showSongs && (
          <section className="xpl-inspector-section">
            <div className="xpl-inspector-section-head">
              <h3>Songs</h3>
              <span>
                {section.songs.length}
                {section.song_limit != null ? `/${section.song_limit}` : ""}
                {section.must_play_limit != null
                  ? ` · ${section.must_play_count}/${section.must_play_limit} must-play`
                  : ""}
              </span>
            </div>

            {section.songs.length === 0 && (
              <p className="mb-3 rounded-xl border border-dashed border-[var(--xpl-line)] p-5 text-center text-sm text-[var(--xpl-ink-3)]">
                No songs yet.
              </p>
            )}

            <ul className={`space-y-2 ${songsOpen ? "max-h-[28rem] overflow-y-auto pr-1 [scrollbar-width:thin]" : ""}`}>
              {(songsOpen ? section.songs : section.songs.slice(0, SONG_PREVIEW)).map((song, i) => (
                <SongRow
                  key={song.id}
                  eventId={eventId}
                  song={song}
                  index={i}
                  total={section.songs.length}
                  orderedIds={section.songs.map((s) => s.id)}
                  sectionId={section.id}
                  canEdit={canEditSongs}
                  canMustPlay={canMustPlay}
                  mustPlayFull={mustPlayFull}
                  showWhoAdded={isStaff || role === "host"}
                />
              ))}
            </ul>

            {section.songs.length > SONG_PREVIEW && (
              <button
                type="button"
                onClick={() => setSongsOpen((o) => !o)}
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--xpl-purple)]/30 bg-[var(--xpl-surface-2)] py-2.5 text-sm font-bold text-[var(--xpl-purple)]"
              >
                {songsOpen ? (
                  <>
                    Show fewer <FontAwesomeIcon icon={faChevronUp} />
                  </>
                ) : (
                  <>
                    Show all {section.songs.length} songs <FontAwesomeIcon icon={faChevronDown} />
                  </>
                )}
              </button>
            )}

            {canAddSongs && !atLimit && (
              <div className="mt-4 flex flex-wrap items-start gap-2">
                <MusicSearch eventId={eventId} sectionId={section.id} onAdd={addSong} triggerClassName="xpl-btn-red" />
                {canEditSongs && <SpotifyImport eventId={eventId} sectionId={section.id} />}
              </div>
            )}
            {atLimit && (
              <p className="mt-3 text-xs text-[var(--xpl-ink-3)]">
                Limited to {section.song_limit} song{section.song_limit === 1 ? "" : "s"}.
              </p>
            )}
          </section>
        )}

        {(onPrev || onNext) && (
          <div className="xpl-inspector-nav">
            {onPrev ? (
              <button type="button" className="xpl-link-red" onClick={onPrev}>
                ← Previous{prevLabel ? `: ${prevLabel}` : ""}
              </button>
            ) : (
              <span />
            )}
            {onNext && (
              <button type="button" className="xpl-btn-red" onClick={onNext}>
                Next{nextLabel ? `: ${nextLabel}` : ""} →
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function GuestToggle({ eventId, sectionId, enabled }: { eventId: string; sectionId: string; enabled: boolean }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      onClick={() => start(() => setSectionGuestAccess(eventId, sectionId, !enabled))}
      disabled={pending}
      className={`relative h-5 w-9 rounded-full transition ${enabled ? "bg-brand" : "bg-zinc-300 dark:bg-white/20"}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${enabled ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

function SpotifySyncBanner({
  eventId,
  sectionId,
  playlistName,
  syncedAt,
  canEdit,
}: {
  eventId: string;
  sectionId: string;
  playlistName: string;
  syncedAt: string | null;
  canEdit: boolean;
}) {
  const [pending, start] = useTransition();
  const when = syncedAt
    ? new Date(syncedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : null;
  return (
    <div className="mb-4 flex items-center gap-3 rounded-xl border border-[#1DB954]/30 bg-[#1DB954]/[0.07] p-3">
      <FontAwesomeIcon icon={faSpotify} className="text-lg text-[#1DB954]" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold text-zinc-800 dark:text-zinc-100">
          Live-synced with “{playlistName}”
        </p>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Auto-updates from Spotify about every hour{when ? ` · last synced ${when}` : ""}
        </p>
      </div>
      {canEdit && (
        <button
          onClick={() => { if (confirm("Stop live-syncing this playlist? The current songs stay, but they won't auto-update anymore.")) start(() => { disablePlaylistSync(eventId, sectionId); }); }}
          disabled={pending}
          className="shrink-0 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-600 hover:border-red-300 hover:text-red-500 disabled:opacity-50 dark:border-white/10 dark:text-zinc-300"
        >
          {pending ? "Stopping…" : "Stop sync"}
        </button>
      )}
    </div>
  );
}

function SongRow({
  eventId,
  song,
  index,
  total,
  orderedIds,
  sectionId,
  canEdit,
  canMustPlay,
  mustPlayFull,
  showWhoAdded,
}: {
  eventId: string;
  song: PlanningSong;
  index: number;
  total: number;
  orderedIds: string[];
  sectionId: string;
  canEdit: boolean;
  canMustPlay: boolean;
  mustPlayFull: boolean;
  showWhoAdded: boolean;
}) {
  const [pending, start] = useTransition();
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState(song.note ?? "");
  const [err, setErr] = useState<string | null>(null);

  function move(dir: -1 | 1) {
    const next = [...orderedIds];
    const j = index + dir;
    if (j < 0 || j >= next.length) return;
    [next[index], next[j]] = [next[j], next[index]];
    start(() => reorderSongs(eventId, sectionId, next));
  }

  function mustPlay() {
    setErr(null);
    start(async () => {
      const res = await toggleMustPlay(eventId, song.id, !song.must_play);
      if (res && !res.ok) setErr(res.error ?? "Could not update");
    });
  }

  return (
    <li className={`rounded-xl border p-3 transition hover:shadow-sm dark:bg-white/[0.02] ${song.must_play ? "border-brand/40 bg-brand/[0.03]" : "border-zinc-200 bg-white dark:border-white/[0.06]"}`}>
      <div className="flex items-center gap-3">
        {canEdit && (
          <div className="flex flex-col text-zinc-300">
            <button onClick={() => move(-1)} disabled={index === 0 || pending} className="hover:text-brand disabled:opacity-30">▲</button>
            <button onClick={() => move(1)} disabled={index === total - 1 || pending} className="hover:text-brand disabled:opacity-30">▼</button>
          </div>
        )}
        <div className="group/art relative h-12 w-12 shrink-0">
          {song.artwork_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={song.artwork_url} alt="" className="h-12 w-12 rounded-lg object-cover" />
          ) : (
            <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-zinc-100 text-zinc-400 dark:bg-white/5">🎵</div>
          )}
          <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/30 opacity-0 transition group-hover/art:opacity-100">
            <PreviewButton id={`song-${song.id}`} title={song.title} artist={song.artist} previewUrl={song.preview_url} size="sm" />
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-zinc-800 dark:text-zinc-100">
            {song.must_play && <span className="mr-1 text-amber-500" title="Must play"><FontAwesomeIcon icon={faStarSolid} /></span>}
            {song.title}
          </p>
          <p className="truncate text-sm text-zinc-500 dark:text-zinc-400">
            {song.artist}
            {showWhoAdded && song.requested_by_name && <span className="text-zinc-400"> · added by {song.requested_by_name}</span>}
          </p>
        </div>

        <ProviderTag provider={song.provider} />

        {canMustPlay && (
          <button
            onClick={mustPlay}
            disabled={pending || (mustPlayFull && !song.must_play)}
            className={`text-sm transition ${song.must_play ? "text-amber-500" : "text-zinc-300 hover:text-amber-500"} disabled:opacity-30`}
            title={song.must_play ? "Must-play" : mustPlayFull ? "Must-play limit reached" : "Mark must-play"}
          >
            <FontAwesomeIcon icon={song.must_play ? faStarSolid : faStarOutline} />
          </button>
        )}

        <button
          onClick={() => start(() => toggleLike(eventId, song.id, !song.liked_by_me))}
          disabled={pending}
          className="flex items-center gap-1 text-sm text-zinc-400 hover:text-rose-500"
          title="Like"
        >
          <FontAwesomeIcon icon={song.liked_by_me ? faHeartSolid : faHeartOutline} className={song.liked_by_me ? "text-rose-500" : ""} />
          {song.like_count > 0 && <span>{song.like_count}</span>}
        </button>

        {canEdit && (
          <>
            <button onClick={() => setNoteOpen((o) => !o)} className="text-zinc-400 hover:text-brand" title="Note">
              <FontAwesomeIcon icon={faNoteSticky} className={song.note ? "text-brand dark:text-brand-lighter" : ""} />
            </button>
            <button onClick={() => start(() => removeSong(eventId, song.id))} disabled={pending} className="text-zinc-400 hover:text-red-500" title="Remove">
              <FontAwesomeIcon icon={faTrash} />
            </button>
          </>
        )}
      </div>

      {err && <p className="mt-1 pl-15 text-xs text-red-500">{err}</p>}

      {(noteOpen || song.note) && (
        <div className="mt-2 pl-15">
          {canEdit ? (
            <input
              className="input w-full text-sm"
              placeholder="Add a note (dedication, must-play, instructions…)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => {
                if (note !== (song.note ?? "")) start(() => updateSongNote(eventId, song.id, note));
              }}
            />
          ) : (
            song.note && <p className="text-sm italic text-zinc-500">“{song.note}”</p>
          )}
        </div>
      )}
    </li>
  );
}

function ProviderTag({ provider }: { provider: PlanningSong["provider"] }) {
  const map: Record<string, { label: string; cls: string }> = {
    spotify: { label: "Spotify", cls: "bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-400" },
    apple: { label: "Apple", cls: "bg-pink-100 text-pink-700 dark:bg-pink-500/15 dark:text-pink-400" },
    youtube: { label: "YouTube", cls: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-400" },
    manual: { label: "Manual", cls: "bg-zinc-100 text-zinc-600 dark:bg-white/10 dark:text-zinc-300" },
  };
  const m = map[provider] ?? map.manual;
  return <span className={`hidden rounded px-1.5 py-0.5 text-[10px] font-semibold sm:inline ${m.cls}`}>{m.label}</span>;
}

function QuestionField({
  eventId,
  question,
  value,
  onChange,
}: {
  eventId: string;
  question: PlanningQuestion;
  value: string;
  onChange: (v: string) => void; // live update (drives conditional visibility)
}) {
  const [pending, start] = useTransition();
  const answered = value.trim() !== "";

  // Persist to the server (only when it differs from the saved value).
  function persist(v: string) {
    if (v !== (question.answer ?? "")) start(() => saveAnswer(eventId, question.id, v));
  }
  // Choices update the map AND save at once; text saves on blur.
  function pick(v: string) {
    onChange(v);
    persist(v);
  }

  return (
    <div>
      <label className="mb-1.5 flex items-start gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-200">
        <FontAwesomeIcon icon={faCheckCircle} className={`mt-0.5 ${answered ? "text-green-500" : "text-zinc-300 dark:text-zinc-600"}`} />
        <span>
          {question.prompt}
          {question.required && <span className="text-rose-500"> *</span>}
          {question.help_text && <span className="mt-0.5 block text-xs font-normal text-zinc-400">{question.help_text}</span>}
        </span>
      </label>
      <div className="pl-6">
        {question.answer_type === "long" ? (
          <textarea className="input min-h-[80px] w-full" value={value} onChange={(e) => onChange(e.target.value)} onBlur={() => persist(value)} />
        ) : question.answer_type === "select" ? (
          <select className="input w-full" value={value} onChange={(e) => pick(e.target.value)}>
            <option value="">Select…</option>
            {question.options.map((o) => {
              const l = optLabel(o);
              return <option key={l} value={l}>{l}</option>;
            })}
          </select>
        ) : question.answer_type === "image_select" ? (
          <ImageSelect options={question.options} value={value} onChange={pick} />
        ) : question.answer_type === "yesno" ? (
          <div className="flex gap-2">
            {["Yes", "No"].map((o) => (
              <button key={o} onClick={() => pick(o)} className={pillCls(value === o)}>{o}</button>
            ))}
          </div>
        ) : question.answer_type === "scale" ? (
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: 10 }, (_, i) => String(i + 1)).map((n) => (
              <button key={n} onClick={() => pick(n)} className={`h-9 w-9 ${pillCls(value === n)}`}>{n}</button>
            ))}
          </div>
        ) : question.answer_type === "multiselect" ? (
          <MultiSelect options={question.options} value={value} onChange={pick} />
        ) : (
          <input className="input w-full" value={value} onChange={(e) => onChange(e.target.value)} onBlur={() => persist(value)} />
        )}
        {pending && <span className="mt-1 block text-xs text-zinc-400">Saving…</span>}
        <FieldHistory questionId={question.id} />
      </div>
    </div>
  );
}

function pillCls(active: boolean) {
  return `rounded-lg border px-4 py-1.5 text-sm font-medium transition-colors ${
    active ? "border-brand bg-brand text-white" : "border-zinc-300 text-zinc-600 hover:border-brand dark:border-white/10 dark:text-zinc-300"
  }`;
}

function MultiSelect({ options, value, onChange }: { options: QuestionOption[]; value: string; onChange: (v: string) => void }) {
  const selected = new Set(value ? value.split("|").filter(Boolean) : []);
  function toggle(o: string) {
    const next = new Set(selected);
    if (next.has(o)) next.delete(o);
    else next.add(o);
    onChange(Array.from(next).join("|"));
  }
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => {
        const l = optLabel(o);
        return <button key={l} onClick={() => toggle(l)} className={pillCls(selected.has(l))}>{l}</button>;
      })}
    </div>
  );
}

/** Image-option picker (e.g. Photo Booth Backdrop). Stores the chosen label. */
function ImageSelect({ options, value, onChange }: { options: QuestionOption[]; value: string; onChange: (v: string) => void }) {
  if (options.length === 0) {
    return <p className="text-sm text-zinc-400">No options have been set up yet.</p>;
  }
  return (
    <div className="flex flex-wrap gap-3">
      {options.map((o) => {
        const l = optLabel(o);
        const img = optImage(o);
        const active = value === l;
        return (
          <button
            key={l}
            onClick={() => onChange(l)}
            className={`w-28 overflow-hidden rounded-xl border-2 text-left transition ${
              active ? "border-brand ring-2 ring-brand/30" : "border-zinc-200 hover:border-brand/50 dark:border-white/10"
            }`}
          >
            {img ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={img} alt={l} className="h-28 w-full object-cover" />
            ) : (
              <div className="flex h-28 w-full items-center justify-center bg-zinc-100 text-zinc-400 dark:bg-white/5">🖼️</div>
            )}
            <p className={`truncate px-2 py-1.5 text-xs font-medium ${active ? "text-brand dark:text-brand-lighter" : "text-zinc-600 dark:text-zinc-300"}`}>{l}</p>
          </button>
        );
      })}
    </div>
  );
}

function scrollPlannerTop() {
  if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
}

