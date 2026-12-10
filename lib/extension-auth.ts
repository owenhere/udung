import { getServerSession } from "next-auth";
import { decode, getToken } from "next-auth/jwt";
import type { NextRequest } from "next/server";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";
import type { UserRole } from "@/types";

export type ExtensionAuthUser = {
  email: string;
  role: UserRole;
  isAdmin: boolean;
  userId: string;
  username: string;
};

async function userFromEmail(email: string): Promise<ExtensionAuthUser | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  const db = await getDb();
  const user = await db.collection(collections.users).findOne({ email: normalized });
  if (!user || (user as { banned?: boolean }).banned) return null;
  const role = normalizeUserRole(user as { role?: unknown; isAdmin?: unknown });
  return {
    email: normalized,
    role,
    isAdmin: roleToIsAdmin(role),
    userId: String(user._id),
    username: typeof user.username === "string" ? user.username : "",
  };
}

/**
 * Prefer NextAuth session (browser or forwarded Cookie from JobRight runner).
 * Fallback: X-Runner-Secret + X-Runner-User-Email.
 */
export async function authorizeExtensionOrRunner(
  request: Request | NextRequest
): Promise<ExtensionAuthUser | null> {
  const session = await getServerSession(authOptions);
  if (session?.user?.email) {
    return userFromEmail(session.user.email);
  }

  const authHeader = request.headers.get("authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const secret = process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET;
    const raw = authHeader.slice(7).trim();
    if (secret && raw) {
      try {
        const token = await decode({ token: raw, secret });
        if (typeof token?.email === "string" && token.email.trim()) {
          return userFromEmail(token.email);
        }
      } catch (err) {
        console.warn("[auth] decode Bearer token failed:", err);
      }
    }
  }

  // Server-to-server calls (jobright-runner) forward the extension's session Cookie.
  const cookieHeader = request.headers.get("cookie") || "";
  if (cookieHeader) {
    const secret = process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET;
    if (secret) {
      try {
        const token = await getToken({
          req: { headers: { cookie: cookieHeader } } as never,
          secret,
        });
        if (typeof token?.email === "string" && token.email.trim()) {
          return userFromEmail(token.email);
        }
      } catch (err) {
        console.warn("[auth] getToken from Cookie failed:", err);
      }
    }
  }

  const runnerSecret = process.env.JOBRIGHT_RUNNER_SECRET?.trim();
  if (!runnerSecret) {
    console.warn(
      "[auth] JOBRIGHT_RUNNER_SECRET is not set in Next.js env — runner store calls will 401 without a session Cookie"
    );
    return null;
  }

  const headerSecret = request.headers.get("x-runner-secret")?.trim();
  if (!headerSecret || headerSecret !== runnerSecret) return null;

  const email = request.headers.get("x-runner-user-email")?.trim().toLowerCase();
  if (!email) return null;

  return userFromEmail(email);
}
