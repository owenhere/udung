import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    // All authenticated users can list templates for resume preview (interview/application).
    // accessibleTemplates still gates some write flows elsewhere.
    const filter: { _id?: { $in: ObjectId[] } } = {};
    if (!isAdmin) {
      const ids = (user.accessibleTemplates || []) as ObjectId[];
      // Callers with no assigned templates still need resume preview on interviews —
      // fall back to all templates for read-only preview/export.
      if (ids.length) {
        filter._id = { $in: ids };
      }
    }
    const templates = await db
      .collection(collections.templates)
      .find(filter)
      .sort({ updatedAt: -1 })
      .toArray();
    return NextResponse.json(templates);
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch templates" }, { status: 500 });
  }
}
