import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { userCanAccessProfile } from "@/lib/profile-access";
import { buildGmailOAuthUrl, isGmailOAuthAppConfigured } from "@/lib/gmail-oauth";
import { ObjectId } from "mongodb";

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
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid profile ID" }, { status: 400 });
    }
    if (!(await userCanAccessProfile(session.user.email, id))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (!isGmailOAuthAppConfigured()) {
      return NextResponse.json(
        {
          error:
            "Gmail OAuth is not configured on the server. Set GMAIL_OAUTH_CLIENT_ID and GMAIL_OAUTH_CLIENT_SECRET in .env.",
        },
        { status: 503 }
      );
    }
    const url = buildGmailOAuthUrl(id);
    return NextResponse.redirect(url);
  } catch (error) {
    console.error("GET /api/profiles/[id]/gmail/connect failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to start Gmail connect" },
      { status: 500 }
    );
  }
}
