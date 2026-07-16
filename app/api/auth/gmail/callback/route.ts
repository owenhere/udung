import { NextResponse } from "next/server";
import {
  exchangeGmailOAuthCode,
  isGmailOAuthAppConfigured,
  verifyGmailOAuthState,
} from "@/lib/gmail-oauth";
import { setProfileGmailConnection } from "@/lib/profile-gmail";

export async function GET(request: Request) {
  const baseUrl = process.env.NEXTAUTH_URL?.trim() || "http://localhost:3000";
  const { searchParams } = new URL(request.url);
  console.info("GET /api/auth/gmail/callback", {
    hasCode: Boolean(searchParams.get("code")),
    hasState: Boolean(searchParams.get("state")),
    error: searchParams.get("error"),
  });
  const code = searchParams.get("code")?.trim();
  const state = searchParams.get("state")?.trim();
  const oauthError = searchParams.get("error")?.trim();

  const verified = state ? verifyGmailOAuthState(state) : null;
  const profileId = verified?.profileId;
  const redirectBase = profileId
    ? `${baseUrl.replace(/\/$/, "")}/admin/profile/${profileId}`
    : `${baseUrl.replace(/\/$/, "")}/admin/profile-management`;

  if (oauthError) {
    return NextResponse.redirect(
      `${redirectBase}?gmail=error&message=${encodeURIComponent(oauthError)}`
    );
  }

  if (!profileId || !code) {
    return NextResponse.redirect(
      `${redirectBase}?gmail=error&message=${encodeURIComponent("Invalid OAuth callback")}`
    );
  }

  if (!isGmailOAuthAppConfigured()) {
    return NextResponse.redirect(
      `${redirectBase}?gmail=error&message=${encodeURIComponent("Gmail OAuth not configured")}`
    );
  }

  try {
    const { refreshToken, email } = await exchangeGmailOAuthCode(code);
    await setProfileGmailConnection(profileId, { refreshToken, email });
    return NextResponse.redirect(
      `${redirectBase}?gmail=connected&email=${encodeURIComponent(email)}`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Gmail connect failed";
    console.error("GET /api/auth/gmail/callback failed:", {
      profileId,
      message,
      error,
    });
    return NextResponse.redirect(
      `${redirectBase}?gmail=error&message=${encodeURIComponent(message)}`
    );
  }
}
