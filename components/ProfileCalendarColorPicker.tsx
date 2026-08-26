"use client";

import { useEffect, useRef, useState } from "react";
import {
  CALENDAR_COLOR_SWATCHES,
  normalizeCalendarColor,
  profileCalendarColor,
} from "@/lib/calendar-profile-color";

type Props = {
  profileId?: string;
  value?: string | null;
  onChange: (hex: string) => void;
  disabled?: boolean;
  compact?: boolean;
};

function Swatches({
  current,
  disabled,
  onChange,
}: {
  current: string;
  disabled?: boolean;
  onChange: (hex: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {CALENDAR_COLOR_SWATCHES.map((hex) => {
        const selected = current.toLowerCase() === hex;
        return (
          <button
            key={hex}
            type="button"
            disabled={disabled}
            title={hex}
            onClick={() => onChange(hex)}
            className={`h-6 w-6 rounded-full border-2 ${
              selected
                ? "border-zinc-900 dark:border-white"
                : "border-zinc-200 dark:border-zinc-700"
            } disabled:opacity-50`}
            style={{ backgroundColor: hex }}
          />
        );
      })}
      <label className="relative h-6 w-6 overflow-hidden rounded-full border border-zinc-300 dark:border-zinc-600">
        <span
          className="absolute inset-0"
          style={{ backgroundColor: current }}
        />
        <input
          type="color"
          aria-label="Custom calendar color"
          disabled={disabled}
          value={normalizeCalendarColor(current) ?? "#2563eb"}
          onChange={(e) => onChange(e.target.value)}
          className="absolute inset-0 cursor-pointer opacity-0"
        />
      </label>
    </div>
  );
}

export function ProfileCalendarColorPicker({
  profileId,
  value,
  onChange,
  disabled,
  compact,
}: Props) {
  const current = profileCalendarColor(profileId, value);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  if (compact) {
    return (
      <div className="relative" ref={wrapRef}>
        <button
          type="button"
          disabled={disabled}
          aria-label="Choose calendar color"
          onClick={() => setOpen((v) => !v)}
          className="h-6 w-6 rounded-full border border-zinc-300 shadow-sm dark:border-zinc-600 disabled:opacity-50"
          style={{ backgroundColor: current }}
        />
        {open ? (
          <div className="absolute top-8 left-0 z-30 w-44 rounded-lg border border-zinc-200 bg-white p-2 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
            <Swatches
              current={current}
              disabled={disabled}
              onChange={(hex) => {
                onChange(hex);
                setOpen(false);
              }}
            />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
        Calendar color
      </label>
      <p className="mb-2 text-xs text-zinc-500">
        Used for this profile’s interviews on the calendar.
      </p>
      <Swatches current={current} disabled={disabled} onChange={onChange} />
    </div>
  );
}
