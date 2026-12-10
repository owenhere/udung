import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";
import {
  deleteBidderReviewJob,
  listBidderReviewJobs,
  markBidderReviewJobsPaid,
  markBidderReviewPaidByFilter,
} from "@/lib/bidder-jobs";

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

export async function GET(request: Request) {
  try {
    if (!(await requireAdmin())) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }
    const { searchParams } = new URL(request.url);
    const page = Number(searchParams.get("page") || "1");
    const profile = searchParams.get("profile")?.trim() || "all";
    const bidder = searchParams.get("bidder")?.trim() || "all";
    const status = searchParams.get("status")?.trim() || "all";
    const result = await listBidderReviewJobs({ page, profile, bidder, status });
    return NextResponse.json(result);
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to load bidder jobs" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    if (!(await requireAdmin())) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }
    const body = await request.json().catch(() => ({}));
    const bidderId = typeof body.bidderId === "string" ? body.bidderId.trim() : "";
    if (bidderId) {
      const updated = await markBidderReviewPaidByFilter({
        bidderId,
        profile: typeof body.profile === "string" ? body.profile : "all",
        status: typeof body.status === "string" ? body.status : "all",
      });
      return NextResponse.json({ ok: true, updated });
    }
    const applicationIds = Array.isArray(body.applicationIds)
      ? body.applicationIds.filter((id: unknown): id is string => typeof id === "string" && Boolean(id.trim()))
      : [];
    if (!applicationIds.length) {
      return NextResponse.json({ error: "applicationIds are required" }, { status: 400 });
    }
    const updated = await markBidderReviewJobsPaid(applicationIds);
    return NextResponse.json({ ok: true, updated });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to mark bids paid" }, { status: 500 });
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
