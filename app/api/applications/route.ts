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
    const profileIds = (user.accessibleProfiles || []) as ObjectId[];
    let filter: { associatedProfile?: { $in: ObjectId[] } } = {};
    if (!isAdmin) {
      if (!profileIds.length) return NextResponse.json([]);
      filter.associatedProfile = { $in: profileIds };
    }
    const applications = await db
      .collection(collections.applications)
      .find(filter)
      .sort({ updatedAt: -1 })
      .toArray();
    return NextResponse.json(applications);
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch applications" }, { status: 500 });
  }
}
