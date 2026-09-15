import { NextResponse } from "next/server";
import path from "path";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { importOneJobJson } from "@/lib/import-one-job-json";
import { getExtensionStorageDir } from "@/lib/extension-job-json";
import type { JobBucket } from "@/lib/bid-jobs";

function parseForceBucket(raw: unknown): JobBucket | null {
  if (raw === "auto" || raw === "manually") return raw;
  return null;
}

function parseAutoPlatforms(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.map((x) => String(x)).filter(Boolean);
}

/** Import one job-json file → application + PDF; move out of pending queue. */
export async function POST(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json()) as {
      filePath?: string;
      filename?: string;
      forceBucket?: string;
      /** false = never send to auto (all manually). */
      routeToAuto?: boolean;
      autoPlatforms?: string[];
    };
    let filePath = typeof body.filePath === "string" ? body.filePath.trim() : "";
    if (!filePath && typeof body.filename === "string") {
      filePath = path.join(getExtensionStorageDir(), body.filename.trim());
    }
    if (!filePath) {
      return NextResponse.json(
        { success: false, error: "filePath or filename required" },
        { status: 400 }
      );
    }

    // Only allow importing from the extension storage dir (or absolute under cwd data/).
    const storageDir = path.resolve(getExtensionStorageDir());
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(storageDir) && !resolved.includes(`${path.sep}data${path.sep}`)) {
      return NextResponse.json(
        { success: false, error: "filePath must be under data/" },
        { status: 400 }
      );
    }

    const forceBucket =
      body.routeToAuto === false
        ? ("manually" as const)
        : parseForceBucket(body.forceBucket);
    const autoPlatforms = parseAutoPlatforms(body.autoPlatforms);

    const result = await importOneJobJson(resolved, {
      useQueueFolder: true,
      forceBucket,
      autoPlatforms,
    });
    if (!result.ok) {
      return NextResponse.json(
        { success: false, skipped: true, reason: result.reason, company: result.company },
        { status: 422 }
      );
    }
    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    console.error("import-one failed:", e);
    return NextResponse.json(
      { success: false, error: e instanceof Error ? e.message : "Import failed" },
      { status: 500 }
    );
  }
}
