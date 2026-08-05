/**
 * Map scheduled interview titles to Kris/Jonathan profiles.
 * Usage: npx tsx scripts/analyze-interview-role-fit.ts
 */
import { writeFileSync } from "fs";
import path from "path";

type Role =
  | "software_engineer"
  | "frontend"
  | "backend"
  | "ai"
  | "ml"
  | "ai_ml"
  | "data"
  | "other";

function classifyTitle(title: string): Role {
  const t = (title || "").toLowerCase();
  if (!t.trim()) return "other";

  // Product/eng titles that mention AI as flavor still map to SWE first.
  if (
    /\b(full[- ]?stack|fullstack|forward deployed|automation engineer)\b/.test(t) &&
    /\b(software|engineer|developer|deployed)\b/.test(t)
  ) {
    return "software_engineer";
  }

  if (/\bai\s*[\/&]\s*ml\b|\bml\s*[\/&]\s*ai\b|\bai\/ml\b|\bml\/ai\b/.test(t)) {
    return "ai_ml";
  }
  const hasAi =
    /\b(ai\s*engineer|ai\s*scientist|generative\s*ai|genai|llm|large language|prompt engineer|ai researcher|ai architect|ai field|agentic ai|applied ai)\b/.test(
      t
    ) ||
    /\bartificial intelligence\b/.test(t) ||
    /(^|[^a-z])ai([^a-z]|$)/.test(t);
  const hasMl =
    /\b(machine learning|ml engineer|ml scientist|deep learning|nlp engineer|ml performance)\b/.test(
      t
    ) || /(^|[^a-z])ml([^a-z]|$)/.test(t);
  if (hasAi && hasMl) return "ai_ml";
  if (hasAi) return "ai";
  if (hasMl) return "ml";
  if (
    /\b(data scientist|data engineer|data engineers|data analyst|analytics engineer|bi engineer|business intelligence|etl|data platform|data modernization|data science)\b/.test(
      t
    ) ||
    (/\bdata\b/.test(t) &&
      /\b(engineer|scientist|analyst|architect|manager|lead)\b/.test(t))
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
    /\b(software engineer|software developer|full[- ]?stack|fullstack|swe|sde|application developer|programmer|forward deployed)\b/.test(
      t
    )
  ) {
    return "software_engineer";
  }
  if (
    /\b(engineer|developer|programmer|architect|scientist|manager|director|consultant)\b/.test(
      t
    )
  ) {
    // manager/director often other unless caught above
    if (/\b(manager|director|associate director|vp)\b/.test(t)) return "other";
    if (/\b(architect|scientist|consultant)\b/.test(t)) return "other";
    return "software_engineer";
  }
  return "other";
}

/** Historical role % for each profile (from DB analysis). */
const profiles = {
  kris_mark: {
    key: "kris_mark",
    person: "Kristopher",
    name: "Kristopher Mark Simonsen",
    id: "69bbf1b879bcafe0ebb39c96",
    resumeTitle: "Lead AI/ML Engineer",
    total: 2698,
    share: {
      ai: 0.408,
      software_engineer: 0.208,
      data: 0.149,
      ml: 0.094,
      other: 0.068,
      ai_ml: 0.047,
      backend: 0.026,
      frontend: 0.0,
    } as Record<Role, number>,
    strengths: ["AI", "SWE", "Backend", "broad senior IC + Lead AI/ML title"],
  },
  kris_short: {
    key: "kris_short",
    person: "Kristopher",
    name: "Kristopher Simonsen",
    id: "6a32b1e1c098712190a33420",
    resumeTitle: "(empty / generic)",
    total: 1413,
    share: {
      ai: 0.403,
      data: 0.243,
      ml: 0.137,
      software_engineer: 0.099,
      other: 0.058,
      ai_ml: 0.056,
      backend: 0.004,
      frontend: 0.001,
    } as Record<Role, number>,
    strengths: ["Data", "ML", "AI/ML", "higher Data/ML density"],
  },
  jon_short: {
    key: "jon_short",
    person: "Jonathan",
    name: "Jonathan Lwowski",
    id: "6a2d8f436650e133195fba52",
    resumeTitle: "(empty / generic)",
    total: 2106,
    share: {
      ai: 0.413,
      data: 0.24,
      software_engineer: 0.13,
      ml: 0.094,
      other: 0.071,
      ai_ml: 0.046,
      backend: 0.006,
      frontend: 0,
    } as Record<Role, number>,
    strengths: ["AI", "Data", "ML", "AI-heavy IC"],
  },
  jon_richard: {
    key: "jon_richard",
    person: "Jonathan",
    name: "Jonathan Richard Lwowski",
    id: "6a578887bfe48b26ddf4e584",
    resumeTitle: "Lead AI/ML Engineer",
    total: 1166,
    share: {
      software_engineer: 0.325,
      ai: 0.232,
      data: 0.223,
      other: 0.135,
      ml: 0.041,
      backend: 0.021,
      ai_ml: 0.019,
      frontend: 0.003,
    } as Record<Role, number>,
    strengths: ["SWE", "full-stack/product eng", "Lead AI/ML title for senior AI branding"],
  },
} as const;

type ProfileKey = keyof typeof profiles;

const krisInterviews = [
  "Research Scientist 5 - Content Promotion and Distribution",
  "Senior Manager, Data Science & AI",
  "Lead Engineer, Data Platforms",
  "Senior Analytics Engineer",
  "Data Scientist & AI/ML SME",
  "Associate Director, AI Engineer - Remote",
  "Agentic AI Data Architect",
  "Senior/Staff Software Engineer",
  "Senior Data Engineers",
  "Principal AI/ML Architect",
  "Lead Data Science Engineer",
  "Pivot into AI Engineering - Paid Apprenticeship Training Program (For Practicing Software Engineers)",
  "Staff Applied AI Engineer",
  "Data Scientist Senior - Model Development",
  "Principal, Data Modernization",
  "Staff Software Engineer, Data Platform",
  "AI Cybersecurity Engineer Principal",
  "Senior Full Stack AI Developer",
  "Senior Solutions Engineer",
];

const jonInterviews = [
  "Senior Machine Learning Engineer",
  "Staff Artificial Intelligence Machine Learning Engineer",
  "Data Science Manager",
  "Senior Full-Stack Engineer (Node.js, AI)",
  "Senior Applied AI & Data Scientist",
  "Data Scientist — Machine Learning Practitioner",
  "Applied Data Scientist / Machine Learning Engineer (Decision Intelligence)",
  "Applied AI Architect",
  "AI Engineer",
  "Forward Deployed Engineer",
  "Machine Learning & Data Engineering Senior Consultant",
  "Principal Engineer, AI Security",
  "Senior AI Engineer",
  "Principal AI Architect",
  "Data Scientist",
  "Lead Data Engineer",
  "Applied AI Scientist (Staff Level)",
  "Senior/Staff Software Engineer, ML Performance Optimization",
  "Senior Applied & Agentic AI Engineer",
  "AI Solutions Architect, SLED focused for North America",
  "Automation Engineer V",
  "Technical Manager – Customer Success (AI Field Services | AI & ML) – Enterprise AI & SaaS Platform",
  "CoE Technical Expert – AI & Object Storage (AMER)",
  "AI & Data Solution Architect",
  "Principal Data Scientist, Gen AI and Vision",
  "Lead AI Engineer",
  "GTM AI Builder",
  "Director, AI Engineering",
  "Senior Algorithms Engineer",
  "Sr Statistical Modeler",
  "Lead AI Field Architect",
  "AI Data Architect",
  "AI Architect",
  "Data Science Manager",
  "Sr. Manager, AI and Automation Engineering - Remote",
];

function isManagerial(title: string): boolean {
  return /\b(manager|director|associate director|vp|head of|lead instructor)\b/i.test(
    title
  );
}

function isArchitect(title: string): boolean {
  return /\barchitect\b/i.test(title);
}

function isScientist(title: string): boolean {
  return /\b(scientist|research scientist|statistical modeler|algorithms)\b/i.test(
    title
  );
}

function scoreProfile(
  profileKey: ProfileKey,
  role: Role,
  title: string
): { score: number; reasons: string[] } {
  const p = profiles[profileKey];
  const reasons: string[] = [];
  let score = (p.share[role] ?? 0) * 100;

  // Resume title boost for senior AI branding
  if (
    p.resumeTitle.includes("Lead AI/ML") &&
    (role === "ai" || role === "ai_ml" || role === "ml" || isArchitect(title))
  ) {
    score += 12;
    reasons.push("Lead AI/ML resume title matches senior AI branding");
  }

  // Short Kris better for pure data/analytics density
  if (profileKey === "kris_short" && (role === "data" || role === "ml")) {
    score += 10;
    reasons.push("Historical mix denser in Data/ML");
  }

  // Mark better for SWE/backend/full-stack AI
  if (
    profileKey === "kris_mark" &&
    (role === "software_engineer" ||
      role === "backend" ||
      /full.?stack/i.test(title) ||
      /staff software engineer/i.test(title))
  ) {
    score += 10;
    reasons.push("Mark profile historically more SWE/backend");
  }

  // Jon short for AI/data IC
  if (
    profileKey === "jon_short" &&
    (role === "ai" || role === "data" || role === "ml" || role === "ai_ml")
  ) {
    score += 8;
    reasons.push("Short Jonathan historically AI/Data/ML heavy");
  }

  // Richard for SWE + titled senior AI
  if (
    profileKey === "jon_richard" &&
    (role === "software_engineer" ||
      /full.?stack/i.test(title) ||
      /forward deployed/i.test(title))
  ) {
    score += 14;
    reasons.push("Richard profile is SWE-led historically");
  }
  if (
    profileKey === "jon_richard" &&
    (role === "ai" || role === "ai_ml") &&
    (isArchitect(title) || isManagerial(title) || /principal|lead|staff/i.test(title))
  ) {
    score += 8;
    reasons.push("Lead AI/ML title helps senior AI architect/lead roles");
  }

  // Managerial / Principal Architect: prefer titled Lead AI/ML profiles hard
  if (
    (isManagerial(title) ||
      isArchitect(title) ||
      /\b(principal|staff applied|director)\b/i.test(title)) &&
    p.resumeTitle.includes("Lead AI/ML")
  ) {
    score += 18;
    reasons.push("Titled Lead AI/ML profile stronger for principal/architect/manager interviews");
  }

  // Managerial: prefer titled Lead AI/ML profiles for credibility
  if (isManagerial(title) && p.resumeTitle.includes("Lead AI/ML")) {
    score += 6;
    reasons.push("Titled profile better for manager/director interviews");
  }

  // Scientist roles: prefer data/ml heavy profiles
  if (isScientist(title) && (profileKey === "kris_short" || profileKey === "jon_short")) {
    score += 6;
    reasons.push("Scientist-leaning roles fit denser Data/ML history");
  }

  reasons.unshift(`Base role affinity ${(p.share[role] * 100).toFixed(0)}% historical`);
  return { score, reasons };
}

function recommend(person: "Kristopher" | "Jonathan", title: string) {
  const role = classifyTitle(title);
  const candidates = (Object.keys(profiles) as ProfileKey[]).filter(
    (k) => profiles[k].person === person
  );
  const scored = candidates
    .map((k) => {
      const { score, reasons } = scoreProfile(k, role, title);
      return { profileKey: k, profile: profiles[k], score, reasons, role };
    })
    .sort((a, b) => b.score - a.score);

  const best = scored[0];
  const alt = scored[1];
  const confidence =
    best.score - alt.score >= 12 ? "high" : best.score - alt.score >= 5 ? "medium" : "low";

  return {
    title: title.trim(),
    role,
    managerial: isManagerial(title),
    architect: isArchitect(title),
    scientist: isScientist(title),
    recommendedProfile: best.profile.name,
    recommendedKey: best.profileKey,
    recommendedId: best.profile.id,
    resumeTitle: best.profile.resumeTitle,
    confidence,
    score: Math.round(best.score * 10) / 10,
    altProfile: alt.profile.name,
    altScore: Math.round(alt.score * 10) / 10,
    reasons: best.reasons.slice(0, 3),
  };
}

const krisRecs = krisInterviews.map((t) => recommend("Kristopher", t));
const jonRecs = jonInterviews.map((t) => recommend("Jonathan", t));

function tally(recs: ReturnType<typeof recommend>[]) {
  const m: Record<string, number> = {};
  for (const r of recs) {
    m[r.recommendedProfile] = (m[r.recommendedProfile] || 0) + 1;
  }
  return m;
}

const out = {
  kristopher: {
    tally: tally(krisRecs),
    recommendations: krisRecs,
  },
  jonathan: {
    tally: tally(jonRecs),
    recommendations: jonRecs,
  },
  guidance: {
    kris_mark:
      "Use for SWE/Staff SE, full-stack AI, backend-leaning, cybersecurity eng, solutions eng, and Lead AI/ML titled senior IC.",
    kris_short:
      "Use for Data Scientist, Analytics Engineer, Data Platforms/Engineering, Model Development, Data Modernization, Research Scientist.",
    jon_short:
      "Use for pure AI Engineer, ML Engineer, Data Scientist, Applied AI/Data Scientist IC roles.",
    jon_richard:
      "Use for Full-Stack/SWE + AI, Forward Deployed, Staff SWE/ML Perf, Architect/Principal AI with Lead title, manager-track AI.",
  },
};

const outPath = path.join(process.cwd(), "scripts", "interview-role-fit.json");
writeFileSync(outPath, JSON.stringify(out, null, 2), "utf8");
console.log(JSON.stringify(out, null, 2));
