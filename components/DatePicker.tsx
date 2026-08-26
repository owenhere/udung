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

function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

/** Parse `YYYY-MM-DD`. */
function parseDate(value: string): { year: number; month: number; day: number } | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

function formatDate(parts: { year: number; month: number; day: number }): string {
  const max = daysInMonth(parts.year, parts.month);
  const day = Math.min(parts.day, max);
  return `${parts.year}-${pad(parts.month)}-${pad(day)}`;
}

const selectClass =
  "rounded-md border border-zinc-300 bg-white px-2 py-2 text-sm disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100";

type Props = {
  label?: string;
  value: string;
  onChange: (next: string) => void;
  required?: boolean;
  disabled?: boolean;
  yearFrom?: number;
  yearTo?: number;
};

/**
 * Month / day / year dropdowns — easy birth-year selection without native date scrolling.
 */
export function DatePicker({
  label,
  value,
  onChange,
  required,
  disabled,
  yearFrom = 1940,
  yearTo,
}: Props) {
  const now = new Date();
  const toYear = yearTo ?? now.getFullYear();
  const parsed = parseDate(value);

  const years = useMemo(() => {
    const list: number[] = [];
    for (let y = toYear; y >= yearFrom; y--) list.push(y);
    if (parsed && !list.includes(parsed.year)) {
      list.push(parsed.year);
      list.sort((a, b) => b - a);
    }
    return list;
  }, [yearFrom, toYear, parsed]);

  const year = parsed?.year ?? "";
  const month = parsed?.month ?? "";
  const day = parsed?.day ?? "";
  const dayCount =
    typeof year === "number" && typeof month === "number"
      ? daysInMonth(year, month)
      : 31;

  const setPart = (which: "year" | "month" | "day", n: number) => {
    const base = parsed ?? {
      year: 1990,
      month: 1,
      day: 1,
    };
    const next = { ...base, [which]: n };
    const maxDay = daysInMonth(next.year, next.month);
    if (next.day > maxDay) next.day = maxDay;
    onChange(formatDate(next));
  };

  return (
    <div>
      {label ? (
        <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          {label}
          {required ? <span className="text-red-500"> *</span> : null}
        </label>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        <select
          aria-label="Month"
          value={month}
          onChange={(e) => setPart("month", Number(e.target.value))}
          className={`${selectClass} min-w-[7.5rem]`}
          required={required}
          disabled={disabled}
        >
          {!parsed ? <option value="">Month</option> : null}
          {MONTHS.map((name, i) => (
            <option key={name} value={i + 1}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Day"
          value={day}
          onChange={(e) => setPart("day", Number(e.target.value))}
          className={`${selectClass} w-[4.25rem]`}
          required={required}
          disabled={disabled}
        >
          {!parsed ? <option value="">Day</option> : null}
          {Array.from({ length: dayCount }, (_, i) => i + 1).map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <select
          aria-label="Year"
          value={year}
          onChange={(e) => setPart("year", Number(e.target.value))}
          className={`${selectClass} w-[5.25rem]`}
          required={required}
          disabled={disabled}
        >
          {!parsed ? <option value="">Year</option> : null}
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
