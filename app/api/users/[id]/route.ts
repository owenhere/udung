import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import bcrypt from "bcryptjs";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { isKnownUserRole, normalizeUserRole, roleToIsAdmin } from "@/lib/roles";

async function requireAdmin() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const db = await getDb();
  const me = await db.collection(collections.users).findOne({
    email: session.user.email.toLowerCase(),
  });
  const role = normalizeUserRole(me as { role?: unknown; isAdmin?: unknown } | null);
  if (!roleToIsAdmin(role)) {
    return { error: NextResponse.json({ error: "Admin only" }, { status: 403 }) };
  }
  return { db };
}

async function hashedPasswordFromBody(password: unknown) {
  if (typeof password !== "string" || !password.length) return null;
  if (password.length < 6) {
    return {
      error: NextResponse.json(
        { error: "Password must be at least 6 characters" },
        { status: 400 }
      ),
    };
  }
  return { hash: await bcrypt.hash(password, 10) };
}

function serializeUser(user: Record<string, unknown> & { _id: ObjectId }) {
  const role = normalizeUserRole(user as { role?: unknown; isAdmin?: unknown });
  const accessibleProfiles = Array.isArray(user.accessibleProfiles)
    ? (user.accessibleProfiles as { toString(): string }[]).map((id) => id.toString())
    : [];
  const accessibleTemplates = Array.isArray(user.accessibleTemplates)
    ? (user.accessibleTemplates as { toString(): string }[]).map((id) => id.toString())
    : [];
  return {
    _id: user._id.toString(),
    email: user.email,
    username: typeof user.username === "string" ? user.username : "",
    banned: !!user.banned,
    role,
    isAdmin: roleToIsAdmin(role),
    accessibleProfiles,
    accessibleTemplates,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAdmin();
    if (!("db" in ctx) || !ctx.db) return ctx.error;
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const user = await ctx.db.collection(collections.users).findOne(
      { _id: new ObjectId(id) },
      { projection: { password: 0 } }
    );
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    return NextResponse.json(
      serializeUser(user as Record<string, unknown> & { _id: ObjectId })
    );
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch user" }, { status: 500 });
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAdmin();
    if (!("db" in ctx) || !ctx.db) return ctx.error;
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const body = await request.json();
    const db = ctx.db;
    const now = new Date();
    const update: Record<string, unknown> = { updatedAt: now };

    if (typeof body.banned === "boolean") update.banned = body.banned;

    if (isKnownUserRole(body.role)) {
      update.role = body.role;
      update.isAdmin = roleToIsAdmin(body.role);
    } else if (typeof body.isAdmin === "boolean") {
      update.role = body.isAdmin ? "admin" : "caller";
      update.isAdmin = body.isAdmin;
    }

    if (typeof body.username === "string") {
      update.username = body.username.trim();
    }

    if (typeof body.email === "string") {
      const email = body.email.trim().toLowerCase();
      if (!email || !email.includes("@")) {
        return NextResponse.json({ error: "Invalid email" }, { status: 400 });
      }
      const clash = await db.collection(collections.users).findOne({
        email,
        _id: { $ne: new ObjectId(id) },
      });
      if (clash) {
        return NextResponse.json(
          { error: "Another user already uses this email" },
          { status: 400 }
        );
      }
      update.email = email;
    }

    const pw = await hashedPasswordFromBody(body.password);
    if (pw && "error" in pw) return pw.error;
    if (pw?.hash) update.password = pw.hash;

    if (Array.isArray(body.accessibleProfiles)) {
      const ids = body.accessibleProfiles.filter(
        (x: unknown): x is string => typeof x === "string" && ObjectId.isValid(x)
      );
      update.accessibleProfiles = ids.map((x: string) => new ObjectId(x));
    }
    if (Array.isArray(body.accessibleTemplates)) {
      const ids = body.accessibleTemplates.filter(
        (x: unknown): x is string => typeof x === "string" && ObjectId.isValid(x)
      );
      update.accessibleTemplates = ids.map((x: string) => new ObjectId(x));
    }

    const result = await db.collection(collections.users).updateOne(
      { _id: new ObjectId(id) },
      { $set: update }
    );
    if (result.matchedCount === 0) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const updated = await db.collection(collections.users).findOne(
      { _id: new ObjectId(id) },
      { projection: { password: 0 } }
    );
    return NextResponse.json({
      ok: true,
      user: updated
        ? serializeUser(updated as Record<string, unknown> & { _id: ObjectId })
        : null,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to update user" }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireAdmin();
    if (!("db" in ctx) || !ctx.db) return ctx.error;
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }
    const body = await request.json();
    const pw = await hashedPasswordFromBody(body.password);
    if (!pw) {
      return NextResponse.json({ error: "Password is required" }, { status: 400 });
    }
    if ("error" in pw) return pw.error;

    const result = await ctx.db.collection(collections.users).updateOne(
      { _id: new ObjectId(id) },
      { $set: { password: pw.hash, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to update password" }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    const ctx = await requireAdmin();
    if (!("db" in ctx) || !ctx.db) return ctx.error;
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
    }

    const existing = await ctx.db.collection(collections.users).findOne({
      _id: new ObjectId(id),
    });
    if (!existing) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const myEmail = session?.user?.email?.toLowerCase() ?? "";
    const targetEmail =
      typeof existing.email === "string" ? existing.email.toLowerCase() : "";
    if (myEmail && targetEmail && myEmail === targetEmail) {
      return NextResponse.json(
        { error: "You cannot delete your own account" },
        { status: 400 }
      );
    }

    const result = await ctx.db.collection(collections.users).deleteOne({
      _id: new ObjectId(id),
    });
    if (result.deletedCount === 0) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to delete user" }, { status: 500 });
  }
}
