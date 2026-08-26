import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";
import { buildInterviewDoc, serializeInterview } from "@/lib/interviews";
import {
  interviewsByCompanyFilter,
  roundNumbersFor,
  siblingFilter,
  type RoundSource,
} from "@/lib/interview-rounds";
import {
  identityComplete,
  missingIdentityFields,
  PROFILE_IDENTITY_LABELS,
  profileDataToResume,
  mergeResumeIdentity,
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
    user,
    userId: user._id as ObjectId,
    role,
    isAdmin: roleToIsAdmin(role),
  };
}

export async function GET(request: Request) {
  try {
    const ctx = await requireSessionUser();
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(request.url);
    const from = searchParams.get("from");
    const to = searchParams.get("to");
    const assignee = searchParams.get("assignee");

    const filter: Record<string, unknown> = {};
    if (!ctx.isAdmin) {
      filter.assigneeUserId = ctx.userId;
    } else if (assignee && ObjectId.isValid(assignee)) {
      filter.assigneeUserId = new ObjectId(assignee);
    }

    if (from || to) {
      const startsAt: Record<string, Date> = {};
      if (from) startsAt.$gte = new Date(from);
      if (to) startsAt.$lte = new Date(to);
      filter.startsAt = startsAt;
    }

    const calendarRange = Boolean(from || to);
    const docs = await ctx.db
      .collection(collections.interviews)
      .find(
        filter,
        calendarRange
          ? {
              projection: {
                resumeSnapshot: 0,
                jobDescription: 0,
                details: 0,
              },
            }
          : {}
      )
      .sort({ startsAt: 1 })
      .toArray();

    const sibFilter = siblingFilter(docs as RoundSource[]);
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
      : docs;
    const rounds = roundNumbersFor(
      (siblings.length ? siblings : docs) as RoundSource[]
    );

    const assigneeIds = [
      ...new Set(
        docs
          .map((d) => d.assigneeUserId)
          .filter((id): id is ObjectId => !!id)
          .map((id) => String(id))
      ),
    ]
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));

    const assigneeDocs = assigneeIds.length
      ? await ctx.db
          .collection(collections.users)
          .find(
            { _id: { $in: assigneeIds } },
            { projection: { username: 1, email: 1 } }
          )
          .toArray()
      : [];
    const assigneeNames = new Map<string, string>();
    for (const u of assigneeDocs) {
      const username = typeof u.username === "string" ? u.username.trim() : "";
      const email = typeof u.email === "string" ? u.email : "";
      assigneeNames.set(String(u._id), username || email);
    }

    const applicationIds = [
      ...new Set(
        docs
          .map((d) => d.applicationId)
          .filter((id): id is ObjectId => !!id)
          .map((id) => String(id))
      ),
    ]
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));

    const applicationDocs = applicationIds.length
      ? await ctx.db
          .collection(collections.applications)
          .find(
            { _id: { $in: applicationIds } },
            { projection: { associatedProfile: 1 } }
          )
          .toArray()
      : [];
    const appProfile = new Map<string, string>();
    for (const a of applicationDocs) {
      if (a.associatedProfile) {
        appProfile.set(String(a._id), String(a.associatedProfile));
      }
    }

    const profileIdStrs = [
      ...new Set(
        docs
          .map((d) => {
            if (d.profileId) return String(d.profileId);
            if (d.applicationId) return appProfile.get(String(d.applicationId));
            return undefined;
          })
          .filter((id): id is string => !!id && ObjectId.isValid(id))
      ),
    ];
    const profileDocs = profileIdStrs.length
      ? await ctx.db
          .collection(collections.profiles)
          .find(
            { _id: { $in: profileIdStrs.map((id) => new ObjectId(id)) } },
            { projection: { "profile.info.name": 1, calendarColor: 1 } }
          )
          .toArray()
      : [];
    const profileNames = new Map<string, string>();
    const profileColors = new Map<string, string>();
    for (const p of profileDocs) {
      const name = (p as { profile?: { info?: { name?: string } } }).profile?.info
        ?.name;
      if (typeof name === "string" && name.trim()) {
        profileNames.set(String(p._id), name.trim());
      }
      const color = (p as { calendarColor?: string }).calendarColor;
      if (typeof color === "string" && color.trim()) {
        profileColors.set(String(p._id), color.trim());
      }
    }

    return NextResponse.json(
      docs.map((d) => {
        const serialized = serializeInterview(
          d as Parameters<typeof serializeInterview>[0]
        );
        const r = rounds.get(serialized._id);
        const profileId =
          serialized.profileId ||
          (d.applicationId ? appProfile.get(String(d.applicationId)) : null) ||
          null;
        const profileName = profileId ? profileNames.get(profileId) || null : null;
        const extra = {
          profileId,
          round: r?.round ?? 1,
          roundCount: r?.roundCount ?? 1,
          assigneeName: assigneeNames.get(serialized.assigneeUserId) || null,
          profileName,
          calendarColor: profileId ? profileColors.get(profileId) || null : null,
        };
        if (!calendarRange) return { ...serialized, ...extra };
        const { resumeSnapshot, jobDescription, details, ...calendarFields } =
          serialized;
        void resumeSnapshot;
        void jobDescription;
        void details;
        return { ...calendarFields, ...extra };
      })
    );
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch interviews" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireSessionUser();
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!ctx.isAdmin) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }

    const body = await request.json();
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const startsAtRaw = body.startsAt;
    const timezone = typeof body.timezone === "string" ? body.timezone.trim() : "";
    const assigneeUserId =
      typeof body.assigneeUserId === "string" && ObjectId.isValid(body.assigneeUserId)
        ? new ObjectId(body.assigneeUserId)
        : null;

    if (!title || !startsAtRaw || !timezone || !assigneeUserId) {
      return NextResponse.json(
        { error: "title, startsAt, timezone, and assigneeUserId are required" },
        { status: 400 }
      );
    }

    const startsAt = new Date(startsAtRaw);
    if (Number.isNaN(startsAt.getTime())) {
      return NextResponse.json({ error: "Invalid startsAt" }, { status: 400 });
    }

    let endsAt: Date | null = null;
    if (body.endsAt) {
      endsAt = new Date(body.endsAt);
      if (Number.isNaN(endsAt.getTime())) {
        return NextResponse.json({ error: "Invalid endsAt" }, { status: 400 });
      }
    }

    const applicationId =
      typeof body.applicationId === "string" && ObjectId.isValid(body.applicationId)
        ? new ObjectId(body.applicationId)
        : null;

    let profileId: ObjectId | null =
      typeof body.profileId === "string" && ObjectId.isValid(body.profileId)
        ? new ObjectId(body.profileId)
        : null;
    let jobLink = typeof body.jobLink === "string" ? body.jobLink : "";
    let jobTitle = typeof body.jobTitle === "string" ? body.jobTitle : "";
    let company = typeof body.company === "string" ? body.company : "";
    let jobDescription = typeof body.jobDescription === "string" ? body.jobDescription : "";
    let resumeSnapshot: ResumeData | null =
      body.resumeSnapshot && typeof body.resumeSnapshot === "object"
        ? (body.resumeSnapshot as ResumeData)
        : null;

    if (applicationId) {
      const application = await ctx.db.collection(collections.applications).findOne({
        _id: applicationId,
      });
      if (!application) {
        return NextResponse.json({ error: "Application not found" }, { status: 404 });
      }
      if (!profileId) {
        profileId = (application.associatedProfile as ObjectId) ?? null;
      }
      const job = application.associatedJob as {
        link?: string;
        title?: string;
        company?: string;
        description?: string;
      };
      jobLink = jobLink || job?.link || "";
      jobTitle = jobTitle || job?.title || "";
      company = company || job?.company || "";
      jobDescription = jobDescription || job?.description || "";
      const appResume = application.resume
        ? (application.resume as ResumeData)
        : null;
      // Prefer the tailored application resume over a thinner profile snapshot.
      resumeSnapshot = pickRichestResume(resumeSnapshot, appResume);

      await ctx.db.collection(collections.applications).updateOne(
        { _id: applicationId },
        { $set: { status: "scheduled_interview", updatedAt: new Date() } }
      );
    }

    if (profileId) {
      const profileDoc = await ctx.db.collection(collections.profiles).findOne({
        _id: profileId,
      });
      if (!profileDoc) {
        return NextResponse.json({ error: "Profile not found" }, { status: 404 });
      }
      const profileData = (profileDoc as { profile?: ProfileData }).profile;
      const info = profileData?.info;
      if (!identityComplete(info)) {
        const miss = missingIdentityFields(info)
          .map((k) => PROFILE_IDENTITY_LABELS[k])
          .join(", ");
        return NextResponse.json(
          {
            error: `Profile identity incomplete (${miss}). Fill Identity on the profile first.`,
          },
          { status: 400 }
        );
      }
      resumeSnapshot = mergeResumeIdentity(
        pickRichestResume(
          resumeSnapshot,
          profileData ? profileDataToResume(profileData) : null
        ),
        info
      );
    }

    if (!profileId && !applicationId) {
      return NextResponse.json(
        { error: "profileId or applicationId is required" },
        { status: 400 }
      );
    }

    const doc = buildInterviewDoc({
      title,
      details: typeof body.details === "string" ? body.details : "",
      startsAt,
      endsAt,
      timezone,
      assigneeUserId,
      applicationId,
      profileId,
      jobLink,
      jobTitle,
      company,
      jobDescription,
      resumeSnapshot,
      createdBy: ctx.userId,
    });

    const result = await ctx.db.collection(collections.interviews).insertOne(doc);
    return NextResponse.json({
      ok: true,
      id: result.insertedId.toString(),
      interview: serializeInterview({ ...doc, _id: result.insertedId }),
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to create interview" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await requireSessionUser();
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!ctx.isAdmin) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }

    const body = await request.json();
    const company = typeof body.company === "string" ? body.company : "";
    if (!company.trim()) {
      return NextResponse.json({ error: "company is required" }, { status: 400 });
    }

    const result = await ctx.db
      .collection(collections.interviews)
      .deleteMany(interviewsByCompanyFilter(company));

    return NextResponse.json({ ok: true, deletedCount: result.deletedCount });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to delete interviews" }, { status: 500 });
  }
}
