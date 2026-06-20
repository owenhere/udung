import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import {
  QA_JOB_PROCESSING_TTL_MS,
  serializeQaJob,
  type ExtensionQaJobDoc,
} from "@/lib/extension-qa-jobs";

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json(
        { success: false, remaining: 0, job: null, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const db = await getDb();
    const coll = db.collection<ExtensionQaJobDoc>(collections.extensionQaJobs);
    const now = new Date();
    const workerEmail = session.user.email;

    const claimed = await coll.findOneAndUpdate(
      {
        $or: [
          { status: "pending" },
          {
            status: "processing",
            processingExpiresAt: { $lt: now },
          },
        ],
      },
      {
        $set: {
          status: "processing",
          claimedAt: now,
          claimedBy: workerEmail,
          processingExpiresAt: new Date(now.getTime() + QA_JOB_PROCESSING_TTL_MS),
          updatedAt: now,
        },
      },
      {
        sort: { createdAt: 1 },
        returnDocument: "after",
      }
    );

    const pendingCount = await coll.countDocuments({
      $or: [
        { status: "pending" },
        {
          status: "processing",
          processingExpiresAt: { $lt: now },
        },
      ],
    });

    if (!claimed) {
      return NextResponse.json({
        success: true,
        remaining: pendingCount,
        job: null,
      });
    }

    return NextResponse.json({
      success: true,
      remaining: pendingCount,
      job: serializeQaJob(claimed),
    });
  } catch (error) {
    console.error("GET /api/extension/qa-jobs/next failed:", error);
    return NextResponse.json(
      {
        success: false,
        remaining: 0,
        job: null,
        error: error instanceof Error ? error.message : "Failed to fetch next QA job",
      },
      { status: 500 }
    );
  }
}
