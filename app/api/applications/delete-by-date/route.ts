import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
import { authOptions } from "@/lib/auth";
import {
  buildApplicationCreatedAtRange,
  type ApplicationDateRangeInput,
} from "@/lib/application-date-range";
import { collections, getDb } from "@/lib/db";

type AccessFilter = {
  associatedProfile?: { $in: ObjectId[] };
};

async function getAccessFilter(): Promise<
  | { error: NextResponse }
  | { filter: AccessFilter; isAdmin: boolean }
> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  const db = await getDb();
  const user = await db.collection(collections.users).findOne({
    email: session.user.email,
  });
  if (!user) {
    return { error: NextResponse.json({ error: "User not found" }, { status: 404 }) };
  }

  const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin === true;
  const profileIds = (user.accessibleProfiles || []) as ObjectId[];
  const filter: AccessFilter = {};

  if (!isAdmin) {
    if (!profileIds.length) {
      return { filter, isAdmin };
    }
    filter.associatedProfile = { $in: profileIds };
  }

  return { filter, isAdmin };
}

function parseRangeFromRequest(
  source: URLSearchParams | Record<string, unknown>
): ApplicationDateRangeInput | { error: string } {
  const get = (key: string) => {
    if (source instanceof URLSearchParams) return source.get(key) ?? "";
    const v = source[key];
    return typeof v === "string" ? v : "";
  };

  const fromMode = get("fromMode") === "custom" ? "custom" : "first";
  const toMode = get("toMode") === "custom" ? "custom" : "present";

  return {
    fromMode,
    fromDate: get("fromDate"),
    toMode,
    toDate: get("toDate"),
  };
}

export async function GET(request: Request) {
  try {
    const access = await getAccessFilter();
    if ("error" in access) return access.error;

    const { searchParams } = new URL(request.url);
    const rangeInput = parseRangeFromRequest(searchParams);
    if ("error" in rangeInput) {
      return NextResponse.json({ error: rangeInput.error }, { status: 400 });
    }

    const built = buildApplicationCreatedAtRange(rangeInput);
    if (built.error) {
      return NextResponse.json({ error: built.error }, { status: 400 });
    }

    const db = await getDb();
    const coll = db.collection(collections.applications);
    const filter = {
      ...access.filter,
      ...(built.createdAt ? { createdAt: built.createdAt } : {}),
    };

    const [count, earliest, latest] = await Promise.all([
      coll.countDocuments(filter),
      coll.findOne(access.filter, {
        sort: { createdAt: 1 },
        projection: { createdAt: 1 },
      }),
      coll.findOne(access.filter, {
        sort: { createdAt: -1 },
        projection: { createdAt: 1 },
      }),
    ]);

    return NextResponse.json({
      count,
      from: built.from,
      to: built.to,
      earliestDate: earliest?.createdAt ?? null,
      latestDate: latest?.createdAt ?? null,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Failed to preview applications in date range" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const access = await getAccessFilter();
    if ("error" in access) return access.error;

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const rangeInput = parseRangeFromRequest(body);
    if ("error" in rangeInput) {
      return NextResponse.json({ error: rangeInput.error }, { status: 400 });
    }

    const built = buildApplicationCreatedAtRange(rangeInput);
    if (built.error) {
      return NextResponse.json({ error: built.error }, { status: 400 });
    }

    const db = await getDb();
    const coll = db.collection(collections.applications);
    const filter = {
      ...access.filter,
      ...(built.createdAt ? { createdAt: built.createdAt } : {}),
    };

    const count = await coll.countDocuments(filter);
    if (body.dryRun === true) {
      return NextResponse.json({
        count,
        from: built.from,
        to: built.to,
        dryRun: true,
      });
    }

    const result = await coll.deleteMany(filter);
    return NextResponse.json({
      deletedCount: result.deletedCount,
      from: built.from,
      to: built.to,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Failed to delete applications by date range" },
      { status: 500 }
    );
  }
}
