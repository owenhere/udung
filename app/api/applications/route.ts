import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import type { AssociatedJob, ResumeData } from "@/types";

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1);
    // Allow larger pages for pickers (admin interview form, etc.)
    const pageSize = Math.min(
      500,
      Math.max(1, parseInt(searchParams.get("pageSize") ?? "10", 10) || 10)
    );
    const searchQuery = (searchParams.get("search") ?? "").trim();

    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    const profileIds = (user.accessibleProfiles || []) as ObjectId[];
    const filter: { associatedProfile?: { $in: ObjectId[] }; $or?: { [k: string]: unknown }[] } = {};
    if (!isAdmin) {
      if (!profileIds.length) {
        return NextResponse.json({ applications: [], total: 0 });
      }
      filter.associatedProfile = { $in: profileIds };
    }
    if (searchQuery) {
      const re = new RegExp(searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [
        { "associatedJob.company": re },
        { "associatedJob.title": re },
        { "associatedJob.link": re },
      ];
    }

    const coll = db.collection(collections.applications);
    const [applications, total] = await Promise.all([
      coll.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
      coll.countDocuments(filter),
    ]);
    return NextResponse.json({ applications, total });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch applications" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const body = await request.json();
    const {
      company,
      title: jobTitle,
      description,
      link,
      aboutCompany,
      profileId,
      resume,
    } = body as {
      company?: string;
      title?: string;
      description?: string;
      link?: string;
      aboutCompany?: string;
      profileId?: string;
      resume?: ResumeData;
    };
    if (!company?.trim() || !jobTitle?.trim()) {
      return NextResponse.json(
        { error: "Company and job title are required" },
        { status: 400 }
      );
    }
    if (!profileId || !ObjectId.isValid(profileId)) {
      return NextResponse.json({ error: "Valid profile is required" }, { status: 400 });
    }
    if (!resume || typeof resume !== "object") {
      return NextResponse.json({ error: "Resume (JSON object) is required" }, { status: 400 });
    }
    const profileOid = new ObjectId(profileId);
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    const accessibleProfiles = (user.accessibleProfiles || []) as ObjectId[];
    if (!isAdmin && !accessibleProfiles.some((id) => id.toString() === profileId)) {
      return NextResponse.json({ error: "You do not have access to this profile" }, { status: 403 });
    }
    const profileDoc = await db.collection(collections.profiles).findOne({ _id: profileOid });
    if (!profileDoc) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }
    const job: AssociatedJob = {
      company: company.trim(),
      aboutCompany: (aboutCompany ?? "").trim(),
      title: jobTitle.trim(),
      description: (description ?? "").trim(),
      link: (link ?? "").trim(),
    };
    const now = new Date();
    const applicationDoc = {
      associatedProfile: profileOid,
      associatedJob: job,
      resume: resume as ResumeData,
      coverLetter: "",
      interestStatement: "",
      createdAt: now,
      updatedAt: now,
      status: "applied" as const,
    };
    const result = await db.collection(collections.applications).insertOne(applicationDoc);
    return NextResponse.json({ id: result.insertedId.toString() });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to create application" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const ids = Array.isArray(body?.ids) ? (body.ids as unknown[]) : [];
    const validIds = ids
      .filter((id): id is string => typeof id === "string" && ObjectId.isValid(id))
      .map((id) => new ObjectId(id));

    if (validIds.length === 0) {
      return NextResponse.json({ error: "No valid IDs provided" }, { status: 400 });
    }

    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    const profileIds = (user.accessibleProfiles || []) as ObjectId[];

    if (!isAdmin && !profileIds.length) {
      return NextResponse.json({ deletedCount: 0 });
    }

    const filter: {
      _id: { $in: ObjectId[] };
      associatedProfile?: { $in: ObjectId[] };
    } = {
      _id: { $in: validIds },
    };

    if (!isAdmin) {
      filter.associatedProfile = { $in: profileIds };
    }

    const result = await db.collection(collections.applications).deleteMany(filter);
    return NextResponse.json({ deletedCount: result.deletedCount });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to bulk delete applications" }, { status: 500 });
  }
}
