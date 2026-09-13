import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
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
    let templateId: ObjectId | undefined;
    const templateIdRaw =
      typeof body.templateId === "string"
        ? body.templateId.trim()
        : body.templateId == null
          ? ""
          : String(body.templateId);
    if (templateIdRaw) {
      if (!ObjectId.isValid(templateIdRaw)) {
        return NextResponse.json({ error: "Invalid templateId" }, { status: 400 });
      }
      templateId = new ObjectId(templateIdRaw);
    }

    const db = await getDb();
    if (templateId) {
      const exists = await db.collection(collections.templates).findOne(
        { _id: templateId },
        { projection: { _id: 1 } }
      );
      if (!exists) {
        return NextResponse.json({ error: "Template not found" }, { status: 404 });
      }
    }

    const doc: Record<string, unknown> = {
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
    if (templateId) doc.templateId = templateId;

    const result = await db.collection(collections.profiles).insertOne(doc);
    return NextResponse.json({ id: result.insertedId.toString() });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to create profile" }, { status: 500 });
  }
}
