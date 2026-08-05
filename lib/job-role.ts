/**
 * Profile tags (admin multi-select) stay coarse.
 * Job detection can be finer; matching expands detected roles → profile tags.
 */

/** Canonical profile tags selectable in admin. */
export const DEFAULT_PROFILE_ROLES = [
  "AI",
  "ML",
  "AI/ML",
  "Data",
  "SWE",
  "FE",
  "BE",
  "Full Stack",
  "CMS",
] as const;

export type ProfileRole = (typeof DEFAULT_PROFILE_ROLES)[number];

/** @deprecated Prefer ProfileRole; kept for store API typing. */
export type JobRole = ProfileRole;

const PROFILE_ROLE_SET = new Set<string>(DEFAULT_PROFILE_ROLES);

/**
 * Finer-grained roles detected from job title/JD.
 * Not all appear on profiles — they map into DEFAULT_PROFILE_ROLES.
 */
export const DETECTABLE_JOB_ROLES = [
  "AI",
  "ML",
  "AI/ML",
  "Data",
  "BI",
  "SWE",
  "FE",
  "BE",
  "Full Stack",
  "CMS",
  "DevOps",
  "SRE",
  "QA",
  "Security",
  "Mobile",
] as const;

export type DetectedJobRole = (typeof DETECTABLE_JOB_ROLES)[number];

/**
 * Detected job role → profile tags that match.
 * Detail examples: DevOps → SWE, BI → Data.
 */
export const DETECTED_ROLE_TO_PROFILE_TAGS: Record<
  DetectedJobRole,
  readonly ProfileRole[]
> = {
  "AI/ML": ["AI/ML", "AI", "ML"],
  AI: ["AI", "AI/ML"],
  ML: ["ML", "AI/ML"],
  Data: ["Data"],
  BI: ["Data"],
  SWE: ["SWE", "Full Stack"],
  FE: ["FE", "Full Stack"],
  BE: ["BE", "Full Stack"],
  "Full Stack": ["Full Stack", "SWE", "FE", "BE"],
  CMS: ["CMS"],
  DevOps: ["SWE", "Full Stack"],
  SRE: ["SWE", "Full Stack"],
  QA: ["SWE"],
  Security: ["SWE"],
  Mobile: ["SWE", "Full Stack"],
};

/** @deprecated Use DETECTED_ROLE_TO_PROFILE_TAGS */
export const JOB_ROLE_TO_PROFILE_TAGS = DETECTED_ROLE_TO_PROFILE_TAGS;

export function isKnownProfileRole(value: string): value is ProfileRole {
  return PROFILE_ROLE_SET.has(value);
}

/** @deprecated Use isKnownProfileRole */
export function isKnownJobRole(value: string): value is ProfileRole {
  return isKnownProfileRole(value);
}

/** Validate and normalize a roles array from API/admin input (profile tags only). */
export function normalizeProfileRoles(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!isKnownProfileRole(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function classifyText(text: string): DetectedJobRole | null {
  const t = (text || "").toLowerCase();
  if (!t.trim()) return null;

  if (
    /\bai\s*[\/&]\s*ml\b|\bml\s*[\/&]\s*ai\b|\bartificial intelligence\s*[\/&]\s*machine learning\b|\bai\/ml\b|\bml\/ai\b/.test(
      t
    )
  ) {
    return "AI/ML";
  }

  if (/\b(full[- ]?stack|fullstack)\b/.test(t)) {
    return "Full Stack";
  }

  if (
    /\b(content management|cms|wordpress|drupal|sitecore|contentful|sanity\.io)\b/.test(t)
  ) {
    return "CMS";
  }

  // Detailed IT roles (before broad SWE / Data buckets)
  if (/\b(devops|dev[- ]?ops)\b/.test(t)) {
    return "DevOps";
  }
  if (/\b(sre|site reliability)\b/.test(t)) {
    return "SRE";
  }
  if (
    /\b(qa\b|quality assurance|sdet|test engineer|software tester|automation tester)\b/.test(t)
  ) {
    return "QA";
  }
  if (
    /\b(security engineer|appsec|infosec|cybersecurity|application security)\b/.test(t)
  ) {
    return "Security";
  }
  if (
    /\b(mobile engineer|ios engineer|android engineer|react native|flutter developer|mobile developer)\b/.test(
      t
    )
  ) {
    return "Mobile";
  }

  const hasAi =
    /\b(ai\s*engineer|ai\s*scientist|generative\s*ai|genai|llm|large language|prompt engineer|ai researcher|ai architect|agentic ai|applied ai)\b/.test(
      t
    ) ||
    /\bartificial intelligence\b/.test(t) ||
    /(^|[^a-z])ai([^a-z]|$)/.test(t);
  const hasMl =
    /\b(machine learning|ml engineer|ml scientist|deep learning|nlp engineer|ml performance)\b/.test(
      t
    ) || /(^|[^a-z])ml([^a-z]|$)/.test(t);

  if (hasAi && hasMl) return "AI/ML";
  if (hasAi) return "AI";
  if (hasMl) return "ML";

  // BI is a Data specialty (maps to Data profiles)
  if (
    /\b(business intelligence|\bbi\b|bi engineer|bi developer|bi analyst|power bi|tableau developer)\b/.test(
      t
    )
  ) {
    return "BI";
  }

  if (
    /\b(data scientist|data engineer|data analyst|analytics engineer|etl|data platform|data modernization)\b/.test(
      t
    ) ||
    (/\bdata\b/.test(t) && /\b(engineer|scientist|analyst|architect)\b/.test(t))
  ) {
    return "Data";
  }

  if (/\b(frontend|front[- ]end|front end|ui engineer|react engineer)\b/.test(t)) {
    return "FE";
  }
  if (/\b(backend|back[- ]end|back end|api engineer|server[- ]side)\b/.test(t)) {
    return "BE";
  }

  if (
    /\b(platform engineer|infrastructure engineer|cloud engineer|site reliability)\b/.test(t)
  ) {
    return "DevOps";
  }

  if (
    /\b(software engineer|software developer|swe|sde|application developer|programmer)\b/.test(t)
  ) {
    return "SWE";
  }

  if (
    /\b(engineer|developer|programmer)\b/.test(t) &&
    !/\b(sales|account|customer|support|manager|director|hardware|mechanical|electrical)\b/.test(
      t
    )
  ) {
    return "SWE";
  }

  return null;
}

/**
 * Detect detailed job roles from title (preferred) then JD.
 * Returns at least one role when possible; empty if unclassified.
 */
export function detectJobRoles(params: {
  title?: string;
  jd?: string;
  description?: string;
}): DetectedJobRole[] {
  const title = (params.title || "").trim();
  const jd = (params.jd || params.description || "").trim();

  const fromTitle = classifyText(title);
  if (fromTitle) return [fromTitle];

  const fromJd = classifyText(jd);
  if (fromJd) return [fromJd];

  return [];
}

/** Expand detected job roles into the set of profile tags that match. */
export function expandProfileMatchTags(
  jobRoles: readonly DetectedJobRole[]
): Set<string> {
  const tags = new Set<string>();
  for (const role of jobRoles) {
    const compatible = DETECTED_ROLE_TO_PROFILE_TAGS[role] ?? [];
    for (const tag of compatible) tags.add(tag);
  }
  return tags;
}

export type ProfileWithRoles = {
  _id: { toString(): string };
  roles?: unknown;
  useForJobSave?: unknown;
  profile?: unknown;
};

/** Whether this profile should be considered when auto-saving jobs. Default true. */
export function isProfileUsedForJobSave(profile: {
  useForJobSave?: unknown;
}): boolean {
  return profile.useForJobSave !== false;
}

/** Profiles whose roles overlap the expanded match tags for the job. */
export function profilesMatchingJobRoles<T extends ProfileWithRoles>(
  profiles: T[],
  jobRoles: readonly DetectedJobRole[]
): T[] {
  if (jobRoles.length === 0) return [];
  const tags = expandProfileMatchTags(jobRoles);
  if (tags.size === 0) return [];

  return profiles.filter((p) => {
    if (!isProfileUsedForJobSave(p)) return false;
    const roles = normalizeProfileRoles(p.roles);
    return roles.some((r) => tags.has(r));
  });
}
