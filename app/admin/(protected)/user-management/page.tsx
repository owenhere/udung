"use client";

import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { USER_ROLES, type UserRole } from "@/types";

interface User {
  _id: string;
  email: string;
  username: string;
  banned: boolean;
  role: UserRole;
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

type EditForm = {
  email: string;
  username: string;
  password: string;
  passwordConfirm: string;
  role: UserRole;
  banned: boolean;
  accessibleProfiles: string[];
};

export default function UserManagementPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<EditForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const [savedMsg, setSavedMsg] = useState("");
  const [creating, setCreating] = useState(false);
  const [profileSearch, setProfileSearch] = useState("");

  const load = () =>
    Promise.all([
      fetch("/api/users?all=1").then((r) => r.json()),
      fetch("/api/profiles").then((r) => r.json()),
    ]).then(([u, p]) => {
      setUsers(Array.isArray(u) ? u : []);
      setProfiles(Array.isArray(p) ? p : []);
      setLoading(false);
    });

  useEffect(() => {
    load().catch(() => setLoading(false));
  }, []);

  const selected = useMemo(
    () => users.find((u) => u._id === selectedId) ?? null,
    [users, selectedId]
  );

  const emptyForm = (): EditForm => ({
    email: "",
    username: "",
    password: "",
    passwordConfirm: "",
    role: "caller",
    banned: false,
    accessibleProfiles: [],
  });

  const openUser = (user: User) => {
    setCreating(false);
    setSelectedId(user._id);
    setError("");
    setSavedMsg("");
    setProfileSearch("");
    setForm({
      email: user.email,
      username: user.username || "",
      password: "",
      passwordConfirm: "",
      role: user.role ?? (user.isAdmin ? "admin" : "caller"),
      banned: !!user.banned,
      accessibleProfiles: [...(user.accessibleProfiles ?? [])],
    });
  };

  const filteredProfiles = useMemo(() => {
    const q = profileSearch.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((p) => {
      const name = (p.profile?.info?.name ?? "").toLowerCase();
      return name.includes(q) || p._id.toLowerCase().includes(q);
    });
  }, [profiles, profileSearch]);

  const toggleProfile = (profileId: string) => {
    if (!form) return;
    setForm({
      ...form,
      accessibleProfiles: form.accessibleProfiles.includes(profileId)
        ? form.accessibleProfiles.filter((id) => id !== profileId)
        : [...form.accessibleProfiles, profileId],
    });
  };

  const selectAllProfiles = () => {
    if (!form) return;
    setForm({
      ...form,
      accessibleProfiles: profiles.map((p) => p._id),
    });
  };

  const clearProfiles = () => {
    if (!form) return;
    setForm({ ...form, accessibleProfiles: [] });
  };

  const startCreate = () => {
    setCreating(true);
    setSelectedId(null);
    setError("");
    setSavedMsg("");
    setProfileSearch("");
    setForm(emptyForm());
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    if (form.password.trim().length < 6) {
      setError("Password must be at least 6 characters");
      return;
    }
    if (form.password !== form.passwordConfirm) {
      setError("Passwords do not match");
      return;
    }
    setSaving(true);
    setError("");
    setSavedMsg("");
    try {
      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: form.email.trim(),
          username: form.username.trim(),
          password: form.password.trim(),
          role: form.role,
          accessibleProfiles: form.accessibleProfiles,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Create failed");
        return;
      }
      const created = data.user as User;
      setUsers((prev) => [created, ...prev]);
      setCreating(false);
      openUser(created);
      setSavedMsg("User created");
      setTimeout(() => setSavedMsg(""), 2500);
    } catch {
      setError("Create failed");
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !form) return;
    setSaving(true);
    setError("");
    setSavedMsg("");
    try {
      const payload: Record<string, unknown> = {
        email: form.email.trim(),
        username: form.username.trim(),
        role: form.role,
        banned: form.banned,
        accessibleProfiles: form.accessibleProfiles,
      };
      if (form.password.trim() || form.passwordConfirm.trim()) {
        if (form.password !== form.passwordConfirm) {
          setError("Passwords do not match");
          setSaving(false);
          return;
        }
        payload.password = form.password.trim();
      }

      const res = await fetch(`/api/users/${selectedId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Save failed");
        setSaving(false);
        return;
      }
      if (data.user) {
        setUsers((prev) =>
          prev.map((u) => (u._id === selectedId ? { ...u, ...data.user } : u))
        );
        setForm({
          email: data.user.email,
          username: data.user.username || "",
          password: "",
          passwordConfirm: "",
          role: data.user.role,
          banned: !!data.user.banned,
          accessibleProfiles: data.user.accessibleProfiles ?? [],
        });
      }
      setSavedMsg("Saved");
      setTimeout(() => setSavedMsg(""), 2000);
    } catch {
      setError("Save failed");
    } finally {
      setSaving(false);
    }
  };

  const handleSetPassword = async () => {
    if (!selectedId || !form) return;
    if (!form.password.trim()) {
      setError("Enter a new password");
      return;
    }
    if (form.password !== form.passwordConfirm) {
      setError("Passwords do not match");
      return;
    }
    setSavingPassword(true);
    setError("");
    setSavedMsg("");
    try {
      const res = await fetch(`/api/users/${selectedId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: form.password.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Password update failed");
        return;
      }
      setForm({ ...form, password: "", passwordConfirm: "" });
      setSavedMsg("Password updated");
      setTimeout(() => setSavedMsg(""), 2500);
    } catch {
      setError("Password update failed");
    } finally {
      setSavingPassword(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedId || !selected) return;
    const label = selected.username?.trim() || selected.email;
    const ok = window.confirm(
      `Delete user "${label}"?\n\nThis permanently removes their login. This cannot be undone.`
    );
    if (!ok) return;

    setDeleting(true);
    setError("");
    setSavedMsg("");
    try {
      const res = await fetch(`/api/users/${selectedId}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.error === "string" ? data.error : "Delete failed"
        );
        return;
      }
      setUsers((prev) => prev.filter((u) => u._id !== selectedId));
      setSelectedId(null);
      setForm(null);
      setCreating(false);
      setSavedMsg("User deleted");
      setTimeout(() => setSavedMsg(""), 2500);
    } catch {
      setError("Delete failed");
    } finally {
      setDeleting(false);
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
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
          User Management
        </h1>
        <button
          type="button"
          onClick={startCreate}
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
        >
          Add user / caller / bidder
        </button>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        {/* User list */}
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <div className="border-b border-zinc-200 px-4 py-3 text-sm font-medium text-zinc-700 dark:border-zinc-700 dark:text-zinc-300">
            Users ({users.length}) — click to edit
          </div>
          <ul className="max-h-[70vh] divide-y divide-zinc-100 overflow-y-auto dark:divide-zinc-800">
            {users.map((user) => {
              const active = user._id === selectedId;
              return (
                <li key={user._id}>
                  <button
                    type="button"
                    onClick={() => openUser(user)}
                    className={`flex w-full flex-col gap-0.5 px-4 py-3 text-left transition-colors ${
                      active
                        ? "bg-zinc-100 dark:bg-zinc-800"
                        : "hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                    }`}
                  >
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">
                      {user.username?.trim() || user.email}
                    </span>
                    <span className="text-xs text-zinc-500 dark:text-zinc-400">
                      {user.email}
                      {" · "}
                      {user.role}
                      {user.banned ? " · banned" : ""}
                      {" · "}
                      {(user.accessibleProfiles?.length ?? 0)} profile
                      {(user.accessibleProfiles?.length ?? 0) === 1 ? "" : "s"}
                    </span>
                  </button>
                </li>
              );
            })}
            {users.length === 0 && (
              <li className="px-4 py-8 text-center text-sm text-zinc-500">No users</li>
            )}
          </ul>
        </div>

        {/* Edit panel */}
        <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          {!form ? (
            <p className="py-12 text-center text-sm text-zinc-500">
              Select a user to edit, or add a new caller, bidder, or admin.
            </p>
          ) : (
            <form
              onSubmit={creating ? handleCreate : handleSave}
              className="flex flex-col gap-4"
            >
              <div>
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                  {creating ? "New user" : "Edit user"}
                </h2>
                {!creating ? (
                  <p className="text-xs text-zinc-500">
                    Updated{" "}
                    {selected?.updatedAt
                      ? format(new Date(selected.updatedAt), "MMM d, yyyy HH:mm")
                      : "—"}
                  </p>
                ) : (
                  <p className="text-xs text-zinc-500">
                    Creates a login for a caller, bidder, or admin. Assign profiles so bidders can apply jobs.
                  </p>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    Username
                  </label>
                  <input
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value })}
                    placeholder="Display name"
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    Email
                  </label>
                  <input
                    type="email"
                    required
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-700 dark:bg-zinc-950">
                <div className="mb-2 text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  {creating ? "Password" : "Set password"}
                </div>
                <p className="mb-3 text-xs text-zinc-500">
                  {creating
                    ? "Required. The user will use this to sign in."
                    : "Admin can set a new login password for this user. They will use it on the next sign-in."}
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      New password
                    </label>
                    <input
                      type="password"
                      name="new-user-password"
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                      placeholder="At least 6 characters"
                      required={creating}
                      autoComplete="new-password"
                      className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      Confirm password
                    </label>
                    <input
                      type="password"
                      name="new-user-password-confirm"
                      value={form.passwordConfirm}
                      onChange={(e) =>
                        setForm({ ...form, passwordConfirm: e.target.value })
                      }
                      placeholder="Repeat password"
                      required={creating}
                      autoComplete="new-password"
                      className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                    />
                  </div>
                </div>
                {!creating ? (
                <button
                  type="button"
                  onClick={handleSetPassword}
                  disabled={savingPassword}
                  className="mt-3 rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
                >
                  {savingPassword ? "Updating…" : "Update password"}
                </button>
                ) : null}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    Role
                  </label>
                  <select
                    value={form.role}
                    onChange={(e) =>
                      setForm({ ...form, role: e.target.value as UserRole })
                    }
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                  >
                    {USER_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                    <input
                      type="checkbox"
                      checked={form.banned}
                      onChange={(e) => setForm({ ...form, banned: e.target.checked })}
                      className="h-4 w-4 rounded border-zinc-300"
                    />
                    Banned
                  </label>
                </div>
              </div>

              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    Accessible profiles ({form.accessibleProfiles.length})
                  </label>
                  <div className="flex gap-2 text-xs">
                    <button
                      type="button"
                      onClick={selectAllProfiles}
                      className="text-zinc-600 hover:underline dark:text-zinc-400"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={clearProfiles}
                      className="text-zinc-600 hover:underline dark:text-zinc-400"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <input
                  type="search"
                  value={profileSearch}
                  onChange={(e) => setProfileSearch(e.target.value)}
                  placeholder="Search profiles…"
                  className="mb-2 w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                />
                <div className="max-h-56 overflow-y-auto rounded-md border border-zinc-200 dark:border-zinc-700">
                  {filteredProfiles.length === 0 ? (
                    <p className="px-3 py-4 text-center text-xs text-zinc-500">
                      No profiles match
                    </p>
                  ) : (
                    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                      {filteredProfiles.map((p) => {
                        const checked = form.accessibleProfiles.includes(p._id);
                        const name = p.profile?.info?.name ?? p._id;
                        return (
                          <li key={p._id}>
                            <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/80">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleProfile(p._id)}
                                className="h-4 w-4 rounded border-zinc-300"
                              />
                              <span className="text-zinc-900 dark:text-zinc-100">
                                {name}
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>

              {error && (
                <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
              )}
              {savedMsg && (
                <p className="text-sm text-green-600 dark:text-green-400">{savedMsg}</p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {!creating ? (
                  <button
                    type="button"
                    onClick={handleDelete}
                    disabled={deleting || saving}
                    className="rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40"
                  >
                    {deleting ? "Deleting…" : "Delete user"}
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCreating(false);
                      setSelectedId(null);
                      setForm(null);
                    }}
                    className="rounded-md px-4 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
                  >
                    {saving
                      ? creating
                        ? "Creating…"
                        : "Saving…"
                      : creating
                        ? "Create user"
                        : "Save changes"}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
