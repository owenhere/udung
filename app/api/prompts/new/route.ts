import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    if (!isAdmin) return NextResponse.json({ error: "Admin only" }, { status: 403 });
    const body = await request.json();
    const now = new Date();
    const doc = {
      name: body.name ?? "New Prompt",
      prompt: body.prompt ?? "",
      default: !!body.default,
      createdAt: now,
      updatedAt: now,
    };
    const db = await getDb();
    if (doc.default) {
      await db.collection(collections.prompts).updateMany({}, { $set: { default: false } });
    }
    const result = await db.collection(collections.prompts).insertOne(doc);
    return NextResponse.json({ id: result.insertedId.toString() });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to create prompt" }, { status: 500 });
  }
}
