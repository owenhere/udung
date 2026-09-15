import Handlebars from "handlebars";
import type { ExperienceItem, ExperienceRoleItem, ResumeTemplateData } from "@/types";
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

function normalizeCompanyKey(company: string | undefined): string {
  return (company || "")
    .trim()
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .replace(/\b(incorporated|corporation|inc|llc|ltd|corp)\b\.?/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const MONTH_NAME_TO_NUM: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

/** Sortable YYYYMM; Present/Current → high value for end dates. */
function experienceDateSortKey(value: string | undefined, forEnd = false): number {
  if (!value || typeof value !== "string") return 0;
  const s = value.trim();
  if (!s) return 0;
  if (/^(present|current|now|ongoing)$/i.test(s)) return forEnd ? 999999 : 0;

  const dotted = s.match(/^(\d{1,2})[./](\d{4})$/);
  if (dotted) return Number(dotted[2]) * 100 + Number(dotted[1]);

  const yyyyMm = s.match(/^(\d{4})-(\d{1,2})$/);
  if (yyyyMm) return Number(yyyyMm[1]) * 100 + Number(yyyyMm[2]);

  const monthYear = s.match(/^([A-Za-z]+)\s+(\d{4})$/);
  if (monthYear) {
    const month = MONTH_NAME_TO_NUM[monthYear[1].toLowerCase()];
    if (month) return Number(monthYear[2]) * 100 + month;
  }

  const yyyy = s.match(/^(\d{4})$/);
  if (yyyy) return Number(yyyy[1]) * 100 + (forEnd ? 12 : 1);

  return 0;
}

function toRole(exp: ExperienceItem): ExperienceRoleItem {
  const { description, descriptionLines } = normalizeDescription(
    exp as {
      descriptionLines?: string[];
      description?: string | string[];
    }
  );
  return {
    title: exp.title || "",
    startDate: exp.startDate || "",
    endDate: exp.endDate || "",
    location: exp.location || "",
    descriptionLines,
    description,
  };
}

function applyCompanyHeaderFromRoles(entry: ExperienceItem): void {
  const roles = entry.roles;
  if (!roles?.length) return;

  const newest = [...roles].sort((a, b) => {
    const endDiff =
      experienceDateSortKey(b.endDate, true) - experienceDateSortKey(a.endDate, true);
    if (endDiff !== 0) return endDiff;
    return experienceDateSortKey(b.startDate, false) - experienceDateSortKey(a.startDate, false);
  })[0]!;

  const oldestStart = [...roles].sort(
    (a, b) =>
      experienceDateSortKey(a.startDate, false) - experienceDateSortKey(b.startDate, false)
  )[0]!;

  const latestEnd = [...roles].sort(
    (a, b) => experienceDateSortKey(b.endDate, true) - experienceDateSortKey(a.endDate, true)
  )[0]!;

  entry.title = newest.title;
  entry.startDate = oldestStart.startDate;
  entry.endDate = latestEnd.endDate;
  if (newest.location) entry.location = newest.location;
  entry.descriptionLines = [];
}

/**
 * Group consecutive experience rows that share the same company.
 * Profile JSON stays flat; templates receive company + roles[].
 */
export function groupConsecutiveExperienceByCompany(
  experience: ExperienceItem[]
): ExperienceItem[] {
  const grouped: ExperienceItem[] = [];

  for (const raw of experience) {
    const { descriptionLines } = normalizeDescription(
      raw as {
        descriptionLines?: string[];
        description?: string | string[];
      }
    );
    const normalized: ExperienceItem = {
      title: raw.title || "",
      company: raw.company || "",
      location: raw.location || "",
      startDate: raw.startDate || "",
      endDate: raw.endDate || "",
      descriptionLines,
    };

    const key = normalizeCompanyKey(normalized.company);
    const prev = grouped[grouped.length - 1];
    const prevKey = prev ? normalizeCompanyKey(prev.company) : "";

    if (prev && key && key === prevKey) {
      if (!prev.roles?.length) {
        prev.roles = [toRole(prev)];
      }
      prev.roles.push(toRole(normalized));
      applyCompanyHeaderFromRoles(prev);
      continue;
    }

    grouped.push({
      ...normalized,
      roles: [toRole(normalized)],
    });
  }

  return grouped;
}

// Build data for template - omit empty sections; group same-company experience.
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
    out.experience = groupConsecutiveExperienceByCompany(resume.experience);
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
