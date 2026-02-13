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
