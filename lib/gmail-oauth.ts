import { createHmac, timingSafeEqual } from "crypto";
import { google } from "googleapis";

export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

export function getGmailOAuthClientConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} | null {
  const clientId = process.env.GMAIL_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.GMAIL_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;

  const baseUrl = process.env.NEXTAUTH_URL?.trim() || "http://localhost:3000";
  const redirectUri =
    process.env.GMAIL_OAUTH_REDIRECT_URI?.trim() ||
    `${baseUrl.replace(/\/$/, "")}/api/auth/gmail/callback`;

  return { clientId, clientSecret, redirectUri };
}

export function isGmailOAuthAppConfigured(): boolean {
  return getGmailOAuthClientConfig() !== null;
}

export function getGmailOAuthRedirectUri(): string | null {
  return getGmailOAuthClientConfig()?.redirectUri ?? null;
}

function oauthStateSecret(): string {
  return (
    process.env.NEXTAUTH_SECRET?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    "gmail-oauth-state"
  );
}

export function signGmailOAuthState(profileId: string): string {
  const payload = Buffer.from(JSON.stringify({ profileId, ts: Date.now() })).toString(
    "base64url"
  );
  const sig = createHmac("sha256", oauthStateSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyGmailOAuthState(state: string): { profileId: string } | null {
  const [payload, sig] = state.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", oauthStateSecret()).update(payload).digest("base64url");
  try {
    if (expected.length !== sig.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) {
      return null;
    }
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      profileId?: string;
      ts?: number;
    };
    if (!parsed.profileId || typeof parsed.profileId !== "string") return null;
    if (!parsed.ts || Date.now() - parsed.ts > 15 * 60 * 1000) return null;
    return { profileId: parsed.profileId };
  } catch {
    return null;
  }
}

export function buildGmailOAuthUrl(profileId: string): string {
  const config = getGmailOAuthClientConfig();
  if (!config) {
    throw new Error("Gmail OAuth is not configured (GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET)");
  }
  const oauth2 = new google.auth.OAuth2(
    config.clientId,
    config.clientSecret,
    config.redirectUri
  );
  return oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: [
      "openid",
      "email",
      GMAIL_READONLY_SCOPE,
    ],
    state: signGmailOAuthState(profileId),
  });
}

export async function exchangeGmailOAuthCode(code: string): Promise<{
  refreshToken: string;
  email: string;
}> {
  const config = getGmailOAuthClientConfig();
  if (!config) {
    throw new Error("Gmail OAuth is not configured");
  }
  const oauth2 = new google.auth.OAuth2(
    config.clientId,
    config.clientSecret,
    config.redirectUri
  );
  const { tokens } = await oauth2.getToken(code);
  const grantedScope = (tokens.scope ?? "").toLowerCase();
  if (!grantedScope.includes("gmail.readonly")) {
    throw new Error(
      "Gmail read permission was not granted. Disconnect the app in Google Account → Security → Third-party access, then Connect Gmail again and approve Read your email."
    );
  }
  const refreshToken = tokens.refresh_token?.trim();
  if (!refreshToken) {
    throw new Error(
      "Google did not return a refresh token. Revoke app access in Google Account settings and connect again."
    );
  }

  oauth2.setCredentials(tokens);
  const oauth2Api = google.oauth2({ version: "v2", auth: oauth2 });
  const userInfo = await oauth2Api.userinfo.get();
  const email = userInfo.data.email?.trim().toLowerCase();
  if (!email) {
    throw new Error("Could not read Gmail account email from Google");
  }

  const gmail = google.gmail({ version: "v1", auth: oauth2 });
  try {
    await gmail.users.getProfile({ userId: "me" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/insufficient authentication scopes/i.test(message)) {
      throw new Error(
        "Gmail read access is not active for this account. Add gmail.readonly on the Google Cloud OAuth consent screen, revoke this app under Google Account → Security, then Connect Gmail again."
      );
    }
    throw err;
  }

  return { refreshToken, email };
}

export function createGmailClientWithRefreshToken(refreshToken: string) {
  const config = getGmailOAuthClientConfig();
  if (!config) {
    throw new Error("Gmail OAuth is not configured");
  }
  const oauth2 = new google.auth.OAuth2(
    config.clientId,
    config.clientSecret,
    config.redirectUri
  );
  oauth2.setCredentials({ refresh_token: refreshToken });
  return google.gmail({ version: "v1", auth: oauth2 });
}
