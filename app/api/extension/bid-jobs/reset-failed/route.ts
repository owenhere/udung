import { NextResponse } from "next/server";
import { listFailedBidJobs, resetFailedBidJobs } from "@/lib/bid-jobs";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";

function runFolderFromRequest(request: Request, body?: Record<string, unknown>): string | null {
  const { searchParams } = new URL(request.url);
  const fromQuery = searchParams.get("runFolder")?.trim();
  if (fromQuery) return fromQuery;
  const fromBody = typeof body?.runFolder === "string" ? body.runFolder.trim() : "";
  return fromBody || null;
}

export async function GET(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ success: false, error: "Unauthorized", count: 0 }, { status: 401 });
    }

    const runFolder = runFolderFromRequest(request);
    const { jobs, runFolders } = await listFailedBidJobs({ runFolder });
    const samples = jobs.slice(0, 8).map((job) => {
      const err = job.error ? ` — ${job.error.slice(0, 80)}` : "";
      return `${job.company} [${job.runFolder}]${err}`;
    });

    return NextResponse.json({
      success: true,
      count: jobs.length,
      runFolder,
      runFolders,
      samples,
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        count: 0,
        error: error instanceof Error ? error.message : "Failed to count failed apply jobs",
      },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    let body: Record<string, unknown> = {};
    try {
      const parsed = await request.json();
      if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
    } catch {
      // empty body is fine
    }

    const runFolder = runFolderFromRequest(request, body);
    const result = await resetFailedBidJobs({ runFolder });

    return NextResponse.json({
      success: true,
      resetCount: result.resetCount,
      files: result.files,
      runFolder,
      runFolders: result.runFolders,
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Reset failed",
      },
      { status: 500 }
    );
  }
}
