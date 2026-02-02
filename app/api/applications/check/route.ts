import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";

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
        });
      }
      filter.associatedProfile = { $in: accessibleProfileIds };
    }

    const applications = await db
      .collection(collections.applications)
      .find(filter)
      .toArray();

    const companyNorm = companyParam ? normalizeCompany(companyParam) : "";
    const linkNorm = linkParam ? normalizeLink(linkParam) : "";
    const profileId = profileIdParam && ObjectId.isValid(profileIdParam) ? profileIdParam : null;

    let companyExists = false;
    let linkExists = false;
    let profileUsedForCompany = false;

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
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Failed to check applications" },
      { status: 500 }
    );
  }
}
