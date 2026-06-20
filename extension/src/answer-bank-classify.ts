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

export function profileTextAnswerFromJob(
  label: string,
  profile: Record<string, unknown> | null | undefined
): string | null {
  const key = normalizeQuestionKey(label);
  if (key.includes("current company")) {
    const exp = profile?.experience;
    if (Array.isArray(exp) && exp[0] && typeof exp[0] === "object") {
      const company = (exp[0] as { company?: string }).company;
      if (typeof company === "string" && company.trim()) return company.trim();
    }
  }
  return profileBasedChoiceAnswer(label, profile);
}

/** Preferred answer intent for personal/EEO questions (GPT picks exact option text). */
export function personalAnswerIntent(label: string): string | null {
  return defaultPersonalAnswer(label);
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
