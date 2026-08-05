import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import {
  ensureExtensionStorageDirExists,
  needsUpdateForJD,
  listTopLevelJsonFiles,
} from "@/lib/extension-job-json";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";

type NextPayload = {
  success: boolean;
  remaining: number;
  data: Record<string, unknown> | null;
  error?: string;
};

export async function GET(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ success: false, remaining: 0, data: null, error: "Unauthorized" }, { status: 401 });
    }

    const storageDir = await ensureExtensionStorageDirExists();
    const requestUrl = new URL(request.url);
    const excludeStoredAtParam = requestUrl.searchParams.get("excludeStoredAt") || "";
    const excludedStoredAt = new Set(
      excludeStoredAtParam
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean)
    );
    const files = await listTopLevelJsonFiles(storageDir);

    const pending: Array<{ filePath: string; data: Record<string, unknown> }> = [];
    for (const filePath of files) {
      try {
        console.log("Checking file for update:", filePath);
        const raw = await fs.readFile(filePath, "utf8");
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const storedAt = typeof parsed._storedAt === "string" ? parsed._storedAt.trim() : "";
        if (storedAt && excludedStoredAt.has(storedAt)) {
          continue;
        }
        if (needsUpdateForJD(parsed)) {
          pending.push({ filePath, data: parsed });
        }
      } catch {
        // ignore malformed files
      }
    }

    const response: NextPayload & { file?: string | null; filename?: string | null } = {
      success: true,
      remaining: pending.length,
      data: pending[0]?.data ?? null,
      file: pending[0]?.filePath ?? null,
      filename: pending[0]?.filePath ? pending[0].filePath.split(/[/\\]/).pop() ?? null : null,
    };
    return NextResponse.json(response);
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        remaining: 0,
        data: null,
        error: error instanceof Error ? error.message : "Failed to load next json for update",
      },
      { status: 500 }
    );
  }
}
