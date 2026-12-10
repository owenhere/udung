import { NextResponse } from "next/server";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { isBidderRole, isAdminRole } from "@/lib/roles";
import {
  accessibleProfileIdsForUser,
  isBidderFinalStatus,
  setBidderJobStatus,
} from "@/lib/bidder-jobs";

export async function PATCH(request: Request) {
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
    const status = body.status;
    const note = typeof body.note === "string" ? body.note : undefined;
    if (!profileId || !relativePath) {
      return NextResponse.json({ error: "profileId and relativePath are required" }, { status: 400 });
    }
    if (!isBidderFinalStatus(status)) {
      return NextResponse.json(
        { error: "Status must be applied, expired, not_exist, or other" },
        { status: 400 }
      );
    }
    const access = await accessibleProfileIdsForUser(auth.email);
    const job = await setBidderJobStatus({
      accessibleProfileIds: access.ids,
      userId: access.userId,
      isAdmin: access.isAdmin,
      profileId,
      relativePath,
      status,
      note,
    });
    return NextResponse.json({ ok: true, job });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to update status";
    const status = /not assigned|Invalid|not found|another bidder|Open the job|Capture the job/i.test(message) ? 400 : 500;
    console.error(e);
    return NextResponse.json({ error: message }, { status });
  }
}
