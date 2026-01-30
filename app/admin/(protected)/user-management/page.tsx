"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";

interface User {
  _id: string;
  email: string;
  banned: boolean;
  isAdmin: boolean;
  accessibleProfiles: string[];
  accessibleTemplates: string[];
  createdAt: string;
  updatedAt: string;
}

interface Profile {
  _id: string;
  profile: { info: { name: string } };
}

export default function UserManagementPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([fetch("/api/users").then((r) => r.json()), fetch("/api/profiles").then((r) => r.json())])
      .then(([u, p]) => {
        setUsers(u);
        setProfiles(p);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const handleUpdate = async (userId: string, updates: Partial<User>) => {
    setSaving(userId);
    try {
      const res = await fetch(`/api/users/${userId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      if (res.ok) {
        setUsers((prev) =>
          prev.map((u) => (u._id === userId ? { ...u, ...updates } : u))
        );
      }
    } finally {
      setSaving(null);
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
      <h1 className="mb-6 text-2xl font-bold text-zinc-900 dark:text-zinc-100">
        User Management
      </h1>
      <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
            <tr>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Email</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Banned</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Admin</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Accessible Profiles</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Created</th>
              <th className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">Updated</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr
                key={user._id}
                className="border-b border-zinc-100 dark:border-zinc-800"
              >
                <td className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                  {user.email}
                </td>
                <td className="px-4 py-3">
                  <input
                    type="checkbox"
                    checked={!!user.banned}
                    onChange={(e) =>
                      handleUpdate(user._id, { banned: e.target.checked })
                    }
                    disabled={saving === user._id}
                    className="h-4 w-4 rounded border-zinc-300"
                  />
                </td>
                <td className="px-4 py-3">
                  <input
                    type="checkbox"
                    checked={!!user.isAdmin}
                    onChange={(e) =>
                      handleUpdate(user._id, { isAdmin: e.target.checked })
                    }
                    disabled={saving === user._id}
                    className="h-4 w-4 rounded border-zinc-300"
                  />
                </td>
                <td className="px-4 py-3">
                  <select
                    multiple
                    value={user.accessibleProfiles ?? []}
                    onChange={(e) => {
                      const selected = Array.from(
                        e.target.selectedOptions,
                        (o) => o.value
                      );
                      handleUpdate(user._id, {
                        accessibleProfiles: selected,
                      });
                    }}
                    disabled={saving === user._id}
                    className="max-w-[200px] rounded border border-zinc-300 px-2 py-1 text-xs dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                  >
                    {profiles.map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.profile?.info?.name ?? p._id}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {user.createdAt
                    ? format(new Date(user.createdAt), "MMM d, yyyy")
                    : "—"}
                </td>
                <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                  {user.updatedAt
                    ? format(new Date(user.updatedAt), "MMM d, yyyy")
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
