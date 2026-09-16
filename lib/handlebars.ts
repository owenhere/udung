import Handlebars from "handlebars";
import type { ExperienceItem, ResumeTemplateData } from "@/types";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";

export function compileResumeTemplate(template: string, data: ResumeTemplateData): string {
  const compiled = Handlebars.compile(template);
  return compiled(data);
}

function normalizeDescription(raw: {
  descriptionLines?: string[];
  description?: string | string[];
}): { description: string; descriptionLines: string[] } {
  const fromLines = (raw.descriptionLines ?? []).filter(
    (l): l is string => typeof l === "string" && !!l.trim()
  );
  let fromDesc: string[] = [];
  if (Array.isArray(raw.description)) {
    fromDesc = raw.description.filter(
      (l): l is string => typeof l === "string" && !!l.trim()
    );
  } else if (typeof raw.description === "string" && raw.description.trim()) {
    fromDesc = raw.description
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
  }
  const descriptionLines = fromLines.length ? fromLines : fromDesc;
  return {
    descriptionLines,
    description: descriptionLines.join("\n"),
  };
}

/**
 * Keep experience flat (one entry per title/period).
 * Nesting multiple roles under one company header breaks many ATS parsers.
 */
function normalizeExperienceFlat(experience: ExperienceItem[]): ExperienceItem[] {
  return experience.map((raw) => {
    const { descriptionLines } = normalizeDescription(
      raw as {
        descriptionLines?: string[];
        description?: string | string[];
      }
    );
    return {
      title: raw.title || "",
      company: raw.company || "",
      location: raw.location || "",
      startDate: raw.startDate || "",
      endDate: raw.endDate || "",
      descriptionLines,
    };
  });
}

// Build data for template - omit empty sections; keep experience flat for ATS.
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
    out.experience = normalizeExperienceFlat(resume.experience);
  }
  if (resume.projects?.length) {
    out.projects = resume.projects.map((project) => {
      const { description, descriptionLines } = normalizeDescription(
        project as {
          descriptionLines?: string[];
          description?: string | string[];
        }
      );
      return {
        ...project,
        descriptionLines,
        description,
      };
    });
  }
  if (resume.certifications?.length) out.certifications = resume.certifications;
  return out;
}
