"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import type { ApplicationStatus } from "@/types";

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
  const [profiles, setProfiles] = useState<{ _id: string; profile: { info: { name: string } } }[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([fetch("/api/applications").then((r) => r.json()), fetch("/api/profiles").then((r) => r.json())])
      .then(([apps, profs]) => {
        setApplications(apps);
        setProfiles(profs);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const profileMap = Object.fromEntries(profiles.map((p) => [p._id, p.profile?.info?.name ?? p._id]));

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm("Delete this application?")) return;
    const res = await fetch(`/api/applications/${id}`, { method: "DELETE" });
    if (res.ok) {
      setApplications((prev) => prev.filter((a) => a._id !== id));
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-8">
        <p className="text-zinc-500">Loading...</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <div className="mb-6 flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
          Applications
        </h1>
        <Link
          href="/applications/new"
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Create application manually
        </Link>
      </div>
      <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
            <tr>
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
                onClick={() => router.push(`/applications/${app._id}`)}
              >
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
        {applications.length === 0 && (
          <p className="p-8 text-center text-zinc-500">No applications yet.</p>
        )}
      </div>
    </div>
  );
}
