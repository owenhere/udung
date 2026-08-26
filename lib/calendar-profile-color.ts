export const CALENDAR_COLOR_SWATCHES = [
  "#2563eb",
  "#7c3aed",
  "#0d9488",
  "#ea580c",
  "#db2777",
  "#0e7490",
  "#d97706",
  "#4f46e5",
  "#a21caf",
  "#0369a1",
  "#4d7c0f",
  "#e11d48",
] as const;

export function normalizeCalendarColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = /^#?([0-9a-fA-F]{6})$/.exec(raw.trim());
  return m ? `#${m[1].toLowerCase()}` : null;
}

export function hashedCalendarColor(profileId: string): string {
  let h = 0;
  for (let i = 0; i < profileId.length; i++) {
    h = (h * 31 + profileId.charCodeAt(i)) >>> 0;
  }
  return CALENDAR_COLOR_SWATCHES[h % CALENDAR_COLOR_SWATCHES.length];
}

export function profileCalendarColor(
  profileId?: string | null,
  saved?: string | null
): string {
  const n = normalizeCalendarColor(saved);
  if (n) return n;
  if (profileId) return hashedCalendarColor(profileId);
  return "#71717a";
}

export function calendarColorText(hex: string): string {
  const n = normalizeCalendarColor(hex) ?? hex;
  const r = parseInt(n.slice(1, 3), 16);
  const g = parseInt(n.slice(3, 5), 16);
  const b = parseInt(n.slice(5, 7), 16);
  if ([r, g, b].some((x) => Number.isNaN(x))) return "#ffffff";
  return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? "#18181b" : "#ffffff";
}
