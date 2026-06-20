import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { promises as fs } from "fs";
import { resolveBidJobPdfPath } from "@/lib/bid-jobs";

export async function GET(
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
    const runFolder = searchParams.get("runFolder")?.trim();
    const company = searchParams.get("company")?.trim() ?? "";
    if (!runFolder || !filename.endsWith(".json")) {
      return NextResponse.json({ success: false, error: "Invalid parameters" }, { status: 400 });
    }

    const pdfPath = await resolveBidJobPdfPath(runFolder, filename, company);
    const buffer = await fs.readFile(pdfPath);
    const pdfName = pdfPath.split(/[/\\]/).pop() ?? filename.replace(/\.json$/i, ".pdf");

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${pdfName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("GET /api/extension/bid-jobs/[filename]/pdf failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "PDF not found",
      },
      { status: 404 }
    );
  }
}
