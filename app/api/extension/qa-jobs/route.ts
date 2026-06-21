import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import {
  normalizeQuestionKey,
  serializeQaJob,
  type ExtensionQaJobDoc,
} from "@/lib/extension-qa-jobs";

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "JSON body required" }, { status: 400 });
    }

    const questionLabel =
      typeof body.questionLabel === "string" ? body.questionLabel.trim() : "";
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";

    if (!questionLabel) {
      return NextResponse.json({ success: false, error: "questionLabel is required" }, { status: 400 });
    }
    if (!prompt) {
      return NextResponse.json({ success: false, error: "prompt is required" }, { status: 400 });
    }

    const now = new Date();
    const doc: ExtensionQaJobDoc = {
      status: "pending",
      profileId: typeof body.profileId === "string" ? body.profileId.trim() : undefined,
      applicationId: typeof body.applicationId === "string" ? body.applicationId.trim() : undefined,
      questionLabel,
      questionKey: normalizeQuestionKey(questionLabel),
      fieldType: typeof body.fieldType === "string" ? body.fieldType.trim() : undefined,
      prompt,
      context:
        body.context && typeof body.context === "object" && !Array.isArray(body.context)
          ? (body.context as ExtensionQaJobDoc["context"])
          : undefined,
      createdBy: session.user.email,
      createdAt: now,
      updatedAt: now,
    };

    const db = await getDb();
    const coll = db.collection<ExtensionQaJobDoc>(collections.extensionQaJobs);
    await coll.createIndex({ status: 1, createdAt: 1 }).catch(() => {});
    await coll.createIndex({ createdBy: 1, createdAt: -1 }).catch(() => {});

    const result = await coll.insertOne(doc);
    doc._id = result.insertedId;

    return NextResponse.json({
      success: true,
      job: serializeQaJob(doc),
    });
  } catch (error) {
    console.error("POST /api/extension/qa-jobs failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to create QA job",
      },
      { status: 500 }
    );
  }
}
