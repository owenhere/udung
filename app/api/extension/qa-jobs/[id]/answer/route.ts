import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { serializeQaJob, type ExtensionQaJobDoc } from "@/lib/extension-qa-jobs";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await context.params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ success: false, error: "Invalid job id" }, { status: 400 });
    }

    const body = await request.json();
    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "JSON body required" }, { status: 400 });
    }

    const answer = typeof body.answer === "string" ? body.answer.trim() : "";
    if (!answer) {
      return NextResponse.json({ success: false, error: "answer is required" }, { status: 400 });
    }

    const rawChatGptResponse =
      typeof body.rawChatGptResponse === "string" ? body.rawChatGptResponse : undefined;

    const db = await getDb();
    const coll = db.collection<ExtensionQaJobDoc>(collections.extensionQaJobs);
    const now = new Date();

    const result = await coll.findOneAndUpdate(
      {
        _id: new ObjectId(id),
        status: "processing",
      },
      {
        $set: {
          status: "answered",
          answer,
          rawChatGptResponse,
          answeredAt: now,
          updatedAt: now,
          error: undefined,
        },
      },
      { returnDocument: "after" }
    );

    if (!result) {
      return NextResponse.json(
        { success: false, error: "Job not found or not in processing state" },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      job: serializeQaJob(result),
    });
  } catch (error) {
    console.error("POST /api/extension/qa-jobs/[id]/answer failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to save answer",
      },
      { status: 500 }
    );
  }
}
