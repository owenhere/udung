import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";
import { readBidderJobScreenshot } from "@/lib/bidder-jobs";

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
    const profileId = searchParams.get("profileId")?.trim() ?? "";
    const relativePath = searchParams.get("relativePath")?.trim() ?? "";
    const applicationId = searchParams.get("applicationId")?.trim() ?? "";
    if (!applicationId && (!profileId || !relativePath)) {
      return NextResponse.json({ error: "applicationId or profileId and relativePath are required" }, { status: 400 });
    }
    const shot = await readBidderJobScreenshot({ profileId, relativePath, applicationId });
    if (!shot) {
      return NextResponse.json({ error: "Screenshot not found" }, { status: 404 });
    }
    return new NextResponse(new Uint8Array(shot.buffer), {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to load screenshot" }, { status: 500 });
  }
}
