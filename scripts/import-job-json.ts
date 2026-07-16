/**
 * Import job JSON files from data/job-json into the applications collection,
 * then generate resume PDFs and save to data/pdf/{auto|manually}.
 * Processed JSONs move into data/{auto|manually}/job/{runFolder} by platform.
 * PDFs save to data/{auto|manually}/pdf/{runFolder}.
 * Apply links append to data/{auto|manually}/links.json by platform.
 *
 * Usage: npm run import-job-json
 * Env: MONGODB_URI (required), EXTENSION_STORAGE_DIR (optional, default data/job-json)
 */
import dotenv from "dotenv";
import { promises as fs } from "fs";
import path from "path";

dotenv.config({ path: path.join(process.cwd(), ".env.local") });
dotenv.config();
import { ObjectId } from "mongodb";
import { normalizeProfileExperienceFields } from "@/lib/extension-job-json";
import {
  classifyJobBucket,
  getBucketLinksPath,
  getJobBucketRoot,
  getPdfBucketRoot,
  type JobBucket,
} from "@/lib/bid-jobs";
import { getDb, collections } from "@/lib/db";
import { compileResumeTemplate, buildResumeTemplateData } from "@/lib/handlebars";
import type { ResumeData, ResumeTemplateData, AssociatedJob } from "@/types";

const JOB_JSON_DIR = process.env.EXTENSION_STORAGE_DIR || "data/job-json";

/** links.json shape: { [runFolder]: { [profileName]: link[] } } */
type LinksData = Record<string, Record<string, string[]>>;

function getJobJsonDir(): string {
  return path.isAbsolute(JOB_JSON_DIR) ? JOB_JSON_DIR : path.join(process.cwd(), JOB_JSON_DIR);
}

async function appendLinksForBucket(
  bucket: JobBucket,
  entries: { timestamp: string; profileName: string; link: string }[]
): Promise<void> {
  if (entries.length === 0) return;

  const linksPath = getBucketLinksPath(bucket);
  let linksData: LinksData = {};
  try {
    const raw = await fs.readFile(linksPath, "utf8");
    linksData = JSON.parse(raw) as LinksData;
    if (typeof linksData !== "object" || linksData === null) linksData = {};
  } catch {
    // file missing or invalid; start fresh
  }

  for (const { timestamp, profileName, link } of entries) {
    if (!linksData[timestamp]) linksData[timestamp] = {};
    if (!linksData[timestamp][profileName]) linksData[timestamp][profileName] = [];
    if (!linksData[timestamp][profileName].includes(link)) {
      linksData[timestamp][profileName].push(link);
    }
  }

  await fs.mkdir(path.dirname(linksPath), { recursive: true });
  await fs.writeFile(linksPath, JSON.stringify(linksData, null, 2), "utf8");
  console.log("Updated:", path.relative(process.cwd(), linksPath));
}

/** Run folder name: YYYY-MM-DD_HH-MM */
function getRunFolderName(): string {
  const d = new Date();
  const Y = d.getFullYear();
  const M = String(d.getMonth() + 1).padStart(2, "0");
  const D = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${Y}-${M}-${D}_${h}-${m}`;
}

function safeFilenamePart(s: string, maxLen = 60): string {
  return (s || "unknown").replace(/[^a-zA-Z0-9-_]/g, "_").slice(0, maxLen) || "unknown";
}

function wrapInDocument(html: string): string {
  const style =
    "<style>html,body{margin:0!important;padding:0!important;background:#fff!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;}</style>";
  if (html.includes("</head>")) return html.replace("</head>", `${style}</head>`);
  if (html.trimStart().startsWith("<!DOCTYPE") || html.trimStart().startsWith("<html")) {
    if (html.includes("</head>")) return html.replace("</head>", `${style}</head>`);
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${style}</head><body>${html}</body></html>`;
}

/** Parse startDate (e.g. "04/2014", "2014-04", "2014") to a sortable number (YYYYMM). Invalid/missing => 0. */
function experienceStartSortKey(startDate: string | undefined): number {
  if (!startDate || typeof startDate !== "string") return 0;
  const s = startDate.trim();
  const mmYYYY = s.match(/^(\d{1,2})\/(\d{4})$/); // 04/2014
  if (mmYYYY) return Number(mmYYYY[2]) * 100 + Number(mmYYYY[1]);
  const yyyyMm = s.match(/^(\d{4})-(\d{1,2})$/); // 2014-04
  if (yyyyMm) return Number(yyyyMm[1]) * 100 + Number(yyyyMm[2]);
  const yyyy = s.match(/^(\d{4})$/); // 2014
  if (yyyy) return Number(yyyy[1]) * 100;
  return 0;
}

function profileToResumeData(profile: unknown): ResumeData | null {
  if (!profile || typeof profile !== "object") return null;
  const p = normalizeProfileExperienceFields(profile as Record<string, unknown>);
  const info = p.info as Record<string, string> | undefined;
  if (!info || typeof info !== "object") return null;
  const infoObj = {
    name: String(info.name ?? ""),
    title: String(info.title ?? ""),
    location: String(info.location ?? ""),
    email: String(info.email ?? ""),
    phone: String(info.phone ?? ""),
    linkedin: String(info.linkedin ?? ""),
  };
  const experience = Array.isArray(p.experience) ? (p.experience as ResumeData["experience"]) : [];
  // Sort by startDate descending (most recent first) for resume
  experience.sort((a, b) => experienceStartSortKey(b.startDate) - experienceStartSortKey(a.startDate));
  return {
    info: infoObj,
    summary: typeof p.summary === "string" ? p.summary : "",
    skills: Array.isArray(p.skills) ? (p.skills as ResumeData["skills"]) : [],
    education: Array.isArray(p.education) ? (p.education as ResumeData["education"]) : [],
    experience,
    certifications: Array.isArray(p.certifications) ? (p.certifications as ResumeData["certifications"]) : [],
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
      format: "A4",
      printBackground: true,
      margin: { top: "12mm", right: "12mm", bottom: "12mm", left: "12mm" },
    });
    return Buffer.from(pdfBuffer);
  } finally {
    await browser.close();
  }
}

interface JobJson {
  company?: string;
  title?: string;
  jd?: string;
  description?: string;
  link?: string;
  about?: string;
  profileId?: string;
  templateId?: string;
  profile?: unknown;
  _storedAt?: string;
}

async function ensureBucketDirs(bucket: JobBucket, runFolderName: string): Promise<{
  pdfRunDir: string;
  processedJobDir: string;
}> {
  const pdfRunDir = path.join(getPdfBucketRoot(bucket), runFolderName);
  const processedJobDir = path.join(getJobBucketRoot(bucket), runFolderName);
  await fs.mkdir(pdfRunDir, { recursive: true });
  await fs.mkdir(processedJobDir, { recursive: true });
  return { pdfRunDir, processedJobDir };
}

async function main() {
  const jobDir = getJobJsonDir();
  const runFolderName = getRunFolderName();
  const bucketDirs = new Map<JobBucket, { pdfRunDir: string; processedJobDir: string }>();

  async function dirsFor(bucket: JobBucket) {
    let cached = bucketDirs.get(bucket);
    if (!cached) {
      cached = await ensureBucketDirs(bucket, runFolderName);
      bucketDirs.set(bucket, cached);
    }
    return cached;
  }

  let entries: { name: string }[];
  try {
    entries = await fs.readdir(jobDir, { withFileTypes: true }).then((e) =>
      e.filter((x) => x.isFile() && x.name.endsWith(".json")).map((x) => ({ name: x.name }))
    );
  } catch (e) {
    console.error("Failed to read job-json dir:", e);
    process.exit(1);
  }

  if (entries.length === 0) {
    console.log("No JSON files in", jobDir);
    process.exit(0);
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
    console.error("No resume template found in database. Add a template first.");
    process.exit(1);
  }

  console.log(`Found ${entries.length} job JSON file(s). Run folder: ${runFolderName}`);

  const processedFiles: { sourceName: string; destName: string; bucket: JobBucket }[] = [];
  const linkEntries: { timestamp: string; profileName: string; link: string; bucket: JobBucket }[] = [];
  const bucketCounts: Record<JobBucket, number> = { auto: 0, manually: 0 };

  for (const { name } of entries) {
    const filePath = path.join(jobDir, name);
    const timestampFromFile = name.replace(/^(\d+)_.*\.json$/, "$1"); // e.g. 1770746868147

    let raw: string;
    let job: JobJson;
    try {
      raw = await fs.readFile(filePath, "utf8");
      job = JSON.parse(raw) as JobJson;
    } catch (e) {
      console.warn("Skip (invalid JSON):", name, e);
      continue;
    }

    const company = typeof job.company === "string" ? job.company.trim() : "";
    const profileIdStr = job.profileId ? String(job.profileId).trim() : "";
    if (!company || !profileIdStr || !ObjectId.isValid(profileIdStr)) {
      console.warn("Skip (missing company or invalid profileId):", name);
      continue;
    }

    const profileOid = new ObjectId(profileIdStr);
    const resume = profileToResumeData(job.profile);
    if (!resume) {
      console.warn("Skip (missing or invalid profile):", name);
      continue;
    }

    const email = typeof resume.info?.email === "string" ? resume.info.email.trim().toLowerCase() : "";
    const existing = email
      ? await appsColl.findOne({
          "associatedJob.company": {
            $regex: new RegExp(`^${company.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
          },
          $or: [
            {
              $expr: {
                $eq: [
                  { $toLower: { $trim: { input: { $ifNull: ["$resume.info.email", ""] } } } },
                  email,
                ],
              },
            },
            { associatedProfile: profileOid },
          ],
        })
      : await appsColl.findOne({
          "associatedJob.company": {
            $regex: new RegExp(`^${company.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
          },
          associatedProfile: profileOid,
        });
    if (existing) {
      console.log("Skip (already in DB):", company, email || profileIdStr, "|", name);
      continue;
    }

    const jobDoc: AssociatedJob = {
      company,
      aboutCompany: typeof job.about === "string" ? job.about.trim() : "",
      title: typeof job.title === "string" ? job.title.trim() : "",
      description: typeof job.jd === "string" ? job.jd : typeof job.description === "string" ? job.description : "",
      link: typeof job.link === "string" ? job.link.trim() : "",
    };

    const now = new Date();
    const appDoc = {
      associatedProfile: profileOid,
      associatedJob: jobDoc,
      resume,
      coverLetter: "",
      interestStatement: "",
      status: "applied" as const,
      createdAt: now,
      updatedAt: now,
    };

    const result = await appsColl.insertOne(appDoc);
    const insertedId = result.insertedId;

    const profileName = resume.info?.name ? String(resume.info.name) : "profile";
    const timestamp = timestampFromFile && /^\d+$/.test(timestampFromFile)
      ? timestampFromFile
      : now.getTime().toString();
    const jobLink = typeof job.link === "string" ? job.link.trim() : "";
    const bucket = classifyJobBucket(jobLink);
    const { pdfRunDir } = await dirsFor(bucket);
    const pdfFilename = `${safeFilenamePart(profileName)}-${timestamp}-${safeFilenamePart(company)}.pdf`;
    const pdfPath = path.join(pdfRunDir, pdfFilename);

    const templateData: ResumeTemplateData = resume;

    let templateString = defaultTemplateString;
    const jobTemplateIdStr = job.templateId ? String(job.templateId).trim() : "";
    if (jobTemplateIdStr && ObjectId.isValid(jobTemplateIdStr)) {
      const jobTemplateDoc = await templatesColl.findOne({ _id: new ObjectId(jobTemplateIdStr) });
      if (jobTemplateDoc) {
        const doc = jobTemplateDoc as unknown as { template?: string };
        if (doc.template) templateString = doc.template;
      }
    }

    const jsonDestName = `${safeFilenamePart(profileName)}-${timestamp}-${safeFilenamePart(company)}.json`;
    try {
      const pdfBuffer = await generatePdf(resume, templateString, templateData);
      await fs.writeFile(pdfPath, pdfBuffer);
      processedFiles.push({ sourceName: name, destName: jsonDestName, bucket });
      bucketCounts[bucket]++;
      if (jobLink) linkEntries.push({ timestamp: runFolderName, profileName, link: jobLink, bucket });
      console.log("OK:", company, `[${bucket}]`, "->", pdfFilename, "| appId:", insertedId.toString());
    } catch (e) {
      console.error("PDF failed for", name, e);
      // application was already inserted; continue
    }
  }

  if (linkEntries.length > 0) {
    try {
      const buckets: JobBucket[] = ["auto", "manually"];
      for (const bucket of buckets) {
        const bucketLinks = linkEntries.filter((entry) => entry.bucket === bucket);
        await appendLinksForBucket(bucket, bucketLinks);
      }
    } catch (e) {
      console.error("Failed to write links.json:", e);
    }
  }

  if (processedFiles.length > 0) {
    try {
      for (const { sourceName, destName, bucket } of processedFiles) {
        const { processedJobDir } = await dirsFor(bucket);
        const from = path.join(jobDir, sourceName);
        const to = path.join(processedJobDir, destName);
        await fs.rename(from, to);
        console.log("Moved:", sourceName, "->", path.join(getJobBucketRoot(bucket), runFolderName, destName));
      }
    } catch (e) {
      console.error("Failed to move processed JSONs:", e);
    }
  }

  if (processedFiles.length > 0) {
    console.log(`Imported: auto=${bucketCounts.auto}, manually=${bucketCounts.manually}`);
  }

  console.log("Done.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
