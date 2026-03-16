import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { promises as fs } from "fs";
import path from "path";

const EXTENSION_STORAGE_DIR = process.env.EXTENSION_STORAGE_DIR || "data/job-json";

const CORS_ALLOWED_ORIGINS = (process.env.CORS_ALLOWED_ORIGINS ?? "https://jobright.ai")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

function corsHeaders(request: Request): Headers {
  const h = new Headers();
  if (!CORS_ALLOWED_ORIGINS.length) return h;
  const origin = request.headers.get("origin") || "";
  const allow = CORS_ALLOWED_ORIGINS.includes(origin) ? origin : CORS_ALLOWED_ORIGINS[0] ?? "";
  if (!allow) return h;
  h.set("Access-Control-Allow-Origin", allow);
  h.set("Access-Control-Allow-Credentials", "true");
  h.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  h.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  return h;
}

function normalizeCompany(s: string): string {
  return (s || "").trim().toLowerCase();
}

function normalizeLink(s: string): string {
  return (s || "").trim().toLowerCase().replace(/\/$/, "");
}

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    const { searchParams } = new URL(request.url);
    const companyParam = searchParams.get("company");
    const linkParam = searchParams.get("link");
    const profileIdParam = searchParams.get("profileId");

    const db = await getDb();
    let filter: { associatedProfile?: { $in: ObjectId[] } } = {};

    if (session?.user?.email) {
      const user = await db.collection(collections.users).findOne({
        email: session.user.email,
      });
      if (user) {
        const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
        const accessibleProfileIds = (user.accessibleProfiles || []) as ObjectId[];
        if (!isAdmin) {
          if (accessibleProfileIds.length) {
            filter.associatedProfile = { $in: accessibleProfileIds };
          } else {
            filter = { associatedProfile: { $in: [] } };
          }
        }
      }
    }
    // When unauthenticated, filter stays {} — check against all applications (public read for company/link existence)

    const coll = db.collection(collections.applications);
    // Index speeds up filter by associatedProfile; projection avoids transferring resume etc.
    await coll.createIndex({ associatedProfile: 1 }).catch(() => {});
    const applications = await coll
      .find(filter, {
        projection: {
          associatedProfile: 1,
          "associatedJob.company": 1,
          "associatedJob.link": 1,
        },
      })
      .toArray();

    const companyNorm = companyParam ? normalizeCompany(companyParam) : "";
    const linkNorm = linkParam ? normalizeLink(linkParam) : "";
    const profileId = profileIdParam && ObjectId.isValid(profileIdParam) ? profileIdParam : null;

    let companyExists = false;
    let linkExists = false;
    let profileUsedForCompany = false;
    let companyExistsInStore = false;
    let profileUsedForCompanyInStore = false;

    const storageDir = path.isAbsolute(EXTENSION_STORAGE_DIR)
      ? EXTENSION_STORAGE_DIR
      : path.join(process.cwd(), EXTENSION_STORAGE_DIR);
    try {
      const entries = await fs.readdir(storageDir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith(".json")) continue;
        try {
          const raw = await fs.readFile(path.join(storageDir, e.name), "utf8");
          const data = JSON.parse(raw) as { company?: string; profileId?: string };
          const storedCompany = normalizeCompany(String(data.company ?? ""));
          const storedProfileId = data.profileId ? String(data.profileId).trim() : "";
          if (companyNorm && storedCompany === companyNorm) {
            companyExistsInStore = true;
            if (profileId && storedProfileId && storedProfileId === profileId) {
              profileUsedForCompanyInStore = true;
            }
          }
        } catch {
          // skip
        }
      }
    } catch {
      // dir may not exist
    }

    for (const app of applications) {
      const job = app.associatedJob as { company?: string; link?: string } | undefined;
      const appCompany = job?.company ? normalizeCompany(job.company) : "";
      const appLink = job?.link ? normalizeLink(job.link) : "";
      const appProfileId = (app.associatedProfile as ObjectId)?.toString();

      if (companyNorm && appCompany === companyNorm) companyExists = true;
      if (linkNorm && appLink && appLink === linkNorm) linkExists = true;
      if (
        companyNorm &&
        profileId &&
        appCompany === companyNorm &&
        appProfileId === profileId
      ) {
        profileUsedForCompany = true;
      }
    }

    const headers = corsHeaders(request);
    return NextResponse.json(
      {
        companyExists,
        linkExists,
        profileUsedForCompany,
        companyExistsInStore,
        profileUsedForCompanyInStore,
      },
      { headers }
    );
  } catch (e) {
    console.error(e);
    const headers = corsHeaders(request);
    return NextResponse.json(
      { error: "Failed to check applications" },
      { status: 500, headers }
    );
  }
}

export async function OPTIONS(request: Request) {
  const headers = corsHeaders(request);
  if (headers.has("Access-Control-Allow-Origin")) {
    headers.set("Access-Control-Max-Age", "86400");
    return new NextResponse(null, { status: 204, headers });
  }
  const fallback = new Headers();
  fallback.set("Access-Control-Allow-Origin", CORS_ALLOWED_ORIGINS[0] ?? "https://jobright.ai");
  fallback.set("Access-Control-Allow-Credentials", "true");
  fallback.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  fallback.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  fallback.set("Access-Control-Max-Age", "86400");
  return new NextResponse(null, { status: 204, headers: fallback });
}
