import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { serializeQaJob, type ExtensionQaJobDoc } from "@/lib/extension-qa-jobs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await context.params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ success: false, error: "Invalid job id" }, { status: 400 });
    }

    const db = await getDb();
    const doc = await db
      .collection<ExtensionQaJobDoc>(collections.extensionQaJobs)
      .findOne({ _id: new ObjectId(id) });

    if (!doc) {
      return NextResponse.json({ success: false, error: "Job not found" }, { status: 404 });
    }

    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    if (!isAdmin && doc.createdBy !== session.user.email) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    return NextResponse.json({
      success: true,
      job: serializeQaJob(doc),
    });
  } catch (error) {
    console.error("GET /api/extension/qa-jobs/[id] failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to fetch QA job",
      },
      { status: 500 }
    );
  }
}
