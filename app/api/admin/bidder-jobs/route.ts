import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";
import { deleteBidderReviewJob, listBidderReviewJobs } from "@/lib/bidder-jobs";

async function requireAdmin() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) return false;
  const db = await getDb();
  const me = await db.collection(collections.users).findOne({
    email: session.user.email.toLowerCase(),
  });
  const role = normalizeUserRole(me as { role?: unknown; isAdmin?: unknown } | null);
  return roleToIsAdmin(role);
}

export async function GET() {
  try {
    if (!(await requireAdmin())) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }
    const { jobs, bidders } = await listBidderReviewJobs();
    return NextResponse.json({ jobs, bidders });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to load bidder jobs" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    if (!(await requireAdmin())) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }
    const body = await request.json().catch(() => ({}));
    const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
    const relativePath = typeof body.relativePath === "string" ? body.relativePath.trim() : "";
    const applicationId = typeof body.applicationId === "string" ? body.applicationId.trim() : "";
    if (!applicationId && (!profileId || !relativePath)) {
      return NextResponse.json({ error: "applicationId or profileId and relativePath are required" }, { status: 400 });
    }
    await deleteBidderReviewJob({ profileId, relativePath, applicationId });
    return NextResponse.json({ ok: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to delete bid review";
    const status = /Invalid|not found/i.test(message) ? 400 : 500;
    console.error(e);
    return NextResponse.json({ error: message }, { status });
  }
}
