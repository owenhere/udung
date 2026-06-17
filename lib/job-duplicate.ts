import { promises as fs } from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { getDb, collections } from "@/lib/db";
import { getExtensionStorageDir } from "@/lib/extension-job-json";

const PROCESSED_JOB_DIR_ENV = process.env.IMPORT_PROCESSED_JOB_DIR || "data/job";

export function normalizeJobCompany(s: string): string {
  return (s || "").trim().toLowerCase();
}

/** LinkedIn application links are skipped — not stored in job JSON or DB. */
export function isLinkedInJobLink(url: string): boolean {
  return /linkedin\.com/i.test((url || "").trim());
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getProcessedJobDir(): string {
  return path.isAbsolute(PROCESSED_JOB_DIR_ENV)
    ? PROCESSED_JOB_DIR_ENV
    : path.join(process.cwd(), PROCESSED_JOB_DIR_ENV);
}

function isMatchingJobFile(
  data: { company?: string; profileId?: string },
  companyNorm: string,
  profileIdNorm: string
): boolean {
  const storedCompany = normalizeJobCompany(String(data.company ?? ""));
  const storedProfileId = String(data.profileId ?? "").trim();
  return storedCompany === companyNorm && storedProfileId === profileIdNorm;
}

async function scanJsonDirForDuplicate(
  dir: string,
  companyNorm: string,
  profileIdNorm: string,
  recursive: boolean
): Promise<boolean> {
  let entries: { name: string; isDirectory: () => boolean; isFile: () => boolean }[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }

  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(".json")) {
      try {
        const raw = await fs.readFile(entryPath, "utf8");
        const data = JSON.parse(raw) as { company?: string; profileId?: string };
        if (isMatchingJobFile(data, companyNorm, profileIdNorm)) return true;
      } catch {
        // skip unreadable files
      }
      continue;
    }

    if (recursive && entry.isDirectory()) {
      const found = await scanJsonDirForDuplicate(entryPath, companyNorm, profileIdNorm, true);
      if (found) return true;
    }
  }

  return false;
}

/** True if an application exists with the same company + profileId. */
export async function isDuplicateJobInDb(
  company: string,
  profileId: string
): Promise<boolean> {
  const companyNorm = normalizeJobCompany(company);
  const profileIdNorm = profileId.trim();
  if (!companyNorm || !profileIdNorm || !ObjectId.isValid(profileIdNorm)) return false;

  const db = await getDb();
  const count = await db.collection(collections.applications).countDocuments({
    associatedProfile: new ObjectId(profileIdNorm),
    "associatedJob.company": {
      $regex: new RegExp(`^${escapeRegex(companyNorm)}$`, "i"),
    },
  });
  return count > 0;
}

/** True if a job JSON file exists (job-json or processed job folders) with same company + profileId. */
export async function isDuplicateJobInFiles(
  company: string,
  profileId: string
): Promise<boolean> {
  const companyNorm = normalizeJobCompany(company);
  const profileIdNorm = profileId.trim();
  if (!companyNorm || !profileIdNorm) return false;

  const storageDir = getExtensionStorageDir();
  if (await scanJsonDirForDuplicate(storageDir, companyNorm, profileIdNorm, false)) {
    return true;
  }

  const processedDir = getProcessedJobDir();
  return scanJsonDirForDuplicate(processedDir, companyNorm, profileIdNorm, true);
}

export async function findDuplicateJob(params: {
  company: string;
  profileId: string;
}): Promise<{
  duplicate: boolean;
  inDb: boolean;
  inFiles: boolean;
}> {
  const company = params.company.trim();
  const profileId = params.profileId.trim();
  if (!company || !profileId || !ObjectId.isValid(profileId)) {
    return { duplicate: false, inDb: false, inFiles: false };
  }

  const [inDb, inFiles] = await Promise.all([
    isDuplicateJobInDb(company, profileId),
    isDuplicateJobInFiles(company, profileId),
  ]);

  return {
    duplicate: inDb || inFiles,
    inDb,
    inFiles,
  };
}
