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
  
  // Check if it has a title (opposite of hasEmptyProfileTitle)
  const profileInfo = (profile.info ?? {}) as Record<string, unknown>;
  const titleInInfo = typeof profileInfo.title === "string" ? profileInfo.title.trim() : "";
  const titleInProfile = typeof profile.title === "string" ? profile.title.trim() : "";
  const hasTitle = !!(titleInInfo || titleInProfile);
  
  // Check if it has some content: experience (or exp), summary, or skills
  const exp = profile.exp;
  const experience = profile.experience;
  const summary = typeof profile.summary === "string" ? profile.summary.trim() : "";
  const skills = profile.skills;
  
  const hasExp = (Array.isArray(exp) && exp.length > 0) || (Array.isArray(experience) && experience.length > 0);
  const hasSummary = !!summary;
  const hasSkills = Array.isArray(skills) && skills.length > 0;
  
  return hasTitle && (hasExp || hasSummary || hasSkills);
}

export function needsUpdateForJD(record: Record<string, unknown>): boolean {
  const status = typeof record._profileStatus === "string" ? record._profileStatus : "";
  console.log("Checking record for JD update, current status:", status);
  
  // If status exists, use it
  if (status) {
    // Only pick up jobs that are "generated" AND haven't been updated yet
    return status === "generated" && !record._updatedForJD;
  }
  
  // Fallback for old files without _profileStatus
  // Check if profile is complete but not yet updated for specific JD
  if (!hasCompleteProfile(record)) return false;
  
  // Check if it already has been updated
  const updatedForJD = record._updatedForJD;
  return !updatedForJD;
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
