"use client";

import { Suspense, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { JsonEditor } from "@/components/JsonEditor";
import { ProfileBidPromptConditions } from "@/components/ProfileBidPromptConditions";
import { ProfileGmailConnect } from "@/components/ProfileGmailConnect";
import { ProfileRolesMultiSelect } from "@/components/ProfileRolesMultiSelect";
import { ProfileUseForJobSaveToggle } from "@/components/ProfileUseForJobSaveToggle";

interface ProfileDoc {
  _id: string;
  profile: Record<string, unknown>;
  roles?: string[];
  useForJobSave?: boolean;
  bidPromptConditions?: string;
  createdAt: string;
  updatedAt: string;
}

export default function EditProfilePage() {
  const params = useParams();
  const id = params.id as string;
  const [profile, setProfile] = useState<ProfileDoc | null>(null);
  const [editedJson, setEditedJson] = useState("");
  const [originalJson, setOriginalJson] = useState("");
  const [roles, setRoles] = useState<string[]>([]);
  const [originalRoles, setOriginalRoles] = useState<string[]>([]);
  const [useForJobSave, setUseForJobSave] = useState(true);
  const [originalUseForJobSave, setOriginalUseForJobSave] = useState(true);
  const [bidPromptConditions, setBidPromptConditions] = useState("");
  const [originalBidPromptConditions, setOriginalBidPromptConditions] = useState("");
  const [locked, setLocked] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    fetch(`/api/profiles/${id}`)
      .then((r) => r.json())
      .then((data) => {
        setProfile(data);
        const str = JSON.stringify({ profile: data.profile }, null, 2);
        setEditedJson(str);
        setOriginalJson(str);
        const loadedRoles = Array.isArray(data.roles)
          ? data.roles.filter((r: unknown): r is string => typeof r === "string")
          : [];
        setRoles(loadedRoles);
        setOriginalRoles(loadedRoles);
        const loadedUse = data.useForJobSave !== false;
        setUseForJobSave(loadedUse);
        setOriginalUseForJobSave(loadedUse);
        const loadedBid =
          typeof data.bidPromptConditions === "string" ? data.bidPromptConditions : "";
        setBidPromptConditions(loadedBid);
        setOriginalBidPromptConditions(loadedBid);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [id]);

  const rolesChanged =
    roles.length !== originalRoles.length ||
    roles.some((r) => !originalRoles.includes(r));
  const useChanged = useForJobSave !== originalUseForJobSave;
  const bidChanged = bidPromptConditions !== originalBidPromptConditions;
  const hasChanges =
    editedJson !== originalJson || rolesChanged || useChanged || bidChanged;

  const handleSave = async () => {
    if (!id || locked) return;
    setError("");
    let parsed: { profile?: unknown };
    try {
      parsed = JSON.parse(editedJson);
    } catch {
      setError("Invalid JSON");
      return;
    }
    if (!parsed.profile) {
      setError("JSON must have a 'profile' key");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/profiles/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...parsed,
          roles,
          useForJobSave,
          bidPromptConditions,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error ?? "Save failed");
        setSaving(false);
        return;
      }
      setOriginalJson(editedJson);
      setOriginalRoles(roles);
      setOriginalUseForJobSave(useForJobSave);
      setOriginalBidPromptConditions(bidPromptConditions);
      setSaving(false);
    } catch {
      setError("Save failed");
      setSaving(false);
    }
  };

  if (loading || !profile) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-8">
        <p className="text-zinc-500">{loading ? "Loading..." : "Profile not found."}</p>
      </div>
    );
  }

  const profileName =
    (profile.profile as { info?: { name?: string } })?.info?.name?.trim() || "Profile";

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <div className="mb-4 flex items-center gap-2">
        <Link
          href="/admin/profile-management"
          className="text-sm text-zinc-600 hover:underline dark:text-zinc-400"
        >
          ← Profile Management
        </Link>
      </div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
          Edit Profile — {profileName}
        </h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLocked(!locked)}
            className="rounded border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
            title={locked ? "Unlock to edit" : "Lock"}
          >
            {locked ? "🔒 Locked" : "🔓 Unlocked"}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={locked || !hasChanges || saving}
            className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
      {error && <p className="mb-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
      <Suspense fallback={<p className="mb-4 text-sm text-zinc-500">Loading Gmail…</p>}>
        <ProfileGmailConnect profileId={id} profileName={profileName} />
      </Suspense>
      <ProfileUseForJobSaveToggle
        checked={useForJobSave}
        onChange={setUseForJobSave}
        disabled={locked}
      />
      <ProfileBidPromptConditions
        value={bidPromptConditions}
        onChange={setBidPromptConditions}
        disabled={locked}
      />
      <ProfileRolesMultiSelect value={roles} onChange={setRoles} disabled={locked} />
      <JsonEditor
        value={editedJson}
        onChange={setEditedJson}
        readOnly={locked}
        height="70vh"
      />
    </div>
  );
}
