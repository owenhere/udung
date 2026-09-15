import { promises as fs } from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { collections, getDb } from "@/lib/db";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";

export const BID_AUTO_BUCKET_DIR = process.env.BID_AUTO_BUCKET_DIR || "data/auto";
export const BID_MANUAL_BUCKET_DIR = process.env.BID_MANUAL_BUCKET_DIR || "data/manually";
export const BID_AUTO_JOB_DIR = `${BID_AUTO_BUCKET_DIR}/job`;
export const BID_MANUAL_JOB_DIR = `${BID_MANUAL_BUCKET_DIR}/job`;
export const BID_AUTO_PDF_DIR = `${BID_AUTO_BUCKET_DIR}/pdf`;
export const BID_MANUAL_PDF_DIR = `${BID_MANUAL_BUCKET_DIR}/pdf`;

export type JobBucket = "auto" | "manually";

/** @deprecated Use BID_AUTO_JOB_DIR. Kept for IMPORT_PROCESSED_JOB_DIR override. */
const LEGACY_JOB_DIR = process.env.IMPORT_PROCESSED_JOB_DIR;

export type BidPlatform =
  | "lever"
  | "greenhouse"
  | "ashby"
  | "workday"
  | "rippling"
  | "workable"
  | "pinpoint"
  | "hirebridge"
  | "jobdiva"
  | "applytojob"
  | "gem"
  | "adp"
  | "paycom"
  | "paylocity"
  | "generic";

/** Default platforms routed to data/auto on import/PDF convert. Others → manually. */
export const DEFAULT_AUTO_BID_PLATFORMS: BidPlatform[] = [
  "greenhouse",
  "ashby",
  "rippling",
  "workable",
  "jobdiva",
  "applytojob",
  "gem",
];

/** @deprecated Use DEFAULT_AUTO_BID_PLATFORMS; kept as mutable alias for callers. */
export const AUTO_BID_PLATFORMS: BidPlatform[] = [...DEFAULT_AUTO_BID_PLATFORMS];

/** Not shown in UI — always routed to manually (unknown / unsupported ATS). */
export const MANUAL_ONLY_PLATFORMS: BidPlatform[] = [
  "workday",
  "pinpoint",
  "hirebridge",
  "adp",
  "paycom",
  "paylocity",
  "generic",
];

/** Platforms users can toggle for Auto vs Manually folder routing in the extension. */
export const SELECTABLE_AUTO_BID_PLATFORMS: BidPlatform[] = [
  "lever",
  "greenhouse",
  "ashby",
  "rippling",
  "workable",
  "jobdiva",
  "applytojob",
  "gem",
];

export interface BidJobProfileInfo {
  name: string;
  title: string;
  location: string;
  email: string;
  phone: string;
  linkedin: string;
}

export interface BidJobRecord {
  filename: string;
  runFolder: string;
  company: string;
  title: string;
  link: string;
  jd: string;
  profileId: string;
  templateId: string;
  profileInfo: BidJobProfileInfo;
  profile: Record<string, unknown> | null;
  summary: string;
  platform: BidPlatform;
  pdfFilename: string | null;
  /** Queue = pending only. Terminal: submitted (success) or failed (needs manual / did not submit). */
  bidStatus: "pending" | "submitted" | "failed";
  bidError?: string;
}

function resolveDir(envPath: string | undefined, fallback: string): string {
  const dir = envPath?.trim() || fallback;
  return path.isAbsolute(dir) ? dir : path.join(process.cwd(), dir);
}

export function getBucketBase(bucket: JobBucket): string {
  if (bucket === "auto") {
    return resolveDir(process.env.BID_AUTO_BUCKET_DIR, BID_AUTO_BUCKET_DIR);
  }
  return resolveDir(process.env.BID_MANUAL_BUCKET_DIR, BID_MANUAL_BUCKET_DIR);
}

/** Job JSON root: data/{auto|manually}/job (or legacy data/job for auto).
 *  Note: manually jobs may also live under data/manually/{profileSlug}/job — use
 *  getManualProfileJobRoot for the new layout.
 */
export function getJobBucketRoot(bucket: JobBucket): string {
  const legacy = LEGACY_JOB_DIR?.trim();
  if (bucket === "auto" && legacy === "data/job") {
    return resolveDir(legacy, legacy);
  }
  return path.join(getBucketBase(bucket), "job");
}

/** Resume PDF root: data/{auto|manually}/pdf (or legacy data/pdf for auto). */
export function getPdfBucketRoot(bucket: JobBucket): string {
  const legacy = LEGACY_JOB_DIR?.trim();
  if (bucket === "auto" && legacy === "data/job") {
    return path.join(process.cwd(), "data/pdf");
  }
  return path.join(getBucketBase(bucket), "pdf");
}

/** Imported apply links: data/{auto|manually}/links.json (auto / legacy). */
export function getBucketLinksPath(bucket: JobBucket): string {
  return path.join(getBucketBase(bucket), "links.json");
}

/** Safe folder slug for a profile: Name_shortId */
export function profileFolderSlug(profileName: string, profileId: string): string {
  const namePart = (profileName || "profile")
    .replace(/[^a-zA-Z0-9-_]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 60)
    .replace(/^_|_$/g, "") || "profile";
  const idPart = (profileId || "").replace(/[^a-zA-Z0-9]/g, "").slice(-8) || "unknown";
  return `${namePart}_${idPart}`;
}

/** data/manually/{profileSlug} */
export function getManualProfileBase(profileSlug: string): string {
  return path.join(getBucketBase("manually"), profileSlug);
}

/** data/manually/{profileSlug}/job */
export function getManualProfileJobRoot(profileSlug: string): string {
  return path.join(getManualProfileBase(profileSlug), "job");
}

/** data/manually/{profileSlug}/pdf */
export function getManualProfilePdfRoot(profileSlug: string): string {
  return path.join(getManualProfileBase(profileSlug), "pdf");
}

/** data/manually/{profileSlug}/list.json */
export function getManualProfileListPath(profileSlug: string): string {
  return path.join(getManualProfileBase(profileSlug), "list.json");
}

function getJobRoot(): string {
  return getJobBucketRoot("auto");
}

function getPdfRoot(): string {
  return getPdfBucketRoot("auto");
}

export function detectBidPlatform(url: string): BidPlatform {
  const u = (url || "").toLowerCase();
  // Lever hosts: jobs.lever.co, jobs.eu.lever.co, company.lever.co, etc.
  if (/\.lever\.co\b/.test(u) || /:\/\/lever\.co\b/.test(u)) return "lever";
  if (/greenhouse\.io/.test(u) || /grnh\.se/.test(u)) return "greenhouse";
  if (/ashbyhq\.com/.test(u)) return "ashby";
  if (/myworkdayjobs\.com/.test(u)) return "workday";
  if (/rippling\.com/.test(u)) return "rippling";
  if (/workable\.com/.test(u)) return "workable";
  if (/pinpointhq\.com/.test(u)) return "pinpoint";
  if (/hirebridge\.com/.test(u)) return "hirebridge";
  if (/jobdiva\.com/.test(u)) return "jobdiva";
  if (/applytojob\.com/.test(u)) return "applytojob";
  if (/jobs\.gem\.com/.test(u) || /\.gem\.com\/.*job/i.test(u)) return "gem";
  if (/adp\.com/.test(u)) return "adp";
  if (/paycomonline\.net/.test(u)) return "paycom";
  if (/paylocity\.com/.test(u)) return "paylocity";
  return "generic";
}

export function isAutoBidPlatform(
  platform: BidPlatform,
  autoPlatforms: readonly BidPlatform[] = DEFAULT_AUTO_BID_PLATFORMS
): boolean {
  if (MANUAL_ONLY_PLATFORMS.includes(platform)) return false;
  return autoPlatforms.includes(platform);
}

function isLinkedInJobLink(url: string): boolean {
  return /linkedin\.com/i.test((url || "").trim());
}

const ATS_URL_IN_TEXT = /https?:\/\/[^\s"'<>)\]]+/gi;

/** Pull known ATS apply URLs out of free text (JD / description). */
export function extractAtsUrlsFromText(text: string): string[] {
  if (!text?.trim()) return [];
  const found: string[] = [];
  for (const match of text.matchAll(ATS_URL_IN_TEXT)) {
    const url = (match[0] || "").replace(/[.,;:]+$/, "");
    const platform = detectBidPlatform(url);
    if (platform !== "generic") found.push(url);
  }
  return found;
}

function normalizeAutoPlatforms(
  platforms?: readonly string[] | null
): BidPlatform[] {
  if (!platforms?.length) return [...DEFAULT_AUTO_BID_PLATFORMS];
  const allowed = new Set<string>(SELECTABLE_AUTO_BID_PLATFORMS);
  const out: BidPlatform[] = [];
  for (const raw of platforms) {
    const p = String(raw || "").trim().toLowerCase() as BidPlatform;
    if (!allowed.has(p)) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

export type ClassifyJobBucketOptions = {
  jd?: string;
  /** Override which platforms go to auto (from extension UI). */
  autoPlatforms?: readonly string[] | null;
  /** Force destination regardless of platform. */
  forceBucket?: JobBucket | null;
};

/**
 * Decide auto vs manually for resume import / PDF build.
 * Uses extension UI selection (autoPlatforms) or forceBucket override.
 */
export function classifyJobBucket(
  link: string,
  opts?: ClassifyJobBucketOptions
): JobBucket {
  if (opts?.forceBucket === "manually") return "manually";
  if (opts?.forceBucket === "auto") {
    const trimmed = (link || "").trim();
    const p = detectBidPlatform(trimmed);
    if (MANUAL_ONLY_PLATFORMS.includes(p)) return "manually";
    return "auto";
  }

  const autoPlatforms = normalizeAutoPlatforms(opts?.autoPlatforms);
  const trimmed = (link || "").trim();

  if (trimmed && !isLinkedInJobLink(trimmed)) {
    const fromLink = detectBidPlatform(trimmed);
    return isAutoBidPlatform(fromLink, autoPlatforms) ? "auto" : "manually";
  }

  for (const u of extractAtsUrlsFromText(opts?.jd || "")) {
    const p = detectBidPlatform(u);
    if (isAutoBidPlatform(p, autoPlatforms)) return "auto";
  }

  return "manually";
}

export async function listRunFolders(): Promise<string[]> {
  const root = getJobRoot();
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a));
  } catch {
    return [];
  }
}

export async function getLatestRunFolder(): Promise<string | null> {
  const folders = await listRunFolders();
  return folders[0] ?? null;
}

export async function runFolderExists(runFolder: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path.join(getJobRoot(), runFolder));
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/** Use preferred run folder when it exists under data/auto/job; otherwise latest. */
export async function resolveRunFolder(preferred?: string | null): Promise<string | null> {
  const trimmed = preferred?.trim();
  if (trimmed && (await runFolderExists(trimmed))) return trimmed;
  // Prefer flat automation queue when it has jobs.
  if (await runFolderExists("queue")) {
    try {
      const entries = await fs.readdir(path.join(getJobRoot(), "queue"));
      if (entries.some((n) => n.endsWith(".json"))) return "queue";
    } catch {
      // fall through
    }
  }
  return getLatestRunFolder();
}

function pdfFilenameFromJobFilename(jobFilename: string): string {
  return jobFilename.replace(/\.json$/i, ".pdf");
}

function safeFilenamePart(s: string, maxLen = 60): string {
  return (s || "unknown").replace(/[^a-zA-Z0-9-_]/g, "_").slice(0, maxLen) || "unknown";
}

function companySlug(company: string): string {
  return safeFilenamePart(company).toLowerCase();
}

/** Find PDF in run folder: exact json basename match, then fuzzy by company name in filename. */
export async function findPdfFilenameForJob(
  runFolder: string,
  jsonFilename: string,
  company: string
): Promise<string | null> {
  const pdfDir = path.join(getPdfRoot(), runFolder);
  const exact = pdfFilenameFromJobFilename(jsonFilename);
  if (await fileExists(path.join(pdfDir, exact))) return exact;

  let entries: string[] = [];
  try {
    entries = await fs.readdir(pdfDir);
  } catch {
    return null;
  }

  const slug = companySlug(company);
  if (!slug || slug === "unknown") return null;

  const pdfFiles = entries.filter((name) => name.toLowerCase().endsWith(".pdf"));
  const companyMatch = pdfFiles.find((name) => name.toLowerCase().includes(slug));
  if (companyMatch) return companyMatch;

  const loose = company
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 12);
  if (loose.length >= 4) {
    const looseMatch = pdfFiles.find((name) =>
      name.toLowerCase().replace(/[^a-z0-9]+/g, "").includes(loose)
    );
    if (looseMatch) return looseMatch;
  }

  return null;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function readProfileInfo(profile: unknown): BidJobProfileInfo | null {
  if (!profile || typeof profile !== "object") return null;
  const info = (profile as Record<string, unknown>).info;
  if (!info || typeof info !== "object") return null;
  const i = info as Record<string, unknown>;
  return {
    name: typeof i.name === "string" ? i.name.trim() : "",
    title: typeof i.title === "string" ? i.title.trim() : "",
    location: typeof i.location === "string" ? i.location.trim() : "",
    email: typeof i.email === "string" ? normalizeEmail(i.email) : "",
    phone: typeof i.phone === "string" ? i.phone.trim() : "",
    linkedin: typeof i.linkedin === "string" ? normalizeLinkedInUrl(i.linkedin) : "",
  };
}

function sanitizeBidProfile(profile: Record<string, unknown>): Record<string, unknown> {
  const info = profile.info;
  if (!info || typeof info !== "object") return profile;
  const i = info as Record<string, unknown>;
  return {
    ...profile,
    info: {
      ...i,
      email: typeof i.email === "string" ? normalizeEmail(i.email) : i.email,
      linkedin: typeof i.linkedin === "string" ? normalizeLinkedInUrl(i.linkedin) : i.linkedin,
    },
  };
}

const storedProfileInfoCache = new Map<string, BidJobProfileInfo | null>();

function mergeProfileInfo(
  fromJob: BidJobProfileInfo,
  fromStored: BidJobProfileInfo
): BidJobProfileInfo {
  return {
    name: fromJob.name || fromStored.name,
    title: fromJob.title || fromStored.title,
    location: fromJob.location || fromStored.location,
    email: fromJob.email || fromStored.email,
    phone: fromJob.phone || fromStored.phone,
    linkedin: fromJob.linkedin || fromStored.linkedin,
  };
}

async function fetchStoredProfileInfo(profileId: string): Promise<BidJobProfileInfo | null> {
  if (storedProfileInfoCache.has(profileId)) {
    return storedProfileInfoCache.get(profileId) ?? null;
  }
  if (!ObjectId.isValid(profileId)) {
    storedProfileInfoCache.set(profileId, null);
    return null;
  }
  try {
    const db = await getDb();
    const doc = await db.collection(collections.profiles).findOne(
      { _id: new ObjectId(profileId) },
      { projection: { profile: 1 } }
    );
    const info = readProfileInfo((doc as { profile?: unknown } | null)?.profile);
    storedProfileInfoCache.set(profileId, info);
    return info;
  } catch {
    storedProfileInfoCache.set(profileId, null);
    return null;
  }
}

export async function loadBidJobs(options?: {
  runFolder?: string;
  limit?: number;
  skipSubmitted?: boolean;
}): Promise<BidJobRecord[]> {
  const runFolder = (await resolveRunFolder(options?.runFolder)) ?? undefined;
  if (!runFolder) return [];

  const limit = Math.max(1, Math.min(100, options?.limit ?? 5));
  const skipSubmitted = options?.skipSubmitted !== false;
  const jobDir = path.join(getJobRoot(), runFolder);

  let entries: string[];
  try {
    entries = (await fs.readdir(jobDir))
      .filter((name) => name.endsWith(".json"))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }

  const jobs: BidJobRecord[] = [];
  storedProfileInfoCache.clear();

  for (const filename of entries) {
    if (jobs.length >= limit) break;

    const filePath = path.join(jobDir, filename);
    let raw: string;
    try {
      raw = await fs.readFile(filePath, "utf8");
    } catch {
      continue;
    }

    let job: Record<string, unknown>;
    try {
      job = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }

    const link = typeof job.link === "string" ? job.link.trim() : "";
    if (!link || isLinkedInJobLink(link)) continue;

    const rawStatus = typeof job._bidStatus === "string" ? job._bidStatus.trim() : "";
    let bidStatus: BidJobRecord["bidStatus"] = "pending";
    if (rawStatus === "submitted") {
      bidStatus = "submitted";
    } else if (
      rawStatus === "failed" ||
      rawStatus === "filled" ||
      rawStatus === "skipped"
    ) {
      // Legacy filled/skipped count as failed — leave the apply queue.
      bidStatus = "failed";
    }
    // Pending only. Submitted + failed are excluded so Apply-all does not loop one job forever.
    if (skipSubmitted && (bidStatus === "submitted" || bidStatus === "failed")) {
      continue;
    }

    let profileInfo = readProfileInfo(job.profile);
    if (!profileInfo?.email) continue;

    const profileId = typeof job.profileId === "string" ? job.profileId.trim() : "";
    if (profileInfo && profileId) {
      const storedInfo = await fetchStoredProfileInfo(profileId);
      if (storedInfo) profileInfo = mergeProfileInfo(profileInfo, storedInfo);
    }

    const company = typeof job.company === "string" ? job.company.trim() : "";
    const platform = detectBidPlatform(link);
    // Skip Lever / manual-only platforms even if a stale file sits under data/auto.
    if (!isAutoBidPlatform(platform)) {
      continue;
    }
    const pdfFilename = await findPdfFilenameForJob(runFolder, filename, company);
    const hasPdf = pdfFilename !== null;

    jobs.push({
      filename,
      runFolder,
      company: typeof job.company === "string" ? job.company.trim() : "",
      title: typeof job.title === "string" ? job.title.trim() : "",
      link,
      jd: typeof job.jd === "string" ? job.jd : typeof job.description === "string" ? job.description : "",
      profileId,
      templateId: typeof job.templateId === "string" ? job.templateId.trim() : "",
      profileInfo,
      profile:
        job.profile && typeof job.profile === "object"
          ? sanitizeBidProfile(job.profile as Record<string, unknown>)
          : null,
      summary: typeof (job.profile as Record<string, unknown> | undefined)?.summary === "string"
        ? String((job.profile as Record<string, unknown>).summary)
        : "",
      platform,
      pdfFilename: hasPdf ? pdfFilename : null,
      bidStatus,
      bidError: typeof job._bidError === "string" ? job._bidError : undefined,
    });
  }

  return jobs;
}

export async function updateBidJobStatus(
  runFolder: string,
  filename: string,
  status: BidJobRecord["bidStatus"],
  error?: string
): Promise<void> {
  if (status !== "pending" && status !== "submitted" && status !== "failed") {
    throw new Error(`Invalid bid status: ${status}`);
  }
  const filePath = getBidJobJsonPath(runFolder, filename);
  const raw = await fs.readFile(filePath, "utf8");
  const job = JSON.parse(raw) as Record<string, unknown>;
  job._bidStatus = status;
  job._bidUpdatedAt = new Date().toISOString();
  if (error) job._bidError = error;
  else delete job._bidError;
  await fs.writeFile(filePath, JSON.stringify(job, null, 2), "utf8");
}

function isFailedBidStatus(raw: string): boolean {
  const status = (raw || "").trim();
  return status === "failed" || status === "filled" || status === "skipped";
}

export interface FailedBidJobRef {
  runFolder: string;
  filename: string;
  company: string;
  error?: string;
}

async function listFailedBidJobsInFolder(runFolder: string): Promise<FailedBidJobRef[]> {
  const jobDir = path.join(getJobRoot(), runFolder);
  let entries: string[];
  try {
    entries = (await fs.readdir(jobDir)).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }

  const jobs: FailedBidJobRef[] = [];
  for (const filename of entries) {
    try {
      const raw = await fs.readFile(path.join(jobDir, filename), "utf8");
      const job = JSON.parse(raw) as Record<string, unknown>;
      const rawStatus = typeof job._bidStatus === "string" ? job._bidStatus : "";
      if (!isFailedBidStatus(rawStatus)) continue;
      jobs.push({
        runFolder,
        filename,
        company: typeof job.company === "string" ? job.company.trim() : filename,
        error: typeof job._bidError === "string" ? job._bidError : undefined,
      });
    } catch {
      // skip unreadable / malformed
    }
  }
  return jobs;
}

export async function listFailedBidJobs(options?: {
  runFolder?: string | null;
}): Promise<{ jobs: FailedBidJobRef[]; runFolders: string[] }> {
  const preferred = options?.runFolder?.trim();
  let runFolders: string[];
  if (preferred) {
    const resolved = await resolveRunFolder(preferred);
    runFolders = resolved ? [resolved] : [preferred];
  } else {
    runFolders = await listRunFolders();
  }
  const jobs: FailedBidJobRef[] = [];
  for (const folder of runFolders) {
    jobs.push(...(await listFailedBidJobsInFolder(folder)));
  }
  return { jobs, runFolders };
}

export async function resetFailedBidJobs(options?: {
  runFolder?: string | null;
}): Promise<{ resetCount: number; files: string[]; runFolders: string[] }> {
  const { jobs, runFolders } = await listFailedBidJobs(options);
  const files: string[] = [];
  for (const job of jobs) {
    await updateBidJobStatus(job.runFolder, job.filename, "pending");
    files.push(`${job.runFolder}/${job.filename}`);
  }
  return { resetCount: files.length, files, runFolders };
}

export function getBidJobPdfPath(runFolder: string, filename: string, company?: string): string {
  const exact = path.join(getPdfRoot(), runFolder, pdfFilenameFromJobFilename(filename));
  return exact;
}

export async function resolveBidJobPdfPath(
  runFolder: string,
  filename: string,
  company: string
): Promise<string> {
  const pdfFilename = await findPdfFilenameForJob(runFolder, filename, company);
  if (!pdfFilename) {
    throw new Error(`PDF not found for ${company} in ${BID_AUTO_PDF_DIR}/${runFolder}`);
  }
  return path.join(getPdfRoot(), runFolder, pdfFilename);
}

export function getBidJobJsonPath(runFolder: string, filename: string): string {
  return path.join(getJobRoot(), runFolder, filename);
}

/** Delete job JSON + resume PDF using paths from the loaded job record. */
export async function deleteBidJob(
  runFolder: string,
  filename: string,
  pdfFilename?: string | null
): Promise<{ deletedJson: boolean; deletedPdf: boolean }> {
  const jsonPath = getBidJobJsonPath(runFolder, filename);
  await fs.unlink(jsonPath);

  let deletedPdf = false;
  if (pdfFilename?.trim()) {
    const pdfPath = path.join(getPdfRoot(), runFolder, pdfFilename.trim());
    try {
      await fs.unlink(pdfPath);
      deletedPdf = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw err;
    }
  }

  return { deletedJson: true, deletedPdf };
}
