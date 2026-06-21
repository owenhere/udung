import { normalizeQuestionKey } from "./chatgpt-parse";

export type AnswerBankCategory = "personal" | "technical" | "other";

export function classifyQuestion(label: string): AnswerBankCategory {
  const key = normalizeQuestionKey(label);
  const personalPatterns = [
    "authorized to work",
    "work authorization",
    "legally authorized",
    "require sponsorship",
    "visa sponsorship",
    "h1b",
    "salary",
    "compensation",
    "expected pay",
    "desired salary",
    "start date",
    "available to start",
    "how did you hear",
    "referral",
    "gender",
    "sex",
    "male",
    "female",
    "hispanic",
    "latino",
    "race",
    "ethnicity",
    "veteran",
    "disability",
    "pronouns",
    "date of birth",
    "citizenship",
    "security clearance",
    "willing to relocate",
    "remote",
    "hybrid",
    "years of experience",
    "phone number",
    "email address",
    "full name",
    "first name",
    "last name",
    "address",
    "city",
    "state",
    "zip",
    "country",
    "linkedin",
    "website",
    "portfolio",
    "github",
  ];

  if (personalPatterns.some((p) => key.includes(p))) return "personal";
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

export function isPersonalQuestion(label: string): boolean {
  return classifyQuestion(label) === "personal";
}

/** Default answers for voluntary EEO / demographic dropdowns (not GPT-generated). */
export function defaultPersonalAnswer(label: string): string | null {
  const key = normalizeQuestionKey(label);
  if (key.includes("gender") || key === "sex") return "Male";
  if (key.includes("hispanic") || key.includes("latino")) return "Decline to self-identify";
  if (key.includes("veteran")) return "Not a veteran — or decline / prefer not to answer if available";
  if (key.includes("disability")) {
    return "No, I do not have a disability and have not had one in the past";
  }
  if (key.includes("race") || key.includes("ethnicity")) return "Decline to self-identify";
  return null;
}

/** Profile-aware answers for standard application choice questions (not GPT). */
export function profileBasedChoiceAnswer(
  label: string,
  profile: Record<string, unknown> | null | undefined
): string | null {
  const key = normalizeQuestionKey(label);
  const info = profile?.info as Record<string, string> | undefined;
  const location = (info?.location || "").trim();
  const isUS =
    /united states|\bus\b|, [A-Z]{2}\b|america/i.test(location) ||
    /,\s*(WA|CA|NY|TX|FL|IL|PA|OH|GA|NC|MI|NJ|VA|MA|AZ|CO|MD|TN|IN|MO|WI|MN|SC|AL|LA|KY|OR|OK|CT|UT|IA|NV|AR|MS|KS|NM|NE|ID|WV|HI|NH|ME|MT|RI|DE|SD|ND|AK|VT|WY|DC)\s*$/i.test(
      location
    );

  if (key.includes("located in the united states") || key.includes("currently located in the us")) {
    return isUS ? "Yes" : "No";
  }
  if (
    (key.includes("work authorization") ||
      key.includes("authorized to work") ||
      key.includes("legally authorized")) &&
    !key.includes("sponsor")
  ) {
    return isUS ? "Yes" : "No";
  }
  if (key.includes("require sponsorship") || key.includes("visa sponsorship") || key.includes("h1b")) {
    return "No";
  }
  if (key.includes("remote work experience")) {
    return "Yes";
  }
  if (key.includes("how did you hear")) {
    return "Linkedin";
  }
  return null;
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
  if (isGreenhouseAsyncLocationLabel(label)) {
    const info = profile?.info as Record<string, string> | undefined;
    if (info?.location?.trim()) return info.location.trim();
  }

  return profileBasedChoiceAnswer(label, profile);
}

/** Location (City) loads options from the server after typing — skip GPT option scan. */
export function isGreenhouseAsyncLocationLabel(label: string): boolean {
  const key = normalizeQuestionKey(label);
  if (/relocation|relocate|willing to relocate|open for relocation|on-?site|hybrid|remote work|work remotely/i.test(key)) {
    return false;
  }
  return (
    key === "location" ||
    key === "current location" ||
    key.startsWith("current location") ||
    key.includes("where are you located") ||
    key.includes("your location") ||
    (key.includes("city") && key.includes("location"))
  );
}

/** Preferred answer intent for personal/EEO questions (GPT picks exact option text). */
export function personalAnswerIntent(label: string): string | null {
  return defaultPersonalAnswer(label);
}

/** Map freeform answer-bank / profile text to Yes/No (or other) choice options. */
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
    if (impliesNoSponsorship && !impliesNeedSponsorship) return pickNo();
    if (impliesNeedSponsorship) return pickYes();
  }

  if (isWorkAuthQuestion) {
    if (impliesAuthorized && !impliesNotAuthorized) return pickYes();
    if (impliesNotAuthorized && !impliesAuthorized) return pickNo();
  }

  if (key.includes("years") && key.includes("experience")) {
    if (/\d+\+?\s*years|\byes\b/i.test(text)) return pickYes();
    if (/\bno\b/i.test(text)) return pickNo();
  }

  return null;
}

/** Hint for profile-derived choice questions sent to GPT. */
export function profileChoiceIntent(
  label: string,
  profile: Record<string, unknown> | null | undefined
): string | null {
  return profileTextAnswerFromJob(label, profile);
}

export function shouldFillPersonalField(label: string): boolean {
  return defaultPersonalAnswer(label) !== null;
}

function pickOptionMatching(options: string[], patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = options.find((opt) => pattern.test(opt.trim()));
    if (match) return match;
  }
  return null;
}

/** Map a personal default to an actual form option (radio/select/custom). */
export function matchPersonalAnswerToOptions(label: string, options?: string[]): string | null {
  const key = normalizeQuestionKey(label);
  if (!options?.length) return defaultPersonalAnswer(label);

  if (key.includes("gender") || key === "sex") {
    return pickOptionMatching(options, [/^male$/i, /\bmale\b/i]) ?? defaultPersonalAnswer(label);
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
      ]) ||
      defaultPersonalAnswer(label)
    );
  }

  if (key.includes("disability")) {
    return (
      pickOptionMatching(options, [/no.*disability/i, /do not have a disability/i, /^no$/i]) ??
      defaultPersonalAnswer(label)
    );
  }

  if (key.includes("hispanic") || key.includes("latino") || key.includes("race") || key.includes("ethnicity")) {
    return (
      pickOptionMatching(options, [
        /decline/i,
        /do not wish/i,
        /don't wish/i,
        /prefer not/i,
        /choose not/i,
      ]) || defaultPersonalAnswer(label)
    );
  }

  return defaultPersonalAnswer(label);
}
