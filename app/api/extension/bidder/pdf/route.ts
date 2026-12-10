import { NextResponse } from "next/server";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { isBidderRole, isAdminRole } from "@/lib/roles";
import { accessibleProfileIdsForUser, readBidderJobPdf } from "@/lib/bidder-jobs";

export async function GET(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!isBidderRole(auth.role) && !isAdminRole(auth.role)) {
      return NextResponse.json({ error: "Bidder only" }, { status: 403 });
    }
    const { searchParams } = new URL(request.url);
    const profileId = searchParams.get("profileId")?.trim() ?? "";
    const relativePath = searchParams.get("relativePath")?.trim() ?? "";
    if (!profileId || !relativePath) {
      return NextResponse.json({ error: "profileId and relativePath are required" }, { status: 400 });
    }
    const access = await accessibleProfileIdsForUser(auth.email);
    const pdf = await readBidderJobPdf({
      accessibleProfileIds: access.ids,
      profileId,
      relativePath,
      isAdmin: access.isAdmin,
    });
    if (!pdf) {
      return NextResponse.json({ error: "PDF not found" }, { status: 404 });
    }
    return new NextResponse(new Uint8Array(pdf.buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${pdf.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to load PDF" }, { status: 500 });
  }
}
