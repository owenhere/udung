import type { ResumeData } from "@/types";

function expBulletCount(exp: {
  descriptionLines?: string[];
  description?: string | string[];
}): number {
  const lines = (exp.descriptionLines ?? []).filter(
    (l) => typeof l === "string" && l.trim()
  );
  if (lines.length) return lines.length;
  if (typeof exp.description === "string" && exp.description.trim()) {
    return exp.description.split(/\n+/).filter((l) => l.trim()).length || 1;
  }
  if (Array.isArray(exp.description)) {
    return exp.description.filter((l) => typeof l === "string" && l.trim()).length;
  }
  return 0;
}

/** Higher score = more complete resume for preview/PDF. */
export function resumeContentScore(resume: ResumeData | null | undefined): number {
  if (!resume) return 0;
  let score = 0;
  if (typeof resume.summary === "string" && resume.summary.trim()) score += 8;
  score += (resume.skills?.length ?? 0) * 2;
  score += (resume.education?.length ?? 0) * 2;
  score += (resume.certifications?.length ?? 0) * 2;
  score += (resume.projects?.length ?? 0) * 3;
  for (const exp of resume.experience ?? []) {
    score += 2;
    if (typeof exp.title === "string" && exp.title.trim()) score += 4;
    if (typeof exp.company === "string" && exp.company.trim()) score += 1;
    score += expBulletCount(exp) * 5;
  }
  return score;
}

export function pickRichestResume(
  ...candidates: Array<ResumeData | null | undefined>
): ResumeData | null {
  let best: ResumeData | null = null;
  let bestScore = 0;
  for (const c of candidates) {
    const score = resumeContentScore(c);
    if (c && score > bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}
