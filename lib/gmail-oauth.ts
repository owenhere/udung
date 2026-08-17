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

function parseGrantedScopes(scope: unknown): string[] {
  if (!scope) return [];
  if (Array.isArray(scope)) {
    return scope.flatMap((entry) => String(entry).split(/\s+/).filter(Boolean));
  }
  return String(scope).split(/\s+/).filter(Boolean);
}

function scopesIncludeGmailReadonly(scopes: string[]): boolean {
  return scopes.some((scope) => scope.toLowerCase().includes("gmail.readonly"));
}

async function fetchGrantedScopesFromTokenInfo(accessToken: string): Promise<string[]> {
  const url = new URL("https://oauth2.googleapis.com/tokeninfo");
  url.searchParams.set("access_token", accessToken);
  const res = await fetch(url.toString());
  if (!res.ok) return [];
  const data = (await res.json()) as { scope?: string; error?: string };
  if (data.error || !data.scope) return [];
  return parseGrantedScopes(data.scope);
}

function gmailReadPermissionError(grantedScopes: string[]): Error {
  const granted =
    grantedScopes.length > 0
      ? `Google only granted: ${grantedScopes.join(", ")}. `
      : "";
  const missing = "Missing https://www.googleapis.com/auth/gmail.readonly (Read your email). ";
  return new Error(
    granted +
      missing +
      "In Google Cloud Console → OAuth consent screen → Data Access, add that scope and Save. " +
      "Enable Gmail API (APIs & Services → Library). " +
      "Revoke this app at Google Account → Security → Third-party access, then Connect again. " +
      "On Google's permission screen you must see and approve Read your email. " +
      "If the app is in Testing mode, add your Gmail under Audience → Test users."
  );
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
  // Do not use include_granted_scopes — a prior email-only grant would otherwise
  // succeed without gmail.readonly when that scope is missing from the consent screen.
  const authUrl = oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: false,
    scope: [
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      GMAIL_READONLY_SCOPE,
    ],
    state: signGmailOAuthState(profileId),
  });
  console.info("Gmail OAuth connect: requesting scopes", {
    profileId,
    scopes: [
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      GMAIL_READONLY_SCOPE,
    ],
    redirectUri: config.redirectUri,
  });
  return authUrl;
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
  const refreshToken = tokens.refresh_token?.trim();
  if (!refreshToken) {
    throw new Error(
      "Google did not return a refresh token. Revoke app access in Google Account settings and connect again."
    );
  }

  oauth2.setCredentials(tokens);

  let grantedScopes = parseGrantedScopes(tokens.scope);
  if (!scopesIncludeGmailReadonly(grantedScopes) && tokens.access_token) {
    const tokenInfoScopes = await fetchGrantedScopesFromTokenInfo(tokens.access_token);
    if (tokenInfoScopes.length > 0) {
      grantedScopes = tokenInfoScopes;
    }
  }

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
    console.error("Gmail OAuth connect: users.getProfile failed", {
      email,
      grantedScopes,
      tokenScopeField: tokens.scope ?? null,
      message,
    });
    if (
      /insufficient authentication scopes/i.test(message) ||
      /access not configured/i.test(message) ||
      !scopesIncludeGmailReadonly(grantedScopes)
    ) {
      throw gmailReadPermissionError(grantedScopes);
    }
    throw err;
  }

  if (!scopesIncludeGmailReadonly(grantedScopes)) {
    console.warn("Gmail OAuth connect: gmail.readonly missing from scope metadata but API check passed", {
      email,
      grantedScopes,
      tokenScopeField: tokens.scope ?? null,
    });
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
