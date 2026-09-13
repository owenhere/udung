import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";

export async function GET(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: auth.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const isAdmin = auth.isAdmin;
    let filter: { _id?: { $in: ObjectId[] } } = {};
    if (!isAdmin) {
      const ids = (user.accessibleProfiles || []) as ObjectId[];
      if (!ids.length) return NextResponse.json([]);
      filter._id = { $in: ids };
    }
    const profiles = await db
      .collection(collections.profiles)
      .find(filter)
      .sort({ updatedAt: -1 })
      .toArray();
    return NextResponse.json(
      profiles.map((p) => ({
        ...p,
        _id: (p._id as ObjectId).toString(),
        ...(p.templateId != null
          ? { templateId: (p.templateId as ObjectId).toString() }
          : {}),
      }))
    );
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch profiles" }, { status: 500 });
  }
}
