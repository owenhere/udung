import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { fetchGreenhouseVerificationCode, isGmailConfigured, profileHasGmailConnection } from "@/lib/gmail";
import { userCanAccessProfile } from "@/lib/profile-access";
import { isGmailOAuthAppConfigured } from "@/lib/gmail-oauth";

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json()) as {
      email?: string;
      requestedAfter?: string;
      profileId?: string;
      companyName?: string;
    };
    const email = body.email?.trim();
    const requestedAfterRaw = body.requestedAfter?.trim();
    const profileId = body.profileId?.trim();
    const companyName = body.companyName?.trim();

    if (!email || !requestedAfterRaw) {
      return NextResponse.json(
        { success: false, error: "email and requestedAfter are required" },
        { status: 400 }
      );
    }

    if (profileId) {
      if (!(await userCanAccessProfile(session.user.email, profileId))) {
        return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
      }
      if (!(await profileHasGmailConnection(profileId))) {
        return NextResponse.json({
          success: false,
          error: `No Gmail connected for this profile. Open Profile settings and click Connect Gmail.`,
        });
      }
    } else if (!isGmailConfigured()) {
      return NextResponse.json({
        success: false,
        error:
          "Gmail is not configured. Connect Gmail on the profile or set GMAIL_OAUTH_* in .env.",
      });
    }

    const requestedAfter = new Date(requestedAfterRaw);
    if (Number.isNaN(requestedAfter.getTime())) {
      return NextResponse.json(
        { success: false, error: "requestedAfter must be a valid ISO timestamp" },
        { status: 400 }
      );
    }

    const code = await fetchGreenhouseVerificationCode({
      toEmail: email,
      requestedAfter,
      profileId: profileId || undefined,
      companyName: companyName || undefined,
    });
    return NextResponse.json({
      success: true,
      found: !!code,
      code: code ?? undefined,
      oauthConfigured: isGmailOAuthAppConfigured(),
    });
  } catch (error) {
    console.error("POST /api/extension/greenhouse-verification-code failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to fetch verification code",
      },
      { status: 500 }
    );
  }
}
