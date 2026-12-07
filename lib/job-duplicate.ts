import { promises as fs } from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { getDb, collections } from "@/lib/db";
import { getJobBucketRoot, getBucketBase } from "@/lib/bid-jobs";
import { getExtensionStorageDir } from "@/lib/extension-job-json";

/** Import/PDF default when no months are provided. */
export const DEFAULT_IMPORT_GRACE_MONTHS = 1;

export type DuplicateCheckOptions = {
  /** Any matching company+email is a duplicate, regardless of age. */
  ignoreGrace?: boolean;
  /** When ignoreGrace is false, processed records older than this many months are allowed. */
  graceMonths?: number;
  /** Apply / job posting URL — same normalized link + email is always a duplicate. */
  link?: string;
};

export type DuplicateMatchInfo = {
  via: "company" | "link";
  company?: string;
  link?: string;
  applicationId?: string;
  filePath?: string;
};

export function normalizeJobCompany(s: string): string {
  return (s || "")
    .trim()
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .replace(/\b(incorporated|corporation|inc|llc|ltd|corp)\b\.?/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeJobEmail(s: string): string {
  return (s || "").trim().toLowerCase();
}

/** Canonicalize apply URLs so tracking params / trailing slash don't bypass dedupe. */
export function normalizeJobLink(url: string): string {
  const raw = (url || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    u.hash = "";
    const drop = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "gh_src",
      "source",
      "ref",
      "referrer",
    ];
    for (const key of drop) u.searchParams.delete(key);
    let href = u.toString().toLowerCase();
    if (href.endsWith("/")) href = href.slice(0, -1);
    return href;
  } catch {
    return raw.toLowerCase().replace(/\/$/, "");
  }
}

/** LinkedIn application links are skipped by JobRight auto-save (side-panel Manual save may allow). */
export function isLinkedInJobLink(url: string): boolean {
  return /linkedin\.com/i.test((url || "").trim());
}

/**
 * Personio (jobs.personio.de / .com) is a German/EU ATS — skip for US JobRight collects.
 */
export function isPersonioJobLink(url: string): boolean {
  return /personio\.(de|com)\b/i.test((url || "").trim());
}

function clampGraceMonths(value: unknown, fallback = DEFAULT_IMPORT_GRACE_MONTHS): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(120, Math.max(1, Math.trunc(n)));
}

/**
 * JobRight dashboard sends `duplicateNever` or `duplicateGraceMonths`.
 * `fallbackNever` is used when neither field is present (store/check default to never).
 */
export function parseDuplicatePolicy(
  input: { duplicateNever?: unknown; duplicateGraceMonths?: unknown },
  fallbackNever = false
): DuplicateCheckOptions {
  const neverRaw = input.duplicateNever;
  if (neverRaw === true || neverRaw === "true" || neverRaw === "1") {
    return { ignoreGrace: true };
  }
  if (
    neverRaw === false ||
    neverRaw === "false" ||
    neverRaw === "0" ||
    (input.duplicateGraceMonths != null && input.duplicateGraceMonths !== "")
  ) {
    return { ignoreGrace: false, graceMonths: clampGraceMonths(input.duplicateGraceMonths) };
  }
  return fallbackNever
    ? { ignoreGrace: true }
    : { ignoreGrace: false, graceMonths: DEFAULT_IMPORT_GRACE_MONTHS };
}

/** Applications / processed JSON older than this date are not treated as duplicates on import/PDF. */
export function getDuplicateGraceCutoffDate(months = DEFAULT_IMPORT_GRACE_MONTHS, now = new Date()): Date {
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - Math.max(0, months));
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
  data: { company?: string; link?: string; profile?: unknown; email?: unknown },
  companyNorm: string,
  emailNorm: string,
  linkNorm: string
): boolean {
  const storedEmail = emailFromJobJson(data);
  if (!storedEmail || storedEmail !== emailNorm) return false;

  const storedCompany = normalizeJobCompany(String(data.company ?? ""));
  if (companyNorm && storedCompany === companyNorm) return true;

  if (linkNorm) {
    const storedLink = normalizeJobLink(String(data.link ?? ""));
    if (storedLink && storedLink === linkNorm) return true;
  }
  return false;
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

async function scanJsonDirForDuplicateMatch(
  dir: string,
  companyNorm: string,
  emailNorm: string,
  linkNorm: string,
  recursive: boolean,
  graceCutoff: Date | null,
  excludePaths?: Set<string>
): Promise<DuplicateMatchInfo | null> {
  let entries: { name: string; isDirectory: () => boolean; isFile: () => boolean }[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(".json")) {
      if (excludePaths?.has(path.resolve(entryPath))) continue;
      try {
        const raw = await fs.readFile(entryPath, "utf8");
        const data = JSON.parse(raw) as {
          company?: string;
          link?: string;
          profile?: unknown;
          email?: unknown;
          _storedAt?: unknown;
        };
        if (!isMatchingJobFile(data, companyNorm, emailNorm, linkNorm)) continue;

        // Pending queue (job-json): always block. Processed dirs: ignore entries older than grace.
        if (graceCutoff) {
          const storedAt = await getJobFileStoredDate(data, entryPath);
          if (!storedAt || !isRecentEnough(storedAt, graceCutoff)) continue;
        }

        const storedCompany = String(data.company ?? "");
        const storedLink = String(data.link ?? "");
        const via: "company" | "link" =
          companyNorm && normalizeJobCompany(storedCompany) === companyNorm
            ? "company"
            : "link";
        return {
          via,
          company: storedCompany || undefined,
          link: storedLink || undefined,
          filePath: path.relative(process.cwd(), entryPath).replace(/\\/g, "/"),
        };
      } catch {
        // skip unreadable files
      }
      continue;
    }

    if (recursive && entry.isDirectory()) {
      const found = await scanJsonDirForDuplicateMatch(
        entryPath,
        companyNorm,
        emailNorm,
        linkNorm,
        true,
        graceCutoff,
        excludePaths
      );
      if (found) return found;
    }
  }

  return null;
}

/** @deprecated Prefer scanJsonDirForDuplicateMatch */
async function scanJsonDirForDuplicate(
  dir: string,
  companyNorm: string,
  emailNorm: string,
  linkNorm: string,
  recursive: boolean,
  graceCutoff: Date | null,
  excludePaths?: Set<string>
): Promise<boolean> {
  return Boolean(
    await scanJsonDirForDuplicateMatch(
      dir,
      companyNorm,
      emailNorm,
      linkNorm,
      recursive,
      graceCutoff,
      excludePaths
    )
  );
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

function buildEmailMatchFilter(emailNorm: string, profileIds: ObjectId[]) {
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
  return { $or: orFilters };
}

function graceCreatedAtFilter(options?: DuplicateCheckOptions): Record<string, unknown> {
  if (options?.ignoreGrace) return {};
  return {
    createdAt: {
      $gte: getDuplicateGraceCutoffDate(options?.graceMonths ?? DEFAULT_IMPORT_GRACE_MONTHS),
    },
  };
}

/**
 * Find an application with the same company + email, or same apply link + email.
 * Import/PDF: entries older than graceMonths (default 1) are ignored.
 * JobRight (`ignoreGrace` / Never): any age counts as a duplicate.
 */
export async function findDuplicateJobInDb(
  company: string,
  email: string,
  options?: DuplicateCheckOptions
): Promise<DuplicateMatchInfo | null> {
  const companyNorm = normalizeJobCompany(company);
  const emailNorm = normalizeJobEmail(email);
  const linkNorm = normalizeJobLink(options?.link ?? "");
  if (!emailNorm || (!companyNorm && !linkNorm)) return null;

  const db = await getDb();
  const profileIds = await findProfileIdsByEmail(emailNorm);
  const emailFilter = buildEmailMatchFilter(emailNorm, profileIds);
  const graceFilter = graceCreatedAtFilter(options);

  // Compare normalized company/link in JS so "Meta Inc" and "Meta" (and tracking URLs) match.
  // No hard 500 cap — high-volume profiles (thousands of apps) must still dedupe correctly.
  const recentForEmail = await db
    .collection(collections.applications)
    .find(
      {
        ...emailFilter,
        ...graceFilter,
      },
      {
        projection: {
          "associatedJob.company": 1,
          "associatedJob.link": 1,
          "associatedJob.title": 1,
          createdAt: 1,
        },
      }
    )
    .sort({ createdAt: -1 })
    .toArray();

  for (const app of recentForEmail) {
    const job = app.associatedJob as { company?: string; link?: string } | undefined;
    const storedCompany = String(job?.company ?? "");
    if (companyNorm && normalizeJobCompany(storedCompany) === companyNorm) {
      return {
        via: "company",
        company: storedCompany || company,
        link: job?.link ? String(job.link) : undefined,
        applicationId: String(app._id),
      };
    }
    if (linkNorm) {
      const appLink = normalizeJobLink(String(job?.link ?? ""));
      if (appLink && appLink === linkNorm) {
        return {
          via: "link",
          company: storedCompany || undefined,
          link: String(job?.link ?? ""),
          applicationId: String(app._id),
        };
      }
    }
  }

  return null;
}

export async function isDuplicateJobInDb(
  company: string,
  email: string,
  options?: DuplicateCheckOptions
): Promise<boolean> {
  return Boolean(await findDuplicateJobInDb(company, email, options));
}

/**
 * True if a job JSON file exists with same company + email, or same link + email.
 * Pending job-json always blocks.
 * Processed auto/manually: import/PDF only if within grace window; JobRight collect always blocks.
 * @param excludeFilePaths — ignore these paths (e.g. the file currently being imported)
 */
export async function findDuplicateJobInFiles(
  company: string,
  email: string,
  excludeFilePaths?: string[],
  options?: DuplicateCheckOptions
): Promise<DuplicateMatchInfo | null> {
  const companyNorm = normalizeJobCompany(company);
  const emailNorm = normalizeJobEmail(email);
  const linkNorm = normalizeJobLink(options?.link ?? "");
  if (!emailNorm || (!companyNorm && !linkNorm)) return null;

  const excludePaths = new Set(
    (excludeFilePaths || []).map((p) => path.resolve(p)).filter(Boolean)
  );

  const graceCutoff = options?.ignoreGrace
    ? null
    : getDuplicateGraceCutoffDate(options?.graceMonths ?? DEFAULT_IMPORT_GRACE_MONTHS);

  const dirs: Array<{ dir: string; recursive: boolean; grace: Date | null }> = [
    { dir: getExtensionStorageDir(), recursive: false, grace: null },
    { dir: getJobBucketRoot("auto"), recursive: true, grace: graceCutoff },
    { dir: getBucketBase("manually"), recursive: true, grace: graceCutoff },
  ];

  for (const { dir, recursive, grace } of dirs) {
    const hit = await scanJsonDirForDuplicateMatch(
      dir,
      companyNorm,
      emailNorm,
      linkNorm,
      recursive,
      grace,
      excludePaths
    );
    if (hit) return hit;
  }

  return null;
}

export async function isDuplicateJobInFiles(
  company: string,
  email: string,
  excludeFilePaths?: string[],
  options?: DuplicateCheckOptions
): Promise<boolean> {
  return Boolean(await findDuplicateJobInFiles(company, email, excludeFilePaths, options));
}

export async function findDuplicateJob(params: {
  company: string;
  email?: string;
  profileId?: string;
  link?: string;
  /** Absolute/relative paths to ignore during file scan (import self-match). */
  excludeFilePaths?: string[];
  /** JobRight: never re-save the same company+email. Import/PDF uses graceMonths. */
  ignoreGrace?: boolean;
  graceMonths?: number;
}): Promise<{
  duplicate: boolean;
  inDb: boolean;
  inFiles: boolean;
  email: string;
  match?: DuplicateMatchInfo;
}> {
  const company = params.company.trim();
  let email = normalizeJobEmail(params.email ?? "");
  if (!email && params.profileId) {
    email = await resolveProfileEmail(params.profileId);
  }

  const link = typeof params.link === "string" ? params.link.trim() : "";

  if ((!company && !link) || !email) {
    return { duplicate: false, inDb: false, inFiles: false, email };
  }

  const checkOpts: DuplicateCheckOptions = {
    ignoreGrace: params.ignoreGrace === true,
    graceMonths: params.graceMonths,
    link,
  };
  const [dbMatch, fileMatch] = await Promise.all([
    findDuplicateJobInDb(company, email, checkOpts),
    findDuplicateJobInFiles(company, email, params.excludeFilePaths, checkOpts),
  ]);

  const match = dbMatch || fileMatch || undefined;
  return {
    duplicate: Boolean(match),
    inDb: Boolean(dbMatch),
    inFiles: Boolean(fileMatch),
    email,
    match,
  };
}
