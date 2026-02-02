import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { answerCandidateQuestions } from "@/lib/openai";
import type { AssociatedJob, ResumeData } from "@/types";

export async function POST(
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
      return NextResponse.json({ error: "Invalid application ID" }, { status: 400 });
    }
    const body = await request.json();
    const prompt = typeof body.prompt === "string" ? body.prompt : "";
    if (!prompt.trim()) {
      return NextResponse.json(
        { error: "Body must include 'prompt': string (text that may contain one or more questions)" },
        { status: 400 }
      );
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
    const resume = application.resume as ResumeData;
    const job = application.associatedJob as AssociatedJob;
    if (!resume || !job) {
      return NextResponse.json({ error: "Application missing resume or job" }, { status: 400 });
    }
    const answer = await answerCandidateQuestions(resume, job, prompt);
    return NextResponse.json({ answer });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to generate answers" },
      { status: 500 }
    );
  }
}
