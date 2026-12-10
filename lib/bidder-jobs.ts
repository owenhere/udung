import { promises as fs } from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { collections, getDb } from "@/lib/db";
import {
  getManualProfileBase,
  getManualProfileJobRoot,
  getManualProfilePdfRoot,
  profileFolderSlug,
} from "@/lib/bid-jobs";
import type { ProfileData, ResumeData, ResumeTemplateData } from "@/types";

export const BIDDER_FINAL_STATUSES = ["applied", "expired", "not_exist", "other"] as const;
export type BidderFinalStatus = (typeof BIDDER_FINAL_STATUSES)[number];

export type BidderJobStatus = "pending" | "opened" | BidderFinalStatus;

export type BidderProfileInfo = {
  id: string;
  name: string;
  title: string;
  location: string;
  email: string;
  phone: string;
  linkedin: string;
  address: string;
  zipcode: string;
  dob: string;
  ssnLast4: string;
  unbidCount: number;
};

export type BidderJobCard = {
  profileId: string;
  profileName: string;
  relativePath: string;
  filename: string;
  company: string;
  title: string;
  link: string;
  location: string;
  status: BidderJobStatus;
  note: string;
  pdfAvailable: boolean;
  screenshotAvailable: boolean;
};

export type BidderReviewJob = {
  id: string;
  profileId: string;
  profileName: string;
  relativePath: string;
  company: string;
  title: string;
  link: string;
  status: string;
  note: string;
  bidderId: string;
  bidderName: string;
  updatedAt: string;
  screenshotAvailable: boolean;
  screenshotUrl: string;
};

export type BidderReviewBidder = {
  id: string;
  name: string;
};

function isFinalStatus(value: string): value is BidderFinalStatus {
  return (BIDDER_FINAL_STATUSES as readonly string[]).includes(value);
}

function startOfToday(): Date {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return start;
}

function isToday(value: unknown): boolean {
  if (!value) return false;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return false;
  return date.getTime() >= startOfToday().getTime();
}

function jobLink(data: Record<string, unknown>): string {
  return typeof data.link === "string" ? data.link.trim() : "";
}

type TodayApplication = {
  _id: ObjectId;
  associatedProfile: ObjectId;
  associatedJob?: { link?: string };
  bidderStatus?: string;
  status?: string;
  createdAt?: Date;
};

type BidderApplication = {
  _id: ObjectId;
  associatedProfile?: unknown;
  associatedJob?: { company?: unknown; title?: unknown; link?: unknown; location?: unknown };
  status?: unknown;
  bidderStatus?: unknown;
  bidderUserId?: unknown;
  bidderNote?: unknown;
  bidderRelativePath?: unknown;
  bidderScreenshotAt?: unknown;
  bidderScreenshotUrl?: unknown;
  bidderScreenshotPath?: unknown;
  resume?: unknown;
  createdAt?: unknown;
};

async function todayApplicationsForProfiles(profileIds: ObjectId[]): Promise<TodayApplication[]> {
  if (!profileIds.length) return [];
  const db = await getDb();
  return db
    .collection(collections.applications)
    .find(
      {
        associatedProfile: { $in: profileIds },
        createdAt: { $gte: startOfToday() },
      },
      {
        projection: {
          associatedProfile: 1,
          "associatedJob.link": 1,
          bidderStatus: 1,
          status: 1,
          createdAt: 1,
        },
      }
    )
    .toArray() as Promise<TodayApplication[]>;
}

async function bidderStatusByLink(doc: { _id: ObjectId; profile?: ProfileData }) {
  const { items } = await jobsForProfile(doc);
  const map = new Map<string, BidderJobStatus>();
  for (const item of items) {
    const link = jobLink(item.data);
    if (!link) continue;
    map.set(link, jobStatus(item.data));
  }
  return { items, map };
}

function applicationStillAvailable(
  app: TodayApplication,
  statusByLink: Map<string, BidderJobStatus>
): boolean {
  const stored = typeof app.bidderStatus === "string" ? app.bidderStatus.trim() : "";
  if (stored) return stored === "pending" || stored === "opened";
  const status = typeof app.status === "string" ? app.status.trim() : "";
  if (status === "applied" || status === "expired" || status === "not_exist" || status === "other") {
    return false;
  }
  const link = typeof app.associatedJob?.link === "string" ? app.associatedJob.link.trim() : "";
  const fileStatus = link ? statusByLink.get(link) : undefined;
  return !fileStatus || fileStatus === "pending" || fileStatus === "opened";
}

function profileIdFilter(profileId: string) {
  return ObjectId.isValid(profileId) ? { $in: [new ObjectId(profileId), profileId] } : profileId;
}

function applicationLink(app: BidderApplication): string {
  return typeof app.associatedJob?.link === "string" ? app.associatedJob.link.trim() : "";
}

function applicationOwner(app: BidderApplication): string {
  if (typeof app.bidderUserId === "string") return app.bidderUserId.trim();
  return app.bidderUserId ? String(app.bidderUserId) : "";
}

function applicationBidderStatus(app: BidderApplication): string {
  return typeof app.bidderStatus === "string" ? app.bidderStatus.trim() : "";
}

function cardFromApplication(
  app: BidderApplication,
  profileName: string,
  relativePath: string,
  status: BidderJobStatus
): BidderJobCard {
  const job = app.associatedJob ?? {};
  const rel = relativePath || String(app._id);
  return {
    profileId: String(app.associatedProfile ?? ""),
    profileName,
    relativePath: rel,
    filename: rel.split("/").pop() || `${String(app._id)}.json`,
    company: typeof job.company === "string" ? job.company : "",
    title: typeof job.title === "string" ? job.title : "",
    link: typeof job.link === "string" ? job.link : "",
    location: typeof job.location === "string" ? job.location : "",
    status,
    note: typeof app.bidderNote === "string" ? app.bidderNote : "",
    pdfAvailable: Boolean(app.resume),
    screenshotAvailable: Boolean(app.bidderScreenshotAt || app.bidderScreenshotUrl),
  };
}

async function findBidderApplication(
  profileId: string,
  relativePath: string
): Promise<BidderApplication | null> {
  const db = await getDb();
  const profileFilter = profileIdFilter(profileId);
  if (/^[a-fA-F0-9]{24}$/.test(relativePath)) {
    const byId = await db.collection(collections.applications).findOne({
      _id: new ObjectId(relativePath),
      associatedProfile: profileFilter,
    });
    if (byId) return byId as BidderApplication;
  }
  const byPath = await db.collection(collections.applications).findOne(
    {
      associatedProfile: profileFilter,
      bidderRelativePath: relativePath,
    },
    { sort: { createdAt: -1 } }
  );
  if (byPath) return byPath as BidderApplication;

  const rel = safeRelative(relativePath);
  if (!rel || !ObjectId.isValid(profileId)) return null;
  const docs = await loadProfileDocs([new ObjectId(profileId)]);
  const raw = docs[0];
  if (!raw) return null;
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const data = await readJob(path.join(getManualProfileJobRoot(slug), rel));
  const link = data ? jobLink(data) : "";
  if (!link) return null;
  const byLink = await db.collection(collections.applications).findOne(
    {
      associatedProfile: profileFilter,
      "associatedJob.link": link,
      createdAt: { $gte: startOfToday() },
    },
    { sort: { createdAt: -1 } }
  );
  return (byLink as BidderApplication | null) ?? null;
}

async function matchingJobFile(
  doc: { _id: ObjectId; profile?: ProfileData },
  link: string
) {
  if (!link) return null;
  const { slug, items } = await jobsForProfile(doc);
  const item = items.find((entry) => jobLink(entry.data) === link);
  return item ? { slug, item } : null;
}

async function updateJobFileIfPresent(
  profileId: string,
  relativePath: string,
  update: (data: Record<string, unknown>) => void
) {
  const rel = safeRelative(relativePath);
  if (!rel || !ObjectId.isValid(profileId)) return;
  const docs = await loadProfileDocs([new ObjectId(profileId)]);
  const raw = docs[0];
  if (!raw) return;
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const full = path.join(getManualProfileJobRoot(slug), rel);
  const data = await readJob(full);
  if (!data) return;
  update(data);
  await writeJob(full, data).catch(() => undefined);
}

async function generateApplicationPdf(
  app: BidderApplication
): Promise<{ buffer: Buffer; filename: string } | null> {
  const resume = app.resume as ResumeData | undefined;
  if (!resume || typeof resume !== "object") return null;
  const db = await getDb();
  const profileId = String(app.associatedProfile ?? "");
  let templateString = "";
  if (ObjectId.isValid(profileId)) {
    const profile = await db.collection(collections.profiles).findOne(
      { _id: new ObjectId(profileId) },
      { projection: { templateId: 1 } }
    );
    const templateId = (profile as { templateId?: ObjectId } | null)?.templateId;
    if (templateId) {
      const template = await db.collection(collections.templates).findOne({ _id: templateId });
      if (typeof (template as { template?: unknown } | null)?.template === "string") {
        templateString = String((template as unknown as { template: string }).template);
      }
    }
  }
  if (!templateString) {
    const template = await db.collection(collections.templates).findOne({});
    if (typeof (template as { template?: unknown } | null)?.template === "string") {
      templateString = String((template as unknown as { template: string }).template);
    }
  }
  if (!templateString) return null;

  const { buildResumeTemplateData, compileResumeTemplate } = await import("@/lib/handlebars");
  const templateData: ResumeTemplateData = {
    info: resume.info,
    summary: resume.summary,
    skills: resume.skills,
    education: resume.education,
    experience: resume.experience,
    certifications: resume.certifications,
    projects: resume.projects,
  };
  const htmlContent = compileResumeTemplate(templateString, buildResumeTemplateData(templateData));
  const fullHtml = htmlContent.includes("<html")
    ? htmlContent
    : `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0!important;padding:0!important;background:#fff!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;}</style></head><body>${htmlContent}</body></html>`;
  const { launchPuppeteerBrowser } = await import("@/lib/puppeteer-launch");
  const browser = await launchPuppeteerBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(fullHtml, { waitUntil: "load" });
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      preferCSSPageSize: true,
      margin: { top: "0.45in", right: "0.5in", bottom: "0.45in", left: "0.5in" },
    });
    const company =
      typeof app.associatedJob?.company === "string" ? app.associatedJob.company : "resume";
    return {
      buffer: Buffer.from(pdfBuffer),
      filename: `resume-${company.replace(/[^a-zA-Z0-9-_]/g, "-")}.pdf`,
    };
  } finally {
    await browser.close();
  }
}

async function markTodayApplicationBidderStatus(options: {
  profileId: string;
  link: string;
  status: string;
  userId: string;
  note?: string;
  relativePath?: string;
}) {
  if (!options.link || !ObjectId.isValid(options.profileId)) return;
  const db = await getDb();
  const match = await db.collection(collections.applications).findOne(
    {
      associatedProfile: new ObjectId(options.profileId),
      "associatedJob.link": options.link,
      createdAt: { $gte: startOfToday() },
    },
    { sort: { createdAt: -1 }, projection: { _id: 1 } }
  );
  if (!match) return;
  const set: Record<string, unknown> = {
    bidderStatus: options.status,
    bidderUserId: options.userId,
    bidderUpdatedAt: new Date(),
    updatedAt: new Date(),
  };
  if (options.status === "applied" || options.status === "expired" || options.status === "not_exist" || options.status === "other") {
    set.status = options.status;
  } else if (options.status === "opened") {
    set.status = "pending";
  }
  if (typeof options.note === "string") set.bidderNote = options.note.trim();
  if (options.relativePath) set.bidderRelativePath = options.relativePath;
  set.bidderPaid = false;
  await db.collection(collections.applications).updateOne({ _id: match._id }, { $set: set });
}

export function isBidderFinalStatus(value: unknown): value is BidderFinalStatus {
  return typeof value === "string" && isFinalStatus(value);
}

function jobStatus(record: Record<string, unknown>): BidderJobStatus {
  const raw = typeof record._bidderStatus === "string" ? record._bidderStatus.trim() : "";
  if (isFinalStatus(raw)) return raw;
  if (raw === "opened") return "opened";
  return "pending";
}

function safeRelative(rel: string): string | null {
  const normalized = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("..") || path.isAbsolute(normalized)) return null;
  if (!normalized.endsWith(".json")) return null;
  return normalized;
}

function bidderJobKey(rel: string): string | null {
  const trimmed = rel.trim();
  if (/^[a-fA-F0-9]{24}$/.test(trimmed)) return trimmed;
  return safeRelative(trimmed);
}

async function listJsonFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listJsonFiles(full, rel)));
    else if (e.isFile() && e.name.endsWith(".json")) out.push(rel.replace(/\\/g, "/"));
  }
  return out;
}

function jobTimestamp(filename: string): number {
  const m = filename.match(/-(\d{10,})-/);
  return m ? Number(m[1]) : 0;
}

async function pdfExists(profileSlug: string, relativeJson: string): Promise<boolean> {
  const pdfRel = relativeJson.replace(/\.json$/i, ".pdf");
  const pdfPath = path.join(getManualProfilePdfRoot(profileSlug), pdfRel);
  try {
    await fs.access(pdfPath);
    return true;
  } catch {
    return false;
  }
}

const SCREENSHOT_ROOT = path.join(process.cwd(), "screenshots");
const REVIEW_STATUSES = ["opened", "applied", "expired", "not_exist", "other"];

function screenshotFilePath(profileSlug: string, relativeJson: string) {
  return path.join(
    getManualProfileBase(profileSlug),
    "screenshots",
    relativeJson.replace(/\.json$/i, ".jpg")
  );
}

function screenshotStorePath(profileId: string, relativeJson: string) {
  const safe = relativeJson
    .replace(/\\/g, "/")
    .replace(/[^a-zA-Z0-9._/-]/g, "_")
    .replace(/\//g, "__")
    .replace(/\.json$/i, "");
  return path.join(SCREENSHOT_ROOT, profileId, `${safe || "job"}.jpg`);
}

function resolveStoredScreenshot(stored: string) {
  if (!stored) return "";
  return path.isAbsolute(stored) ? stored : path.join(process.cwd(), stored);
}

async function fileExists(filePath: string) {
  if (!filePath) return false;
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function removeScreenshotFiles(profileId: string, slug: string, rel: string, storedPath?: string) {
  const paths = new Set<string>([
    screenshotStorePath(profileId, rel),
    ...screenshotFileCandidates(slug, rel),
    ...sharedScreenshotCandidates(rel),
  ]);
  if (storedPath) paths.add(resolveStoredScreenshot(storedPath));
  for (const candidate of paths) {
    await fs.unlink(candidate).catch(() => undefined);
  }
}

async function moveScreenshotToStore(profileId: string, relativePath: string, sourcePath: string) {
  const dest = screenshotStorePath(profileId, relativePath);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  if (path.resolve(sourcePath) !== path.resolve(dest)) {
    if (!(await fileExists(dest))) await fs.copyFile(sourcePath, dest);
    if (path.resolve(sourcePath).startsWith(path.resolve(process.cwd(), "data", "manually"))) {
      await fs.unlink(sourcePath).catch(() => undefined);
    }
  }
  return dest;
}

function screenshotFileCandidates(profileSlug: string, relativeJson: string) {
  const nested = screenshotFilePath(profileSlug, relativeJson);
  const flatName = relativeJson.replace(/\\/g, "/").replace(/\//g, "__").replace(/\.json$/i, ".jpg");
  const flat = path.join(getManualProfileBase(profileSlug), "screenshots", flatName);
  return nested === flat ? [nested] : [nested, flat];
}

function sharedScreenshotCandidates(relativeJson: string) {
  const nested = path.join(
    process.cwd(),
    "data",
    "manually",
    "screenshots",
    relativeJson.replace(/\.json$/i, ".jpg")
  );
  const flatName = relativeJson.replace(/\\/g, "/").replace(/\//g, "__").replace(/\.json$/i, ".jpg");
  const flat = path.join(process.cwd(), "data", "manually", "screenshots", flatName);
  return nested === flat ? [nested] : [nested, flat];
}

async function existingScreenshotPath(
  profileSlug: string,
  relativeJson: string,
  storedPath?: string
): Promise<string | null> {
  const candidates = [
    ...screenshotFileCandidates(profileSlug, relativeJson),
    ...sharedScreenshotCandidates(relativeJson),
  ];
  const base = path.basename(relativeJson).replace(/\.json$/i, ".jpg");
  candidates.push(
    path.join(process.cwd(), "data", "manually", "screenshots", "queue", base),
    path.join(process.cwd(), "data", "manually", "screenshots", base)
  );
  if (storedPath) {
    const resolved = resolveStoredScreenshot(storedPath);
    candidates.push(resolved);
    const storedBase = path.basename(resolved);
    candidates.push(
      path.join(process.cwd(), "data", "manually", "screenshots", "queue", storedBase),
      path.join(process.cwd(), "data", "manually", "screenshots", storedBase)
    );
  }
  for (const candidate of candidates) {
    if (candidate && (await fileExists(candidate))) return candidate;
  }
  return null;
}

async function screenshotExists(
  profileSlug: string,
  relativeJson: string,
  profileId?: string
): Promise<boolean> {
  if (profileId && (await fileExists(screenshotStorePath(profileId, relativeJson)))) return true;
  return Boolean(await existingScreenshotPath(profileSlug, relativeJson));
}

function screenshotPublicUrl(profileId: string, relativePath: string, at?: string, applicationId?: string) {
  const params = new URLSearchParams({ profileId, relativePath });
  if (applicationId) params.set("applicationId", applicationId);
  if (at) params.set("t", at);
  return `/api/admin/bidder-jobs/screenshot?${params.toString()}`;
}

function screenshotRelativePath(filePath: string) {
  return path.relative(process.cwd(), filePath).replace(/\\/g, "/");
}

async function latestApplicationForJob(profileId: string, link: string) {
  if (!link || !ObjectId.isValid(profileId)) return null;
  const db = await getDb();
  const filter = {
    associatedProfile: new ObjectId(profileId),
    "associatedJob.link": link,
  };
  const today = await db.collection(collections.applications).findOne(filter, {
    sort: { createdAt: -1 },
    projection: { _id: 1, bidderScreenshotUrl: 1, createdAt: 1 },
  });
  return today;
}

async function saveScreenshotUrl(
  profileId: string,
  link: string,
  url: string,
  filePath: string,
  relativePath?: string
) {
  const match = await latestApplicationForJob(profileId, link);
  if (!match) return;
  const db = await getDb();
  const applicationId = String(match._id);
  const storedUrl = url.includes("applicationId=")
    ? url
    : `${url}${url.includes("?") ? "&" : "?"}applicationId=${encodeURIComponent(applicationId)}`;
  await db.collection(collections.applications).updateOne(
    { _id: match._id },
    {
      $set: {
        bidderScreenshotUrl: storedUrl,
        bidderScreenshotPath: screenshotRelativePath(filePath),
        bidderScreenshotAt: new Date(),
        ...(relativePath ? { bidderRelativePath: relativePath } : {}),
        updatedAt: new Date(),
      },
    }
  );
  return storedUrl;
}

async function clearScreenshotUrl(profileId: string, link: string) {
  if (!link || !ObjectId.isValid(profileId)) return;
  const db = await getDb();
  await db.collection(collections.applications).updateMany(
    {
      associatedProfile: new ObjectId(profileId),
      "associatedJob.link": link,
    },
    {
      $unset: {
        bidderScreenshotUrl: "",
        bidderScreenshotPath: "",
        bidderScreenshotAt: "",
      },
      $set: { updatedAt: new Date() },
    }
  );
}

function profileInfoFromDoc(doc: {
  _id: ObjectId;
  profile?: ProfileData;
}): Omit<BidderProfileInfo, "unbidCount"> {
  const info = doc.profile?.info;
  return {
    id: doc._id.toString(),
    name: info?.name ?? "",
    title: info?.title ?? "",
    location: info?.location ?? "",
    email: info?.email ?? "",
    phone: info?.phone ?? "",
    linkedin: info?.linkedin ?? "",
    address: info?.address ?? "",
    zipcode: info?.zipcode ?? "",
    dob: info?.dob ?? "",
    ssnLast4: info?.ssnLast4 ?? "",
  };
}

async function loadProfileDocs(profileIds: ObjectId[]) {
  if (!profileIds.length) return [];
  const db = await getDb();
  return db
    .collection(collections.profiles)
    .find({ _id: { $in: profileIds } })
    .toArray();
}

async function readJob(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function writeJob(filePath: string, data: Record<string, unknown>) {
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
}

function slugForProfile(doc: { _id: ObjectId; profile?: ProfileData }) {
  return profileFolderSlug(doc.profile?.info?.name ?? "", doc._id.toString());
}

async function resolveProfileSlug(doc: { _id: ObjectId; profile?: ProfileData }) {
  const preferred = slugForProfile(doc);
  try {
    await fs.access(getManualProfileBase(preferred));
    return preferred;
  } catch {
    // Fall through to id-suffix lookup when the profile name changed.
  }
  const parent = path.dirname(getManualProfileBase(preferred));
  const idPart = doc._id.toString().replace(/[^a-zA-Z0-9]/g, "").slice(-8) || "unknown";
  try {
    const entries = await fs.readdir(parent, { withFileTypes: true });
    const match = entries.find((e) => e.isDirectory() && e.name.endsWith(`_${idPart}`));
    if (match) return match.name;
  } catch {
    // ignore missing bucket
  }
  return preferred;
}

function toObjectIds(raw: unknown): ObjectId[] {
  if (!Array.isArray(raw)) return [];
  const out: ObjectId[] = [];
  for (const id of raw) {
    if (id instanceof ObjectId) {
      out.push(id);
      continue;
    }
    const value =
      typeof id === "string"
        ? id
        : id && typeof id === "object" && "toString" in id
          ? String(id)
          : "";
    if (value && ObjectId.isValid(value)) out.push(new ObjectId(value));
  }
  return out;
}

async function jobsForProfile(doc: { _id: ObjectId; profile?: ProfileData }) {
  const slug = await resolveProfileSlug(doc);
  const root = getManualProfileJobRoot(slug);
  const rels = await listJsonFiles(root);
  rels.sort((a, b) => {
    const ka = jobTimestamp(path.basename(a));
    const kb = jobTimestamp(path.basename(b));
    if (ka !== kb) return ka - kb;
    return a.localeCompare(b);
  });
  const items: { rel: string; full: string; data: Record<string, unknown> }[] = [];
  const batchSize = 32;
  for (let i = 0; i < rels.length; i += batchSize) {
    const batch = rels.slice(i, i + batchSize);
    const loaded = await Promise.all(
      batch.map(async (rel) => {
        const full = path.join(root, rel);
        const data = await readJob(full);
        return { rel, full, data };
      })
    );
    for (const item of loaded) {
      if (!item.data) continue;
      items.push({ rel: item.rel, full: item.full, data: item.data });
    }
  }
  return { slug, root, items };
}

export async function listBidderProfiles(
  accessibleProfileIds: ObjectId[]
): Promise<BidderProfileInfo[]> {
  const docs = await loadProfileDocs(accessibleProfileIds);
  const apps = await todayApplicationsForProfiles(accessibleProfileIds);
  const appsByProfile = new Map<string, TodayApplication[]>();
  for (const app of apps) {
    const id = String(app.associatedProfile);
    const list = appsByProfile.get(id) ?? [];
    list.push(app);
    appsByProfile.set(id, list);
  }
  const out: BidderProfileInfo[] = [];
  for (const raw of docs) {
    const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
    const { map } = await bidderStatusByLink(doc);
    const profileApps = appsByProfile.get(doc._id.toString()) ?? [];
    const unbidCount = profileApps.filter((app) => applicationStillAvailable(app, map)).length;
    out.push({ ...profileInfoFromDoc(doc), unbidCount });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

async function toCard(
  doc: { _id: ObjectId; profile?: ProfileData },
  slug: string,
  rel: string,
  data: Record<string, unknown>
): Promise<BidderJobCard> {
  return {
    profileId: doc._id.toString(),
    profileName: doc.profile?.info?.name ?? "",
    relativePath: rel,
    filename: path.basename(rel),
    company: typeof data.company === "string" ? data.company : "",
    title: typeof data.title === "string" ? data.title : "",
    link: typeof data.link === "string" ? data.link : "",
    location: typeof data.location === "string" ? data.location : "",
    status: jobStatus(data),
    note: typeof data._bidderNote === "string" ? data._bidderNote : "",
    pdfAvailable: await pdfExists(slug, rel),
    screenshotAvailable: await screenshotExists(slug, rel, doc._id.toString()),
  };
}

export async function listOpenedJobsForBidder(
  accessibleProfileIds: ObjectId[],
  userId: string,
  profileId?: string
): Promise<BidderJobCard[]> {
  const docs = await loadProfileDocs(accessibleProfileIds);
  const profileNameById = new Map(
    docs.map((raw) => {
      const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
      return [doc._id.toString(), doc.profile?.info?.name ?? ""] as const;
    })
  );
  const profileIds = accessibleProfileIds.filter((id) => !profileId || id.toString() === profileId);
  const db = await getDb();
  const openedApps = profileIds.length
    ? ((await db
        .collection(collections.applications)
        .find({
          associatedProfile: { $in: [...profileIds, ...profileIds.map((id) => id.toString())] },
          bidderStatus: "opened",
          createdAt: { $gte: startOfToday() },
        })
        .sort({ bidderOpenedAt: 1, createdAt: 1, _id: 1 })
        .toArray()) as BidderApplication[])
    : [];

  const cards: BidderJobCard[] = [];
  const seen = new Set<string>();
  for (const app of openedApps) {
    const owner = applicationOwner(app);
    if (owner && owner !== userId) continue;
    const profileKey = String(app.associatedProfile ?? "");
    if (profileId && profileKey !== profileId) continue;
    const relativePath =
      typeof app.bidderRelativePath === "string" && app.bidderRelativePath.trim()
        ? app.bidderRelativePath.trim()
        : String(app._id);
    const card = cardFromApplication(
      app,
      profileNameById.get(profileKey) || "",
      relativePath,
      "opened"
    );
    cards.push(card);
    seen.add(`${card.profileId}:${card.link || card.relativePath}`);
  }

  for (const raw of docs) {
    const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
    if (profileId && doc._id.toString() !== profileId) continue;
    const { slug, items } = await jobsForProfile(doc);
    const todayLinks = new Set(
      (await todayApplicationsForProfiles([doc._id]))
        .map((app) => (typeof app.associatedJob?.link === "string" ? app.associatedJob.link.trim() : ""))
        .filter(Boolean)
    );
    for (const item of items) {
      if (jobStatus(item.data) !== "opened") continue;
      const owner = typeof item.data._bidderUserId === "string" ? item.data._bidderUserId : "";
      if (owner && owner !== userId) continue;
      const link = jobLink(item.data);
      const openedToday = isToday(item.data._bidderOpenedAt);
      if (!openedToday && !(link && todayLinks.has(link))) continue;
      const key = `${doc._id.toString()}:${link || item.rel}`;
      if (seen.has(key)) continue;
      cards.push(await toCard(doc, slug, item.rel, item.data));
      seen.add(key);
    }
  }
  return cards;
}

export async function resetOpenedJobsForBidder(options: {
  accessibleProfileIds: ObjectId[];
  userId: string;
}): Promise<number> {
  const opened = await listOpenedJobsForBidder(options.accessibleProfileIds, options.userId);
  let reset = 0;
  const db = await getDb();

  for (const job of opened) {
    if (!ObjectId.isValid(job.profileId)) continue;
    const docs = await loadProfileDocs([new ObjectId(job.profileId)]);
    const raw = docs[0];
    if (!raw) continue;
    const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
    const slug = await resolveProfileSlug(doc);
    const app = await findBidderApplication(job.profileId, job.relativePath);
    const fileRel =
      safeRelative(job.relativePath) ||
      (app && typeof app.bidderRelativePath === "string" ? safeRelative(app.bidderRelativePath) : null);

    if (fileRel) {
      await removeScreenshotFiles(job.profileId, slug, fileRel);
      const full = path.join(getManualProfileJobRoot(slug), fileRel);
      const data = await readJob(full);
      if (data && jobStatus(data) === "opened") {
        const owner = typeof data._bidderUserId === "string" ? data._bidderUserId : "";
        if (!owner || owner === options.userId) {
          delete data._bidderStatus;
          delete data._bidderUserId;
          delete data._bidderOpenedAt;
          delete data._bidderUpdatedAt;
          delete data._bidderNote;
          delete data._bidderScreenshotAt;
          delete data._bidderScreenshotUrl;
          delete data._bidderScreenshotPath;
          await writeJob(full, data);
        }
      }
    }
    await removeScreenshotFiles(job.profileId, slug, job.relativePath);

    if (app && applicationBidderStatus(app) === "opened") {
      const owner = applicationOwner(app);
      if (!owner || owner === options.userId) {
        await db.collection(collections.applications).updateOne(
          { _id: app._id },
          {
            $set: { bidderStatus: "pending", status: "pending", updatedAt: new Date() },
            $unset: {
              bidderUserId: "",
              bidderUpdatedAt: "",
              bidderOpenedAt: "",
              bidderNote: "",
              bidderScreenshotUrl: "",
              bidderScreenshotPath: "",
              bidderScreenshotAt: "",
            },
          }
        );
      }
    } else if (job.link) {
      const match = await db.collection(collections.applications).findOne(
        {
          associatedProfile: new ObjectId(job.profileId),
          "associatedJob.link": job.link,
          createdAt: { $gte: startOfToday() },
          bidderStatus: "opened",
        },
        { sort: { createdAt: -1 }, projection: { _id: 1 } }
      );
      if (match) {
        await db.collection(collections.applications).updateOne(
          { _id: match._id },
          {
            $set: { bidderStatus: "pending", status: "pending", updatedAt: new Date() },
            $unset: {
              bidderUserId: "",
              bidderUpdatedAt: "",
              bidderOpenedAt: "",
              bidderNote: "",
              bidderScreenshotUrl: "",
              bidderScreenshotPath: "",
              bidderScreenshotAt: "",
            },
          }
        );
      } else {
        await clearScreenshotUrl(job.profileId, job.link);
      }
    }
    reset += 1;
  }

  return reset;
}

export async function openBidderBatch(options: {
  accessibleProfileIds: ObjectId[];
  userId: string;
  profileId: string;
  limit?: number;
}): Promise<{ jobs: BidderJobCard[]; remaining: number }> {
  const limit = Math.max(1, Math.min(5, options.limit ?? 5));
  if (!ObjectId.isValid(options.profileId)) {
    throw new Error("Invalid profile");
  }
  const allowed = options.accessibleProfileIds.some((id) => id.toString() === options.profileId);
  if (!allowed) throw new Error("Profile is not assigned to this bidder");

  const existing = await listOpenedJobsForBidder(
    options.accessibleProfileIds,
    options.userId,
    options.profileId
  );
  if (existing.length) {
    const remainingProfiles = await listBidderProfiles(options.accessibleProfileIds);
    const remaining =
      remainingProfiles.find((p) => p.id === options.profileId)?.unbidCount ?? existing.length;
    return { jobs: existing.slice(0, limit), remaining };
  }

  const docs = await loadProfileDocs(
    options.accessibleProfileIds.filter((id) => id.toString() === options.profileId)
  );
  const raw = docs[0];
  if (!raw) throw new Error("Profile not found");
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const { map } = await bidderStatusByLink(doc);
  const db = await getDb();
  const todayApps = (await db
    .collection(collections.applications)
    .find({
      associatedProfile: { $in: [doc._id, doc._id.toString()] },
      createdAt: { $gte: startOfToday() },
    })
    .sort({ createdAt: 1, _id: 1 })
    .toArray()) as BidderApplication[];

  const pending = todayApps.filter((app) => {
    if (!applicationLink(app)) return false;
    if (applicationBidderStatus(app) === "opened") return false;
    return applicationStillAvailable(app as TodayApplication, map);
  });

  const now = new Date();
  const cards: BidderJobCard[] = [];
  for (const app of pending) {
    if (cards.length >= limit) break;
    const link = applicationLink(app);
    const file = await matchingJobFile(doc, link);
    const relativePath = file?.item.rel || String(app._id);
    const claimed = await db.collection(collections.applications).updateOne(
      {
        _id: app._id,
        $or: [
          { bidderStatus: "pending" },
          { bidderStatus: { $exists: false } },
          { bidderStatus: null },
          { bidderStatus: "" },
        ],
      },
      {
        $set: {
          bidderStatus: "opened",
          bidderUserId: options.userId,
          bidderUpdatedAt: now,
          bidderOpenedAt: now,
          bidderRelativePath: relativePath,
          bidderPaid: false,
          status: "pending",
          updatedAt: now,
        },
      }
    );
    if (!claimed.modifiedCount) continue;

    if (file && jobStatus(file.item.data) === "pending") {
      const fresh = await readJob(file.item.full);
      if (fresh && jobStatus(fresh) === "pending") {
        fresh._bidderStatus = "opened";
        fresh._bidderUserId = options.userId;
        fresh._bidderOpenedAt = now.toISOString();
        await writeJob(file.item.full, fresh).catch(() => undefined);
      }
    }

    cards.push(
      cardFromApplication(
        { ...app, bidderRelativePath: relativePath, bidderStatus: "opened" },
        doc.profile?.info?.name ?? "",
        relativePath,
        "opened"
      )
    );
  }

  const remaining = Math.max(0, pending.length - cards.length);
  return { jobs: cards, remaining };
}

export async function setBidderJobStatus(options: {
  accessibleProfileIds: ObjectId[];
  userId: string;
  isAdmin: boolean;
  profileId: string;
  relativePath: string;
  status: BidderFinalStatus;
  note?: string;
}): Promise<BidderJobCard> {
  const rel = bidderJobKey(options.relativePath);
  if (!rel) throw new Error("Invalid job path");
  if (!ObjectId.isValid(options.profileId)) throw new Error("Invalid profile");
  const allowed = options.accessibleProfileIds.some((id) => id.toString() === options.profileId);
  if (!allowed && !options.isAdmin) throw new Error("Profile is not assigned to this bidder");

  const docs = await loadProfileDocs([new ObjectId(options.profileId)]);
  const raw = docs[0];
  if (!raw) throw new Error("Profile not found");
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const app = await findBidderApplication(options.profileId, options.relativePath);
  const fileRel = safeRelative(options.relativePath);
  const full = fileRel ? path.join(getManualProfileJobRoot(slug), fileRel) : "";
  const data = fileRel ? await readJob(full) : null;
  if (!app && !data) throw new Error("Job not found");

  const owner = app
    ? applicationOwner(app)
    : typeof data?._bidderUserId === "string"
      ? data._bidderUserId
      : "";
  const current = app
    ? applicationBidderStatus(app) || (data ? jobStatus(data) : "pending")
    : data
      ? jobStatus(data)
      : "pending";
  if (!options.isAdmin) {
    if (current === "pending" || !current) throw new Error("Open the job first");
    if (owner && owner !== options.userId) {
      throw new Error("This job is opened by another bidder");
    }
  }

  const screenshotReady = app
    ? Boolean(app.bidderScreenshotAt || app.bidderScreenshotUrl || app.bidderScreenshotPath) ||
      (await fileExists(screenshotStorePath(options.profileId, options.relativePath))) ||
      (await screenshotExists(slug, rel, options.profileId))
    : await screenshotExists(slug, rel, options.profileId);
  if (!options.isAdmin && options.status === "applied" && !screenshotReady) {
    throw new Error("Capture the job screen before marking applied");
  }

  if (data && fileRel) {
    data._bidderStatus = options.status;
    data._bidderUserId = options.userId;
    data._bidderUpdatedAt = new Date().toISOString();
    if (typeof options.note === "string") data._bidderNote = options.note.trim();
    await writeJob(full, data);
  } else if (app && typeof app.bidderRelativePath === "string") {
    await updateJobFileIfPresent(options.profileId, app.bidderRelativePath, (file) => {
      file._bidderStatus = options.status;
      file._bidderUserId = options.userId;
      file._bidderUpdatedAt = new Date().toISOString();
      if (typeof options.note === "string") file._bidderNote = options.note.trim();
    });
  }

  if (app) {
    const set: Record<string, unknown> = {
      bidderStatus: options.status,
      bidderUserId: options.userId,
      bidderUpdatedAt: new Date(),
      bidderRelativePath:
        typeof app.bidderRelativePath === "string" && app.bidderRelativePath.trim()
          ? app.bidderRelativePath
          : options.relativePath,
      bidderPaid: false,
      status: options.status,
      updatedAt: new Date(),
    };
    if (typeof options.note === "string") set.bidderNote = options.note.trim();
    await getDb().then((db) =>
      db.collection(collections.applications).updateOne({ _id: app._id }, { $set: set })
    );
    return cardFromApplication(
      { ...app, bidderStatus: options.status, bidderNote: typeof options.note === "string" ? options.note.trim() : app.bidderNote },
      doc.profile?.info?.name ?? "",
      options.relativePath,
      options.status
    );
  }

  await markTodayApplicationBidderStatus({
    profileId: options.profileId,
    link: data ? jobLink(data) : "",
    status: options.status,
    userId: options.userId,
    note: options.note,
    relativePath: rel,
  });
  return toCard(doc, slug, fileRel || rel, data as Record<string, unknown>);
}

export async function readBidderJobPdf(options: {
  accessibleProfileIds: ObjectId[];
  profileId: string;
  relativePath: string;
  isAdmin: boolean;
}): Promise<{ buffer: Buffer; filename: string } | null> {
  const rel = bidderJobKey(options.relativePath);
  if (!rel) return null;
  if (!ObjectId.isValid(options.profileId)) return null;
  const allowed = options.accessibleProfileIds.some((id) => id.toString() === options.profileId);
  if (!allowed && !options.isAdmin) return null;
  const docs = await loadProfileDocs([new ObjectId(options.profileId)]);
  const raw = docs[0];
  if (!raw) return null;
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const app = await findBidderApplication(options.profileId, options.relativePath);
  const fileRel =
    safeRelative(options.relativePath) ||
    (app && typeof app.bidderRelativePath === "string" ? safeRelative(app.bidderRelativePath) : null);
  if (fileRel) {
    const pdfRel = fileRel.replace(/\.json$/i, ".pdf");
    const pdfPath = path.join(getManualProfilePdfRoot(slug), pdfRel);
    try {
      const buffer = await fs.readFile(pdfPath);
      return { buffer, filename: path.basename(pdfPath) };
    } catch {
      // Fall through to the resume stored on the application.
    }
  }
  if (!app) return null;
  return generateApplicationPdf(app);
}

export async function saveBidderJobScreenshot(options: {
  accessibleProfileIds: ObjectId[];
  profileId: string;
  relativePath: string;
  isAdmin: boolean;
  image: Buffer;
}): Promise<boolean> {
  const rel = bidderJobKey(options.relativePath);
  if (!rel) throw new Error("Invalid job path");
  if (!ObjectId.isValid(options.profileId)) throw new Error("Invalid profile");
  const allowed = options.accessibleProfileIds.some((id) => id.toString() === options.profileId);
  if (!allowed && !options.isAdmin) throw new Error("Profile is not assigned to this bidder");
  if (!options.image.length) throw new Error("Screenshot is empty");
  if (options.image.length > 4_500_000) throw new Error("Screenshot is too large");

  const docs = await loadProfileDocs([new ObjectId(options.profileId)]);
  const raw = docs[0];
  if (!raw) throw new Error("Profile not found");
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const app = await findBidderApplication(options.profileId, options.relativePath);
  const fileRel = safeRelative(options.relativePath);
  const jobPath = fileRel ? path.join(getManualProfileJobRoot(slug), fileRel) : "";
  const job = fileRel ? await readJob(jobPath) : null;
  if (!app && !job) throw new Error("Job not found");

  const dest = screenshotStorePath(options.profileId, rel);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, options.image);
  const capturedAt = new Date().toISOString();
  const url = screenshotPublicUrl(options.profileId, rel, capturedAt, app ? String(app._id) : undefined);
  const link = job ? jobLink(job) : app ? applicationLink(app) : "";
  const storedUrl = (await saveScreenshotUrl(options.profileId, link, url, dest, options.relativePath)) || url;
  if (app) {
    const db = await getDb();
    await db.collection(collections.applications).updateOne(
      { _id: app._id },
      {
        $set: {
          bidderScreenshotUrl: storedUrl,
          bidderScreenshotPath: screenshotRelativePath(dest),
          bidderScreenshotAt: new Date(),
          bidderRelativePath:
            typeof app.bidderRelativePath === "string" && app.bidderRelativePath.trim()
              ? app.bidderRelativePath
              : options.relativePath,
          updatedAt: new Date(),
        },
      }
    );
  }
  if (job && fileRel) {
    job._bidderScreenshotAt = capturedAt;
    job._bidderScreenshotUrl = storedUrl;
    job._bidderScreenshotPath = screenshotRelativePath(dest);
    await writeJob(jobPath, job);
  } else if (app && typeof app.bidderRelativePath === "string") {
    await updateJobFileIfPresent(options.profileId, app.bidderRelativePath, (file) => {
      file._bidderScreenshotAt = capturedAt;
      file._bidderScreenshotUrl = storedUrl;
      file._bidderScreenshotPath = screenshotRelativePath(dest);
    });
  }
  for (const candidate of [...screenshotFileCandidates(slug, rel), ...sharedScreenshotCandidates(rel)]) {
    await fs.unlink(candidate).catch(() => undefined);
  }
  return true;
}

async function readScreenshotFile(filePath: string) {
  if (!(await fileExists(filePath))) return null;
  try {
    const buffer = await fs.readFile(filePath);
    return { buffer, filename: path.basename(filePath) };
  } catch {
    return null;
  }
}

export async function readBidderJobScreenshot(options: {
  profileId?: string;
  relativePath?: string;
  applicationId?: string;
}): Promise<{ buffer: Buffer; filename: string } | null> {
  const db = await getDb();
  if (options.applicationId && ObjectId.isValid(options.applicationId)) {
    const app = await db.collection(collections.applications).findOne(
      { _id: new ObjectId(options.applicationId) },
      { projection: { associatedProfile: 1, bidderScreenshotPath: 1, bidderRelativePath: 1 } }
    );
    if (app) {
      const stored = typeof app.bidderScreenshotPath === "string" ? app.bidderScreenshotPath : "";
      const fromStored = stored ? await readScreenshotFile(resolveStoredScreenshot(stored)) : null;
      if (fromStored) return fromStored;
      const profileId = String(app.associatedProfile ?? "");
      const relativePath = typeof app.bidderRelativePath === "string" ? app.bidderRelativePath : "";
      if (profileId && relativePath) {
        const fromStore = await readScreenshotFile(screenshotStorePath(profileId, relativePath));
        if (fromStore) return fromStore;
        const docs = await loadProfileDocs([new ObjectId(profileId)]);
        const raw = docs[0];
        const slug = raw
          ? await resolveProfileSlug(raw as unknown as { _id: ObjectId; profile?: ProfileData })
          : "";
        const legacy = await existingScreenshotPath(slug, relativePath, stored);
        if (legacy) {
          const moved = await moveScreenshotToStore(profileId, relativePath, legacy);
          await db.collection(collections.applications).updateOne(
            { _id: app._id },
            {
              $set: {
                bidderScreenshotPath: screenshotRelativePath(moved),
                bidderScreenshotUrl: screenshotPublicUrl(profileId, relativePath, "", String(app._id)),
                updatedAt: new Date(),
              },
            }
          );
          return readScreenshotFile(moved);
        }
      }
    }
  }

  const profileId = options.profileId?.trim() ?? "";
  const rel = safeRelative(options.relativePath ?? "");
  if (!rel || !ObjectId.isValid(profileId)) return null;
  const fromStore = await readScreenshotFile(screenshotStorePath(profileId, rel));
  if (fromStore) return fromStore;

  const docs = await loadProfileDocs([new ObjectId(profileId)]);
  const raw = docs[0];
  if (!raw) return null;
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const shotPath = await existingScreenshotPath(slug, rel);
  if (!shotPath) return null;
  const moved = await moveScreenshotToStore(profileId, rel, shotPath);
  return readScreenshotFile(moved);
}

export type BidderWorkRef = {
  userId: string;
  status: string;
  updatedAt: string;
};

/** Bidder identity recorded on manual job files, keyed by profile id and job link. */
export async function bidderWorkByProfileLink(): Promise<Map<string, BidderWorkRef>> {
  const db = await getDb();
  const profiles = await db.collection(collections.profiles).find({}).toArray();
  const map = new Map<string, BidderWorkRef>();
  const loadedProfiles = await Promise.all(
    profiles.map(async (raw) => {
      const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
      const { items } = await jobsForProfile(doc);
      return { doc, items };
    })
  );
  for (const { doc, items } of loadedProfiles) {
    for (const item of items) {
      const userId = typeof item.data._bidderUserId === "string" ? item.data._bidderUserId.trim() : "";
      const link = jobLink(item.data);
      if (!userId || !link) continue;
      const updatedAt =
        (typeof item.data._bidderUpdatedAt === "string" && item.data._bidderUpdatedAt) ||
        (typeof item.data._bidderOpenedAt === "string" && item.data._bidderOpenedAt) ||
        "";
      const key = `${doc._id.toString()}|${link}`;
      const prev = map.get(key);
      if (!prev || updatedAt >= prev.updatedAt) {
        map.set(key, {
          userId,
          status: typeof item.data._bidderStatus === "string" ? item.data._bidderStatus : "",
          updatedAt,
        });
      }
    }
  }
  return map;
}

function isoTime(value: unknown) {
  if (!value) return "";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

async function backfillBidderReviewFromJobs() {
  const db = await getDb();
  const profiles = await db.collection(collections.profiles).find({}).toArray();
  for (const raw of profiles) {
    const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
    const profileId = doc._id.toString();
    const { slug, items } = await jobsForProfile(doc);
    for (const item of items) {
      const status = jobStatus(item.data);
      if (status === "pending") continue;
      if (item.data._bidderReviewDeleted === true) continue;
      const link = jobLink(item.data);
      const match = await latestApplicationForJob(profileId, link);
      if (!match) continue;
      const current = await db.collection(collections.applications).findOne(
        { _id: match._id },
        { projection: { bidderStatus: 1, bidderUserId: 1, bidderRelativePath: 1, bidderScreenshotPath: 1 } }
      );
      const set: Record<string, unknown> = {};
      const storedStatus = typeof current?.bidderStatus === "string" ? current.bidderStatus.trim() : "";
      if (!storedStatus) set.bidderStatus = status;
      if (!current?.bidderUserId && typeof item.data._bidderUserId === "string" && item.data._bidderUserId.trim()) {
        set.bidderUserId = item.data._bidderUserId.trim();
      }
      if (!current?.bidderRelativePath) set.bidderRelativePath = item.rel;
      if (typeof item.data._bidderNote === "string" && item.data._bidderNote.trim()) {
        set.bidderNote = item.data._bidderNote.trim();
      }
      const updatedAt =
        (typeof item.data._bidderUpdatedAt === "string" && item.data._bidderUpdatedAt) ||
        (typeof item.data._bidderOpenedAt === "string" && item.data._bidderOpenedAt) ||
        "";
      if (updatedAt) set.bidderUpdatedAt = new Date(updatedAt);

      const storedPath =
        typeof current?.bidderScreenshotPath === "string" ? current.bidderScreenshotPath : "";
      const storedResolved = storedPath ? resolveStoredScreenshot(storedPath) : "";
      const oldPath =
        (await existingScreenshotPath(slug, item.rel, storedPath)) ||
        (storedResolved && (await fileExists(storedResolved)) ? storedResolved : null);
      const storePath = screenshotStorePath(profileId, item.rel);
      if (oldPath) {
        const moved = await moveScreenshotToStore(profileId, item.rel, oldPath);
        set.bidderScreenshotPath = screenshotRelativePath(moved);
        set.bidderScreenshotUrl = screenshotPublicUrl(
          profileId,
          item.rel,
          typeof item.data._bidderScreenshotAt === "string" ? item.data._bidderScreenshotAt : "",
          String(match._id)
        );
        if (typeof item.data._bidderScreenshotAt === "string") {
          set.bidderScreenshotAt = new Date(item.data._bidderScreenshotAt);
        }
      } else if (await fileExists(storePath)) {
        set.bidderScreenshotPath = screenshotRelativePath(storePath);
        set.bidderScreenshotUrl = screenshotPublicUrl(
          profileId,
          item.rel,
          typeof item.data._bidderScreenshotAt === "string" ? item.data._bidderScreenshotAt : "",
          String(match._id)
        );
      }

      if (Object.keys(set).length) {
        await db.collection(collections.applications).updateOne({ _id: match._id }, { $set: set });
      }
    }
  }
}

async function migrateReviewScreenshotsFromDb() {
  const db = await getDb();
  const apps = await db
    .collection(collections.applications)
    .find({
      bidderStatus: { $in: REVIEW_STATUSES },
      bidderReviewDeleted: { $ne: true },
    })
    .toArray();

  for (const app of apps) {
    const profileId = String(app.associatedProfile ?? "");
    const relativePath = typeof app.bidderRelativePath === "string" ? safeRelative(app.bidderRelativePath) : null;
    if (!profileId || !relativePath || !ObjectId.isValid(profileId)) continue;

    const storePath = screenshotStorePath(profileId, relativePath);
    const storedPath = typeof app.bidderScreenshotPath === "string" ? app.bidderScreenshotPath : "";
    let source = "";
    if (await fileExists(storePath)) {
      source = storePath;
    } else {
      const docs = await loadProfileDocs([new ObjectId(profileId)]);
      const raw = docs[0];
      const slug = raw
        ? await resolveProfileSlug(raw as unknown as { _id: ObjectId; profile?: ProfileData })
        : "";
      const legacy = await existingScreenshotPath(slug, relativePath, storedPath);
      if (legacy) source = await moveScreenshotToStore(profileId, relativePath, legacy);
    }
    if (!source) continue;

    const nextPath = screenshotRelativePath(source);
    const nextUrl = screenshotPublicUrl(
      profileId,
      relativePath,
      isoTime(app.bidderScreenshotAt),
      String(app._id)
    );
    if (storedPath === nextPath && app.bidderScreenshotUrl === nextUrl) continue;
    await db.collection(collections.applications).updateOne(
      { _id: app._id },
      {
        $set: {
          bidderScreenshotPath: nextPath,
          bidderScreenshotUrl: nextUrl,
          updatedAt: new Date(),
        },
      }
    );
  }
}

const REVIEW_PAGE_SIZE = 10;
let bidderReviewBackfill: Promise<void> | null = null;

function ensureBidderReviewBackfill() {
  if (!bidderReviewBackfill) {
    bidderReviewBackfill = backfillBidderReviewFromJobs().catch((error) => {
      bidderReviewBackfill = null;
      throw error;
    });
  }
  return bidderReviewBackfill;
}

async function profileIdsForName(name: string): Promise<Array<ObjectId | string>> {
  const db = await getDb();
  const profiles = await db
    .collection(collections.profiles)
    .find({}, { projection: { "profile.info.name": 1 } })
    .toArray();
  const ids: Array<ObjectId | string> = [];
  for (const profile of profiles) {
    const profileName =
      typeof (profile as { profile?: { info?: { name?: unknown } } }).profile?.info?.name === "string"
        ? String((profile as { profile?: { info?: { name?: string } } }).profile?.info?.name)
        : "";
    if (profileName !== name) continue;
    ids.push(profile._id as ObjectId, String(profile._id));
  }
  return ids;
}

async function bidderReviewMatch(options: { profile?: string; status?: string; bidder?: string }) {
  const match: Record<string, unknown> = {
    bidderStatus: { $in: REVIEW_STATUSES },
    bidderReviewDeleted: { $ne: true },
    bidderPaid: { $ne: true },
  };
  if (options.status && options.status !== "all" && REVIEW_STATUSES.includes(options.status)) {
    match.bidderStatus = options.status;
  }
  if (options.profile && options.profile !== "all") {
    match.associatedProfile = { $in: await profileIdsForName(options.profile) };
  }
  if (options.bidder && options.bidder !== "all") {
    if (options.bidder === "unassigned") {
      match.$or = [{ bidderUserId: { $exists: false } }, { bidderUserId: null }, { bidderUserId: "" }];
    } else if (ObjectId.isValid(options.bidder)) {
      match.bidderUserId = { $in: [options.bidder, new ObjectId(options.bidder)] };
    } else {
      match.bidderUserId = options.bidder;
    }
  }
  return match;
}

async function reviewScreenshotAvailable(app: {
  _id: ObjectId;
  associatedProfile?: unknown;
  bidderScreenshotPath?: unknown;
  bidderRelativePath?: unknown;
  bidderScreenshotAt?: unknown;
  bidderScreenshotUrl?: unknown;
}) {
  const profileId = String(app.associatedProfile ?? "");
  const relativePath = typeof app.bidderRelativePath === "string" ? app.bidderRelativePath : "";
  const storedPath = typeof app.bidderScreenshotPath === "string" ? app.bidderScreenshotPath : "";
  const storePath = profileId && relativePath ? screenshotStorePath(profileId, relativePath) : "";
  if (storedPath && (await fileExists(resolveStoredScreenshot(storedPath)))) return true;
  if (storePath && (await fileExists(storePath))) return true;
  const rel = safeRelative(relativePath);
  if (!rel || !profileId || !ObjectId.isValid(profileId)) return false;
  const docs = await loadProfileDocs([new ObjectId(profileId)]);
  const raw = docs[0];
  const slug = raw
    ? await resolveProfileSlug(raw as unknown as { _id: ObjectId; profile?: ProfileData })
    : "";
  const legacy = await existingScreenshotPath(slug, rel, storedPath);
  if (!legacy) return false;
  const moved = await moveScreenshotToStore(profileId, rel, legacy);
  const db = await getDb();
  await db.collection(collections.applications).updateOne(
    { _id: app._id },
    {
      $set: {
        bidderScreenshotPath: screenshotRelativePath(moved),
        bidderScreenshotUrl: screenshotPublicUrl(profileId, rel, isoTime(app.bidderScreenshotAt), String(app._id)),
        updatedAt: new Date(),
      },
    }
  );
  return true;
}

export async function listBidderReviewJobs(options?: {
  page?: number;
  profile?: string;
  bidder?: string;
  status?: string;
}): Promise<{
  jobs: BidderReviewJob[];
  bidders: BidderReviewBidder[];
  profiles: string[];
  summaries: Array<{
    id: string;
    name: string;
    total: number;
    opened: number;
    applied: number;
    expired: number;
    not_exist: number;
    other: number;
  }>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> {
  await ensureBidderReviewBackfill();
  const db = await getDb();
  const users = await db
    .collection(collections.users)
    .find({}, { projection: { username: 1, email: 1, role: 1 } })
    .toArray();
  const nameById = new Map(
    users.map((u) => [
      String(u._id),
      (typeof u.username === "string" && u.username.trim()) || String(u.email || ""),
    ])
  );
  const profiles = await db
    .collection(collections.profiles)
    .find({}, { projection: { "profile.info.name": 1 } })
    .toArray();
  const profileNameById = new Map(
    profiles.map((profile) => [
      String(profile._id),
      typeof (profile as { profile?: { info?: { name?: unknown } } }).profile?.info?.name === "string"
        ? String((profile as { profile?: { info?: { name?: string } } }).profile?.info?.name)
        : "",
    ])
  );

  const profileFilter = options?.profile?.trim() || "all";
  const bidderFilter = options?.bidder?.trim() || "all";
  const statusFilter = options?.status?.trim() || "all";
  const summaryMatch = await bidderReviewMatch({ profile: profileFilter, status: statusFilter });
  const cardMatch = await bidderReviewMatch({
    profile: profileFilter,
    status: statusFilter,
    bidder: bidderFilter,
  });
  const total = await db.collection(collections.applications).countDocuments(cardMatch);
  const totalPages = Math.max(1, Math.ceil(total / REVIEW_PAGE_SIZE));
  const requestedPage = Number.isFinite(options?.page) ? Math.floor(Number(options?.page)) : 1;
  const page = Math.min(Math.max(1, requestedPage || 1), totalPages);
  const apps = await db
    .collection(collections.applications)
    .find(cardMatch)
    .sort({ bidderUpdatedAt: -1, updatedAt: -1, _id: -1 })
    .skip((page - 1) * REVIEW_PAGE_SIZE)
    .limit(REVIEW_PAGE_SIZE)
    .toArray();

  const bidderIds = new Set<string>();
  for (const user of users) {
    if (user.role === "bidder") bidderIds.add(String(user._id));
  }
  const bidderIdRows = await db.collection(collections.applications).distinct("bidderUserId", {
    bidderStatus: { $in: REVIEW_STATUSES },
    bidderReviewDeleted: { $ne: true },
    bidderPaid: { $ne: true },
  });
  for (const value of bidderIdRows) {
    const id = typeof value === "string" ? value.trim() : value ? String(value) : "";
    if (id) bidderIds.add(id);
  }

  const out: BidderReviewJob[] = [];
  for (const app of apps) {
    const status = typeof app.bidderStatus === "string" ? app.bidderStatus.trim() : "";
    if (!REVIEW_STATUSES.includes(status)) continue;
    const profileId = String(app.associatedProfile ?? "");
    const relativePath = typeof app.bidderRelativePath === "string" ? app.bidderRelativePath : "";
    const rawBidderId =
      typeof app.bidderUserId === "string"
        ? app.bidderUserId.trim()
        : app.bidderUserId
          ? String(app.bidderUserId)
          : "";
    const bidderId = rawBidderId || "unassigned";
    if (rawBidderId) bidderIds.add(rawBidderId);
    const screenshotAvailable = await reviewScreenshotAvailable(app);
    const capturedAt = isoTime(app.bidderScreenshotAt);
    const screenshotUrl = screenshotAvailable
      ? screenshotPublicUrl(profileId, relativePath || String(app._id), capturedAt, String(app._id))
      : "";
    const job = (app.associatedJob ?? {}) as { company?: unknown; title?: unknown; link?: unknown };
    out.push({
      id: String(app._id),
      profileId,
      profileName: profileNameById.get(profileId) || "",
      relativePath: relativePath || String(app._id),
      company: typeof job.company === "string" ? job.company : "",
      title: typeof job.title === "string" ? job.title : "",
      link: typeof job.link === "string" ? job.link : "",
      status,
      note: typeof app.bidderNote === "string" ? app.bidderNote : "",
      bidderId,
      bidderName: bidderId === "unassigned" ? "Unassigned" : nameById.get(bidderId) || bidderId,
      updatedAt: isoTime(app.bidderUpdatedAt) || isoTime(app.updatedAt),
      screenshotAvailable,
      screenshotUrl,
    });
  }

  const bidders = Array.from(bidderIds)
    .map((id) => ({ id, name: nameById.get(id) || id }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const profileIds = await db.collection(collections.applications).distinct("associatedProfile", {
    bidderStatus: { $in: REVIEW_STATUSES },
    bidderReviewDeleted: { $ne: true },
    bidderPaid: { $ne: true },
  });
  const profilesForFilter = Array.from(
    new Set(
      profileIds
        .map((id) => profileNameById.get(String(id)) || "")
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));

  const grouped = await db
    .collection(collections.applications)
    .aggregate([
      { $match: summaryMatch },
      { $group: { _id: { bidder: "$bidderUserId", status: "$bidderStatus" }, count: { $sum: 1 } } },
    ])
    .toArray();
  const summaryMap = new Map<
    string,
    {
      id: string;
      name: string;
      total: number;
      opened: number;
      applied: number;
      expired: number;
      not_exist: number;
      other: number;
    }
  >();
  const ensureSummary = (id: string, name: string) => {
    const existing = summaryMap.get(id);
    if (existing) return existing;
    const created = {
      id,
      name,
      total: 0,
      opened: 0,
      applied: 0,
      expired: 0,
      not_exist: 0,
      other: 0,
    };
    summaryMap.set(id, created);
    return created;
  };
  for (const item of bidders) ensureSummary(item.id, item.name);
  let hasUnassigned = false;
  for (const row of grouped) {
    const rawBidder = row._id?.bidder;
    const bidderId =
      typeof rawBidder === "string" ? rawBidder.trim() : rawBidder ? String(rawBidder) : "";
    const id = bidderId || "unassigned";
    if (id === "unassigned") hasUnassigned = true;
    const summary = ensureSummary(id, id === "unassigned" ? "Unassigned" : nameById.get(id) || id);
    const status = typeof row._id?.status === "string" ? row._id.status : "";
    const count = typeof row.count === "number" ? row.count : 0;
    summary.total += count;
    if (status === "opened") summary.opened += count;
    else if (status === "applied") summary.applied += count;
    else if (status === "expired") summary.expired += count;
    else if (status === "not_exist") summary.not_exist += count;
    else if (status === "other") summary.other += count;
  }
  const summaries = Array.from(summaryMap.values())
    .filter((row) => row.id !== "unassigned" || hasUnassigned || row.total > 0)
    .sort((a, b) => {
      if (a.id === "unassigned") return 1;
      if (b.id === "unassigned") return -1;
      return a.name.localeCompare(b.name);
    });

  return {
    jobs: out,
    bidders,
    profiles: profilesForFilter,
    summaries,
    total,
    page,
    pageSize: REVIEW_PAGE_SIZE,
    totalPages,
  };
}

export async function markBidderReviewJobsPaid(applicationIds: string[]): Promise<number> {
  const ids = applicationIds
    .map((id) => id.trim())
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));
  if (!ids.length) return 0;
  const db = await getDb();
  const result = await db.collection(collections.applications).updateMany(
    {
      _id: { $in: ids },
      bidderStatus: { $in: REVIEW_STATUSES },
      bidderReviewDeleted: { $ne: true },
      bidderPaid: { $ne: true },
    },
    {
      $set: {
        bidderPaid: true,
        bidderPaidAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );
  return result.modifiedCount;
}

export async function markBidderReviewPaidByFilter(options: {
  bidderId: string;
  profile?: string;
  status?: string;
}): Promise<number> {
  const bidderId = options.bidderId.trim();
  if (!bidderId) return 0;
  const db = await getDb();
  const match = await bidderReviewMatch({
    profile: options.profile,
    status: options.status,
    bidder: bidderId,
  });
  const result = await db.collection(collections.applications).updateMany(match, {
    $set: {
      bidderPaid: true,
      bidderPaidAt: new Date(),
      updatedAt: new Date(),
    },
  });
  return result.modifiedCount;
}

export async function deleteBidderReviewJob(options: {
  profileId?: string;
  relativePath?: string;
  applicationId?: string;
}): Promise<void> {
  const db = await getDb();
  let app =
    options.applicationId && ObjectId.isValid(options.applicationId)
      ? await db.collection(collections.applications).findOne({ _id: new ObjectId(options.applicationId) })
      : null;

  const profileId = options.profileId?.trim() || (app ? String(app.associatedProfile ?? "") : "");
  const rel =
    safeRelative(options.relativePath ?? "") ||
    (app && typeof app.bidderRelativePath === "string" ? safeRelative(app.bidderRelativePath) : null);

  if (!app && profileId && rel && ObjectId.isValid(profileId)) {
    const docs = await loadProfileDocs([new ObjectId(profileId)]);
    const raw = docs[0];
    if (raw) {
      const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
      const slug = await resolveProfileSlug(doc);
      const data = await readJob(path.join(getManualProfileJobRoot(slug), rel));
      const link = data ? jobLink(data) : "";
      const match = link ? await latestApplicationForJob(profileId, link) : null;
      if (match) app = await db.collection(collections.applications).findOne({ _id: match._id });
    }
  }

  if (!app && (!profileId || !rel)) throw new Error("Job not found");

  let slug = "";
  if (profileId && ObjectId.isValid(profileId)) {
    const docs = await loadProfileDocs([new ObjectId(profileId)]);
    const raw = docs[0];
    if (raw) {
      const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
      slug = await resolveProfileSlug(doc);
    }
  }

  const storedPath = app && typeof app.bidderScreenshotPath === "string" ? app.bidderScreenshotPath : "";
  if (profileId && rel && slug) {
    await removeScreenshotFiles(profileId, slug, rel, storedPath);
    const full = path.join(getManualProfileJobRoot(slug), rel);
    const data = await readJob(full);
    if (data) {
      delete data._bidderStatus;
      delete data._bidderUserId;
      delete data._bidderOpenedAt;
      delete data._bidderUpdatedAt;
      delete data._bidderNote;
      delete data._bidderScreenshotAt;
      delete data._bidderScreenshotUrl;
      delete data._bidderScreenshotPath;
      delete data._bidderReviewDeleted;
      await writeJob(full, data);
    }
  } else if (storedPath) {
    await fs.unlink(resolveStoredScreenshot(storedPath)).catch(() => undefined);
  }

  if (app) {
    const status = typeof app.status === "string" ? app.status : "";
    const resetStatus = ["pending", "applied", "expired", "not_exist", "other"].includes(status);
    await db.collection(collections.applications).updateOne(
      { _id: app._id },
      {
        ...(resetStatus ? { $set: { status: "pending", updatedAt: new Date() } } : { $set: { updatedAt: new Date() } }),
        $unset: {
          bidderStatus: "",
          bidderUserId: "",
          bidderUpdatedAt: "",
          bidderNote: "",
          bidderRelativePath: "",
          bidderScreenshotUrl: "",
          bidderScreenshotPath: "",
          bidderScreenshotAt: "",
          bidderPaid: "",
          bidderPaidAt: "",
        },
      }
    );
  }
}

export async function accessibleProfileIdsForUser(email: string): Promise<{
  ids: ObjectId[];
  isAdmin: boolean;
  userId: string;
  role: string;
}> {
  const db = await getDb();
  const user = await db.collection(collections.users).findOne({ email: email.toLowerCase() });
  if (!user) return { ids: [], isAdmin: false, userId: "", role: "caller" };
  const { normalizeUserRole, roleToIsAdmin } = await import("@/lib/roles");
  const role = normalizeUserRole(user as { role?: unknown; isAdmin?: unknown });
  const isAdmin = roleToIsAdmin(role);
  if (isAdmin) {
    const all = await db.collection(collections.profiles).find({}, { projection: { _id: 1 } }).toArray();
    return {
      ids: all.map((p) => p._id as ObjectId),
      isAdmin: true,
      userId: String(user._id),
      role,
    };
  }
  const ids = toObjectIds(user.accessibleProfiles);
  return { ids, isAdmin: false, userId: String(user._id), role };
}
