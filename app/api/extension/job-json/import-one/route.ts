import { NextResponse } from "next/server";
import path from "path";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { importOneJobJson } from "@/lib/import-one-job-json";
import { getExtensionStorageDir } from "@/lib/extension-job-json";

/** Import one job-json file → application + PDF under data/manually; move out of pending queue. */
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

    // Always build PDF/JSON under data/manually (no auto/manually split).
    const result = await importOneJobJson(resolved, {
      useQueueFolder: true,
      forceBucket: "manually",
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
