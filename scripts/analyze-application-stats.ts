/**
 * One-off stats: applications by profile × role category.
 * Usage: npx tsx scripts/analyze-application-stats.ts
 */
import dotenv from "dotenv";
import path from "path";
import { writeFileSync } from "fs";
import { MongoClient } from "mongodb";

dotenv.config({ path: path.join(process.cwd(), ".env") });
dotenv.config({ path: path.join(process.cwd(), ".env.local") });

const ROLE_ORDER = [
  "software_engineer",
  "frontend",
  "backend",
  "ai",
  "ml",
  "ai_ml",
  "data",
  "other",
] as const;

type Role = (typeof ROLE_ORDER)[number];

function classifyTitle(title: string): Role {
  const t = (title || "").toLowerCase();
  if (!t.trim()) return "other";

  if (
    /\bai\s*[\/&]\s*ml\b|\bml\s*[\/&]\s*ai\b|\bartificial intelligence\s*[\/&]\s*machine learning\b|\bmachine learning\s*[\/&]\s*artificial intelligence\b|\bai\/ml\b|\bml\/ai\b/.test(
      t
    )
  ) {
    return "ai_ml";
  }

  const hasAi =
    /\b(ai\s*engineer|ai\s*scientist|generative\s*ai|genai|llm|large language|prompt engineer|ai researcher)\b/.test(
      t
    ) ||
    /\bartificial intelligence\b/.test(t) ||
    /(^|[^a-z])ai([^a-z]|$)/.test(t);
  const hasMl =
    /\b(machine learning|ml engineer|ml scientist|deep learning|nlp engineer)\b/.test(t) ||
    /(^|[^a-z])ml([^a-z]|$)/.test(t);

  if (hasAi && hasMl) return "ai_ml";
  if (hasAi) return "ai";
  if (hasMl) return "ml";

  if (
    /\b(data scientist|data engineer|data analyst|analytics engineer|bi engineer|business intelligence|etl)\b/.test(
      t
    ) ||
    (/\bdata\b/.test(t) && /\b(engineer|scientist|analyst|architect)\b/.test(t))
  ) {
    return "data";
  }

  if (/\b(frontend|front[- ]end|front end|ui engineer|react engineer)\b/.test(t)) {
    return "frontend";
  }
  if (/\b(backend|back[- ]end|back end|api engineer|server[- ]side)\b/.test(t)) {
    return "backend";
  }
  if (
    /\b(software engineer|software developer|full[- ]?stack|fullstack|swe|sde|application developer|programmer)\b/.test(
      t
    )
  ) {
    return "software_engineer";
  }
  if (
    /\b(engineer|developer|programmer)\b/.test(t) &&
    !/\b(sales|account|customer|support|manager|director|qa|quality|test|devops|sre|security|hardware|mechanical|electrical)\b/.test(
      t
    )
  ) {
    return "software_engineer";
  }
  return "other";
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI missing");

  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(process.env.MONGODB_DB_NAME || undefined);

  const apps = await db
    .collection("applications")
    .find(
      {},
      {
        projection: {
          associatedProfile: 1,
          "associatedJob.company": 1,
          "associatedJob.title": 1,
          "resume.info.name": 1,
          "resume.info.email": 1,
          "resume.info.title": 1,
          createdAt: 1,
          status: 1,
        },
      }
    )
    .toArray();

  const profiles = await db
    .collection("profiles")
    .find(
      {},
      {
        projection: {
          "profile.info.name": 1,
          "profile.info.email": 1,
          "profile.info.title": 1,
        },
      }
    )
    .toArray();

  const profileMap = new Map<string, { name: string; email: string; title: string }>();
  for (const p of profiles) {
    const info = (p as { profile?: { info?: Record<string, string> } }).profile?.info || {};
    profileMap.set(String(p._id), {
      name: String(info.name || "Unknown"),
      email: String(info.email || ""),
      title: String(info.title || ""),
    });
  }

  type MatrixRow = {
    profileId: string;
    name: string;
    email: string;
    profileTitle: string;
    role: Role;
    count: number;
  };

  const byKey = new Map<string, MatrixRow>();
  const titleSamples = new Map<Role, string[]>();
  const roleTotals = new Map<Role, number>();
  const profileTotals = new Map<
    string,
    {
      name: string;
      email: string;
      profileTitle: string;
      total: number;
      byRole: Partial<Record<Role, number>>;
    }
  >();
  const byEmail = new Map<
    string,
    { email: string; names: Set<string>; total: number; byRole: Partial<Record<Role, number>> }
  >();

  let earliest: Date | null = null;
  let latest: Date | null = null;
  let emptyTitle = 0;

  for (const app of apps) {
    const pid = app.associatedProfile ? String(app.associatedProfile) : "unknown";
    const resumeInfo = (app as { resume?: { info?: Record<string, string> } }).resume?.info;
    const meta = profileMap.get(pid) || {
      name: resumeInfo?.name || "Unknown",
      email: resumeInfo?.email || "",
      title: resumeInfo?.title || "",
    };
    const jobTitle = String(
      (app as { associatedJob?: { title?: string } }).associatedJob?.title || ""
    ).trim();
    if (!jobTitle) emptyTitle += 1;

    const role = classifyTitle(jobTitle);
    const key = `${pid}|${role}`;
    const existing = byKey.get(key);
    if (existing) existing.count += 1;
    else {
      byKey.set(key, {
        profileId: pid,
        name: meta.name,
        email: meta.email,
        profileTitle: meta.title,
        role,
        count: 1,
      });
    }

    roleTotals.set(role, (roleTotals.get(role) || 0) + 1);

    if (!profileTotals.has(pid)) {
      profileTotals.set(pid, {
        name: meta.name,
        email: meta.email,
        profileTitle: meta.title,
        total: 0,
        byRole: {},
      });
    }
    const pt = profileTotals.get(pid)!;
    pt.total += 1;
    pt.byRole[role] = (pt.byRole[role] || 0) + 1;

    const emailKey = (meta.email || "").toLowerCase() || `no-email:${pid}`;
    if (!byEmail.has(emailKey)) {
      byEmail.set(emailKey, {
        email: meta.email || "(none)",
        names: new Set(),
        total: 0,
        byRole: {},
      });
    }
    const be = byEmail.get(emailKey)!;
    be.names.add(meta.name);
    be.total += 1;
    be.byRole[role] = (be.byRole[role] || 0) + 1;

    const samples = titleSamples.get(role) || [];
    if (samples.length < 10 && jobTitle && !samples.includes(jobTitle)) {
      samples.push(jobTitle);
      titleSamples.set(role, samples);
    }

    const created = app.createdAt ? new Date(app.createdAt as Date) : null;
    if (created && !Number.isNaN(created.getTime())) {
      if (!earliest || created < earliest) earliest = created;
      if (!latest || created > latest) latest = created;
    }
  }

  const result = {
    totalApplications: apps.length,
    profileCount: profileTotals.size,
    emptyTitleCount: emptyTitle,
    earliest: earliest?.toISOString() ?? null,
    latest: latest?.toISOString() ?? null,
    roleTotals: Object.fromEntries(
      [...roleTotals.entries()].sort((a, b) => b[1] - a[1])
    ) as Record<string, number>,
    titleSamples: Object.fromEntries(titleSamples) as Record<string, string[]>,
    profiles: [...profileTotals.entries()]
      .map(([id, v]) => ({
        profileId: id,
        ...v,
        byRole: Object.fromEntries(
          Object.entries(v.byRole).sort((a, b) => (b[1] as number) - (a[1] as number))
        ),
      }))
      .sort((a, b) => b.total - a.total),
    byEmail: [...byEmail.entries()]
      .map(([, v]) => ({
        email: v.email,
        names: [...v.names],
        total: v.total,
        byRole: Object.fromEntries(
          Object.entries(v.byRole).sort((a, b) => (b[1] as number) - (a[1] as number))
        ),
      }))
      .sort((a, b) => b.total - a.total),
    matrix: [...byKey.values()].sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name)
    ),
  };

  const outPath = path.join(process.cwd(), "scripts", "application-stats.json");
  writeFileSync(outPath, JSON.stringify(result, null, 2), "utf8");
  console.log(`Wrote ${outPath}`);
  console.log(
    JSON.stringify(
      {
        totalApplications: result.totalApplications,
        profileCount: result.profileCount,
        emptyTitleCount: result.emptyTitleCount,
        earliest: result.earliest,
        latest: result.latest,
        roleTotals: result.roleTotals,
        byEmail: result.byEmail,
        profiles: result.profiles.map((p) => ({
          name: p.name,
          email: p.email,
          total: p.total,
          byRole: p.byRole,
        })),
      },
      null,
      2
    )
  );

  await client.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
