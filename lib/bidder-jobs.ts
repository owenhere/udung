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
import type { ProfileData } from "@/types";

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
  createdAt?: Date;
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
  const link = typeof app.associatedJob?.link === "string" ? app.associatedJob.link.trim() : "";
  const fileStatus = link ? statusByLink.get(link) : undefined;
  return !fileStatus || fileStatus === "pending" || fileStatus === "opened";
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
  const cards: BidderJobCard[] = [];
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
      cards.push(await toCard(doc, slug, item.rel, item.data));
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
    const rel = safeRelative(job.relativePath);
    if (!rel) continue;
    const full = path.join(getManualProfileJobRoot(slug), rel);
    const data = await readJob(full);
    if (!data || jobStatus(data) !== "opened") continue;
    const owner = typeof data._bidderUserId === "string" ? data._bidderUserId : "";
    if (owner && owner !== options.userId) continue;

    await removeScreenshotFiles(job.profileId, slug, rel);

    const link = jobLink(data);
    delete data._bidderStatus;
    delete data._bidderUserId;
    delete data._bidderOpenedAt;
    delete data._bidderUpdatedAt;
    delete data._bidderNote;
    delete data._bidderScreenshotAt;
    delete data._bidderScreenshotUrl;
    delete data._bidderScreenshotPath;
    await writeJob(full, data);

    if (link) {
      const match = await db.collection(collections.applications).findOne(
        {
          associatedProfile: new ObjectId(job.profileId),
          "associatedJob.link": link,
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
              bidderNote: "",
              bidderScreenshotUrl: "",
              bidderScreenshotPath: "",
              bidderScreenshotAt: "",
            },
          }
        );
      } else {
        await clearScreenshotUrl(job.profileId, link);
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
  const { slug, items } = await jobsForProfile(doc);
  const todayApps = await todayApplicationsForProfiles([doc._id]);
  const { map } = await bidderStatusByLink(doc);
  const availableLinks = new Set(
    todayApps
      .filter((app) => applicationStillAvailable(app, map))
      .map((app) => (typeof app.associatedJob?.link === "string" ? app.associatedJob.link.trim() : ""))
      .filter(Boolean)
  );

  const pending = items.filter(
    (j) => jobStatus(j.data) === "pending" && availableLinks.has(jobLink(j.data))
  );
  const now = new Date().toISOString();
  const cards: BidderJobCard[] = [];
  for (const item of pending) {
    if (cards.length >= limit) break;
    const fresh = await readJob(item.full);
    if (!fresh || jobStatus(fresh) !== "pending") continue;
    fresh._bidderStatus = "opened";
    fresh._bidderUserId = options.userId;
    fresh._bidderOpenedAt = now;
    await writeJob(item.full, fresh);
    await markTodayApplicationBidderStatus({
      profileId: options.profileId,
      link: jobLink(fresh),
      status: "opened",
      userId: options.userId,
      relativePath: item.rel,
    });
    cards.push(await toCard(doc, slug, item.rel, fresh));
  }

  const remaining = Math.max(0, pending.length - cards.length) + cards.length;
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
  const rel = safeRelative(options.relativePath);
  if (!rel) throw new Error("Invalid job path");
  if (!ObjectId.isValid(options.profileId)) throw new Error("Invalid profile");
  const allowed = options.accessibleProfileIds.some((id) => id.toString() === options.profileId);
  if (!allowed && !options.isAdmin) throw new Error("Profile is not assigned to this bidder");

  const docs = await loadProfileDocs([new ObjectId(options.profileId)]);
  const raw = docs[0];
  if (!raw) throw new Error("Profile not found");
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const full = path.join(getManualProfileJobRoot(slug), rel);
  const data = await readJob(full);
  if (!data) throw new Error("Job not found");

  const owner = typeof data._bidderUserId === "string" ? data._bidderUserId : "";
  const current = jobStatus(data);
  if (!options.isAdmin) {
    if (current === "pending") throw new Error("Open the job first");
    if (owner && owner !== options.userId) {
      throw new Error("This job is opened by another bidder");
    }
  }

  if (!options.isAdmin && options.status === "applied" && !(await screenshotExists(slug, rel, options.profileId))) {
    throw new Error("Capture the job screen before marking applied");
  }

  data._bidderStatus = options.status;
  data._bidderUserId = options.userId;
  data._bidderUpdatedAt = new Date().toISOString();
  if (typeof options.note === "string") data._bidderNote = options.note.trim();
  await writeJob(full, data);
  await markTodayApplicationBidderStatus({
    profileId: options.profileId,
    link: jobLink(data),
    status: options.status,
    userId: options.userId,
    note: options.note,
    relativePath: rel,
  });
  return toCard(doc, slug, rel, data);
}

export async function readBidderJobPdf(options: {
  accessibleProfileIds: ObjectId[];
  profileId: string;
  relativePath: string;
  isAdmin: boolean;
}): Promise<{ buffer: Buffer; filename: string } | null> {
  const rel = safeRelative(options.relativePath);
  if (!rel) return null;
  if (!ObjectId.isValid(options.profileId)) return null;
  const allowed = options.accessibleProfileIds.some((id) => id.toString() === options.profileId);
  if (!allowed && !options.isAdmin) return null;
  const docs = await loadProfileDocs([new ObjectId(options.profileId)]);
  const raw = docs[0];
  if (!raw) return null;
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const pdfRel = rel.replace(/\.json$/i, ".pdf");
  const pdfPath = path.join(getManualProfilePdfRoot(slug), pdfRel);
  try {
    const buffer = await fs.readFile(pdfPath);
    return { buffer, filename: path.basename(pdfPath) };
  } catch {
    return null;
  }
}

export async function saveBidderJobScreenshot(options: {
  accessibleProfileIds: ObjectId[];
  profileId: string;
  relativePath: string;
  isAdmin: boolean;
  image: Buffer;
}): Promise<boolean> {
  const rel = safeRelative(options.relativePath);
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
  const jobPath = path.join(getManualProfileJobRoot(slug), rel);
  const job = await readJob(jobPath);
  if (!job) throw new Error("Job not found");

  const dest = screenshotStorePath(options.profileId, rel);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, options.image);
  const capturedAt = new Date().toISOString();
  const url = screenshotPublicUrl(options.profileId, rel, capturedAt);
  const storedUrl = (await saveScreenshotUrl(options.profileId, jobLink(job), url, dest, rel)) || url;
  job._bidderScreenshotAt = capturedAt;
  job._bidderScreenshotUrl = storedUrl;
  job._bidderScreenshotPath = screenshotRelativePath(dest);
  await writeJob(jobPath, job);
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

export async function listBidderReviewJobs(): Promise<{
  jobs: BidderReviewJob[];
  bidders: BidderReviewBidder[];
}> {
  await backfillBidderReviewFromJobs();
  await migrateReviewScreenshotsFromDb();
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

  const apps = await db
    .collection(collections.applications)
    .find({
      bidderStatus: { $in: REVIEW_STATUSES },
      bidderReviewDeleted: { $ne: true },
    })
    .toArray();

  const bidderIds = new Set<string>();
  for (const user of users) {
    if (user.role === "bidder") bidderIds.add(String(user._id));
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
    const storedPath = typeof app.bidderScreenshotPath === "string" ? app.bidderScreenshotPath : "";
    const storePath = profileId && relativePath ? screenshotStorePath(profileId, relativePath) : "";
    const screenshotAvailable =
      (storedPath ? await fileExists(resolveStoredScreenshot(storedPath)) : false) ||
      (storePath ? await fileExists(storePath) : false);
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

  out.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  const bidders = Array.from(bidderIds)
    .map((id) => ({ id, name: nameById.get(id) || id }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { jobs: out, bidders };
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
