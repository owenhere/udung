import { promises as fs } from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { getDb, collections } from "@/lib/db";
import { getJobBucketRoot, getBucketBase } from "@/lib/bid-jobs";
import { getExtensionStorageDir } from "@/lib/extension-job-json";

/** Default: re-allow same company+email after this many months. Override via JOB_DUPLICATE_GRACE_MONTHS. */
const DEFAULT_DUPLICATE_GRACE_MONTHS = 1;

export function normalizeJobCompany(s: string): string {
  return (s || "").trim().toLowerCase();
}

export function normalizeJobEmail(s: string): string {
  return (s || "").trim().toLowerCase();
}

/** LinkedIn application links are skipped — not stored in job JSON or DB. */
export function isLinkedInJobLink(url: string): boolean {
  return /linkedin\.com/i.test((url || "").trim());
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Months before a prior application stops blocking save/import (env: JOB_DUPLICATE_GRACE_MONTHS). */
export function getDuplicateGraceMonths(): number {
  const raw = process.env.JOB_DUPLICATE_GRACE_MONTHS;
  if (raw == null || raw.trim() === "") return DEFAULT_DUPLICATE_GRACE_MONTHS;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DUPLICATE_GRACE_MONTHS;
}

/** Applications / processed JSON older than this date are not treated as duplicates. */
export function getDuplicateGraceCutoffDate(now = new Date()): Date {
  const months = getDuplicateGraceMonths();
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - months);
  return cutoff;
}

function isRecentEnough(storedAt: Date, cutoff: Date): boolean {
  return storedAt >= cutoff;
}

/** Read profile email from a stored job JSON payload. */
export function emailFromJobJson(data: {
  profile?: unknown;
  email?: unknown;
}): string {
  if (typeof data.email === "string" && data.email.trim()) {
    return normalizeJobEmail(data.email);
  }
  if (data.profile && typeof data.profile === "object" && !Array.isArray(data.profile)) {
    const info = (data.profile as { info?: unknown }).info;
    if (info && typeof info === "object" && !Array.isArray(info)) {
      const email = (info as { email?: unknown }).email;
      if (typeof email === "string") return normalizeJobEmail(email);
    }
  }
  return "";
}

/** Resolve the application email for a profile document id. */
export async function resolveProfileEmail(profileId: string): Promise<string> {
  const id = profileId.trim();
  if (!id || !ObjectId.isValid(id)) return "";
  const db = await getDb();
  const doc = await db.collection(collections.profiles).findOne(
    { _id: new ObjectId(id) },
    { projection: { profile: 1 } }
  );
  if (!doc) return "";
  return emailFromJobJson({ profile: (doc as { profile?: unknown }).profile });
}

function isMatchingJobFile(
  data: { company?: string; profile?: unknown; email?: unknown },
  companyNorm: string,
  emailNorm: string
): boolean {
  const storedCompany = normalizeJobCompany(String(data.company ?? ""));
  const storedEmail = emailFromJobJson(data);
  return storedCompany === companyNorm && storedEmail === emailNorm && Boolean(emailNorm);
}

async function getJobFileStoredDate(
  data: { _storedAt?: unknown },
  filePath: string
): Promise<Date | null> {
  if (typeof data._storedAt === "string" && data._storedAt.trim()) {
    const parsed = new Date(data._storedAt);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  try {
    const stat = await fs.stat(filePath);
    return stat.mtime;
  } catch {
    return null;
  }
}

async function scanJsonDirForDuplicate(
  dir: string,
  companyNorm: string,
  emailNorm: string,
  recursive: boolean,
  graceCutoff: Date | null,
  excludePaths?: Set<string>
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
      if (excludePaths?.has(path.resolve(entryPath))) continue;
      try {
        const raw = await fs.readFile(entryPath, "utf8");
        const data = JSON.parse(raw) as {
          company?: string;
          profile?: unknown;
          email?: unknown;
          _storedAt?: unknown;
        };
        if (!isMatchingJobFile(data, companyNorm, emailNorm)) continue;

        // Pending queue (job-json): always block. Processed dirs: ignore entries older than grace.
        if (graceCutoff) {
          const storedAt = await getJobFileStoredDate(data, entryPath);
          if (!storedAt || !isRecentEnough(storedAt, graceCutoff)) continue;
        }

        return true;
      } catch {
        // skip unreadable files
      }
      continue;
    }

    if (recursive && entry.isDirectory()) {
      const found = await scanJsonDirForDuplicate(
        entryPath,
        companyNorm,
        emailNorm,
        true,
        graceCutoff,
        excludePaths
      );
      if (found) return true;
    }
  }

  return false;
}

/** Profile ids whose resume email matches (case-insensitive). */
async function findProfileIdsByEmail(emailNorm: string): Promise<ObjectId[]> {
  if (!emailNorm) return [];
  const db = await getDb();
  const docs = await db
    .collection(collections.profiles)
    .find(
      {
        $expr: {
          $eq: [
            { $toLower: { $trim: { input: { $ifNull: ["$profile.info.email", ""] } } } },
            emailNorm,
          ],
        },
      },
      { projection: { _id: 1 } }
    )
    .toArray();
  return docs.map((doc) => doc._id as ObjectId);
}

function buildCompanyEmailDbFilter(companyNorm: string, emailNorm: string, profileIds: ObjectId[]) {
  const companyFilter = {
    "associatedJob.company": {
      $regex: new RegExp(`^${escapeRegex(companyNorm)}$`, "i"),
    },
  };

  const orFilters: Record<string, unknown>[] = [
    {
      $expr: {
        $eq: [
          { $toLower: { $trim: { input: { $ifNull: ["$resume.info.email", ""] } } } },
          emailNorm,
        ],
      },
    },
  ];
  if (profileIds.length > 0) {
    orFilters.push({ associatedProfile: { $in: profileIds } });
  }

  return { ...companyFilter, $or: orFilters };
}

/**
 * True if a recent application exists with the same company + email.
 * Entries older than JOB_DUPLICATE_GRACE_MONTHS (default 1) are ignored.
 */
export async function isDuplicateJobInDb(
  company: string,
  email: string
): Promise<boolean> {
  const companyNorm = normalizeJobCompany(company);
  const emailNorm = normalizeJobEmail(email);
  if (!companyNorm || !emailNorm) return false;

  const db = await getDb();
  const profileIds = await findProfileIdsByEmail(emailNorm);
  const cutoff = getDuplicateGraceCutoffDate();

  const count = await db.collection(collections.applications).countDocuments({
    ...buildCompanyEmailDbFilter(companyNorm, emailNorm, profileIds),
    createdAt: { $gte: cutoff },
  });
  return count > 0;
}

/**
 * True if a job JSON file exists with same company + email.
 * Pending job-json always blocks; processed auto/manually only if within grace window.
 * Manually scans entire data/manually tree (legacy job/ + per-profile job/).
 * @param excludeFilePaths — ignore these paths (e.g. the file currently being imported)
 */
export async function isDuplicateJobInFiles(
  company: string,
  email: string,
  excludeFilePaths?: string[]
): Promise<boolean> {
  const companyNorm = normalizeJobCompany(company);
  const emailNorm = normalizeJobEmail(email);
  if (!companyNorm || !emailNorm) return false;

  const excludePaths = new Set(
    (excludeFilePaths || []).map((p) => path.resolve(p)).filter(Boolean)
  );

  const graceCutoff = getDuplicateGraceCutoffDate();
  const storageDir = getExtensionStorageDir();
  // Active queue — no grace period.
  if (
    await scanJsonDirForDuplicate(
      storageDir,
      companyNorm,
      emailNorm,
      false,
      null,
      excludePaths
    )
  ) {
    return true;
  }

  // Auto: shared job root
  if (
    await scanJsonDirForDuplicate(
      getJobBucketRoot("auto"),
      companyNorm,
      emailNorm,
      true,
      graceCutoff,
      excludePaths
    )
  ) {
    return true;
  }

  // Manually: entire bucket (legacy job/ + {profileSlug}/job/)
  if (
    await scanJsonDirForDuplicate(
      getBucketBase("manually"),
      companyNorm,
      emailNorm,
      true,
      graceCutoff,
      excludePaths
    )
  ) {
    return true;
  }

  return false;
}

export async function findDuplicateJob(params: {
  company: string;
  email?: string;
  profileId?: string;
  /** Absolute/relative paths to ignore during file scan (import self-match). */
  excludeFilePaths?: string[];
}): Promise<{
  duplicate: boolean;
  inDb: boolean;
  inFiles: boolean;
  email: string;
}> {
  const company = params.company.trim();
  let email = normalizeJobEmail(params.email ?? "");
  if (!email && params.profileId) {
    email = await resolveProfileEmail(params.profileId);
  }

  if (!company || !email) {
    return { duplicate: false, inDb: false, inFiles: false, email };
  }

  const [inDb, inFiles] = await Promise.all([
    isDuplicateJobInDb(company, email),
    isDuplicateJobInFiles(company, email, params.excludeFilePaths),
  ]);

  return {
    duplicate: inDb || inFiles,
    inDb,
    inFiles,
    email,
  };
}
