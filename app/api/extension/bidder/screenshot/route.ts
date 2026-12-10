import { NextResponse } from "next/server";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { isBidderRole, isAdminRole } from "@/lib/roles";
import { accessibleProfileIdsForUser, saveBidderJobScreenshot } from "@/lib/bidder-jobs";

function decodeImage(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const base64 = trimmed.includes(",") ? trimmed.slice(trimmed.indexOf(",") + 1) : trimmed;
  try {
    return Buffer.from(base64, "base64");
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!isBidderRole(auth.role) && !isAdminRole(auth.role)) {
      return NextResponse.json({ error: "Bidder only" }, { status: 403 });
    }
    const body = await request.json().catch(() => ({}));
    const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
    const relativePath = typeof body.relativePath === "string" ? body.relativePath.trim() : "";
    const image = typeof body.image === "string" ? decodeImage(body.image) : null;
    if (!profileId || !relativePath) {
      return NextResponse.json({ error: "profileId and relativePath are required" }, { status: 400 });
    }
    if (!image || image.length < 32) {
      return NextResponse.json({ error: "Screenshot image is required" }, { status: 400 });
    }
    const access = await accessibleProfileIdsForUser(auth.email);
    await saveBidderJobScreenshot({
      accessibleProfileIds: access.ids,
      profileId,
      relativePath,
      isAdmin: access.isAdmin,
      image,
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to save screenshot";
    const status = /not assigned|Invalid|not found|empty|too large/i.test(message) ? 400 : 500;
    console.error(e);
    return NextResponse.json({ error: message }, { status });
  }
}
