import { NextResponse } from "next/server";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { isBidderRole, isAdminRole } from "@/lib/roles";
import { accessibleProfileIdsForUser, resetOpenedJobsForBidder } from "@/lib/bidder-jobs";

export async function POST(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!isBidderRole(auth.role) && !isAdminRole(auth.role)) {
      return NextResponse.json({ error: "Bidder only" }, { status: 403 });
    }
    const access = await accessibleProfileIdsForUser(auth.email);
    const reset = await resetOpenedJobsForBidder({
      accessibleProfileIds: access.ids,
      userId: access.userId,
    });
    return NextResponse.json({ ok: true, reset });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to reset opened jobs" }, { status: 500 });
  }
}
