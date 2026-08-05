import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { authorizeExtensionOrRunner } from "@/lib/extension-auth";
import { getDb, collections } from "@/lib/db";

/** List admin prompts for the extension resume worker / dashboard. */
export async function GET(request: Request) {
  try {
    const auth = await authorizeExtensionOrRunner(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const db = await getDb();
    const prompts = await db
      .collection(collections.prompts)
      .find({})
      .sort({ default: -1, updatedAt: -1 })
      .toArray();

    return NextResponse.json(
      prompts.map((p) => ({
        _id: (p._id as ObjectId).toString(),
        name: String(p.name || ""),
        prompt: String(p.prompt || ""),
        default: !!p.default,
        updatedAt: p.updatedAt ?? null,
      }))
    );
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch prompts" }, { status: 500 });
  }
}
