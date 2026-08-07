import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import {
  buildFailedJobJsonRecord,
  ensureExtensionStorageDirExists,
  listTopLevelJsonFiles,
} from "@/lib/extension-job-json";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";

type MarkFailedBody = {
  storedAt?: string;
  filename?: string;
  filePath?: string;
  error?: string;
  phase?: "generate" | "update";
};

export async function POST(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json()) as MarkFailedBody;
    const storedAt = typeof body.storedAt === "string" ? body.storedAt.trim() : "";
    const filename = typeof body.filename === "string" ? body.filename.trim() : "";
    const filePathHint = typeof body.filePath === "string" ? body.filePath.trim() : "";
    const error = typeof body.error === "string" ? body.error.trim() : "Generate/update failed";
    const phase = body.phase === "update" ? "update" : "generate";

    if (!storedAt && !filename && !filePathHint) {
      return NextResponse.json(
        { success: false, error: "storedAt, filename, or filePath is required" },
        { status: 400 }
      );
    }

    const storageDir = await ensureExtensionStorageDirExists();
    const files = await listTopLevelJsonFiles(storageDir);
    const hintBase = filePathHint ? path.basename(filePathHint) : "";

    let targetPath = "";
    let targetData: Record<string, unknown> | null = null;

    for (const filePath of files) {
      const base = path.basename(filePath);
      if (filename && base !== filename) continue;
      if (hintBase && base !== hintBase && !filename) continue;

      try {
        const raw = await fs.readFile(filePath, "utf8");
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (storedAt) {
          const fileStoredAt =
            typeof parsed._storedAt === "string" ? parsed._storedAt.trim() : "";
          if (fileStoredAt !== storedAt) continue;
        }
        targetPath = filePath;
        targetData = parsed;
        break;
      } catch {
        // ignore malformed
      }
    }

    if (!targetPath || !targetData) {
      return NextResponse.json(
        { success: false, error: "Job JSON file not found" },
        { status: 404 }
      );
    }

    const updated = buildFailedJobJsonRecord(targetData, { error, phase });
    await fs.writeFile(targetPath, JSON.stringify(updated, null, 2), "utf8");

    return NextResponse.json({
      success: true,
      file: targetPath,
      filename: path.basename(targetPath),
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Mark failed failed",
      },
      { status: 500 }
    );
  }
}
