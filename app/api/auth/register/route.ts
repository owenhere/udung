import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { email, password, username } = body;
    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password required" },
        { status: 400 }
      );
    }
    const db = await getDb();
    const existing = await db.collection(collections.users).findOne({
      email: email.toLowerCase(),
    });
    if (existing) {
      return NextResponse.json(
        { error: "User already exists with this email" },
        { status: 400 }
      );
    }
    const hashed = await bcrypt.hash(password, 10);
    const now = new Date();
    const doc = {
      email: email.toLowerCase(),
      username: typeof username === "string" ? username.trim() : "",
      password: hashed,
      accessibleProfiles: [] as ObjectId[],
      accessibleTemplates: [] as ObjectId[],
      banned: true,
      role: "caller" as const,
      isAdmin: false,
      createdAt: now,
      updatedAt: now,
    };
    const result = await db.collection(collections.users).insertOne(doc);
    return NextResponse.json({
      id: result.insertedId.toString(),
      email: doc.email,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Registration failed" }, { status: 500 });
  }
}
