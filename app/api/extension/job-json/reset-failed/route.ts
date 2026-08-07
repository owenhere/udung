import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import {
  buildResetJobJsonRecord,
  ensureExtensionStorageDirExists,
  isFailedOrStuckJobJson,
  listTopLevelJsonFiles,
} from "@/lib/extension-job-json";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";

export async function GET(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ success: false, error: "Unauthorized", count: 0 }, { status: 401 });
    }

    const storageDir = await ensureExtensionStorageDirExists();
    const files = await listTopLevelJsonFiles(storageDir);
    let count = 0;
    const byStatus: Record<string, number> = {
      pending_generation: 0,
      failed: 0,
      generated: 0,
      other: 0,
    };
    const samples: string[] = [];

    for (const filePath of files) {
      try {
        const raw = await fs.readFile(filePath, "utf8");
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!isFailedOrStuckJobJson(parsed)) continue;
        count += 1;
        const status =
          typeof parsed._profileStatus === "string" && parsed._profileStatus.trim()
            ? parsed._profileStatus.trim()
            : "pending_generation";
        if (status in byStatus) byStatus[status] = (byStatus[status] || 0) + 1;
        else byStatus.other = (byStatus.other || 0) + 1;
        if (samples.length < 8) {
          const company =
            typeof parsed.company === "string" ? parsed.company.trim() : path.basename(filePath);
          samples.push(`${company} [${status}]`);
        }
      } catch {
        // ignore
      }
    }

    return NextResponse.json({ success: true, count, byStatus, samples, storageDir });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        count: 0,
        error: error instanceof Error ? error.message : "Failed to count resettable jobs",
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

    const storageDir = await ensureExtensionStorageDirExists();
    const files = await listTopLevelJsonFiles(storageDir);

    let resetCount = 0;
    const resetFiles: string[] = [];

    for (const filePath of files) {
      try {
        const raw = await fs.readFile(filePath, "utf8");
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!isFailedOrStuckJobJson(parsed)) continue;

        const reset = buildResetJobJsonRecord(parsed);
        await fs.writeFile(filePath, JSON.stringify(reset, null, 2), "utf8");
        resetCount += 1;
        resetFiles.push(path.basename(filePath));
      } catch {
        // ignore malformed / write errors for individual files
      }
    }

    return NextResponse.json({
      success: true,
      resetCount,
      files: resetFiles,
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
