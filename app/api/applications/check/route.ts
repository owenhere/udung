import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { promises as fs } from "fs";
import path from "path";

const EXTENSION_STORAGE_DIR = process.env.EXTENSION_STORAGE_DIR || "data/job-json";

function normalizeCompany(s: string): string {
  return (s || "").trim().toLowerCase();
}

function normalizeLink(s: string): string {
  return (s || "").trim().toLowerCase().replace(/\/$/, "");
}

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const companyParam = searchParams.get("company");
    const linkParam = searchParams.get("link");
    const profileIdParam = searchParams.get("profileId");

    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    const accessibleProfileIds = (user.accessibleProfiles || []) as ObjectId[];
    const filter: { associatedProfile?: { $in: ObjectId[] } } = {};
    if (!isAdmin) {
      if (!accessibleProfileIds.length) {
        return NextResponse.json({
          companyExists: false,
          linkExists: false,
          profileUsedForCompany: false,
          companyExistsInStore: false,
          profileUsedForCompanyInStore: false,
        });
      }
      filter.associatedProfile = { $in: accessibleProfileIds };
    }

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

    return NextResponse.json({
      companyExists,
      linkExists,
      profileUsedForCompany,
      companyExistsInStore,
      profileUsedForCompanyInStore,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Failed to check applications" },
      { status: 500 }
    );
  }
}
