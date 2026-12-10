import { NextResponse } from "next/server";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { isBidderRole, isAdminRole } from "@/lib/roles";
import {
  accessibleProfileIdsForUser,
  listBidderProfiles,
  listOpenedJobsForBidder,
} from "@/lib/bidder-jobs";

export async function GET(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!isBidderRole(auth.role) && !isAdminRole(auth.role)) {
      return NextResponse.json({ error: "Bidder only" }, { status: 403 });
    }
    const access = await accessibleProfileIdsForUser(auth.email);
    const profiles = await listBidderProfiles(access.ids);
    const opened = await listOpenedJobsForBidder(access.ids, access.userId);
    return NextResponse.json({
      ok: true,
      profiles,
      opened,
      unbidTotal: profiles.reduce((sum, p) => sum + p.unbidCount, 0),
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to load bidder overview" }, { status: 500 });
  }
}
