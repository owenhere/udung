import { NextResponse } from "next/server";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { isBidderRole, isAdminRole } from "@/lib/roles";
import { accessibleProfileIdsForUser, openBidderBatch } from "@/lib/bidder-jobs";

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
    if (!profileId) {
      return NextResponse.json({ error: "profileId is required" }, { status: 400 });
    }
    const access = await accessibleProfileIdsForUser(auth.email);
    const result = await openBidderBatch({
      accessibleProfileIds: access.ids,
      userId: access.userId,
      profileId,
      limit: 5,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to open jobs";
    const status = /not assigned|Invalid|not found/i.test(message) ? 400 : 500;
    console.error(e);
    return NextResponse.json({ error: message }, { status });
  }
}
