/**
 * Import a single job JSON file into applications + PDF, then move it out of job-json.
 * Auto pipeline uses flat queue folders (data/auto/job|pdf/queue).
 */
import { promises as fs } from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { normalizeProfileExperienceFields } from "@/lib/extension-job-json";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";
import {
  classifyJobBucket,
  detectBidPlatform,
  getBucketLinksPath,
  getJobBucketRoot,
  getManualProfileJobRoot,
  getManualProfileListPath,
  getManualProfilePdfRoot,
  getPdfBucketRoot,
  profileFolderSlug,
  type BidPlatform,
  type JobBucket,
} from "@/lib/bid-jobs";
import { findDuplicateJob } from "@/lib/job-duplicate";
import { getDb, collections } from "@/lib/db";
import { compileResumeTemplate, buildResumeTemplateData } from "@/lib/handlebars";
import type { ResumeData, ResumeTemplateData, AssociatedJob } from "@/types";

const AUTO_QUEUE_FOLDER = "queue";

type LinksData = Record<string, Record<string, string[]>>;

export type ImportOneResult =
  | {
      ok: true;
      company: string;
      bucket: JobBucket;
      platform: BidPlatform;
      appId: string;
      pdfPath: string;
      destJsonPath: string;
    }
  | {
      ok: false;
      skipped: true;
      reason: string;
      company?: string;
    };

function safeFilenamePart(s: string, maxLen = 60): string {
  return (s || "unknown").replace(/[^a-zA-Z0-9-_]/g, "_").slice(0, maxLen) || "unknown";
}

function wrapInDocument(html: string): string {
  const style =
    "<style>html,body{margin:0!important;padding:0!important;background:#fff!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;font-variant-ligatures:none!important;font-feature-settings:\"liga\" 0,\"clig\" 0,\"dlig\" 0,\"hlig\" 0!important;-webkit-hyphens:none!important;hyphens:none!important;}</style>";
  if (html.includes("</head>")) return html.replace("</head>", `${style}</head>`);
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${style}</head><body>${html}</body></html>`;
}

function experienceStartSortKey(startDate: string | undefined): number {
  if (!startDate || typeof startDate !== "string") return 0;
  const s = startDate.trim();
  const mmYYYY = s.match(/^(\d{1,2})\/(\d{4})$/);
  if (mmYYYY) return Number(mmYYYY[2]) * 100 + Number(mmYYYY[1]);
  const yyyyMm = s.match(/^(\d{4})-(\d{1,2})$/);
  if (yyyyMm) return Number(yyyyMm[1]) * 100 + Number(yyyyMm[2]);
  const yyyy = s.match(/^(\d{4})$/);
  if (yyyy) return Number(yyyy[1]) * 100;
  return 0;
}

function profileToResumeData(profile: unknown): ResumeData | null {
  if (!profile || typeof profile !== "object") return null;
  const p = normalizeProfileExperienceFields(profile as Record<string, unknown>);
  const info = p.info as Record<string, string> | undefined;
  if (!info || typeof info !== "object") return null;
  const experienceRaw = Array.isArray(p.experience) ? [...(p.experience as ResumeData["experience"])] : [];
  experienceRaw.sort(
    (a, b) => experienceStartSortKey(b?.startDate) - experienceStartSortKey(a?.startDate)
  );
  return {
    info: {
      name: String(info.name ?? ""),
      title: String(info.title ?? ""),
      location: String(info.location ?? ""),
      email: normalizeEmail(info.email ?? ""),
      phone: String(info.phone ?? ""),
      linkedin: normalizeLinkedInUrl(info.linkedin ?? ""),
    },
    summary: typeof p.summary === "string" ? p.summary : "",
    skills: Array.isArray(p.skills) ? (p.skills as ResumeData["skills"]) : [],
    education: Array.isArray(p.education) ? (p.education as ResumeData["education"]) : [],
    experience: experienceRaw,
    certifications: Array.isArray(p.certifications)
      ? (p.certifications as ResumeData["certifications"])
      : [],
    projects: Array.isArray(p.projects) ? (p.projects as ResumeData["projects"]) : [],
  };
}

async function generatePdf(
  resume: ResumeData,
  templateString: string,
  templateData: ResumeTemplateData
): Promise<Buffer> {
  const data = buildResumeTemplateData(templateData);
  const htmlContent = compileResumeTemplate(templateString, data);
  const fullHtml = wrapInDocument(htmlContent);
  const puppeteer = await import("puppeteer");
  const browser = await puppeteer.default.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  try {
    const page = await browser.newPage();
    await page.setContent(fullHtml, { waitUntil: "load" });
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      preferCSSPageSize: true,
      margin: { top: "0.45in", right: "0.5in", bottom: "0.45in", left: "0.5in" },
    });
    return Buffer.from(pdfBuffer);
  } finally {
    await browser.close();
  }
}

/** Exclusive create lock — prevents lost updates when import-one runs concurrently. */
async function withExclusiveFileLock(
  lockPath: string,
  fn: () => Promise<void>,
  options?: { retries?: number; delayMs?: number }
): Promise<void> {
  const retries = options?.retries ?? 80;
  const delayMs = options?.delayMs ?? 50;
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      handle = await fs.open(lockPath, "wx");
      break;
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
      if (code !== "EEXIST") throw err;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  if (!handle) {
    throw new Error(`Could not acquire lock: ${lockPath}`);
  }
  try {
    await fn();
  } finally {
    await handle.close().catch(() => undefined);
    await fs.unlink(lockPath).catch(() => undefined);
  }
}

function jobFileTimestamp(filename: string): number {
  const dashed = filename.match(/-(\d{10,})-/);
  if (dashed) return Number(dashed[1]);
  const prefixed = filename.match(/^(\d{10,})_/);
  if (prefixed) return Number(prefixed[1]);
  return 0;
}

async function listJsonFilesRecursive(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listJsonFilesRecursive(full)));
    else if (e.isFile() && e.name.endsWith(".json")) out.push(full);
  }
  return out;
}

/**
 * Write list.json as the timestamp-ordered projection of job/*.json links.
 * job/ is source of truth — list is generated correctly in one write (not append-then-fix).
 */
async function writeManualListFromJobs(profileSlug: string, folderName: string): Promise<void> {
  const listPath = getManualProfileListPath(profileSlug);
  const jobRoot = getManualProfileJobRoot(profileSlug);
  const files = await listJsonFilesRecursive(jobRoot);
  files.sort((a, b) => {
    const ka = jobFileTimestamp(path.basename(a));
    const kb = jobFileTimestamp(path.basename(b));
    if (ka !== kb) return ka - kb;
    return a.localeCompare(b);
  });

  const byProfile: Record<string, string[]> = {};
  for (const filePath of files) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as Record<string, unknown>;
    } catch {
      continue;
    }
    const link = typeof parsed.link === "string" ? parsed.link.trim() : "";
    if (!link) continue;
    const profile = parsed.profile as { info?: { name?: string } } | undefined;
    const name =
      (profile?.info?.name && String(profile.info.name).trim()) ||
      (typeof parsed.profileId === "string" ? `profile_${parsed.profileId}` : "profile");
    if (!byProfile[name]) byProfile[name] = [];
    if (!byProfile[name].includes(link)) byProfile[name].push(link);
  }

  const linksData: LinksData = { [folderName]: byProfile };
  await fs.mkdir(path.dirname(listPath), { recursive: true });
  await fs.writeFile(listPath, JSON.stringify(linksData, null, 2), "utf8");
}

/**
 * Insert link into auto links.json at timestamp order (completion order must not scramble list).
 */
async function writeAutoLinkSorted(
  linksPath: string,
  folderName: string,
  profileName: string,
  link: string,
  jobTimestamp: string,
  jobDir: string
): Promise<void> {
  if (!link) return;
  let linksData: LinksData = {};
  try {
    const raw = await fs.readFile(linksPath, "utf8");
    linksData = JSON.parse(raw) as LinksData;
    if (typeof linksData !== "object" || linksData === null) linksData = {};
  } catch {
    // missing
  }
  if (!linksData[folderName]) linksData[folderName] = {};
  if (!linksData[folderName][profileName]) linksData[folderName][profileName] = [];

  const existing = linksData[folderName][profileName];
  if (existing.includes(link)) {
    await fs.mkdir(path.dirname(linksPath), { recursive: true });
    await fs.writeFile(linksPath, JSON.stringify(linksData, null, 2), "utf8");
    return;
  }

  // Map existing links → timestamps from job files in this run folder.
  const tsByLink = new Map<string, number>();
  const jobFiles = await listJsonFilesRecursive(jobDir);
  for (const filePath of jobFiles) {
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as { link?: string };
      const l = typeof parsed.link === "string" ? parsed.link.trim() : "";
      if (l) tsByLink.set(l, jobFileTimestamp(path.basename(filePath)));
    } catch {
      // skip
    }
  }
  const newTs = /^\d+$/.test(jobTimestamp) ? Number(jobTimestamp) : jobFileTimestamp(`${jobTimestamp}`);
  tsByLink.set(link, newTs);

  const merged = [...existing.filter((l) => l !== link), link];
  merged.sort((a, b) => {
    const ka = tsByLink.get(a) ?? Number.MAX_SAFE_INTEGER;
    const kb = tsByLink.get(b) ?? Number.MAX_SAFE_INTEGER;
    if (ka !== kb) return ka - kb;
    return a.localeCompare(b);
  });
  linksData[folderName][profileName] = merged;
  await fs.mkdir(path.dirname(linksPath), { recursive: true });
  await fs.writeFile(linksPath, JSON.stringify(linksData, null, 2), "utf8");
}

export async function importOneJobJson(
  filePath: string,
  options?: {
    useQueueFolder?: boolean;
    /** Force auto or manually (Lever still cannot be forced to auto). */
    forceBucket?: JobBucket | null;
    /** Which platforms go to auto when forceBucket is unset. */
    autoPlatforms?: string[] | null;
  }
): Promise<ImportOneResult> {
  const useQueue = options?.useQueueFolder !== false;
  const absPath = path.resolve(filePath);
  const name = path.basename(absPath);

  let raw: string;
  let job: Record<string, unknown>;
  try {
    raw = await fs.readFile(absPath, "utf8");
    job = JSON.parse(raw) as Record<string, unknown>;
  } catch (e) {
    return { ok: false, skipped: true, reason: `invalid JSON: ${e}` };
  }

  const company = typeof job.company === "string" ? job.company.trim() : "";
  const profileIdStr = job.profileId ? String(job.profileId).trim() : "";
  if (!company || !profileIdStr || !ObjectId.isValid(profileIdStr)) {
    return { ok: false, skipped: true, reason: "missing company or invalid profileId", company };
  }

  const resume = profileToResumeData(job.profile);
  if (!resume) {
    return { ok: false, skipped: true, reason: "missing or invalid profile", company };
  }

  const email =
    typeof resume.info?.email === "string" ? resume.info.email.trim().toLowerCase() : "";
  const duplicateResult = await findDuplicateJob({
    company,
    email: email || undefined,
    profileId: profileIdStr,
    link: typeof job.link === "string" ? job.link : undefined,
    excludeFilePaths: [absPath],
  });
  if (duplicateResult.duplicate) {
    return {
      ok: false,
      skipped: true,
      reason: duplicateResult.inDb ? "duplicate in DB" : "duplicate in saved JSON",
      company,
    };
  }

  const db = await getDb();
  const appsColl = db.collection(collections.applications);
  const templatesColl = db.collection(collections.templates);

  let defaultTemplateString: string | null = null;
  const defaultTemplateDoc = await templatesColl.findOne({});
  if (defaultTemplateDoc) {
    const doc = defaultTemplateDoc as unknown as { template?: string };
    if (doc.template) defaultTemplateString = doc.template;
  }
  if (!defaultTemplateString) {
    return { ok: false, skipped: true, reason: "no resume template in DB", company };
  }

  const profileDoc = await db.collection(collections.profiles).findOne(
    { _id: new ObjectId(profileIdStr) },
    { projection: { templateId: 1 } }
  );
  let profileTemplateString: string | null = null;
  const profileTemplateId = (profileDoc as { templateId?: ObjectId } | null)?.templateId;
  if (profileTemplateId instanceof ObjectId) {
    const profileTemplateDoc = await templatesColl.findOne({ _id: profileTemplateId });
    const tpl = (profileTemplateDoc as { template?: string } | null)?.template;
    if (tpl) profileTemplateString = tpl;
  }

  const jobDoc: AssociatedJob = {
    company,
    aboutCompany: typeof job.about === "string" ? job.about.trim() : "",
    title: typeof job.title === "string" ? job.title.trim() : "",
    description:
      typeof job.jd === "string"
        ? job.jd
        : typeof job.description === "string"
          ? job.description
          : "",
    link: typeof job.link === "string" ? job.link.trim() : "",
  };

  const now = new Date();
  const result = await appsColl.insertOne({
    associatedProfile: new ObjectId(profileIdStr),
    associatedJob: jobDoc,
    resume,
    coverLetter: "",
    interestStatement: "",
    status: "applied" as const,
    createdAt: now,
    updatedAt: now,
  });

  const profileName = resume.info?.name ? String(resume.info.name) : "profile";
  const profileSlug = profileFolderSlug(profileName, profileIdStr);
  const timestampFromFile = name.replace(/^(\d+)_.*\.json$/, "$1");
  const timestamp =
    timestampFromFile && /^\d+$/.test(timestampFromFile)
      ? timestampFromFile
      : now.getTime().toString();
  const jobLink = typeof job.link === "string" ? job.link.trim() : "";
  const jobJd =
    typeof job.jd === "string"
      ? job.jd
      : typeof job.description === "string"
        ? job.description
        : "";
  // Resume update → PDF/JSON: folder from extension autoPlatforms / routeToAuto.
  const bucket = classifyJobBucket(jobLink, {
    jd: jobJd,
    forceBucket: options?.forceBucket ?? null,
    autoPlatforms: options?.autoPlatforms ?? null,
  });
  const platform = detectBidPlatform(jobLink);
  const folderName = useQueue ? AUTO_QUEUE_FOLDER : `${now.toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;

  let pdfRunDir: string;
  let processedJobDir: string;
  let linksPath: string;

  if (bucket === "auto") {
    pdfRunDir = path.join(getPdfBucketRoot("auto"), folderName);
    processedJobDir = path.join(getJobBucketRoot("auto"), folderName);
    linksPath = getBucketLinksPath("auto");
  } else {
    // manually — including all Lever jobs
    pdfRunDir = path.join(getManualProfilePdfRoot(profileSlug), folderName);
    processedJobDir = path.join(getManualProfileJobRoot(profileSlug), folderName);
    linksPath = getManualProfileListPath(profileSlug);
  }
  await fs.mkdir(pdfRunDir, { recursive: true });
  await fs.mkdir(processedJobDir, { recursive: true });

  let templateString = profileTemplateString ?? defaultTemplateString;
  const jobTemplateIdStr = job.templateId ? String(job.templateId).trim() : "";
  if (jobTemplateIdStr && ObjectId.isValid(jobTemplateIdStr)) {
    const jobTemplateDoc = await templatesColl.findOne({
      _id: new ObjectId(jobTemplateIdStr),
    });
    if (jobTemplateDoc) {
      const doc = jobTemplateDoc as unknown as { template?: string };
      if (doc.template) templateString = doc.template;
    }
  }

  const pdfFilename = `${safeFilenamePart(profileName)}-${timestamp}-${safeFilenamePart(company)}.pdf`;
  const jsonDestName = `${safeFilenamePart(profileName)}-${timestamp}-${safeFilenamePart(company)}.json`;
  const pdfPath = path.join(pdfRunDir, pdfFilename);
  const destJsonPath = path.join(processedJobDir, jsonDestName);

  // Generate PDF first. Under lock: write PDF+JSON, then write list from job/ in
  // timestamp order (not push-to-end — completion order must not scramble list).
  const pdfBuffer = await generatePdf(resume, templateString, resume);
  await withExclusiveFileLock(`${linksPath}.lock`, async () => {
    await fs.writeFile(pdfPath, pdfBuffer);
    await fs.rename(absPath, destJsonPath);
    if (bucket === "manually") {
      await writeManualListFromJobs(profileSlug, folderName);
    } else {
      await writeAutoLinkSorted(
        linksPath,
        folderName,
        profileName,
        jobLink,
        timestamp,
        processedJobDir
      );
    }
  });

  return {
    ok: true,
    company,
    bucket,
    platform,
    appId: result.insertedId.toString(),
    pdfPath,
    destJsonPath,
  };
}

export { AUTO_QUEUE_FOLDER };
