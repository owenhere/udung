import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { generateResumeContent } from "@/lib/openai";
import type { AssociatedJob } from "@/types";

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const body = await request.json();
    const {
      company,
      title: jobTitle,
      aboutCompany,
      description,
      link,
      profileId,
    } = body as {
      company?: string;
      title?: string;
      aboutCompany?: string;
      description?: string;
      link?: string;
      profileId?: string;
    };
    if (!company?.trim() || !jobTitle?.trim() || !description?.trim()) {
      return NextResponse.json(
        { error: "Company, job title, and description are required" },
        { status: 400 }
      );
    }
    if (!profileId || !ObjectId.isValid(profileId)) {
      return NextResponse.json({ error: "Valid profile is required" }, { status: 400 });
    }
    const profileOid = new ObjectId(profileId);
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    const accessibleProfiles = (user.accessibleProfiles || []) as ObjectId[];
    if (!isAdmin && !accessibleProfiles.some((id) => id.toString() === profileId)) {
      return NextResponse.json({ error: "You do not have access to this profile" }, { status: 403 });
    }
    const profileDoc = await db.collection(collections.profiles).findOne({ _id: profileOid });
    if (!profileDoc || !profileDoc.profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }
    const defaultPromptDoc = await db.collection(collections.prompts).findOne({ default: true });
    const systemPrompt = defaultPromptDoc?.prompt ?? "You are a resume and cover letter writer. Tailor the resume and cover letter to the job.";
    const job: AssociatedJob = {
      company: company.trim(),
      aboutCompany: (aboutCompany ?? "").trim(),
      title: jobTitle.trim(),
      description: description.trim(),
      link: (link ?? "").trim(),
    };
    const { resume, coverLetter, interestStatement, fullPrompt, rawResponse } = await generateResumeContent(
      profileDoc.profile,
      job,
      systemPrompt
    );
    const now = new Date();
    const applicationDoc = {
      associatedProfile: profileOid,
      associatedJob: job,
      resume,
      coverLetter,
      interestStatement,
      generationPrompt: fullPrompt,
      generationResponse: rawResponse,
      createdAt: now,
      updatedAt: now,
      status: "applied" as const,
    };
    const result = await db.collection(collections.applications).insertOne(applicationDoc);
    return NextResponse.json({ id: result.insertedId.toString() });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to generate resume" },
      { status: 500 }
    );
  }
}
