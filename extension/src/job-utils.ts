/** True when a job application URL points to LinkedIn (not saved). */
export function isLinkedInJobLink(url: string): boolean {
  return /linkedin\.com/i.test((url || "").trim());
}
