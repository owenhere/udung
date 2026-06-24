import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { userCanAccessProfile } from "@/lib/profile-access";
import {
  clearProfileGmailConnection,
  getProfileGmailStatus,
} from "@/lib/profile-gmail";
import {
  getGmailOAuthRedirectUri,
  isGmailOAuthAppConfigured,
} from "@/lib/gmail-oauth";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    if (!(await userCanAccessProfile(session.user.email, id))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const status = await getProfileGmailStatus(id);
    return NextResponse.json({
      success: true,
      oauthConfigured: isGmailOAuthAppConfigured(),
      redirectUri: getGmailOAuthRedirectUri(),
      ...status,
    });
  } catch (error) {
    console.error("GET /api/profiles/[id]/gmail failed:", error);
    return NextResponse.json({ error: "Failed to load Gmail status" }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    if (!(await userCanAccessProfile(session.user.email, id))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    await clearProfileGmailConnection(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/profiles/[id]/gmail failed:", error);
    return NextResponse.json({ error: "Failed to disconnect Gmail" }, { status: 500 });
  }
}
