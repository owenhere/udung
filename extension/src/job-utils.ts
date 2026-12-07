/** True when a job application URL points to LinkedIn (skipped by JobRight auto-save). */
export function isLinkedInJobLink(url: string): boolean {
  return /linkedin\.com/i.test((url || "").trim());
}

/** Personio (Germany/EU ATS) — not saved from JobRight. */
export function isPersonioJobLink(url: string): boolean {
  return /personio\.(de|com)\b/i.test((url || "").trim());
}
