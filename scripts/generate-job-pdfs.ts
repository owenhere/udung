/**
 * Generate resume PDFs for JSON files in data/{auto|manually}/job/{runFolder}.
 * Usage: npm run generate-job-pdfs [runFolder] [auto|manually]
 * Default bucket: auto
 */
import dotenv from "dotenv";
import { promises as fs } from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { normalizeProfileExperienceFields } from "@/lib/extension-job-json";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";
import { getJobBucketRoot, getPdfBucketRoot, type JobBucket } from "@/lib/bid-jobs";
import { getDb, collections } from "@/lib/db";
import { compileResumeTemplate, buildResumeTemplateData } from "@/lib/handlebars";
import type { ResumeData, ResumeTemplateData } from "@/types";

dotenv.config({ path: path.join(process.cwd(), ".env.local") });
dotenv.config();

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
  const experience = Array.isArray(p.experience) ? (p.experience as ResumeData["experience"]) : [];
  experience.sort((a, b) => experienceStartSortKey(b.startDate) - experienceStartSortKey(a.startDate));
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

async function main() {
  const arg1 = process.argv[2]?.trim();
  const arg2 = process.argv[3]?.trim();

  let bucket: JobBucket = "auto";
  let runFolder = "";

  if (arg1 === "auto" || arg1 === "manually") {
    bucket = arg1;
    runFolder = arg2 ?? "";
  } else {
    runFolder = arg1 ?? "";
    if (arg2 === "auto" || arg2 === "manually") bucket = arg2;
  }

  const jobRoot = getJobBucketRoot(bucket);

  if (!runFolder) {
    const entries = await fs.readdir(jobRoot, { withFileTypes: true });
    runFolder =
      entries
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort((a, b) => b.localeCompare(a))[0] ?? "";
  }

  if (!runFolder) {
    console.error("No run folder found in", jobRoot);
    process.exit(1);
  }

  const jobDir = path.join(jobRoot, runFolder);
  const pdfDir = path.join(getPdfBucketRoot(bucket), runFolder);
  await fs.mkdir(pdfDir, { recursive: true });

  const db = await getDb();
  const templatesColl = db.collection(collections.templates);
  const defaultTemplateDoc = await templatesColl.findOne({});
  const defaultTemplateString =
    (defaultTemplateDoc as { template?: string } | null)?.template ?? null;
  if (!defaultTemplateString) {
    console.error("No resume template found in database.");
    process.exit(1);
  }

  const jsonFiles = (await fs.readdir(jobDir)).filter((name) => name.endsWith(".json")).sort();
  console.log(`Generating PDFs for ${jsonFiles.length} jobs in [${bucket}]/${runFolder}`);

  let ok = 0;
  let skip = 0;
  for (const name of jsonFiles) {
    const pdfName = name.replace(/\.json$/i, ".pdf");
    const pdfPath = path.join(pdfDir, pdfName);
    if (await fs.access(pdfPath).then(() => true).catch(() => false)) {
      skip++;
      continue;
    }

    const raw = await fs.readFile(path.join(jobDir, name), "utf8");
    const job = JSON.parse(raw) as Record<string, unknown>;
    const resume = profileToResumeData(job.profile);
    if (!resume) {
      console.warn("Skip (no profile):", name);
      continue;
    }

    let templateString = defaultTemplateString;
    const templateIdStr = typeof job.templateId === "string" ? job.templateId.trim() : "";
    if (templateIdStr && ObjectId.isValid(templateIdStr)) {
      const jobTemplateDoc = await templatesColl.findOne({ _id: new ObjectId(templateIdStr) });
      const tpl = (jobTemplateDoc as { template?: string } | null)?.template;
      if (tpl) templateString = tpl;
    } else {
      const profileIdStr = job.profileId ? String(job.profileId).trim() : "";
      if (profileIdStr && ObjectId.isValid(profileIdStr)) {
        const profileDoc = await db.collection(collections.profiles).findOne(
          { _id: new ObjectId(profileIdStr) },
          { projection: { templateId: 1 } }
        );
        const profileTemplateId = (profileDoc as { templateId?: ObjectId } | null)?.templateId;
        if (profileTemplateId instanceof ObjectId) {
          const profileTemplateDoc = await templatesColl.findOne({ _id: profileTemplateId });
          const tpl = (profileTemplateDoc as { template?: string } | null)?.template;
          if (tpl) templateString = tpl;
        }
      }
    }

    try {
      const pdfBuffer = await generatePdf(resume, templateString, resume);
      await fs.writeFile(pdfPath, pdfBuffer);
      ok++;
      console.log("OK:", pdfName);
    } catch (e) {
      console.error("Failed:", name, e);
    }
  }

  console.log(`Done. Generated ${ok}, skipped existing ${skip}.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
