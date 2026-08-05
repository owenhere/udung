import { getServerSession } from "next-auth";
import type { NextRequest } from "next/server";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";

export type ExtensionAuthUser = {
  email: string;
  isAdmin: boolean;
};

/**
 * Prefer NextAuth session (extension / browser).
 * Fallback: local JobRight runner via X-Runner-Secret + X-Runner-User-Email.
 */
export async function authorizeExtensionOrRunner(
  request: Request | NextRequest
): Promise<ExtensionAuthUser | null> {
  const session = await getServerSession(authOptions);
  if (session?.user?.email) {
    return {
      email: session.user.email,
      isAdmin: (session.user as { isAdmin?: boolean }).isAdmin === true,
    };
  }

  const runnerSecret = process.env.JOBRIGHT_RUNNER_SECRET?.trim();
  if (!runnerSecret) return null;

  const headerSecret = request.headers.get("x-runner-secret")?.trim();
  if (!headerSecret || headerSecret !== runnerSecret) return null;

  const email = request.headers.get("x-runner-user-email")?.trim().toLowerCase();
  if (!email) return null;

  const db = await getDb();
  const user = await db.collection(collections.users).findOne({ email });
  if (!user || (user as { banned?: boolean }).banned) return null;

  return {
    email,
    isAdmin: (user as { isAdmin?: boolean }).isAdmin === true,
  };
}
