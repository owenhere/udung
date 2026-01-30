import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";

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
    const userTemplateIds = (user.accessibleTemplates ?? []) as ObjectId[];
    if (!userAdmin && !userTemplateIds.some((tid: ObjectId) => tid.toString() === oid.toString())) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const template = await db.collection(collections.templates).findOne({ _id: oid });
    if (!template) return NextResponse.json({ error: "Template not found" }, { status: 404 });
    return NextResponse.json(template);
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch template" }, { status: 500 });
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
    if (!isAdmin) return NextResponse.json({ error: "Admin only" }, { status: 403 });
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const body = await request.json();
    const db = await getDb();
    const now = new Date();
    const result = await db.collection(collections.templates).updateOne(
      { _id: new ObjectId(id) },
      { $set: { name: body.name, template: body.template, updatedAt: now } }
    );
    if (result.matchedCount === 0) {
      return NextResponse.json({ error: "Template not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to update template" }, { status: 500 });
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
    if (!isAdmin) return NextResponse.json({ error: "Admin only" }, { status: 403 });
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const db = await getDb();
    const result = await db.collection(collections.templates).deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount === 0) {
      return NextResponse.json({ error: "Template not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to delete template" }, { status: 500 });
  }
}
