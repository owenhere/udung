/**
 * Generate resume PDFs for JSON files already in data/job/{runFolder}.
 * Usage: npm run generate-job-pdfs
 * Optional env: IMPORT_PROCESSED_JOB_DIR, run folder as first CLI arg
 */
import dotenv from "dotenv";
import { promises as fs } from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { normalizeProfileExperienceFields } from "@/lib/extension-job-json";
import { getDb, collections } from "@/lib/db";
import { compileResumeTemplate, buildResumeTemplateData } from "@/lib/handlebars";
import type { ResumeData, ResumeTemplateData } from "@/types";

dotenv.config({ path: path.join(process.cwd(), ".env.local") });
dotenv.config();

const JOB_DIR = process.env.IMPORT_PROCESSED_JOB_DIR || "data/job";
const PDF_DIR = "data/pdf";

function getJobRoot(): string {
  return path.isAbsolute(JOB_DIR) ? JOB_DIR : path.join(process.cwd(), JOB_DIR);
}

function getPdfRoot(): string {
  return path.isAbsolute(PDF_DIR) ? PDF_DIR : path.join(process.cwd(), PDF_DIR);
}

function safeFilenamePart(s: string, maxLen = 60): string {
  return (s || "unknown").replace(/[^a-zA-Z0-9-_]/g, "_").slice(0, maxLen) || "unknown";
}

function wrapInDocument(html: string): string {
  const style =
    "<style>html,body{margin:0!important;padding:0!important;background:#fff!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;}</style>";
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
      email: String(info.email ?? ""),
      phone: String(info.phone ?? ""),
      linkedin: String(info.linkedin ?? ""),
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
      format: "A4",
      printBackground: true,
      margin: { top: "12mm", right: "12mm", bottom: "12mm", left: "12mm" },
    });
    return Buffer.from(pdfBuffer);
  } finally {
    await browser.close();
  }
}

async function main() {
  const runFolderArg = process.argv[2];
  const jobRoot = getJobRoot();
  let runFolder = runFolderArg?.trim() ?? "";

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
  const pdfDir = path.join(getPdfRoot(), runFolder);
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
  console.log(`Generating PDFs for ${jsonFiles.length} jobs in ${runFolder}`);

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
    }

    const company = typeof job.company === "string" ? job.company : "company";
    const profileName = resume.info.name || "profile";
    const outName = `${safeFilenamePart(profileName)}-${name.match(/-(\d+)-/)?.[1] ?? Date.now()}-${safeFilenamePart(company)}.pdf`;
    const outPath = path.join(pdfDir, outName === pdfName ? pdfName : pdfName);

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
