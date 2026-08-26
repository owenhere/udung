"use client";

import { useEffect, useState, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import type { ApplicationStatus } from "@/types";

const PAGE_SIZES = [10, 25, 50, 100];

interface Application {
  _id: string;
  associatedProfile: string;
  associatedJob: { company: string; title: string; link: string };
  status: ApplicationStatus;
  createdAt: string;
  updatedAt: string;
  profileName?: string;
}

export default function ApplicationsPage() {
  const router = useRouter();
  const [applications, setApplications] = useState<Application[]>([]);
  const [total, setTotal] = useState(0);
  const [profiles, setProfiles] = useState<{ _id: string; profile: { info: { name: string } } }[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchParam, setSearchParam] = useState("");
  const [initialFetchDone, setInitialFetchDone] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      setSearchParam(searchQuery);
      setPage(1);
    }, 300);
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [searchQuery]);

  useEffect(() => {
    fetch("/api/profiles")
      .then((r) => r.json())
      .then(setProfiles)
      .catch(() => {});
  }, []);

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      ...(searchParam.trim() && { search: searchParam.trim() }),
    });
    fetch(`/api/applications?${params}`)
      .then((r) => r.json())
      .then((data: { applications?: Application[]; total?: number; error?: string }) => {
        if (data.error) throw new Error(data.error);
        setApplications(data.applications ?? []);
        setTotal(data.total ?? 0);
      })
      .catch(() => {
        setApplications([]);
        setTotal(0);
      })
      .finally(() => {
        setLoading(false);
        setInitialFetchDone(true);
      });
  }, [page, pageSize, searchParam]);

  const profileMap = Object.fromEntries(profiles.map((p) => [p._id, p.profile?.info?.name ?? p._id]));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllOnPage = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        applications.forEach((app) => next.add(app._id));
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        applications.forEach((app) => next.delete(app._id));
        return next;
      });
    }
  };

  const allOnPageSelected =
    applications.length > 0 && applications.every((app) => selectedIds.has(app._id));
  const someOnPageSelected = applications.some((app) => selectedIds.has(app._id));

  useEffect(() => {
    const el = selectAllRef.current;
    if (el) el.indeterminate = someOnPageSelected && !allOnPageSelected;
  }, [someOnPageSelected, allOnPageSelected]);

  const refetch = () => {
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      ...(searchParam.trim() && { search: searchParam.trim() }),
    });
    fetch(`/api/applications?${params}`)
      .then((r) => r.json())
      .then((data: { applications?: Application[]; total?: number }) => {
        setApplications(data.applications ?? []);
        setTotal(data.total ?? 0);
      });
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm("Delete this application?")) return;
    const res = await fetch(`/api/applications/${id}`, { method: "DELETE" });
    if (res.ok) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      refetch();
    }
  };

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0) return;
    if (!confirm(`Delete ${selectedIds.size} selected application(s)?`)) return;
    setBatchDeleting(true);
    try {
      const ids = Array.from(selectedIds);
      const res = await fetch("/api/applications", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (res.ok) {
        setSelectedIds(new Set());
        refetch();
      }
    } finally {
      setBatchDeleting(false);
    }
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
  };

  if (!initialFetchDone) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-8">
        <p className="text-zinc-500">Loading...</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <div className="mb-6 flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
          Applications
        </h1>
        <div className="flex items-center gap-3">
          {selectedIds.size > 0 && (
            <button
              type="button"
              onClick={clearSelection}
              className="rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
            >
              Clear selection ({selectedIds.size})
            </button>
          )}
          <button
            type="button"
            onClick={handleBatchDelete}
            disabled={selectedIds.size === 0 || batchDeleting}
            className="rounded-md bg-red-100 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-200 disabled:opacity-50 dark:bg-red-900/30 dark:text-red-400 dark:hover:bg-red-900/50"
          >
            {batchDeleting ? "Deleting..." : `Delete selected${selectedIds.size > 0 ? ` (${selectedIds.size})` : ""}`}
          </button>
          <Link
            href="/admin/applications/new"
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            Create application manually
          </Link>
        </div>
      </div>

      <div className="mb-4">
        <input
          type="search"
          placeholder="Search by company, title, or link…"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setPage(1);
          }}
          className="w-full max-w-md rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder:text-zinc-500"
        />
      </div>

      {selectedIds.size > 0 && (
        <div className="mb-4 flex items-center justify-between rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-700 dark:bg-zinc-800/50">
          <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
            {selectedIds.size} selected
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={clearSelection}
              className="rounded px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:bg-zinc-700"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={handleBatchDelete}
              disabled={batchDeleting}
              className="rounded bg-red-100 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-200 disabled:opacity-50 dark:bg-red-900/30 dark:text-red-400 dark:hover:bg-red-900/50"
            >
              {batchDeleting ? "Deleting…" : "Delete selected"}
            </button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
            <tr>
              <th className="w-10 px-2 py-3" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  ref={selectAllRef}
                  checked={allOnPageSelected}
                  onChange={toggleSelectAllOnPage}
                  className="h-4 w-4 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-500 dark:border-zinc-600 dark:bg-zinc-700 dark:checked:bg-zinc-600"
                />
              </th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Company</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Job Title</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Link</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Profile</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Status</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Created</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Updated</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Actions</th>
            </tr>
          </thead>
          <tbody>
            {applications.map((app) => (
              <tr
                key={app._id}
                className="cursor-pointer border-b border-zinc-100 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50"
                onClick={() => router.push(`/admin/applications/${app._id}`)}
              >
                <td className="w-10 px-2 py-3" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={selectedIds.has(app._id)}
                    onChange={() => toggleSelect(app._id)}
                    className="h-4 w-4 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-500 dark:border-zinc-600 dark:bg-zinc-700 dark:checked:bg-zinc-600"
                  />
                </td>
                <td className="px-4 py-3 text-zinc-900 dark:text-zinc-100">
                  {app.associatedJob?.company ?? "—"}
                </td>
                <td className="px-4 py-3 text-zinc-900 dark:text-zinc-100">
                  {app.associatedJob?.title ?? "—"}
                </td>
                <td className="px-4 py-3">
                  {app.associatedJob?.link ? (
                    <a
                      href={app.associatedJob.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      Link
                    </a>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                  {profileMap[app.associatedProfile] ?? app.associatedProfile}
                </td>
                <td className="px-4 py-3">
                  <span className="rounded bg-zinc-200 px-2 py-0.5 text-xs dark:bg-zinc-700">
                    {app.status}
                  </span>
                </td>
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {app.createdAt ? format(new Date(app.createdAt), "MMM d, yyyy") : "—"}
                </td>
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {app.updatedAt ? format(new Date(app.updatedAt), "MMM d, yyyy") : "—"}
                </td>
                <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={(e) => handleDelete(app._id, e)}
                    className="rounded bg-red-100 px-2 py-1 text-sm text-red-700 hover:bg-red-200 dark:bg-red-900/30 dark:text-red-400 dark:hover:bg-red-900/50"
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && total === 0 && !searchParam.trim() && (
          <p className="p-8 text-center text-zinc-500">No applications yet.</p>
        )}
        {!loading && total === 0 && searchParam.trim() && (
          <p className="p-8 text-center text-zinc-500">No applications match your search.</p>
        )}
      </div>

      {total > 0 && (
        <div className="mt-4 flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <span className="text-sm text-zinc-600 dark:text-zinc-400">
              Rows per page
            </span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span className="text-sm text-zinc-600 dark:text-zinc-400">
              {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100 disabled:dark:opacity-50"
            >
              Previous
            </button>
            <span className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-400">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages}
              className="rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100 disabled:dark:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
