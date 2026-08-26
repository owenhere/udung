"use client";

import { useMemo } from "react";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function pad(n: number) {
  return String(n).padStart(2, "0");
}

/** Parse `YYYY-MM-DDTHH:mm` (datetime-local) into parts. Empty → null. */
export function parseLocalDateTime(value: string): {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
} | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: Number(m[4]),
    minute: Number(m[5]),
  };
}

export function formatLocalDateTime(parts: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}): string {
  const daysInMonth = new Date(parts.year, parts.month, 0).getDate();
  const day = Math.min(parts.day, daysInMonth);
  return `${parts.year}-${pad(parts.month)}-${pad(day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

const selectClass =
  "rounded-md border border-zinc-300 bg-white px-2 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100";

type Props = {
  label: string;
  value: string;
  onChange: (next: string) => void;
  required?: boolean;
  optional?: boolean;
  /** Minute step (default 15). */
  minuteStep?: number;
  /** Year range around “now” (default ±3 / +2). */
  yearFrom?: number;
  yearTo?: number;
};

/**
 * Easy date/time picker: year / month / day / hour / minute dropdowns
 * (avoids awkward native datetime-local year scrolling).
 */
export function DateTimePicker({
  label,
  value,
  onChange,
  required,
  optional,
  minuteStep = 15,
  yearFrom,
  yearTo,
}: Props) {
  const parts = useMemo(() => {
    const parsed = parseLocalDateTime(value);
    if (parsed) return parsed;
    const n = new Date();
    return {
      year: n.getFullYear(),
      month: n.getMonth() + 1,
      day: n.getDate(),
      hour: n.getHours(),
      minute: Math.floor(n.getMinutes() / minuteStep) * minuteStep,
    };
  }, [value, minuteStep]);

  const nowYear = new Date().getFullYear();
  const fromYear = yearFrom ?? nowYear - 1;
  const toYear = yearTo ?? nowYear + 3;

  const years = useMemo(() => {
    const list: number[] = [];
    for (let y = fromYear; y <= toYear; y++) list.push(y);
    if (!list.includes(parts.year)) list.push(parts.year);
    return list.sort((a, b) => a - b);
  }, [fromYear, toYear, parts.year]);

  const dayCount = daysInMonth(parts.year, parts.month);
  const minutes = useMemo(() => {
    const list: number[] = [];
    for (let m = 0; m < 60; m += minuteStep) list.push(m);
    if (!list.includes(parts.minute)) list.push(parts.minute);
    return list.sort((a, b) => a - b);
  }, [minuteStep, parts.minute]);

  const update = (patch: Partial<typeof parts>) => {
    const next = { ...parts, ...patch };
    const maxDay = daysInMonth(next.year, next.month);
    if (next.day > maxDay) next.day = maxDay;
    onChange(formatLocalDateTime(next));
  };

  const clear = () => onChange("");

  const hasValue = !!value;

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          {label}
          {required ? <span className="text-red-500"> *</span> : null}
          {optional ? (
            <span className="font-normal text-zinc-500"> (optional)</span>
          ) : null}
        </label>
        {optional && hasValue ? (
          <button
            type="button"
            onClick={clear}
            className="text-xs text-zinc-500 hover:underline"
          >
            Clear
          </button>
        ) : null}
      </div>

      {optional && !hasValue ? (
        <button
          type="button"
          onClick={() => onChange(formatLocalDateTime(parts))}
          className="w-full rounded-md border border-dashed border-zinc-300 px-3 py-2 text-left text-sm text-zinc-500 hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-600 dark:hover:bg-zinc-800"
        >
          Set end time…
        </button>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          <select
            aria-label="Month"
            value={parts.month}
            onChange={(e) => update({ month: Number(e.target.value) })}
            className={`${selectClass} min-w-[7.5rem]`}
            required={required}
          >
            {MONTHS.map((name, i) => (
              <option key={name} value={i + 1}>
                {name}
              </option>
            ))}
          </select>
          <select
            aria-label="Day"
            value={Math.min(parts.day, dayCount)}
            onChange={(e) => update({ day: Number(e.target.value) })}
            className={`${selectClass} w-[4.25rem]`}
            required={required}
          >
            {Array.from({ length: dayCount }, (_, i) => i + 1).map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <select
            aria-label="Year"
            value={parts.year}
            onChange={(e) => update({ year: Number(e.target.value) })}
            className={`${selectClass} w-[5.25rem]`}
            required={required}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <span className="self-center px-0.5 text-zinc-400">@</span>
          <select
            aria-label="Hour"
            value={parts.hour}
            onChange={(e) => update({ hour: Number(e.target.value) })}
            className={`${selectClass} w-[4.5rem]`}
            required={required}
          >
            {Array.from({ length: 24 }, (_, h) => h).map((h) => {
              const ampm = h >= 12 ? "PM" : "AM";
              const h12 = h % 12 || 12;
              return (
                <option key={h} value={h}>
                  {h12} {ampm}
                </option>
              );
            })}
          </select>
          <select
            aria-label="Minute"
            value={parts.minute}
            onChange={(e) => update({ minute: Number(e.target.value) })}
            className={`${selectClass} w-[4.25rem]`}
            required={required}
          >
            {minutes.map((m) => (
              <option key={m} value={m}>
                :{pad(m)}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
