import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { deleteBidJob, updateBidJobStatus } from "@/lib/bid-jobs";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { filename } = await params;
    const body = await request.json();
    const runFolder = typeof body.runFolder === "string" ? body.runFolder.trim() : "";
    const status = typeof body.status === "string" ? body.status.trim() : "";
    const error = typeof body.error === "string" ? body.error.trim() : undefined;

    const allowed = ["pending", "in_progress", "filled", "submitted", "skipped", "failed"];
    if (!runFolder || !allowed.includes(status)) {
      return NextResponse.json({ success: false, error: "Invalid parameters" }, { status: 400 });
    }

    await updateBidJobStatus(
      runFolder,
      filename,
      status as "pending" | "in_progress" | "filled" | "submitted" | "skipped" | "failed",
      error
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("POST /api/extension/bid-jobs/[filename] failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to update status",
      },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { filename } = await params;
    const { searchParams } = new URL(request.url);
    const runFolder = searchParams.get("runFolder")?.trim() ?? "";
    const pdfFilename = searchParams.get("pdfFilename")?.trim() || undefined;

    if (!runFolder || !filename) {
      return NextResponse.json({ success: false, error: "runFolder and filename are required" }, { status: 400 });
    }

    const result = await deleteBidJob(runFolder, filename, pdfFilename);

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error("DELETE /api/extension/bid-jobs/[filename] failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to delete job files",
      },
      { status: 500 }
    );
  }
}
