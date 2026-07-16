import { promises as fs } from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { getDb, collections } from "@/lib/db";
import { getJobBucketRoot } from "@/lib/bid-jobs";
import { getExtensionStorageDir } from "@/lib/extension-job-json";

const PROCESSED_JOB_BUCKETS = ["auto", "manually"] as const;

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

async function scanJsonDirForDuplicate(
  dir: string,
  companyNorm: string,
  emailNorm: string,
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
        const data = JSON.parse(raw) as {
          company?: string;
          profile?: unknown;
          email?: unknown;
        };
        if (isMatchingJobFile(data, companyNorm, emailNorm)) return true;
      } catch {
        // skip unreadable files
      }
      continue;
    }

    if (recursive && entry.isDirectory()) {
      const found = await scanJsonDirForDuplicate(entryPath, companyNorm, emailNorm, true);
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

/** True if an application exists with the same company + email. */
export async function isDuplicateJobInDb(
  company: string,
  email: string
): Promise<boolean> {
  const companyNorm = normalizeJobCompany(company);
  const emailNorm = normalizeJobEmail(email);
  if (!companyNorm || !emailNorm) return false;

  const db = await getDb();
  const profileIds = await findProfileIdsByEmail(emailNorm);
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

  const count = await db.collection(collections.applications).countDocuments({
    ...companyFilter,
    $or: orFilters,
  });
  return count > 0;
}

/** True if a job JSON file exists with same company + email. */
export async function isDuplicateJobInFiles(
  company: string,
  email: string
): Promise<boolean> {
  const companyNorm = normalizeJobCompany(company);
  const emailNorm = normalizeJobEmail(email);
  if (!companyNorm || !emailNorm) return false;

  const storageDir = getExtensionStorageDir();
  if (await scanJsonDirForDuplicate(storageDir, companyNorm, emailNorm, false)) {
    return true;
  }

  for (const bucket of PROCESSED_JOB_BUCKETS) {
    const processedDir = getJobBucketRoot(bucket);
    if (await scanJsonDirForDuplicate(processedDir, companyNorm, emailNorm, true)) {
      return true;
    }
  }

  return false;
}

export async function findDuplicateJob(params: {
  company: string;
  email?: string;
  profileId?: string;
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
    isDuplicateJobInFiles(company, email),
  ]);

  return {
    duplicate: inDb || inFiles,
    inDb,
    inFiles,
    email,
  };
}
