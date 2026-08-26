import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { isValidTimezone } from "@/lib/timezones";

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const db = await getDb();
    const user = await db.collection(collections.users).findOne(
      { email: session.user.email.toLowerCase() },
      { projection: { calendarTimezone: 1 } }
    );
    const tz =
      typeof user?.calendarTimezone === "string" && isValidTimezone(user.calendarTimezone)
        ? user.calendarTimezone
        : null;
    return NextResponse.json({ calendarTimezone: tz });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to load preferences" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const body = await request.json();
    const tz =
      typeof body.calendarTimezone === "string" ? body.calendarTimezone.trim() : "";
    if (!isValidTimezone(tz)) {
      return NextResponse.json({ error: "Invalid timezone" }, { status: 400 });
    }
    const db = await getDb();
    const result = await db.collection(collections.users).updateOne(
      { email: session.user.email.toLowerCase() },
      { $set: { calendarTimezone: tz, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, calendarTimezone: tz });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to save timezone" }, { status: 500 });
  }
}
