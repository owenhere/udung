import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const db = await getDb();
    const prompt = await db.collection(collections.prompts).findOne({ default: true });
    return NextResponse.json(prompt ?? null);
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch default prompt" }, { status: 500 });
  }
}
