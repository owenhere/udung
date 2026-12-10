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

const PAGE_SIZE = 10;

function statusLabel(status: string) {
  return status === "not_exist" ? "not exist" : status;
}

export function BidderReviewPanel() {
  const [jobs, setJobs] = useState<ReviewJob[]>([]);
  const [bidders, setBidders] = useState<ReviewBidder[]>([]);
  const [profiles, setProfiles] = useState<string[]>([]);
  const [summaries, setSummaries] = useState<BidderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [profile, setProfile] = useState("all");
  const [status, setStatus] = useState("all");
  const [bidder, setBidder] = useState("all");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const [preview, setPreview] = useState<ReviewJob | null>(null);
  const [deletingKey, setDeletingKey] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deletingSelected, setDeletingSelected] = useState(false);
  const [payingId, setPayingId] = useState("");
  const [confirmDialog, setConfirmDialog] = useState<
    | { kind: "paid"; row: BidderSummary; title: string; message: string; confirmLabel: string }
    | { kind: "delete"; items: ReviewJob[]; title: string; message: string; confirmLabel: string }
    | null
  >(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    const params = new URLSearchParams({
      page: String(page),
      profile,
      bidder,
      status,
    });
    fetch(`/api/admin/bidder-jobs?${params.toString()}`)
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || "Failed to load");
        if (cancelled) return;
        setJobs(Array.isArray(data.jobs) ? data.jobs : []);
        setBidders(Array.isArray(data.bidders) ? data.bidders : []);
        setProfiles(Array.isArray(data.profiles) ? data.profiles : []);
        setSummaries(Array.isArray(data.summaries) ? data.summaries : []);
        setTotal(typeof data.total === "number" ? data.total : 0);
        if (typeof data.page === "number" && data.page !== page) setPage(data.page);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [page, profile, bidder, status, reloadKey]);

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
    if (jobs.some((job) => job.bidderId === "unassigned") || summaries.some((row) => row.id === "unassigned")) {
      options.push({ id: "unassigned", name: "Unassigned" });
    }
    return options;
  }, [bidders, jobs, summaries]);

  const groups = useMemo(() => {
    const map = new Map<string, { id: string; name: string; jobs: ReviewJob[] }>();
    for (const job of jobs) {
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
  }, [jobs]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const jobKey = (job: ReviewJob) => job.id || `${job.profileId}:${job.relativePath}`;

  const shotUrl = (job: ReviewJob) => {
    if (job.screenshotUrl) return job.screenshotUrl;
    const params = new URLSearchParams({
      profileId: job.profileId,
      relativePath: job.relativePath,
    });
    return `/api/admin/bidder-jobs/screenshot?${params.toString()}`;
  };

  const reload = () => setReloadKey((value) => value + 1);

  useEffect(() => {
    if (!confirmDialog) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmDialog(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmDialog]);

  const markPaid = (row: BidderSummary) => {
    if (row.total <= 0) return;
    const label = row.total === 1 ? "1 bid" : `${row.total} bids`;
    setConfirmDialog({
      kind: "paid",
      row,
      title: "Mark as paid?",
      message: `Mark ${label} for ${row.name} as paid? Applied and other statuses will stay the same.`,
      confirmLabel: "Mark paid",
    });
  };

  const performMarkPaid = async (row: BidderSummary) => {
    setPayingId(row.id);
    setError("");
    try {
      const res = await fetch("/api/admin/bidder-jobs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bidderId: row.id, profile, status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to mark paid");
      setSelected(new Set());
      setPreview(null);
      setPage(1);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to mark paid");
    } finally {
      setPayingId("");
    }
  };

  const deleteJobs = (items: ReviewJob[]) => {
    if (!items.length) return;
    const label = items.length === 1 ? "this bid review" : `${items.length} bid reviews`;
    setConfirmDialog({
      kind: "delete",
      items,
      title: items.length === 1 ? "Delete this bid review?" : `Delete ${items.length} bid reviews?`,
      message: `Delete ${label}? The screenshot file and saved screenshot URL will also be removed.`,
      confirmLabel: "Delete",
    });
  };

  const performDeleteJobs = async (items: ReviewJob[]) => {
    if (!items.length) return;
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
      }
      setSelected(new Set());
      setPreview(null);
      if (jobs.length <= items.length && page > 1) setPage(page - 1);
      else reload();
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
            onChange={(e) => {
              setProfile(e.target.value);
              setPage(1);
              setSelected(new Set());
            }}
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
            onChange={(e) => {
              setBidder(e.target.value);
              setPage(1);
              setSelected(new Set());
            }}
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
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
              setSelected(new Set());
            }}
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
            onClick={() => deleteJobs(jobs.filter((job) => selected.has(jobKey(job))))}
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
                <th className="px-3 py-2 font-medium">Paid</th>
              </tr>
            </thead>
            <tbody>
              {summaries.map((row) => (
                <tr
                  key={row.id}
                  className={`cursor-pointer border-b border-zinc-100 dark:border-zinc-800 ${
                    bidder === row.id ? "bg-zinc-50 dark:bg-zinc-800" : ""
                  }`}
                  onClick={() => {
                    setBidder(bidder === row.id ? "all" : row.id);
                    setPage(1);
                    setSelected(new Set());
                  }}
                >
                  <td className="px-3 py-2">{row.name}</td>
                  <td className="px-3 py-2">{row.total}</td>
                  <td className="px-3 py-2">{row.opened}</td>
                  <td className="px-3 py-2">{row.applied}</td>
                  <td className="px-3 py-2">{row.expired}</td>
                  <td className="px-3 py-2">{row.not_exist}</td>
                  <td className="px-3 py-2">{row.other}</td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      disabled={row.total === 0 || payingId === row.id || Boolean(deletingKey) || deletingSelected}
                      onClick={(event) => {
                        event.stopPropagation();
                        void markPaid(row);
                      }}
                      className="rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-800 disabled:opacity-50 dark:border-zinc-600 dark:text-zinc-100"
                    >
                      {payingId === row.id ? "Saving..." : "Paid"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {!loading && jobs.length === 0 ? (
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

      {total > 0 ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => {
                setPage((current) => Math.max(1, current - 1));
                setSelected(new Set());
              }}
              className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm disabled:opacity-50 dark:border-zinc-600"
            >
              Previous
            </button>
            <span className="text-sm text-zinc-600 dark:text-zinc-400">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => {
                setPage((current) => Math.min(totalPages, current + 1));
                setSelected(new Set());
              }}
              className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm disabled:opacity-50 dark:border-zinc-600"
            >
              Next
            </button>
          </div>
        </div>
      ) : null}

      {confirmDialog ? (
        <div
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/30 p-4 sm:items-center"
          onClick={() => setConfirmDialog(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="bid-review-confirm-title"
            className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
            onClick={(event) => event.stopPropagation()}
          >
            <h2
              id="bid-review-confirm-title"
              className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              {confirmDialog.title}
            </h2>
            <p className="mt-2 text-sm leading-6 text-zinc-600 dark:text-zinc-400">
              {confirmDialog.message}
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmDialog(null)}
                className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-600 dark:text-zinc-100 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const pending = confirmDialog;
                  setConfirmDialog(null);
                  if (pending.kind === "paid") void performMarkPaid(pending.row);
                  else void performDeleteJobs(pending.items);
                }}
                className={`rounded-md px-3 py-1.5 text-sm font-medium text-white ${
                  confirmDialog.kind === "delete"
                    ? "bg-red-600 hover:bg-red-700"
                    : "bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
                }`}
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}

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
