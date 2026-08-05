/**
 * Deep dive: each Kristopher + Jonathan profile separately.
 * Usage: npx tsx scripts/analyze-kj-profiles.ts
 */
import dotenv from "dotenv";
import path from "path";
import { writeFileSync } from "fs";
import { MongoClient } from "mongodb";

dotenv.config({ path: path.join(process.cwd(), ".env") });
dotenv.config({ path: path.join(process.cwd(), ".env.local") });

const TARGET_EMAILS = new Set([
  "krisworking71@gmail.com",
  "jonathanwork829@gmail.com",
]);

function classifyTitle(title: string): string {
  const t = (title || "").toLowerCase();
  if (!t.trim()) return "other";
  if (/\bai\s*[\/&]\s*ml\b|\bml\s*[\/&]\s*ai\b|\bai\/ml\b|\bml\/ai\b/.test(t)) {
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

function monthKey(d: Date): string {
  return d.toISOString().slice(0, 7);
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI missing");

  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(process.env.MONGODB_DB_NAME || undefined);

  const allProfiles = await db.collection("profiles").find({}).toArray();
  const targetProfiles = allProfiles.filter((p) => {
    const email = String(
      (p as { profile?: { info?: { email?: string } } }).profile?.info?.email || ""
    ).toLowerCase();
    return TARGET_EMAILS.has(email);
  });

  const results = [];

  for (const p of targetProfiles) {
    const id = p._id;
    const info =
      (p as { profile?: { info?: Record<string, string> } }).profile?.info || {};
    const apps = await db
      .collection("applications")
      .find(
        { associatedProfile: id },
        {
          projection: {
            "associatedJob.title": 1,
            "associatedJob.company": 1,
            createdAt: 1,
            status: 1,
          },
        }
      )
      .toArray();

    const byRole: Record<string, number> = {};
    const byMonth: Record<string, number> = {};
    const companies = new Set<string>();
    const titleSamples: Record<string, string[]> = {};
    let emptyTitle = 0;
    let earliest: Date | null = null;
    let latest: Date | null = null;

    for (const app of apps) {
      const job = (app as { associatedJob?: { title?: string; company?: string } })
        .associatedJob;
      const title = String(job?.title || "").trim();
      if (!title) emptyTitle += 1;
      const role = classifyTitle(title);
      byRole[role] = (byRole[role] || 0) + 1;
      if (!titleSamples[role]) titleSamples[role] = [];
      if (
        title &&
        titleSamples[role].length < 8 &&
        !titleSamples[role].includes(title)
      ) {
        titleSamples[role].push(title);
      }
      const company = String(job?.company || "").trim();
      if (company) companies.add(company.toLowerCase());

      const created = app.createdAt ? new Date(app.createdAt as Date) : null;
      if (created && !Number.isNaN(created.getTime())) {
        if (!earliest || created < earliest) earliest = created;
        if (!latest || created > latest) latest = created;
        const mk = monthKey(created);
        byMonth[mk] = (byMonth[mk] || 0) + 1;
      }
    }

    results.push({
      profileId: String(id),
      name: String(info.name || ""),
      email: String(info.email || ""),
      title: String(info.title || ""),
      location: String(info.location || ""),
      phone: String(info.phone || ""),
      linkedin: String(info.linkedin || ""),
      profileCreatedAt: (p as unknown as { createdAt?: Date }).createdAt
        ? new Date((p as unknown as { createdAt: Date }).createdAt).toISOString()
        : null,
      profileUpdatedAt: (p as unknown as { updatedAt?: Date }).updatedAt
        ? new Date((p as unknown as { updatedAt: Date }).updatedAt).toISOString()
        : null,
      totalApps: apps.length,
      emptyTitle,
      uniqueCompanies: companies.size,
      earliest: earliest?.toISOString() ?? null,
      latest: latest?.toISOString() ?? null,
      byRole: Object.fromEntries(
        Object.entries(byRole).sort((a, b) => b[1] - a[1])
      ),
      byMonth: Object.fromEntries(
        Object.entries(byMonth).sort((a, b) => a[0].localeCompare(b[0]))
      ),
      titleSamples,
    });
  }

  results.sort(
    (a, b) => a.email.localeCompare(b.email) || b.totalApps - a.totalApps
  );

  const outPath = path.join(
    process.cwd(),
    "scripts",
    "kristopher-jonathan-profile-stats.json"
  );
  writeFileSync(outPath, JSON.stringify(results, null, 2), "utf8");
  console.log(`Wrote ${outPath}`);
  console.log(JSON.stringify(results, null, 2));
  await client.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
