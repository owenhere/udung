import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb, collections } from "@/lib/db";
import { normalizeUserRole, roleToIsAdmin } from "@/lib/roles";
import { ObjectId } from "mongodb";
import { bidderWorkByProfileLink } from "@/lib/bidder-jobs";

async function requireAdmin() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) return false;
  const db = await getDb();
  const me = await db.collection(collections.users).findOne({
    email: session.user.email.toLowerCase(),
  });
  const role = normalizeUserRole(me as { role?: unknown; isAdmin?: unknown } | null);
  return roleToIsAdmin(role);
}

function idString(value: unknown) {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "object" && "toString" in value) return String(value).trim();
  return "";
}

function timeValue(value: unknown) {
  if (!value) return 0;
  const date = value instanceof Date ? value : new Date(String(value));
  const time = date.getTime();
  return Number.isNaN(time) ? 0 : time;
}

function userLabel(user: { username?: unknown; email?: unknown } | undefined, fallback: string) {
  const username = typeof user?.username === "string" ? user.username.trim() : "";
  const email = typeof user?.email === "string" ? user.email.trim() : "";
  return username || email || fallback;
}

function profileIdsOf(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((id) => idString(id)).filter(Boolean);
}

const FINAL_STATUSES = ["applied", "expired", "not_exist", "other"];

function analysisStatus(status: string, bidderStatus: string, fileStatus: string) {
  if (status === "pending" && FINAL_STATUSES.includes(bidderStatus)) return bidderStatus;
  if (status === "pending" && FINAL_STATUSES.includes(fileStatus)) return fileStatus;
  return status;
}

export async function GET() {
  try {
    if (!(await requireAdmin())) {
      return NextResponse.json({ error: "Admin only" }, { status: 403 });
    }

    const db = await getDb();
    const [apps, profiles, users, workByLink] = await Promise.all([
      db
        .collection(collections.applications)
        .find(
          {},
          {
            projection: {
              status: 1,
              createdAt: 1,
              bidderUpdatedAt: 1,
              bidderUserId: 1,
              bidderStatus: 1,
              associatedProfile: 1,
              "associatedJob.link": 1,
            },
          }
        )
        .toArray(),
      db
        .collection(collections.profiles)
        .find({}, { projection: { "profile.info.name": 1 } })
        .toArray(),
      db
        .collection(collections.users)
        .find({}, { projection: { username: 1, email: 1, role: 1, accessibleProfiles: 1 } })
        .toArray(),
      bidderWorkByProfileLink(),
    ]);

    const usersById = new Map(users.map((user) => [String(user._id), user]));
    const biddersByProfile = new Map<string, string[]>();
    const bidderIds = new Set<string>();
    for (const user of users) {
      if (user.role !== "bidder") continue;
      const id = String(user._id);
      bidderIds.add(id);
      for (const profileId of profileIdsOf(user.accessibleProfiles)) {
        const list = biddersByProfile.get(profileId) ?? [];
        if (!list.includes(id)) list.push(id);
        biddersByProfile.set(profileId, list);
      }
    }

    const appsByLink = new Map<string, typeof apps>();
    for (const app of apps) {
      const link =
        typeof (app as { associatedJob?: { link?: unknown } }).associatedJob?.link === "string"
          ? String((app as { associatedJob?: { link?: string } }).associatedJob?.link).trim()
          : "";
      if (!link) continue;
      const key = `${String(app.associatedProfile)}|${link}`;
      const list = appsByLink.get(key) ?? [];
      list.push(app);
      appsByLink.set(key, list);
    }

    const fileBidderByApp = new Map<string, { userId: string; updatedAt: string; status: string }>();
    for (const [key, work] of workByLink) {
      const list = appsByLink.get(key);
      if (!list?.length) continue;
      const bidTime = work.updatedAt ? timeValue(work.updatedAt) : Number.POSITIVE_INFINITY;
      let chosen: (typeof apps)[number] | null = null;
      let chosenCreated = -1;
      for (const app of list) {
        if (idString((app as { bidderUserId?: unknown }).bidderUserId)) continue;
        const created = timeValue(app.createdAt);
        if (created && created <= bidTime + 60_000 && created >= chosenCreated) {
          chosen = app;
          chosenCreated = created;
        }
      }
      if (chosen) {
        fileBidderByApp.set(String(chosen._id), {
          userId: work.userId,
          updatedAt: work.updatedAt,
          status: work.status,
        });
      }
    }

    const records: {
      profileId: string;
      bidderKey: string;
      pendingFor: string[];
      status: string;
      at: number;
    }[] = [];

    for (const app of apps) {
      const profileId = String(app.associatedProfile ?? "");
      const storedBidder = idString((app as { bidderUserId?: unknown }).bidderUserId);
      const fileBidder = fileBidderByApp.get(String(app._id));
      const assignedBidder = storedBidder || fileBidder?.userId || "";
      const status = analysisStatus(
        typeof app.status === "string" ? app.status : "",
        typeof (app as { bidderStatus?: unknown }).bidderStatus === "string"
          ? String((app as { bidderStatus?: string }).bidderStatus).trim()
          : "",
        fileBidder?.status ?? ""
      );
      const createdAt = timeValue(app.createdAt);
      const updatedAt = timeValue((app as { bidderUpdatedAt?: unknown }).bidderUpdatedAt);
      const fileUpdatedAt = storedBidder ? 0 : timeValue(fileBidder?.updatedAt);
      const pending = status === "pending";
      const at = pending ? createdAt || updatedAt || fileUpdatedAt : updatedAt || fileUpdatedAt || createdAt;
      if (!at) continue;

      let pendingFor: string[] = [];
      let bidderKey = assignedBidder || "unassigned";
      if (pending) {
        if (assignedBidder) pendingFor = [assignedBidder];
        else {
          const assigned = biddersByProfile.get(profileId) ?? [];
          pendingFor = assigned.length ? assigned : ["unassigned"];
        }
        bidderKey = pendingFor.length === 1 ? pendingFor[0] : "unassigned";
      } else if (assignedBidder) {
        bidderIds.add(assignedBidder);
      }

      records.push({ profileId, bidderKey, pendingFor, status, at });
    }

    const bidderName = (id: string) => {
      if (id === "unassigned") return "Unassigned";
      return userLabel(usersById.get(id) as { username?: unknown; email?: unknown } | undefined, id);
    };

    return NextResponse.json({
      records,
      bidders: Array.from(bidderIds)
        .map((id) => ({ id, name: bidderName(id) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      profiles: profiles
        .map((p) => ({
          id: String(p._id),
          name: String((p as { profile?: { info?: { name?: string } } }).profile?.info?.name || "Profile"),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Failed to load bid analysis" }, { status: 500 });
  }
}
