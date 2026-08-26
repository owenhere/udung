import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { normalizeProfileRoles } from "@/lib/job-role";
import { normalizeCalendarColor } from "@/lib/calendar-profile-color";

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    if (!isAdmin) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }
    const body = await request.json();
    const now = new Date();
    const roles = normalizeProfileRoles(body.roles);
    const useForJobSave = body.useForJobSave !== false;
    const bidPromptConditions =
      typeof body.bidPromptConditions === "string" ? body.bidPromptConditions.trim() : "";
    const calendarColor = normalizeCalendarColor(body.calendarColor) ?? "";
    const doc = {
      profile: body.profile ?? {
        info: { name: "", title: "", location: "", email: "", phone: "", linkedin: "" },
        summary: "",
        skills: [],
        education: [],
        experience: [],
        certifications: [],
      },
      roles,
      useForJobSave,
      bidPromptConditions,
      calendarColor,
      createdAt: now,
      updatedAt: now,
    };
    const db = await getDb();
    const result = await db.collection(collections.profiles).insertOne(doc);
    return NextResponse.json({ id: result.insertedId.toString() });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to create profile" }, { status: 500 });
  }
}
