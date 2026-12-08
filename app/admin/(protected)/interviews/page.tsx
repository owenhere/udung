"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { ScheduleInterviewForm } from "@/components/ScheduleInterviewForm";
import { normalizeInterviewStatus } from "@/lib/interview-status";

type InterviewRow = {
  _id: string;
  title: string;
  startsAt: string;
  timezone: string;
  company?: string;
  status: string;
  assigneeUserId: string;
  feedback?: string;
};

type CompanyGroup = {
  company: string;
  rounds: number;
  lastAt: Date;
  interviews: InterviewRow[];
  waiting: number;
  pass: number;
  failed: number;
};

function companyKey(name: string | undefined) {
  const t = (name || "").trim();
  return t || "Unknown company";
}

export default function AdminInterviewsPage() {
  const [interviews, setInterviews] = useState<InterviewRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [hoverCompany, setHoverCompany] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    setLoading(true);
    fetch("/api/interviews")
      .then((r) => r.json())
      .then((iv) => {
        setInterviews(Array.isArray(iv) ? iv : []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const deleteOne = async (id: string, title: string) => {
    if (!confirm(`Delete this interview${title ? ` (“${title}”)` : ""}?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/interviews/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(typeof data.error === "string" ? data.error : "Delete failed");
        return;
      }
      setInterviews((prev) => prev.filter((iv) => iv._id !== id));
    } finally {
      setBusy(false);
    }
  };

  const deleteCompany = async (company: string, count: number) => {
    if (
      !confirm(
        `Delete all ${count} interview${count === 1 ? "" : "s"} for “${company}”? This cannot be undone.`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/interviews", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(typeof data.error === "string" ? data.error : "Delete failed");
        return;
      }
      load();
    } finally {
      setBusy(false);
    }
  };

  const groups = useMemo(() => {
    const map = new Map<string, InterviewRow[]>();
    for (const iv of interviews) {
      const key = companyKey(iv.company);
      const list = map.get(key) ?? [];
      list.push(iv);
      map.set(key, list);
    }
    const out: CompanyGroup[] = [];
    for (const [company, list] of map) {
      const sorted = [...list].sort(
        (a, b) => +new Date(b.startsAt) - +new Date(a.startsAt)
      );
      let waiting = 0;
      let pass = 0;
      let failed = 0;
      for (const iv of sorted) {
        const s = normalizeInterviewStatus(iv.status);
        if (s === "pass") pass += 1;
        else if (s === "failed") failed += 1;
        else waiting += 1;
      }
      out.push({
        company,
        rounds: sorted.length,
        lastAt: new Date(sorted[0].startsAt),
        interviews: sorted,
        waiting,
        pass,
        failed,
      });
    }
    out.sort((a, b) => +b.lastAt - +a.lastAt);
    return out;
  }, [interviews]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Interviews</h1>
          <p className="mt-1 text-sm text-zinc-500">
            Grouped by company. Hover last interview date to see all round times.
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/calendar"
            className="rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Open calendar
          </Link>
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
          >
            Add interview
          </button>
        </div>
      </div>

      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              Schedule interview
            </h2>
            <ScheduleInterviewForm
              onCancel={() => setShowForm(false)}
              onSaved={() => {
                setShowForm(false);
                load();
              }}
            />
          </div>
        </div>
      )}

      {loading ? (
        <p className="text-zinc-500">Loading...</p>
      ) : groups.length === 0 ? (
        <p className="text-zinc-500">No interviews yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
              <tr>
                <th className="px-4 py-3 font-medium">Company</th>
                <th className="px-4 py-3 font-medium">Rounds</th>
                <th className="px-4 py-3 font-medium">Status mix</th>
                <th className="px-4 py-3 font-medium">Last interview</th>
                <th className="px-4 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const isOpen = expanded === g.company;
                return (
                  <Fragment key={g.company}>
                    <tr className="border-b border-zinc-100 dark:border-zinc-800">
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => setExpanded(isOpen ? null : g.company)}
                          className="text-left font-medium text-zinc-900 hover:underline dark:text-zinc-100"
                        >
                          {g.company}
                          <span className="ml-2 text-xs font-normal text-zinc-500">
                            {isOpen ? "▾" : "▸"}
                          </span>
                        </button>
                      </td>
                      <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                        {g.rounds}
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-600 dark:text-zinc-400">
                        <span className="mr-2">waiting {g.waiting}</span>
                        <span className="mr-2">pass {g.pass}</span>
                        <span>failed {g.failed}</span>
                      </td>
                      <td className="relative px-4 py-3">
                        <span
                          className="cursor-default border-b border-dotted border-zinc-400 text-zinc-700 dark:text-zinc-300"
                          onMouseEnter={() => setHoverCompany(g.company)}
                          onMouseLeave={() => setHoverCompany(null)}
                        >
                          {format(g.lastAt, "MMM d, yyyy h:mm a")}
                        </span>
                        {hoverCompany === g.company && (
                          <div className="absolute left-4 top-full z-20 mt-1 w-72 rounded-lg border border-zinc-200 bg-white p-3 text-xs shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                            <div className="mb-1.5 font-medium text-zinc-900 dark:text-zinc-100">
                              Interview times
                            </div>
                            <ul className="max-h-48 space-y-1 overflow-y-auto">
                              {g.interviews.map((iv) => (
                                <li key={iv._id} className="text-zinc-600 dark:text-zinc-400">
                                  <Link
                                    href={`/interviews/${iv._id}`}
                                    className="hover:text-blue-600 dark:hover:text-blue-400"
                                  >
                                    {format(new Date(iv.startsAt), "MMM d, yyyy h:mm a")}
                                    {" · "}
                                    {normalizeInterviewStatus(iv.status)}
                                    {iv.title ? ` · ${iv.title}` : ""}
                                  </Link>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteCompany(g.company, g.rounds);
                          }}
                          className="text-xs font-medium text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
                        >
                          Delete all
                        </button>
                      </td>
                    </tr>
                    {isOpen &&
                      g.interviews.map((iv) => (
                        <tr
                          key={iv._id}
                          className="border-b border-zinc-50 bg-zinc-50/80 dark:border-zinc-800/80 dark:bg-zinc-950/40"
                        >
                          <td className="px-4 py-2 pl-8" colSpan={2}>
                            <Link
                              href={`/interviews/${iv._id}`}
                              className="text-blue-600 hover:underline dark:text-blue-400"
                            >
                              {iv.title || "Interview"}
                            </Link>
                            {(iv.feedback || "").trim() ? (
                              <span
                                className="ml-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-400"
                                title={iv.feedback}
                              >
                                · feedback
                              </span>
                            ) : null}
                          </td>
                          <td className="px-4 py-2 text-xs capitalize text-zinc-600 dark:text-zinc-400">
                            {normalizeInterviewStatus(iv.status)}
                          </td>
                          <td className="px-4 py-2 text-xs text-zinc-600 dark:text-zinc-400">
                            {format(new Date(iv.startsAt), "MMM d, yyyy h:mm a")}
                          </td>
                          <td className="px-4 py-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => deleteOne(iv._id, iv.title)}
                              className="text-xs font-medium text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
                            >
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
