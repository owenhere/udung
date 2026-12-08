"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  addDays,
  addMonths,
  addWeeks,
  eachDayOfInterval,
  endOfDay,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfDay,
  startOfMonth,
  startOfWeek,
  subDays,
  subMonths,
  subWeeks,
} from "date-fns";
import { INTERVIEW_STATUSES, type InterviewStatus } from "@/types";
import { normalizeInterviewStatus } from "@/lib/interview-status";
import {
  TIMEZONE_OPTIONS,
  dateKeyInTimezone,
  formatDayInTimezone,
  formatTimeInTimezone,
  minutesFromMidnightInTimezone,
  parseDateTimeInTimezone,
  persistCalendarTimezone,
  interviewInstant,
  readCalendarTimezone,
  timezoneLabel,
  writeCalendarTimezone,
} from "@/lib/timezones";
import { ExternalHref } from "@/components/LinkifiedText";
import { RichNotesView } from "@/components/RichNotesView";
import { htmlToPlain } from "@/lib/rich-notes";
import { downloadTextFile } from "@/lib/downloadTextFile";
import {
  buildJobDescriptionPlainText,
  jobDescriptionFilename,
} from "@/lib/jobDescriptionTxt";
import {
  calendarColorText,
  profileCalendarColor,
} from "@/lib/calendar-profile-color";

export type CalendarInterview = {
  _id: string;
  title: string;
  startsAt: string;
  endsAt?: string | null;
  timezone: string;
  absoluteTimes?: boolean;
  company?: string;
  status: string;
  assigneeUserId?: string;
  assigneeName?: string | null;
  profileName?: string | null;
  calendarColor?: string | null;
  profileId?: string | null;
  details?: string;
  jobLink?: string;
  jobTitle?: string;
  round?: number;
  roundCount?: number;
};

export type CalendarUnavailable = {
  _id: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  absoluteTimes?: boolean;
  userId: string;
  userName?: string | null;
};

export type CreateRange = { startsAt: Date; endsAt: Date };
export type CalendarCreateMode = "interview" | "unavailable";

type Props = {
  interviews: CalendarInterview[];
  unavailable?: CalendarUnavailable[];
  detailHref: (id: string) => string;
  canCreate?: boolean;
  canCreateUnavailable?: boolean;
  createMode?: CalendarCreateMode;
  onCreateModeChange?: (mode: CalendarCreateMode) => void;
  /** Prefer range create (drag or slot). */
  onCreateRange?: (range: CreateRange) => void;
  onCreateUnavailableRange?: (range: CreateRange) => void;
  /** @deprecated use onCreateRange */
  onCreateAt?: (startsAt: Date) => void;
  /** Lift cursor so parent can refetch a matching range. */
  cursor?: Date;
  onCursorChange?: (d: Date) => void;
  onDeleteInterview?: (id: string) => void;
  onDeleteUnavailable?: (id: string) => void;
};

type ViewMode = "day" | "week" | "month" | "agenda";

const DEFAULT_DAY_START = 0;
const DEFAULT_DAY_END = 24;
const PX_PER_MIN_BASE = 1.1;
/** Vertical gap between stacked day/week events (px). */
const EVENT_STACK_GAP_PX = 4;
function HoverSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1 border-t border-zinc-100 pt-2 dark:border-zinc-800">
      <div className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
        {title}
      </div>
      <div className="text-xs text-zinc-700 dark:text-zinc-300">{children}</div>
    </div>
  );
}

function statusColor(status: string) {
  const s = normalizeInterviewStatus(status);
  if (s === "pass")
    return "bg-emerald-500/90 text-white hover:bg-emerald-500";
  if (s === "failed") return "bg-red-500/90 text-white hover:bg-red-500";
  return "bg-blue-500/90 text-white hover:bg-blue-500";
}

function eventFill(ev: CalendarInterview) {
  const bg = profileCalendarColor(ev.profileId, ev.calendarColor);
  return { backgroundColor: bg, color: calendarColorText(bg) };
}

function firstName(name?: string | null) {
  const t = (name || "").trim();
  if (!t) return "";
  return t.split(/\s+/)[0];
}

function callerProfileLine(ev: CalendarInterview) {
  const caller = ev.assigneeName || "Unassigned";
  const profile = firstName(ev.profileName);
  return profile ? `${caller} · ${profile}` : caller;
}

function statusChip(status: string) {
  const s = normalizeInterviewStatus(status);
  if (s === "pass")
    return "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200";
  if (s === "failed")
    return "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200";
  return "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200";
}

function eventStart(ev: CalendarInterview | CalendarUnavailable): Date {
  return interviewInstant(ev.startsAt, ev.timezone, ev.absoluteTimes);
}

function eventEnd(ev: CalendarInterview | CalendarUnavailable): Date {
  if ("endsAt" in ev && ev.endsAt) {
    return interviewInstant(ev.endsAt, ev.timezone, ev.absoluteTimes);
  }
  return new Date(eventStart(ev).getTime() + 60 * 60 * 1000);
}

function minutesSinceDayStart(d: Date, dayStartHour: number, timeZone: string) {
  return minutesFromMidnightInTimezone(d, timeZone) - dayStartHour * 60;
}

type TimedEventLayout<T extends CalendarInterview | CalendarUnavailable> = {
  ev: T;
  top: number;
  height: number;
};

function layoutTimedEvents<T extends CalendarInterview | CalendarUnavailable>(
  events: T[],
  dayStartHour: number,
  displayTimezone: string,
  pxPerMin: number,
  gridHeight: number
): TimedEventLayout<T>[] {
  const sorted = [...events].sort(
    (a, b) => +eventStart(a) - +eventStart(b) || +eventEnd(a) - +eventEnd(b)
  );
  const out: TimedEventLayout<T>[] = [];

  for (const ev of sorted) {
    const start = eventStart(ev);
    const end = eventEnd(ev);
    let top = minutesSinceDayStart(start, dayStartHour, displayTimezone) * pxPerMin;
    let height = Math.max(20, ((+end - +start) / 60000) * pxPerMin);

    if (top < 0) {
      height += top;
      top = 0;
    }
    if (top + height > gridHeight) height = gridHeight - top;
    if (height < 18) continue;

    for (const prev of out) {
      const prevBottom = prev.top + prev.height;
      if (top < prevBottom + EVENT_STACK_GAP_PX) {
        const newTop = prevBottom + EVENT_STACK_GAP_PX;
        if (top < newTop) {
          const shift = newTop - top;
          top = newTop;
          height = Math.max(18, height - shift);
        }
      }
    }

    if (top + height > gridHeight) height = gridHeight - top;
    if (height < 18) continue;

    out.push({ ev, top, height });
  }

  return out;
}

type HoverPreview = {
  ev: CalendarInterview;
  anchor: { top: number; bottom: number; left: number; right: number };
};

const notesCache = new Map<string, string>();

function EventHoverCard({
  preview,
  detailHref,
  onEnter,
  onLeave,
  displayTimezone,
  onDelete,
}: {
  preview: HoverPreview;
  detailHref: (id: string) => string;
  onEnter: () => void;
  onLeave: () => void;
  displayTimezone: string;
  onDelete?: (id: string) => void;
}) {
  const { ev, anchor } = preview;
  const cardRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    maxHeight: number;
    ready: boolean;
  }>({ left: 0, top: 0, maxHeight: 360, ready: false });
  const [detailsHtml, setDetailsHtml] = useState(
    () => notesCache.get(ev._id) ?? ev.details ?? ""
  );
  const [jdDownloading, setJdDownloading] = useState(false);

  useEffect(() => {
    const cached = notesCache.get(ev._id);
    if (cached != null) {
      setDetailsHtml(cached);
      return;
    }
    if (typeof ev.details === "string") {
      notesCache.set(ev._id, ev.details);
      setDetailsHtml(ev.details);
      return;
    }
    let cancelled = false;
    fetch(`/api/interviews/${ev._id}`)
      .then((r) => r.json())
      .then((data) => {
        const html = typeof data.details === "string" ? data.details : "";
        notesCache.set(ev._id, html);
        if (!cancelled) setDetailsHtml(html);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ev._id, ev.details]);

  const start = eventStart(ev);
  const end = eventEnd(ev);
  const details = detailsHtml.trim();
  const jobLink = (ev.jobLink || "").trim();
  const roundLabel =
    ev.round && ev.roundCount
      ? `Round ${ev.round} of ${ev.roundCount}`
      : ev.round
        ? `Round ${ev.round}`
        : null;

  const handleDownloadJdTxt = async () => {
    if (jdDownloading) return;
    setJdDownloading(true);
    try {
      const res = await fetch(`/api/interviews/${ev._id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to load JD"
        );
      }
      const text = buildJobDescriptionPlainText({
        company: data.company ?? ev.company,
        jobTitle: data.jobTitle ?? ev.jobTitle,
        jobLink: data.jobLink ?? ev.jobLink,
        jobDescription: data.jobDescription,
      });
      downloadTextFile(
        text || "(No job description)",
        jobDescriptionFilename(data.company ?? ev.company)
      );
    } catch (e) {
      alert(e instanceof Error ? e.message : "JD download failed");
    } finally {
      setJdDownloading(false);
    }
  };

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;

    const pad = 8;
    const width = Math.min(480, window.innerWidth - pad * 2);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxHeight = Math.max(160, vh - pad * 2);

    // Measure natural height without the viewport cap.
    el.style.maxHeight = "none";
    const natural = el.offsetHeight;
    el.style.maxHeight = "";

    const height = Math.min(natural, maxHeight);

    let left = anchor.right + pad;
    if (left + width > vw - pad) {
      left = anchor.left - width - pad;
    }
    if (left < pad) left = pad;

    const spaceBelow = vh - pad - anchor.top;
    const spaceAbove = anchor.bottom - pad;
    let top: number;

    if (height <= spaceBelow) {
      top = anchor.top;
    } else if (height <= spaceAbove) {
      top = anchor.bottom - height;
    } else {
      top = Math.max(pad, vh - pad - height);
    }

    if (top < pad) top = pad;
    if (top + height > vh - pad) top = Math.max(pad, vh - pad - height);

    setPos({ left, top, maxHeight, ready: true });
  }, [anchor, ev._id, details, jobLink]);

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label="Interview preview"
      className="fixed z-[80] flex w-[min(30rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
      style={{
        left: pos.left,
        top: pos.top,
        maxHeight: pos.maxHeight,
        visibility: pos.ready ? "visible" : "hidden",
        pointerEvents: pos.ready ? "auto" : "none",
      }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onClick={(e) => e.stopPropagation()}
    >
      <div className={`h-1.5 shrink-0 ${statusColor(ev.status).split(" ")[0]}`} />
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {ev.title}
            </div>
            {roundLabel ? (
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                {roundLabel}
              </span>
            ) : null}
          </div>
          <div className="mt-1">
            <span
              className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${statusChip(ev.status)}`}
            >
              {normalizeInterviewStatus(ev.status)}
            </span>
          </div>
        </div>

        <HoverSection title="Meeting details">
          <div>
            {formatDayInTimezone(start, displayTimezone)} ·{" "}
            {formatTimeInTimezone(start, displayTimezone)} –{" "}
            {formatTimeInTimezone(end, displayTimezone)}{" "}
            {timezoneLabel(displayTimezone)}
          </div>
          {ev.timezone && ev.timezone !== displayTimezone ? (
            <div className="text-[11px] text-zinc-500">
              {formatTimeInTimezone(start, ev.timezone)} –{" "}
              {formatTimeInTimezone(end, ev.timezone)}{" "}
              {timezoneLabel(ev.timezone)}
            </div>
          ) : null}
          {ev.company ? <div className="mt-1">{ev.company}</div> : null}
          {ev.jobTitle ? (
            <div className="text-zinc-500">{ev.jobTitle}</div>
          ) : null}
          <div className="mt-1">
            Caller: {ev.assigneeName || "Unassigned"}
            {firstName(ev.profileName) ? ` · ${firstName(ev.profileName)}` : ""}
          </div>
        </HoverSection>

        {jobLink ? (
          <HoverSection title="Job posting">
            <ExternalHref href={jobLink} className="block cursor-pointer break-all text-blue-600 underline hover:text-blue-700 dark:text-blue-400">
              {jobLink}
            </ExternalHref>
          </HoverSection>
        ) : null}

        {details ? (
          <HoverSection title="Notes">
            <RichNotesView html={details} />
          </HoverSection>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Link
            href={detailHref(ev._id)}
            className="inline-flex text-xs font-medium text-zinc-700 underline hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100"
          >
            Open details
          </Link>
          <button
            type="button"
            disabled={jdDownloading}
            className="text-xs font-medium text-zinc-700 underline hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-300 dark:hover:text-zinc-100"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void handleDownloadJdTxt();
            }}
          >
            {jdDownloading ? "Downloading JD…" : "Download JD as TXT"}
          </button>
          {onDelete ? (
            <button
              type="button"
              className="text-xs font-medium text-red-600 hover:underline dark:text-red-400"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onDelete(ev._id);
              }}
            >
              Delete
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function InterviewCalendar({
  interviews,
  unavailable = [],
  detailHref,
  canCreate = false,
  canCreateUnavailable = false,
  createMode = "interview",
  onCreateModeChange,
  onCreateRange,
  onCreateUnavailableRange,
  onCreateAt,
  cursor: controlledCursor,
  onCursorChange,
  onDeleteInterview,
  onDeleteUnavailable,
}: Props) {
  const router = useRouter();
  const [view, setView] = useState<ViewMode>("week");
  const [internalCursor, setInternalCursor] = useState(() => new Date());
  const cursor = controlledCursor ?? internalCursor;
  const setCursor = (d: Date | ((prev: Date) => Date)) => {
    const next = typeof d === "function" ? d(cursor) : d;
    if (onCursorChange) onCursorChange(next);
    else setInternalCursor(next);
  };

  const [dayStartHour, setDayStartHour] = useState(DEFAULT_DAY_START);
  const [dayEndHour, setDayEndHour] = useState(DEFAULT_DAY_END);
  const [now, setNow] = useState(() => new Date());
  const gridScrollRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [statusFilter, setStatusFilter] = useState<Set<InterviewStatus>>(
    () => new Set(INTERVIEW_STATUSES)
  );
  const [companyQuery, setCompanyQuery] = useState("");
  const [jumpDate, setJumpDate] = useState("");
  const [displayTimezone, setDisplayTimezone] = useState("America/New_York");

  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setDisplayTimezone(readCalendarTimezone());
    fetch("/api/me")
      .then((r) => r.json())
      .then((data) => {
        if (typeof data.calendarTimezone === "string" && data.calendarTimezone) {
          setDisplayTimezone(data.calendarTimezone);
          writeCalendarTimezone(data.calendarTimezone);
        }
      })
      .catch(() => {});
  }, []);

  // Drag-select state for day/week
  const dragRef = useRef<{
    dayKey: string;
    startMin: number;
    endMin: number;
  } | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    dayKey: string;
    startMin: number;
    endMin: number;
  } | null>(null);
  const [hoverPreview, setHoverPreview] = useState<HoverPreview | null>(null);
  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHoverSoon = () => {
    if (hoverCloseTimer.current) clearTimeout(hoverCloseTimer.current);
    hoverCloseTimer.current = setTimeout(() => setHoverPreview(null), 400);
  };

  const keepHoverOpen = () => {
    if (hoverCloseTimer.current) {
      clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  };

  const showEventHover = (ev: CalendarInterview, el: HTMLElement) => {
    keepHoverOpen();
    const rect = el.getBoundingClientRect();
    setHoverPreview({
      ev,
      anchor: {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
      },
    });
  };

  useEffect(() => {
    return () => {
      if (hoverCloseTimer.current) clearTimeout(hoverCloseTimer.current);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHoverPreview(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    // Hide preview when scrolling the calendar grid
    setHoverPreview(null);
  }, [view, cursor]);

  const pxPerMin = PX_PER_MIN_BASE * zoom;
  const totalMinutes = Math.max(60, (dayEndHour - dayStartHour) * 60);
  const gridHeight = totalMinutes * pxPerMin;
  const nowMinutesFromStart =
    minutesFromMidnightInTimezone(now, displayTimezone) - dayStartHour * 60;
  const showNowLine =
    nowMinutesFromStart >= 0 && nowMinutesFromStart <= totalMinutes;

  useEffect(() => {
    if (view !== "day" && view !== "week") return;
    const mins =
      minutesFromMidnightInTimezone(new Date(), displayTimezone) - dayStartHour * 60;
    if (mins < 0 || mins > totalMinutes) return;
    const top = Math.max(0, mins * pxPerMin - 96);
    const id = window.requestAnimationFrame(() => {
      gridScrollRef.current?.scrollTo({ top });
    });
    return () => window.cancelAnimationFrame(id);
  }, [view, displayTimezone, dayStartHour, totalMinutes, pxPerMin]);

  const filtered = useMemo(() => {
    const q = companyQuery.trim().toLowerCase();
    return interviews.filter((iv) => {
      const st = normalizeInterviewStatus(iv.status);
      if (!statusFilter.has(st)) return false;
      if (q) {
        const hay = `${iv.company ?? ""} ${iv.title ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [interviews, statusFilter, companyQuery]);

  const byDay = useMemo(() => {
    const map = new Map<string, CalendarInterview[]>();
    for (const iv of filtered) {
      const key = dateKeyInTimezone(eventStart(iv), displayTimezone);
      const list = map.get(key) ?? [];
      list.push(iv);
      map.set(key, list);
    }
    for (const [, list] of map) {
      list.sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt));
    }
    return map;
  }, [filtered, displayTimezone]);

  const unavailableByDay = useMemo(() => {
    const map = new Map<string, CalendarUnavailable[]>();
    for (const block of unavailable) {
      const key = dateKeyInTimezone(eventStart(block), displayTimezone);
      const list = map.get(key) ?? [];
      list.push(block);
      map.set(key, list);
    }
    for (const [, list] of map) {
      list.sort((a, b) => +eventStart(a) - +eventStart(b));
    }
    return map;
  }, [unavailable, displayTimezone]);

  const dragCreates =
    (createMode === "unavailable" && canCreateUnavailable) ||
    (createMode === "interview" && canCreate);

  const weekStart = startOfWeek(cursor);
  const weekDays = eachDayOfInterval({ start: weekStart, end: endOfWeek(cursor) });
  const monthStart = startOfMonth(cursor);
  const monthDays = eachDayOfInterval({
    start: startOfWeek(monthStart),
    end: endOfWeek(endOfMonth(cursor)),
  });
  const dayColumn = [startOfDay(cursor)];

  const goPrev = () => {
    if (view === "month") setCursor(subMonths(cursor, 1));
    else if (view === "week") setCursor(subWeeks(cursor, 1));
    else if (view === "day") setCursor(subDays(cursor, 1));
    else setCursor(subWeeks(cursor, 1));
  };
  const goNext = () => {
    if (view === "month") setCursor(addMonths(cursor, 1));
    else if (view === "week") setCursor(addWeeks(cursor, 1));
    else if (view === "day") setCursor(addDays(cursor, 1));
    else setCursor(addWeeks(cursor, 1));
  };
  const goToday = () => setCursor(new Date());

  const emitCreate = (startsAt: Date, endsAt?: Date) => {
    const end =
      endsAt && endsAt > startsAt
        ? endsAt
        : new Date(startsAt.getTime() + 60 * 60 * 1000);
    const range = { startsAt, endsAt: end };
    if (createMode === "unavailable" && canCreateUnavailable) {
      onCreateUnavailableRange?.(range);
      return;
    }
    if (onCreateRange) onCreateRange(range);
    else if (onCreateAt) onCreateAt(startsAt);
  };

  const toggleStatus = (s: InterviewStatus) => {
    setStatusFilter((prev) => {
      const next = new Set(prev);
      if (next.has(s)) {
        if (next.size > 1) next.delete(s);
      } else next.add(s);
      return next;
    });
  };

  const minFromClientY = (el: HTMLElement, clientY: number) => {
    const rect = el.getBoundingClientRect();
    const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
    const raw = Math.round(y / pxPerMin / 15) * 15; // 15-min snap
    return Math.max(0, Math.min(totalMinutes - 15, raw));
  };

  const dateFromDayAndMin = (day: Date, minFromStart: number) => {
    const total = dayStartHour * 60 + minFromStart;
    const hh = Math.floor(total / 60);
    const mm = total % 60;
    const local = `${format(day, "yyyy-MM-dd")}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    const parsed = parseDateTimeInTimezone(local, displayTimezone);
    return Number.isNaN(parsed.getTime()) ? startOfDay(day) : parsed;
  };

  const onGridPointerDown = (day: Date, e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragCreates) return;
    if ((e.target as HTMLElement).closest("[data-event]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const startMin = minFromClientY(e.currentTarget, e.clientY);
    const dayKey = format(day, "yyyy-MM-dd");
    dragRef.current = { dayKey, startMin, endMin: startMin + 60 };
    setDragPreview({ ...dragRef.current });
  };

  const onGridPointerMove = (day: Date, e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dayKey = format(day, "yyyy-MM-dd");
    if (dragRef.current.dayKey !== dayKey) return;
    const endMin = minFromClientY(e.currentTarget, e.clientY);
    dragRef.current = {
      ...dragRef.current,
      endMin: Math.max(endMin, dragRef.current.startMin + 15),
    };
    setDragPreview({ ...dragRef.current });
  };

  const onGridPointerUp = (day: Date) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragPreview(null);
    if (!drag || !dragCreates) return;
    const a = Math.min(drag.startMin, drag.endMin);
    const b = Math.max(drag.startMin, drag.endMin);
    const startsAt = dateFromDayAndMin(day, a);
    const endsAt = dateFromDayAndMin(day, b);
    emitCreate(startsAt, endsAt);
  };

  const titleLabel = (() => {
    if (view === "month") return format(cursor, "MMMM yyyy");
    if (view === "day") return format(cursor, "EEEE, MMM d, yyyy");
    if (view === "agenda") return `Agenda · ${format(cursor, "MMM d, yyyy")}`;
    return `${format(weekStart, "MMM d")} – ${format(addDays(weekStart, 6), "MMM d, yyyy")}`;
  })();

  const hourLabels = Array.from(
    { length: dayEndHour - dayStartHour + 1 },
    (_, i) => dayStartHour + i
  );

  const renderTimedColumn = (day: Date) => {
    const key = format(day, "yyyy-MM-dd");
    const events = byDay.get(key) ?? [];
    const busy = unavailableByDay.get(key) ?? [];
    const preview =
      dragPreview && dragPreview.dayKey === key ? dragPreview : null;
    const previewIsUnavailable = createMode === "unavailable";

    return (
      <div
        key={key}
        className={`relative border-r border-zinc-100 dark:border-zinc-800 ${
          dragCreates ? "cursor-crosshair" : ""
        }`}
        style={{ height: gridHeight }}
        onPointerDown={(e) => onGridPointerDown(day, e)}
        onPointerMove={(e) => onGridPointerMove(day, e)}
        onPointerUp={() => onGridPointerUp(day)}
        onPointerCancel={() => {
          dragRef.current = null;
          setDragPreview(null);
        }}
      >
        {/* hour lines */}
        {hourLabels.map((h) => {
          const top = (h - dayStartHour) * 60 * pxPerMin;
          return (
            <div
              key={h}
              className="pointer-events-none absolute right-0 left-0 border-t border-zinc-100 dark:border-zinc-800/80"
              style={{ top }}
            />
          );
        })}

        {showNowLine && isSameDay(day, now) ? (
          <div
            className="pointer-events-none absolute right-0 left-0 z-10"
            style={{ top: nowMinutesFromStart * pxPerMin }}
          >
            <div className="relative border-t-2 border-red-500">
              <div className="absolute -top-[5px] -left-[5px] h-[10px] w-[10px] rounded-full bg-red-500" />
            </div>
          </div>
        ) : null}

        {layoutTimedEvents(
          busy,
          dayStartHour,
          displayTimezone,
          pxPerMin,
          gridHeight
        ).map(({ ev, top, height }) => (
          <button
            key={`u-${ev._id}`}
            type="button"
            data-event
            title="Unavailable — click to delete"
            onClick={(e) => {
              e.stopPropagation();
              onDeleteUnavailable?.(ev._id);
            }}
            className="absolute right-1.5 left-1.5 z-[9] overflow-hidden rounded-md border border-zinc-400/50 px-1.5 py-0.5 text-left text-[11px] font-medium text-zinc-700 shadow-sm dark:border-zinc-500/40 dark:text-zinc-200"
            style={{
              top,
              height,
              background:
                "repeating-linear-gradient(-45deg, rgba(113,113,122,0.35), rgba(113,113,122,0.35) 6px, rgba(82,82,91,0.45) 6px, rgba(82,82,91,0.45) 12px)",
            }}
          >
            <div className="truncate leading-tight">Unavailable</div>
            <div className="truncate text-[10px] opacity-90">
              {ev.userName || "Caller"}
            </div>
          </button>
        ))}

        {layoutTimedEvents(
          events,
          dayStartHour,
          displayTimezone,
          pxPerMin,
          gridHeight
        ).map(({ ev, top, height }) => (
            <button
              key={ev._id}
              type="button"
              data-event
              onClick={(e) => {
                e.stopPropagation();
                setHoverPreview(null);
                router.push(detailHref(ev._id));
              }}
              onMouseEnter={(e) => showEventHover(ev, e.currentTarget)}
              onMouseLeave={clearHoverSoon}
              className="absolute right-1.5 left-1.5 z-10 overflow-hidden rounded-md border border-white/25 px-1.5 py-0.5 text-left text-[11px] font-medium shadow-sm"
              style={{ top, height, ...eventFill(ev) }}
            >
              <div className="truncate leading-tight">
                {ev.round ? `R${ev.round} · ` : ""}
                {ev.title}
              </div>
              <div className="truncate text-[10px] opacity-90">
                {callerProfileLine(ev)}
              </div>
            </button>
          ))}

        {preview && (
          <div
            className={`pointer-events-none absolute right-1 left-1 z-20 rounded-md border-2 border-dashed ${
              previewIsUnavailable
                ? "border-zinc-500 bg-zinc-500/20"
                : "border-blue-400 bg-blue-400/20"
            }`}
            style={{
              top: Math.min(preview.startMin, preview.endMin) * pxPerMin,
              height:
                Math.abs(preview.endMin - preview.startMin) * pxPerMin || 20,
            }}
          />
        )}
      </div>
    );
  };

  const agendaItems = useMemo(() => {
    const from = startOfDay(cursor);
    const to = endOfDay(addDays(cursor, 30));
    return filtered
      .filter((iv) => {
        const t = +eventStart(iv);
        return t >= +from && t <= +to;
      })
      .sort((a, b) => +eventStart(a) - +eventStart(b));
  }, [filtered, cursor]);

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 border-b border-zinc-200 px-3 py-3 dark:border-zinc-700 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={goPrev}
              className="rounded-md px-2 py-1 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={goToday}
              className="rounded-md px-3 py-1 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              Today
            </button>
            <button
              type="button"
              onClick={goNext}
              className="rounded-md px-2 py-1 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              ›
            </button>
            <h2 className="ml-1 text-base font-semibold text-zinc-900 sm:text-lg dark:text-zinc-100">
              {titleLabel}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canCreate && canCreateUnavailable && onCreateModeChange ? (
              <div className="flex rounded-md border border-zinc-300 dark:border-zinc-600">
                <button
                  type="button"
                  onClick={() => onCreateModeChange("interview")}
                  className={`px-2.5 py-1.5 text-xs sm:text-sm ${
                    createMode === "interview"
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-600 hover:bg-zinc-50 dark:text-zinc-400 dark:hover:bg-zinc-800"
                  }`}
                >
                  Interview
                </button>
                <button
                  type="button"
                  onClick={() => onCreateModeChange("unavailable")}
                  className={`px-2.5 py-1.5 text-xs sm:text-sm ${
                    createMode === "unavailable"
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-600 hover:bg-zinc-50 dark:text-zinc-400 dark:hover:bg-zinc-800"
                  }`}
                >
                  Unavailable
                </button>
              </div>
            ) : null}
            {dragCreates && (
              <button
                type="button"
                onClick={() => {
                  const s = new Date();
                  s.setMinutes(0, 0, 0);
                  s.setHours(s.getHours() + 1);
                  emitCreate(s);
                }}
                className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
              >
                {createMode === "unavailable" ? "+ Unavailable" : "+ Create"}
              </button>
            )}
            <div className="flex rounded-md border border-zinc-300 dark:border-zinc-600">
              {(["day", "week", "month", "agenda"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  className={`px-2.5 py-1.5 text-xs capitalize sm:text-sm ${
                    view === v
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-600 hover:bg-zinc-50 dark:text-zinc-400 dark:hover:bg-zinc-800"
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Flexible controls */}
        <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
          <input
            type="date"
            value={jumpDate}
            onChange={(e) => {
              setJumpDate(e.target.value);
              if (e.target.value) {
                const d = new Date(e.target.value + "T12:00:00");
                if (!Number.isNaN(d.getTime())) setCursor(d);
              }
            }}
            className="rounded-md border border-zinc-300 px-2 py-1 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
            title="Jump to date"
          />
          <input
            type="search"
            value={companyQuery}
            onChange={(e) => setCompanyQuery(e.target.value)}
            placeholder="Filter company / title…"
            className="min-w-[160px] flex-1 rounded-md border border-zinc-300 px-2 py-1 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
          />
          <div className="flex items-center gap-1">
            {INTERVIEW_STATUSES.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => toggleStatus(s)}
                className={`rounded-full px-2 py-0.5 capitalize ${
                  statusFilter.has(s)
                    ? statusChip(s)
                    : "bg-zinc-100 text-zinc-400 line-through dark:bg-zinc-800"
                }`}
              >
                {s}
              </button>
            ))}
          </div>
            <label className="flex items-center gap-1 text-zinc-500">
              Timezone
              <select
                value={displayTimezone}
                onChange={(e) => {
                  const tz = e.target.value;
                  setDisplayTimezone(tz);
                  void persistCalendarTimezone(tz);
                }}
                className="max-w-[13rem] rounded border border-zinc-300 px-1 py-0.5 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                title="Calendar timezone is saved to your account"
              >
                {TIMEZONE_OPTIONS.some((t) => t.value === displayTimezone) ? null : (
                  <option value={displayTimezone}>{displayTimezone}</option>
                )}
                {TIMEZONE_OPTIONS.map((tz) => (
                  <option key={tz.value} value={tz.value}>
                    {tz.label}
                  </option>
                ))}
              </select>
            </label>
            {(view === "day" || view === "week") && (
            <>
              <label className="flex items-center gap-1 text-zinc-500">
                Hours
                <select
                  value={dayStartHour}
                  onChange={(e) => setDayStartHour(Number(e.target.value))}
                  className="rounded border border-zinc-300 px-1 py-0.5 dark:border-zinc-600 dark:bg-zinc-800"
                >
                  {Array.from({ length: 24 }, (_, i) => i).map((h) => (
                    <option key={h} value={h}>
                      {format(new Date(2000, 0, 1, h), "h a")}
                    </option>
                  ))}
                </select>
                –
                <select
                  value={dayEndHour}
                  onChange={(e) =>
                    setDayEndHour(Math.max(Number(e.target.value), dayStartHour + 1))
                  }
                  className="rounded border border-zinc-300 px-1 py-0.5 dark:border-zinc-600 dark:bg-zinc-800"
                >
                  {Array.from({ length: 25 - dayStartHour }, (_, i) => dayStartHour + 1 + i)
                    .filter((h) => h <= 24)
                    .map((h) => (
                    <option key={h} value={h}>
                      {format(new Date(2000, 0, 1, h % 24), "h a")}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1 text-zinc-500">
                Zoom
                <input
                  type="range"
                  min={0.7}
                  max={1.8}
                  step={0.1}
                  value={zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                  className="w-20"
                />
              </label>
            </>
          )}
        </div>
        {dragCreates && (view === "day" || view === "week") && (
          <p className="text-[11px] text-zinc-500">
            {createMode === "unavailable"
              ? "Drag on the grid to mark unavailable time (15‑min snap). Click a striped block to remove it."
              : "Drag on the grid to create a timed interview (15‑min snap). Hover an event for meeting info · click to open."}
          </p>
        )}
      </div>

      {/* Body */}
      {view === "month" && (
        <div className="grid grid-cols-7">
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
            <div
              key={d}
              className="border-b border-zinc-100 px-2 py-2 text-center text-xs font-medium text-zinc-500 dark:border-zinc-800"
            >
              {d}
            </div>
          ))}
          {monthDays.map((day) => {
            const key = format(day, "yyyy-MM-dd");
            const events = byDay.get(key) ?? [];
            const busy = unavailableByDay.get(key) ?? [];
            const inMonth = isSameMonth(day, cursor);
            const today = isSameDay(day, new Date());
            return (
              <div
                key={key}
                className={`group min-h-[100px] border-b border-r border-zinc-100 p-1.5 dark:border-zinc-800 ${
                  inMonth ? "bg-white dark:bg-zinc-900" : "bg-zinc-50 dark:bg-zinc-950/50"
                } ${dragCreates ? "cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800/40" : ""}`}
                onClick={(e) => {
                  if (!dragCreates) return;
                  if ((e.target as HTMLElement).closest("[data-event]")) return;
                  const s = startOfDay(day);
                  s.setHours(10, 0, 0, 0);
                  emitCreate(s);
                }}
                onDoubleClick={() => {
                  setCursor(day);
                  setView("day");
                }}
              >
                <div className="mb-1 flex items-center justify-between">
                  <button
                    type="button"
                    data-event
                    onClick={(e) => {
                      e.stopPropagation();
                      setCursor(day);
                      setView("day");
                    }}
                    className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs ${
                      today
                        ? "bg-blue-600 text-white"
                        : inMonth
                          ? "text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200"
                          : "text-zinc-400"
                    }`}
                  >
                    {format(day, "d")}
                  </button>
                </div>
                <div className="flex flex-col gap-1">
                  {busy.slice(0, 2).map((block) => (
                    <button
                      key={`u-${block._id}`}
                      type="button"
                      data-event
                      title="Unavailable — click to delete"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteUnavailable?.(block._id);
                      }}
                      className="truncate rounded border border-zinc-400/40 bg-zinc-200/80 px-1 py-0.5 text-left text-[11px] font-medium text-zinc-700 dark:bg-zinc-700/60 dark:text-zinc-200"
                    >
                      Busy · {block.userName || "Caller"}
                    </button>
                  ))}
                  {events.slice(0, Math.max(1, 4 - Math.min(2, busy.length))).map((ev) => (
                    <button
                      key={ev._id}
                      type="button"
                      data-event
                      onClick={(e) => {
                        e.stopPropagation();
                        setHoverPreview(null);
                        router.push(detailHref(ev._id));
                      }}
                      onMouseEnter={(e) => showEventHover(ev, e.currentTarget)}
                      onMouseLeave={clearHoverSoon}
                      className="truncate rounded px-1 py-0.5 text-left text-[11px] font-medium"
                      style={eventFill(ev)}
                    >
                      {ev.round ? `R${ev.round} ` : ""}
                      {ev.title}
                      {` · ${callerProfileLine(ev)}`}
                    </button>
                  ))}
                  {events.length + busy.length > 4 && (
                    <span className="px-1 text-[10px] text-zinc-500">
                      +{events.length + busy.length - 4} more
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {(view === "week" || view === "day") && (
        <div className="overflow-auto" style={{ maxHeight: "70vh" }} ref={gridScrollRef}>
          <div
            className="grid min-w-[640px]"
            style={{
              gridTemplateColumns:
                view === "day" ? "56px 1fr" : "56px repeat(7, minmax(0, 1fr))",
            }}
          >
            <div className="sticky top-0 z-20 border-b border-zinc-100 bg-white dark:border-zinc-800 dark:bg-zinc-900" />
            {(view === "day" ? dayColumn : weekDays).map((day) => (
              <div
                key={day.toISOString()}
                className="sticky top-0 z-20 border-b border-r border-zinc-100 bg-white px-1 py-2 text-center dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="text-xs text-zinc-500">{format(day, "EEE")}</div>
                <button
                  type="button"
                  onClick={() => {
                    setCursor(day);
                    setView("day");
                  }}
                  className={`mx-auto mt-0.5 flex h-7 w-7 items-center justify-center rounded-full text-sm ${
                    isSameDay(day, new Date())
                      ? "bg-blue-600 text-white"
                      : "text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200"
                  }`}
                >
                  {format(day, "d")}
                </button>
              </div>
            ))}

            <div className="relative" style={{ height: gridHeight }}>
              {hourLabels.map((h) => (
                <div
                  key={h}
                  className="absolute right-1 left-0 text-right text-[10px] text-zinc-400"
                  style={{ top: (h - dayStartHour) * 60 * pxPerMin - 6 }}
                >
                  {format(new Date(2000, 0, 1, h % 24), "h a")}
                </div>
              ))}
            </div>
            {(view === "day" ? dayColumn : weekDays).map((day) => renderTimedColumn(day))}
          </div>
        </div>
      )}

      {view === "agenda" && (
        <div className="max-h-[70vh] divide-y divide-zinc-100 overflow-y-auto dark:divide-zinc-800">
          {agendaItems.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-zinc-500">
              No interviews in the next 30 days for current filters.
            </p>
          ) : (
            agendaItems.map((ev) => {
              const start = eventStart(ev);
              const end = eventEnd(ev);
              const detailPreview = htmlToPlain(ev.details || "");
              return (
                <Link
                  key={ev._id}
                  href={detailHref(ev._id)}
                  className="flex flex-wrap items-start gap-3 px-4 py-3 hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
                  onMouseEnter={(e) => showEventHover(ev, e.currentTarget)}
                  onMouseLeave={clearHoverSoon}
                >
                  <div className="w-28 shrink-0 text-sm text-zinc-600 dark:text-zinc-400">
                    <div className="font-medium text-zinc-900 dark:text-zinc-100">
                      {formatDayInTimezone(start, displayTimezone)}
                    </div>
                    <div className="text-xs">
                      {formatTimeInTimezone(start, displayTimezone)} –{" "}
                      {formatTimeInTimezone(end, displayTimezone)}
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-zinc-900 dark:text-zinc-100">
                      {ev.round ? `R${ev.round} · ` : ""}
                      {ev.title}
                    </div>
                    <div className="text-xs text-zinc-500">
                      {callerProfileLine(ev)} · {timezoneLabel(ev.timezone)}
                      {ev.round && ev.roundCount
                        ? ` · Round ${ev.round} of ${ev.roundCount}`
                        : ""}
                    </div>
                    {detailPreview ? (
                      <div className="mt-1 line-clamp-2 text-xs text-zinc-500">
                        {detailPreview}
                      </div>
                    ) : null}
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs capitalize ${statusChip(ev.status)}`}
                  >
                    {normalizeInterviewStatus(ev.status)}
                  </span>
                </Link>
              );
            })
          )}
        </div>
      )}

      {hoverPreview ? (
        <EventHoverCard
          preview={hoverPreview}
          detailHref={detailHref}
          onEnter={keepHoverOpen}
          onLeave={clearHoverSoon}
          displayTimezone={displayTimezone}
          onDelete={onDeleteInterview}
        />
      ) : null}
    </div>
  );
}
