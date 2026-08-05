import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { DEFAULT_PROFILE_ROLES } from "@/lib/job-role";

/** Ensure default role docs exist; return sorted list. */
export async function ensureAndListProfileRoles(): Promise<
  { name: string; sortOrder: number }[]
> {
  const db = await getDb();
  const col = db.collection(collections.profileRoles);
  const existing = await col.find({}).toArray();
  const existingNames = new Set(
    existing.map((d) => String((d as { name?: string }).name || ""))
  );

  const now = new Date();
  const missing = DEFAULT_PROFILE_ROLES.filter((name) => !existingNames.has(name));
  if (missing.length > 0) {
    await col.insertMany(
      missing.map((name, i) => ({
        name,
        sortOrder: DEFAULT_PROFILE_ROLES.indexOf(name),
        createdAt: now,
      }))
    );
  }

  const docs = await col.find({}).sort({ sortOrder: 1, name: 1 }).toArray();
  if (docs.length === 0) {
    return DEFAULT_PROFILE_ROLES.map((name, sortOrder) => ({ name, sortOrder }));
  }
  return docs.map((d, i) => {
    const row = d as { name?: string; sortOrder?: number };
    return {
      name: String(row.name || ""),
      sortOrder: typeof row.sortOrder === "number" ? row.sortOrder : i,
    };
  });
}

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const roles = await ensureAndListProfileRoles();
    return NextResponse.json({ roles });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      {
        roles: DEFAULT_PROFILE_ROLES.map((name, sortOrder) => ({ name, sortOrder })),
      },
      { status: 200 }
    );
  }
}
