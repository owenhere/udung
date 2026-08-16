import { NextResponse } from "next/server";
import {
  getLatestRunFolder,
  listFailedBidJobs,
  listRunFolders,
  loadBidJobs,
  resolveRunFolder,
} from "@/lib/bid-jobs";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";

export async function GET(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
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
        failedCount: 0,
        failedSamples: [],
        folders: await listRunFolders(),
      });
    }

    const jobs = await loadBidJobs({ runFolder, limit, skipSubmitted });
    const allPending = await loadBidJobs({ runFolder, limit: 100, skipSubmitted: true });
    const failed = await listFailedBidJobs({ runFolder });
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
      failedCount: failed.jobs.length,
      failedSamples: failed.jobs.slice(0, 8).map((job) => {
        const err = job.error ? ` — ${job.error.slice(0, 80)}` : "";
        return `${job.company} [${job.runFolder}]${err}`;
      }),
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
