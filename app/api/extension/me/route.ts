import { NextResponse } from "next/server";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { getDb, collections } from "@/lib/db";

export async function GET(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({ email: auth.email });
    const accessibleProfiles = Array.isArray(user?.accessibleProfiles)
      ? (user!.accessibleProfiles as { toString(): string }[]).map((id) => id.toString())
      : [];
    return NextResponse.json({
      id: auth.userId,
      email: auth.email,
      username: auth.username,
      role: auth.role,
      isAdmin: auth.isAdmin,
      accessibleProfiles,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to load session" }, { status: 500 });
  }
}
