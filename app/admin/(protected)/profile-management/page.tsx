"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { normalizeLinkedInUrl } from "@/lib/linkedin-url";
import { ProfileCalendarColorPicker } from "@/components/ProfileCalendarColorPicker";

interface Profile {
  _id: string;
  profile: {
    info: {
      name: string;
      email: string;
      location: string;
      phone: string;
      linkedin: string;
    };
  };
  roles?: string[];
  useForJobSave?: boolean;
  calendarColor?: string;
  createdAt: string;
  updatedAt: string;
}

export default function ProfileManagementPage() {
  const router = useRouter();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/profiles")
      .then((r) => r.json())
      .then((data) => {
        setProfiles(data);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const handleColor = async (id: string, hex: string) => {
    const res = await fetch(`/api/profiles/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ calendarColor: hex }),
    });
    if (!res.ok) return;
    setProfiles((prev) =>
      prev.map((p) => (p._id === id ? { ...p, calendarColor: hex } : p))
    );
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    if (!confirm("Delete this profile?")) return;
    const res = await fetch(`/api/profiles/${id}`, { method: "DELETE" });
    if (res.ok) setProfiles((prev) => prev.filter((p) => p._id !== id));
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
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
          Profile Management
        </h1>
        <button
          type="button"
          onClick={() => router.push("/admin/profile/new")}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Create new profile
        </button>
      </div>
      <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
            <tr>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Name</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Color</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Use</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Email</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Roles</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Location</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Phone</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">LinkedIn</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Created</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Updated</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Actions</th>
            </tr>
          </thead>
          <tbody>
            {profiles.map((profile) => (
              <tr
                key={profile._id}
                className="cursor-pointer border-b border-zinc-100 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50"
                onClick={() => router.push(`/admin/profile/${profile._id}`)}
              >
                <td className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                  {profile.profile?.info?.name ?? "—"}
                </td>
                <td
                  className="px-4 py-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  <ProfileCalendarColorPicker
                    compact
                    profileId={profile._id}
                    value={profile.calendarColor}
                    onChange={(hex) => void handleColor(profile._id, hex)}
                  />
                </td>
                <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                  {profile.useForJobSave === false ? "No" : "Yes"}
                </td>
                <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                  {profile.profile?.info?.email ?? "—"}
                </td>
                <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                  {Array.isArray(profile.roles) && profile.roles.length > 0
                    ? profile.roles.join(", ")
                    : "—"}
                </td>
                <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                  {profile.profile?.info?.location ?? "—"}
                </td>
                <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                  {profile.profile?.info?.phone ?? "—"}
                </td>
                <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                  {normalizeLinkedInUrl(profile.profile?.info?.linkedin) ? (
                    <a
                      href={normalizeLinkedInUrl(profile.profile.info.linkedin)}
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
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {profile.createdAt
                    ? format(new Date(profile.createdAt), "MMM d, yyyy")
                    : "—"}
                </td>
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {profile.updatedAt
                    ? format(new Date(profile.updatedAt), "MMM d, yyyy")
                    : "—"}
                </td>
                <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={(e) => handleDelete(profile._id, e)}
                    className="rounded bg-red-100 px-2 py-1 text-sm text-red-700 hover:bg-red-200 dark:bg-red-900/30 dark:text-red-400 dark:hover:bg-red-900/50"
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {profiles.length === 0 && (
          <p className="p-8 text-center text-zinc-500">No profiles.</p>
        )}
      </div>
    </div>
  );
}
