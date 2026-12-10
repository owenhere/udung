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

function screenshotFilePath(profileSlug: string, relativeJson: string) {
  return path.join(
    getManualProfileBase(profileSlug),
    "screenshots",
    relativeJson.replace(/\.json$/i, ".jpg")
  );
}

function screenshotFileCandidates(profileSlug: string, relativeJson: string) {
  const nested = screenshotFilePath(profileSlug, relativeJson);
  const flatName = relativeJson.replace(/\\/g, "/").replace(/\//g, "__").replace(/\.json$/i, ".jpg");
  const flat = path.join(getManualProfileBase(profileSlug), "screenshots", flatName);
  return nested === flat ? [nested] : [nested, flat];
}

async function existingScreenshotPath(profileSlug: string, relativeJson: string): Promise<string | null> {
  for (const candidate of screenshotFileCandidates(profileSlug, relativeJson)) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next stored screenshot location.
    }
  }
  return null;
}

async function screenshotExists(profileSlug: string, relativeJson: string): Promise<boolean> {
  return Boolean(await existingScreenshotPath(profileSlug, relativeJson));
}

function screenshotPublicUrl(profileId: string, relativePath: string, at?: string) {
  const params = new URLSearchParams({ profileId, relativePath });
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

async function saveScreenshotUrl(profileId: string, link: string, url: string, filePath: string) {
  const match = await latestApplicationForJob(profileId, link);
  if (!match) return;
  const db = await getDb();
  await db.collection(collections.applications).updateOne(
    { _id: match._id },
    {
      $set: {
        bidderScreenshotUrl: url,
        bidderScreenshotPath: screenshotRelativePath(filePath),
        bidderScreenshotAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );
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
    screenshotAvailable: await screenshotExists(slug, rel),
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

    for (const candidate of screenshotFileCandidates(slug, rel)) {
      await fs.unlink(candidate).catch(() => undefined);
    }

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

  if (!options.isAdmin && options.status === "applied" && !(await screenshotExists(slug, rel))) {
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

  const dest = screenshotFilePath(slug, rel);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, options.image);
  const capturedAt = new Date().toISOString();
  const url = screenshotPublicUrl(options.profileId, rel, capturedAt);
  job._bidderScreenshotAt = capturedAt;
  job._bidderScreenshotUrl = url;
  job._bidderScreenshotPath = screenshotRelativePath(dest);
  await writeJob(jobPath, job);
  await saveScreenshotUrl(options.profileId, jobLink(job), url, dest);
  return true;
}

export async function readBidderJobScreenshot(options: {
  profileId: string;
  relativePath: string;
}): Promise<{ buffer: Buffer; filename: string } | null> {
  const rel = safeRelative(options.relativePath);
  if (!rel) return null;
  if (!ObjectId.isValid(options.profileId)) return null;
  const docs = await loadProfileDocs([new ObjectId(options.profileId)]);
  const raw = docs[0];
  if (!raw) return null;
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const shotPath = await existingScreenshotPath(slug, rel);
  if (!shotPath) return null;
  try {
    const buffer = await fs.readFile(shotPath);
    return { buffer, filename: path.basename(shotPath) };
  } catch {
    return null;
  }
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

export async function listBidderReviewJobs(): Promise<{
  jobs: BidderReviewJob[];
  bidders: BidderReviewBidder[];
}> {
  const db = await getDb();
  const profiles = await db.collection(collections.profiles).find({}).toArray();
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

  const out: BidderReviewJob[] = [];
  const bidderIds = new Set<string>();
  for (const user of users) {
    if (user.role === "bidder") bidderIds.add(String(user._id));
  }
  for (const raw of profiles) {
    const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
    const { slug, items } = await jobsForProfile(doc);
    for (const item of items) {
      const status = jobStatus(item.data);
      if (status === "pending") continue;
      if (item.data._bidderReviewDeleted === true) continue;
      const rawBidderId =
        typeof item.data._bidderUserId === "string" ? item.data._bidderUserId.trim() : "";
      const bidderId = rawBidderId || "unassigned";
      if (rawBidderId) bidderIds.add(rawBidderId);
      const updatedAt =
        (typeof item.data._bidderUpdatedAt === "string" && item.data._bidderUpdatedAt) ||
        (typeof item.data._bidderOpenedAt === "string" && item.data._bidderOpenedAt) ||
        "";
      const shotPath = await existingScreenshotPath(slug, item.rel);
      const capturedAt =
        typeof item.data._bidderScreenshotAt === "string" ? item.data._bidderScreenshotAt : "";
      const screenshotUrl = shotPath
        ? screenshotPublicUrl(doc._id.toString(), item.rel, capturedAt)
        : "";
      if (shotPath && screenshotUrl) {
        const link = jobLink(item.data);
        const match = await latestApplicationForJob(doc._id.toString(), link);
        const stored =
          match && typeof (match as { bidderScreenshotUrl?: unknown }).bidderScreenshotUrl === "string"
            ? String((match as { bidderScreenshotUrl?: string }).bidderScreenshotUrl)
            : "";
        if (match && stored !== screenshotUrl) {
          await saveScreenshotUrl(doc._id.toString(), link, screenshotUrl, shotPath);
        }
        if (item.data._bidderScreenshotUrl !== screenshotUrl) {
          item.data._bidderScreenshotUrl = screenshotUrl;
          item.data._bidderScreenshotPath = screenshotRelativePath(shotPath);
          await writeJob(item.full, item.data);
        }
      }
      out.push({
        profileId: doc._id.toString(),
        profileName: doc.profile?.info?.name ?? "",
        relativePath: item.rel,
        company: typeof item.data.company === "string" ? item.data.company : "",
        title: typeof item.data.title === "string" ? item.data.title : "",
        link: typeof item.data.link === "string" ? item.data.link : "",
        status,
        note: typeof item.data._bidderNote === "string" ? item.data._bidderNote : "",
        bidderId,
        bidderName: bidderId === "unassigned" ? "Unassigned" : nameById.get(bidderId) || bidderId,
        updatedAt,
        screenshotAvailable: Boolean(shotPath),
        screenshotUrl,
      });
    }
  }
  out.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  const bidders = Array.from(bidderIds)
    .map((id) => ({ id, name: nameById.get(id) || id }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { jobs: out, bidders };
}

export async function deleteBidderReviewJob(options: {
  profileId: string;
  relativePath: string;
}): Promise<void> {
  const rel = safeRelative(options.relativePath);
  if (!rel) throw new Error("Invalid job path");
  if (!ObjectId.isValid(options.profileId)) throw new Error("Invalid profile");
  const docs = await loadProfileDocs([new ObjectId(options.profileId)]);
  const raw = docs[0];
  if (!raw) throw new Error("Profile not found");
  const doc = raw as unknown as { _id: ObjectId; profile?: ProfileData };
  const slug = await resolveProfileSlug(doc);
  const full = path.join(getManualProfileJobRoot(slug), rel);
  const data = await readJob(full);
  if (!data) throw new Error("Job not found");

  for (const candidate of screenshotFileCandidates(slug, rel)) {
    await fs.unlink(candidate).catch(() => undefined);
  }

  const link = jobLink(data);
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

  const match = await latestApplicationForJob(options.profileId, link);
  if (match) {
    const db = await getDb();
    const current = await db.collection(collections.applications).findOne(
      { _id: match._id },
      { projection: { status: 1 } }
    );
    const status = typeof current?.status === "string" ? current.status : "";
    const resetStatus = ["pending", "applied", "expired", "not_exist", "other"].includes(status);
    await db.collection(collections.applications).updateOne(
      { _id: match._id },
      {
        ...(resetStatus ? { $set: { status: "pending", updatedAt: new Date() } } : { $set: { updatedAt: new Date() } }),
        $unset: {
          bidderStatus: "",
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
    await clearScreenshotUrl(options.profileId, link);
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
