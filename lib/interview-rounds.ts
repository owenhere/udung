import { ObjectId } from "mongodb";

export type RoundSource = {
  _id: unknown;
  startsAt: Date | string;
  applicationId?: ObjectId | string | null;
  company?: string | null;
  profileId?: ObjectId | string | null;
};

export function roundGroupKey(doc: {
  applicationId?: ObjectId | string | null;
  company?: string | null;
  profileId?: ObjectId | string | null;
}): string {
  const appId =
    doc.applicationId == null ? "" : String(doc.applicationId);
  if (appId) return `app:${appId}`;
  const company = (doc.company || "").trim().toLowerCase();
  const profileId = doc.profileId == null ? "" : String(doc.profileId);
  return `cp:${company}|${profileId}`;
}

export function roundNumbersFor(
  docs: RoundSource[]
): Map<string, { round: number; roundCount: number }> {
  const groups = new Map<string, RoundSource[]>();
  for (const d of docs) {
    const key = roundGroupKey(d);
    const list = groups.get(key) ?? [];
    list.push(d);
    groups.set(key, list);
  }
  const out = new Map<string, { round: number; roundCount: number }>();
  for (const list of groups.values()) {
    list.sort((a, b) => {
      const ta = +new Date(a.startsAt);
      const tb = +new Date(b.startsAt);
      if (ta !== tb) return ta - tb;
      return String(a._id).localeCompare(String(b._id));
    });
    const count = list.length;
    list.forEach((d, i) => {
      out.set(String(d._id), { round: i + 1, roundCount: count });
    });
  }
  return out;
}

export function siblingFilter(docs: RoundSource[]): Record<string, unknown> | null {
  const appIds: ObjectId[] = [];
  const companyClauses: Record<string, unknown>[] = [];
  for (const d of docs) {
    if (d.applicationId && ObjectId.isValid(String(d.applicationId))) {
      appIds.push(new ObjectId(String(d.applicationId)));
      continue;
    }
    const company = (d.company || "").trim();
    const clause: Record<string, unknown> = {
      $or: [{ applicationId: { $exists: false } }, { applicationId: null }],
    };
    if (company) clause.company = { $regex: `^${escapeRegex(company)}$`, $options: "i" };
    if (d.profileId && ObjectId.isValid(String(d.profileId))) {
      clause.profileId = new ObjectId(String(d.profileId));
    }
    if (company || d.profileId) companyClauses.push(clause);
  }
  const or: Record<string, unknown>[] = [];
  if (appIds.length) or.push({ applicationId: { $in: appIds } });
  or.push(...companyClauses);
  if (!or.length) return null;
  return { $or: or };
}

export function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Match interviews grouped under a company name on the admin list. */
export function interviewsByCompanyFilter(companyLabel: string): Record<string, unknown> {
  const t = companyLabel.trim();
  if (!t || /^unknown company$/i.test(t)) {
    return {
      $or: [
        { company: { $exists: false } },
        { company: null },
        { company: "" },
        { company: /^\s*$/ },
      ],
    };
  }
  return { company: { $regex: `^${escapeRegex(t)}$`, $options: "i" } };
}
