import { promises as fs } from "fs";
import path from "path";
import { google } from "googleapis";
import {
  createGmailClientWithRefreshToken,
  getGmailOAuthClientConfig,
  isGmailOAuthAppConfigured,
} from "@/lib/gmail-oauth";
import { clearProfileGmailConnection, getProfileGmailConnection } from "@/lib/profile-gmail";
import {
  greenhouseSubjectCompanyMatches,
  parseGreenhouseSecuritySubjectCompany,
} from "@/lib/greenhouse-verification-mail";

const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

function formatGmailApiError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const nested =
    error && typeof error === "object" && "response" in error
      ? String(
          (error as { response?: { data?: { error?: string; error_description?: string } } }).response
            ?.data?.error ?? ""
        )
      : "";
  const combined = `${message} ${nested}`;

  if (/insufficient authentication scopes/i.test(combined)) {
    return new Error(
      "Gmail is connected without read access. In Profile settings: Disconnect Gmail → revoke this app in Google Account → Security → Third-party access → Connect again and approve Read your email. Also add gmail.readonly on the Google Cloud OAuth consent screen (Data Access)."
    );
  }

  // Google refresh-token failures — UI can still show "connected" while the token is dead.
  if (/invalid_grant/i.test(combined)) {
    return new Error(
      "Gmail connection expired (invalid_grant). Google revoked or expired the refresh token " +
        "(common when the OAuth app is in Testing mode — tokens expire after ~7 days). " +
        "In Profile settings: Disconnect Gmail → Connect Gmail again and approve access. " +
        "Also confirm the connected Gmail is the same address used on the Greenhouse application."
    );
  }

  return error instanceof Error ? error : new Error(message);
}

async function loadServiceAccountFromFile(
  filePath: string
): Promise<{ client_email: string; private_key: string } | null> {
  try {
    const resolved = path.isAbsolute(filePath)
      ? filePath
      : path.join(process.cwd(), filePath);
    const raw = await fs.readFile(resolved, "utf8");
    const credentials = JSON.parse(raw) as {
      client_email?: string;
      private_key?: string;
    };
    if (credentials.client_email && credentials.private_key) {
      return {
        client_email: credentials.client_email,
        private_key: credentials.private_key.replace(/\\n/g, "\n"),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function decodeGmailBody(data: string): string {
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64").toString("utf8");
}

type GmailPayload = {
  body?: { data?: string | null };
  parts?: Array<{
    mimeType?: string | null;
    body?: { data?: string | null };
    parts?: GmailPayload[];
  }>;
  headers?: Array<{ name?: string | null; value?: string | null }>;
};

function collectMessageText(payload: GmailPayload | null | undefined): string {
  if (!payload) return "";
  let text = "";
  if (payload.body?.data) {
    text += decodeGmailBody(payload.body.data);
  }
  const parts = payload.parts ?? [];
  for (const part of parts) {
    const mime = part.mimeType ?? "";
    if (mime === "text/plain" && part.body?.data) {
      text += `\n${decodeGmailBody(part.body.data)}`;
    } else if (mime === "text/html" && part.body?.data) {
      const html = decodeGmailBody(part.body.data);
      text += `\n${html.replace(/<[^>]+>/g, " ")}`;
    }
    if (part.parts) {
      text += `\n${collectMessageText(part)}`;
    }
  }
  return text;
}

/** Parse Greenhouse 8-character security code from email body (e.g. vxglgeJu). */
export function parseGreenhouseVerificationCode(body: string): string | null {
  const normalized = body.replace(/\s+/g, " ").trim();
  const patterns = [
    /paste this code into the security code field[\s\S]*?\s([A-Za-z0-9]{8})\b/i,
    /security code field[\s\S]*?\s([A-Za-z0-9]{8})\b/i,
    /\b([A-Za-z0-9]{8})\b[\s\S]*?resubmit your application/i,
    /verification code[\s\S]*?\s([A-Za-z0-9]{8})\b/i,
  ];
  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    const code = match?.[1]?.trim();
    if (code && /^[A-Za-z0-9]{8}$/.test(code)) return code;
  }
  const lines = body.split(/\r?\n/).map((line) => line.trim());
  for (const line of lines) {
    if (/^[A-Za-z0-9]{8}$/.test(line)) return line;
  }
  return null;
}

async function getLegacyGmailClient() {
  const impersonate = process.env.GMAIL_IMPERSONATE_EMAIL?.trim();
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (impersonate && credentialsPath) {
    const credentials = await loadServiceAccountFromFile(credentialsPath);
    if (credentials) {
      const auth = new google.auth.JWT({
        email: credentials.client_email,
        key: credentials.private_key,
        scopes: [GMAIL_READONLY_SCOPE],
        subject: impersonate,
      });
      return google.gmail({ version: "v1", auth });
    }
  }

  const config = getGmailOAuthClientConfig();
  const refreshToken = process.env.GMAIL_OAUTH_REFRESH_TOKEN?.trim();
  if (config && refreshToken) {
    return createGmailClientWithRefreshToken(refreshToken);
  }

  return null;
}

async function getGmailClientForProfile(profileId?: string) {
  if (profileId) {
    const connection = await getProfileGmailConnection(profileId);
    if (connection?.refreshToken) {
      return createGmailClientWithRefreshToken(connection.refreshToken);
    }
  }
  return getLegacyGmailClient();
}

/** True when OAuth app credentials exist or a legacy global Gmail token is set. */
export function isGmailConfigured(): boolean {
  if (isGmailOAuthAppConfigured()) return true;
  if (process.env.GMAIL_OAUTH_REFRESH_TOKEN?.trim()) return true;
  if (
    process.env.GMAIL_IMPERSONATE_EMAIL?.trim() &&
    process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  ) {
    return true;
  }
  return false;
}

export async function profileHasGmailConnection(profileId: string): Promise<boolean> {
  const connection = await getProfileGmailConnection(profileId);
  return !!connection?.refreshToken;
}

export async function fetchGreenhouseVerificationCode(options: {
  toEmail: string;
  requestedAfter: Date;
  profileId?: string;
  companyName?: string;
}): Promise<string | null> {
  const toEmail = options.toEmail.trim().toLowerCase();
  if (!toEmail) return null;
  const expectedCompany = options.companyName?.trim() ?? "";

  const gmail = await getGmailClientForProfile(options.profileId);
  if (!gmail) {
    throw new Error(
      options.profileId
        ? "No Gmail connected for this profile. Connect Gmail in Profile settings."
        : "Gmail not configured on the server."
    );
  }

  const afterSec = Math.floor(options.requestedAfter.getTime() / 1000) - 5;
  const queries = [
    `from:(greenhouse.io OR mail.greenhouse.io) to:${toEmail} after:${afterSec}`,
    `from:greenhouse to:${toEmail} after:${afterSec}`,
    `subject:("Security code for your application" OR verification OR security OR code) to:${toEmail} after:${afterSec}`,
  ];

  const seenIds = new Set<string>();
  type Candidate = {
    internalDate: number;
    code: string;
    companyMatched: boolean;
  };
  const candidates: Candidate[] = [];
  try {
    for (const q of queries) {
      const list = await gmail.users.messages.list({
        userId: "me",
        q,
        maxResults: 10,
      });
      for (const item of list.data.messages ?? []) {
        if (!item.id || seenIds.has(item.id)) continue;
        seenIds.add(item.id);

        const full = await gmail.users.messages.get({
          userId: "me",
          id: item.id,
          format: "full",
        });
        const internalDate = Number(full.data.internalDate ?? 0);
        if (internalDate && internalDate < options.requestedAfter.getTime() - 10_000) {
          continue;
        }

        const headers = full.data.payload?.headers ?? [];
        const fromHeader = headers.find((h) => h.name?.toLowerCase() === "from")?.value ?? "";
        const subjectHeader = headers.find((h) => h.name?.toLowerCase() === "subject")?.value ?? "";
        const body = collectMessageText(full.data.payload);
        if (!/greenhouse/i.test(fromHeader) && !/greenhouse/i.test(body.slice(0, 500))) {
          continue;
        }

        const code = parseGreenhouseVerificationCode(body);
        if (!code) continue;

        let companyMatched = true;
        if (expectedCompany) {
          const subjectCompany = parseGreenhouseSecuritySubjectCompany(subjectHeader);
          companyMatched = !!(
            subjectCompany &&
            greenhouseSubjectCompanyMatches(subjectCompany, expectedCompany)
          );
        }

        candidates.push({
          internalDate: internalDate || 0,
          code,
          companyMatched,
        });
      }
    }
  } catch (error) {
    const formatted = formatGmailApiError(error);
    // Stale refresh tokens still look "connected" in Profile until cleared.
    if (options.profileId && /invalid_grant|Gmail connection expired/i.test(formatted.message)) {
      try {
        await clearProfileGmailConnection(options.profileId);
      } catch (clearErr) {
        console.warn("Failed to clear stale Gmail connection after invalid_grant", clearErr);
      }
    }
    throw formatted;
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.internalDate - a.internalDate);

  // Prefer company-matched codes; fall back to newest Greenhouse code for this inbox
  // so a slightly mismatched company name does not drop a valid security code.
  const matched = candidates.find((c) => c.companyMatched);
  return (matched ?? candidates[0])!.code;
}
