"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import StaffShiftClock from "@/components/StaffShiftClock";
import GeneralShiftClockIn from "@/components/GeneralShiftClockIn";
import {
  formatHm,
  formatNyDateLong,
} from "@/lib/staffHome";
import type { StaffHomeData, StaffHomeEventCard } from "@/lib/staffHomeLoader";

function ExpandableText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const t = useTranslations("staffHome");
  const long = text.length > 140;
  if (!long) {
    return <p className="mt-1 whitespace-pre-wrap text-sm text-zinc-600 dark:text-zinc-400">{text}</p>;
  }
  return (
    <div className="mt-1">
      <p className="whitespace-pre-wrap text-sm text-zinc-600 dark:text-zinc-400">
        {open ? text : `${text.slice(0, 140).trim()}…`}
      </p>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="mt-0.5 text-xs font-semibold text-brand hover:underline dark:text-brand-lighter"
      >
        {open ? t("showLess") : t("showMore")}
      </button>
    </div>
  );
}

function IncludedBlock({ card }: { card: StaffHomeEventCard }) {
  const t = useTranslations("staffHome");
  const locale = useLocale();
  const a = card.assignment;
  const start = formatHm(a.assignStart || a.eventStart, locale);
  const end = formatHm(a.assignEnd || a.eventEnd, locale);
  const setup = formatHm(a.eventSetup, locale);
  const hasPackage = !!(card.packageName || card.packageHours != null || card.packageDescription);
  const hasAddons = card.addons.length > 0;
  const hasCoworkers = card.coworkers.length > 0;
  const hasLogistics =
    card.logisticsNotes.length > 0 || !!card.loadIn || !!card.drivingNotes || !!card.assignmentNote;
  const hasLinks = card.hasTimeline || card.hasPlanning;

  return (
    <div className="mt-3 space-y-3 border-t border-zinc-200 pt-3 dark:border-white/10">
      {(start || end || setup) && (
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">{t("yourTime")}</p>
          <p className="text-sm text-zinc-800 dark:text-zinc-200">
            {start || "—"} – {end || "—"}
            {setup ? ` · ${t("setup")} ${setup}` : ""}
          </p>
        </div>
      )}

      {hasPackage && (
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">{t("included")}</p>
          {card.packageName && (
            <p className="text-sm font-semibold text-zinc-900 dark:text-white">{card.packageName}</p>
          )}
          {card.packageHours != null && (
            <p className="text-xs text-zinc-500">{t("hoursIncluded", { count: card.packageHours })}</p>
          )}
          {card.packageDescription && (
            <p className="mt-1 whitespace-pre-wrap text-sm text-zinc-600 dark:text-zinc-400">
              {card.packageDescription}
            </p>
          )}
        </div>
      )}

      {hasAddons && (
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">{t("addons")}</p>
          <ul className="mt-1 space-y-2">
            {card.addons.map((ad) => (
              <li key={ad.id} className="text-sm">
                <span className="font-semibold text-zinc-900 dark:text-white">{ad.name}</span>
                {ad.quantity > 1 && <span className="text-zinc-500"> ×{ad.quantity}</span>}
                {ad.description && <ExpandableText text={ad.description} />}
              </li>
            ))}
          </ul>
        </div>
      )}

      {hasCoworkers && (
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">{t("whoElse")}</p>
          <ul className="mt-1 space-y-1 text-sm text-zinc-800 dark:text-zinc-200">
            {card.coworkers.map((c, i) => (
              <li key={`${c.name}-${i}`}>
                {c.name}
                {c.role ? ` · ${c.role}` : ""}
                {(c.start || c.end) && (
                  <span className="text-zinc-500">
                    {" "}
                    · {formatHm(c.start, locale) || "—"} – {formatHm(c.end, locale) || "—"}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {hasLogistics && (
        <div className="space-y-2">
          {card.assignmentNote && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">{t("yourNote")}</p>
              <p className="whitespace-pre-wrap text-sm text-zinc-700 dark:text-zinc-300">{card.assignmentNote}</p>
            </div>
          )}
          {card.loadIn && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">{t("loadIn")}</p>
              <p className="whitespace-pre-wrap text-sm text-zinc-700 dark:text-zinc-300">{card.loadIn}</p>
            </div>
          )}
          {card.drivingNotes && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">{t("driving")}</p>
              <p className="whitespace-pre-wrap text-sm text-zinc-700 dark:text-zinc-300">{card.drivingNotes}</p>
            </div>
          )}
          {card.logisticsNotes.map((n, i) => (
            <p key={i} className="whitespace-pre-wrap rounded-lg bg-black/[0.03] p-2 text-sm dark:bg-white/[0.04]">
              {n}
            </p>
          ))}
        </div>
      )}

      {hasLinks && (
        <div className="flex flex-wrap gap-2">
          {card.hasTimeline && (
            <Link
              href={`/events/${card.assignment.eventId}?tab=documents`}
              className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-semibold text-brand dark:border-white/10 dark:text-brand-lighter"
            >
              {t("timeline")}
            </Link>
          )}
          {card.hasPlanning && (
            <Link
              href={`/events/${card.assignment.eventId}?tab=notes`}
              className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-semibold text-brand dark:border-white/10 dark:text-brand-lighter"
            >
              {t("planningNotes")}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function EventCard({
  card,
  showDate = false,
}: {
  card: StaffHomeEventCard;
  showDate?: boolean;
}) {
  const t = useTranslations("staffHome");
  const locale = useLocale();
  const a = card.assignment;
  return (
    <article className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-white/10 dark:bg-zinc-950">
      {showDate && (
        <p className="text-xs font-semibold text-zinc-500">{formatNyDateLong(a.eventDate, locale)}</p>
      )}
      <h2 className="text-lg font-bold text-zinc-900 dark:text-white">{a.eventName || t("event")}</h2>
      {card.eventTypeName && <p className="text-xs text-zinc-500">{card.eventTypeName}</p>}
      {a.role && <p className="mt-1 text-sm font-medium text-zinc-700 dark:text-zinc-300">{a.role}</p>}
      {card.venueName && (
        <p className="mt-2 text-sm text-zinc-800 dark:text-zinc-200">{card.venueName}</p>
      )}
      {card.mapsUrl && card.venueAddressLine && (
        <a
          href={card.mapsUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-0.5 inline-block text-sm text-brand underline dark:text-brand-lighter"
        >
          {card.venueAddressLine}
        </a>
      )}
      {!card.mapsUrl && card.venueAddressLine && (
        <p className="mt-0.5 text-sm text-zinc-600 dark:text-zinc-400">{card.venueAddressLine}</p>
      )}

      <IncludedBlock card={card} />

      <p className="mt-4">
        <Link
          href={`/events/${a.eventId}`}
          className="text-sm font-semibold text-brand hover:underline dark:text-brand-lighter"
        >
          {t("fullDetails")}
        </Link>
      </p>
    </article>
  );
}

export default function StaffHomeView({ data }: { data: StaffHomeData }) {
  const t = useTranslations("staffHome");
  const locale = useLocale();
  const onClock = !!data.openPunch;
  const hasTodayEvents = data.todayCards.length > 0;
  const [generalOpen, setGeneralOpen] = useState(!hasTodayEvents && !onClock);

  return (
    <div className="mx-auto max-w-lg space-y-4">
      <header>
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-zinc-500">{t("title")}</p>
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-white">{formatNyDateLong(data.today, locale)}</h1>
      </header>

      {/* On the clock — event or general shift */}
      {onClock && (
        <StaffShiftClock
          eventStaffId={data.openPunch!.eventStaffId}
          staffShiftId={data.openPunch!.staffShiftId}
          mode="out"
          enabled={data.clockEnabled}
          clockedInAt={data.openPunch!.punchedAt}
          coveredEventNames={data.openPunch!.coveredEventNames}
          showFixLink
        />
      )}

      {/* Clock in always available when not on the clock */}
      {!onClock && (
        <div className="space-y-3">
          {hasTodayEvents && !generalOpen && (
            <>
              <StaffShiftClock
                eventStaffId={data.clockInTargetId}
                mode="in"
                enabled={data.clockEnabled}
                showFixLink={false}
              />
              {data.workTypesAvailable && data.workTypes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setGeneralOpen(true)}
                  className="w-full text-center text-sm font-semibold text-zinc-600 underline hover:text-brand dark:text-zinc-300 dark:hover:text-brand-lighter"
                >
                  {t("clockWarehouseInstead")}
                </button>
              )}
            </>
          )}

          {(!hasTodayEvents || generalOpen) && (
            <GeneralShiftClockIn
              enabled={data.clockEnabled}
              workTypes={data.workTypes}
              workTypesAvailable={data.workTypesAvailable}
              onCancel={hasTodayEvents ? () => setGeneralOpen(false) : undefined}
            />
          )}

          {!hasTodayEvents && (
            <div className="rounded-2xl border border-dashed border-zinc-300 p-6 text-center dark:border-white/15">
              <p className="text-base font-semibold text-zinc-800 dark:text-zinc-100">{t("nothingToday")}</p>
              <p className="mt-1 text-sm text-zinc-500">{t("stillClockIn")}</p>
            </div>
          )}
        </div>
      )}

      {data.todayCards.map((card) => (
        <EventCard key={card.assignment.eventStaffId} card={card} />
      ))}

      {data.upcomingCards.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-sm font-bold uppercase tracking-wide text-zinc-500">{t("nextUp")}</h2>
          {data.upcomingCards.map((card) => (
            <EventCard key={card.assignment.eventStaffId} card={card} showDate />
          ))}
        </div>
      )}

      {!onClock && (data.fixRequestEventStaffId || data.fixRequestStaffShiftId) && (
        <StaffShiftClock
          eventStaffId={data.fixRequestEventStaffId}
          staffShiftId={data.fixRequestStaffShiftId}
          mode="none"
          enabled={data.clockEnabled}
          showFixLink
        />
      )}
    </div>
  );
}
