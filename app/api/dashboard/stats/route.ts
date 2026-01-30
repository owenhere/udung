import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { collections } from "@/lib/db";
import { ObjectId } from "mongodb";
import { startOfDay, startOfWeek, startOfMonth, startOfYear, subDays, subWeeks, subMonths, subYears } from "date-fns";

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const db = await getDb();
    const user = await db.collection(collections.users).findOne({
      email: session.user.email,
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });
    const isAdmin = (session.user as { isAdmin?: boolean }).isAdmin;
    const profileIds = (user.accessibleProfiles || []) as ObjectId[];
    let appFilter: { associatedProfile?: { $in: ObjectId[] } } = {};
    if (!isAdmin) {
      appFilter.associatedProfile = { $in: profileIds };
    }

    const { searchParams } = new URL(request.url);
    const fromParam = searchParams.get("from");
    const toParam = searchParams.get("to");
    const period = searchParams.get("period") ?? "month"; // day | week | month | year

    const now = new Date();
    let rangeStart: Date;
    switch (period) {
      case "day":
        rangeStart = startOfDay(subDays(now, 1));
        break;
      case "week":
        rangeStart = startOfWeek(subWeeks(now, 1));
        break;
      case "month":
        rangeStart = startOfMonth(subMonths(now, 1));
        break;
      case "year":
        rangeStart = startOfYear(subYears(now, 1));
        break;
      default:
        rangeStart = startOfMonth(subMonths(now, 1));
    }

    let dateFilter: { createdAt?: { $gte?: Date; $lte?: Date } } = {};
    if (fromParam && toParam) {
      dateFilter.createdAt = { $gte: new Date(fromParam), $lte: new Date(toParam) };
    } else {
      dateFilter.createdAt = { $gte: rangeStart, $lte: now };
    }
    const appFilterWithDate = { ...appFilter, ...dateFilter };

    const [applicationsCount, profilesCount, applicationsInRange, applicationsByDay] = await Promise.all([
      db.collection(collections.applications).countDocuments(appFilter),
      isAdmin
        ? db.collection(collections.profiles).countDocuments({})
        : Promise.resolve(profileIds.length),
      db.collection(collections.applications).countDocuments(appFilterWithDate),
      db
        .collection(collections.applications)
        .aggregate([
          { $match: appFilterWithDate },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray(),
    ]);

    return NextResponse.json({
      applicationsCount,
      profilesCount,
      applicationsInRange,
      chart: applicationsByDay as { _id: string; count: number }[],
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to fetch stats" }, { status: 500 });
  }
}
