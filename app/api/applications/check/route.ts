import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import {
  findDuplicateJob,
  normalizeJobCompany,
  normalizeJobEmail,
  normalizeJobLink,
  parseDuplicatePolicy,
} from "@/lib/job-duplicate";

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

function normalizeLink(s: string): string {
  return normalizeJobLink(s);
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

    const coll = db.collection(collections.applications);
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

    const companyNorm = companyParam ? normalizeJobCompany(companyParam) : "";
    const linkNorm = linkParam ? normalizeLink(linkParam) : "";
    const profileId = profileIdParam && ObjectId.isValid(profileIdParam) ? profileIdParam : null;
    const emailParam = searchParams.get("email");
    const emailNorm = emailParam ? normalizeJobEmail(emailParam) : "";

    let companyExists = false;
    let linkExists = false;
    let profileUsedForCompany = false;
    let companyExistsInStore = false;
    let profileUsedForCompanyInStore = false;
    let duplicate = false;
    let duplicateInDb = false;
    let duplicateInFiles = false;
    let duplicateEmail = "";

    if ((companyNorm || linkNorm) && (profileId || emailNorm)) {
      const duplicateResult = await findDuplicateJob({
        company: companyParam ?? "",
        profileId: profileId ?? undefined,
        email: emailNorm || undefined,
        link: linkParam ?? undefined,
        ...parseDuplicatePolicy(
          {
            duplicateNever: searchParams.get("duplicateNever"),
            duplicateGraceMonths: searchParams.get("duplicateGraceMonths"),
          },
          true
        ),
      });
      duplicate = duplicateResult.duplicate;
      duplicateInDb = duplicateResult.inDb;
      duplicateInFiles = duplicateResult.inFiles;
      duplicateEmail = duplicateResult.email;
      profileUsedForCompany = duplicateResult.inDb;
      profileUsedForCompanyInStore = duplicateResult.inFiles;
      companyExists = duplicateResult.duplicate;
      companyExistsInStore = duplicateResult.inFiles;
    }

    for (const app of applications) {
      const job = app.associatedJob as { company?: string; link?: string } | undefined;
      const appCompany = job?.company ? normalizeJobCompany(job.company) : "";
      const appLink = job?.link ? normalizeLink(job.link) : "";
      const resume = app.resume as { info?: { email?: string } } | undefined;
      const appEmail = resume?.info?.email ? normalizeJobEmail(resume.info.email) : "";

      if (companyNorm && appCompany === companyNorm) companyExists = true;
      if (linkNorm && appLink && appLink === linkNorm) linkExists = true;
      if (
        companyNorm &&
        duplicateEmail &&
        appCompany === companyNorm &&
        appEmail === duplicateEmail
      ) {
        profileUsedForCompany = true;
        duplicate = true;
        duplicateInDb = true;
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
        duplicate,
        duplicateInDb,
        duplicateInFiles,
        email: duplicateEmail || undefined,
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
