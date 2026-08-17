import Handlebars from "handlebars";
import type { ResumeTemplateData } from "@/types";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";

export function compileResumeTemplate(template: string, data: ResumeTemplateData): string {
  const compiled = Handlebars.compile(template);
  return compiled(data);
}

// Build data for template - omit empty sections
export function buildResumeTemplateData(resume: ResumeTemplateData): ResumeTemplateData {
  const out: ResumeTemplateData = {
    info: {
      ...resume.info,
      email: normalizeEmail(resume.info?.email),
      linkedin: normalizeLinkedInUrl(resume.info?.linkedin),
    },
  };
  if (resume.summary?.trim()) out.summary = resume.summary;
  if (resume.skills?.length) out.skills = resume.skills;
  if (resume.education?.length) out.education = resume.education;
  if (resume.experience?.length) {
    out.experience = resume.experience.map((exp) => ({
      ...exp,
      description: (exp.descriptionLines ?? []).join("\n"),
    }));
  }
  if (resume.projects?.length) {
    out.projects = resume.projects.map((project) => ({
      ...project,
      description: (project.descriptionLines ?? []).join("\n"),
    }));
  }
  if (resume.certifications?.length) out.certifications = resume.certifications;
  return out;
}
