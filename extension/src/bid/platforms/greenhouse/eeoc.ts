import { normalizeQuestionKey } from "../../../chatgpt-parse";

/** Map-only Hispanic/Latino answer lookup — safe in MV3 service worker (no `document`). */
export function greenhouseHispanicEthnicityAnswerFromMap(
  answers: Record<string, string>
): string {
  for (const key of [
    "Are you Hispanic/Latino?",
    "hispanic_ethnicity",
    "gh-hispanic_ethnicity",
  ]) {
    const value = answers[key]?.trim();
    if (value) return value;
  }
  for (const [key, value] of Object.entries(answers)) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const labelKey = normalizeQuestionKey(key);
    if (labelKey.includes("hispanic") && labelKey.includes("latino")) return trimmed;
  }
  return "";
}

export function isGreenhouseHispanicEthnicityNoAnswer(answer: string): boolean {
  const normalized = answer.trim().toLowerCase();
  if (!normalized) return false;
  if (/decline|do not wish|don't wish|prefer not|self identify/i.test(normalized)) return false;
  if (/^yes\b/i.test(normalized) || /\bhispanic\b/i.test(normalized)) return false;
  return normalized === "no" || /^no\b/.test(normalized);
}

export function isGreenhouseRaceFieldLabel(label: string): boolean {
  const labelKey = normalizeQuestionKey(label);
  return labelKey.includes("identify your race") || labelKey === "race";
}
