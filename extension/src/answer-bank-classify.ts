import {
  isReferrerOrThirdPartyNameLabel,
  isVisaSponsorshipQuestionLabel,
  isWorkAuthorizationQuestionLabel,
  normalizeQuestionKey,
} from "./chatgpt-parse";
import { normalizeEmail, normalizeLinkedInUrl } from "./linkedin-url";

export type AnswerBankCategory = "personal" | "technical" | "other";

export function classifyQuestion(label: string): AnswerBankCategory {
  const key = normalizeQuestionKey(label);
  if (
    key.includes("describe") ||
    key.includes("explain") ||
    key.includes("why") ||
    key.includes("experience with") ||
    key.includes("tell us") ||
    key.includes("cover letter")
  ) {
    return "technical";
  }
  return "other";
}

const MONTH_LABELS = [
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

function parseResumeMonthYear(date: string): { month: string; year: string } | null {
  const trimmed = date.trim();
  const match = trimmed.match(/(\d{1,2})[.\/-](\d{4})/);
  if (!match) return null;
  const monthNum = parseInt(match[1], 10);
  if (monthNum < 1 || monthNum > 12) return null;
  return { month: MONTH_LABELS[monthNum - 1], year: match[2] };
}

function firstExperience(profile: Record<string, unknown> | null | undefined) {
  const exp = profile?.experience;
  if (!Array.isArray(exp) || !exp[0] || typeof exp[0] !== "object") return null;
  return exp[0] as {
    company?: string;
    title?: string;
    startDate?: string;
    endDate?: string;
  };
}

function firstEducation(profile: Record<string, unknown> | null | undefined) {
  const edu = profile?.education;
  if (!Array.isArray(edu) || !edu[0] || typeof edu[0] !== "object") return null;
  return edu[0] as {
    school?: string;
    degree?: string;
    major?: string;
    startDate?: string;
    endDate?: string;
  };
}

/** Standard contact/profile fields from bid job profileInfo (name, email, phone, etc.). */
export function profileFieldAnswerFromInfo(
  label: string,
  info: {
    name: string;
    email: string;
    phone: string;
    linkedin: string;
    location?: string;
  }
): string | null {
  const key = normalizeQuestionKey(label);
  const name = info.name?.trim() ?? "";
  if (isReferrerOrThirdPartyNameLabel(label)) return null;
  // Work-auth / sponsorship questions often mention "country of residence" — never map profile location onto them.
  if (isWorkAuthorizationQuestionLabel(label) || isVisaSponsorshipQuestionLabel(label)) {
    return null;
  }
  if (key.includes("first name") && name) {
    if (label.includes("?") && !/\byour first name\b/i.test(key)) return null;
    return name.split(/\s+/)[0] ?? name;
  }
  if (key.includes("last name") && name) {
    if (label.includes("?") && !/\byour last name\b/i.test(key)) return null;
    const parts = name.split(/\s+/);
    return parts.length > 1 ? parts.slice(1).join(" ") : name;
  }
  if (key.includes("email") && info.email?.trim()) return normalizeEmail(info.email);
  if ((/^phone\b/.test(key) || key === "phone number") && info.phone?.trim()) {
    return info.phone.trim();
  }
  if (key.includes("linkedin") && info.linkedin?.trim()) return normalizeLinkedInUrl(info.linkedin);
  if (isGreenhouseAsyncLocationLabel(label) && info.location?.trim()) {
    return info.location.trim();
  }
  if (
    key.includes("state") &&
    key.includes("reside") &&
    info.location?.trim()
  ) {
    const loc = info.location.trim();
    const abbr = loc.match(/,\s*([A-Z]{2})\b/);
    if (abbr) return abbr[1];
  }
  if (
    (key === "country of residence" ||
      key === "country of origin" ||
      key === "country of citizenship") &&
    info.location?.trim()
  ) {
    if (/united states|\bus\b|,\s*[A-Z]{2}\b/i.test(info.location)) return "United States";
  }
  // Phone country code dropdown (label "Country" in phone fieldset — not the reside/work question).
  if (
    key === "country" ||
    (key.includes("country") &&
      !key.includes("reside") &&
      !key.includes("work") &&
      !key.includes("based") &&
      !key.includes("origin") &&
      !key.includes("citizenship") &&
      key.length < 40)
  ) {
    if (info.location?.trim() && /united states|\bus\b|,\s*[A-Z]{2}\b/i.test(info.location)) {
      return "United States";
    }
    return "United States";
  }
  return null;
}

export function profileTextAnswerFromJob(
  label: string,
  profile: Record<string, unknown> | null | undefined
): string | null {
  const key = normalizeQuestionKey(label);
  const exp = firstExperience(profile);
  const edu = firstEducation(profile);

  if (key.includes("company name") || key.includes("current company")) {
    if (exp?.company?.trim()) return exp.company.trim();
  }
  if (key === "title") {
    if (exp?.title?.trim()) return exp.title.trim();
  }
  if (key.includes("start date month") && exp?.startDate) {
    const parsed = parseResumeMonthYear(exp.startDate);
    if (parsed) return parsed.month;
  }
  if (key.includes("start date year") && exp?.startDate) {
    const parsed = parseResumeMonthYear(exp.startDate);
    if (parsed) return parsed.year;
  }
  if (key.includes("end date month") && exp?.endDate) {
    const parsed = parseResumeMonthYear(exp.endDate);
    if (parsed) return parsed.month;
  }
  if (key.includes("end date year") && exp?.endDate) {
    const parsed = parseResumeMonthYear(exp.endDate);
    if (parsed) return parsed.year;
  }
  if (key === "school" && edu?.school?.trim()) return edu.school.trim();
  if (key === "degree" && edu?.degree?.trim()) return edu.degree.trim();
  if (key.includes("discipline")) {
    const value = edu?.major?.trim() || edu?.degree?.trim();
    if (value) return value;
  }
  if (key === "country") return "United States";
  if (key.includes("linkedin")) {
    const info = profile?.info as Record<string, string> | undefined;
    if (info?.linkedin?.trim()) return normalizeLinkedInUrl(info.linkedin);
  }
  if (isGreenhouseAsyncLocationLabel(label)) {
    const info = profile?.info as Record<string, string> | undefined;
    if (info?.location?.trim()) return info.location.trim();
  }

  return null;
}

/**
 * City / “current location” typeaheads (options load after typing).
 *
 * Keep this STRICT — never match loose phrases like “matches your location”
 * (timezone dropdowns). Prefer known input ids + open-menu probing in
 * `collectGreenhouseFormFieldsAsync` over expanding this heuristic.
 */
export function isGreenhouseAsyncLocationLabel(label: string): boolean {
  const key = normalizeQuestionKey(label);
  if (/relocation|relocate|willing to relocate|open for relocation|on-?site|hybrid|remote work|work remotely/i.test(key)) {
    return false;
  }
  // Static UTC/timezone selects often say "matches your location" — not city typeaheads.
  if (/time\s*zone|timezone|utc\s*offset|\butc[+\-−]?\s*\d/i.test(key)) {
    return false;
  }
  return (
    key === "location" ||
    key === "current location" ||
    key.startsWith("current location") ||
    key.includes("where are you located") ||
    key === "your location" ||
    key.startsWith("your location ") ||
    (key.includes("city") && key.includes("location"))
  );
}

/** Hint for profile-derived questions sent to GPT (resume fields only). */
export function profileChoiceIntent(
  label: string,
  profile: Record<string, unknown> | null | undefined
): string | null {
  return profileTextAnswerFromJob(label, profile);
}

function isYesNoOptionSet(options?: string[]): boolean {
  if (!options?.length) return false;
  const hasYes = options.some((o) => /^yes$/i.test(o.trim()));
  const hasNo = options.some((o) => /^no$/i.test(o.trim()));
  return hasYes && hasNo && options.length <= 8;
}

/** Map a numeric years answer (e.g. "7", "8 years") to Greenhouse bucket options like `6-8` or `8+`. */
export function matchExperienceYearsBucket(answer: string, options: string[]): string | null {
  const m = answer.trim().match(/(\d+)\s*\+?/);
  if (!m) return null;
  const years = parseInt(m[1], 10);
  if (!Number.isFinite(years)) return null;

  for (const opt of options) {
    const t = opt.trim();
    const plus = t.match(/^(\d+)\+$/);
    if (plus && years >= parseInt(plus[1], 10)) return opt;
    const range = t.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const lo = parseInt(range[1], 10);
      const hi = parseInt(range[2], 10);
      if (years >= lo && years <= hi) return opt;
    }
  }
  return null;
}

/** Map freeform GPT/profile text to Yes/No (or other) choice options. */
export function mapFreeformAnswerToChoiceOptions(
  label: string,
  answer: string,
  options?: string[]
): string | null {
  const raw = answer.trim();
  if (!raw) return null;

  const key = normalizeQuestionKey(label);
  const text = normalizeQuestionKey(raw);

  if (options?.length) {
    const exact = options.find((option) => normalizeQuestionKey(option) === text);
    if (exact) return exact;
    const caseInsensitive = options.find(
      (option) => option.trim().toLowerCase() === raw.toLowerCase()
    );
    if (caseInsensitive) return caseInsensitive;
    const bucket = matchExperienceYearsBucket(raw, options);
    if (bucket) return bucket;
  }

  if (/decline|do not wish|don't wish|prefer not to (answer|say|respond)|choose not to/i.test(raw)) {
    const declineOption = options?.find((option) =>
      /decline|do not wish|don't wish|prefer not|choose not/i.test(option)
    );
    if (declineOption) return declineOption;
    return null;
  }

  const yesOption = options?.find((option) => /^yes$/i.test(option.trim()));
  const noOption = options?.find((option) => /^no$/i.test(option.trim()));
  const pickYes = () => yesOption ?? (options?.some((o) => /^yes$/i.test(o.trim())) ? "Yes" : null);
  const pickNo = () => noOption ?? (options?.some((o) => /^no$/i.test(o.trim())) ? "No" : null);

  if (/^(yes|y|true)([\s.,!]|$)/i.test(raw)) return pickYes();
  if (/^(no|n|false)([\s.,!]|$)/i.test(raw)) return pickNo();

  const isSponsorshipQuestion =
    key.includes("sponsor") || key.includes("h1b") || key.includes("visa sponsorship");
  const isWorkAuthQuestion =
    (key.includes("work authorization") ||
      key.includes("authorized to work") ||
      key.includes("legally authorized")) &&
    !isSponsorshipQuestion;

  const impliesNoSponsorship =
    /no sponsorship|without sponsorship|don't need sponsorship|do not need sponsorship|not require sponsorship|won't require|will not require|never require|does not require|no sponsor/i.test(
      text
    );
  const impliesNeedSponsorship =
    !impliesNoSponsorship &&
    /require sponsorship|need sponsorship|will require sponsorship|needs sponsorship|require.*visa|need.*visa/i.test(
      text
    );
  const impliesAuthorized =
    /authorized|citizen|permanent resident|green card|gc holder|ead|work permit|eligible to work|legally authorized/i.test(
      text
    ) ||
    (impliesNoSponsorship && !impliesNeedSponsorship);
  const impliesNotAuthorized =
    /not authorized|no authorization|cannot work|unable to work|unauthorized/i.test(text) ||
    (impliesNeedSponsorship && !impliesNoSponsorship);

  if (isSponsorshipQuestion) {
    // Prefer "will not require" / "no sponsorship" over the bare "require sponsorship" substring.
    if (impliesNoSponsorship) return pickNo();
    if (impliesNeedSponsorship) return pickYes();
  }

  if (isWorkAuthQuestion) {
    if (impliesAuthorized && !impliesNotAuthorized) return pickYes();
    if (impliesNotAuthorized && !impliesAuthorized) return pickNo();
  }

  if (key.includes("years") && key.includes("experience") && options?.length) {
    const bucket = matchExperienceYearsBucket(raw, options);
    if (bucket) return bucket;
    if (isYesNoOptionSet(options)) {
      if (/\d+\+?\s*years|\byes\b/i.test(text)) return pickYes();
      if (/\bno\b/i.test(text)) return pickNo();
    }
    return null;
  }

  return null;
}

function pickOptionMatching(options: string[], patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = options.find((opt) => pattern.test(opt.trim()));
    if (match) return match;
  }
  return null;
}

/** Map a freeform answer to an actual form option (radio/select/custom). */
export function matchPersonalAnswerToOptions(label: string, options?: string[]): string | null {
  if (!options?.length) return null;
  const key = normalizeQuestionKey(label);

  if (key.includes("gender") || key === "sex") {
    return pickOptionMatching(options, [/^male$/i, /\bmale\b/i]);
  }

  if (key.includes("veteran")) {
    return (
      pickOptionMatching(options, [
        /decline/i,
        /do not wish/i,
        /don't wish/i,
        /prefer not to (answer|say|respond)/i,
        /choose not/i,
        /wish to (answer|self)/i,
      ]) ||
      pickOptionMatching(options, [
        /not a (protected )?veteran/i,
        /i am not a/i,
        /non-?veteran/i,
        /^no$/i,
      ])
    );
  }

  if (key.includes("disability")) {
    return pickOptionMatching(options, [/no.*disability/i, /do not have a disability/i, /^no$/i]);
  }

  if (key.includes("hispanic") || key.includes("latino") || key.includes("race") || key.includes("ethnicity")) {
    return pickOptionMatching(options, [
      /decline/i,
      /do not wish/i,
      /don't wish/i,
      /prefer not/i,
      /choose not/i,
    ]);
  }

  return null;
}

/**
 * Coerce freeform GPT answers into a bare number for `<input type="number">`.
 * e.g. "5+ years" → "5", "about 3" → "3", "5-7 years" → "5".
 */
export function coerceNumericFieldAnswer(answer: string): string {
  const trimmed = answer.trim();
  if (!trimmed) return "";
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/-?\d+(?:\.\d+)?/);
  return match?.[0] ?? "";
}

/**
 * Normalize a freeform location string to a country name (Ashby location typeahead).
 * e.g. "Seattle, WA" → "United States".
 */
export function inferCountryFromLocation(location: string): string {
  const trimmed = location.trim().replace(/\s+/g, " ");
  if (!trimmed) return "";

  const lower = trimmed.toLowerCase();
  if (/^(united states|usa|u\.s\.a?\.?)$/i.test(trimmed)) return "United States";
  if (/^(united kingdom|uk|great britain|england)$/i.test(trimmed)) return "United Kingdom";
  if (/^canada$/i.test(trimmed)) return "Canada";

  const parts = trimmed.split(",").map((part) => part.trim()).filter(Boolean);
  const lastRaw = parts[parts.length - 1] || "";
  const last = lastRaw.replace(/\d{5}(-\d{4})?/, "").trim();

  if (/^(united states|usa|u\.s\.a?\.?)$/i.test(last)) return "United States";
  if (/^(united kingdom|uk|great britain)$/i.test(last)) return "United Kingdom";
  if (/^canada$/i.test(last)) return "Canada";

  if (/^[A-Z]{2}$/i.test(last)) {
    const region = last.toUpperCase();
    const caProvinces = new Set([
      "AB",
      "BC",
      "MB",
      "NB",
      "NL",
      "NS",
      "NT",
      "NU",
      "ON",
      "PE",
      "QC",
      "SK",
      "YT",
    ]);
    if (caProvinces.has(region)) return "Canada";
    return "United States";
  }

  if (parts.length >= 2) return last;
  if (/\bunited states\b|\busa\b|\bu\.s\./i.test(lower)) return "United States";
  return trimmed;
}
