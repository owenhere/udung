import { promises as fs } from "fs";
import path from "path";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";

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

/** Write raw model output that failed JSON.parse so it can be inspected. */
export async function dumpInvalidModelJson(opts: {
  raw: string;
  kind: "updates" | "code";
  filename?: string;
}): Promise<{ relativePath: string; chars: number }> {
  const storageDir = await ensureExtensionStorageDirExists();
  const dir = path.join(storageDir, "_invalid");
  await fs.mkdir(dir, { recursive: true });
  const stem = (opts.filename || "unknown")
    .replace(/\.json$/i, "")
    .replace(/[^\w.-]+/g, "_")
    .slice(0, 80);
  const outName = `${stem}-${opts.kind}-invalid.json`;
  const outPath = path.join(dir, outName);
  await fs.writeFile(outPath, opts.raw || "", "utf8");
  const relativePath = path.relative(process.cwd(), outPath).replace(/\\/g, "/");
  return { relativePath, chars: (opts.raw || "").length };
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

/**
 * Files that need Reset before the worker will retry them.
 * Plain pending_generation (no error) is normal queue state — not counted here,
 * so after Reset the failed count goes to 0.
 */
export function isFailedOrStuckJobJson(record: Record<string, unknown>): boolean {
  const status = typeof record._profileStatus === "string" ? record._profileStatus.trim() : "";
  // Explicitly marked failed by the worker.
  if (status === "failed") return true;
  // GPT finished but file never left job-json (import failed / interrupted).
  if (status === "generated") return true;
  // Any status with a recorded error (including pending that was partially marked).
  if (typeof record._lastError === "string" && record._lastError.trim()) return true;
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
 * Restore a failed/stuck/unfinished job-json for another generate/update attempt.
 * Always returns to pending_generation + not JD-updated so both queues can pick it up.
 */
export function buildResetJobJsonRecord(record: Record<string, unknown>): Record<string, unknown> {
  const reset: Record<string, unknown> = {
    ...record,
    _profileStatus: "pending_generation",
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

function stripLanguagePrefix(text: string): string {
  return text.replace(/^(?:json|javascript|js|typescript|ts)\s*\r?\n/i, "").trim();
}

function stripInvisibleJsonChars(raw: string): string {
  // CodeMirror cm-line uses ZWSP as a cursor placeholder — invalid JSON outside strings.
  return (raw || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u00A0/g, " ");
}

function repairUnescapedControlsInJsonStrings(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") continue;
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      if (ch.charCodeAt(0) < 32) continue;
      out += ch;
      continue;
    }
    if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

export function stripMarkdownCodeFences(raw: string): string {
  const text = stripInvisibleJsonChars(raw || "").trim();
  const fenced = text.match(/^```(?:json|javascript|js)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return stripLanguagePrefix(fenced[1].trim());
  const inline = text.match(/```(?:json|javascript|js)?\s*([\s\S]*?)\s*```/i);
  if (inline) return stripLanguagePrefix(inline[1].trim());
  return stripLanguagePrefix(text);
}

function normalizeJsonText(raw: string): string {
  return stripInvisibleJsonChars(raw)
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\\_/g, "_")
    .replace(/,\s*([}\]])/g, "$1");
}

/**
 * Parse a ChatGPT resume/update payload that may be wrapped in markdown fences,
 * a `json` language label, CodeMirror ZWSP, prose, trailing commas, or smart quotes.
 */
export function parseJsonObjectFromModelText(raw: string): Record<string, unknown> | null {
  const text = stripInvisibleJsonChars(raw || "").trim();
  if (!text) return null;
  const stripped = stripMarkdownCodeFences(text);
  const candidates = new Set<string>();
  if (stripped) candidates.add(stripped);
  for (const source of [stripped, text]) {
    const start = source.indexOf("{");
    const end = source.lastIndexOf("}");
    if (start >= 0 && end > start) candidates.add(source.slice(start, end + 1));
  }
  for (const candidate of candidates) {
    const normalized = normalizeJsonText(candidate);
    for (const attempt of [normalized, repairUnescapedControlsInJsonStrings(normalized)]) {
      try {
        const parsed: unknown = JSON.parse(attempt);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // try next
      }
    }
  }
  return null;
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
    if (typeof profileInfo.linkedin === "string") {
      profileInfo.linkedin = normalizeLinkedInUrl(profileInfo.linkedin);
    }
    if (typeof profileInfo.email === "string") {
      profileInfo.email = normalizeEmail(profileInfo.email);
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
