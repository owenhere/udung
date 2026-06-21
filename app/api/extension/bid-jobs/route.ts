import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  getLatestRunFolder,
  listRunFolders,
  loadBidJobs,
  resolveRunFolder,
} from "@/lib/bid-jobs";

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const runFolderParam = searchParams.get("runFolder");
    const limit = Number.parseInt(searchParams.get("limit") ?? "5", 10) || 5;
    const skipSubmitted = searchParams.get("skipSubmitted") !== "false";
    const listFolders = searchParams.get("listFolders") === "true";

    if (listFolders) {
      const folders = await listRunFolders();
      const latest = await getLatestRunFolder();
      return NextResponse.json({ success: true, folders, latest });
    }

    const requestedRunFolder = runFolderParam?.trim() || null;
    const runFolder = await resolveRunFolder(requestedRunFolder);
    if (!runFolder) {
      return NextResponse.json({
        success: true,
        runFolder: null,
        jobs: [],
        remaining: 0,
        folders: await listRunFolders(),
      });
    }

    const jobs = await loadBidJobs({ runFolder, limit, skipSubmitted });
    const allPending = await loadBidJobs({ runFolder, limit: 100, skipSubmitted: true });
    const runFolderFallback =
      requestedRunFolder !== null && requestedRunFolder !== runFolder;

    return NextResponse.json({
      success: true,
      runFolder,
      runFolderFallback,
      requestedRunFolder,
      folders: await listRunFolders(),
      jobs,
      remaining: allPending.length,
    });
  } catch (error) {
    console.error("GET /api/extension/bid-jobs failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to load bid jobs",
      },
      { status: 500 }
    );
  }
}
