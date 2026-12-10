"use client";

import { useEffect, useMemo, useState } from "react";

type ReviewJob = {
  id?: string;
  profileId: string;
  profileName: string;
  relativePath: string;
  company: string;
  title: string;
  link: string;
  status: string;
  note: string;
  bidderId: string;
  bidderName: string;
  updatedAt: string;
  screenshotAvailable: boolean;
  screenshotUrl?: string;
};

type ReviewBidder = {
  id: string;
  name: string;
};

type BidderSummary = {
  id: string;
  name: string;
  total: number;
  opened: number;
  applied: number;
  expired: number;
  not_exist: number;
  other: number;
};

function statusLabel(status: string) {
  return status === "not_exist" ? "not exist" : status;
}

export function BidderReviewPanel() {
  const [jobs, setJobs] = useState<ReviewJob[]>([]);
  const [bidders, setBidders] = useState<ReviewBidder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [profile, setProfile] = useState("all");
  const [status, setStatus] = useState("all");
  const [bidder, setBidder] = useState("all");
  const [preview, setPreview] = useState<ReviewJob | null>(null);
  const [deletingKey, setDeletingKey] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deletingSelected, setDeletingSelected] = useState(false);

  useEffect(() => {
    fetch("/api/admin/bidder-jobs")
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || "Failed to load");
        setJobs(Array.isArray(data.jobs) ? data.jobs : []);
        setBidders(Array.isArray(data.bidders) ? data.bidders : []);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load"))
      .finally(() => setLoading(false));
  }, []);

  const profiles = useMemo(
    () => Array.from(new Set(jobs.map((j) => j.profileName).filter(Boolean))).sort(),
    [jobs]
  );

  const scoped = jobs.filter((j) => {
    if (profile !== "all" && j.profileName !== profile) return false;
    if (status !== "all" && j.status !== status) return false;
    return true;
  });

  const filtered = scoped.filter((j) => bidder === "all" || j.bidderId === bidder);

  const bidderOptions = useMemo(() => {
    const map = new Map(bidders.map((item) => [item.id, item.name]));
    for (const job of jobs) {
      if (job.bidderId && job.bidderId !== "unassigned" && !map.has(job.bidderId)) {
        map.set(job.bidderId, job.bidderName);
      }
    }
    const options = Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (jobs.some((job) => job.bidderId === "unassigned")) {
      options.push({ id: "unassigned", name: "Unassigned" });
    }
    return options;
  }, [bidders, jobs]);

  const summaries = useMemo(() => {
    const rows = new Map<string, BidderSummary>();
    const ensure = (id: string, name: string) => {
      const existing = rows.get(id);
      if (existing) return existing;
      const created: BidderSummary = {
        id,
        name,
        total: 0,
        opened: 0,
        applied: 0,
        expired: 0,
        not_exist: 0,
        other: 0,
      };
      rows.set(id, created);
      return created;
    };
    for (const item of bidderOptions) ensure(item.id, item.name);
    for (const job of scoped) {
      const row = ensure(job.bidderId || "unassigned", job.bidderName || "Unassigned");
      row.total += 1;
      if (
        job.status === "opened" ||
        job.status === "applied" ||
        job.status === "expired" ||
        job.status === "not_exist" ||
        job.status === "other"
      ) {
        row[job.status] += 1;
      }
    }
    return Array.from(rows.values()).sort((a, b) => {
      if (a.id === "unassigned") return 1;
      if (b.id === "unassigned") return -1;
      return a.name.localeCompare(b.name);
    });
  }, [bidderOptions, scoped]);

  const groups = useMemo(() => {
    const map = new Map<string, { id: string; name: string; jobs: ReviewJob[] }>();
    for (const job of filtered) {
      const id = job.bidderId || "unassigned";
      const group = map.get(id) ?? { id, name: job.bidderName || "Unassigned", jobs: [] };
      group.jobs.push(job);
      map.set(id, group);
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.id === "unassigned") return 1;
      if (b.id === "unassigned") return -1;
      return a.name.localeCompare(b.name);
    });
  }, [filtered]);

  const jobKey = (job: ReviewJob) => job.id || `${job.profileId}:${job.relativePath}`;

  const shotUrl = (job: ReviewJob) => {
    if (job.screenshotUrl) return job.screenshotUrl;
    const params = new URLSearchParams({
      profileId: job.profileId,
      relativePath: job.relativePath,
    });
    return `/api/admin/bidder-jobs/screenshot?${params.toString()}`;
  };

  const deleteJobs = async (items: ReviewJob[]) => {
    if (!items.length) return;
    const label = items.length === 1 ? "this bid review" : `${items.length} bid reviews`;
    if (!confirm(`Delete ${label}? The screenshot file and saved screenshot URL will also be removed.`)) {
      return;
    }
    setDeletingSelected(items.length > 1);
    try {
      for (const job of items) {
        setDeletingKey(jobKey(job));
        const res = await fetch("/api/admin/bidder-jobs", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            applicationId: job.id || "",
            profileId: job.profileId,
            relativePath: job.relativePath,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Failed to delete bid review");
        setJobs((prev) => prev.filter((item) => jobKey(item) !== jobKey(job)));
        setSelected((prev) => {
          const next = new Set(prev);
          next.delete(jobKey(job));
          return next;
        });
        setPreview((current) => (current && jobKey(current) === jobKey(job) ? null : current));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete bid review");
    } finally {
      setDeletingKey("");
      setDeletingSelected(false);
    }
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <p className="text-sm text-zinc-500">Review apply screenshots captured by bidders.</p>
        <div className="flex flex-wrap gap-2">
          <select
            value={profile}
            onChange={(e) => setProfile(e.target.value)}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800"
          >
            <option value="all">All profiles</option>
            {profiles.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <select
            value={bidder}
            onChange={(e) => setBidder(e.target.value)}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800"
          >
            <option value="all">All bidders</option>
            {bidderOptions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800"
          >
            <option value="all">All statuses</option>
            <option value="opened">opened</option>
            <option value="applied">applied</option>
            <option value="expired">expired</option>
            <option value="not_exist">not exist</option>
            <option value="other">other</option>
          </select>
          <button
            type="button"
            disabled={selected.size === 0 || deletingSelected || Boolean(deletingKey)}
            onClick={() => deleteJobs(filtered.filter((job) => selected.has(jobKey(job))))}
            className="rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-600 disabled:opacity-50 dark:border-red-900"
          >
            {deletingSelected ? "Deleting..." : "Delete selected"}
          </button>
        </div>
      </div>

      {loading ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-3 flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100"
        >
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-amber-700 border-t-transparent" />
          Loading bid review...
        </div>
      ) : error ? null : (
        <p role="status" aria-live="polite" className="mb-3 text-sm text-emerald-700 dark:text-emerald-400">
          Loaded
        </p>
      )}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      {!loading && summaries.length > 0 ? (
        <div className="mb-4 overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
              <tr>
                <th className="px-3 py-2 font-medium">Bidder</th>
                <th className="px-3 py-2 font-medium">Total</th>
                <th className="px-3 py-2 font-medium">Opened</th>
                <th className="px-3 py-2 font-medium">Applied</th>
                <th className="px-3 py-2 font-medium">Expired</th>
                <th className="px-3 py-2 font-medium">Not exist</th>
                <th className="px-3 py-2 font-medium">Other</th>
              </tr>
            </thead>
            <tbody>
              {summaries.map((row) => (
                <tr
                  key={row.id}
                  className={`cursor-pointer border-b border-zinc-100 dark:border-zinc-800 ${
                    bidder === row.id ? "bg-zinc-50 dark:bg-zinc-800" : ""
                  }`}
                  onClick={() => setBidder(bidder === row.id ? "all" : row.id)}
                >
                  <td className="px-3 py-2">{row.name}</td>
                  <td className="px-3 py-2">{row.total}</td>
                  <td className="px-3 py-2">{row.opened}</td>
                  <td className="px-3 py-2">{row.applied}</td>
                  <td className="px-3 py-2">{row.expired}</td>
                  <td className="px-3 py-2">{row.not_exist}</td>
                  <td className="px-3 py-2">{row.other}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {!loading && filtered.length === 0 ? (
        <p className="text-sm text-zinc-500">No bidder jobs to review yet.</p>
      ) : null}

      <div className="space-y-6">
        {groups.map((group) => (
          <section key={group.id}>
            <h2 className="mb-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {group.name} · {group.jobs.length}
            </h2>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {group.jobs.map((job) => (
                <article
                  key={jobKey(job)}
                  className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
                >
                  {job.screenshotAvailable ? (
                    <button
                      type="button"
                      className="block w-full bg-zinc-100 dark:bg-zinc-950"
                      onClick={() => setPreview(job)}
                    >
                      <img
                        src={shotUrl(job)}
                        alt={`${job.company} screenshot`}
                        className="h-40 w-full object-cover object-top"
                      />
                    </button>
                  ) : (
                    <div className="flex h-40 items-center justify-center bg-zinc-50 text-xs text-zinc-400 dark:bg-zinc-950">
                      No screenshot
                    </div>
                  )}
                  <div className="space-y-1 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {job.company || "Company"}
                      </h3>
                      <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                        {statusLabel(job.status)}
                      </span>
                    </div>
                    <p className="text-sm text-zinc-600 dark:text-zinc-400">{job.title}</p>
                    <p className="text-xs text-zinc-500">
                      {job.profileName} · {job.bidderName}
                    </p>
                    {job.note ? <p className="text-xs text-zinc-500">Note: {job.note}</p> : null}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <label className="flex items-center gap-1.5 text-xs text-zinc-500">
                        <input
                          type="checkbox"
                          checked={selected.has(jobKey(job))}
                          onChange={() => {
                            setSelected((prev) => {
                              const next = new Set(prev);
                              const key = jobKey(job);
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            });
                          }}
                        />
                        Select
                      </label>
                      <div className="flex items-center gap-3">
                        {job.link ? (
                          <a
                            href={job.link}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-block text-xs text-blue-600 hover:underline"
                          >
                            Open job
                          </a>
                        ) : null}
                        <button
                          type="button"
                          disabled={deletingKey === jobKey(job) || deletingSelected}
                          onClick={() => deleteJobs([job])}
                          className="text-xs font-medium text-red-600 hover:underline disabled:opacity-50"
                        >
                          {deletingKey === jobKey(job) ? "Deleting..." : "Delete"}
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>

      {preview ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setPreview(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-5xl overflow-auto rounded-xl bg-white p-3 dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-sm font-medium">
                {preview.company} · {statusLabel(preview.status)}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={deletingKey === jobKey(preview)}
                  className="rounded-md px-2 py-1 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50"
                  onClick={() => deleteJobs([preview])}
                >
                  {deletingKey === jobKey(preview) ? "Deleting..." : "Delete"}
                </button>
                <button
                  type="button"
                  className="rounded-md px-2 py-1 text-sm text-zinc-500 hover:bg-zinc-100"
                  onClick={() => setPreview(null)}
                >
                  Close
                </button>
              </div>
            </div>
            <img src={shotUrl(preview)} alt="" className="w-full rounded-lg" />
          </div>
        </div>
      ) : null}
    </div>
  );
}
