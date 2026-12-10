import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { encode } from "next-auth/jwt";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";

const MAX_AGE = 30 * 24 * 60 * 60;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const identifier =
      typeof body.email === "string"
        ? body.email.trim()
        : typeof body.username === "string"
          ? body.username.trim()
          : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!identifier || !password) {
      return NextResponse.json({ error: "Email or username and password are required" }, { status: 400 });
    }

    const secret = process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET;
    if (!secret) {
      return NextResponse.json({ error: "Auth is not configured" }, { status: 500 });
    }

    const db = await getDb();
    const emailLower = identifier.toLowerCase();
    const user =
      (await db.collection(collections.users).findOne({ email: emailLower })) ||
      (await db.collection(collections.users).findOne({ username: identifier }));
    if (!user || !user.password) {
      return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
    }
    if ((user as { banned?: boolean }).banned) {
      return NextResponse.json({ error: "This account is banned" }, { status: 403 });
    }
    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
    }

    const role = normalizeUserRole(user as { role?: unknown; isAdmin?: unknown });
    const isAdmin = roleToIsAdmin(role);
    const token = await encode({
      token: {
        id: String(user._id),
        email: user.email,
        role,
        isAdmin,
        sub: String(user._id),
      },
      secret,
      maxAge: MAX_AGE,
    });

    const url = new URL(request.url);
    const secure =
      url.protocol === "https:" ||
      (process.env.NEXTAUTH_URL || "").startsWith("https://");
    const cookieName = secure
      ? "__Secure-next-auth.session-token"
      : "next-auth.session-token";

    const res = NextResponse.json({
      ok: true,
      cookieName,
      sessionToken: token,
      user: {
        id: String(user._id),
        email: user.email,
        username: typeof user.username === "string" ? user.username : "",
        role,
        isAdmin,
      },
    });
    res.cookies.set(cookieName, token, {
      httpOnly: true,
      sameSite: secure ? "none" : "lax",
      secure,
      path: "/",
      maxAge: MAX_AGE,
    });
    return res;
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Login failed" }, { status: 500 });
  }
}
