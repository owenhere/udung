/** Parse company from Greenhouse security email subject, e.g. "... to Mitratech". */
export function parseGreenhouseSecuritySubjectCompany(subject: string): string | null {
  const trimmed = subject.trim();
  const match = trimmed.match(
    /security code for your application to\s+(.+?)(?:\.|\s*$)/i
  );
  return match?.[1]?.trim() ?? null;
}

function normalizeCompanyName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(inc|llc|ltd|corp|corporation|co|company)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Match subject company suffix to job company (Mitratech vs Mitratech Holdings). */
export function greenhouseSubjectCompanyMatches(
  subjectCompany: string,
  jobCompany: string
): boolean {
  const subjectNorm = normalizeCompanyName(subjectCompany);
  const jobNorm = normalizeCompanyName(jobCompany);
  if (!subjectNorm || !jobNorm) return false;
  if (subjectNorm === jobNorm) return true;
  if (jobNorm.includes(subjectNorm) || subjectNorm.includes(jobNorm)) return true;

  const subjectTokens = subjectNorm.split(" ").filter((token) => token.length > 2);
  const jobTokens = jobNorm.split(" ").filter((token) => token.length > 2);
  if (subjectTokens.length === 0 || jobTokens.length === 0) return false;

  const primarySubject = subjectTokens[0]!;
  const primaryJob = jobTokens[0]!;
  if (primarySubject === primaryJob) return true;
  if (jobNorm.startsWith(`${primarySubject} `) || subjectNorm.startsWith(`${primaryJob} `)) {
    return true;
  }
  return subjectTokens.some((token) => jobNorm.includes(token));
}
