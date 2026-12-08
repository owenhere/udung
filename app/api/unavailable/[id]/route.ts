import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";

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

export async function DELETE(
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

    const existing = await ctx.db.collection(collections.unavailableBlocks).findOne({
      _id: new ObjectId(id),
    });
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const ownerId = (existing.userId as ObjectId).toString();
    if (!ctx.isAdmin && ownerId !== ctx.userId.toString()) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    await ctx.db.collection(collections.unavailableBlocks).deleteOne({
      _id: new ObjectId(id),
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to delete unavailable time" }, { status: 500 });
  }
}
