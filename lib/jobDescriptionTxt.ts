import { sanitizeFilenamePart } from "@/lib/downloadTextFile";

/** Build a plain-text JD file body from common job fields. */
export function buildJobDescriptionPlainText(fields: {
  company?: string | null;
  title?: string | null;
  jobTitle?: string | null;
  link?: string | null;
  jobLink?: string | null;
  aboutCompany?: string | null;
  description?: string | null;
  jobDescription?: string | null;
}): string {
  const company = (fields.company ?? "").trim();
  const title = (fields.title ?? fields.jobTitle ?? "").trim();
  const link = (fields.link ?? fields.jobLink ?? "").trim();
  const about = (fields.aboutCompany ?? "").trim();
  const description = (fields.description ?? fields.jobDescription ?? "").trim();

  const lines: string[] = [];
  if (company) lines.push(`Company: ${company}`);
  if (title) lines.push(`Title: ${title}`);
  if (link) lines.push(`Link: ${link}`);
  if (about) {
    lines.push("");
    lines.push("About company:");
    lines.push(about);
  }
  if (description) {
    if (lines.length) lines.push("");
    lines.push("Job description:");
    lines.push(description);
  }
  return lines.join("\n").trim();
}

export function jobDescriptionFilename(company?: string | null): string {
  return `${sanitizeFilenamePart(company ?? "", "Company")} - JD.txt`;
}
