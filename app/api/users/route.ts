import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import bcrypt from "bcryptjs";
import { ObjectId } from "mongodb";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import {
  isKnownUserRole,
  normalizeUserRole,
  roleToIsAdmin,
} from "@/lib/roles";

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const db = await getDb();
    const me = await db.collection(collections.users).findOne({
      email: session.user.email.toLowerCase(),
    });
    const myRole = normalizeUserRole(me as { role?: unknown; isAdmin?: unknown } | null);
    if (!roleToIsAdmin(myRole)) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }
    const { searchParams } = new URL(request.url);
    const roleFilter = searchParams.get("role");

    const filter: Record<string, unknown> = {};
    if (searchParams.get("all") !== "1") {
      filter.banned = { $ne: true };
    }
    if (roleFilter === "caller" || roleFilter === "admin" || roleFilter === "bidder") {
      if (roleFilter === "admin") {
        filter.$or = [{ role: "admin" }, { role: { $exists: false }, isAdmin: true }];
      } else if (roleFilter === "bidder") {
        filter.role = "bidder";
      } else {
        filter.$or = [
          { role: "caller" },
          { role: { $exists: false }, isAdmin: { $ne: true } },
        ];
      }
    }

    const users = await db
      .collection(collections.users)
      .find(filter, { projection: { password: 0 } })
      .sort({ updatedAt: -1 })
      .toArray();

    return NextResponse.json(
      users.map((u) => {
        const role = normalizeUserRole(u as { role?: unknown; isAdmin?: unknown });
        const accessibleProfiles = Array.isArray(u.accessibleProfiles)
          ? (u.accessibleProfiles as { toString(): string }[]).map((id) => id.toString())
          : [];
        const accessibleTemplates = Array.isArray(u.accessibleTemplates)
          ? (u.accessibleTemplates as { toString(): string }[]).map((id) => id.toString())
          : [];
        return {
          ...u,
          _id: (u._id as { toString(): string }).toString(),
          username: typeof u.username === "string" ? u.username : "",
          role,
          isAdmin: roleToIsAdmin(role),
          accessibleProfiles,
          accessibleTemplates,
        };
      })
    );
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch users" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const db = await getDb();
    const me = await db.collection(collections.users).findOne({
      email: session.user.email.toLowerCase(),
    });
    const myRole = normalizeUserRole(me as { role?: unknown; isAdmin?: unknown } | null);
    if (!roleToIsAdmin(myRole)) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }

    const body = await request.json();
    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const role = isKnownUserRole(body.role) ? body.role : "caller";

    if (!email || !email.includes("@")) {
      return NextResponse.json({ error: "Valid email is required" }, { status: 400 });
    }
    if (password.length < 6) {
      return NextResponse.json(
        { error: "Password must be at least 6 characters" },
        { status: 400 }
      );
    }

    const existing = await db.collection(collections.users).findOne({ email });
    if (existing) {
      return NextResponse.json(
        { error: "A user with this email already exists" },
        { status: 400 }
      );
    }

    const profileIds: string[] = Array.isArray(body.accessibleProfiles)
      ? body.accessibleProfiles.filter(
          (x: unknown): x is string => typeof x === "string" && ObjectId.isValid(x)
        )
      : [];

    const now = new Date();
    const doc = {
      email,
      username,
      password: await bcrypt.hash(password, 10),
      role,
      isAdmin: roleToIsAdmin(role),
      banned: false,
      accessibleProfiles: profileIds.map((id) => new ObjectId(id)),
      accessibleTemplates: [] as ObjectId[],
      createdAt: now,
      updatedAt: now,
    };
    const result = await db.collection(collections.users).insertOne(doc);

    return NextResponse.json({
      ok: true,
      user: {
        _id: result.insertedId.toString(),
        email: doc.email,
        username: doc.username,
        banned: doc.banned,
        role: doc.role,
        isAdmin: doc.isAdmin,
        accessibleProfiles: profileIds,
        accessibleTemplates: [],
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
      },
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to create user" }, { status: 500 });
  }
}
