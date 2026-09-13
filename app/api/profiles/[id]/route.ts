import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { normalizeProfileRoles } from "@/lib/job-role";
import { normalizeCalendarColor } from "@/lib/calendar-profile-color";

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
    const userAdmin = (user as { isAdmin?: boolean }).isAdmin;
    const userProfileIds = (user.accessibleProfiles ?? []) as ObjectId[];
    if (!userAdmin && !userProfileIds.some((pid: ObjectId) => pid.toString() === oid.toString())) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const profile = await db.collection(collections.profiles).findOne({ _id: oid });
    if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    return NextResponse.json({
      ...profile,
      _id: (profile._id as ObjectId).toString(),
      ...(profile.templateId != null
        ? { templateId: (profile.templateId as ObjectId).toString() }
        : {}),
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch profile" }, { status: 500 });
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
    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    if (!isAdmin) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const oid = new ObjectId(id);
    const body = await request.json();
    const db = await getDb();
    const now = new Date();
    const setDoc: Record<string, unknown> = {
      updatedAt: now,
    };
    if (body.profile !== undefined) setDoc.profile = body.profile;
    if (body.roles !== undefined) {
      setDoc.roles = normalizeProfileRoles(body.roles);
    }
    if (body.useForJobSave !== undefined) {
      setDoc.useForJobSave = body.useForJobSave !== false;
    }
    if (body.bidPromptConditions !== undefined) {
      setDoc.bidPromptConditions =
        typeof body.bidPromptConditions === "string" ? body.bidPromptConditions.trim() : "";
    }
    if (body.calendarColor !== undefined) {
      const hex = normalizeCalendarColor(body.calendarColor);
      setDoc.calendarColor = hex ?? "";
    }
    let unsetTemplate = false;
    if (body.templateId !== undefined) {
      const raw =
        typeof body.templateId === "string"
          ? body.templateId.trim()
          : body.templateId == null
            ? ""
            : String(body.templateId);
      if (!raw) {
        unsetTemplate = true;
      } else if (!ObjectId.isValid(raw)) {
        return NextResponse.json({ error: "Invalid templateId" }, { status: 400 });
      } else {
        const tid = new ObjectId(raw);
        const exists = await db.collection(collections.templates).findOne(
          { _id: tid },
          { projection: { _id: 1 } }
        );
        if (!exists) {
          return NextResponse.json({ error: "Template not found" }, { status: 404 });
        }
        setDoc.templateId = tid;
      }
    }
    if (Object.keys(setDoc).length <= 1 && !unsetTemplate) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    }
    const update: { $set?: Record<string, unknown>; $unset?: Record<string, ""> } = {};
    if (Object.keys(setDoc).length > 0) update.$set = setDoc;
    if (unsetTemplate) update.$unset = { templateId: "" };
    const result = await db.collection(collections.profiles).updateOne({ _id: oid }, update);
    if (result.matchedCount === 0) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to update profile" }, { status: 500 });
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
    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    if (!isAdmin) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const oid = new ObjectId(id);
    const db = await getDb();
    const result = await db.collection(collections.profiles).deleteOne({ _id: oid });
    if (result.deletedCount === 0) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to delete profile" }, { status: 500 });
  }
}
