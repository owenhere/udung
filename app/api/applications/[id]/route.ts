import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import type { ApplicationStatus, AssociatedJob, ResumeData } from "@/types";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const oid = new ObjectId(id);
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const application = await db.collection(collections.applications).findOne({ _id: oid });
    if (!application) return NextResponse.json({ error: "Application not found" }, { status: 404 });
    const profileId = application.associatedProfile as ObjectId;
    const userAdmin = (user as { isAdmin?: boolean }).isAdmin;
    const userProfileIds = (user.accessibleProfiles ?? []) as ObjectId[];
    if (!userAdmin && !userProfileIds.some((pid) => pid.toString() === profileId.toString())) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return NextResponse.json(application);
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch application" }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const oid = new ObjectId(id);
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const application = await db.collection(collections.applications).findOne({ _id: oid });
    if (!application) return NextResponse.json({ error: "Application not found" }, { status: 404 });
    const profileId = application.associatedProfile as ObjectId;
    const userAdmin = (user as { isAdmin?: boolean }).isAdmin;
    const userProfileIds = (user.accessibleProfiles ?? []) as ObjectId[];
    if (!userAdmin && !userProfileIds.some((pid) => pid.toString() === profileId.toString())) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const body = await request.json();
    const status = body.status as ApplicationStatus | undefined;
    const validStatuses: ApplicationStatus[] = [
      "pending",
      "applied",
      "not_applied",
      "coming",
      "expired",
      "not_exist",
      "other",
      "scheduled_interview",
      "intro_interview",
      "tech_interview",
      "background_check",
      "offer",
    ];

    const description =
      typeof body.description === "string"
        ? body.description
        : typeof body.jobDescription === "string"
          ? body.jobDescription
          : undefined;
    const company = typeof body.company === "string" ? body.company.trim() : undefined;
    const jobTitle = typeof body.title === "string" ? body.title.trim() : undefined;
    const link = typeof body.link === "string" ? body.link.trim() : undefined;
    const aboutCompany =
      typeof body.aboutCompany === "string" ? body.aboutCompany.trim() : undefined;

    const hasJobPatch =
      description !== undefined ||
      company !== undefined ||
      jobTitle !== undefined ||
      link !== undefined ||
      aboutCompany !== undefined;

    if (status && !validStatuses.includes(status) && !hasJobPatch) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    if (!status && !hasJobPatch) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    }
    if (status && !validStatuses.includes(status)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }

    const now = new Date();
    const set: Record<string, unknown> = { updatedAt: now };
    if (status && validStatuses.includes(status)) set.status = status;
    if (hasJobPatch) {
      const currentJob = (application.associatedJob ?? {}) as AssociatedJob;
      const nextJob: AssociatedJob = {
        company: company ?? currentJob.company ?? "",
        aboutCompany: aboutCompany ?? currentJob.aboutCompany ?? "",
        title: jobTitle ?? currentJob.title ?? "",
        description: description ?? currentJob.description ?? "",
        link: link ?? currentJob.link ?? "",
      };
      set.associatedJob = nextJob;
      if (description !== undefined) {
        await db.collection(collections.interviews).updateMany(
          { applicationId: oid },
          { $set: { jobDescription: description, updatedAt: now } }
        );
      }
    }

    await db.collection(collections.applications).updateOne(
      { _id: oid },
      { $set: set }
    );
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to update application" }, { status: 500 });
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const oid = new ObjectId(id);
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const application = await db.collection(collections.applications).findOne({ _id: oid });
    if (!application) return NextResponse.json({ error: "Application not found" }, { status: 404 });
    const profileId = application.associatedProfile as ObjectId;
    const userAdmin = (user as { isAdmin?: boolean }).isAdmin;
    const userProfileIds = (user.accessibleProfiles ?? []) as ObjectId[];
    if (!userAdmin && !userProfileIds.some((pid) => pid.toString() === profileId.toString())) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await request.json();
    const {
      company,
      title: jobTitle,
      description,
      link,
      aboutCompany,
      profileId: profileIdBody,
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
    if (!resume || typeof resume !== "object") {
      return NextResponse.json({ error: "Resume (JSON object) is required" }, { status: 400 });
    }

    const job: AssociatedJob = {
      company: company.trim(),
      aboutCompany: (aboutCompany ?? "").trim(),
      title: jobTitle.trim(),
      description: (description ?? "").trim(),
      link: (link ?? "").trim(),
    };

    let newProfileId: ObjectId | undefined;
    if (profileIdBody && ObjectId.isValid(profileIdBody)) {
      const accessibleProfiles = (user.accessibleProfiles || []) as ObjectId[];
      if (!userAdmin && !accessibleProfiles.some((id) => id.toString() === profileIdBody)) {
        return NextResponse.json({ error: "You do not have access to this profile" }, { status: 403 });
      }
      newProfileId = new ObjectId(profileIdBody);
    }

    const now = new Date();
    const update: {
      associatedJob: AssociatedJob;
      resume: ResumeData;
      updatedAt: Date;
      associatedProfile?: ObjectId;
    } = {
      associatedJob: job,
      resume: resume as ResumeData,
      updatedAt: now,
    };
    if (newProfileId) update.associatedProfile = newProfileId;

    await db.collection(collections.applications).updateOne(
      { _id: oid },
      { $set: update }
    );
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to update application" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const oid = new ObjectId(id);
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const application = await db.collection(collections.applications).findOne({ _id: oid });
    if (!application) return NextResponse.json({ error: "Application not found" }, { status: 404 });
    const profileId = application.associatedProfile as ObjectId;
    const userAdmin = (user as { isAdmin?: boolean }).isAdmin;
    const userProfileIds = (user.accessibleProfiles ?? []) as ObjectId[];
    if (!userAdmin && !userProfileIds.some((pid) => pid.toString() === profileId.toString())) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    await db.collection(collections.applications).deleteOne({ _id: oid });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to delete application" }, { status: 500 });
  }
}
