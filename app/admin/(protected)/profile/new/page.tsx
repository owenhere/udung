"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { JsonEditor } from "@/components/JsonEditor";
import { ProfileBidPromptConditions } from "@/components/ProfileBidPromptConditions";
import { ProfileCalendarColorPicker } from "@/components/ProfileCalendarColorPicker";
import { ProfileRolesMultiSelect } from "@/components/ProfileRolesMultiSelect";
import { ProfileTemplateSelect } from "@/components/ProfileTemplateSelect";
import { ProfileUseForJobSaveToggle } from "@/components/ProfileUseForJobSaveToggle";

const DEFAULT_PROFILE = {
  profile: {
    info: {
      name: "",
      title: "",
      location: "",
      email: "",
      phone: "",
      linkedin: "",
    },
    summary: "",
    skills: [],
    education: [],
    experience: [],
    certifications: [],
  },
};

export default function NewProfilePage() {
  const router = useRouter();
  const [editedJson, setEditedJson] = useState(
    () => JSON.stringify(DEFAULT_PROFILE, null, 2)
  );
  const [roles, setRoles] = useState<string[]>([]);
  const [useForJobSave, setUseForJobSave] = useState(true);
  const [bidPromptConditions, setBidPromptConditions] = useState("");
  const [calendarColor, setCalendarColor] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSave = async () => {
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
      const res = await fetch("/api/profiles/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...parsed,
          roles,
          useForJobSave,
          bidPromptConditions,
          calendarColor,
          templateId: templateId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Create failed");
        setSaving(false);
        return;
      }
      router.push("/admin/profile-management");
      router.refresh();
    } catch {
      setError("Create failed");
      setSaving(false);
    }
  };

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
          New Profile
        </h1>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          {saving ? "Creating..." : "Save"}
        </button>
      </div>
      {error && <p className="mb-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
      <div className="mb-4 flex flex-col gap-4">
        <ProfileTemplateSelect value={templateId} onChange={setTemplateId} />
        <ProfileCalendarColorPicker
          value={calendarColor}
          onChange={setCalendarColor}
        />
      </div>
      <ProfileUseForJobSaveToggle
        checked={useForJobSave}
        onChange={setUseForJobSave}
      />
      <ProfileBidPromptConditions
        value={bidPromptConditions}
        onChange={setBidPromptConditions}
      />
      <ProfileRolesMultiSelect value={roles} onChange={setRoles} />
      <JsonEditor
        value={editedJson}
        onChange={setEditedJson}
        readOnly={false}
        height="70vh"
      />
    </div>
  );
}
