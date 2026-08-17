import type { ResumeData } from "@/types";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";

/** Plain text resume matching the style used in data/cluely.md (sections, line breaks). */
export function resumeDataToPlainText(resume: ResumeData): string {
  const lines: string[] = [];
  const { info } = resume;

  if (info.name?.trim()) lines.push(info.name.trim());
  if (info.title?.trim()) lines.push(info.title.trim());
  if (info.email?.trim()) lines.push(normalizeEmail(info.email));
  if (info.phone?.trim()) lines.push(info.phone.trim());
  if (info.location?.trim()) lines.push(info.location.trim());
  if (info.linkedin?.trim()) lines.push(normalizeLinkedInUrl(info.linkedin));

  if (resume.summary?.trim()) {
    lines.push("");
    lines.push("PROFESSIONAL SUMMARY");
    lines.push(resume.summary.trim());
  }

  if (resume.education?.length) {
    lines.push("");
    lines.push("EDUCATION");
    for (const e of resume.education) {
      const major = e.major?.trim() ? ` — ${e.major.trim()}` : "";
      lines.push(`${(e.degree ?? "").trim()}${major}`);
      const dates = [e.startDate, e.endDate].filter((x) => x?.trim()).join(" – ");
      const school = (e.school ?? "").trim();
      lines.push(dates ? `${school} | ${dates}` : school);
      if (e.summary?.trim()) lines.push(e.summary.trim());
      lines.push("");
    }
    if (lines[lines.length - 1] === "") lines.pop();
  }

  if (resume.skills?.length) {
    lines.push("");
    lines.push("SKILLS");
    for (const cat of resume.skills) {
      if (!cat.category?.trim() && !cat.skills?.length) continue;
      if (cat.category?.trim()) lines.push(cat.category.trim());
      const joined = (cat.skills ?? []).map((s) => s.trim()).filter(Boolean).join(", ");
      if (joined) lines.push(joined);
    }
  }

  if (resume.experience?.length) {
    lines.push("");
    lines.push("PROFESSIONAL EXPERIENCE");
    for (const x of resume.experience) {
      if (x.title?.trim()) lines.push(x.title.trim());
      const dates = [x.startDate, x.endDate].filter((d) => d?.trim()).join(" – ");
      const loc = (x.location ?? "").trim();
      const meta = [dates, loc].filter(Boolean).join(" | ");
      if (meta) lines.push(meta);
      if (x.company?.trim()) lines.push(x.company.trim());
      for (const d of x.descriptionLines ?? []) {
        if (d?.trim()) lines.push(d.trim());
      }
      lines.push("");
    }
    if (lines[lines.length - 1] === "") lines.pop();
  }

  if (resume.projects?.length) {
    lines.push("");
    lines.push("PROJECTS");
    for (const p of resume.projects) {
      if (p.name?.trim()) lines.push(p.name.trim());
      if (p.context?.trim()) lines.push(p.context.trim());
      for (const d of p.descriptionLines ?? []) {
        if (d?.trim()) lines.push(d.trim());
      }
      const tech = (p.technologies ?? []).map((t) => t.trim()).filter(Boolean).join(", ");
      if (tech) lines.push(`Technologies: ${tech}`);
      lines.push("");
    }
    if (lines[lines.length - 1] === "") lines.pop();
  }

  if (resume.certifications?.length) {
    lines.push("");
    lines.push("CERTIFICATIONS");
    for (const c of resume.certifications) {
      if (c.name?.trim()) lines.push(c.name.trim());
      const issuer = (c.issuer ?? "").trim();
      const date = (c.date ?? "").trim();
      lines.push([issuer, date].filter(Boolean).join(" | "));
      if (c.summary?.trim()) lines.push(c.summary.trim());
      lines.push("");
    }
    if (lines[lines.length - 1] === "") lines.pop();
  }

  return lines.join("\n").trim();
}
