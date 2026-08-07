import { promises as fs } from "fs";
import path from "path";

const EXTENSION_STORAGE_DIR = process.env.EXTENSION_STORAGE_DIR || "data/job-json";

export function getExtensionStorageDir(): string {
  return path.isAbsolute(EXTENSION_STORAGE_DIR)
    ? EXTENSION_STORAGE_DIR
    : path.join(process.cwd(), EXTENSION_STORAGE_DIR);
}

export async function ensureExtensionStorageDirExists(): Promise<string> {
  const dir = getExtensionStorageDir();
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export function hasEmptyProfileTitle(record: Record<string, unknown>): boolean {
  const profile = (record.profile ?? {}) as Record<string, unknown>;
  const profileInfo = (profile.info ?? {}) as Record<string, unknown>;
  const titleInInfo = typeof profileInfo.title === "string" ? profileInfo.title.trim() : "";
  const titleInProfile = typeof profile.title === "string" ? profile.title.trim() : "";
  return !titleInInfo && !titleInProfile;
}

export function needsProfileGeneration(record: Record<string, unknown>): boolean {
  const status = typeof record._profileStatus === "string" ? record._profileStatus : "";

  // Failed jobs stay out of the queue until explicitly reset.
  if (status === "failed") return false;

  // If status exists, use it
  if (status) {
    return status === "pending_generation";
  }

  // Fallback for old files without _profileStatus: check if title is empty
  return hasEmptyProfileTitle(record);
}

export function hasCompleteProfile(record: Record<string, unknown>): boolean {
  const profile = (record.profile ?? {}) as Record<string, unknown>;

  // Check if profile has basic structure
  if (Object.keys(profile).length === 0) return false;

  // For JD update flow, title/summary may be intentionally empty.
  // Consider profile complete if it has meaningful resume content.
  const exp = profile.exp;
  const experience = profile.experience;
  const summary = typeof profile.summary === "string" ? profile.summary.trim() : "";
  const skills = profile.skills;

  const hasExp = (Array.isArray(exp) && exp.length > 0) || (Array.isArray(experience) && experience.length > 0);
  const hasSummary = !!summary;
  const hasSkills = Array.isArray(skills) && skills.length > 0;

  return hasExp || hasSummary || hasSkills;
}

export function needsUpdateForJD(record: Record<string, unknown>): boolean {
  const status = typeof record._profileStatus === "string" ? record._profileStatus : "";
  console.log("Checking record for JD update, current status:", status);

  if (status === "failed") return false;

  // Update flow is independent from generation status.
  // Any complete profile that has not yet been JD-updated is eligible.
  if (!hasCompleteProfile(record)) return false;

  const updatedForJD = record._updatedForJD;
  return !updatedForJD;
}

/** Jobs that need a Reset before generate/update will pick them up again. */
export function isFailedOrStuckJobJson(record: Record<string, unknown>): boolean {
  const status = typeof record._profileStatus === "string" ? record._profileStatus : "";
  if (status === "failed") return true;
  // GPT finished but file never left job-json (import failed / interrupted).
  if (status === "generated") return true;
  return false;
}

export function buildFailedJobJsonRecord(
  record: Record<string, unknown>,
  opts: { error: string; phase: "generate" | "update" }
): Record<string, unknown> {
  const previous =
    typeof record._profileStatus === "string" && record._profileStatus !== "failed"
      ? record._profileStatus
      : typeof record._previousProfileStatus === "string"
        ? record._previousProfileStatus
        : "pending_generation";
  return {
    ...record,
    _previousProfileStatus: previous,
    _profileStatus: "failed",
    _failedPhase: opts.phase,
    _lastError: opts.error.slice(0, 500),
    _failedAt: new Date().toISOString(),
  };
}

/**
 * Restore a failed/stuck job-json so generate or update can pick it up again.
 * - Prefer previous status when present
 * - Complete profiles default to generated + not-yet-JD-updated (update queue)
 * - Otherwise pending_generation (generate queue)
 */
export function buildResetJobJsonRecord(record: Record<string, unknown>): Record<string, unknown> {
  const previous =
    typeof record._previousProfileStatus === "string" ? record._previousProfileStatus.trim() : "";
  const failedPhase =
    typeof record._failedPhase === "string" ? record._failedPhase.trim() : "";

  let nextStatus = "pending_generation";
  if (previous === "pending_generation" || previous === "generated") {
    nextStatus = previous;
  } else if (failedPhase === "update" || hasCompleteProfile(record)) {
    nextStatus = "generated";
  }

  // Always allow another generate pass when the failure was during generate.
  if (failedPhase === "generate") {
    nextStatus = "pending_generation";
  }

  const reset: Record<string, unknown> = {
    ...record,
    _profileStatus: nextStatus,
    _updatedForJD: false,
  };
  delete reset._lastError;
  delete reset._failedAt;
  delete reset._failedPhase;
  delete reset._previousProfileStatus;
  return reset;
}

export async function listTopLevelJsonFiles(storageDir: string): Promise<string[]> {
  const entries = await fs.readdir(storageDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => path.join(storageDir, entry.name))
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
}

export function stripMarkdownCodeFences(raw: string): string {
  const text = (raw || "").trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : text;
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStringLines(value: unknown): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** Keep only descriptionLines on an experience/project entry; remove description. */
export function normalizeExperienceEntry(entry: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...entry };
  const fromLines = asStringLines(normalized.descriptionLines);
  const fromDescription = asStringLines(normalized.description);

  if (fromLines.length > 0) {
    normalized.descriptionLines = fromLines;
  } else if (fromDescription.length > 0) {
    normalized.descriptionLines = fromDescription;
  } else {
    delete normalized.descriptionLines;
  }

  delete normalized.description;
  return normalized;
}

/** Normalize profile resume fields: exp -> experience, description -> descriptionLines only. */
export function normalizeProfileExperienceFields(profile: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...profile };

  const profileInfo = isObject(normalized.info) ? { ...normalized.info } : null;
  if (profileInfo) {
    const titleOnProfile = typeof normalized.title === "string" ? normalized.title.trim() : "";
    const titleInInfo = typeof profileInfo.title === "string" ? profileInfo.title.trim() : "";
    if (titleOnProfile && !titleInInfo) {
      profileInfo.title = normalized.title;
    } else if (titleInInfo && !titleOnProfile) {
      normalized.title = profileInfo.title;
    }
    normalized.info = profileInfo;
  }

  if (Array.isArray(normalized.exp)) {
    if (!Array.isArray(normalized.experience) || normalized.experience.length === 0) {
      normalized.experience = normalized.exp;
    }
    delete normalized.exp;
  }

  if (Array.isArray(normalized.experience)) {
    normalized.experience = normalized.experience.map((item) =>
      isObject(item) ? normalizeExperienceEntry(item) : item
    );
  }

  if (Array.isArray(normalized.projects)) {
    normalized.projects = normalized.projects.map((item) =>
      isObject(item) ? normalizeExperienceEntry(item) : item
    );
  }

  return normalized;
}

function experienceIdentityKey(entry: Record<string, unknown>): string {
  const company = typeof entry.company === "string" ? entry.company.trim().toLowerCase() : "";
  const title = typeof entry.title === "string" ? entry.title.trim().toLowerCase() : "";
  const start = typeof entry.startDate === "string" ? entry.startDate.trim().toLowerCase() : "";
  const end = typeof entry.endDate === "string" ? entry.endDate.trim().toLowerCase() : "";
  return `${company}|${title}|${start}|${end}`;
}

function experienceCompanyTitleKey(entry: Record<string, unknown>): string {
  const company = typeof entry.company === "string" ? entry.company.trim().toLowerCase() : "";
  const title = typeof entry.title === "string" ? entry.title.trim().toLowerCase() : "";
  return `${company}|${title}`;
}

/**
 * If GPT returns only the latest 1–2 roles, restore missing older companies from the
 * original profile while keeping generated updates for matched roles.
 */
export function mergeGeneratedExperienceWithOriginal(
  generatedProfile: Record<string, unknown>,
  originalProfile: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!originalProfile || !isObject(originalProfile)) return generatedProfile;

  const originalExp = Array.isArray(originalProfile.experience)
    ? originalProfile.experience.filter(isObject)
    : Array.isArray(originalProfile.exp)
      ? originalProfile.exp.filter(isObject)
      : [];
  if (originalExp.length === 0) return generatedProfile;

  const generatedExp = Array.isArray(generatedProfile.experience)
    ? generatedProfile.experience.filter(isObject)
    : [];

  // Full / supersized generated output — keep as-is.
  if (generatedExp.length >= originalExp.length) return generatedProfile;

  const unusedGenerated = generatedExp.map((entry, index) => ({ entry, index }));
  const takeGeneratedMatch = (orig: Record<string, unknown>): Record<string, unknown> | null => {
    const fullKey = experienceIdentityKey(orig);
    let hit = unusedGenerated.findIndex(({ entry }) => experienceIdentityKey(entry) === fullKey);
    if (hit < 0) {
      const ctKey = experienceCompanyTitleKey(orig);
      hit = unusedGenerated.findIndex(({ entry }) => experienceCompanyTitleKey(entry) === ctKey);
    }
    if (hit < 0) return null;
    const [matched] = unusedGenerated.splice(hit, 1);
    return matched?.entry ?? null;
  };

  const merged = originalExp.map((orig) => {
    const fromGenerated = takeGeneratedMatch(orig);
    return fromGenerated ? normalizeExperienceEntry({ ...fromGenerated }) : normalizeExperienceEntry({ ...orig });
  });

  return {
    ...generatedProfile,
    experience: merged,
  };
}
