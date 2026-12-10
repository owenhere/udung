/** Store IANA ids; show US-style abbreviations in the UI. */
export const TIMEZONE_OPTIONS: { value: string; label: string }[] = [
  { value: "America/New_York", label: "EST/EDT (Eastern)" },
  { value: "America/Chicago", label: "CST/CDT (Central)" },
  { value: "America/Denver", label: "MST/MDT (Mountain)" },
  { value: "America/Los_Angeles", label: "PST/PDT (Pacific)" },
  { value: "America/Phoenix", label: "MST (Arizona, no DST)" },
  { value: "America/Anchorage", label: "AKST/AKDT (Alaska)" },
  { value: "Pacific/Honolulu", label: "HST (Hawaii)" },
  { value: "UTC", label: "UTC" },
  { value: "Europe/London", label: "GMT/BST (UK)" },
  { value: "Europe/Paris", label: "CET/CEST (Central Europe)" },
  { value: "Asia/Tokyo", label: "JST (Japan)" },
  { value: "Asia/Shanghai", label: "CST (China)" },
  { value: "Asia/Karachi", label: "PKT (Pakistan)" },
  { value: "Asia/Tehran", label: "IRST (Iran)" },
  { value: "Australia/Sydney", label: "AEST/AEDT (Sydney)" },
];

export const CALENDAR_TIMEZONE_KEY = "udung-calendar-timezone";

export function isValidTimezone(tz: string): boolean {
  if (!tz) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function timezoneLabel(iana: string): string {
  return TIMEZONE_OPTIONS.find((t) => t.value === iana)?.label ?? iana;
}

export function guessTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York";
    if (isValidTimezone(tz)) return tz;
    return "America/New_York";
  } catch {
    return "America/New_York";
  }
}

export function readCalendarTimezone(): string {
  try {
    const saved = localStorage.getItem(CALENDAR_TIMEZONE_KEY);
    if (saved && isValidTimezone(saved)) return saved;
  } catch {
    /* ignore */
  }
  return guessTimezone();
}

export function writeCalendarTimezone(tz: string) {
  if (!isValidTimezone(tz)) return;
  try {
    localStorage.setItem(CALENDAR_TIMEZONE_KEY, tz);
  } catch {
    /* ignore */
  }
}

export async function persistCalendarTimezone(tz: string) {
  writeCalendarTimezone(tz);
  try {
    await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ calendarTimezone: tz }),
    });
  } catch {
    /* local save still applies */
  }
}

function tzParts(
  date: Date,
  timeZone: string,
  options: Intl.DateTimeFormatOptions
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("en-US", { timeZone, ...options }).formatToParts(
    date
  )) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return map;
}

export function dateKeyInTimezone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function minutesFromMidnightInTimezone(date: Date, timeZone: string): number {
  const p = tzParts(date, timeZone, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return Number(p.hour) * 60 + Number(p.minute);
}

export function formatTimeInTimezone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatDayInTimezone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(date);
}

export function formatWhenInTimezone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatDateTimeLocalInTimezone(date: Date, timeZone: string): string {
  const p = tzParts(date, timeZone, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Offset of `timeZone` wall clock vs UTC at `date` (ms). */
function tzOffsetMs(date: Date, timeZone: string): number {
  const p = tzParts(date, timeZone, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const asUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second)
  );
  return asUtc - date.getTime();
}

/** Parse `YYYY-MM-DDTHH:mm` as a wall clock in `timeZone`. */
export function parseDateTimeInTimezone(local: string, timeZone: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!m || !isValidTimezone(timeZone)) return new Date(NaN);
  const utcGuess = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    0
  );
  const first = utcGuess - tzOffsetMs(new Date(utcGuess), timeZone);
  return new Date(utcGuess - tzOffsetMs(new Date(first), timeZone));
}

/** Keep the same instant when the timezone dropdown changes. */
export function shiftDateTimeLocalToTimezone(
  localValue: string,
  fromTz: string,
  toTz: string
): string {
  if (!localValue || fromTz === toTz) return localValue;
  const instant = parseDateTimeInTimezone(localValue, fromTz);
  if (Number.isNaN(instant.getTime())) return localValue;
  return formatDateTimeLocalInTimezone(instant, toTz);
}

export function formatDateTimeLocalBrowser(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Instant for calendar/display.
 * New records (`absoluteTimes`): `startsAt` is UTC.
 * Legacy records: the Date’s browser-local clock is the wall time in `timeZone`.
 */
export function interviewInstant(
  startsAt: string | Date,
  timeZone: string,
  absoluteTimes?: boolean
): Date {
  const d = new Date(startsAt);
  if (Number.isNaN(d.getTime())) return d;
  if (absoluteTimes) return d;
  if (!timeZone || !isValidTimezone(timeZone)) return d;
  const parsed = parseDateTimeInTimezone(formatDateTimeLocalBrowser(d), timeZone);
  return Number.isNaN(parsed.getTime()) ? d : parsed;
}

export function zonedIsoString(localValue: string, timeZone: string): string | null {
  if (!localValue) return null;
  const d = parseDateTimeInTimezone(localValue, timeZone);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}
