"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { JsonEditor } from "@/components/JsonEditor";
import { ProfileBidPromptConditions } from "@/components/ProfileBidPromptConditions";
import { ProfileCalendarColorPicker } from "@/components/ProfileCalendarColorPicker";
import { ProfileGmailConnect } from "@/components/ProfileGmailConnect";
import { ProfileIdentityForm } from "@/components/ProfileIdentityForm";
import { ProfileRolesMultiSelect } from "@/components/ProfileRolesMultiSelect";
import { ProfileTemplateSelect } from "@/components/ProfileTemplateSelect";
import { ProfileUseForJobSaveToggle } from "@/components/ProfileUseForJobSaveToggle";
import { identityComplete } from "@/lib/profile-identity";
import type { ProfileInfo } from "@/types";

interface ProfileDoc {
  _id: string;
  profile: Record<string, unknown>;
  roles?: string[];
  useForJobSave?: boolean;
  bidPromptConditions?: string;
  calendarColor?: string;
  templateId?: string;
  createdAt: string;
  updatedAt: string;
}

type ProfileTab = "gmail" | "identity" | "settings" | "data";

const TABS: { id: ProfileTab; label: string }[] = [
  { id: "gmail", label: "Gmail" },
  { id: "identity", label: "Identity" },
  { id: "settings", label: "Settings" },
  { id: "data", label: "Profile data" },
];

function parseProfileJson(editedJson: string): {
  ok: true;
  root: { profile: Record<string, unknown> };
  info: Partial<ProfileInfo>;
} | { ok: false } {
  try {
    const root = JSON.parse(editedJson) as { profile?: Record<string, unknown> };
    if (!root?.profile || typeof root.profile !== "object") return { ok: false };
    const info =
      root.profile.info && typeof root.profile.info === "object"
        ? (root.profile.info as Partial<ProfileInfo>)
        : {};
    return { ok: true, root: root as { profile: Record<string, unknown> }, info };
  } catch {
    return { ok: false };
  }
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
  const [calendarColor, setCalendarColor] = useState("");
  const [originalCalendarColor, setOriginalCalendarColor] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [originalTemplateId, setOriginalTemplateId] = useState("");
  const [locked, setLocked] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<ProfileTab>("identity");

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
        const loadedColor =
          typeof data.calendarColor === "string" ? data.calendarColor : "";
        setCalendarColor(loadedColor);
        setOriginalCalendarColor(loadedColor);
        const loadedTemplate =
          data.templateId != null && data.templateId !== ""
            ? String(data.templateId)
            : "";
        setTemplateId(loadedTemplate);
        setOriginalTemplateId(loadedTemplate);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [id]);

  const parsed = useMemo(() => parseProfileJson(editedJson), [editedJson]);
  const identityOk = parsed.ok ? identityComplete(parsed.info) : false;

  const rolesChanged =
    roles.length !== originalRoles.length ||
    roles.some((r) => !originalRoles.includes(r));
  const useChanged = useForJobSave !== originalUseForJobSave;
  const bidChanged = bidPromptConditions !== originalBidPromptConditions;
  const colorChanged = calendarColor !== originalCalendarColor;
  const templateChanged = templateId !== originalTemplateId;
  const hasChanges =
    editedJson !== originalJson ||
    rolesChanged ||
    useChanged ||
    bidChanged ||
    colorChanged ||
    templateChanged;

  const updateIdentity = (nextInfo: Partial<ProfileInfo>) => {
    const current = parseProfileJson(editedJson);
    if (!current.ok) {
      setError("Fix Profile data JSON before editing Identity.");
      return;
    }
    const nextRoot = {
      ...current.root,
      profile: {
        ...current.root.profile,
        info: {
          ...(typeof current.root.profile.info === "object" && current.root.profile.info
            ? current.root.profile.info
            : {}),
          ...nextInfo,
        },
      },
    };
    setEditedJson(JSON.stringify(nextRoot, null, 2));
    setError("");
  };

  const handleSave = async () => {
    if (!id || locked) return;
    setError("");
    let parsedBody: { profile?: { info?: Partial<ProfileInfo> } };
    try {
      parsedBody = JSON.parse(editedJson);
    } catch {
      setError("Invalid JSON");
      return;
    }
    if (!parsedBody.profile) {
      setError("JSON must have a 'profile' key");
      return;
    }
    if (!identityComplete(parsedBody.profile.info)) {
      setError(
        "Identity incomplete: fill DOB, email, address, SSN last 4, and zipcode before saving. Phone is optional."
      );
      setActiveTab("identity");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/profiles/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...parsedBody,
          roles,
          useForJobSave,
          bidPromptConditions,
          calendarColor,
          templateId,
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
      setOriginalCalendarColor(calendarColor);
      setOriginalTemplateId(templateId);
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
    (parsed.ok ? parsed.info.name : "")?.trim() ||
    (profile.profile as { info?: { name?: string } })?.info?.name?.trim() ||
    "Profile";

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

      <div className="mb-4 flex gap-1 border-b border-zinc-200 dark:border-zinc-700">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
              activeTab === tab.id
                ? "border-zinc-900 text-zinc-900 dark:border-zinc-100 dark:text-zinc-100"
                : "border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
            }`}
          >
            {tab.label}
            {tab.id === "identity" && !identityOk ? " !" : ""}
            {tab.id === "settings" &&
            (rolesChanged || useChanged || bidChanged || colorChanged || templateChanged)
              ? " •"
              : ""}
            {tab.id === "data" && editedJson !== originalJson ? " •" : ""}
          </button>
        ))}
      </div>

      {activeTab === "gmail" && (
        <Suspense fallback={<p className="text-sm text-zinc-500">Loading Gmail…</p>}>
          <ProfileGmailConnect profileId={id} profileName={profileName} />
        </Suspense>
      )}

      {activeTab === "identity" && (
        parsed.ok ? (
          <ProfileIdentityForm
            info={parsed.info}
            onChange={updateIdentity}
            disabled={locked}
          />
        ) : (
          <p className="text-sm text-red-600 dark:text-red-400">
            Profile data JSON is invalid. Fix it under Profile data first.
          </p>
        )
      )}

      {activeTab === "settings" && (
        <div className="flex flex-col gap-4">
          <ProfileTemplateSelect
            value={templateId}
            onChange={setTemplateId}
            disabled={locked}
          />
          <ProfileCalendarColorPicker
            profileId={id}
            value={calendarColor}
            onChange={setCalendarColor}
            disabled={locked}
          />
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
        </div>
      )}

      {activeTab === "data" && (
        <JsonEditor
          value={editedJson}
          onChange={setEditedJson}
          readOnly={locked}
          height="70vh"
        />
      )}
    </div>
  );
}
