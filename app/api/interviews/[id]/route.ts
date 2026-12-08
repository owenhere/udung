import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";
import { isValidInterviewStatus, serializeInterview } from "@/lib/interviews";
import { roundNumbersFor, siblingFilter, type RoundSource } from "@/lib/interview-rounds";
import {
  mergeResumeIdentity,
  profileDataToResume,
} from "@/lib/profile-identity";
import { pickRichestResume } from "@/lib/resume-pick";
import type { ProfileData, ResumeData } from "@/types";

async function requireSessionUser() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) return null;
  const db = await getDb();
  const user = await db.collection(collections.users).findOne({
    email: session.user.email.toLowerCase(),
  });
  if (!user) return null;
  const role = normalizeUserRole(user as { role?: unknown; isAdmin?: unknown });
  return {
    db,
    userId: user._id as ObjectId,
    isAdmin: roleToIsAdmin(role),
  };
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireSessionUser();
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const doc = await ctx.db.collection(collections.interviews).findOne({
      _id: new ObjectId(id),
    });
    if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!ctx.isAdmin && doc.assigneeUserId.toString() !== ctx.userId.toString()) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    let assigneeName: string | null = null;
    let assigneeEmail: string | null = null;
    if (doc.assigneeUserId) {
      const assignee = await ctx.db.collection(collections.users).findOne(
        { _id: doc.assigneeUserId },
        { projection: { email: 1, username: 1 } }
      );
      assigneeEmail = typeof assignee?.email === "string" ? assignee.email : null;
      assigneeName =
        typeof assignee?.username === "string" && assignee.username.trim()
          ? assignee.username
          : assigneeEmail;
    }

    let profileName: string | null = null;
    let profileInfo: ProfileData["info"] | null = null;
    let profileData: ProfileData | null = null;
    let profileTemplateId: string | null = null;
    let applicationResume: ResumeData | null = null;
    let profileId = doc.profileId as ObjectId | undefined;

    if (doc.applicationId) {
      const application = await ctx.db.collection(collections.applications).findOne({
        _id: doc.applicationId,
      });
      if (!profileId) {
        profileId = (application?.associatedProfile as ObjectId | undefined) ?? undefined;
      }
      if (application?.resume && typeof application.resume === "object") {
        applicationResume = application.resume as ResumeData;
      }
    }
    if (profileId) {
      const profile = await ctx.db.collection(collections.profiles).findOne({
        _id: profileId,
      });
      const pdata = (profile as { profile?: ProfileData } | null)?.profile ?? null;
      profileData = pdata;
      profileName = pdata?.info?.name ?? null;
      profileInfo = pdata?.info ?? null;
      const tid = (profile as { templateId?: ObjectId } | null)?.templateId;
      if (tid instanceof ObjectId) profileTemplateId = tid.toString();
    }

    const serialized = serializeInterview(doc as Parameters<typeof serializeInterview>[0]);
    const sibFilter = siblingFilter([doc as RoundSource]);
    const siblings = sibFilter
      ? await ctx.db
          .collection(collections.interviews)
          .find(sibFilter, {
            projection: {
              startsAt: 1,
              applicationId: 1,
              company: 1,
              profileId: 1,
            },
          })
          .toArray()
      : [doc];
    const rounds = roundNumbersFor(siblings as RoundSource[]);
    const r = rounds.get(serialized._id);

    let resumeSnapshot = pickRichestResume(
      serialized.resumeSnapshot as ResumeData | null,
      applicationResume,
      profileData ? profileDataToResume(profileData) : null
    );
    resumeSnapshot = mergeResumeIdentity(resumeSnapshot, profileInfo);

    return NextResponse.json({
      ...serialized,
      resumeSnapshot,
      profileName,
      profileTemplateId,
      assigneeName,
      assigneeEmail,
      round: r?.round ?? 1,
      roundCount: r?.roundCount ?? 1,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch interview" }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireSessionUser();
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const existing = await ctx.db.collection(collections.interviews).findOne({
      _id: new ObjectId(id),
    });
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const isAssignee = existing.assigneeUserId.toString() === ctx.userId.toString();
    if (!ctx.isAdmin && !isAssignee) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const body = await request.json();
    const update: Record<string, unknown> = { updatedAt: new Date() };

    if (!ctx.isAdmin) {
      if (isValidInterviewStatus(body.status)) update.status = body.status;
      // Assignees can save post-interview feedback (separate from meeting notes).
      if (typeof body.feedback === "string") update.feedback = body.feedback;
      if (Object.keys(update).length <= 1) {
        return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
      }
    } else {
      if (typeof body.title === "string") update.title = body.title.trim();
      if (typeof body.details === "string") update.details = body.details;
      if (typeof body.feedback === "string") update.feedback = body.feedback;
      if (typeof body.timezone === "string") update.timezone = body.timezone.trim();
      if (body.startsAt) {
        const startsAt = new Date(body.startsAt);
        if (Number.isNaN(startsAt.getTime())) {
          return NextResponse.json({ error: "Invalid startsAt" }, { status: 400 });
        }
        update.startsAt = startsAt;
        update.absoluteTimes = true;
      }
      if (body.endsAt === null) update.endsAt = null;
      else if (body.endsAt) {
        const endsAt = new Date(body.endsAt);
        if (Number.isNaN(endsAt.getTime())) {
          return NextResponse.json({ error: "Invalid endsAt" }, { status: 400 });
        }
        update.endsAt = endsAt;
      }
      if (typeof body.assigneeUserId === "string" && ObjectId.isValid(body.assigneeUserId)) {
        update.assigneeUserId = new ObjectId(body.assigneeUserId);
      }
      if (typeof body.jobDescription === "string") {
        update.jobDescription = body.jobDescription;
      }
      if (typeof body.company === "string") update.company = body.company.trim();
      if (typeof body.jobTitle === "string") update.jobTitle = body.jobTitle.trim();
      if (typeof body.jobLink === "string") update.jobLink = body.jobLink.trim();
      if (isValidInterviewStatus(body.status)) update.status = body.status;
    }

    const result = await ctx.db.collection(collections.interviews).updateOne(
      { _id: new ObjectId(id) },
      { $set: update }
    );
    if (result.matchedCount === 0) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to update interview" }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireSessionUser();
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!ctx.isAdmin) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const result = await ctx.db.collection(collections.interviews).deleteOne({
      _id: new ObjectId(id),
    });
    if (result.deletedCount === 0) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to delete interview" }, { status: 500 });
  }
}
