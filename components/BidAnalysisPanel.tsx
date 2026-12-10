"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type GroupBy = "date" | "week" | "month";

type Bucket = {
  key: string;
  label: string;
  total: number;
  pending: number;
  applied: number;
  expired: number;
  not_exist: number;
  other: number;
  rest: number;
};

type BidderBucket = Bucket & {
  bidderId: string;
  bidderName: string;
};

type PeriodBidderBucket = BidderBucket & {
  period: string;
  periodLabel: string;
};

type AnalysisRecord = {
  profileId: string;
  bidderKey: string;
  pendingFor: string[];
  status: string;
  at: number;
};

type AnalysisSource = {
  records: AnalysisRecord[];
  bidders: { id: string; name: string }[];
  profiles: { id: string; name: string }[];
};

const GROUPS: { id: GroupBy; label: string }[] = [
  { id: "date", label: "Date" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
];

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function localDateKey(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function startOfWeek(date: Date) {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

function bucketKey(date: Date, group: GroupBy) {
  if (group === "month") return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
  if (group === "week") return localDateKey(startOfWeek(date));
  return localDateKey(date);
}

function bucketLabel(key: string, group: GroupBy) {
  if (group === "week") return `Week of ${key}`;
  return key;
}

function addBucket(date: Date, group: GroupBy) {
  const next = new Date(date);
  if (group === "month") next.setMonth(next.getMonth() + 1);
  else if (group === "week") next.setDate(next.getDate() + 7);
  else next.setDate(next.getDate() + 1);
  return next;
}

function rangeStart(group: GroupBy, now: Date) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (group === "month") {
    start.setMonth(start.getMonth() - 11);
    start.setDate(1);
  } else if (group === "week") {
    start.setDate(start.getDate() - 7 * 11);
    return startOfWeek(start);
  } else {
    start.setDate(start.getDate() - 29);
  }
  return start;
}

function emptyBucket(key: string, group: GroupBy): Bucket {
  return {
    key,
    label: bucketLabel(key, group),
    total: 0,
    pending: 0,
    applied: 0,
    expired: 0,
    not_exist: 0,
    other: 0,
    rest: 0,
  };
}

function addStatus(bucket: Bucket, status: string) {
  bucket.total += 1;
  if (
    status === "pending" ||
    status === "applied" ||
    status === "expired" ||
    status === "not_exist" ||
    status === "other"
  ) {
    bucket[status] += 1;
  } else {
    bucket.rest += 1;
  }
}

function belongsToBidder(record: AnalysisRecord, bidderId: string) {
  if (record.status === "pending") return record.pendingFor.includes(bidderId);
  return record.bidderKey === bidderId;
}

function buildAnalysis(
  source: AnalysisSource,
  group: GroupBy,
  profileId: string,
  bidderId: string,
  fromValue: string,
  toValue: string
) {
  const now = new Date();
  let from = rangeStart(group, now);
  let to = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  if (fromValue && toValue) {
    const parsedFrom = new Date(`${fromValue}T00:00:00`);
    const parsedTo = new Date(`${toValue}T23:59:59.999`);
    if (!Number.isNaN(parsedFrom.getTime())) from = parsedFrom;
    if (!Number.isNaN(parsedTo.getTime())) to = parsedTo;
  }

  const scoped = source.records.filter((record) => {
    if (profileId !== "all" && record.profileId !== profileId) return false;
    const date = new Date(record.at);
    return date >= from && date <= to;
  });

  const selectedBidder = bidderId && bidderId !== "all" ? bidderId : "";
  const visible = selectedBidder ? scoped.filter((record) => belongsToBidder(record, selectedBidder)) : scoped;

  const buckets = new Map<string, Bucket>();
  const cursorStart =
    group === "week"
      ? startOfWeek(from)
      : group === "month"
        ? new Date(from.getFullYear(), from.getMonth(), 1)
        : new Date(from.getFullYear(), from.getMonth(), from.getDate());
  for (let cursor = new Date(cursorStart); cursor <= to; cursor = addBucket(cursor, group)) {
    const key = bucketKey(cursor, group);
    if (!buckets.has(key)) buckets.set(key, emptyBucket(key, group));
  }

  const names = new Map(source.bidders.map((bidder) => [bidder.id, bidder.name]));
  const bidderName = (id: string) => (id === "unassigned" ? "Unassigned" : names.get(id) || id);

  const totals = emptyBucket("total", group);
  const byBidder = new Map<string, BidderBucket>();
  for (const bidder of source.bidders) {
    byBidder.set(bidder.id, {
      ...emptyBucket(bidder.id, group),
      bidderId: bidder.id,
      bidderName: bidder.name,
    });
  }

  const bidderPeriod = new Map<string, PeriodBidderBucket>();
  const addPeriod = (period: string, id: string, status: string) => {
    const periodKey = `${period}|${id}`;
    const periodBucket =
      bidderPeriod.get(periodKey) ??
      ({
        ...emptyBucket(periodKey, group),
        bidderId: id,
        bidderName: bidderName(id),
        period,
        periodLabel: bucketLabel(period, group),
      } as PeriodBidderBucket);
    addStatus(periodBucket, status);
    bidderPeriod.set(periodKey, periodBucket);
  };

  const ensureBidder = (id: string) => {
    const existing = byBidder.get(id);
    if (existing) return existing;
    const created = { ...emptyBucket(id, group), bidderId: id, bidderName: bidderName(id) };
    byBidder.set(id, created);
    return created;
  };

  for (const record of scoped) {
    const period = bucketKey(new Date(record.at), group);
    if (record.status === "pending") {
      const owners = record.pendingFor.length ? record.pendingFor : ["unassigned"];
      for (const owner of owners) {
        addStatus(ensureBidder(owner), record.status);
        addPeriod(period, owner, record.status);
      }
    } else {
      addStatus(ensureBidder(record.bidderKey || "unassigned"), record.status);
      addPeriod(period, record.bidderKey || "unassigned", record.status);
    }
  }

  for (const record of visible) {
    const period = bucketKey(new Date(record.at), group);
    const bucket = buckets.get(period) ?? emptyBucket(period, group);
    addStatus(bucket, record.status);
    addStatus(totals, record.status);
    buckets.set(period, bucket);
  }

  const rows = Array.from(buckets.values()).sort((a, b) => a.key.localeCompare(b.key));
  const bidderRows = Array.from(byBidder.values())
    .filter((row) => row.bidderId !== "unassigned" || row.total > 0)
    .sort((a, b) => {
      if (a.bidderId === "unassigned") return 1;
      if (b.bidderId === "unassigned") return -1;
      return a.bidderName.localeCompare(b.bidderName);
    });
  const periodBidderRows = Array.from(bidderPeriod.values())
    .filter((row) => !selectedBidder || row.bidderId === selectedBidder)
    .sort((a, b) => a.period.localeCompare(b.period) || a.bidderName.localeCompare(b.bidderName));

  return { totals, rows, bidderRows, periodBidderRows };
}

export function BidAnalysisPanel() {
  const [group, setGroup] = useState<GroupBy>("date");
  const [profileId, setProfileId] = useState("all");
  const [bidderId, setBidderId] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [source, setSource] = useState<AnalysisSource | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    fetch("/api/admin/bid-analysis")
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Failed to load bid analysis");
        if (!cancelled) {
          setSource({
            records: Array.isArray(json.records) ? json.records : [],
            bidders: Array.isArray(json.bidders) ? json.bidders : [],
            profiles: Array.isArray(json.profiles) ? json.profiles : [],
          });
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load bid analysis");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const data = useMemo(() => {
    if (!source) return null;
    return buildAnalysis(source, group, profileId, bidderId, from, to);
  }, [source, group, profileId, bidderId, from, to]);

  const cards = data
    ? [
        ["Total", data.totals.total],
        ["Pending", data.totals.pending],
        ["Applied", data.totals.applied],
        ["Expired", data.totals.expired],
        ["Not exist", data.totals.not_exist],
        ["Other", data.totals.other],
      ]
    : [];

  return (
    <div aria-busy={loading}>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex rounded-md border border-zinc-300 p-0.5 dark:border-zinc-600">
          {GROUPS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setGroup(item.id)}
              className={`rounded px-3 py-1.5 text-sm ${
                group === item.id
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-600 dark:text-zinc-300"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <select
          value={profileId}
          onChange={(e) => setProfileId(e.target.value)}
          disabled={loading}
          className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800"
        >
          <option value="all">All profiles</option>
          {(source?.profiles ?? []).map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </select>
        <select
          value={bidderId}
          onChange={(e) => setBidderId(e.target.value)}
          disabled={loading}
          className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800"
        >
          <option value="all">All bidders</option>
          {(source?.bidders ?? []).map((bidder) => (
            <option key={bidder.id} value={bidder.id}>
              {bidder.name}
            </option>
          ))}
          <option value="unassigned">Unassigned</option>
        </select>
        <input
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          disabled={loading}
          className="rounded-md border border-zinc-300 px-2 py-1.5 text-sm disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800"
        />
        <span className="text-sm text-zinc-500">to</span>
        <input
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          disabled={loading}
          className="rounded-md border border-zinc-300 px-2 py-1.5 text-sm disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800"
        />
      </div>

      {loading ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-3 flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100"
        >
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-amber-700 border-t-transparent" />
          Loading bid analysis...
        </div>
      ) : error ? null : source ? (
        <p role="status" aria-live="polite" className="mb-3 text-sm text-emerald-700 dark:text-emerald-400">
          Loaded
        </p>
      ) : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      {data && !loading ? (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {cards.map(([label, value]) => (
              <div
                key={label}
                className="rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900"
              >
                <p className="text-xs text-zinc-500">{label}</p>
                <p className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">{value}</p>
              </div>
            ))}
          </div>

          <div className="mb-4 h-80 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.rows}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="pending" stackId="bids" fill="#94a3b8" name="Pending" />
                <Bar dataKey="applied" stackId="bids" fill="#16a34a" name="Applied" />
                <Bar dataKey="expired" stackId="bids" fill="#f59e0b" name="Expired" />
                <Bar dataKey="not_exist" stackId="bids" fill="#ef4444" name="Not exist" />
                <Bar dataKey="other" stackId="bids" fill="#6366f1" name="Other" />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
                <tr>
                  <th className="px-3 py-2 font-medium">{group === "month" ? "Month" : group === "week" ? "Week" : "Date"}</th>
                  <th className="px-3 py-2 font-medium">Total</th>
                  <th className="px-3 py-2 font-medium">Pending</th>
                  <th className="px-3 py-2 font-medium">Applied</th>
                  <th className="px-3 py-2 font-medium">Expired</th>
                  <th className="px-3 py-2 font-medium">Not exist</th>
                  <th className="px-3 py-2 font-medium">Other</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.key} className="border-b border-zinc-100 dark:border-zinc-800">
                    <td className="px-3 py-2">{row.label}</td>
                    <td className="px-3 py-2">{row.total}</td>
                    <td className="px-3 py-2">{row.pending}</td>
                    <td className="px-3 py-2">{row.applied}</td>
                    <td className="px-3 py-2">{row.expired}</td>
                    <td className="px-3 py-2">{row.not_exist}</td>
                    <td className="px-3 py-2">{row.other}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="mb-2 mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">Each bidder</h3>
          <div className="mb-4 h-64 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.bidderRows ?? []}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="bidderName" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="pending" stackId="bidder" fill="#94a3b8" name="Pending" />
                <Bar dataKey="applied" stackId="bidder" fill="#16a34a" name="Applied" />
                <Bar dataKey="expired" stackId="bidder" fill="#f59e0b" name="Expired" />
                <Bar dataKey="not_exist" stackId="bidder" fill="#ef4444" name="Not exist" />
                <Bar dataKey="other" stackId="bidder" fill="#6366f1" name="Other" />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mb-4 overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
                <tr>
                  <th className="px-3 py-2 font-medium">Bidder</th>
                  <th className="px-3 py-2 font-medium">Total</th>
                  <th className="px-3 py-2 font-medium">Pending</th>
                  <th className="px-3 py-2 font-medium">Applied</th>
                  <th className="px-3 py-2 font-medium">Expired</th>
                  <th className="px-3 py-2 font-medium">Not exist</th>
                  <th className="px-3 py-2 font-medium">Other</th>
                </tr>
              </thead>
              <tbody>
                {(data.bidderRows ?? []).map((row) => (
                  <tr
                    key={row.bidderId}
                    className={`cursor-pointer border-b border-zinc-100 dark:border-zinc-800 ${
                      bidderId === row.bidderId ? "bg-zinc-50 dark:bg-zinc-800" : ""
                    }`}
                    onClick={() => setBidderId(row.bidderId)}
                  >
                    <td className="px-3 py-2">{row.bidderName}</td>
                    <td className="px-3 py-2">{row.total}</td>
                    <td className="px-3 py-2">{row.pending}</td>
                    <td className="px-3 py-2">{row.applied}</td>
                    <td className="px-3 py-2">{row.expired}</td>
                    <td className="px-3 py-2">{row.not_exist}</td>
                    <td className="px-3 py-2">{row.other}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="mb-2 mt-6 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {group === "month" ? "Month" : group === "week" ? "Week" : "Date"} by bidder
          </h3>
          <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
                <tr>
                  <th className="px-3 py-2 font-medium">{group === "month" ? "Month" : group === "week" ? "Week" : "Date"}</th>
                  <th className="px-3 py-2 font-medium">Bidder</th>
                  <th className="px-3 py-2 font-medium">Total</th>
                  <th className="px-3 py-2 font-medium">Pending</th>
                  <th className="px-3 py-2 font-medium">Applied</th>
                  <th className="px-3 py-2 font-medium">Expired</th>
                  <th className="px-3 py-2 font-medium">Not exist</th>
                  <th className="px-3 py-2 font-medium">Other</th>
                </tr>
              </thead>
              <tbody>
                {(data.periodBidderRows ?? []).map((row) => (
                  <tr key={`${row.period}-${row.bidderId}`} className="border-b border-zinc-100 dark:border-zinc-800">
                    <td className="px-3 py-2">{row.periodLabel}</td>
                    <td className="px-3 py-2">{row.bidderName}</td>
                    <td className="px-3 py-2">{row.total}</td>
                    <td className="px-3 py-2">{row.pending}</td>
                    <td className="px-3 py-2">{row.applied}</td>
                    <td className="px-3 py-2">{row.expired}</td>
                    <td className="px-3 py-2">{row.not_exist}</td>
                    <td className="px-3 py-2">{row.other}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
