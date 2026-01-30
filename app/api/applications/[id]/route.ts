import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import type { ApplicationStatus } from "@/types";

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
      "applied", "not_applied", "intro_interview", "tech_interview", "background_check", "offer",
    ];
    if (!status || !validStatuses.includes(status)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    const now = new Date();
    await db.collection(collections.applications).updateOne(
      { _id: oid },
      { $set: { status, updatedAt: now } }
    );
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to update application" }, { status: 500 });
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
