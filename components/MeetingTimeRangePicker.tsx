"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  addDays,
  addMonths,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subMonths,
} from "date-fns";
import {
  formatLocalDateTime,
  parseLocalDateTime,
} from "@/components/DateTimePicker";

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function partsToDate(parts: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}) {
  return new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

export function addMinutesToLocal(value: string, minutes: number): string {
  const p = parseLocalDateTime(value);
  if (!p) return value;
  const d = partsToDate(p);
  d.setMinutes(d.getMinutes() + minutes);
  return formatLocalDateTime({
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes(),
  });
}

function formatDateLabel(value: string) {
  const p = parseLocalDateTime(value);
  if (!p) return "Pick date";
  return format(new Date(p.year, p.month - 1, p.day), "MMM d, yyyy");
}

function defaultParts(minuteStep: number) {
  const n = new Date();
  return {
    year: n.getFullYear(),
    month: n.getMonth() + 1,
    day: n.getDate(),
    hour: n.getHours(),
    minute: Math.floor(n.getMinutes() / minuteStep) * minuteStep,
  };
}

type Props = {
  startValue: string;
  endValue: string;
  onStartChange: (next: string) => void;
  onEndChange: (next: string) => void;
  /** Minutes after start when start changes (default 30). */
  durationMinutes?: number;
  minuteStep?: number;
  label?: string;
};

const pillBtn =
  "rounded-full border border-transparent bg-zinc-100 px-3 py-1.5 text-sm text-zinc-900 transition hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700";
const pillBtnActive =
  "rounded-full border border-blue-500 bg-blue-50 px-3 py-1.5 text-sm text-blue-700 dark:border-blue-400 dark:bg-blue-950/50 dark:text-blue-200";

function TimeMenu({
  value,
  onChange,
  minuteStep,
}: {
  value: string;
  onChange: (next: string) => void;
  minuteStep: number;
}) {
  const parts = parseLocalDateTime(value) ?? defaultParts(minuteStep);
  const minutes = useMemo(() => {
    const list: number[] = [];
    for (let m = 0; m < 60; m += minuteStep) list.push(m);
    if (!list.includes(parts.minute)) list.push(parts.minute);
    return list.sort((a, b) => a - b);
  }, [minuteStep, parts.minute]);

  const updateTime = (hour: number, minute: number) => {
    onChange(formatLocalDateTime({ ...parts, hour, minute }));
  };

  return (
    <select
      aria-label="Time"
      value={`${parts.hour}:${parts.minute}`}
      onChange={(e) => {
        const [h, m] = e.target.value.split(":").map(Number);
        updateTime(h, m);
      }}
      className={`${pillBtn} cursor-pointer appearance-none pr-7`}
    >
      {Array.from({ length: 24 }, (_, hour) =>
        minutes.map((minute) => {
          const key = `${hour}:${minute}`;
          const ampm = hour >= 12 ? "pm" : "am";
          const h12 = hour % 12 || 12;
          const label =
            minute === 0 ? `${h12}${ampm}` : `${h12}:${pad(minute)}${ampm}`;
          return (
            <option key={key} value={key}>
              {label}
            </option>
          );
        })
      )}
    </select>
  );
}

function CalendarPopover({
  value,
  open,
  onClose,
  onSelect,
  anchorRef,
}: {
  value: string;
  open: boolean;
  onClose: () => void;
  onSelect: (day: Date) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const selected = useMemo(() => {
    const p = parseLocalDateTime(value);
    return p ? new Date(p.year, p.month - 1, p.day) : new Date();
  }, [value]);
  const [month, setMonth] = useState(() => startOfMonth(selected));

  useEffect(() => {
    if (open) setMonth(startOfMonth(selected));
  }, [open, selected]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || anchorRef.current?.contains(t)) return;
      onClose();
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open, onClose, anchorRef]);

  if (!open) return null;

  const start = startOfWeek(startOfMonth(month));
  const end = endOfWeek(endOfMonth(month));
  const days: Date[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);

  return (
    <div
      ref={popRef}
      className="absolute top-full left-0 z-50 mt-2 w-[17.5rem] rounded-xl border border-zinc-200 bg-white p-3 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
    >
      <div className="mb-2 flex items-center justify-between">
        <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {format(month, "MMMM yyyy")}
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setMonth((m) => subMonths(m, 1))}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label="Previous month"
          >
            ‹
          </button>
          <button
            type="button"
            onClick={() => setMonth((m) => addMonths(m, 1))}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label="Next month"
          >
            ›
          </button>
        </div>
      </div>
      <div className="mb-1 grid grid-cols-7 text-center text-[10px] font-medium text-zinc-500">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
          <div key={`${d}-${i}`}>{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-0.5">
        {days.map((day) => {
          const inMonth = isSameMonth(day, month);
          const isSelected = isSameDay(day, selected);
          const isToday = isSameDay(day, new Date());
          return (
            <button
              key={day.toISOString()}
              type="button"
              onClick={() => {
                onSelect(day);
                onClose();
              }}
              className={`flex h-8 w-8 items-center justify-center rounded-full text-sm ${
                isSelected
                  ? "bg-blue-600 font-semibold text-white"
                  : isToday
                    ? "bg-blue-100 font-medium text-blue-700 dark:bg-blue-900/40 dark:text-blue-200"
                    : inMonth
                      ? "text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      : "text-zinc-400 hover:bg-zinc-50 dark:text-zinc-600"
              }`}
            >
              {format(day, "d")}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function MeetingTimeRangePicker({
  startValue,
  endValue,
  onStartChange,
  onEndChange,
  durationMinutes = 30,
  minuteStep = 15,
  label = "When",
}: Props) {
  const [openCalendar, setOpenCalendar] = useState<"start" | "end" | null>(null);
  const startDateRef = useRef<HTMLButtonElement>(null);
  const endDateRef = useRef<HTMLButtonElement>(null);

  const startParts = parseLocalDateTime(startValue) ?? defaultParts(minuteStep);
  const endParts = parseLocalDateTime(endValue || startValue) ?? defaultParts(minuteStep);

  const handleStartChange = (next: string) => {
    onStartChange(next);
    onEndChange(addMinutesToLocal(next, durationMinutes));
  };

  const setStartDate = (day: Date) => {
    handleStartChange(
      formatLocalDateTime({
        ...startParts,
        year: day.getFullYear(),
        month: day.getMonth() + 1,
        day: day.getDate(),
      })
    );
  };

  const setEndDate = (day: Date) => {
    onEndChange(
      formatLocalDateTime({
        ...endParts,
        year: day.getFullYear(),
        month: day.getMonth() + 1,
        day: day.getDate(),
      })
    );
  };

  const setStartTime = (next: string) => handleStartChange(next);
  const setEndTime = (next: string) => onEndChange(next);

  return (
    <div>
      {label ? (
        <label className="mb-2 block text-xs font-medium tracking-wide text-zinc-500 uppercase">
          {label}
        </label>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <button
            ref={startDateRef}
            type="button"
            onClick={() =>
              setOpenCalendar((c) => (c === "start" ? null : "start"))
            }
            className={openCalendar === "start" ? pillBtnActive : pillBtn}
          >
            {formatDateLabel(startValue)}
          </button>
          <CalendarPopover
            value={startValue}
            open={openCalendar === "start"}
            onClose={() => setOpenCalendar(null)}
            onSelect={setStartDate}
            anchorRef={startDateRef}
          />
        </div>

        <TimeMenu value={startValue} onChange={setStartTime} minuteStep={minuteStep} />

        <span className="text-sm text-zinc-500">to</span>

        <TimeMenu
          value={endValue || addMinutesToLocal(startValue, durationMinutes)}
          onChange={setEndTime}
          minuteStep={minuteStep}
        />

        <div className="relative">
          <button
            ref={endDateRef}
            type="button"
            onClick={() => setOpenCalendar((c) => (c === "end" ? null : "end"))}
            className={openCalendar === "end" ? pillBtnActive : pillBtn}
          >
            {formatDateLabel(endValue || startValue)}
          </button>
          <CalendarPopover
            value={endValue || startValue}
            open={openCalendar === "end"}
            onClose={() => setOpenCalendar(null)}
            onSelect={setEndDate}
            anchorRef={endDateRef}
          />
        </div>
      </div>
    </div>
  );
}
