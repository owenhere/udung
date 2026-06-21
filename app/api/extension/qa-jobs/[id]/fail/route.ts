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

    const body = await request.json().catch(() => ({}));
    const errorMessage =
      body && typeof body === "object" && typeof body.error === "string" && body.error.trim()
        ? body.error.trim()
        : "ChatGPT worker failed";

    const db = await getDb();
    const coll = db.collection<ExtensionQaJobDoc>(collections.extensionQaJobs);
    const now = new Date();

    const result = await coll.findOneAndUpdate(
      {
        _id: new ObjectId(id),
        status: { $in: ["pending", "processing"] },
      },
      {
        $set: {
          status: "failed",
          error: errorMessage,
          updatedAt: now,
        },
      },
      { returnDocument: "after" }
    );

    if (!result) {
      return NextResponse.json(
        { success: false, error: "Job not found or already completed" },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      job: serializeQaJob(result),
    });
  } catch (error) {
    console.error("POST /api/extension/qa-jobs/[id]/fail failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to mark job as failed",
      },
      { status: 500 }
    );
  }
}
