import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";
import { isValidTimezone } from "@/lib/timezones";
import type { UnavailableBlockDoc } from "@/types";

async function requireSessionUser() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) return null;
  const db = await getDb();
  const user = await db.collection(collections.users).findOne({
    email: session.user.email.toLowerCase(),
  });
  if (!user) return null;
  const role = normalizeUserRole(user as { role?: unknown; isAdmin?: unknown });
  return {
    db,
    userId: user._id as ObjectId,
    isAdmin: roleToIsAdmin(role),
  };
}

function serialize(
  doc: {
    _id: ObjectId;
    userId: ObjectId;
    startsAt: Date;
    endsAt: Date;
    timezone?: string;
    absoluteTimes?: boolean;
  },
  userName?: string | null
) {
  return {
    _id: doc._id.toString(),
    userId: doc.userId.toString(),
    startsAt: doc.startsAt,
    endsAt: doc.endsAt,
    timezone: doc.timezone || "UTC",
    absoluteTimes: doc.absoluteTimes !== false,
    userName: userName ?? null,
  };
}

export async function GET(request: Request) {
  try {
    const ctx = await requireSessionUser();
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(request.url);
    const from = searchParams.get("from");
    const to = searchParams.get("to");
    const userIdsParam = searchParams.get("userIds");

    const filter: Record<string, unknown> = {};
    if (!ctx.isAdmin) {
      filter.userId = ctx.userId;
    } else if (userIdsParam?.trim()) {
      const ids = userIdsParam
        .split(",")
        .map((s) => s.trim())
        .filter((id) => ObjectId.isValid(id))
        .map((id) => new ObjectId(id));
      if (ids.length) filter.userId = { $in: ids };
    }

    // Overlap with [from, to]: endsAt > from AND startsAt < to
    const overlap: Record<string, unknown>[] = [];
    if (from) overlap.push({ endsAt: { $gt: new Date(from) } });
    if (to) overlap.push({ startsAt: { $lt: new Date(to) } });
    if (overlap.length) filter.$and = overlap;

    const docs = await ctx.db
      .collection<UnavailableBlockDoc>(collections.unavailableBlocks)
      .find(filter)
      .sort({ startsAt: 1 })
      .toArray();

    const userIds = [
      ...new Set(
        docs
          .map((d) => d.userId)
          .filter((id): id is ObjectId => id instanceof ObjectId)
          .map((id) => id.toString())
      ),
    ].filter((id) => ObjectId.isValid(id));

    const nameById = new Map<string, string>();
    if (userIds.length) {
      const users = await ctx.db
        .collection(collections.users)
        .find(
          { _id: { $in: userIds.map((id) => new ObjectId(id)) } },
          { projection: { email: 1, username: 1 } }
        )
        .toArray();
      for (const u of users) {
        const email = typeof u.email === "string" ? u.email : "";
        const username =
          typeof u.username === "string" && u.username.trim() ? u.username.trim() : "";
        nameById.set(String(u._id), username || email || "Caller");
      }
    }

    return NextResponse.json(
      docs.map((d) =>
        serialize(
          {
            _id: d._id as ObjectId,
            userId: d.userId,
            startsAt: d.startsAt,
            endsAt: d.endsAt,
            timezone: d.timezone,
            absoluteTimes: d.absoluteTimes,
          },
          nameById.get(d.userId.toString()) ?? null
        )
      )
    );
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch unavailable times" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireSessionUser();
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json();
    const startsAt = new Date(body.startsAt);
    const endsAt = new Date(body.endsAt);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
      return NextResponse.json({ error: "Invalid startsAt/endsAt" }, { status: 400 });
    }
    if (endsAt <= startsAt) {
      return NextResponse.json({ error: "endsAt must be after startsAt" }, { status: 400 });
    }

    const timezone =
      typeof body.timezone === "string" && isValidTimezone(body.timezone.trim())
        ? body.timezone.trim()
        : "UTC";

    let userId = ctx.userId;
    if (ctx.isAdmin && typeof body.userId === "string" && ObjectId.isValid(body.userId)) {
      userId = new ObjectId(body.userId);
    } else if (!ctx.isAdmin && typeof body.userId === "string" && body.userId !== ctx.userId.toString()) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const now = new Date();
    const doc = {
      userId,
      startsAt,
      endsAt,
      timezone,
      absoluteTimes: true,
      createdBy: ctx.userId,
      createdAt: now,
      updatedAt: now,
    };
    const result = await ctx.db.collection(collections.unavailableBlocks).insertOne(doc);

    const owner = await ctx.db.collection(collections.users).findOne(
      { _id: userId },
      { projection: { email: 1, username: 1 } }
    );
    const email = typeof owner?.email === "string" ? owner.email : "";
    const username =
      typeof owner?.username === "string" && owner.username.trim()
        ? owner.username.trim()
        : "";

    return NextResponse.json({
      ok: true,
      block: serialize(
        { _id: result.insertedId, ...doc },
        username || email || "Caller"
      ),
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to create unavailable time" }, { status: 500 });
  }
}
